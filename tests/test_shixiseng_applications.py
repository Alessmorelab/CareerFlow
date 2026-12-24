"""Applications on 实习僧 against a scripted site; nothing here reaches a real account."""

import json
import shutil
import subprocess
from contextlib import closing
from pathlib import Path
from threading import Event
from unittest.mock import patch

import pytest
from contract_support import job as fixture_job

from careerflow import application_store
from careerflow.collection.base import CollectionError
from careerflow.config import save_config
from careerflow.db import (
    HR_REJECTED_DETAIL,
    count_sent_today,
    get_active_platform_safety_lock,
    get_db,
    get_funnel_stats,
    insert_job,
    set_platform_safety_lock,
)
from careerflow.executor import shixiseng as site

BASE = "https://www.shixiseng.com/intern/"
ALL_DAY = ["00:00-23:59"]
RESUME = "我的在线简历"


class InstantEvent(Event):
    def wait(self, timeout=None):
        return self.is_set()


@pytest.fixture(autouse=True)
def no_delays(monkeypatch):
    monkeypatch.setattr(site.time, "sleep", lambda _seconds: None)
    monkeypatch.setattr("careerflow.throttle.random.random", lambda: 1.0)


@pytest.fixture
def db_path(tmp_path):
    return tmp_path / "jobs.db"


def config(*names, **throttle):
    return {
        "profile": {"allow_internship": True},
        "throttle": {"send_windows": [], "day_off_probability": 0, **throttle},
        "_workbench_job_ids": [f"shixiseng:inn_{name}" for name in names],
        "_workbench_stop_event": InstantEvent(),
    }


def add_jobs(db_path, *names, status="approved", **fields):
    with closing(get_db(db_path)) as db:
        for name in names:
            insert_job(db, fixture_job(
                f"shixiseng:inn_{name}", title=f"岗位{name}", source_platform="shixiseng", source_job_id=f"inn_{name}",
                url=f"{BASE}inn_{name}", **fields,
            ))
            db.execute("UPDATE jobs SET status = ? WHERE id = ?", (status, f"shixiseng:inn_{name}"))
        db.commit()


def jobs(db_path):
    with closing(get_db(db_path)) as db:
        return {
            row["source_job_id"].removeprefix("inn_"): dict(row)
            for row in db.execute("SELECT * FROM jobs WHERE source_platform = 'shixiseng'")
        }


def history(db_path, name):
    with closing(get_db(db_path)) as db:
        rows = db.execute("SELECT action, detail FROM history WHERE job_id = ? ORDER BY id", (f"shixiseng:inn_{name}",))
        return [tuple(row) for row in rows]


class FakeSite:
    """One browser with one page at a time. ``behaviour`` maps a job to what its page does."""

    def __init__(self, **behaviour):
        self.behaviour = behaviour
        self.logged_in = True
        self.visited, self.open_tabs, self.confirmed = [], set(), []
        self.applied = {name for name, kind in behaviour.items() if kind == "applied"}
        self.on_read = None

    # browser module
    def new_tab(self, url, background=False):
        assert url == "about:blank" and background
        self.open_tabs.add("tab")
        return "tab"

    def close_tab(self, tab):
        self.open_tabs.remove(tab)

    def navigate(self, tab, url):
        self.visited.append(url)
        self.name = url.rsplit("inn_", 1)[-1]
        self.dialog = self.after = None
        self.fields = {"到岗时间": "一周内", "实习时长": "3个月以内", "每周出勤": "1天"}
        self.menu = None
        return True

    def wait_for_load(self, tab, timeout):
        return True

    # page
    @property
    def kind(self):
        return self.behaviour.get(self.name, "ok")

    def label(self):
        if self.name in self.applied:
            return "已投递"
        return {"closed": "当前职位已下线", "reserve": "预约投递", "no_button": ""}.get(self.kind, "投个简历")

    def evaluate(self, tab, script, timeout):
        assert tab in self.open_tabs
        if self.on_read:
            self.on_read(self, script)
        if self.kind == "blocked":
            return {"risk": "blocked"}
        if script == site.READ_JOB:
            return {"url": f"{BASE}inn_{self.name}", "loggedIn": self.logged_in, "label": self.label()}
        if script == site.OPEN_DIALOG:
            self.dialog = self.kind if self.kind in {"outside", "incomplete", "message", "toast", "silent"} else "form"
            return {"clicked": True}
        if script == site.CONFIRM:
            assert self.dialog == "form"
            self.confirmed.append(self.name)
            self.after = self.kind
            if self.kind in {"ok", "recommend", "late"}:
                self.applied.add(self.name)
            return {"clicked": True}
        if script == site.READ_DIALOG:
            return self.read_dialog()
        for label in self.fields:
            if script == site._open_field(label):
                self.menu = label
                return {"clicked": True}
        for _, values in site.APPLY_FIELDS.values():
            for value in values:
                if self.menu and script == site._choose_option(value):
                    if self.kind != "stubborn":
                        self.fields[self.menu] = value
                    return {"clicked": True}
        raise AssertionError(f"unexpected script: {script[-200:]}")

    def read_dialog(self):
        page = {
            "opened": [], "label": "投个简历", "dialog": None, "incomplete": False, "message": "", "toast": "",
            "result": None, "recommended": False,
        }
        if self.after == "recommend":
            return {**page, "recommended": True}
        if self.after == "ok":
            return {**page, "label": "已投递", "result": {"title": "投递成功", "tip": ""}}
        if self.after == "refused":
            return {**page, "result": {"title": "投递失败", "tip": "今日投递次数已达上限"}}
        if self.after == "risk":
            return {"risk": "blocked"}
        if self.after:  # "late" and "lost" show nothing at all
            return page
        return {
            **page,
            **{
                "form": {"dialog": {"resumes": [{"name": "附件简历", "chosen": False}, {"name": RESUME, "chosen": True}],
                                    "fields": dict(self.fields)}},
                "outside": {"opened": ["https://company.example/apply"]},
                "incomplete": {"incomplete": True},
                "message": {"message": "友情提示 请先完善求职意向 去完善"},
                "toast": {"toast": "操作太快了"},
                "silent": {},
            }[self.dialog],
        }


def submit(db_path, fake, settings):
    report = site.submit_applications(settings, db_path=db_path, runtime=fake)
    assert not fake.open_tabs
    return report


# --- submitting -----------------------------------------------------------------------


@pytest.mark.parametrize("kind", ["ok", "recommend", "late"])
def test_a_confirmed_job_is_submitted_once_and_recorded(db_path, kind):
    add_jobs(db_path, "a")
    fake = FakeSite(a=kind)
    report = submit(db_path, fake, config("a"))
    assert fake.confirmed == ["a"]
    assert (report["sent_count"], report["failed_count"], report["deferred_count"]) == (1, 0, 0)
    assert report["stop_reason"] is None
    assert jobs(db_path)["a"]["status"] == "sent"
    [(action, detail)] = history(db_path, "a")
    assert action == "sent"
    assert detail == f"简历：{RESUME}，到岗时间 一周内，实习时长 3个月以内，每周出勤 1天"


def test_only_explicitly_confirmed_internships_are_submitted(db_path):
    add_jobs(db_path, "a", "unselected")
    add_jobs(db_path, "ready", status="ready")
    with closing(get_db(db_path)) as db:
        insert_job(db, fixture_job("boss-job"))
        db.execute("UPDATE jobs SET status = 'approved' WHERE id = 'boss-job'")
        db.commit()
    fake = FakeSite()
    settings = config("a", "ready")
    settings["_workbench_job_ids"].append("boss-job")
    report = submit(db_path, fake, settings)
    assert fake.confirmed == ["a"] and len(fake.visited) == 1
    assert (report["sent_count"], report["deferred_count"]) == (1, 2)
    assert submit(db_path, fake, config())["sent_count"] == 0
    assert fake.confirmed == ["a"]


def test_a_job_already_applied_for_is_recorded_without_opening_the_dialog(db_path):
    add_jobs(db_path, "a")
    fake = FakeSite(a="applied")
    report = submit(db_path, fake, config("a"))
    assert not fake.confirmed and fake.dialog is None
    assert report["sent_count"] == 1
    assert history(db_path, "a") == [("manual_sent", "实习僧显示这个岗位已经投递过")]


@pytest.mark.parametrize(("kind", "code", "words"), [
    ("closed", "job_page_unavailable", "已下线"),
    ("reserve", "manual_apply_required", "预约投递"),
    ("no_button", "selector_changed", "没有找到投递按钮"),
    ("outside", "manual_apply_required", "企业的网站"),
    ("incomplete", "resume_incomplete", "完善简历"),
    ("message", "manual_apply_required", "完善求职意向"),
    ("toast", "manual_apply_required", "操作太快了"),
    ("silent", "selector_changed", "没有出现选择简历的窗口"),
])
def test_a_job_that_cannot_be_submitted_says_why_and_the_next_one_continues(db_path, kind, code, words):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=10)
    fake = FakeSite(a=kind)
    report = submit(db_path, fake, config("a", "b"))
    assert fake.confirmed == ["b"]
    assert (report["sent_count"], report["failed_count"]) == (1, 1)
    row = jobs(db_path)["a"]
    assert (row["status"], row["last_error_code"]) == ("error", code)
    assert words in row["last_error"]
    assert history(db_path, "a")[-1] == ("error", row["last_error"])


class SlowSite(FakeSite):
    """Shows the button first; login, earlier applications and resumes arrive some reads later."""

    def __init__(self, *, resumes_arrive=True, **behaviour):
        super().__init__(**behaviour)
        self.resumes_arrive = resumes_arrive

    def navigate(self, tab, url):
        self.job_reads = self.dialog_reads = 0
        return super().navigate(tab, url)

    def evaluate(self, tab, script, timeout):
        raw = super().evaluate(tab, script, timeout)
        if script == site.READ_JOB:
            self.job_reads += 1
            if self.job_reads <= 12:
                return {**raw, "loggedIn": False, "label": "投个简历"}
        if script == site.READ_DIALOG and raw.get("dialog"):
            self.dialog_reads += 1
            if self.dialog_reads <= 12 or not self.resumes_arrive:
                return {**raw, "dialog": {"resumes": [], "fields": {}}}
        return raw


def test_a_slow_site_is_waited_for_instead_of_misread(db_path):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=10)
    fake = SlowSite(a="late")
    fake.applied.add("b")
    report = submit(db_path, fake, config("a", "b"))
    assert fake.confirmed == ["a"]
    assert (report["sent_count"], report["failed_count"], report["stop_reason"]) == (2, 0, None)
    assert RESUME in history(db_path, "a")[-1][1]
    assert history(db_path, "b") == [("manual_sent", "实习僧显示这个岗位已经投递过")]


def test_nothing_is_submitted_when_the_resume_never_shows(db_path):
    add_jobs(db_path, "a")
    fake = SlowSite(resumes_arrive=False)
    submit(db_path, fake, config("a"))
    assert not fake.confirmed
    assert jobs(db_path)["a"]["last_error"] == "没能确认要投递哪份简历，没有投递。"


def test_a_refusal_shows_the_reason_of_the_site(db_path):
    add_jobs(db_path, "a")
    submit(db_path, FakeSite(a="refused"), config("a"))
    assert jobs(db_path)["a"]["last_error"] == "实习僧没有接受这次投递：今日投递次数已达上限"


@pytest.mark.parametrize("kind", ["lost", "risk"])
def test_an_unclear_outcome_is_never_reported_as_not_sent_or_clicked_again(db_path, kind):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=10)
    fake = FakeSite(a=kind)
    report = submit(db_path, fake, config("a", "b"))
    assert fake.confirmed.count("a") == 1
    row = jobs(db_path)["a"]
    assert (row["status"], row["last_error_code"]) == ("error", "delivery_unconfirmed")
    assert "没能确认结果" in row["last_error"]
    if kind == "risk":
        assert report["stop_reason"] == "persistent_risk_lock" and "b" not in fake.confirmed
        assert jobs(db_path)["b"]["status"] == "approved"


def test_a_stop_after_the_submit_click_still_records_the_outcome(db_path):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=10)
    settings = config("a", "b")
    fake = FakeSite()
    fake.on_read = lambda _, script: settings["_workbench_stop_event"].set() if script == site.CONFIRM else None
    report = submit(db_path, fake, settings)
    assert fake.confirmed == ["a"] and report["stop_reason"] == "stopped"
    assert (jobs(db_path)["a"]["status"], jobs(db_path)["b"]["status"]) == ("sent", "approved")


@pytest.mark.parametrize("script", ["READ_JOB", "OPEN_DIALOG", "READ_DIALOG"])
def test_a_stop_before_the_submit_click_submits_nothing(db_path, script):
    add_jobs(db_path, "a")
    settings = config("a")
    fake = FakeSite()
    wanted = getattr(site, script)
    fake.on_read = lambda _, current: settings["_workbench_stop_event"].set() if current == wanted else None
    report = submit(db_path, fake, settings)
    assert not fake.confirmed and report["stop_reason"] == "stopped" and report["deferred_count"] == 1
    assert jobs(db_path)["a"]["status"] == "approved"


def test_the_window_is_checked_again_right_before_the_submit_click(db_path):
    add_jobs(db_path, "a")
    fake = FakeSite()
    open_until_dialog = lambda *_args: fake.visited == [] or getattr(fake, "dialog", None) is None  # noqa: E731
    with patch.object(site.SendWindowChecker, "is_active", open_until_dialog):
        report = submit(db_path, fake, config("a"))
    assert not fake.confirmed and report["stop_reason"] == "outside_window"
    assert jobs(db_path)["a"]["status"] == "approved"


@pytest.mark.parametrize(("settings", "reason"), [
    ({"day_off_probability": 1}, "day_off"),
    ({"send_windows": ["00:00-00:01"], "skip_weekends": True}, "outside_window"),
])
def test_rest_days_and_send_windows_open_no_page(db_path, settings, reason):
    add_jobs(db_path, "a")
    fake = FakeSite()
    with patch.object(site.SendWindowChecker, "is_active", lambda *_: reason != "outside_window"):
        report = submit(db_path, fake, config("a", **settings))
    assert report["stop_reason"] == reason and report["deferred_count"] == 1 and not fake.visited
    assert jobs(db_path)["a"]["status"] == "approved"


def test_the_daily_limit_counts_this_platform_only(db_path):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=50)
    add_jobs(db_path, "earlier", status="sent")
    with closing(get_db(db_path)) as db:
        insert_job(db, fixture_job("boss-job"))
        db.executemany("INSERT INTO history(job_id, action) VALUES (?, 'sent')",
                       [("shixiseng:inn_earlier",), ("boss-job",), ("boss-job",)])
        db.commit()
    fake = FakeSite()
    report = submit(db_path, fake, config("a", "b", daily_limit=2))
    assert fake.confirmed == ["a"]
    assert (report["already_sent"], report["remaining_quota"], report["quota_deferred_count"]) == (1, 1, 1)
    assert report["stop_reason"] == "daily_limit"
    with closing(get_db(db_path)) as db:
        assert (count_sent_today(db, "shixiseng"), count_sent_today(db)) == (2, 2)


def test_a_missing_login_stops_the_batch_and_keeps_the_jobs_confirmed(db_path):
    add_jobs(db_path, "a", "b")
    fake = FakeSite()
    fake.logged_in = False
    report = submit(db_path, fake, config("a", "b"))
    assert report["stop_reason"] == "login_required" and len(fake.visited) == 1
    assert {row["status"] for row in jobs(db_path).values()} == {"approved"}


def test_a_blocked_page_locks_the_account_and_stops(db_path):
    add_jobs(db_path, "a", score=90)
    add_jobs(db_path, "b", score=10)
    fake = FakeSite(a="blocked")
    report = submit(db_path, fake, config("a", "b"))
    assert report["stop_reason"] == "blocked" and len(fake.visited) == 1 and not fake.confirmed
    with closing(get_db(db_path)) as db:
        assert get_active_platform_safety_lock(db)
    assert submit(db_path, fake, config("b"))["stop_reason"] == "persistent_risk_lock"
    assert len(fake.visited) == 1


def test_three_technical_failures_in_a_row_stop_the_batch(db_path):
    names = ["a", "b", "c", "d"]
    for index, name in enumerate(names):
        add_jobs(db_path, name, score=90 - index)
    fake = FakeSite(**dict.fromkeys(names, "silent"))
    report = submit(db_path, fake, config(*names))
    assert report["stop_reason"] == "consecutive_errors" and report["failed_count"] == 3
    assert jobs(db_path)["d"]["status"] == "approved"


def test_saved_answers_replace_what_the_site_filled_in(db_path):
    add_jobs(db_path, "a")
    settings = config("a")
    settings["platforms"] = {"shixiseng": {"apply": {
        "report_time": "2周内", "internship_time": "", "days": "5天", "unknown": "x",
    }}}
    assert site.apply_answers(settings) == {"到岗时间": "2周内", "每周出勤": "5天"}
    fake = FakeSite()
    submit(db_path, fake, settings)
    assert fake.fields == {"到岗时间": "2周内", "实习时长": "3个月以内", "每周出勤": "5天"}
    assert history(db_path, "a")[0][1].endswith("到岗时间 2周内，实习时长 3个月以内，每周出勤 5天")


def test_an_answer_that_does_not_stick_is_not_submitted(db_path):
    add_jobs(db_path, "a")
    settings = config("a")
    settings["platforms"] = {"shixiseng": {"apply": {"days": "5天"}}}
    fake = FakeSite(a="stubborn")
    submit(db_path, fake, settings)
    assert not fake.confirmed and "每周出勤" in jobs(db_path)["a"]["last_error"]


def test_a_link_to_another_job_is_not_opened(db_path):
    add_jobs(db_path, "a")
    with closing(get_db(db_path)) as db:
        db.execute("UPDATE jobs SET url = ?", (f"{BASE}inn_other",))
        db.commit()
    fake = FakeSite()
    submit(db_path, fake, config("a"))
    assert not fake.visited and jobs(db_path)["a"]["last_error_code"] == "invalid_job_url"


# --- progress ---------------------------------------------------------------------------


class RecordSite:
    """The application list. Rows of the previous tab stay for one read after a click."""

    def __init__(self, unread=0, **rows):
        self.rows = rows
        self.unread = unread
        self.details = {}
        self.risk = None
        self.logged_in = True
        self.clicked = []
        self.open_tabs = set()

    def new_tab(self, url, background=False):
        self.open_tabs.add("tab")
        return "tab"

    def close_tab(self, tab):
        self.open_tabs.remove(tab)

    def navigate(self, tab, url):
        self.url, self.active, self.shown, self.expanded = url, "delivered", "delivered", set()
        return True

    def wait_for_load(self, tab, timeout):
        return True

    def evaluate(self, tab, script, timeout):
        if self.risk:
            return {"risk": self.risk}
        if self.url == site.MESSAGES_URL:
            assert script == site.READ_UNREAD
            return {"ready": True, "unread": self.unread} if self.unread is not None else {"ready": False}
        if script == site.READ_PROGRESS:
            status, self.shown = self.shown, self.active
            rows = [
                {
                    "id": f"inn_{name}", "title": f"岗位{name}", "company": "示例公司", "city": "上海",
                    "time": "2026-12-20 09:30:00", "label": site.STATUS_LABELS[status],
                    "detail": self.details.get(name, "") if name in self.expanded else "",
                }
                for name, state in self.rows.items() if state == status
            ]
            return {"active": self.active, "loaded": status == self.active, "loggedIn": self.logged_in, "rows": rows}
        for status in site.STATUS_LABELS:
            if script == site._open_progress_tab(status):
                self.active = status
                self.clicked.append(status)
                return {"clicked": True}
        for name in self.rows:
            if script == site._open_progress_detail(f"inn_{name}"):
                self.expanded.add(name)
                return {"clicked": True}
        raise AssertionError(f"unexpected script: {script[-200:]}")


def check(db_path, fake):
    result = site.check_applications({"_workbench_stop_event": InstantEvent()}, db_path=db_path, runtime=fake)
    assert not fake.open_tabs
    return result


@pytest.mark.parametrize("failures, status", [(1, "completed"), (2, "page_timeout")])
def test_a_tab_that_never_loads_is_retried_once_after_a_reload(db_path, failures, status):
    class SlowSite(RecordSite):
        opened = 0

        def navigate(self, tab, url):
            self.opened += url == site.PROGRESS_URL
            return super().navigate(tab, url)

        def evaluate(self, tab, script, timeout):
            raw = super().evaluate(tab, script, timeout)
            if script == site.READ_PROGRESS and self.active == "checked" and self.opened <= failures:
                raw["loaded"] = False
            return raw

    fake = SlowSite(a="checked", b="reject")
    if status == "completed":
        assert check(db_path, fake)["total"] == 2
        assert fake.opened == 2
        return
    with pytest.raises(CollectionError) as error:
        check(db_path, fake)
    assert error.value.code == status
    assert "已查看" in error.value.message
    assert (fake.opened, applications(db_path)["items"], fake.open_tabs) == (2, [], set())


def applications(db_path):
    with closing(get_db(db_path)) as db:
        return application_store.list_applications(db, "shixiseng")


def test_the_first_check_fills_the_list_and_only_announces_what_needs_action(db_path):
    fake = RecordSite(unread=0, a="delivered", b="reject", c="notify", d="checked")
    fake.details["c"] = "面试时间：12月25日 14:00\n\n 面试地点：上海"
    result = check(db_path, fake)
    assert result["total"] == 4 and [row["source_job_id"] for row in result["news"]] == ["inn_c"]
    assert fake.clicked == ["checked", "undeter", "written", "notify", "reject", "employed"]
    listed = applications(db_path)
    assert listed["unseen_count"] == 1 and listed["checked_at"] and listed["error"] is None
    [first, *_] = listed["items"]
    assert (first["status_label"], first["detail"]) == ("通知面试", "面试时间：12月25日 14:00；面试地点：上海")
    assert first["applied_at"] == "2026-12-20 01:30:00"
    with closing(get_db(db_path)) as db:
        assert application_store.count_news(db) == 1


def test_later_changes_are_news_until_the_user_has_seen_them(db_path):
    fake = RecordSite(a="delivered", b="checked")
    check(db_path, fake)
    assert applications(db_path)["unseen_count"] == 0
    fake.rows["a"] = "checked"
    assert [row["status"] for row in check(db_path, fake)["news"]] == ["checked"]
    assert check(db_path, fake)["news"] == []
    assert applications(db_path)["unseen_count"] == 1
    with closing(get_db(db_path)) as db:
        application_store.mark_seen(db, "shixiseng")
        assert application_store.count_news(db) == 0
    fake.rows["a"] = "reject"
    assert len(check(db_path, fake)["news"]) == 1


def test_collected_jobs_follow_the_list_of_the_site(db_path):
    add_jobs(db_path, "ready", "passed", "interview", status="ready")
    add_jobs(db_path, "unclear", status="error")
    add_jobs(db_path, "seen", status="sent")
    add_jobs(db_path, "deleted", status="ready")
    with closing(get_db(db_path)) as db:
        db.execute("INSERT INTO history(job_id, action) VALUES ('shixiseng:inn_seen', 'sent')")
        db.execute("UPDATE jobs SET last_error = 'x', last_error_code = 'delivery_unconfirmed' WHERE status = 'error'")
        db.execute("UPDATE jobs SET deleted_at = CURRENT_TIMESTAMP WHERE id = 'shixiseng:inn_deleted'")
        db.commit()
    fake = RecordSite(ready="delivered", passed="reject", interview="notify", unclear="delivered", seen="checked",
                      deleted="reject", elsewhere="delivered")
    check(db_path, fake)
    rows = jobs(db_path)
    assert {name: row["status"] for name, row in rows.items()} == {
        "ready": "sent", "passed": "rejected", "interview": "replied", "unclear": "sent", "seen": "sent",
        "deleted": "ready",
    }
    assert rows["unclear"]["last_error"] is None
    assert history(db_path, "ready") == [("manual_sent", "平台投递记录显示已投递")]
    assert history(db_path, "passed")[-1] == ("rejected", HR_REJECTED_DETAIL)
    assert history(db_path, "seen")[-1] == ("application_progress", "已查看")
    assert history(db_path, "deleted") == []
    before = {name: history(db_path, name) for name in rows}
    check(db_path, fake)
    assert {name: history(db_path, name) for name in rows} == before
    with closing(get_db(db_path)) as db:
        stats = get_funnel_stats(db)
        assert (stats["发送"], stats["回复"]) == (5, 2)
        assert count_sent_today(db, "shixiseng") == 1  # the older applications belong to their own day


def test_new_messages_are_announced_until_seen(db_path):
    fake = RecordSite(unread=2)
    assert check(db_path, fake)["unread_messages"] == 2
    assert applications(db_path)["new_messages"] == 2
    with closing(get_db(db_path)) as db:
        application_store.mark_seen(db, "shixiseng")
    assert applications(db_path)["new_messages"] == 0
    check(db_path, fake)
    assert applications(db_path)["new_messages"] == 0
    fake.unread = 3
    check(db_path, fake)
    assert applications(db_path)["new_messages"] == 1
    fake.unread = 0
    check(db_path, fake)
    fake.unread = 1
    check(db_path, fake)
    assert applications(db_path)["new_messages"] == 1
    fake.unread = None  # the badge could not be read: keep what is known
    check(db_path, fake)
    assert applications(db_path)["unread_messages"] == 1


@pytest.mark.parametrize(("risk", "logged_in", "code"), [
    ("login_required", True, "login_required"), (None, False, "login_required"), ("blocked", True, "restricted_page"),
])
def test_a_failed_check_changes_nothing(db_path, risk, logged_in, code):
    fake = RecordSite(a="delivered")
    check(db_path, fake)
    fake.rows["a"], fake.risk, fake.logged_in = "notify", risk, logged_in
    with pytest.raises(CollectionError) as error:
        check(db_path, fake)
    assert error.value.code == code and not fake.open_tabs
    assert applications(db_path)["items"][0]["status"] == "delivered"


def test_a_safety_lock_prevents_a_check(db_path):
    with closing(get_db(db_path)) as db:
        set_platform_safety_lock(db, "captcha")
    fake = RecordSite()
    with pytest.raises(CollectionError):
        check(db_path, fake)
    assert not fake.clicked


# --- workbench --------------------------------------------------------------------------


def workbench_config(web, **extra):
    save_config({
        "profile": {"allow_internship": True}, "scoring": {"threshold": 0},
        "throttle": {"send_windows": [], "day_off_probability": 0}, **extra,
    }, web.config_path)


def test_delivery_needs_no_greeting_and_failed_jobs_can_be_retried(web):
    workbench_config(web, profile={"allow_internship": True, "ai_greeting_enabled": False, "fixed_greeting": ""})
    add_jobs(web.db_path, "a", status="ready")
    add_jobs(web.db_path, "failed", status="error")
    listed = web.request("/api/workbench").json()
    assert [job["source_job_id"] for job in listed["pending_confirmation"]] == ["inn_a"]
    assert [job["source_job_id"] for job in listed["send_errors"]] == ["inn_failed"]
    with patch.object(web.runner, "start", return_value={"id": "task"}) as start:
        response = web.request("/api/workbench/deliver", "POST", payload={"job_ids": ["shixiseng:inn_a"]})
        assert response.status == 200, response.json()
        response = web.request("/api/workbench/deliver", "POST",
                               payload={"job_ids": ["shixiseng:inn_failed"], "direct_send": True})
        assert response.status == 200, response.json()
        assert start.call_count == 2
    assert {row["status"] for row in jobs(web.db_path).values()} == {"approved"}


def test_a_mixed_batch_goes_to_the_right_sender_and_adds_up(web, monkeypatch):
    workbench_config(web)
    add_jobs(web.db_path, "a", status="ready")
    with closing(get_db(web.db_path)) as db:
        insert_job(db, fixture_job("boss-job"))
        db.execute("UPDATE jobs SET status = 'ready', greeting = '您好' WHERE id = 'boss-job'")
        db.commit()
    seen = {}

    def send_greetings(settings, force, db_path):
        seen["boss"] = settings["_workbench_job_ids"]
        settings["_workbench_send_report"] = {"requested_count": 1, "sent_count": 1, "daily_limit": 30}
        return 1

    def submit_applications(settings, db_path):
        seen["shixiseng"] = settings["_workbench_job_ids"]
        return {"requested_count": 1, "sent_count": 0, "failed_count": 0, "deferred_count": 1,
                "stop_reason": "login_required", "daily_limit": 30}

    monkeypatch.setattr("careerflow.executor.sender.send_greetings", send_greetings)
    monkeypatch.setattr(site, "submit_applications", submit_applications)
    response = web.request("/api/workbench/deliver", "POST",
                           payload={"job_ids": ["shixiseng:inn_a", "boss-job"], "direct_send": True})
    assert response.status == 200, response.json()
    web.runner.wait(timeout=5)
    task = web.runner.status()["last_task"]
    assert seen == {"boss": ["boss-job"], "shixiseng": ["shixiseng:inn_a"]}
    assert (task["metrics"]["send_requested"], task["metrics"]["send_success"], task["metrics"]["send_deferred"]) == (2, 1, 1)
    assert any("请先在 CareerFlow 连接的 Chrome 里登录实习僧" in str(line) for line in task["logs"])


def test_monitoring_checks_applications_without_depending_on_them(web, monkeypatch):
    workbench_config(web)
    add_jobs(web.db_path, "a", status="sent")
    rounds = []
    monkeypatch.setattr("careerflow.executor.monitor.monitor_and_send_resumes", lambda _config: rounds.append("boss") or {})

    def failing_check(_config, db_path):
        rounds.append("shixiseng")
        raise CollectionError("login_required", "请先登录")

    monkeypatch.setattr(site, "check_applications", failing_check)
    task = web.runner.start("monitor", {"monitor": {"interval": 1}})
    try:
        for _ in range(100):
            if any("没有更新实习僧投递进度" in str(line) for line in web.runner.status()["active"]["logs"]):
                break
            Event().wait(0.05)
        assert web.runner.status()["active"]["status"] == "running"
    finally:
        web.runner.stop(task["id"])
        web.runner.wait(timeout=5)
    assert rounds == ["boss", "shixiseng"]
    assert applications(web.db_path)["error"] == "请先登录"


@pytest.mark.parametrize(("platforms", "sent", "expected"), [
    ({}, None, {"boss"}),
    ({"shixiseng": {"enabled": True}}, None, {"boss", "shixiseng"}),
    ({"boss": {"enabled": False}, "shixiseng": {"enabled": True}}, None, {"shixiseng"}),
    ({"boss": {"enabled": False}}, "a", {"shixiseng"}),
])
def test_monitoring_follows_the_platforms_in_use(web, platforms, sent, expected):
    if sent:
        add_jobs(web.db_path, sent, status="sent")
    assert web.service._monitored_platforms({"platforms": platforms}) == expected


def test_progress_routes(web, monkeypatch):
    workbench_config(web)
    assert web.request("/api/applications").json()["items"] == []
    record = RecordSite(unread=1, a="notify")
    real_check = site.check_applications
    monkeypatch.setattr(site, "check_applications", lambda settings, db_path: real_check(
        {**settings, "_workbench_stop_event": InstantEvent()}, db_path=db_path, runtime=record))
    checked = web.request("/api/applications/check", "POST", payload={}).json()
    assert (checked["news_count"], checked["unseen_count"], checked["new_messages"]) == (1, 1, 1)
    assert web.request("/api/history/unresolved-replies/count").json()["count"] == 2
    assert web.request("/api/applications/seen", "POST", payload={}).json()["unseen_count"] == 0
    assert web.request("/api/history/unresolved-replies/count").json()["count"] == 0
    record.logged_in = False
    failed = web.request("/api/applications/check", "POST", payload={})
    assert failed.status == 409 and failed.json()["code"] == "login_required"
    listed = web.request("/api/applications").json()
    assert listed["error"] and len(listed["items"]) == 1


# --- page scripts -----------------------------------------------------------------------

JSDOM = Path(__file__).parents[1] / "src/careerflow/web/frontend/node_modules/jsdom"
DIALOG = """
<div class="top_deliver_btn"><div class="btn_warp"><div class="btn-box resume_apply com_res"> 投个简历 </div></div></div>
<div class="deliver-dialog-box"><div class="common-deliver">
  <div class="user-resume"><div class="user-resume__left">附件.pdf</div><div class="right-item__img"><img src="/radio.png"></div></div>
  <div class="user-resume"><div class="user-resume__left">在线简历</div><div class="right-item__img"><img src="/radio-choosed.png"></div></div>
  <div class="complete-info__item"><div class="complete-info__item-title">到岗时间：</div><input value="一周内"></div>
  <div class="complete-info__item"><div class="complete-info__item-title">每周出勤</div><input value="1天"></div>
  <div class="common-deliver__footer"><div class="btn">取消</div><div class="btn">确认投递</div></div>
</div></div>
<div class="el-select-dropdown__item" style="display:none">5天</div><div class="el-select-dropdown__item">5天</div>
<div class="deliver-result" style="display:none"><p class="result-text">投递失败</p></div>
<div class="recommend-result" style="display:none"><div class="btn">一键投递</div></div>
"""
RECORDS = """
<div class="logined">我</div><div class="el-tabs__item is-active" id="tab-notify">面试</div><div class="el-tabs__item" id="tab-reject">不合适</div>
<div class="delivered-intern-item" style="display:none"><a class="intern" href="https://www.shixiseng.com/intern/inn_old">旧</a></div>
<div class="delivered-intern-item"><a class="intern" href="https://www.shixiseng.com/intern/inn_a?pcm=x">数据实习生</a>
  <div class="com-name"><a>示例-公司</a> - 上海</div><div class="time">2026-12-20 09:30:00</div>
  <div class="del-btn"><span> 通知面试 </span></div>
  <div class="timeline-box"><div class="active-back">面试时间：14:00</div></div></div>
"""


def run_script(html, url, *scripts, resources=()):
    node = shutil.which("node")
    if not node or not JSDOM.exists():
        pytest.skip("node or jsdom is not installed")
    program = f"""
const {{JSDOM}} = require({json.dumps(str(JSDOM))});
const dom = new JSDOM({json.dumps(f"<title>实习僧</title><body>{html}</body>")}, {{url: {json.dumps(url)}, runScripts: 'outside-only'}});
const {{window}} = dom;
const hidden = el => {{ for (let e = el; e; e = e.parentElement) if (e.style?.display === 'none') return true; return false; }};
Object.defineProperty(window.HTMLElement.prototype, 'innerText', {{get() {{ return this.textContent; }}}});
window.Element.prototype.getClientRects = function () {{ return hidden(this) ? [] : [1]; }};
window.performance.getEntriesByType = () => {json.dumps([{"name": name, "responseEnd": 1} for name in resources])};
const clicks = [];
window.document.addEventListener('click', event => clicks.push(event.target.textContent.trim() || event.target.tagName), true);
window.addEventListener('load', () => {{
  const results = {json.dumps(scripts)}.map(script => window.eval(script));
  console.log(JSON.stringify({{results, clicks}}));
}});
"""
    done = subprocess.run([node, "-e", program], capture_output=True, text=True, encoding="utf-8", check=True, timeout=20)
    return json.loads(done.stdout)


def test_dialog_scripts_click_only_the_buttons_they_name():
    ran = run_script(
        DIALOG, f"{BASE}inn_a", site.READ_JOB, site.OPEN_DIALOG, site.READ_DIALOG, site._open_field("每周出勤"),
        site._choose_option("5天"), site._choose_option("4天"), site.CONFIRM,
    )
    job, opened, dialog, field, option, missing, confirmed = ran["results"]
    assert (job["label"], job["loggedIn"]) == ("投个简历", False)
    assert dialog["dialog"] == {
        "resumes": [{"name": "附件.pdf", "chosen": False}, {"name": "在线简历", "chosen": True}],
        "fields": {"到岗时间": "一周内", "每周出勤": "1天"},
    }
    assert dialog["result"] is None and dialog["recommended"] is False and dialog["opened"] == []
    assert [item["clicked"] for item in (opened, field, option, missing, confirmed)] == [True, True, True, False, True]
    assert ran["clicks"] == ["投个简历", "INPUT", "5天", "确认投递"]


@pytest.mark.parametrize("label", ["已投递", "当前职位已下线", "预约投递"])
def test_the_dialog_is_opened_only_from_the_plain_apply_button(label):
    ran = run_script(DIALOG.replace(" 投个简历 ", label), f"{BASE}inn_a", site.READ_JOB, site.OPEN_DIALOG)
    assert ran["results"][0]["label"] == label
    assert ran["results"][1]["clicked"] is False and ran["clicks"] == []


def test_after_submitting_nothing_in_the_recommendation_is_clicked():
    html = DIALOG.replace('<div class="recommend-result" style="display:none">', '<div class="recommend-result">')
    html = html.replace('<div class="deliver-dialog-box">', '<div class="deliver-dialog-box" style="display:none">')
    ran = run_script(html, f"{BASE}inn_a", site.READ_DIALOG, site.CONFIRM)
    assert ran["results"][0]["recommended"] is True and ran["results"][1]["clicked"] is False and ran["clicks"] == []


def test_record_scripts_read_rows_and_wait_for_the_list_request():
    listed = "https://resume.shixiseng.com/api/deliver/list?page=1&stype={}"
    page = run_script(RECORDS, site.PROGRESS_URL, site.READ_PROGRESS, site._open_progress_detail("inn_a"),
                      site._open_progress_tab("reject"), site._open_progress_tab("missing"),
                      resources=[listed.format("notify")])
    progress, detail, tab, missing = page["results"]
    assert (progress["active"], progress["loaded"], progress["loggedIn"]) == ("notify", True, True)
    assert progress["rows"] == [{
        "id": "inn_a", "title": "数据实习生", "company": "示例-公司", "city": "上海",
        "time": "2026-12-20 09:30:00", "label": "通知面试", "detail": "面试时间：14:00",
    }]
    assert (detail["clicked"], tab["clicked"], missing["clicked"]) == (True, True, False)
    waiting = run_script(RECORDS, site.PROGRESS_URL, site.READ_PROGRESS, resources=[listed.format("reject")])
    assert waiting["results"][0]["loaded"] is False
    assert run_script(RECORDS, f"{BASE}inn_a", site.READ_PROGRESS)["results"] == [{"risk": "unexpected_page"}]


@pytest.mark.parametrize(("dot", "more", "expected"), [("none", "none", 0), ("flex", "none", 7), ("none", "block", 100)])
def test_the_unread_badge_is_read_without_opening_the_chat(dot, more, expected):
    html = (f'<div class="fw-message"><div class="message_img"><div class="dot" style="display:{dot}"><span>7</span></div>'
            f'<div class="dot-img" style="display:{more}"></div></div></div>')
    resource = "https://www.shixiseng.com/proxy-prefix/api/deliver/v3.0/message/total/num?x=1"
    ran = run_script(html, site.MESSAGES_URL, site.READ_UNREAD, resources=[resource])
    assert ran["results"] == [{"ready": True, "unread": expected}] and ran["clicks"] == []
    assert run_script(html, site.MESSAGES_URL, site.READ_UNREAD)["results"] == [{"ready": False}]


def test_settings_page_offers_exactly_the_options_the_backend_accepts():
    """A label the backend does not know would be dropped without a word."""
    import re

    from careerflow.collection.platforms.shixiseng_browser import SHIXISENG_FILTER_OPTIONS
    from careerflow.executor.shixiseng import APPLY_FIELDS

    source = (Path(__file__).resolve().parents[1] / "src/careerflow/web/frontend/src/lib/shixiseng.ts").read_text(encoding="utf-8")
    filters, answers = source.split("export const SHIXISENG_APPLY_FIELDS")

    def offered(text):
        return {
            key: re.findall(r"'([^']+)'", options)
            for key, options in re.findall(r"key: '(\w+)'.*?options: \[([^\]]+)\]", text)
        }

    assert offered(filters) == {key: list(options) for key, options in SHIXISENG_FILTER_OPTIONS.items()}
    assert offered(answers) == {key: list(options) for key, (_, options) in APPLY_FIELDS.items()}
