from contextlib import closing
import datetime as datetime_module
import json
from datetime import datetime, timedelta

import pytest

from careerflow import db
from careerflow.config import save_config
from careerflow.executor import monitor, sender
from careerflow import throttle
from careerflow.web import server
from contract_support import SHANGHAI, job


@pytest.fixture
def midnight(web, clock, request):
    clock.freeze(db, server, sender, throttle)
    clock.freeze_sqlite(request)
    save_config({"throttle": {"daily_limit": 2, "send_windows": [], "day_off_probability": 0}}, web.config_path)
    path = web.db_path
    with closing(db.get_db(path)) as connection:
        for job_id, timestamp in (
            ("outside-seven-day-window", "2026-11-28 15:59:59"),
            ("first-day-of-window", "2026-11-28 16:00:00"),
            ("before-midnight", "2026-12-04 15:59:59"),
            ("at-midnight", "2026-12-04 16:00:00"),
        ):
            db.insert_job(connection, job(job_id))
            with connection:
                connection.execute("UPDATE jobs SET status='sent', created_at=? WHERE id=?", (timestamp, job_id))
                connection.execute("INSERT INTO history (job_id, action, created_at) VALUES (?, 'sent', ?)",
                                   (job_id, timestamp))
    return path


@pytest.mark.contract_pending
def test_workbench_and_delivery_use_same_quota_at_local_midnight(web, midnight, monkeypatch):
    with closing(db.get_db(midnight)) as connection:
        db.insert_job(connection, job("ready"))
        db.update_job_greeting(connection, "ready", "您好")
        db.update_job_status(connection, "ready", "ready")

    quota = web.request("/api/workbench").json()["send_quota"]
    assert quota == {"daily_limit": 2, "sent": 1, "remaining": 1, "exhausted": False}
    called = []

    def send(job, greeting, config):
        called.append(job["id"])
        return {"success": True}, None

    monkeypatch.setattr(sender, "_send_greeting_once", send)
    assert sender.send_greetings({"throttle": {"daily_limit": 2, "send_windows": [], "day_off_probability": 0}},
                                 db_path=midnight) == 1
    assert called == ["ready"]


def test_today_funnel_and_cumulative_funnel_on_distinct_calendar_days(web, midnight):
    response = web.request("/api/workbench")
    assert response.status == 200
    payload = response.json()
    assert payload["funnel_today"]["采集总数"] == 1
    assert payload["funnel_today"]["发送"] == 1
    assert payload["funnel"]["采集总数"] == 4
    assert payload["funnel"]["发送"] == 4


@pytest.mark.contract_pending
def test_seven_day_activity_uses_local_days_and_excludes_the_eighth_day(midnight):
    with closing(db.get_db(midnight)) as connection:
        rows = db.get_daily_activity(connection, 7)
    assert [(row["day"], row["action"], row["cnt"]) for row in rows] == [
        ("2026-12-05", "sent", 1), ("2026-12-04", "sent", 1), ("2026-11-29", "sent", 1),
    ]


@pytest.mark.contract_pending
@pytest.mark.parametrize("boss_timestamp", ["2026-12-01T23:00:00Z", "2026-12-02 07:00:00"])
def test_monitor_follow_up_accepts_legacy_timestamps_and_only_sends_for_boss(
    tmp_path, monkeypatch, clock, fake_browser, boss_timestamp,
):
    path = tmp_path / "monitor.db"
    clock.freeze(datetime_module, monitor)
    with closing(db.get_db(path)) as connection:
        for platform in ("boss", "51job", "zhilian", "liepin"):
            db.insert_job(connection, job(platform, source_platform=platform))
            with connection:
                connection.execute("UPDATE jobs SET status='sent', updated_at=? WHERE id=?", (boss_timestamp, platform))
    generated = []

    def generate(job, config):
        generated.append(job["id"])
        return "您好，想了解招聘进展。"

    monkeypatch.setattr(monitor, "get_db", lambda *args, **kwargs: db.get_db(path))
    monkeypatch.setattr(monitor, "_generate_follow_up", generate)
    monkeypatch.setattr(monitor, "_open_conversation", lambda job, config: fake_browser.new_tab(job["url"]))
    monkeypatch.setattr(monitor, "_wait_or_stop", lambda config, delay: False)
    monkeypatch.setattr(monitor, "_send_message_in_chat", fake_browser.send)
    monkeypatch.setattr(monitor, "close_tab", fake_browser.close_tab)
    monkeypatch.setattr(monitor, "evaluate", lambda *_: json.dumps([{"sender": "me", "text": "您好"}]))
    config = {
        "follow_up": {"enabled": True, "skip_weekends": False},
        "throttle": {"send_windows": [], "day_off_probability": 0},
    }
    assert monitor._check_follow_ups(config, None) == 1
    assert generated == ["boss"]
    assert len(fake_browser.sent) == 1
    with closing(db.get_db(path)) as connection:
        rows = connection.execute("SELECT job_id FROM history WHERE action='follow_up_sent'").fetchall()
    assert [row["job_id"] for row in rows] == ["boss"]


@pytest.mark.parametrize("hour,minute,expected", [(8, 59, False), (9, 0, True), (16, 59, True), (17, 0, False)])
def test_send_window_is_inclusive_at_start_and_exclusive_at_end(clock, hour, minute, expected):
    clock.current = datetime(2026, 12, 4, hour, minute, tzinfo=SHANGHAI)
    clock.freeze(throttle)
    assert throttle.SendWindowChecker(["09:00-17:00"]).is_active() is expected
    assert throttle.SendWindowChecker([]).is_active()


@pytest.mark.parametrize("windows", [["17:00-09:00"], ["09:00-09:00"], ["24:00-25:00"], ["9:00-17:00"]])
def test_invalid_or_cross_midnight_send_windows_are_rejected(windows):
    with pytest.raises(ValueError):
        throttle.SendWindowChecker(windows)


def test_follow_up_skips_weekend_without_opening_database(monkeypatch, clock):
    clock.current += timedelta(hours=10)
    clock.freeze(datetime_module, monitor)

    def unexpected_db():
        pytest.fail("Saturday follow-up should exit before reading jobs")

    monkeypatch.setattr(monitor, "get_db", unexpected_db)
    assert monitor._check_follow_ups({"follow_up": {"enabled": True, "skip_weekends": True}}, None) == 0
