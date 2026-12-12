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
from datetime import datetime, timezone
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote

import httpx
import requests
from fastapi import HTTPException
from nkz_platform_sdk.crops import ensure_plant_protection_product, plant_protection_key, seed_use_key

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
    key: str = ""  # local key of its AgriProductType (SDK plant_protection_key)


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
        try:
            key = plant_protection_key(name, number)
        except ValueError:
            _unprocessable("invalid_treated_seed", "a product name or number needs a letter or a digit")
        if key not in keys:  # the same product twice is one use
            keys.add(key)
            products.append(SeedProduct(name, number, key))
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


def _catalogue_answer(tenant_id: str, number: str) -> tuple[int, Optional[str]]:
    """(status, the number as the catalogue writes it when it has the product)."""
    url = f"{CUE_API_URL.rstrip('/')}/api/modules/cue/productos-ropo/{quote(number, safe='')}"
    headers = {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}
    with httpx.Client(timeout=_CATALOGUE_TIMEOUT_S) as client:
        resp = client.get(url, headers=headers)
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code == 404 and not (isinstance(body, dict) and "error" in body):
        return 502, None  # not cue saying it lacks the product (route missing, proxy): never «unknown»
    canonical = None
    if resp.status_code == 200:
        value = body.get("numero_registro") if isinstance(body, dict) else None
        canonical = value.strip() if isinstance(value, str) and value.strip() else None
    return resp.status_code, canonical


async def _cue_installed(tenant_id: str) -> bool:
    from nkz_platform_sdk.installations import InstalledTenantsUnavailable, installed_tenants
    try:
        installs = await installed_tenants("cue", timeout=_CATALOGUE_TIMEOUT_S)
    except InstalledTenantsUnavailable as exc:
        logger.warning("treated seed: installed tenants unavailable tenant=%s: %s", tenant_id, exc)
        raise HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})
    return tenant_id in installs.enabled


async def check_numbers(tenant_id: str, products: tuple[SeedProduct, ...]) -> tuple[tuple[SeedProduct, ...], list[str]]:
    """Ask the MAPA catalogue loaded in cue (open version) about each number, before anything is written.

    Returns the products with each known number as the catalogue writes it (``es00599`` → ``ES-00599``: one
    product key, and cue finds it), and the numbers it does not have. Never a refusal (owner: accepted with a
    notice; cue shows it too); catalogue unreachable or failing → 503 ``catalogue_unavailable``."""
    if not any(p.registry_number for p in products):
        return products, []
    if not await _cue_installed(tenant_id):
        return products, []  # without CUE there is no catalogue to ask and no register to warn in
    unknown, out, keys = [], [], set()
    for product in products:
        if product.registry_number is None:
            if product.key not in keys:
                keys.add(product.key)
                out.append(product)
            continue
        try:
            status, canonical = await asyncio.to_thread(_catalogue_answer, tenant_id, product.registry_number)
        except httpx.HTTPError as exc:
            logger.warning("treated seed: catalogue unreachable tenant=%s: %s", tenant_id, exc)
            raise HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})
        if status == 404:
            unknown.append(product.registry_number)
        elif status != 200 or canonical is None:
            logger.warning("treated seed: catalogue answered %s tenant=%s", status, tenant_id)
            raise HTTPException(status_code=503, detail={"code": "catalogue_unavailable"})
        else:
            product = SeedProduct(product.name, canonical, plant_protection_key(product.name, canonical))
        if product.key not in keys:
            keys.add(product.key)
            out.append(product)
    return tuple(out), unknown


def use_ids(tenant_id: str, sowing_id: str, products: tuple[SeedProduct, ...]) -> list[tuple[SeedProduct, str]]:
    """Each product with the id of its use, computed before anything is written (422 if the sowing id cannot
    carry one: the use id derives from its local part)."""
    local = sowing_id.rsplit(":", 1)[-1] if isinstance(sowing_id, str) else ""
    out = []
    for product in products:
        product_urn = f"urn:ngsi-ld:AgriProductType:{tenant_id}:{product.key}"
        try:
            key = seed_use_key(local, product_urn)
        except ValueError:
            _unprocessable("sowing_id_unsupported", "this sowing's id cannot carry uses of treated seed")
        out.append((product, f"urn:ngsi-ld:AgriParcelOperation:{tenant_id}:{key}"))
    return out


async def record_uses(client, tenant_id: str, user_id: str, *, sowing_id: str, parcel_id: str, stamp: str,
                      crop_id: Optional[str], products: tuple[SeedProduct, ...]) -> list[str]:
    """Ensure each product and its use (completed, at the sowing's instant); returns the use ids.

    Idempotent: products and uses that exist are kept as they are. Any write failure → 503
    ``treated_seed_not_saved`` (the sowing stays; the same request again completes it)."""
    uses = []
    planned = use_ids(tenant_id, sowing_id, products)
    if crop_id is None and products:
        # Explicit: cue shows the use without its crop (missing «cultivo»); nothing rewrites it later.
        logger.warning("treated seed: no crop for the uses tenant=%s sowing=%s", tenant_id, sowing_id)
    try:
        for product, use_id in planned:
            product_id = await ensure_plant_protection_product(client, tenant_id, product.name,
                                                               product.registry_number)
            if not use_id.endswith(f"-seed-{product_id.rsplit(':', 1)[-1][len('ppp-'):]}"):
                raise RuntimeError(f"product key mismatch: {product_id}")
            attrs = {"crop_id": crop_id} if crop_id else {}
            try:
                await asyncio.to_thread(
                    create_operation, tenant_id, parcel_id=parcel_id, operation_type=SEED_USE_OPERATION_TYPE,
                    work_order=f"SEED-{stamp[:10]}", operator=user_id, data_source="manual", status="completed",
                    entity_id=use_id, startedAt=stamp, endedAt=stamp, sowing_id=sowing_id,
                    product_type_id=product_id, modificationLog=[{
                        "field": "status", "old": None, "new": "completed", "by": user_id,
                        "at": datetime.now(timezone.utc).isoformat(), "method": "treated_seed"}],
                    **attrs,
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


async def register_uses(tenant_id: str, uses: list[str], unknown_numbers=()) -> dict:
    """Register each use in cue; never raises (the uses are saved; cue lists the ones left unregistered).

    The answer's ``treatedSeed``: ``uses`` (id + registration) and ``notInCatalogue`` (numbers kept with a notice)."""
    from ..api.cue_bridge import register_completed
    outcomes = []
    for use_id in uses:
        registration = await register_completed(tenant_id, use_id)
        outcomes.append({"operation_id": use_id, **({"registration": registration} if registration else {})})
    return {"uses": outcomes, "notInCatalogue": list(unknown_numbers)}

