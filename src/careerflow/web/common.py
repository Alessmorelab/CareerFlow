"""CareerFlow common."""

import json

from bottle import response

from careerflow.collection.capabilities import PLATFORM_LABELS, platform_supports
from careerflow.config import load_config
from careerflow.db import (
    HISTORY_CATEGORIES,
    serialize_job,
)
from careerflow.employment import classify_employment, internship_rejection
from careerflow.redaction import redact_sensitive, sensitive_values


class CommonServices:
    def _json_response(self, data, status_code=200):
        """Return JSON response with proper headers."""
        if status_code >= 400 or isinstance(data, dict) and ("error" in data or "messages" in data):
            try:
                secrets = sensitive_values(
                    {**load_config(self.config_path), "_config_path": self.config_path, "_data_dir": self.data_dir}
                )
            except (OSError, ValueError):
                secrets = ()
            if isinstance(data, dict):
                data = dict(data)
                if isinstance(data.get("error"), str):
                    data["error"] = redact_sensitive(data["error"], secrets)
                if isinstance(data.get("messages"), list):
                    data["messages"] = [redact_sensitive(msg, secrets) for msg in data["messages"]]
        response.content_type = "application/json; charset=utf-8"
        response.status = status_code
        return json.dumps(data, ensure_ascii=False, default=str)

    def _serialize_history_items(self, items):
        """Map stored conversations to the history API's sender and category enums."""
        category_by_action = {
            action: category for category, actions in HISTORY_CATEGORIES.items() for action in actions
        }
        sender_by_action = {
            "reply_pending": "hr",
            "hr_reply_detected": "hr",
            "needs_resume": "hr",
            "resume_request": "hr",
            "sent": "me",
            "manual_sent": "me",
            "replied": "me",
            "resume_sent": "me",
            "auto_replied": "ai",
            "follow_up_sent": "ai",
        }
        senders = {"hr": "hr", "me": "me", "ai": "ai", "system": "system", "user": "me", "assistant": "ai"}
        serialized = []
        for item in items:
            record = dict(item)
            action = record.get("action")
            detail = record.get("detail")
            payload = {}
            if isinstance(detail, str) and detail.lstrip().startswith("{"):
                try:
                    parsed = json.loads(detail)
                except ValueError:
                    parsed = None
                if isinstance(parsed, dict):
                    payload = parsed
                    record["detail_payload"] = payload
            sender = sender_by_action.get(action, "system")
            created_at = record.get("created_at")
            tail = payload.get("messages") or payload.get("conversation_tail") or []
            messages = (
                [
                    {
                        "sender": senders.get(str(message.get("sender") or "").lower(), "system"),
                        "text": str(message.get("text") or ""),
                        "timestamp": message.get("timestamp") or created_at,
                    }
                    for message in tail
                    if isinstance(message, dict)
                ]
                if isinstance(tail, list)
                else []
            )
            if not messages:
                fallback = (
                    payload.get("hr_question") or payload.get("manual_reply") or payload.get("system_reason") or detail
                )
                if fallback:
                    messages.append({"sender": sender, "text": str(fallback), "timestamp": created_at})
            suggestion = payload.get("ai_suggestion") or payload.get("ai_reply")
            if suggestion and action == "reply_pending":
                messages.append({"sender": "ai", "text": str(suggestion), "timestamp": created_at})
            record.update(
                category=category_by_action.get(action, "all"),
                sender=sender,
                messages=messages,
                job_title=record.get("title"),
                platform=record.get("source_platform") or "boss",
                resolved=bool(record.get("resolved")),
            )
            serialized.append(record)
        return serialized

    def _serialize_job(self, item, *, config=None):
        """Expose outsourcing, employment, and greeting state in one API representation."""
        record = serialize_job(dict(item))
        platform = str(record.get("source_platform") or "boss")
        record.update(
            source_platform_label=PLATFORM_LABELS.get(platform, platform),
            supports_collection=platform_supports(platform, "collect"),
            supports_auto_greeting=platform_supports(platform, "greet"),
            supports_delivery=platform_supports(platform, "deliver"),
        )
        record["employment_type"] = classify_employment(record)
        record["employment_review"] = internship_rejection(
            record, config if config is not None else self.load_config(self.config_path)
        )
        record["greeting_activity"] = self.greeting_activity.get(str(record.get("id") or ""))
        raw_issues = record.get("greeting_style_issues")
        if isinstance(raw_issues, str):
            try:
                parsed = json.loads(raw_issues)
            except (TypeError, ValueError):
                parsed = []
            record["greeting_style_issues"] = [str(issue) for issue in parsed] if isinstance(parsed, list) else []
        elif not isinstance(raw_issues, list):
            record["greeting_style_issues"] = []
        return record
