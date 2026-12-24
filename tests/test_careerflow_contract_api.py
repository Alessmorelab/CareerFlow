from contextlib import closing
import json
from pathlib import Path
from threading import Event

import pytest
import yaml

from careerflow import config as config_module
from careerflow.config import load_config, save_config
from careerflow.db import add_history, get_db, insert_job, set_platform_safety_lock
from contract_support import job


pytestmark = pytest.mark.contract_pending
STAGES = {"preflight", "collecting", "scoring", "greeting", "delivering", "monitoring", "idle"}
SENDERS = {"hr", "me", "ai", "system"}


def test_frozen_settings_defaults_are_consistent(web):
    web.config_path.write_text("{}", encoding="utf-8")
    example = Path(config_module.__file__).resolve().parents[2] / "config.example.yaml"
    expected = {"scoring": ("threshold", 70), "throttle": ("send_windows", ["09:00-17:00"]),
                "follow_up": ("interval_hours", 48)}
    response = web.request("/api/config/schema")
    assert response.status == 200
    schema = {section["key"]: {field["key"]: field.get("default") for field in section["fields"]}
              for section in response.json()["sections"]}
    for config in (load_config(web.config_path), yaml.safe_load(example.read_text(encoding="utf-8")), schema):
        for section, (key, value) in expected.items():
            assert config[section][key] == value


def test_health_idle_payload(web):
    response = web.request("/api/health")
    assert response.status == 200
    assert response.headers["content-type"] == "application/json; charset=utf-8"
    payload = response.json()
    assert payload["status"] == "ok"
    assert payload["ok"] is True
    assert payload["app"] == "CareerFlow"
    assert isinstance(payload["version"], str) and payload["version"]
    assert payload["active_task"] is None
    assert payload["safety_lock"] == {"locked": False, "reason": None, "locked_until": None}


def test_health_reports_active_task_and_platform_safety_lock(web):
    with closing(get_db(web.db_path)) as db:
        set_platform_safety_lock(db, "captcha", minutes=15)
        locked_until = db.execute("SELECT locked_until FROM platform_safety_state").fetchone()[0]
    release = Event()
    runner = web.runner
    runner._executors["collect"] = lambda task, config: release.wait(3)
    active = runner.start("collect", {})
    try:
        response = web.request("/api/health")
        assert response.status == 200
        payload = response.json()
        assert payload["active_task"]["id"] == active["id"]
        assert payload["active_task"]["mode"] == "collect"
        assert payload["active_task"]["status"] == "running"
        assert payload["active_task"]["stage"] in STAGES
        assert payload["safety_lock"] == {"locked": True, "reason": "captcha", "locked_until": locked_until}
    finally:
        release.set()
        runner.wait(timeout=3)


def test_blocked_companies_crud_persists_trimmed_unique_values(web):
    path = "/api/config/blocked-companies"
    save_config({"profile": {"blocked_companies": ["示例科技"], "target_cities": ["上海"]}}, web.config_path)
    assert web.request(path).json() == {"companies": ["示例科技"]}
    for name in ("  示例外包  ", "示例外包"):
        response = web.request(path, "POST", payload={"company": name})
        assert response.status == 200
        assert response.json() == {"ok": True, "companies": ["示例科技", "示例外包"]}
    assert web.request(path).json() == {"companies": ["示例科技", "示例外包"]}
    assert load_config(web.config_path)["profile"]["blocked_companies"] == ["示例科技", "示例外包"]
    response = web.request(path, "DELETE", payload={"company": "示例外包"})
    assert response.status == 200
    assert response.json() == {"ok": True, "companies": ["示例科技"]}
    response = web.request(f"{path}?company=missing", "DELETE")
    assert response.status == 200
    assert response.json() == {"ok": True, "companies": ["示例科技"]}
    assert web.request(path).json() == {"companies": ["示例科技"]}
    assert load_config(web.config_path)["profile"]["blocked_companies"] == ["示例科技"]
    assert load_config(web.config_path)["profile"]["target_cities"] == ["上海"]


@pytest.mark.parametrize("value", ["   ", 42])
def test_blocked_companies_validates_post_and_delete_fields(web, value):
    path = "/api/config/blocked-companies"
    response = web.request(path, "POST", payload={"company": value})
    assert response.status == 400
    assert response.json()["code"] == "invalid_company"
    assert web.request(path, "DELETE").status == 400


def test_workbench_reports_structured_task_snapshot(web):
    release = Event()
    runner = web.runner
    runner._executors["score"] = lambda task, config: release.wait(3)
    started = runner.start("score", {})
    try:
        response = web.request("/api/workbench")
        assert response.status == 200
        task = response.json()["active_task"]
        assert task["id"] == started["id"]
        assert task["stage"] in STAGES
        progress = task["progress"]
        assert type(progress["current"]) is int and progress["current"] >= 0
        assert type(progress["total"]) is int and progress["total"] >= progress["current"]
        assert isinstance(progress["label"], str)
        assert {"status", "logs", "error", "created_at", "updated_at", "deadline_at", "stop_reason", "metrics"} <= task.keys()
    finally:
        release.set()
        runner.wait(timeout=3)


def test_workbench_stream_begins_with_task_state(web):
    response, stream = web.open("/api/workbench/stream")
    try:
        assert response.status == 200
        assert response.headers["content-type"].startswith("text/event-stream")
        assert response.headers["cache-control"] == "no-cache"
        assert response.headers["x-accel-buffering"].lower() == "no"
        event, state = _read_sse_frame(iter(stream))
        assert event == "task_state"
        assert state == {"active_task": None, "stage": "idle"}
    finally:
        if hasattr(stream, "close"):
            stream.close()


def _read_sse_frame(chunks):
    frame = b""
    for _ in range(8):
        frame += next(chunks)
        if b"\n\n" in frame:
            break
    fields = dict(line.split(b":", 1) for line in frame.split(b"\n\n", 1)[0].splitlines())
    return fields[b"event"].strip().decode(), json.loads(fields[b"data"])


def test_workbench_stream_publishes_new_task_log(web):
    written = Event()
    release = Event()
    line = "Synthetic progress line"

    def executor(task, config):
        web.service._log(task, line)
        written.set()
        release.wait(3)

    web.runner._executors["score"] = executor
    task = web.runner.start("score", {})
    try:
        assert written.wait(3)
        response, stream = web.open("/api/workbench/stream")
        try:
            assert response.status == 200
            chunks = iter(stream)
            assert _read_sse_frame(chunks)[0] == "task_state"
            event, log = _read_sse_frame(chunks)
            assert event == "task_log"
            assert log["task_id"] == task["id"]
            assert log["line"] == line
            assert log["timestamp"]
        finally:
            if hasattr(stream, "close"):
                stream.close()
    finally:
        release.set()
        web.runner.wait(timeout=3)


@pytest.fixture
def history(web):
    actions = {"pending_reply": "reply_pending", "resume_request": "needs_resume",
               "follow_up": "follow_up_sent", "replied": "replied"}
    with closing(get_db(web.db_path)) as db:
        for category, action in actions.items():
            insert_job(db, job(category, source_platform="boss"))
            add_history(db, category, action, json.dumps({"messages": [
                {"sender": "hr", "text": "您好", "timestamp": "2026-12-05T09:22:00"},
                {"sender": "me", "text": "谢谢", "timestamp": "2026-12-05T09:24:00"},
                {"sender": "unknown", "text": "旧版系统记录"},
            ]}) if category == "pending_reply" else "旧版沟通记录")
    return actions


def test_history_categories_and_senders(web, history):
    for category, action in history.items():
        response = web.request(f"/api/history?category={category}")
        assert response.status == 200
        page = response.json()
        assert page["total"] == 1 and page["offset"] == 0
        item, = page["items"]
        assert item["category"] == category
        assert item["action"] == action
        assert item["sender"] in SENDERS
        assert all(message["sender"] in SENDERS for message in item["messages"])
        if category == "pending_reply":
            assert [message["sender"] for message in item["messages"]] == ["hr", "me", "system"]


@pytest.mark.parametrize("decision", ["replied", "reply_dismissed", "auto_replied", "reply_pending"])
def test_handled_replies_leave_the_waiting_list(web, history, decision):
    with closing(get_db(web.db_path)) as db:
        add_history(db, "pending_reply", decision, "")
        db.commit()

    waiting = web.request("/api/history?category=pending_reply").json()
    badge = web.request("/api/history/unresolved-replies/count").json()["count"]

    assert waiting["total"] == len(waiting["items"]) == badge == (1 if decision == "reply_pending" else 0)
    assert web.request("/api/history?category=all").json()["total"] == len(history) + 1


def test_history_pagination_has_stable_total_and_nonoverlapping_slices(web, history):
    all_rows = web.request("/api/history?category=all").json()
    assert all_rows["total"] == len(history)
    for offset in (0, 2, 4):
        response = web.request(f"/api/history?category=all&limit=2&offset={offset}")
        assert response.status == 200
        assert response.json() == {"items": all_rows["items"][offset:offset + 2], "offset": offset,
                                   "limit": 2, "total": len(history)}


@pytest.mark.parametrize("query", ["limit=not-an-int", "offset=1.5", "offset=-1", "category=unknown"])
def test_history_rejects_invalid_parameters_with_json_400(web, query):
    response = web.request(f"/api/history?{query}")
    assert response.status == 400
    assert response.json()["error"]
