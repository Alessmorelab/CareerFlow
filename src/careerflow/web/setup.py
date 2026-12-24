"""First-run checklist, opening Chrome, and keeping a copy of the user's data."""

import logging
import platform as system
import sys
from collections import Counter
from contextlib import closing
from datetime import datetime
from threading import Timer

from bottle import HTTPResponse

from careerflow import __version__
from careerflow.ai.credentials import get_ai_api_key, get_ai_service
from careerflow.backup import backup_name, create_backup
from careerflow.browser.chrome import ChromeError, debug_endpoint, find_chrome, is_connected, open_for_platforms, open_platforms
from careerflow.browser.runtime import check_node_available
from careerflow.collection.capabilities import PLATFORM_LABELS, configured_platform_order
from careerflow.collection.orchestrator import normalize_collection_options
from careerflow.db import SCHEMA_VERSION, get_db
from careerflow.logs import log_path, recent_problems
from careerflow.web.resume_paths import configured_resume_file
from careerflow.web.routing import route

logger = logging.getLogger(__name__)


def _step(step_id, title, done, detail, *, action, tab=None):
    return {"id": step_id, "title": title, "done": bool(done), "detail": detail, "action": action, "tab": tab}


class SetupRoutes:
    @route("/api/setup")
    def api_setup(self):
        """Tell what is still missing before the first task. Contacts neither the AI service nor any website."""
        config = self.load_config(self.config_path)
        runtime = self._runtime_config(config)
        resume = configured_resume_file(runtime)
        platforms = configured_platform_order(config)
        labels = "、".join(PLATFORM_LABELS[name] for name in platforms)
        try:
            options = normalize_collection_options(config, None)
            words = list(dict.fromkeys(
                word for name in options["platform_order"] for word in options["platforms"][name]["keywords"]
            ))
            search = (True, f"{labels}：{'、'.join(words[:4])}{'等' if len(words) > 4 else ''}")
        except ValueError as exc:
            search = (False, str(exc))
        model = str(config.get("ai", {}).get("model") or "").strip()
        has_key = bool(get_ai_api_key(config))
        ai_detail = f"当前模型：{model}" if has_key and model else (
            "还没有填写模型名称" if has_key else "用来给岗位打分和写招呼语，需要一个 API Key"
        )
        endpoint = debug_endpoint(runtime)
        connected = is_connected(runtime)
        node = check_node_available()["available"]
        missing = [name for name in platforms if name not in open_platforms(endpoint)] if endpoint else ([] if connected else platforms)
        if not node:
            browser_detail = "缺少 Node.js 22 或更新版本，请从 https://nodejs.org 安装后重启 CareerFlow"
        elif connected:
            browser_detail = "已经连接"
        else:
            browser_detail = "CareerFlow 用一个单独的 Chrome 窗口，不影响你平时的浏览器"
        steps = [
            _step("resume", "上传简历", resume and resume.is_file(),
                  resume.name if resume and resume.is_file() else "支持 Word、PDF 和 Markdown", action="settings", tab="profile"),
            _step("search", "填写想找的岗位和城市", *search, action="settings", tab="platforms"),
            _step("ai", "接上 AI 服务", has_key and model, ai_detail, action="settings", tab="ai"),
            _step("browser", "打开专用浏览器", connected and node, browser_detail, action="browser" if node else "none"),
            _step("login", "登录招聘平台", connected and not missing,
                  f"已打开{labels}，请确认已经登录" if connected and not missing
                  else f"还没有打开{'、'.join(PLATFORM_LABELS[name] for name in missing)}，打开后请自己登录",
                  action="browser" if node else "none"),
        ]
        return self._json_response({"ready": all(step["done"] for step in steps), "steps": steps})

    @route("/api/browser/open", method="POST")
    def api_browser_open(self):
        """Open the dedicated Chrome with the enabled platforms. Signing in stays with the user."""
        config = self._runtime_config(self.load_config(self.config_path))
        try:
            opened = open_for_platforms(config, configured_platform_order(config))
        except ChromeError as exc:
            logger.warning("Chrome could not be opened: %s", exc)
            return self._json_response({"error": str(exc), "code": "chrome_unavailable"}, 409)
        return self._json_response({"ok": True, "opened": [PLATFORM_LABELS[name] for name in opened]})

    @route("/api/about")
    def api_about(self):
        return self._json_response({
            "version": __version__, "data_dir": str(self.data_dir), "log_path": str(log_path(self.data_dir)),
        })

    @route("/api/backup")
    def api_backup(self):
        self.initialize()
        return self._attachment(
            create_backup(db_path=self.db_path, config_path=self.config_path, data_dir=self.data_dir),
            "application/zip", backup_name(),
        )

    @route("/api/diagnostics/report")
    def api_diagnostics_report(self):
        name = f"careerflow-diagnostics-{datetime.now():%Y%m%d-%H%M%S}.txt"
        return self._attachment(self._diagnostics_report().encode("utf-8"), "text/plain; charset=utf-8", name)

    @staticmethod
    def _attachment(body, content_type, name):
        return HTTPResponse(body, headers={
            "Content-Type": content_type, "Content-Disposition": f"attachment; filename={name}",
            "Content-Length": str(len(body)), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        })

    def _diagnostics_report(self) -> str:
        """Describe the installation for a bug report: no resume, job, conversation, key or address."""
        config = self.load_config(self.config_path)
        node, chrome = check_node_available(), find_chrome()
        with closing(get_db(self.db_path)) as db:
            jobs = {str(row[0]): row[1] for row in db.execute("SELECT status, COUNT(*) FROM jobs GROUP BY status")}
            errors = Counter({
                str(row[0]): row[1] for row in db.execute(
                    "SELECT last_error_code, COUNT(*) FROM jobs WHERE COALESCE(last_error_code, '') != '' GROUP BY 1"
                )
            })
            schema = db.execute("PRAGMA user_version").fetchone()[0]
        last = self.task_runner.status()["last_task"]
        lines = [
            "CareerFlow 诊断信息",
            "不含简历、岗位、聊天内容和密钥。发给别人之前，请再看一遍下面的错误记录。",
            "",
            f"版本：{__version__}（数据库 {schema}/{SCHEMA_VERSION}）",
            f"系统：{system.system()} {system.release()} {system.machine()}",
            f"Python：{sys.version.split()[0]}",
            f"Node.js：{node['version'] or node['error']}",
            f"Chrome：{'已安装' if chrome else '未找到'}，{'已连接' if is_connected(config) else '未连接'}",
            f"启用的平台：{'、'.join(configured_platform_order(config))}",
            f"AI 服务：{get_ai_service(config)}，密钥{'已填写' if get_ai_api_key(config) else '未填写'}",
            f"岗位数量：{jobs or '无'}",
            f"发送错误：{dict(errors) or '无'}",
            f"最近任务：{last['mode'] + ' ' + last['status'] if last else '无'}",
            "",
            "最近的错误：",
            *(recent_problems(self.data_dir) or ["无"]),
        ]
        return "\n".join(lines) + "\n"

    @route("/api/shutdown", method="POST")
    def api_shutdown(self):
        """Stop the workbench once this answer has been sent."""
        active = self.task_runner.status()["active"]
        if active:
            return self._json_response(
                {"error": f"“{active['label']}”还在运行，请先停止它再退出", "code": "task_running"}, 409,
            )
        if self.shutdown is None:
            return self._json_response({"error": "这个工作台不能从页面退出"}, 409)
        # The process ends as soon as the server stops, so let this answer leave first.
        timer = Timer(0.5, self.shutdown)
        timer.daemon = True
        timer.start()
        return self._json_response({"ok": True})

