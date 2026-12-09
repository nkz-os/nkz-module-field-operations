"""Correct the applicator and equipment of a completed spraying, then rebuild its CUE record."""
from unittest.mock import patch

from fastapi.testclient import TestClient

import app.api.cue_bridge as cb
from app.main import app

OP = "urn:ngsi-ld:AgriParcelOperation:acme:op1"
PATH = f"/api/field-operations/cue/operations/{OP}/spray-correction"
H = {"X-User-ID": "u1", "X-Tenant-ID": "acme", "X-User-Roles": "field_manager"}
FARMER = {"X-User-ID": "u2", "X-Tenant-ID": "acme", "X-User-Roles": "Farmer"}
REF = "urn:nkz:cue:acme:aplicador:7"
RECORD = "urn:ngsi-ld:AgriPhytosanitary:acme:op1"


def _op(status="completed", op_type="spraying", record=True, **extra):
    entity = {
        "id": OP,
        "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:acme:p1"},
        "operationType": {"value": op_type}, "status": {"value": status},
        "productName": {"value": "Fungicida X"},
        "startedAt": {"value": {"@value": "2026-06-30T08:00:00Z"}},
        "modificationLog": {"value": []},
    }
    if record:
        entity["workRecord"] = {"type": "Relationship", "object": RECORD}
    entity.update(extra)
    return entity


class _Resp:
    def __init__(self, status, payload):
        self.status_code, self._p, self.text = status, payload, str(payload)

    def json(self):
        return self._p


def _cue(status=200, payload=None):
    calls = []

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None, headers=None):
            calls.append((url, json, headers))
            return _Resp(status, payload if payload is not None else {"id": RECORD})

    return _Client, calls


def _post(body, entity, headers=H, cue_status=200, cue_payload=None):
    client_cls, calls = _cue(cue_status, cue_payload)
    with patch.object(cb.httpx, "AsyncClient", client_cls), \
         patch("app.orion_ops.get_entity", return_value=entity), \
         patch("app.orion_ops.update_entity_attrs", return_value={}) as upd:
        r = TestClient(app).post(PATH, json=body, headers=headers)
    return r, upd, calls


def test_corrects_both_fields_logs_them_and_replaces_the_record():
    r, upd, calls = _post({"machine": " ROMA-9 ", "hasOperator": REF, "reason": "wrong sprayer"},
                          _op(machine={"type": "Property", "value": {"idmachine": "ROMA-1"}}))
    assert r.status_code == 200, r.text
    assert r.json()["reregistered"] is True and r.json()["siex_id"] == RECORD
    attrs = upd.call_args.args[2]
    assert attrs["machine"] == {"type": "Property", "value": [{"idmachine": "ROMA-9"}]}
    assert attrs["hasOperator"] == {"type": "Relationship", "object": REF}
    assert "status" not in attrs and "productName" not in attrs
    log = attrs["modificationLog"]["value"]
    assert [e["field"] for e in log] == ["machine", "hasOperator"]
    assert log[0]["old"] == "ROMA-1" and log[0]["new"] == "ROMA-9"
    assert log[1]["old"] is None and log[1]["new"] == REF
    assert all(e["by"] == "u1" and e["method"] == "manual_correction" and e["reason"] == "wrong sprayer" for e in log)
    url, payload, headers = calls[-1]
    assert url.endswith("/api/modules/cue/tratamientos")
    assert payload["reemplazar"] is True and payload["operation_id"] == OP
    assert "aplicador" not in payload
    assert headers["X-Internal-Service-Secret"] == cb.INTERNAL_SERVICE_SECRET


def test_only_the_equipment_leaves_the_applicator_untouched():
    r, upd, _ = _post({"machine": "ROMA-9", "reason": "x"}, _op())
    assert r.status_code == 200
    attrs = upd.call_args.args[2]
    assert "hasOperator" not in attrs and attrs["machine"]["value"] == [{"idmachine": "ROMA-9"}]


def test_keeps_previous_log_entries():
    prev = {"field": "waterVolume", "by": "sensor"}
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(modificationLog={"value": prev}))
    log = upd.call_args.args[2]["modificationLog"]["value"]
    assert log[0] == prev and len(log) == 2


def test_without_a_record_it_only_corrects():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(record=False))
    assert r.status_code == 200
    assert r.json() == {"operation_id": OP, "corrected": True, "reregistered": False, "registered": False}
    upd.assert_called_once()
    assert calls == []


def test_transition_link_counts_as_a_record():
    entity = _op(record=False, siexRecordRef={"type": "Relationship", "object": "urn:ngsi-ld:AgriPest:acme:op1"})
    r, _, calls = _post({"hasOperator": REF, "reason": "x"}, entity)
    assert r.json()["reregistered"] is True and len(calls) == 1


def test_a_cue_refusal_keeps_the_correction_and_reports_it():
    refusal = {"error": "record_in_submission"}
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(), cue_status=409, cue_payload=refusal)
    assert r.status_code == 200
    body = r.json()
    assert body["corrected"] is True and body["reregistered"] is False
    assert body["cue_status"] == 409 and body["cue_error"] == refusal
    upd.assert_called_once()


def test_a_cue_failure_is_502_after_saving():
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(), cue_status=500, cue_payload={})
    assert r.status_code == 502
    upd.assert_called_once()


def test_plain_user_is_403_before_reading():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), headers=FARMER)
    assert r.status_code == 403
    upd.assert_not_called()
    assert calls == []


def test_reason_is_required():
    r, upd, _ = _post({"hasOperator": REF, "reason": "  "}, _op())
    assert r.status_code == 400
    upd.assert_not_called()


def test_one_field_is_required():
    r, upd, _ = _post({"machine": " ", "reason": "x"}, _op())
    assert r.status_code == 400
    upd.assert_not_called()


def test_free_text_applicator_is_422():
    r, upd, _ = _post({"applicatorRopo": "Ana", "reason": "x"}, _op())
    assert r.status_code == 422 and r.json()["detail"]["code"] == "applicator_needs_master"
    upd.assert_not_called()


def test_invalid_reference_is_422():
    r, upd, _ = _post({"hasOperator": "Ana", "reason": "x"}, _op())
    assert r.status_code == 422 and r.json()["detail"]["code"] == "invalid_operator"
    upd.assert_not_called()


def test_not_completed_or_not_spraying_is_409():
    for entity in (_op(status="incomplete"), _op(op_type="fertilization")):
        r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, entity)
        assert r.status_code == 409 and r.json()["detail"]["code"] == "not_a_completed_spraying"
        upd.assert_not_called()


def test_unknown_operation_is_404():
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, None)
    assert r.status_code == 404
    upd.assert_not_called()
