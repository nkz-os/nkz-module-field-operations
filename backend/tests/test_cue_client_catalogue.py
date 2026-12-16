"""The catalogue client against a real local HTTP answer: the route, the service credentials and what counts as a failure."""
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import httpx
import pytest

from app.services import cue_client


@pytest.fixture
def cue(monkeypatch):
    seen = {"status": 200, "body": {"version": "v"}}

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            seen["path"], seen["headers"] = self.path, dict(self.headers)
            self.send_response(seen["status"])
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(seen["body"]).encode())

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(cue_client, "CUE_API_URL", f"http://127.0.0.1:{server.server_port}/")
    monkeypatch.setattr(cue_client, "INTERNAL_SERVICE_SECRET", "test-secret")
    yield seen
    server.shutdown()
    server.server_close()


def test_reads_the_route_with_the_service_credentials(cue):
    assert cue_client.read_catalogue("cobertura", {"cultivo": "trigo"}, "acme") == {"version": "v"}
    assert cue["path"] == "/api/modules/cue/catalogo/cobertura?cultivo=trigo"
    headers = {k.lower(): v for k, v in cue["headers"].items()}
    assert headers["x-tenant-id"] == "acme" and headers["x-internal-service-secret"] == "test-secret"


def test_an_error_or_another_shape_is_a_failure_never_an_empty_catalogue(cue):
    cue["status"] = 503
    with pytest.raises(httpx.HTTPError):
        cue_client.read_catalogue("compacto", {}, "acme")
    cue.update(status=200, body=[])
    with pytest.raises(ValueError):
        cue_client.read_catalogue("compacto", {}, "acme")
