"""Correct the applicator and equipment of a completed spraying, then rebuild its CUE record."""
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import app.api.cue_bridge as cb
from app.main import app

OP = "urn:ngsi-ld:AgriParcelOperation:acme:op1"
PATH = f"/api/field-operations/cue/operations/{OP}/spray-correction"
H = {"X-User-ID": "u1", "X-Tenant-ID": "acme", "X-User-Roles": "field_manager"}
FARMER = {"X-User-ID": "u2", "X-Tenant-ID": "acme", "X-User-Roles": "Farmer"}
REF = "urn:nkz:cue:acme:aplicador:7"
OLD_REF = "urn:nkz:cue:acme:aplicador:3"
RECORD = "urn:ngsi-ld:AgriPhytosanitary:acme:op1"


def _op(status="completed", op_type="spraying", record=True, machine=None, operator=None, **extra):
    entity = {
        "id": OP, "type": "AgriParcelOperation",
        "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:acme:p1"},
        "operationType": {"value": op_type}, "status": {"value": status},
        "productName": {"value": "Fungicida X"},
        "startedAt": {"value": {"@value": "2026-06-30T08:00:00Z"}},
        "modificationLog": {"value": []},
    }
    if record:
        entity["workRecord"] = {"type": "Relationship", "object": RECORD}
    if machine:
        entity["machine"] = {"type": "Property", "value": {"idmachine": machine}}  # one-item list, collapsed
    if operator:
        entity["hasOperator"] = {"type": "Relationship", "object": operator}
    entity.update(extra)
    return entity


def _state(**over):
    st = {"id": RECORD, "estado": "vigente", "version": 1, "bloqueo_envio": None,
          "validacion_estado": "valido", "aplicador_ref": None, "equipo_roma": None}
    st.update(over)
    return st


class _Resp:
    def __init__(self, status, payload):
        self.status_code, self._p, self.text = status, payload, str(payload)

    def json(self):
        return self._p


KNOWN = {REF, OLD_REF}  # applicators of the fake CUE master


class _NoCheck:
    """A CUE that does not answer the applicator check."""


def _cue(state=(200, None), post=(200, None), post_raises=False, get_raises=False, known=KNOWN):
    calls = []

    class _Client:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def get(self, url, params=None, headers=None):
            calls.append(("GET", url, params, headers))
            if get_raises:
                raise httpx.ConnectTimeout("timeout")
            body = state[1] if state[1] is not None else (
                _state() if state[0] == 200 else {"id": RECORD, "estado": "desconocido"})
            if isinstance(body, dict) and params and "aplicador" in params and not isinstance(known, _NoCheck):
                body = {**body, "aplicador_propuesto_valido": params["aplicador"] in known}
            return _Resp(state[0], body)

        async def post(self, url, json=None, headers=None):
            calls.append(("POST", url, json, headers))
            if post_raises:
                raise httpx.ReadTimeout("timeout")
            return _Resp(post[0], post[1] if post[1] is not None else
                         {"id": RECORD, "validacion_estado": "no_valido", "faltan": []})

    return _Client, calls


def _post(body, entity, headers=H, **cue):
    client_cls, calls = _cue(**cue)
    with patch.object(cb.httpx, "AsyncClient", client_cls), \
         patch("app.orion_ops.get_entity", return_value=entity), \
         patch("app.orion_ops.update_entity_attrs", return_value={}) as upd:
        r = TestClient(app).post(PATH, json=body, headers=headers)
    return r, upd, calls


def _posts(calls):
    return [c for c in calls if c[0] == "POST"]


# --- set or replace, then rebuild ------------------------------------------------------------------

def test_adds_an_absent_applicator_and_rebuilds_the_record():
    r, upd, calls = _post({"hasOperator": REF, "reason": "was missing"}, _op(machine="ROMA-1"),
                          state=(200, _state(equipo_roma="ROMA-1")))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["changed"] == ["hasOperator"] and body["reregistered"] is True
    # The rebuild judges the treatment again: the verdict before and after is returned.
    assert (body["validacion_antes"], body["validacion_despues"]) == ("valido", "no_valido")
    attrs = upd.call_args.args[2]
    assert attrs["hasOperator"] == {"type": "Relationship", "object": REF}
    assert "machine" not in attrs and "status" not in attrs
    [entry] = attrs["modificationLog"]["value"]
    assert (entry["field"], entry["old"], entry["new"]) == ("hasOperator", None, REF)
    assert entry["by"] == "u1" and entry["method"] == "manual_correction" and entry["reason"] == "was missing"
    assert "fields" not in entry
    get, post = calls
    assert get[1].endswith(f"/api/modules/cue/registros/{RECORD}/estado")
    assert post[1].endswith("/api/modules/cue/tratamientos")
    assert post[2]["reemplazar"] is True and post[2]["operation_id"] == OP
    assert "aplicador" not in post[2] and "aplicador_id" not in post[2]
    assert post[3]["X-Internal-Service-Secret"] == cb.INTERNAL_SERVICE_SECRET


def test_replaces_both_in_one_log_entry():
    r, upd, _ = _post({"machine": " ROMA-9 ", "hasOperator": REF, "reason": "wrong sprayer"},
                      _op(machine="ROMA-1", operator=OLD_REF),
                      state=(200, _state(aplicador_ref=OLD_REF, equipo_roma="ROMA-1")))
    assert r.json()["changed"] == ["hasOperator", "machine"] and r.json()["reregistered"] is True
    attrs = upd.call_args.args[2]
    assert attrs["machine"] == {"type": "Property", "value": [{"idmachine": "ROMA-9"}]}
    [entry] = attrs["modificationLog"]["value"]
    assert entry["fields"] == {"hasOperator": {"old": OLD_REF, "new": REF}, "machine": {"old": "ROMA-1", "new": "ROMA-9"}}


def test_keeps_previous_log_entries():
    prev = {"field": "waterVolume", "by": "sensor"}
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(modificationLog={"value": prev}))
    log = upd.call_args.args[2]["modificationLog"]["value"]
    assert log[0] == prev and len(log) == 2


def test_without_a_record_it_only_corrects():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(record=False), state=(404, None))
    assert r.status_code == 200
    assert r.json() == {"operation_id": OP, "changed": ["hasOperator"], "registered": False, "reregistered": False}
    upd.assert_called_once()
    assert _posts(calls) == []


def test_an_unlinked_record_is_found_and_checked_before_writing():
    # The link is written after CUE answers: a record may exist with no workRecord on the operation.
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(record=False),
                          state=(200, _state(bloqueo_envio="firmado")))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "record_in_submission"
    upd.assert_not_called()
    assert calls[0][1].endswith("/registros/" + RECORD + "/estado")


def test_an_applicator_not_in_this_tenants_master_is_refused_nothing_written():
    for ref in ("urn:nkz:cue:other:aplicador:5", "urn:nkz:cue:acme:aplicador:999"):
        r, upd, calls = _post({"hasOperator": ref, "reason": "x"}, _op())
        assert r.status_code == 422 and r.json()["detail"]["code"] == "applicator_not_in_master", ref
        upd.assert_not_called()
        assert _posts(calls) == []
        assert calls[0][2] == {"aplicador": ref}


def test_cue_must_answer_the_applicator_check():
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(), known=_NoCheck())
    assert r.status_code == 502 and r.json()["detail"]["code"] == "cue_unavailable"
    upd.assert_not_called()


def test_an_incomplete_record_state_fails_closed():
    # A CUE older than the correction contract does not say whether a submission holds the record.
    old = {"id": RECORD, "estado": "vigente", "version": 1}
    r, upd, calls = _post({"machine": "ROMA-2", "reason": "x"}, _op(), state=(200, old))
    assert r.status_code == 502 and r.json()["detail"]["code"] == "cue_unavailable"
    upd.assert_not_called()
    assert _posts(calls) == []


SAME = (200, {"id": RECORD, "sin_cambios": True})  # CUE finds nothing to rebuild and keeps the version


def test_repeats_converge_when_cue_keeps_its_own_applicator():
    # The operation names none; CUE keeps the one its row holds: that is not a lag.
    r, upd, calls = _post({"machine": "ROMA-1", "reason": "x"}, _op(machine="ROMA-1"),
                          state=(200, _state(aplicador_ref=OLD_REF, equipo_roma="ROMA-1")), post=SAME)
    assert r.json() == {"operation_id": OP, "changed": [], "registered": True, "reregistered": False}
    upd.assert_not_called()


def test_legacy_equipment_names_count_as_the_stored_equipment():
    entity = _op(equipmentRoma={"type": "Property", "value": "ROMA-L"})
    r, upd, calls = _post({"machine": "ROMA-L", "reason": "x"}, entity,
                          state=(200, _state(equipo_roma="ROMA-L")), post=SAME)
    assert r.json()["changed"] == [] and r.json()["reregistered"] is False
    upd.assert_not_called()
    r, upd, _ = _post({"machine": "ROMA-2", "reason": "x"}, entity, state=(200, _state(equipo_roma="ROMA-L")))
    log = upd.call_args[0][2]["modificationLog"]["value"][-1]
    assert (log["old"], log["new"]) == ("ROMA-L", "ROMA-2")


def test_a_record_of_another_operation_is_refused():
    r, upd, _ = _post({"machine": "ROMA-2", "reason": "x"}, _op(),
                      state=(200, _state(operation_id="urn:ngsi-ld:AgriParcelOperation:acme:other")))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "record_mismatch"
    upd.assert_not_called()


def test_a_record_cue_does_not_know_is_no_record():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), state=(404, {"estado": "desconocido"}))
    assert r.json()["registered"] is False and r.json()["reregistered"] is False
    upd.assert_called_once()
    assert _posts(calls) == []


# --- idempotency -----------------------------------------------------------------------------------

def test_same_values_and_a_matching_record_change_nothing():
    r, upd, calls = _post({"hasOperator": REF, "machine": "ROMA-1", "reason": "x"}, _op(machine="ROMA-1", operator=REF),
                          state=(200, _state(aplicador_ref=REF, equipo_roma="ROMA-1")), post=SAME)
    assert r.status_code == 200
    assert r.json() == {"operation_id": OP, "changed": [], "registered": True, "reregistered": False}
    upd.assert_not_called()
    [post] = _posts(calls)  # CUE decides, under its lock
    assert (post[2]["motivo"], post[2]["usuario"]) == ("x", "u1")


def test_same_values_but_a_lagging_record_rebuild_it_only():
    # A previous rebuild failed: the operation holds the correction, the record does not.
    r, upd, calls = _post({"hasOperator": REF, "reason": "retry"}, _op(machine="ROMA-1", operator=REF),
                          state=(200, _state(aplicador_ref=None, equipo_roma="ROMA-1")))
    assert r.json()["changed"] == [] and r.json()["reregistered"] is True
    upd.assert_not_called()
    assert len(_posts(calls)) == 1


# --- refused before any write ----------------------------------------------------------------------

def test_a_withdrawn_record_is_refused_nothing_written():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), state=(200, _state(estado="anulado")))
    assert r.status_code == 409 and r.json()["detail"]["code"] == "record_withdrawn"
    upd.assert_not_called()
    assert _posts(calls) == []


def test_a_record_held_by_a_submission_is_refused_nothing_written():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), state=(200, _state(bloqueo_envio="firmado")))
    assert r.status_code == 409
    assert r.json()["detail"]["code"] == "record_in_submission" and r.json()["detail"]["estado_envio"] == "firmado"
    upd.assert_not_called()
    assert _posts(calls) == []


def test_cue_unreachable_before_writing_is_502_nothing_written():
    for cue in ({"get_raises": True}, {"state": (503, {})}):
        r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), **cue)
        assert r.status_code == 502 and r.json()["detail"]["code"] == "cue_unavailable"
        upd.assert_not_called()
        assert _posts(calls) == []


# --- the rebuild fails after the correction is saved -----------------------------------------------

def test_a_cue_refusal_of_the_rebuild_keeps_the_correction_and_says_why():
    refusal = {"error": "operation_date_missing"}
    r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(), post=(422, refusal))
    assert r.status_code == 200
    body = r.json()
    assert body["reregistered"] is False and body["cue_status"] == 422 and body["cue_error"] == refusal
    upd.assert_called_once()


def test_a_transient_rebuild_failure_asks_for_a_retry():
    for cue in ({"post": (500, {})}, {"post_raises": True}):
        r, upd, _ = _post({"hasOperator": REF, "reason": "x"}, _op(), **cue)
        assert r.status_code == 200
        assert r.json()["reregistered"] is False and r.json()["retry"] is True
        upd.assert_called_once()


# --- the bridge body is otherwise unchanged --------------------------------------------------------

def test_the_record_body_no_longer_carries_the_recording_user():
    entity = _op(operator=REF)
    entity["operator"] = {"type": "Property", "value": "6f1c2a9e-0000-4000-8000-000000000001"}
    payload = cb._build_siex_payload(entity)
    assert "aplicador" not in payload
    assert set(payload) == {"operation_id", "parcela_id", "nombre", "producto_ropo", "dosis", "unidad_dosis", "plaga",
                            "equipo", "fecha", "validar", "metodo_aplicacion", "velocidad_viento", "observaciones"}


# --- refusals of the request -----------------------------------------------------------------------

def test_plain_user_is_403_before_reading():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(), headers=FARMER)
    assert r.status_code == 403
    upd.assert_not_called()
    assert calls == []


def test_reason_is_required():
    r, upd, _ = _post({"hasOperator": REF, "reason": "  "}, _op())
    assert r.status_code == 400
    upd.assert_not_called()


def test_empty_never_removes():
    r, upd, _ = _post({"machine": " ", "hasOperator": "", "reason": "x"}, _op(machine="ROMA-1", operator=REF))
    assert r.status_code == 200 and r.json()["changed"] == []
    upd.assert_not_called()


def test_a_reason_too_long_is_refused():
    r, upd, calls = _post({"hasOperator": REF, "reason": "x" * 301}, _op())
    assert r.status_code == 422 and calls == []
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


def test_a_legacy_record_link_is_refused_nothing_written():
    entity = _op(record=False, siexRecordRef={"type": "Relationship", "object": "urn:ngsi-ld:AgriPest:acme:op1"})
    r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, entity)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "legacy_record_link"
    upd.assert_not_called()
    assert calls == []


def test_a_rebuild_never_drops_the_recorded_applicator_for_an_unknown_one():
    unknown = "urn:nkz:cue:acme:aplicador:999"
    r, upd, calls = _post({"machine": "ROMA-2", "reason": "x"}, _op(machine="ROMA-1", operator=unknown),
                          state=(200, _state(aplicador_ref=OLD_REF, equipo_roma="ROMA-1")))
    assert r.status_code == 422 and r.json()["detail"]["code"] == "applicator_not_in_master"
    upd.assert_not_called()
    assert _posts(calls) == []
    # Another tenant's form: CUE keeps the recorded one, so the correction goes ahead.
    r, upd, calls = _post({"machine": "ROMA-2", "reason": "x"},
                          _op(machine="ROMA-1", operator="urn:nkz:cue:other:aplicador:5"),
                          state=(200, _state(aplicador_ref=OLD_REF, equipo_roma="ROMA-1")))
    assert r.json()["reregistered"] is True


def test_legacy_equipment_is_read_exactly_as_cue_reads_it():
    for extra, recorded in ((dict(equipmentRoma={"type": "Property", "value": 12345}), "12345"),
                            (dict(equipmentRoma={"type": "Property", "value": " "},
                                  equipmentRef={"type": "Property", "value": "ROMA-R"}), " ")):
        r, upd, calls = _post({"hasOperator": REF, "reason": "x"}, _op(operator=REF, **extra),
                              state=(200, _state(aplicador_ref=REF, equipo_roma=recorded)), post=SAME)
        assert r.json()["changed"] == [], extra
