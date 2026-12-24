import io
import unittest
from unittest.mock import Mock, patch

from rich.console import Console


class BrowserDiagnosticsTests(unittest.TestCase):
    def setUp(self):
        # A local dashboard may already own port 3456. Never probe it or launch a proxy.
        for name, value in (
            ("runtime_health", None),
            ("find_zhilian_tab", None),
            ("is_runtime_healthy", False),
        ):
            mock = patch(f"careerflow.browser.diagnostics.{name}", return_value=value)
            mock.start()
            self.addCleanup(mock.stop)

    def test_zhilian_page_script_recognizes_current_login_wall_markers(self):
        from careerflow.browser.diagnostics import ZHILIAN_PAGE_STATE_SCRIPT

        self.assertIn("登录查看更多", ZHILIAN_PAGE_STATE_SCRIPT)
        self.assertIn("立即登录", ZHILIAN_PAGE_STATE_SCRIPT)

    @patch("careerflow.browser.diagnostics.httpx.get")
    def test_browser_identity_detects_edge_from_older_runtime_health(self, http_get):
        from careerflow.browser.diagnostics import _browser_identity

        response = Mock()
        response.json.return_value = {"Browser": "Edg/138.0"}
        http_get.return_value = response

        product, name = _browser_identity({"chromePort": 9222})

        self.assertEqual(product, "Edg/138.0")
        self.assertEqual(name, "Microsoft Edge")

    @patch("careerflow.browser.diagnostics.find_boss_tab")
    @patch("careerflow.browser.diagnostics.runtime_targets")
    @patch("careerflow.browser.diagnostics.ensure_runtime")
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_reports_ready_runtime(self, check_node, ensure_runtime, runtime_targets, find_boss_tab):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": True, "version": "v22.1.0"}
        ensure_runtime.return_value = True
        runtime_targets.return_value = [{"targetId": "1", "url": "https://www.zhipin.com"}]
        find_boss_tab.return_value = {"targetId": "1", "title": "BOSS直聘"}

        result = run_browser_diagnostics({"browser": {"proxy_port": 3456}})

        self.assertTrue(result["node"]["available"])
        self.assertTrue(result["runtime"])
        self.assertTrue(result["chrome"])
        self.assertEqual(result["boss_tab"]["title"], "BOSS直聘")
        self.assertEqual(result["runtime_url"], "http://127.0.0.1:3456")

    @patch("careerflow.browser.diagnostics.find_boss_tab")
    @patch("careerflow.browser.diagnostics.runtime_targets")
    @patch("careerflow.browser.diagnostics.runtime_health")
    @patch("careerflow.browser.diagnostics.ensure_runtime")
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_reports_updated_url_after_runtime_port_fallback(
        self,
        check_node,
        ensure_runtime,
        runtime_health,
        runtime_targets,
        find_boss_tab,
    ):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        config = {"browser": {"proxy_port": 3456}}
        check_node.return_value = {"available": True, "version": "v22.1.0"}
        ensure_runtime.side_effect = lambda cfg: cfg["browser"].update({"proxy_port": 3457}) or True
        runtime_health.return_value = {"status": "ok", "runtime": "careerflow"}
        runtime_targets.return_value = [{"targetId": "1", "url": "https://www.zhipin.com"}]
        find_boss_tab.return_value = {"targetId": "1", "title": "BOSS直聘"}

        result = run_browser_diagnostics(config)

        self.assertTrue(result["runtime"])
        self.assertEqual(result["runtime_url"], "http://127.0.0.1:3457")
        self.assertFalse(any("Runtime port is occupied" in error for error in result["errors"]))

    @patch("careerflow.browser.diagnostics.ensure_runtime")
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_reports_missing_node(self, check_node, ensure_runtime):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": False, "version": None, "error": "node missing"}
        ensure_runtime.return_value = False

        result = run_browser_diagnostics({})

        self.assertFalse(result["node"]["available"])
        self.assertFalse(result["runtime"])
        self.assertIn("Node.js", result["errors"][0])

    @patch("careerflow.browser.diagnostics.find_boss_tab")
    @patch("careerflow.browser.diagnostics.runtime_targets")
    @patch("careerflow.browser.diagnostics.ensure_runtime")
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_running_runtime_does_not_require_node_on_path(
        self,
        check_node,
        ensure_runtime,
        runtime_targets,
        find_boss_tab,
    ):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": False, "version": None, "error": "node missing"}
        ensure_runtime.return_value = True
        runtime_targets.return_value = [{"targetId": "1", "url": "https://www.zhipin.com"}]
        find_boss_tab.return_value = {"targetId": "1", "title": "BOSS直聘"}

        result = run_browser_diagnostics({})

        self.assertTrue(result["runtime"])
        self.assertFalse(any("Node.js" in error for error in result["errors"]))

    @patch("careerflow.browser.diagnostics.runtime_health")
    @patch("careerflow.browser.diagnostics.ensure_runtime")
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_reports_non_bosshunter_service_on_runtime_port(self, check_node, ensure_runtime, runtime_health):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": True, "version": "v22.1.0"}
        ensure_runtime.return_value = False
        runtime_health.return_value = {"status": "ok", "connected": True}

        result = run_browser_diagnostics({})

        self.assertFalse(result["runtime"])
        self.assertTrue(any("non-CareerFlow" in error for error in result["errors"]))

    @patch("careerflow.browser.diagnostics.run_browser_diagnostics")
    def test_print_browser_diagnostics_shows_non_bosshunter_service_message(self, run_browser_diagnostics):
        from careerflow.browser.diagnostics import print_browser_diagnostics

        run_browser_diagnostics.return_value = {
            "node": {"available": True, "version": "v22.1.0"},
            "runtime": False,
            "chrome": False,
            "targets": [],
            "boss_tab": None,
            "errors": ["Runtime port is occupied by a non-CareerFlow service."],
            "runtime_url": "http://127.0.0.1:3456",
            "health": {"status": "ok", "connected": True},
        }
        buffer = io.StringIO()
        console = Console(file=buffer, force_terminal=False, color_system=None, width=120)

        result = print_browser_diagnostics({}, console)

        self.assertFalse(result)
        self.assertIn("端口已被非 CareerFlow 服务占用", buffer.getvalue())

    @patch("careerflow.browser.diagnostics.is_runtime_healthy", return_value=True)
    @patch("careerflow.browser.diagnostics.runtime_health")
    @patch("careerflow.browser.diagnostics.ensure_runtime", return_value=False)
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_distinguishes_running_runtime_from_disconnected_chrome(
        self, check_node, ensure_runtime, runtime_health, is_healthy
    ):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": True, "version": "v22.1.0"}
        runtime_health.return_value = {"status": "ok", "runtime": "careerflow", "connected": False}

        result = run_browser_diagnostics({"browser": {"proxy_port": 3456}})

        self.assertTrue(result["runtime"])
        self.assertFalse(result["chrome"])
        self.assertEqual(result["errors"], ["Chrome is not connected to Browser Runtime."])
        self.assertFalse(any("not ready" in error for error in result["errors"]))

    @patch("careerflow.browser.diagnostics.is_runtime_healthy", return_value=False)
    @patch("careerflow.browser.diagnostics.runtime_health")
    @patch("careerflow.browser.diagnostics.ensure_runtime", return_value=False)
    @patch("careerflow.browser.diagnostics.check_node_available")
    def test_run_browser_diagnostics_rejects_unowned_careerflow_runtime(
        self, check_node, ensure_runtime, runtime_health, is_healthy
    ):
        from careerflow.browser.diagnostics import run_browser_diagnostics

        check_node.return_value = {"available": True, "version": "v22.1.0"}
        runtime_health.return_value = {"status": "ok", "runtime": "careerflow"}

        result = run_browser_diagnostics({"browser": {"proxy_port": 3456}})

        self.assertFalse(result["runtime"])
        self.assertFalse(result["chrome"])
        self.assertIn("CareerFlow Browser Runtime is not ready.", result["errors"])

    @patch("careerflow.browser.diagnostics.run_browser_diagnostics")
    def test_print_browser_diagnostics_shows_runtime_running_but_chrome_disconnected(self, run_browser_diagnostics):
        from careerflow.browser.diagnostics import print_browser_diagnostics

        run_browser_diagnostics.return_value = {
            "node": {"available": True, "version": "v22.1.0"},
            "runtime": True,
            "chrome": False,
            "targets": [],
            "boss_tab": None,
            "errors": ["Chrome is not connected to Browser Runtime."],
            "runtime_url": "http://127.0.0.1:3456",
            "health": {"status": "ok", "runtime": "careerflow", "connected": False},
        }
        buffer = io.StringIO()
        console = Console(file=buffer, force_terminal=False, color_system=None, width=120)

        result = print_browser_diagnostics({}, console)

        self.assertFalse(result)
        output = buffer.getvalue()
        self.assertIn("CareerFlow CDP Runtime 已启动", output)
        self.assertIn("浏览器运行组件已运行，但还没有连接到 CareerFlow 专用的 Chrome", output)


if __name__ == "__main__":
    unittest.main()
