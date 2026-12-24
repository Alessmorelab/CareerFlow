"""CareerFlow jobs."""

import math

from bottle import HTTPError, HTTPResponse, request, response

from careerflow.ai.credentials import get_ai_api_key
from careerflow.ai.scorer import sanitize_score_trace
from careerflow.cancellation import OperationCancelled
from careerflow.collection.capabilities import PLATFORM_LABELS, platform_supports
from careerflow.db import (
    GREETING_ALLOWED_STATUSES,
    JobDeletionConflictError,
    JobManualSentConflictError,
    JobStatusConflictError,
    add_history,
    edit_job_greeting,
    get_score_trace,
    immediate_transaction,
    mark_external_jobs_sent,
    permanent_delete_jobs,
    restore_jobs,
    select_job_greeting,
    soft_delete_jobs,
    update_job_status,
    update_jobs_manual_status,
)
from careerflow.employment import RECRUITMENT_LABELS
from careerflow.job_export import InvalidJobSelectionError, export_jobs, export_row_count
from careerflow.job_filters import (
    blocked_company_clause,
    city_base_name,
    city_match_clause,
    job_keyword_match_clause,
    job_numeric_filters,
)
from careerflow.job_ids import InvalidJobIDs
from careerflow.redaction import redact_sensitive, sensitive_values
from careerflow.web.resume_paths import configured_resume_file, protected_file, resume_file
from careerflow.web.resume_upload import ResumeUploadError
from careerflow.web.routing import route


class JobRoutes:
    @route("/api/jobs")
    def api_jobs(self):
        return self._search_jobs(legacy_list=True)

    def _optional_float_param(self, name: str, *, minimum: float = 0, maximum: float | None = None):
        raw_value = request.params.get(name)
        if raw_value in (None, ""):
            return None
        try:
            value = float(raw_value)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{name} 必须是数字") from exc
        if not math.isfinite(value):
            raise ValueError(f"{name} 必须是有限数字")
        if value < minimum or (maximum is not None and value > maximum):
            raise ValueError(f"{name} 超出允许范围")
        return value

    def _integer_param(self, name: str, default: int, *, minimum: int, maximum: int | None = None):
        raw_value = request.params.get(name, str(default))
        try:
            value = int(raw_value)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{name} 必须是整数") from exc
        if value < minimum or value > (maximum if maximum is not None else 2**63 - 1):
            raise ValueError(f"{name} 超出允许范围")
        return value

    def _score_trace_missing_state(self, job: dict) -> str:
        """Classify a missing trace without inferring an AI failure from incomplete evidence."""
        reason = str(job.get("score_reason") or "").strip()
        if reason.startswith("预筛不通过:"):
            return "prefilter_only"
        if reason.startswith(("AI评分失败:", "AI 评分失败:", "评分失败:")):
            return "failed"
        if reason or str(job.get("status") or "") in {
            "scored",
            "ready",
            "approved",
            "rejected",
            "sent",
            "replied",
            "resume_sent",
            "needs_resume",
            "follow_up_sent",
        }:
            return "legacy_missing"
        return "unavailable"

    def _query_values(self, name: str) -> list[str]:
        """Read repeated query values while keeping the old single-value form valid.

        ``decode()`` is required: raw query values keep WSGI latin-1 bytes, so Chinese
        filter values (学历、城市) would never match the database without it.
        """
        values = request.query.decode().getall(name)
        return [str(value).strip() for value in values if str(value).strip()]

    @route("/api/jobs/search")
    def api_job_search(self):
        return self._search_jobs()

    def _search_jobs(self, *, legacy_list=False):
        try:
            minimum_score = self._optional_float_param("min_score", maximum=100)
            salary_min = self._optional_float_param("salary_min_k" if "salary_min_k" in request.query else "salary_min")
            salary_max = self._optional_float_param("salary_max_k" if "salary_max_k" in request.query else "salary_max")
            hr_days = (
                self._integer_param("hr_active_max_days", 0, minimum=0)
                if "hr_active_max_days" in request.query
                else None
            )
            limit = self._integer_param(
                "limit", 100 if legacy_list else 15, minimum=1, maximum=500 if legacy_list else 100
            )
            deleted = request.params.get("deleted", "active")
            if deleted not in {"active", "only", "all"}:
                raise ValueError("deleted 参数无效")
            offset = self._integer_param("offset", 0, minimum=0)
            if salary_min is not None and salary_max is not None and salary_min > salary_max:
                raise ValueError("最低薪资不能高于最高薪资")
            created_within = request.params.get("created_within", "").strip()
            if created_within and created_within not in {"today", "3d", "7d"}:
                raise ValueError("created_within 参数无效")
            recruitment_types = self._query_values("recruitment_type")
            if any(value not in {*RECRUITMENT_LABELS, "unknown"} for value in recruitment_types):
                raise ValueError("recruitment_type 参数无效")
            education_filters = self._query_values("education")
            if any(
                value not in {"博士", "硕士", "本科", "大专", "不限", "其他", "unknown"} for value in education_filters
            ):
                raise ValueError("education 参数无效")
            sort_by = request.params.get("sort_by", "score" if legacy_list else "created_at").strip()
            if sort_by not in {
                "salary",
                "salary_min_k",
                "salary_max_k",
                "education",
                "score",
                "status",
                "hr_active",
                "hr_active_days",
                "created_at",
                "updated_at",
            }:
                raise ValueError("sort_by 参数无效")
            sort_order = request.params.get("sort_order", "desc").strip().lower()
            if sort_order not in {"asc", "desc"}:
                raise ValueError("sort_order 参数无效")
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

        query = "SELECT * FROM jobs"
        conditions = (
            [] if deleted == "all" else ["deleted_at IS NULL" if deleted == "active" else "deleted_at IS NOT NULL"]
        )
        params = []
        keyword = (request.query.getunicode("keyword") or request.query.getunicode("q") or "").strip()
        status_filters = self._query_values("status")
        if keyword:
            keyword_clause, keyword_params = job_keyword_match_clause(keyword)
            conditions.append(keyword_clause)
            params.extend(keyword_params)
        if minimum_score is not None:
            conditions.append("score >= ?")
            params.append(minimum_score)
        if status_filters:
            placeholders = ",".join("?" for _ in status_filters)
            conditions.append(f"status IN ({placeholders})")
            params.extend(status_filters)
        source_platforms = self._query_values("platform") or self._query_values("source_platform")
        if source_platforms:
            if any(value not in PLATFORM_LABELS for value in source_platforms):
                return self._json_response({"error": "source_platform 参数无效"}, 400)
            placeholders = ",".join("?" for _ in source_platforms)
            conditions.append(f"COALESCE(source_platform, 'boss') IN ({placeholders})")
            params.extend(source_platforms)
        city_filters = self._query_values("city")
        if city_filters:
            city_clause, city_params = city_match_clause(city_filters)
            conditions.append(city_clause)
            params.extend(city_params)
        if recruitment_types:
            placeholders = ",".join("?" for _ in recruitment_types)
            conditions.append(f"COALESCE(recruitment_type, 'unknown') IN ({placeholders})")
            params.extend(recruitment_types)
        if education_filters:
            education_conditions = []
            for value in education_filters:
                if value == "unknown":
                    education_conditions.append("COALESCE(TRIM(education), '') = ''")
                else:
                    education_conditions.append("education LIKE ?")
                    params.append(f"%{value}%")
            conditions.append(f"({' OR '.join(education_conditions)})")
        if created_within == "today":
            conditions.append("created_at >= datetime('now', 'localtime', 'start of day', 'utc')")
        elif created_within == "3d":
            conditions.append("created_at >= datetime('now', '-3 days')")
        elif created_within == "7d":
            conditions.append("created_at >= datetime('now', '-7 days')")
        numeric_conditions, numeric_params = job_numeric_filters(salary_min, salary_max, hr_days)
        conditions.extend(numeric_conditions)
        params.extend(numeric_params)
        config = self.load_config(self.config_path)
        blocked = config.get("profile", {}).get("blocked_companies", [])
        blocked_clause, blocked_params = blocked_company_clause(blocked)
        if deleted == "active":
            conditions.append(blocked_clause)
            params.extend(blocked_params)
        where = " WHERE " + " AND ".join(conditions) if conditions else ""
        sort_expressions = {
            "salary": "salary_min_k",
            "salary_min_k": "salary_min_k",
            "salary_max_k": "salary_max_k",
            "education": "CASE TRIM(COALESCE(education, '')) WHEN '博士' THEN 5 WHEN '硕士' THEN 4 WHEN '本科' THEN 3 WHEN '大专' THEN 2 WHEN '不限' THEN 1 ELSE 0 END",
            "score": "score",
            "status": "status",
            "hr_active": "hr_active_days",
            "hr_active_days": "hr_active_days",
            "created_at": "created_at",
            "updated_at": "updated_at",
        }
        sort = sort_expressions[sort_by]
        order = f" ORDER BY {sort} {sort_order.upper()} NULLS LAST, created_at DESC, score DESC, id"
        db = self._get_web_db()
        try:
            with db:
                db.execute("BEGIN")
                total = db.execute(f"SELECT COUNT(*) FROM jobs{where}", params).fetchone()[0]
                rows = db.execute(
                    f"{query}{where}{order} LIMIT ? OFFSET ?",
                    (*params, limit, offset),
                ).fetchall()
                items = [self._serialize_job(row, config=config) for row in rows]
                if legacy_list:
                    response.headers["X-Total-Count"] = str(total)
                    return self._json_response(items)
                all_total = db.execute(
                    f"SELECT COUNT(*) FROM jobs WHERE deleted_at IS NULL AND {blocked_clause}",
                    blocked_params,
                ).fetchone()[0]
                city_options = sorted(
                    {
                        city_base_name(row[0])
                        for row in db.execute(
                            "SELECT DISTINCT city FROM jobs WHERE deleted_at IS NULL AND TRIM(COALESCE(city, '')) <> ''"
                        )
                    }
                )
                return self._json_response(
                    {
                        "items": items,
                        "total": total,
                        "all_total": all_total,
                        "city_options": city_options,
                        "limit": limit,
                        "offset": offset,
                    }
                )
        finally:
            db.close()

    def _greeting_edit_blocked_response(self, job_id):
        activity = self.greeting_activity.get(job_id)
        label = {"generating": "正在生成", "sending": "正在发送", "editing": "正在保存"}.get(activity, "正在处理")
        return self._json_response(
            {
                "error": f"这条招呼语{label}，请稍后重试；其他岗位仍可选择和编辑",
                "code": "greeting_edit_busy",
            },
            409,
        )

    @route("/api/jobs/<job_id>/greeting", method="POST")
    def api_job_update_greeting(self, job_id):
        """Update the greeting text for a single job."""
        body = request.json or {}
        greeting = str(body.get("greeting") or "").strip()
        if not greeting:
            return self._json_response({"error": "招呼语不能为空"}, 400)
        if len(greeting) > 300:
            return self._json_response({"error": "招呼语不能超过300字"}, 400)

        if body.get("confirmed") is not True:
            return self._json_response({"error": "保存招呼语需要 confirmed=true"}, 400)

        # 编辑和后台读取文案共用单岗位占用，避免发送旧快照；不锁住其他岗位。
        with self.job_mutation_lock, self.greeting_activity.claim(job_id, "editing") as acquired:
            if not acquired:
                return self._greeting_edit_blocked_response(job_id)

            db = self._get_web_db()
            try:
                row = db.execute(
                    "SELECT id, status FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)
                ).fetchone()
                if not row:
                    return self._json_response({"error": "岗位不存在或已进入回收站"}, 404)
                status = str(row["status"] or "")
                if status not in GREETING_ALLOWED_STATUSES:
                    return self._json_response(
                        {
                            "error": "当前岗位状态不能修改招呼语",
                            "code": "greeting_status_blocked",
                        },
                        409,
                    )
                if not edit_job_greeting(db, job_id, greeting, expected_status=status):
                    return self._json_response(
                        {
                            "error": "岗位状态已变化，招呼语未保存",
                            "code": "greeting_status_blocked",
                        },
                        409,
                    )
            finally:
                db.close()
        return self._json_response({"success": True, "greeting": greeting})

    @route("/api/jobs/<job_id>")
    def api_job_detail(self, job_id):
        db = self._get_web_db()
        try:
            row = db.execute("SELECT * FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)).fetchone()
            if not row:
                return self._json_response({"error": "岗位不存在"}, 404)
            return self._json_response(self._serialize_job(row))
        finally:
            db.close()

    @route("/api/jobs/<job_id>/greeting-selection", method="POST")
    def api_job_greeting_selection(self, job_id):
        body = request.json or {}
        db = self._get_web_db()
        try:
            with self.job_mutation_lock, self.greeting_activity.claim(job_id, "editing") as acquired:
                if not acquired:
                    return self._greeting_edit_blocked_response(job_id)
                updated = select_job_greeting(
                    db,
                    job_id,
                    str(body.get("selection") or ""),
                    edited_greeting=str(body.get("greeting") or ""),
                    confirmed=body.get("confirmed") is True,
                )
            return self._json_response(self._serialize_job(updated))
        except KeyError:
            return self._json_response({"error": "岗位不存在"}, 404)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 409)
        finally:
            db.close()

    @route("/api/jobs/<job_id>/score-trace")
    def api_job_score_trace(self, job_id):
        """Expose the latest validated score explanation without changing job-list payloads."""
        db = self._get_web_db()
        try:
            job = db.execute(
                "SELECT id, status, score_reason FROM jobs WHERE id = ? AND deleted_at IS NULL",
                (job_id,),
            ).fetchone()
            if not job:
                return self._json_response({"error": "job_not_found"}, 404)
            found, stored_trace = get_score_trace(db, job_id)
            trace = sanitize_score_trace(stored_trace) if found else None
            if trace is not None:
                return self._json_response({"job_id": job_id, "state": "available", "trace": trace})
            state = "unavailable" if found else self._score_trace_missing_state(dict(job))
            return self._json_response({"job_id": job_id, "state": state})
        finally:
            db.close()

    @route("/api/jobs/<job_id>/mark-resume-sent", method="POST")
    def api_job_mark_resume_sent(self, job_id):
        db = self._get_web_db()
        try:
            with self.job_mutation_lock, immediate_transaction(db):
                row = db.execute(
                    "SELECT source_platform, status FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)
                ).fetchone()
                if not row:
                    return self._json_response({"error": "岗位不存在或已进入回收站"}, 404)
                if not platform_supports(str(row["source_platform"] or "boss"), "chat"):
                    return self._json_response({"error": "该岗位来源平台当前不支持简历发送链路"}, 403)
                if row["status"] == "resume_sent":
                    return self._json_response({"success": True, "already_resolved": True})
                if row["status"] != "needs_resume":
                    return self._json_response({"error": "当前岗位没有待发送的定制简历"}, 409)
                update_job_status(db, job_id, "resume_sent", commit=False)
                add_history(db, job_id, "resume_sent", "Web Dashboard 标记定制简历已发送", commit=False)
                return self._json_response({"success": True})
        finally:
            db.close()

    def _job_resume_file(self, value, suffixes):
        try:
            return resume_file(value, data_dir=self.data_dir, base_dir=self.base_dir, suffixes=suffixes)
        except ResumeUploadError:
            raise HTTPError(404) from None

    @route("/api/jobs/<job_id>/resume/download")
    def api_job_resume_download(self, job_id):
        db = self._get_web_db()
        try:
            row = db.execute("SELECT resume_path FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)).fetchone()
            if not row or not row["resume_path"]:
                return self._json_response({"error": "定制简历不存在"}, 404)
            resume_path = self._job_resume_file(row["resume_path"], {".pdf", ".md"})
            if not resume_path.exists():
                return self._json_response({"error": "定制简历文件不存在"}, 404)
            return protected_file(
                resume_path,
                "application/pdf" if resume_path.suffix.lower() == ".pdf" else "text/plain; charset=utf-8",
                download=True,
            )
        finally:
            db.close()

    @route("/api/jobs/<job_id>/resume/generate", method="POST")
    def api_job_resume_generate(self, job_id):
        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
        db = self._get_web_db()
        try:
            row = db.execute("SELECT id FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)).fetchone()
            if not row:
                return self._json_response({"error": "岗位不存在或已进入回收站"}, 404)
        finally:
            db.close()

        config = self._task_config()
        base_resume = configured_resume_file(config)
        if not base_resume or not base_resume.is_file():
            return self._json_response({"error": "请先在系统配置页上传基础简历"}, 400)
        if not get_ai_api_key(config):
            return self._json_response({"error": "请先在系统配置页填写当前 AI 服务的 API Key"}, 400)

        from careerflow.ai.resume import generate_tailored_resume, get_last_resume_failure_reason

        try:
            with self._browser_execution() as runtime_config:
                resume_path = generate_tailored_resume(job_id, runtime_config)
        except OperationCancelled:
            return self._json_response({"error": "已停止生成定制简历"}, 409)
        except HTTPResponse:
            raise

        if not resume_path:
            reason = redact_sensitive(
                get_last_resume_failure_reason(job_id) or "定制简历生成失败，请检查 AI 配置与基础简历后重试",
                sensitive_values(runtime_config),
            )
            return self._json_response({"error": reason}, 400)

        db = self._get_web_db()
        try:
            updated = db.execute(
                "SELECT resume_review_status, resume_image_path FROM jobs WHERE id = ? AND deleted_at IS NULL",
                (job_id,),
            ).fetchone()
            add_history(db, job_id, "tailored_resume_generated", f"Web 岗位详情生成定制简历：{resume_path.name}")
            status = (updated["resume_review_status"] if updated else None) or "needs_review"
            has_image = bool(updated and updated["resume_image_path"])
        finally:
            db.close()

        return self._json_response(
            {
                "success": True,
                "resume_path": resume_path.name,
                "pdf_ready": resume_path.suffix.lower() == ".pdf",
                "status": status,
                "image_url": f"/api/jobs/{job_id}/outreach-resume/image" if has_image else None,
            }
        )

    @route("/api/jobs/<job_id>/outreach-resume")
    def api_job_outreach_resume(self, job_id):
        """Return the editable source and review state without exposing local paths."""
        db = self._get_web_db()
        try:
            row = db.execute("SELECT * FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)).fetchone()
            if not row:
                return self._json_response({"error": "岗位不存在"}, 404)
            job = dict(row)
            markdown_text = ""
            source_value = str(job.get("resume_source_path") or "")
            if source_value:
                source_path = self._job_resume_file(source_value, {".md"})
                if source_path.exists():
                    markdown_text = source_path.read_text(encoding="utf-8")
            resume_value = str(job.get("resume_path") or "")
            return self._json_response(
                {
                    "status": job.get("resume_review_status") or "missing",
                    "source": job.get("resume_generation_source"),
                    "failure_reason": job.get("resume_failure_reason"),
                    "reviewed_at": job.get("resume_reviewed_at"),
                    "markdown": markdown_text,
                    "has_resume": bool(resume_value),
                    "pdf_ready": resume_value.lower().endswith(".pdf"),
                    "image_url": f"/api/jobs/{job_id}/outreach-resume/image" if job.get("resume_image_path") else None,
                }
            )
        finally:
            db.close()

    @route("/api/jobs/<job_id>/outreach-resume", method="PUT")
    def api_job_outreach_resume_save(self, job_id):
        body = request.json or {}
        if not isinstance(body, dict):
            return self._json_response({"error": "请求体必须是对象"}, 400)
        markdown_text = str(body.get("markdown") or "")
        if len(markdown_text) > 30000:
            return self._json_response({"error": "图片简历内容过长"}, 400)
        source = "codex" if body.get("source") == "codex" else "human_edit"
        try:
            from careerflow.ai.resume import save_resume_draft

            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
            with self._browser_execution() as config:
                result = save_resume_draft(job_id, markdown_text, config, source=source)
            db = self._get_web_db()
            try:
                updated = db.execute(
                    "SELECT resume_review_status FROM jobs WHERE id = ? AND deleted_at IS NULL",
                    (job_id,),
                ).fetchone()
                add_history(db, job_id, "outreach_resume_edited", f"已保存并重新渲染定制简历，来源：{source}")
                status = (updated["resume_review_status"] if updated else None) or "needs_review"
            finally:
                db.close()
            return self._json_response(
                {
                    "success": True,
                    "status": status,
                    "resume_path": result.name,
                    "pdf_ready": result.suffix.lower() == ".pdf",
                }
            )
        except KeyError:
            return self._json_response({"error": "岗位不存在"}, 404)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 409)
        except HTTPResponse:
            raise

    @route("/api/jobs/<job_id>/outreach-resume/review", method="POST")
    def api_job_outreach_resume_review(self, job_id):
        body = request.json or {}
        if not isinstance(body, dict) or body.get("confirmed") is not True:
            return self._json_response({"error": "确认图片简历需要 confirmed=true"}, 400)
        db = self._get_web_db()
        try:
            with self.job_mutation_lock, immediate_transaction(db):
                row = db.execute(
                    "SELECT resume_image_path, source_platform, resume_review_status FROM jobs WHERE id = ? AND deleted_at IS NULL",
                    (job_id,),
                ).fetchone()
                if not row:
                    return self._json_response({"error": "岗位不存在"}, 404)
                if row["source_platform"] != "boss":
                    return self._json_response({"error": "该平台不支持定制简历投递流程"}, 403)
                if row["resume_review_status"] == "ready":
                    return self._json_response({"success": True, "status": "ready", "already_resolved": True})
                image_path = (
                    self._job_resume_file(row["resume_image_path"], {".png"}) if row["resume_image_path"] else None
                )
                if not row["resume_image_path"] or not image_path.exists():
                    return self._json_response({"error": "图片简历不存在，请先生成或保存草稿"}, 409)
                db.execute(
                    """
					UPDATE jobs
					SET resume_review_status = 'ready', resume_reviewed_at = CURRENT_TIMESTAMP,
						resume_failure_reason = NULL, updated_at = CURRENT_TIMESTAMP
					WHERE id = ? AND deleted_at IS NULL
					""",
                    (job_id,),
                )
                add_history(
                    db, job_id, "outreach_resume_reviewed", "用户已确认图片简历的事实、隐私和版式", commit=False
                )
                return self._json_response({"success": True, "status": "ready"})
        finally:
            db.close()

    @route("/api/jobs/<job_id>/outreach-resume/image")
    def api_job_outreach_resume_image(self, job_id):
        db = self._get_web_db()
        try:
            row = db.execute(
                "SELECT resume_image_path FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)
            ).fetchone()
            if not row or not row["resume_image_path"]:
                return self._json_response({"error": "图片简历不存在"}, 404)
            image_path = self._job_resume_file(row["resume_image_path"], {".png"})
            if not image_path.exists():
                return self._json_response({"error": "图片简历文件不存在"}, 404)
            download = request.params.get("download", "").lower() in {"1", "true", "yes"}
            return protected_file(image_path, "image/png", download=download)
        finally:
            db.close()

    @route("/api/jobs/export", method="POST")
    def api_jobs_export(self):
        db = self._get_web_db()
        try:
            body = request.json or {}
            if not isinstance(body, dict):
                return self._json_response({"error": "请求体必须是对象"}, 400)
            blocked_companies = self.load_config().get("profile", {}).get("blocked_companies", [])
            format_value = body.get("format", "xlsx")
            scope = body.get("scope", "all")
            job_ids = body.get("job_ids", [])
            filters = body.get("filters", {})
            if not isinstance(job_ids, list):
                return self._json_response({"error": "岗位 ID 必须是数组"}, 400)
            if not isinstance(filters, dict):
                return self._json_response({"error": "筛选条件必须是对象"}, 400)
            content, content_type, filename = export_jobs(
                db,
                format=format_value,
                scope=scope,
                job_ids=job_ids,
                filters=filters,
                blocked_companies=blocked_companies,
            )
            exported_count = export_row_count(
                db, scope=scope, job_ids=job_ids, filters=filters, blocked_companies=blocked_companies
            )
            response.content_type = content_type
            response.headers["Content-Disposition"] = f'attachment; filename="{filename}"'
            response.headers["Content-Length"] = str(len(content))
            response.headers["X-Exported-Count"] = str(exported_count)
            return content
        except InvalidJobSelectionError as exc:
            return self._json_response(
                {
                    "error": str(exc),
                    "code": "invalid_job_ids",
                    "invalid_ids": exc.invalid_ids,
                },
                400,
            )
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)
        finally:
            db.close()

    def _job_action_payload(self):
        body = request.json or {}
        if not isinstance(body, dict):
            raise InvalidJobIDs("请求体必须是对象")
        job_ids = body.get("job_ids")
        if not isinstance(job_ids, list):
            raise InvalidJobIDs("岗位 ID 必须是数组")
        return body, job_ids

    def _job_action_error(self, exc: ValueError):
        payload = {"error": str(exc), "code": getattr(exc, "code", "invalid_request")}
        if isinstance(exc, (JobDeletionConflictError, JobManualSentConflictError)):
            payload["blocked"] = exc.blocked
            payload["not_found"] = exc.not_found
        return self._json_response(
            payload, 409 if isinstance(exc, (JobDeletionConflictError, JobManualSentConflictError)) else 400
        )

    def _active_task_mutation_error(self, *, allow_monitoring: bool = True):
        active = self.task_runner.status().get("active")
        if not active or (allow_monitoring and self._only_monitoring()):
            return None
        return self._json_response(
            {
                "error": f"当前后台任务「{active.get('label', '未知任务')}」仍在运行，请停止或等待结束后再修改岗位状态",
                "code": "active_task_conflict",
                "task_id": active.get("id"),
            },
            409,
        )

    @route("/api/jobs/soft-delete", method="POST")
    def api_jobs_soft_delete(self):
        db = self._get_web_db()
        try:
            body, job_ids = self._job_action_payload()
            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
                self._settle_ended_scoring_runs()
                result = soft_delete_jobs(
                    db,
                    job_ids,
                    confirmed=body.get("confirmed") is True,
                    reason=str(body.get("reason") or "用户移入回收站"),
                )
            return self._json_response(result)
        except (ValueError, JobDeletionConflictError) as exc:
            return self._job_action_error(exc)
        finally:
            db.close()

    @route("/api/jobs/restore", method="POST")
    def api_jobs_restore(self):
        db = self._get_web_db()
        try:
            body, job_ids = self._job_action_payload()
            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
                result = restore_jobs(db, job_ids, confirmed=body.get("confirmed") is True)
            return self._json_response(result)
        except (ValueError, JobDeletionConflictError) as exc:
            return self._job_action_error(exc)
        finally:
            db.close()

    @route("/api/jobs/manual-sent", method="POST")
    def api_jobs_manual_sent(self):
        db = self._get_web_db()
        try:
            body, job_ids = self._job_action_payload()
            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
                result = mark_external_jobs_sent(
                    db,
                    job_ids,
                    confirmed=body.get("confirmed") is True,
                )
            return self._json_response(result)
        except (ValueError, JobManualSentConflictError) as exc:
            return self._job_action_error(exc)
        finally:
            db.close()

    @route("/api/jobs/status", method="POST")
    def api_jobs_status(self):
        db = self._get_web_db()
        try:
            body, job_ids = self._job_action_payload()
            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
                result = update_jobs_manual_status(db, job_ids, str(body.get("status") or ""))
            return self._json_response(result)
        except JobStatusConflictError as exc:
            return self._job_action_error(exc)
        except ValueError as exc:
            return self._json_response({"error": str(exc), "code": "invalid_request"}, 400)
        finally:
            db.close()

    @route("/api/jobs/permanent-delete", method="POST")
    def api_jobs_permanent_delete(self):
        db = self._get_web_db()
        try:
            body, job_ids = self._job_action_payload()
            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
                result = permanent_delete_jobs(
                    db,
                    job_ids,
                    confirmed=body.get("confirmed") is True,
                    confirmation=body.get("confirmation", ""),
                )
            return self._json_response(result)
        except (ValueError, JobDeletionConflictError) as exc:
            return self._job_action_error(exc)
        finally:
            db.close()
