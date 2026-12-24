"""CareerFlow settings."""

import json
from copy import deepcopy

import yaml
from bottle import abort, request, response

from careerflow.ai.credentials import AIRequestError, get_ai_service, list_ai_models
from careerflow.ai.model_destination import ModelDestinationError, public_base_url
from careerflow.collection.platforms.shixiseng_browser import NATIONWIDE_ALIASES, normalize_search_cities
from careerflow.config import (
    AI_SERVICE_PRESETS,
    DEFAULTS,
    coerce_types,
    remove_retired_collection_settings,
    save_config,
    validate_config_send_windows,
)
from careerflow.web.resume_info import is_default_resume_placeholder
from careerflow.web.resume_paths import master_resume
from careerflow.web.resume_upload import ResumeUploadError
from careerflow.web.routing import route


class SettingsRoutes:
    def _mask_api_key(self, key):
        """Return a display-safe API key marker."""
        if not key:
            return ""
        if len(key) > 8:
            return key[:4] + "***" + key[-4:]
        return "***"

    def _redact_config_for_response(self, config):
        """Hide secrets before returning config to the browser."""
        redacted = deepcopy(config)
        ai_cfg = redacted.get("ai")
        if isinstance(ai_cfg, dict):
            key = ai_cfg.pop("api_key", None)
            if key:
                ai_cfg["api_key_masked"] = self._mask_api_key(str(key))
            auth_token = ai_cfg.pop("auth_token", None)
            if auth_token:
                ai_cfg["auth_token_masked"] = self._mask_api_key(str(auth_token))
        return redacted

    def _config_download_payload(self, config: dict) -> str:
        """Serialize a shareable config backup without credentials."""
        redacted = self._redact_config_for_response(config)
        ai_cfg = redacted.get("ai")
        if isinstance(ai_cfg, dict):
            ai_cfg.pop("api_key_masked", None)
            ai_cfg.pop("auth_token_masked", None)
        return yaml.dump(redacted, allow_unicode=True, default_flow_style=False, sort_keys=False)

    def _write_config(self, config: dict) -> None:
        """Persist public settings separately from local AI credentials."""
        with self.config_lock:
            save_config(config, self.config_path)

    def _sanitize_config_for_write(self, data):
        """Remove browser-only fields and preserve existing secrets on blank posts."""
        cleaned = remove_retired_collection_settings(deepcopy(data))
        ai_cfg = cleaned.get("ai")
        if not isinstance(ai_cfg, dict):
            return cleaned

        ai_cfg.pop("api_key_masked", None)
        ai_cfg.pop("has_api_key", None)
        ai_cfg.pop("auth_token_masked", None)
        ai_cfg.pop("has_auth_token", None)

        existing_ai = self.load_config(self.config_path).get("ai", {})
        service = ai_cfg.get("service") or existing_ai.get("service")
        if service not in AI_SERVICE_PRESETS:
            provider = ai_cfg.get("provider") or existing_ai.get("provider") or "anthropic"
            service = "custom" if provider == "openai_compatible" else "anthropic"
        ai_cfg["service"] = service
        ai_cfg["provider"] = AI_SERVICE_PRESETS[service]["provider"]

        target_changed = service != existing_ai.get("service")
        if "base_url" in ai_cfg and not target_changed:
            target_changed = self._normalized_target(ai_cfg.get("base_url")) != self._normalized_target(
                existing_ai.get("base_url")
            )
        clear_credentials = bool(ai_cfg.pop("clear_credentials", False)) or target_changed
        if not target_changed and "base_url" not in ai_cfg and existing_ai.get("base_url"):
            ai_cfg["base_url"] = existing_ai["base_url"]

        for field in ("api_key", "auth_token"):
            if clear_credentials:
                posted_value = ai_cfg.get(field)
                if not str(posted_value or "").strip() or posted_value == self._mask_api_key(
                    str(existing_ai.get(field) or "")
                ):
                    ai_cfg.pop(field, None)
                continue
            posted_value = ai_cfg.get(field)
            existing_value = existing_ai.get(field)
            existing_mask = self._mask_api_key(str(existing_value)) if existing_value else ""
            should_preserve = (
                posted_value is None
                or str(posted_value).strip() == ""
                or (existing_mask and posted_value == existing_mask)
            )

            if should_preserve:
                if existing_value:
                    ai_cfg[field] = existing_value
                else:
                    ai_cfg.pop(field, None)

        return cleaned

    @staticmethod
    def _normalize_generic_city_list(values):
        if isinstance(values, str):
            values = [values]
        if not isinstance(values, list):
            return values
        normalized: list[str] = []
        for item in values:
            if not isinstance(item, str):
                continue
            name = item.strip()
            if not name:
                continue
            if name in NATIONWIDE_ALIASES:
                name = "全国"
            if name not in normalized:
                normalized.append(name)
        return normalized

    @classmethod
    def _normalize_city_fields(cls, data: dict) -> None:
        platforms = data.get("platforms")
        if isinstance(platforms, dict):
            for platform_name, entry in platforms.items():
                search = entry.get("search") if isinstance(entry, dict) else None
                if not isinstance(search, dict) or "cities" not in search:
                    continue
                if platform_name == "shixiseng":
                    search["cities"] = normalize_search_cities(search["cities"])
                    search["city_codes"] = {}
                else:
                    search["cities"] = cls._normalize_generic_city_list(search["cities"])
                    if platform_name == "boss" and search["cities"] == ["全国"]:
                        codes = search.get("city_codes") if isinstance(search.get("city_codes"), dict) else {}
                        search["city_codes"] = {**codes, "全国": "100010000"}
        legacy_search = data.get("search")
        if isinstance(legacy_search, dict) and "cities" in legacy_search:
            legacy_search["cities"] = cls._normalize_generic_city_list(legacy_search["cities"])
            if legacy_search["cities"] == ["全国"]:
                codes = legacy_search.get("city_codes") if isinstance(legacy_search.get("city_codes"), dict) else {}
                legacy_search["city_codes"] = {**codes, "全国": "100010000"}
        profile = data.get("profile")
        if isinstance(profile, dict) and "target_cities" in profile:
            profile["target_cities"] = cls._normalize_generic_city_list(profile["target_cities"])

    @staticmethod
    def _normalized_target(value):
        value = str(value or "")
        try:
            return public_base_url(value)
        except ModelDestinationError:
            return value.strip().rstrip("/")

    @route("/api/config/blocked-companies", method=["GET", "POST", "DELETE"])
    def api_blocked_companies(self):
        with self.config_lock:
            config = self.load_config(self.config_path)
            profile = config.setdefault("profile", {})
            raw = profile.get("blocked_companies")
            companies = (
                list(dict.fromkeys(value.strip() for value in raw if isinstance(value, str) and value.strip()))
                if isinstance(raw, list)
                else []
            )
            if request.method == "GET":
                return self._json_response({"companies": companies})
            body = request.json
            company = body.get("company") if isinstance(body, dict) else None
            if company is None and request.method == "DELETE":
                company = request.query.get("company")
            if not isinstance(company, str) or not company.strip():
                return self._json_response({"error": "公司名称不能为空", "code": "invalid_company"}, 400)
            company = company.strip()
            if request.method == "POST" and company not in companies:
                companies.append(company)
            elif request.method == "DELETE" and company in companies:
                companies.remove(company)
            profile["blocked_companies"] = companies
            self._write_config(config)
            return self._json_response({"ok": True, "companies": companies})

    @route("/api/config")
    def api_config_get(self):
        config = self._redact_config_for_response(self.load_config(self.config_path))
        return self._json_response(config)

    @route("/api/config", method="POST")
    def api_config_post(self):
        with self.config_lock:
            return self._save_posted_config()

    def _save_posted_config(self):
        data = request.json
        if not data:
            return self._json_response({"error": "没有收到配置内容，请刷新页面后重试"}, 400)
        if not isinstance(data, dict):
            return self._json_response({"error": "配置内容的格式不对，请刷新页面后重试"}, 400)
        data = self._sanitize_config_for_write(data)
        try:
            coerce_types(deepcopy(data), DEFAULTS)
            validate_config_send_windows(data)
            self._normalize_city_fields(data)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)

        # Basic validation
        profile = data.get("profile", {})
        if not isinstance(profile, dict):
            return self._json_response({"error": "profile 必须是对象"}, 400)
        resume_path = profile.get("resume_path")
        if not is_default_resume_placeholder(resume_path):
            if not isinstance(resume_path, str):
                return self._json_response({"error": "简历路径必须是文本"}, 400)
            try:
                master_resume(resume_path, data_dir=self.data_dir, base_dir=self.base_dir)
            except ResumeUploadError as exc:
                return self._json_response({"error": str(exc)}, 400)
        if profile.get("salary_min", 0) > profile.get("salary_max", 0) and profile.get("salary_max", 0) > 0:
            return self._json_response({"error": "最低薪资不能高于最高薪资"}, 400)

        from careerflow.ai.greeter import greeting_config_error

        if error := greeting_config_error(data):
            return self._json_response({"error": error}, 400)

        # Write YAML (backend exclusively owns YAML serialization)
        self._write_config(data)

        return self._json_response({"success": True, "message": "配置已保存"})

    @route("/api/config/models", method="POST")
    def api_config_models(self):
        """Use draft AI settings and saved credentials without persisting the draft."""
        try:
            data = request.json
            if not isinstance(data, dict) or not isinstance(data.get("ai"), dict):
                return self._json_response({"error": "请提供 AI 配置"}, 400)
            ai = data["ai"]
            for field in ("service", "provider", "base_url", "api_key", "auth_token"):
                if field in ai and not isinstance(ai[field], str):
                    return self._json_response({"error": "AI 配置字段必须是文本"}, 400)
            saved = self.load_config(self.config_path).get("ai", {})
            draft_service = ai if "service" in ai or "provider" in ai else saved
            if "service" not in ai and ai.get("provider") == saved.get("provider"):
                draft_service = saved
            service = get_ai_service({"ai": draft_service})
            base_url = public_base_url(ai.get("base_url", ""))
            same_destination = service == get_ai_service({"ai": saved}) and base_url == self._normalized_target(
                saved.get("base_url")
            )
            draft = {"service": service, "provider": AI_SERVICE_PRESETS[service]["provider"], "base_url": base_url}
            if "trust_env" in ai and not isinstance(ai["trust_env"], bool):
                return self._json_response({"error": "trust_env 必须是布尔值"}, 400)
            draft["trust_env"] = ai.get("trust_env", saved.get("trust_env")) is True
            provided = {}
            for field in ("api_key", "auth_token"):
                value = ai.get(field, "").strip()
                if value and value != self._mask_api_key(str(saved.get(field) or "")):
                    provided[field] = value
            if not same_destination and not (
                provided.get("api_key") or (service in {"anthropic", "custom"} and provided.get("auth_token"))
            ):
                return self._json_response(
                    {
                        "error": "修改服务地址或服务商后，请重新输入对应的 API Key",
                        "code": "api_key_required_for_custom_base_url",
                    },
                    400,
                )
            if same_destination and not provided and not ai.get("clear_credentials"):
                provided = {field: saved[field] for field in ("api_key", "auth_token") if saved.get(field)}
            draft.update(provided)
            return self._json_response({"models": list_ai_models({"ai": draft, "_public_model_discovery": True})})
        except ModelDestinationError as exc:
            return self._json_response({"error": str(exc), "code": "invalid_base_url"}, 400)
        except AIRequestError as exc:
            return self._json_response({"error": exc.user_message}, 400)

    @route("/api/config/schema")
    def api_config_schema(self):
        with open(self.schema_path, "r", encoding="utf-8") as f:
            schema = json.load(f)
        return self._json_response(schema)

    @route("/api/config/download")
    def api_config_download(self):
        if self.config_path.exists():
            response.content_type = "application/x-yaml; charset=utf-8"
            response.headers["Content-Disposition"] = "attachment; filename=config.yaml"
            return self._config_download_payload(self.load_config(self.config_path))
        abort(404, "config.yaml not found")
