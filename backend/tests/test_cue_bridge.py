"""cue_bridge must call CUE under the /api/modules/cue prefix with internal-service auth."""
from unittest.mock import patch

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


def _reset():
    _FakeAsyncClient.calls = []


def test_list_products_uses_prefixed_path_and_internal_auth():
    _reset()
    with patch.object(cb.httpx, "AsyncClient", _FakeAsyncClient):
        r = _client().get(
            "/api/field-operations/cue/productos-autorizados?cultivo=trigo",
            headers={"X-User-ID": "u1", "X-Tenant-ID": "acmefarm"},
        )
    assert r.status_code == 200
    method, url, params, headers = _FakeAsyncClient.calls[-1]
    assert url.endswith("/api/modules/cue/productos-ropo")
    assert headers["X-Tenant-ID"] == "acmefarm"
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
