"""Correct the product, dose, pest, area, day, time, stage and crop of a completed spraying."""
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

import app.api.cue_bridge as cb
from app.main import app
from tests.test_spray_correction import H, OP, PATH, _cue, _op, _posts, _state

PARCEL = {"id": "urn:ngsi-ld:AgriParcel:acme:p1", "timeZone": {"type": "Property", "value": "Europe/Madrid"}}
WHEAT, OATS = "urn:ngsi-ld:AgriCrop:acme:wheat", "urn:ngsi-ld:AgriCrop:acme:oats"


def _stamp(iso):
    return {"type": "Property", "value": {"@type": "DateTime", "@value": iso}}


def _full(crop=WHEAT, user_time=False, **extra):
    attrs = dict(productName={"value": "Old"}, productRegistryRef={"value": "ES-1"}, productRate={"value": 2},
                 productRateUnit={"value": "L/ha"}, treatedAreaHa={"value": 3.5},
                 startedAt=_stamp("2026-06-30T08:00:00Z" if user_time else "2026-06-30T12:00:00Z"),
                 endedAt=_stamp("2026-06-30T12:00:00Z"))
    if user_time:
        attrs["timeSource"] = {"value": "user"}
    if crop:
        attrs["hasAgriCrop"] = {"type": "Relationship", "object": crop}
    attrs.update(extra)
    return _op(**attrs)


def _send(body, entity=None, standing=(WHEAT,), parcel=PARCEL, crops_fail=False, **cue):
    entity = entity or _full()
    client_cls, calls = _cue(**cue)
    load = AsyncMock(side_effect=RuntimeError("down")) if crops_fail else AsyncMock(return_value=(parcel, [], []))
    with patch.object(cb.httpx, "AsyncClient", client_cls), \
         patch("app.orion_ops.get_entity", side_effect=lambda t, i: entity if i == OP else parcel), \
         patch.object(cb, "load_crop_data", load), patch.object(cb, "OrionClient", lambda *a, **k: AsyncMock()), \
         patch.object(cb, "standing_cycles", return_value=[SimpleNamespace(crop_id=c) for c in standing]), \
         patch("app.orion_ops.update_entity_attrs", return_value={}) as upd:
        r = TestClient(app).post(PATH, json={"reason": "typo", **body}, headers=H)
    return r, upd, calls


def _written(upd):
    return upd.call_args.args[2]


def _refused(r, upd, calls, code):
    assert r.json()["detail"]["code"] == code, r.text
    upd.assert_not_called()
    assert _posts(calls) == []


def test_each_plain_field_is_written_logged_and_rebuilt():
    r, upd, calls = _send({"productName": "New", "productRegistryRef": "ES-2", "productRate": "1,5",
                           "productRateUnit": "kg/ha", "target": "Aphids", "treatedAreaHa": 2, "phenologicalStage": "7"})
    assert r.status_code == 200, r.text
    assert r.json()["changed"] == ["phenologicalStage", "productName", "productRate", "productRateUnit",
                                   "productRegistryRef", "target", "treatedAreaHa"]
    attrs = _written(upd)
    assert {k: attrs[k]["value"] for k in ("productName", "productRate", "productRateUnit", "target", "treatedAreaHa",
                                           "phenologicalStage")} == {
        "productName": "New", "productRate": 1.5, "productRateUnit": "kg/ha", "target": "Aphids", "treatedAreaHa": 2.0,
        "phenologicalStage": "07"}
    [entry] = attrs["modificationLog"]["value"]
    assert entry["fields"]["productRate"] == {"old": 2, "new": 1.5} and entry["reason"] == "typo"
    assert not {"startedAt", "endedAt", "hasAgriCrop", "hasAgriParcel"} & set(attrs)
    [post] = _posts(calls)
    assert post[2]["motivo"] == "typo" and post[2]["usuario"] == "u1"


def test_the_same_values_are_no_change():
    r, upd, _ = _send({"productRate": "2", "productRateUnit": "L/ha", "treatedAreaHa": "3,5", "date": "2026-06-30",
                       "crop_id": WHEAT})
    assert r.json()["changed"] == []
    upd.assert_not_called()


@pytest.mark.parametrize("body,code", [
    ({"productName": "New"}, "fields_go_together"), ({"productRegistryRef": "ES-2"}, "fields_go_together"),
    ({"productRate": 1}, "fields_go_together"), ({"productRateUnit": "L/ha"}, "fields_go_together"),
    ({"productRate": 1, "productRateUnit": "drops"}, "invalid_unit"), ({"treatedAreaHa": -1}, "invalid_number"),
    ({"phenologicalStage": "100"}, "invalid_phenological_stage"), ({"date": "30/06/2026"}, "invalid_date"),
    ({"startTime": "25:00"}, "invalid_start_time"), ({"date": "2999-01-01"}, "future_date"),
    ({"startTime": "10:00", "date": "2999-01-01"}, "future_date"), ({"crop_id": OATS}, "crop_not_standing"),
])
def test_a_value_recording_would_refuse_is_refused_nothing_written(body, code):
    _refused(*_send(body), code)


# --- the day and the start time ---------------------------------------------------------------------

def test_moving_the_day_keeps_a_default_stamp_a_default_stamp():
    r, upd, _ = _send({"date": "2026-06-20"}, _full(workOrder={"value": "REG-2026-06-30"}))
    attrs = _written(upd)
    assert attrs["startedAt"] == attrs["endedAt"] == _stamp("2026-06-20T12:00:00Z")
    assert "timeSource" not in attrs and attrs["workOrder"]["value"] == "REG-2026-06-20"
    assert r.json()["changed"] == ["date"]


def test_moving_the_day_keeps_the_start_time_the_user_gave():
    _, upd, _ = _send({"date": "2026-01-20"}, _full(user_time=True))  # 10:00 in Madrid, summer -> winter
    attrs = _written(upd)
    assert attrs["startedAt"] == _stamp("2026-01-20T09:00:00Z") and attrs["endedAt"] == _stamp("2026-01-20T12:00:00Z")


def test_a_start_time_alone():
    r, upd, _ = _send({"startTime": "19:30"})
    attrs = _written(upd)
    assert attrs["startedAt"] == _stamp("2026-06-30T17:30:00Z") and attrs["timeSource"]["value"] == "user"
    assert r.json()["changed"] == ["startTime"]


def test_a_start_time_needs_the_parcel_zone():
    no_zone = {"id": PARCEL["id"]}
    _refused(*_send({"startTime": "19:30"}, parcel=no_zone), "parcel_timezone_missing")
    # A stored one that cannot be read in the parcel's zone never becomes noon under the user's name.
    _refused(*_send({"date": "2026-06-20"}, _full(user_time=True), parcel=no_zone), "parcel_timezone_missing")


def test_an_unreadable_parcel_or_crops_write_nothing():
    _refused(*_send({"date": "2026-06-20"}, parcel=None), "crop_data_unavailable")
    _refused(*_send({"date": "2026-06-20"}, crops_fail=True), "crop_data_unavailable")


# --- the crop ---------------------------------------------------------------------------------------

def test_a_crop_that_still_stands_stays_when_the_day_moves():
    r, upd, _ = _send({"date": "2026-06-20"}, standing=(WHEAT, OATS))
    assert r.status_code == 200 and "hasAgriCrop" not in _written(upd)


def test_the_new_days_crop_is_offered_never_taken():
    _refused(*_send({"date": "2026-06-20"}, standing=(OATS,)), "crop_not_standing")
    _, upd, _ = _send({"date": "2026-06-20", "crop_id": OATS}, standing=(OATS,))
    assert _written(upd)["hasAgriCrop"] == {"type": "Relationship", "object": OATS}


def test_a_crop_and_a_day_with_none_is_refused():
    _refused(*_send({"date": "2026-06-20"}, standing=()), "no_crop_that_day")
    alias = _full(crop=None, refAgriCrop={"type": "Relationship", "object": WHEAT})  # the broker's legacy alias
    _refused(*_send({"date": "2026-06-20"}, alias, standing=()), "no_crop_that_day")


@pytest.mark.parametrize("standing", [(), (OATS,)])
def test_without_a_crop_the_day_moves_and_none_is_taken(standing):
    r, upd, _ = _send({"date": "2026-06-20"}, _full(crop=None), standing=standing)
    assert r.status_code == 200 and "hasAgriCrop" not in _written(upd)


def test_without_a_crop_the_one_standing_can_be_chosen():
    _, upd, _ = _send({"date": "2026-06-20", "crop_id": OATS}, _full(crop=None), standing=(OATS,))
    assert _written(upd)["hasAgriCrop"]["object"] == OATS


def test_correcting_something_else_never_judges_the_crop():
    r, upd, _ = _send({"treatedAreaHa": 1}, standing=(), crops_fail=True)
    assert r.status_code == 200 and r.json()["changed"] == ["treatedAreaHa"]


# --- the record -------------------------------------------------------------------------------------

def test_without_a_record_no_link_is_made():
    entity = _full()
    del entity["workRecord"]
    r, upd, calls = _send({"treatedAreaHa": 1}, entity, state=(404, None))
    assert r.json()["registered"] is False and "workRecord" not in _written(upd) and _posts(calls) == []


def test_a_frozen_record_writes_nothing():
    _refused(*_send({"treatedAreaHa": 1}, state=(200, _state(bloqueo_envio="firmado"))), "record_in_submission")
    _refused(*_send({"treatedAreaHa": 1}, state=(200, _state(estado="anulado"))), "record_withdrawn")
    _refused(*_send({"treatedAreaHa": 1}, get_raises=True), "cue_unavailable")


def test_a_failed_rebuild_is_repaired_by_saving_again():
    r, _, _ = _send({"treatedAreaHa": 1}, post=(500, {}))
    assert r.json()["retry"] is True
    r, upd, calls = _send({})
    assert r.json()["reregistered"] is True and len(_posts(calls)) == 1
    upd.assert_not_called()
