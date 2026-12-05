import pytest

from careerflow.web import server
from careerflow.web.tasks import WorkbenchTaskRunner
from contract_support import CSRF_TOKEN, Clock, FakeBrowserAdapter, FakeLLMClient, WsgiClient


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
