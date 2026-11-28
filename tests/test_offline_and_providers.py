import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from greybox.analyzer import analyze_file
from greybox.explainer import explain_module, resolve_provider
from greybox.offline import enforce_offline, release_offline, OfflineViolation
from greybox.report import generate_report, generate_json

SAMPLE_DIR = os.path.join(os.path.dirname(__file__), "..", "samples", "legacy_sample")


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    for k in list(os.environ):
        if k.startswith("GREYBOX_") or k == "ANTHROPIC_API_KEY":
            monkeypatch.delenv(k, raising=False)
    yield
    release_offline()


def _facts():
    f = analyze_file(os.path.join(SAMPLE_DIR, "billing_engine.py"))
    with open(f.path) as fh:
        return f, fh.read()


class _Fake(BaseHTTPRequestHandler):
    seen = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        _Fake.seen.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body})
        out = json.dumps({"choices": [{"message": {"content": "SUMMARY: fake model answer"}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):
        pass


@pytest.fixture
def fake_server():
    _Fake.seen = []
    srv = HTTPServer(("127.0.0.1", 0), _Fake)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_port}"
    srv.shutdown()


def test_default_is_none_without_key():
    assert resolve_provider() == "none"


def test_auto_picks_anthropic_when_key_present(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    assert resolve_provider() == "anthropic"


def test_unknown_provider_is_an_error(monkeypatch):
    monkeypatch.setenv("GREYBOX_AI_PROVIDER", "carrier-pigeon")
    with pytest.raises(ValueError):
        resolve_provider()


def test_openai_compatible_endpoint_gets_redacted_source(monkeypatch, fake_server):
    monkeypatch.setenv("GREYBOX_AI_PROVIDER", "openai-compatible")
    monkeypatch.setenv("GREYBOX_AI_BASE_URL", fake_server + "/v1")
    monkeypatch.setenv("GREYBOX_AI_MODEL", "local-model")
    facts, src = _facts()
    result = explain_module(facts, src + '\npassword = "hunter2hunter2"\n')
    assert result["source"] == "live_openai_compatible_endpoint"
    assert "fake model answer" in result["text"]
    sent = _Fake.seen[0]
    assert sent["path"] == "/v1/chat/completions"
    assert sent["body"]["model"] == "local-model"
    assert "hunter2hunter2" not in json.dumps(sent["body"])  # secrets are masked before sending


def test_azure_openai_url_and_header(monkeypatch, fake_server):
    monkeypatch.setenv("GREYBOX_AI_PROVIDER", "azure-openai")
    monkeypatch.setenv("GREYBOX_AZURE_ENDPOINT", fake_server)
    monkeypatch.setenv("GREYBOX_AZURE_DEPLOYMENT", "my-deploy")
    monkeypatch.setenv("GREYBOX_AZURE_API_KEY", "azkey")
    facts, src = _facts()
    result = explain_module(facts, src)
    assert result["source"] == "live_azure_openai"
    sent = _Fake.seen[0]
    assert sent["path"].startswith("/openai/deployments/my-deploy/chat/completions?api-version=")
    assert sent["headers"].get("api-key") == "azkey"


def test_offline_forces_none_even_with_key_and_provider(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "x")
    monkeypatch.setenv("GREYBOX_AI_PROVIDER", "anthropic")
    enforce_offline()
    assert resolve_provider() == "none"


def test_offline_blocks_sockets(fake_server):
    import urllib.request
    enforce_offline()
    with pytest.raises(OfflineViolation):
        urllib.request.urlopen(fake_server + "/x", timeout=2)


def test_full_report_and_json_work_offline():
    enforce_offline()
    report = generate_report(SAMPLE_DIR, None)
    assert "MOCK" in report and "Risky And Untested" in report
    result = generate_json(SAMPLE_DIR, None)
    assert result["modules"]
