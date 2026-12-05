"""Isolated WSGI fixture for the existing backend tests."""

from functools import partial
from pathlib import Path

from careerflow.web.server import create_app, run_server

base = Path.cwd()
application = create_app(db_path=base / "data/careerflow.db", config_path=base / "config.yaml", data_dir=base / "data")
server = application.service
server.run_server = partial(run_server, application=application)


def set_base_dir(base_dir):
    root = Path(base_dir).resolve()
    server.base_dir = root
    server.config_path = root / "config.yaml"
    server.data_dir = root / "data"
    server.resume_dir = server.data_dir / "resumes"
    server.db_path = server.data_dir / "careerflow.db"
    server._initialized = False
    server._rules_version = None
    server.initialize()


def request_app(environ, start_response):
    environ.setdefault("HTTP_HOST", f"{environ.get('SERVER_NAME', '127.0.0.1')}:{environ.get('SERVER_PORT', '8686')}")
    environ.setdefault("HTTP_X_CAREERFLOW_TOKEN", server.csrf_token)
    return application(environ, start_response)


server.set_base_dir = set_base_dir
server.request_app = request_app
