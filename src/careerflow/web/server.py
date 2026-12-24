"""CareerFlow Bottle application factory and loopback server entry point."""

import faulthandler
import logging
import os
import secrets
import signal
import sys
import time
from contextlib import closing, contextmanager
from pathlib import Path
from socketserver import TCPServer, ThreadingMixIn
from threading import BoundedSemaphore, Lock, RLock, Thread, current_thread, main_thread
from wsgiref.simple_server import ServerHandler, WSGIRequestHandler, WSGIServer, make_server

from careerflow import __version__
from careerflow.ai.scorer import PendingScoreRequests
from careerflow.collection_run_store import mark_orphaned_collection_runs_stopped
from careerflow.config import load_config
from careerflow.db import get_db, recompute_outsourcing
from careerflow.logs import configure_logging
from careerflow.outsourcing import load_rules, rules_version
from careerflow.scoring_run_store import mark_orphaned_scoring_runs_paused
from careerflow.web.agent import AgentRoutes
from careerflow.web.applications import ApplicationRoutes
from careerflow.web.city_routes import CityRoutes
from careerflow.web.common import CommonServices
from careerflow.web.dashboard import DashboardRoutes
from careerflow.web.greeting_activity import GreetingActivityRegistry
from careerflow.web.history import HistoryRoutes
from careerflow.web.jobs import JobRoutes
from careerflow.web.resume_paths import configured_resume_file
from careerflow.web.resume_routes import ResumeRoutes
from careerflow.web.resume_tuning import ResumeTuningRoutes
from careerflow.web.routing import bind_routes
from careerflow.web.security import LocalAPI, protect_requests
from careerflow.web.settings import SettingsRoutes
from careerflow.web.setup import SetupRoutes
from careerflow.web.static_routes import StaticRoutes
from careerflow.web.tasks import WorkbenchTaskRunner
from careerflow.web.workbench import WorkbenchRoutes
from careerflow.web.workflow import WorkflowService

logger = logging.getLogger(__name__)
FRONTEND_DIR = Path(os.environ.get("CAREERFLOW_FRONTEND") or Path(__file__).parent / "frontend" / "dist")
ROUTE_GROUPS = (
    DashboardRoutes, JobRoutes, HistoryRoutes, WorkbenchRoutes, SettingsRoutes,
    ApplicationRoutes, AgentRoutes, CityRoutes, ResumeRoutes, ResumeTuningRoutes,
    SetupRoutes, StaticRoutes,
)


class ThreadingWSGIServer(ThreadingMixIn, WSGIServer):
    """Handle simultaneous API, asset and event stream requests."""

    daemon_threads = True
    # Windows would let a second workbench take over a port that is already in use.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        # The standard version also asks for this computer's network name. Nothing here needs it,
        # and on a Mac without a configured host name the answer can take half a minute.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]
        self.setup_environ()


@contextmanager
def _explained_when_slow(seconds=15):
    """Write where the program is to its output when a step takes longer than this."""
    try:
        faulthandler.dump_traceback_later(seconds, file=sys.stderr)
    except (AttributeError, OSError, RuntimeError, ValueError):
        pass  # no usable output, for example without a console
    try:
        yield
    finally:
        faulthandler.cancel_dump_traceback_later()


@contextmanager
def _terminate_like_ctrl_c():
    """When the system stops the program, end normally, so that its helper process ends too."""
    def interrupt(_signum, _frame):
        raise KeyboardInterrupt

    if current_thread() is not main_thread():
        yield
        return
    previous = signal.signal(signal.SIGTERM, interrupt)
    try:
        yield
    finally:
        signal.signal(signal.SIGTERM, previous)


class EventStreamHandler(ServerHandler):
    def cleanup_headers(self):
        super().cleanup_headers()
        if self.headers.get("Content-Type", "").startswith("text/event-stream"):
            # Connection is an HTTP transport header and cannot be set by a WSGI app.
            self.headers["Connection"] = "keep-alive"


class LocalRequestHandler(WSGIRequestHandler):
    def address_string(self):
        return self.client_address[0]

    def log_message(self, format, *args):
        """The pages poll all day; the log keeps problems, not every request."""

    def handle(self):
        self.raw_requestline = self.rfile.readline(65537)
        if len(self.raw_requestline) > 65536:
            self.requestline = self.request_version = self.command = ""
            self.send_error(414)
            return
        if self.parse_request():
            handler = EventStreamHandler(
                self.rfile, self.wfile, self.get_stderr(), self.get_environ(), multithread=True,
            )
            handler.request_handler = self
            handler.run(self.server.get_app())


class CareerFlowService(
    CommonServices, WorkflowService, DashboardRoutes, JobRoutes, HistoryRoutes,
    WorkbenchRoutes, SettingsRoutes, ApplicationRoutes, AgentRoutes, CityRoutes, ResumeRoutes, ResumeTuningRoutes,
    SetupRoutes, StaticRoutes,
):
    def __init__(self, *, db_path, config_path, data_dir, frontend_dir=FRONTEND_DIR):
        self.db_path = Path(db_path).resolve()
        self.config_path = Path(config_path).resolve()
        self.base_dir = self.config_path.parent
        self.data_dir = Path(data_dir).resolve()
        self.resume_dir = self.data_dir / "resumes"
        self.frontend_dir = Path(frontend_dir).resolve()
        self.schema_path = Path(__file__).with_name("config_schema.json")
        self.csrf_token = os.environ.get("CAREERFLOW_CSRF_TOKEN") or secrets.token_hex(32)
        self.job_mutation_lock = Lock()
        self.config_lock = RLock()
        self.stream_slots = BoundedSemaphore(16)
        self.shutdown = None
        self._storage_lock = Lock()
        self.greeting_activity = GreetingActivityRegistry()
        self.scoring_requests = PendingScoreRequests()
        self._initialized = False
        self._rules_version = None
        self._rules_config = None
        self.task_runner = WorkbenchTaskRunner({
            mode: self._executor(mode)
            for mode in ("full", "collect", "rescore", "score", "greet", "monitor", "deliver")
        })
        self.app = LocalAPI()
        self.app.service = self
        protect_requests(self.app, self.csrf_token)
        bind_routes(self.app, self, ROUTE_GROUPS)

    def _executor(self, mode):
        def execute(task, config):
            runtime = self._runtime_config(config)
            if mode == "score":
                runtime["_score_request_cache"] = self.scoring_requests
            getattr(self, f"_execute_{mode}")(task, runtime)
        return execute

    def load_config(self, path=None):
        with self.config_lock:
            return load_config(path or self.config_path)

    def _runtime_config(self, config):
        runtime = {
            **config, "_db_path": self.db_path, "_data_dir": self.data_dir, "_config_path": self.config_path,
        }
        profile = dict(config.get("profile", {}))
        path = configured_resume_file(runtime)
        profile["resume_path"] = str(path) if path else ""
        runtime["profile"] = profile
        return runtime

    def initialize(self):
        with self._storage_lock:
            if self._initialized:
                return
            with closing(get_db(self.db_path)):
                pass
            mark_orphaned_scoring_runs_paused(self.db_path)
            mark_orphaned_collection_runs_stopped(self.db_path)
            self._initialized = True

    def _get_web_db(self):
        self.initialize()
        db = get_db(self.db_path)
        try:
            with self._storage_lock:
                config = self.load_config()
                section = config.get("outsourcing_rules", {})
                if self._rules_version is None or section != self._rules_config:
                    rules = load_rules(config)
                    version = rules_version(rules)
                    if version != self._rules_version:
                        recompute_outsourcing(db, rules)
                        self._rules_version = version
                    self._rules_config = section
            return db
        except Exception:
            db.close()
            raise


def create_app(*, db_path, config_path, data_dir, frontend_dir=FRONTEND_DIR):
    """Construct an isolated WSGI application with explicit storage roots."""
    return CareerFlowService(
        db_path=db_path, config_path=config_path, data_dir=data_dir, frontend_dir=frontend_dir,
    ).app


def _default_app():
    base_dir = Path.cwd().resolve()
    return create_app(
        db_path=base_dir / "data/careerflow.db",
        config_path=base_dir / "config.yaml", data_dir=base_dir / "data",
    )


app = _default_app()


def get_csrf_token():
    """Return the default WSGI application's token for tests."""
    return app.service.csrf_token


def workbench_status(port: int) -> dict | None:
    """Return the health of a workbench already listening on this port, if it is one."""
    import httpx

    try:
        health = httpx.get(f"http://127.0.0.1:{port}/api/health", timeout=2, trust_env=False).json()
    except (httpx.HTTPError, ValueError):
        return None
    return health if isinstance(health, dict) and health.get("app") == "CareerFlow" else None


def run_server(host="127.0.0.1", port=8686, open_browser=True, *, application=app):
    """Start the loopback web server and resume any saved collection session."""
    if host not in {"127.0.0.1", "localhost"}:
        raise ValueError("CareerFlow Web 仅支持本地回环监听")
    service = application.service
    if not (service.frontend_dir / "index.html").is_file():
        raise SystemExit(
            "前端资源未构建：请在 src/careerflow/web/frontend 下执行 "
            "`npm ci && npm run build`（或安装官方发布的 wheel）后重试。"
        )
    try:
        with _explained_when_slow():
            httpd = make_server(
                host, port, application, server_class=ThreadingWSGIServer, handler_class=LocalRequestHandler,
            )
    except OSError as exc:
        raise SystemExit(
            f"端口 {port} 正被其他程序占用，工作台没有启动。请关闭那个程序，或换一个端口：careerflow web --port {port + 1}"
        ) from exc
    configure_logging(service.data_dir)
    logger.info("Workbench %s started on port %s", __version__, port)
    with _explained_when_slow():
        service.initialize()
    from careerflow.collection_session_store import list_sessions
    for session in list_sessions(service.db_path, active_only=True):
        if service.task_runner.status()["active"]:
            break
        options = session["options"]
        if options.get("continuous_collection", {}).get("enabled") and options.get("platform_order") == ["boss"]:
            service.task_runner.start("collect", {
                **service.load_config(), "_collection_options": options, "_continuous_session_id": session["id"],
            })

    if open_browser:
        import webbrowser

        def launch_browser():
            time.sleep(1)
            webbrowser.open(f"http://{host}:{port}")

        Thread(target=launch_browser, daemon=True).start()

    service.shutdown = httpd.shutdown
    try:
        with _terminate_like_ctrl_c():
            httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
        logger.info("Workbench stopped")
