"""One rotating log file next to the user's data, without credentials or local paths."""

import logging
import os
from logging.handlers import RotatingFileHandler
from pathlib import Path

from careerflow.redaction import redact_sensitive

LOG_NAME = "careerflow.log"
MAX_BYTES = 1024 * 1024
BACKUPS = 3
_SOURCE_ROOT = str(Path(__file__).resolve().parents[1])


class RedactingFormatter(logging.Formatter):
    """Keep the project's own file names readable while hiding where they are installed."""

    def format(self, record):
        text = super().format(record)
        for separator in ("/", "\\"):
            text = text.replace(_SOURCE_ROOT + separator, "")
        return redact_sensitive(text)


def log_path(data_dir: Path) -> Path:
    return Path(data_dir) / "logs" / LOG_NAME


def startup_log_path(data_dir: Path) -> Path:
    """What a workbench started in the background printed before its own log was open."""
    return log_path(data_dir).with_name("startup.log")


def configure_logging(data_dir: Path) -> Path | None:
    """Send this process's log to the data folder. Returns None when it cannot be written."""
    path = log_path(data_dir)
    logger = logging.getLogger("careerflow")
    for handler in list(logger.handlers):
        if isinstance(handler, RotatingFileHandler):
            if Path(handler.baseFilename) == Path(os.path.abspath(path)):
                return path
            logger.removeHandler(handler)
            handler.close()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        handler = RotatingFileHandler(path, maxBytes=MAX_BYTES, backupCount=BACKUPS, encoding="utf-8")
        path.chmod(0o600)
    except OSError:
        return None
    handler.setFormatter(RedactingFormatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)
    logger.propagate = False
    return path


def recent_problems(data_dir: Path, limit: int = 60) -> list[str]:
    """Return the latest warnings and errors with their tracebacks, oldest first."""
    try:
        lines = log_path(data_dir).read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    entries: list[list[str]] = []
    keep = False
    for line in lines:
        fields = line.split(" ", 3)
        if len(fields) == 4 and fields[2] in logging._nameToLevel:
            keep = fields[2] in {"WARNING", "ERROR", "CRITICAL"}
            if keep:
                entries.append([line])
        elif keep:
            entries[-1].append(line)
    return ["\n".join(entry) for entry in entries[-limit:]]
