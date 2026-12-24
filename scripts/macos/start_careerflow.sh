#!/bin/bash
# 启动 CareerFlow：在后台运行工作台，并打开专用的 Chrome 窗口。
#
# 用法：./start_careerflow.sh [--skip-chrome] [--python-path /path/to/python]

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
PYTHON="$REPO_ROOT/.venv/bin/python"
ARGUMENTS=(start)

while [ "$#" -gt 0 ]; do
	case "$1" in
		--skip-chrome)
			ARGUMENTS+=(--skip-chrome)
			;;
		--python-path)
			if [ "$#" -lt 2 ] || [ ! -x "$2" ]; then
				echo "[CareerFlow] --python-path 后面要写一个能运行的 Python 路径。" >&2
				exit 1
			fi
			PYTHON="$2"
			shift
			;;
		*)
			echo "[CareerFlow] 不认识的参数：$1" >&2
			exit 1
			;;
	esac
	shift
done

# 从访达双击启动时，PATH 里没有 Homebrew 和 Node.js 安装包的位置。
export PATH="$PATH:/opt/homebrew/bin:/opt/homebrew/opt/node@22/bin:/usr/local/bin:/usr/local/opt/node@22/bin"

if [ -x "$PYTHON" ]; then
	RUNNER=("$PYTHON" -m careerflow.main)
elif command -v careerflow >/dev/null 2>&1; then
	RUNNER=("$(command -v careerflow)")
else
	echo "[CareerFlow] 还没有安装，请先运行：$REPO_ROOT/scripts/install.sh" >&2
	exit 1
fi

cd "$REPO_ROOT" && exec "${RUNNER[@]}" "${ARGUMENTS[@]}"
