"""Treated seed sown: the seed lot and mass on the sowing, one use per plant protection product.

A use is an ``AgriParcelOperation`` with ``operationType=pesticide``, linked to its sowing
(``hasSowingOperation``) and to its product (``hasAgriProductType``, category ``cropProtection``); cue keeps its
legal copy (RD 1311/2012 annex III). Ids are deterministic, so a retry writes nothing twice.
Contract: internal-docs-local, 2026-12-12 treated seed (wire shapes frozen there).
"""
from __future__ import annotations

import asyncio
import logging
import math
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote

import httpx
import requests
from fastapi import HTTPException
from nkz_platform_sdk.crops import ensure_plant_protection_product, seed_use_key

from ..config import CUE_API_URL, INTERNAL_SERVICE_SECRET, SEED_USE_OPERATION_TYPE
from ..orion_ops import EntityAlreadyExists, create_operation

logger = logging.getLogger(__name__)

BODY_KEY = "treatedSeed"
LOT_ATTR = "batch"
MASS_ATTR = "quantity"
KILOGRAM = "KGM"
_MAX_PRODUCTS = 10
_MAX_TEXT = 200
_CATALOGUE_TIMEOUT_S = 8.0


@dataclass(frozen=True)
class SeedProduct:
    name: str
    registry_number: Optional[str]  # None: free text, recorded with a notice in cue


def _unprocessable(code: str, detail: str, **extra):
    raise HTTPException(status_code=422, detail={"code": code, "detail": detail, **extra})


def _text(value, field: str) -> Optional[str]:
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not value.strip() or len(value.strip()) > _MAX_TEXT:
        _unprocessable("invalid_treated_seed", f"{field} must be a text of at most {_MAX_TEXT} characters")
    return value.strip()


def parse_products(raw) -> tuple[SeedProduct, ...]:
    """The products of ``treatedSeed`` (a list of ``{name, registryNumber?}``); () when absent or empty."""
    if raw in (None, []):
        return ()
    if not isinstance(raw, list) or len(raw) > _MAX_PRODUCTS:
        _unprocessable("invalid_treated_seed", f"treatedSeed must be a list of at most {_MAX_PRODUCTS} products")
    products, keys = [], set()
    for item in raw:
        if not isinstance(item, dict):
            _unprocessable("invalid_treated_seed", "each product is an object with a name")
        name = _text(item.get("name"), "name")
        if name is None:
            _unprocessable("invalid_treated_seed", "each product needs a name")
        number = _text(item.get("registryNumber"), "registryNumber")
        product = SeedProduct(name, number)
        key = (number or "").upper() or name.casefold()
        if key not in keys:  # the same product twice is one use
            keys.add(key)
            products.append(product)
    return tuple(products)


def sowing_attrs(body: dict) -> dict:
    """``batch`` (seed lot) and ``quantity`` (kg of seed sown, unitCode KGM) for the sowing; both optional."""
    attrs = {}
    lot = _text(body.get(LOT_ATTR), LOT_ATTR)
    if lot is not None:
        attrs[LOT_ATTR] = lot
    mass = body.get(MASS_ATTR)
    if mass not in (None, ""):
        if isinstance(mass, bool):
            _unprocessable("invalid_quantity", "quantity must be a positive number of kilograms")
        try:
            kg = float(mass)
        except (TypeError, ValueError):
            _unprocessable("invalid_quantity", "quantity must be a positive number of kilograms")
        if not math.isfinite(kg) or kg <= 0:
            _unprocessable("invalid_quantity", "quantity must be a positive number of kilograms")
        attrs[MASS_ATTR] = {"value": kg, "unitCode": KILOGRAM}
    return attrs


def take(body: dict) -> tuple[tuple[SeedProduct, ...], dict]:
    """Remove the treated-seed keys from a sowing body: (products, sowing attributes). The body keeps the rest."""
    products = parse_products(body.pop(BODY_KEY, None))
    attrs = sowing_attrs(body)
    body.pop(LOT_ATTR, None)
    body.pop(MASS_ATTR, None)
    return products, attrs


def _catalogue_answer(tenant_id: str, number: str) -> int:
    url = f"{CUE_API_URL.rstrip('/')}/api/modules/cue/productos-ropo/{quote(number, safe='')}"
    headers = {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}
    with httpx.Client(timeout=_CATALOGUE_TIMEOUT_S) as client:
        return client.get(url, headers=headers).status_code


async def check_numbers(tenant_id: str, products: tuple[SeedProduct, ...]) -> None:
    """Every registry number must be in the MAPA catalogue loaded in cue, before anything is written.

    Unknown → 422 ``registry_number_unknown`` (the user may send the product as free text, without a number);
    catalogue unreachable → 503 ``catalogue_unavailable``. A free-text product is not checked."""
    for product in products:
        if product.registry_number is None:
            continue
        try:
            status = await asyncio.to_thread(_catalogue_answer, tenant_id, product.registry_number)
        except httpx.HTTPError as exc:
            logger.warning("treated seed: catalogue unreachable tenant=%s: %s", tenant_id, exc)
            raise HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})
        if status == 404:
            _unprocessable("registry_number_unknown", "the registry number is not in the MAPA catalogue",
                           registryNumber=product.registry_number)
        if status != 200:
            logger.warning("treated seed: catalogue answered %s tenant=%s", status, tenant_id)
            raise HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})


def _sowing_key(tenant_id: str, sowing_id: str) -> str:
    prefix = f"urn:ngsi-ld:AgriParcelOperation:{tenant_id}:"
    if not sowing_id.startswith(prefix):
        raise ValueError("the sowing is not an operation of this tenant")
    return sowing_id[len(prefix):]


async def record_uses(client, tenant_id: str, user_id: str, *, sowing_id: str, parcel_id: str, stamp: str,
                      crop_id: Optional[str], products: tuple[SeedProduct, ...]) -> list[str]:
    """Ensure each product and its use (completed, at the sowing's instant); returns the use ids.

    Idempotent: products and uses that exist are kept as they are. Any write failure → 503
    ``treated_seed_not_saved`` (the sowing stays; the same request again completes it)."""
    uses = []
    try:
        key = _sowing_key(tenant_id, sowing_id)
        for product in products:
            product_id = await ensure_plant_protection_product(client, tenant_id, product.name,
                                                               product.registry_number)
            use_id = f"urn:ngsi-ld:AgriParcelOperation:{tenant_id}:{seed_use_key(key, product_id)}"
            attrs = {"crop_id": crop_id} if crop_id else {}
            try:
                await asyncio.to_thread(
                    create_operation, tenant_id, parcel_id=parcel_id, operation_type=SEED_USE_OPERATION_TYPE,
                    work_order=f"SEED-{stamp[:10]}", operator=user_id, data_source="manual", status="completed",
                    entity_id=use_id, startedAt=stamp, endedAt=stamp, sowing_id=sowing_id,
                    product_type_id=product_id, **attrs,
                )
            except EntityAlreadyExists:
                pass  # written by an earlier attempt: never rewritten here
            uses.append(use_id)
    except (httpx.HTTPError, requests.RequestException, RuntimeError, ValueError) as exc:
        logger.error("treated seed: uses not saved tenant=%s sowing=%s: %s: %s",
                     tenant_id, sowing_id, type(exc).__name__, exc)
        raise HTTPException(status_code=503, detail={"code": "treated_seed_not_saved", "operation_id": sowing_id})
    logger.info("treated seed: tenant=%s sowing=%s uses=%d", tenant_id, sowing_id, len(uses))
    return uses


async def register_uses(tenant_id: str, use_ids: list[str]) -> list[dict]:
    """Register each use in cue; never raises (the uses are saved; cue lists the ones left unregistered)."""
    from ..api.cue_bridge import register_completed
    outcomes = []
    for use_id in use_ids:
        registration = await register_completed(tenant_id, use_id)
        outcomes.append({"operation_id": use_id, **({"registration": registration} if registration else {})})
    return outcomes

