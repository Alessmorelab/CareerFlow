"""Public HTTP(S) destinations for model discovery."""

import ipaddress
import socket
from urllib.parse import urlsplit, urlunsplit

import httpx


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
        if host in {"localhost", "metadata", "metadata.google.internal", "instance-data"}:
            raise ModelDestinationError(message)
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            address = None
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


class PublicModelTransport(httpx.HTTPTransport):
    """Pin a verified address while retaining the original HTTP Host and TLS name."""

    def handle_request(self, request):
        hostname = request.url.host
        try:
            port = request.url.port or (443 if request.url.scheme == "https" else 80)
            answers = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
            addresses = {ipaddress.ip_address(answer[4][0]) for answer in answers}
        except (OSError, ValueError) as exc:
            raise ModelDestinationError("无法解析模型服务地址") from exc
        if not addresses or not all(_public_ip(address) for address in addresses):
            raise ModelDestinationError("模型服务地址解析到了不可公开访问的网络")
        address = min(addresses, key=lambda ip: (ip.version, int(ip)))
        pinned = httpx.Request(
            request.method, request.url.copy_with(host=str(address)),
            headers=request.headers, stream=request.stream,
            extensions={**request.extensions, "sni_hostname": hostname},
        )
        return super().handle_request(pinned)
