"""The spraying pre-check asks CUE for the record's verdict and only reports it."""
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

import app.services.pesticide_validation as pv
from app.main import app

client = TestClient(app)

PARCEL = "urn:ngsi-ld:AgriParcel:acme:p1"
CROP = "urn:ngsi-ld:AgriCrop:acme:c1"
WHEAT = {"id": CROP, "type": "AgriCrop", "species": {"type": "Property", "value": "TRZAX"},
         "name": {"type": "Property", "value": "Trigo"}}
VERDICT = {"estado": "valido", "causa": None, "motivos": [], "avisos": [{"rule": "plazo_seguridad_pendiente"}],
           "version_catalogo": "2026-12-04", "fuente": "MAPA"}


def _entities(parcel=None, crops=None):
    store = {PARCEL: parcel or {"id": PARCEL, "hasAgriCrop": {"type": "Relationship", "object": CROP}}}
    store.update({c["id"]: c for c in (crops if crops is not None else [WHEAT])})
    return lambda tenant, eid: store.get(eid)


def _check(verdict=VERDICT, side_effect=None, parcel=None, crops=None, **kw):
    kw.setdefault("registry_ref", "ES-00001")
    kw.setdefault("crop_id", CROP)
    with patch.object(pv, "get_entity", side_effect=_entities(parcel, crops)), \
         patch.object(pv, "evaluate_treatment", return_value=verdict, side_effect=side_effect) as ev:
        return pv.validate_spraying_product("acme", PARCEL, "Producto A", **kw), ev


class TestVerdictMapping:
    @pytest.mark.parametrize("estado,status", [("valido", "authorized"), ("no_valido", "not_authorized"),
                                               ("no_validado", "unverified")])
    def test_cue_states(self, estado, status):
        res, _ = _check({**VERDICT, "estado": estado, "causa": "x" if estado != "valido" else None})
        assert res.status == status

    def test_verdict_details_are_passed_through(self):
        res, _ = _check()
        assert (res.crop_eppo, res.version_catalogo, res.avisos) == ("TRZAX", "2026-12-04", VERDICT["avisos"])

    @pytest.mark.parametrize("failure", [httpx.HTTPStatusError("404", request=None, response=None),
                                         httpx.ConnectTimeout("t"), ValueError("not json")])
    def test_any_cue_failure_is_unverified_never_red(self, failure):
        # 404 = a CUE that does not have /catalogo/evaluar yet (deploy order).
        res, _ = _check(side_effect=failure)
        assert (res.status, res.causa) == ("unverified", "catalogue_unavailable")

    @pytest.mark.parametrize("body", [{}, {"estado": "otra"}, {"estado": ["valido"]}, ["x"], None])
    def test_a_body_without_a_known_state_is_unverified(self, body):
        res, _ = _check(body)
        assert res.status == "unverified"


class TestInputs:
    def test_without_a_registry_number_there_is_no_verdict(self):
        res, ev = _check(registry_ref="  ")
        assert res.status == "needs_registry" and not ev.called

    def test_the_record_inputs_reach_cue(self):
        _, ev = _check(day="2026-12-05", dose="1,5", unit="L/ha", target="Pulgón")
        params, tenant = ev.call_args.args
        assert tenant == "acme"
        assert params == {"numero_registro": "ES-00001", "cultivo_eppo": "TRZAX", "cultivo": "Trigo",
                          "plaga": "Pulgón", "dosis": "1,5", "unidad": "L/ha", "fecha": "2026-12-05"}

    def test_missing_dose_is_not_sent(self):
        _, ev = _check()
        assert "dosis" not in ev.call_args.args[0]

    def test_the_form_crop_is_judged(self):
        barley = {"id": "urn:ngsi-ld:AgriCrop:acme:c2", "species": {"type": "Property", "value": "HORVX"}}
        _, ev = _check(crops=[WHEAT, barley], crop_id=barley["id"])
        assert ev.call_args.args[0]["cultivo_eppo"] == "HORVX"

    def test_without_a_chosen_crop_the_parcel_crop_is_never_used(self):
        # The record judges the operation's own crop; the parcel's current one may be another.
        with patch.object(pv, "get_entity") as ge, patch.object(pv, "evaluate_treatment") as ev:
            res = pv.validate_spraying_product("acme", PARCEL, "Producto A", registry_ref="ES-1", crop_id="")
        assert res.status == "skipped" and not ge.called and not ev.called

    def test_a_crop_that_does_not_exist_skips(self):
        res, ev = _check(crop_id="urn:ngsi-ld:AgriCrop:acme:gone")
        assert res.status == "skipped" and not ev.called

    def test_unreadable_crop_is_unverified(self):
        with patch.object(pv, "get_entity", side_effect=RuntimeError("Orion-LD get failed (500)")):
            res = pv.validate_spraying_product("acme", PARCEL, "Producto A", registry_ref="ES-1", crop_id=CROP)
        assert (res.status, res.causa) == ("unverified", "crop_unavailable")


class TestCropEppo:
    """Same reading as CUE's legal copy, so the badge and the record judge the same crop."""

    def test_related_source_first(self):
        crop = {"species": {"value": "HORVX"}, "relatedSource": {"type": "Property", "value": [
            {"application": "urn:ngsi-ld:AgriApp:acme:eppo-gd", "applicationEntityId": "trzax"}]}}
        assert pv.crop_eppo(crop) == "TRZAX"

    def test_related_source_of_another_application_is_ignored(self):
        crop = {"relatedSource": {"value": {"application": "urn:ngsi-ld:AgriApp:acme:agrovoc", "applicationEntityId": "TRZAX"}}}
        assert pv.crop_eppo(crop) is None

    def test_expanded_keys_and_one_element_lists_as_in_cue(self):
        crop = {"https://smartdatamodels.org/dataModel.Agrifood/species": {"type": "Property", "value": ["TRZAX"]}}
        assert pv.crop_eppo(crop) == "TRZAX"

    def test_species_only_when_it_is_a_code(self):
        assert pv.crop_eppo({"species": {"value": "TRZAX"}}) == "TRZAX"
        assert pv.crop_eppo({"species": {"value": "trigo"}}) is None
        assert pv.crop_eppo({"species": {"value": "trzax"}}) is None  # case-sensitive, as in CUE


class TestRoute:
    def test_query_parameters_reach_the_check(self):
        with patch("app.api.operations.validate_spraying_product",
                   return_value=pv.PesticideValidationResult(status="authorized", detail="valido",
                                                             crop_eppo="TRZAX", version_catalogo="2026-12-04")) as v:
            resp = client.get("/api/field-operations/validate-pesticide",
                              params={"parcel_id": PARCEL, "product_name": "Producto A", "registry_ref": "ES-1",
                                      "crop_id": CROP, "date": "2026-12-05", "dose": "2", "unit": "L/ha",
                                      "target": "Pulgón"},
                              headers={"X-User-ID": "u1", "X-Tenant-ID": "acme"})
        assert resp.status_code == 200
        body = resp.json()
        assert body["authorized"] is True and body["version_catalogo"] == "2026-12-04"
        assert v.call_args.kwargs == {"registry_ref": "ES-1", "crop_id": CROP, "day": "2026-12-05",
                                      "dose": "2", "unit": "L/ha", "target": "Pulgón"}


class TestCueClient:
    def test_calls_the_verdict_route_with_the_internal_secret(self, monkeypatch):
        import app.services.cue_client as cc
        monkeypatch.setattr(cc, "INTERNAL_SERVICE_SECRET", "s3cr3t")
        seen = {}

        def handler(request):
            seen["url"], seen["headers"] = request.url, request.headers
            return httpx.Response(200, json=VERDICT)

        real = httpx.Client
        monkeypatch.setattr(cc.httpx, "Client", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
        assert cc.evaluate_treatment({"numero_registro": "ES-1"}, "acme") == VERDICT
        assert seen["url"].path == "/api/modules/cue/catalogo/evaluar"
        assert seen["url"].params["numero_registro"] == "ES-1"
        assert seen["headers"]["X-Internal-Service-Secret"] == "s3cr3t" and seen["headers"]["X-Tenant-ID"] == "acme"


class TestOperationsApi:
    def test_create_spraying(self):
        with patch("app.api.operations.create_operation") as mock_create:
            mock_create.return_value = {"id": "urn:ngsi-ld:AgriParcelOperation:t:abc"}

            resp = client.post(
                "/api/field-operations/operations",
                json={
                    "parcel_id": "urn:ngsi-ld:AgriParcel:t:p1",
                    "operation_type": "spraying",
                    "work_order": "WO-1",
                    "operator": "op@example.com",
                    "productName": "Amistar",
                },
                headers={"X-User-ID": "u1", "X-Tenant-ID": "test-tenant"},
            )
            assert resp.status_code == 200
            mock_create.assert_called_once()
