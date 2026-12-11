"""Assess a completed spraying: efficacy and remarks, on it and on its CUE record."""
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import app.api.cue_bridge as cb
from app.api.operations import _spray_fields
from app.main import app
from app.services.record_types import RecordError, build_attrs
from tests.test_spray_correction import FARMER, H, OP, _cue, _NoCheck, _op, _posts, _state

PATH = f"/api/field-operations/cue/operations/{OP}/spray-assessment"
GONE = "urn:nkz:cue:acme:aplicador:99"


def _send(body, entity=None, headers=H, **cue):
    entity = entity or _op()
    client_cls, calls = _cue(**cue)
    with patch.object(cb.httpx, "AsyncClient", client_cls), \
         patch("app.orion_ops.get_entity", return_value=entity), \
         patch("app.orion_ops.update_entity_attrs", return_value={}) as upd:
        r = TestClient(app).post(PATH, json=body, headers=headers)
    return r, upd, calls


def test_it_is_written_logged_and_taken_to_the_record_without_a_reason():
    r, upd, calls = _send({"efficacy": "good", "notes": "  few weeds left "})
    assert r.status_code == 200 and r.json()["changed"] == ["efficacy", "notes"] and r.json()["reregistered"] is True
    attrs = upd.call_args.args[2]
    assert attrs["efficacy"]["value"] == "good" and attrs["notes"]["value"] == "few weeds left"
    [entry] = attrs["modificationLog"]["value"]
    assert entry["method"] == "assessment" and entry["by"] == "u1" and entry["fields"]["efficacy"] == {"old": None, "new": "good"}
    assert set(attrs) == {"efficacy", "notes", "modificationLog"}
    [post] = _posts(calls)
    # Only the operation and who: CUE reads the two values, nothing else of the operation goes.
    assert post[1].endswith("/api/modules/cue/tratamientos/valoracion") and post[2] == {"operation_id": OP, "usuario": "u1"}


def test_whoever_may_complete_may_assess_whoever_recorded_it():
    for operator in ("u2", "somebody-else", None):
        entity = _op(**({"operator": {"value": operator}} if operator else {}))
        r, upd, _ = _send({"efficacy": "poor"}, entity, FARMER)
        assert r.status_code == 200
        upd.assert_called_once()


def test_one_value_leaves_the_other_alone_and_the_same_one_only_repairs_the_record():
    r, upd, calls = _send({"efficacy": "fair"}, _op(efficacy={"value": "good"}, notes={"value": "n"}))
    assert r.json()["changed"] == ["efficacy"] and "notes" not in upd.call_args.args[2]
    r, upd, calls = _send({"efficacy": "good"}, _op(efficacy={"value": "good"}))
    upd.assert_not_called()
    assert r.json()["changed"] == [] and len(_posts(calls)) == 1


@pytest.mark.parametrize("body,status,code", [
    ({"efficacy": "excellent"}, 422, "invalid_efficacy"), ({"efficacy": ["good"]}, 422, "invalid_efficacy"),
    ({"notes": "x" * 501}, 422, "invalid_notes"), ({}, 422, "missing_fields"), ({"notes": " "}, 422, "missing_fields")])
def test_a_wrong_value_is_refused(body, status, code):
    r, upd, calls = _send(body)
    assert (r.status_code, r.json()["detail"]["code"]) == (status, code)
    upd.assert_not_called()
    assert calls == []


@pytest.mark.parametrize("entity,cue,status,code", [
    (_op(status="incomplete"), {}, 409, "not_a_completed_spraying"),
    (_op(op_type="fertilization"), {}, 409, "not_a_completed_spraying"),
    (_op(), {"state": (200, _state(estado="anulado"))}, 409, "record_withdrawn"),
    (_op(), {"state": (200, _state(bloqueo_envio="enviado"))}, 409, "record_in_submission"),
    (_op(), {"state": (200, _state(operation_id="urn:other"))}, 409, "record_mismatch"),
    (_op(), {"state": (200, {"id": "x", "estado": "vigente"})}, 502, "cue_unavailable"),
    (_op(), {"get_raises": True}, 502, None),
    (_op(record=False, siexRecordRef={"type": "Relationship", "object": "urn:old"}), {}, 409, "legacy_record_link"),
])
def test_nothing_is_written_when_the_record_could_not_follow(entity, cue, status, code):
    r, upd, calls = _send({"efficacy": "good"}, entity, **cue)
    assert r.status_code == status, r.text
    if code:
        assert r.json()["detail"]["code"] == code
    upd.assert_not_called()
    assert _posts(calls) == []


def test_without_a_record_it_is_only_written():
    r, upd, calls = _send({"efficacy": "good"}, _op(record=False), state=(404, None))
    assert r.json()["registered"] is False and r.json()["reregistered"] is False
    upd.assert_called_once()
    assert _posts(calls) == []


def test_an_applicator_gone_from_the_master_does_not_stop_it():
    r, upd, calls = _send({"efficacy": "good"}, _op(operator=GONE),
                          state=(200, _state(aplicador_ref="urn:nkz:cue:acme:aplicador:3")), known=_NoCheck())
    assert r.json()["reregistered"] is True and len(_posts(calls)) == 1


@pytest.mark.parametrize("cue", [{"post_raises": True}, {"post": (502, {"error": "broker_write_failed"})}])
def test_a_record_that_failed_is_said_and_saving_again_retries_it(cue):
    r, _, _ = _send({"efficacy": "good"}, **cue)
    assert r.json()["changed"] == ["efficacy"] and r.json()["retry"] is True
    r, upd, calls = _send({"efficacy": "good"}, _op(efficacy={"value": "good"}))
    upd.assert_not_called()
    assert len(_posts(calls)) == 1 and r.json()["reregistered"] is True


def test_an_older_cue_without_it_is_said():
    r, _, _ = _send({"efficacy": "good"}, post=(404, {"error": "not found"}))
    assert r.json()["reregistered"] is False and r.json()["cue_status"] == 404


def test_a_cue_that_times_out_is_said():
    r, _, _ = _send({"efficacy": "good"}, post_raises=True)
    assert r.status_code == 200 and r.json()["retry"] is True


# --- the forms that record and complete a spraying ---------------------------------------------------

def test_the_record_takes_them_and_refuses_another_grade():
    spray = {"productName": "P", "productRate": 1}
    attrs = build_attrs("spraying", {**spray, "efficacy": "fair", "notes": "n"})
    assert (attrs["efficacy"], attrs["notes"]) == ("fair", "n")
    with pytest.raises(RecordError) as e:
        build_attrs("spraying", {**spray, "efficacy": "9/10"})
    assert e.value.code == "invalid_efficacy"


def test_the_completion_takes_them_under_one_name_only():
    body = {"efficacy": "good", "notes": " n ", "nkz:efficacy": "excellent"}
    _spray_fields(body, "acme")
    assert body == {"efficacy": "good", "notes": "n"}
    with pytest.raises(HTTPException) as e:
        _spray_fields({"efficacy": "excellent"}, "acme")
    assert e.value.detail["code"] == "invalid_efficacy"
