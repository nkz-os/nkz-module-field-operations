"""PND-598: CUE's verdict on a record (validacion_estado) and what it lacks (faltan) reach the user, on registration
after saving and on registering again by hand. A record CUE judged not valid is never reported as a plain success."""
import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.api import cue_bridge as cb
from app.main import app

T = "acme"
OP = f"urn:ngsi-ld:AgriParcelOperation:{T}:op1"
SPRAYING = {"id": OP, "type": "AgriParcelOperation", "operationType": {"value": "spraying"},
            "status": {"value": "completed"},
            "hasAgriParcel": {"type": "Relationship", "object": f"urn:ngsi-ld:AgriParcel:{T}:p1"}}
H = {"X-User-ID": "u1", "X-Tenant-ID": T, "X-User-Roles": "field_manager"}


def _post(answer, status=201):
    async def post(tenant_id, entity, get_entity, *, replace, **_):
        return SimpleNamespace(status_code=status, json=lambda: answer, text="")
    return post


@pytest.mark.parametrize("verdict", ["valido", "no_valido", "no_validado"])
def test_registration_after_saving_carries_the_verdict_and_what_is_missing(monkeypatch, verdict):
    monkeypatch.setattr(cb, "_post_record", _post({"id": "urn:ngsi-ld:AgriPhytosanitary:acme:x",
                                                   "validacion_estado": verdict, "faltan": ["aplicador"]}))
    monkeypatch.setattr("app.orion_ops.get_entity", lambda t, i: SPRAYING)
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda *a: None)
    assert asyncio.run(cb._register_spraying(T, OP)) == {
        "status": "registered", "faltan": ["aplicador"], "validacion_estado": verdict}


def test_no_verdict_from_cue_adds_none(monkeypatch):
    # Negative control: a fertilization's answer has no verdict; nothing is invented.
    monkeypatch.setattr(cb, "_post_record", _post({"id": "urn:ngsi-ld:AgriFertilization:acme:x"}))
    monkeypatch.setattr("app.orion_ops.get_entity", lambda t, i: SPRAYING)
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda *a: None)
    assert asyncio.run(cb._register_spraying(T, OP)) == {"status": "registered", "faltan": []}


def test_registering_again_by_hand_carries_the_verdict():
    with patch.object(cb, "_post_record", _post({"id": "urn:ngsi-ld:AgriPhytosanitary:acme:x",
                                                  "validacion_estado": "no_valido", "faltan": ["dosis"]})), \
         patch("app.orion_ops.get_entity", return_value=SPRAYING), \
         patch("app.orion_ops.update_entity_attrs", return_value=None):
        r = TestClient(app).post(f"/api/field-operations/cue/operations/{OP}/registrar-siex", headers=H)
    assert r.status_code == 200
    assert r.json()["validacion_estado"] == "no_valido" and r.json()["faltan"] == ["dosis"]


def test_registering_again_without_a_verdict_adds_none():
    with patch.object(cb, "_post_record", _post({"id": "urn:ngsi-ld:AgriPhytosanitary:acme:x"})), \
         patch("app.orion_ops.get_entity", return_value=SPRAYING), \
         patch("app.orion_ops.update_entity_attrs", return_value=None):
        r = TestClient(app).post(f"/api/field-operations/cue/operations/{OP}/registrar-siex", headers=H)
    assert r.status_code == 200 and "validacion_estado" not in r.json()
