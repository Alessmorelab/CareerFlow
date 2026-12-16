"""Offline tests of discovery through HTTPX, including HTTP CONNECT."""
import socket
import ssl
from unittest.mock import patch

import httpcore
import httpx
import pytest

from careerflow.ai.credentials import AIRequestError, list_ai_models
from careerflow.ai.model_destination import ModelDestinationError, public_base_url
from careerflow.config import save_config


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
