"""Filesystem boundaries for master and generated resume files."""

from pathlib import Path

from bottle import HTTPError, static_file

from careerflow.web.resume_original import companion_docx_path, resolve_configured_resume_files
from careerflow.web.resume_upload import ResumeUploadError


def resume_file(value, *, data_dir, base_dir, suffixes=None) -> Path:
    """Resolve a resume path and each symlink before allowing file access."""
    data = Path(data_dir).resolve()
    root = (data / "resumes").resolve()
    candidate = Path(value)
    try:
        resolved = (Path(base_dir) / candidate).resolve()
    except (OSError, RuntimeError, ValueError) as exc:
        raise ResumeUploadError("简历路径无效") from exc
    if not root.is_relative_to(data) or not resolved.is_relative_to(root) or resolved == root:
        raise ResumeUploadError("简历文件必须位于 data/resumes 目录")
    if suffixes and resolved.suffix.lower() not in suffixes:
        raise ResumeUploadError("简历文件类型无效")
    return resolved


def master_resume(value, *, data_dir, base_dir):
    """Validate both the configured file and its possible companions."""
    check = {"data_dir": data_dir, "base_dir": base_dir, "suffixes": {".md", ".pdf"}}
    configured = resume_file(value, **check)
    for companion in resolve_configured_resume_files(configured):
        resume_file(companion, **check)
    resume_file(companion_docx_path(configured), **{**check, "suffixes": {".docx"}})
    return configured


def configured_resume_file(config: dict) -> Path | None:
    """Return a readable master path for an explicitly configured runtime."""
    value = config.get("profile", {}).get("resume_path", "./resume.md")
    if not isinstance(value, (str, Path)) or not str(value).strip():
        return None
    data_dir = config.get("_data_dir")
    if data_dir is None:
        return Path(value)
    base_dir = Path(config.get("_config_path") or Path(data_dir).parent / "config.yaml").parent
    if str(value).strip() in {"resume.md", "./resume.md"}:
        value = Path(data_dir) / "resumes" / "resume.md"
    try:
        return master_resume(value, data_dir=data_dir, base_dir=base_dir)
    except ResumeUploadError:
        return None


def protected_file(path: Path, mime: str, *, download: bool):
    if not path.is_file():
        raise HTTPError(404)
    file = static_file(path.name, root=str(path.parent), mimetype=mime, download=download)
    file.headers["X-Content-Type-Options"] = "nosniff"
    file.headers["Cache-Control"] = "private, no-store"
    if not download:
        file.headers["Content-Disposition"] = "inline"
    return file
