from pathlib import Path
import os
import shutil
import subprocess
import tempfile
import unittest


REPO_ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = REPO_ROOT / "scripts" / "macos" / "start_careerflow.sh"
INSTALL = REPO_ROOT / "scripts" / "install.sh"
INSTALLER = REPO_ROOT / "scripts" / "macos" / "install_launcher.command"


RUNS_BASH = os.name != "nt"


class MacOSLauncherTests(unittest.TestCase):
	def test_launcher_is_portable_and_leaves_starting_to_the_program(self):
		text = LAUNCHER.read_text(encoding="utf-8")
		self.assertIn("#!/bin/bash", text)
		self.assertIn("BASH_SOURCE", text)
		self.assertIn("ARGUMENTS=(start)", text)
		self.assertIn("scripts/install.sh", text)
		self.assertNotIn("/Users/", text)

	def test_installer_creates_a_double_click_entry(self):
		text = INSTALLER.read_text(encoding="utf-8")
		self.assertIn("#!/bin/bash", text)
		self.assertIn("BASH_SOURCE", text)
		self.assertIn("start_careerflow.sh", text)
		self.assertIn("$HOME/Desktop", text)
		self.assertIn("CareerFlow.command", text)
		self.assertIn("chmod +x", text)
		self.assertNotIn("/Users/pikachu", text)

	@unittest.skipUnless(RUNS_BASH, "file modes and bash belong to macOS")
	def test_launcher_scripts_are_executable(self):
		for script in (LAUNCHER, INSTALLER, INSTALL):
			mode = script.stat().st_mode
			self.assertTrue(mode & 0o100, f"{script.name} is not executable")

	@unittest.skipUnless(RUNS_BASH, "file modes and bash belong to macOS")
	def test_runner_handles_spaces_in_interpreter_path(self):
		"""Fake interpreter under a space-containing directory must receive intact argv."""
		with tempfile.TemporaryDirectory(prefix="Job Search ") as tmp:
			fake_python = Path(tmp) / "My Env" / "python"
			fake_python.parent.mkdir()
			log_path = Path(tmp) / "argv.log"
			fake_python.write_text(
				"#!/bin/bash\n"
				f"printf '%s\\n' \"$0\" \"$@\" >> '{log_path}'\n",
				encoding="utf-8",
			)
			os.chmod(fake_python, 0o755)
			# macOS tempdirs live behind the /var -> /private/var symlink; hand the
			# launcher the canonical path so argv equality checks are meaningful.
			resolved_python = str(fake_python.resolve())

			result = subprocess.run(
				["/bin/bash", str(LAUNCHER), "--skip-chrome", "--python-path", resolved_python],
				capture_output=True, text=True, encoding="utf-8", timeout=30,
			)
			self.assertEqual(result.returncode, 0, result.stderr)
			# One argv per line: the interpreter path must never be split at its spaces.
			self.assertEqual(
				log_path.read_text(encoding="utf-8").splitlines(),
				[resolved_python, "-m", "careerflow.main", "start", "--skip-chrome"],
			)

	@unittest.skipUnless(RUNS_BASH, "file modes and bash belong to macOS")
	def test_installer_script_explains_an_old_python(self):
		"""macOS ships Python 3.9, which cannot run CareerFlow."""
		with tempfile.TemporaryDirectory() as tmp:
			root = Path(tmp) / "Career Flow"
			(root / "scripts").mkdir(parents=True)
			copy = root / "scripts/install.sh"
			copy.write_text(INSTALL.read_text(encoding="utf-8"), encoding="utf-8")
			tools = Path(tmp) / "bin"
			tools.mkdir()
			(tools / "python3").write_text(
				'#!/bin/bash\n[ "$1" = "--version" ] && echo "Python 3.9.6" && exit 0\nexit 1\n', encoding="utf-8",
			)
			(tools / "python3").chmod(0o755)
			for name in ("dirname", "bash"):
				(tools / name).symlink_to(shutil.which(name))
			result = subprocess.run(
				["/bin/bash", str(copy)], env={"PATH": str(tools)}, capture_output=True, text=True, encoding="utf-8", timeout=30,
			)
			self.assertEqual(result.returncode, 1)
			self.assertIn("需要 Python 3.10", result.stderr)
			self.assertIn("Python 3.9.6", result.stderr)
			self.assertFalse((root / ".venv").exists())


if __name__ == "__main__":
	unittest.main()
