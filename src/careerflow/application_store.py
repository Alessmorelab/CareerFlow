"""Applications as the recruiting site itself lists them, and what is new for the user."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from typing import Any

from careerflow.db import HR_REJECTED_DETAIL, immediate_transaction

STATUS_LABELS = {
    "delivered": "投递成功",
    "checked": "已查看",
    "undeter": "待定",
    "written": "通知笔试",
    "notify": "通知面试",
    "reject": "不合适",
    "employed": "已录用",
}
# News the user has to act on, even when it is older than the first check.
IMPORTANT_STATUSES = {"written", "notify", "employed"}
_SENT_STATUSES = {"sent", "replied", "resume_sent", "needs_resume", "follow_up_sent"}


def _was_sent(conn: sqlite3.Connection, job: sqlite3.Row) -> bool:
    return str(job["status"]) in _SENT_STATUSES or conn.execute(
        "SELECT 1 FROM history WHERE job_id = ? AND action IN ('sent', 'manual_sent') LIMIT 1", (job["id"],)
    ).fetchone() is not None


def _set_status(conn, job_id, status):
    conn.execute("UPDATE jobs SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?", (status, job_id))


def _update_job(conn, platform: str, row: dict[str, Any], *, changed: bool) -> None:
    """Carry the site's record over to the collected job, if there is one."""
    job = conn.execute(
        "SELECT id, status FROM jobs WHERE source_platform = ? AND source_job_id = ? AND deleted_at IS NULL",
        (platform, row["source_job_id"]),
    ).fetchone()
    if job is None:
        return
    if not _was_sent(conn, job):
        _set_status(conn, job["id"], "sent")
        conn.execute("UPDATE jobs SET last_error = NULL, last_error_code = NULL WHERE id = ?", (job["id"],))
        # Dated when it was sent, so an old application does not use up today's quota.
        conn.execute(
            "INSERT INTO history (job_id, action, detail, created_at) "
            "VALUES (?, 'manual_sent', ?, COALESCE(?, CURRENT_TIMESTAMP))",
            (job["id"], "平台投递记录显示已投递", row.get("applied_at")),
        )
    if not changed or row["status"] == "delivered":
        return
    if row["status"] == "reject":
        _set_status(conn, job["id"], "rejected")
        action, detail = "rejected", HR_REJECTED_DETAIL
    else:
        if row["status"] in IMPORTANT_STATUSES:
            _set_status(conn, job["id"], "replied")
        action = "application_progress"
        detail = "：".join(part for part in (STATUS_LABELS[row["status"]], row.get("detail")) if part)
    conn.execute("INSERT INTO history (job_id, action, detail) VALUES (?, ?, ?)", (job["id"], action, detail))


def known_statuses(conn: sqlite3.Connection, platform: str) -> dict[str, str]:
    rows = conn.execute("SELECT source_job_id, status FROM platform_applications WHERE platform = ?", (platform,))
    return {str(row["source_job_id"]): str(row["status"]) for row in rows}


def record_check(
    conn: sqlite3.Connection,
    platform: str,
    applications: Iterable[dict[str, Any]],
    *,
    unread_messages: int | None = None,
) -> list[dict[str, Any]]:
    """Save one complete check and return the applications whose status is news."""
    news = []
    with immediate_transaction(conn):
        state = conn.execute(
            "SELECT checked_at, unread_messages, acknowledged_messages FROM platform_application_state WHERE platform = ?",
            (platform,),
        ).fetchone()
        first_check = state is None or state["checked_at"] is None
        known = known_statuses(conn, platform)
        for row in applications:
            previous = known.get(row["source_job_id"])
            changed = previous != row["status"]
            is_news = changed and (
                row["status"] in IMPORTANT_STATUSES or (row["status"] != "delivered" and not first_check)
            )
            conn.execute(
                """INSERT INTO platform_applications
                       (platform, source_job_id, title, company, city, status, detail, applied_at, unseen)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT(platform, source_job_id) DO UPDATE SET
                       title = excluded.title, company = excluded.company, city = excluded.city,
                       applied_at = COALESCE(excluded.applied_at, applied_at),
                       detail = CASE WHEN status = excluded.status AND excluded.detail = '' THEN detail
                                     ELSE excluded.detail END,
                       unseen = CASE WHEN status = excluded.status THEN unseen ELSE excluded.unseen END,
                       updated_at = CASE WHEN status = excluded.status THEN updated_at ELSE CURRENT_TIMESTAMP END,
                       status = excluded.status""",
                (
                    platform, row["source_job_id"], row.get("title") or "", row.get("company") or "",
                    row.get("city") or "", row["status"], row.get("detail") or "", row.get("applied_at"), int(is_news),
                ),
            )
            _update_job(conn, platform, row, changed=changed)
            if is_news:
                news.append(row)
        if unread_messages is None and state is not None:
            unread_messages = state["unread_messages"]
        acknowledged = min(int(state["acknowledged_messages"]) if state else 0, unread_messages or 0)
        conn.execute(
            """INSERT INTO platform_application_state (platform, checked_at, unread_messages, acknowledged_messages, error)
               VALUES (?, CURRENT_TIMESTAMP, ?, ?, NULL)
               ON CONFLICT(platform) DO UPDATE SET checked_at = excluded.checked_at, error = NULL,
                   unread_messages = excluded.unread_messages, acknowledged_messages = excluded.acknowledged_messages""",
            (platform, unread_messages, acknowledged),
        )
    return news


def record_check_error(conn: sqlite3.Connection, platform: str, error: str) -> None:
    with conn:
        conn.execute(
            """INSERT INTO platform_application_state (platform, error) VALUES (?, ?)
               ON CONFLICT(platform) DO UPDATE SET error = excluded.error""",
            (platform, error),
        )


def _new_messages(state: dict[str, Any] | None) -> int:
    if not state:
        return 0
    return max(int(state["unread_messages"] or 0) - int(state["acknowledged_messages"] or 0), 0)


def list_applications(conn: sqlite3.Connection, platform: str) -> dict[str, Any]:
    rows = conn.execute(
        """SELECT a.source_job_id, a.title, a.company, a.city, a.status, a.detail, a.applied_at, a.updated_at,
                  a.unseen, j.id AS job_id
           FROM platform_applications a
           LEFT JOIN jobs j ON j.source_platform = a.platform AND j.source_job_id = a.source_job_id
               AND j.deleted_at IS NULL
           WHERE a.platform = ?
           ORDER BY a.unseen DESC, julianday(COALESCE(a.applied_at, a.updated_at)) DESC""",
        (platform,),
    ).fetchall()
    state = conn.execute("SELECT * FROM platform_application_state WHERE platform = ?", (platform,)).fetchone()
    state = dict(state) if state else None
    items = [
        {**dict(row), "unseen": bool(row["unseen"]), "status_label": STATUS_LABELS.get(row["status"], row["status"])}
        for row in rows
    ]
    return {
        "platform": platform,
        "items": items,
        "unseen_count": sum(item["unseen"] for item in items),
        "new_messages": _new_messages(state),
        "unread_messages": state["unread_messages"] if state else None,
        "checked_at": state["checked_at"] if state else None,
        "error": state["error"] if state else None,
    }


def count_news(conn: sqlite3.Connection) -> int:
    """Count status changes the user has not seen, plus one per platform with new messages."""
    unseen = conn.execute("SELECT COUNT(*) FROM platform_applications WHERE unseen = 1").fetchone()[0]
    states = conn.execute("SELECT unread_messages, acknowledged_messages FROM platform_application_state").fetchall()
    return int(unseen) + sum(_new_messages(dict(state)) > 0 for state in states)


def mark_seen(conn: sqlite3.Connection, platform: str) -> None:
    with conn:
        conn.execute("UPDATE platform_applications SET unseen = 0 WHERE platform = ?", (platform,))
        conn.execute(
            "UPDATE platform_application_state SET acknowledged_messages = COALESCE(unread_messages, 0) WHERE platform = ?",
            (platform,),
        )
