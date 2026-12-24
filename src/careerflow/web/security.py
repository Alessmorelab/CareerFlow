"""Local Web API request validation and safe error responses."""

import hmac
import json
import logging
import os
import re
from ipaddress import ip_address
from urllib.parse import urlsplit
from uuid import uuid4

from bottle import Bottle, HTTPResponse, request

from careerflow.config import ConfigError

logger = logging.getLogger(__name__)

WRITES = {"POST", "PUT", "PATCH", "DELETE"}
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}


def _origin(value, *, referer=False):
    try:
        parts = urlsplit(value)
        if (
            parts.scheme not in {"http", "https"}
            or not parts.hostname
            or parts.username is not None
            or parts.password is not None
            or (not referer and (parts.path or parts.query or parts.fragment))
        ):
            return None
        return parts.scheme, parts.hostname, parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        return None


def _json_error(status, **body):
    return HTTPResponse(
        json.dumps(body, ensure_ascii=False), status, {"Content-Type": "application/json; charset=utf-8"}
    )


def protect_requests(app, token):
    allowed_origins = set()
    for address in os.environ.get("CAREERFLOW_DEV_ORIGINS", "").split(","):
        origin = _origin(address.strip())
        if origin and origin[1] in LOCAL_HOSTS:
            allowed_origins.add(origin)
    disable_csrf = os.environ.get("CAREERFLOW_DISABLE_CSRF") == "1"

    @app.hook("before_request")
    def check_request():
        if request.path != "/api" and not request.path.startswith("/api/"):
            return
        host = request.environ.get("HTTP_HOST", "")
        server_origin = _origin(f"{request.environ['wsgi.url_scheme']}://{host}")
        if (
            not server_origin
            or server_origin[1] not in LOCAL_HOSTS
            or not re.fullmatch(r"(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?", host, re.IGNORECASE)
        ):
            raise _json_error(403, error="非法 Host 请求", code="invalid_host")
        write = request.method in WRITES
        origin = request.environ.get("HTTP_ORIGIN")
        referer = request.environ.get("HTTP_REFERER") if write else None
        for value, is_referer in ((origin, False), (referer, True)):
            if value is not None and _origin(value, referer=is_referer) not in {server_origin, *allowed_origins}:
                raise _json_error(403, error="跨站请求已拒绝", code="invalid_origin")
        if request.path == "/api/agent" or request.path.startswith("/api/agent/"):
            peer = request.environ.get("REMOTE_ADDR", "")
            try:
                ip = ip_address(peer)
                local = ip.is_loopback or (ip.version == 6 and ip.ipv4_mapped and ip.ipv4_mapped.is_loopback)
            except ValueError:
                local = False
            if not local:
                raise _json_error(403, error="Agent API 仅允许本机同源访问", code="agent_local_only")
        supplied = request.environ.get("HTTP_X_CAREERFLOW_TOKEN", "")
        if write and not disable_csrf and not hmac.compare_digest(supplied.encode("utf-8"), token.encode("utf-8")):
            raise _json_error(403, error="缺少或无效的安全令牌，请刷新页面后重试", code="csrf_failed")
        if write and request.content_type.split(";", 1)[0].lower() == "application/json":
            # Parse here so malformed JSON receives Bottle's 400 before a route runs.
            _ = request.json
        if origin and _origin(origin) in allowed_origins:
            from bottle import response

            response.headers["Access-Control-Allow-Origin"] = origin
            response.headers["Vary"] = "Origin"
            if request.method == "OPTIONS":
                raise HTTPResponse(
                    status=204,
                    headers={
                        "Access-Control-Allow-Origin": origin,
                        "Vary": "Origin",
                        "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
                        "Access-Control-Allow-Headers": "Content-Type, X-CareerFlow-Token",
                    },
                )


def internal_error():
    """Report a failure without its details, and keep them in the local log under the same number."""
    trace_id = uuid4().hex[:8]
    logger.error("%s %s failed [%s]", request.method, request.path, trace_id, exc_info=True)
    return _json_error(500, error=f"服务处理失败，请稍后重试（错误编号 {trace_id}）", trace_id=trace_id)


class LocalAPI(Bottle):
    """Prevent Bottle from printing or returning a traceback containing user data."""

    def __init__(self):
        super().__init__()
        self.config["catchall"] = False

    def wsgi(self, environ, start_response):
        try:
            return super().wsgi(environ, start_response)
        except ConfigError as exc:
            # A hand-edited config.yaml affects every page, so say what to change.
            error = _json_error(500, error=str(exc), code="invalid_config")
            start_response(error.status_line, error.headerlist)
            return [error.body.encode("utf-8")]
        except Exception:  # noqa: BLE001 - WSGI must return a sanitized response for any unexpected route failure.
            error = internal_error()
            start_response(error.status_line, error.headerlist)
            return [error.body.encode("utf-8")]

    def default_error_handler(self, error):
        if not request.path.startswith("/api/"):
            return super().default_error_handler(error)
        if error.status_code >= 500:
            return internal_error()
        messages = {400: "请求参数无效", 404: "资源不存在", 405: "请求方法不受支持", 413: "请求体过大"}
        return _json_error(error.status_code, error=messages.get(error.status_code, "请求失败"))
