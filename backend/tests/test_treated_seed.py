"""Treated seed sown: lot and kg on the sowing, one use (pesticide linked to its sowing) per product."""
import asyncio
from datetime import date
from types import SimpleNamespace

import httpx
import pytest
import requests
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import orion_ops
from app.api import cue_bridge as cb
from app.api import operations as ops_api
from app.api import record as route
from app.main import app
from app.orion_ops import EntityAlreadyExists
from app.services import treated_seed as ts

from .test_record_api import CID, DET, H, P, PLANNED, URL, FakeOrion, _sow, _stored, env  # noqa: F401 — fixture

T = "tenant-a"
NUMBER = "ES-00599"
PRODUCT = f"urn:ngsi-ld:AgriProductType:{T}:ppp-es-00599"
FREE = f"urn:ngsi-ld:AgriProductType:{T}:ppp-x-semilla-casera"
USE = f"{DET}-seed-es-00599"
SEED = [{"name": "HILEO NT", "registryNumber": NUMBER}]


@pytest.fixture(autouse=True)
def cue_installed(monkeypatch):
    """CUE installed for the tenant unless a test says otherwise."""
    state = SimpleNamespace(installed=True, error=None)

    async def installed(tenant_id):
        if state.error:
            raise state.error
        return state.installed
    monkeypatch.setattr(ts, "_cue_installed", installed)
    return state


class SeedOrion(FakeOrion):
    """The record fake plus the async create the SDK uses for products (409 = exists)."""
    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.entities = {}

    async def create_entity(self, entity):
        if entity["id"] in self.entities:
            req = httpx.Request("POST", "http://orion/x")
            raise httpx.HTTPStatusError("exists", request=req, response=httpx.Response(409, request=req))
        self.entities[entity["id"]] = entity


@pytest.fixture
def seed(env, monkeypatch):
    """A tenant whose catalogue knows NUMBER; CUE registers every use."""
    state = SimpleNamespace(catalogue={NUMBER: 200}, asked=[], uses=[], registered=[], use_fails=False)
    env["orion"] = SeedOrion([PLANNED])

    def create_sowing(tenant_id, **kw):
        env["created"].append((tenant_id, kw))
        return {"id": kw.get("entity_id") or f"urn:ngsi-ld:AgriParcelOperation:{T}:abc"}

    def create_use(tenant_id, **kw):
        if state.use_fails:
            raise RuntimeError("Orion-LD create failed (500)")
        if any(u[1]["entity_id"] == kw["entity_id"] for u in state.uses):
            raise EntityAlreadyExists("exists")
        state.uses.append((tenant_id, kw))
        return {"id": kw["entity_id"]}

    def catalogue(tenant_id, number):
        state.asked.append(number)
        status = state.catalogue.get(number, 404)
        return status, (number.upper() if status == 200 else None)

    async def register(tenant_id, operation_id):
        state.registered.append(operation_id)
        return {"status": "registered", "faltan": []}

    monkeypatch.setattr(route, "create_operation", create_sowing)
    monkeypatch.setattr(ts, "create_operation", create_use)
    monkeypatch.setattr(ts, "_catalogue_answer", catalogue)
    monkeypatch.setattr(cb, "register_completed", register)
    return state


# ── body ──────────────────────────────────────────────────────────────────────

def test_products_are_read_and_the_same_product_twice_is_one_use():
    got = ts.parse_products([{"name": " HILEO NT ", "registryNumber": "es-00599"},
                             {"name": "Hileo", "registryNumber": "ES-00599"}, {"name": "Semilla casera"}])
    assert got == (ts.SeedProduct("HILEO NT", "es-00599", "ppp-es-00599"),
                   ts.SeedProduct("Semilla casera", None, "ppp-x-semilla-casera"))
    assert ts.parse_products(None) == () and ts.parse_products([]) == ()


@pytest.mark.parametrize("raw", ["HILEO", [{"registryNumber": NUMBER}], [{"name": "  "}], ["HILEO"],
                                 [{"name": "x" * 201}], [{"name": "A", "registryNumber": 599}],
                                 [{"name": "!!!"}], [{"name": "A", "registryNumber": "--"}],
                                 [{"name": f"p{i}"} for i in range(11)]])
def test_a_malformed_product_list_is_refused(raw):
    with pytest.raises(HTTPException) as exc:
        ts.parse_products(raw)
    assert exc.value.status_code == 422 and exc.value.detail["code"] == "invalid_treated_seed"


def test_lot_and_kilograms_go_to_the_sowing_in_kgm():
    body = {"batch": " L-2026-11 ", "quantity": "180.5", "treatedSeed": SEED, "seedingRate": 180}
    products, attrs = ts.take(body)
    assert attrs == {"batch": "L-2026-11", "quantity": {"value": 180.5, "unitCode": "KGM"}}
    assert products == (ts.SeedProduct("HILEO NT", NUMBER, "ppp-es-00599"),) and body == {"seedingRate": 180}
    assert ts.take({}) == ((), {})


@pytest.mark.parametrize("mass", [0, -3, "abc", True, float("nan"), float("inf")])
def test_kilograms_must_be_a_positive_number(mass):
    with pytest.raises(HTTPException) as exc:
        ts.sowing_attrs({"quantity": mass})
    assert exc.value.detail["code"] == "invalid_quantity"


# ── catalogue ─────────────────────────────────────────────────────────────────

def _check(monkeypatch, answer, products):
    asked = []

    def catalogue(tenant_id, number):
        asked.append(number)
        if isinstance(answer, Exception):
            raise answer
        return answer, (number if answer == 200 else None)
    monkeypatch.setattr(ts, "_catalogue_answer", catalogue)
    asyncio.run(ts.check_numbers(T, products))
    return asked


def _numbers(monkeypatch, answers, products):
    monkeypatch.setattr(ts, "_catalogue_answer",
                        lambda tenant_id, number: (answers[number], "ES-00599" if answers[number] == 200 else None))
    return asyncio.run(ts.check_numbers(T, products))[1]


def test_a_number_in_the_catalogue_passes_and_free_text_is_not_asked(monkeypatch):
    assert _check(monkeypatch, 200, ts.parse_products([{"name": "A", "registryNumber": NUMBER}, {"name": "B"}])) == [NUMBER]


def test_a_known_number_takes_the_catalogue_spelling_and_one_product_key(monkeypatch):
    monkeypatch.setattr(ts, "_catalogue_answer", lambda tenant_id, number: (200, "ES-00599"))
    typed = ts.parse_products([{"name": "HILEO NT", "registryNumber": "es00599"},
                               {"name": "Hileo", "registryNumber": "ES 00599"}])
    assert len(typed) == 2  # two spellings: two keys before the catalogue speaks
    products, unknown = asyncio.run(ts.check_numbers(T, typed))
    assert products == (ts.SeedProduct("HILEO NT", "ES-00599", "ppp-es-00599"),) and unknown == []


def test_a_catalogue_answer_without_the_number_is_not_trusted(monkeypatch):
    monkeypatch.setattr(ts, "_catalogue_answer", lambda tenant_id, number: (200, None))
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ts.check_numbers(T, ts.parse_products(SEED)))
    assert exc.value.status_code == 503


def test_a_number_not_in_the_catalogue_is_kept_with_a_notice_never_refused(monkeypatch):
    products = (ts.SeedProduct("A", NUMBER), ts.SeedProduct("B", "ES-99999"))
    assert _numbers(monkeypatch, {NUMBER: 200, "ES-99999": 404}, products) == ["ES-99999"]


@pytest.mark.parametrize("answer", [503, 401, 500, httpx.ConnectError("down")])
def test_a_silent_catalogue_stops_before_writing(monkeypatch, answer):
    with pytest.raises(HTTPException) as exc:
        _check(monkeypatch, answer, (ts.SeedProduct("A", NUMBER),))
    assert exc.value.status_code == 503 and exc.value.detail["code"] == "catalogue_unavailable"


def test_the_number_is_escaped_in_the_catalogue_path(monkeypatch):
    seen = []

    class Client:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, headers):
            seen.append(url)
            return SimpleNamespace(status_code=200, json=lambda: {"numero_registro": " 25/123 "})
    monkeypatch.setattr(ts.httpx, "Client", Client)
    assert ts._catalogue_answer(T, "25/123") == (200, "25/123")
    assert seen[0].endswith("/api/modules/cue/productos-ropo/25%2F123")


# ── broker shapes ─────────────────────────────────────────────────────────────

class SyncClient:
    context_url = "http://ctx/context.jsonld"

    def __init__(self):
        self.created = []

    def create_entity(self, entity):
        self.created.append(entity)


def test_a_use_is_written_with_its_sowing_product_and_crop_as_relationships(monkeypatch):
    client = SyncClient()
    monkeypatch.setattr(orion_ops, "_get_client", lambda tenant: client)
    orion_ops.create_operation(T, parcel_id=P, operation_type="pesticide", work_order="SEED-2026-11-10",
                               operator="u1", status="completed", entity_id=USE, sowing_id=DET,
                               product_type_id=PRODUCT, crop_id=PLANNED["id"], startedAt="2026-11-10T12:00:00Z",
                               plannedStartAt="2026-11-01T00:00:00Z", quantity={"value": 180.0, "unitCode": "KGM"})
    e = client.created[0]
    assert e["operationType"] == {"type": "Property", "value": "pesticide"}
    assert e["hasSowingOperation"] == {"type": "Relationship", "object": DET}
    assert e["hasAgriProductType"] == {"type": "Relationship", "object": PRODUCT}
    assert e["hasAgriCrop"] == {"type": "Relationship", "object": PLANNED["id"]}
    assert e["plannedStartAt"]["value"] == {"@type": "DateTime", "@value": "2026-11-01T00:00:00Z"}
    assert e["quantity"] == {"type": "Property", "value": 180.0, "unitCode": "KGM"}
    assert not any(k in e for k in ("sowing_id", "product_type_id", "crop_id"))


def test_an_unknown_operation_type_is_still_refused(monkeypatch):
    monkeypatch.setattr(orion_ops, "_get_client", lambda tenant: SyncClient())
    with pytest.raises(ValueError):
        orion_ops.create_operation(T, parcel_id=P, operation_type="bogus", work_order="w", operator="u1")


def test_users_cannot_create_or_list_pesticide_operations():
    client = TestClient(app)
    body = {"parcel_id": P, "operation_type": "pesticide", "work_order": "W", "operator": "u1"}
    assert client.post("/api/field-operations/operations", json=body, headers=H).status_code == 400
    assert client.get("/api/field-operations/operations?operation_type=pesticide", headers=H).status_code == 400
    for url in ("/api/field-operations/operations", "/api/field-operations/work-orders"):
        sneaky = {**body, "operation_type": "spraying", "sowing_id": DET}
        assert client.post(url, json=sneaky, headers=H).status_code == 400
        assert client.post(url, json=body, headers=H).status_code == 400


def test_the_operation_list_leaves_uses_out_in_the_query(monkeypatch):
    seen = {}

    class Session:
        def get(self, url, params, headers, timeout):
            seen.update(params)
            return SimpleNamespace(status_code=200, json=lambda: [])
    client = SimpleNamespace(_session=Session(), _url=lambda p: p, _headers=lambda c: {}, timeout=5)
    monkeypatch.setattr(orion_ops, "_get_client", lambda tenant: client)
    orion_ops.query_operations(T, status="completed")
    assert seen["q"] == 'status=="completed";(operationType!="pesticide"|!hasSowingOperation)'


# ── record a sowing ───────────────────────────────────────────────────────────

def _post(body):
    return TestClient(app).post(URL, headers=H, json=body)


def test_a_sowing_with_treated_seed_writes_lot_kg_and_one_use_per_product(env, seed):
    r = _post(_sow(client_id=CID, batch="L-7", quantity=180,
                   treatedSeed=SEED + [{"name": "Semilla casera"}]))
    assert r.status_code == 201, r.text
    sowing = env["created"][0][1]
    assert sowing["batch"] == "L-7" and sowing["quantity"] == {"value": 180.0, "unitCode": "KGM"}
    assert "treatedSeed" not in sowing
    assert seed.asked == [NUMBER]
    (_, use), (_, free) = seed.uses
    assert use["entity_id"] == USE and use["operation_type"] == "pesticide" and use["status"] == "completed"
    assert use["sowing_id"] == DET and use["product_type_id"] == PRODUCT and use["parcel_id"] == P
    assert use["crop_id"] == PLANNED["id"]  # the crop the sowing landed on, as a later spraying resolves it
    assert use["startedAt"] == use["endedAt"] == sowing["endedAt"] == "2026-11-10T12:00:00Z"
    assert free["product_type_id"] == FREE and free["entity_id"] == f"{DET}-seed-x-semilla-casera"
    products = env["orion"].entities
    assert set(products) == {PRODUCT, FREE, f"urn:ngsi-ld:AgriApp:{T}:mapa-rpf"}
    assert seed.registered == [USE, f"{DET}-seed-x-semilla-casera"]
    assert r.json()["treatedSeed"] == {"uses": [
        {"operation_id": USE, "registration": {"status": "registered", "faltan": []}},
        {"operation_id": f"{DET}-seed-x-semilla-casera", "registration": {"status": "registered", "faltan": []}}],
        "notInCatalogue": []}
    log = use["modificationLog"][0]
    assert log["by"] == "u1" and log["new"] == "completed" and log["method"] == "treated_seed"


def test_a_sowing_without_treated_seed_answers_as_before(env, seed):
    r = _post(_sow(client_id=CID))
    assert r.status_code == 201 and "treatedSeed" not in r.json()
    assert seed.asked == [] and seed.uses == [] and "batch" not in env["created"][0][1]


def test_treated_seed_needs_a_client_id(env, seed):
    r = _post(_sow(treatedSeed=SEED))
    assert r.status_code == 422 and r.json()["detail"]["code"] == "client_id_required"
    assert env["created"] == [] and seed.uses == []


def test_an_unknown_number_is_recorded_with_a_notice(env, seed):
    r = _post(_sow(client_id=CID, treatedSeed=[{"name": "X", "registryNumber": "ES-99999"}]))
    assert r.status_code == 201, r.text
    assert r.json()["treatedSeed"]["notInCatalogue"] == ["ES-99999"]
    assert [u[1]["entity_id"] for u in seed.uses] == [f"{DET}-seed-es-99999"]


def test_a_silent_catalogue_writes_nothing(env, seed):
    seed.catalogue = {NUMBER: 503}
    r = _post(_sow(client_id=CID, treatedSeed=SEED))
    assert r.status_code == 503 and r.json()["detail"]["code"] == "catalogue_unavailable"
    assert env["created"] == [] and seed.uses == []


def test_uses_that_fail_are_finished_by_the_same_request_again(env, seed):
    seed.use_fails = True
    r = _post(_sow(client_id=CID, treatedSeed=SEED))
    assert r.status_code == 503 and r.json()["detail"] == {"code": "treated_seed_not_saved", "operation_id": DET}
    assert len(env["created"]) == 1 and seed.uses == []
    # The retry finds the stored sowing and writes only its use; a third request writes nothing new.
    env["orion"].stored[DET] = _stored(endedAt={"type": "Property",
                                                "value": {"@type": "DateTime", "@value": "2026-11-10T12:00:00Z"}})
    seed.use_fails = False
    env["orion"].ops = [SOWN]
    for _ in range(2):
        again = _post(_sow(client_id=CID, treatedSeed=SEED))
        assert again.status_code == 200 and again.json()["duplicate"] is True
        assert [u["operation_id"] for u in again.json()["treatedSeed"]["uses"]] == [USE]
    assert len(env["created"]) == 1 and [u[1]["entity_id"] for u in seed.uses] == [USE]
    assert seed.uses[0][1]["startedAt"] == "2026-11-10T12:00:00Z" and seed.uses[0][1]["crop_id"] == PLANNED["id"]


def test_a_repeated_sowing_without_treated_seed_writes_no_use(env, seed):
    env["orion"].stored[DET] = _stored()
    r = _post(_sow(client_id=CID))
    assert r.status_code == 200 and "treatedSeed" not in r.json() and seed.uses == []


# ── complete a planned sowing, then add its treated seed ─────────────────────

SOWN = {"id": DET, "type": "AgriParcelOperation", "hasAgriParcel": P, "operationType": "sowing",
        "status": "completed", "endedAt": "2026-11-10T12:00:00Z"}
PLANNED_SOWING = {"id": DET, "status": {"value": "in_progress"}, "operationType": {"value": "sowing"},
                  "hasAgriParcel": {"type": "Relationship", "object": P}, "cropType": {"value": "TRZAX"},
                  "variety": {"value": "KWS"}, "seedingRate": {"value": 180}}
COMPLETED_SOWING = {**PLANNED_SOWING, "status": {"value": "completed"},
                    "endedAt": {"value": {"@type": "DateTime", "@value": "2026-11-10T09:30:00Z"}}}


@pytest.fixture
def complete(seed, monkeypatch):
    state = SimpleNamespace(updates=[], entity=dict(PLANNED_SOWING), crop_fails=False,
                            orion=SeedOrion([PLANNED], ops=[SOWN]))

    def done(tenant_id, operation_id, ended_at=None, extra_attrs=None, **kw):
        state.updates.append((operation_id, ended_at, extra_attrs))
        return {}

    def client(*a, **k):
        if state.crop_fails:
            async def boom(*a, **k):
                raise httpx.ConnectError("down")
            state.orion.query_entities = boom
        return state.orion

    monkeypatch.setattr(ops_api, "_get_or_404", lambda t, i: state.entity)
    monkeypatch.setattr(ops_api, "complete_operation", done)
    monkeypatch.setattr(ops_api, "OrionClient", client)
    return state


COMPLETE = f"/api/field-operations/operations/{DET}/complete"
ADD = f"/api/field-operations/operations/{DET}/treated-seed"


def test_completing_a_sowing_writes_lot_and_kg_and_refuses_products(seed, complete):
    r = TestClient(app).post(COMPLETE, headers=H, json={"batch": "L-7", "quantity": 95})
    assert r.status_code == 200, r.text
    _, _, extra = complete.updates[0]
    assert extra["batch"] == "L-7" and extra["quantity"] == {"value": 95.0, "unitCode": "KGM"}
    # Products go to their own route once the sowing is completed: a completion never carries them.
    refused = TestClient(app).post(COMPLETE, headers=H, json={"treatedSeed": SEED})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "treated_seed_separate"
    assert len(complete.updates) == 1 and seed.uses == []


def test_treated_seed_is_added_to_a_completed_sowing_with_the_crop_it_sowed(seed, complete):
    refused = TestClient(app).post(ADD, headers=H, json={"treatedSeed": SEED})
    assert refused.status_code == 422 and refused.json()["detail"]["code"] == "not_a_completed_sowing"
    complete.entity = COMPLETED_SOWING
    for _ in range(2):  # adding again writes nothing new
        r = TestClient(app).post(ADD, headers=H, json={"treatedSeed": SEED})
        assert r.status_code == 200, r.text
        assert r.json()["treatedSeed"]["uses"][0]["operation_id"] == USE
    (_, use), = seed.uses
    assert use["crop_id"] == PLANNED["id"] and use["startedAt"] == "2026-11-10T09:30:00Z"
    assert TestClient(app).post(ADD, headers=H, json={"treatedSeed": []}).status_code == 422


def test_unreadable_crop_data_adds_nothing(seed, complete):
    complete.entity, complete.crop_fails = COMPLETED_SOWING, True
    r = TestClient(app).post(ADD, headers=H, json={"treatedSeed": SEED})
    assert r.status_code == 503 and r.json()["detail"]["code"] == "crop_data_unavailable" and seed.uses == []


def test_a_sowing_id_that_cannot_carry_a_use_is_refused_before_writing(seed, complete):
    odd = "urn:ngsi-ld:AgriParcelOperation:tenant-a:plan.2026"
    complete.entity = {**COMPLETED_SOWING, "id": odd}
    r = TestClient(app).post(f"/api/field-operations/operations/{odd}/treated-seed", headers=H,
                             json={"treatedSeed": SEED})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "sowing_id_unsupported"
    assert seed.uses == [] and complete.orion.entities == {}


# ── the crop a use takes ──────────────────────────────────────────────────────

ACTIVE_MAIN = {"id": "urn:ngsi-ld:AgriCrop:t:p1:main", "type": "AgriCrop", "refAgriParcel": P, "status": "active",
               "cropRole": "main_crop", "species": "TRZAX", "plantingDate": "2026-10-01",
               "plantingDateSource": "manual", "expectedTerminationDate": "2027-07-31"}
PLANNED_COVER = {**PLANNED, "id": "urn:ngsi-ld:AgriCrop:t:p1:cover", "cropRole": "cover_crop", "species": "VICSA"}


def test_a_cover_sown_under_a_standing_main_crop_takes_the_cover_not_the_main():
    from app.services.record import match_record, sown_crop, treated_crop
    crops, day, today = [ACTIVE_MAIN, PLANNED_COVER], date(2026, 11, 10), date(2026, 11, 20)
    landed = match_record(P, crops, [], "sowing", day, today)
    assert landed.ok and landed.crop_id == PLANNED_COVER["id"]
    ops = [SOWN]
    assert sown_crop(P, crops, ops, DET, today) == landed.crop_id
    # The spraying resolver would name the main crop: the reason it is not used for a use.
    assert treated_crop(P, crops, ops, day, today, None) == ACTIVE_MAIN["id"]


def test_a_use_takes_no_crop_when_its_sowing_moves_no_cycle():
    from app.services.record import sown_crop
    assert sown_crop(P, [ACTIVE_MAIN], [], DET, date(2026, 11, 20)) is None


def test_a_use_among_the_operations_changes_no_cycle_for_harvests_or_sprayings():
    from app.services.record import current_cycle, match_record
    use = {"id": USE, "type": "AgriParcelOperation", "hasAgriParcel": P, "operationType": "pesticide",
           "status": "completed", "endedAt": "2026-11-10T12:00:00Z", "hasSowingOperation": DET,
           "hasAgriCrop": PLANNED["id"]}
    crops, today = [PLANNED], date(2027, 7, 20)
    for at in (date(2026, 12, 1), date(2027, 7, 15)):
        assert current_cycle(P, crops, [SOWN, use], at, today) == current_cycle(P, crops, [SOWN], at, today)
    h = match_record(P, crops, [SOWN, use], "harvesting", date(2027, 7, 15), today)
    assert h == match_record(P, crops, [SOWN], "harvesting", date(2027, 7, 15), today) and h.ok


# ── CUE ───────────────────────────────────────────────────────────────────────

SEED_USE = {"id": USE, "operationType": {"type": "Property", "value": "pesticide"},
            "status": {"type": "Property", "value": "completed"},
            "hasAgriParcel": {"type": "Relationship", "object": P},
            "hasSowingOperation": {"type": "Relationship", "object": DET},
            "endedAt": {"type": "Property", "value": {"@type": "DateTime", "@value": "2026-11-10T12:00:00Z"}}}


def test_a_use_goes_to_cue_as_a_treatment_with_only_its_operation():
    assert cb._build_siex_payload(SEED_USE) == {"operation_id": USE, "parcela_id": P, "fecha": "2026-11-10"}
    authored = {**SEED_USE, "operator": {"type": "Property", "value": "u1"}}
    assert cb._build_siex_payload(authored)["usuario"] == "u1"
    assert cb.is_seed_use(SEED_USE)
    bare = {k: v for k, v in SEED_USE.items() if k != "hasSowingOperation"}
    assert not cb.is_seed_use(bare) and cb._build_siex_payload(bare) == {}
    assert cb.is_seed_use({**bare, "nkz:hasSowingOperation": SEED_USE["hasSowingOperation"]})


def test_a_use_is_posted_to_the_treatments_endpoint(monkeypatch):
    posted = []

    class Client:
        def __init__(self, timeout):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json, headers):
            posted.append((url, json))
            return SimpleNamespace(status_code=201)
    monkeypatch.setattr(cb.httpx, "AsyncClient", Client)
    monkeypatch.setattr(cb, "_parcel_zone_for", lambda t, e, g: None)
    asyncio.run(cb._post_record(T, SEED_USE, lambda t, i: None, replace=False))
    assert posted[0][0].endswith("/api/modules/cue/tratamientos") and posted[0][1]["operation_id"] == USE


def test_a_completed_use_is_registered_and_a_bare_pesticide_is_not(monkeypatch):
    posts = []

    async def post(tenant_id, entity, get_entity, *, replace):
        posts.append(entity["id"])
        return SimpleNamespace(status_code=201, json=lambda: {"id": "urn:ngsi-ld:AgriPhytosanitary:t:x"})
    monkeypatch.setattr(cb, "_post_record", post)
    monkeypatch.setattr("app.orion_ops.update_entity_attrs", lambda *a: None)
    entity = {"value": SEED_USE}
    monkeypatch.setattr("app.orion_ops.get_entity", lambda t, i: entity["value"])
    assert asyncio.run(cb._register_spraying(T, USE)) == {"status": "registered", "faltan": []}
    entity["value"] = {k: v for k, v in SEED_USE.items() if k != "hasSowingOperation"}
    assert asyncio.run(cb._register_spraying(T, USE)) is None
    assert posts == [USE]


def test_who_recorded_a_use_may_register_it_by_hand():
    mine = {**SEED_USE, "operator": {"type": "Property", "value": "u1"}}
    assert cb._completed_spraying_by(mine, "u1") and not cb._completed_spraying_by(mine, "u2")
    bare = {k: v for k, v in mine.items() if k != "hasSowingOperation"}
    assert not cb._completed_spraying_by(bare, "u1")


def test_record_uses_ids_are_deterministic_and_any_store_error_is_a_503(monkeypatch):
    client = SeedOrion()
    calls = []

    def create(tenant_id, **kw):
        calls.append(kw)
        if len(calls) == 2:
            raise requests.ConnectionError("down")
        return {}
    monkeypatch.setattr(ts, "create_operation", create)
    args = dict(sowing_id=DET, parcel_id=P, stamp="2026-11-10T12:00:00Z", crop_id=None)
    products = ts.parse_products(SEED)
    assert asyncio.run(ts.record_uses(client, T, "u1", products=products, **args)) == [USE]
    assert "crop_id" not in calls[0]
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ts.record_uses(client, T, "u1", products=products, **args))
    assert exc.value.status_code == 503 and exc.value.detail["code"] == "treated_seed_not_saved"
    with pytest.raises(HTTPException) as odd:  # an id that cannot carry a use: refused, nothing written
        asyncio.run(ts.record_uses(client, T, "u1", products=products,
                                   **{**args, "sowing_id": "urn:ngsi-ld:AgriParcelOperation:t:a.b"}))
    assert odd.value.status_code == 422 and len(calls) == 2


def test_a_sowing_that_moves_several_cycles_names_none(monkeypatch):
    from app.services import record as rec

    def cycles(*ids_starts):
        return SimpleNamespace(cycles=[SimpleNamespace(crop_id=i, start=st) for i, st in ids_starts])

    def resolve(parcel, crops, ops, at):
        with_it = any(o.get("id") == DET for o in ops)
        return cycles(("a", 2 if with_it else 1), ("b", 2 if with_it else 1)) if with_it else cycles(("a", 1), ("b", 1))
    monkeypatch.setattr(rec, "resolve_crop_cycles", resolve)
    assert rec.sown_crop(P, [], [SOWN], DET, date(2026, 11, 20)) is None


# ── review follow-ups ─────────────────────────────────────────────────────────

def test_without_cue_numbers_are_not_asked_and_carry_no_notice(monkeypatch, cue_installed):
    cue_installed.installed = False
    asked = []
    monkeypatch.setattr(ts, "_catalogue_answer", lambda t, n: asked.append(n) or (500, None))
    products = ts.parse_products(SEED)
    assert asyncio.run(ts.check_numbers(T, products)) == (products, []) and asked == []


def test_installations_down_is_a_503(monkeypatch):
    import importlib
    from nkz_platform_sdk import installations
    fresh = importlib.reload(ts)  # the module function, not the fixture's stand-in

    async def down(module_id, **kw):
        raise installations.InstalledTenantsUnavailable("down")
    monkeypatch.setattr(installations, "installed_tenants", down)
    with pytest.raises(HTTPException) as exc:
        asyncio.run(fresh._cue_installed(T))
    assert exc.value.status_code == 503 and exc.value.detail["code"] == "catalogue_unavailable"


def test_unknown_installations_stop_before_writing(cue_installed):
    cue_installed.error = HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})
    with pytest.raises(HTTPException) as exc:
        asyncio.run(ts.check_numbers(T, ts.parse_products(SEED)))
    assert exc.value.status_code == 503




@pytest.mark.parametrize("status,body,expected", [
    (404, {"error": "Producto ROPO no encontrado"}, (404, None)),
    (404, "<html>not found</html>", (502, None)),
    (200, {"numero_registro": "ES-00599"}, (200, "ES-00599")),
])
def test_only_cue_saying_so_makes_a_number_unknown(monkeypatch, status, body, expected):
    class Resp:
        status_code = status

        def json(self):
            if isinstance(body, dict):
                return body
            raise ValueError("not json")

    class Client:
        def __init__(self, timeout):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *a):
            return False

        def get(self, url, headers):
            return Resp()
    monkeypatch.setattr(ts.httpx, "Client", Client)
    assert ts._catalogue_answer(T, NUMBER) == expected


def test_a_later_sowing_of_a_started_cycle_takes_its_own_link(monkeypatch):
    from app.services import record as rec
    # Removing the sowing moves no cycle (another sowing started it): only its own link can name the crop.
    monkeypatch.setattr(rec, "resolve_crop_cycles", lambda parcel, crops, ops, at: SimpleNamespace(
        cycles=[SimpleNamespace(crop_id=PLANNED["id"], start=1), SimpleNamespace(crop_id="other", start=1)]))
    at = date(2026, 11, 20)
    assert rec.sown_crop(P, [], [{**SOWN, "hasAgriCrop": {"object": PLANNED["id"]}}], DET, at) == PLANNED["id"]
    assert rec.sown_crop(P, [], [{**SOWN, "refAgriCrop": PLANNED["id"]}], DET, at) == PLANNED["id"]
    assert rec.sown_crop(P, [], [{**SOWN, "hasAgriCrop": "urn:ngsi-ld:AgriCrop:t:elsewhere"}], DET, at) is None
    assert rec.sown_crop(P, [], [SOWN], DET, at) is None


def test_uses_failing_leave_variety_and_reconcile_done(env, seed):
    seed.use_fails = True
    r = _post(_sow(client_id=CID, treatedSeed=SEED, variety="Califa"))
    assert r.status_code == 503 and env["reconciled"] == [("tenant-a", P)]
