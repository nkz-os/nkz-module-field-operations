"""The web calls registrar-siex under the cue bridge prefix; the old path without it does not exist."""

from fastapi.testclient import TestClient

from app.main import app

OP = "urn:ngsi-ld:AgriParcelOperation:tenant-a:o1"
# A plain user and no such operation of theirs: 403, which proves the route exists.
H = {"X-User-ID": "u1", "X-Tenant-ID": "tenant-a", "X-User-Roles": "Farmer"}


def test_the_web_path_reaches_the_cue_bridge(monkeypatch):
    monkeypatch.setattr("app.orion_ops.get_entity", lambda tenant, op: None)
    r = TestClient(app).post(f"/api/field-operations/cue/operations/{OP}/registrar-siex", headers=H)
    assert r.status_code == 403, r.text


def test_the_path_without_the_bridge_prefix_does_not_exist():
    r = TestClient(app).post(f"/api/field-operations/operations/{OP}/registrar-siex", headers=H)
    assert r.status_code == 404
