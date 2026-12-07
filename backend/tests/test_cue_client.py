"""cue_client.list_products: CUE's catalogue list, with internal-service auth."""
from unittest.mock import patch

import httpx
import pytest

import app.services.cue_client as cc


def _client_answering(response, seen):
    real = httpx.Client

    def factory(*a, **k):
        def handler(request):
            seen.append(request)
            return response

        return real(transport=httpx.MockTransport(handler), timeout=k.get("timeout"))

    return factory


def test_list_products_calls_the_catalogue_with_internal_auth():
    seen = []
    resp = httpx.Response(200, json=[{"numero_registro": "ES-00001"}])
    with patch.object(cc.httpx, "Client", _client_answering(resp, seen)):
        out = cc.list_products({"q": "ro", "limit": 20}, "acmefarm")
    assert out == [{"numero_registro": "ES-00001"}]
    req = seen[0]
    assert req.url.path == "/api/modules/cue/productos-ropo"
    assert dict(req.url.params) == {"q": "ro", "limit": "20"}
    assert req.headers["X-Tenant-ID"] == "acmefarm"
    assert req.headers["X-Internal-Service-Secret"] == cc.INTERNAL_SERVICE_SECRET


def test_list_products_raises_on_an_error_status():
    with patch.object(cc.httpx, "Client", _client_answering(httpx.Response(503, json={}), [])):
        with pytest.raises(httpx.HTTPError):
            cc.list_products({}, "acmefarm")


@pytest.mark.parametrize("body", [{"error": "x"}, "text"])
def test_list_products_refuses_a_body_that_is_not_a_list(body):
    resp = httpx.Response(200, json=body) if isinstance(body, dict) else httpx.Response(200, text=body)
    with patch.object(cc.httpx, "Client", _client_answering(resp, [])):
        with pytest.raises(ValueError):
            cc.list_products({}, "acmefarm")
