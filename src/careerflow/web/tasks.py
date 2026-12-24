"""Workbench background task runner."""

from __future__ import annotations

import logging
from collections import deque
from collections.abc import Callable
from contextlib import nullcontext
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from threading import Event, Lock, RLock, Thread, Timer
from typing import Any
from uuid import uuid4

from careerflow.browser.ownership import BrowserBusyError, browser_execution
from careerflow.browser.runtime import browser_config_context
from careerflow.clock import Clock
from careerflow.config import DEFAULT_SEND_WINDOWS
from careerflow.redaction import redact_sensitive, sensitive_values
from careerflow.throttle import SendWindowChecker

logger = logging.getLogger(__name__)

MODE_LABELS = {
    "full": "运行全流程",
    "collect": "单独采集",
    "score": "单独 AI 评分",
    "rescore": "重新评分",
    "greet": "生成招呼语",
    "monitor": "单独监测",
    "deliver": "确认投递",
}

TERMINAL_STATUSES = {"completed", "failed", "stopped"}
ACTIVE_STATUSES = {"running", "stopping"}
DEADLINE_MODES = {"full", "monitor", "deliver"}
MAX_RETAINED_TASKS = 32
MAX_TASK_LOGS = 256
STAGE_LABELS = {
    "preflight": "启动检查", "collecting": "采集岗位", "scoring": "AI 评分",
    "greeting": "生成招呼语", "delivering": "投递", "monitoring": "监测回复", "idle": "空闲",
}


class TaskAlreadyRunningError(RuntimeError):
    """Raised when a mutually exclusive workbench task is already active."""


@dataclass
class WorkbenchTask:
    id: str
    mode: str
    label: str
    status: str = "running"
    stage: str = "preflight"
    logs: list[str] = field(default_factory=list)
    error: str | None = None
    created_at: str = field(default_factory=lambda: Clock.utcnow().isoformat(timespec="seconds"))
    updated_at: str = field(default_factory=lambda: Clock.utcnow().isoformat(timespec="seconds"))
    deadline_at: str | None = None
    stop_reason: str | None = None
    stop_requested: Event = field(default_factory=Event, repr=False)
    metrics: dict[str, int] = field(default_factory=dict)
    progress: dict[str, Any] = field(default_factory=lambda: {"current": 0, "total": 0, "label": "启动检查"})
    context: dict[str, Any] = field(default_factory=dict, repr=False)
    secrets: tuple[str, ...] = field(default=(), repr=False)
    _lock: Any = field(default_factory=RLock, repr=False)
    _log_events: deque = field(default_factory=lambda: deque(maxlen=MAX_TASK_LOGS), repr=False)
    _log_sequence: int = field(default=0, repr=False)

    def snapshot(self) -> dict:
        with self._lock:
            return {
                "id": self.id,
                "mode": self.mode,
                "label": self.label,
                "status": self.status,
                "stage": self.stage,
                "logs": list(self.logs),
                "error": self.error,
                "created_at": self.created_at,
                "updated_at": self.updated_at,
                "deadline_at": self.deadline_at,
                "stop_reason": self.stop_reason,
                "stop_requested": self.stop_requested.is_set(),
                "metrics": dict(self.metrics),
                "progress": deepcopy(self.progress),
            }

    def log(self, message: str) -> None:
        with self._lock:
            line = redact_sensitive(message, self.secrets)
            timestamp = Clock.utcnow().isoformat(timespec="seconds")
            self.logs.append(line)
            del self.logs[:-MAX_TASK_LOGS]
            self._log_sequence += 1
            self._log_events.append((self._log_sequence, line, timestamp))
            self.updated_at = timestamp
        logger.info("[%s] %s", self.label, line)

    def log_events(self, after: int) -> list[tuple[int, str, str]]:
        with self._lock:
            return [event for event in self._log_events if event[0] > after]

    def report(self, stage=None, *, current=None, total=None, label=None, metrics=None, details=None):
        with self._lock:
            if stage and self.stage != stage:
                self.stage = stage
                self.progress.update(current=0, total=0, label=STAGE_LABELS[stage])
            if details:
                self.progress.update(deepcopy(details))
            if current is not None:
                self.progress["current"] = max(self.progress["current"], current)
            if total is not None:
                self.progress["total"] = max(self.progress["total"], total)
            if label is not None:
                self.progress["label"] = label
            if metrics:
                self.metrics.update(metrics)
            self.updated_at = Clock.utcnow().isoformat(timespec="seconds")

    def record_stop(self, reason: str, *, error: str | None = None):
        with self._lock:
            self.stop_reason = redact_sensitive(reason, self.secrets)
            if error:
                self.error = redact_sensitive(error, self.secrets)
            self.stop_requested.set()


Executor = Callable[[WorkbenchTask, dict], None]


def wait_for_initial_monitor_cooldown(
    task: WorkbenchTask,
    config: dict,
    log: Callable[[WorkbenchTask, str], None],
) -> bool:
    """Wait for the full-flow monitor cooldown; return true when cancellation wins."""
    raw_cooldown = config.get("monitor", {}).get("initial_cooldown_minutes", 10)
    try:
        cooldown_sec = max(float(raw_cooldown), 0) * 60
    except (TypeError, ValueError):
        cooldown_sec = 10 * 60
    if cooldown_sec <= 0:
        return False
    log(task, f"发送结束，首次监测将在 {cooldown_sec / 60:g} 分钟冷却后开始")
    if task.stop_requested.wait(cooldown_sec):
        log(task, "首次监测冷却已取消")
        return True
    return False


class WorkbenchTaskRunner:
    def __init__(self, executors: dict[str, Executor] | None = None):
        self._executors = executors or {}
        self._tasks: dict[str, WorkbenchTask] = {}
        self._threads: dict[str, Thread] = {}
        self._deadline_timers: dict[str, Timer] = {}
        self._lock = Lock()

    def start(
        self,
        mode: str,
        config: dict,
        *,
        before_start: Callable[[], None] | None = None,
    ) -> dict:
        if mode not in MODE_LABELS:
            raise ValueError(f"Unsupported workbench mode: {mode}")

        with self._lock:
            active = self._active_task_locked()
            if active:
                raise TaskAlreadyRunningError(
                    f"当前已有后台任务「{active.label}」正在运行或停止中，请等待其完全结束"
                )

            task = WorkbenchTask(
                id=str(uuid4()), mode=mode, label=MODE_LABELS[mode], secrets=sensitive_values(config),
            )
            deadline = _deadline_from_config(mode, config)
            if deadline:
                task.deadline_at = deadline.isoformat(timespec="seconds")
            if deadline and deadline <= Clock.localnow().replace(tzinfo=None):
                task.record_stop("今日发送时间窗口已截止，后台未启动")
                task.status = "stopped"
                task.report("idle")
                task.log(task.stop_reason)
                self._retain_task(task)
                return task.snapshot()

            # Persist start settings under the same lock as admission. A failed
            # callback must leave no registered task or worker behind.
            if before_start is not None:
                before_start()
            self._retain_task(task)
            thread = Thread(target=self._run, args=(task, config), daemon=True)
            self._threads[task.id] = thread
            if deadline:
                delay_seconds = max((deadline - Clock.localnow().replace(tzinfo=None)).total_seconds(), 0)
                timer = Timer(delay_seconds, self._stop_at_deadline, args=(task.id,))
                timer.daemon = True
                self._deadline_timers[task.id] = timer
                timer.start()
            try:
                thread.start()
            except BaseException:
                timer = self._deadline_timers.pop(task.id, None)
                if timer:
                    timer.cancel()
                self._threads.pop(task.id, None)
                self._tasks.pop(task.id, None)
                raise
            return task.snapshot()

    def _retain_task(self, task: WorkbenchTask) -> None:
        self._tasks[task.id] = task
        while len(self._tasks) > MAX_RETAINED_TASKS:
            del self._tasks[next(iter(self._tasks))]

    def active_runtime_task(self, task_id: str | None = None) -> WorkbenchTask | None:
        with self._lock:
            task = self._active_task_locked()
            return task if task is not None and (task_id is None or task_id == task.id) else None

    def log_events(self, task_id: str, after: int) -> list[tuple[int, str, str]]:
        with self._lock:
            task = self._tasks.get(task_id)
            return task.log_events(after) if task else []

    def status(self) -> dict:
        with self._lock:
            active = self._active_task_locked()
            tasks = [task.snapshot() for task in self._tasks.values()]
            return {
                "active": active.snapshot() if active else None,
                "last_task": tasks[-1] if tasks else None,
                "tasks": tasks,
            }

    def stop(self, task_id: str, reason: str = "用户已请求停止") -> dict:
        with self._lock:
            task = self._tasks.get(task_id)
            if not task:
                raise KeyError(task_id)
            if task.status in TERMINAL_STATUSES:
                return task.snapshot()
            persist_stop = task.context.get("persist_stop")
            if callable(persist_stop):
                try:
                    persist_stop()
                except Exception:  # noqa: BLE001 - A persistence callback cannot block cooperative cancellation.
                    task.log("停止信号已发出，持久化停止状态失败")
            with task._lock:
                task.record_stop(reason)
                task.status = "stopping"
                if reason and (not task.logs or task.logs[-1] != reason):
                    task.log(reason)
            confirmation_event = task.context.get("confirmation_event")
            if isinstance(confirmation_event, Event):
                confirmation_event.set()
            monitor_wakeup_event = task.context.get("monitor_wakeup_event")
            if isinstance(monitor_wakeup_event, Event):
                monitor_wakeup_event.set()
            return task.snapshot()

    def wait(self, timeout: float | None = None) -> None:
        with self._lock:
            threads = list(self._threads.values())
        for thread in threads:
            thread.join(timeout=timeout)

    def _run(self, task: WorkbenchTask, config: dict) -> None:
        failure = None
        try:
            executor = self._executors.get(task.mode)
            if executor:
                browser_guard = (
                    browser_execution() if task.mode in {"full", "collect", "monitor", "deliver"} else nullcontext()
                )
                with browser_config_context(config), browser_guard:
                    executor(task, config)
        except BaseException as exc:  # noqa: BLE001 - Settle the worker and sanitize even an abnormal thread exit.
            failure = redact_sensitive(exc, task.secrets) or "后台任务异常结束"
            # Expected stops explain themselves in the task card; the traceback is for the rest.
            logger.error("[%s] %s", task.label, failure, exc_info=not isinstance(exc, (BrowserBusyError, ValueError)))
        finally:
            with self._lock, task._lock:
                timer = self._deadline_timers.pop(task.id, None)
                if timer:
                    timer.cancel()
                self._threads.pop(task.id, None)
                if task.stop_requested.is_set():
                    task.status = "stopped"
                elif failure:
                    task.status = "failed"
                    task.error = failure
                else:
                    task.status = "completed"
                task.report("idle")
                task.context.clear()

    def _stop_at_deadline(self, task_id: str) -> None:
        with self._lock:
            task = self._tasks.get(task_id)
        reason = (
            "已到发送时间窗口截止时间，后台自动停止"
            if task is None or task.mode == "deliver"
            else "今天已结束，后台自动停止；明天需要时请重新启动"
        )
        try:
            self.stop(task_id, reason)
        except KeyError:
            return

    def _active_task_locked(self) -> WorkbenchTask | None:
        for task in self._tasks.values():
            if task.status in ACTIVE_STATUSES:
                return task
        return None


def _deadline_from_config(mode: str, config: dict) -> datetime | None:
    """Resolve the automatic stop deadline for long-running/send tasks.

    Delivery has nothing left to do once the last send window closes. Collecting, scoring
    and noticing replies do not depend on that window, so the other tasks run until local
    midnight; they still end with the day instead of visiting the platform all night.
    """
    if mode not in DEADLINE_MODES:
        return None
    throttle = config.get("throttle", {}) if isinstance(config, dict) else {}
    windows = throttle.get("send_windows", list(DEFAULT_SEND_WINDOWS))
    window_end = SendWindowChecker(windows).latest_end_datetime()
    if mode == "deliver" or window_end is None:
        return window_end
    return datetime.combine(window_end.date() + timedelta(days=1), time.min)
