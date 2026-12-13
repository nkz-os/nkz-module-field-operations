"""Correct the treated seed of a completed sowing: its lot, its kilograms and its products (PND-754).

A product dropped: its use is cancelled (never deleted: its history stays) and CUE withdraws its record. A product
added: a new use, registered. A product dropped earlier and added again: the same use, completed again, and CUE
puts its record back rebuilt from today's data. The uses kept are rebuilt when the lot or the kilograms change. The
sprayings of the crop after the sowing are rebuilt too, so their «Semilla tratada» names the corrected products;
one held by a submission is reported and never touched.

Everything that could refuse the correction is read before the first write; every step is idempotent, so the same
request again finishes one left halfway. Contract: internal-docs-local, 2026-12-13 PND-754.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Callable, Optional, Protocol

ACTIVE = "completed"
REMOVED = "cancelled"


@dataclass(frozen=True)
class Plan:
    remove: tuple[str, ...]
    add: tuple[str, ...]
    restore: tuple[str, ...]
    rebuild: tuple[str, ...]
    # Uses cancelled earlier and still not wanted: their records are withdrawn if a past attempt left them current.
    settle: tuple[str, ...] = ()

    @property
    def changed(self) -> bool:
        return bool(self.remove or self.add or self.restore or self.rebuild)

    @property
    def products_changed(self) -> bool:
        return bool(self.remove or self.add or self.restore)


def plan(current: dict[str, Optional[str]], wanted: Optional[list[str]], *, seed_changed: bool) -> Plan:
    """What happens to each use. ``current``: use id → status; ``wanted``: the use ids of the products asked for
    (None: the products are not corrected); ``seed_changed``: the lot or the kilograms change."""
    for use_id, status in current.items():
        if status not in (ACTIVE, REMOVED):
            raise ValueError(f"use {use_id} is {status!r}: only completed or cancelled uses are corrected")
    active = [u for u, s in sorted(current.items()) if s == ACTIVE]
    if wanted is None:
        return Plan((), (), (), tuple(active) if seed_changed else ())
    wanted_set = set(wanted)
    remove = tuple(u for u in active if u not in wanted_set)
    add = tuple(u for u in wanted if u not in current)
    restore = tuple(u for u in wanted if current.get(u) == REMOVED)
    rebuild = tuple(u for u in active if u in wanted_set) if seed_changed else ()
    settle = tuple(u for u, st in sorted(current.items()) if st == REMOVED and u not in wanted_set)
    return Plan(remove, add, restore, rebuild, settle)


class Register(Protocol):
    """What CUE is asked, through field operations' bridge. Each answers (status, body); status 0 = unreachable."""

    async def state(self, operation_id: str) -> tuple[int, dict]: ...
    async def withdraw(self, operation_id: str, reason: str, user: str) -> tuple[int, dict]: ...
    async def rebuild(self, operation_id: str, reason: str, user: str) -> tuple[int, dict]: ...
    async def register(self, operation_id: str) -> tuple[int, dict]: ...


class Refused(Exception):
    def __init__(self, status: int, code: str, **extra):
        super().__init__(code)
        self.status, self.code, self.extra = status, code, extra


def _held(state: dict) -> bool:
    return bool(state.get("bloqueo_envio"))


async def check_records(register: Register, ids, *, own: Callable[[str], bool] = lambda _: True) -> dict[str, dict]:
    """The CUE state of each record the correction touches, read before any write. A record held by a submission,
    of another operation or an unreadable answer refuses the whole correction (nothing written)."""
    states = {}
    for op_id in ids:
        status, state = await register.state(op_id)
        if status == 404:
            states[op_id] = {}
            continue
        if status != 200 or "estado" not in state or "bloqueo_envio" not in state:
            raise Refused(502, "cue_unavailable")
        if state.get("operation_id") and state["operation_id"] != op_id:
            raise Refused(409, "record_mismatch")
        if _held(state):
            raise Refused(409, "record_in_submission", operation_id=op_id, estado_envio=state["bloqueo_envio"])
        states[op_id] = state
    return states


def outcome(status: int, body: dict, *, done: str) -> dict:
    """One record step as the answer reports it: ``done``, ``unchanged``, ``refused`` (+ CUE's error) or ``retry``."""
    if status in (200, 201):
        return {"cue": "unchanged" if body.get("sin_cambios") else done}
    if status in (400, 403, 404, 409, 410, 422):
        return {"cue": "refused", "cue_status": status, "cue_error": body.get("error")}
    return {"cue": "retry"}


async def rebuild_sprayings(register: Register, sprayings: list[str], reason: str, user: str) -> list[dict]:
    """Rebuild each later spraying of the crop so it names the corrected treated seed. Never refuses: one held by a
    submission is reported (``held``) and left as it is; one without a record, or withdrawn, is skipped."""
    out = []
    for op_id in sprayings:
        status, state = await register.state(op_id)
        if status == 404:
            continue
        if status != 200 or "estado" not in state:
            out.append({"operation_id": op_id, "cue": "retry"})
            continue
        if state["estado"] != "vigente":
            continue
        if _held(state):
            out.append({"operation_id": op_id, "cue": "held", "estado_envio": state["bloqueo_envio"]})
            continue
        r_status, body = await register.rebuild(op_id, reason, user)
        out.append({"operation_id": op_id, **outcome(r_status, body, done="rebuilt")})
    return out


async def settle_withdrawals(register: Register, ids, reason: str, user: str) -> list[dict]:
    """Finish the withdrawal of uses already cancelled whose record a failed attempt left current."""
    out = []
    for op_id in ids:
        status, state = await register.state(op_id)
        if status == 404 or (status == 200 and state.get("estado") == "anulado"):
            continue
        if status != 200 or "estado" not in state:
            out.append({"operation_id": op_id, "action": "removed", "cue": "retry"})
        elif _held(state):
            out.append({"operation_id": op_id, "action": "removed", "cue": "held", "estado_envio": state["bloqueo_envio"]})
        else:
            out.append({"operation_id": op_id, "action": "removed",
                        **outcome(*await register.withdraw(op_id, reason, user), done="withdrawn")})
    return out
