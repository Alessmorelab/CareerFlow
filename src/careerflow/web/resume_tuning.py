"""Routes for adjusting the uploaded resume line by line for one job."""

import json
import re
from contextlib import closing
from threading import RLock
from urllib.parse import quote

from bottle import HTTPResponse, request

from careerflow.ai import resume_tuning as tuning
from careerflow.ai.credentials import AIRequestError, get_ai_api_key
from careerflow.db import add_history, immediate_transaction
from careerflow.redaction import redact_sensitive, sensitive_values
from careerflow.web.resume_docx import locked_lines, tuned_docx
from careerflow.web.resume_info import read_resume_text
from careerflow.web.resume_original import companion_docx_path, companion_pdf_exists
from careerflow.web.resume_paths import configured_resume_file
from careerflow.web.resume_upload import ResumeUploadError
from careerflow.web.routing import route

_DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
_state_lock = RLock()


def _load(db, job_id: str) -> dict | None:
    db.execute(
        "CREATE TABLE IF NOT EXISTS resume_tunings (job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE, "
        "state_json TEXT NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)"
    )
    row = db.execute("SELECT state_json FROM resume_tunings WHERE job_id = ?", (job_id,)).fetchone()
    return json.loads(row["state_json"]) if row else None


def _store(db, job_id: str, state: dict) -> None:
    db.execute(
        "INSERT INTO resume_tunings(job_id, state_json) VALUES (?, ?) ON CONFLICT(job_id) DO UPDATE "
        "SET state_json = excluded.state_json, updated_at = CURRENT_TIMESTAMP",
        (job_id, json.dumps(state, ensure_ascii=False)),
    )


class ResumeTuningRoutes:
    def _tuning_source(self, config: dict) -> dict:
        path = configured_resume_file(config)
        if not path or not path.is_file():
            raise tuning.TuningError("请先在系统配置页上传你的简历")
        text = read_resume_text(path)
        wrapped = companion_pdf_exists(path)
        base = tuning.resume_lines(text, wrapped=wrapped)
        docx, locked = None, None
        docx_path = companion_docx_path(path)
        if docx_path.is_file():
            try:
                docx = docx_path.read_bytes()
                locked = locked_lines(docx, text, base)
            except (ResumeUploadError, OSError, KeyError, SyntaxError, ValueError):
                locked = None  # The PDF still works when Word cannot be written back.
        return {"path": path, "text": text, "wrapped": wrapped, "base": base,
                "docx": docx if locked is not None else None, "locked": locked or set()}

    def _tuning_state(self, db, job_id: str, source: dict) -> tuple[dict, bool]:
        """Return the saved progress, or a fresh copy when the resume has been replaced."""
        state = _load(db, job_id)
        if state and state.get("base_hash") == tuning.base_hash(source["text"]) and (
            sorted(row["id"] for row in state["lines"]) == sorted(line["id"] for line in source["base"])
        ):
            return state, False
        return tuning.new_state(source["text"], wrapped=source["wrapped"]), state is not None

    def _tuning_payload(self, state: dict, source: dict, *, replaced: bool = False, **extra):
        info = {line["id"]: line for line in source["base"]}
        return self._json_response({
            "lines": [
                {**row, "original": info[row["id"]]["original"], "kind": info[row["id"]]["kind"],
                 "word_locked": row["id"] in source["locked"]}
                for row in state["lines"]
            ],
            "groups": tuning.movable_groups(source["base"]),
            "suggestions": state["suggestions"],
            "gaps": state["gaps"],
            "round": state["round"],
            "has_word": source["docx"] is not None,
            "resume_replaced": replaced,
            **extra,
        })

    def _tuning_job(self, db, job_id: str) -> dict:
        row = db.execute("SELECT * FROM jobs WHERE id = ? AND deleted_at IS NULL", (job_id,)).fetchone()
        if not row:
            raise KeyError(job_id)
        return dict(row)

    def _tuning_request(self, job_id: str, action):
        """Run one step and turn expected problems into messages for the page."""
        config = self._task_config()
        try:
            source = self._tuning_source(config)
            with closing(self._get_web_db()) as db:
                return action(db, self._tuning_job(db, job_id), source, config)
        except KeyError:
            return self._json_response({"error": "岗位不存在或已进入回收站"}, 404)
        except tuning.TuningError as exc:
            return self._json_response({"error": str(exc)}, 400)
        except AIRequestError as exc:
            message = redact_sensitive(exc.user_message, sensitive_values(config))
            return self._json_response({"error": f"AI 服务调用失败：{message}"}, 502)

    def _tuning_body(self) -> dict:
        body = request.json
        return body if isinstance(body, dict) else {}

    @route("/api/jobs/<job_id>/resume/tuning")
    def api_resume_tuning(self, job_id):
        def read(db, _job, source, _config):
            state, replaced = self._tuning_state(db, job_id, source)
            return self._tuning_payload(state, source, replaced=replaced)

        return self._tuning_request(job_id, read)

    @route("/api/jobs/<job_id>/resume/tuning", method="PUT")
    def api_resume_tuning_save(self, job_id):
        body = self._tuning_body()

        def save(db, _job, source, _config):
            with _state_lock, immediate_transaction(db):
                state, _ = self._tuning_state(db, job_id, source)
                state = tuning.merge_edits(state, body, source["base"])
                _store(db, job_id, state)
            return self._json_response({"success": True})

        return self._tuning_request(job_id, save)

    def _with_ai(self, job_id: str, ask, *, new_round: bool):
        def run(db, job, source, config):
            if not get_ai_api_key(config):
                raise tuning.TuningError("请先在系统配置页填写当前 AI 服务的 API Key")
            state, _ = self._tuning_state(db, job_id, source)
            items, changes, extra = ask(state, source["base"], job, config)
            with _state_lock, immediate_transaction(db):
                # The user may have kept editing while AI was answering.
                state, _ = self._tuning_state(db, job_id, source)
                state = {**tuning.add_suggestions(state, items, new_round=new_round), **changes}
                _store(db, job_id, state)
            return self._tuning_payload(state, source, **extra)

        return self._tuning_request(job_id, run)

    @route("/api/jobs/<job_id>/resume/tuning/suggest", method="POST")
    def api_resume_tuning_suggest(self, job_id):
        focus = str(self._tuning_body().get("focus") or "")

        def ask(state, base, job, config):
            items, gaps, dropped = tuning.suggest(state, base, job, config, focus)
            return items, {"gaps": gaps, "round": state["round"] + 1}, {"added": len(items), "dropped": dropped}

        return self._with_ai(job_id, ask, new_round=True)

    @route("/api/jobs/<job_id>/resume/tuning/revise", method="POST")
    def api_resume_tuning_revise(self, job_id):
        body = self._tuning_body()

        def ask(state, base, job, config):
            item = tuning.revise(
                state, base, job, config, str(body.get("line") or ""), str(body.get("instruction") or "")
            )
            return [item], {}, {}

        return self._with_ai(job_id, ask, new_round=False)

    @route("/api/jobs/<job_id>/resume/tuning/export", method="POST")
    def api_resume_tuning_export(self, job_id):
        """Lay out exactly what the user confirmed as a PDF. No AI is involved."""
        def export(db, job, source, _config):
            from careerflow.ai.resume import _save_resume_artifacts

            with self.job_mutation_lock:
                conflict = self._active_task_mutation_error()
                if conflict is not None:
                    return conflict
            state, _ = self._tuning_state(db, job_id, source)
            markdown = tuning.to_markdown(state, source["base"])
            with self._browser_execution() as config:
                path = _save_resume_artifacts(db, job, config, markdown, source="human_edit")
            add_history(db, job_id, "outreach_resume_edited", "已按你确认的内容导出微调简历")
            return self._json_response({"success": True, "pdf_ready": path.suffix.lower() == ".pdf"})

        return self._tuning_request(job_id, export)

    @route("/api/jobs/<job_id>/resume/tuning/word")
    def api_resume_tuning_word(self, job_id):
        def word(db, job, source, _config):
            if source["docx"] is None:
                raise tuning.TuningError("没有可用的 Word 原件，请在系统配置页重新上传 .docx 简历")
            state, _ = self._tuning_state(db, job_id, source)
            content = tuned_docx(source["docx"], state, source["base"])
            name = re.sub(r'[\x00-\x1f\\/:*?"<>|]', "", f"{source['path'].stem}-{job['company']}") + ".docx"
            return HTTPResponse(content, 200, {
                "Content-Type": _DOCX_MIME,
                "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "private, no-store",
            })

        return self._tuning_request(job_id, word)
