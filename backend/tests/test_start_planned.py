"""Starting a planned operation from the web (POST /operations/{id}/start), as a route plan stores it."""

from fastapi.testclient import TestClient

from app.main import app

OP_ID = "urn:ngsi-ld:AgriParcelOperation:tenant-a:plan-1"
URL = f"/api/field-operations/operations/{OP_ID}/start"
H = {"X-User-ID": "u1", "X-Tenant-ID": "tenant-a", "X-User-Roles": "Farmer"}

# A route plan saved by the routing module: planned window, no work order, no data source.
PLAN = {"id": OP_ID, "type": "AgriParcelOperation",
        "operationType": {"type": "Property", "value": "spraying"},
        "status": {"type": "Property", "value": "planned"},
        "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:tenant-a:p1"},
        "plannedStartAt": {"type": "Property", "value": "2026-12-05T07:00:00Z"},
        "plannedEndAt": {"type": "Property", "value": "2026-12-05T11:30:00Z"}}


def _env(monkeypatch, entity):
    writes = []
    monkeypatch.setattr("app.api.operations.get_entity", lambda tenant, eid: entity if eid == OP_ID else None)
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda tenant, eid, attrs: writes.append((tenant, eid, attrs)))
    return writes


def test_a_user_starts_a_route_plan_and_the_answer_carries_the_start(monkeypatch):
    writes = _env(monkeypatch, PLAN)
    r = TestClient(app).post(URL, headers=H)
    assert r.status_code == 200, r.text
    assert len(writes) == 1 and writes[0][:2] == ("tenant-a", OP_ID)
    assert writes[0][2]["status"]["value"] == "incomplete"
    started = r.json()["startedAt"]["value"]["@value"]  # what the web form proposes as the start time
    assert started == writes[0][2]["startedAt"]["value"]["@value"] and started[:2] == "20" and "T" in started


def test_work_already_in_progress_is_not_started_again(monkeypatch):
    writes = _env(monkeypatch, {**PLAN, "status": {"type": "Property", "value": "incomplete"}})
    r = TestClient(app).post(URL, headers=H)
    assert r.status_code == 403
    assert writes == []
