"""Strict offline contracts. No expected-failure markers on missing features."""

import socket
from unittest.mock import Mock

import httpx
import pytest
from qa_offline import offline_app_fixture  # noqa: F401

from careerflow.ai.credentials import AIRequestError, list_ai_models

HOST = "models.example"
AI = {"service": "custom", "base_url": f"https://{HOST}", "api_key": "synthetic-key"}
PATH = "/api/config/models"
SPECIAL = ["10.1.2.3", "127.0.0.1", "169.254.1.2", "169.254.169.254", "::1", "fc00::1", "fe80::1"]


@pytest.fixture
def destination(offline_app, monkeypatch):
    service, post = offline_app
    monkeypatch.setattr(service, "load_config", lambda *_: {"ai": AI.copy()})
    sent = []

    def respond(self, request):
        sent.append(request)
        return httpx.Response(200, json={"data": [{"id": "demo"}]})

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", respond)

    def discover(*answers, host=HOST):
        def resolve(name, port, **kwargs):
            assert name == HOST
            return [
                (socket.AF_INET6 if ":" in ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (ip, port))
                for ip in answers
            ]

        dns = Mock(side_effect=resolve)
        monkeypatch.setattr(socket, "getaddrinfo", dns)
        status, body = post(PATH, {"ai": {**AI, "base_url": f"https://{host}"}})
        if answers:
            dns.assert_called()
        else:
            dns.assert_not_called()
        return status, body, sent

    return discover


@pytest.mark.parametrize("ip", ["198.18.0.1", "198.19.255.254"])
def test_configured_domain_preserves_authority_and_tls_name(destination, ip):
    status, body, sent = destination(ip)
    assert status == 200, body
    assert body["models"] == ["demo"]
    (request,) = sent
    assert request.headers["host"] == HOST
    assert request.extensions.get("sni_hostname", request.url.host) == HOST


@pytest.mark.parametrize("ip", SPECIAL + ["198.18.0.1", "198.19.255.254"])
def test_special_literal_is_rejected(destination, ip):
    status, body, sent = destination(host=f"[{ip}]" if ":" in ip else ip)
    assert status == 400 and body["error"]
    assert not sent


@pytest.mark.parametrize("ip", SPECIAL)
def test_non_public_answer_is_rejected(destination, ip):
    status, body, sent = destination(ip)
    assert status == 400 and body["error"]
    assert not sent


def test_mixed_answers_remain_disallowed(destination):
    status, body, sent = destination("198.18.0.1", "10.1.2.3")
    assert status == 400 and body["error"]
    assert not sent


@pytest.mark.parametrize("trust_env", [False, True])
def test_post_forwards_draft_boolean(offline_app, monkeypatch, trust_env):
    service, post = offline_app
    monkeypatch.setattr(service, "load_config", lambda *_: {"ai": {**AI, "trust_env": not trust_env}})
    discover = Mock(return_value=["demo"])
    monkeypatch.setattr("careerflow.web.settings.list_ai_models", discover)
    assert post(PATH, {"ai": {**AI, "trust_env": trust_env}}) == (200, {"models": ["demo"]})
    discover.assert_called_once()
    config = discover.call_args.args[0]
    assert config["_public_model_discovery"] is True
    assert config["ai"].get("trust_env") is trust_env


@pytest.mark.parametrize(
    "status,content",
    [
        (200, "<html>Welcome</html>"),
        (200, "{"),
        (200, "{}"),
        (200, '{"data":{}}'),
        (404, ""),
        (405, ""),
    ],
)
def test_unversioned_fallback(offline_app, monkeypatch, status, content):
    paths = []

    def respond(self, request):
        paths.append(request.url.path)
        if len(paths) == 1:
            media = "text/html" if content.startswith("<") else "application/json"
            return httpx.Response(status, text=content, headers={"content-type": media})
        return httpx.Response(200, json={"data": [{"id": " z "}, {"id": "a"}, {"id": "a"}, {}]})

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", respond)
    assert list_ai_models({"ai": AI.copy()}) == ["a", "z"]
    assert paths == ["/models", "/v1/models"]


@pytest.mark.parametrize("status", [200, 401, 429])
def test_empty_list_and_provider_errors_do_not_retry(offline_app, monkeypatch, status):
    paths = []

    def respond(self, request):
        paths.append(request.url.path)
        return httpx.Response(status, json={"data": []})

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", respond)
    if status == 200:
        assert list_ai_models({"ai": AI.copy()}) == []
    else:
        with pytest.raises(AIRequestError) as error:
            list_ai_models({"ai": AI.copy()})
        assert error.value.kind == {401: "auth", 429: "rate_limit"}[status]
    assert paths == ["/models"]
