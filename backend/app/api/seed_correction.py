"""POST /operations/{id}/treated-seed-correction: correct the treated seed of a completed sowing (PND-754).

The plan and the CUE rules live in ``services/seed_correction``; this wires them to the broker and to CUE.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timezone
from typing import Optional

import httpx
from fastapi import APIRouter, HTTPException, Request
from nkz_platform_sdk import OrionClient
from nkz_platform_sdk.crops import registry_number_of

from .. import config
from ..orion_ops import get_entity, is_operation, update_entity_attrs
from ..services import seed_correction as sc
from ..services import spray_correction, treated_seed
from .cue_bridge import _CUE, _cue_headers, _post_record, _record_urn_for, register_completed
from .operations import _get_roles, _get_tenant, _get_user_id, _log_with, _prop_val, _resolve_actor
from .record import stored_sowing_crop

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/field-operations", tags=["field-operations"])

_CORRECTORS = ("field_manager", "tenant_admin")  # owner, 2026-12-13: as the correction of a spraying
_PAGE = 500


class CueRegister:
    """``seed_correction.Register`` over CUE's HTTP API, with the internal secret (the user named in the body)."""

    def __init__(self, tenant_id: str):
        self.tenant_id = tenant_id

    async def _call(self, method: str, url: str, **kw) -> tuple[int, dict]:
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.request(method, url, headers=_cue_headers(self.tenant_id), **kw)
        except httpx.HTTPError as exc:
            logger.warning("treated seed correction: CUE unreachable tenant=%s: %s", self.tenant_id, exc)
            return 0, {}
        try:
            body = resp.json()
        except ValueError:
            body = {}
        return resp.status_code, body if isinstance(body, dict) else {}

    async def state(self, operation_id: str) -> tuple[int, dict]:
        return await self._call("GET", f"{_CUE}/registros/{_record_urn_for(operation_id)}/estado")

    async def withdraw(self, operation_id: str, reason: str, user: str) -> tuple[int, dict]:
        local = operation_id.rsplit(":", 1)[-1]
        return await self._call("POST", f"{_CUE}/tratamientos/{local}/baja", json={"motivo": reason, "usuario": user})

    async def rebuild(self, operation_id: str, reason: str, user: str) -> tuple[int, dict]:
        entity = await asyncio.to_thread(get_entity, self.tenant_id, operation_id)
        if not entity:
            return 404, {"error": "operation_not_found"}
        try:
            resp = await _post_record(self.tenant_id, entity, get_entity, replace=True, reason=reason, user=user)
        except httpx.HTTPError as exc:
            logger.warning("treated seed correction: rebuild unreachable tenant=%s operation=%s: %s",
                           self.tenant_id, operation_id, exc)
            return 0, {}
        try:
            body = resp.json()
        except ValueError:
            body = {}
        return resp.status_code, body if isinstance(body, dict) else {}

    async def register(self, operation_id: str) -> tuple[int, dict]:
        outcome = await register_completed(self.tenant_id, operation_id) or {}
        if outcome.get("status") == "registered":
            return 201, {}
        if outcome.get("status") == "not_registered" and outcome.get("reason") != "unavailable":
            return 422, {"error": outcome.get("reason")}
        return 0, {}


def _unconfirmed(registration: dict) -> bool:
    """A registration that may not have happened (CUE did not answer, or its install list could not be read)."""
    return registration.get("status") == "not_confirmed" or (
        registration.get("status") == "not_registered" and registration.get("reason") == "unavailable")


def _rel(entity: dict, *names: str) -> Optional[str]:
    """A relationship's target in keyValues, under any spelling of its name (bare, prefixed or full IRI)."""
    for key, value in entity.items():
        if any(key == n or key.endswith(f"/{n}") or key.endswith(f":{n}") for n in names):
            if isinstance(value, dict):
                value = value.get("object") or value.get("value")
            return value if isinstance(value, str) else None
    return None


def _day(value) -> Optional[str]:
    if isinstance(value, dict):
        value = value.get("@value") or value.get("value")
    return value[:10] if isinstance(value, str) and len(value) >= 10 else None


async def _all(client, q: str) -> list[dict]:
    out, offset = [], 0
    while True:
        page = await client.query_entities(type="AgriParcelOperation", q=q, limit=_PAGE, offset=offset,
                                           options="keyValues") or []
        out.extend(page)
        if len(page) < _PAGE:
            return out
        offset += _PAGE


async def _uses_of(client, parcel: str, sowing_id: str) -> dict[str, dict]:
    ops = await _all(client, f'hasAgriParcel=="{parcel}";operationType=="{config.SEED_USE_OPERATION_TYPE}"')
    return {o["id"]: o for o in ops if _rel(o, "hasSowingOperation") == sowing_id}


async def _later_sprayings(client, parcel: str, crop_id: str, from_day: str) -> list[str]:
    ops = await _all(client, f'hasAgriParcel=="{parcel}";operationType=="spraying";status=="completed"')
    return sorted(o["id"] for o in ops
                  if _rel(o, "hasAgriCrop", "refAgriCrop") == crop_id
                  and (_day(o.get("endedAt")) or _day(o.get("startedAt")) or "") >= from_day)


def _seed_changes(entity: dict, wanted: dict) -> dict:
    """{attribute: (old, new)} of the lot and the kilograms asked for that differ from the sowing's."""
    changes = {}
    if treated_seed.LOT_ATTR in wanted:
        old = _prop_val(entity.get(treated_seed.LOT_ATTR))
        if old != wanted[treated_seed.LOT_ATTR]:
            changes[treated_seed.LOT_ATTR] = (old, wanted[treated_seed.LOT_ATTR])
    if treated_seed.MASS_ATTR in wanted:
        old = _prop_val(entity.get(treated_seed.MASS_ATTR))
        new = wanted[treated_seed.MASS_ATTR]["value"]
        if not (isinstance(old, (int, float)) and not isinstance(old, bool) and float(old) == new):
            changes[treated_seed.MASS_ATTR] = (old, new)
    return changes


def _entry(user: str, reason: str, changes: dict) -> dict:
    first = sorted(changes)[0]
    entry = {"field": first, "old": changes[first][0], "new": changes[first][1], "by": user,
             "at": datetime.now(timezone.utc).isoformat(), "method": "manual_correction", "reason": reason}
    if len(changes) > 1:
        entry["fields"] = {k: {"old": o, "new": n} for k, (o, n) in sorted(changes.items())}
    return entry


async def _set_status(tenant_id: str, use: dict, status: str, user: str, reason: str) -> None:
    """Cancel a use (a product dropped) or complete it again (added back). The plan never asks for its own status."""
    full = await asyncio.to_thread(get_entity, tenant_id, use["id"]) or {}
    attrs = {"status": {"type": "Property", "value": status},
             "modificationLog": _log_with(full, {"field": "status", "old": use.get("status"), "new": status,
                                                 "by": user, "at": datetime.now(timezone.utc).isoformat(),
                                                 "method": "manual_correction", "reason": reason})}
    if status == sc.REMOVED:
        attrs["cancellationReason"] = {"type": "Property", "value": reason}
    await asyncio.to_thread(update_entity_attrs, tenant_id, use["id"], attrs)


@router.get("/operations/{operation_id}/treated-seed")
async def read_treated_seed(operation_id: str, request: Request):
    """The treated seed a completed sowing has now: its lot, its kilograms and the products of its current uses
    (what the correction form starts from). 422 if it is not a completed sowing; 503 if the broker cannot answer."""
    tenant_id = _get_tenant(request)
    entity = await asyncio.to_thread(get_entity, tenant_id, operation_id)
    if not is_operation(entity):
        raise HTTPException(404, f"Operation not found: {operation_id}")
    if _prop_val(entity.get("operationType")) != "sowing" or _prop_val(entity.get("status")) != "completed":
        raise HTTPException(422, {"code": "not_a_completed_sowing",
                                  "detail": "only a completed sowing has treated seed to correct"})
    link = entity.get("hasAgriParcel") or entity.get("refAgriParcel") or {}
    parcel = link.get("object", "") if isinstance(link, dict) else ""
    quantity = _prop_val(entity.get(treated_seed.MASS_ATTR))
    client = OrionClient(tenant_id, base_url=config.ORION_URL, context_url=config.CONTEXT_URL)
    products = []
    try:
        uses = await _uses_of(client, parcel, operation_id) if parcel else {}
        for use_id, use in sorted(uses.items()):
            if use.get("status") != sc.ACTIVE:
                continue
            product_id = _rel(use, "hasAgriProductType")
            product = await client.get_entity(product_id, options="keyValues") if product_id else None
            name = (product or {}).get("name")
            if not isinstance(name, str) or not name.strip():
                # A row without a name would be left out of the next save, and its use withdrawn.
                raise LookupError(f"product of use {use_id} unreadable: {product_id!r}")
            products.append({"name": name, "registryNumber": registry_number_of(product),
                             "operation_id": use_id})
    except Exception as exc:  # noqa: BLE001 — the form must not open on a partial list (a product would be lost)
        logger.warning("treated seed read failed tenant=%s sowing=%s: %s", tenant_id, operation_id, exc)
        raise HTTPException(503, {"code": "crop_data_unavailable"})
    finally:
        await client.close()
    return {"operation_id": operation_id, treated_seed.LOT_ATTR: _prop_val(entity.get(treated_seed.LOT_ATTR)),
            treated_seed.MASS_ATTR: quantity if isinstance(quantity, (int, float)) and not isinstance(quantity, bool)
            else None, treated_seed.BODY_KEY: products}


@router.post("/operations/{operation_id}/treated-seed-correction")
async def correct_treated_seed(operation_id: str, request: Request, body: dict):
    """Correct the lot, the kilograms and the products of the treated seed of a completed sowing.

    Body: ``reason`` (compulsory) and any of ``batch``, ``quantity`` (kg) and ``treatedSeed`` (the COMPLETE list of
    products wanted; ``[]`` drops them all). What is absent is not touched. Refused before any write: a role other
    than field_manager or tenant_admin (403), no reason (400), invalid values (422), not a completed sowing (422),
    a record held by a submission or of another operation (409), CUE unreadable (502). Calling again finishes a
    correction left halfway (``retry``)."""
    tenant_id, user = _get_tenant(request), _get_user_id(request)
    if _resolve_actor(_get_roles(request)) not in _CORRECTORS:
        raise HTTPException(403, "Only field_manager or tenant_admin can correct the treated seed of a sowing")
    reason = body.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise HTTPException(400, {"code": "reason_required", "detail": "reason is required"})
    reason = reason.strip()
    if len(reason) > spray_correction.REASON_MAX:
        raise HTTPException(422, {"code": "invalid_reason", "detail": "the reason is too long"})
    # Absent: the products are not corrected. Present: the complete list wanted ([] drops them all; null is refused,
    # a serializer's null must never withdraw every use).
    if treated_seed.BODY_KEY in body and body[treated_seed.BODY_KEY] is None:
        raise HTTPException(422, {"code": "invalid_treated_seed", "detail": "treatedSeed is a list ([] drops all)"})
    products = treated_seed.parse_products(body[treated_seed.BODY_KEY]) if treated_seed.BODY_KEY in body else None
    wanted_seed = treated_seed.sowing_attrs(body)

    entity = await asyncio.to_thread(get_entity, tenant_id, operation_id)
    if not is_operation(entity):
        raise HTTPException(404, f"Operation not found: {operation_id}")
    if _prop_val(entity.get("operationType")) != "sowing" or _prop_val(entity.get("status")) != "completed":
        raise HTTPException(422, {"code": "not_a_completed_sowing",
                                  "detail": "only a completed sowing has treated seed to correct"})
    link = entity.get("hasAgriParcel") or entity.get("refAgriParcel") or {}
    parcel = link.get("object", "") if isinstance(link, dict) else ""
    ended = _prop_val(entity.get("endedAt"))
    stamp = ended.get("@value") if isinstance(ended, dict) else ended
    if not parcel or not isinstance(stamp, str):
        raise HTTPException(422, {"code": "sowing_incomplete", "detail": "the sowing has no parcel or no end instant"})

    unknown: list[str] = []
    planned: list[tuple] = []
    if products:
        products, unknown = await treated_seed.check_numbers(tenant_id, products)
        planned = treated_seed.use_ids(tenant_id, operation_id, products)  # 422 before anything is written
    seed_changes = _seed_changes(entity, wanted_seed)

    client = OrionClient(tenant_id, base_url=config.ORION_URL, context_url=config.CONTEXT_URL)
    try:
        uses = await _uses_of(client, parcel, operation_id)
        try:
            # Lot or kg sent: every kept use is rebuilt (CUE answers sin_cambios when nothing differs), so a repeat
            # finishes a rebuild a past attempt left halfway even though the sowing already holds the new values.
            the_plan = sc.plan({u: o.get("status") for u, o in uses.items()},
                               None if products is None else [uid for _, uid in planned],
                               seed_changed=bool(wanted_seed))
        except ValueError as exc:
            raise HTTPException(409, {"code": "use_not_correctable", "detail": str(exc)})
        result: dict = {"operation_id": operation_id, "changed": sorted(seed_changes), "uses": [],
                        "sprayings": [], "notInCatalogue": unknown}
        # Uses that stay active: each is brought to a current record in CUE (registered if it has none, put back if a
        # past attempt left it withdrawn), whatever this request changes.
        kept = tuple(u for u, o in sorted(uses.items()) if o.get("status") == sc.ACTIVE and u not in the_plan.remove)
        cue_on = await treated_seed._cue_installed(tenant_id)
        if not cue_on and not the_plan.products_changed and not seed_changes:
            return result
        register = CueRegister(tenant_id)
        states: dict[str, dict] = {}
        if cue_on:
            try:
                states = await sc.check_records(register, the_plan.remove + the_plan.restore + kept)
            except sc.Refused as exc:
                raise HTTPException(exc.status, {"code": exc.code, **exc.extra})
        crop_id = next((c for c in (_rel(o, "hasAgriCrop", "refAgriCrop") for o in uses.values()) if c), None)
        if crop_id is None and (the_plan.add or products is not None):
            crop_id = await stored_sowing_crop(client, parcel, operation_id, date.fromisoformat(stamp[:10]))

        # 1. The sowing: its lot and kilograms, and the log of everything this correction changes.
        log_changes = dict(seed_changes)
        if the_plan.products_changed:
            before = sorted(u for u, o in uses.items() if o.get("status") == sc.ACTIVE)
            after = sorted(uid for _, uid in planned)
            log_changes["treatedSeed"] = (before, after)
        if log_changes:
            attrs = {k: ({"type": "Property", "value": v} if k == treated_seed.LOT_ATTR else
                         {"type": "Property", "value": v, "unitCode": treated_seed.KILOGRAM})
                     for k, (_, v) in seed_changes.items()}
            attrs["modificationLog"] = _log_with(entity, _entry(user, reason, log_changes))
            await asyncio.to_thread(update_entity_attrs, tenant_id, operation_id, attrs)

        # 2. Products dropped: the use cancelled, its record withdrawn.
        for use_id in the_plan.remove:
            await _set_status(tenant_id, uses[use_id], sc.REMOVED, user, reason)
            step = {"operation_id": use_id, "action": "removed"}
            if cue_on and states.get(use_id):
                step.update(sc.outcome(*await register.withdraw(use_id, reason, user), done="withdrawn"))
            result["uses"].append(step)

        if cue_on and the_plan.settle:
            result["uses"].extend(await sc.settle_withdrawals(register, the_plan.settle, reason, user))

        # 3. Products dropped earlier and asked for again: the same use, its record put back rebuilt.
        for use_id in the_plan.restore:
            await _set_status(tenant_id, uses[use_id], sc.ACTIVE, user, reason)
            step = {"operation_id": use_id, "action": "restored"}
            if cue_on:
                call = (register.rebuild(use_id, reason, user) if states.get(use_id) else register.register(use_id))
                step.update(sc.outcome(*await call, done="restored"))
            result["uses"].append(step)

        # 4. New products: new uses, registered as when sowing.
        new = tuple(p for p, uid in planned if uid in the_plan.add)
        if new:
            created = await treated_seed.record_uses(client, tenant_id, user, sowing_id=operation_id,
                                                     parcel_id=parcel, stamp=stamp, crop_id=crop_id, products=new)
            seed = await treated_seed.register_uses(tenant_id, created) if cue_on else {"uses": []}
            for done in seed["uses"]:
                step = {"operation_id": done["operation_id"], "action": "added"}
                if "registration" in done:
                    step["registration"] = done["registration"]
                    if _unconfirmed(done["registration"]):
                        step["cue"] = "retry"
                result["uses"].append(step)

        # 5. Uses kept: no record → registered; withdrawn (a past attempt stopped halfway) → put back rebuilt;
        # current → rebuilt from the sowing when the lot or the kilograms were sent.
        for use_id in kept:
            state = states.get(use_id)
            if not cue_on:
                if use_id in the_plan.rebuild:
                    result["uses"].append({"operation_id": use_id, "action": "rebuilt"})
                continue
            if not state:
                step = {"operation_id": use_id, "action": "registered",
                        **sc.outcome(*await register.register(use_id), done="registered")}
            elif state.get("estado") == "anulado":
                step = {"operation_id": use_id, "action": "restored",
                        **sc.outcome(*await register.rebuild(use_id, reason, user), done="restored")}
            elif use_id in the_plan.rebuild:
                step = {"operation_id": use_id, "action": "rebuilt",
                        **sc.outcome(*await register.rebuild(use_id, reason, user), done="rebuilt")}
            else:
                continue
            result["uses"].append(step)

        # 6. Later sprayings of the crop name the corrected products (owner, 2026-12-13). Whenever the products are
        # sent, not only when they change: a repeat finishes a cascade left halfway (CUE answers sin_cambios).
        if cue_on and products is not None and crop_id:
            sprayings = await _later_sprayings(client, parcel, crop_id, stamp[:10])
            result["sprayings"] = await sc.rebuild_sprayings(register, sprayings, reason, user)
    finally:
        await client.close()

    if any(s.get("cue") == "retry" for s in result["uses"] + result["sprayings"]):
        result["retry"] = True
    logger.info("treated seed correction tenant=%s sowing=%s changed=%s uses=%s sprayings=%d", tenant_id,
                operation_id, result["changed"], [(u["operation_id"], u["action"]) for u in result["uses"]],
                len(result["sprayings"]))
    return result
