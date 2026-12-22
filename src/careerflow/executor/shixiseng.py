"""Hand in confirmed applications on 实习僧 and read back how they are going.

The site has no greeting. Its job page has one button that opens a dialog, and a second
button in that dialog submits the resume stored on the site. Afterwards the site offers to
apply to more jobs in one go; nothing here ever touches that offer.
"""

from __future__ import annotations

import json
import random
import time
from contextlib import closing
from datetime import datetime, timedelta, timezone
from threading import Event

from careerflow import browser
from careerflow.application_store import IMPORTANT_STATUSES, STATUS_LABELS, known_statuses, record_check
from careerflow.collection.base import CollectionError
from careerflow.collection.platforms.shixiseng_browser import RISK_CHECK, SOURCE_HINT, job_url, read_page
from careerflow.config import DEFAULT_SEND_WINDOWS
from careerflow.db import (
    add_history,
    add_risk_event,
    configured_db_path,
    count_sent_today,
    get_db,
    immediate_transaction,
    update_job_last_error,
    update_job_status,
)
from careerflow.employment import internship_rejection
from careerflow.platform_safety import PlatformAccessGuard, PlatformSafetyStop
from careerflow.throttle import RequestThrottle, SendWindowChecker, should_take_day_off

PLATFORM = "shixiseng"
APPLY_LABEL = "投个简历"
APPLIED_LABEL = "已投递"
CLOSED_LABELS = ("当前职位已下线", "当前职位已删除")
PROGRESS_URL = "https://resume.shixiseng.com/my/delivered"
MESSAGES_URL = "https://www.shixiseng.com/interns"
MAX_CONSECUTIVE_ERRORS = 3
MAX_DETAILS_PER_CHECK = 5
SITE_TIME = timezone(timedelta(hours=8))
# What the dialog asks besides the resume. Empty settings keep what the site filled in.
APPLY_FIELDS = {
    "report_time": ("到岗时间", ("1周内", "2周内", "1个月内", "3个月内")),
    "internship_time": ("实习时长", ("3个月以内", "3-6个月", "6个月以上")),
    "days": ("每周出勤", ("1天", "2天", "3天", "4天", "5天", "6天")),
}

APPLY_HELPERS = r"""
const compact = el => text(el).replace(/\s+/g, '');
const applyButton = () => Array.from(document.querySelectorAll('.resume_apply, .del_apply, .reserdeiver')).find(visible);
const shown = selector => Array.from(document.querySelectorAll(selector)).find(visible);
const field = label => Array.from(document.querySelectorAll('.common-deliver .complete-info__item'))
  .find(item => visible(item) && compact(item.querySelector('.complete-info__item-title')).startsWith(label));
"""


def _script(body: str, *, host: str = "www.shixiseng.com") -> str:
    return "(() => {\n" + RISK_CHECK.replace("www.shixiseng.com", host) + APPLY_HELPERS + body + "\n})()"


READ_JOB = _script(r"""
const loggedIn = Array.from(document.querySelectorAll('.login-status .logined, .login-status.logined, .logined')).some(visible);
return {url: location.href, loggedIn, label: compact(applyButton())};
""")
# A job that is filled in elsewhere would open another site. Note the address instead.
OPEN_DIALOG = _script(r"""
const button = applyButton();
if (compact(button) !== '投个简历') return {clicked: false};
window.__careerflowOpened = [];
window.open = url => { window.__careerflowOpened.push(String(url || '')); return null; };
button.click();
return {clicked: true};
""")
READ_DIALOG = _script(r"""
const dialog = shown('.common-deliver');
const result = shown('.deliver-result');
return {
  opened: window.__careerflowOpened || [],
  label: compact(applyButton()),
  dialog: dialog ? {
    resumes: Array.from(dialog.querySelectorAll('.user-resume')).map(row => ({
      name: text(row.querySelector('.user-resume__left')),
      chosen: /radio-choosed/.test(row.querySelector('.right-item__img img')?.src || ''),
    })),
    fields: Object.fromEntries(Array.from(dialog.querySelectorAll('.complete-info__item')).map(item => [
      compact(item.querySelector('.complete-info__item-title')).replace(/[:：]$/, ''),
      item.querySelector('input')?.value || '',
    ])),
  } : null,
  incomplete: Boolean(shown('.can-not-deliver')),
  message: text(shown('.el-message-box')).replace(/\s+/g, ' ').slice(0, 200),
  toast: text(shown('.el-message')).slice(0, 200),
  result: result ? {title: text(result.querySelector('.result-text')), tip: text(result.querySelector('.result-tip')).slice(0, 200)} : null,
  recommended: Boolean(shown('.recommend-result')),
};
""")
CONFIRM = _script(r"""
const button = Array.from(document.querySelectorAll('.common-deliver .common-deliver__footer .btn'))
  .find(el => visible(el) && compact(el) === '确认投递');
if (!button) return {clicked: false};
button.click();
return {clicked: true};
""")


def _open_field(label: str) -> str:
    return _script(f"const input = field({json.dumps(label)})?.querySelector('input');" + r"""
if (!input) return {clicked: false};
input.click();
return {clicked: true};
""")


def _choose_option(value: str) -> str:
    return _script(f"const wanted = {json.dumps(value)};" + r"""
const option = Array.from(document.querySelectorAll('.el-select-dropdown__item')).find(el => visible(el) && compact(el) === wanted);
if (!option) return {clicked: false};
option.click();
return {clicked: true};
""")


PROGRESS_HOST = "resume.shixiseng.com"
READ_PROGRESS = _script(r"""
const active = (document.querySelector('.el-tabs__item.is-active')?.id || '').replace(/^tab-/, '');
// The rows of the previous tab stay on screen until the new list has arrived.
const loaded = performance.getEntriesByType('resource').some(entry => {
  const url = new URL(entry.name, location.href);
  return url.pathname.endsWith('/deliver/list') && url.searchParams.get('stype') === active && entry.responseEnd > 0
    && !(entry.responseStatus >= 400);
});
return {
  active, loaded,
  loggedIn: Array.from(document.querySelectorAll('.login-status .logined, .login-status.logined, .logined')).some(visible),
  rows: Array.from(document.querySelectorAll('.delivered-intern-item')).filter(visible).map(item => {
    const link = item.querySelector('a.intern');
    const company = text(item.querySelector('.com-name a'));
    return {
      id: (link?.href || '').match(/\/intern\/(inn_[A-Za-z0-9]{1,80})(?:[?#]|$)/)?.[1] || '',
      title: text(link), company,
      city: text(item.querySelector('.com-name')).slice(company.length).replace(/^\s*-\s*/, ''),
      time: text(item.querySelector('.time')), label: compact(item.querySelector('.del-btn')),
      detail: text(Array.from(item.querySelectorAll('.timeline-box .active-back')).find(visible)),
    };
  }),
};
""", host=PROGRESS_HOST)
READ_UNREAD = _script(r"""
const badge = document.querySelector('.fw-message .message_img');
const loaded = performance.getEntriesByType('resource').some(entry => /\/message\/total\/num\b/.test(entry.name) && entry.responseEnd > 0);
if (!badge || !loaded) return {ready: false};
const count = badge.querySelector('.dot');
if (Array.from(badge.querySelectorAll('.dot-img')).some(visible)) return {ready: true, unread: 100};
return {ready: true, unread: count && visible(count) ? Number(text(count)) || 0 : 0};
""")


def _open_progress_tab(status: str) -> str:
    return _script(f"const tab = document.getElementById({json.dumps('tab-' + status)});" + r"""
if (!tab || !visible(tab)) return {clicked: false};
tab.click();
return {clicked: true};
""", host=PROGRESS_HOST)


def _open_progress_detail(source_job_id: str) -> str:
    return _script(f"const wanted = {json.dumps('/intern/' + source_job_id)};" + r"""
const item = Array.from(document.querySelectorAll('.delivered-intern-item'))
  .find(row => visible(row) && (row.querySelector('a.intern')?.href || '').split(/[?#]/)[0].endsWith(wanted));
const button = item?.querySelector('.del-btn');
if (!button) return {clicked: false};
button.click();
return {clicked: true};
""", host=PROGRESS_HOST)


class _Stopped(Exception):
    """The user, or the end of the send window, ended the work before anything was submitted."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class _NotSent(Exception):
    """One application was not submitted, or its outcome is unknown."""

    def __init__(self, code: str, message: str, *, technical: bool = False) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.technical = technical


def apply_answers(config: dict) -> dict[str, str]:
    """Return the dialog answers the user saved, by the label the site shows."""
    platform = (config.get("platforms") or {}).get(PLATFORM) or {}
    saved = platform.get("apply") if isinstance(platform.get("apply"), dict) else {}
    return {
        label: str(saved.get(key)).strip()
        for key, (label, options) in APPLY_FIELDS.items()
        if str(saved.get(key) or "").strip() in options
    }


class _Page:
    """One tab on the site, closed again whatever happens."""

    def __init__(self, runtime, guard: PlatformAccessGuard, stop: Event) -> None:
        self.runtime, self.guard, self.stop = runtime, guard, stop
        self.tab = None

    def __enter__(self):
        self.tab = self.runtime.new_tab("about:blank", background=True)
        if not self.tab:
            raise CollectionError("browser_disconnected", "无法打开实习僧页面，请检查 Chrome 连接。")
        return self

    def __exit__(self, *_):
        self.runtime.close_tab(self.tab)

    def open(self, url: str, action: str, limit: int | None = None) -> None:
        self.guard.reserve(action, daily_limit=limit)
        if not self.runtime.navigate(self.tab, url) or not self.runtime.wait_for_load(self.tab, timeout=10):
            raise CollectionError("page_timeout", "实习僧页面没有加载完成。")

    def read(self, script: str) -> dict:
        return read_page(self.runtime, self.tab, script, self.guard)

    def wait_for(self, script: str, ready, *, seconds: float, stoppable: bool = True) -> dict | None:
        """Poll until ``ready`` accepts the page; return None when it never does."""
        for _ in range(max(int(seconds / 0.5), 1)):
            if not stoppable:
                time.sleep(0.5)
            elif self.stop.wait(0.5):
                raise _Stopped("stopped")
            try:
                raw = self.read(script)
            except CollectionError as exc:
                if exc.code in {"restricted_page", "login_required"}:
                    raise
                continue  # The page is still loading or is reloading itself.
            if ready(raw):
                return raw
        return None


def _unchanged(ready):
    """Accept a page only once ``ready`` holds for two reads in a row that say the same."""
    previous = None

    def accept(raw):
        nonlocal previous
        current = raw if ready(raw) else None
        same, previous = current is not None and current == previous, current
        return same

    return accept


def _submit(page: _Page, job: dict, answers: dict[str, str], *, browse: float, check_window) -> tuple[bool, str]:
    """Submit one application. Return (submitted now, what was submitted)."""
    identity = job_url(job.get("url"))
    if not identity or identity[0] != job.get("source_job_id"):
        raise _NotSent("invalid_job_url", "岗位链接不是实习僧的岗位页，没有投递。")
    page.open(identity[1], "job_page")
    if browse and page.stop.wait(browse):
        raise _Stopped("stopped")
    # The button is there before the site knows who is logged in and whether they applied.
    state = page.wait_for(READ_JOB, _unchanged(lambda raw: raw.get("label") and raw.get("loggedIn")), seconds=20)
    if state is None:
        if page.read(READ_JOB).get("loggedIn") is not True:
            raise CollectionError("login_required", SOURCE_HINT)
        raise _NotSent("selector_changed", "岗位页上没有找到投递按钮，没有投递。", technical=True)
    if job_url(state.get("url")) != identity:
        raise _NotSent("selector_changed", "打开的页面不是这个岗位，没有投递。", technical=True)
    label = state["label"]
    if label == APPLIED_LABEL:
        return False, "实习僧显示这个岗位已经投递过"
    if label in CLOSED_LABELS:
        raise _NotSent("job_page_unavailable", "岗位已下线或已删除，没有投递。")
    if label != APPLY_LABEL:
        raise _NotSent("manual_apply_required", f"这个岗位的按钮是“{label[:20]}”，需要你在实习僧手动处理。")

    if page.read(OPEN_DIALOG).get("clicked") is not True:
        raise _NotSent("selector_changed", "岗位页上的投递按钮变了，没有投递。", technical=True)
    # The dialog opens before its resumes and saved answers have arrived.
    form_ready = _unchanged(lambda raw: any(row.get("chosen") for row in (raw.get("dialog") or {}).get("resumes", [])))
    dialog = page.wait_for(
        READ_DIALOG,
        lambda raw: raw.get("opened") or raw.get("incomplete") or raw.get("message") or raw.get("toast") or form_ready(raw),
        seconds=20,
    )
    if dialog is None:
        if page.read(READ_DIALOG).get("dialog"):
            raise _NotSent("selector_changed", "没能确认要投递哪份简历，没有投递。", technical=True)
        raise _NotSent("selector_changed", "点击投递后没有出现选择简历的窗口，没有投递。", technical=True)
    if dialog.get("opened"):
        raise _NotSent("manual_apply_required", "这个岗位要到企业的网站填写，需要你手动投递。")
    if dialog.get("incomplete"):
        raise _NotSent("resume_incomplete", "实习僧提示简历必填信息没有填完，请先在实习僧完善简历。")
    if not dialog.get("dialog"):
        reason = dialog.get("message") or dialog.get("toast")
        raise _NotSent("manual_apply_required", f"实习僧提示：{reason}。没有投递，请手动处理。")

    for field_label, value in answers.items():
        if dialog["dialog"]["fields"].get(field_label) in {None, value}:
            continue  # Campus jobs do not ask these questions.
        page.read(_open_field(field_label))
        page.wait_for(_choose_option(value), lambda raw: raw.get("clicked"), seconds=4)
        dialog = page.wait_for(
            READ_DIALOG,
            lambda raw, name=field_label, wanted=value: (raw.get("dialog") or {}).get("fields", {}).get(name) == wanted,
            seconds=4,
        )
        if dialog is None:
            raise _NotSent("selector_changed", f"没能把“{field_label}”改成“{value}”，没有投递。", technical=True)

    resume = next((row["name"] for row in dialog["dialog"]["resumes"] if row.get("chosen") and row.get("name")), "")
    if not resume:
        raise _NotSent("selector_changed", "没能确认要投递哪份简历，没有投递。", technical=True)
    submitted = "，".join([f"简历：{resume}", *(f"{k} {v}" for k, v in dialog["dialog"]["fields"].items() if v)])
    if page.stop.is_set():
        raise _Stopped("stopped")
    check_window()
    if page.read(CONFIRM).get("clicked") is not True:
        raise _NotSent("selector_changed", "没有找到“确认投递”按钮，没有投递。", technical=True)

    # From here on the application may be in: find out even if a stop is requested, never report
    # it as simply not sent, and never click again.
    try:
        outcome = _wait_after_confirm(page)
        if outcome is None:
            page.open(identity[1], "job_page")
            applied = page.wait_for(READ_JOB, lambda raw: raw.get("label") == APPLIED_LABEL, seconds=20, stoppable=False)
            outcome = "sent" if applied else None
    except (CollectionError, PlatformSafetyStop):
        outcome = None
    if outcome == "sent":
        return True, submitted
    if outcome:
        raise _NotSent("rejected_by_site", f"实习僧没有接受这次投递：{outcome}")
    raise _NotSent(
        "delivery_unconfirmed",
        "已点击“确认投递”，但没能确认结果。请到实习僧的投递记录查看；重试时如果已经投过，不会重复投递。",
        technical=True,
    )


def _wait_after_confirm(page: _Page) -> str | None:
    """Return "sent", the site's reason for refusing, or None when neither is shown."""
    def finished(raw):
        return (
            raw.get("label") == APPLIED_LABEL or raw.get("recommended")
            or (raw.get("result") or {}).get("title") or raw.get("toast")
        )

    raw = page.wait_for(READ_DIALOG, finished, seconds=20, stoppable=False)
    if raw is None:
        return None
    title = (raw.get("result") or {}).get("title") or ""
    if raw.get("label") == APPLIED_LABEL or raw.get("recommended") or title == "投递成功":
        return "sent"
    return (raw.get("result") or {}).get("tip") or raw.get("toast") or title


def submit_applications(config: dict, *, db_path=None, runtime=browser) -> dict:
    """Submit the 实习僧 jobs the user has just confirmed and return a send report."""
    job_ids = [str(job_id) for job_id in config.get("_workbench_job_ids", []) if str(job_id)]
    throttle = config.get("throttle", {})
    stop = config.get("_workbench_stop_event")
    stop = stop if isinstance(stop, Event) else Event()
    log = config.get("_workbench_log") or (lambda _message: None)
    progress = config.get("_workbench_delivery_progress") or (lambda _current, _total: None)
    windows = SendWindowChecker(
        throttle.get("send_windows", list(DEFAULT_SEND_WINDOWS)), skip_weekends=throttle.get("skip_weekends") is True,
    )
    daily_limit = int(throttle.get("daily_limit", 30))
    report = {
        "requested_count": len(job_ids), "eligible_count": 0, "scheduled_count": 0, "attempted_count": 0,
        "sent_count": 0, "failed_count": 0, "deferred_count": len(job_ids), "quota_deferred_count": 0,
        "already_sent": 0, "daily_limit": daily_limit, "remaining_quota": 0, "stop_reason": None,
    }
    # Only an explicit selection may be submitted, never "whatever is ready".
    if not job_ids:
        return report

    def check_window():
        if not windows.is_active():
            raise _Stopped("outside_window")

    with closing(get_db(db_path or configured_db_path(config))) as db:
        guard = PlatformAccessGuard(db, config, "send", platform=PLATFORM)
        try:
            guard.ensure_unlocked()
            if should_take_day_off(throttle.get("day_off_probability", 0.05)):
                add_risk_event(db, "day_off", "随机休息日")
                raise _Stopped("day_off")
            check_window()
        except (PlatformSafetyStop, _Stopped) as exc:
            report["stop_reason"] = exc.reason
            return report

        placeholders = ",".join("?" for _ in job_ids)
        jobs = [dict(row) for row in db.execute(
            f"SELECT * FROM jobs WHERE id IN ({placeholders}) AND source_platform = ? AND status = 'approved' "
            "AND deleted_at IS NULL ORDER BY score DESC", (*job_ids, PLATFORM),
        )]
        blocked = [job for job in jobs if internship_rejection(job, config)]
        for job in blocked:
            log(f"跳过岗位：{job['title']}（{internship_rejection(job, config)}）")
        jobs = [job for job in jobs if job not in blocked]
        report["employment_blocked_ids"] = [str(job["id"]) for job in blocked]
        report["eligible_count"] = len(jobs)
        report["already_sent"] = count_sent_today(db, PLATFORM)
        report["remaining_quota"] = max(daily_limit - report["already_sent"], 0)
        scheduled = jobs[:report["remaining_quota"]]
        report["scheduled_count"] = len(scheduled)
        report["quota_deferred_count"] = len(jobs) - len(scheduled)
        if report["quota_deferred_count"]:
            report["stop_reason"] = "daily_limit"

        answers = apply_answers(config)
        interval = RequestThrottle(throttle.get("interval_min", 60), throttle.get("interval_max", 180))
        browse_range = throttle.get("browse_duration_min", 15), throttle.get("browse_duration_max", 30)
        errors_in_a_row = 0
        for index, job in enumerate(scheduled):
            name = f"{job['company']}｜{job['title']}"
            try:
                if report["attempted_count"]:
                    log(f"投递进度 {index + 1}/{len(scheduled)}\n等待投递：{name}")
                    if interval.wait(stop):
                        raise _Stopped("stopped")
                if stop.is_set():
                    raise _Stopped("stopped")
                check_window()
                current = db.execute("SELECT status FROM jobs WHERE id = ? AND deleted_at IS NULL", (job["id"],)).fetchone()
                if current is None or current["status"] != "approved":
                    continue
                log(f"投递进度 {index + 1}/{len(scheduled)}\n正在投递：{name}")
                browse = random.uniform(*browse_range) if throttle.get("browse_before_greet", True) else 0
                with _Page(runtime, guard, stop) as page:
                    submitted, detail = _submit(page, job, answers, browse=browse, check_window=check_window)
            except (_Stopped, PlatformSafetyStop) as exc:
                report["stop_reason"] = exc.reason
                break
            except CollectionError as exc:
                if exc.code in {"login_required", "restricted_page", "browser_disconnected"}:
                    # Not this job's fault: it stays confirmed and can be started again.
                    report["stop_reason"] = "blocked" if exc.code == "restricted_page" else exc.code
                    log(exc.message)
                    break
                failure = _NotSent(exc.code, f"{exc.message}没有投递。", technical=True)
            except _NotSent as exc:
                failure = exc
            else:
                failure = None

            report["attempted_count"] += 1
            interval.mark()
            if failure is None:
                errors_in_a_row = 0
                report["sent_count"] += 1
                with immediate_transaction(db):
                    update_job_status(db, job["id"], "sent", commit=False)
                    update_job_last_error(db, job["id"], "", commit=False)
                    add_history(db, job["id"], "sent" if submitted else "manual_sent", detail, commit=False)
                log(f"{'已投递' if submitted else '此前已投递'}：{name}（{detail}）")
            else:
                errors_in_a_row = errors_in_a_row + 1 if failure.technical else 0
                report["failed_count"] += 1
                with immediate_transaction(db):
                    update_job_status(db, job["id"], "error", commit=False)
                    update_job_last_error(db, job["id"], failure.message, failure.code, commit=False)
                    add_history(db, job["id"], "error", failure.message, commit=False)
                    add_risk_event(db, "send_error", f"实习僧 {failure.code}", commit=False)
                log(f"未投递：{name}（{failure.message}）")
            progress(index + 1, len(scheduled))
            if errors_in_a_row >= MAX_CONSECUTIVE_ERRORS:
                report["stop_reason"] = "consecutive_errors"
                break
        report["deferred_count"] = max(len(job_ids) - report["sent_count"] - report["failed_count"], 0)
    return report


def _site_time(value: str) -> str | None:
    """The site shows Beijing time; the database keeps UTC."""
    try:
        moment = datetime.strptime(value, "%Y-%m-%d %H:%M:%S").replace(tzinfo=SITE_TIME)
    except ValueError:
        return None
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")


def _open_progress(page: _Page) -> None:
    page.open(PROGRESS_URL, "progress", 100)
    if page.wait_for(READ_PROGRESS, lambda raw: raw.get("active") and raw.get("loggedIn"), seconds=20) is None:
        raise CollectionError("login_required", SOURCE_HINT)


def _read_status(page: _Page, status: str) -> list[dict]:
    """Read one tab. The site is slow at times and never repeats a failed request, so reload once."""
    for attempt in range(2):
        if attempt:
            _open_progress(page)
        if status != "delivered" and page.read(_open_progress_tab(status)).get("clicked") is not True:
            raise CollectionError("selector_changed", "实习僧投递记录页面的结构变了，没有更新进度。")
        rows = _wait_for_rows(page, status)
        if rows is not None:
            return rows
    raise CollectionError(
        "page_timeout", f"实习僧投递记录的“{STATUS_LABELS[status]}”一栏一直没有加载出来，请稍后再检查。"
    )


def _wait_for_rows(page: _Page, status: str) -> list[dict] | None:
    previous = object()

    def settled(raw):
        nonlocal previous
        rows = raw.get("rows")
        ready = (
            raw.get("active") == status and raw.get("loaded") is True and isinstance(rows, list)
            and all(row.get("label") in {STATUS_LABELS[status], ""} for row in rows)
        )
        current = [row.get("id") for row in rows] if ready else object()
        same, previous = current == previous, current
        return same

    raw = page.wait_for(READ_PROGRESS, settled, seconds=20)
    return [row for row in raw["rows"] if row.get("id")] if raw else None


def check_applications(config: dict, *, db_path=None, runtime=browser) -> dict:
    """Read the user's application list and unread message count. Sends nothing.

    Opening an interview or test notice shows its time and place, which also clears the
    unread mark of that one record on the site. Chats are never opened.
    """
    stop = config.get("_workbench_stop_event")
    stop = stop if isinstance(stop, Event) else Event()
    applications, unread = [], None
    with closing(get_db(db_path or configured_db_path(config))) as db:
        guard = PlatformAccessGuard(db, config, "monitor", platform=PLATFORM)
        known = known_statuses(db, PLATFORM)
        details_left = MAX_DETAILS_PER_CHECK
        try:
            guard.ensure_unlocked()
            with _Page(runtime, guard, stop) as page:
                _open_progress(page)
                for status in STATUS_LABELS:
                    for row in _read_status(page, status):
                        detail = ""
                        if status in IMPORTANT_STATUSES and known.get(row["id"]) != status and details_left:
                            details_left -= 1
                            detail = _read_notice(page, row["id"])
                        applications.append({
                            "source_job_id": row["id"], "title": row["title"], "company": row["company"],
                            "city": row["city"], "status": status, "detail": detail, "applied_at": _site_time(row["time"]),
                        })
                page.open(MESSAGES_URL, "progress", 100)
                raw = page.wait_for(READ_UNREAD, lambda raw: raw.get("ready"), seconds=8)
                unread = int(raw["unread"]) if raw else None
        except _Stopped:
            return {"status": "stopped", "news": [], "total": 0, "unread_messages": None}
        except PlatformSafetyStop as exc:
            raise CollectionError(exc.reason, "实习僧访问已达到当日页面额度，或仍处于安全暂停。") from None
        news = record_check(db, PLATFORM, applications, unread_messages=unread)
    return {"status": "completed", "news": news, "total": len(applications), "unread_messages": unread}


def _read_notice(page: _Page, source_job_id: str) -> str:
    """Read when and where a test or interview takes place, if the page shows it."""
    if page.read(_open_progress_detail(source_job_id)).get("clicked") is not True:
        return ""

    def detail_of(raw):
        return next((row.get("detail") for row in raw.get("rows", []) if row.get("id") == source_job_id), "")

    raw = page.wait_for(READ_PROGRESS, detail_of, seconds=5)
    return "；".join(line.strip() for line in detail_of(raw).splitlines() if line.strip())[:300] if raw else ""
