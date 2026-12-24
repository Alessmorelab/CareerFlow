"""Built-in CareerFlow Browser Runtime management."""

from __future__ import annotations

import atexit
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import time
from contextlib import contextmanager
from contextvars import ContextVar
from importlib.resources import files
from pathlib import Path
from threading import RLock
from typing import Any

import httpx

from careerflow.config import DEFAULTS

_browser_config: dict[str, Any] | None = None
_scoped_browser: ContextVar[dict | None] = ContextVar("careerflow_browser_config", default=None)
_runtime_lock = RLock()
_runtime_processes: dict[int, subprocess.Popen] = {}
_runtime_tokens: dict[int, str] = {}
# Which port replaced a configured one that another program holds.
_fallback_ports: dict[tuple[str, ...], int] = {}
runtime_http = httpx.Client(trust_env=False, follow_redirects=False)


def _close_runtime_resources():
    for process in tuple(_runtime_processes.values()):
        if process.poll() is None:
            try:
                process.terminate()
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
            except OSError:
                pass
    runtime_http.close()


atexit.register(_close_runtime_resources)


@contextmanager
def browser_config_context(config):
    scope = _scoped_browser.set(get_browser_config(config))
    try:
        yield
    finally:
        _scoped_browser.reset(scope)

_MIN_NODE_MAJOR = 22


def _default_browser_config() -> dict[str, Any]:
    defaults = DEFAULTS["browser"]
    result: dict[str, Any] = {}
    for key, value in defaults.items():
        result[key] = value[:] if isinstance(value, list) else value
    return result


def set_browser_config(config: dict[str, Any] | None) -> None:
    """Set process-wide browser config used by facade calls."""
    global _browser_config
    if _scoped_browser.get() is not None:
        _scoped_browser.set(get_browser_config(config))
    else:
        _browser_config = get_browser_config(config)


def get_browser_config(config: dict[str, Any] | None = None) -> dict[str, Any]:
    """Return browser config merged with defaults."""
    merged = _default_browser_config()
    source = config if config is not None else (_scoped_browser.get() or _browser_config or {})
    browser = source.get("browser", source) if isinstance(source, dict) else {}
    if isinstance(browser, dict):
        merged.update(browser)
    if "_data_dir" in source:
        merged["runtime_output_dir"] = str(Path(source["_data_dir"]) / "resumes")
    return merged


def get_runtime_url(config: dict[str, Any] | None = None) -> str:
    """Return configured local runtime URL."""
    browser = get_browser_config(config)
    host = browser.get("proxy_host", "127.0.0.1")
    if host not in {"localhost", "127.0.0.1"}:
        raise ValueError("Browser Runtime 必须使用本地回环地址")
    port = int(browser.get("proxy_port", 3456))
    if not 1 <= port <= 65535:
        raise ValueError("Browser Runtime 端口无效")
    return f"http://{host}:{port}"


def get_runtime_script_path() -> Path:
    """Return bundled CDP proxy script path."""
    try:
        script = files(__package__).joinpath("cdp-proxy.mjs")
        path = Path(os.fspath(script))
        if path.exists():
            return path
    except Exception:
        pass
    return Path(__file__).with_name("cdp-proxy.mjs")


def _candidate_node_executables() -> list[str]:
    """Return Node.js candidates without depending only on the caller's PATH."""
    candidates: list[str] = []

    def add(candidate: str | Path | None) -> None:
        if not candidate:
            return
        value = os.fspath(candidate)
        if value not in candidates:
            candidates.append(value)

    # Explicit override stays first for managed and packaged installations.
    add(os.environ.get("CAREERFLOW_NODE_PATH") or os.environ.get("BOSSHUNTER_NODE_PATH"))
    add(shutil.which("node"))
    # Keep the command name as a fallback so shell-managed installations and
    # existing tests continue to work even when `which` is unavailable.
    add("node")

    # Some AI desktop runtimes ship a private Node.js but do not export it to
    # child-process PATH. Reuse that executable instead of asking the user to
    # install a duplicate copy.
    executable = Path(sys.executable).resolve()
    for parent in executable.parents:
        add(parent / "node" / "bin" / ("node.exe" if os.name == "nt" else "node"))

    home = Path.home()
    patterns = [
        ".cache/codex-runtimes/*/dependencies/node/bin/node",
        ".nvm/versions/node/*/bin/node",
        ".volta/bin/node",
        ".local/share/fnm/node-versions/*/installation/bin/node",
        ".local/share/mise/installs/node/*/bin/node",
        ".asdf/installs/nodejs/*/bin/node",
    ]
    for pattern in patterns:
        for candidate in sorted(home.glob(pattern), reverse=True):
            add(candidate)

    if os.name == "nt":
        for root_name in ("LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"):
            root = os.environ.get(root_name)
            if root:
                add(Path(root) / "nodejs" / "node.exe")
                add(Path(root) / "Programs" / "nodejs" / "node.exe")
    else:
        add("/opt/homebrew/bin/node")
        add("/usr/local/bin/node")
        add("/opt/local/bin/node")

    return candidates


def _node_major(version: str) -> int | None:
    match = re.match(r"^v?(\d+)", version.strip())
    return int(match.group(1)) if match else None


def check_node_available() -> dict[str, Any]:
    """Find a Node.js runtime new enough for the bundled browser component."""
    errors: list[str] = []
    for executable in _candidate_node_executables():
        if executable != "node" and not Path(executable).is_file():
            continue
        try:
            result = subprocess.run(
                [executable, "--version"],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=5,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            errors.append(str(exc))
            continue

        version = (result.stdout or result.stderr or "").strip()
        major = _node_major(version)
        if result.returncode == 0 and major is not None and major >= _MIN_NODE_MAJOR:
            return {
                "available": True,
                "version": version or None,
                "executable": executable,
                "error": None,
            }
        if version:
            errors.append(f"{executable}: {version}（需要 Node.js {_MIN_NODE_MAJOR}+）")

    return {
        "available": False,
        "version": None,
        "executable": None,
        "error": errors[-1] if errors else f"未找到 Node.js {_MIN_NODE_MAJOR}+",
    }


def runtime_headers(config: dict[str, Any] | None = None) -> dict[str, str]:
    port = int(get_browser_config(config).get("proxy_port", 3456))
    process = _runtime_processes.get(port)
    token = _runtime_tokens.get(port) if process is not None and process.poll() is None else None
    token = token or os.environ.get("CAREERFLOW_RUNTIME_TOKEN")
    return {"Authorization": f"Bearer {token}", "X-CareerFlow-Runtime-Token": token} if token else {}


def runtime_health(config: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """Return `/health` JSON when the runtime responds."""
    try:
        response = runtime_http.get(f"{get_runtime_url(config)}/health", timeout=3, headers=runtime_headers(config))
        if response.status_code == 200:
            return response.json()
    except (httpx.HTTPError, ValueError):
        return None
    return None


def is_careerflow_runtime(config: dict[str, Any] | None = None) -> bool:
    """Return True only when the local service identifies as CareerFlow Runtime."""
    health = runtime_health(config)
    return bool(health and health.get("runtime") == "careerflow")


def is_runtime_owned(config: dict[str, Any] | None = None) -> bool:
    """Return True when this process manages a live runtime on the configured port."""
    browser = get_browser_config(config)
    port = int(browser.get("proxy_port", 3456))
    process = _runtime_processes.get(port)
    return process is not None and process.poll() is None and port in _runtime_tokens


def is_runtime_healthy(
    config: dict[str, Any] | None = None,
    health: dict[str, Any] | None = None,
) -> bool:
    """Return True only when our managed or authenticated CareerFlow Runtime answers /health."""
    owned = is_runtime_owned(config)
    configured_token = bool(os.environ.get("CAREERFLOW_RUNTIME_TOKEN"))
    if not (owned or configured_token):
        return False
    probe = health if health is not None else runtime_health(config)
    if not (isinstance(probe, dict) and probe.get("runtime") == "careerflow"):
        return False
    # External CAREERFLOW_RUNTIME_TOKEN must be proven by cdp-proxy.mjs returning
    # the authenticated `connected` field, so a foreign CareerFlow instance with
    # a different token is never mistaken for ours.
    return owned or "connected" in probe


def runtime_targets(config: dict[str, Any] | None = None) -> list[dict[str, Any]] | None:
    """Return runtime page targets when Chrome and CareerFlow Runtime are ready."""
    if not runtime_headers(config) or not is_careerflow_runtime(config):
        return None
    try:
        response = runtime_http.get(f"{get_runtime_url(config)}/targets", timeout=5, headers=runtime_headers(config))
        if response.status_code == 200:
            data = response.json()
            if isinstance(data, list):
                return data
    except (httpx.HTTPError, ValueError):
        return None
    return None


def _is_port_available(host: str, port: int) -> bool:
    # No SO_REUSEADDR here: on Windows it allows binding ports already in use,
    # which would make this probe report occupied ports as available.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        try:
            sock.bind((host, port))
        except OSError:
            return False
    return True


def _find_available_runtime_port(browser: dict[str, Any]) -> int | None:
    host = "127.0.0.1"
    start_port = int(browser.get("proxy_port", 3456))
    for port in range(start_port + 1, min(start_port + 100, 65535) + 1):
        if _is_port_available(host, port):
            return port
    return None


def _switch_runtime_port(config: dict[str, Any] | None, browser: dict[str, Any], port: int) -> None:
    browser["proxy_port"] = port
    if isinstance(config, dict):
        if isinstance(config.get("browser"), dict):
            config["browser"]["proxy_port"] = port
        else:
            config["proxy_port"] = port
    set_browser_config(browser)


def _runtime_env(config: dict[str, Any] | None = None) -> dict[str, str]:
    browser = get_browser_config(config)
    env = os.environ.copy()
    env["CAREERFLOW_BROWSER_PROXY_PORT"] = str(browser.get("proxy_port", 3456))
    env["CAREERFLOW_CHROME_PORTS"] = ",".join(str(port) for port in browser.get("chrome_ports", [9222, 9229, 9333]))
    env["CAREERFLOW_ENABLE_PORT_GUARD"] = "true" if browser.get("enable_port_guard", True) else "false"
    env["CAREERFLOW_RUNTIME_OUTPUT_DIR"] = str(
        Path(browser.get("runtime_output_dir") or "data/resumes").resolve()
    )
    return env


def start_runtime(config: dict[str, Any] | None = None, node_executable: str = "node") -> subprocess.Popen:
    """Start the bundled Node.js browser runtime."""
    browser = get_browser_config(config)
    port = int(browser["proxy_port"])
    script_path = get_runtime_script_path()
    kwargs: dict[str, Any] = {
        "env": _runtime_env(config),
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "stdin": subprocess.DEVNULL,
    }
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.DETACHED_PROCESS
    else:
        kwargs["start_new_session"] = True
    with _runtime_lock:
        process = _runtime_processes.get(port)
        if process is not None and process.poll() is None:
            return process
        token = secrets.token_hex(32)
        kwargs["env"]["CAREERFLOW_RUNTIME_TOKEN"] = token
        process = subprocess.Popen([node_executable, str(script_path)], **kwargs)
        _runtime_processes[port] = process
        _runtime_tokens[port] = token
        return process


def ensure_runtime(config: dict[str, Any] | None = None, wait_seconds: float = 15.0) -> bool:
    """Ensure the local Browser Runtime is ready for page operations."""
    browser = get_browser_config(config)
    if runtime_targets(browser) is not None:
        set_browser_config(browser)
        return True
    if browser.get("runtime") != "builtin":
        return False
    if not browser.get("auto_start_proxy", True):
        return False
    node = check_node_available()
    if not node.get("available"):
        return False

    health = runtime_health(browser)
    port = int(browser.get("proxy_port", 3456))
    # Swap ports when the configured one serves a foreign runtime, or when
    # nothing responds and the port cannot be bound at all (e.g. Windows
    # reserved port ranges that shift after every reboot).
    owned = is_runtime_owned(browser)
    use_configured = (
        bool(os.environ.get("CAREERFLOW_RUNTIME_TOKEN"))
        and isinstance(health, dict)
        and health.get("runtime") == "careerflow"
        and "connected" in health
    )
    if (owned or use_configured) and isinstance(health, dict) and health.get("runtime") == "careerflow":
        # Our runtime HTTP server is already up and healthy, and the top-level
        # runtime_targets(browser) probe already confirmed Chrome is not connected.
        # Do not stall wait_seconds waiting for an unopened Chrome instance.
        set_browser_config(browser)
        return False
    needs_fallback = not (owned or use_configured) and (
        health is not None or not _is_port_available("127.0.0.1", port)
    )
    if needs_fallback:
        # Every task starts from the saved config, so without this each one would leave another runtime behind.
        env = _runtime_env(browser)
        key = tuple(env[name] for name in (
            "CAREERFLOW_BROWSER_PROXY_PORT", "CAREERFLOW_CHROME_PORTS",
            "CAREERFLOW_ENABLE_PORT_GUARD", "CAREERFLOW_RUNTIME_OUTPUT_DIR",
        ))
        with _runtime_lock:
            fallback_port = _fallback_ports.get(key)
            process = _runtime_processes.get(fallback_port)
            if process is None or process.poll() is not None:
                fallback_port = _find_available_runtime_port(browser)
            if fallback_port is None:
                return False
            _fallback_ports[key] = fallback_port
            _switch_runtime_port(config, browser, fallback_port)
            # Inside the lock, so that a second task sees this one as running.
            start_runtime(browser, str(node.get("executable") or "node"))
    else:
        start_runtime(browser, str(node.get("executable") or "node"))
    deadline = time.time() + wait_seconds
    active_port = int(browser.get("proxy_port", 3456))
    # Probe at least once even when a short startup window has just expired.
    # Selected from #227; no change to runtime identity or port validation.
    while True:
        current_health = runtime_health(browser)
        if runtime_targets(browser) is not None:
            set_browser_config(browser)
            return True
        if is_runtime_healthy(browser, current_health):
            # Runtime HTTP server is up and authenticated, and /targets just
            # probed Chrome without finding an active remote debugging session.
            set_browser_config(browser)
            return False
        process = _runtime_processes.get(active_port)
        if process is not None and process.poll() is not None:
            break
        if time.time() >= deadline:
            break
        time.sleep(0.25)
    return False


__all__ = [
    "check_node_available",
    "ensure_runtime",
    "get_browser_config",
    "get_runtime_script_path",
    "get_runtime_url",
    "is_careerflow_runtime",
    "is_runtime_healthy",
    "is_runtime_owned",
    "runtime_health",
    "runtime_targets",
    "set_browser_config",
    "start_runtime",
]
