"""cue_bridge must call CUE under the /api/modules/cue prefix with internal-service auth."""
from unittest.mock import patch

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

import app.api.cue_bridge as cb


def _client():
    a = FastAPI()
    a.include_router(cb.router)
    return TestClient(a)


class _Resp:
    status_code = 200

    def __init__(self, payload):
        self._p = payload

    def json(self):
        return self._p


class _FakeAsyncClient:
    """Captures the last get/post call into `calls`."""

    calls: list = []

    def __init__(self, *a, **k):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def get(self, url, params=None, headers=None):
        _FakeAsyncClient.calls.append(("GET", url, params, headers))
        return _Resp([{"nombre_comercial": "Prod A"}])

    async def post(self, url, json=None, headers=None):
        _FakeAsyncClient.calls.append(("POST", url, json, headers))
        return _Resp({"id": "siex-1"})


class _FakeSyncClient(_FakeAsyncClient):
    """Synchronous twin of the fake above (same `calls` list)."""

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False

    def get(self, url, params=None, headers=None):
        _FakeAsyncClient.calls.append(("GET", url, params, headers))
        return _Resp([{"nombre_comercial": "Abono A"}])


def _reset():
    _FakeAsyncClient.calls = []


_CROP = {"id": "urn:ngsi-ld:AgriCrop:acmefarm:c1", "type": "AgriCrop",
         "name": {"type": "Property", "value": "Trigo blando"},
         "relatedSource": {"type": "Property", "value": [
             {"application": "urn:ngsi-ld:AgriApplication:eppo-gd", "applicationEntityId": "TRZAW"}]}}
_LIST = "/api/field-operations/cue/productos-autorizados"
_HDR = {"X-User-ID": "u1", "X-Tenant-ID": "acmefarm"}


def _list(query, crop=None, products=None, crop_error=None, list_error=None):
    calls, reads = [], []

    def fake_list(params, tenant_id):
        calls.append((params, tenant_id))
        if list_error:
            raise list_error
        return products if products is not None else [{"nombre_comercial": "Prod A", "numero_registro": "ES-00001"}]

    def fake_get(tenant_id, entity_id):
        reads.append((tenant_id, entity_id))
        if crop_error:
            raise crop_error
        return crop

    with patch.object(cb, "list_products", fake_list), patch.object(cb, "get_entity", fake_get):
        r = _client().get(f"{_LIST}{query}", headers=_HDR)
    return r, calls, reads


def test_list_products_searches_the_chosen_crop_by_eppo_and_name():
    r, calls, reads = _list("?q=%20roundup%20&crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c1&limit=20&cultivo=cebada",
                            crop=_CROP)
    assert r.status_code == 200
    assert r.json() == [{"nombre_comercial": "Prod A", "numero_registro": "ES-00001"}]
    assert reads == [("acmefarm", "urn:ngsi-ld:AgriCrop:acmefarm:c1")]
    # The chosen crop wins over a free `cultivo`: the list matches what the record will be judged on.
    assert calls == [({"q": "roundup", "limit": 20, "cultivo_eppo": "TRZAW", "cultivo": "Trigo blando"}, "acmefarm")]


def test_list_products_without_crop_searches_every_authorised_product():
    r, calls, reads = _list("?q=ro")
    assert r.status_code == 200
    assert reads == []
    assert calls == [({"q": "ro"}, "acmefarm")]


def test_list_products_keeps_the_plain_crop_name_filter():
    r, calls, _ = _list("?cultivo=trigo")
    assert r.status_code == 200
    assert calls == [({"cultivo": "trigo"}, "acmefarm")]


def test_list_products_with_a_crop_known_only_by_name():
    crop = {"id": "urn:ngsi-ld:AgriCrop:acmefarm:c2", "type": "AgriCrop", "name": {"type": "Property", "value": "Olivo"}}
    r, calls, _ = _list("?q=co&crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c2", crop=crop)
    assert r.status_code == 200
    assert calls == [({"q": "co", "cultivo": "Olivo"}, "acmefarm")]


def test_list_products_crop_known_only_by_eppo_drops_a_free_crop_name():
    crop = {"id": "urn:ngsi-ld:AgriCrop:acmefarm:c4", "type": "AgriCrop", "species": {"type": "Property", "value": "HORVW"}}
    r, calls, _ = _list("?q=co&cultivo=trigo&crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c4", crop=crop)
    assert r.status_code == 200
    assert calls == [({"q": "co", "cultivo_eppo": "HORVW"}, "acmefarm")]


@pytest.mark.parametrize("crop", [None, {"id": "urn:ngsi-ld:AgriCrop:acmefarm:c3", "type": "AgriCrop"}])
def test_list_products_never_unfiltered_for_a_crop_that_cannot_be_matched(crop):
    r, calls, _ = _list("?q=ro&crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c3&cultivo=trigo", crop=crop)
    assert r.status_code == 200
    assert r.json() == []
    assert calls == []


def test_list_products_unreadable_crop_is_a_failure_not_an_empty_answer():
    r, calls, _ = _list("?q=ro&crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c1", crop_error=RuntimeError("broker down"))
    assert r.status_code == 502
    assert calls == []


@pytest.mark.parametrize("error", [cb.httpx.ConnectError("down"), ValueError("not a list")])
def test_list_products_cue_failure_is_502(error):
    r, _, _ = _list("?q=ro", list_error=error)
    assert r.status_code == 502


@pytest.mark.parametrize("limit", ["0", "201", "x"])
def test_list_products_rejects_a_bad_limit(limit):
    r, calls, _ = _list(f"?q=ro&limit={limit}")
    assert r.status_code == 422
    assert calls == []


def test_fertilizer_list_reads_no_crop_and_keeps_its_route():
    _reset()
    with patch.object(cb.httpx, "Client", _FakeSyncClient), patch.object(cb, "get_entity") as get:
        r = _client().get(f"{_LIST}?tipo=fertilizante&cultivo=trigo&crop_id=urn:x", headers=_HDR)
    assert r.status_code == 200
    get.assert_not_called()
    method, url, params, headers = _FakeAsyncClient.calls[-1]
    assert url.endswith("/api/modules/cue/productos-fertilizantes")
    assert params == {"cultivo": "trigo"}
    assert headers["X-Internal-Service-Secret"] == cb.INTERNAL_SERVICE_SECRET


def test_product_detail_routes_by_tipo():
    _reset()
    with patch.object(cb.httpx, "AsyncClient", _FakeAsyncClient):
        r = _client().get(
            "/api/field-operations/cue/productos-autorizados/ES-12345?tipo=fitosanitario",
            headers={"X-User-ID": "u1", "X-Tenant-ID": "acmefarm"},
        )
    assert r.status_code == 200
    _, url, _, headers = _FakeAsyncClient.calls[-1]
    assert url.endswith("/api/modules/cue/productos-ropo/ES-12345")
    assert "X-Internal-Service-Secret" in headers


def test_siex_register_uses_prefixed_path_and_internal_auth():
    _reset()
    entity = {
        "id": "urn:ngsi-ld:AgriParcelOperation:acmefarm:op1",
        "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:acmefarm:p1"},
        "type": "AgriParcelOperation",
        "operationType": {"value": "spraying"},
        "productName": {"value": "Fungicida X"},
        "productRegistryRef": {"value": "ES-12345"},
        "productRate": {"value": 1.5},
        "startedAt": {"value": {"@value": "2026-06-30T08:00:00Z"}},
    }
    with patch.object(cb.httpx, "AsyncClient", _FakeAsyncClient), \
         patch("app.orion_ops.get_entity", return_value=entity), \
         patch("app.orion_ops.update_entity_attrs", return_value=None):
        r = _client().post(
            "/api/field-operations/cue/operations/op1/registrar-siex",
            headers={"X-User-ID": "u1", "X-Tenant-ID": "acmefarm", "X-User-Roles": "field_manager"},
        )
    assert r.status_code == 200
    method, url, body, headers = _FakeAsyncClient.calls[-1]
    assert method == "POST"
    assert url.endswith("/api/modules/cue/tratamientos")
    assert headers["X-Internal-Service-Secret"] == cb.INTERNAL_SERVICE_SECRET
    assert body["fecha"] == "2026-06-30"
    assert body["parcela_id"] == "urn:ngsi-ld:AgriParcel:acmefarm:p1"
    assert body["producto_ropo"] == "ES-12345"
    assert body["validar"] is False
    # CUE derives the record from the operation.
    assert body["operation_id"] == "urn:ngsi-ld:AgriParcelOperation:acmefarm:op1"


def test_siex_register_fertilization_maps_cue_fields():
    _reset()
    entity = {
        "id": "urn:ngsi-ld:AgriParcelOperation:acmefarm:op2",
        "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:acmefarm:p1"},
        "type": "AgriParcelOperation",
        "operationType": {"value": "fertilization"},
        "fertilizerType": {"value": "urea"},
        "fertilizerRate": {"value": 200},
        "nitrogenContent": {"value": 46},
        "phosphorusPentoxideContent": {"value": 0},
        "potassiumOxideContent": {"value": 0},
        "startedAt": {"value": {"@value": "2026-06-30T08:00:00Z"}},
    }
    with patch.object(cb.httpx, "AsyncClient", _FakeAsyncClient), \
         patch("app.orion_ops.get_entity", return_value=entity), \
         patch("app.orion_ops.update_entity_attrs", return_value=None):
        r = _client().post(
            "/api/field-operations/cue/operations/op2/registrar-siex",
            headers={"X-User-ID": "u1", "X-Tenant-ID": "acmefarm", "X-User-Roles": "field_manager"},
        )
    assert r.status_code == 200
    method, url, body, headers = _FakeAsyncClient.calls[-1]
    assert method == "POST"
    assert url.endswith("/api/modules/cue/fertilizaciones")
    assert body["tipo"] == "urea"
    assert body["fecha"] == "2026-06-30"
    assert body["contenido_n_pct"] == 46
    assert body["parcela_id"] == "urn:ngsi-ld:AgriParcel:acmefarm:p1"
    assert body["operation_id"] == "urn:ngsi-ld:AgriParcelOperation:acmefarm:op2"


_SPRAYING = {
    "id": "urn:ngsi-ld:AgriParcelOperation:acmefarm:op1",
    "hasAgriParcel": {"type": "Relationship", "object": "urn:ngsi-ld:AgriParcel:acmefarm:p1"},
    "type": "AgriParcelOperation",
    "operationType": {"value": "spraying"},
    "productName": {"value": "Fungicida X"},
    "startedAt": {"value": {"@value": "2026-06-30T08:00:00Z"}},
}


def _register_with_cue_answer(status, payload):
    class _Answer(_Resp):
        status_code = status
        text = str(payload)

    class _Client(_FakeAsyncClient):
        async def post(self, url, json=None, headers=None):
            _FakeAsyncClient.calls.append(("POST", url, json, headers))
            return _Answer(payload)

    _reset()
    with patch.object(cb.httpx, "AsyncClient", _Client), \
         patch("app.orion_ops.get_entity", return_value=_SPRAYING), \
         patch("app.orion_ops.update_entity_attrs", return_value=None) as upd:
        r = _client().post(
            "/api/field-operations/cue/operations/op1/registrar-siex",
            headers={"X-User-ID": "u1", "X-Tenant-ID": "acmefarm", "X-User-Roles": "field_manager"},
        )
    return r, upd


def test_official_record_is_linked_with_work_record():
    record = "urn:ngsi-ld:AgriPhytosanitary:acmefarm:op1"
    r, upd = _register_with_cue_answer(201, {"id": record})
    assert r.status_code == 200
    attrs = upd.call_args[0][2]
    assert attrs == {"workRecord": {"type": "Relationship", "object": record}}


def test_existing_record_answer_200_is_linked_too():
    record = "urn:ngsi-ld:AgriFertilize:acmefarm:op1"
    r, upd = _register_with_cue_answer(200, {"id": record, "created": False})
    assert r.status_code == 200
    assert "workRecord" in upd.call_args[0][2]


def test_legacy_pest_record_keeps_the_old_link():
    # A CUE that still writes AgriPest: workRecord must never point to a pest.
    record = "urn:ngsi-ld:AgriPest:acmefarm:abc"
    r, upd = _register_with_cue_answer(201, {"id": record})
    assert r.status_code == 200
    assert upd.call_args[0][2] == {"siexRecordRef": {"type": "Relationship", "object": record}}


@pytest.mark.parametrize("status,error", [
    (422, "treatment_not_valid"), (410, "record_withdrawn"),
    (409, "operation_not_completed"), (400, "operation_id_required"),
])
def test_cue_refusal_is_passed_through_and_nothing_linked(status, error):
    r, upd = _register_with_cue_answer(status, {"error": error})
    assert r.status_code == status
    assert r.json()["detail"] == {"error": error}
    upd.assert_not_called()


def test_cue_failure_is_502_and_nothing_linked():
    r, upd = _register_with_cue_answer(503, {"error": "ledger_unavailable"})
    assert r.status_code == 502
    upd.assert_not_called()


# --- the catalogue searched on the device ----------------------------------------------------------

_CATALOGUE = "/api/field-operations/cue/catalogo"


def _catalogue(path, crop=None, answer=None, crop_error=None, error=None):
    calls = []

    def fake_read(route, params, tenant_id):
        calls.append((route, params, tenant_id))
        if error:
            raise error
        return answer or {"version": "2026-12-11.3"}

    def fake_get(tenant_id, entity_id):
        if crop_error:
            raise crop_error
        return crop

    with patch.object(cb, "read_catalogue", fake_read), patch.object(cb, "get_entity", fake_get):
        return _client().get(f"{_CATALOGUE}{path}", headers=_HDR), calls


def test_the_compact_catalogue_passes_the_version_the_device_has():
    r, calls = _catalogue("?version=2026-12-04.2", answer={"version": "2026-12-04.2", "sin_cambios": True})
    assert r.status_code == 200 and r.json() == {"version": "2026-12-04.2", "sin_cambios": True}
    assert calls == [("compacto", {"version": "2026-12-04.2"}, "acmefarm")]
    assert _catalogue("")[1] == [("compacto", {}, "acmefarm")]


def test_crop_coverage_asks_for_the_crop_as_the_record_is_judged():
    r, calls = _catalogue("/cobertura?crop_id=urn:ngsi-ld:AgriCrop:acmefarm:c1", crop=_CROP)
    assert r.status_code == 200
    assert calls == [("cobertura", {"cultivo_eppo": "TRZAW", "cultivo": "Trigo blando"}, "acmefarm")]


@pytest.mark.parametrize("crop", [None, {"id": "urn:c", "type": "AgriCrop"}])
def test_a_crop_that_cannot_be_matched_is_said_never_answered_as_without_products(crop):
    r, calls = _catalogue("/cobertura?crop_id=urn:c", crop=crop)
    assert r.status_code == 200 and r.json()["cultivo_reconocido"] is False and calls == []


def test_the_catalogue_failures_are_502_and_a_missing_crop_400():
    assert _catalogue("/cobertura")[0].status_code == 400
    assert _catalogue("/cobertura?crop_id=urn:c", crop_error=RuntimeError("orion down"))[0].status_code == 502
    for error in (httpx.ConnectError("down"), ValueError("not an object")):
        assert _catalogue("", error=error)[0].status_code == 502
        assert _catalogue("/cobertura?crop_id=urn:c", crop=_CROP, error=error)[0].status_code == 502
