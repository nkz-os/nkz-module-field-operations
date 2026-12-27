"""User routes trust only a gateway-signed identity (X-Auth-Signature)."""
import pytest
from fastapi.testclient import TestClient
from nkz_platform_sdk import auth as sdk_auth
from nkz_platform_sdk.crypto import generate_hmac_signature

from app.auth import ensure_signature_enforced
from app.main import app

SECRET = "test-hmac-secret"
TOKEN = "user-jwt"
PUBLIC = {"/healthz", "/readyz", "/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"}


@pytest.fixture
def signed_mode(monkeypatch):
    monkeypatch.setattr(sdk_auth, "REQUIRE_HMAC", True)
    monkeypatch.setattr(sdk_auth, "HMAC_SECRET", SECRET)


@pytest.fixture
def client():
    return TestClient(app)


def _headers(tenant, signature=None):
    h = {"X-Tenant-ID": tenant, "X-User-ID": "u1", "Authorization": f"Bearer {TOKEN}"}
    if signature is not None:
        h["X-Auth-Signature"] = signature
    return h


def test_every_user_route_refuses_an_unsigned_identity(signed_mode, client):
    # From the schema: app.routes does not list the routes of an included router.
    routes = [(m, p) for p, ops in app.openapi()["paths"].items() for m in ops
              if p not in PUBLIC and not p.startswith("/internal/")]
    assert len(routes) > 30
    answers = {(m, p): client.request(m, p, headers=_headers("tenant-a")).status_code for m, p in routes}
    assert {k: v for k, v in answers.items() if v != 401} == {}


def test_unsigned_identity_rejected(signed_mode, client):
    assert client.get("/api/field-operations/operations", headers=_headers("tenant-a")).status_code == 401


def test_signature_for_other_tenant_rejected(signed_mode, client):
    sig = generate_hmac_signature(SECRET, TOKEN, "tenant-b")
    assert client.get("/api/field-operations/operations", headers=_headers("tenant-a", sig)).status_code == 401


def test_missing_identity_rejected(client):
    assert client.get("/api/field-operations/operations").status_code == 401


def test_startup_refuses_without_signature_check(monkeypatch):
    monkeypatch.setattr(sdk_auth, "REQUIRE_HMAC", False)
    monkeypatch.setattr(sdk_auth, "HMAC_SECRET", SECRET)
    with pytest.raises(RuntimeError):
        ensure_signature_enforced()
    monkeypatch.setattr(sdk_auth, "REQUIRE_HMAC", True)
    monkeypatch.setattr(sdk_auth, "HMAC_SECRET", "")
    with pytest.raises(RuntimeError):
        ensure_signature_enforced()


def test_startup_accepts_enforced_signature(signed_mode):
    ensure_signature_enforced()


def test_plantations_signature_rejected_when_unsigned(signed_mode, client):
    url = "/api/field-operations/parcels/p1/plantations"
    assert client.post(url, headers=_headers("tenant-a"), json={"eppo": "OLVEU", "planting_year": 2000}).status_code == 401


def test_declared_crops_signature_rejected_when_unsigned(signed_mode, client):
    url = "/api/field-operations/parcels/p1/declared-crops"
    assert client.get(url, headers=_headers("tenant-a")).status_code == 401
    assert client.post(url, headers=_headers("tenant-a"), json={"campaign": 2024, "eppo": "TRZAX"}).status_code == 401
