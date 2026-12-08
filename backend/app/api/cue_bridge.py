"""Bridge to nkz-module-cue for SIEX product validation and registration."""
import logging
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
import httpx

from ..config import CUE_API_URL, INTERNAL_SERVICE_SECRET
from ..orion_ops import get_entity
from ..services.cue_client import list_products
from ..services.pesticide_validation import crop_identity
from ..services.spray_time import SprayTimeError, is_user_time, operation_day, parcel_zone

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/field-operations/cue", tags=["cue-bridge"])

# CUE routes live under the module blueprint prefix; internal reads/SIEX writes
# authenticate with the internal-service secret (no user JWT to forward here).
_CUE = f"{CUE_API_URL.rstrip('/')}/api/modules/cue"


def _cue_headers(tenant_id: str) -> dict:
    return {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}


def _get_tenant(request: Request) -> str:
    return request.headers.get("X-Tenant-ID", request.headers.get("NGSILD-Tenant", ""))


def _get_roles(request: Request) -> list:
    raw = request.headers.get("X-User-Roles", "")
    return [r.strip() for r in raw.split(",") if r.strip()]


@router.get("/productos-autorizados")
def list_authorized_products(
    request: Request,
    cultivo: str = Query(None),
    tipo: str = Query("fitosanitario"),
    q: str = Query(None),
    crop_id: str = Query(None),
    limit: Optional[int] = Query(None, ge=1, le=200),
):
    """Products of the catalogue; for phytosanitary products, searchable and limited to the chosen crop.

    Plain ``def``: reading the crop is a blocking broker call, so it runs in the thread pool.
    """
    tenant_id = _get_tenant(request)
    if tipo != "fitosanitario":
        return _get_fertilizers(tenant_id, cultivo)

    params: dict = {}
    if cultivo:
        params["cultivo"] = cultivo
    if q and q.strip():
        params["q"] = q.strip()
    if limit is not None:
        params["limit"] = limit
    crop_ref = (crop_id or "").strip()
    if crop_ref:
        # The chosen crop narrows the list as the record will be judged: its EPPO code first, else its name.
        try:
            crop = get_entity(tenant_id, crop_ref)
        except Exception as exc:  # noqa: BLE001 — reported as a failed list, never as "no product"
            logger.warning("productos-autorizados: crop unreadable tenant=%s crop=%s: %s", tenant_id, crop_ref, exc)
            raise HTTPException(502, "Crop unreadable") from exc
        eppo, name = crop_identity(crop) if crop else (None, None)
        if not eppo and not name:
            # Never an unfiltered list for a crop that cannot be matched: it would offer products of other crops.
            logger.info("productos-autorizados: crop without EPPO code or name tenant=%s crop=%s", tenant_id, crop_ref)
            return []
        params.pop("cultivo", None)
        if eppo:
            params["cultivo_eppo"] = eppo
        if name:
            params["cultivo"] = name
    try:
        return list_products(params, tenant_id)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("productos-autorizados: CUE list unavailable tenant=%s: %s", tenant_id, exc)
        raise HTTPException(502, "CUE product list unavailable") from exc


def _get_fertilizers(tenant_id: str, cultivo: Optional[str]):
    params = {"cultivo": cultivo} if cultivo else {}
    with httpx.Client(timeout=10) as client:
        resp = client.get(f"{_CUE}/productos-fertilizantes", params=params, headers=_cue_headers(tenant_id))
    if resp.status_code != 200:
        raise HTTPException(502, f"CUE service returned {resp.status_code}")
    return resp.json()


@router.get("/productos-autorizados/{registry_ref}")
async def get_product_detail(
    registry_ref: str,
    request: Request,
    tipo: str = Query("fitosanitario"),
):
    tenant_id = _get_tenant(request)
    base = "productos-ropo" if tipo == "fitosanitario" else "productos-fertilizantes"
    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.get(
            f"{_CUE}/{base}/{registry_ref}",
            headers=_cue_headers(tenant_id),
        )
        if resp.status_code == 404:
            raise HTTPException(404, f"Product not found: {registry_ref}")
        if resp.status_code != 200:
            raise HTTPException(502, f"CUE service returned {resp.status_code}")
        return resp.json()


@router.post("/operations/{operation_id}/registrar-siex")
async def register_in_siex(operation_id: str, request: Request):
    """Manual trigger to register a completed operation in CUE/SIEX. Phase 1 only."""
    tenant_id = _get_tenant(request)
    from .operations import _resolve_actor
    if _resolve_actor(_get_roles(request)) not in ("field_manager", "tenant_admin"):
        raise HTTPException(403, "Only field_manager or tenant_admin can register in SIEX")

    from ..orion_ops import get_entity, update_entity_attrs
    entity = get_entity(tenant_id, operation_id)
    if not entity:
        raise HTTPException(404, f"Operation not found: {operation_id}")

    op_type = entity.get("operationType", {}).get("value", "")
    if op_type not in ("spraying", "fertilization"):
        raise HTTPException(400, f"SIEX registration only for spraying/fertilization, not {op_type}")

    payload = _build_siex_payload(entity, _parcel_zone_for(tenant_id, entity, get_entity))
    endpoint = f"{_CUE}/tratamientos" if op_type == "spraying" else f"{_CUE}/fertilizaciones"

    async with httpx.AsyncClient(timeout=10) as client:
        resp = await client.post(endpoint, json=payload, headers=_cue_headers(tenant_id))
    if resp.status_code in _CUE_REFUSALS:
        # CUE refused the record (invalid treatment, withdrawn record, operation not
        # completed, one product per operation...): pass its answer through.
        raise HTTPException(resp.status_code, _cue_error(resp))
    if resp.status_code not in (200, 201):
        raise HTTPException(502, f"CUE registration failed: {resp.text}")
    siex_id = resp.json().get("id", "")

    link = _record_link(siex_id)
    if link:
        update_entity_attrs(tenant_id, operation_id, {
            link: {"type": "Relationship", "object": siex_id}
        })

    return {"siex_id": siex_id, "operation_id": operation_id}


def _parcel_zone_for(tenant_id: str, entity: dict, get_entity):
    """The parcel zone of an operation with a user start time; None otherwise or when unusable (day from endedAt)."""
    if not is_user_time(entity):
        return None
    link = entity.get("hasAgriParcel") or entity.get("refAgriParcel") or {}
    parcel_ref = link.get("object", "") if isinstance(link, dict) else ""
    try:
        return parcel_zone(get_entity(tenant_id, parcel_ref) if parcel_ref else None)
    except SprayTimeError as exc:
        logger.warning("registrar-siex: user start time without a usable parcel zone tenant=%s operation=%s: %s",
                       tenant_id, entity.get("id"), exc.code)
        return None
    except RuntimeError as exc:  # parcel unreadable: CUE reads the operation itself; this day is the legacy field
        logger.warning("registrar-siex: parcel unreadable tenant=%s operation=%s: %s", tenant_id, entity.get("id"), exc)
        return None


# Answers of CUE that are a decision about the record, not a failure of the service.
_CUE_REFUSALS = (400, 404, 409, 410, 422)

# Records that CUE writes as official Smart Data Models; the operation links to them
# through the official AgriParcelOperation.workRecord.
_OFFICIAL_RECORD_PREFIXES = ("urn:ngsi-ld:AgriPhytosanitary:", "urn:ngsi-ld:AgriFertilize:")


def _record_link(siex_id: str) -> str:
    """Attribute that links the operation to its SIEX record.

    TRANSITION: a CUE that still writes AgriPest answers with an AgriPest URN; the
    link then stays `siexRecordRef` so `workRecord` never points to a pest. Remove this
    branch once CUE writes only the official record types (see PENDING).
    """
    if not siex_id:
        return ""
    if siex_id.startswith(_OFFICIAL_RECORD_PREFIXES):
        return "workRecord"
    return "siexRecordRef"


def _cue_error(resp) -> object:
    try:
        return resp.json()
    except ValueError:
        return resp.text


def _machine_id(value) -> str:
    """The identifier in a ``machine`` value: a list of objects, or the single object the broker
    returns for a one-item list, or a bare identifier."""
    if isinstance(value, str):
        return value.strip()
    items = [value] if isinstance(value, dict) else value if isinstance(value, list) else []
    first = items[0] if items and isinstance(items[0], dict) else {}
    return str(first.get("idmachine") or first.get("id") or "").strip()


def _build_siex_payload(entity: dict, zone=None) -> dict:
    """``zone`` is the parcel time zone: the day of an operation with a user start time depends on it."""
    def val(field, default=None):
        attr = entity.get(field)
        return attr.get("value", default) if isinstance(attr, dict) else default

    def rel(field: str) -> str:
        attr = entity.get(field)
        if isinstance(attr, dict):
            return attr.get("object", "") or ""
        return str(attr or "")

    op_type = entity.get("operationType", {}).get("value", "")
    operation_urn = entity.get("id", "")
    fecha = operation_day(entity, zone) or ""
    parcela_id = rel("hasAgriParcel") or rel("refAgriParcel")

    if op_type == "spraying":
        return {
            # CUE derives the record from the operation itself; the remaining fields
            # serve a CUE that still builds the record from this body.
            "operation_id": operation_urn,
            "parcela_id": parcela_id,
            "nombre": val("productName", ""),
            "producto_ropo": val("productRegistryRef", ""),
            "dosis": val("productRate", 0),
            "unidad_dosis": val("productRateUnit", "L/ha"),
            # `target` (Agrifood term in the platform context) is what the record stores; targetPest is legacy.
            "plaga": val("target", "") or val("targetPest", ""),
            # `machine` (Agrifood term) is what the form writes; equipmentRef is legacy.
            "equipo": _machine_id(val("machine")) or val("equipmentRef", ""),
            "aplicador": val("operator", ""),
            "fecha": fecha,
            # TRANSITION: a CUE that builds the record from this body validates it
            # without the crop and would refuse every treatment; the current CUE
            # ignores this flag and always validates. Remove with the AgriPest branch.
            "validar": False,
            "metodo_aplicacion": val("applicationMethod", "foliar"),
            "velocidad_viento": val("windSpeedAtApplication"),
            "observaciones": f"Auto-generado desde AgriParcelOperation {entity.get('id','')}",
        }
    elif op_type == "fertilization":
        return {
            "operation_id": operation_urn,
            "parcela_id": parcela_id,
            "nombre": val("fertilizerType", ""),
            "tipo": val("fertilizerType", ""),
            "producto_fertilizante": val("fertilizerRegistryRef", ""),
            "dosis_kg_ha": val("fertilizerRate", 0),
            "contenido_n_pct": val("nitrogenContent", 0),
            "contenido_p_pct": val("phosphorusPentoxideContent", 0),
            "contenido_k_pct": val("potassiumOxideContent", 0),
            "composicion": val("fertilizerComposition", ""),
            "organico": val("organicFertilizer", False),
            "fecha": fecha,
        }
    return {}
