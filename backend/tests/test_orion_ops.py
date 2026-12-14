"""Tests for app.orion_ops — SyncOrionClient migration."""
from unittest.mock import MagicMock, PropertyMock, patch

import pytest
import requests

from app.orion_ops import (
    EntityAlreadyExists,
    create_operation,
    get_entity,
    update_entity_attrs,
    start_operation,
    complete_operation,
    enrich_from_isobus,
    query_operations,
    extrapolate_to_full_parcel,
)


# ---------------------------------------------------------------------------
# Fixtures
# ---------------------------------------------------------------------------

@pytest.fixture
def mock_client():
    """Return a MagicMock that mimics SyncOrionClient."""
    client = MagicMock()
    client.context_url = "http://test-context.example.com/ngsi-ld-context.json"
    client.base_url = "http://orion-ld-service:1026"
    client.timeout = 30.0

    # _headers returns a dict that the caller can inspect
    def _headers(content_type="application/json"):
        return {
            "NGSILD-Tenant": "test-tenant",
            "Fiware-Service": "test-tenant",
            "Fiware-ServicePath": "/",
            "Content-Type": content_type,
        }
    client._headers = _headers

    # _url builds a full URL from a path
    def _url(path):
        return f"http://orion-ld-service:1026{path}"
    client._url = _url

    # _session is a MagicMock so we can assert calls on it for raw requests
    client._session = MagicMock()
    return client


@pytest.fixture(autouse=True)
def patch_client(mock_client):
    """Patch SyncOrionClient in app.orion_ops for every test."""
    with patch("app.orion_ops.SyncOrionClient", return_value=mock_client) as patched:
        yield patched


# ---------------------------------------------------------------------------
# create_operation
# ---------------------------------------------------------------------------

class TestCreateOperation:
    def test_create_operation_basic(self, mock_client):
        """Minimal call produces a valid NGSI-LD entity dict."""
        result = create_operation(
            "test-tenant", "parcel:001", "spraying", "WO-001", "op@example.com",
        )

        entity = mock_client.create_entity.call_args[0][0]
        assert entity["id"].startswith("urn:ngsi-ld:AgriParcelOperation:test-tenant:")
        assert entity["type"] == "AgriParcelOperation"
        assert entity["hasAgriParcel"] == {"type": "Relationship", "object": "parcel:001"}
        assert entity["operationType"] == {"type": "Property", "value": "spraying"}
        assert entity["workOrder"] == {"type": "Property", "value": "WO-001"}
        assert entity["status"] == {"type": "Property", "value": "planned"}
        assert entity["operator"] == {"type": "Property", "value": "op@example.com"}
        assert entity["dataSource"] == {"type": "Property", "value": "manual"}
        assert entity["@context"] == ["http://test-context.example.com/ngsi-ld-context.json"]
        assert "dateCreated" in entity
        assert "modificationLog" in entity

        # The returned dict matches the entity sent
        assert result is entity

    def test_create_operation_uses_the_given_entity_id(self, mock_client):
        eid = "urn:ngsi-ld:AgriParcelOperation:t:abc"
        result = create_operation("t", "parcel:1", "spraying", "WO", "op", entity_id=eid)
        assert result["id"] == eid
        assert mock_client.create_entity.call_args[0][0]["id"] == eid

    def test_create_operation_writes_the_applicator_and_the_equipment(self, mock_client):
        create_operation("t", "parcel:1", "spraying", "WO", "user-1", status="completed",
                         operator_ref="urn:nkz:cue:t:aplicador:3", machine=[{"idmachine": "ROMA-1"}])
        entity = mock_client.create_entity.call_args[0][0]
        assert entity["hasOperator"] == {"type": "Relationship", "object": "urn:nkz:cue:t:aplicador:3"}
        assert entity["machine"] == {"type": "Property", "value": [{"idmachine": "ROMA-1"}]}
        assert entity["operator"] == {"type": "Property", "value": "user-1"}  # who recorded it, unchanged
        assert "operator_ref" not in entity

    @pytest.mark.parametrize("status,text", [(409, "AlreadyExists"), (422, '{"title":"Entity already exists"}')])
    def test_create_operation_flags_an_existing_entity(self, mock_client, status, text):
        resp = MagicMock(status_code=status, text=text)
        mock_client.create_entity.side_effect = requests.HTTPError(response=resp)
        with pytest.raises(EntityAlreadyExists):
            create_operation("t", "parcel:1", "spraying", "WO", "op", entity_id="urn:x")

    def test_create_operation_other_failures_stay_runtime_errors(self, mock_client):
        resp = MagicMock(status_code=500, text="boom")
        mock_client.create_entity.side_effect = requests.HTTPError(response=resp)
        with pytest.raises(RuntimeError) as ei:
            create_operation("t", "parcel:1", "spraying", "WO", "op")
        assert not isinstance(ei.value, EntityAlreadyExists)

    def test_create_operation_keeps_unit_code_on_extra_attr(self, mock_client):
        create_operation(
            "test-tenant", "parcel:001", "fertilization", "WO-001", "op@example.com",
            nitrogenContent={"value": 15.0, "unitCode": "P1"},
        )
        entity = mock_client.create_entity.call_args[0][0]
        assert entity["nitrogenContent"] == {"type": "Property", "value": 15.0, "unitCode": "P1"}

    def test_create_operation_uses_hasAgriParcel_not_ref(self, mock_client):
        """Must use FIWARE-standard hasAgriParcel (not deprecated refAgriParcel)."""
        create_operation("test", "parcel:x", "spraying", "WO-001", "op@example.com")
        entity = mock_client.create_entity.call_args[0][0]
        assert "hasAgriParcel" in entity
        assert "refAgriParcel" not in entity

    def test_create_operation_with_tractor_and_implement(self, mock_client):
        """Relationships for tractor_id and implement_id."""
        create_operation(
            "test", "parcel:x", "tillage", "WO-002", "op@example.com",
            tractor_id="tractor:abc", implement_id="implement:xyz",
        )
        entity = mock_client.create_entity.call_args[0][0]
        assert entity["usesTractor"] == {"type": "Relationship", "object": "tractor:abc"}
        assert entity["usesImplement"] == {"type": "Relationship", "object": "implement:xyz"}

    def test_create_operation_invalid_type(self):
        """Raises ValueError for unknown operation types."""
        with pytest.raises(ValueError, match="Invalid operationType"):
            create_operation("test", "parcel:x", "invalid_op", "WO-001", "op@example.com")

    def test_create_operation_with_planned_date(self, mock_client):
        """plannedDate should be DateTime-typed, not plain string."""
        create_operation(
            "test", "parcel:x", "spraying", "WO-001", "op@example.com",
            planned_date="2026-06-15T10:00:00Z",
            assigned_to="juan@example.com",
            source="odoo",
            external_ref="ODT-0042",
        )

        entity = mock_client.create_entity.call_args[0][0]
        assert entity["plannedDate"]["value"]["@type"] == "DateTime"
        assert entity["plannedDate"]["value"]["@value"] == "2026-06-15T10:00:00Z"
        assert entity["assignedTo"]["value"] == "juan@example.com"
        assert entity["source"]["value"] == "odoo"
        assert entity["externalRef"]["value"] == "ODT-0042"

    def test_create_operation_orion_failure(self, mock_client):
        """Raises RuntimeError when Orion-LD returns an error."""
        mock_client.create_entity.side_effect = requests.HTTPError(
            "400 Client Error",
            response=MagicMock(status_code=400, text="Bad Request"),
        )
        with pytest.raises(RuntimeError, match="Orion-LD create failed"):
            create_operation("test", "parcel:x", "spraying", "WO-001", "op@example.com")


# ---------------------------------------------------------------------------
# get_entity
# ---------------------------------------------------------------------------

class TestGetEntity:
    def test_get_entity_found(self, mock_client):
        mock_client.get_entity.return_value = {"id": "entity:1", "type": "AgriParcelOperation"}
        result = get_entity("test-tenant", "entity:1")
        assert result == {"id": "entity:1", "type": "AgriParcelOperation"}
        mock_client.get_entity.assert_called_once_with("entity:1")

    def test_get_entity_not_found(self, mock_client):
        mock_client.get_entity.side_effect = requests.HTTPError(
            "404 Not Found",
            response=MagicMock(status_code=404, text="Not Found"),
        )
        result = get_entity("test-tenant", "entity:missing")
        assert result is None


# ---------------------------------------------------------------------------
# update_entity_attrs
# ---------------------------------------------------------------------------

class TestUpdateEntityAttrs:
    def test_update_entity_attrs_success(self, mock_client):
        mock_response = MagicMock(status_code=204, text="")
        mock_client._session.patch.return_value = mock_response

        attrs = {"status": {"type": "Property", "value": "completed"}}
        result = update_entity_attrs("test-tenant", "entity:1", attrs)

        assert result == attrs
        mock_client._session.patch.assert_called_once()
        url = mock_client._session.patch.call_args[0][0]
        # Merge-patch on the entity: Orion-LD's PATCH .../attrs only updates attributes that
        # already exist (404 "Attribute Not Found" for new ones, e.g. endedAt on completion).
        assert url.endswith("/ngsi-ld/v1/entities/entity:1")

    def test_update_entity_attrs_partial_update_is_a_failure(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=207, text='{"notUpdated": []}')
        with pytest.raises(RuntimeError, match="Orion-LD patch failed"):
            update_entity_attrs("test-tenant", "entity:1", {"endedAt": {"type": "Property", "value": "x"}})

    def test_update_entity_attrs_failure(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=400, text="Bad")
        with pytest.raises(RuntimeError, match="Orion-LD patch failed"):
            update_entity_attrs("test-tenant", "entity:1", {"status": {"type": "Property", "value": "x"}})


# ---------------------------------------------------------------------------
# start_operation
# ---------------------------------------------------------------------------

class TestStartOperation:
    def test_start_operation(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        result = start_operation("test-tenant", "op:1")

        assert result["status"] == {"type": "Property", "value": "incomplete"}
        assert "startedAt" in result


# ---------------------------------------------------------------------------
# complete_operation
# ---------------------------------------------------------------------------

class TestCompleteOperation:
    def test_complete_operation(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        result = complete_operation("test-tenant", "op:1")

        assert result["status"] == {"type": "Property", "value": "completed"}
        assert "endedAt" in result

    def test_complete_operation_with_extra_attrs(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        extra = {"productName": "Glyphosate", "productRate": {"value": 2.5, "unitCode": "KGM"}}
        result = complete_operation("test-tenant", "op:1", extra_attrs=extra)

        assert result["productName"] == {"type": "Property", "value": "Glyphosate"}
        assert result["productRate"] == {"type": "Property", "value": 2.5, "unitCode": "KGM"}


# ---------------------------------------------------------------------------
# enrich_from_isobus
# ---------------------------------------------------------------------------

class TestEnrichFromIsobus:
    def test_enrich_with_partial_data(self, mock_client):
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        isobus = {"fuelUsed": 12.5, "areaCovered": 2.3}
        result = enrich_from_isobus("test-tenant", "op:1", isobus)

        assert "fuelUsed" in result
        assert result["fuelUsed"]["value"] == 12.5
        assert "areaCovered" in result

    def test_enrich_empty_data(self, mock_client):
        result = enrich_from_isobus("test-tenant", "op:1", {})
        assert result == {}


# ---------------------------------------------------------------------------
# query_operations
# ---------------------------------------------------------------------------

class TestQueryOperations:
    def test_query_by_parcel(self, mock_client):
        mock_response = MagicMock(status_code=200)
        mock_response.json.return_value = [{"id": "op:1", "type": "AgriParcelOperation"}]
        mock_client._session.get.return_value = mock_response

        results = query_operations("test-tenant", parcel_id="parcel:001")
        assert len(results) == 1
        assert results[0]["id"] == "op:1"

        # Verify params passed to _session.get
        _call = mock_client._session.get.call_args
        params = _call[1]["params"]
        assert params["type"] == "AgriParcelOperation"
        assert params["options"] == "keyValues"
        assert 'hasAgriParcel=="parcel:001"' in params["q"]

    def test_query_all(self, mock_client):
        mock_response = MagicMock(status_code=200)
        mock_response.json.return_value = []
        mock_client._session.get.return_value = mock_response

        results = query_operations("test-tenant")
        assert results == []


# ---------------------------------------------------------------------------
# extrapolate_to_full_parcel
# ---------------------------------------------------------------------------

class TestExtrapolateToFullParcel:
    def test_extrapolate(self, mock_client):
        mock_client.get_entity.return_value = {
            "id": "op:1",
            "areaCovered": {"value": 2.0, "unitCode": "HAR"},
            "modificationLog": {"value": []},
        }
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")

        result = extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")
        assert result["areaCovered"]["value"] == 10.0
        assert "modificationLog" in result

    def test_extrapolate_scales_totals_and_never_rates(self, mock_client):
        mock_client.get_entity.return_value = {
            "id": "op:1", "areaCovered": {"value": 2.0, "unitCode": "HAR"},
            **{f: {"value": 3.0} for f in ("waterVolume", "fuelUsed", "harvestedWeight", "seedingRate",
                                           "productRate", "fertilizerRate", "waterPerHectare")},
        }
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")
        body = mock_client._session.patch.call_args[1]["json"]
        assert {k: body[k]["value"] for k in ("waterVolume", "fuelUsed", "harvestedWeight", "areaCovered")} == {
            "waterVolume": 15.0, "fuelUsed": 15.0, "harvestedWeight": 15.0, "areaCovered": 10.0}
        assert set(body) == {"waterVolume", "fuelUsed", "harvestedWeight", "areaCovered", "modificationLog", "dataSource"}

    @pytest.mark.parametrize("held", [[{"field": "x"}], {"field": "x"}])
    def test_extrapolate_logs_who_did_it_after_what_was_there(self, mock_client, held):
        """Orion answers a one-element log as the bare object."""
        mock_client.get_entity.return_value = {
            "id": "op:1", "areaCovered": {"value": 2.0}, "modificationLog": {"value": held}}
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")
        log = extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")["modificationLog"]["value"]
        assert log[0] == {"field": "x"} and len(log) == 2
        assert (log[1]["by"], log[1]["method"]) == ("u1", "extrapolation")

    def test_extrapolate_missing_area(self, mock_client):
        mock_client.get_entity.return_value = {"id": "op:1", "areaCovered": {"value": 0}}
        with pytest.raises(ValueError, match="no areaCovered data"):
            extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")

    def test_extrapolate_entity_not_found(self, mock_client):
        mock_client.get_entity.side_effect = requests.HTTPError(
            "404 Not Found",
            response=MagicMock(status_code=404, text="Not Found"),
        )
        with pytest.raises(ValueError, match="not found"):
            extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")

    def test_extrapolate_missing_unit_omits_unit_code(self, mock_client):
        """When unitCode is missing, no unitCode field should be sent."""
        mock_client.get_entity.return_value = {
            "id": "op:1",
            "areaCovered": {"value": 2.0, "unitCode": "HAR"},
            "fuelUsed": {"value": 10.0},  # No unitCode
        }
        mock_client._session.patch.return_value = MagicMock(status_code=204, text="")

        extrapolate_to_full_parcel("test-tenant", "op:1", 10.0, by="u1")

        patch_call = mock_client._session.patch.call_args
        body = patch_call[1]["json"]
        # fuelUsed should exist but without unitCode
        assert "value" in body["fuelUsed"]
        assert "unitCode" not in body["fuelUsed"]


def test_complete_operation_overrides_started_at(monkeypatch):
    from app import orion_ops
    sent = {}
    monkeypatch.setattr(orion_ops, "update_entity_attrs", lambda t, e, a: sent.update(a))
    orion_ops.complete_operation("tenant-a", "urn:x", ended_at="2026-10-20T12:00:00Z",
                                 started_at="2026-10-20T12:00:00Z")
    assert sent["startedAt"]["value"]["@value"] == "2026-10-20T12:00:00Z"
    assert sent["endedAt"]["value"]["@value"] == "2026-10-20T12:00:00Z"


# ---------------------------------------------------------------------------
# plannedStartAt / plannedEndAt: required by the official schema
# ---------------------------------------------------------------------------

def _planned_dates(entity):
    return {k: entity[k]["value"]["@value"] for k in ("plannedStartAt", "plannedEndAt") if k in entity}


class TestPlannedDates:
    def test_a_recorded_operation_is_planned_on_its_real_dates(self, mock_client):
        create_operation("test-tenant", "parcel:001", "spraying", "REG-1", "u", status="completed",
                         startedAt="2026-12-01T08:00:00Z", endedAt="2026-12-01T10:00:00Z")
        entity = mock_client.create_entity.call_args[0][0]
        assert _planned_dates(entity) == {"plannedStartAt": "2026-12-01T08:00:00Z",
                                          "plannedEndAt": "2026-12-01T10:00:00Z"}

    def test_a_recorded_operation_with_only_a_start_ends_as_planned_on_it(self, mock_client):
        create_operation("test-tenant", "parcel:001", "spraying", "REG-1", "u", status="completed",
                         startedAt="2026-12-01T08:00:00Z")
        entity = mock_client.create_entity.call_args[0][0]
        assert _planned_dates(entity) == {"plannedStartAt": "2026-12-01T08:00:00Z",
                                          "plannedEndAt": "2026-12-01T08:00:00Z"}

    def test_a_given_plan_is_never_replaced_by_the_real_dates(self, mock_client):
        create_operation("test-tenant", "parcel:001", "spraying", "REG-1", "u", status="completed",
                         startedAt="2026-12-01T08:00:00Z", endedAt="2026-12-01T10:00:00Z",
                         plannedStartAt="2026-11-20T00:00:00Z", plannedEndAt="2026-11-25T00:00:00Z")
        entity = mock_client.create_entity.call_args[0][0]
        assert _planned_dates(entity) == {"plannedStartAt": "2026-11-20T00:00:00Z",
                                          "plannedEndAt": "2026-11-25T00:00:00Z"}

    @pytest.mark.parametrize("status", ["planned", "issued"])
    def test_an_operation_still_to_be_done_gets_no_plan_from_its_dates(self, mock_client, status):
        create_operation("test-tenant", "parcel:001", "spraying", "WO-1", "u", status=status,
                         startedAt="2026-12-01T08:00:00Z")
        assert _planned_dates(mock_client.create_entity.call_args[0][0]) == {}

    def test_a_sowing_of_a_crop_season_keeps_no_plan_of_its_own(self, mock_client):
        # The crop cycle reads a seasonal sowing's plannedStartAt as its sowing window.
        create_operation("test-tenant", "parcel:001", "sowing", "REG-1", "u", status="completed",
                         startedAt="2026-12-01T08:00:00Z", cropSeason="2026-2027")
        assert _planned_dates(mock_client.create_entity.call_args[0][0]) == {}

    def test_a_recorded_operation_without_dates_gets_no_plan(self, mock_client):
        create_operation("test-tenant", "parcel:001", "spraying", "REG-1", "u", status="completed")
        assert _planned_dates(mock_client.create_entity.call_args[0][0]) == {}
