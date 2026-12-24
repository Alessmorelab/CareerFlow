# Windows 启动器

双击桌面图标，就能在后台启动工作台并打开专用的 Chrome 窗口。

## 创建桌面图标

`scripts\install.ps1` 安装时已经创建。误删或移动项目文件夹后，在项目目录重新创建：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\install_desktop_shortcut.ps1
```

图标只记录项目的位置，不保存任何密钥或密码。

## 使用

双击后不会出现命令行窗口；启动失败时会弹出对话框说明原因。工作台会一直在后台运行，要停止就运行 `.\.venv\Scripts\careerflow.exe stop`。请在打开的专用窗口里手动登录招聘平台；启动器不会代你登录，也不会开始投递。

## 参数

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\start_careerflow.ps1 -SkipChrome
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\windows\start_careerflow.ps1 -PythonPath C:\path\to\python.exe
```

默认使用项目的 `.venv`，没有时才用 PATH 里的 `careerflow`。Chrome 装在别处时，用环境变量 `CAREERFLOW_CHROME` 指定它的完整路径。
