# 启动 CareerFlow：在后台运行工作台，并打开专用的 Chrome 窗口。
[CmdletBinding()]
param(
	[switch]$SkipChrome,
	[string]$PythonPath,
	# 桌面快捷方式没有可见的窗口，出错时改用对话框说明。
	[switch]$ShowErrors
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$env:PYTHONUTF8 = "1"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Stop-Launch([string]$Message) {
	if ($ShowErrors) {
		$null = (New-Object -ComObject WScript.Shell).Popup($Message, 0, "CareerFlow", 48)
	} else {
		Write-Host $Message -ForegroundColor Red
	}
	exit 1
}

$VenvPython = Join-Path $RepoRoot ".venv\Scripts\python.exe"
$Careerflow = Get-Command "careerflow" -ErrorAction SilentlyContinue
if ($PythonPath) {
	if (-not (Test-Path -LiteralPath $PythonPath)) { Stop-Launch "没有找到指定的 Python：$PythonPath" }
	$Runner = (Resolve-Path -LiteralPath $PythonPath).Path
	$Arguments = @("-m", "careerflow.main", "start")
} elseif (Test-Path -LiteralPath $VenvPython) {
	$Runner = $VenvPython
	$Arguments = @("-m", "careerflow.main", "start")
} elseif ($Careerflow) {
	$Runner = $Careerflow.Source
	$Arguments = @("start")
} else {
	Stop-Launch "CareerFlow 还没有安装，请先运行 scripts\install.ps1。"
}
if ($SkipChrome) { $Arguments += "--skip-chrome" }

Set-Location -LiteralPath $RepoRoot
$ErrorActionPreference = "Continue"
$Output = & $Runner @Arguments 2>&1 | ForEach-Object { "$_" }
if ($LASTEXITCODE -ne 0) { Stop-Launch ($Output -join "`n") }
$Output | ForEach-Object { Write-Host $_ }
