"""POST /operations/{id}/treated-seed-correction: what it refuses before writing, and the order of its writes."""
from contextlib import ExitStack
from unittest.mock import patch

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

import app.api.seed_correction as api
from app.main import app
from app.services import treated_seed

T = "acme"
PARCEL = f"urn:ngsi-ld:AgriParcel:{T}:p1"
SOWING = f"urn:ngsi-ld:AgriParcelOperation:{T}:sow1"
CROP = f"urn:ngsi-ld:AgriCrop:{T}:p1:2027:0"
PATH = f"/api/field-operations/operations/{SOWING}/treated-seed-correction"
H = {"X-User-ID": "u1", "X-Tenant-ID": T, "X-User-Roles": "field_manager"}
STAMP = "2026-12-12T12:00:00Z"


def use_id(key):
    return f"{SOWING}-seed-{key}"


A, B = use_id("es-00599"), use_id("25874")
P_A = {"name": "HILEO NT", "registryNumber": "ES-00599"}
P_B = {"name": "SYSTIVA", "registryNumber": "25874"}
P_C = {"name": "Casero"}
C = use_id(treated_seed.plant_protection_key("Casero", None)[len("ppp-"):])


def sowing(**over):
    e = {"id": SOWING, "type": "AgriParcelOperation", "operationType": {"type": "Property", "value": "sowing"},
         "status": {"type": "Property", "value": "completed"},
         "hasAgriParcel": {"type": "Relationship", "object": PARCEL},
         "endedAt": {"type": "Property", "value": {"@type": "DateTime", "@value": STAMP}},
         "batch": {"type": "Property", "value": "L-1"},
         "quantity": {"type": "Property", "value": 180, "unitCode": "KGM"}}
    e.update(over)
    return e


def use(uid, status="completed", product=None):
    return {"id": uid, "type": "AgriParcelOperation", "operationType": "pesticide", "status": status,
            "hasSowingOperation": SOWING, "refAgriCrop": CROP, "hasAgriParcel": PARCEL,
            **({"hasAgriProductType": product} if product else {})}


def spraying(uid, day="2026-12-13", crop=CROP):
    return {"id": uid, "type": "AgriParcelOperation", "operationType": "spraying", "status": "completed",
            "refAgriCrop": crop, "endedAt": {"@type": "DateTime", "@value": f"{day}T10:00:00Z"}}


class FakeOrion:
    def __init__(self, uses=(), sprayings=(), products=None, fail=False):
        self.uses, self.sprayings, self.products, self.fail = list(uses), list(sprayings), products or {}, fail

    def __call__(self, *a, **k):
        return self

    async def query_entities(self, type, q, limit, offset, options):
        rows = self.uses if 'operationType=="pesticide"' in q else self.sprayings
        return rows if offset == 0 else []

    async def close(self):
        pass

    async def get_entity(self, entity_id, options=None):
        if self.fail:
            raise RuntimeError("broker down")
        return self.products.get(entity_id)


class FakeCue:
    """CUE as the correction sees it. ``states``: operation id → (status, state); default: current, unheld."""

    def __init__(self, states=None, answers=None):
        self.states, self.answers, self.calls = states or {}, answers or {}, []

    def __call__(self, tenant_id):
        return self

    async def state(self, op):
        self.calls.append(("state", op))
        return self.states.get(op, (200, {"estado": "vigente", "bloqueo_envio": None, "operation_id": op}))

    async def withdraw(self, op, reason, user):
        self.calls.append(("withdraw", op, reason, user))
        return self.answers.get(("withdraw", op), (200, {"estado": "anulado"}))

    async def rebuild(self, op, reason, user):
        self.calls.append(("rebuild", op, reason, user))
        return self.answers.get(("rebuild", op), (200, {"estado": "vigente"}))

    async def register(self, op):
        self.calls.append(("register", op))
        return 201, {}


def run(body, *, entity=None, uses=(), sprayings=(), cue=None, cue_on=True, headers=H, registration="registered"):
    cue = cue or FakeCue()
    writes, created = [], []

    async def check_numbers(tenant, products):
        return products, []

    async def record_uses(client, tenant, user, *, sowing_id, parcel_id, stamp, crop_id, products):
        created.append((tuple(p.key for p in products), crop_id))
        return [use_id(p.key[len("ppp-"):]) for p in products]

    async def register_uses(tenant, ids, unknown=()):
        return {"uses": [{"operation_id": i, "registration": {"status": registration}} for i in ids]}

    async def installed(tenant):
        return cue_on

    async def crop(*a):
        return CROP

    entities = {SOWING: entity or sowing(), **{u["id"]: {"id": u["id"]} for u in uses}}
    with ExitStack() as s:
        s.enter_context(patch.object(api, "OrionClient", FakeOrion(uses, sprayings)))
        s.enter_context(patch.object(api, "CueRegister", cue))
        s.enter_context(patch.object(api, "get_entity", side_effect=lambda t, i: entities.get(i)))
        s.enter_context(patch.object(api, "update_entity_attrs", side_effect=lambda t, i, a: writes.append((i, a))))
        s.enter_context(patch.object(api, "stored_sowing_crop", crop))
        s.enter_context(patch.object(treated_seed, "check_numbers", check_numbers))
        s.enter_context(patch.object(treated_seed, "record_uses", record_uses))
        s.enter_context(patch.object(treated_seed, "register_uses", register_uses))
        s.enter_context(patch.object(treated_seed, "_cue_installed", installed))
        r = TestClient(app).post(PATH, json=body, headers=headers)
    return r, writes, cue.calls, created


def _writes_to(writes, uid):
    return [a for i, a in writes if i == uid]


# --- refused before anything is written ------------------------------------------------------------

@pytest.mark.parametrize("roles", ["Farmer", "", "operator"])
def test_only_a_field_manager_or_tenant_admin_corrects(roles):
    r, writes, calls, _ = run({"reason": "r", "batch": "L-2"}, headers={**H, "X-User-Roles": roles})
    assert r.status_code == 403 and writes == [] and calls == []


def test_a_tenant_admin_corrects():
    r, writes, _, _ = run({"reason": "r", "batch": "L-2"}, headers={**H, "X-User-Roles": "TenantAdmin"})
    assert r.status_code == 200 and writes


@pytest.mark.parametrize("reason,status", [(None, 400), ("  ", 400), ("x" * 301, 422)])
def test_a_reason_is_compulsory(reason, status):
    r, writes, calls, _ = run({"reason": reason, "batch": "L-2"})
    assert r.status_code == status and writes == [] and calls == []


@pytest.mark.parametrize("body,code", [({"quantity": -1}, "invalid_quantity"), ({"quantity": "lots"}, "invalid_quantity"),
                                       ({"treatedSeed": [{"name": ""}]}, "invalid_treated_seed")])
def test_invalid_values_are_refused(body, code):
    r, writes, _, _ = run({"reason": "r", **body})
    assert r.status_code == 422 and r.json()["detail"]["code"] == code and writes == []


@pytest.mark.parametrize("over", [{"status": {"type": "Property", "value": "planned"}},
                                  {"operationType": {"type": "Property", "value": "spraying"}}])
def test_only_a_completed_sowing(over):
    r, writes, _, _ = run({"reason": "r", "batch": "L-2"}, entity=sowing(**over))
    assert r.status_code == 422 and r.json()["detail"]["code"] == "not_a_completed_sowing" and writes == []


def test_a_record_held_by_a_submission_refuses_everything():
    cue = FakeCue(states={A: (200, {"estado": "vigente", "bloqueo_envio": "firmado", "operation_id": A})})
    r, writes, calls, created = run({"reason": "r", "batch": "L-2", "treatedSeed": [P_B]}, uses=[use(A)], cue=cue)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "record_in_submission"
    assert writes == [] and created == [] and [c[0] for c in calls] == ["state"]


@pytest.mark.parametrize("state", [(0, {}), (500, {}), (200, {"estado": "vigente"})])
def test_cue_unreadable_refuses_everything(state):
    r, writes, _, created = run({"reason": "r", "batch": "L-2"}, uses=[use(A)], cue=FakeCue(states={A: state}))
    assert r.status_code == 502 and writes == [] and created == []


def test_a_record_of_another_operation_refuses_everything():
    cue = FakeCue(states={A: (200, {"estado": "vigente", "bloqueo_envio": None, "operation_id": "other"})})
    r, writes, _, _ = run({"reason": "r", "batch": "L-2"}, uses=[use(A)], cue=cue)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "record_mismatch" and writes == []


def test_a_use_in_another_state_is_not_corrected():
    r, writes, _, _ = run({"reason": "r", "treatedSeed": []}, uses=[use(A, status="planned")])
    assert r.status_code == 409 and writes == []


# --- what is written --------------------------------------------------------------------------------

def test_the_lot_and_kilograms_change_and_the_uses_are_rebuilt_from_them():
    r, writes, calls, created = run({"reason": "lote mal", "batch": "L-2", "quantity": 200}, uses=[use(A)])
    assert r.status_code == 200
    sow = _writes_to(writes, SOWING)[0]
    assert sow["batch"]["value"] == "L-2" and sow["quantity"] == {"type": "Property", "value": 200.0, "unitCode": "KGM"}
    entry = sow["modificationLog"]["value"][-1]
    assert entry["method"] == "manual_correction" and entry["reason"] == "lote mal" and entry["by"] == "u1"
    assert entry["fields"] == {"batch": {"old": "L-1", "new": "L-2"}, "quantity": {"old": 180, "new": 200.0}}
    assert ("rebuild", A, "lote mal", "u1") in calls and created == []
    assert r.json()["uses"] == [{"operation_id": A, "action": "rebuilt", "cue": "rebuilt"}]
    assert r.json()["changed"] == ["batch", "quantity"] and r.json()["sprayings"] == []


def test_the_same_values_write_nothing_and_cue_confirms_its_record_is_current():
    cue = FakeCue(answers={("rebuild", A): (200, {"sin_cambios": True})})
    r, writes, calls, _ = run({"reason": "r", "batch": "L-1", "quantity": 180}, uses=[use(A)], cue=cue)
    assert r.status_code == 200 and writes == [] and r.json()["changed"] == []
    assert r.json()["uses"] == [{"operation_id": A, "action": "rebuilt", "cue": "unchanged"}]


def test_a_product_dropped_is_cancelled_and_withdrawn_a_new_one_added():
    r, writes, calls, created = run({"reason": "producto mal", "treatedSeed": [P_B]}, uses=[use(A)])
    assert r.status_code == 200
    cancel = _writes_to(writes, A)[0]
    assert cancel["status"]["value"] == "cancelled" and cancel["cancellationReason"]["value"] == "producto mal"
    assert cancel["modificationLog"]["value"][-1]["reason"] == "producto mal"
    assert ("withdraw", A, "producto mal", "u1") in calls
    assert created == [(("ppp-25874",), CROP)]
    actions = {u["operation_id"]: u["action"] for u in r.json()["uses"]}
    assert actions == {A: "removed", B: "added"}
    # The sowing logs the products before and after; the lot and kilograms stay.
    entry = _writes_to(writes, SOWING)[0]["modificationLog"]["value"][-1]
    assert entry["field"] == "treatedSeed" and entry["old"] == [A] and entry["new"] == [B]
    assert set(_writes_to(writes, SOWING)[0]) == {"modificationLog"}


def test_all_products_dropped():
    r, writes, calls, created = run({"reason": "no venía tratada", "treatedSeed": []}, uses=[use(A), use(B)])
    assert r.status_code == 200 and created == []
    assert {c[1] for c in calls if c[0] == "withdraw"} == {A, B}
    assert all(_writes_to(writes, u)[0]["status"]["value"] == "cancelled" for u in (A, B))


def test_a_product_dropped_earlier_comes_back_restored_in_cue():
    r, writes, calls, created = run({"reason": "sí llevaba", "treatedSeed": [P_A]}, uses=[use(A, "cancelled")],
                                    cue=FakeCue(states={A: (200, {"estado": "anulado", "bloqueo_envio": None,
                                                                  "operation_id": A})}))
    assert r.status_code == 200 and created == []
    assert _writes_to(writes, A)[0]["status"]["value"] == "completed"
    assert ("rebuild", A, "sí llevaba", "u1") in calls  # CUE puts the withdrawn record back rebuilt
    assert r.json()["uses"] == [{"operation_id": A, "action": "restored", "cue": "restored"}]


def test_a_restored_use_never_recorded_in_cue_is_registered():
    r, _, calls, _ = run({"reason": "r", "treatedSeed": [P_A]}, uses=[use(A, "cancelled")],
                         cue=FakeCue(states={A: (404, {})}))
    assert r.status_code == 200 and ("register", A) in calls and not [c for c in calls if c[0] == "rebuild"]


def test_later_sprayings_of_the_crop_are_rebuilt_and_a_held_one_is_reported_untouched():
    s1, s2, before, other = (f"urn:ngsi-ld:AgriParcelOperation:{T}:{n}" for n in ("s1", "s2", "s0", "s3"))
    cue = FakeCue(states={s2: (200, {"estado": "vigente", "bloqueo_envio": "firmado"})})
    r, _, calls, _ = run({"reason": "r", "treatedSeed": [P_B]}, uses=[use(A)], cue=cue,
                         sprayings=[spraying(s1), spraying(s2), spraying(before, day="2026-12-01"),
                                    spraying(other, crop=f"urn:ngsi-ld:AgriCrop:{T}:x")])
    assert r.status_code == 200
    assert ("rebuild", s1, "r", "u1") in calls
    assert not [c for c in calls if c[0] == "rebuild" and c[1] in (s2, before, other)]
    assert r.json()["sprayings"] == [{"operation_id": s1, "cue": "rebuilt"},
                                     {"operation_id": s2, "cue": "held", "estado_envio": "firmado"}]


def test_only_the_lot_changing_never_touches_the_sprayings():
    s1 = f"urn:ngsi-ld:AgriParcelOperation:{T}:s1"
    r, _, calls, _ = run({"reason": "r", "batch": "L-2"}, uses=[use(A)], sprayings=[spraying(s1)])
    assert r.status_code == 200 and not [c for c in calls if c[1] == s1]


def test_without_cue_only_the_broker_is_corrected():
    r, writes, calls, created = run({"reason": "r", "batch": "L-2", "treatedSeed": [P_B]}, uses=[use(A)],
                                    cue_on=False)
    assert r.status_code == 200 and calls == []
    assert _writes_to(writes, A)[0]["status"]["value"] == "cancelled" and created


def test_cue_failing_a_step_asks_for_a_retry_and_the_same_request_converges():
    cue = FakeCue(answers={("withdraw", A): (0, {})})
    r, _, _, _ = run({"reason": "r", "treatedSeed": [P_B]}, uses=[use(A)], cue=cue)
    assert r.status_code == 200 and r.json()["retry"] is True
    assert r.json()["uses"][0] == {"operation_id": A, "action": "removed", "cue": "retry"}
    # Again: the use is already cancelled (no second write) and CUE is asked again.
    cue2 = FakeCue()
    r2, writes2, calls2, created2 = run({"reason": "r", "treatedSeed": [P_B]}, uses=[use(A, "cancelled"), use(B)],
                                        cue=cue2)
    assert r2.status_code == 200 and "retry" not in r2.json()
    # The withdrawal the first attempt missed is finished; the use is not written again.
    assert _writes_to(writes2, A) == [] and created2 == [] and ("withdraw", A, "r", "u1") in calls2
    assert r2.json()["uses"] == [{"operation_id": A, "action": "removed", "cue": "withdrawn"}]
    # Negative control: once CUE has it withdrawn, nothing is asked again.
    cue3 = FakeCue(states={A: (200, {"estado": "anulado", "bloqueo_envio": None, "operation_id": A})})
    r3, _, calls3, _ = run({"reason": "r", "treatedSeed": [P_B]}, uses=[use(A, "cancelled"), use(B)], cue=cue3)
    assert r3.status_code == 200 and r3.json()["uses"] == [] and sorted(calls3) == sorted([("state", A), ("state", B)])


def test_a_cue_refusal_is_reported():
    cue = FakeCue(answers={("rebuild", A): (410, {"error": "record_withdrawn"})})
    r, _, _, _ = run({"reason": "r", "batch": "L-2"}, uses=[use(A)], cue=cue)
    assert r.json()["uses"][0] == {"operation_id": A, "action": "rebuilt", "cue": "refused", "cue_status": 410,
                                   "cue_error": "record_withdrawn"}


def test_unknown_operation_is_404():
    with patch.object(api, "get_entity", return_value=None):
        r = TestClient(app).post(PATH, json={"reason": "r", "batch": "L-2"}, headers=H)
    assert r.status_code == 404


def test_a_dropped_use_never_recorded_in_cue_is_only_cancelled():
    r, writes, calls, _ = run({"reason": "r", "treatedSeed": []}, uses=[use(A)], cue=FakeCue(states={A: (404, {})}))
    assert r.status_code == 200 and _writes_to(writes, A)[0]["status"]["value"] == "cancelled"
    assert not [c for c in calls if c[0] == "withdraw"]
    assert r.json()["uses"] == [{"operation_id": A, "action": "removed"}]


def test_a_withdrawn_spraying_is_not_rebuilt():
    s1 = f"urn:ngsi-ld:AgriParcelOperation:{T}:s1"
    cue = FakeCue(states={s1: (200, {"estado": "anulado", "bloqueo_envio": None})})
    r, _, calls, _ = run({"reason": "r", "treatedSeed": [P_B]}, uses=[use(A)], cue=cue, sprayings=[spraying(s1)])
    assert r.status_code == 200 and not [c for c in calls if c[0] == "rebuild" and c[1] == s1]
    assert r.json()["sprayings"] == []


# --- what the form starts from ----------------------------------------------------------------------

PROD_A = f"urn:ngsi-ld:AgriProductType:{T}:ppp-es-00599"
PROD_C = f"urn:ngsi-ld:AgriProductType:{T}:ppp-x-casero"
MAPA = {"application": f"urn:ngsi-ld:AgriApp:{T}:mapa-rpf", "applicationEntityId": "ES-00599"}


def read(uses=(), products=None, fail=False, entity=None):
    with patch.object(api, "OrionClient", FakeOrion(uses, (), products, fail)), \
         patch.object(api, "get_entity", return_value=entity or sowing()):
        return TestClient(app).get(f"/api/field-operations/operations/{SOWING}/treated-seed", headers=H)


def test_the_form_starts_from_the_current_products_lot_and_kilograms():
    r = read(uses=[use(A, product=PROD_A), use(C, product=PROD_C), use(B, "cancelled", product=PROD_A)],
             products={PROD_A: {"id": PROD_A, "name": "HILEO NT", "relatedSource": [MAPA]},
                       PROD_C: {"id": PROD_C, "name": "Casero"}})
    assert r.status_code == 200
    assert r.json() == {"operation_id": SOWING, "batch": "L-1", "quantity": 180, "treatedSeed": [
        {"name": "HILEO NT", "registryNumber": "ES-00599", "operation_id": A},
        {"name": "Casero", "registryNumber": None, "operation_id": C}]}


def test_a_broker_failure_never_opens_the_form_on_a_partial_list():
    r = read(uses=[use(A, product=PROD_A)], fail=True)
    assert r.status_code == 503 and r.json()["detail"]["code"] == "crop_data_unavailable"


def test_the_form_is_only_for_a_completed_sowing():
    r = read(entity=sowing(status={"type": "Property", "value": "planned"}))
    assert r.status_code == 422


# --- a repeat finishes what a past attempt left halfway (independent review) --------------------------

def test_a_kept_use_rebuild_cut_halfway_is_finished_when_the_same_lot_is_sent_again():
    # The sowing already holds L-2 (step 1 of the first attempt); its use's record still has the old lot.
    r, writes, calls, _ = run({"reason": "r", "batch": "L-2"}, uses=[use(A)], entity=sowing(batch={"type": "Property", "value": "L-2"}))
    assert r.status_code == 200 and r.json()["changed"] == [] and writes == []
    assert ("rebuild", A, "r", "u1") in calls
    # Negative control: the lot not sent, a current record is left alone.
    r2, _, calls2, _ = run({"reason": "r", "treatedSeed": [P_A]}, uses=[use(A)], entity=sowing(batch={"type": "Property", "value": "L-2"}))
    assert r2.status_code == 200 and not [c for c in calls2 if c[0] == "rebuild" and c[1] == A]


def test_a_kept_use_without_a_record_is_registered_and_a_withdrawn_one_put_back():
    cue = FakeCue(states={A: (404, {}), B: (200, {"estado": "anulado", "bloqueo_envio": None, "operation_id": B})})
    r, writes, calls, created = run({"reason": "r", "treatedSeed": [P_A, P_B]}, uses=[use(A), use(B)], cue=cue)
    assert r.status_code == 200 and writes == [] and created == []
    assert ("register", A) in calls and ("rebuild", B, "r", "u1") in calls
    assert {u["operation_id"]: (u["action"], u["cue"]) for u in r.json()["uses"]} == {
        A: ("registered", "registered"), B: ("restored", "restored")}
    # Negative control: both current and nothing sent to change: neither is registered nor rebuilt.
    r2, _, calls2, _ = run({"reason": "r", "treatedSeed": [P_A, P_B]}, uses=[use(A), use(B)])
    assert r2.json()["uses"] == [] and not [c for c in calls2 if c[0] in ("register", "rebuild") and c[1] in (A, B)]


def test_the_cascade_runs_whenever_the_products_are_sent_so_a_repeat_finishes_it():
    s1 = f"urn:ngsi-ld:AgriParcelOperation:{T}:s1"
    r, _, calls, _ = run({"reason": "r", "treatedSeed": [P_A]}, uses=[use(A)], sprayings=[spraying(s1)])
    assert r.status_code == 200 and ("rebuild", s1, "r", "u1") in calls


def test_an_added_use_cue_did_not_confirm_asks_for_a_retry():
    r, _, _, _ = run({"reason": "r", "treatedSeed": [P_A, P_B]}, uses=[use(A)], registration="not_confirmed")
    assert r.status_code == 200 and r.json()["retry"] is True
    assert {"operation_id": B, "action": "added", "registration": {"status": "not_confirmed"}, "cue": "retry"} \
        in r.json()["uses"]


def test_a_null_product_list_is_refused_never_read_as_drop_all():
    r, writes, calls, _ = run({"reason": "r", "treatedSeed": None}, uses=[use(A)])
    assert r.status_code == 422 and r.json()["detail"]["code"] == "invalid_treated_seed"
    assert writes == [] and calls == []


def test_the_form_never_opens_when_a_product_cannot_be_read():
    r = read(uses=[use(A, product=PROD_A), use(C, product=PROD_C)],
             products={PROD_A: {"id": PROD_A, "name": "HILEO NT", "relatedSource": [MAPA]}})
    assert r.status_code == 503
