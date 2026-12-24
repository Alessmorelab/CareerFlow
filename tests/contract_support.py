from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
import io
import json
import os
import sqlite3
import time
from urllib.parse import urlsplit
from wsgiref.util import setup_testing_defaults

import httpx


CSRF_TOKEN = "test-csrf-token"
LOCAL_ORIGIN = "http://127.0.0.1:8686"
SHANGHAI = timezone(timedelta(hours=8))


class _TokenParser(HTMLParser):
    def __init__(self):
        super().__init__()
        self.in_head = False
        self.token = None

    def handle_starttag(self, tag, attrs):
        if tag == "head":
            self.in_head = True
        attrs = dict(attrs)
        if self.in_head and tag == "meta" and attrs.get("name") == "careerflow-csrf-token":
            self.token = attrs.get("content")

    def handle_endtag(self, tag):
        if tag == "head":
            self.in_head = False


@dataclass
class Response:
    status: int
    headers: dict
    body: bytes

    def json(self):
        return json.loads(self.body)


class WsgiClient:
    def __init__(self, app, token, service, directory):
        self.app = app
        self.token = token
        self.service = service
        self.runner = service.task_runner
        self.config_path = directory / "config.yaml"
        self.data_dir = directory / "data"
        self.db_path = self.data_dir / "careerflow.db"
        self.resume_dir = self.data_dir / "resumes"
        self.frontend_dir = directory / "frontend"

    def open(
        self, path, method="GET", *, payload=None, body=b"", content_type="", headers=None,
        authenticated=True, input_stream=None, content_length=None,
    ):
        url = urlsplit(path)
        if payload is not None:
            body = json.dumps(payload).encode()
            content_type = "application/json"
        request_headers = {"Host": "127.0.0.1:8686"}
        if authenticated and method in {"POST", "PUT", "PATCH", "DELETE"}:
            request_headers.update({"X-CareerFlow-Token": self.token, "Origin": LOCAL_ORIGIN})
        request_headers.update(headers or {})
        environ = {
            "REQUEST_METHOD": method, "PATH_INFO": url.path, "QUERY_STRING": url.query,
            "SERVER_NAME": "127.0.0.1", "SERVER_PORT": "8686", "REMOTE_ADDR": "127.0.0.1",
            "wsgi.input": io.BytesIO(body) if input_stream is None else input_stream,
            "wsgi.errors": io.StringIO(), "CONTENT_TYPE": content_type,
            "CONTENT_LENGTH": str(len(body) if content_length is None else content_length),
        }
        for key, value in request_headers.items():
            environ[f"HTTP_{key.upper().replace('-', '_')}"] = value
        setup_testing_defaults(environ)
        result = Response(0, {}, b"")

        def respond(status, response_headers, exc_info=None):
            result.status = int(status.split()[0])
            result.headers = {key.lower(): value for key, value in response_headers}

        return result, self.app(environ, respond)

    def request(self, *args, **kwargs):
        response, stream = self.open(*args, **kwargs)
        try:
            response.body = b"".join(stream)
        finally:
            if hasattr(stream, "close"):
                stream.close()
        return response

    def token_from_html(self, path="/"):
        response = self.request(path)
        assert response.status == 200
        parser = _TokenParser()
        parser.feed(response.body.decode())
        assert parser.token, f"{path} must provide a token in the HTML head"
        return parser.token

    def upload(self, name, content):
        boundary = "careerflow-test-boundary"
        prefix = (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        return self.request(
            "/api/resume/upload", "POST", body=prefix + content + f"\r\n--{boundary}--\r\n".encode(),
            content_type=f"multipart/form-data; boundary={boundary}",
        )


class FakeBrowserAdapter:
    def __init__(self):
        self.targets = {}
        self.closed = []
        self.sent = []

    def new_tab(self, url, *, background=True):
        target = f"tab-{len(self.targets) + len(self.closed) + 1}"
        self.targets[target] = url
        return target

    def list_tabs(self):
        return [{"targetId": target, "url": url} for target, url in self.targets.items()]

    def evaluate(self, target, script):
        assert script == "location.pathname"
        return urlsplit(self.targets[target]).path

    def close_tab(self, target):
        self.closed.append(target)
        del self.targets[target]
        return True

    def send(self, target, text, config=None):
        assert target in self.targets
        self.sent.append((target, text))
        return True


class FakeLLMClient:
    def __init__(self):
        self.requests = []

    def get(self, endpoint, *, headers, **kwargs):
        return self.respond(httpx.Request("GET", endpoint, headers=headers))

    def respond(self, request):
        self.requests.append(request)
        return httpx.Response(200, json={"data": [{"id": "fixture-model"}]}, request=request)


class Clock:
    """Freeze Python time and SQLite's date functions on the same UTC+8 calendar."""

    def __init__(self, monkeypatch):
        self.monkeypatch = monkeypatch
        self.current = datetime(2026, 12, 5, 0, 5, tzinfo=SHANGHAI)

    def freeze(self, *modules):
        clock = self

        class FrozenDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                if tz is None:
                    return clock.current.replace(tzinfo=None)
                return clock.current.astimezone(tz)

            @classmethod
            def utcnow(cls):
                return cls.now(timezone.utc).replace(tzinfo=None)

        for module in modules:
            if hasattr(module, "datetime"):
                self.monkeypatch.setattr(module, "datetime", FrozenDateTime)
            application_clock = getattr(module, "Clock", None)
            if application_clock is not None:
                self.monkeypatch.setattr(
                    application_clock,
                    "utcnow",
                    staticmethod(lambda: clock.current.astimezone(timezone.utc)),
                )
                self.monkeypatch.setattr(
                    application_clock,
                    "localnow",
                    classmethod(lambda cls: clock.current),
                )

    def freeze_sqlite(self, request):
        original_connect = sqlite3.connect
        evaluator = original_connect(":memory:")
        old_tz = os.environ.get("TZ")
        os.environ["TZ"] = "Asia/Shanghai"
        # Windows cannot change the time zone of one program; its checks run in China Standard Time.
        apply_time_zone = getattr(time, "tzset", lambda: None)
        apply_time_zone()

        def restore():
            evaluator.close()
            if old_tz is None:
                os.environ.pop("TZ", None)
            else:
                os.environ["TZ"] = old_tz
            apply_time_zone()

        request.addfinalizer(restore)

        def connect(*args, **kwargs):
            connection = original_connect(*args, **kwargs)
            for function in ("date", "datetime", "strftime"):
                def compute(*values, function=function):
                    utc = self.current.astimezone(timezone.utc).isoformat()
                    values = tuple(utc if value == "now" else value for value in values)
                    args_sql = ", ".join("?" for _ in values)
                    return evaluator.execute(f"SELECT {function}({args_sql})", values).fetchone()[0]

                connection.create_function(function, -1, compute)
            return connection

        self.monkeypatch.setattr(sqlite3, "connect", connect)


def job(job_id, **fields):
    return {
        "id": job_id, "title": "工程师", "company": "示例公司", "salary": "15-25K", "city": "上海",
        "jd": "测试岗位描述", "url": f"https://jobs.example/{job_id}", **fields,
    }
