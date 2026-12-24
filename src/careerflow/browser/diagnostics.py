"""User-facing Browser Runtime diagnostics."""

from __future__ import annotations

import json
from typing import Any

import httpx
from rich.console import Console

from careerflow.browser import evaluate, find_boss_tab, find_zhilian_tab
from careerflow.browser.runtime import (
    check_node_available,
    ensure_runtime,
    get_runtime_url,
    is_runtime_healthy,
    runtime_health,
    runtime_targets,
)


ZHILIAN_PAGE_STATE_SCRIPT = """
(() => {
  const text = document.body ? document.body.innerText : '';
  const searchInput = document.querySelector('input[placeholder="输入职位、公司等搜索"], input[placeholder*="职位、公司"]');
  if (/验证码|滑块|访问频繁|频率限制|账号异常|拒绝访问/.test(text)) {
    return JSON.stringify({status: 'blocked', message: '智联页面受到验证码、频率限制或账号异常拦截'});
  }
  const strongLoginWallText = /登录查看更多|登录查看全部|立即登录/.test(text);
  const loginWallText = /请先登录|请登录|登录后(?:查看|继续|获取)|登录失效|账号登录|扫码登录/.test(text);
  const loginDialog = Boolean(document.querySelector('[role="dialog"], .login-dialog, [class*="login-modal"], [class*="login-dialog"]'));
  if (strongLoginWallText || (loginWallText && (!searchInput || loginDialog))) {
    return JSON.stringify({status: 'login_required', message: '智联页面要求登录'});
  }
  if (searchInput) {
    return JSON.stringify({status: 'ready', message: '已发现智联搜索框，未发现登录墙'});
  }
  return JSON.stringify({status: 'selector_changed', message: '未识别到智联搜索页结构'});
})()
"""


BOSS_PAGE_STATE_SCRIPT = r"""
(() => {
  const path = location.pathname;
  if (/^\/web\/user\/safe|security-check|\/web\/common\/(403|error)/.test(path)) return JSON.stringify({status: 'blocked'});
  if (path.startsWith('/web/user')) return JSON.stringify({status: 'login_required'});
  const visible = (el) => { const box = el.getBoundingClientRect(); return box.width > 0 && box.height > 0; };
  const account = Array.from(document.querySelectorAll('.nav-figure, [ka="header-username"]')).some(visible);
  const signIn = Array.from(document.querySelectorAll('a, button'))
    .some((el) => /^(登录|登录\/注册|注册\/登录)$/.test((el.innerText || '').replace(/\s+/g, '')) && visible(el));
  return JSON.stringify({status: account ? 'ready' : signIn ? 'login_required' : 'unknown'});
})()
"""


def _read_page_state(target_id: str, script: str) -> dict[str, str] | None:
    raw = evaluate(target_id, script, timeout=5)
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return None
    return {str(key): str(value) for key, value in raw.items()} if isinstance(raw, dict) else None


def inspect_boss_page(target: dict[str, Any] | None) -> dict[str, str]:
    """Tell whether an open BOSS tab is signed in, from its navigation bar only."""
    target_id = str((target or {}).get("targetId") or (target or {}).get("id") or "").strip()
    try:
        return (target_id and _read_page_state(target_id, BOSS_PAGE_STATE_SCRIPT)) or {"status": "unknown"}
    except Exception:
        return {"status": "unknown"}


def inspect_zhilian_page(target: dict[str, Any] | None) -> dict[str, str]:
    """Inspect only the visible DOM state of an existing Zhilian tab."""
    if not isinstance(target, dict):
        return {"status": "missing", "message": "未发现智联招聘页面"}
    target_id = str(target.get("targetId") or target.get("id") or "").strip()
    if not target_id:
        return {"status": "unknown", "message": "智联页面缺少可检查的标签页标识"}
    try:
        state = _read_page_state(target_id, ZHILIAN_PAGE_STATE_SCRIPT)
    except Exception:
        return {"status": "unknown", "message": "智联页面状态检查失败，请重新检查浏览器连接"}
    return state or {"status": "unknown", "message": "智联页面状态检查未返回有效结果"}


def run_browser_diagnostics(config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Collect Browser Runtime readiness state."""
    node = check_node_available()
    targets_ready = ensure_runtime(config)
    runtime_url = get_runtime_url(config)
    health = runtime_health(config)
    # Distinguish "Browser Runtime itself is running (owned/authenticated and
    # /health returns runtime=='careerflow')" from "Chrome CDP /targets is ready".
    runtime_ready = targets_ready or is_runtime_healthy(config, health)
    targets = runtime_targets(config) if targets_ready else None
    if targets_ready:
        # `/targets` establishes the CDP connection. Refresh health afterwards
        # so browser product/version information is available to diagnostics.
        health = runtime_health(config) or health
    boss_tab = find_boss_tab() if targets_ready else None
    zhilian_tab = find_zhilian_tab() if targets_ready else None
    zhilian_page = inspect_zhilian_page(zhilian_tab) if targets_ready and zhilian_tab else None
    boss_page = inspect_boss_page(boss_tab) if boss_tab else None
    browser_product, browser_name = _browser_identity(health)

    errors: list[str] = []
    if not node.get("available") and not runtime_ready:
        errors.append("Node.js is required for CareerFlow Browser Runtime.")
    if not runtime_ready:
        if health and health.get("runtime") != "careerflow":
            errors.append("Runtime port is occupied by a non-CareerFlow service.")
        else:
            errors.append("CareerFlow Browser Runtime is not ready.")
    if runtime_ready and targets is None:
        errors.append("Chrome is not connected to Browser Runtime.")

    return {
        "node": node,
        "runtime": runtime_ready,
        "chrome": isinstance(targets, list),
        "targets": targets or [],
        "boss_tab": boss_tab,
        "boss_page": boss_page,
        "zhilian_tab": zhilian_tab,
        "zhilian_page": zhilian_page,
        "errors": errors,
        "runtime_url": runtime_url,
        "health": health,
        "browser_product": browser_product,
        "browser_name": browser_name,
    }


def _browser_identity(health: dict[str, Any] | None) -> tuple[str | None, str | None]:
    """Return browser identity, including fallback support for older runtimes."""
    health = health or {}
    product = health.get("browserProduct")
    name = health.get("browserName")
    if product or name:
        return product, name

    port = health.get("chromePort")
    if not port:
        return None, None
    try:
        result = httpx.get(f"http://127.0.0.1:{int(port)}/json/version", timeout=2, trust_env=False)
        result.raise_for_status()
        product = result.json().get("Browser")
    except (httpx.HTTPError, TypeError, ValueError):
        return None, None

    if isinstance(product, str) and product.startswith("Edg/"):
        return product, "Microsoft Edge"
    if isinstance(product, str) and product.startswith("Chrome/"):
        return product, "Google Chrome"
    return product if isinstance(product, str) else None, None


def print_browser_diagnostics(config: dict[str, Any] | None = None, console: Console | None = None) -> bool:
    """Print actionable runtime diagnostics. Returns True when runtime and Chrome are ready."""
    out = console or Console()
    out.print("[bold]正在检测 Browser Runtime...[/bold]")
    result = run_browser_diagnostics(config)

    node = result["node"]
    if node.get("available"):
        out.print(f"[green]✓[/green] Node.js 可用: {node.get('version') or 'unknown'}")
    else:
        out.print("[red]✗[/red] Node.js 不可用")
        out.print("  请从 https://nodejs.org 安装 Node.js 22 或更新版本后重试。")

    if result["runtime"]:
        out.print(f"[green]✓[/green] CareerFlow CDP Runtime 已启动: {result['runtime_url']}")
    else:
        out.print(f"[red]✗[/red] CareerFlow CDP Runtime 未就绪: {result['runtime_url']}")
        if any("non-CareerFlow" in error for error in result["errors"]):
            out.print("  端口已被非 CareerFlow 服务占用，请停止旧的 CDP Proxy 或在 config.yaml 中修改 browser.proxy_port。")

    if result["chrome"]:
        out.print("[green]✓[/green] 已连接 Chrome")
    elif any("non-CareerFlow" in error for error in result["errors"]):
        out.print("[yellow]![/yellow] 暂未检测 Chrome：Browser Runtime 端口被占用，无法启动内置 Runtime。")
    elif result["runtime"]:
        out.print("[red]✗[/red] 浏览器运行组件已运行，但还没有连接到 CareerFlow 专用的 Chrome。")
        out.print("  运行 careerflow start 会打开它，请在里面登录招聘平台。")
    else:
        out.print("[red]✗[/red] 浏览器运行组件没有启动，无法检测 Chrome。")

    if result["boss_tab"]:
        out.print(f"[green]✓[/green] 发现 BOSS直聘 页面: {result['boss_tab'].get('title', '')}")
    else:
        out.print("[yellow]![/yellow] 未发现 BOSS直聘 页面，请在 Chrome 中打开 www.zhipin.com 并登录")

    return bool(result["runtime"] and result["chrome"])
