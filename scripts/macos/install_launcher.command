#!/bin/bash
# 在桌面创建 CareerFlow.command，双击它就能启动 CareerFlow。
# 只记录启动脚本的位置，不保存任何密钥或账号。移动项目文件夹后请重新运行一次。

set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LAUNCHER="$SCRIPT_DIR/start_careerflow.sh"
DESKTOP="$HOME/Desktop"
COMMAND_FILE="$DESKTOP/CareerFlow.command"

if [ ! -f "$LAUNCHER" ]; then
	echo "[CareerFlow] 没有找到启动脚本：$LAUNCHER" >&2
	read -r -p "按回车键关闭…" _
	exit 1
fi

cat > "$COMMAND_FILE" <<EOF
#!/bin/bash
# 由 scripts/macos/install_launcher.command 生成。
"$LAUNCHER" "\$@" || read -r -p "没有启动成功，按回车键关闭…" _
EOF
chmod +x "$COMMAND_FILE"

# 从网上下载的脚本第一次运行会被 macOS 拦住，这里只放行自己的两个文件。
xattr -d com.apple.quarantine "$LAUNCHER" 2>/dev/null || true
xattr -d com.apple.quarantine "$COMMAND_FILE" 2>/dev/null || true

echo "[CareerFlow] 已创建：$COMMAND_FILE"
echo "[CareerFlow] 以后双击它就能打开 CareerFlow。"
read -r -p "按回车键关闭这个窗口…" _
