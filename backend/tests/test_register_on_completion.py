"""A spraying is registered in CUE when it is completed; failing to never fails the completion."""
import asyncio
from types import SimpleNamespace

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import cue_bridge as cb
from app.api import operations as ops
from app.main import app
from nkz_platform_sdk.installations import InstalledTenantsUnavailable

from .test_record_api import DET, H, URL, _stored, env  # noqa: F401 — fixture
from .test_record_spraying_web_body import WEB_BODY
from .test_record_api import ACTIVE
from .test_spray_legal import _zoned

T = "acmefarm"
OP = f"urn:ngsi-ld:AgriParcelOperation:{T}:op1"
RECORD = f"urn:ngsi-ld:AgriPhytosanitary:{T}:op1"

class Answer:
    def __init__(self, status, body):
        self.status_code, self._body, self.text = status, body, str(body)

    def json(self):
        return self._body


@pytest.fixture
def cue(monkeypatch):
    """A tenant with CUE and a completed spraying; `state` drives what CUE answers."""
    state = SimpleNamespace(
        enabled=(T,), posts=[], links=[], answer=Answer(201, {"id": RECORD, "faltan": ["bbch"]}), installs_error=None,
        entity={"id": OP, "type": "AgriParcelOperation", "operationType": {"value": "spraying"}, "status": {"value": "completed"}})

    async def installed(module_id, **kw):
        assert module_id == "cue" and kw["timeout"] <= 5
        if state.installs_error:
            raise state.installs_error
        return SimpleNamespace(enabled=state.enabled)

    async def post(tenant_id, entity, get_entity, *, replace):
        assert replace is False
        state.posts.append((tenant_id, entity["id"]))
        if isinstance(state.answer, Exception):
            raise state.answer
        if state.answer == "slow":
            await asyncio.sleep(1)
            return Answer(201, {"id": RECORD})
        return state.answer

    monkeypatch.setattr(cb, "installed_tenants", installed)
    monkeypatch.setattr(cb, "_post_record", post)
    monkeypatch.setattr("app.orion_ops.get_entity", lambda t, i: state.entity)
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda t, i, a: state.links.append((i, a)))
    return state


def run():
    return asyncio.run(cb.register_completed(T, OP))


def test_a_completed_spraying_is_registered_and_linked(cue):
    assert run() == {"status": "registered", "faltan": ["bbch"]}
    assert cue.posts == [(T, OP)]
    assert cue.links == [(OP, {"workRecord": {"type": "Relationship", "object": RECORD}})]


def test_one_already_recorded_is_registered_too(cue):
    cue.answer = Answer(200, {"id": RECORD, "created": False})
    assert run() == {"status": "registered", "faltan": []}


def test_a_tenant_without_cue_is_told_nothing(cue):
    cue.enabled = ("tenant-b",)
    assert run() is None
    assert cue.posts == []


def test_not_knowing_whether_cue_is_installed_registers_nothing(cue):
    cue.installs_error = InstalledTenantsUnavailable("down")
    assert run() == {"status": "not_registered", "reason": "unavailable"}
    assert cue.posts == []


@pytest.mark.parametrize("entity", [
    {"id": OP, "type": "AgriParcelOperation", "operationType": {"value": "fertilization"}, "status": {"value": "completed"}},
    {"id": OP, "type": "AgriParcelOperation", "operationType": {"value": "spraying"}, "status": {"value": "ended"}}, None])
def test_only_a_completed_spraying(cue, entity):
    cue.entity = entity
    assert run() is None and cue.posts == []


@pytest.mark.parametrize("status,body,reason", [
    (410, {"error": "record_withdrawn"}, "record_withdrawn"), (422, {"error": "one_product_per_operation"}, "one_product_per_operation"),
    (404, {}, "refused"), (401, {}, "unavailable"), (403, {}, "unavailable")])
def test_a_refusal_is_not_registered_with_its_reason(cue, status, body, reason):
    cue.answer = Answer(status, body)
    assert run() == {"status": "not_registered", "reason": reason}
    assert cue.links == []


@pytest.mark.parametrize("answer", [httpx.ReadTimeout("t"), httpx.ConnectError("c"), Answer(503, {}), Answer(500, {}),
                                    RuntimeError("boom")])
def test_no_clear_answer_is_never_a_not_registered(cue, answer):
    cue.answer = answer
    assert run() == {"status": "not_confirmed"}


def test_a_slow_cue_does_not_keep_the_user_waiting(cue, monkeypatch):
    monkeypatch.setattr(cb, "_REGISTER_TIMEOUT_S", 0.05)
    cue.answer = "slow"
    assert run() == {"status": "not_confirmed"}


def test_a_link_that_cannot_be_written_does_not_undo_the_registration(cue, monkeypatch):
    def fail(*a):
        raise RuntimeError("broker down")
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", fail)
    assert run()["status"] == "registered"


# ── the routes ────────────────────────────────────────────────────────────────

def _complete(monkeypatch, op_type, outcome):
    calls = []

    async def register(tenant, op):
        calls.append((tenant, op, list(saved)))
        return outcome
    saved = []
    entity = {"id": OP, "type": "AgriParcelOperation", "operationType": {"value": op_type}, "status": {"value": "incomplete"},
              **{f: {"value": 1} for f in ("productName", "productRate", "fertilizerType", "fertilizerRate", "tillageType")}}
    monkeypatch.setattr(ops, "get_entity", lambda t, i: entity if i == OP else None)
    monkeypatch.setattr(ops, "complete_operation", lambda *a, **k: saved.append(k) or {"status": "x"})
    monkeypatch.setattr(ops, "register_completed", register)
    r = TestClient(app).post(f"/api/field-operations/operations/{OP}/complete", json={},
                             headers={"X-User-ID": "u1", "X-Tenant-ID": T, "X-User-Roles": "Farmer"})
    return r, calls


@pytest.mark.parametrize("outcome", [{"status": "registered", "faltan": []}, {"status": "not_confirmed"},
                                     {"status": "not_registered", "reason": "refused"}])
def test_completing_answers_what_became_of_the_record(monkeypatch, outcome):
    r, calls = _complete(monkeypatch, "spraying", outcome)
    assert r.status_code == 200, r.text
    assert r.json() == {"status": "x", "registration": outcome}
    [(tenant, op, saved)] = calls
    assert (tenant, op, len(saved)) == (T, OP, 1)  # after it was saved
    [entry] = saved[0]["raw_attrs"]["modificationLog"]["value"]
    assert (entry["field"], entry["old"], entry["new"], entry["by"]) == ("status", "incomplete", "completed", "u1")


def test_without_cue_the_answer_is_as_before(monkeypatch):
    r, _ = _complete(monkeypatch, "spraying", None)
    assert r.json() == {"status": "x"}


def test_another_type_is_not_registered(monkeypatch):
    r, calls = _complete(monkeypatch, "tillage", {"status": "registered"})
    assert r.status_code == 200, r.text
    assert calls == [] and r.json() == {"status": "x"}


@pytest.mark.parametrize("repeated", [False, True])
def test_recording_a_past_spraying_registers_it_even_on_a_retry(env, monkeypatch, repeated):
    from app.api import record
    calls = []

    async def register(tenant, op):
        calls.append(op)
        return {"status": "not_confirmed"}
    monkeypatch.setattr(record, "register_completed", register)
    env["orion"] = _zoned([ACTIVE])
    if repeated:
        env["orion"].stored[DET] = _stored(operationType={"type": "Property", "value": "spraying"})
    r = TestClient(app).post(URL, headers=H, json=WEB_BODY)
    assert r.status_code == (200 if repeated else 201), r.text
    assert r.json()["registration"] == {"status": "not_confirmed"} and r.json()["duplicate"] is repeated
    assert len(calls) == 1 and calls[0]


# ── registering by hand ───────────────────────────────────────────────────────

BY_U1 = {"field": "status", "new": "completed", "by": "u1"}


@pytest.mark.parametrize("over,roles,status", [
    ({"operator": {"value": "u1"}}, "Farmer", 200),                        # recorded by them
    ({"modificationLog": {"value": BY_U1}}, "Farmer", 200),                # completed by them (one entry, collapsed)
    ({"modificationLog": {"value": [{"field": "x", "by": "u2"}, BY_U1]}}, "Farmer", 200),
    ({}, "Farmer", 403),
    ({"operator": {"value": "u2"}, "modificationLog": {"value": [{**BY_U1, "by": "u2"}]}}, "Farmer", 403),
    ({"modificationLog": {"value": [{**BY_U1, "new": "incomplete"}]}}, "Farmer", 403),
    ({"operator": {"value": "u1"}, "status": {"value": "incomplete"}}, "Farmer", 403),
    ({"operator": {"value": "u1"}, "operationType": {"value": "fertilization"}}, "Farmer", 403),
    ({}, "TechnicalConsultant", 200),
])
def test_who_completed_a_spraying_may_register_it_again(cue, over, roles, status):
    cue.entity = {**cue.entity, **over}
    r = TestClient(app).post(f"/api/field-operations/cue/operations/{OP}/registrar-siex",
                             headers={"X-User-ID": "u1", "X-Tenant-ID": T, "X-User-Roles": roles})
    assert r.status_code == status, r.text
    assert bool(cue.posts) is (status == 200)
