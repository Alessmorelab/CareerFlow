"""CareerFlow workbench."""

import json
import sqlite3
import time
from contextlib import closing
from copy import deepcopy
from threading import Event
from uuid import uuid4

from bottle import HTTPResponse, request, response

from careerflow.ai.scorer import sanitize_score_trace
from careerflow.clock import Clock
from careerflow.collection.capabilities import DIRECT_APPLY_PLATFORMS, PLATFORM_LABELS, platform_supports
from careerflow.collection.orchestrator import normalize_collection_options
from careerflow.collection_run_store import (
    boss_resume_options,
    get_collection_run,
    list_collection_runs,
)
from careerflow.config import DEFAULT_SCORE_THRESHOLD
from careerflow.db import (
    GREETING_ALLOWED_STATUSES,
    REJECT_ALLOWED_STATUSES,
    count_sent_today,
    get_funnel_stats,
    get_active_platform_safety_lock,
    get_jobs_held_back,
    get_jobs_needing_resume,
    get_jobs_pending_confirmation,
    get_jobs_ready_to_send,
    get_jobs_with_send_errors,
    immediate_transaction,
    reject_jobs,
)
from careerflow.job_ids import InvalidJobIDs, normalize_job_ids
from careerflow.send_gate import sending_block
from careerflow.scoring_run_store import (
    create_scoring_run,
    get_scoring_run,
    list_scoring_runs,
    update_scoring_run,
)
from careerflow.scoring_selection import preview_scoring, select_scoring_jobs, validate_options
from careerflow.web.preflight import check_ai_connection, collect_preflight_checks, error_messages
from careerflow.web.routing import route
from careerflow.web.security import internal_error
from careerflow.web.tasks import (
    TaskAlreadyRunningError,
)


class WorkbenchRoutes:
    @route("/api/workbench")
    def api_workbench(self):
        db = self._get_web_db()
        try:
            config = self.load_config(self.config_path)
            threshold = config.get("scoring", {}).get("threshold", DEFAULT_SCORE_THRESHOLD)
            daily_limit = int(config.get("throttle", {}).get("daily_limit", 30))
            today_sent = count_sent_today(db)
            status = self.task_runner.status()
            return self._json_response(
                {
                    "funnel": get_funnel_stats(db),
                    "funnel_today": get_funnel_stats(db, today=True),
                    "pending_confirmation": [
                        self._serialize_job(job)
                        for job in get_jobs_pending_confirmation(db, threshold)
                        if platform_supports(str(job.get("source_platform") or "boss"), "deliver")
                    ],
                    "held_back": [
                        self._serialize_held_back(job)
                        for job in get_jobs_held_back(db, threshold)
                        if platform_supports(str(job.get("source_platform") or "boss"), "deliver")
                    ],
                    "pending_greetings": [
                        self._serialize_job(job)
                        for job in get_jobs_ready_to_send(db, include_pending_review=True)
                        if platform_supports(str(job.get("source_platform") or "boss"), "deliver")
                    ],
                    "send_errors": [
                        self._serialize_job(job)
                        for job in get_jobs_with_send_errors(db)
                        if platform_supports(str(job.get("source_platform") or "boss"), "deliver")
                    ],
                    "needs_resume": [
                        self._serialize_job(job)
                        for job in get_jobs_needing_resume(db)
                        if platform_supports(str(job.get("source_platform") or "boss"), "chat")
                    ],
                    "send_quota": {
                        "daily_limit": daily_limit,
                        "sent": today_sent,
                        "remaining": max(daily_limit - today_sent, 0),
                        "exhausted": today_sent >= daily_limit,
                    },
                    "send_block": sending_block(config, get_active_platform_safety_lock(db)),
                    "task": status["active"],
                    "active_task": status["active"],
                    "tasks": status.get("tasks", []),
                    "last_task": status["last_task"],
                }
            )
        finally:
            db.close()

    def _serialize_held_back(self, job: dict) -> dict:
        """Add why the score was lowered, so the user can judge without opening the job."""
        trace = sanitize_score_trace(json.loads(job.pop("score_trace"))) or {}
        return {
            **self._serialize_job(job),
            "raw_score": trace.get("raw_score", job["score"]),
            "score_caps": trace.get("caps", []),
            "hard_gaps": trace.get("hard_gaps", []),
        }

    @route("/api/workbench/stream")
    def api_workbench_stream(self):
        if not self.stream_slots.acquire(blocking=False):
            return self._json_response({"error": "事件流连接数已达上限"}, 503)
        response.content_type = "text/event-stream; charset=utf-8"
        response.headers["Cache-Control"] = "no-cache"
        response.headers["X-Accel-Buffering"] = "no"
        return self._leased_task_events()

    def _leased_task_events(self):
        try:
            yield from self._task_events()
        finally:
            self.stream_slots.release()

    def _task_events(self):
        def event(name, data):
            return f"event: {name}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

        previous = object()
        last_id, cursor = None, 0
        heartbeat_at = time.monotonic() + 15
        while True:
            status = self.task_runner.status()
            active = status["active"]
            state = active or {"active_task": None, "stage": "idle"}
            signature = {key: value for key, value in state.items() if key not in {"logs", "updated_at"}}
            if signature != previous:
                yield event("task_state", state)
                previous = signature
            log_task = active or status["last_task"]
            if log_task:
                task_id = log_task["id"]
                if task_id != last_id:
                    last_id, cursor = task_id, 0
                for sequence, line, timestamp in self.task_runner.log_events(task_id, cursor):
                    cursor = sequence
                    yield event("task_log", {"task_id": task_id, "line": line, "timestamp": timestamp})
            if time.monotonic() >= heartbeat_at:
                yield event("heartbeat", {"ts": Clock.utcnow().isoformat(timespec="seconds")})
                heartbeat_at = time.monotonic() + 15
            time.sleep(0.25)

    @route("/api/workbench/preflight", method=["GET", "POST"])
    def api_workbench_preflight(self):
        body = request.json if request.method == "POST" else {}
        body = body if isinstance(body, dict) else {}
        mode = str(body.get("mode") or request.params.get("mode", ""))
        options = body.get("options") if isinstance(body.get("options"), dict) else None
        try:
            config = self.load_config(self.config_path)
            options = self._resolve_collection_resume(mode, options)
            checks = collect_preflight_checks(mode, self._runtime_config(config), options)
            messages = error_messages(checks)
            return self._json_response({"ok": not messages, "messages": messages, "checks": checks})
        except ValueError as e:
            return self._json_response({"ok": False, "messages": [str(e)]}, 400)

    @route("/api/diagnostics/ai")
    def api_ai_diagnostics(self):
        checks = check_ai_connection(self.load_config(self.config_path), required=True)
        messages = error_messages(checks)
        return self._json_response({"ok": not messages, "messages": messages, "checks": checks})

    def _scoring_options_from_body(self, body: dict) -> dict:
        raw_options = body.get("options", body)
        if not isinstance(raw_options, dict):
            raise InvalidJobIDs("评分参数必须是对象")
        # Apply the raw request limit before deduplication. Persisted runs
        # selected by scope can still contain more than 1000 jobs.
        job_ids = normalize_job_ids(raw_options.get("job_ids"), action="选择")
        return validate_options(
            raw_options.get("scope", "pending"),
            raw_options.get("limit"),
            job_ids,
            raw_options.get("force_rescore", False),
        )

    @route("/api/scoring/preview", method="POST")
    def api_scoring_preview(self):
        try:
            body = request.json or {}
            if not isinstance(body, dict):
                raise InvalidJobIDs("请求体必须是对象")
            options = self._scoring_options_from_body(body)
            config = self.load_config(self.config_path)
            max_attempts = config.get("ai", {}).get("scoring_max_attempts", 2)
            db = self._get_web_db()
            try:
                return self._json_response(preview_scoring(db, **options, max_attempts_per_job=max_attempts))
            finally:
                db.close()
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/scoring/start", method="POST")
    def api_scoring_start(self):
        with self.job_mutation_lock:
            return self._api_scoring_start()

    def _api_scoring_start(self):
        self._settle_ended_scoring_runs()
        run_id = str(uuid4())
        db_path = self.db_path
        try:
            body = request.json or {}
            if not isinstance(body, dict):
                raise InvalidJobIDs("请求体必须是对象")
            options = self._scoring_options_from_body(body)
            # force=true 允许结束已暂停的旧评分记录后强制开新任务；running 任务不在此列（issue #100）。
            # 只接受真正的布尔 true：bool("false") 也为真，异常请求会误触发强制重启（#117 review）。
            force = body.get("force", False) is True
            config = self.load_config(self.config_path)
            messages = self._preflight_messages("rescore", config)
            if messages:
                return self._json_response({"error": "请先处理评分启动检查", "messages": messages}, 400)
            active_runs = [
                run
                for run in list_scoring_runs(db_path, limit=None)
                if run.get("status") in {"pending", "running", "stopping", "paused"}
            ]
            running_runs = [run for run in active_runs if run.get("status") != "paused"]
            paused_runs = [run for run in active_runs if run.get("status") == "paused"]
            if running_runs:
                return self._json_response({"error": "已有独立评分任务正在运行，请等待其结束或先停止该任务"}, 409)
            if paused_runs:
                if not force:
                    return self._json_response(
                        {
                            "error": "已有等待恢复的评分任务，请先继续或结束该任务；确认问题已修复后也可强制开始新任务",
                            "code": "scoring_run_paused",
                        },
                        409,
                    )
                for run in paused_runs:
                    self.scoring_requests.discard_run(str(run["id"]))
                    update_scoring_run(
                        db_path,
                        str(run.get("id") or ""),
                        status="stopped",
                        error="已被新的评分任务强制结束",
                    )
            db = self._get_web_db()
            try:
                selected = select_scoring_jobs(db, **options)
            finally:
                db.close()
            job_ids = [str(job["id"]) for job in selected]
            if not job_ids:
                return self._json_response({"error": "没有符合条件的待评分岗位"}, 400)
            stored_options = {
                "scope": options["scope"],
                "limit": options["limit"],
                "force_rescore": options["force_rescore"],
            }
            create_scoring_run(db_path, run_id=run_id, options=stored_options, job_ids=job_ids)
            runtime_options = {"job_ids": job_ids, "force_rescore": options["force_rescore"]}
            update_scoring_run(db_path, run_id, status="running")
            task = self.task_runner.start(
                "score",
                self._task_config(
                    {
                        "_score_run_id": run_id,
                        "_score_options": runtime_options,
                    }
                ),
            )
            update_scoring_run(db_path, run_id, task_id=str(task["id"]))
            return self._json_response({"run": get_scoring_run(db_path, run_id), "task": task})
        except TaskAlreadyRunningError as exc:
            update_scoring_run(db_path, run_id, status="stopped", error=str(exc))
            return self._json_response({"error": str(exc)}, 409)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)
        except (OSError, RuntimeError, sqlite3.Error):
            update_scoring_run(db_path, run_id, status="failed", error="后台评分启动失败")
            return internal_error()

    def _settle_ended_scoring_runs(self):
        """Close an end request that raced with the worker's final callback."""
        db_path = self.db_path
        active = self.task_runner.status().get("active")
        for run in list_scoring_runs(db_path, limit=None, status="stopping"):
            if active and (active.get("id") == run.get("task_id") or active.get("mode") == "score"):
                continue
            update_scoring_run(
                db_path, run["id"], status="stopped", pause_reason="评分处理已退出，历史结果和剩余清单保留"
            )

    @route("/api/scoring/runs")
    def api_scoring_runs(self):
        with self.job_mutation_lock:
            self._settle_ended_scoring_runs()
            return self._json_response(list_scoring_runs(self.db_path))

    @route("/api/scoring/runs/<run_id>/pause", method="POST")
    def api_scoring_pause(self, run_id):
        with self.job_mutation_lock:
            return self._api_scoring_pause(run_id)

    def _api_scoring_pause(self, run_id):
        db_path = self.db_path
        run = get_scoring_run(db_path, run_id)
        if not run:
            return self._json_response({"error": "评分任务不存在"}, 404)
        if run.get("status") != "running":
            return self._json_response(run)
        try:
            task = self.task_runner.stop(str(run.get("task_id") or ""), "用户暂停独立评分")
        except KeyError:
            task = {"status": "stopped"}
        latest = get_scoring_run(db_path, run_id) or run
        if task.get("status") == "stopping" and latest.get("status") == "running":
            return self._json_response({**latest, "pause_requested": True}, 202)
        if task.get("status") == "stopped" and latest.get("status") == "running" and latest.get("remaining_job_ids"):
            latest = update_scoring_run(db_path, run_id, status="paused", pause_reason="用户暂停独立评分") or latest
        return self._json_response(latest)

    @route("/api/scoring/runs/<run_id>/resume", method="POST")
    def api_scoring_resume(self, run_id):
        with self.job_mutation_lock:
            return self._api_scoring_resume(run_id)

    def _api_scoring_resume(self, run_id):
        db_path = self.db_path
        run = get_scoring_run(db_path, run_id)
        if not run:
            return self._json_response({"error": "评分任务不存在"}, 404)
        if run.get("status") != "paused":
            return self._json_response({"error": "只有已暂停的评分任务可以恢复"}, 409)
        remaining = [str(job_id) for job_id in run.get("remaining_job_ids", []) if str(job_id)]
        if not remaining:
            return self._json_response({"error": "该评分任务没有剩余岗位"}, 400)
        config = self.load_config(self.config_path)
        messages = self._preflight_messages("rescore", config)
        if messages:
            return self._json_response({"error": "请先处理评分启动检查", "messages": messages}, 400)
        force_rescore = bool(run.get("options", {}).get("force_rescore"))
        db = self._get_web_db()
        try:
            eligible = select_scoring_jobs(
                db,
                scope="selected",
                limit=None,
                job_ids=remaining,
                force_rescore=force_rescore,
            )
        finally:
            db.close()
        remaining = [str(job["id"]) for job in eligible]
        if not remaining:
            completed = update_scoring_run(db_path, run_id, status="completed", remaining_job_ids=[])
            return self._json_response(completed)
        try:
            update_scoring_run(db_path, run_id, status="running", remaining_job_ids=remaining)
            task = self.task_runner.start(
                "score",
                self._task_config(
                    {
                        "_score_run_id": run_id,
                        "_score_options": {"job_ids": remaining, "force_rescore": force_rescore},
                    }
                ),
            )
            update_scoring_run(db_path, run_id, task_id=str(task["id"]))
            return self._json_response({"run": get_scoring_run(db_path, run_id), "task": task})
        except TaskAlreadyRunningError as exc:
            update_scoring_run(db_path, run_id, status="paused", pause_reason=str(exc))
            return self._json_response({"error": str(exc)}, 409)

    @route("/api/scoring/runs/<run_id>/end", method="POST")
    def api_scoring_end(self, run_id):
        with self.job_mutation_lock:
            return self._end_scoring_run(run_id)

    def _end_scoring_run(self, run_id):
        db_path = self.db_path
        run = get_scoring_run(db_path, run_id)
        if not run:
            return self._json_response({"error": "评分任务不存在"}, 404)
        self.scoring_requests.discard_run(run_id)
        if run.get("status") in {"completed", "completed_with_errors", "failed", "stopped"}:
            return self._json_response(run)
        # Paused checkpoints may be emitted while the worker is still unwinding.
        active = self.task_runner.status().get("active")
        if active and active.get("id") == run.get("task_id"):
            update_scoring_run(db_path, run_id, status="stopping")
            try:
                self.task_runner.stop(str(active["id"]), "用户结束独立评分")
            except KeyError:
                pass
            latest = get_scoring_run(db_path, run_id)
            if latest and latest.get("status") == "stopping":
                # _execute_score finalizes this after it has stopped writing.
                return self._json_response(latest, 202)
            return self._json_response(latest)
        # Keep the checkpoint as an audit trail; status alone releases references.
        ended = update_scoring_run(
            db_path, run_id, status="stopped", pause_reason="用户结束失效或暂停的独立评分，历史结果保留"
        )
        return self._json_response(ended)

    def _resolve_collection_resume(self, mode: str, options: dict | None) -> dict | None:
        if options and options.get("resume_run_id"):
            if mode != "collect" or not isinstance(options["resume_run_id"], str):
                raise ValueError("请在岗位采集中继续原 BOSS 任务")
            return boss_resume_options(self.db_path, options["resume_run_id"])
        return options

    @route("/api/workbench/task", method="POST")
    def api_workbench_task_start(self):
        try:
            body = request.json or {}
            if not isinstance(body, dict):
                return self._json_response({"error": "请求体必须是对象"}, 400)
            mode = str(body.get("mode", ""))
            if mode == "greet":
                # greet 必须走 /api/workbench/greetings 携带岗位选择，通用入口无 job_ids
                # 只会产生"零岗位成功任务"。
                return self._json_response({"error": "生成招呼语请使用「生成打招呼用语」并选择岗位"}, 400)
            base_config = self.load_config(self.config_path)
            options = body.get("options") if isinstance(body.get("options"), dict) else None
            try:
                options = self._resolve_collection_resume(mode, options)
            except ValueError as exc:
                return self._json_response({"error": str(exc)}, 400)
            collection_options = None
            if mode == "collect":
                try:
                    collection_options = normalize_collection_options(base_config, options)
                except ValueError as exc:
                    return self._json_response({"error": str(exc)}, 400)
            elif mode == "full":
                try:
                    collection_options = normalize_collection_options(base_config, options)
                    if collection_options.get("continuous_collection", {}).get("enabled"):
                        raise ValueError("持续采集不能用于完整流程")
                except ValueError as exc:
                    return self._json_response({"error": str(exc)}, 400)
                collection_only = [
                    platform
                    for platform in collection_options["platform_order"]
                    if not platform_supports(platform, "deliver")
                ]
                if collection_only:
                    return self._json_response(
                        {
                            "error": "智联、前程无忧和猎聘当前只支持单独采集，不能进入发送全流程",
                            "collection_only_platforms": collection_only,
                        },
                        400,
                    )
                collection_options["auto_score"] = True
            messages = self._preflight_messages(mode, base_config, collection_options)
            if messages:
                return self._json_response({"error": "请先处理启动前检查", "messages": messages}, 400)
            extra = {"_collection_options": collection_options} if collection_options is not None else {}
            before_start = None
            if collection_options is not None and not collection_options.get("resume_run_id"):
                # Persist only non-secret collection preferences so the next dialog can
                # restore each platform's independent fields and queue order.
                base_config["collection"] = {
                    **(base_config.get("collection") if isinstance(base_config.get("collection"), dict) else {}),
                    "default_order": collection_options["platform_order"],
                    "auto_score_default": collection_options["auto_score"],
                }
                platform_configs = (
                    deepcopy(base_config.get("platforms")) if isinstance(base_config.get("platforms"), dict) else {}
                )
                selected_platforms = set(collection_options["platform_order"])
                for platform, value in collection_options["platforms"].items():
                    platform_configs[platform] = {
                        **(platform_configs.get(platform) if isinstance(platform_configs.get(platform), dict) else {}),
                        "enabled": platform in selected_platforms,
                        "search": value,
                    }
                for platform in PLATFORM_LABELS:
                    if platform not in selected_platforms and isinstance(platform_configs.get(platform), dict):
                        platform_configs[platform]["enabled"] = False
                base_config["platforms"] = platform_configs
                legacy_search = base_config.get("search")
                if "boss" in selected_platforms and isinstance(legacy_search, dict) and legacy_search.get("filters"):
                    # Old search filters are a fallback for BOSS; a stale copy would undo a choice of 不限.
                    base_config["search"] = {
                        **legacy_search, "filters": collection_options["platforms"]["boss"]["filters"],
                    }

                def persist_collection_options():
                    self._write_config(base_config)

                before_start = persist_collection_options
            with self.job_mutation_lock:
                task = self.task_runner.start(
                    mode, {**base_config, **extra, "_workbench_live_greeting_settings": True}, before_start=before_start
                )
            return self._json_response(task)
        except TaskAlreadyRunningError as e:
            return self._json_response({"error": str(e)}, 409)

    @route("/api/collection/runs")
    def api_collection_runs(self):
        try:
            limit = self._integer_param("limit", 20, minimum=1, maximum=200)
            return self._json_response(list_collection_runs(self.db_path, limit=limit))
        except (TypeError, ValueError) as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/collection/sessions")
    def api_collection_sessions(self):
        from careerflow.collection_session_store import list_sessions

        return self._json_response(list_sessions(self.db_path))

    @route("/api/collection/sessions/<session_id>/<action>", method="POST")
    def api_collection_session_action(self, session_id, action):
        from careerflow.collection_session_store import request_session_action

        try:
            request_session_action(self.db_path, session_id, action)
            return self._json_response({"ok": True})
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/collection/runs/<run_id>")
    def api_collection_run_detail(self, run_id):
        run = get_collection_run(self.db_path, run_id)
        if not run:
            return self._json_response({"error": "采集运行记录不存在"}, 404)
        return self._json_response(run)

    @route("/api/workbench/task/<task_id>/stop", method="POST")
    def api_workbench_task_stop(self, task_id):
        try:
            return self._json_response(self.task_runner.stop(task_id))
        except KeyError:
            return self._json_response({"error": "任务不存在"}, 404)

    @route("/api/workbench/deliver", method="POST")
    def api_workbench_deliver(self):
        try:
            body, raw_ids = self._job_action_payload()
            job_ids = normalize_job_ids(raw_ids, required=True)
            direct_send = body.get("direct_send") is True
            config = self._task_config({"_workbench_job_ids": job_ids})
            if direct_send:
                config["_workbench_skip_greeting"] = True
            elif set(job_ids) - self._direct_apply_job_ids(job_ids):
                from careerflow.ai.greeter import greeting_config_error

                if error := greeting_config_error(config):
                    return self._json_response({"error": error}, 400)

            def approve(ids=job_ids):
                self._approve_delivery(ids, direct_send=direct_send)

            block = self._sending_block(config, job_ids)
            with self.job_mutation_lock:
                active = self.task_runner.status().get("active")
                runtime = self.task_runner.active_runtime_task(active["id"]) if active else None
                confirms_full_run = (
                    not direct_send and runtime and runtime.status == "running" and runtime.mode == "full"
                    and not runtime.context.get("confirmation_complete")
                )
                if block and not confirms_full_run:
                    # Accepting the jobs would change nothing and look like success.
                    return self._json_response(
                        {"error": block["message"], "code": "sending_blocked", "send_block": block}, 409
                    )
                if runtime and runtime.status == "running":
                    if runtime.context.get("delivering"):
                        payload, _ = self._queue_active_delivery(
                            runtime,
                            job_ids,
                            direct_send=direct_send,
                            approve=approve,
                        )
                        return self._json_response(payload)
                    if runtime.context.get("monitoring"):
                        return self._json_response(
                            self._queue_monitor_delivery(
                                runtime,
                                job_ids,
                                direct_send=direct_send,
                                approve=approve,
                            )
                        )
                    if confirms_full_run:
                        approve()
                        runtime.context["confirmed_job_ids"] = job_ids
                        runtime.context["delivery_requested"] = True
                        event = runtime.context.get("confirmation_event")
                        if isinstance(event, Event):
                            event.set()
                        # The run goes on: greetings are written now and wait for the next sending time.
                        return self._json_response({**runtime.snapshot(), "send_block": block})
                if active:
                    raise TaskAlreadyRunningError(
                        f"当前已有后台任务「{active.get('label', '未知任务')}」正在运行或停止中，请等待其完全结束"
                    )
                approve()
                task = self.task_runner.start("deliver", config)
                return self._json_response(task)
        except HTTPResponse:
            raise
        except TaskAlreadyRunningError as exc:
            return self._json_response({"error": str(exc)}, 409)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

    def _sending_block(self, config, job_ids):
        """Why none of these jobs can go out now: the hours, a rest day, a cooldown or the daily limit."""
        with closing(self._get_web_db()) as db:
            if block := sending_block(config, get_active_platform_safety_lock(db)):
                return block
            marks = ",".join("?" for _ in job_ids)
            platforms = {
                str(row[0] or "boss")
                for row in db.execute(f"SELECT DISTINCT source_platform FROM jobs WHERE id IN ({marks})", job_ids)
            }
            limit = int(config.get("throttle", {}).get("daily_limit", 30))
            if not platforms or any(count_sent_today(db, platform) < limit for platform in platforms):
                return None
        return {
            "reason": "daily_limit", "opens_at": None, "setting": "修改每日上限",
            "message": f"今天已经达到每日发送上限（{limit} 条），明天可以继续。",
        }

    def _approve_delivery(self, job_ids, *, direct_send):
        def conflict(payload, status):
            raise HTTPResponse(
                json.dumps(payload, ensure_ascii=False),
                status,
                {"Content-Type": "application/json; charset=utf-8"},
            )

        if not job_ids:
            return
        with closing(self._get_web_db()) as db, immediate_transaction(db):
            placeholders = ",".join("?" for _ in job_ids)
            rows = db.execute(
                f"""SELECT id, status, greeting, greeting_selection, source_platform
				FROM jobs WHERE deleted_at IS NULL AND id IN ({placeholders})""",
                job_ids,
            ).fetchall()
            active_ids = {str(row["id"]) for row in rows}
            invalid_ids = [job_id for job_id in job_ids if job_id not in active_ids]
            if invalid_ids:
                conflict({"error": "所选岗位不存在或已进入回收站", "invalid_ids": invalid_ids}, 409)
            unsupported = [
                str(row["id"])
                for row in rows
                if not platform_supports(str(row["source_platform"] or "boss"), "deliver")
            ]
            if unsupported:
                conflict(
                    {
                        "error": "所选岗位的平台暂不支持投递动作",
                        "unsupported_platform": "unknown",
                        "invalid_ids": unsupported,
                    },
                    403,
                )
            pending_review_ids = [str(row["id"]) for row in rows if str(row["greeting_selection"] or "") == "pending"]
            if pending_review_ids:
                conflict(
                    {
                        "error": "请先预览并选择原文或优化版，再发送招呼语",
                        "code": "greeting_review_required",
                        "invalid_ids": pending_review_ids,
                    },
                    409,
                )
            allowed_statuses = {"ready", "approved", "error"} if direct_send else {"ready", "approved"}
            completed_statuses = {"sent", "replied", "resume_sent", "needs_resume", "follow_up_sent"}
            already_sent_ids = {str(row["id"]) for row in rows if str(row["status"] or "") in completed_statuses}
            missing_greeting_ids = {
                str(row["id"])
                for row in rows
                if direct_send
                and str(row["status"] or "") in allowed_statuses
                and not str(row["greeting"] or "").strip()
                and row["source_platform"] not in DIRECT_APPLY_PLATFORMS
            }
            not_ready_ids = {
                str(row["id"])
                for row in rows
                if str(row["status"] or "") not in allowed_statuses
                and str(row["status"] or "") not in completed_statuses
            }
            invalid_status_ids = [
                job_id
                for job_id in job_ids
                if job_id in already_sent_ids or job_id in missing_greeting_ids or job_id in not_ready_ids
            ]
            if invalid_status_ids:
                if already_sent_ids and not missing_greeting_ids and not not_ready_ids:
                    error = "所选岗位已经投递，不能重复发送"
                elif missing_greeting_ids and not already_sent_ids and not not_ready_ids:
                    error = "所选岗位尚未生成招呼语，不能直接发送"
                elif not_ready_ids and not already_sent_ids and not missing_greeting_ids:
                    error = "所选岗位尚未完成评分筛选或人工确认，暂不能投递"
                else:
                    error = "所选岗位包含尚未准备好、缺少招呼语或已经投递的岗位，暂不能投递"
                conflict(
                    {
                        "error": error,
                        "invalid_ids": invalid_status_ids,
                        "already_sent_ids": [job_id for job_id in job_ids if job_id in already_sent_ids],
                        "not_ready_ids": [job_id for job_id in job_ids if job_id in not_ready_ids],
                        "missing_greeting_ids": [job_id for job_id in job_ids if job_id in missing_greeting_ids],
                    },
                    409,
                )

            db.executemany(
                "UPDATE jobs SET status = 'approved', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                [(job_id,) for job_id in job_ids],
            )
            detail = "Web Dashboard 确认直接发送" if direct_send else "Web Dashboard 确认投递"
            db.executemany(
                "INSERT INTO history(job_id, action, detail) VALUES (?, 'approved', ?)",
                [(job_id, detail) for job_id in job_ids],
            )

    @route("/api/workbench/reject", method="POST")
    def api_workbench_reject(self):
        try:
            _, raw_ids = self._job_action_payload()
            job_ids = normalize_job_ids(raw_ids, required=True)

            db = self._get_web_db()
            try:
                placeholders = ",".join("?" for _ in job_ids)
                rows = db.execute(
                    f"SELECT id, status FROM jobs WHERE deleted_at IS NULL AND id IN ({placeholders})",
                    job_ids,
                ).fetchall()
                expected_statuses = {str(row["id"]): str(row["status"] or "") for row in rows}
                invalid_ids = [
                    job_id for job_id in job_ids if expected_statuses.get(job_id) not in REJECT_ALLOWED_STATUSES
                ]
                if invalid_ids:
                    return self._json_response(
                        {
                            "error": "所选岗位状态不允许放弃",
                            "code": "reject_status_blocked",
                            "invalid_ids": invalid_ids,
                        },
                        409,
                    )
                result = reject_jobs(db, job_ids, expected_statuses=expected_statuses)
                if result["invalid_ids"]:
                    return self._json_response(
                        {
                            "error": "岗位状态已变化，放弃操作未执行",
                            "code": "reject_status_blocked",
                            "invalid_ids": result["invalid_ids"],
                        },
                        409,
                    )
            finally:
                db.close()

            return self._json_response({"success": True, "count": result["affected_count"]})
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/workbench/greetings", method="POST")
    def api_workbench_generate_greetings(self):
        """Start a background task that generates greetings for selected jobs without sending them."""
        try:
            body, raw_ids = self._job_action_payload()
            job_ids = normalize_job_ids(raw_ids, required=True)
            from careerflow.ai.greeter import greeting_config_error

            if error := greeting_config_error(self.load_config(self.config_path)):
                return self._json_response({"error": error}, 400)

            with self.job_mutation_lock:
                db = self._get_web_db()
                try:
                    placeholders = ",".join("?" for _ in job_ids)
                    rows = db.execute(
                        f"SELECT id, status, source_platform, greeting_reviewed_at FROM jobs WHERE deleted_at IS NULL AND id IN ({placeholders})",
                        job_ids,
                    ).fetchall()
                finally:
                    db.close()
                if any(not platform_supports(row["source_platform"] or "boss", "greet") for row in rows):
                    return self._json_response({"error": "所选平台不支持生成招呼语，请通过原始链接手动投递。"}, 409)
                by_id = {str(row["id"]): str(row["status"] or "") for row in rows}
                invalid_ids = [job_id for job_id in job_ids if by_id.get(job_id) not in GREETING_ALLOWED_STATUSES]
                if invalid_ids:
                    return self._json_response(
                        {
                            "error": "所选岗位状态不允许生成招呼语",
                            "code": "greeting_status_blocked",
                            "invalid_ids": invalid_ids,
                        },
                        409,
                    )

                reviewed_ids = [str(row["id"]) for row in rows if row["greeting_reviewed_at"]]
                if body.get("regenerate") is True and reviewed_ids:
                    return self._json_response(
                        {
                            "error": "招呼语已人工确认，请使用手动编辑修改最终版本",
                            "code": "greeting_reviewed",
                            "invalid_ids": reviewed_ids,
                        },
                        409,
                    )
                task = self.task_runner.start(
                    "greet",
                    self._task_config(
                        {
                            "_workbench_job_ids": job_ids,
                            "_workbench_regenerate": body.get("regenerate") is True,
                        }
                    ),
                )
            return self._json_response({"success": True, "task": task})
        except TaskAlreadyRunningError as e:
            return self._json_response({"error": str(e)}, 409)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)
