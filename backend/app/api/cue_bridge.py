"""Bridge to nkz-module-cue for SIEX product validation and registration."""
import logging
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
import httpx

from ..config import CUE_API_URL, INTERNAL_SERVICE_SECRET
from ..orion_ops import get_entity
from ..services.cue_client import list_products
from ..services.pesticide_validation import crop_identity
from ..services.record_types import RecordError, operator_ref, spray_equipment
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

    resp = await _post_record(tenant_id, entity, get_entity, replace=False)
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


async def _post_record(tenant_id: str, entity: dict, get_entity, *, replace: bool):
    """POST the record of one completed spraying or fertilization to CUE; ``replace`` rebuilds an existing one."""
    op_type = entity.get("operationType", {}).get("value", "")
    payload = _build_siex_payload(entity, _parcel_zone_for(tenant_id, entity, get_entity))
    if replace:
        payload["reemplazar"] = True
    endpoint = f"{_CUE}/tratamientos" if op_type == "spraying" else f"{_CUE}/fertilizaciones"
    async with httpx.AsyncClient(timeout=10) as client:
        return await client.post(endpoint, json=payload, headers=_cue_headers(tenant_id))


@router.post("/operations/{operation_id}/spray-correction")
async def correct_spraying_register_fields(operation_id: str, request: Request, body: dict):
    """Correct the applicator and/or the equipment of a completed spraying, then rebuild its CUE record.

    Only these two legal-register fields, and only to set or replace them (no removal): a completed
    spraying is otherwise read-only. Before writing anything, the CUE record is read: one withdrawn or
    held by a submission is refused, nothing written. A call that changes nothing and finds the record
    already matching the operation writes nothing. When the record differs from the operation (a
    previous rebuild failed), calling again rebuilds it; after a success it does not.
    """
    tenant_id = _get_tenant(request)
    from .operations import _get_user_id, _log_with, _resolve_actor
    if _resolve_actor(_get_roles(request)) not in ("field_manager", "tenant_admin"):
        raise HTTPException(403, "Only field_manager or tenant_admin can correct a spraying register")

    reason = body.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise HTTPException(400, "reason is required")
    try:
        if not _empty(body.get("applicatorRopo")):
            raise RecordError("applicator_needs_master",
                              "applicatorRopo is replaced by hasOperator (CUE applicator master)")
        machine = spray_equipment(body.get("machine"))
        ref = operator_ref(body.get("hasOperator"))
    except RecordError as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "detail": exc.detail})
    if not machine and not ref:
        raise HTTPException(400, "machine or hasOperator is required")

    from ..orion_ops import get_entity, update_entity_attrs
    entity = get_entity(tenant_id, operation_id)
    if not entity:
        raise HTTPException(404, f"Operation not found: {operation_id}")
    if (entity.get("operationType", {}).get("value") != "spraying"
            or entity.get("status", {}).get("value") != "completed"):
        raise HTTPException(409, {"code": "not_a_completed_spraying",
                                  "detail": "Only a completed spraying can have its register fields corrected"})

    stored_machine = _machine_id((entity.get("machine") or {}).get("value")) or ""
    stored_ref = _relationship_object(entity.get("hasOperator"))
    changes = {}
    if machine and machine[0]["idmachine"] != stored_machine:
        changes["machine"] = (stored_machine or None, machine[0]["idmachine"])
    if ref and ref != stored_ref:
        changes["hasOperator"] = (stored_ref or None, ref)

    record = _relationship_object(entity.get("workRecord"))
    if not record and _relationship_object(entity.get("siexRecordRef")):
        # A legacy link: its record state cannot be read before writing, so nothing is written.
        raise HTTPException(409, {"code": "legacy_record_link",
                                  "detail": "The operation links a legacy CUE record: register it again first"})
    state = await _record_state(tenant_id, record) if record else None
    if state is not None:
        if state.get("estado") == "anulado":
            raise HTTPException(409, {"code": "record_withdrawn", "detail": "The CUE record was withdrawn"})
        if state.get("bloqueo_envio"):
            raise HTTPException(409, {"code": "record_in_submission", "estado_envio": state["bloqueo_envio"],
                                      "detail": "A submission to the administration holds the CUE record"})
    registered = state is not None

    after_machine = changes["machine"][1] if "machine" in changes else stored_machine
    after_ref = changes["hasOperator"][1] if "hasOperator" in changes else stored_ref
    # The record lags the operation when a change is made now or a previous rebuild did not land.
    rebuild = registered and (bool(changes) or state is None
                              or (state.get("aplicador_ref") or "") != after_ref
                              or (state.get("equipo_roma") or "") != after_machine)
    result = {"operation_id": operation_id, "changed": sorted(changes), "registered": registered}
    if changes:
        update: dict = {}
        if "machine" in changes:
            update["machine"] = {"type": "Property", "value": machine}
        if "hasOperator" in changes:
            update["hasOperator"] = {"type": "Relationship", "object": ref}
        first = sorted(changes)[0]
        entry = {"field": first, "old": changes[first][0], "new": changes[first][1],
                 "by": _get_user_id(request), "at": datetime.now(timezone.utc).isoformat(),
                 "method": "manual_correction", "reason": reason.strip()}
        if len(changes) > 1:
            entry["fields"] = {k: {"old": old, "new": new} for k, (old, new) in sorted(changes.items())}
        update["modificationLog"] = _log_with(entity, entry)
        update_entity_attrs(tenant_id, operation_id, update)
        logger.info("spray-correction: register fields corrected tenant=%s operation=%s fields=%s",
                    tenant_id, operation_id, sorted(changes))
        entity = {**entity, **update}

    if not rebuild:
        return {**result, "reregistered": False}
    try:
        resp = await _post_record(tenant_id, entity, get_entity, replace=True)
    except httpx.HTTPError as exc:
        logger.warning("spray-correction: CUE unreachable for the rebuild tenant=%s operation=%s: %s",
                       tenant_id, operation_id, exc)
        return {**result, "reregistered": False, "retry": True}
    if resp.status_code in _CUE_REFUSALS:
        logger.warning("spray-correction: CUE refused the rebuild tenant=%s operation=%s status=%s",
                       tenant_id, operation_id, resp.status_code)
        return {**result, "reregistered": False, "cue_status": resp.status_code, "cue_error": _cue_error(resp)}
    if resp.status_code not in (200, 201):
        logger.warning("spray-correction: CUE failed the rebuild tenant=%s operation=%s status=%s",
                       tenant_id, operation_id, resp.status_code)
        return {**result, "reregistered": False, "retry": True}
    answer = resp.json()
    # The rebuild judges the whole treatment again against today's catalogue: the verdict may change.
    return {**result, "reregistered": True, "siex_id": answer.get("id", ""),
            "validacion_antes": (state or {}).get("validacion_estado"),
            "validacion_despues": answer.get("validacion_estado"), "faltan": answer.get("faltan", [])}


async def _record_state(tenant_id: str, record_urn: str) -> Optional[dict]:
    """What CUE holds for a record (state, submission lock, applicator, equipment); None when CUE does not
    know it. Read before any write: an unreachable CUE refuses the correction (502), nothing written."""
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(f"{_CUE}/registros/{record_urn}/estado", headers=_cue_headers(tenant_id))
    except httpx.HTTPError as exc:
        raise HTTPException(502, {"code": "cue_unavailable", "detail": str(exc)})
    if resp.status_code == 404:
        return None
    if resp.status_code != 200:
        raise HTTPException(502, {"code": "cue_unavailable", "detail": f"CUE answered {resp.status_code}"})
    return resp.json()


def _relationship_object(attr) -> str:
    if isinstance(attr, dict):
        return str(attr.get("object") or "").strip()
    return ""


def _empty(raw) -> bool:
    return raw is None or (isinstance(raw, str) and not raw.strip())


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
