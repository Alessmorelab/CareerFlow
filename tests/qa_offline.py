"""Per-test WSGI app, no web listener and no external dependencies."""

import io
import json
import os
import socket
from unittest.mock import Mock
from wsgiref.util import setup_testing_defaults

import pytest

from careerflow.web.server import create_app


@pytest.fixture(name="offline_app")
def offline_app_fixture(tmp_path, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("Unexpected DNS or network access")

    for key in list(os.environ):
        if key.upper().endswith(("_PROXY", "_API_KEY", "_AUTH_TOKEN", "_BASE_URL")):
            monkeypatch.delenv(key)
    for name in ("getaddrinfo", "create_connection"):
        monkeypatch.setattr(socket, name, forbidden)
    for name in ("connect", "connect_ex"):
        monkeypatch.setattr(socket.socket, name, forbidden)

    data = tmp_path / "data"
    app = create_app(db_path=data / "careerflow.db", config_path=tmp_path / "config.yaml", data_dir=data)
    app.service.initialize()
    monkeypatch.setattr(app.service.task_runner, "start", Mock(return_value={"id": "offline"}))

    def post(path, payload):
        raw = json.dumps(payload).encode()
        env = {
            "REQUEST_METHOD": "POST",
            "PATH_INFO": path,
            "CONTENT_TYPE": "application/json",
            "CONTENT_LENGTH": str(len(raw)),
            "HTTP_HOST": "127.0.0.1:8686",
            "HTTP_X_CAREERFLOW_TOKEN": app.service.csrf_token,
            "wsgi.input": io.BytesIO(raw),
        }
        setup_testing_defaults(env)
        statuses = []
        body = b"".join(app(env, lambda status, headers, exc_info=None: statuses.append(status)))
        return int(statuses[0].split()[0]), json.loads(body)

    return app.service, post
