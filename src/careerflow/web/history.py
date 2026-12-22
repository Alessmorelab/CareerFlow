"""CareerFlow history."""

import json
from contextlib import contextmanager

from bottle import HTTPResponse, request

from careerflow.application_store import count_news
from careerflow.browser.ownership import BrowserBusyError, browser_execution
from careerflow.browser.runtime import browser_config_context
from careerflow.db import (
    HISTORY_CATEGORIES,
    add_history,
    count_unresolved_monitor_items,
    get_active_platform_safety_lock,
    immediate_transaction,
    query_history,
    update_job_status,
)
from careerflow.redaction import redact_sensitive, sensitive_values
from careerflow.web.routing import route

# Why a confirmed reply was not sent, as shown to the user, with the HTTP status.
REPLY_NOT_SENT = {
    "outside_window": ("当前不在发送时间窗口内，没有发送。可以在 BOSS 里手动回复，再点“我已手动回复”。", 409),
    "unverifiable_suggestion": ("这条旧建议没有保存 HR 的原话，无法核对对话，没有发送。请打开聊天对话手动回复。", 409),
    "chat_not_found": ("没有在 BOSS 聊天列表里找到对应联系人，没有发送。", 404),
    "chat_unreadable": ("读不到聊天内容，没有发送。请先用“打开聊天对话”检查。", 502),
    "chat_changed": ("对话里最新的 HR 消息和这条建议对不上，没有发送。请先打开聊天对话查看，等下一轮监测生成新建议。", 409),
    "send_failed": ("没能发送这条消息。请先用“打开聊天对话”检查，再决定是否重发。", 502),
    "send_not_confirmed": (
        "已点击发送，但没能在对话里确认到这条消息。请先打开聊天对话检查：已发出就点“我已手动回复”，避免重复发送。",
        502,
    ),
}


class HistoryRoutes:
    @route("/api/history")
    def api_history(self):
        try:
            limit = min(self._integer_param("limit", 50, minimum=1), 200)
            offset = self._integer_param("offset", 0, minimum=0)
            category = request.params.get("category", "all")
            if category != "all" and category not in HISTORY_CATEGORIES:
                raise ValueError("history category 参数无效")
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

        db = self._get_web_db()
        try:
            with db:
                db.execute("BEGIN")
                items, total = query_history(
                    db,
                    category=category,
                    limit=limit,
                    offset=offset,
                    job_id=request.params.get("job_id"),
                    platform=request.params.get("platform"),
                    action=request.params.get("action"),
                    monitor_window=request.params.get("include_monitor_conversations", "").lower()
                    in {"1", "true", "yes"},
                )
            return self._json_response(
                {
                    "items": self._serialize_history_items(items),
                    "total": total,
                    "limit": limit,
                    "offset": offset,
                }
            )
        finally:
            db.close()

    @route("/api/history/unresolved-replies/count")
    def api_history_unresolved_replies_count(self):
        db = self._get_web_db()
        try:
            return self._json_response({"count": count_unresolved_monitor_items(db) + count_news(db)})
        finally:
            db.close()

    @contextmanager
    def _browser_execution(self):
        config = self._task_config()
        try:
            with browser_config_context(config), browser_execution():
                yield config
        except BrowserBusyError as exc:
            error = (
                "正在检查 HR 回复，通常几分钟内结束，请稍后再试（不需要停止监测）"
                if self._only_monitoring()
                else str(exc)
            )
            raise HTTPResponse(
                json.dumps({"error": error}, ensure_ascii=False),
                409,
                {"Content-Type": "application/json; charset=utf-8"},
            ) from None

    @route("/api/history/<history_id>/open-chat", method="POST")
    def api_history_open_chat(self, history_id):
        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
        with self._browser_execution() as config:
            db = self._get_web_db()
            try:
                row = db.execute(
                    """
					SELECT j.*
					FROM history h
					JOIN jobs j ON j.id = h.job_id
					WHERE h.id = ? AND j.deleted_at IS NULL
					""",
                    (history_id,),
                ).fetchone()
                if not row:
                    return self._json_response({"error": "监测记录或岗位不存在"}, 404)
                job = dict(row)
            finally:
                db.close()

            if str(job.get("source_platform") or "boss") != "boss":
                return self._json_response({"error": "该平台不支持聊天定位"}, 400)

            from careerflow.executor.monitor import MonitorRiskDetected, _open_conversation_from_chat_list

            try:
                target_id = _open_conversation_from_chat_list(
                    job,
                    config,
                    background=False,
                )
            except MonitorRiskDetected as exc:
                return self._json_response({"error": f"BOSS 页面出现风险提示：{exc.kind}"}, 409)
            if not target_id:
                return self._json_response({"error": "已打开 BOSS 聊天页，但没有找到对应联系人"}, 404)
            return self._json_response({"success": True, "message": "已定位到对应聊天对话"})

    @route("/api/history/<history_id>/prepare-reply", method="POST")
    def api_history_prepare_reply(self, history_id):
        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
        with self._browser_execution() as config:
            db = self._get_web_db()
            try:
                row = db.execute(
                    "SELECT h.id, h.job_id, h.action, j.source_platform FROM history h JOIN jobs j ON j.id = h.job_id WHERE h.id = ? AND j.deleted_at IS NULL",
                    (history_id,),
                ).fetchone()
                if not row:
                    return self._json_response({"error": "待处理记录不存在"}, 404)
                if row["source_platform"] != "boss":
                    return self._json_response({"error": "该平台不支持读取聊天回复"}, 403)
                if row["action"] != "hr_reply_detected":
                    return self._json_response({"error": "只能处理刚检测到的 HR 消息"}, 400)
                resolved = db.execute(
                    """
					SELECT 1 FROM history
					WHERE job_id = ? AND id > ?
					  AND action IN (
					    'reply_pending', 'needs_resume', 'resume_failed', 'resume_sent',
					    'reply_dismissed', 'replied', 'auto_replied', 'rejected'
					  )
					LIMIT 1
					""",
                    (row["job_id"], row["id"]),
                ).fetchone()
                if resolved:
                    return self._json_response({"success": True, "already_processed": True})
                job_id = str(row["job_id"])
            finally:
                db.close()

            from careerflow.executor.monitor import process_detected_reply

            summary = process_detected_reply(job_id, config)
            if summary.get("stop_reason"):
                return self._json_response({"error": "读取 BOSS 对话时触发安全停止", "summary": summary}, 409)
            processed = sum(
                int(summary.get(key, 0) or 0) for key in ("skipped", "pending", "needs_resume", "rejected", "replied")
            )
            if not processed and summary.get("failed"):
                return self._json_response(
                    {"error": "读取或处理对话失败，请先打开聊天对话检查", "summary": summary}, 502
                )
            if not processed:
                return self._json_response({"error": "没有找到对应的新 HR 对话，请先用“打开聊天对话”检查"}, 404)
            return self._json_response({"success": True, "summary": summary})

    @route("/api/history/<history_id>/reply", method="POST")
    def api_history_reply(self, history_id):
        """Resolve a suggestion: send it with ``send: true``, otherwise record a reply made on the platform."""
        body = request.json or {}
        message = str(body.get("message", "")).strip()
        if not message:
            return self._json_response({"error": "回复内容不能为空"}, 400)
        send = body.get("send", False)
        if not isinstance(send, bool):
            return self._json_response({"error": "send 必须是布尔值"}, 400)
        if send:
            return self._send_history_reply(history_id, message)
        with self.job_mutation_lock:
            return self._record_history_reply(history_id, message, sent=False)

    def _pending_reply(self, db, history_id):
        """Return the open suggestion, or the response that explains why it cannot be answered."""
        row = db.execute(
            "SELECT h.id, h.job_id, h.action, h.detail, j.source_platform FROM history h JOIN jobs j ON j.id = h.job_id WHERE h.id = ? AND j.deleted_at IS NULL",
            (history_id,),
        ).fetchone()
        if not row:
            return None, self._json_response({"error": "待回复记录不存在"}, 404)
        if row["source_platform"] != "boss":
            return None, self._json_response({"error": "该平台不支持监测消息操作"}, 403)
        if row["action"] != "reply_pending":
            return None, self._json_response({"error": "只能确认待回复记录"}, 400)
        latest_pending = db.execute(
            "SELECT MAX(id) AS id FROM history WHERE job_id = ? AND action = 'reply_pending'",
            (row["job_id"],),
        ).fetchone()
        if not latest_pending or int(latest_pending["id"] or 0) != int(row["id"]):
            return None, self._json_response({"error": "这条建议已不是最新一轮，请刷新后处理最新消息"}, 409)
        already_resolved = db.execute(
            """
			SELECT 1
			FROM history
			WHERE job_id = ?
			  AND id > ?
			  AND action IN ('reply_dismissed', 'replied', 'auto_replied')
			LIMIT 1
			""",
            (row["job_id"], row["id"]),
        ).fetchone()
        if already_resolved:
            return None, self._json_response(
                {"success": True, "already_resolved": True, "message": "这轮回复已处理。"}
            )
        return row, None

    def _send_history_reply(self, history_id, message):
        """Send a confirmed reply on BOSS and record it only once it shows up in the chat."""
        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
            # Answer invalid requests before waiting for or opening the browser.
            db = self._get_web_db()
            try:
                row, error = self._pending_reply(db, history_id)
            finally:
                db.close()
            if error is not None:
                return error

        with self._browser_execution() as config:
            # Checked again under the browser lock, so a second click cannot send twice.
            db = self._get_web_db()
            try:
                row, error = self._pending_reply(db, history_id)
                if error is not None:
                    return error
                job = dict(db.execute("SELECT * FROM jobs WHERE id = ?", (row["job_id"],)).fetchone())
                pending_detail = row["detail"]
                if get_active_platform_safety_lock(db):
                    return self._json_response({"error": "平台风险冷却尚未结束，未发送，请稍后再试"}, 409)
            finally:
                db.close()

            from careerflow.executor.monitor import MonitorRiskDetected, send_confirmed_reply

            try:
                outcome = send_confirmed_reply(job, pending_detail, message, config)
            except MonitorRiskDetected as exc:
                return self._json_response({"error": f"BOSS 页面出现风险提示，未确认发送：{exc.kind}"}, 409)
            if outcome == "sent":
                with self.job_mutation_lock:
                    return self._record_history_reply(history_id, message, sent=True)
            if outcome == "already_replied":
                return self._json_response(
                    {
                        "success": True,
                        "already_resolved": True,
                        "message": "你已经在 BOSS 里回复过这轮消息，没有重复发送。",
                    }
                )
            return self._json_response({"error": REPLY_NOT_SENT[outcome][0], "code": outcome}, REPLY_NOT_SENT[outcome][1])

    def _record_history_reply(self, history_id, message, *, sent):
        db = self._get_web_db()
        try:
            with immediate_transaction(db):
                row, error = self._pending_reply(db, history_id)
                if error is not None:
                    return error

                from careerflow.executor.monitor import _build_reply_resolution_detail

                add_history(
                    db,
                    row["job_id"],
                    "replied",
                    _build_reply_resolution_detail(
                        "replied.v1",
                        "Web Dashboard 确认并发送" if sent else "Web Dashboard 记录已手动回复",
                        row["detail"],
                        message,
                        int(row["id"]),
                    ),
                    commit=False,
                )
                update_job_status(db, row["job_id"], "replied", commit=False)
                return self._json_response(
                    {
                        "success": True,
                        "sent": sent,
                        "message": "回复已发送。" if sent else "已记录为手动回复，CareerFlow 没有发送消息。",
                    }
                )
        finally:
            db.close()

    @route("/api/history/<history_id>/dismiss", method="POST")
    def api_history_dismiss(self, history_id):
        with self.job_mutation_lock:
            return self._api_history_dismiss_locked(history_id)

    def _api_history_dismiss_locked(self, history_id):
        db = self._get_web_db()
        try:
            with immediate_transaction(db):
                row = db.execute(
                    "SELECT h.id, h.job_id, h.action, h.detail, j.source_platform FROM history h JOIN jobs j ON j.id = h.job_id WHERE h.id = ? AND j.deleted_at IS NULL",
                    (history_id,),
                ).fetchone()
                if not row:
                    return self._json_response({"error": "待回复记录不存在"}, 404)
                if row["source_platform"] != "boss":
                    return self._json_response({"error": "该平台不支持监测消息操作"}, 403)
                if row["action"] != "reply_pending":
                    return self._json_response({"error": "只能放弃待回复记录"}, 400)
                latest_pending = db.execute(
                    "SELECT MAX(id) AS id FROM history WHERE job_id = ? AND action = 'reply_pending'",
                    (row["job_id"],),
                ).fetchone()
                if not latest_pending or int(latest_pending["id"] or 0) != int(row["id"]):
                    return self._json_response({"error": "这条建议已不是最新一轮，请刷新后处理最新消息"}, 409)
                already_resolved = db.execute(
                    """
					SELECT 1
					FROM history
					WHERE job_id = ?
					  AND id > ?
					  AND action IN ('reply_dismissed', 'replied', 'auto_replied')
					LIMIT 1
					""",
                    (row["job_id"], row["id"]),
                ).fetchone()
                if already_resolved:
                    return self._json_response(
                        {"success": True, "already_resolved": True, "message": "这轮回复已处理。"}
                    )

                from careerflow.executor.monitor import _build_reply_resolution_detail

                add_history(
                    db,
                    row["job_id"],
                    "reply_dismissed",
                    _build_reply_resolution_detail(
                        "reply_dismissed.v1",
                        "Web Dashboard 放弃回复建议",
                        row["detail"],
                        pending_history_id=int(row["id"]),
                    ),
                    commit=False,
                )
                return self._json_response({"success": True})
        finally:
            db.close()

    @route("/api/history/<history_id>/resume-retry", method="POST")
    def api_history_resume_retry(self, history_id):
        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
        db = self._get_web_db()
        try:
            row = db.execute(
                "SELECT id, job_id, action, detail FROM history WHERE id = ?",
                (history_id,),
            ).fetchone()
            if not row:
                return self._json_response({"error": "简历失败记录不存在"}, 404)
            if row["action"] != "resume_failed":
                return self._json_response({"error": "只能重试简历生成失败记录"}, 400)

            job = db.execute(
                "SELECT * FROM jobs WHERE id = ? AND deleted_at IS NULL",
                (row["job_id"],),
            ).fetchone()
            if not job:
                return self._json_response({"error": "对应岗位不存在或已删除"}, 404)

            if job["source_platform"] != "boss":
                return self._json_response({"error": "该平台不支持定制简历投递流程"}, 403)

            from careerflow.ai.resume import generate_tailored_resume, get_last_resume_failure_reason

            with self._browser_execution() as config:
                resume_path = generate_tailored_resume(job["id"], config)

            if not resume_path:
                reason = redact_sensitive(
                    get_last_resume_failure_reason(job["id"]) or "定制简历生成失败，未获得更具体的错误信息",
                    sensitive_values(config),
                )
                add_history(
                    db,
                    job["id"],
                    "resume_failed",
                    json.dumps(
                        {
                            "schema": "resume_failed.v2",
                            "system_reason": reason,
                            "hr_question": "",
                            "conversation_tail": [],
                        },
                        ensure_ascii=False,
                    ),
                )
                return self._json_response({"error": reason}, 400)

            current_status = str(job["status"] or "").strip()
            if current_status not in {"replied", "resume_sent", "needs_resume", "follow_up_sent"}:
                update_job_status(db, job["id"], "needs_resume")
            history_detail = json.dumps(
                {
                    "schema": "needs_resume.v1",
                    "message": f"Web Dashboard 重试生成定制简历成功，待手动发送: {resume_path}",
                    "resume_path": str(resume_path),
                },
                ensure_ascii=False,
            )
            add_history(db, job["id"], "needs_resume", history_detail)
            return self._json_response({"success": True, "resume_path": str(resume_path)})
        finally:
            db.close()

    @route("/api/history/<history_id>/resume-dismiss", method="POST")
    def api_history_resume_dismiss(self, history_id):
        db = self._get_web_db()
        try:
            row = db.execute(
                "SELECT h.id, h.job_id, h.action, j.source_platform FROM history h JOIN jobs j ON j.id = h.job_id WHERE h.id = ? AND j.deleted_at IS NULL",
                (history_id,),
            ).fetchone()
            if not row:
                return self._json_response({"error": "简历失败记录不存在"}, 404)
            if row["source_platform"] != "boss":
                return self._json_response({"error": "该平台不支持监测消息操作"}, 403)
            if row["action"] != "resume_failed":
                return self._json_response({"error": "只能忽略简历生成失败记录"}, 400)

            add_history(
                db,
                row["job_id"],
                "resume_failed_dismissed",
                json.dumps(
                    {"schema": "resume_failed_dismissed.v1", "message": "Web Dashboard 忽略简历生成失败记录"},
                    ensure_ascii=False,
                ),
            )
            return self._json_response({"success": True})
        finally:
            db.close()
