import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest

# A folder of its own for temporary files, the browser lock among them: a workbench that is
# running a task on this computer, or a second test process, must not make tests fail.
_temporary = tempfile.mkdtemp(prefix="careerflow-tests-")
atexit.register(shutil.rmtree, _temporary, ignore_errors=True)
os.environ.update(TMPDIR=_temporary, TEMP=_temporary, TMP=_temporary)
tempfile.tempdir = _temporary

# Tests must never open a window on the developer's screen. These stand-ins are found before the
# system's own commands; calling one makes the whole run fail.
_opened = Path(_temporary, "opened-a-window")
for _command in ("open", "xdg-open"):
    _stand_in = Path(_temporary, "bin", _command)
    _stand_in.parent.mkdir(exist_ok=True)
    _stand_in.write_text(f'#!/bin/sh\necho "{_command} $*" >> "{_opened}"\n', encoding="utf-8")
    _stand_in.chmod(0o755)
os.environ["PATH"] = os.pathsep.join([str(_stand_in.parent), os.environ.get("PATH", "")])

# Someone who develops CareerFlow also uses it, so this folder holds their jobs, settings and keys.
# Without explicit paths CareerFlow works in the current folder: tests get an empty one, set before
# anything of CareerFlow is imported, and anything that still reaches for the real data fails.
_repository = Path(__file__).resolve().parents[1]
_personal = tuple(str(_repository / name) for name in ("data", "config.yaml", ".config.credentials.yaml"))
_touched = {}
_workspace = Path(_temporary, "workspace")
_workspace.mkdir()
os.chdir(_workspace)


def _keep_personal_data_out(event, args):
    if event in {"sqlite3.connect", "open"} and isinstance(args[0], (str, os.PathLike)):
        path = os.path.abspath(os.fspath(args[0]))
        if path.startswith(_personal) and "PYTEST_CURRENT_TEST" in os.environ:
            _touched.setdefault(os.environ["PYTEST_CURRENT_TEST"], path)
            raise PermissionError(f"A test must not use the developer's own {path}")


sys.addaudithook(_keep_personal_data_out)

from careerflow.web import server  # noqa: E402
from careerflow.web.tasks import WorkbenchTaskRunner  # noqa: E402
from contract_support import CSRF_TOKEN, Clock, FakeBrowserAdapter, FakeLLMClient, WsgiClient  # noqa: E402


@pytest.hookimpl(trylast=True)
def pytest_sessionfinish(session):
    if _opened.exists():
        print(f"\nA test tried to open a window: {_opened.read_text(encoding='utf-8')}")
        session.exitstatus = pytest.ExitCode.TESTS_FAILED
    if _touched:
        print("\nTests used the developer's own data:", *(f"{name}: {path}" for name, path in _touched.items()), sep="\n  ")
        session.exitstatus = pytest.ExitCode.TESTS_FAILED


def pytest_configure(config):
    config.addinivalue_line("markers", "contract_pending: requires the CareerFlow integration fixes")
    config.addinivalue_line("markers", "baseline_upstream: known failure on the Phase 0 checkout")


UPSTREAM_FAILURES = {
    "tests/test_regression_small_fixes.py::SidebarTests::test_sidebar_star_link_places_github_icon_left_and_centers_star_label",
}


def pytest_collection_modifyitems(items):
    for item in items:
        if item.nodeid in UPSTREAM_FAILURES:
            item.add_marker(pytest.mark.baseline_upstream)


@pytest.fixture(autouse=True)
def any_hour_is_a_sending_hour(request, monkeypatch):
    """The suite runs at any time of day. Tests of the sending hours ask for ``real_sending_rules``."""
    if "real_sending_rules" not in request.fixturenames:
        monkeypatch.setattr("careerflow.web.workbench.sending_block", lambda _config, _lock=None: None)


@pytest.fixture
def real_sending_rules():
    """Keep the hours, rest days and cooldowns that hold back messages."""


@pytest.fixture(autouse=True)
def legacy_wsgi_credentials(request, monkeypatch):
    # The pre-contract WSGI fixtures build request dictionaries themselves.
    legacy_modules = {
        "test_platform_delivery_guard.py", "test_resume_content_reveal.py", "test_score_trace.py",
        "test_scoring_lifecycle_routes.py", "test_task_start_and_scoring_limits.py", "test_web_api_routes.py",
    }
    if request.path.name not in legacy_modules:
        return
    monkeypatch.setenv("CAREERFLOW_CSRF_TOKEN", CSRF_TOKEN)
    get_token = getattr(server, "get_csrf_token", lambda: CSRF_TOKEN)
    wsgi = server.app.wsgi

    def request_with_credentials(environ, start_response):
        environ.setdefault("HTTP_HOST", f"{environ['SERVER_NAME']}:{environ['SERVER_PORT']}")
        if environ.get("REQUEST_METHOD") in {"POST", "PUT", "PATCH", "DELETE"}:
            environ.setdefault("HTTP_X_CAREERFLOW_TOKEN", get_token())
        return wsgi(environ, start_response)

    monkeypatch.setattr(server.app, "wsgi", request_with_credentials)


@pytest.fixture
def web(monkeypatch, tmp_path):
    monkeypatch.delenv("CAREERFLOW_DISABLE_CSRF", raising=False)
    monkeypatch.delenv("CAREERFLOW_DEV_ORIGINS", raising=False)
    monkeypatch.setenv("CAREERFLOW_CSRF_TOKEN", CSRF_TOKEN)
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<html><head></head><body>fixture</body></html>", encoding="utf-8")
    config_path = tmp_path / "config.yaml"
    data_dir = tmp_path / "data"
    factory = getattr(server, "create_app", None)
    if factory:
        app = factory(db_path=data_dir / "careerflow.db", config_path=config_path, data_dir=data_dir, frontend_dir=frontend)
        service = app.service
    else:
        for name in ("BASE_DIR", "DATA_DIR", "RESUME_DIR", "CONFIG_PATH"):
            monkeypatch.setattr(server, name, getattr(server, name))
        server.set_base_dir(tmp_path)
        monkeypatch.setattr(server, "task_runner", WorkbenchTaskRunner())
        monkeypatch.setattr(server, "FRONTEND_DIR", frontend)
        app = server.app
        service = server
    return WsgiClient(app, CSRF_TOKEN, service, tmp_path)


@pytest.fixture
def fake_browser():
    return FakeBrowserAdapter()


@pytest.fixture
def fake_llm():
    return FakeLLMClient()


@pytest.fixture
def clock(monkeypatch):
    return Clock(monkeypatch)
