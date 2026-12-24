# macOS 启动器

双击桌面图标，就能在后台启动工作台并打开专用的 Chrome 窗口。

## 创建桌面图标

先[安装 CareerFlow](QUICKSTART.md#2-安装)，再双击 `scripts/macos/install_launcher.command`，或在终端运行：

```bash
./scripts/macos/install_launcher.command
```

桌面上会出现 `CareerFlow.command`。它只记录项目的位置，不保存任何密钥或密码；移动项目文件夹后需要重新创建。

如果源码是从浏览器下载的压缩包，macOS 第一次可能会拦截。安装脚本会解除它自己这两个文件的限制；仍被拦截时，在项目目录运行一次 `xattr -d com.apple.quarantine scripts/macos/*`。

## 使用

双击后，终端窗口会显示启动结果，随后可以关掉。工作台会继续在后台运行，要停止就运行 `.venv/bin/careerflow stop`。请在打开的专用窗口里手动登录招聘平台；启动器不会代你登录，也不会开始投递。

## 参数

```bash
./scripts/macos/start_careerflow.sh --skip-chrome          # 不打开专用 Chrome
./scripts/macos/start_careerflow.sh --python-path 路径      # 指定 Python
```

默认使用项目的 `.venv`，没有时才用 PATH 里的 `careerflow`。Chrome 装在别处时，用环境变量 `CAREERFLOW_CHROME` 指定它的完整路径。
