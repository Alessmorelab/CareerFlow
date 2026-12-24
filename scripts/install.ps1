# 安装或更新 CareerFlow（Windows）。可以重复运行。
#
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
[CmdletBinding()]
param([switch]$NoShortcut)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$Frontend = Join-Path $RepoRoot "src\careerflow\web\frontend"
$Venv = Join-Path $RepoRoot ".venv"
$VenvPython = Join-Path $Venv "Scripts\python.exe"
Set-Location -LiteralPath $RepoRoot

function Say([string]$Text) { Write-Host "`n==> $Text" -ForegroundColor Cyan }
function Stop-Install([string]$Text) { Write-Host "`n[没有装好] $Text" -ForegroundColor Red; exit 1 }

# Windows PowerShell 5 把原生命令写到 stderr 的内容当成错误，这里只看退出代码。
function Invoke-Native([string]$File, [string[]]$Arguments) {
	$previous = $ErrorActionPreference
	$ErrorActionPreference = "Continue"
	try { & $File @Arguments 2>&1 | ForEach-Object { Write-Host "$_" } } finally { $ErrorActionPreference = $previous }
	return $LASTEXITCODE -eq 0
}

function Test-Python([string]$File, [string[]]$Prefix) {
	$previous = $ErrorActionPreference
	$ErrorActionPreference = "Continue"
	try {
		& $File @Prefix -c "import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 10))" 2>&1 | Out-Null
		return $LASTEXITCODE -eq 0
	} catch { return $false } finally { $ErrorActionPreference = $previous }
}

Say "检查运行环境"
$Python = $null
$PythonPrefix = @()
foreach ($Candidate in @(
	@("py", "-3.13"), @("py", "-3.12"), @("py", "-3.11"), @("py", "-3.10"), @("py", "-3"), @("python"), @("python3")
)) {
	$Command = Get-Command $Candidate[0] -ErrorAction SilentlyContinue
	$Prefix = @($Candidate | Select-Object -Skip 1)
	if ($Command -and (Test-Python $Command.Source $Prefix)) {
		$Python = $Command.Source
		$PythonPrefix = $Prefix
		break
	}
}
if (-not $Python) {
	Stop-Install "需要 Python 3.10 或更新版本。请从 https://www.python.org/downloads/ 安装，勾选 Add python.exe to PATH，然后打开新的 PowerShell 重新运行。"
}
$Node = Get-Command "node" -ErrorAction SilentlyContinue
$NodeMajor = if ($Node) { [int](& $Node.Source -p "process.versions.node.split('.')[0]") } else { 0 }
$Npm = Get-Command "npm.cmd" -ErrorAction SilentlyContinue
if ($NodeMajor -lt 22 -or -not $Npm) {
	Stop-Install "需要 Node.js 22 或更新版本。请从 https://nodejs.org 安装，然后打开新的 PowerShell 重新运行。"
}

Say "构建界面"
if (-not (Invoke-Native $Npm.Source @("--prefix", $Frontend, "ci", "--no-audit", "--no-fund"))) {
	Stop-Install "界面的依赖没有下载成功，请检查网络后重新运行。下载很慢时可以先换成国内镜像：`$env:npm_config_registry = 'https://registry.npmmirror.com'"
}
if (-not (Invoke-Native $Npm.Source @("--prefix", $Frontend, "run", "build"))) {
	Stop-Install "界面没有构建成功，请把上面的错误附在反馈里。"
}

Say "安装 CareerFlow"
if (-not (Test-Path -LiteralPath $VenvPython)) {
	if (-not (Invoke-Native $Python ($PythonPrefix + @("-m", "venv", $Venv)))) { Stop-Install "没能创建运行环境 $Venv。" }
} elseif (-not (Test-Python $VenvPython @())) {
	Stop-Install "$Venv 用的 Python 太旧或已经损坏。请把这个文件夹改名或删除，再重新运行。你的数据不在里面。"
}
if (-not (Invoke-Native $VenvPython @("-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-c", (Join-Path $RepoRoot "constraints.txt"), "-e", $RepoRoot))) {
	Stop-Install "Python 依赖没有安装成功，请检查网络后重新运行。下载很慢时可以先换成国内镜像：`$env:PIP_INDEX_URL = 'https://pypi.tuna.tsinghua.edu.cn/simple'"
}
if (-not (Invoke-Native $VenvPython @("-m", "careerflow.main", "--version"))) { Stop-Install "安装后不能运行，请把上面的错误附在反馈里。" }

if (-not $NoShortcut) { & (Join-Path $PSScriptRoot "windows\install_desktop_shortcut.ps1") }
Say "装好了"
Write-Host "启动：双击桌面的 CareerFlow，或运行 .\scripts\windows\start_careerflow.ps1"
