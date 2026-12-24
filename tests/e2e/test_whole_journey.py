"""One real run from an empty folder to an answered HR, in a real Chrome, against stand-in services.

Needs Google Chrome, Node.js, openssl and a built frontend. Run it with::

    CAREERFLOW_E2E=1 pytest tests/e2e
"""

import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
from contextlib import closing
from io import BytesIO
from pathlib import Path

import httpx
import pytest
import yaml
from pypdf import PdfReader

sys.path.insert(0, str(Path(__file__).parent))
from fake_services import GREETING, HR_QUESTION, JD, JOBS, SUGGESTED_REPLY, TUNED_LINE, FakeAI, FakeBoss  # noqa: E402

from careerflow.browser.chrome import find_chrome  # noqa: E402
from careerflow.db import add_history, get_db, insert_job, update_job_greeting, update_job_status  # noqa: E402

pytestmark = pytest.mark.skipif(os.environ.get("CAREERFLOW_E2E") != "1", reason="set CAREERFLOW_E2E=1 to run")
ROOT = Path(__file__).resolve().parents[2]
RESUME = """# 张演示

2 年 Python 后端开发经验。

## 项目

- 订单系统：负责接口开发和 MySQL 数据库设计
- 数据平台：负责数据同步服务
"""


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def wait_for(check, what, seconds=60):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if result := check():
            return result
        time.sleep(0.3)
    raise AssertionError(f"timed out waiting for {what}")


class Workbench:
    def __init__(self, port):
        self.http = httpx.Client(base_url=f"http://127.0.0.1:{port}", trust_env=False, timeout=90)
        self.token = re.search(r'name="careerflow-csrf-token" content="([^"]+)"', self.http.get("/").text)[1]

    def get(self, path):
        response = self.http.get(path)
        assert response.status_code == 200, response.text
        return response.json()

    def post(self, path, payload=None, **options):
        response = self.http.post(path, json=payload, headers={"X-CareerFlow-Token": self.token}, **options)
        assert response.status_code == 200, response.text
        return response.json()

    def checks(self, mode="full"):
        return {check["id"]: check["status"] for check in self.get(f"/api/workbench/preflight?mode={mode}")["checks"]}

    def finish(self, seconds=90):
        """Wait for the running task and return it."""
        def ended():
            state = self.get("/api/workbench")
            return state["last_task"] if not state["active_task"] else None

        return wait_for(ended, "the task to end", seconds)

    def stop(self):
        self.post(f"/api/workbench/task/{self.get('/api/workbench')['active_task']['id']}/stop")
        return self.finish(30)

    def history(self, action):
        return [row for row in self.get("/api/history?limit=50")["items"] if row["action"] == action]

    def fill_in_settings(self, ai):
        """What a new user enters on the settings page: a resume, a search and an AI service."""
        self.http.post(
            "/api/resume/upload", files={"file": ("resume.md", RESUME.encode())}, headers={"X-CareerFlow-Token": self.token},
        ).raise_for_status()
        settings = self.get("/api/config")
        settings["ai"].update(
            service="custom", provider="openai_compatible", model="demo-model", api_key="demo-key",
            base_url=f"http://127.0.0.1:{ai.port}/v1",
        )
        search = {"keywords": ["Python"], "cities": ["北京"], "max_pages": 1}
        boss = settings["platforms"]["boss"]
        boss.update(enabled=True, search={**boss.get("search", {}), **search})
        settings["search"].update(search)
        self.post("/api/config", settings)
        return {"platform_order": ["boss"], "auto_score": True, "platforms": {"boss": boss["search"]}}


def add_job(config_path, job_id, status):
    """A job that already has its greeting, as earlier steps would have left it."""
    with closing(get_db(config_path.parent / "data/careerflow.db")) as db:
        insert_job(db, {
            "id": job_id, "title": JOBS[job_id]["title"], "company": JOBS[job_id]["company"], "hr_name": JOBS[job_id]["hr"],
            "url": f"https://www.zhipin.com/job_detail/{job_id}.html", "jd": JD,
        })
        update_job_greeting(db, job_id, GREETING)
        update_job_status(db, job_id, status)
        if status == "sent":
            add_history(db, job_id, "sent", GREETING)
        db.commit()


@pytest.fixture
def world(tmp_path):
    chrome = find_chrome()
    assert chrome and shutil.which("node") and shutil.which("openssl"), "Chrome, Node.js and openssl are required"
    home = tmp_path / "home"
    home.mkdir()
    debug_port, web_port = free_port(), free_port()
    config = tmp_path / "work/config.yaml"
    config.parent.mkdir()
    # A home of its own keeps the Browser Runtime away from every Chrome the developer has open.
    env = {
        **os.environ, "HOME": str(home), "USERPROFILE": str(home), "LOCALAPPDATA": str(home), "PYTHONUTF8": "1",
        "PYTHONPATH": os.pathsep.join([str(ROOT / "src"), os.environ.get("PYTHONPATH", "")]),
    }
    for name in ("CAREERFLOW_HOME", "CAREERFLOW_RUNTIME_TOKEN", "CAREERFLOW_CHROME_PORTS"):
        env.pop(name, None)
    command = [sys.executable, "-m", "careerflow.main", "--config", str(config)]
    with FakeBoss(tmp_path) as boss, FakeAI() as ai:
        config.write_text(yaml.safe_dump({
            "browser": {"chrome_ports": [debug_port], "proxy_port": free_port()},
            "throttle": {
                "send_windows": [], "interval_min": 1, "interval_max": 1, "day_off_probability": 0,
                "browse_before_greet": False, "skip_weekends": False,
            },
            "collection": {"delivery_cooldown_min_minutes": 0, "delivery_cooldown_max_minutes": 0},
            "monitor": {"initial_cooldown_minutes": 0},
        }, allow_unicode=True), encoding="utf-8")
        # Every address, not only the job site, leads to the stand-in: this Chrome cannot reach the internet.
        browser = subprocess.Popen([
            str(chrome), "--headless=new", f"--remote-debugging-port={debug_port}", f"--user-data-dir={tmp_path / 'profile'}",
            f"--host-resolver-rules=MAP * 127.0.0.1:{boss.port}, EXCLUDE 127.0.0.1", "--ignore-certificate-errors",
            "--no-first-run", "--no-default-browser-check", "--no-proxy-server", "--disable-background-networking",
            *(["--no-sandbox"] if os.environ.get("CI") else []), "https://www.zhipin.com/",
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            wait_for(lambda: "/" in boss.visited, "Chrome to open the stand-in site", 30)
            started = subprocess.run(
                [*command, "start", "--no-open", "--port", str(web_port)],
                env=env, capture_output=True, text=True, encoding="utf-8", timeout=90,
            )
            startup = config.parent / "data/logs/startup.log"
            assert started.returncode == 0, started.stderr + startup.read_text(encoding="utf-8")
            yield Workbench(web_port), boss, ai, config
            stopped = subprocess.run(
                [*command, "stop", "--port", str(web_port)],
                env=env, capture_output=True, text=True, encoding="utf-8", timeout=60,
            )
            assert stopped.returncode == 0, stopped.stdout + stopped.stderr
            log = (config.parent / "data/logs/careerflow.log").read_text(encoding="utf-8")
            assert "Traceback" not in log and " ERROR " not in log and "demo-key" not in log, log
        finally:
            browser.send_signal(signal.SIGTERM)
            browser.wait(20)


def test_from_an_empty_folder_to_a_sent_greeting(world):
    app, boss, ai, config_path = world

    # A new user sees what is missing, and fills it in through the same endpoints as the pages.
    steps = {step["id"]: step["done"] for step in app.get("/api/setup")["steps"]}
    assert steps == {"resume": False, "search": False, "ai": False, "browser": True, "login": True}
    options = app.fill_in_settings(ai)
    assert app.get("/api/setup")["ready"]
    assert "demo-key" not in config_path.read_text(encoding="utf-8")

    # Not signed in: said before anything starts.
    assert app.checks()["boss_login"] == "error"
    boss.signed_in = True
    chrome = f"http://127.0.0.1:{app.get('/api/config')['browser']['chrome_ports'][0]}/json"
    # Chrome closes a page a moment after it says so, and may quit with its last page.
    blank = httpx.put(f"{chrome}/new?about:blank", trust_env=False).json()["id"]

    def only_the_blank_page_is_left():
        others = [
            page["id"] for page in httpx.get(f"{chrome}/list", trust_env=False).json()
            if page["type"] == "page" and page["id"] != blank
        ]
        for page in others:
            httpx.get(f"{chrome}/close/{page}", trust_env=False)
        return not others

    wait_for(only_the_blank_page_is_left, "the signed-out pages to close", 20)
    app.post("/api/browser/open")
    wait_for(lambda: app.checks().get("boss_tab") == "pass", "the signed-in page", 20)
    assert "error" not in app.checks().values()

    # Collect and score. Nothing is written to anyone.
    app.post("/api/workbench/task", {"mode": "collect", "options": options})
    task = app.finish()
    assert task["status"] == "completed", task
    waiting = {job["id"]: job for job in app.get("/api/workbench")["pending_confirmation"]}
    assert set(waiting) == set(JOBS), task["logs"]
    assert waiting["e2e-python"]["company"] == "星辰演示科技" and waiting["e2e-python"]["score"] == 91
    assert boss.messages == {}

    # Write a greeting, look at it, then confirm one job: exactly that text reaches exactly that company.
    app.post("/api/workbench/greetings", {"job_ids": ["e2e-python"]})
    assert app.finish()["status"] == "completed"
    draft = next(job for job in app.get("/api/workbench")["pending_greetings"] if job["id"] == "e2e-python")
    assert GREETING in (draft["greeting"], draft.get("greeting_original"), draft.get("greeting_optimized"))
    assert boss.messages == {}
    if draft.get("greeting_selection") == "pending":
        app.post("/api/jobs/e2e-python/greeting-selection", {"selection": "original"})
    delivery = {"job_ids": ["e2e-python"], "direct_send": True}
    app.post("/api/workbench/deliver", delivery)
    task = app.finish()
    assert boss.sent("e2e-python") == [GREETING], task
    assert "e2e-test" not in boss.messages
    again = app.http.post("/api/workbench/deliver", json=delivery, headers={"X-CareerFlow-Token": app.token})
    assert again.status_code == 409 and len(boss.sent("e2e-python")) == 1


def test_full_run_sends_only_what_the_user_confirms_and_then_watches(world):
    app, boss, ai, _config_path = world
    boss.signed_in = True
    options = app.fill_in_settings(ai)
    app.post("/api/workbench/task", {"mode": "full", "options": options})
    waiting = wait_for(lambda: app.get("/api/workbench")["pending_confirmation"], "scored jobs", 40)
    wait_for(lambda: "等待前端确认投递" in str(app.get("/api/workbench")["active_task"]["logs"]), "the confirmation step", 30)
    assert {job["id"] for job in waiting} <= set(JOBS) and boss.messages == {}
    app.post("/api/workbench/deliver", {"job_ids": ["e2e-python"]})
    wait_for(lambda: "执行一轮监测" in str((app.get("/api/workbench")["active_task"] or app.finish())["logs"]), "monitoring")
    assert boss.sent("e2e-python") == [GREETING] and "e2e-test" not in boss.messages
    assert app.stop()["status"] == "stopped"


def test_hr_is_answered_only_after_confirmation(world):
    app, boss, ai, config_path = world
    boss.signed_in = True
    app.fill_in_settings(ai)
    add_job(config_path, "e2e-python", "sent")
    boss.messages["e2e-python"] = [{"sender": "me", "text": GREETING}]
    boss.receive("e2e-python", HR_QUESTION)
    app.post("/api/workbench/task", {"mode": "monitor"})
    pending = wait_for(lambda: app.history("reply_pending"), "a suggested reply", 40)
    app.stop()
    assert boss.sent("e2e-python") == [GREETING]
    answer = {"message": SUGGESTED_REPLY, "send": True}
    assert app.post(f"/api/history/{pending[0]['id']}/reply", answer)["sent"]
    assert boss.sent("e2e-python") == [GREETING, SUGGESTED_REPLY]


def test_resume_request_leads_to_a_tuned_pdf(world):
    app, boss, ai, config_path = world
    boss.signed_in = True
    app.fill_in_settings(ai)
    add_job(config_path, "e2e-python", "sent")
    boss.messages["e2e-python"] = [{"sender": "me", "text": GREETING}, {"sender": "hr", "text": "方便发一份简历吗？"}]
    app.post("/api/workbench/task", {"mode": "monitor"})
    wait_for(lambda: app.history("needs_resume"), "the resume request", 40)
    app.stop()
    assert boss.sent("e2e-python") == [GREETING]

    # AI only proposes a change; the PDF holds what the user accepted.
    tuning = "/api/jobs/e2e-python/resume/tuning"
    state = app.post(f"{tuning}/suggest", {})
    assert [item["text"] for item in state["suggestions"]] == [f"- {TUNED_LINE}"], state
    lines, chosen = state["lines"], state["suggestions"][0]
    next(line for line in lines if line["id"] == chosen["line"])["text"] = chosen["text"]
    app.http.put(
        tuning, json={"lines": [{key: line[key] for key in ("id", "text", "hidden")} for line in lines]},
        headers={"X-CareerFlow-Token": app.token},
    ).raise_for_status()
    assert app.post(f"{tuning}/export", {})["pdf_ready"]
    pdf = app.http.get("/api/jobs/e2e-python/resume/download")
    text = "".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages)
    assert "张演示" in text and TUNED_LINE in "".join(text.split("\n")), text


def test_pages_open_before_and_after_the_first_job(world):
    app, _boss, ai, config_path = world

    def read(path, text):
        result = subprocess.run(
            ["node", str(Path(__file__).with_name("read_page.mjs")), str(debug_port), str(app.http.base_url.join(path)), text],
            capture_output=True, text=True, encoding="utf-8", timeout=60, check=True,
        )
        page = json.loads(result.stdout)
        assert text in page["seen"] and page["problems"] == [], f"{path}: {page}"

    debug_port = app.get("/api/config")["browser"]["chrome_ports"][0]
    read("workbench", "先做完这五步")
    read("jobs", "还没有岗位")
    read("outreach", "沟通与监测")
    read("settings", "拖拽或点击上传")
    app.fill_in_settings(ai)
    add_job(config_path, "e2e-python", "sent")
    read("workbench", "运行全流程")
    read("jobs", "星辰演示科技")
    read("outreach", "当前暂无待处理")
    read("settings", "resume.md")
    read("settings?tab=about", "下载诊断信息")


def test_signed_out_while_sending_keeps_the_job(world):
    """The job is not to blame, so it stays ready for the next try."""
    app, boss, _ai, config_path = world
    add_job(config_path, "e2e-test", "approved")
    app.post("/api/workbench/deliver", {"job_ids": ["e2e-test"], "direct_send": True})
    task = app.finish()
    state = app.get("/api/workbench")
    assert task["stop_reason"] == "login_required", task
    assert [job["id"] for job in state["pending_greetings"]] == ["e2e-test"] and not state["send_errors"]
    assert boss.messages == {}
