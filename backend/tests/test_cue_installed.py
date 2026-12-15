"""Whether a tenant has CUE is read from the platform's installations; unreadable is never "no"."""
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from nkz_platform_sdk.installations import InstalledTenantsUnavailable

from app.api import cue_bridge
from app.main import app

from .test_record_api import H

URL = "/api/field-operations/cue/installed"


def _enabled(monkeypatch, answer):
    async def fake(module, timeout=None):
        assert module == "cue"
        if isinstance(answer, Exception):
            raise answer
        return SimpleNamespace(enabled=answer)
    monkeypatch.setattr(cue_bridge, "installed_tenants", fake)


@pytest.mark.parametrize("others, expected", [(set(), True), ({"other"}, False)])
def test_says_whether_this_tenant_has_it(monkeypatch, others, expected):
    tenant = next(v for k, v in H.items() if k.lower() == "x-tenant-id")
    _enabled(monkeypatch, others or {tenant})
    r = TestClient(app).get(URL, headers=H)
    assert (r.status_code, r.json()) == (200, {"installed": expected})


def test_unreadable_installations_are_a_503(monkeypatch):
    _enabled(monkeypatch, InstalledTenantsUnavailable("down"))
    r = TestClient(app).get(URL, headers=H)
    assert r.status_code == 503 and r.json()["detail"]["code"] == "installations_unavailable"


def test_it_needs_a_session(monkeypatch):
    _enabled(monkeypatch, {"acme"})
    assert TestClient(app).get(URL).status_code == 401
