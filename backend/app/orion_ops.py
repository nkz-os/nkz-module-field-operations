"""Orion-LD CRUD operations for AgriParcelOperation entities."""
from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Optional

import requests
from nkz_platform_sdk import SyncOrionClient

from .config import INTERNAL_OPERATION_TYPES, SEED_USE_OPERATION_TYPE, VALID_OPERATION_TYPES

logger = logging.getLogger(__name__)


class EntityAlreadyExists(RuntimeError):
    """Orion refused a create because the entity id is taken."""


def _build_operation_id(tenant_id: str) -> str:
    return f"urn:ngsi-ld:AgriParcelOperation:{tenant_id}:{uuid.uuid4().hex[:12]}"


def _get_client(tenant_id: str) -> SyncOrionClient:
    """Create a SyncOrionClient for the given tenant.

    Reads ORION_LD_URL and CONTEXT_URL from environment (via the SDK).
    """
    return SyncOrionClient(tenant_id)


def create_operation(
    tenant_id: str,
    parcel_id: str,
    operation_type: str,
    work_order: str,
    operator: str,
    data_source: str = "manual",
    status: str = "planned",
    entity_id: Optional[str] = None,
    **extra_attrs,
) -> dict:
    """Create an AgriParcelOperation. ``status="completed"`` records one that already
    happened (with its own startedAt/endedAt), as the UI's record form does."""
    if operation_type not in VALID_OPERATION_TYPES and operation_type not in INTERNAL_OPERATION_TYPES:
        raise ValueError(f"Invalid operationType: {operation_type}")

    entity_id = entity_id or _build_operation_id(tenant_id)
    now = datetime.now(timezone.utc).isoformat()
    client = _get_client(tenant_id)

    entity = {
        "id": entity_id,
        "type": "AgriParcelOperation",
        "@context": [client.context_url],
        "hasAgriParcel": {"type": "Relationship", "object": parcel_id},
        "operationType": {"type": "Property", "value": operation_type},
        "workOrder": {"type": "Property", "value": work_order},
        "status": {"type": "Property", "value": status},
        "operator": {"type": "Property", "value": operator},
        "dataSource": {"type": "Property", "value": data_source},
        "dateCreated": {"type": "Property", "value": {"@type": "DateTime", "@value": now}},
        "modificationLog": {"type": "Property", "value": []},
    }

    if extra_attrs.get("tractor_id"):
        entity["usesTractor"] = {"type": "Relationship", "object": extra_attrs.pop("tractor_id")}
    if extra_attrs.get("implement_id"):
        entity["usesImplement"] = {"type": "Relationship", "object": extra_attrs.pop("implement_id")}

    if extra_attrs.get("crop_id"):
        entity["hasAgriCrop"] = {"type": "Relationship", "object": extra_attrs.pop("crop_id")}
    # A use of treated seed: its sowing and its plant protection product.
    if extra_attrs.get("sowing_id"):
        entity["hasSowingOperation"] = {"type": "Relationship", "object": extra_attrs.pop("sowing_id")}
    if extra_attrs.get("product_type_id"):
        entity["hasAgriProductType"] = {"type": "Relationship", "object": extra_attrs.pop("product_type_id")}
    if extra_attrs.get("operator_ref"):
        # The applicator (CUE master reference); not the user who records, which stays in `operator`.
        entity["hasOperator"] = {"type": "Relationship", "object": extra_attrs.pop("operator_ref")}

    # Handle known attributes with specific NGSI-LD typing
    if extra_attrs.get("planned_date"):
        entity["plannedDate"] = {"type": "Property", "value": {"@type": "DateTime", "@value": extra_attrs.pop("planned_date")}}
    if extra_attrs.get("assigned_to"):
        entity["assignedTo"] = {"type": "Property", "value": extra_attrs.pop("assigned_to")}
    if extra_attrs.get("source"):
        entity["source"] = {"type": "Property", "value": extra_attrs.pop("source")}
    if extra_attrs.get("external_ref"):
        entity["externalRef"] = {"type": "Property", "value": extra_attrs.pop("external_ref")}

    # plannedStartAt/plannedEndAt are required by the official schema and advisory. An operation recorded
    # after the fact had no other plan: it is planned on its real dates. A plan given is never replaced,
    # and a seasonal sowing keeps none, since the crop cycle reads its plannedStartAt as the sowing window.
    if (status == "completed" and extra_attrs.get("startedAt") and "plannedStartAt" not in extra_attrs
            and "cropSeason" not in extra_attrs):
        extra_attrs["plannedStartAt"] = extra_attrs["startedAt"]
        extra_attrs.setdefault("plannedEndAt", extra_attrs.get("endedAt") or extra_attrs["startedAt"])

    for key, value in extra_attrs.items():
        if key in ("startedAt", "endedAt", "plannedStartAt", "plannedEndAt"):
            entity[key] = {"type": "Property", "value": {"@type": "DateTime", "@value": value}}
        elif isinstance(value, dict) and "unitCode" in value:
            entity[key] = {"type": "Property", "value": value["value"], "unitCode": value["unitCode"]}
        elif isinstance(value, dict):
            entity[key] = {"type": "Property", "value": value}
        else:
            entity[key] = {"type": "Property", "value": value}

    try:
        client.create_entity(entity)
    except requests.HTTPError as e:
        code = getattr(e.response, "status_code", None)
        text = getattr(e.response, "text", "") or ""
        if code == 409 or (code == 422 and "already exist" in text.lower()):
            raise EntityAlreadyExists(f"Orion-LD entity already exists ({code})") from e
        raise RuntimeError(
            f"Orion-LD create failed ({code}): {text}"
        ) from e

    logger.info("Created AgriParcelOperation %s (status=%s)", entity_id, status)
    return entity


def is_operation(entity: Optional[dict]) -> bool:
    """True for a stored entity of type AgriParcelOperation (short name, compact name or IRI)."""
    held = (entity or {}).get("type")
    return any(isinstance(t, str) and re.split(r"[/#:]", t)[-1] == "AgriParcelOperation"
               for t in (held if isinstance(held, list) else [held]))


def get_entity(tenant_id: str, entity_id: str) -> Optional[dict]:
    client = _get_client(tenant_id)
    try:
        return client.get_entity(entity_id)
    except requests.HTTPError as e:
        if e.response.status_code == 404:
            return None
        raise RuntimeError(
            f"Orion-LD get failed ({e.response.status_code}): {e.response.text}"
        ) from e


def update_entity_attrs(tenant_id: str, entity_id: str, attrs: dict) -> dict:
    """Merge-patch an entity: creates missing attributes and overwrites existing ones.

    Not PATCH .../attrs: Orion-LD updates only attributes that already exist there and
    answers 207 with "Attribute Not Found" for new ones (startedAt, endedAt and the
    completion fields), applying the rest. SyncOrionClient has no merge-patch, so we use
    the client's _session.patch directly with its header builder.
    """
    client = _get_client(tenant_id)
    resp = client._session.patch(
        client._url(f"/ngsi-ld/v1/entities/{entity_id}"),
        json=attrs,
        headers=client._headers("application/json"),
        timeout=client.timeout,
    )
    if resp.status_code not in (200, 204):
        raise RuntimeError(f"Orion-LD patch failed ({resp.status_code}): {resp.text}")
    return attrs


def start_operation(tenant_id: str, operation_id: str, started_at: Optional[str] = None) -> dict:
    now = started_at or datetime.now(timezone.utc).isoformat()
    update = {
        "status": {"type": "Property", "value": "incomplete"},
        "startedAt": {"type": "Property", "value": {"@type": "DateTime", "@value": now}},
    }
    update_entity_attrs(tenant_id, operation_id, update)
    logger.info("Started operation %s", operation_id)
    return update


def complete_operation(
    tenant_id: str,
    operation_id: str,
    ended_at: Optional[str] = None,
    extra_attrs: Optional[dict] = None,
    started_at: Optional[str] = None,
    raw_attrs: Optional[dict] = None,
) -> dict:
    now = ended_at or datetime.now(timezone.utc).isoformat()
    update = {
        "status": {"type": "Property", "value": "completed"},
        "endedAt": {"type": "Property", "value": {"@type": "DateTime", "@value": now}},
    }
    if started_at:
        update["startedAt"] = {"type": "Property", "value": {"@type": "DateTime", "@value": started_at}}
    if extra_attrs:
        for key, value in extra_attrs.items():
            if isinstance(value, dict) and "unitCode" in value:
                update[key] = {"type": "Property", "value": value["value"], "unitCode": value["unitCode"]}
            else:
                update[key] = {"type": "Property", "value": value}
    if raw_attrs:
        update.update(raw_attrs)  # already NGSI-LD attributes (Relationships)
    update_entity_attrs(tenant_id, operation_id, update)
    logger.info("Completed operation %s", operation_id)
    return update


def enrich_from_isobus(tenant_id: str, operation_id: str, isobus_data: dict) -> dict:
    isobus_map = {
        "fuelUsed": ("fuelUsed", "LTR"),
        "engineHours": ("engineHours", "HUR"),
        "areaCovered": ("areaCovered", "HAR"),
        "seedingRate": ("seedingRate", "KGM"),
        "sprayRate": ("productRate", "KGM"),
        "harvestedWeight": ("harvestedWeight", "KGM"),
    }
    update = {}
    for isobus_field, (ngsi_field, unit) in isobus_map.items():
        val = isobus_data.get(isobus_field)
        if val is not None:
            update[ngsi_field] = {"type": "Property", "value": float(val), "unitCode": unit}
    if update:
        update_entity_attrs(tenant_id, operation_id, update)
        logger.info("ISOBUS enriched %s: %s", operation_id, list(update.keys()))
    return update


SEED_USES_EXCLUDED = f'(operationType!="{SEED_USE_OPERATION_TYPE}"|!hasSowingOperation)'


def query_operations(
    tenant_id: str,
    parcel_id: Optional[str] = None,
    operation_type: Optional[str] = None,
    status: Optional[str] = None,
    work_order: Optional[str] = None,
    limit: int = 100,
    offset: int = 0,
) -> list[dict]:
    """Strict: any Orion error raises (never an empty list). ``offset`` is opt-in paging."""
    q_parts = []
    if parcel_id:
        q_parts.append(f'hasAgriParcel=="{parcel_id}"')
    if operation_type:
        q_parts.append(f'operationType=="{operation_type}"')
    if status:
        q_parts.append(f'status=="{status}"')
    if work_order:
        q_parts.append(f'workOrder=="{work_order}"')
    # A use of treated seed belongs to its sowing: never listed as an operation of its own. In the query, so
    # paging stays exact (harvests also link a sowing: only the pesticide ones go).
    q_parts.append(SEED_USES_EXCLUDED)

    client = _get_client(tenant_id)

    # query_entities in SyncOrionClient does not support options=keyValues,
    # so we use _session directly for backward compatibility with callers.
    params: dict[str, Any] = {"type": "AgriParcelOperation", "options": "keyValues", "limit": limit}
    if offset:
        params["offset"] = offset
    if q_parts:
        params["q"] = ";".join(q_parts)

    resp = client._session.get(
        client._url("/ngsi-ld/v1/entities"),
        params=params,
        headers=client._headers("application/json"),
        timeout=client.timeout,
    )
    if resp.status_code != 200:
        raise RuntimeError(f"Orion-LD query failed ({resp.status_code}): {resp.text}")
    return resp.json()


def query_parcel_names(tenant_id: str, page: int = 1000) -> dict[str, Optional[str]]:
    """Map every AgriParcel id of the tenant to its name (or None). Strict: Orion errors raise."""
    client = _get_client(tenant_id)
    names: dict[str, Optional[str]] = {}
    offset = 0
    while True:
        resp = client._session.get(
            client._url("/ngsi-ld/v1/entities"),
            params={"type": "AgriParcel", "options": "keyValues", "attrs": "name",
                    "limit": page, "offset": offset},
            headers=client._headers("application/json"),
            timeout=client.timeout,
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Orion-LD parcel query failed ({resp.status_code}): {resp.text}")
        rows = resp.json()
        for row in rows:
            name = row.get("name")
            if row.get("id"):
                names[row["id"]] = name if isinstance(name, str) and name.strip() else None
        if len(rows) < page:
            return names
        offset += page


def query_completed_operations_since(
    tenant_id: str,
    operation_type: str,
    since_iso: str,
    page_size: int = 500,
    max_pages: int = 10,
) -> list[dict]:
    """Completed operations of one type that ended at or after ``since_iso`` (keyValues).

    Pages by offset and stops at the first short page or after ``max_pages``. DateTime
    attributes need the ``[@value]`` form in q: a bare ``endedAt>=`` silently returns 0.
    """
    client = _get_client(tenant_id)
    q = (f'operationType=="{operation_type}";status=="completed";'
         f'endedAt[@value]>="{since_iso}"')
    out: list[dict] = []
    for page in range(max_pages):
        params: dict[str, Any] = {
            "type": "AgriParcelOperation", "options": "keyValues", "q": q,
            "limit": page_size, "offset": page * page_size,
        }
        resp = client._session.get(
            client._url("/ngsi-ld/v1/entities"),
            params=params,
            headers=client._headers("application/json"),
            timeout=client.timeout,
        )
        if resp.status_code != 200:
            raise RuntimeError(f"Orion-LD query failed ({resp.status_code}): {resp.text}")
        rows = resp.json()
        out.extend(rows)
        if len(rows) < page_size:
            break
    else:
        # The broker gives no ordering: past the cap the newest rows may be the missing ones.
        logger.warning(
            "completed operations query hit the page cap tenant=%s type=%s rows=%d",
            tenant_id, operation_type, len(out),
        )
    return out


# What adds up over the area. Never a rate: a dose per hectare is the same over the whole parcel.
EXTRAPOLATED_TOTALS = ("waterVolume", "fuelUsed", "harvestedWeight")


def extrapolate_to_full_parcel(tenant_id: str, operation_id: str, parcel_area_ha: float, by: str) -> dict:
    entity = get_entity(tenant_id, operation_id)
    if not entity:
        raise ValueError(f"Entity not found: {operation_id}")

    area_covered = _extract_value(entity, "areaCovered")
    if not area_covered or area_covered <= 0:
        raise ValueError("Cannot extrapolate: no areaCovered data from ISOBUS")

    factor = parcel_area_ha / area_covered

    update = {}
    for field in EXTRAPOLATED_TOTALS:
        val = _extract_value(entity, field)
        unit = _extract_unit(entity, field)
        if val is not None:
            attr = {"type": "Property", "value": round(val * factor, 2)}
            if unit:
                attr["unitCode"] = unit
            update[field] = attr

    update["areaCovered"] = {"type": "Property", "value": parcel_area_ha, "unitCode": "HAR"}

    log_entry = {
        "field": "areaCovered",
        "old": area_covered,
        "new": parcel_area_ha,
        "factor": factor,
        "by": by,
        "at": datetime.now(timezone.utc).isoformat(),
        "method": "extrapolation",
    }
    held = entity.get("modificationLog")
    held = held.get("value") if isinstance(held, dict) else None
    # Orion answers a one-element array as the bare object.
    log = list(held) if isinstance(held, list) else [held] if isinstance(held, dict) else []
    update["modificationLog"] = {"type": "Property", "value": [*log, log_entry]}
    update["dataSource"] = {"type": "Property", "value": "mixed"}

    update_entity_attrs(tenant_id, operation_id, update)
    logger.info("Extrapolated %s: factor=%.2f, updated %d fields", operation_id, factor, len(update) - 2)
    return update


def _extract_value(entity: dict, field: str) -> Optional[float]:
    attr = entity.get(field)
    if isinstance(attr, dict):
        val = attr.get("value")
        return float(val) if val is not None else None
    return None


def _extract_unit(entity: dict, field: str) -> str | None:
    attr = entity.get(field)
    if isinstance(attr, dict):
        return attr.get("unitCode") or None
    return None


def create_suggested_operation(
    tenant_id: str,
    parcel_id: str,
    operation_type: str,
    confidence: float,
    delta_vv_db: float,
    sensing_date: str,
    scene_id: str = "",
) -> str | None:
    """Create a SAR-suggested AgriParcelOperation with status=suggested.

    Idempotent: if a suggested operation already exists for this
    parcel + date + type, returns None (caller should return 409).
    """
    client = _get_client(tenant_id)

    # Idempotency check (via SDK for consistent @context injection)
    q = (
        f'hasAgriParcel=="{parcel_id}"'
        f';operationType=="{operation_type}"'
        f';status=="suggested"'
    )
    existing = client.query_entities(
        type="AgriParcelOperation",
        q=q,
        limit=1,
    )
    if existing:
        logger.info(
            "Suggested operation already exists for %s/%s",
            parcel_id, operation_type,
        )
        return None

    op_id = _build_operation_id(tenant_id)
    entity: dict = {
        "id": op_id,
        "type": "AgriParcelOperation",
        "operationType": {"type": "Property", "value": operation_type},
        "hasAgriParcel": {"type": "Relationship", "object": parcel_id},
        "status": {"type": "Property", "value": "suggested"},
        "dataFidelity": {"type": "Property", "value": "satellite_derived"},
        "plannedStartAt": {
            "type": "Property",
            "value": f"{sensing_date}T06:00:00Z" if sensing_date and "T" not in sensing_date else sensing_date or "",
        },
        "description": {
            "type": "Property",
            "value": f"Detectado por SAR (confianza: {int(confidence * 100)}%). ¿Confirma esta labor?",
        },
        "sarDetection": {
            "type": "Property",
            "value": {
                "confidence": round(float(confidence), 4),
                "deltaVV": round(float(delta_vv_db), 2),
                "sceneId": scene_id or "",
            },
        },
    }

    try:
        client.create_entity(entity)
        logger.info("Created suggested operation %s for %s", op_id, parcel_id)
        return op_id
    except requests.HTTPError as exc:
        logger.warning(
            "Failed to create suggested operation: %d %s",
            exc.response.status_code, exc.response.text[:200],
        )
    return None
