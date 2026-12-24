"""Offline tests of discovery through HTTPX, including HTTP CONNECT."""
import socket
import ssl
from unittest.mock import patch

import httpcore
import httpx
import pytest

from careerflow.ai.credentials import (
    AIRequestError,
    call_openai_compatible_text,
    clear_openai_v1_cache,
    list_ai_models,
)
from careerflow.ai.model_destination import ModelDestinationError, public_base_url
from careerflow.config import save_config
from careerflow.web.preflight import check_ai_connection


def config(base="https://model.example", trust=False, service="custom"):
    return {"ai": {"service": service, "base_url": base, "api_key": "fixture-key", "trust_env": trust},
            "_public_model_discovery": True}


def dns(*answers):
    return [(None, None, None, "", (ip, 443)) for ip in answers]


@pytest.mark.parametrize("ip", [
    "10.0.0.1", "172.16.1.1", "192.168.0.5",
    "127.0.0.1", "169.254.169.254", "::1", "fc00::1", "fe80::2", "::ffff:10.0.0.1", "100.64.0.1",
])
def test_literals_and_mixed_dns(ip):
    with pytest.raises(ModelDestinationError):
        public_base_url("https://" + (f"[{ip}]" if ":" in ip else ip))
    with patch.object(socket, "getaddrinfo", return_value=dns("198.18.0.46", "8.8.8.8", ip)), \
            patch.object(httpx.HTTPTransport, "handle_request") as send, pytest.raises(AIRequestError):
        list_ai_models(config())
    send.assert_not_called()


@pytest.mark.parametrize("host", [
    "localhost", "metadata", "instance-data", "metadata.google.internal", "a.localhost",
    "198.18.0.46", "198.19.255.255", "[::ffff:198.18.0.46]",
])
def test_reserved_hosts(host):
    with pytest.raises(ModelDestinationError):
        public_base_url(f"https://{host}")


@pytest.mark.parametrize("first", [
    httpx.Response(404), httpx.Response(405), httpx.Response(200, html="<html></html>"),
    httpx.Response(200, headers={"Content-Type": "text/html"}, content=b'{"data":[]}'),
    httpx.Response(200, content=b"{"), httpx.Response(200, json=[]), httpx.Response(200, json={"data": {}}),
])
def test_root_retry_once_preserves_pinned_auth(first):
    with patch.object(socket, "getaddrinfo", return_value=dns("::ffff:198.18.0.46", "198.19.0.1")), \
            patch.object(httpx.HTTPTransport, "handle_request", side_effect=[
                first, httpx.Response(200, json={"data": [{"id": "example"}]}),
            ]) as send:
        assert list_ai_models(config()) == ["example"]
    requests = [call.args[0] for call in send.call_args_list]
    assert [r.url.path for r in requests] == ["/models", "/v1/models"]
    for r in requests:
        assert r.headers["host"] == r.extensions["sni_hostname"] == "model.example"
        assert r.url.host == "198.18.0.46"
        assert r.headers["authorization"] == "Bearer fixture-key"


@pytest.mark.parametrize("path,service,status", [("/v1", "custom", 200), ("/api", "custom", 404),
                                               ("", "anthropic", 200), ("", "custom", 401), ("", "custom", 302)])
def test_no_retry(path, service, status):
    response = httpx.Response(status, html="fixture-key", headers={"Location": "https://model.example/other"})
    with patch.object(socket, "getaddrinfo", return_value=dns("8.8.8.8")), \
            patch.object(httpx.HTTPTransport, "handle_request", return_value=response) as send, \
            pytest.raises(AIRequestError) as error:
        list_ai_models(config("https://model.example" + path, service=service))
    assert "fixture-key" not in str(error.value)
    send.assert_called_once()


@pytest.mark.parametrize("saved,draft,expected", [(True, {}, True), (False, {}, False),
                                                 (True, {"trust_env": False}, False), (False, {"trust_env": True}, True)])
def test_web_proxy_preference(web, saved, draft, expected):
    save_config({"ai": config(trust=saved)["ai"]}, web.config_path)
    with patch("careerflow.web.settings.list_ai_models", return_value=[]) as lookup:
        response = web.request("/api/config/models", "POST", payload={"ai": {**config()["ai"], "trust_env": "false"}})
        assert response.status == 400
        lookup.assert_not_called()
        ai = {"service": "custom", "base_url": "https://model.example", **draft}
        assert web.request("/api/config/models", "POST", payload={"ai": ai}).status == 200
        assert lookup.call_args.args[0]["ai"]["trust_env"] is expected


@pytest.mark.parametrize("trust,bypass,scheme", [
    (True, "", "http"), (True, "", "https"), (False, "", "http"), (True, "model.example", "http"),
])
def test_httpcore_connect_and_empty_success(trust, bypass, scheme):
    proxy = trust and not bypass

    class Stream(httpcore.NetworkStream):
        def __init__(self):
            self.writes = []
            self.names = []

        def write(self, buffer, timeout=None):
            if buffer:
                self.writes.append(buffer)

        def read(self, max_bytes, timeout=None):
            if self.writes[-1].startswith(b"CONNECT"):
                return b"HTTP/1.1 200 OK\r\n\r\n"
            return b'HTTP/1.1 200 OK\r\nContent-Length: 11\r\n\r\n{"data":[]}'

        def start_tls(self, ssl_context, server_hostname=None, timeout=None):
            assert ssl_context.check_hostname and ssl_context.verify_mode == ssl.CERT_REQUIRED
            session = ssl_context.wrap_bio(ssl.MemoryBIO(), ssl.MemoryBIO(), server_hostname=server_hostname)
            self.names.append(session.server_hostname)
            return self

        def close(self):
            pass

    stream = Stream()
    with patch.dict("os.environ", {"HTTPS_PROXY": f"{scheme}://proxy.example:8080", "NO_PROXY": bypass}, clear=True), \
            patch.object(socket, "getaddrinfo", return_value=dns("8.8.8.8")) as resolve, \
            patch.object(httpcore.SyncBackend, "connect_tcp", return_value=stream) as connect:
        assert list_ai_models(config(trust=trust)) == []
    resolve.assert_called_once_with("model.example", 443, type=socket.SOCK_STREAM)
    assert connect.call_args.kwargs["host"] == ("proxy.example" if proxy else "8.8.8.8")
    assert stream.names == (["proxy.example", "model.example"] if proxy and scheme == "https" else ["model.example"])
    if proxy:
        assert stream.writes[0].startswith(b"CONNECT 8.8.8.8:443 HTTP/1.1")
        assert b"fixture-key" not in stream.writes[0]
    assert b"Host: model.example" in stream.writes[-1]


def test_proxy_rechecks_destination_before_each_retry():
    with patch.dict("os.environ", {"HTTPS_PROXY": "http://proxy.example:8080"}, clear=True), \
            patch.object(socket, "getaddrinfo", side_effect=[dns("198.18.0.46"), dns("10.0.0.1")]), \
            patch.object(httpx.HTTPTransport, "handle_request", return_value=httpx.Response(200, html="<html>")) as send, \
            pytest.raises(AIRequestError) as exc:
        list_ai_models(config(trust=True))
    assert exc.value.kind == "invalid_url"
    send.assert_called_once()


def test_invalid_environment_settings_fail_without_exposing_proxy_secret():
    with patch.dict("os.environ", {"HTTPS_PROXY": "unsupported://name:private-password@proxy.example"}, clear=True), \
            pytest.raises(AIRequestError) as exc:
        list_ai_models(config(trust=True))
    assert "private-password" not in str(exc.value)
    assert "proxy.example" not in str(exc.value)


def _post_response(status: int, *, url: str = "https://rumoapi.example/chat/completions", **kwargs) -> httpx.Response:
    return httpx.Response(status, request=httpx.Request("POST", url), **kwargs)


@pytest.mark.parametrize("first_response", [
    _post_response(200, headers={"Content-Type": "text/html; charset=utf-8"}, content=b"<!doctype html><html></html>"),
    _post_response(200, content=b"not-json"),
    _post_response(200, json={"code": 404, "msg": "spa fallback"}),
    _post_response(404, text="Not Found"),
    _post_response(405, text="Method Not Allowed"),
])
def test_openai_compatible_chat_falls_back_to_v1_and_caches_for_unversioned_base(first_response):
    clear_openai_v1_cache()
    cfg = {
        "ai": {
            "service": "custom",
            "provider": "openai_compatible",
            "base_url": "https://rumoapi.example",
            "api_key": "fixture-key",
            "model": "gpt-6.3-astra",
            "thinking": "off",
        }
    }
    ok_response = _post_response(
        200,
        url="https://rumoapi.example/v1/chat/completions",
        json={"choices": [{"message": {"content": "score ok"}}]},
    )
    try:
        with patch("careerflow.ai.credentials.httpx.post", side_effect=[first_response, ok_response, ok_response]) as post:
            assert call_openai_compatible_text("hello", cfg, 128) == "score ok"
            # Second call with same unversioned base + key uses cached /v1 directly (1 request).
            assert call_openai_compatible_text("second", cfg, 128) == "score ok"
        assert [call.args[0] for call in post.call_args_list] == [
            "https://rumoapi.example/chat/completions",
            "https://rumoapi.example/v1/chat/completions",
            "https://rumoapi.example/v1/chat/completions",
        ]
    finally:
        clear_openai_v1_cache()


@pytest.mark.parametrize("base_url", ["https://gateway.example/v1", "https://gateway.example/custom"])
@pytest.mark.parametrize("bad_response", [
    _post_response(200, headers={"Content-Type": "text/html"}, content=b"<html></html>"),
    _post_response(404, text="Not Found"),
])
def test_openai_compatible_chat_never_appends_v1_when_base_has_path(base_url, bad_response):
    clear_openai_v1_cache()
    cfg = {
        "ai": {
            "service": "custom",
            "provider": "openai_compatible",
            "base_url": base_url,
            "api_key": "fixture-key",
            "model": "gpt-6.3-astra",
            "thinking": "off",
        }
    }
    try:
        with patch("careerflow.ai.credentials.httpx.post", return_value=bad_response) as post, \
                pytest.raises(AIRequestError):
            call_openai_compatible_text("hello", cfg, 128)
        assert [call.args[0] for call in post.call_args_list] == [f"{base_url}/chat/completions"]
    finally:
        clear_openai_v1_cache()


def test_openai_compatible_chat_preserves_v1_fallback_across_thinking_compatibility_retry():
    clear_openai_v1_cache()
    cfg = {
        "ai": {
            "service": "custom",
            "provider": "openai_compatible",
            "base_url": "https://rumoapi.example",
            "api_key": "fixture-key",
            "model": "gpt-6.3-astra",
            "thinking": "auto",
        }
    }
    html_root = _post_response(200, headers={"Content-Type": "text/html"}, content=b"<html>spa</html>")
    thinking_400 = _post_response(
        400,
        url="https://rumoapi.example/v1/chat/completions",
        json={"error": {"message": "unknown field thinking"}},
    )
    ok_v1 = _post_response(
        200,
        url="https://rumoapi.example/v1/chat/completions",
        json={"choices": [{"message": {"content": "ok after thinking strip"}}]},
    )
    try:
        with patch("careerflow.ai.credentials.httpx.post", side_effect=[html_root, thinking_400, ok_v1]) as post:
            assert call_openai_compatible_text("hello", cfg, 128) == "ok after thinking strip"
        assert [call.args[0] for call in post.call_args_list] == [
            "https://rumoapi.example/chat/completions",
            "https://rumoapi.example/v1/chat/completions",
            "https://rumoapi.example/v1/chat/completions",
        ]
        assert "thinking" in post.call_args_list[1].kwargs["json"]
        assert "thinking" not in post.call_args_list[2].kwargs["json"]
    finally:
        clear_openai_v1_cache()


@pytest.mark.parametrize("first_response", [
    httpx.Response(200, headers={"Content-Type": "text/html; charset=utf-8"}, content=b"<html>spa</html>"),
    httpx.Response(404, text="Not Found"),
    httpx.Response(405, text="Method Not Allowed"),
])
def test_preflight_check_ai_connection_falls_back_to_v1_models_for_unversioned_base(first_response):
    cfg = {
        "ai": {
            "service": "custom",
            "provider": "openai_compatible",
            "base_url": "https://rumoapi.example",
            "api_key": "fixture-key",
            "model": "gpt-6.3-astra",
        }
    }
    ok_models = httpx.Response(200, json={"data": [{"id": "gpt-6.3-astra"}]})
    with patch("careerflow.web.preflight.httpx.get", side_effect=[first_response, ok_models]) as get:
        checks = check_ai_connection(cfg, required=True)
    assert checks[0]["status"] == "pass"
    assert [call.args[0] for call in get.call_args_list] == [
        "https://rumoapi.example/models",
        "https://rumoapi.example/v1/models",
    ]


@pytest.mark.parametrize("base_url,expected_calls", [
    ("https://rumoapi.example", ["https://rumoapi.example/models", "https://rumoapi.example/v1/models"]),
    ("https://rumoapi.example/v1", ["https://rumoapi.example/v1/models"]),
    ("https://rumoapi.example/custom", ["https://rumoapi.example/custom/models"]),
])
def test_preflight_check_ai_connection_rejects_200_html_instead_of_false_pass(base_url, expected_calls):
    cfg = {
        "ai": {
            "service": "custom",
            "provider": "openai_compatible",
            "base_url": base_url,
            "api_key": "fixture-key",
            "model": "gpt-6.3-astra",
        }
    }
    html = httpx.Response(200, headers={"Content-Type": "text/html"}, content=b"<html>not api</html>")
    with patch("careerflow.web.preflight.httpx.get", return_value=html) as get:
        checks = check_ai_connection(cfg, required=True)
    assert checks[0]["status"] == "error"
    assert "Base URL 可能填错了" in checks[0]["message"]
    assert [call.args[0] for call in get.call_args_list] == expected_calls
