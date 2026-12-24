"""Claude requests through the installed Anthropic SDK, answered by a server on this computer.

The SDK is not mocked here on purpose: its accepted arguments have changed between versions.
"""

import json
import threading
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from careerflow.ai import credentials


@contextmanager
def claude(always_thinks):
    requests = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_args):
            pass

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            requests.append(body)
            kind = body.get("thinking", {}).get("type")
            refused = always_thinks and kind in {"disabled", "enabled"}
            answer = {"type": "error", "error": {
                "type": "invalid_request_error",
                "message": f'"thinking.type.{kind}" is not supported for this model. Use "thinking.type.adaptive".',
            }} if refused else {
                "id": "m", "type": "message", "role": "assistant", "model": body["model"], "stop_reason": "end_turn",
                "stop_sequence": None, "usage": {"input_tokens": 1, "output_tokens": 1},
                "content": [{"type": "thinking", "thinking": "", "signature": "s"}, {"type": "text", "text": "好的"}],
            }
            data = json.dumps(answer).encode()
            self.send_response(400 if refused else 200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{server.server_address[1]}", requests
    finally:
        server.shutdown()
        server.server_close()


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for name in ("ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "NO_PROXY", "no_proxy"):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(credentials, "_ALWAYS_THINKING", set())
    monkeypatch.setattr(credentials, "resolve_anthropic_model", lambda model, _config: model)


def ask(base_url, thinking):
    return credentials.call_anthropic_text(
        "你好", {"ai": {"provider": "anthropic", "api_key": "demo", "base_url": base_url, "thinking": thinking}}, 500,
    )


def test_a_proxy_on_the_computer_does_not_break_claude(monkeypatch):
    """The SDK refused our HTTP client once it moved to another package, for everyone with a proxy."""
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"):
        monkeypatch.setenv(name, "http://127.0.0.1:9")
    with claude(always_thinks=False) as (url, requests):
        assert ask(url, "auto") == "好的"
    assert requests[0]["thinking"] == {"type": "disabled"}


@pytest.mark.parametrize("setting,accepted", [
    ("auto", {"output_config": {"effort": "low"}}),
    ("disabled", {"output_config": {"effort": "low"}}),
    ("enabled", {"thinking": {"type": "adaptive"}}),
])
def test_models_that_always_think_are_asked_in_their_own_way(setting, accepted):
    with claude(always_thinks=True) as (url, requests):
        assert ask(url, setting) == "好的"
        assert ask(url, setting) == "好的"
    refused, first, second = requests  # only the very first request is refused
    assert "adaptive" not in str(refused)
    for request in (first, second):
        assert {key: request.get(key) for key in accepted} == accepted
        assert request["max_tokens"] == 3072  # thinking needs room next to the answer
