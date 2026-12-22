"""Watching replies leaves the job pool usable and lends the browser out between checks."""

from contextlib import closing
from threading import Event, Thread

import pytest

from careerflow.browser.ownership import BrowserBusyError, browser_execution, browser_released
from careerflow.config import save_config
from careerflow.db import add_history, get_db, insert_job, update_job_greeting, update_job_status
from careerflow.executor import monitor
from contract_support import job
from fake_boss_chat import FakeBossChat

WAIT = 5


class Cycles:
    """Pause the real monitor task inside a check so its two phases can be told apart."""

    def __init__(self, monkeypatch):
        self.started, self.finish = Event(), Event()
        self.count = 0
        monkeypatch.setattr(monitor, "monitor_and_send_resumes", self.run)

    def run(self, config):
        self.count += 1
        self.started.set()
        assert self.finish.wait(WAIT)
        return {}


@pytest.fixture
def monitoring(web, monkeypatch):
    save_config({"monitor": {"interval": 30}, "throttle": {"send_windows": []}}, web.config_path)
    with closing(get_db(web.db_path)) as db:
        for job_id, platform in (("回收", "boss"), ("改状态", "boss"), ("待发", "boss"), ("智联", "zhilian")):
            insert_job(db, job(job_id, source_platform=platform))
            update_job_greeting(db, job_id, "您好，想聊聊这个岗位。")
            update_job_status(db, job_id, "ready")
        insert_job(db, job("沟通"))
        update_job_status(db, "沟通", "replied")
        add_history(db, "沟通", "hr_reply_detected", "HR回复: 您好")
    monkeypatch.setattr(monitor, "_open_conversation_from_chat_list", lambda *args, **kwargs: "tab")
    cycles = Cycles(monkeypatch)
    web.runner.start("monitor", web.service._task_config())
    assert cycles.started.wait(WAIT)
    yield cycles
    cycles.finish.set()
    active = web.runner.status()["active"]
    if active:
        web.runner.stop(active["id"])
    web.runner.wait(timeout=WAIT)
    assert web.runner.status()["active"] is None


def wait_until_idle(web):
    """Wait until the monitor has lent the browser out."""
    for _ in range(WAIT * 100):
        try:
            with browser_execution():
                return
        except BrowserBusyError:
            Event().wait(0.01)
    pytest.fail("the monitor never released the browser")


def open_chat(web):
    with closing(get_db(web.db_path)) as db:
        history_id = db.execute("SELECT id FROM history WHERE action = 'hr_reply_detected'").fetchone()[0]
    return web.request(f"/api/history/{history_id}/open-chat", "POST")


def test_job_actions_work_even_while_replies_are_being_checked(web, monitoring):
    for path, body in (
        ("/api/jobs/status", {"job_ids": ["改状态"], "status": "skipped"}),
        ("/api/jobs/soft-delete", {"job_ids": ["回收"], "confirmed": True}),
        ("/api/jobs/restore", {"job_ids": ["回收"], "confirmed": True}),
        ("/api/jobs/manual-sent", {"job_ids": ["智联"], "confirmed": True}),
    ):
        response = web.request(path, "POST", payload=body)
        assert response.status == 200, (path, response.json())
        assert response.json()["affected_count"] == 1
    # Jobs that the monitor does follow stay protected by their own status.
    assert web.request("/api/jobs/status", "POST", payload={"job_ids": ["沟通"], "status": "skipped"}).status == 409


def test_browser_actions_wait_for_the_check_and_work_between_checks(web, monitoring):
    busy = open_chat(web)
    assert busy.status == 409
    assert "不需要停止监测" in busy.json()["error"]

    monitoring.finish.set()
    wait_until_idle(web)

    assert open_chat(web).status == 200
    assert web.runner.status()["active"]["mode"] == "monitor"


def test_next_check_waits_for_the_borrowed_browser(web, monitoring):
    monitoring.finish.set()
    wait_until_idle(web)
    task = web.runner.active_runtime_task()
    with browser_execution():
        task.context["monitor_wakeup_event"].set()
        Event().wait(0.7)
        assert monitoring.count == 1
    for _ in range(WAIT * 20):
        if monitoring.count == 2:
            break
        Event().wait(0.05)
    assert monitoring.count == 2


def test_stop_does_not_wait_for_the_borrowed_browser(web, monitoring):
    monitoring.finish.set()
    wait_until_idle(web)
    with browser_execution():
        web.runner.stop(web.runner.status()["active"]["id"])
        web.runner.wait(timeout=2)
        assert web.runner.status()["last_task"]["status"] == "stopped"
    with browser_execution():
        pass


def test_deliveries_queued_on_the_monitor_protect_the_job_pool(web, monitoring, monkeypatch):
    delivering, delivered = Event(), Event()

    def deliver(task, config):
        delivering.set()
        assert delivered.wait(WAIT)

    monkeypatch.setattr(web.service, "_execute_deliver", deliver)
    change = {"job_ids": ["改状态"], "status": "skipped"}

    queued = web.request("/api/workbench/deliver", "POST", payload={"job_ids": ["待发"], "direct_send": True})
    assert queued.status == 200, queued.json()
    assert web.request("/api/jobs/status", "POST", payload=change).status == 409
    monitoring.finish.set()
    assert delivering.wait(WAIT)
    assert web.request("/api/jobs/status", "POST", payload=change).status == 409
    delivered.set()
    wait_until_idle(web)
    assert web.request("/api/jobs/status", "POST", payload=change).status == 200


def test_agent_settings_still_need_an_idle_app(web, monitoring):
    applied = web.request("/api/agent/config/apply", "POST", payload={"preferences": {"keywords": ["AI"]}, "confirm": True})
    assert applied.status == 409
    assert applied.json()["code"] == "active_task_conflict"


def test_other_tasks_still_block_job_actions(web):
    release = Event()
    web.runner._executors["score"] = lambda task, config: release.wait(WAIT)
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("岗位"))
    web.runner.start("score", {})
    try:
        response = web.request("/api/jobs/status", "POST", payload={"job_ids": ["岗位"], "status": "skipped"})
        assert response.status == 409
        assert response.json()["code"] == "active_task_conflict"
    finally:
        release.set()
        web.runner.wait(timeout=WAIT)


def test_lending_the_browser_keeps_nested_ownership_intact():
    stop = Event()

    def try_from_another_thread():
        result = []

        def attempt():
            try:
                with browser_execution():
                    result.append("ok")
            except BrowserBusyError:
                result.append("busy")

        thread = Thread(target=attempt)
        thread.start()
        thread.join(WAIT)
        return result[0]

    with browser_execution(), browser_execution():
        assert try_from_another_thread() == "busy"
        with browser_released(stop):
            assert try_from_another_thread() == "ok"
        assert try_from_another_thread() == "busy"
    assert try_from_another_thread() == "ok"
    with browser_released(stop):
        assert try_from_another_thread() == "ok"


def outside_window_config(path, **monitor_settings):
    return {
        "_db_path": path,
        "monitor": {"max_conversations_per_cycle": 5, **monitor_settings},
        "follow_up": {"enabled": True, "skip_weekends": False},
        "throttle": {"send_windows": ["09:00-17:00"], "day_off_probability": 0},
    }


@pytest.fixture
def evening(monkeypatch, tmp_path):
    from careerflow.throttle import SendWindowChecker

    monkeypatch.setattr(SendWindowChecker, "_current_minutes", staticmethod(lambda: 18 * 60))
    path = tmp_path / "careerflow.db"
    with closing(get_db(path)) as db:
        for company in ("有回复", "没回复"):
            insert_job(db, job(company, company=company, hr_name=f"HR-{company}"))
            update_job_greeting(db, company, "您好，我做过三年支付后端。")
            update_job_status(db, company, "sent")
        db.execute("UPDATE jobs SET updated_at = '2020-01-01 00:00:00'")
        db.commit()
    chat = FakeBossChat(monkeypatch)
    chat.chats = {
        "有回复": [("me", "您好，我做过三年支付后端。"), ("hr", "方便说说项目吗")],
        "没回复": [("me", "您好，我做过三年支付后端。")],
    }
    return path, chat


def test_replies_are_prepared_but_nothing_is_sent_outside_the_window(evening, monkeypatch):
    path, chat = evening
    monkeypatch.setattr(monitor, "_generate_auto_reply", lambda *args: "可以，我负责过清结算。")
    monkeypatch.setattr(monitor, "_generate_follow_up", lambda *args: pytest.fail("follow-ups wait for the window"))

    summary = monitor.monitor_and_send_resumes(outside_window_config(path))

    assert (summary["outside_window"], summary["pending"]) == (1, 1)
    assert chat.sent == []
    with closing(get_db(path)) as db:
        assert [row[0] for row in db.execute("SELECT action FROM history ORDER BY id")] == [
            "hr_reply_detected", "reply_pending",
        ]


def test_automatic_answers_are_kept_for_the_next_window(evening, monkeypatch):
    from careerflow.throttle import SendWindowChecker

    path, chat = evening
    answer = "可以，我负责过清结算。"
    monkeypatch.setattr(monitor, "_generate_follow_up", lambda *args: None)
    monkeypatch.setattr(monitor, "_generate_auto_reply", lambda *args: pytest.fail("no AI call before the window opens"))
    settings = outside_window_config(path, auto_reply_hr_questions=True)

    summary = monitor.monitor_and_send_resumes(settings)
    assert summary["deferred"] == 1
    assert chat.sent == []

    monkeypatch.setattr(SendWindowChecker, "_current_minutes", staticmethod(lambda: 10 * 60))
    monkeypatch.setattr(monitor, "_generate_auto_reply", lambda *args: answer)
    summary = monitor.monitor_and_send_resumes(settings)
    assert summary["replied"] == 1
    assert chat.sent == [("有回复", answer)]
