"""Public HTTP(S) destinations for model discovery."""

import ipaddress
import socket
from urllib.parse import urlsplit, urlunsplit
from urllib.request import getproxies, proxy_bypass

import httpx


_FAKE_IP = ipaddress.ip_network("198.18.0.0/15")


class ModelDestinationError(ValueError):
    """An invalid or non-public model discovery endpoint."""


def public_base_url(raw: str) -> str:
    value = raw.strip().rstrip("/")
    if not value:
        return ""
    message = "模型服务地址必须是可公开访问的 HTTP 或 HTTPS 地址"
    try:
        parts = urlsplit(value)
        host = parts.hostname
        if (
            not host or parts.scheme not in {"http", "https"}
            or parts.username is not None or parts.password is not None
            or parts.query or parts.fragment or "\\" in value or "%" in host
            or any(ord(char) <= 32 or ord(char) == 127 for char in value)
        ):
            raise ModelDestinationError(message)
        port = parts.port
        host = host.rstrip(".").encode("idna").decode("ascii").lower()
        if not host or host.endswith((".localhost", ".local", ".internal")) or host in {
            "localhost", "metadata", "metadata.google.internal", "instance-data",
        }:
            raise ModelDestinationError(message)
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            # System resolvers also accept non-canonical numeric IPv4 literals.
            try:
                socket.inet_aton(host)
            except OSError:
                address = None
            else:
                raise ModelDestinationError(message)
        if address is not None and not _public_ip(address):
            raise ModelDestinationError(message)
    except (ValueError, UnicodeError) as exc:
        raise ModelDestinationError(message) from exc
    authority = f"[{host}]" if ":" in host else host
    if port is not None:
        authority += f":{port}"
    return urlunsplit((parts.scheme, authority, parts.path, "", ""))


def _public_ip(ip) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast and not ip.is_reserved


def _provider_tls(wrap, hostname):
    def with_provider_name(*args, **kwargs):
        kwargs["server_hostname"] = hostname
        return wrap(*args, **kwargs)

    return with_provider_name


class PublicModelTransport(httpx.HTTPTransport):
    """Pin a verified address while retaining the original HTTP Host and TLS name."""

    def __init__(self, *, trust_env=False, destination=None):
        self._destination = destination
        proxy = None
        verify = True
        if trust_env and destination is not None:
            host = destination.raw_host.decode("ascii")
            proxies = getproxies()
            server = proxies.get(destination.scheme) or proxies.get("all")
            if server and not proxy_bypass(destination.netloc.decode("ascii")):
                if "://" not in server:
                    server = "http://" + server
                proxy_url = httpx.URL(server)
                if proxy_url.scheme not in {"http", "https"}:
                    raise ValueError("Unsupported proxy")
                proxy = httpx.Proxy(
                    proxy_url, ssl_context=httpx.create_ssl_context(trust_env=True) if proxy_url.scheme == "https" else None,
                )
                # httpcore uses the CONNECT authority (the pinned IP) as TLS
                # server_hostname, ignoring sni_hostname. Bind only the inner
                # TLS context to this provider. The proxy has its own context.
                verify = httpx.create_ssl_context(trust_env=True)
                verify.wrap_socket = _provider_tls(verify.wrap_socket, host)
                verify.wrap_bio = _provider_tls(verify.wrap_bio, host)
        self._proxied = proxy is not None
        super().__init__(trust_env=trust_env, proxy=proxy, verify=verify)

    def handle_request(self, request):
        public_base_url(str(request.url.copy_with(query=None)))
        hostname = request.url.raw_host.decode("ascii")
        if self._destination is not None and (
            request.url.netloc != self._destination.netloc or request.url.scheme != self._destination.scheme
        ):
            raise ModelDestinationError("模型服务地址不匹配")
        try:
            ipaddress.ip_address(hostname)
        except ValueError:
            domain = "." in hostname
        else:
            domain = False
        try:
            port = request.url.port or (443 if request.url.scheme == "https" else 80)
            answers = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
            addresses = {ipaddress.ip_address(answer[4][0]) for answer in answers}
        except (OSError, ValueError) as exc:
            raise ModelDestinationError("无法解析模型服务地址") from exc
        addresses = {getattr(ip, "ipv4_mapped", None) or ip for ip in addresses}
        if not addresses or not all(_public_ip(ip) or (domain and ip in _FAKE_IP) for ip in addresses):
            raise ModelDestinationError("模型服务地址解析到了不可公开访问的网络")
        address = min(addresses, key=lambda ip: (ip.version, int(ip)))
        extensions = dict(request.extensions)
        if not self._proxied:
            extensions["sni_hostname"] = hostname
        pinned = httpx.Request(
            request.method, request.url.copy_with(host=str(address)),
            headers=request.headers, stream=request.stream,
            extensions=extensions,
        )
        return super().handle_request(pinned)
