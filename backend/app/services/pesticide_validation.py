"""Spraying pre-check: the verdict the CUE module will give the record, asked before saving.

CUE judges a treatment against the official MAPA catalogue of its date (registry number, crop,
pest, dose, safety interval). This check sends it the same inputs the record will carry and only
reports the answer: it never blocks a spraying, and anything that is not a verdict reads as
"could not verify", never as "not authorised".
"""
from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any, Optional

import httpx

from ..orion_ops import get_entity
from .cue_client import evaluate_treatment

logger = logging.getLogger(__name__)

# Same reading as CUE's legal copy (legal_copy.eppo_of / build): the EPPO code from relatedSource,
# else `species` when it already is a code. Case-sensitive on species: a lower-case name is not one.
# TRANSITION: nkz-platform-sdk ``crops.eppo_of`` (0.24) has the relatedSource rule; this module is
# capped below 0.24.
_EPPO_CODE = re.compile(r"^[A-Z0-9]{5,6}$")
_EPPO_APP_SUFFIX = ":eppo-gd"

_STATUS = {"valido": "authorized", "no_valido": "not_authorized", "no_validado": "unverified"}


@dataclass
class PesticideValidationResult:
    status: str  # authorized | not_authorized | unverified | needs_registry | skipped
    detail: str
    crop_eppo: Optional[str] = None
    product_name: Optional[str] = None
    causa: Optional[str] = None
    motivos: list = field(default_factory=list)
    avisos: list = field(default_factory=list)
    version_catalogo: Optional[str] = None


def _value(prop: Any) -> Any:
    if isinstance(prop, dict) and "value" in prop:
        prop = prop["value"]
    if isinstance(prop, dict) and "@value" in prop:
        prop = prop["@value"]
    return prop


def _text(prop: Any) -> Optional[str]:
    value = _value(prop)
    if isinstance(value, str) and value.strip():
        return value.strip()
    return None


def _relationship(entity: dict, name: str) -> Optional[str]:
    rel = entity.get(name) or entity.get(f"https://saref.etsi.org/saref4agri/{name}")
    if isinstance(rel, dict):
        obj = rel.get("object")
        return obj if isinstance(obj, str) else None
    return None


def crop_eppo(crop: dict) -> Optional[str]:
    """EPPO code of an AgriCrop, read as CUE reads it for the record."""
    source = crop.get("relatedSource")
    if isinstance(source, dict) and "value" in source and "applicationEntityId" not in source:
        source = source["value"]
    for item in source if isinstance(source, list) else [source]:
        if isinstance(item, dict) and "value" in item and "applicationEntityId" not in item:
            item = item["value"]
        if not isinstance(item, dict):
            continue
        app = _text(item.get("application"))
        if app is not None and not app.endswith(_EPPO_APP_SUFFIX):
            continue
        code = _text(item.get("applicationEntityId"))
        if code and "://" not in code and _EPPO_CODE.match(code.upper()):
            return code.upper()
    species = _text(crop.get("species"))
    if species and _EPPO_CODE.match(species):
        return species
    return None


def _treated_crop(tenant_id: str, parcel_id: str, crop_id: Optional[str]) -> Optional[dict]:
    """The crop the form names; without one, the parcel's current crop."""
    if not crop_id:
        parcel = get_entity(tenant_id, parcel_id)
        crop_id = (
            (_relationship(parcel, "hasAgriCrop") or _relationship(parcel, "refAgriCrop"))
            if parcel else None
        )
    return get_entity(tenant_id, crop_id) if crop_id else None


def validate_spraying_product(
    tenant_id: str,
    parcel_id: str,
    product_name: str,
    *,
    registry_ref: str = "",
    crop_id: str = "",
    day: Optional[str] = None,
    dose: Optional[str] = None,
    unit: Optional[str] = None,
    target: Optional[str] = None,
) -> PesticideValidationResult:
    """Ask CUE for the verdict of this spraying. Never raises for a CUE or broker failure."""
    product = (product_name or "").strip()
    registry = (registry_ref or "").strip()
    if not registry:
        # No number, no verdict: matching by trade name is what gave false "not authorised".
        return PesticideValidationResult(
            status="needs_registry", detail="No registry number", product_name=product,
        )
    try:
        crop = _treated_crop(tenant_id, parcel_id, (crop_id or "").strip() or None)
    except Exception as exc:  # noqa: BLE001 — a pre-check never fails the form
        logger.warning("pesticide pre-check: crop unreadable tenant=%s parcel=%s: %s", tenant_id, parcel_id, exc)
        return PesticideValidationResult(
            status="unverified", detail="Crop unreadable", product_name=product, causa="crop_unavailable",
        )
    if not crop:
        return PesticideValidationResult(
            status="skipped", detail="Parcel has no crop", product_name=product,
        )
    eppo = crop_eppo(crop)
    name = _text(crop.get("name"))
    params = {
        "numero_registro": registry, "cultivo_eppo": eppo, "cultivo": name, "plaga": target,
        "dosis": dose, "unidad": unit, "fecha": day,
    }
    try:
        verdict = evaluate_treatment({k: v for k, v in params.items() if v not in (None, "")}, tenant_id)
    except (httpx.HTTPError, ValueError) as exc:
        logger.warning("pesticide pre-check: CUE verdict unavailable tenant=%s: %s", tenant_id, exc)
        verdict = None
    status = _STATUS.get(verdict.get("estado")) if isinstance(verdict, dict) else None
    if status is None:
        return PesticideValidationResult(
            status="unverified", detail="Catalogue unavailable", crop_eppo=eppo, product_name=product,
            causa="catalogue_unavailable",
        )
    return PesticideValidationResult(
        status=status,
        detail=verdict.get("causa") or verdict.get("estado"),
        crop_eppo=eppo,
        product_name=product,
        causa=verdict.get("causa"),
        motivos=verdict.get("motivos") or [],
        avisos=verdict.get("avisos") or [],
        version_catalogo=verdict.get("version_catalogo"),
    )
