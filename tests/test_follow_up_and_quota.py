"""Follow-ups never reach an HR who answered, and share the daily limit with greetings."""

from contextlib import closing
from datetime import datetime, timedelta, timezone
import io

import pytest
from rich.console import Console

from careerflow import throttle
from careerflow.clock import Clock
from careerflow.db import (
    HR_REJECTED_DETAIL,
    add_history,
    count_sent_today,
    get_db,
    get_funnel_stats,
    insert_job,
    mark_external_jobs_sent,
    reject_jobs,
    update_job_greeting,
    update_job_status,
)
from careerflow.executor import monitor, sender
from careerflow.tracker import status as tracker
from contract_support import SHANGHAI, job
from fake_boss_chat import FakeBossChat

GREETING = "您好，我做过三年支付后端，想聊聊这个岗位。"
FOLLOW_UP = "还在关注这个岗位，方便的话想聊聊。"
LONG_AGO = "2020-01-01 00:00:00"


@pytest.fixture
def chat(monkeypatch):
    monkeypatch.setattr(monitor, "_generate_follow_up", lambda job, config: FOLLOW_UP)
    return FakeBossChat(monkeypatch)


@pytest.fixture
def path(tmp_path):
    return tmp_path / "careerflow.db"


@pytest.fixture
def set_clock(monkeypatch):
    def freeze(moment):
        monkeypatch.setattr(Clock, "utcnow", staticmethod(lambda: moment.astimezone(timezone.utc)))
        monkeypatch.setattr(Clock, "localnow", classmethod(lambda cls: moment))
    return freeze


def seed(path, companies, *, status="sent"):
    with closing(get_db(path)) as db:
        for company in companies:
            insert_job(db, job(company, company=company, hr_name=f"HR-{company}"))
            update_job_greeting(db, company, GREETING)
            update_job_status(db, company, status)
        db.execute("UPDATE jobs SET updated_at = ?", (LONG_AGO,))
        db.commit()


def config(path, **throttle_settings):
    return {
        "_db_path": path,
        "follow_up": {"enabled": True, "interval_hours": 48, "skip_weekends": False},
        "monitor": {"max_conversations_per_cycle": 5},
        "throttle": {"send_windows": [], "day_off_probability": 0, "daily_limit": 30, **throttle_settings},
    }


def statuses(path):
    with closing(get_db(path)) as db:
        return {row["id"]: row["status"] for row in db.execute("SELECT id, status FROM jobs")}


def actions(path, job_id):
    with closing(get_db(path)) as db:
        return [row["action"] for row in db.execute("SELECT action FROM history WHERE job_id = ? ORDER BY id", (job_id,))]


def test_replies_over_the_cycle_limit_are_recorded_and_get_no_follow_up(chat, path, monkeypatch):
    companies = [f"公司{number}" for number in range(8)]
    seed(path, companies)
    chat.chats = {company: [("me", GREETING), ("hr", "可以聊聊吗")] for company in companies[:7]}
    chat.chats[companies[7]] = [("me", GREETING)]
    handled = []
    monkeypatch.setattr(
        monitor, "_handle_conversation", lambda job, config, conversation: handled.append(job["id"]) or "reply_pending",
    )

    summary = monitor.monitor_and_send_resumes(config(path))

    assert handled == companies[:5]
    assert chat.sent == [(companies[7], FOLLOW_UP)]
    assert summary["follow_up"] == 1
    assert statuses(path) == {**dict.fromkeys(companies[:7], "replied"), companies[7]: "follow_up_sent"}

    # The two that did not fit are still handled afterwards.
    with closing(get_db(path)) as db:
        for company in handled:
            add_history(db, company, "replied", monitor._build_reply_detail(
                [{"sender": "hr", "text": "可以聊聊吗"}], "", conversation={"last_message": "可以聊聊吗"},
            ))
    handled.clear()
    monitor.monitor_and_send_resumes(config(path))
    assert handled == companies[5:7]


def test_reply_missing_from_the_chat_list_still_cancels_the_follow_up(chat, path):
    seed(path, ["未列出"])
    chat.chats = {"未列出": [("me", GREETING), ("hr", "方便明天面试吗")], "别家": [("system", "新岗位速递")]}
    chat.listed = ["别家"]

    monitor.monitor_and_send_resumes(config(path))

    assert chat.sent == []
    assert statuses(path) == {"未列出": "replied"}
    assert actions(path, "未列出") == ["hr_reply_detected"]
    assert chat.closed.count("未列出") == 1


def test_unidentified_message_rules_the_follow_up_out_once(chat, path):
    seed(path, ["甲"])
    chat.chats = {"甲": [("unknown", "岗位卡片"), ("me", GREETING), ("unknown", "看了你的简历")]}
    chat.listed = []

    assert monitor._check_follow_ups(config(path), None) == 0
    assert monitor._check_follow_ups(config(path), None) == 0

    assert chat.sent == []
    assert chat.opened == ["甲"]
    assert actions(path, "甲") == ["follow_up_skipped"]
    assert statuses(path) == {"甲": "sent"}


def test_unidentified_card_before_our_greeting_does_not_block_the_follow_up(chat, path):
    seed(path, ["甲"])
    chat.chats = {"甲": [("unknown", "岗位卡片"), ("me", GREETING), ("system", "已读")]}

    assert monitor._check_follow_ups(config(path), None) == 1
    assert chat.sent == [("甲", FOLLOW_UP)]


@pytest.mark.parametrize("messages", [[], [("unknown", "加载中")]])
def test_follow_up_needs_proof_that_our_greeting_is_in_the_chat(chat, path, messages):
    seed(path, ["甲"])
    chat.chats = {"甲": messages}

    assert monitor._check_follow_ups(config(path), None) == 0
    assert chat.sent == []
    # An empty page may simply have been slow, so only that case is tried again.
    assert actions(path, "甲") == ([] if not messages else ["follow_up_skipped"])


def test_follow_ups_and_greetings_share_one_daily_limit(chat, path, monkeypatch):
    companies = [f"公司{number}" for number in range(5)]
    seed(path, companies)
    chat.chats = {company: [("me", GREETING)] for company in companies}
    with closing(get_db(path)) as db:
        insert_job(db, job("今天已发"))
        add_history(db, "今天已发", "sent", GREETING)
        insert_job(db, job("排队"))
        update_job_greeting(db, "排队", GREETING)
        update_job_status(db, "排队", "ready")
    settings = config(path, daily_limit=3)

    assert monitor._check_follow_ups(settings, None) == 2

    with closing(get_db(path)) as db:
        assert count_sent_today(db) == 3
    monkeypatch.setattr(sender, "_send_greeting_once", lambda *args: pytest.fail("the daily limit is used up"))
    assert sender.send_greetings(settings, db_path=path) == 0
    assert settings["_workbench_send_report"]["stop_reason"] == "daily_limit"


@pytest.mark.parametrize("blocked", [
    {"day_off_probability": 1},
    {"send_windows": ["00:00-00:01"]},
    {"skip_weekends": True},
])
def test_follow_ups_respect_rest_days_and_send_hours(chat, path, set_clock, blocked):
    set_clock(datetime(2026, 12, 5, 12, tzinfo=SHANGHAI))  # Saturday
    seed(path, ["甲"])
    chat.chats = {"甲": [("me", GREETING)]}

    assert monitor._check_follow_ups(config(path, **blocked), None) == 0
    assert chat.opened == []


def test_reply_to_a_follow_up_is_noticed_but_our_own_follow_up_is_not(chat, path, monkeypatch):
    seed(path, ["甲"], status="follow_up_sent")
    with closing(get_db(path)) as db:
        add_history(db, "甲", "follow_up_sent", FOLLOW_UP)
    monkeypatch.setattr(monitor, "_handle_conversation", lambda *args: "reply_pending")

    for own_message in (("me", FOLLOW_UP), ("unknown", FOLLOW_UP), ("unknown", GREETING)):
        chat.chats = {"甲": [("me", GREETING), own_message]}
        assert monitor.check_replies(config(path)) == []
        assert statuses(path) == {"甲": "follow_up_sent"}

    chat.chats["甲"].append(("hr", "明天有空吗"))
    assert [item["job"]["id"] for item in monitor.check_replies(config(path))] == ["甲"]
    assert statuses(path) == {"甲": "replied"}


def test_marking_other_platforms_does_not_use_the_boss_quota(path):
    with closing(get_db(path)) as db:
        for platform in ("zhilian", "51job", "liepin", "shixiseng"):
            insert_job(db, job(platform, source_platform=platform))
        insert_job(db, job("boss"))
        add_history(db, "boss", "sent", GREETING)
        mark_external_jobs_sent(db, ["zhilian", "51job", "liepin", "shixiseng"], confirmed=True)

        assert count_sent_today(db) == 1
        assert count_sent_today(db, "zhilian") == 1
        assert get_funnel_stats(db, today=True)["发送"] == 5


def test_funnel_does_not_shrink_when_an_hr_declines(path):
    with closing(get_db(path)) as db:
        for job_id in ("婉拒", "已读", "放弃"):
            insert_job(db, job(job_id))
        for job_id in ("婉拒", "已读"):
            update_job_status(db, job_id, "sent")
            add_history(db, job_id, "sent", GREETING)
        update_job_status(db, "婉拒", "replied")
        before = get_funnel_stats(db)
        update_job_status(db, "婉拒", "rejected")
        add_history(db, "婉拒", "rejected", HR_REJECTED_DETAIL)
        after = get_funnel_stats(db)
        assert (before["人工确认"], before["发送"], before["回复"]) == (2, 2, 1)
        assert (after["人工确认"], after["发送"], after["回复"]) == (2, 2, 1)

        update_job_status(db, "放弃", "ready")
        reject_jobs(db, ["放弃"])
        gave_up = get_funnel_stats(db)
        assert (gave_up["发送"], gave_up["回复"], gave_up["拒绝"]) == (2, 1, 2)


def test_cli_reply_rate_uses_everything_that_was_sent(path, monkeypatch):
    with closing(get_db(path)) as db:
        for job_id, status in (("a", "sent"), ("b", "replied"), ("c", "needs_resume"), ("d", "follow_up_sent")):
            insert_job(db, job(job_id))
            update_job_status(db, job_id, status)
    for show in (tracker.show_status, tracker.show_dashboard):
        output = io.StringIO()
        monkeypatch.setattr(tracker, "console", Console(file=output, width=160))
        show(path)
        assert "回复率: 50.0%" in output.getvalue()


def test_rest_day_is_drawn_once_per_calendar_day(set_clock):
    decisions = []
    for day in range(2000):
        answers = set()
        for hour in (0, 9, 23):
            set_clock(datetime(2026, 1, 1, hour, tzinfo=SHANGHAI) + timedelta(days=day))
            answers.add(throttle.should_take_day_off(0.2))
        assert len(answers) == 1
        decisions.extend(answers)
        assert not throttle.should_take_day_off(0)
        assert throttle.should_take_day_off(1)
    assert 0.15 < sum(decisions) / len(decisions) < 0.25


def test_monitor_records_an_hr_rejection_as_an_answer(chat, path):
    seed(path, ["甲"], status="replied")
    chat.chats = {"甲": [("me", GREETING), ("hr", "抱歉，您不太合适，祝您求职顺利")]}
    tracked = {**job("甲", company="甲"), "status": "replied"}

    assert monitor._handle_conversation(tracked, config(path)) == "rejected"

    with closing(get_db(path)) as db:
        funnel = get_funnel_stats(db)
    assert (funnel["发送"], funnel["回复"], funnel["拒绝"]) == (0, 1, 1)
