"""Pack the user's data into one file, and put it back."""

from __future__ import annotations

import io
import os
import shutil
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from datetime import datetime
from pathlib import Path

import yaml

from careerflow.config import AI_CREDENTIAL_FIELDS, ConfigError, load_config, save_config
from careerflow.db import SCHEMA_VERSION

DB_NAME = "careerflow.db"
MAX_RESTORED_BYTES = 2 * 1024 * 1024 * 1024


class BackupError(ValueError):
    """The file cannot be restored; the message says why."""


def backup_name(now: datetime | None = None) -> str:
    return f"careerflow-backup-{(now or datetime.now()):%Y%m%d-%H%M%S}.zip"


def copy_database(source: Path, target: Path) -> None:
    """Copy a database that may be in use, including changes still in its write-ahead log."""
    with closing(sqlite3.connect(source)) as current, closing(sqlite3.connect(target)) as copy:
        current.backup(copy)


def create_backup(*, db_path: Path, config_path: Path, data_dir: Path) -> bytes:
    """Return a zip with the jobs, settings and resumes. API keys are never included."""
    buffer = io.BytesIO()
    with tempfile.TemporaryDirectory() as folder, zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        if Path(db_path).is_file():
            copy = Path(folder) / DB_NAME
            copy_database(Path(db_path), copy)
            archive.write(copy, DB_NAME)
        if Path(config_path).is_file():
            config = yaml.safe_load(Path(config_path).read_text(encoding="utf-8")) or {}
            if isinstance(config, dict) and isinstance(config.get("ai"), dict):
                for name in AI_CREDENTIAL_FIELDS:
                    config["ai"].pop(name, None)
            archive.writestr("config.yaml", yaml.safe_dump(config, allow_unicode=True, sort_keys=False))
        resumes = Path(data_dir) / "resumes"
        for path in sorted(resumes.iterdir()) if resumes.is_dir() else []:
            if path.is_file() and not path.is_symlink() and not path.name.startswith("."):
                archive.write(path, f"resumes/{path.name}")
    return buffer.getvalue()


def _checked_members(archive: zipfile.ZipFile) -> list[zipfile.ZipInfo]:
    members = []
    for item in archive.infolist():
        name = item.filename
        resume = name.removeprefix("resumes/")
        if name == "resumes/":
            continue
        if name in {DB_NAME, "config.yaml"} or (
            name.startswith("resumes/") and resume and resume not in {".", ".."}
            and not any(mark in resume for mark in ("/", "\\", ":", "\0"))
        ):
            members.append(item)
        else:
            raise BackupError("这个文件不是 CareerFlow 的备份")
    if DB_NAME not in {item.filename for item in members}:
        raise BackupError("这个文件不是 CareerFlow 的备份")
    if sum(item.file_size for item in members) > MAX_RESTORED_BYTES:
        raise BackupError("备份文件过大，没有恢复")
    return members


def restore_backup(archive_path: Path, *, db_path: Path, config_path: Path, data_dir: Path) -> Path:
    """Replace the current data with a backup and return where the replaced data was kept.

    The workbench must not be running. Everything is unpacked and checked before the first
    current file is moved.
    """
    data_dir, db_path, config_path = Path(data_dir), Path(db_path), Path(config_path)
    data_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=data_dir, prefix=".restore-") as folder:
        unpacked = Path(folder)
        (unpacked / "resumes").mkdir()
        try:
            with zipfile.ZipFile(archive_path) as archive:
                for item in _checked_members(archive):
                    with archive.open(item) as source, open(unpacked / item.filename, "wb") as target:
                        shutil.copyfileobj(source, target)
            with closing(sqlite3.connect(unpacked / DB_NAME)) as db:
                healthy = db.execute("PRAGMA quick_check").fetchone()[0] == "ok"
                db.execute("SELECT id, title, company, status FROM jobs LIMIT 1").fetchall()
                version = db.execute("PRAGMA user_version").fetchone()[0]
            restored_config = load_config(unpacked / "config.yaml") if (unpacked / "config.yaml").is_file() else None
        except (OSError, zipfile.BadZipFile, sqlite3.Error) as exc:
            raise BackupError("备份文件已损坏或不完整，没有恢复") from exc
        except BackupError:
            raise
        except ValueError as exc:
            raise BackupError(f"备份里的配置不能使用，没有恢复：{exc}") from exc
        if not healthy:
            raise BackupError("备份里的数据库已损坏，没有恢复")

        if version > SCHEMA_VERSION:
            raise BackupError("备份来自更新版本的 CareerFlow，请先更新再恢复")

        kept = data_dir / "backups" / f"before-restore-{datetime.now():%Y%m%d-%H%M%S-%f}"
        kept.mkdir(parents=True)
        resumes = data_dir / "resumes"
        for path in (db_path, db_path.with_name(f"{db_path.name}-wal"), db_path.with_name(f"{db_path.name}-shm"), resumes):
            if path.exists():
                shutil.move(str(path), str(kept / path.name))
        if config_path.is_file():
            shutil.copy2(config_path, kept / "config.yaml")
        os.replace(unpacked / DB_NAME, db_path)
        shutil.move(str(unpacked / "resumes"), str(resumes))
        if restored_config is not None:
            _restore_config(restored_config, config_path, resumes)
    return kept


def _restore_config(config: dict, config_path: Path, resumes: Path) -> None:
    """Keep this computer's API key, and point the resume at its new place."""
    try:
        current = load_config(config_path).get("ai", {})
    except ConfigError:
        current = {}
    ai = config.setdefault("ai", {})
    if (ai.get("service"), ai.get("base_url") or "") == (current.get("service"), current.get("base_url") or ""):
        ai.update({name: current[name] for name in AI_CREDENTIAL_FIELDS if current.get(name)})
    profile = config.get("profile", {})
    name = str(profile.get("resume_path") or "").replace("\\", "/").rsplit("/", 1)[-1]
    if name and (resumes / name).is_file():
        profile["resume_path"] = str((resumes / name).resolve())
    save_config(config, config_path)
