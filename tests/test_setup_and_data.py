"""Installing, starting, first-run guidance, backups and diagnostics."""

import logging
import os
import re
import signal
import socket
import sqlite3
import subprocess
import sys
import time
import zipfile
from contextlib import closing
from io import BytesIO
from pathlib import Path
from unittest.mock import patch

import pytest
import yaml
from click.testing import CliRunner

from careerflow import main
from careerflow.backup import BackupError, restore_backup
from careerflow.browser import chrome
from careerflow.browser.diagnostics import BOSS_PAGE_STATE_SCRIPT, inspect_boss_page
from careerflow.config import ConfigError, load_config
from careerflow.db import SCHEMA_VERSION, get_db, insert_job
from careerflow.executor import monitor
from careerflow.logs import configure_logging, log_path, recent_problems
from careerflow.reasons import REASON_LABELS, reason_label
from careerflow.web import server
from careerflow.web.tasks import WorkbenchTaskRunner

ROOT = Path(__file__).resolve().parents[1]
SECRET = "sk-test-secret-value-1234567890"
CONFIG = {
    "ai": {"service": "deepseek", "provider": "openai_compatible", "base_url": "https://api.deepseek.com",
           "model": "deepseek-chat", "api_key": SECRET},
    "platforms": {"boss": {"enabled": True, "search": {"keywords": ["Python"], "cities": ["北京"]}}},
    "browser": {"chrome_ports": [1], "proxy_port": 1},
}


@pytest.fixture(autouse=True)
def no_leftover_log_handlers():
    yield
    logger = logging.getLogger("careerflow")
    for handler in list(logger.handlers):
        logger.removeHandler(handler)
        handler.close()
    logger.propagate = True


def _add_job(db_path):
    with closing(get_db(db_path)) as db:
        insert_job(db, {"id": "job-1", "title": "后端实习", "company": "星辰科技", "url": "https://www.zhipin.com/job_detail/1.html"})
        db.commit()


def _steps(web):
    return {step["id"]: step for step in web.request("/api/setup").json()["steps"]}


# --- first-run checklist -------------------------------------------------------------------------------------------

def test_checklist_starts_empty_and_follows_what_the_user_has_done(web):
    config = {**CONFIG, "ai": {}, "platforms": {"boss": {"enabled": True, "search": {"keywords": [], "cities": []}}},
              "search": {"keywords": [], "cities": []}}
    assert web.request("/api/config", "POST", payload=config).status == 200
    with patch.dict(os.environ, {}, clear=False), \
            patch("careerflow.web.setup.get_ai_api_key", return_value=None), \
            patch("careerflow.web.setup.check_node_available", return_value={"available": True}):
        body = web.request("/api/setup").json()
    assert not body["ready"]
    steps = {step["id"]: step for step in body["steps"]}
    assert [step["done"] for step in body["steps"]] == [False] * 5
    assert steps["search"]["tab"] == "platforms" and "BOSS 直聘" in steps["search"]["detail"]
    assert steps["login"]["detail"].startswith("还没有打开BOSS 直聘")

    assert web.request("/api/config", "POST", payload=CONFIG).status == 200
    assert web.upload("resume.md", "# 张三\n\n后端开发".encode()).status == 200
    with patch("careerflow.web.setup.check_node_available", return_value={"available": True}), \
            patch("careerflow.web.setup.debug_endpoint", return_value="http://127.0.0.1:1"), \
            patch("careerflow.web.setup.is_connected", return_value=True), \
            patch("careerflow.web.setup.open_platforms", return_value={"boss"}):
        body = web.request("/api/setup").json()
    assert body["ready"], body


def test_checklist_never_contacts_the_ai_service_or_starts_a_browser(web):
    web.request("/api/config", "POST", payload=CONFIG)
    with patch("careerflow.web.preflight.check_ai_connection", side_effect=AssertionError), \
            patch("careerflow.browser.chrome.launch", side_effect=AssertionError):
        assert not _steps(web)["browser"]["done"]


def test_missing_node_is_explained_instead_of_offering_a_button_that_fails(web):
    with patch("careerflow.web.setup.check_node_available", return_value={"available": False}):
        step = _steps(web)["browser"]
    assert step["action"] == "none" and "nodejs.org" in step["detail"]


def test_open_browser_reports_chrome_problems(web):
    # Without this the developer's own Chrome answers when it happens to be open.
    with patch("careerflow.browser.chrome.debug_endpoint", return_value=None), \
            patch("careerflow.browser.chrome.find_chrome", return_value=None):
        response = web.request("/api/browser/open", "POST")
    assert response.status == 409 and "没有找到 Google Chrome" in response.json()["error"]


def test_chrome_opens_with_its_own_profile_and_only_missing_platform_pages(tmp_path):
    config = {"browser": {"chrome_ports": [9555]}}
    binary = tmp_path / "chrome"
    binary.touch()
    with patch.dict(os.environ, {"CAREERFLOW_CHROME": str(binary)}), \
            patch.object(chrome, "debug_endpoint", side_effect=[None, "http://127.0.0.1:9555"]), \
            patch.object(chrome.subprocess, "Popen") as launch:
        assert chrome.open_for_platforms(config, ["boss", "shixiseng"]) == ["boss", "shixiseng"]
    command = launch.call_args.args[0]
    assert "--remote-debugging-port=9555" in command
    assert f"--user-data-dir={chrome.profile_dir()}" in command
    assert command[-2:] == [chrome.PLATFORM_PAGES["boss"], chrome.PLATFORM_PAGES["shixiseng"]]

    tabs = [{"type": "page", "url": "https://www.zhipin.com/web/geek/job"}, {"type": "page", "url": "https://evilzhipin.com/"}]
    with patch.object(chrome, "_get_json", return_value=tabs):
        assert chrome.open_platforms("http://127.0.0.1:9555") == {"boss"}


def test_boss_sign_in_state_is_read_from_the_page_and_failures_are_unknown():
    assert "header-username" in BOSS_PAGE_STATE_SCRIPT
    with patch("careerflow.browser.diagnostics.evaluate", return_value='{"status": "login_required"}'):
        assert inspect_boss_page({"targetId": "1"}) == {"status": "login_required"}
    with patch("careerflow.browser.diagnostics.evaluate", side_effect=RuntimeError):
        assert inspect_boss_page({"targetId": "1"}) == {"status": "unknown"}
    assert inspect_boss_page(None) == {"status": "unknown"}


# --- settings ------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("text, expected", [
    ("throttle: [1, 2", "第"), ("- a\n- b\n", "格式"), ("throttle:\n  daily_limit: 很多\n", "daily_limit"),
])
def test_broken_settings_file_gives_one_readable_line(tmp_path, text, expected):
    path = tmp_path / "config.yaml"
    path.write_text(text, encoding="utf-8")
    with pytest.raises(ConfigError):
        load_config(path)
    result = CliRunner().invoke(main.cli, ["--config", str(path), "status"])
    assert result.exit_code == 1 and str(path) in result.output
    assert expected in result.output and "Traceback" not in result.output


def test_quoted_numbers_in_the_settings_file_are_accepted(tmp_path):
    path = tmp_path / "config.yaml"
    path.write_text("throttle:\n  daily_limit: '12'\nprofile:\n  salary_min:\n", encoding="utf-8")
    config = load_config(path)
    assert config["throttle"]["daily_limit"] == 12
    assert isinstance(config["profile"]["salary_min"], (int, float))


# --- starting and stopping -----------------------------------------------------------------------------------------

def test_data_folder_does_not_depend_on_where_the_command_is_typed(tmp_path, monkeypatch):
    source, elsewhere, home = tmp_path / "source", tmp_path / "elsewhere", tmp_path / "home"
    for folder in (source, elsewhere, home):
        folder.mkdir()
    monkeypatch.setattr(main, "_project_root", lambda: source)
    monkeypatch.setattr(Path, "home", lambda: home)
    monkeypatch.delenv("CAREERFLOW_HOME", raising=False)
    monkeypatch.chdir(elsewhere)
    assert main._runtime_base_dir() == home / ".careerflow"  # installed from a wheel
    (source / "pyproject.toml").touch()
    assert main._runtime_base_dir() == source
    (elsewhere / "config.yaml").touch()
    assert main._runtime_base_dir() == elsewhere  # data made there by an earlier version
    (source / "config.yaml").touch()
    assert main._runtime_base_dir() == source
    monkeypatch.setenv("CAREERFLOW_HOME", str(tmp_path / "chosen"))
    assert main._runtime_base_dir() == (tmp_path / "chosen").resolve()


def test_start_runs_in_the_background_and_stop_ends_it(tmp_path):
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = str(probe.getsockname()[1])
    config = tmp_path / "config.yaml"
    config.write_text(yaml.safe_dump(CONFIG, allow_unicode=True), encoding="utf-8")
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "index.html").write_text("<html><head></head><body></body></html>", encoding="utf-8")
    base = [sys.executable, "-m", "careerflow.main", "--config", str(config)]
    env = {**os.environ, "PYTHONPATH": os.pathsep.join([str(ROOT / "src"), os.environ.get("PYTHONPATH", "")]),
           "CAREERFLOW_FRONTEND": str(frontend), "PYTHONUTF8": "1"}

    def run(*args):
        return subprocess.run([*base, *args], env=env, capture_output=True, text=True, encoding="utf-8", timeout=90)

    with patch.object(main.click, "launch") as window, patch.object(chrome, "launch") as dedicated:
        started = CliRunner(env=env).invoke(main.cli, ["--config", str(config), "start", "--no-open", "--port", port])
    window.assert_not_called()
    dedicated.assert_not_called()
    try:
        assert started.exit_code == 0, started.output
        assert server.workbench_status(int(port))
        again = run("web", "--no-open", "--port", port)
        assert again.returncode == 0 and "已经在运行" in again.stdout
        refused = run("restore", str(config), "--yes", "--port", port)
        assert refused.returncode == 1 and "careerflow stop" in refused.stderr
    finally:
        stopped = run("stop", "--port", port)
    assert stopped.returncode == 0 and "已停止" in stopped.stdout, stopped.stderr
    assert server.workbench_status(int(port)) is None
    assert "started on port" in log_path(tmp_path / "data").read_text(encoding="utf-8")
    assert "没有在运行" in run("stop", "--port", port).stdout


def test_starting_does_not_wait_for_the_name_of_this_computer(web):
    """On a Mac without a configured host name that lookup takes half a minute."""
    with patch.object(socket, "getfqdn", side_effect=AssertionError("looked up the network name")):
        httpd = server.make_server(
            "127.0.0.1", 0, web.app, server_class=server.ThreadingWSGIServer, handler_class=server.LocalRequestHandler,
        )
    httpd.server_close()
    assert httpd.base_environ["SERVER_NAME"] == "127.0.0.1"


def test_a_start_that_hangs_says_where(tmp_path):
    output = subprocess.run(
        [sys.executable, "-c", "import time\nfrom careerflow.web import server\n"
         "def stuck_here(): time.sleep(1)\nwith server._explained_when_slow(0.2): stuck_here()\nprint('done')"],
        env={**os.environ, "PYTHONPATH": os.pathsep.join([str(ROOT / "src"), os.environ.get("PYTHONPATH", "")])},
        cwd=tmp_path, capture_output=True, text=True, encoding="utf-8", timeout=60,
    )
    assert "stuck_here" in output.stderr and output.stdout.strip() == "done"


@pytest.mark.skipif(os.name == "nt", reason="Windows ends a program without telling it")
def test_being_terminated_ends_like_ctrl_c(web):
    web.frontend_dir.mkdir(exist_ok=True)
    (web.frontend_dir / "index.html").touch()

    def terminated(_httpd):
        os.kill(os.getpid(), signal.SIGTERM)
        time.sleep(5)
        raise AssertionError("still running")

    before = signal.getsignal(signal.SIGTERM)
    with patch.object(server.ThreadingWSGIServer, "serve_forever", terminated):
        server.run_server(port=0, open_browser=False, application=web.app)
    assert signal.getsignal(signal.SIGTERM) is before
    assert "Workbench stopped" in log_path(web.data_dir).read_text(encoding="utf-8")


def test_port_used_by_another_program_is_explained(web):
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        web.frontend_dir.mkdir(exist_ok=True)
        (web.frontend_dir / "index.html").touch()
        port = other.getsockname()[1]
        with pytest.raises(SystemExit, match="正被其他程序占用"):
            server.run_server(port=port, open_browser=False, application=web.app)


def test_shutdown_waits_for_the_running_task(web):
    called = []
    web.service.shutdown = lambda: called.append(True)
    with patch.object(web.runner, "status", return_value={"active": {"label": "单独采集"}}):
        refused = web.request("/api/shutdown", "POST")
    assert refused.status == 409 and "单独采集" in refused.json()["error"] and not called
    assert web.request("/api/shutdown", "POST", authenticated=False).status == 403


def test_monitoring_task_may_wait_for_the_page_it_opened():
    """The browser belongs to the task's thread; waiting in a helper thread was refused as "in use"."""
    waited = []

    def watch(_task, config):
        with patch("careerflow.browser.ensure_runtime", return_value=True), \
                patch("careerflow.browser._client") as client:
            client.return_value.info.return_value = {"ready": "complete", "url": "https://www.zhipin.com/web/geek/chat"}
            waited.append(monitor._wait_for_page_or_stop("tab", config))

    runner = WorkbenchTaskRunner({"monitor": watch})
    task_id = runner.start("monitor", {"throttle": {"send_windows": []}})["id"]
    runner._threads[task_id].join(10) if task_id in runner._threads else None
    assert runner.status()["last_task"]["error"] in (None, "")
    assert waited == [True]


# --- backups -------------------------------------------------------------------------------------------------------

def test_backup_holds_everything_except_keys_and_comes_back_on_another_computer(web, tmp_path):
    web.request("/api/config", "POST", payload=CONFIG)
    assert web.upload("resume.md", "# 张三\n\n后端开发".encode()).status == 200
    _add_job(web.db_path)
    response = web.request("/api/backup")
    assert response.status == 200 and response.headers["content-disposition"].endswith(".zip")
    with zipfile.ZipFile(BytesIO(response.body)) as archive:
        assert SECRET.encode() not in b"".join(archive.read(name) for name in archive.namelist())
        assert any(name.startswith("resumes/") for name in archive.namelist())

    other = tmp_path / "other computer"
    data = other / "data"
    archive_path = tmp_path / "backup.zip"
    archive_path.write_bytes(response.body)
    _add_job(data / "careerflow.db")
    kept = restore_backup(archive_path, db_path=data / "careerflow.db", config_path=other / "config.yaml", data_dir=data)
    assert (kept / "careerflow.db").is_file()
    with closing(get_db(data / "careerflow.db")) as db:
        assert db.execute("SELECT company FROM jobs WHERE id='job-1'").fetchone()[0] == "星辰科技"
    restored = load_config(other / "config.yaml")
    assert Path(restored["profile"]["resume_path"]).parent == (data / "resumes").resolve()
    assert Path(restored["profile"]["resume_path"]).is_file()
    assert restored["platforms"]["boss"]["search"]["keywords"] == ["Python"]


@pytest.mark.parametrize("members", [
    {"../outside.txt": b"x"}, {"resumes/../../x": b"x"}, {"notes.txt": b"x"}, {"careerflow.db": b"not a database"}, None,
])
def test_unusable_backup_changes_nothing(tmp_path, members):
    data = tmp_path / "data"
    _add_job(data / "careerflow.db")
    path = tmp_path / "backup.zip"
    if members is None:
        path.write_bytes(b"not a zip")
    else:
        with zipfile.ZipFile(path, "w") as archive:
            for name, content in members.items():
                archive.writestr(name, content)
    with pytest.raises(BackupError):
        restore_backup(path, db_path=data / "careerflow.db", config_path=tmp_path / "config.yaml", data_dir=data)
    with closing(get_db(data / "careerflow.db")) as db:
        assert db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 1
    assert not (data / "backups").exists() and not (tmp_path / "outside.txt").exists()


def test_backup_and_restore_commands(tmp_path):
    config = tmp_path / "config.yaml"
    config.write_text(yaml.safe_dump(CONFIG, allow_unicode=True), encoding="utf-8")
    run = CliRunner().invoke
    assert "还没有数据" in run(main.cli, ["--config", str(config), "backup"]).output
    _add_job(tmp_path / "data/careerflow.db")
    target = tmp_path / "mine.zip"
    assert run(main.cli, ["--config", str(config), "backup", str(target)]).exit_code == 0
    assert run(main.cli, ["--config", str(config), "backup", str(target)]).exit_code == 1  # never overwrites
    config.write_text("broken: [", encoding="utf-8")
    with patch.object(server, "workbench_status", return_value=None):
        result = run(main.cli, ["--config", str(config), "restore", str(target), "--yes"])
    assert result.exit_code == 0, result.output
    assert load_config(config)["platforms"]["boss"]["search"]["keywords"] == ["Python"]


def test_database_is_copied_once_before_an_upgrade(tmp_path):
    path = tmp_path / "careerflow.db"
    get_db(path).close()
    assert not (tmp_path / "backups").exists()  # nothing to lose yet
    _add_job(path)
    with closing(sqlite3.connect(path)) as db:
        db.execute("PRAGMA user_version=1")
    get_db(path).close()
    copy = tmp_path / "backups/before-upgrade-v1-careerflow.db"
    with closing(sqlite3.connect(copy)) as db:
        assert db.execute("SELECT COUNT(*) FROM jobs").fetchone()[0] == 1
        assert db.execute("PRAGMA user_version").fetchone()[0] == 1 < SCHEMA_VERSION


# --- logs and diagnostics ------------------------------------------------------------------------------------------

def test_unexpected_error_is_logged_under_the_number_the_user_sees(web):
    configure_logging(web.data_dir)
    with patch.object(web.runner, "status", side_effect=RuntimeError(f"boom api_key={SECRET}")):
        response = web.request("/api/workbench")
    assert response.status == 500
    number = re.search(r"[0-9a-f]{8}", response.json()["error"])[0]
    text = log_path(web.data_dir).read_text(encoding="utf-8")
    assert number in text and "Traceback" in text and "RuntimeError" in text
    assert SECRET not in text and str(ROOT) not in text


def test_diagnostics_report_contains_the_error_but_nothing_personal(web):
    web.request("/api/config", "POST", payload=CONFIG)
    web.upload("resume.md", "# 张三\n\n后端开发".encode())
    _add_job(web.db_path)
    configure_logging(web.data_dir)
    logging.getLogger("careerflow.test").info("普通消息")
    logging.getLogger("careerflow.test").error("页面打不开")
    text = web.request("/api/diagnostics/report").body.decode()
    assert "页面打不开" in text and "Python：" in text and "BOSS" not in text.split("AI 服务")[1]
    for private in ("张三", "星辰科技", "后端实习", SECRET, "普通消息", str(web.data_dir)):
        assert private not in text


def test_logging_to_the_same_folder_twice_writes_each_line_once(tmp_path):
    link = tmp_path / "link"
    (tmp_path / "real").mkdir()
    link.symlink_to(tmp_path / "real")
    configure_logging(link)
    configure_logging(link)
    logging.getLogger("careerflow.test").warning("一次")
    assert len(recent_problems(link)) == 1


# --- wording -------------------------------------------------------------------------------------------------------

def test_reason_labels_are_the_same_in_the_frontend():
    text = (ROOT / "src/careerflow/web/frontend/src/lib/reasons.ts").read_text(encoding="utf-8")
    assert dict(re.findall(r"^  (\w+): '([^']+)',$", text, re.M)) == REASON_LABELS
    assert reason_label("something_new") == "遇到了没有预料到的情况"


def test_every_code_that_ends_a_task_has_a_label():
    found = set()
    for path in (ROOT / "src/careerflow").rglob("*.py"):
        text = path.read_text(encoding="utf-8")
        found.update(re.findall(r"""\[["'](?:stop_reason|reason_code)["']\]\s*=\s*["'](\w+)["']""", text))
        found.update(re.findall(r"""\b(?:stop_reason|reason_code)\s*=\s*["'](\w+)["']""", text))
        found.update(re.findall(r"""["'](?:stop_reason|reason_code)["']\s*:\s*["'](\w+)["']""", text))
    assert found
    assert found - set(REASON_LABELS) == set()


def test_user_facing_text_names_settings_tabs_that_exist():
    page = (ROOT / "src/careerflow/web/frontend/src/pages/SettingsPage.tsx").read_text(encoding="utf-8")
    tabs = set(re.findall(r"key: '\w+', label: '([^']+)'", page))
    assert "简历与档案" in tabs
    for path in [*(ROOT / "src/careerflow").rglob("*.py"), *(ROOT / "src/careerflow/web/frontend/src").rglob("*.ts*")]:
        for name in re.findall(r"配置 → ([^”」’'\"，。；)]+)", path.read_text(encoding="utf-8")):
            assert name.startswith(tuple(tabs)), f"{path.name}: {name}"


def test_every_setting_shown_is_used():
    page = (ROOT / "src/careerflow/web/frontend/src/pages/SettingsPage.tsx").read_text(encoding="utf-8")
    code = "\n".join(
        path.read_text(encoding="utf-8") for path in (ROOT / "src/careerflow").rglob("*.py")
        if path != ROOT / "src/careerflow/config.py"
    )
    for name in set(re.findall(r"updateConfig\('([\w.]+)'", page)):
        assert re.search(rf"""["']{name.rsplit('.', 1)[-1]}["']""", code), f"{name} has no effect"
