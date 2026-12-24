"""Find Google Chrome and open it with the profile and debug port CareerFlow uses."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx

from careerflow.browser.runtime import get_browser_config, runtime_health

LOOPBACK_HOSTS = ("127.0.0.1", "[::1]")
# Pages a person logs in on. Nothing here is taken from a page or a request.
PLATFORM_PAGES = {
    "boss": "https://www.zhipin.com/",
    "zhilian": "https://www.zhaopin.com/sou/",
    "51job": "https://we.51job.com/pc/search",
    "liepin": "https://www.liepin.com/zhaopin/",
    "shixiseng": "https://www.shixiseng.com/interns",
}
PLATFORM_DOMAINS = {
    "boss": "zhipin.com", "zhilian": "zhaopin.com", "51job": "51job.com",
    "liepin": "liepin.com", "shixiseng": "shixiseng.com",
}


class ChromeError(RuntimeError):
    """A problem the user can fix; the message says how."""


def profile_dir() -> Path:
    """The separate Chrome profile. Chrome ignores the debug port on the everyday one."""
    if sys.platform == "win32":
        return Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData/Local") / "CareerFlowChrome"
    return Path.home() / ".careerflow-chrome"


def find_chrome() -> Path | None:
    configured = os.environ.get("CAREERFLOW_CHROME")
    if configured:
        path = Path(configured).expanduser()
        if path.suffix == ".app":
            path = path / "Contents/MacOS" / path.stem
        return path if path.is_file() else None
    if sys.platform == "darwin":
        inner = "Google Chrome.app/Contents/MacOS/Google Chrome"
        candidates = [Path("/Applications") / inner, Path.home() / "Applications" / inner]
    elif sys.platform == "win32":
        roots = (os.environ.get(name) for name in ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"))
        candidates = [Path(root) / "Google/Chrome/Application/chrome.exe" for root in roots if root]
    else:
        names = ("google-chrome", "google-chrome-stable")
        candidates = [Path(found) for name in names if (found := shutil.which(name))]
    return next((path for path in candidates if path.is_file()), None)


def _get_json(url: str) -> Any:
    try:
        response = httpx.get(url, timeout=1.5, trust_env=False)
        return response.json() if response.status_code == 200 else None
    except (httpx.HTTPError, ValueError):
        return None


def debug_endpoint(config: dict[str, Any] | None = None) -> str | None:
    """Return the address of a Chrome that accepts connections on a configured port."""
    for port in get_browser_config(config).get("chrome_ports") or []:
        for host in LOOPBACK_HOSTS:
            version = _get_json(f"http://{host}:{int(port)}/json/version")
            if isinstance(version, dict) and version.get("webSocketDebuggerUrl"):
                return f"http://{host}:{int(port)}"
    return None


def is_connected(config: dict[str, Any] | None = None) -> bool:
    """Whether Chrome can be used, also when only its browser-wide debugging switch is on.

    That switch serves no ``/json`` pages, so the running Browser Runtime has to be asked.
    """
    return debug_endpoint(config) is not None or bool((runtime_health(config) or {}).get("connected"))


def open_platforms(endpoint: str) -> set[str]:
    """Return the platforms that already have a tab. Reads addresses only, never page content."""
    found = set()
    for tab in _get_json(f"{endpoint}/json/list") or []:
        if not isinstance(tab, dict) or tab.get("type") != "page":
            continue
        host = urlsplit(str(tab.get("url") or "")).hostname or ""
        found.update(name for name, domain in PLATFORM_DOMAINS.items() if host == domain or host.endswith(f".{domain}"))
    return found


def launch(config: dict[str, Any], urls: list[str], *, wait_seconds: float = 15.0) -> str:
    """Open Chrome, or new tabs in the one already open, and return its debug address."""
    chrome = find_chrome()
    if chrome is None:
        raise ChromeError(
            "没有找到 Google Chrome。请先从 https://www.google.cn/chrome/ 安装；"
            "如果装在别的位置，把环境变量 CAREERFLOW_CHROME 设为它的路径。"
        )
    port = int((get_browser_config(config).get("chrome_ports") or [9222])[0])
    options: dict[str, Any] = {
        "stdin": subprocess.DEVNULL, "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
    }
    if os.name == "nt":
        options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    else:
        options["start_new_session"] = True
    try:
        subprocess.Popen([
            str(chrome), f"--remote-debugging-port={port}", f"--user-data-dir={profile_dir()}",
            "--no-first-run", "--no-default-browser-check", *urls,
        ], **options)
    except OSError as exc:
        raise ChromeError("Google Chrome 没能启动，请确认它可以正常打开后重试。") from exc
    deadline = time.monotonic() + wait_seconds
    while True:
        if endpoint := debug_endpoint(config):
            return endpoint
        if time.monotonic() >= deadline:
            raise ChromeError(
                "Chrome 已经打开，但 CareerFlow 连接不上它。请关闭 CareerFlow 专用的 Chrome 窗口后再点一次。"
            )
        time.sleep(0.3)


def open_page(config: dict[str, Any], url: str) -> None:
    """Show one page in the connected Chrome, or open Chrome with it."""
    endpoint = debug_endpoint(config)
    if endpoint is None:
        launch(config, [url])
        return
    # Asks the connected Chrome itself: it may be using another profile than ours.
    try:
        httpx.put(f"{endpoint}/json/new?{url}", timeout=5, trust_env=False).raise_for_status()
    except httpx.HTTPError as exc:
        raise ChromeError("Chrome 没有响应，请重新打开 CareerFlow 专用的 Chrome 窗口。") from exc


def open_for_platforms(config: dict[str, Any], platforms: list[str]) -> list[str]:
    """Make sure Chrome is connected with one tab per platform; return the platforms just opened."""
    endpoint = debug_endpoint(config)
    present = open_platforms(endpoint) if endpoint else set()
    missing = [name for name in platforms if name in PLATFORM_PAGES and name not in present]
    if endpoint is None:
        launch(config, [PLATFORM_PAGES[name] for name in missing])
    else:
        for name in missing:
            open_page(config, PLATFORM_PAGES[name])
    return missing
