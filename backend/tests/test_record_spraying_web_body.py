"""The body the web form sends to record a spraying (src/lib/recordSpraying.ts) is the API's contract."""

from fastapi.testclient import TestClient

from app.main import app

from .test_record_api import ACTIVE, CID, DET, H, P, URL, _stored, env  # noqa: F401 — fixture
from .test_spray_legal import _zoned

# Same keys and value types as buildSprayRecordBody's output in the frontend tests.
WEB_BODY = {
    "operation_type": "spraying", "parcel_id": P, "date": "2026-11-10", "client_id": CID,
    "productName": "Producto A", "productRate": 1.5, "productRateUnit": "kg/ha", "productRegistryRef": "ES-00001",
    "target": "Oidio", "treatedAreaHa": 2.5, "phenologicalStage": "07", "startTime": "09:30", "crop_id": ACTIVE["id"],
}


def test_web_body_is_recorded_with_every_register_field(env):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).post(URL, headers=H, json=WEB_BODY)
    assert r.status_code == 201, r.text
    tenant, kw = env["created"][0]
    assert kw["entity_id"] == DET and kw["operation_type"] == "spraying" and kw["status"] == "completed"
    assert {k: kw[k] for k in ("productName", "productRate", "productRateUnit", "productRegistryRef", "target",
                               "treatedAreaHa", "phenologicalStage", "crop_id", "timeSource")} == {
        "productName": "Producto A", "productRate": 1.5, "productRateUnit": "kg/ha", "productRegistryRef": "ES-00001",
        "target": "Oidio", "treatedAreaHa": 2.5, "phenologicalStage": "07", "crop_id": ACTIVE["id"], "timeSource": "user"}
    assert kw["startedAt"] == "2026-11-10T08:30:00Z"
    assert kw["work_order"] == "REG-2026-11-10"  # the day the read-only view takes


def test_web_retry_with_the_same_client_id_returns_the_stored_record(env):
    env["orion"] = _zoned([ACTIVE])
    env["orion"].stored[DET] = _stored(operationType={"type": "Property", "value": "spraying"})
    r = TestClient(app).post(URL, headers=H, json=WEB_BODY)
    assert r.status_code == 200, r.text
    assert r.json()["duplicate"] is True and r.json()["operation_id"] == DET
    assert env["created"] == []


def test_web_body_with_a_crop_that_does_not_stand_writes_nothing(env):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).post(URL, headers=H, json={**WEB_BODY, "crop_id": "urn:ngsi-ld:AgriCrop:t:p1:gone"})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "crop_not_standing"
    assert env["created"] == []


# The mobile app's body: it never sends the applicator, the equipment, the registry number nor the area, and the pest
# is optional. The web form asks for more; the API must keep taking this, or the phone's queue drops the treatment.
MOBILE_BODY = {"operation_type": "spraying", "parcel_id": P, "date": "2026-11-10", "productName": "Producto A",
               "productRate": 1.5, "productRateUnit": "L/ha", "client_id": CID}


def test_the_mobile_body_is_recorded_without_pest_nor_applicator(env):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).post(URL, headers=H, json=MOBILE_BODY)
    assert r.status_code == 201, r.text
    _, kw = env["created"][0]
    assert kw["operation_type"] == "spraying" and kw["status"] == "completed"
    assert not {"target", "operator_ref", "machine", "productRegistryRef", "treatedAreaHa"} & {k for k, v in kw.items() if v}
