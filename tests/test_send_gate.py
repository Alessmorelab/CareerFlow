"""Sending outside the allowed hours is refused with a reason; it used to look like success and do nothing."""

from contextlib import closing
from datetime import datetime, timedelta, timezone
from threading import Event

import pytest

from careerflow.clock import Clock
from careerflow.config import load_config, save_config
from careerflow.db import (
    add_history,
    get_db,
    insert_job,
    set_platform_safety_lock,
    update_job_greeting,
    update_job_status,
)
from careerflow.send_gate import sending_block

SHANGHAI = timezone(timedelta(hours=8))
THURSDAY = (2026, 12, 24)
GREETING = "您好，我做过售后 Agent，想应聘这个岗位。"

pytestmark = pytest.mark.usefixtures("real_sending_rules")


def at(monkeypatch, hour, minute=0, day=THURSDAY):
    now = datetime(*day, hour, minute, tzinfo=SHANGHAI)
    monkeypatch.setattr(Clock, "utcnow", staticmethod(lambda: now.astimezone(timezone.utc)))
    monkeypatch.setattr(Clock, "localnow", classmethod(lambda _cls: now))


def block(**throttle):
    return sending_block({"throttle": {"send_windows": ["09:00-17:00"], "day_off_probability": 0, **throttle}})


@pytest.mark.parametrize(("hour", "minute", "opens"), [
    (21, 31, "明天 09:00"), (17, 0, "明天 09:00"), (8, 59, "今天 09:00"),
])
def test_outside_the_hours_says_when_sending_is_possible(monkeypatch, hour, minute, opens):
    at(monkeypatch, hour, minute)
    result = block()
    assert result["reason"] == "outside_window" and result["setting"] == "修改发送时间"
    assert f"现在是 {hour:02d}:{minute:02d}" in result["message"] and "09:00-17:00" in result["message"]
    assert f"{opens} 起可以发送" in result["message"]


def test_nothing_is_held_back_inside_the_hours_or_without_any(monkeypatch):
    at(monkeypatch, 9)
    assert block() is None
    at(monkeypatch, 3)
    assert block(send_windows=[]) is None


def test_between_two_windows_and_over_a_weekend(monkeypatch):
    at(monkeypatch, 13)
    assert "今天 14:00" in block(send_windows=["09:00-12:00", "14:00-17:00"])["message"]
    at(monkeypatch, 18, day=(2026, 12, 25))
    assert "周一 09:00" in block(skip_weekends=True)["message"]
    at(monkeypatch, 10, day=(2026, 12, 26))
    assert block(skip_weekends=True)["reason"] == "weekend" and block() is None


def test_rest_day_and_cooldown(monkeypatch):
    at(monkeypatch, 10)
    monkeypatch.setattr("careerflow.send_gate.should_take_day_off", lambda _chance, day: day.day == 24)
    assert block()["reason"] == "day_off" and "明天 09:00" in block()["message"]
    lock = {"reason": "captcha", "locked_until": "2026-12-24T04:30:00+00:00"}
    cooling = sending_block({"throttle": {}}, lock)
    assert "今天 12:30" in cooling["message"] and cooling["setting"] is None


@pytest.fixture
def ready(web):
    """One confirmed greeting, as on the page of the user who reported this."""
    save_config({**load_config(web.config_path), "throttle": {
        "send_windows": ["09:00-17:00"], "day_off_probability": 0, "daily_limit": 1,
    }}, web.config_path)
    with closing(get_db(web.db_path)) as db:
        insert_job(db, {"id": "job-1", "title": "Agent 实习生", "company": "星辰演示科技", "source_platform": "boss"})
        update_job_greeting(db, "job-1", GREETING)
        update_job_status(db, "job-1", "ready")
        db.commit()
    return web


def deliver(web, **extra):
    return web.request("/api/workbench/deliver", "POST", payload={"job_ids": ["job-1"], "direct_send": True, **extra})


def state(web):
    with closing(get_db(web.db_path)) as db:
        return (
            db.execute("SELECT status FROM jobs").fetchone()[0],
            [row[0] for row in db.execute("SELECT action FROM history ORDER BY id")],
        )


@pytest.mark.parametrize("extra", [{}, {"direct_send": False}])
def test_a_send_in_the_evening_is_refused_and_changes_nothing(ready, monkeypatch, extra):
    at(monkeypatch, 21, 16)
    before = state(ready)
    response = deliver(ready, **extra)
    assert response.status == 409
    answer = response.json()
    assert answer["code"] == "sending_blocked" and "明天 09:00" in answer["error"]
    assert answer["send_block"] == ready.request("/api/workbench").json()["send_block"]
    assert state(ready) == before and ready.runner.status()["last_task"] is None


def test_during_the_day_the_send_starts(ready, monkeypatch):
    at(monkeypatch, 10)
    assert ready.request("/api/workbench").json()["send_block"] is None
    sent = Event()
    ready.runner._executors["deliver"] = lambda _task, _config: sent.set()
    assert deliver(ready).status == 200
    assert sent.wait(3) and state(ready)[0] == "approved"
    ready.runner.wait(timeout=3)


def test_the_daily_limit_and_a_cooldown_are_said_too(ready, monkeypatch):
    at(monkeypatch, 10)
    with closing(get_db(ready.db_path)) as db:
        insert_job(db, {"id": "job-2", "title": "已发", "company": "远山演示", "source_platform": "boss"})
        add_history(db, "job-2", "sent", GREETING)
        db.execute("UPDATE history SET created_at = '2026-12-24 01:30:00'")
        db.commit()
    refused = deliver(ready)
    assert refused.status == 409 and "每日发送上限（1 条）" in refused.json()["error"]
    with closing(get_db(ready.db_path)) as db:
        set_platform_safety_lock(db, "captcha", minutes=30)
    assert "安全冷却" in deliver(ready).json()["error"]


def test_a_full_run_waiting_for_the_user_still_goes_on(ready, monkeypatch):
    """Refusing here would leave the run waiting until the next day, without watching for replies."""
    at(monkeypatch, 21)
    confirmed, waiting = Event(), Event()

    def full(task, _config):
        task.context["confirmation_event"] = confirmed
        waiting.set()
        confirmed.wait(3)

    ready.runner._executors["full"] = full
    ready.runner.start("full", {})
    assert waiting.wait(3)
    response = deliver(ready, direct_send=False)
    assert response.status == 200 and response.json()["send_block"]["reason"] == "outside_window"
    assert confirmed.is_set()
    ready.runner.wait(timeout=3)
