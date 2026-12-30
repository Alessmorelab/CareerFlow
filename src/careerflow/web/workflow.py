"""CareerFlow workflow."""

import random
import time
from pathlib import Path
from threading import Event, Lock

from careerflow.ai.credentials import get_ai_api_key
from careerflow.application_store import STATUS_LABELS, record_check_error
from careerflow.browser.ownership import browser_released
from careerflow.collection.base import CollectionError
from careerflow.collection.capabilities import DIRECT_APPLY_PLATFORMS
from careerflow.collection.orchestrator import CollectionOrchestrator, normalize_collection_options
from careerflow.collection.summary import collection_summary
from careerflow.config import DEFAULT_SCORE_THRESHOLD
from careerflow.db import (
    get_active_platform_safety_lock,
    get_jobs_pending_confirmation,
    get_jobs_ready_to_send,
)
from careerflow.reasons import reason_label
from careerflow.redaction import redact_sensitive
from careerflow.scoring_run_store import (
    get_scoring_run,
    update_scoring_run,
)
from careerflow.web.tasks import (
    TaskAlreadyRunningError,
    WorkbenchTask,
    wait_for_initial_monitor_cooldown,
)


DELIVERY_STOP_LABELS = {
    "captcha": "验证码",
    "rate_limit": "频率限制",
    "blocked": "账号或请求被拦截",
    "consecutive_errors": "连续错误过多",
}
APPLICATION_STOP_LABELS = {
    "stopped": "任务已停止",
    "outside_window": "当前不在发送时间窗口内",
    "day_off": "今天是随机休息日",
    "daily_limit": "今日投递额度已用完",
    "login_required": "请先在 CareerFlow 连接的 Chrome 里登录实习僧",
    "browser_disconnected": "没有连接到 Chrome",
    "persistent_risk_lock": "平台风险冷却尚未结束",
    "daily_platform_page_limit": "今日页面访问额度已用完",
    **DELIVERY_STOP_LABELS,
}
# Opening the application list more often than this would not bring news any sooner.
APPLICATION_CHECK_INTERVAL_SECONDS = 30 * 60


class WorkflowService:
    def _preflight_messages(self, mode: str, config: dict, options: dict | None = None) -> list[str]:
        """Return user-actionable blockers before starting a dashboard task."""
        config = self._runtime_config(config)
        messages: list[str] = []
        if mode not in {"full", "collect", "rescore", "monitor"}:
            messages.append(f"不支持的任务模式：{mode}")
        if mode == "collect":
            try:
                collection_options = normalize_collection_options(config, options)
            except ValueError as exc:
                messages.append(str(exc))
                return messages
            if collection_options.get("auto_score"):
                resume_path = config.get("profile", {}).get("resume_path", "")
                if not resume_path or not Path(str(resume_path)).exists():
                    messages.append("自动评分前请先在配置页上传 .md、.docx 或 .pdf 简历。")
                if not get_ai_api_key(config):
                    messages.append("选择自动评分后，请先配置当前 AI 服务的 API Key。")
                return messages

        profile = config.get("profile", {})
        resume_path = profile.get("resume_path", "")
        if mode in {"full", "rescore"} and (not resume_path or not Path(str(resume_path)).exists()):
            messages.append("请先在配置页上传 .md、.docx 或 .pdf 简历。")

        if mode == "full":
            from careerflow.ai.greeter import greeting_config_error

            uses_greetings = True
            try:
                full_options = normalize_collection_options(config, options)
            except ValueError as exc:
                messages.append(str(exc))
            else:
                order = full_options.get("platform_order")
                if not order:
                    messages.append("运行全流程至少需要选择一个采集平台。")
                uses_greetings = not order or any(platform not in DIRECT_APPLY_PLATFORMS for platform in order)
            if uses_greetings and (error := greeting_config_error(config)):
                messages.append(error)
        if mode in {"full", "rescore"} and not get_ai_api_key(config):
            messages.append("请先在配置页填写当前 AI 服务的 API Key，或设置对应的标准环境变量。")

        return messages

    def _task_config(self, extra: dict | None = None) -> dict:
        config = self._runtime_config(self.load_config(self.config_path))
        config["_workbench_live_greeting_settings"] = True
        if extra:
            config.update(extra)
        return config

    def _log(self, task: WorkbenchTask, message: str) -> None:
        task.log(message)

    def _record_collect_progress(self, task: WorkbenchTask, state: dict) -> None:
        task.report(
            metrics={
                "collect_seen": int(state.get("seen") or 0),
                "collect_new": int(state.get("new") or 0),
                "collect_duplicate": int(state.get("duplicate") or 0),
                "collect_filtered": int(state.get("filtered") or 0),
                "collect_parse_failed": int(state.get("parse_failed") or 0),
                "collect_save_failed": int(state.get("save_failed") or 0),
                "collect_search_pages": int(state.get("search_pages") or 0),
            }
        )
        if isinstance(details := state.get("progress"), dict):
            stage = "scoring" if details.get("outcome") == "scoring" else "collecting"
            task.report(stage, details=details)
            if stage == "collecting":
                task.report(current=int(state.get("search_pages") or state.get("seen") or 0))

    def _record_score_progress(self, task: WorkbenchTask, state: dict) -> None:
        task.report(
            "scoring",
            current=int(state.get("completed") or 0),
            total=int(state.get("total") or 0),
            metrics={
                "ai_completed": int(state.get("completed") or 0),
                "ai_total": int(state.get("total") or 0),
                "ai_passed": int(state.get("scored") or 0),
                "ai_filtered": int(state.get("filtered") or 0),
                "ai_failed": int(state.get("failed") or 0),
            },
        )
        self._log(
            task,
            f"AI 评分进度 {state['completed']}/{state['total']}：通过 {state['scored']}，过滤 {state['filtered']}，失败 {state['failed']}",
        )

    def _execute_collect(self, task: WorkbenchTask, config: dict) -> None:
        task.report("collecting")
        self._log(task, "开始采集岗位")
        collect_config = dict(config)
        collect_config["_workbench_stop_event"] = task.stop_requested
        collect_config["_workbench_collect_progress"] = lambda state: self._record_collect_progress(task, state)
        collect_config["_workbench_log"] = lambda message: self._log(task, message)
        collect_config["_workbench_score_progress"] = lambda state: self._record_score_progress(task, state)
        options = config.get("_collection_options", {})
        if config.get("_continuous_session_id") or options.get("continuous_collection", {}).get("enabled"):
            if task.mode != "collect":
                raise ValueError("持续采集仅支持单独采集，不能用于全流程")
            from careerflow.collection.session import CollectionSession
            from careerflow.collection_session_store import get_session, request_session_action

            session = CollectionSession(
                collect_config, db_path=self.db_path, task_id=task.id, session_id=config.get("_continuous_session_id")
            )

            def persist_stop():
                saved = get_session(self.db_path, session.id)
                if saved and saved["status"] == "running":
                    request_session_action(self.db_path, session.id, "stop")

            task.context["persist_stop"] = persist_stop
            result = session.run(options)
            task.report(
                details={
                    "session_id": result["id"],
                    "session": result["state"],
                    "collected_job_ids": result["collected_job_ids"],
                }
            )
            self._log(
                task,
                f"持续采集结束：累计新增 {len(result['collected_job_ids'])}，原因：{reason_label(result['state'].get('reason_code'), '已完成')}",
            )
            if result["status"] == "stopped":
                task.stop_requested.set()
            elif result["status"] == "failed":
                raise RuntimeError(f"持续采集失败：{reason_label(result['state'].get('reason_code'))}")
            return
        if "_collection_options" not in config:
            # Preserve the old private executor seam used by legacy callers. New Web
            # collection tasks always inject normalized options before starting.
            from careerflow.ai.scorer import score_jobs
            from careerflow.scraper.jobs import scrape_jobs

            keywords = config.get("search", {}).get("keywords", [])
            collected_job_ids: list[str] = []
            scrape_jobs(collect_config, keywords, collected_job_ids=collected_job_ids)
            collect_report = collect_config.get("_workbench_collect_report", {})
            self._stop_or_log_boss_collection_reason(task, str(collect_report.get("stop_reason") or ""))
            if task.stop_requested.is_set():
                return
            task.context["boss_collection_completed_monotonic"] = time.monotonic()
            self._log(
                task,
                f"本轮采集完成：扫描 {task.metrics.get('collect_seen', 0)}，新增 {task.metrics.get('collect_new', 0)}，重复 {task.metrics.get('collect_duplicate', 0)}",
            )
            self._log(task, f"开始 AI 评分：处理全部未评分岗位（本轮新增 {len(collected_job_ids)} 个）")
            score_config = dict(config)
            score_config["_workbench_stop_event"] = task.stop_requested
            score_config["_workbench_log"] = lambda message: self._log(task, message)
            score_config["_workbench_score_progress"] = lambda state: self._record_score_progress(task, state)
            score_jobs(score_config)
            return

        result = CollectionOrchestrator(
            collect_config,
            db_path=self.db_path,
            task_id=task.id,
        ).run(config.get("_collection_options"))
        summary = collection_summary(result.get("platforms", {}))
        task.report(
            details={
                "summary": summary,
                "run_id": result.get("run_id", ""),
                "outcome": result.get("status", "completed"),
                "platforms": result.get("platforms", {}),
                "collected_job_ids": result.get("collected_job_ids", []),
            }
        )
        boss_state = result.get("platforms", {}).get("boss", {})
        if isinstance(boss_state, dict):
            self._stop_or_log_boss_collection_reason(task, str(boss_state.get("reason_code") or ""))
            if boss_state.get("status") not in {None, "queued"}:
                task.context["boss_collection_completed_monotonic"] = time.monotonic()
        self._log(task, f"本轮采集结束：新增 {len(result.get('collected_job_ids', []))} 个")
        for line in summary.splitlines():
            self._log(task, line)
        if task.stop_requested.is_set():
            return

    def _stop_or_log_boss_collection_reason(self, task: WorkbenchTask, stop_reason: str) -> None:
        limit_labels = {
            "daily_search_page_limit": "BOSS 单日搜索页上限",
            "daily_detail_page_limit": "BOSS 单日详情页上限",
            "daily_platform_page_limit": "BOSS 单日页面访问总上限",
            "persistent_risk_lock": "BOSS 风险冷却锁",
        }
        risk_labels = {
            "captcha": "BOSS 验证码",
            "blocked": "BOSS 账号或请求拦截",
            "rate_limit": "BOSS 频率限制",
            "login_required": "BOSS 登录状态失效",
        }
        if stop_reason in {"consecutive_page_failures", "timing_gap", "persistence_error"}:
            task.stop_reason = f"BOSS 采集中断：{reason_label(stop_reason)}。请检查网络和专用 Chrome 窗口后重新采集"
            task.stop_requested.set()
            self._log(task, task.stop_reason)
            return
        if stop_reason in limit_labels:
            self._log(
                task, f"为了账户安全，已达到{limit_labels[stop_reason]}，仅停止 BOSS 访问；智联和 51job 不占用该额度"
            )
        elif stop_reason in risk_labels:
            reason = f"为了账户安全，检测到{risk_labels[stop_reason]}，已立即停止并进入安全冷却"
            task.stop_reason = reason
            task.stop_requested.set()
            self._log(task, reason)

    def _execute_rescore(self, task: WorkbenchTask, config: dict) -> None:
        task.report("scoring")
        from careerflow.ai.scorer import score_jobs

        score_config = dict(config)
        score_config["_workbench_stop_event"] = task.stop_requested
        score_config["_workbench_log"] = lambda message: self._log(task, message)
        score_config["_workbench_score_progress"] = lambda state: self._record_score_progress(task, state)
        self._log(task, "开始重新评分")
        score_jobs(score_config, rescore_filtered=True)

    def _execute_score(self, task: WorkbenchTask, config: dict) -> None:
        task.report("scoring")
        from careerflow.ai.scorer import score_jobs

        run_id = str(config.get("_score_run_id") or "")
        options = config.get("_score_options", {}) if isinstance(config.get("_score_options"), dict) else {}
        db_path = self.db_path

        def checkpoint(state: dict) -> None:
            remaining = [str(job_id) for job_id in state.get("remaining_job_ids", []) if str(job_id)]
            status = str(state.get("status") or "running")
            pause_reason = str(state.get("pause_reason") or "") if status == "paused" else None
            # AI 失败暂停时同步写入 error 列与 task.error，前端任务列表才能看到真实原因（issue #100）。
            error = redact_sensitive(state.get("error") or "", task.secrets) if status == "paused" else None
            update_scoring_run(
                db_path,
                run_id,
                status=status,
                remaining_job_ids=remaining,
                pause_reason=pause_reason,
                error=error or None,
            )
            if status == "paused":
                task.record_stop(str(state.get("pause_reason") or "评分任务已暂停"), error=error)
                task.stop_requested.set()

        score_config = dict(config)
        score_config["_workbench_stop_event"] = task.stop_requested
        score_config["_workbench_log"] = lambda message: self._log(task, message)
        score_config["_workbench_score_progress"] = lambda state: self._record_score_progress(task, state)
        score_config["_workbench_score_checkpoint"] = checkpoint
        self._log(task, f"开始单独 AI 评分：{len(options.get('job_ids', []))} 个岗位")
        try:
            score_jobs(
                score_config,
                scope="selected",
                limit=None,
                job_ids=list(options.get("job_ids", [])),
                force_rescore=bool(options.get("force_rescore")),
            )
        except Exception as exc:
            update_scoring_run(db_path, run_id, status="failed", error=str(exc)[:1000])
            raise
        finally:
            latest = get_scoring_run(db_path, run_id)
            if latest and latest.get("status") == "stopping":
                # Release references only after the scorer has finished writing.
                update_scoring_run(
                    db_path, run_id, status="stopped", pause_reason="用户结束独立评分，已完成结果和剩余清单保留"
                )
            elif latest and latest.get("status") in {"pending", "running"}:
                # Early returns (e.g. no eligible jobs) must also settle the record.
                update_scoring_run(db_path, run_id, status="paused", pause_reason="评分已退出，可继续或结束剩余任务")

    def _queue_monitor_delivery(
        self,
        task: WorkbenchTask,
        job_ids: list[str],
        *,
        direct_send: bool = False,
        approve=None,
    ) -> dict:
        """Queue confirmed jobs on a task that is already in its monitor loop."""
        queue_lock = task.context.get("monitor_queue_lock")
        if queue_lock is None:
            queue_lock = Lock()
            task.context["monitor_queue_lock"] = queue_lock
        with queue_lock:
            if not task.context.get("monitoring") or task.stop_requested.is_set():
                raise TaskAlreadyRunningError("当前监测任务即将结束，请稍后重试")
            pending = task.context.setdefault("pending_monitor_deliveries", [])
            queued_ids = {str(job_id) for batch in pending for job_id in batch.get("job_ids", [])}
            new_ids = [job_id for job_id in job_ids if job_id not in queued_ids]
            if approve is not None:
                approve(new_ids)
            if new_ids:
                pending.append({"job_ids": new_ids, "direct_send": direct_send})
                self._log(task, f"监测期间新增 {len(new_ids)} 个确认投递岗位，已加入发送队列")
        wakeup_event = task.context.get("monitor_wakeup_event")
        if isinstance(wakeup_event, Event):
            wakeup_event.set()
        return task.snapshot()

    def _take_monitor_deliveries(self, task: WorkbenchTask) -> list[dict]:
        queue_lock = task.context.get("monitor_queue_lock")
        if queue_lock is None:
            return []
        with queue_lock:
            pending = list(task.context.get("pending_monitor_deliveries", []))
            task.context["pending_monitor_deliveries"] = []
            task.context["monitor_delivering"] = bool(pending)
        return pending

    def _only_monitoring(self) -> bool:
        """Whether the active task just watches replies.

        Monitoring touches only jobs that were already sent, which the job actions of the
        dashboard refuse anyway, so it does not have to block them. Deliveries queued on
        the monitor do use the job pool.
        """
        task = self.task_runner.active_runtime_task()
        queue_lock = task.context.get("monitor_queue_lock") if task else None
        if queue_lock is None:
            return False
        with queue_lock:
            return bool(
                task.context.get("monitoring")
                and not task.context.get("monitor_delivering")
                and not task.context.get("pending_monitor_deliveries")
            )

    def _execute_monitor(self, task: WorkbenchTask, config: dict, *, initial_cooldown: bool = False) -> None:
        task.report("monitoring")
        from careerflow.executor.monitor import (
            get_effective_monitor_interval_minutes,
            monitor_and_send_resumes,
        )

        if self._stop_for_active_platform_lock(task):
            return

        monitor_config = dict(config)
        if config.get("_agent_workflow"):
            monitor_config["monitor"] = {**config.get("monitor", {}), "auto_reply_hr_questions": False}
            monitor_config["follow_up"] = {**config.get("follow_up", {}), "enabled": False}
        monitor_config["_workbench_stop_event"] = task.stop_requested
        monitor_config["_monitor_reuse_chat_tab"] = True
        monitor_config["_monitor_runtime_state"] = {}
        interval_min = get_effective_monitor_interval_minutes(config)
        interval_sec = max(interval_min * 60, 1)
        task.context.setdefault("monitor_queue_lock", Lock())
        wakeup_event = task.context.setdefault("monitor_wakeup_event", Event())
        task.context["monitoring"] = True
        try:
            if initial_cooldown:
                with browser_released(task.stop_requested):
                    cancelled = wait_for_initial_monitor_cooldown(task, config, self._log)
                if cancelled or task.stop_requested.is_set():
                    return
            platforms = self._monitored_platforms(config)
            applications_checked_at = None
            while not task.stop_requested.is_set():
                for batch in self._take_monitor_deliveries(task):
                    deliver_config = dict(config)
                    deliver_config["_workbench_job_ids"] = batch.get("job_ids", [])
                    if batch.get("direct_send"):
                        deliver_config["_workbench_skip_greeting"] = True
                    self._log(task, f"处理监测期间新增的 {len(deliver_config['_workbench_job_ids'])} 个投递岗位")
                    self._execute_deliver(task, deliver_config)
                    if task.stop_requested.is_set():
                        return
                task.context["monitor_delivering"] = False
                task.report("monitoring")
                self._log(task, "执行一轮监测")
                summary = monitor_and_send_resumes(monitor_config) if "boss" in platforms else {}
                if task.stop_requested.is_set():
                    return
                stop_reason = summary.get("stop_reason")
                if stop_reason:
                    reason_labels = {
                        "captcha": "验证码",
                        "rate_limit": "频率限制",
                        "blocked": "账号或请求被拦截",
                        "consecutive_page_failures": "连续页面失败",
                        "daily_platform_page_limit": "单日平台页面访问上限",
                        "persistent_risk_lock": "平台安全锁冷却",
                    }
                    reason = f"监测已安全停止：检测到{reason_labels.get(stop_reason, '风险信号')}"
                    task.stop_reason = reason
                    task.stop_requested.set()
                    self._log(task, reason)
                    return
                if summary.get("outside_window"):
                    self._log(task, "当前不在发送时间窗口内：本轮只检查回复，没有发送消息")
                # A delivery made while monitoring can add 实习僧 to the platforms to watch.
                platforms = self._monitored_platforms(config)
                now = time.monotonic()
                if "shixiseng" in platforms and (
                    applications_checked_at is None
                    or now - applications_checked_at >= APPLICATION_CHECK_INTERVAL_SECONDS
                ):
                    applications_checked_at = now
                    self._check_applications(task, monitor_config)
                    if task.stop_requested.is_set():
                        return
                self._log(task, f"本轮监测完成，{interval_min:g} 分钟后再次检查")
                with browser_released(task.stop_requested):
                    wakeup_event.wait(interval_sec)
                    wakeup_event.clear()
        finally:
            from careerflow.executor.monitor import close_monitor_chat_target

            close_monitor_chat_target(monitor_config)
            task.context["monitoring"] = False
            task.context.pop("monitor_wakeup_event", None)
            task.context.pop("monitor_queue_lock", None)

    def _monitored_platforms(self, config: dict) -> set[str]:
        """Watch the platforms the user has enabled or has already applied on."""
        settings = config.get("platforms") if isinstance(config.get("platforms"), dict) else {}
        db = self._get_web_db()
        try:
            applied = {
                str(row[0]) for row in db.execute(
                    "SELECT DISTINCT COALESCE(NULLIF(source_platform, ''), 'boss') FROM jobs WHERE deleted_at IS NULL "
                    "AND status IN ('sent', 'replied', 'resume_sent', 'needs_resume', 'follow_up_sent') "
                    "UNION SELECT DISTINCT platform FROM platform_applications"
                )
            }
        finally:
            db.close()
        return {
            platform for platform in ("boss", "shixiseng")
            if platform in applied or (settings.get(platform) or {}).get("enabled", platform == "boss")
        }

    def _check_applications(self, task: WorkbenchTask, config: dict) -> None:
        """Read the 实习僧 application list; trouble there must not end the BOSS monitoring."""
        from careerflow.executor.shixiseng import check_applications

        try:
            result = check_applications(config, db_path=self.db_path)
        except CollectionError as exc:
            self._save_application_error("shixiseng", exc.message)
            self._log(task, f"没有更新实习僧投递进度：{exc.message}")
            return
        if result["status"] != "completed":
            return
        for row in result["news"]:
            label = STATUS_LABELS[row["status"]]
            self._log(task, f"实习僧有新进展：{row['company']}｜{row['title']}：{label}")
        unread = result["unread_messages"]
        self._log(
            task,
            f"实习僧投递进度已更新：共 {result['total']} 条记录，{len(result['news'])} 条有新进展"
            + (f"，{unread} 条未读消息" if unread else ""),
        )

    def _save_application_error(self, platform: str, message: str) -> None:
        db = self._get_web_db()
        try:
            record_check_error(db, platform, message)
        finally:
            db.close()

    def _execute_full(self, task: WorkbenchTask, config: dict) -> None:
        # Codex 审计 P1：ready 草稿只代表"生成过文案"，不代表"确认过投递"。
        # 积压续发必须推迟到人工确认门通过之后执行（见 confirmation_event 之后），
        # 启动阶段绝不能把未确认草稿当作已确认积压自动发送。
        db = self._get_web_db()
        try:
            deferred_job_ids = [str(job["id"]) for job in get_jobs_ready_to_send(db)]
        finally:
            db.close()

        full_collection_config = dict(config)
        try:
            configured_options = full_collection_config.get("_collection_options")
            if not isinstance(configured_options, dict):
                configured_options = normalize_collection_options(full_collection_config, None)
            full_collection_config["_collection_options"] = {
                **configured_options,
                "auto_score": True,
            }
        except ValueError as exc:
            if "不支持已启用的智联招聘" in str(exc):
                raise
            # Keep the legacy executor path available for callers/tests that supply
            # an intentionally minimal config and replace collection externally.
            full_collection_config.pop("_collection_options", None)
        self._execute_collect(task, full_collection_config)
        if task.stop_requested.is_set():
            return

        db = self._get_web_db()
        try:
            threshold = int(config.get("scoring", {}).get("threshold", DEFAULT_SCORE_THRESHOLD))
            pending_confirmation = get_jobs_pending_confirmation(db, threshold)
        finally:
            db.close()
        if not pending_confirmation:
            task.context["waiting_confirmation"] = False
            task.context["confirmation_complete"] = True
            if deferred_job_ids:
                self._log(
                    task,
                    f"检测到 {len(deferred_job_ids)} 个「待发送招呼语」积压：未经人工确认不会自动发送，"
                    "请到工作台的「待发送招呼语」逐条确认后发送。",
                )
            self._log(task, "没有待确认岗位，流程结束")
            return

        confirmation_event = Event()
        task.context["confirmation_event"] = confirmation_event
        task.context["waiting_confirmation"] = True
        if task.context.get("delivery_requested"):
            confirmation_event.set()
        self._log(task, "等待前端确认投递")
        while not task.stop_requested.is_set() and not confirmation_event.wait(0.5):
            pass
        if task.stop_requested.is_set():
            return

        # 人工确认只覆盖本次显式勾选的岗位：积压草稿不在确认范围内，绝不连带发送
        # （Codex 复审 P1：确认 B 不能连带发送未确认的积压 A）。
        # 积压需在「待发送招呼语」区通过「直接发送」（带确认弹窗）人工处理；
        # 投递冷却保持在第一批实际投递之前执行（Codex 复审 P2）。
        if deferred_job_ids:
            self._log(
                task,
                f"检测到 {len(deferred_job_ids)} 个「待发送招呼语」积压不在本次确认范围，未发送；"
                "请到工作台的「待发送招呼语」里发送。",
            )

        job_ids = [str(job_id) for job_id in task.context.get("confirmed_job_ids", []) if str(job_id)]
        task.context["waiting_confirmation"] = False
        task.context["confirmation_complete"] = True
        task.context["delivery_requested"] = False
        if not job_ids:
            self._log(task, "未收到前端确认岗位，流程结束")
            return

        self._log(task, f"前端已确认 {len(job_ids)} 个岗位，继续投递")
        if self._wait_for_collection_delivery_cooldown(task, config):
            return
        # The user may adjust the daily limit or other send settings while reviewing
        # jobs. Reload immediately before delivery instead of using the task-start snapshot.
        deliver_config = self._task_config()
        deliver_config["_workbench_job_ids"] = job_ids
        self._execute_deliver(task, deliver_config)
        if task.stop_requested.is_set():
            return
        monitor_config = self._task_config()
        if config.get("_agent_workflow"):
            monitor_config["_agent_workflow"] = True
        self._execute_monitor(task, monitor_config, initial_cooldown=True)

    def _queue_active_delivery(
        self,
        task: WorkbenchTask,
        job_ids: list[str],
        *,
        direct_send: bool,
        approve=None,
    ) -> tuple[dict, list[str]]:
        """Append jobs to the currently running single delivery worker."""
        queue_lock = task.context.setdefault("delivery_queue_lock", Lock())
        with queue_lock:
            if not task.context.get("delivering") or task.stop_requested.is_set():
                raise TaskAlreadyRunningError("当前发送任务即将结束，请稍后重试")
            scheduled_ids = task.context.setdefault("delivery_scheduled_ids", set())
            new_ids = [job_id for job_id in job_ids if job_id not in scheduled_ids]
            already_queued_count = len(job_ids) - len(new_ids)
            if approve is not None:
                approve(new_ids)
            if new_ids:
                task.context.setdefault("pending_deliveries", []).append(
                    {
                        "job_ids": new_ids,
                        "direct_send": direct_send,
                    }
                )
                scheduled_ids.update(new_ids)
                self._log(task, f"新增 {len(new_ids)} 个岗位，已加入当前发送队列")
            elif already_queued_count:
                self._log(task, f"所选 {already_queued_count} 个岗位已在当前发送队列中")
        payload = task.snapshot()
        payload["queued_count"] = len(new_ids)
        payload["already_queued_count"] = already_queued_count
        return payload, new_ids

    def _take_active_delivery(self, task: WorkbenchTask) -> dict | None:
        queue_lock = task.context.get("delivery_queue_lock")
        if queue_lock is None:
            return None
        with queue_lock:
            pending = task.context.setdefault("pending_deliveries", [])
            if pending:
                return pending.pop(0)
            task.context["delivering"] = False
            return None

    def _execute_deliver(self, task: WorkbenchTask, config: dict) -> None:
        """Run one delivery worker and drain batches queued while it is active."""
        if self._stop_for_active_platform_lock(task):
            return
        queue_lock = task.context.setdefault("delivery_queue_lock", Lock())
        with queue_lock:
            task.context["delivering"] = True
            task.context.setdefault("pending_deliveries", [])
            task.context.setdefault("delivery_scheduled_ids", set()).update(
                str(job_id) for job_id in config.get("_workbench_job_ids", []) if str(job_id)
            )

        current_config = config
        try:
            while not task.stop_requested.is_set():
                self._execute_deliver_batch(task, current_config)
                if task.stop_requested.is_set():
                    return
                batch = self._take_active_delivery(task)
                if not batch:
                    return
                current_config = dict(config)
                current_config["_workbench_job_ids"] = batch.get("job_ids", [])
                if batch.get("direct_send"):
                    current_config["_workbench_skip_greeting"] = True
                else:
                    current_config.pop("_workbench_skip_greeting", None)
                self._log(task, f"继续处理队列中的 {len(current_config['_workbench_job_ids'])} 个岗位")
        finally:
            with queue_lock:
                task.context["delivering"] = False
                task.context.pop("delivery_scheduled_ids", None)
                task.context.pop("pending_deliveries", None)

    def _stop_for_active_platform_lock(self, task: WorkbenchTask) -> bool:
        db = self._get_web_db()
        try:
            lock = get_active_platform_safety_lock(db)
        finally:
            db.close()
        if not lock:
            return False
        reason = "为了账户安全，平台风险冷却尚未结束，已停止本次平台访问"
        task.stop_reason = reason
        task.stop_requested.set()
        self._log(task, reason)
        return True

    def _wait_for_collection_delivery_cooldown(self, task: WorkbenchTask, config: dict) -> bool:
        completed_at = task.context.get("boss_collection_completed_monotonic")
        if not isinstance(completed_at, (int, float)):
            return False
        collection_config = config.get("collection", {})
        selected_minutes = task.context.get("boss_delivery_cooldown_minutes")
        if not isinstance(selected_minutes, (int, float)):
            if (
                "delivery_cooldown_min_minutes" in collection_config
                or "delivery_cooldown_max_minutes" in collection_config
            ):
                try:
                    minimum = max(float(collection_config.get("delivery_cooldown_min_minutes", 5)), 0)
                except (TypeError, ValueError):
                    minimum = 5
                try:
                    maximum = max(float(collection_config.get("delivery_cooldown_max_minutes", 15)), 0)
                except (TypeError, ValueError):
                    maximum = 15
                minimum, maximum = sorted((minimum, maximum))
                selected_minutes = random.uniform(minimum, maximum)
            else:
                # Compatibility with configurations saved before random cooldown ranges.
                try:
                    selected_minutes = max(float(collection_config.get("delivery_cooldown_minutes", 10)), 0)
                except (TypeError, ValueError):
                    selected_minutes = 10
            task.context["boss_delivery_cooldown_minutes"] = selected_minutes
        cooldown_seconds = float(selected_minutes) * 60
        remaining = max(cooldown_seconds - (time.monotonic() - completed_at), 0)
        if remaining <= 0:
            return False
        self._log(task, f"为了账户安全，BOSS 采集结束后冷却 {remaining / 60:.1f} 分钟再开始 BOSS 投递")
        if task.stop_requested.wait(remaining):
            self._log(task, "采集到投递的安全冷却已取消")
            return True
        return False

    def _refresh_greeting_settings(self, config: dict) -> dict:
        """Apply saved greeting preferences at the next batch, even in a long-running monitor."""
        config = dict(config)
        if config.get("_workbench_live_greeting_settings"):
            latest = self.load_config(self.config_path)
            for section, fields in {
                "profile": ("ai_greeting_enabled", "fixed_greeting", "greeting_preference"),
                "ai": ("greeting_style_suggestions",),
            }.items():
                config[section] = {**config.get(section, {})}
                for field in fields:
                    if field in latest.get(section, {}):
                        config[section][field] = latest[section][field]
        return config

    def _execute_deliver_batch(self, task: WorkbenchTask, config: dict) -> None:
        """Send what the user confirmed: greetings on BOSS first, then plain applications."""
        config = self._refresh_greeting_settings(config)
        config["_workbench_stop_event"] = task.stop_requested
        config["_workbench_log"] = lambda message: self._log(task, message)
        config["_workbench_greeting_activity"] = self.greeting_activity.claim
        config["_workbench_greeting_progress"] = lambda current, total: task.report(
            "greeting", current=current, total=total
        )
        config["_workbench_delivery_progress"] = lambda current, total: task.report(
            "delivering", current=current, total=total
        )
        selected_job_ids = [str(job_id) for job_id in config.get("_workbench_job_ids", []) if str(job_id)]
        direct_ids = self._direct_apply_job_ids(selected_job_ids)
        greeting_ids = [job_id for job_id in selected_job_ids if job_id not in direct_ids]
        reports: list[dict] = []
        if greeting_ids or not direct_ids:
            self._send_greeting_batch(task, {**config, "_workbench_job_ids": greeting_ids}, reports)
        if direct_ids and not task.stop_requested.is_set():
            self._submit_application_batch(
                task, {**config, "_workbench_job_ids": [job_id for job_id in selected_job_ids if job_id in direct_ids]},
                reports,
            )

    def _direct_apply_job_ids(self, job_ids: list[str]) -> set[str]:
        """Return the jobs whose platform takes an application without a greeting."""
        if not job_ids:
            return set()
        db = self._get_web_db()
        try:
            placeholders = ",".join("?" for _ in job_ids)
            rows = db.execute(f"SELECT id, source_platform FROM jobs WHERE id IN ({placeholders})", job_ids).fetchall()
        finally:
            db.close()
        return {str(row["id"]) for row in rows if row["source_platform"] in DIRECT_APPLY_PLATFORMS}

    def _report_delivery(self, task: WorkbenchTask, reports: list[dict]) -> None:
        """Publish the totals of this batch. Quotas are per platform; the last one counts."""
        def total(key):
            return sum(int(report.get(key, 0) or 0) for report in reports)

        last = reports[-1]
        task.report(
            "delivering",
            current=total("sent_count") + total("failed_count"),
            metrics={
                "send_requested": total("requested_count"),
                "send_success": total("sent_count"),
                "send_failed": total("failed_count"),
                "send_deferred": total("deferred_count"),
                "send_quota_deferred": total("quota_deferred_count"),
                "send_already_today": int(last.get("already_sent", 0) or 0),
                "send_daily_limit": int(last.get("daily_limit", 0) or 0),
                "send_remaining_quota": int(last.get("remaining_quota", 0) or 0),
            },
        )

    def _finish_delivery(self, task: WorkbenchTask, stop_reason) -> None:
        """Keep the reason a batch ended early and fail the task when continuing is unsafe."""
        if stop_reason:
            task.stop_reason = str(stop_reason)
        if stop_reason in DELIVERY_STOP_LABELS:
            raise RuntimeError(f"发送已安全暂停：检测到{DELIVERY_STOP_LABELS[stop_reason]}")

    def _submit_application_batch(self, task: WorkbenchTask, config: dict, reports: list[dict]) -> None:
        from careerflow.executor.shixiseng import submit_applications

        count = len(config["_workbench_job_ids"])
        task.report("delivering", total=count + sum(int(report.get("requested_count", 0) or 0) for report in reports))
        self._log(task, f"投递 {count} 个实习僧岗位（使用实习僧上的简历，不发送招呼语）")
        report = submit_applications(config, db_path=self.db_path)
        reports.append(report)
        self._report_delivery(task, reports)
        self._log(
            task,
            f"实习僧投递结果：成功 {report['sent_count']}，未成功 {report['failed_count']}，"
            f"未执行 {report['deferred_count']}（共 {count}）",
        )
        if report["deferred_count"]:
            reason = APPLICATION_STOP_LABELS.get(str(report["stop_reason"]), "本轮没有执行")
            self._log(task, f"{report['deferred_count']} 个岗位未投递（{reason}），仍在待确认列表，可以再次确认投递")
        self._finish_delivery(task, report["stop_reason"])

    def _send_greeting_batch(self, task: WorkbenchTask, config: dict, reports: list[dict]) -> None:
        from careerflow.ai.greeter import generate_greetings
        from careerflow.executor.sender import send_greetings

        selected_job_ids = [str(job_id) for job_id in config.get("_workbench_job_ids", []) if str(job_id)]
        if not config.get("_workbench_skip_greeting"):
            task.report("greeting", total=len(selected_job_ids))
            self._log(task, "生成招呼语")
            generated_count = generate_greetings(config, db_path=self.db_path)
            greeting_report = config.get("_workbench_greeting_report", {})
            skipped_existing = int(greeting_report.get("skipped_existing", 0) or 0)
            ready_count = generated_count + skipped_existing
            self._log(
                task,
                f"招呼语准备完成：{ready_count}/{len(selected_job_ids) or ready_count}（新生成 {generated_count}）",
            )
            if task.stop_requested.is_set():
                return
            if selected_job_ids and ready_count < len(selected_job_ids):
                missing_count = len(selected_job_ids) - ready_count
                # 生成失败的岗位保留为待生成且无招呼语文本，本就不会进入发送；其余岗位继续走
                # 现有人工确认、发送窗口与风控规则（#101 回归：不再因部分失败放弃整个批次）。
                self._log(
                    task,
                    f"{missing_count} 个岗位未生成招呼语，已保留为待生成，请在 BOSS 中手动填写；"
                    "其余岗位继续进入发送流程。",
                )
        task.report("delivering", total=len(selected_job_ids))
        self._log(task, "发送招呼语")
        # The workbench must obey the same send window and day-off guard as the CLI.
        # ``force`` remains an explicit CLI-only override and is never implied by a
        # browser button click. Both generation and delivery pin the runtime database
        # so a non-CWD base dir can never split reads/writes across two SQLite files.
        sent_count = send_greetings(config, force=False, db_path=self.db_path)
        report = config.get("_workbench_send_report", {})
        failed_count = int(report.get("failed_count", 0) or 0)
        deferred_count = int(report.get("deferred_count", 0) or 0)
        quota_deferred_count = min(
            int(report.get("quota_deferred_count", 0) or 0),
            deferred_count,
        )
        paused_count = max(deferred_count - quota_deferred_count, 0)
        reports.append({
            "requested_count": len(selected_job_ids), "sent_count": sent_count, **report,
            "quota_deferred_count": quota_deferred_count,
        })
        self._report_delivery(task, reports)
        total_count = len(selected_job_ids) or sent_count + failed_count + deferred_count
        self._log(
            task,
            f"招呼语发送结果：成功 {sent_count}，失败 {failed_count}，待下次发送 {deferred_count}（共 {total_count}）",
        )
        if failed_count:
            self._log(task, f"{failed_count} 个岗位发送失败已单独记录，继续后续流程")
        if quota_deferred_count:
            self._log(task, f"{quota_deferred_count} 个岗位因今日发送额度未执行，已保留在“待发送招呼语”")
        if paused_count:
            why = f"（{reason_label(report['stop_reason'])}）" if report.get("stop_reason") else ""
            self._log(task, f"{paused_count} 个岗位本轮未执行{why}，已保留在“待发送招呼语”")

        self._finish_delivery(task, report.get("stop_reason"))

    def _execute_greet(self, task: WorkbenchTask, config: dict) -> None:
        task.report("greeting")
        from careerflow.ai.greeter import _get_resume_summary, generate_greetings, greeting_config_error

        config = self._refresh_greeting_settings(config)
        config["_workbench_stop_event"] = task.stop_requested
        config["_workbench_log"] = lambda message: self._log(task, message)
        config["_workbench_greeting_activity"] = self.greeting_activity.claim
        config["_workbench_greeting_progress"] = lambda current, total: task.report(
            "greeting", current=current, total=total
        )
        selected_job_ids = [str(job_id) for job_id in config.get("_workbench_job_ids", []) if str(job_id)]
        # 启动前预检简历：缺简历属于配置阻断，直接让任务失败并携带原因，
        # 而不是进入生成流程后静默返回 0、被误报为 completed。
        if error := greeting_config_error(config):
            raise ValueError(error)
        if config.get("profile", {}).get("ai_greeting_enabled", True) and not _get_resume_summary(config):
            self._log(task, "无法读取简历，任务未启动：请先在配置面板上传简历后重试")
            raise RuntimeError("无法读取简历：请先在配置面板上传简历后重试")
        if not selected_job_ids:
            self._log(task, "未选择任何岗位，任务未启动")
            raise ValueError("未选择任何岗位：请通过「生成打招呼用语」选择岗位后重试")
        task.report(total=len(selected_job_ids))
        self._log(task, f"开始为 {len(selected_job_ids)} 个岗位生成招呼语")
        generated_count = generate_greetings(
            config,
            job_ids=selected_job_ids,
            db_path=self.db_path,
        )
        report = config.get("_workbench_greeting_report", {})
        conflict_ids = [str(job_id) for job_id in report.get("conflict_ids", [])]
        preserved_count = int(report.get("skipped_existing", 0) or 0)
        failed_count = int(report.get("failed_count", 0) or 0)
        pause_reason = str(report.get("pause_reason") or "")
        greet_metrics = {
            "greet_requested": len(selected_job_ids),
            "greet_generated": int(generated_count),
            "greet_preserved": preserved_count,
            "greet_failed": failed_count,
            "greet_conflicts": len(conflict_ids),
            "greet_paused": 1 if pause_reason else 0,
        }
        if pause_reason:
            # 暂停原因（鉴权/额度/限流等类别 + 状态码）随指标透出，前端通知与任务面板据此展示具体原因。
            greet_metrics["greet_pause_reason"] = pause_reason
        task.report(
            "greeting",
            current=generated_count + preserved_count + failed_count,
            total=len(selected_job_ids),
            metrics=greet_metrics,
        )
        if conflict_ids:
            task.report(details={"conflict_ids": conflict_ids})
        self._log(
            task,
            "招呼语生成结果：新生成 {generated}，保留现有 {preserved}，失败 {failed}{conflicts}".format(
                generated=int(generated_count),
                preserved=preserved_count,
                failed=failed_count,
                conflicts=f"，状态冲突 {len(conflict_ids)}（岗位状态已变更，招呼语未保存）" if conflict_ids else "",
            ),
        )
        if pause_reason:
            if generated_count or preserved_count:
                # 部分成功：保留 completed 语义，但显式标注提前结束原因与可续跑事实。
                self._log(
                    task,
                    f"AI 服务异常，本轮提前结束：{pause_reason}；已生成内容已保存，剩余岗位下次运行会继续处理。",
                )
            else:
                # 零产出：服务级故障不得伪装成"任务完成"。
                self._log(task, f"AI 服务异常，任务提前结束：{pause_reason}")
                raise RuntimeError(f"招呼语生成已安全暂停：{pause_reason}")
