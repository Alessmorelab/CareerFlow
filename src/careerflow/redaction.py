"""Remove credentials and sensitive local paths from public diagnostics."""

import os
import re
from collections.abc import Iterable

_TOKEN_PATTERN = re.compile(r"(?i)\bbearer\s+[^\s,;]+|\bsk-[\w-]+")
_LOCAL_PATH_PATTERN = re.compile(
    r"(?<![\w:/])(?:[A-Za-z]:[\\/]|/(?:Users|home|private|tmp|var|etc|opt|Volumes|mnt)/)[^\s,;<>]+"
)


def sensitive_values(config: dict) -> tuple[str, ...]:
    ai = config.get("ai") if isinstance(config.get("ai"), dict) else {}
    values = [
        ai.get("api_key"), ai.get("auth_token"), config.get("_config_path"), config.get("_data_dir"),
        *(os.environ.get(key) for key in (
            "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY", "DEEPSEEK_API_KEY", "ARK_API_KEY",
        )),
    ]
    return tuple(sorted({str(value) for value in values if value}, key=len, reverse=True))


def redact_sensitive(value: object, secrets: Iterable[str] = ()) -> str:
    text = str(value)
    for secret in secrets:
        text = text.replace(secret, "[已隐藏]")
    return _LOCAL_PATH_PATTERN.sub("[路径已隐藏]", _TOKEN_PATTERN.sub("[已隐藏]", text))
