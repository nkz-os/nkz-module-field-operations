"""Internal client for the CUE module (official phytosanitary catalogue)."""
from __future__ import annotations

import httpx

from ..config import CUE_API_URL, INTERNAL_SERVICE_SECRET


def evaluate_treatment(params: dict, tenant_id: str) -> dict:
    """CUE's informative verdict for a treatment (GET /catalogo/evaluar).

    Raises httpx.HTTPError on a failed call (404 included: a CUE without the route) and
    ValueError on a body that is not JSON.
    """
    url = f"{CUE_API_URL.rstrip('/')}/api/modules/cue/catalogo/evaluar"
    headers = {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        return resp.json()


def read_catalogue(route: str, params: dict, tenant_id: str) -> dict:
    """``compacto`` (the whole catalogue, or that it has not changed) or ``cobertura`` (the products of a crop).

    Raises httpx.HTTPError on a failed call (404 included: a CUE without the route) and ValueError
    on a body that is not a JSON object.
    """
    url = f"{CUE_API_URL.rstrip('/')}/api/modules/cue/catalogo/{route}"
    headers = {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}
    with httpx.Client(timeout=15.0) as client:
        resp = client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        body = resp.json()
    if not isinstance(body, dict):
        raise ValueError(f"CUE catalogue {route} is not an object")
    return body


def list_products(params: dict, tenant_id: str) -> list:
    """Authorised products of the catalogue (GET /productos-ropo), filtered by ``params``.

    Raises httpx.HTTPError on a failed call and ValueError on a body that is not a JSON list.
    """
    url = f"{CUE_API_URL.rstrip('/')}/api/modules/cue/productos-ropo"
    headers = {"X-Tenant-ID": tenant_id, "X-Internal-Service-Secret": INTERNAL_SERVICE_SECRET}
    with httpx.Client(timeout=8.0) as client:
        resp = client.get(url, params=params, headers=headers)
        resp.raise_for_status()
        body = resp.json()
    if not isinstance(body, list):
        raise ValueError("CUE product list is not a list")
    return body
