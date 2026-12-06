"""A spraying is always recorded: the product check is advice for the user, never a refusal.

CUE qualifies every recorded treatment (valido / no_valido / no_validado); field-ops must not
refuse the record itself, whatever the catalogue answers for the product name.
"""
from unittest.mock import patch

from fastapi.testclient import TestClient

from app.api import operations as ops
from app.main import app
from app.services.pesticide_validation import PesticideValidationResult

client = TestClient(app)
HEADERS = {"X-User-ID": "u1", "X-Tenant-ID": "tenant-a", "X-User-Roles": "field_manager"}
BASE = "/api/field-operations"
OP_ID = "urn:ngsi-ld:AgriParcelOperation:tenant-a:op1"
PARCEL = "urn:ngsi-ld:AgriParcel:tenant-a:p1"

REFUSED = PesticideValidationResult(status="not_authorized", detail="'X' is not authorized for crop TRZAX",
                                    crop_eppo="TRZAX", product_name="X")


def _catalogue_refuses():
    return patch("app.services.pesticide_validation.validate_spraying_product", return_value=REFUSED)


def _body(**extra):
    return {"parcel_id": PARCEL, "operation_type": "spraying", "work_order": "WO-1", "operator": "op",
            "productName": "X", **extra}


def test_a_spraying_the_catalogue_refuses_is_still_created():
    with _catalogue_refuses(), patch("app.api.operations.create_operation", return_value={"id": OP_ID}) as create:
        resp = client.post(f"{BASE}/operations", headers=HEADERS, json=_body())
    assert resp.status_code == 200, resp.text
    create.assert_called_once()


def test_a_spraying_work_order_the_catalogue_refuses_is_still_created():
    with _catalogue_refuses(), \
            patch("app.api.operations.create_external_work_order", return_value={"id": OP_ID}) as create:
        resp = client.post(f"{BASE}/work-orders", headers=HEADERS, json=_body(work_order="EXT-1"))
    assert resp.status_code == 200, resp.text
    create.assert_called_once()


def test_a_spraying_the_catalogue_refuses_is_still_completed(monkeypatch):
    entity = {"id": OP_ID, "type": "AgriParcelOperation",
              "status": {"type": "Property", "value": "incomplete"},
              "operationType": {"type": "Property", "value": "spraying"},
              "hasAgriParcel": {"type": "Relationship", "object": PARCEL},
              "productName": {"type": "Property", "value": "X"},
              "productRate": {"type": "Property", "value": 1.0}}
    done = {}
    monkeypatch.setattr(ops, "get_entity", lambda tenant, eid: entity if eid == OP_ID else {"id": PARCEL})
    monkeypatch.setattr(ops, "_spray_crop", lambda *a, **k: _none())
    monkeypatch.setattr(ops, "complete_operation", lambda *a, **k: done.setdefault("complete", k) and {})
    with _catalogue_refuses():
        resp = client.post(f"{BASE}/operations/{OP_ID}/complete", headers=HEADERS, json={})
    assert resp.status_code == 200, resp.text
    assert "complete" in done


async def _none():
    return None
