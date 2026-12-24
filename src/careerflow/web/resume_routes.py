"""CareerFlow resume routes."""

from pathlib import Path

from bottle import HTTPResponse, abort, request

from careerflow.web.resume_info import (
    build_resume_info_payload,
    is_default_resume_placeholder,
    load_resume_info,
)
from careerflow.web.resume_names import resolve_active_resume_path, select_resume_markdown_filename
from careerflow.web.resume_original import (
    companion_docx_path,
    remove_companion_pdf,
    resolve_configured_resume_files,
    restore_resume_on_error,
    upload_keeps_original_pdf,
    write_resume_artifacts,
)
from careerflow.web.resume_paths import master_resume, protected_file
from careerflow.web.resume_upload import MAX_RESUME_BYTES, ResumeUploadError, prepare_resume_content
from careerflow.web.routing import route


class ResumeRoutes:
    @route("/api/resume")
    def api_resume_get(self):
        with self.config_lock:
            return self._read_resume()

    def _read_resume(self):
        try:
            config = self.load_config(self.config_path)
            resume_path = config.get("profile", {}).get("resume_path", "")
            if is_default_resume_placeholder(resume_path):
                return self._json_response(None)
            configured = master_resume(resume_path, data_dir=self.data_dir, base_dir=self.base_dir)
            info = load_resume_info(configured)
            if info is None:
                # Default ./resume.md from config DEFAULTS is a placeholder, not an error.
                if is_default_resume_placeholder(resume_path):
                    return self._json_response(None)
                return self._json_response({"error": "配置的简历文件不存在或无法读取"}, 404)
            canonical = str(info["path"])
            if Path(canonical).resolve() != configured.resolve():
                # Point AI/config at Markdown after PDF-only or legacy PDF paths.
                config.setdefault("profile", {})["resume_path"] = canonical
                self._write_config(config)
            return self._json_response(info)
        except ResumeUploadError as e:
            return self._json_response({"error": str(e)}, 400)

    @route("/api/resume/original")
    def api_resume_original(self):
        """Serve the companion original PDF for in-panel preview."""
        try:
            config = self.load_config(self.config_path)
            resume_path = config.get("profile", {}).get("resume_path", "")
            # Match GET /api/resume: blank/whitespace means no resume configured.
            if is_default_resume_placeholder(resume_path):
                abort(404, "No resume configured")
            configured = master_resume(resume_path, data_dir=self.data_dir, base_dir=self.base_dir)
            _, pdf_path = resolve_configured_resume_files(configured)
            if not pdf_path.is_file():
                abort(404, "Original PDF not found")
            return protected_file(pdf_path, "application/pdf", download=False)
        except HTTPResponse:
            raise
        except ResumeUploadError as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/resume/upload", method="POST")
    def api_resume_upload(self):
        try:
            if request.content_length > MAX_RESUME_BYTES + 64 * 1024:
                return self._json_response({"error": "文件大小超过 10MB 限制"}, 413)
            if request.chunked or request.content_length < 0:
                return self._json_response({"error": "缺少上传文件大小"}, 411)
            upload = request.files.get("file")
            if not upload:
                return self._json_response({"error": "No file uploaded"}, 400)

            # Validate size (10MB max)
            content = upload.file.read(MAX_RESUME_BYTES + 1)
            if len(content) > MAX_RESUME_BYTES:
                return self._json_response({"error": "文件大小超过 10MB 限制"}, 400)

            # Bottle's normalized `filename` strips non-ASCII characters. Use the
            # raw browser filename and apply our own Unicode-safe sanitization.
            raw_name = upload.raw_filename or upload.filename
            safe_name, stored_content = prepare_resume_content(raw_name, content)
            with self.config_lock:
                master_resume(self.resume_dir / safe_name, data_dir=self.data_dir, base_dir=self.base_dir)
                self.resume_dir.mkdir(parents=True, exist_ok=True)
                config = self.load_config(self.config_path)
                raw_path = config.get("profile", {}).get("resume_path")
                active_path = None
                if not is_default_resume_placeholder(raw_path):
                    try:
                        configured = master_resume(raw_path, data_dir=self.data_dir, base_dir=self.base_dir)
                    except ResumeUploadError:
                        # A previous configuration may refer to a file outside the managed directory.
                        pass
                    else:
                        active_path = resolve_active_resume_path(configured)
                final_name = select_resume_markdown_filename(
                    self.resume_dir,
                    safe_name,
                    stored_content,
                    active_path,
                )
                dest = master_resume(self.resume_dir / final_name, data_dir=self.data_dir, base_dir=self.base_dir)
                original_pdf_bytes = content if upload_keeps_original_pdf(raw_name) else None
                with restore_resume_on_error(dest):
                    write_resume_artifacts(
                        dest, stored_content, original_pdf_bytes=original_pdf_bytes,
                        # The adjusted resume is written back into this file, so its layout stays.
                        original_docx_bytes=content if str(raw_name).lower().endswith(".docx") else None,
                    )
                    config.setdefault("profile", {})["resume_path"] = str(dest)
                    self._write_config(config)

                info = build_resume_info_payload(
                    filename=final_name,
                    size=len(stored_content),
                    mtime=dest.stat().st_mtime,
                    content=stored_content.decode("utf-8"),
                    path=str(dest.resolve()),
                    has_original_pdf=original_pdf_bytes is not None,
                    original_pdf_path=str(dest.with_suffix(".pdf").resolve())
                    if original_pdf_bytes is not None
                    else None,
                )
                return self._json_response({"success": True, **info})
        except ResumeUploadError as e:
            return self._json_response({"error": str(e)}, 400)

    @route("/api/resume", method="DELETE")
    def api_resume_delete(self):
        with self.config_lock:
            try:
                config = self.load_config(self.config_path)
                profile = config.setdefault("profile", {})
                resume_path = profile.get("resume_path")
                configured = None
                if not is_default_resume_placeholder(resume_path):
                    configured = master_resume(resume_path, data_dir=self.data_dir, base_dir=self.base_dir)
                profile["resume_path"] = ""
                self._write_config(config)
                if configured:
                    markdown_path, pdf_path = resolve_configured_resume_files(configured)
                    if markdown_path.is_file() and pdf_path.is_file():
                        remove_companion_pdf(configured)
                    if markdown_path.is_file():
                        companion_docx_path(markdown_path).unlink(missing_ok=True)
                return self._json_response({"success": True})
            except ResumeUploadError as exc:
                return self._json_response({"error": str(exc)}, 400)
