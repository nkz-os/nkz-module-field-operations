"""Extrapolating is only for work still being completed, and says who did it."""
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient

from app.main import app

OP = "urn:ngsi-ld:AgriParcelOperation:t1:op1"


def _post(status, found=True):
    entity = {"id": OP, "type": "AgriParcelOperation", "status": {"type": "Property", "value": status}}
    with patch("app.api.operations.get_entity", return_value=entity if found else None), \
            patch("app.api.operations.extrapolate_to_full_parcel", return_value={}) as extrapolate:
        r = TestClient(app).post(f"/api/field-operations/operations/{OP}/extrapolate", json={"parcel_area_ha": 10},
                                 headers={"X-User-ID": "u1", "X-Tenant-ID": "tenant-1", "X-User-Roles": "TenantAdmin"})
    return r, extrapolate


def test_work_in_progress_is_extrapolated_by_the_user():
    r, extrapolate = _post("incomplete")
    assert r.status_code == 200, r.text
    extrapolate.assert_called_once_with("tenant-1", OP, 10.0, by="u1")


@pytest.mark.parametrize("status", ["completed", "planned", "cancelled", "needs_review", "in_progress", "ended"])
def test_any_other_status_is_left_alone(status):
    r, extrapolate = _post(status)
    assert r.status_code == 409
    extrapolate.assert_not_called()


def test_one_that_does_not_exist():
    r, extrapolate = _post("incomplete", found=False)
    assert r.status_code == 404
    extrapolate.assert_not_called()
