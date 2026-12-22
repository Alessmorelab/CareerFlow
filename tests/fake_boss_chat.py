"""An in-memory BOSS chat page for monitor tests; nothing here opens a browser."""

import json

from careerflow.executor import monitor, sender


class FakeBossChat:
    """Chats keyed by company. Each message is a ``(sender, text)`` pair."""

    def __init__(self, monkeypatch):
        self.chats = {}
        self.listed = None
        self.opened = []
        self.closed = []
        self.sent = []
        self.accepts_messages = True
        self.on_open = lambda company: None
        monkeypatch.setattr(monitor, "evaluate", self.evaluate)
        monkeypatch.setattr(sender, "evaluate", self.evaluate)
        monkeypatch.setattr(monitor, "_open_monitor_tab", lambda url, config, background=True: f"tab:{url}")
        monkeypatch.setattr(monitor, "_open_conversation", self.open)
        monkeypatch.setattr(
            monitor, "_open_conversation_from_chat_list", lambda job, config, background=True: self.open(job, config),
        )
        monkeypatch.setattr(monitor, "_wait_or_stop", lambda config, seconds: False)
        monkeypatch.setattr(monitor, "_wait_for_page_or_stop", lambda *args, **kwargs: True)
        monkeypatch.setattr(monitor, "close_tab", self.closed.append)

    def open(self, job, config):
        self.opened.append(job["company"])
        self.on_open(job["company"])
        return job["company"] if job["company"] in self.chats else None

    def evaluate(self, target, script):
        if script == monitor.JS_EXTRACT_CHAT_LIST:
            return json.dumps([self._row(company) for company in (self.listed or self.chats)])
        if script == monitor.JS_EXTRACT_CONVERSATION:
            return json.dumps([{"sender": who, "text": text} for who, text in self.chats[target]])
        if "handleSubmit" in script:
            text = json.loads(script.split("input.innerText = ", 1)[1].split(";\n", 1)[0])
            self.sent.append((target, text))
            if self.accepts_messages:
                self.chats[target].append(("me", text))
            return json.dumps({"success": True})
        if "removeDeliveryLabels" in script:
            delivered = self.chats[target][-1] == ("me", self.sent[-1][1]) if self.sent else False
            return json.dumps({"success": True, "state": "delivered" if delivered else "missing"})
        return json.dumps({"risk": None})

    def _row(self, company):
        who, text = self.chats[company][-1]
        return {
            "hr_name": f"HR-{company}", "company": company, "last_message": text,
            "last_direction": who if who in {"me", "hr"} else "unknown",
            "is_our_message": who == "me", "has_reply": who not in {"me", "system"},
        }
