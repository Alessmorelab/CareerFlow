#!/bin/bash
# 安装或更新 CareerFlow（macOS 和 Linux）。可以重复运行。
#
# 用法：./scripts/install.sh

set -eu

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FRONTEND="$REPO_ROOT/src/careerflow/web/frontend"
VENV="$REPO_ROOT/.venv"
cd "$REPO_ROOT"

say() { printf '\n==> %s\n' "$1"; }
fail() { printf '\n[没有装好] %s\n' "$1" >&2; exit 1; }

is_supported_python() {
	"$1" -c 'import sys, venv, ensurepip; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1
}

say "检查运行环境"
PYTHON=""
for candidate in "$VENV/bin/python" python3.13 python3.12 python3.11 python3.10 python3 python; do
	if command -v "$candidate" >/dev/null 2>&1 && is_supported_python "$candidate"; then
		PYTHON="$(command -v "$candidate")"
		break
	fi
done
if [ -z "$PYTHON" ]; then
	found="$(python3 --version 2>/dev/null || true)"
	fail "需要 Python 3.10 或更新版本（现在的是：${found:-没有找到}）。
macOS 自带的 Python 太旧，请从 https://www.python.org/downloads/ 安装，或运行 brew install python@3.12。
Ubuntu / Debian 请运行 sudo apt install python3 python3-venv。装好后重新运行这个脚本。"
fi
echo "Python：$("$PYTHON" --version 2>&1)"

NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$NODE_MAJOR" -lt 22 ] || ! command -v npm >/dev/null 2>&1; then
	fail "需要 Node.js 22 或更新版本（现在的是：$(node --version 2>/dev/null || echo 没有找到)）。
请从 https://nodejs.org 安装，装好后打开新的终端，重新运行这个脚本。"
fi
echo "Node.js：$(node --version)"

say "构建界面"
npm_install() { npm --prefix "$FRONTEND" ci --no-audit --no-fund "$@"; }
if ! npm_install; then
	# 以前用 sudo 运行过 npm 时，共用缓存里会有当前用户写不进去的文件。
	echo "改用单独的 npm 缓存再试一次…"
	NPM_CACHE="$(mktemp -d)"
	trap 'rm -rf "$NPM_CACHE"' EXIT
	npm_install --cache "$NPM_CACHE" || fail "界面的依赖没有下载成功，请检查网络后重新运行这个脚本。
下载很慢时可以先换成国内镜像：export npm_config_registry=https://registry.npmmirror.com"
fi
npm --prefix "$FRONTEND" run build || fail "界面没有构建成功，请把上面的错误附在反馈里。"

say "安装 CareerFlow"
if [ -d "$VENV" ] && ! is_supported_python "$VENV/bin/python"; then
	fail "$VENV 用的 Python 太旧或已经损坏。请把这个文件夹改名或删除，再重新运行这个脚本。你的数据不在里面。"
fi
[ -d "$VENV" ] || "$PYTHON" -m venv "$VENV"
"$VENV/bin/python" -m pip install --quiet --disable-pip-version-check -c "$REPO_ROOT/constraints.txt" -e "$REPO_ROOT" ||
	fail "Python 依赖没有安装成功，请检查网络后重新运行这个脚本。
下载很慢时可以先换成国内镜像：export PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple"
"$VENV/bin/careerflow" --version

say "装好了"
if [ "$(uname)" = "Darwin" ]; then
	[ -d "/Applications/Google Chrome.app" ] || [ -d "$HOME/Applications/Google Chrome.app" ] ||
		echo "还没有找到 Google Chrome，请从 https://www.google.cn/chrome/ 安装。"
	echo "启动：./scripts/macos/start_careerflow.sh"
	echo "在桌面放一个启动图标：./scripts/macos/install_launcher.command"
else
	command -v google-chrome >/dev/null 2>&1 || command -v google-chrome-stable >/dev/null 2>&1 ||
		echo "还没有找到 Google Chrome，请从 https://www.google.cn/chrome/ 安装。"
	echo "启动：.venv/bin/careerflow start"
fi
