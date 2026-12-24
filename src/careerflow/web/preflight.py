"""Structured, user-facing checks before starting a workbench task."""

from __future__ import annotations

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from pathlib import Path

import httpx

from careerflow import __version__
from careerflow.ai.credentials import (
	get_ai_api_key,
	get_ai_base_url,
	get_ai_base_url_source,
	get_ai_key_source,
	get_ai_service,
)
from careerflow.browser.diagnostics import run_browser_diagnostics
from careerflow.collection.capabilities import PLATFORM_LABELS, platform_supports
from careerflow.collection.orchestrator import normalize_collection_options
from careerflow.collection.platforms.shixiseng_browser import SOURCE_HINT, platform_tabs

VALID_MODES = {"full", "collect", "rescore", "monitor"}


def collect_preflight_checks(mode: str, config: dict, options: dict | None = None) -> list[dict[str, str]]:
	"""Collect configuration, AI connectivity, and browser readiness checks."""
	collection_options = None
	if mode == "collect":
		try:
			collection_options = normalize_collection_options(config, options)
		except ValueError as exc:
			collection_options = None
			checks = [_check("collection_options", "采集参数", "error", str(exc), "在采集窗口里改好，或到“系统配置 → 平台采集”补全。", "config")]
		else:
			checks = _configuration_checks(mode, config, collection_options)
			checks.extend(_collection_city_checks(collection_options))
	else:
		checks = _configuration_checks(mode, config, options)
		if mode == "full":
			try:
				collection_options = normalize_collection_options(config, options)
			except ValueError:
				collection_options = None  # Already reported by the configuration checks.
	if mode not in VALID_MODES:
		return checks
	ai_required = mode in {"full", "rescore"} or (
		mode == "collect" and bool(collection_options and collection_options.get("auto_score"))
	)

	if not ai_required:
		# Pure collection must not perform an AI connectivity request. This keeps
		# ``auto_score=false`` genuinely AI-free even when credentials are saved.
		checks.append(_check("ai_connection", "AI 接口连接", "pass", "纯采集不需要 AI", "关闭“采集后自动评分”时不会调用 AI。"))
		try:
			checks.extend(check_browser_connection(deepcopy(config), collection_options))
		except Exception:
			checks.append(_check("browser_runtime", "浏览器连接", "error", "浏览器连接检测失败", "请重新启动 CareerFlow 后再试。", "browser"))
		return checks

	with ThreadPoolExecutor(max_workers=2) as executor:
		ai_future = executor.submit(check_ai_connection, deepcopy(config), True)
		browser_future = executor.submit(check_browser_connection, deepcopy(config), collection_options)
		for future, fallback in (
			(ai_future, _check("ai_connection", "AI 接口连接", "error", "AI 接口检测失败", "到“系统配置 → AI 服务与模型”检查后重试。", "config")),
			(
				browser_future,
				_check(
					"browser_runtime",
					"浏览器连接",
					"error",
					"浏览器连接检测失败",
					"请重新启动 CareerFlow 后再试。",
					"browser",
				),
			),
		):
			try:
				checks.extend(future.result())
			except Exception:
				checks.append(fallback)
	if mode == "full":
		try:
			full_options = normalize_collection_options(config, options)
		except ValueError as exc:
			checks.append(
				_check(
					"full_flow_platform",
					"全流程采集设置",
					"error",
					str(exc),
					"到“系统配置 → 平台采集”启用平台，并填写关键词和城市。",
					"config",
				)
			)
		else:
			checks.extend(_collection_city_checks(full_options))
			can_deliver = all(platform_supports(p, "deliver") for p in full_options["platform_order"])
			order_text = " → ".join(PLATFORM_LABELS[p] for p in full_options["platform_order"])
			checks.append(
				_check(
					"full_flow_platform",
					"全流程平台能力",
					"pass" if can_deliver else "error",
					"已选择的平台均接入全流程" if can_deliver else "所选平台包含仅支持单独采集的平台",
					(
						f"执行顺序：{order_text}；只有支持投递的平台可进入全流程。"
						if can_deliver
						else f"执行顺序：{order_text}；只有支持投递的平台（BOSS 直聘、实习僧）可进入全流程，只读平台请使用岗位采集。"
					),
				)
			)
	return checks


def _collection_city_checks(options: dict) -> list[dict[str, str]]:
	boss = options.get("platforms", {}).get("boss", {})
	unresolved = [city for city in boss.get("cities", []) if not boss.get("city_codes", {}).get(city)]
	if not unresolved:
		return []
	return [_check(
		"boss_cities", "BOSS 搜索地区", "warning", f"将跳过未识别地区：{'、'.join(unresolved)}",
		"其他有效城市继续采集；原配置保留。省份不会自动替换成省会；如需该地区，请填写具体城市或提供已确认的 BOSS 地区编码。", "config",
	)]


def check_ai_connection(config: dict, required: bool = True) -> list[dict[str, str]]:
	"""Validate AI credentials and perform a no-token model-list request."""
	return [*_check_ai_connection(config, required), *_python_runtime_checks()]


def _is_valid_json_models_response(resp: object, *, require_data_list: bool = False) -> bool:
	"""Return True when a models probe response carries valid JSON (not HTML fallback)."""
	headers = getattr(resp, "headers", None)
	raw_ct = headers.get("content-type", "") if headers is not None and hasattr(headers, "get") else ""
	media = raw_ct.partition(";")[0].strip().lower() if isinstance(raw_ct, str) else ""
	if media and not media.endswith(("/json", "+json")):
		return False
	try:
		payload = resp.json()
	except Exception:
		return False
	if require_data_list:
		return isinstance(payload, dict) and isinstance(payload.get("data"), list)
	return isinstance(payload, (dict, list))


def _check_ai_connection(config: dict, required: bool) -> list[dict[str, str]]:
	"""Run the AI configuration and connectivity checks."""
	ai_cfg = config.get("ai", {}) if isinstance(config.get("ai"), dict) else {}
	severity = "error" if required else "warning"
	provider = str(ai_cfg.get("provider") or "anthropic")
	service = get_ai_service(config)
	credential = get_ai_api_key(config)
	key_source = get_ai_key_source(config)
	base_url_value = get_ai_base_url(config)
	base_url_source = get_ai_base_url_source(config)
	model = str(ai_cfg.get("model") or "").strip()
	if not credential:
		return [
			_check(
				"ai_credentials",
				"AI API Key",
				severity,
				"尚未填写 AI API Key",
				"到“系统配置 → AI 服务与模型”填写 API Key 并保存。单独监测仍可启动，但无法生成 AI 回复或定制简历。",
				"config",
			)
		]
	if not model:
		return [
			_check(
				"ai_model",
				"AI 模型",
				severity,
				"尚未填写模型名称",
				"到“系统配置 → AI 服务与模型”填写接口支持的模型名称。",
				"config",
			)
		]

	base_url = str(base_url_value or "").strip()
	if service == "custom" and provider == "openai_compatible" and not base_url:
		return [
			_check(
				"ai_base_url",
				"AI Base URL",
				severity,
				"兼容 API 缺少 Base URL",
				"到“系统配置 → AI 服务与模型”填写服务商提供的 Base URL。",
				"config",
			)
		]

	base = base_url.rstrip("/")
	can_fallback_v1 = False
	if provider == "openai_compatible":
		models_url = f"{base}/models"
		headers = {"Authorization": f"Bearer {credential}"}
		try:
			can_fallback_v1 = bool(base) and not httpx.URL(base).path.rstrip("/")
		except (httpx.InvalidURL, ValueError):
			can_fallback_v1 = False
	else:
		models_url = (
			f"{base}/v1/models"
			if base
			else "https://api.anthropic.com/v1/models"
		)
		# 凭证块整体优先：config 任一凭证字段非空就不读 env，与 credentials 解析保持一致。
		if ai_cfg.get("api_key") or ai_cfg.get("auth_token"):
			auth_token = ai_cfg.get("auth_token")
		else:
			auth_token = os.environ.get("ANTHROPIC_AUTH_TOKEN")
		headers = (
			{"Authorization": f"Bearer {auth_token}"}
			if auth_token
			else {"x-api-key": str(credential)}
		)
		headers["anthropic-version"] = "2023-06-01"

	try:
		result = httpx.get(models_url, headers=headers, timeout=8, follow_redirects=True, trust_env=False)
		if (
			provider == "openai_compatible"
			and can_fallback_v1
			and (
				result.status_code in {404, 405}
				or (result.status_code < 400 and not _is_valid_json_models_response(result, require_data_list=True))
			)
		):
			result = httpx.get(
				f"{base}/v1/models",
				headers=headers,
				timeout=8,
				follow_redirects=True,
				trust_env=False,
			)
	except httpx.TimeoutException:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				"AI 接口连接超时",
				"请检查 Base URL、网络或代理设置，然后重新检测。",
				"config",
			)
		]
	except httpx.InvalidURL:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				"AI 接口地址无效",
				"请检查 Base URL 是否填写正确；IPv6 地址需用方括号包裹，如 http://[::1]:8000。",
				"config",
			)
		]
	except httpx.HTTPError:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				"无法连接 AI 接口",
				"请检查 Base URL、网络或代理设置，然后重新检测。",
				"config",
			)
		]
	except TypeError:
		# Dependency initialization errors may echo request data, so never expose
		# the original exception text in this user-facing diagnostic.
		return [
			_check(
				"ai_runtime",
				"AI 运行环境",
				severity,
				"AI 请求尚未发出：本地 Python/HTTPX 运行环境异常",
				f"当前 Python {sys.version.split()[0]}、HTTPX {httpx.__version__}、CareerFlow {__version__}；"
				"请换用正式版 Python（3.10 到 3.13）并重新安装。",
			)
		]

	if result.status_code in {401, 403}:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				"API Key 验证失败",
				"服务商拒绝了当前凭证，请核对 API Key 是否正确、有效且有权限。",
				"config",
			)
		]
	if result.status_code in {404, 405}:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				"warning",
				"接口可访问，但无法自动验证模型",
				"该兼容服务未提供模型列表接口；CareerFlow 启动时仍会尝试消息接口。",
				"config",
			)
		]
	if result.status_code == 429:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				"warning",
				"AI 接口已连接，但当前被限流",
				"请检查额度或稍后重试。",
				"config",
			)
		]
	if result.status_code >= 400:
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				f"AI 接口返回异常状态 {result.status_code}",
				"请检查 Base URL、API Key 和服务商状态。",
				"config",
			)
		]

	if provider == "openai_compatible" and not _is_valid_json_models_response(result):
		return [
			_check(
				"ai_connection",
				"AI 接口连接",
				severity,
				"AI 服务没有正常回答，Base URL 可能填错了",
				"请核对 Base URL 是否指向 API 地址（例如补充 /v1 路径），然后重新检测。",
				"config",
			)
		]

	return [
		_check(
			"ai_connection",
			"AI 接口连接",
			"pass",
			"AI 接口连接正常",
			f"已验证凭证和服务地址，当前模型：{model}；Key 来源：{key_source or '未知'}；Base URL 来源：{base_url_source or '官方默认'}。"
			"本次仅检测模型列表接口，未发送生成请求；评分等任务的参数兼容性需在实际调用时验证。",
		)
	]


def _python_runtime_checks() -> list[dict[str, str]]:
	"""Warn when dependency behavior may differ on a prerelease interpreter."""
	if sys.version_info.releaselevel == "final":
		return []
	return [
		_check(
			"python_runtime",
			"Python 运行环境",
			"warning",
			"当前使用的是 Python 预发布版本",
			f"检测到 Python {sys.version.split()[0]}；预发布解释器可能与 HTTP 客户端不兼容。"
			"请换用正式版 Python（3.10 到 3.13）并重新安装。",
		)
	]


def check_browser_connection(config: dict, collection_options: dict | None = None) -> list[dict[str, str]]:
	"""Translate Browser Runtime diagnostics into actionable checks."""
	result = run_browser_diagnostics(config)
	checks: list[dict[str, str]] = []
	node = result.get("node") or {}
	errors = [str(error) for error in result.get("errors") or []]

	if result.get("runtime"):
		checks.append(
			_check(
				"browser_runtime",
				"浏览器运行组件",
				"pass",
				"CareerFlow 浏览器运行组件正常",
				f"本地连接地址：{result.get('runtime_url') or '已就绪'}。",
			)
		)
	elif not node.get("available"):
		checks.append(
			_check(
				"browser_runtime",
				"浏览器运行组件",
				"error",
				"缺少可用的 Node.js",
				"请从 https://nodejs.org 安装 Node.js 22 或更新版本，然后重启 CareerFlow。",
				"browser",
			)
		)
	else:
		if any("non-CareerFlow" in error for error in errors):
			message = "浏览器连接端口被其他程序占用"
			detail = "请关闭占用端口的程序，或在 config.yaml 里换一个 browser.proxy_port 后重启。"
		else:
			message = "CareerFlow 浏览器运行组件未启动"
			detail = "请重启 CareerFlow。仍然不行时，到“系统配置 → 关于与备份”下载诊断信息查看原因。"
		checks.append(_check("browser_runtime", "浏览器运行组件", "error", message, detail, "browser"))

	if result.get("runtime") and not result.get("chrome"):
		checks.append(
			_check(
				"chrome_connection",
				"专用浏览器",
				"error",
				"还没有连接到 CareerFlow 专用的 Chrome",
				"点“打开专用浏览器”，在弹出的 Chrome 窗口里登录招聘平台，然后重新检查。",
				"browser",
			)
		)
	elif result.get("chrome"):
		product = str(result.get("browser_product") or "").strip()
		browser_name = str(result.get("browser_name") or "").strip()
		is_google_chrome = (
			browser_name in {"Google Chrome", "Google Chrome Canary"}
			if browser_name
			else not product or product.startswith("Chrome/")
		)
		if not is_google_chrome:
			detected_browser = browser_name or product
			checks.append(
				_check(
					"chrome_product",
					"浏览器类型",
					"error",
					f"当前连接的不是 Google Chrome（{detected_browser}）",
					"请关闭那个浏览器，再点“打开专用浏览器”。",
					"browser",
				)
			)
		else:
			browser_text = browser_name or product
			product_text = f"（{browser_text}）" if browser_text else ""
			checks.append(
				_check(
					"chrome_connection",
					"专用浏览器",
					"pass",
					f"Google Chrome 已连接{product_text}",
					"连接正常。",
				)
			)

	if result.get("chrome"):
		selected_platforms = set(collection_options.get("platform_order", [])) if collection_options else {"boss"}
		if "shixiseng" in selected_platforms:
			tabs = platform_tabs(result.get("targets") or [])
			checks.append(_check(
				"shixiseng_tab", "实习僧搜索页", "pass" if tabs else "error",
				"找到实习僧标签页" if tabs else "请打开一个实习僧标签页", SOURCE_HINT, "browser",
			))
		if "boss" in selected_platforms:
			boss_tab = result.get("boss_tab")
			if boss_tab:
				url = str(boss_tab.get("url") or "")
				page_state = str((result.get("boss_page") or {}).get("status") or "")
				if page_state == "blocked":
					checks.append(_check(
						"boss_blocked", "BOSS 直聘页面", "error", "BOSS 直聘要求完成验证",
						"请在专用 Chrome 窗口里自己完成验证，然后重新检查。", "browser",
					))
				elif page_state == "login_required" or any(marker in url.lower() for marker in ("/login", "/user/", "signin")):
					checks.append(
						_check(
							"boss_login",
							"BOSS 直聘登录",
							"error",
							"BOSS 直聘还没有登录",
							"请在专用 Chrome 窗口里登录后重新检查。",
							"browser",
						)
					)
				else:
					checks.append(
						_check(
							"boss_tab",
							"BOSS 直聘页面",
							"pass",
							"BOSS 直聘已经登录" if page_state == "ready" else "已发现 BOSS 直聘页面",
							"" if page_state == "ready" else "请确认该页面已经登录。",
						)
					)
			else:
				checks.append(
					_check(
						"boss_tab",
						"BOSS 直聘页面",
						"warning",
						"未发现已打开的 BOSS 直聘页面",
						"点“打开专用浏览器”会打开 BOSS 直聘，请确认已经登录。",
						"browser",
					)
				)
		if "zhilian" in selected_platforms:
			zhilian_tab = result.get("zhilian_tab")
			page_state = result.get("zhilian_page") or {}
			state = str(page_state.get("status") or "unknown") if zhilian_tab else "missing"
			if state == "ready":
				checks.append(_check("zhilian_tab", "智联招聘页面", "pass", "智联搜索页可用，未发现登录墙", "采集不会点击投递或申请按钮。"))
			elif state == "login_required":
				checks.append(_check("zhilian_login", "智联招聘登录", "error", "智联页面要求登录", "请在已连接的 Google Chrome 中完成智联登录后重新检查。", "browser"))
			elif state == "blocked":
				checks.append(_check("zhilian_blocked", "智联页面状态", "error", "智联页面受到拦截", str(page_state.get("message") or "请人工处理验证码、频率限制或账号异常。"), "browser"))
			elif state == "missing":
				checks.append(_check("zhilian_tab", "智联招聘页面", "error", "未发现已打开的智联招聘页面", "请在已连接的 Google Chrome 中打开已登录的智联职位页后重新检查。", "browser"))
			else:
				checks.append(_check("zhilian_page", "智联页面结构", "error", "未识别到智联搜索页", str(page_state.get("message") or "请打开智联职位搜索页后重新检查。"), "browser"))
	return checks


def error_messages(checks: list[dict[str, str]]) -> list[str]:
	"""Return backward-compatible blocker messages from structured checks."""
	return [
		f"{check['message']}：{check['detail']}"
		for check in checks
		if check.get("status") == "error"
	]


def _configuration_checks(mode: str, config: dict, options: dict | None = None) -> list[dict[str, str]]:
	checks: list[dict[str, str]] = []
	if mode not in VALID_MODES:
		checks.append(
			_check(
				"task_mode",
				"任务模式",
				"error",
				f"不支持的任务模式：{mode}",
				"请刷新页面后重试。",
			)
		)
		return checks

	ai_required = mode in {"full", "rescore"} or (mode == "collect" and bool(options and options.get("auto_score")))
	if ai_required:
		resume_path = config.get("profile", {}).get("resume_path", "")
		# Upload writes an absolute path under data/resumes/; check that file directly.
		if not resume_path or not Path(str(resume_path)).exists():
			checks.append(
				_check(
					"resume",
					"简历文件",
					"error",
					"尚未配置有效简历",
					"到“系统配置 → 简历与档案”上传 Word、PDF 或 Markdown 简历。",
					"config",
				)
			)
		else:
			checks.append(_check("resume", "简历文件", "pass", "简历文件已就绪", Path(str(resume_path)).name))

	if mode in {"full", "collect"}:
		if options:
			platforms = options.get("platforms", {})
			keywords = [
				f"{platform}：{', '.join(value.get('keywords', []))}"
				for platform, value in platforms.items()
				if isinstance(value, dict) and value.get("keywords")
			]
		else:
			keywords = config.get("search", {}).get("keywords") or []
		if not keywords:
			checks.append(
				_check(
					"search_keywords",
					"搜索关键词",
					"error",
					"尚未填写搜索关键词",
					"到“系统配置 → 平台采集”至少添加一个关键词。",
					"config",
				)
			)
		else:
			checks.append(
				_check(
					"search_keywords",
					"搜索关键词",
					"pass",
					"搜索关键词已配置",
					"、".join(str(keyword) for keyword in keywords[:3]),
				)
			)
	return checks


# Where in the settings each problem is fixed.
SETTINGS_TABS = {
	"resume": "profile", "ai_credentials": "ai", "ai_model": "ai", "ai_base_url": "ai", "ai_connection": "ai",
}


def _check(
	check_id: str,
	title: str,
	status: str,
	message: str,
	detail: str,
	action: str = "",
) -> dict[str, str]:
	check = {
		"id": check_id,
		"title": title,
		"status": status,
		"message": message,
		"detail": detail,
		"action": action,
	}
	if action == "config":
		check["tab"] = SETTINGS_TABS.get(check_id, "platforms")
	return check
