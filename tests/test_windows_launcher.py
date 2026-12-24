from pathlib import Path
import unittest


REPO_ROOT = Path(__file__).resolve().parents[1]
LAUNCHER = REPO_ROOT / "scripts" / "windows" / "start_careerflow.ps1"
INSTALLER = REPO_ROOT / "scripts" / "windows" / "install_desktop_shortcut.ps1"


class WindowsLauncherTests(unittest.TestCase):
	def test_launcher_uses_the_repository_environment_and_shows_errors(self):
		text = LAUNCHER.read_text(encoding="utf-8-sig")
		self.assertIn("$PSScriptRoot", text)
		self.assertIn('Join-Path $RepoRoot ".venv\\Scripts\\python.exe"', text)
		self.assertLess(text.index("Test-Path -LiteralPath $VenvPython"), text.index("elseif ($Careerflow)"))
		self.assertIn('"careerflow.main", "start"', text)
		self.assertIn("$ShowErrors", text)

	def test_scripts_are_readable_by_windows_powershell(self):
		"""Windows PowerShell 5 reads a file without a byte order mark in the local code page."""
		for script in REPO_ROOT.glob("scripts/**/*.ps1"):
			self.assertTrue(script.read_bytes().startswith(b"\xef\xbb\xbf"), script.name)

	def test_installer_creates_a_shortcut_to_the_launcher(self):
		text = INSTALLER.read_text(encoding="utf-8")
		self.assertIn("CreateShortcut", text)
		self.assertIn("start_careerflow.ps1", text)
		self.assertIn('GetFolderPath("Desktop")', text)
		self.assertIn("-WindowStyle Hidden", text)
		self.assertIn("-ShowErrors", text)
		self.assertNotIn("C:\\Users\\123", text)


if __name__ == "__main__":
	unittest.main()
