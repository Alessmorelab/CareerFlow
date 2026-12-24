"""Configuration loader for CareerFlow."""

import os
import tempfile
import time
from copy import deepcopy
from functools import lru_cache
from pathlib import Path
from typing import Any

import yaml

DEFAULT_SCORE_THRESHOLD = 70
DEFAULT_SEND_WINDOWS = ("09:00-17:00",)
DEFAULT_FOLLOW_UP_HOURS = 48

# BOSS直聘城市编码映射
CITY_CODES: dict[str, str] = {
    # BOSS直聘全国搜索（站点城市选择器未展示，但搜索接口支持该编码）
    "全国": "100010000",
    "北京": "101010100",
    "上海": "101020100",
    "深圳": "101280600",
    "广州": "101280100",
    "杭州": "101210100",
    "成都": "101270100",
    "武汉": "101200100",
    "南京": "101190100",
    "西安": "101110100",
    "苏州": "101190400",
    "天津": "101030100",
    "重庆": "101040100",
    "郑州": "101180100",
    "长沙": "101250100",
    "东莞": "101281600",
    "佛山": "101280800",
    "合肥": "101220100",
    "厦门": "101230200",
    "青岛": "101120200",
    "大连": "101070200",
}


SUPPORTED_AI_PROVIDERS = {"anthropic", "openai_compatible"}
SUPPORTED_AI_SERVICES = {"anthropic", "deepseek", "doubao", "custom"}
AI_SERVICE_PRESETS: dict[str, dict[str, str]] = {
    "anthropic": {
        "provider": "anthropic",
        "label": "Claude / Anthropic",
        "base_url": "",
        "key_env": "ANTHROPIC_API_KEY",
    },
    "deepseek": {
        "provider": "openai_compatible",
        "label": "DeepSeek",
        "base_url": "https://api.deepseek.com",
        "key_env": "DEEPSEEK_API_KEY",
    },
    "doubao": {
        "provider": "openai_compatible",
        "label": "豆包 / 火山方舟",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "key_env": "ARK_API_KEY",
    },
    "custom": {
        "provider": "openai_compatible",
        "label": "其他 OpenAI 兼容接口",
        "base_url": "",
        "key_env": "OPENAI_API_KEY",
    },
}

AI_CREDENTIAL_FIELDS = ("api_key", "auth_token")


DEFAULTS: dict[str, Any] = {
    "profile": {
        "resume_path": "./resume.md",
        "resume_output_dir": "./data/resumes",
        "target_cities": ["北京"],
        "education": "",
        "recruitment_type": "",
        "greeting_preference": "",
        "ai_greeting_enabled": True,
        "fixed_greeting": "",
        "salary_min": 0,
        "salary_max": 0,
        "salary_ceil_ratio": 1.5,
        "filter_unparsed_salary": True,
        "hr_active_max_days": 0,
        "allow_internship": False,
        "deal_breakers": [],
        "jd_deal_breakers": [],
        "blocked_companies": [],
    },
    "search": {
        "keywords": [],
        "cities": [],  # Empty = fallback to profile.target_cities
        "city_codes": {},
        "max_pages": 3,
        "sort": "default",
        "filters": {},
    },
    "collection": {
        "default_order": ["boss"],
        "auto_score_default": False,
        "daily_search_page_limit": 60,
        "daily_detail_page_limit": 900,
        "max_consecutive_page_failures": 3,
        "risk_pause_min_minutes": 5,
        "risk_pause_max_minutes": 10,
        "collection_delay_multiplier": 1.5,
        "delivery_cooldown_min_minutes": 5,
        "delivery_cooldown_max_minutes": 15,
    },
    "platforms": {
        "boss": {
            "enabled": True,
            "search": {
                "keywords": [],
                "cities": [],
                "city_codes": {},
                "max_pages": 3,
                "sort": "default",
                "filters": {},
                "city_yield_policy": {"enabled": True, "warmup_minutes": 10, "window_minutes": 5, "min_new_jobs": 5},
            },
        },
        "zhilian": {
            "enabled": False,
            "search": {
                "keywords": [],
                "cities": [],
                "city_codes": {},
                "max_pages": 3,
                "sort": "default",
            },
        },
        "51job": {
            "enabled": False,
            "search": {
                "keywords": [],
                "cities": ["上海"],
                "city_codes": {"上海": "020000"},
                "max_pages": 1,
                "sort": "default",
            },
        },
        "shixiseng": {
            "enabled": False,
            "search": {"keywords": [], "cities": [], "city_codes": {}, "max_pages": 1, "max_jobs": 10, "sort": "default"},
            "apply": {"report_time": "", "internship_time": "", "days": ""},
        },
        "liepin": {
            "enabled": False,
            "search": {
                "keywords": [],
                "cities": [],
                "city_codes": {},
                "max_pages": 1,
                "sort": "default",
            },
        },
    },
    "scoring": {
        "threshold": DEFAULT_SCORE_THRESHOLD,
    },
    "throttle": {
        "daily_limit": 30,
        "interval_min": 60,
        "interval_max": 180,
        "browse_before_greet": True,
        "browse_duration_min": 15,
        "browse_duration_max": 30,
        "send_windows": list(DEFAULT_SEND_WINDOWS),
        "skip_weekends": False,
        "day_off_probability": 0.05,
    },
    "ai": {
        "provider": "anthropic",
        "trust_env": False,
        "service": "anthropic",
        "model": "claude-sonnet-5-6",
        "thinking": "auto",
        "thinking_budget": 2048,
        "timeout_seconds": 180,
        "scoring_max_tokens": 8192,
        "scoring_max_attempts": 2,
        "scoring_concurrency": 1,
        "scoring_second_review": False,
        "greeting_max_tokens": 8192,
        "greeting_review_max_tokens": 4096,
        "greeting_max_attempts": 2,
        "greeting_review_threshold": 7.0,
        "greeting_style_suggestions": False,
    },
    "monitor": {
        "interval": 30,  # 分钟
        "initial_cooldown_minutes": 10,
        "chat_url": "https://www.zhipin.com/web/geek/chat",
        "max_conversations_per_cycle": 5,
        "max_consecutive_page_failures": 3,
        "auto_reply_hr_questions": False,
    },
    "follow_up": {
        "enabled": False,
        "interval_hours": DEFAULT_FOLLOW_UP_HOURS,
        "skip_weekends": True,
    },
    "safety": {
        "daily_platform_page_limit": 1100,
        "risk_lock_minutes": 10,
    },
    "browser": {
        "runtime": "builtin",
        "proxy_host": "127.0.0.1",
        "proxy_port": 3456,
        "chrome_ports": [9222, 9229, 9333],
        "auto_start_proxy": True,
        "enable_port_guard": True,
    },
}


class ConfigError(ValueError):
    """config.yaml cannot be used; the message tells the user what to change."""


def credentials_path_for(config_path: Path | None = None) -> Path:
    """Return the local credentials file paired with a config file."""
    config_path = Path(config_path or "config.yaml")
    stem = config_path.stem.lstrip(".") or "config"
    return config_path.with_name(f".{stem}.credentials.yaml")


def load_config(config_path: Path | None = None) -> dict[str, Any]:
    """Load public settings plus local credentials, falling back to defaults."""
    cfg = _deep_copy_dict(DEFAULTS)
    config_path = Path(config_path or "config.yaml")

    # Load the private file first so a not-yet-migrated config.yaml remains the
    # source of truth until startup moves its legacy credential fields.
    credentials = _load_yaml_mapping(credentials_path_for(config_path))
    if credentials:
        _deep_merge(cfg, credentials)

    user_cfg = _load_yaml_mapping(config_path)
    if user_cfg:
        _deep_merge(cfg, user_cfg)
    _normalize_config_sections(cfg)
    try:
        # Before types are adjusted: a sending window is never guessed.
        validate_config_send_windows(cfg)
        coerce_types(cfg, DEFAULTS)
        _validate_ai_provider(cfg)
    except ConfigError:
        raise
    except ValueError as exc:
        raise ConfigError(f"{config_path.name} 的设置有问题：{exc}") from exc
    return cfg


def coerce_types(values: dict[str, Any], defaults: dict[str, Any], path: str = "") -> None:
    """Make hand-written values match the type the program expects, or say which one is wrong."""
    for key, default in defaults.items():
        value = values.get(key)
        name = f"{path}{key}"
        if value is None:
            values[key] = deepcopy(default)
        elif isinstance(default, dict):
            if not isinstance(value, dict):
                raise ConfigError(f"配置项 {name} 的格式不对，应该是一组设置")
            coerce_types(value, default, f"{name}.")
        elif isinstance(default, bool):
            if not isinstance(value, bool):
                raise ConfigError(f"配置项 {name} 应该是 true 或 false，现在是“{value}”")
        elif isinstance(default, (int, float)):
            if isinstance(value, str):
                try:
                    number = float(value.strip()) if value.strip() else default
                except ValueError:
                    raise ConfigError(f"配置项 {name} 应该是数字，现在是“{value}”") from None
                values[key] = int(number) if float(number).is_integer() else number
            elif isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ConfigError(f"配置项 {name} 应该是数字，现在是“{value}”")
        elif isinstance(default, list):
            if isinstance(value, str):
                values[key] = [value] if value.strip() else []
            elif not isinstance(value, list):
                raise ConfigError(f"配置项 {name} 应该是一个列表，现在是“{value}”")


def save_config(config: dict[str, Any], config_path: Path | None = None) -> None:
    """Persist settings without writing AI credentials to config.yaml."""
    validate_config_send_windows(config)
    config_path = Path(config_path or "config.yaml")
    public_config = _deep_copy_dict(config)
    _normalize_internship_salary_filter(public_config)
    ai_cfg = public_config.get("ai")
    credentials: dict[str, Any] = {}
    if isinstance(ai_cfg, dict):
        for field in AI_CREDENTIAL_FIELDS:
            value = ai_cfg.pop(field, None)
            if value is not None and str(value).strip():
                credentials[field] = value

    private_path = credentials_path_for(config_path)
    previous = _load_yaml_mapping(private_path) if private_path.exists() else None
    if credentials:
        _write_yaml_atomic(private_path, {"ai": credentials})
    else:
        private_path.unlink(missing_ok=True)
    try:
        _write_yaml_atomic(config_path, public_config)
    except OSError:
        if previous is None:
            private_path.unlink(missing_ok=True)
        else:
            _write_yaml_atomic(private_path, previous)
        raise


def validate_config_send_windows(config: dict[str, Any]) -> None:
    """Reject invalid windows before persisting settings or starting a task."""
    from careerflow.throttle import validate_send_windows

    throttle = config.get("throttle", {})
    if not isinstance(throttle, dict):
        raise ValueError("throttle 必须是配置对象")  # noqa: TRY004 - configuration validation reports ValueError
    validate_send_windows(throttle.get("send_windows", DEFAULTS["throttle"]["send_windows"]))


def migrate_legacy_credentials(config_path: Path | None = None) -> bool:
    """Move credentials out of an existing config.yaml on the next startup."""
    config_path = Path(config_path or "config.yaml")
    public_config = _load_yaml_mapping(config_path)
    _normalize_internship_salary_filter(public_config)
    ai_cfg = public_config.get("ai")
    if not isinstance(ai_cfg, dict):
        return False

    legacy_values = {field: ai_cfg.pop(field) for field in AI_CREDENTIAL_FIELDS if field in ai_cfg}
    if not legacy_values:
        return False

    private_path = credentials_path_for(config_path)
    private_config = _load_yaml_mapping(private_path)
    private_ai = private_config.setdefault("ai", {})
    if not isinstance(private_ai, dict):
        private_ai = {}
        private_config["ai"] = private_ai
    for field, value in legacy_values.items():
        if value is not None and str(value).strip():
            private_ai[field] = value
        else:
            private_ai.pop(field, None)

    if private_ai:
        _write_yaml_atomic(private_path, private_config)
    _write_yaml_atomic(config_path, public_config)
    if not private_ai:
        try:
            private_path.unlink()
        except FileNotFoundError:
            pass
    return True


def _load_yaml_mapping(path: Path) -> dict[str, Any]:
    try:
        info = path.stat()
    except FileNotFoundError:
        return {}
    return deepcopy(_read_yaml_mapping(path.resolve(), info.st_ino, info.st_mtime_ns, info.st_size))


@lru_cache(maxsize=32)
def _read_yaml_mapping(path: Path, _inode: int, _mtime: int, _size: int) -> dict[str, Any]:
    try:
        with open(path, encoding="utf-8") as f:
            content = yaml.safe_load(f) or {}
    except yaml.YAMLError as exc:
        mark = getattr(exc, "problem_mark", None)
        place = f"第 {mark.line + 1} 行附近" if mark else "内容"
        raise ConfigError(f"{path.name} {place}的格式不对，请改正后重试（可以对照 config.example.yaml）") from exc
    except UnicodeDecodeError as exc:
        raise ConfigError(f"{path.name} 不是 UTF-8 编码，请另存为 UTF-8 后重试") from exc
    if not isinstance(content, dict):
        raise ConfigError(f"{path.name} 的格式不对，应该是“名称: 值”的形式（可以对照 config.example.yaml）")
    return content


def _write_yaml_atomic(path: Path, data: dict[str, Any]) -> None:
    """Atomically write a local YAML file with owner-only permissions."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            "w",
            encoding="utf-8",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as temporary:
            temporary_path = Path(temporary.name)
            yaml.safe_dump(data, temporary, allow_unicode=True, default_flow_style=False, sort_keys=False)
            temporary.flush()
            os.fsync(temporary.fileno())
        os.chmod(temporary_path, 0o600)
        # Windows can briefly lock the freshly written temp file (antivirus,
        # indexer, concurrent reader), which makes os.replace fail with
        # WinError 5. Retry a few times before surfacing the error.
        for attempt in range(6):
            try:
                os.replace(temporary_path, path)
                temporary_path = None
                break
            except PermissionError:
                if attempt == 5:
                    raise
                time.sleep(0.05 * (attempt + 1))
    finally:
        if temporary_path is not None:
            try:
                temporary_path.unlink()
            except FileNotFoundError:
                pass


def _normalize_internship_salary_filter(config: dict[str, Any]) -> None:
    """Daily internship pay must not be rejected as an unparsed monthly salary."""
    profile = config.get("profile")
    if isinstance(profile, dict) and profile.get("allow_internship") is True:
        profile["filter_unparsed_salary"] = False


def _normalize_config_sections(config: dict[str, Any]) -> dict[str, Any]:
    """Replace malformed sections and discard retired collection-count settings."""
    for section, defaults in DEFAULTS.items():
        if isinstance(defaults, dict) and not isinstance(config.get(section), dict):
            config[section] = _deep_copy_dict(defaults)

    _normalize_internship_salary_filter(config)
    return remove_retired_collection_settings(config)


def remove_retired_collection_settings(config: dict[str, Any]) -> dict[str, Any]:
    """Remove collection-count settings that are no longer supported."""

    # These settings existed briefly, but a result-count limit is not a page-access
    # safety control. Ignore stale values so old config files cannot re-enable it or
    # make the removed fields reappear in the Web UI/API.
    dedup = config.get("dedup")
    if isinstance(dedup, dict):
        dedup.pop("history_file", None)
    if not dedup:
        config.pop("dedup", None)
    collection = config.get("collection", {})
    collection.pop("daily_new_jobs_limit", None)
    collection.pop("default_target_count", None)
    if "delivery_cooldown_min_minutes" in collection or "delivery_cooldown_max_minutes" in collection:
        collection.pop("delivery_cooldown_minutes", None)
    search = config.get("search", {})
    search.pop("target_count", None)
    platforms = config.get("platforms", {})
    for platform_config in platforms.values():
        if isinstance(platform_config, dict):
            platform_search = platform_config.get("search", {})
            if isinstance(platform_search, dict):
                platform_search.pop("target_count", None)
    return config


def _validate_ai_provider(config: dict[str, Any]) -> None:
    """Fail fast when the configured AI provider is not supported."""
    ai_cfg = config.get("ai", {})
    provider = ai_cfg.get("provider", "anthropic")
    if provider not in SUPPORTED_AI_PROVIDERS:
        raise ValueError("当前版本支持 Anthropic 或 OpenAI 兼容接口。")
    service = ai_cfg.get("service", "anthropic")
    if provider == "openai_compatible" and service == "anthropic":
        # Legacy configs only had `provider`; preserve them as custom OpenAI-compatible.
        ai_cfg["service"] = "custom"
        service = "custom"
    if service not in SUPPORTED_AI_SERVICES:
        raise ValueError("当前版本支持 Claude、DeepSeek、豆包或自定义 OpenAI 兼容接口。")
    expected_provider = AI_SERVICE_PRESETS[service]["provider"]
    if provider != expected_provider:
        ai_cfg["provider"] = expected_provider


def _deep_copy_dict(d: dict) -> dict:
    result = {}
    for k, v in d.items():
        if isinstance(v, dict):
            result[k] = _deep_copy_dict(v)
        elif isinstance(v, list):
            result[k] = v[:]
        else:
            result[k] = v
    return result


def _deep_merge(base: dict, override: dict) -> None:
    """Recursively merge override into base."""
    for k, v in override.items():
        if k in base and isinstance(base[k], dict) and isinstance(v, dict):
            _deep_merge(base[k], v)
        else:
            base[k] = v
