"""Every route with ``{operation_id}`` takes only the id of an operation."""
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.orion_ops import is_operation

client = TestClient(app)
# From the schema: app.routes does not list the routes of an included router.
ROUTES = sorted((m.upper(), p) for p, ops in app.openapi()["paths"].items() if "{operation_id}" in p for m in ops)
OTHER = [
    "urn:ngsi-ld:Device:tenant-a:d1",
    "urn:ngsi-ld:AgriParcel:tenant-a:p1",
    "urn:ngsi-ld:ManufacturingMachine:tenant-a:m1",
    "urn:ngsi-ld:AgriParcelOperationPlan:tenant-a:x",
    "urn:ngsi-ld:AgriParcelOperation:",
    "x:urn:ngsi-ld:AgriParcelOperation:tenant-a:op1",
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:op1%3Fx=1",
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:op1%23x",
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:op1%0A",
    "op1",
]


def _call(method, path, operation_id, role):
    kw = {"json": {"reason": "r", "parcel_area_ha": 1, "notes": "n"}} if method != "GET" else {}
    if path.endswith("label-photo"):
        kw = {"files": {"label_photo": ("a.jpg", b"x", "image/jpeg")}}
    return client.request(method, path.replace("{operation_id}", operation_id), headers={
        "X-Tenant-ID": "tenant-a", "X-User-ID": "u1", "X-User-Roles": role}, **kw)


def test_the_routes_are_found():
    assert len(ROUTES) >= 14


@pytest.mark.parametrize("role", ["Farmer", "TenantAdmin"])
@pytest.mark.parametrize("method,path", ROUTES)
@pytest.mark.parametrize("other", OTHER)
def test_another_id_is_not_found_and_never_reaches_the_broker(method, path, other, role):
    with patch("app.orion_ops.SyncOrionClient") as broker:
        broker.return_value.get_entity.return_value = {
            "id": other, "type": "Device", "status": {"type": "Property", "value": "incomplete"},
        }
        resp = _call(method, path, other, role)
    assert resp.status_code == 404, resp.text
    assert resp.json()["detail"].startswith("Operation not found: ")
    broker.assert_not_called()


@pytest.mark.parametrize("method,path", ROUTES)
@pytest.mark.parametrize("held", ["Device", "AgriParcelOperationPlan", ["AgriParcel"], [], None])
def test_an_operation_id_held_by_another_type_is_not_found_and_not_written(method, path, held):
    operation_id = "urn:ngsi-ld:AgriParcelOperation:tenant-a:op1"
    with patch("app.orion_ops.SyncOrionClient") as broker, patch("app.orion_ops.requests") as raw:
        raw.HTTPError = RuntimeError
        broker.return_value.get_entity.return_value = {
            "id": operation_id, "type": held, "status": {"type": "Property", "value": "incomplete"},
        }
        resp = _call(method, path, operation_id, "TenantAdmin")
    assert resp.status_code == 404, resp.text
    assert resp.json()["detail"] == f"Operation not found: {operation_id}"
    # One read, nothing else.
    assert [c[0] for c in broker.return_value.method_calls] == ["get_entity"]
    assert raw.method_calls == []


@pytest.mark.parametrize("held", ["AgriParcelOperation", "x:AgriParcelOperation", ["AgriParcelOperation"],
                                  "https://example.org/ns/AgriParcelOperation", "https://example.org/ns#AgriParcelOperation"])
def test_the_forms_of_the_type(held):
    assert is_operation({"type": held})


@pytest.mark.parametrize("operation_id", [
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:0123456789ab",
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:odoo-7",
    "urn:ngsi-ld:AgriParcelOperation:tenant-a:irrigation-sensor-p1-20261201",
])
def test_an_operation_is_still_read(operation_id):
    entity = {"id": operation_id, "type": "AgriParcelOperation"}
    with patch("app.orion_ops.SyncOrionClient") as broker:
        broker.return_value.get_entity.return_value = entity
        resp = _call("GET", "/api/field-operations/operations/{operation_id}", operation_id, "Farmer")
    assert resp.status_code == 200 and resp.json() == entity
    broker.return_value.get_entity.assert_called_once_with(operation_id)
