"""Spraying fields of the legal register (Reg. (EU) 2023/564): start time, BBCH and the treated crop."""
from datetime import date, datetime, time, timezone
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

from app.api import record as route
from app.main import app
from app.services import spray_time
from app.services.spray_time import (
    SprayTimeError, local_name, operation_day, parcel_zone, parse_start_time, start_instants, strip_terms,
)
from zoneinfo import ZoneInfo

from .test_record_api import ACTIVE, FakeOrion, H, P, URL, _CropFail, _fact, env  # noqa: F401 — fixture

MADRID = parcel_zone({"timeZone": "Europe/Madrid"})
OTHER = {**ACTIVE, "id": "urn:ngsi-ld:AgriCrop:t:p1:b", "species": "HORVX"}
COVER = {**ACTIVE, "id": "urn:ngsi-ld:AgriCrop:t:p1:c", "species": "VICSA", "cropRole": "cover_crop"}


def _code(resp):
    return resp.json()["detail"]["code"]


# ── spray_time ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("raw,expected", [("08:30", time(8, 30)), (" 23:59 ", time(23, 59)), ("00:00", time(0, 0)),
                                          (None, None), ("", None), ("  ", None)])
def test_start_time_parses_hh_mm(raw, expected):
    assert parse_start_time(raw) == expected


@pytest.mark.parametrize("raw", ["8:30", "24:00", "12:60", "08:30:00", "0830", 830, True, ["08:30"]])
def test_start_time_refuses_anything_else(raw):
    with pytest.raises(SprayTimeError) as exc:
        parse_start_time(raw)
    assert exc.value.code == "invalid_start_time" and exc.value.status == 422


def test_morning_start_keeps_the_noon_end_of_the_day():
    assert start_instants(date(2026, 11, 10), time(8, 30), MADRID) == ("2026-11-10T07:30:00Z", "2026-11-10T12:00:00Z")


def test_afternoon_start_moves_the_end_so_it_never_precedes_the_start():
    assert start_instants(date(2026, 11, 10), time(15, 0), MADRID) == ("2026-11-10T14:00:00Z", "2026-11-10T14:00:00Z")


def test_start_after_local_midnight_is_the_previous_utc_day_but_the_end_keeps_the_local_day():
    started, ended = start_instants(date(2026, 6, 30), time(0, 30), MADRID)
    assert started == "2026-06-29T22:30:00Z" and ended[:10] == "2026-06-30"


def test_start_in_the_future_is_refused():
    now = datetime(2026, 11, 10, 7, 0, tzinfo=timezone.utc)
    with pytest.raises(SprayTimeError) as exc:
        start_instants(date(2026, 11, 10), time(8, 30), MADRID, now=now)
    assert exc.value.code == "future_date" and exc.value.status == 409


@pytest.mark.parametrize("parcel", [{"timeZone": "Europe/Madrid"},
                                    {"timeZone": {"type": "Property", "value": "Europe/Madrid"}},
                                    {"https://nkz-os.org/ns/timeZone": {"type": "Property", "value": "Europe/Madrid"}}])
def test_parcel_zone_reads_every_spelling(parcel):
    assert parcel_zone(parcel).key == "Europe/Madrid"


@pytest.mark.parametrize("parcel,code", [({}, "parcel_timezone_missing"), (None, "parcel_timezone_missing"),
                                         ({"timeZone": ""}, "parcel_timezone_missing"),
                                         ({"timeZone": "Mars/Olympus"}, "parcel_timezone_invalid")])
def test_parcel_zone_never_defaults_to_utc(parcel, code):
    with pytest.raises(SprayTimeError) as exc:
        parcel_zone(parcel)
    assert exc.value.code == code


# ── POST /operations/record (spraying) ────────────────────────────────────────

def _spray(**kw):
    return _fact("spraying", productName="X", productRate=2, **kw)


def _zoned(crops=(), zone="Europe/Madrid"):
    orion = FakeOrion(list(crops))
    if zone:
        orion.parcel["timeZone"] = zone
    return orion


def test_spraying_with_start_time_is_stored_in_utc_and_marked_user(env):
    env["orion"] = _zoned()
    r = TestClient(app).post(URL, headers=H, json=_spray(startTime="08:30"))
    assert r.status_code == 201, r.text
    kw = env["created"][0][1]
    assert kw["startedAt"] == "2026-11-10T07:30:00Z" and kw["endedAt"] == "2026-11-10T12:00:00Z"
    assert kw["timeSource"] == "user"
    assert r.json()["timeSource"] == "user" and r.json()["startedAt"] == "2026-11-10T07:30:00Z"


def test_spraying_without_start_time_has_no_mark_and_keeps_the_noon_stamp(env):
    env["orion"] = _zoned()
    r = TestClient(app).post(URL, headers=H, json=_spray(timeSource="user"))  # a client value is not stored
    assert r.status_code == 201, r.text
    kw = env["created"][0][1]
    assert "timeSource" not in kw
    assert kw["startedAt"] == kw["endedAt"] == "2026-11-10T12:00:00Z"
    assert "timeSource" not in r.json()


@pytest.mark.parametrize("zone,code", [(None, "parcel_timezone_missing"), ("Nowhere/Land", "parcel_timezone_invalid")])
def test_start_time_needs_a_usable_parcel_zone_and_nothing_is_written(env, zone, code):
    env["orion"] = _zoned(zone=zone)
    r = TestClient(app).post(URL, headers=H, json=_spray(startTime="08:30"))
    assert r.status_code == 422 and _code(r) == code
    assert env["created"] == []


def test_spraying_without_start_time_needs_no_zone(env):
    env["orion"] = _zoned(zone=None)
    r = TestClient(app).post(URL, headers=H, json=_spray())
    assert r.status_code == 201, r.text


def test_malformed_start_time_is_refused_before_any_read(env):
    env["orion"] = _zoned()
    r = TestClient(app).post(URL, headers=H, json=_spray(startTime="8h30"))
    assert r.status_code == 422 and _code(r) == "invalid_start_time"
    assert env["created"] == [] and env["orion"].gets == []


def test_start_time_is_ignored_outside_spraying(env):
    env["orion"] = _zoned(zone=None)
    r = TestClient(app).post(URL, headers=H, json=_fact("irrigation", waterPerHectare=15000, startTime="08:30"))
    assert r.status_code == 201, r.text
    assert "timeSource" not in env["created"][0][1]


def test_spraying_keeps_the_bbch_stage(env):
    env["orion"] = _zoned()
    r = TestClient(app).post(URL, headers=H, json=_spray(phenologicalStage="7"))
    assert r.status_code == 201 and env["created"][0][1]["phenologicalStage"] == "07"
    assert r.json()["phenologicalStage"] == "07"


def test_spraying_refuses_a_stage_that_is_not_bbch(env):
    env["orion"] = _zoned()
    r = TestClient(app).post(URL, headers=H, json=_spray(phenologicalStage="100"))
    assert r.status_code == 422 and _code(r) == "invalid_phenological_stage"
    assert env["created"] == []


def test_single_standing_crop_is_linked_without_a_choice(env):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).post(URL, headers=H, json=_spray())
    assert r.status_code == 201 and env["created"][0][1]["crop_id"] == ACTIVE["id"]


def test_chosen_standing_crop_is_linked(env):
    env["orion"] = _zoned([ACTIVE, COVER])
    r = TestClient(app).post(URL, headers=H, json=_spray(crop_id=COVER["id"]))
    assert r.status_code == 201, r.text
    assert env["created"][0][1]["crop_id"] == COVER["id"] and r.json()["crop_id"] == COVER["id"]


@pytest.mark.parametrize("chosen", ["urn:ngsi-ld:AgriCrop:t:p1:nope", 7])
def test_chosen_crop_that_does_not_stand_is_refused_and_nothing_written(env, chosen):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).post(URL, headers=H, json=_spray(crop_id=chosen))
    assert r.status_code == 422 and _code(r) == "crop_not_standing"
    assert env["created"] == []


def test_several_standing_crops_without_a_choice_store_no_crop(env):
    env["orion"] = _zoned([ACTIVE, OTHER])
    r = TestClient(app).post(URL, headers=H, json=_spray())
    assert r.status_code == 201, r.text
    assert "crop_id" not in env["created"][0][1] and r.json()["crop_id"] is None


def test_chosen_crop_with_unreadable_crops_is_503_and_nothing_written(env):
    env["orion"] = _CropFail([])
    r = TestClient(app).post(URL, headers=H, json=_spray(crop_id=ACTIVE["id"]))
    assert r.status_code == 503 and _code(r) == "crop_data_unavailable"
    assert env["created"] == []


def test_unreadable_crops_without_a_choice_still_record(env):
    env["orion"] = _CropFail([])
    r = TestClient(app).post(URL, headers=H, json=_spray())
    assert r.status_code == 201 and "crop_id" not in env["created"][0][1]


def test_stored_view_takes_the_day_from_ended_at():
    view = route._stored_view({"id": "x", "operationType": {"value": "spraying"},
                               "startedAt": {"value": {"@value": "2026-06-29T22:30:00Z"}},
                               "endedAt": {"value": {"@value": "2026-06-30T12:00:00Z"}}})
    assert view["date"] == "2026-06-30"


# ── GET /parcels/{id}/standing-crops ─────────────────────────────────────────

def test_standing_crops_lists_the_crops_of_the_day_and_the_zone(env):
    env["orion"] = _zoned([ACTIVE, COVER])
    r = TestClient(app).get(f"/api/field-operations/parcels/{P}/standing-crops", headers=H, params={"date": "2026-11-10"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["date"] == "2026-11-10" and body["timeZone"] == "Europe/Madrid"
    assert {c["crop_id"] for c in body["crops"]} == {ACTIVE["id"], COVER["id"]}


def test_standing_crops_before_sowing_is_empty_and_zone_null_when_unset(env):
    env["orion"] = _zoned([ACTIVE], zone=None)
    r = TestClient(app).get(f"/api/field-operations/parcels/{P}/standing-crops", headers=H, params={"date": "2026-09-01"})
    assert r.status_code == 200 and r.json() == {"date": "2026-09-01", "timeZone": None, "crops": []}


@pytest.mark.parametrize("params,code", [({"date": "10/11/2026"}, "invalid_date")])
def test_standing_crops_refuses_a_bad_date(env, params, code):
    env["orion"] = _zoned([ACTIVE])
    r = TestClient(app).get(f"/api/field-operations/parcels/{P}/standing-crops", headers=H, params=params)
    assert r.status_code == 422 and _code(r) == code


def test_standing_crops_with_unreadable_crops_is_503(env):
    env["orion"] = _CropFail([])
    r = TestClient(app).get(f"/api/field-operations/parcels/{P}/standing-crops", headers=H)
    assert r.status_code == 503


# ── POST /operations/{id}/complete (spraying) ────────────────────────────────

OP_ID = "urn:ngsi-ld:AgriParcelOperation:t1:spray"
OPS_H = {"X-User-ID": "u1", "X-Tenant-ID": "tenant-1", "X-User-Roles": "field_manager"}
COMPLETE = f"/api/field-operations/operations/{OP_ID}/complete"


def _op(**links):
    return {"id": OP_ID, "type": "AgriParcelOperation",
            "status": {"type": "Property", "value": "incomplete"},
            "operationType": {"type": "Property", "value": "spraying"},
            "productName": {"type": "Property", "value": "X"},
            "productRate": {"type": "Property", "value": 2},
            "hasAgriParcel": {"type": "Relationship", "object": P},
            "startedAt": {"type": "Property", "value": {"@type": "DateTime", "@value": "2026-11-10T07:41:12Z"}},
            **links}


class _Client:
    def __init__(self, *a, **kw):
        pass

    async def close(self):
        pass


@pytest.fixture
def ops(monkeypatch):
    state = {"parcel": {"id": P, "timeZone": {"type": "Property", "value": "Europe/Madrid"}},
             "entity": _op(), "crops": [ACTIVE], "loads": 0, "load_fails": False}

    def get_entity(tenant, eid):
        return state["entity"] if eid == OP_ID else state["parcel"]

    async def load(client, parcel_urn):
        state["loads"] += 1
        if state["load_fails"]:
            raise httpx.ConnectError("down")
        return state["parcel"], state["crops"], []

    monkeypatch.setattr("app.api.operations.get_entity", get_entity)
    monkeypatch.setattr("app.api.operations.load_crop_data", load)
    monkeypatch.setattr("app.api.operations.OrionClient", _Client)
    with patch("app.api.operations.complete_operation", return_value={}) as done:
        state["complete"] = done
        yield state


def _done(state):
    """What the completion wrote, without the log entry every one adds."""
    kw = dict(state["complete"].call_args.kwargs)
    raw = dict(kw.get("raw_attrs") or {})
    [entry] = raw.pop("modificationLog")["value"]
    assert (entry["field"], entry["new"]) == ("status", "completed")
    return {**kw, "raw_attrs": raw or None}


def test_complete_with_start_time_writes_the_local_start_and_the_mark(ops):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "startTime": "08:30",
                                                            "phenologicalStage": 31, "treatedAreaHa": 2.5})
    assert r.status_code == 200, r.text
    kw = _done(ops)
    assert kw["started_at"] == "2026-11-10T07:30:00Z" and kw["ended_at"] == "2026-11-10T12:00:00Z"
    assert kw["extra_attrs"]["timeSource"] == "user" and kw["extra_attrs"]["phenologicalStage"] == "31"
    assert "startTime" not in kw["extra_attrs"] and kw["extra_attrs"]["treatedAreaHa"] == 2.5
    assert kw["raw_attrs"] == {"hasAgriCrop": {"type": "Relationship", "object": ACTIVE["id"]}}


def test_complete_writes_the_dose_unit_it_is_given_and_invents_none(ops):
    client = TestClient(app)
    assert client.post(COMPLETE, headers=OPS_H, json={"productRateUnit": "kg/ha"}).status_code == 200
    assert _done(ops)["extra_attrs"]["productRateUnit"] == "kg/ha"
    for empty in ({}, {"productRateUnit": ""}):
        assert client.post(COMPLETE, headers=OPS_H, json=empty).status_code == 200
        assert "productRateUnit" not in _done(ops)["extra_attrs"]


def test_complete_refuses_an_unknown_dose_unit(ops):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"productRateUnit": "oz"})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "invalid_unit"
    ops["complete"].assert_not_called()


def test_complete_with_start_time_and_no_date_uses_today_at_the_parcel(ops, monkeypatch):
    seen = []
    monkeypatch.setattr("app.api.operations._today", lambda parcel: seen.append(parcel) or date(2026, 11, 10))
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"startTime": "08:30"})
    assert r.status_code == 200, r.text
    assert _done(ops)["started_at"] == "2026-11-10T07:30:00Z" and _done(ops)["ended_at"] == "2026-11-10T12:00:00Z"
    assert seen and seen[0] is ops["parcel"]  # the parcel's day, not UTC's


def test_complete_without_start_time_drops_a_client_mark(ops):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "timeSource": "user"})
    assert r.status_code == 200, r.text
    kw = _done(ops)
    assert "timeSource" not in kw["extra_attrs"] and kw["ended_at"] == "2026-11-10T12:00:00Z"
    assert kw["started_at"] is None  # the button's instant stays, unmarked: start time unknown


def test_complete_with_start_time_on_a_parcel_without_zone_is_refused(ops):
    ops["parcel"] = {"id": P}
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "startTime": "08:30"})
    assert r.status_code == 422 and _code(r) == "parcel_timezone_missing"
    ops["complete"].assert_not_called()


@pytest.mark.parametrize("field,value,code", [("startTime", "25:00", "invalid_start_time"),
                                              ("phenologicalStage", "abc", "invalid_phenological_stage")])
def test_complete_refuses_bad_legal_fields(ops, field, value, code):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", field: value})
    assert r.status_code == 422 and _code(r) == code
    ops["complete"].assert_not_called()


def test_complete_refuses_a_crop_that_does_not_stand(ops):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10",
                                                            "crop_id": "urn:ngsi-ld:AgriCrop:t:p1:nope"})
    assert r.status_code == 422 and _code(r) == "crop_not_standing"
    ops["complete"].assert_not_called()


def test_complete_keeps_an_existing_crop_link_without_reading_crops(ops):
    ops["entity"] = _op(refAgriCrop={"type": "Relationship", "object": OTHER["id"]})
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10"})
    assert r.status_code == 200, r.text
    assert ops["loads"] == 0 and _done(ops).get("raw_attrs") is None


def test_complete_with_chosen_crop_and_unreadable_crops_is_503(ops):
    ops["load_fails"] = True
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "crop_id": ACTIVE["id"]})
    assert r.status_code == 503 and _code(r) == "crop_data_unavailable"
    ops["complete"].assert_not_called()


def test_complete_with_unreadable_crops_and_no_choice_still_completes(ops):
    ops["load_fails"] = True
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10"})
    assert r.status_code == 200 and _done(ops).get("raw_attrs") is None


def test_complete_with_several_crops_and_no_choice_links_none(ops):
    ops["crops"] = [ACTIVE, OTHER]
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10"})
    assert r.status_code == 200 and _done(ops).get("raw_attrs") is None


def test_spray_time_module_names_the_existing_term():
    assert spray_time.TIME_SOURCE_ATTR == "timeSource" and spray_time.USER_TIME == "user"


# ── review findings: day west of UTC, clock changes, client-sent server terms ──

AZORES = ZoneInfo("Atlantic/Azores")
NS = "https://nkz-os.org/ns/"


def _user_op(started, ended):
    return {"timeSource": {"value": "user"},
            "startedAt": {"value": {"@type": "DateTime", "@value": started}},
            "endedAt": {"value": {"@type": "DateTime", "@value": ended}}}


def test_west_of_utc_a_late_start_keeps_its_local_day():
    started, ended = start_instants(date(2026, 11, 10), time(23, 30), AZORES)
    assert (started, ended) == ("2026-11-11T00:30:00Z", "2026-11-11T00:30:00Z")
    assert operation_day(_user_op(started, ended), AZORES) == "2026-11-10"


def test_day_without_user_time_or_zone_is_the_ended_at_date():
    op = _user_op("2026-11-11T00:30:00Z", "2026-11-11T00:30:00Z")
    assert operation_day(op, None) == "2026-11-11"  # no zone: falls back (cue logs it, contract 2.1)
    op.pop("timeSource")
    assert operation_day(op, AZORES) == "2026-11-11"
    assert operation_day({"endedAt": {"value": {"@value": "2026-11-10T12:00:00Z"}},
                          "startedAt": {"value": "2026-11-09T07:00:00Z"}}, MADRID) == "2026-11-10"
    assert operation_day({}, MADRID) is None


def test_user_time_is_read_under_any_spelling():
    op = {NS + "timeSource": {"value": "user"}, "startedAt": {"value": "2026-11-11T00:30:00Z"},
          "endedAt": {"value": "2026-11-11T00:30:00Z"}}
    assert operation_day(op, AZORES) == "2026-11-10"


def test_a_local_time_skipped_by_the_clock_change_is_refused():
    with pytest.raises(SprayTimeError) as exc:
        start_instants(date(2026, 3, 29), time(2, 30), MADRID)
    assert exc.value.code == "invalid_start_time"


def test_a_repeated_local_time_is_its_first_occurrence():
    assert start_instants(date(2026, 10, 25), time(2, 30), MADRID)[0] == "2026-10-25T00:30:00Z"


def test_local_name_and_strip_terms_cover_every_spelling():
    assert {local_name(k) for k in ("timeSource", "nkz:timeSource", NS + "timeSource")} == {"timeSource"}
    body = {"timeSource": 1, "nkz:timeSource": 2, NS + "timeSource": 3, "productName": "X"}
    assert sorted(strip_terms(body, ("timeSource",))) == sorted(["timeSource", "nkz:timeSource", NS + "timeSource"])
    assert body == {"productName": "X"}


def test_stored_view_reads_a_user_start_in_the_parcel_zone():
    op = {"id": "x", "operationType": {"value": "spraying"},
          **_user_op("2026-11-11T00:30:00Z", "2026-11-11T00:30:00Z")}
    assert route._stored_view(op, AZORES)["date"] == "2026-11-10"
    assert route._stored_view(op)["date"] == "2026-11-11"


def test_duplicate_of_a_user_start_west_of_utc_answers_the_local_day(env):
    env["orion"] = _zoned(zone="Atlantic/Azores")
    stored_id = "urn:ngsi-ld:AgriParcelOperation:tenant-a:" + "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"
    env["orion"].stored[stored_id] = {"id": stored_id, "operationType": {"value": "spraying"},
                                      "hasAgriParcel": {"object": P},
                                      **_user_op("2026-11-11T00:30:00Z", "2026-11-11T00:30:00Z")}
    r = TestClient(app).post(URL, headers=H, json=_spray(client_id="1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"))
    assert r.status_code == 200 and r.json()["date"] == "2026-11-10" and env["created"] == []


def test_bridge_sends_the_local_day_of_a_user_start():
    from app.api.cue_bridge import _build_siex_payload, _parcel_zone_for
    op = {"id": OP_ID, "operationType": {"value": "spraying"}, "hasAgriParcel": {"object": P},
          **_user_op("2026-11-11T00:30:00Z", "2026-11-11T00:30:00Z")}
    zone = _parcel_zone_for("t1", op, lambda tenant, eid: {"timeZone": {"value": "Atlantic/Azores"}})
    assert _build_siex_payload(op, zone)["fecha"] == "2026-11-10"
    assert _parcel_zone_for("t1", op, lambda tenant, eid: {}) is None  # no zone: endedAt day, logged

    def down(tenant, eid):
        raise RuntimeError("orion 503")
    assert _parcel_zone_for("t1", op, down) is None


@pytest.fixture
def wire(ops, monkeypatch):
    """Like ``ops`` but through the real complete_operation: captures the merge-patch sent to the broker."""
    sent = []
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda tenant, eid, attrs: sent.append(attrs) or attrs)
    from app import orion_ops
    monkeypatch.setattr("app.api.operations.complete_operation", orion_ops.complete_operation)
    ops["sent"] = sent
    return ops


@pytest.mark.parametrize("key", ["timeSource", "nkz:timeSource", NS + "timeSource"])
def test_no_spelling_of_time_source_from_the_client_reaches_the_broker(wire, key):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", key: "user"})
    assert r.status_code == 200, r.text
    assert not any(local_name(k) == "timeSource" for k in wire["sent"][-1])


def test_client_instants_never_override_the_server_start(wire):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={
        "completedOn": "2026-11-10", "startTime": "08:30",
        "startedAt": "2026-11-10T03:00:00Z", NS + "endedAt": "2026-11-10T04:00:00Z"})
    assert r.status_code == 200, r.text
    patch_ = wire["sent"][-1]
    assert patch_["startedAt"]["value"]["@value"] == "2026-11-10T07:30:00Z"
    assert patch_["endedAt"]["value"]["@value"] == "2026-11-10T12:00:00Z"
    assert patch_["timeSource"]["value"] == "user" and NS + "endedAt" not in patch_


def test_client_crop_link_and_unchecked_stage_spellings_are_dropped(wire):
    wire["crops"] = [ACTIVE, OTHER]  # several stand, no choice: the server writes no link
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={
        "completedOn": "2026-11-10", "hasAgriCrop": OTHER["id"], "nkz:phenologicalStage": "999"})
    assert r.status_code == 200, r.text
    names = {local_name(k) for k in wire["sent"][-1]}
    assert "hasAgriCrop" not in names and "phenologicalStage" not in names


def test_non_spraying_completion_drops_time_source(wire):
    wire["entity"] = {**_op(), "operationType": {"type": "Property", "value": "tillage"}}
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "tillageType": "ploughing", "nkz:timeSource": "user"})
    assert r.status_code == 200, r.text
    assert not any(local_name(k) == "timeSource" for k in wire["sent"][-1])


@pytest.mark.parametrize("path", ["/api/field-operations/operations", "/api/field-operations/work-orders"])
def test_creating_an_operation_drops_time_source(path):
    body = {"parcel_id": P, "operation_type": "spraying", "work_order": "WO-1", "operator": "op",
            "productName": "X", "timeSource": "user", NS + "timeSource": "user"}
    with patch("app.api.operations.create_operation", return_value={"id": OP_ID}) as create, \
            patch("app.api.operations.create_external_work_order", return_value={"id": OP_ID}) as external:
        r = TestClient(app).post(path, headers=OPS_H, json=body)
    assert r.status_code == 200, r.text
    kw = (create.call_args or external.call_args).kwargs
    assert not any(local_name(k) == "timeSource" for k in kw) and kw["productName"] == "X"


def test_bridge_reads_the_pest_from_target_and_targetPest_only_as_legacy():
    from app.api.cue_bridge import _build_siex_payload
    op = {"id": OP_ID, "operationType": {"value": "spraying"}, "hasAgriParcel": {"object": P},
          "target": {"type": "Property", "value": "Caracoles"}}
    assert _build_siex_payload(op)["plaga"] == "Caracoles"
    legacy = {**op, "target": None, "targetPest": {"type": "Property", "value": "Pulgones"}}
    assert _build_siex_payload(legacy)["plaga"] == "Pulgones"
    both = {**op, "targetPest": {"type": "Property", "value": "Pulgones"}}
    assert _build_siex_payload(both)["plaga"] == "Caracoles"  # the platform term wins


def test_complete_stores_the_pest_as_target_and_the_bridge_sends_it(ops):
    from app.api.cue_bridge import _build_siex_payload
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "target": "Caracoles"})
    assert r.status_code == 200, r.text
    extra = _done(ops)["extra_attrs"]
    assert extra["target"] == "Caracoles" and "targetPest" not in extra
    stored = {"id": OP_ID, "operationType": {"value": "spraying"}, "hasAgriParcel": {"object": P},
              **{k: {"type": "Property", "value": v} for k, v in extra.items()}}
    assert _build_siex_payload(stored)["plaga"] == "Caracoles"


def test_complete_writes_equipment_as_machine_and_applicator_as_hasOperator(ops):
    ref = "urn:nkz:cue:t1:aplicador:3"
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "machine": " ROMA-1 ",
                                                            "hasOperator": ref})
    assert r.status_code == 200, r.text
    kw = _done(ops)
    assert kw["extra_attrs"]["machine"] == [{"idmachine": "ROMA-1"}]
    assert "hasOperator" not in kw["extra_attrs"]  # not a Property
    assert kw["raw_attrs"]["hasOperator"] == {"type": "Relationship", "object": ref}
    assert kw["raw_attrs"]["hasAgriCrop"] == {"type": "Relationship", "object": ACTIVE["id"]}  # crop link kept


def test_complete_without_applicator_writes_no_relationship(ops):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", "machine": ""})
    assert r.status_code == 200, r.text
    kw = _done(ops)
    assert "machine" not in kw["extra_attrs"] and "hasOperator" not in (kw.get("raw_attrs") or {})


@pytest.mark.parametrize("body, code", [({"hasOperator": "Ana"}, "invalid_operator"),
                                        ({"applicatorRopo": "NA-1"}, "applicator_needs_master")])
def test_complete_refuses_an_applicator_outside_the_master(ops, body, code):
    r = TestClient(app).post(COMPLETE, headers=OPS_H, json={"completedOn": "2026-11-10", **body})
    assert r.status_code == 422 and r.json()["detail"]["code"] == code
    ops["complete"].assert_not_called()


@pytest.mark.parametrize("machine", [
    {"type": "Property", "value": [{"idmachine": "ROMA-1"}]},   # as written
    {"type": "Property", "value": {"idmachine": "ROMA-1"}},     # as the broker returns a one-item list
])
def test_bridge_reads_the_equipment_from_machine(machine):
    from app.api.cue_bridge import _build_siex_payload
    op = {"id": OP_ID, "operationType": {"type": "Property", "value": "spraying"}, "machine": machine,
          "equipmentRef": {"type": "Property", "value": "OLD"}}
    assert _build_siex_payload(op)["equipo"] == "ROMA-1"
    assert _build_siex_payload({**op, "machine": None})["equipo"] == "OLD"  # legacy name, still read
    assert _build_siex_payload({**op, "machine": {"type": "Property", "value": " R-3 "}})["equipo"] == "R-3"
