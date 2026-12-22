"""A confirmed reply is sent once, to the message it answers, and recorded only when it shows up."""

from contextlib import closing
import json

import pytest

from careerflow.browser.ownership import browser_execution
from careerflow.config import save_config
from careerflow.db import (
    add_history,
    count_sent_today,
    get_db,
    insert_job,
    set_platform_safety_lock,
    update_job_greeting,
    update_job_status,
)
from careerflow.executor import monitor
from contract_support import job
from fake_boss_chat import FakeBossChat

GREETING = "您好，我做过三年支付后端，想聊聊这个岗位。"
QUESTION = "方便说说支付项目吗"
ANSWER = "可以，我负责过清结算和对账。"


@pytest.fixture
def chat(web, monkeypatch):
    save_config({"throttle": {"send_windows": []}}, web.config_path)
    fake = FakeBossChat(monkeypatch)
    fake.chats = {"甲": [("me", GREETING), ("hr", QUESTION)]}
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("甲", company="甲", hr_name="HR-甲"))
        update_job_greeting(db, "甲", GREETING)
        update_job_status(db, "甲", "replied")
        messages = [{"sender": who, "text": text} for who, text in fake.chats["甲"]]
        add_history(db, "甲", "reply_pending", monitor._build_reply_detail(messages, "AI 建议"))
    return fake


def reply(web, **body):
    with closing(get_db(web.db_path)) as db:
        history_id = db.execute("SELECT MAX(id) FROM history WHERE action = 'reply_pending'").fetchone()[0]
    return web.request(f"/api/history/{history_id}/reply", "POST", payload={"message": ANSWER, **body})


def replies(web):
    with closing(get_db(web.db_path)) as db:
        rows = db.execute("SELECT detail FROM history WHERE action = 'replied' ORDER BY id").fetchall()
    return [json.loads(row["detail"]) for row in rows]


def test_confirmed_reply_is_sent_and_recorded_once(web, chat):
    first, second = reply(web, send=True), reply(web, send=True)

    assert first.status == 200
    assert first.json() == {"success": True, "sent": True, "message": "回复已发送。"}
    assert second.json()["already_resolved"] is True
    assert chat.sent == [("甲", ANSWER)]
    assert chat.closed == ["甲"]
    (record,) = replies(web)
    assert record["manual_reply"] == ANSWER
    assert record["note"] == "Web Dashboard 确认并发送"
    with closing(get_db(web.db_path)) as db:
        # The daily limit is about contacting new HRs, not about answering them.
        assert count_sent_today(db) == 0


@pytest.mark.parametrize("body", [{}, {"send": False}])
def test_reply_made_on_the_platform_is_only_recorded(web, chat, body):
    response = reply(web, **body)

    assert response.status == 200
    assert response.json()["sent"] is False
    assert "没有发送" in response.json()["message"]
    assert chat.opened == [] and chat.sent == []
    assert replies(web)[0]["note"] == "Web Dashboard 记录已手动回复"


def newer_message(chat):
    chat.chats["甲"].append(("hr", "算了，方便明天来面试吗"))


def another_hr_of_the_company(chat):
    chat.chats["甲"] = [("me", GREETING), ("hr", "我们在招测试")]


def another_chat_that_we_answered(chat):
    chat.chats["甲"] = [("me", GREETING), ("hr", "我们在招测试"), ("me", "暂时不考虑测试")]


def chat_with_only_our_greeting(chat):
    chat.chats["甲"] = [("me", GREETING)]


@pytest.mark.parametrize("change,status,code", [
    (newer_message, 409, "chat_changed"),
    (another_hr_of_the_company, 409, "chat_changed"),
    (another_chat_that_we_answered, 409, "chat_changed"),
    (chat_with_only_our_greeting, 409, "chat_changed"),
    (lambda chat: chat.chats.clear(), 404, "chat_not_found"),
    (lambda chat: chat.chats.update({"甲": []}), 502, "chat_unreadable"),
])
def test_reply_is_not_sent_unless_the_chat_matches_the_suggestion(web, chat, change, status, code):
    change(chat)

    response = reply(web, send=True)

    assert (response.status, response.json()["code"]) == (status, code)
    assert chat.sent == []
    assert replies(web) == []


def test_reply_already_made_on_boss_is_synced_instead_of_repeated(web, chat):
    chat.chats["甲"].append(("me", "可以的"))

    response = reply(web, send=True)

    assert response.status == 200
    assert response.json()["already_resolved"] is True
    assert chat.sent == []
    assert [record["manual_reply"] for record in replies(web)] == ["可以的"]


def test_unconfirmed_send_is_reported_and_leaves_the_suggestion_open(web, chat):
    chat.accepts_messages = False

    response = reply(web, send=True)

    assert (response.status, response.json()["code"]) == (502, "send_not_confirmed")
    assert replies(web) == []
    # The user can settle it after looking at the chat.
    assert reply(web).status == 200


def test_reply_respects_send_hours_safety_lock_and_old_suggestions(web, chat):
    save_config({"throttle": {"send_windows": ["00:00-00:01"]}}, web.config_path)
    from careerflow.throttle import SendWindowChecker

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(SendWindowChecker, "_current_minutes", staticmethod(lambda: 600))
        assert reply(web, send=True).json()["code"] == "outside_window"
    save_config({"throttle": {"send_windows": []}}, web.config_path)

    with closing(get_db(web.db_path)) as db:
        set_platform_safety_lock(db, "captcha", minutes=10)
    assert "冷却" in reply(web, send=True).json()["error"]
    with closing(get_db(web.db_path)) as db:
        db.execute("DELETE FROM platform_safety_state")
        db.commit()
        add_history(db, "甲", "reply_pending", "旧版纯文本建议")
    assert reply(web, send=True).json()["code"] == "unverifiable_suggestion"
    assert chat.opened == [] and chat.sent == []


def test_risk_page_and_busy_browser_stop_the_send(web, chat, monkeypatch):
    from threading import Event, Thread

    held, release = Event(), Event()

    def hold():
        with browser_execution():
            held.set()
            release.wait(5)

    thread = Thread(target=hold)
    thread.start()
    assert held.wait(5)
    try:
        assert reply(web, send=True).status == 409
    finally:
        release.set()
        thread.join(5)

    def risky(job, config, background=True):
        raise monitor.MonitorRiskDetected("captcha")

    monkeypatch.setattr(monitor, "_open_conversation_from_chat_list", risky)
    response = reply(web, send=True)
    assert response.status == 409 and "captcha" in response.json()["error"]
    assert chat.sent == [] and replies(web) == []


@pytest.mark.parametrize("body,status", [({"send": "yes"}, 400), ({"send": True, "message": "  "}, 400)])
def test_invalid_reply_requests_are_rejected(web, chat, body, status):
    assert reply(web, **body).status == status
    assert chat.opened == []
