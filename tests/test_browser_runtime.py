import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import yaml

from careerflow.config import load_config


class BrowserRuntimeConfigTests(unittest.TestCase):
    def test_browser_defaults_are_loaded(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = load_config(Path(tmp) / "missing.yaml")

        self.assertEqual(config["browser"]["runtime"], "builtin")
        self.assertEqual(config["browser"]["proxy_host"], "127.0.0.1")
        self.assertEqual(config["browser"]["proxy_port"], 3456)
        self.assertEqual(config["browser"]["chrome_ports"], [9222, 9229, 9333])
        self.assertTrue(config["browser"]["auto_start_proxy"])
        self.assertTrue(config["browser"]["enable_port_guard"])

    def test_browser_config_overrides_merge_with_defaults(self):
        with tempfile.TemporaryDirectory() as tmp:
            config_path = Path(tmp) / "config.yaml"
            config_path.write_text(
                yaml.dump({"browser": {"proxy_port": 4567, "auto_start_proxy": False}}, sort_keys=False),
                encoding="utf-8",
            )

            config = load_config(config_path)

        self.assertEqual(config["browser"]["runtime"], "builtin")
        self.assertEqual(config["browser"]["proxy_port"], 4567)
        self.assertFalse(config["browser"]["auto_start_proxy"])
        self.assertEqual(config["browser"]["chrome_ports"], [9222, 9229, 9333])


class BrowserRuntimeManagerTests(unittest.TestCase):
    def setUp(self):
        processes = patch("careerflow.browser.runtime._runtime_processes", {})
        tokens = patch("careerflow.browser.runtime._runtime_tokens", {})
        processes.start()
        tokens.start()
        self.addCleanup(tokens.stop)
        self.addCleanup(processes.stop)

    def test_get_runtime_url_uses_configured_host_and_port(self):
        from careerflow.browser.runtime import get_runtime_url

        url = get_runtime_url({"browser": {"proxy_host": "localhost", "proxy_port": 4567}})

        self.assertEqual(url, "http://localhost:4567")

    def test_runtime_script_path_points_to_bundled_proxy(self):
        from careerflow.browser.runtime import get_runtime_script_path

        path = get_runtime_script_path()

        self.assertEqual(path.name, "cdp-proxy.mjs")
        self.assertTrue(path.exists())

    @patch("careerflow.browser.runtime.subprocess.run")
    @patch("careerflow.browser.runtime._candidate_node_executables")
    def test_check_node_available_returns_version(self, candidates, run):
        from careerflow.browser.runtime import check_node_available

        candidates.return_value = ["node"]
        run.return_value = Mock(returncode=0, stdout="v22.1.0\n")

        result = check_node_available()

        self.assertTrue(result["available"])
        self.assertEqual(result["version"], "v22.1.0")
        self.assertEqual(result["executable"], "node")

    @patch("careerflow.browser.runtime.subprocess.run")
    @patch("careerflow.browser.runtime.Path.is_file", return_value=True)
    @patch("careerflow.browser.runtime._candidate_node_executables")
    def test_check_node_available_reuses_ai_bundled_node(self, candidates, is_file, run):
        from careerflow.browser.runtime import check_node_available

        candidates.return_value = ["node", "/ai/runtime/node/bin/node"]
        run.side_effect = [
            OSError("node missing from PATH"),
            Mock(returncode=0, stdout="v24.14.0\n", stderr=""),
        ]

        result = check_node_available()

        self.assertTrue(result["available"])
        self.assertEqual(result["version"], "v24.14.0")
        self.assertEqual(result["executable"], "/ai/runtime/node/bin/node")

    @patch("careerflow.browser.runtime.subprocess.run")
    @patch("careerflow.browser.runtime.Path.is_file", return_value=True)
    @patch("careerflow.browser.runtime._candidate_node_executables")
    def test_check_node_available_skips_unsupported_version(self, candidates, is_file, run):
        from careerflow.browser.runtime import check_node_available

        candidates.return_value = ["/old/node", "/new/node"]
        run.side_effect = [
            Mock(returncode=0, stdout="v20.18.0\n", stderr=""),
            Mock(returncode=0, stdout="v22.11.0\n", stderr=""),
        ]

        result = check_node_available()

        self.assertTrue(result["available"])
        self.assertEqual(result["executable"], "/new/node")

    @patch("careerflow.browser.runtime.runtime_headers", return_value={"Authorization": "Bearer test-runtime-token"})
    @patch("careerflow.browser.runtime.runtime_http.get")
    def test_runtime_targets_returns_array_from_bosshunter_runtime(self, http_get, headers):
        from careerflow.browser.runtime import runtime_targets

        health = Mock(status_code=200)
        health.json.return_value = {"status": "ok", "runtime": "careerflow"}
        targets = Mock(status_code=200)
        targets.json.return_value = [{"targetId": "abc"}]
        http_get.side_effect = [health, targets]

        result = runtime_targets({"browser": {"proxy_host": "127.0.0.1", "proxy_port": 3456}})

        self.assertEqual(result, [{"targetId": "abc"}])
        self.assertEqual(http_get.call_args_list[0].args, ("http://127.0.0.1:3456/health",))
        self.assertEqual(http_get.call_args_list[0].kwargs, {"timeout": 3, "headers": headers.return_value})
        self.assertEqual(http_get.call_args_list[1].args, ("http://127.0.0.1:3456/targets",))
        self.assertEqual(http_get.call_args_list[1].kwargs, {"timeout": 5, "headers": headers.return_value})

    @patch("careerflow.browser.runtime.runtime_headers", return_value={"Authorization": "Bearer test-runtime-token"})
    @patch("careerflow.browser.runtime.runtime_http.get")
    def test_runtime_targets_rejects_non_bosshunter_runtime(self, http_get, headers):
        from careerflow.browser.runtime import runtime_targets

        health = Mock(status_code=200)
        health.json.return_value = {"status": "ok", "runtime": "web-access"}
        http_get.return_value = health

        result = runtime_targets({"browser": {"proxy_host": "127.0.0.1", "proxy_port": 3456}})

        self.assertIsNone(result)
        http_get.assert_called_once_with(
            "http://127.0.0.1:3456/health",
            timeout=3,
            headers=headers.return_value,
        )

    @patch("careerflow.browser.runtime.runtime_targets")
    @patch("careerflow.browser.runtime.start_runtime")
    @patch("careerflow.browser.runtime.check_node_available")
    def test_ensure_runtime_starts_builtin_runtime_when_auto_start_enabled(self, check_node, start_runtime, runtime_targets):
        from careerflow.browser.runtime import ensure_runtime

        check_node.return_value = {"available": True, "version": "v22.1.0"}
        runtime_targets.side_effect = [None, [{"targetId": "abc"}]]

        result = ensure_runtime({"browser": {"runtime": "builtin", "auto_start_proxy": True}}, wait_seconds=0.01)

        self.assertTrue(result)
        start_runtime.assert_called_once()
        self.assertEqual(start_runtime.call_args.args[1], "node")

    @patch("careerflow.browser.runtime.time.sleep")
    @patch("careerflow.browser.runtime._is_port_available", return_value=True)
    @patch("careerflow.browser.runtime.runtime_health", return_value=None)
    @patch("careerflow.browser.runtime.runtime_targets")
    @patch("careerflow.browser.runtime.start_runtime")
    @patch("careerflow.browser.runtime.check_node_available", return_value={"available": True})
    def test_startup_probes_once_even_when_deadline_has_expired(
        self, check_node, start_runtime, runtime_targets, runtime_health, available, sleep
    ):
        from careerflow.browser.runtime import ensure_runtime

        for ready in ([], None):
            with self.subTest(ready=ready):
                runtime_targets.reset_mock()
                runtime_targets.side_effect = [None, ready]
                result = ensure_runtime({"browser": {"auto_start_proxy": True}}, wait_seconds=0)
                self.assertEqual(result, ready is not None)
                self.assertEqual(runtime_targets.call_count, 2)
                sleep.assert_not_called()

    @patch("careerflow.browser.runtime.time.sleep")
    @patch("careerflow.browser.runtime._is_port_available")
    @patch("careerflow.browser.runtime.runtime_health")
    @patch("careerflow.browser.runtime.runtime_targets")
    @patch("careerflow.browser.runtime.start_runtime")
    @patch("careerflow.browser.runtime.check_node_available")
    def test_ensure_runtime_uses_next_free_port_when_default_has_non_bosshunter_service(
        self,
        check_node,
        start_runtime,
        runtime_targets,
        runtime_health,
        is_port_available,
        sleep,
    ):
        from careerflow.browser.runtime import ensure_runtime, get_runtime_url

        config = {"browser": {"runtime": "builtin", "auto_start_proxy": True, "proxy_host": "127.0.0.1", "proxy_port": 3456}}
        check_node.return_value = {"available": True, "version": "v22.1.0"}
        runtime_health.side_effect = lambda browser: (
            {"status": "ok", "runtime": "web-access"} if browser["proxy_port"] == 3456 else None
        )
        is_port_available.side_effect = lambda host, port: port == 3457
        runtime_targets.side_effect = lambda browser: [{"targetId": "abc"}] if browser["proxy_port"] == 3457 else None

        result = ensure_runtime(config, wait_seconds=0.01)

        self.assertTrue(result)
        self.assertEqual(config["browser"]["proxy_port"], 3457)
        self.assertEqual(start_runtime.call_args.args[0]["proxy_port"], 3457)
        self.assertEqual(start_runtime.call_args.args[1], "node")
        self.assertEqual(get_runtime_url(), "http://127.0.0.1:3457")

    @patch("careerflow.browser.runtime.time.sleep")
    @patch("careerflow.browser.runtime._is_port_available")
    @patch("careerflow.browser.runtime.runtime_health")
    @patch("careerflow.browser.runtime.runtime_targets")
    @patch("careerflow.browser.runtime.start_runtime")
    @patch("careerflow.browser.runtime.check_node_available")
    def test_ensure_runtime_uses_next_free_port_when_default_is_system_reserved(
        self,
        check_node,
        start_runtime,
        runtime_targets,
        runtime_health,
        is_port_available,
        sleep,
    ):
        from careerflow.browser.runtime import ensure_runtime

        config = {"browser": {"runtime": "builtin", "auto_start_proxy": True, "proxy_host": "127.0.0.1", "proxy_port": 3456}}
        check_node.return_value = {"available": True, "version": "v22.1.0"}
        # Nothing responds on the configured port (no HTTP health) and the
        # port itself cannot be bound, mirroring Windows reserved port ranges.
        runtime_health.return_value = None
        is_port_available.side_effect = lambda host, port: port == 3457
        runtime_targets.side_effect = lambda browser: [{"targetId": "abc"}] if browser["proxy_port"] == 3457 else None

        result = ensure_runtime(config, wait_seconds=0.01)

        self.assertTrue(result)
        self.assertEqual(config["browser"]["proxy_port"], 3457)
        self.assertEqual(start_runtime.call_args.args[0]["proxy_port"], 3457)
        self.assertEqual(start_runtime.call_args.args[1], "node")

    def test_tasks_share_one_runtime_when_another_program_holds_the_port(self):
        from careerflow.browser import runtime

        def health(browser):
            return {"runtime": "other" if browser["proxy_port"] == 3456 else "careerflow"}

        taken = {3456}

        def popen(*_args, **kwargs):
            taken.add(int(kwargs["env"]["CAREERFLOW_BROWSER_PROXY_PORT"]))
            return Mock(poll=Mock(return_value=None))

        with patch.object(runtime, "_fallback_ports", {}), \
             patch.object(runtime, "check_node_available", return_value={"available": True}), \
             patch.object(runtime, "runtime_health", side_effect=health), \
             patch.object(runtime, "_is_port_available", side_effect=lambda _host, port: port not in taken), \
             patch.object(runtime, "runtime_targets", side_effect=lambda b: [] if b["proxy_port"] in taken - {3456} else None), \
             patch.object(runtime.subprocess, "Popen", side_effect=popen) as start:
            for _ in range(3):
                config = {"browser": {"proxy_port": 3456}}
                self.assertTrue(runtime.ensure_runtime(config, wait_seconds=0))
                self.assertEqual(config["browser"]["proxy_port"], 3457)
            self.assertEqual(start.call_count, 1)

            next(iter(runtime._runtime_processes.values())).poll.return_value = 1
            config = {"browser": {"proxy_port": 3456}}
            self.assertTrue(runtime.ensure_runtime(config, wait_seconds=0))
            self.assertEqual(start.call_count, 2)

    @patch("careerflow.browser.runtime.subprocess.Popen")
    def test_start_runtime_sets_bosshunter_environment(self, popen):
        from careerflow.browser.runtime import start_runtime

        with patch.dict(os.environ, {}, clear=True):
            start_runtime({"browser": {"proxy_port": 4567, "chrome_ports": [9222, 9333], "enable_port_guard": False}})

        env = popen.call_args.kwargs["env"]
        self.assertEqual(env["CAREERFLOW_BROWSER_PROXY_PORT"], "4567")
        self.assertEqual(env["CAREERFLOW_CHROME_PORTS"], "9222,9333")
        self.assertEqual(env["CAREERFLOW_ENABLE_PORT_GUARD"], "false")
        self.assertEqual(len(env["CAREERFLOW_RUNTIME_TOKEN"]), 64)

    @patch("careerflow.browser.runtime.time.sleep")
    @patch("careerflow.browser.runtime._is_port_available", return_value=True)
    @patch("careerflow.browser.runtime.runtime_health")
    @patch("careerflow.browser.runtime.runtime_targets", return_value=None)
    @patch("careerflow.browser.runtime.subprocess.Popen")
    @patch("careerflow.browser.runtime.check_node_available", return_value={"available": True, "executable": "node"})
    def test_ensure_runtime_fast_exits_when_owned_runtime_healthy_but_chrome_disconnected(
        self, check_node, popen, runtime_targets, runtime_health, available, sleep
    ):
        from careerflow.browser.runtime import ensure_runtime, is_runtime_healthy

        proc = Mock()
        proc.poll.return_value = None
        popen.return_value = proc
        # First call (pre-start) returns None; after start_runtime, /health reports
        # CareerFlow runtime is up with connected=False (Chrome 9222 not open).
        runtime_health.side_effect = [
            None,
            {"status": "ok", "runtime": "careerflow", "connected": False},
        ]

        config = {"browser": {"runtime": "builtin", "auto_start_proxy": True, "proxy_port": 3456}}
        result = ensure_runtime(config, wait_seconds=15.0)

        self.assertFalse(result)
        popen.assert_called_once()
        # Must not stall for 15 seconds when runtime is already healthy and Chrome is closed.
        sleep.assert_not_called()
        self.assertTrue(is_runtime_healthy(config, {"status": "ok", "runtime": "careerflow", "connected": False}))

    @patch("careerflow.browser.runtime.time.sleep")
    @patch("careerflow.browser.runtime.start_runtime")
    @patch("careerflow.browser.runtime.runtime_health")
    @patch("careerflow.browser.runtime.runtime_targets", return_value=None)
    @patch("careerflow.browser.runtime.check_node_available", return_value={"available": True, "executable": "node"})
    def test_ensure_runtime_returns_immediately_when_owned_runtime_already_running_without_chrome(
        self, check_node, runtime_targets, runtime_health, start_runtime, sleep
    ):
        from careerflow.browser import runtime as runtime_mod

        proc = Mock()
        proc.poll.return_value = None
        runtime_mod._runtime_processes[3456] = proc
        runtime_mod._runtime_tokens[3456] = "owned-token"
        runtime_health.return_value = {"status": "ok", "runtime": "careerflow", "connected": False}

        result = runtime_mod.ensure_runtime({"browser": {"proxy_port": 3456}}, wait_seconds=15.0)

        self.assertFalse(result)
        start_runtime.assert_not_called()
        sleep.assert_not_called()

    def test_is_runtime_healthy_enforces_ownership_and_token_authentication(self):
        from careerflow.browser import runtime as runtime_mod

        config = {"browser": {"proxy_port": 3456}}
        with patch.dict(os.environ, {}, clear=True):
            # Foreign CareerFlow runtime on port 3456 with no owned process and no token
            self.assertFalse(runtime_mod.is_runtime_healthy(config, {"status": "ok", "runtime": "careerflow"}))
            # Non-CareerFlow service even if a process were tracked
            proc = Mock()
            proc.poll.return_value = None
            runtime_mod._runtime_processes[3456] = proc
            runtime_mod._runtime_tokens[3456] = "owned-token"
            self.assertFalse(runtime_mod.is_runtime_healthy(config, {"status": "ok", "runtime": "other"}))
            self.assertTrue(
                runtime_mod.is_runtime_healthy(config, {"status": "ok", "runtime": "careerflow", "connected": False})
            )

        runtime_mod._runtime_processes.clear()
        runtime_mod._runtime_tokens.clear()
        with patch.dict(os.environ, {"CAREERFLOW_RUNTIME_TOKEN": "external-token"}, clear=True):
            # Unauthenticated /health (missing `connected`) must be rejected
            self.assertFalse(runtime_mod.is_runtime_healthy(config, {"status": "ok", "runtime": "careerflow"}))
            # Authenticated /health (includes `connected`) is accepted
            self.assertTrue(
                runtime_mod.is_runtime_healthy(config, {"status": "ok", "runtime": "careerflow", "connected": False})
            )


class BrowserRuntimeSourceTests(unittest.TestCase):
    def test_cdp_proxy_fetches_browser_websocket_url_for_fallback_ports(self):
        script = Path(__file__).parents[1] / "src" / "careerflow" / "browser" / "runtime" / "cdp-proxy.mjs"
        source = script.read_text(encoding="utf-8")

        self.assertIn("/json/version", source)
        self.assertIn("webSocketDebuggerUrl", source)

    def test_cdp_proxy_binds_loopback_and_requires_control_token(self):
        script = Path(__file__).parents[1] / "src" / "careerflow" / "browser" / "runtime" / "cdp-proxy.mjs"
        source = script.read_text(encoding="utf-8")
        self.assertIn("server.listen(PORT, '127.0.0.1'", source)
        self.assertIn("timingSafeEqual", source)
        self.assertIn("if (!authenticated)", source)

    def test_cdp_proxy_supports_background_tabs_and_platform_select_all(self):
        script = Path(__file__).parents[1] / "src" / "careerflow" / "browser" / "runtime" / "cdp-proxy.mjs"
        source = script.read_text(encoding="utf-8")

        self.assertIn("q.background === '1'", source)
        self.assertIn("{ url: targetUrl, background }", source)
        self.assertNotIn("'Page.bringToFront'", source)
        self.assertIn("process.platform === 'darwin'", source)
        self.assertIn("pathname === '/key'", source)

    def test_cdp_proxy_returns_new_target_without_waiting_for_full_page_load(self):
        script = Path(__file__).parents[1] / "src" / "careerflow" / "browser" / "runtime" / "cdp-proxy.mjs"
        source = script.read_text(encoding="utf-8")
        new_route = source.split("pathname === '/new'", 1)[1].split("pathname === '/close'", 1)[0]

        self.assertIn("ensureSession(targetId)", new_route)
        self.assertNotIn("waitForLoad", new_route)

    def test_check_runtime_requires_bosshunter_runtime_identity(self):
        script = Path(__file__).parents[1] / "src" / "careerflow" / "browser" / "runtime" / "check-runtime.mjs"
        source = script.read_text(encoding="utf-8")

        self.assertIn("/health", source)
        self.assertIn("runtime === 'careerflow'", source)


if __name__ == "__main__":
    unittest.main()
