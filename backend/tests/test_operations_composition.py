"""Composition fields through the operations API (Orion mocked)."""
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)
HEADERS = {"X-User-ID": "u1", "X-Tenant-ID": "tenant-1", "X-User-Roles": "field_manager"}
OP_ID = "urn:ngsi-ld:AgriParcelOperation:t1:abc"
PARCEL = "urn:ngsi-ld:AgriParcel:t1:p1"
BASE = "/api/field-operations"


def _entity(op_type="fertilization", **attrs):
    entity = {
        "id": OP_ID, "type": "AgriParcelOperation",
        "status": {"type": "Property", "value": "incomplete"},
        "operationType": {"type": "Property", "value": op_type},
        "hasAgriParcel": {"type": "Relationship", "object": PARCEL},
    }
    entity.update({k: {"type": "Property", "value": v} for k, v in attrs.items()})
    return entity


def _create_body(**extra):
    return {"parcel_id": PARCEL, "operation_type": "fertilization", "work_order": "WO-1",
            "operator": "op", **extra}


@patch("app.api.operations.create_operation")
def test_create_stores_contents_as_percent_properties(mock_create):
    mock_create.return_value = {"id": OP_ID}
    resp = client.post(f"{BASE}/operations", headers=HEADERS,
                       json=_create_body(fertilizerRate=300, nitrogenContent=15, nitrogenForm="ammoniacal"))
    assert resp.status_code == 200
    kwargs = mock_create.call_args.kwargs
    assert kwargs["nitrogenContent"] == {"value": 15.0, "unitCode": "P1"}
    assert kwargs["nitrogenForm"] == "ammoniacal"
    assert kwargs["fertilizerRate"] == 300


@patch("app.api.operations.create_operation")
def test_create_rejects_bad_composition_with_422(mock_create):
    resp = client.post(f"{BASE}/operations", headers=HEADERS, json=_create_body(nitrogenContent="15"))
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "invalid_fertilizer_composition"
    mock_create.assert_not_called()


@patch("app.api.operations.create_external_work_order")
def test_work_order_normalizes_composition(mock_wo):
    mock_wo.return_value = {"id": OP_ID}
    resp = client.post(f"{BASE}/work-orders", headers=HEADERS,
                       json=_create_body(work_order="EXT-1", potassiumOxideContent=60))
    assert resp.status_code == 200
    assert mock_wo.call_args.kwargs["potassiumOxideContent"] == {"value": 60.0, "unitCode": "P1"}


@patch("app.api.operations.create_external_work_order")
def test_work_order_rejects_composition_on_sowing(mock_wo):
    resp = client.post(f"{BASE}/work-orders", headers=HEADERS,
                       json=_create_body(operation_type="sowing", work_order="EXT-2", nitrogenContent=10))
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "invalid_fertilizer_composition"
    mock_wo.assert_not_called()


@patch("app.api.operations.complete_operation")
@patch("app.api.operations.get_entity")
def test_complete_writes_normalized_contents(mock_get, mock_complete):
    mock_get.return_value = _entity(fertilizerType="NPK", fertilizerRate=300)
    mock_complete.return_value = {}
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS,
                       json={"nitrogenContent": 27, "phosphorusPentoxideContent": None, "nitrogenForm": "nitric"})
    assert resp.status_code == 200
    assert mock_complete.call_args.kwargs["extra_attrs"] == {
        "nitrogenContent": {"value": 27.0, "unitCode": "P1"}, "nitrogenForm": "nitric",
    }


@patch("app.api.operations.complete_operation")
@patch("app.api.operations.get_entity")
def test_complete_rejects_a_grade_over_100(mock_get, mock_complete):
    mock_get.return_value = _entity(fertilizerType="NPK", fertilizerRate=300)
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS,
                       json={"nitrogenContent": 46, "phosphorusPentoxideContent": 46, "potassiumOxideContent": 46})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "invalid_fertilizer_composition"
    mock_complete.assert_not_called()


@patch("app.api.operations.complete_operation")
@patch("app.api.operations.get_entity")
def test_complete_of_a_sowing_is_unchanged(mock_get, mock_complete):
    mock_get.return_value = _entity("sowing", cropType="wheat", variety="x", seedingRate=180)
    mock_complete.return_value = {}
    body = {"irrigationRegime": "rainfed"}
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS, json=body)
    assert resp.status_code == 200
    assert mock_complete.call_args.kwargs["extra_attrs"] == body


@patch("app.api.operations.complete_operation")
@patch("app.api.operations.get_entity")
def test_complete_rejects_a_grade_over_100_against_stored_contents(mock_get, mock_complete):
    mock_get.return_value = _entity(fertilizerType="NPK", fertilizerRate=300, nitrogenContent=46)
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS,
                       json={"phosphorusPentoxideContent": 46, "potassiumOxideContent": 46})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "invalid_fertilizer_composition"
    mock_complete.assert_not_called()


# ── parcel link under both names, and the real completion date ────────────────
import datetime as _dt

from app.api import operations as _ops_route


def _spray_entity(link_name="hasAgriParcel", **attrs):
    entity = _entity("spraying", productName="X", productRate=1.0, **attrs)
    entity[link_name] = entity.pop("hasAgriParcel")
    return entity


def _complete_env(monkeypatch, entity, today=_dt.date(2026, 10, 25)):
    calls = {}
    parcel = {"id": PARCEL, "type": "AgriParcel"}
    monkeypatch.setattr(_ops_route, "get_entity",
                        lambda tenant, eid: entity if eid == OP_ID else parcel)
    monkeypatch.setattr(_ops_route, "_today", lambda p: today, raising=False)
    async def spray_crop(tenant, parcel_ref, *a, **k):
        calls.setdefault("spray_crop", parcel_ref)
        return None
    monkeypatch.setattr(_ops_route, "_spray_crop", spray_crop)
    monkeypatch.setattr(_ops_route, "complete_operation",
                        lambda *a, **k: calls.setdefault("complete", (a, k)) and {})
    return calls


def test_complete_reads_the_parcel_link_under_refagriparcel(monkeypatch):
    calls = _complete_env(monkeypatch, _spray_entity("refAgriParcel"))
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS, json={})
    assert resp.status_code == 200, resp.text
    assert calls["spray_crop"] == PARCEL


def test_complete_reads_the_parcel_link_under_hasagriparcel(monkeypatch):
    calls = _complete_env(monkeypatch, _spray_entity("hasAgriParcel"))
    resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS, json={})
    assert resp.status_code == 200, resp.text
    assert calls["spray_crop"] == PARCEL


def _post_complete(body):
    return client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS, json=body)


def test_completed_on_sets_ended_at_to_noon(monkeypatch):
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough"))
    resp = _post_complete({"completedOn": "2026-10-20"})
    assert resp.status_code == 200, resp.text
    kwargs = calls["complete"][1]
    assert kwargs["ended_at"] == "2026-10-20T12:00:00Z"
    assert kwargs.get("started_at") is None
    assert "completedOn" not in kwargs["extra_attrs"]


def test_absent_completed_on_keeps_now(monkeypatch):
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough"))
    resp = _post_complete({})
    assert resp.status_code == 200, resp.text
    assert calls["complete"][1].get("ended_at") is None


def test_completed_on_today_is_accepted(monkeypatch):
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough"))
    assert _post_complete({"completedOn": "2026-10-25"}).status_code == 200
    assert calls["complete"][1]["ended_at"] == "2026-10-25T12:00:00Z"


def test_invalid_completed_on_is_422(monkeypatch):
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough"))
    resp = _post_complete({"completedOn": "20/10/2026"})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "invalid_date"
    assert "complete" not in calls


def test_future_completed_on_is_422(monkeypatch):
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough"))
    resp = _post_complete({"completedOn": "2026-10-26"})
    assert resp.status_code == 422
    assert resp.json()["detail"]["code"] == "future_date"
    assert "complete" not in calls


def test_started_at_after_completed_on_is_moved(monkeypatch):
    started = {"@type": "DateTime", "@value": "2026-10-24T08:00:00+00:00"}
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough", startedAt=started))
    assert _post_complete({"completedOn": "2026-10-20"}).status_code == 200
    assert calls["complete"][1]["started_at"] == "2026-10-20T12:00:00Z"


def test_started_at_before_completed_on_is_left_alone(monkeypatch):
    started = {"@type": "DateTime", "@value": "2026-10-18T08:00:00+00:00"}
    calls = _complete_env(monkeypatch, _entity("tillage", tillageType="plough", startedAt=started))
    assert _post_complete({"completedOn": "2026-10-20"}).status_code == 200
    assert calls["complete"][1].get("started_at") is None


def test_unresolved_parcel_logs_a_warning(monkeypatch, caplog):
    entity = _entity("tillage", tillageType="plough")
    _complete_env(monkeypatch, entity)
    monkeypatch.setattr(_ops_route, "get_entity", lambda tenant, eid: entity if eid == OP_ID else None)
    with caplog.at_level("WARNING"):
        assert _post_complete({"completedOn": "2026-10-20"}).status_code == 200
    assert any(OP_ID in r.getMessage() and PARCEL in r.getMessage() and "tenant-1" in r.getMessage()
               for r in caplog.records)


@patch("app.api.operations.complete_operation")
@patch("app.api.operations.get_entity")
def test_work_left_running_by_guidance_is_completed_with_its_data(mock_get, mock_complete):
    mock_get.return_value = {**_entity(), "status": {"type": "Property", "value": "in_progress"}}
    mock_complete.return_value = {}
    url = f"{BASE}/operations/{OP_ID}/complete"
    assert client.post(url, headers=HEADERS, json={}).status_code == 400  # the required fields still apply
    mock_complete.assert_not_called()
    resp = client.post(url, headers=HEADERS, json={"fertilizerType": "NPK", "fertilizerRate": 300})
    assert resp.status_code == 200
    mock_complete.assert_called_once()
