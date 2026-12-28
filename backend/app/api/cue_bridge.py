"""Bridge to nkz-module-cue for SIEX product validation and registration."""
import asyncio
import logging
from datetime import date, datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
import httpx
from nkz_platform_sdk import OrionClient
from nkz_platform_sdk.crop_timeline import load_crop_data, local_today, normalize_parcel_urn
from nkz_platform_sdk.installations import InstalledTenantsUnavailable, installed_tenants

from .. import config
from ..config import CUE_API_URL, INTERNAL_SERVICE_SECRET, SEED_USE_OPERATION_TYPE
from ..orion_ops import get_entity, is_operation
from ..services import spray_correction
from ..services.cue_client import list_products, read_catalogue
from ..services.pesticide_validation import crop_identity
from ..services.record import standing_cycles
from ..services.record_types import RecordError, operator_ref, spray_assessment, spray_equipment
from ..services.spray_time import SprayTimeError, is_user_time, operation_day, parcel_zone
from ..state_machine import can_transition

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


def _crop_identity(tenant_id: str, crop_ref: str) -> tuple[Optional[str], Optional[str]]:
    """(EPPO code, name) of the chosen crop, (None, None) when it has neither or is gone. 502 when unreadable:
    reported as a failure, never as "no product"."""
    try:
        crop = get_entity(tenant_id, crop_ref)
    except Exception as exc:  # noqa: BLE001
        logger.warning("cue catalogue: crop unreadable tenant=%s crop=%s: %s", tenant_id, crop_ref, exc)
        raise HTTPException(502, "Crop unreadable") from exc
    return crop_identity(crop) if crop else (None, None)


def _catalogue(route: str, params: dict, tenant_id: str) -> dict:
    try:
        return read_catalogue(route, params, tenant_id)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("cue catalogue: %s unavailable tenant=%s: %s", route, tenant_id, exc)
        raise HTTPException(502, "CUE catalogue unavailable") from exc


@router.get("/catalogo")
def compact_catalogue(request: Request, version: str = Query("")):
    """The official product catalogue, compact, to search it on the device; ``version`` is the one it has.

    A public register: it needs a session, not CUE installed. Plain ``def``: blocking calls, thread pool."""
    return _catalogue("compacto", {"version": version.strip()} if version.strip() else {}, _get_tenant(request))


@router.get("/catalogo/cobertura")
def crop_coverage(request: Request, crop_id: str = Query("")):
    """The products authorised for a crop of this tenant, by the rules CUE judges the record with."""
    tenant_id, crop_ref = _get_tenant(request), crop_id.strip()
    if not crop_ref:
        raise HTTPException(status_code=400, detail={"code": "crop_required"})
    eppo, name = _crop_identity(tenant_id, crop_ref)
    if not eppo and not name:
        # Nothing to match it on: said as such, never as a crop without products.
        return {"version": None, "cultivo_reconocido": False, "autorizados": [], "dudosos": []}
    params = {k: v for k, v in (("cultivo_eppo", eppo), ("cultivo", name)) if v}
    return _catalogue("cobertura", params, tenant_id)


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
        eppo, name = _crop_identity(tenant_id, crop_ref)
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
    """Register a completed operation in CUE by hand: an adviser or administrator any of them, anyone else
    the spraying they completed (the registration that followed its completion failed)."""
    tenant_id = _get_tenant(request)
    from .operations import _get_user_id, _resolve_actor
    manager = _resolve_actor(_get_roles(request)) in ("field_manager", "tenant_admin")

    from ..orion_ops import get_entity, update_entity_attrs
    entity = get_entity(tenant_id, operation_id)
    if not manager and not _completed_spraying_by(entity, _get_user_id(request)):
        raise HTTPException(403, "Only field_manager, tenant_admin or who completed a spraying can register it")
    if not is_operation(entity):
        raise HTTPException(404, f"Operation not found: {operation_id}")

    op_type = entity.get("operationType", {}).get("value", "")
    if op_type not in ("spraying", "fertilization") and not is_seed_use(entity):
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

    return {"siex_id": siex_id, "operation_id": operation_id, "faltan": resp.json().get("faltan") or [],
            **_verdict(resp.json())}


def _verdict(answer: dict) -> dict:
    """CUE's judgement of the record (``valido``, ``no_valido``, ``no_validado``) when it gave one: a record judged
    not valid is stored, so the user must be told it is not a plain success (PND-598). None for a fertilization."""
    verdict = answer.get("validacion_estado")
    return {"validacion_estado": verdict} if isinstance(verdict, str) else {}


# Module id of CUE in the marketplace: a tenant without it keeps no register.
_CUE_MODULE = "cue"
# The user is waiting for the completion to be saved: past these the registration is left unconfirmed.
_INSTALLED_TIMEOUT_S = 3.0
_REGISTER_TIMEOUT_S = 8.0


@router.get("/installed")
async def cue_installed(request: Request):
    """Whether this tenant has CUE, for the spraying form: with it, the applicator and the pest are asked for.

    Read from the platform's installations, never guessed from how CUE answers. Unreadable is a 503, never "no"."""
    try:
        installs = await installed_tenants(_CUE_MODULE, timeout=_INSTALLED_TIMEOUT_S)
    except InstalledTenantsUnavailable as exc:
        logger.warning("cue installed: installed tenants unavailable tenant=%s: %s", request.state.tenant_id, exc)
        raise HTTPException(status_code=503, detail={"code": "installations_unavailable"})
    return {"installed": request.state.tenant_id in installs.enabled}


async def register_completed(tenant_id: str, operation_id: Optional[str]) -> Optional[dict]:
    """Register in CUE a spraying just completed, whoever completed it (owner decision 2026-12-11).

    Never raises: the operation is already saved. None when there is nothing to register (not a
    completed spraying, or CUE is not installed); otherwise ``status``:

    * ``registered`` (``faltan``: what the legal copy lacks);
    * ``not_registered`` + ``reason``;
    * ``not_confirmed``: CUE did not answer in time or failed, the record may exist. Registering again
      is safe: CUE keeps one record per operation.
    """
    if not operation_id:
        return None
    try:
        try:
            installs = await installed_tenants(_CUE_MODULE, timeout=_INSTALLED_TIMEOUT_S)
        except InstalledTenantsUnavailable as exc:
            logger.warning("registration: installed tenants unavailable tenant=%s operation=%s: %s",
                           tenant_id, operation_id, exc)
            return {"status": "not_registered", "reason": "unavailable"}
        if tenant_id not in installs.enabled:
            return None
        outcome = await asyncio.wait_for(_register_spraying(tenant_id, operation_id), _REGISTER_TIMEOUT_S)
    except Exception as exc:  # noqa: BLE001 — the operation is saved; the register shows whether it was recorded
        logger.warning("registration not confirmed tenant=%s operation=%s: %s: %s",
                       tenant_id, operation_id, type(exc).__name__, exc)
        return {"status": "not_confirmed"}
    if outcome:
        logger.info("registration tenant=%s operation=%s: %s", tenant_id, operation_id, outcome)
    return outcome


def is_seed_use(entity: Optional[dict]) -> bool:
    """A use of treated seed: ``pesticide`` linked to its sowing (a bare ``pesticide`` is not one)."""
    if not isinstance(entity, dict):
        return False
    op_type = entity.get("operationType")
    op_type = op_type.get("value") if isinstance(op_type, dict) else op_type
    return op_type == SEED_USE_OPERATION_TYPE and any(
        k == "hasSowingOperation" or str(k).endswith("hasSowingOperation") for k in entity)


def _treatment_record(entity: Optional[dict]) -> bool:
    """What cue keeps as a treatment record (AgriPhytosanitary): a spraying or a use of treated seed."""
    if not isinstance(entity, dict):
        return False
    return entity.get("operationType", {}).get("value") == "spraying" or is_seed_use(entity)


def _completed_spraying_by(entity: Optional[dict], user_id: str) -> bool:
    """A completed spraying (or use of treated seed) this user recorded (``operator``) or completed (its log)."""
    from .operations import _prop_val
    if not _treatment_record(entity) or _prop_val(entity.get("status")) != "completed":
        return False
    if _prop_val(entity.get("operator")) == user_id:
        return True
    log = _prop_val(entity.get("modificationLog"))
    entries = log if isinstance(log, list) else [log]  # the broker answers a one-entry list as the entry
    return any(isinstance(e, dict) and e.get("field") == "status" and e.get("new") == "completed"
               and e.get("by") == user_id for e in entries)


async def _register_spraying(tenant_id: str, operation_id: str) -> Optional[dict]:
    from ..orion_ops import get_entity, update_entity_attrs
    entity = await asyncio.to_thread(get_entity, tenant_id, operation_id)
    if not _treatment_record(entity) or entity.get("status", {}).get("value") != "completed":
        return None
    resp = await _post_record(tenant_id, entity, get_entity, replace=False)
    if resp.status_code in _CUE_REFUSALS:
        error = _cue_error(resp)
        reason = error.get("error") if isinstance(error, dict) else None
        return {"status": "not_registered", "reason": reason or "refused"}
    if resp.status_code in (401, 403):
        return {"status": "not_registered", "reason": "unavailable"}
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"CUE answered {resp.status_code}")
    answer = resp.json()
    link = _record_link(answer.get("id", ""))
    if link:
        try:
            await asyncio.to_thread(update_entity_attrs, tenant_id, operation_id,
                                    {link: {"type": "Relationship", "object": answer["id"]}})
        except Exception as exc:  # noqa: BLE001 — the record stands; registering again writes the link
            logger.warning("registration: link not written tenant=%s operation=%s: %s", tenant_id, operation_id, exc)
    return {"status": "registered", "faltan": answer.get("faltan") or [], **_verdict(answer)}


async def _post_record(tenant_id: str, entity: dict, get_entity, *, replace: bool,
                       reason: str = "", user: str = ""):
    """POST the record of one completed spraying or fertilization to CUE; ``replace`` rebuilds an existing one."""
    op_type = entity.get("operationType", {}).get("value", "")
    zone = await asyncio.to_thread(_parcel_zone_for, tenant_id, entity, get_entity)  # reads the broker
    payload = _build_siex_payload(entity, zone)
    if replace:
        payload["reemplazar"] = True
        if reason:  # kept by CUE on the version this one replaces
            payload["motivo"], payload["usuario"] = reason, user
    endpoint = f"{_CUE}/tratamientos" if _treatment_record(entity) else f"{_CUE}/fertilizaciones"
    async with httpx.AsyncClient(timeout=10) as client:
        return await client.post(endpoint, json=payload, headers=_cue_headers(tenant_id))


@router.post("/operations/{operation_id}/spray-correction")
async def correct_spraying_register_fields(operation_id: str, request: Request, body: dict):
    """Correct a completed spraying, then rebuild its CUE record.

    Product, dose, pest, treated area, day, start time, growth stage, crop, applicator and equipment; only to
    set or replace them (no removal), and never the parcel. Before writing anything, CUE is asked for the record (linked, or
    the one it would keep for this operation) and whether the applicator is in its master: an applicator
    it does not know, a record withdrawn, held by a submission or of another operation, a legacy link,
    an unreachable CUE or an incomplete answer are refused, nothing written. An operation with a
    record always asks CUE for the rebuild, so calling again repairs one that failed; CUE keeps the version
    when nothing changes.

    Known limits: a submission signed between the read and the rebuild leaves the correction on the
    operation and CUE refusing the rebuild (cue_status 409; CUE re-checks under lock, the legal copy
    stays as it was). Two concurrent corrections may keep only one log entry.
    """
    tenant_id = _get_tenant(request)
    from .operations import _get_user_id, _log_with, _resolve_actor
    if _resolve_actor(_get_roles(request)) not in ("field_manager", "tenant_admin"):
        raise HTTPException(403, "Only field_manager or tenant_admin can correct a spraying register")

    reason = body.get("reason")
    if not isinstance(reason, str) or not reason.strip():
        raise HTTPException(400, "reason is required")
    reason = reason.strip()
    if len(reason) > spray_correction.REASON_MAX:
        raise HTTPException(422, {"code": "invalid_reason", "detail": "the reason is too long"})
    try:
        wanted = spray_correction.parse(body)
        if not _empty(body.get("applicatorRopo")):
            raise RecordError("applicator_needs_master",
                              "applicatorRopo is replaced by hasOperator (CUE applicator master)")
        machine = spray_equipment(body.get("machine"))
        ref = operator_ref(body.get("hasOperator"))
    except (RecordError, SprayTimeError) as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "detail": exc.detail})

    from ..orion_ops import get_entity, update_entity_attrs
    entity = get_entity(tenant_id, operation_id)
    if not is_operation(entity):
        raise HTTPException(404, f"Operation not found: {operation_id}")
    if (entity.get("operationType", {}).get("value") != "spraying"
            or entity.get("status", {}).get("value") != "completed"):
        raise HTTPException(409, {"code": "not_a_completed_spraying",
                                  "detail": "Only a completed spraying can have its register fields corrected"})

    stored_machine = _stored_machine(entity)
    stored_ref = _relationship_object(entity.get("hasOperator"))
    fields = await _field_changes(tenant_id, entity, wanted)
    changes = dict(fields.log)
    if machine and machine[0]["idmachine"] != stored_machine:
        changes["machine"] = (stored_machine or None, machine[0]["idmachine"])
    if ref and ref != stored_ref:
        changes["hasOperator"] = (stored_ref or None, ref)
    after_ref = changes["hasOperator"][1] if "hasOperator" in changes else stored_ref

    status, state = await _read_record(tenant_id, operation_id, entity, after_ref)
    ref_valid = bool(after_ref) and state.get("aplicador_propuesto_valido") is True
    if "hasOperator" in changes and not ref_valid:
        raise HTTPException(422, {"code": "applicator_not_in_master",
                                  "detail": "hasOperator names no applicator of this tenant's CUE master"})
    registered = status == 200
    if registered:
        _check_updatable(tenant_id, operation_id, state, after_ref, ref_valid)
    result = {"operation_id": operation_id, "changed": sorted(changes), "registered": registered}
    if changes:
        update: dict = dict(fields.update)
        if "machine" in changes:
            update["machine"] = {"type": "Property", "value": machine}
        if "hasOperator" in changes:
            update["hasOperator"] = {"type": "Relationship", "object": ref}
        first = sorted(changes)[0]
        entry = {"field": first, "old": changes[first][0], "new": changes[first][1],
                 "by": _get_user_id(request), "at": datetime.now(timezone.utc).isoformat(),
                 "method": "manual_correction", "reason": reason}
        if len(changes) > 1:
            entry["fields"] = {k: {"old": old, "new": new} for k, (old, new) in sorted(changes.items())}
        update["modificationLog"] = _log_with(entity, entry)
        update_entity_attrs(tenant_id, operation_id, update)
        logger.info("spray-correction: register fields corrected tenant=%s operation=%s fields=%s",
                    tenant_id, operation_id, sorted(changes))
        entity = {**entity, **update}

    return await _update_record(tenant_id, operation_id, result, state, lambda: _post_record(
        tenant_id, entity, get_entity, replace=True, reason=reason, user=_get_user_id(request)))


async def _read_record(tenant_id: str, operation_id: str, entity: dict, after_ref: str) -> tuple[int, dict]:
    """What CUE holds for an operation about to change (``_record_state``); a legacy link is refused."""
    if not _relationship_object(entity.get("workRecord")) and _relationship_object(entity.get("siexRecordRef")):
        # A legacy link: its record state cannot be read before writing, so nothing is written.
        raise HTTPException(409, {"code": "legacy_record_link",
                                  "detail": "The operation links a legacy CUE record: register it again first"})
    # Read even without a link: the link is written after CUE answers, so a record may exist unlinked.
    record = _relationship_object(entity.get("workRecord")) or _record_urn_for(operation_id)
    status, state = await _record_state(tenant_id, record, after_ref or None)
    if after_ref and "aplicador_propuesto_valido" not in state:
        raise HTTPException(502, {"code": "cue_unavailable", "detail": "CUE did not check the applicator"})
    return status, state


def _check_updatable(tenant_id: str, operation_id: str, state: dict, after_ref: str, ref_valid: bool) -> None:
    """Refuse a record that could not be updated, before anything is written."""
    if any(k not in state for k in _STATE_KEYS):
        raise HTTPException(502, {"code": "cue_unavailable", "detail": "CUE answered an incomplete record state"})
    if state.get("operation_id") and state["operation_id"] != operation_id:
        raise HTTPException(409, {"code": "record_mismatch", "detail": "The linked CUE record is another operation's"})
    if state["estado"] == "anulado":
        raise HTTPException(409, {"code": "record_withdrawn", "detail": "The CUE record was withdrawn"})
    if state["bloqueo_envio"]:
        raise HTTPException(409, {"code": "record_in_submission", "estado_envio": state["bloqueo_envio"],
                                  "detail": "A submission to the administration holds the CUE record"})
    if (after_ref and not ref_valid and state.get("aplicador_ref")
            and after_ref.startswith(f"urn:nkz:cue:{tenant_id}:aplicador:")):
        # The operation names an applicator of this tenant that the master does not have: rebuilding
        # would drop the one the record holds. Nothing is written until a known one is chosen.
        raise HTTPException(422, {"code": "applicator_not_in_master",
                                  "detail": "The operation's applicator is not in this tenant's CUE master"})


async def _update_record(tenant_id: str, operation_id: str, result: dict, state: dict, post) -> dict:
    """Have CUE (``post``, the call to make) bring an operation already written to its record; ``result``
    plus what CUE answered."""
    registered, changes = result["registered"], result["changed"]
    if not registered:
        return {**result, "reregistered": False}
    try:
        resp = await post()
    except httpx.HTTPError as exc:
        logger.warning("record update: CUE unreachable for the update tenant=%s operation=%s: %s",
                       tenant_id, operation_id, exc)
        return {**result, "reregistered": False, "retry": True}
    if resp.status_code in _CUE_REFUSALS or resp.status_code in (401, 403):
        # A decision of CUE, or a configuration fault: retrying the same call would not change it.
        logger.warning("record update: CUE refused the update tenant=%s operation=%s status=%s",
                       tenant_id, operation_id, resp.status_code)
        return {**result, "reregistered": False, "cue_status": resp.status_code, "cue_error": _cue_error(resp)}
    try:
        answer = resp.json() if resp.status_code in (200, 201) else None
    except ValueError:
        answer = None
    if not isinstance(answer, dict):
        logger.warning("record update: CUE failed the update tenant=%s operation=%s status=%s",
                       tenant_id, operation_id, resp.status_code)
        return {**result, "reregistered": False, "retry": True}
    if answer.get("sin_cambios") is True and not changes:
        return {**result, "reregistered": False}
    # A correction is judged again against today's catalogue: the verdict may change.
    return {**result, "reregistered": True, "siex_id": answer.get("id", ""),
            "validacion_antes": state.get("validacion_estado"),
            "validacion_despues": answer.get("validacion_estado"), "faltan": answer.get("faltan", [])}


@router.post("/operations/{operation_id}/spray-assessment")
async def assess_spraying(operation_id: str, request: Request, body: dict):
    """Record the efficacy and the remarks of a completed spraying, on the operation and its CUE record.

    Whoever may complete an operation may assess it; no reason is asked. A given value replaces the
    stored one, an absent one stays. CUE takes these two and nothing else: the rest of the record and its
    verdict stay. Refused, nothing written, when its CUE record could not follow.
    """
    tenant_id = _get_tenant(request)
    from .operations import _get_user_id, _log_with, _resolve_actor
    if not can_transition("incomplete", "completed", _resolve_actor(_get_roles(request))).allowed:
        raise HTTPException(403, "Not allowed to assess a spraying")
    try:
        wanted = spray_assessment(body)
    except RecordError as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "detail": exc.detail})
    if not wanted:
        raise HTTPException(422, {"code": "missing_fields", "detail": "give efficacy or notes"})

    from ..orion_ops import get_entity, update_entity_attrs
    entity = await asyncio.to_thread(get_entity, tenant_id, operation_id)
    if not is_operation(entity):
        raise HTTPException(404, f"Operation not found: {operation_id}")
    if (entity.get("operationType", {}).get("value") != "spraying"
            or entity.get("status", {}).get("value") != "completed"):
        raise HTTPException(409, {"code": "not_a_completed_spraying",
                                  "detail": "Only a completed spraying can be assessed"})
    changes = {k: (old, new) for k, new in wanted.items()
               if (old := spray_correction.stored_value(entity, k)) != new}
    # The applicator is not checked: the record keeps the one it has.
    status, state = await _read_record(tenant_id, operation_id, entity, "")
    registered = status == 200
    if registered:
        _check_updatable(tenant_id, operation_id, state, "", False)
    if changes:
        update = {k: {"type": "Property", "value": new} for k, (_, new) in changes.items()}
        entry = {"field": sorted(changes)[0], "by": _get_user_id(request),
                 "at": datetime.now(timezone.utc).isoformat(), "method": "assessment",
                 "fields": {k: {"old": old, "new": new} for k, (old, new) in sorted(changes.items())}}
        entry["old"], entry["new"] = changes[entry["field"]]
        update["modificationLog"] = _log_with(entity, entry)
        await asyncio.to_thread(update_entity_attrs, tenant_id, operation_id, update)
        logger.info("spray-assessment: written tenant=%s operation=%s fields=%s",
                    tenant_id, operation_id, sorted(changes))
    return await _update_record(tenant_id, operation_id, {
        "operation_id": operation_id, "changed": sorted(changes), "registered": registered}, state,
        lambda: _post_assessment(tenant_id, operation_id, _get_user_id(request)))


async def _post_assessment(tenant_id: str, operation_id: str, user: str):
    """CUE reads the two values from the operation, so the same call repairs one that failed."""
    async with httpx.AsyncClient(timeout=10) as client:
        return await client.post(f"{_CUE}/tratamientos/valoracion", headers=_cue_headers(tenant_id),
                                 json={"operation_id": operation_id, "usuario": user})


async def _field_changes(tenant_id: str, entity: dict, wanted) -> spray_correction.Changes:
    """What ``wanted`` changes on the operation, reading the parcel and its crops only when the day, the start
    time or the crop is given. Every refusal comes before anything is written."""
    if not wanted:
        return spray_correction.Changes()
    from ..orion_ops import get_entity
    zone, today, parcel_ref = None, date.max, ""
    if wanted.day or wanted.start or wanted.crop:
        parcel_ref = _relationship_object(entity.get("hasAgriParcel") or entity.get("refAgriParcel"))
        try:
            parcel = await asyncio.to_thread(get_entity, tenant_id, normalize_parcel_urn(parcel_ref)) if parcel_ref else None
        except Exception as exc:  # noqa: BLE001 — unreadable: refused below, nothing written
            logger.warning("spray-correction: parcel unreadable tenant=%s parcel=%s: %s", tenant_id, parcel_ref, exc)
            parcel = None
        if not parcel:
            raise HTTPException(503, {"code": "crop_data_unavailable", "detail": "the parcel could not be read"})
        today = local_today(parcel)
        try:
            zone = parcel_zone(parcel)
        except SprayTimeError:
            zone = None  # refused by the rules below only where a start time needs it

    async def standing_on(day: date) -> set:
        parcel_urn = normalize_parcel_urn(parcel_ref)
        client = OrionClient(tenant_id, base_url=config.ORION_URL, context_url=config.CONTEXT_URL)
        try:
            _, crops, ops = await load_crop_data(client, parcel_urn)
            return {cycle.crop_id for cycle in standing_cycles(parcel_urn, crops, ops, day, today)}
        except Exception as exc:  # noqa: BLE001 — a crop is never stored unchecked
            logger.warning("spray-correction: crop data unavailable tenant=%s parcel=%s: %s", tenant_id, parcel_urn, exc)
            raise HTTPException(503, {"code": "crop_data_unavailable", "detail": "the crops could not be read"})
        finally:
            await client.close()

    try:
        return await spray_correction.compute(entity, wanted, zone, today, standing_on)
    except (RecordError, SprayTimeError) as exc:
        raise HTTPException(status_code=exc.status, detail={"code": exc.code, "detail": exc.detail})


# Keys a CUE that knows the correction contract answers for an existing record; any missing = refuse.
_STATE_KEYS = ("estado", "bloqueo_envio", "aplicador_ref", "equipo_roma", "validacion_estado")


async def _record_state(tenant_id: str, record_urn: str, proposed_ref: Optional[str]) -> tuple[int, dict]:
    """What CUE holds for a record (state, submission lock, applicator, equipment) and whether the proposed
    applicator is in its master: (200 | 404, answer). Read before any write: an unreachable CUE refuses
    the correction (502), nothing written."""
    params = {"aplicador": proposed_ref} if proposed_ref else None
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.get(f"{_CUE}/registros/{record_urn}/estado", params=params,
                                    headers=_cue_headers(tenant_id))
        answer = resp.json() if resp.status_code in (200, 404) else None
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(502, {"code": "cue_unavailable", "detail": str(exc)})
    if not isinstance(answer, dict):
        raise HTTPException(502, {"code": "cue_unavailable", "detail": f"CUE answered {resp.status_code}"})
    return resp.status_code, answer


def _record_urn_for(operation_id: str) -> str:
    """The phytosanitary record CUE keeps for an operation: same id, record type (CUE derives it so)."""
    return operation_id.replace("urn:ngsi-ld:AgriParcelOperation:", "urn:ngsi-ld:AgriPhytosanitary:", 1)


def _stored_machine(entity: dict) -> str:
    """The equipment the operation holds, read as CUE reads it: ``machine``, else the legacy names."""
    def val(name):
        value = entity.get(name)
        while isinstance(value, dict):  # as CUE unwraps: @value, value, object
            inner = next((value[k] for k in ("@value", "value", "object") if k in value), None)
            if inner is None:
                break
            value = inner
        return value
    # The first non-empty value in CUE's order, even a blank text or a number: CUE records that one.
    legacy = val("equipmentRoma") or val("equipmentRef")
    return _machine_id(val("machine")) or (str(legacy).strip() if legacy and not isinstance(legacy, dict) else "")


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
            "unidad_dosis": val("productRateUnit"),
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
    elif is_seed_use(entity):
        # CUE builds the record of a use from the operation, its sowing and its product.
        # `usuario`: who recorded the use is its author in the register.
        return {"operation_id": operation_urn, "parcela_id": parcela_id, "fecha": fecha,
                **({"usuario": val("operator")} if val("operator") else {})}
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
