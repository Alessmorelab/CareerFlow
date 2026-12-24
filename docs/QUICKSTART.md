# CareerFlow 完整上手指南

从安装到第一次投递，以及更新、换电脑和排错。只想快点跑起来，看[首页的快速开始](../README.md#快速开始)就够了。

## 1. 准备环境

| 需要 | 版本 | 从哪里装 |
|---|---|---|
| Python | 3.10 或更新 | <https://www.python.org/downloads/>；Windows 安装时勾选 **Add python.exe to PATH** |
| Node.js | 22 或更新 | <https://nodejs.org> |
| Google Chrome | 最新稳定版 | <https://www.google.cn/chrome/> |
| Git | 任意 | <https://git-scm.com/downloads> |
| AI 服务的 API Key | — | Anthropic、DeepSeek、豆包，或其他 OpenAI 兼容接口 |

macOS 自带的 Python 太旧，需要另外安装；也可以用 Homebrew：`brew install python@3.12 node@22`。

自动化操作招聘平台有账号受限或被封的风险。请只用于个人求职，保持低频，并遵守平台规则。

## 2. 安装

macOS / Linux：

```bash
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow
./scripts/install.sh
```

Windows（PowerShell）：

```powershell
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

脚本会检查 Python 和 Node.js 的版本、构建界面，并把依赖装进项目自己的 `.venv`，不改动系统环境。缺什么它会直接说明，补上后重新运行即可。Windows 版还会在桌面放一个启动图标，不需要的话加 `-NoShortcut`。

下载很慢时，可以先换成国内镜像再运行脚本：

```bash
export PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
export npm_config_registry=https://registry.npmmirror.com
```

<details>
<summary>不用脚本，自己一步步装</summary>

```bash
npm --prefix src/careerflow/web/frontend ci
npm --prefix src/careerflow/web/frontend run build   # 必须先于安装 Python 包
python3 -m venv .venv
.venv/bin/python -m pip install -c constraints.txt -e .
```

`constraints.txt` 是测试过的一组依赖版本。Windows 上把 `.venv/bin/python` 换成 `.venv\Scripts\python.exe`，把 `npm` 换成 `npm.cmd`。

</details>

## 3. 启动和停止

| 系统 | 启动 | 桌面图标 |
|---|---|---|
| macOS | `.venv/bin/careerflow start` | 双击 `scripts/macos/install_launcher.command` 创建，见 [macOS 启动器](macos-launcher.md) |
| Windows | `.\.venv\Scripts\careerflow.exe start` | 安装时已创建，见 [Windows 启动器](windows-launcher.md) |
| Linux | `.venv/bin/careerflow start` | — |

`start` 在后台启动工作台，再打开一个**专用的 Chrome 窗口**，里面是招聘平台和工作台 <http://127.0.0.1:8686>。终端可以关掉。

- 专用窗口有自己的用户目录，和你平时用的 Chrome 互不影响，登录状态也不共享。请在这个窗口里登录招聘平台，运行任务时不要关掉它。
- 关掉页面不会停止工作台。要停止就运行 `careerflow stop`；有任务在运行时它会拒绝，请先在工作台停止任务。
- 重启电脑后需要重新启动一次。

下文的 `careerflow` 都指 `.venv/bin/careerflow`（Windows 是 `.\.venv\Scripts\careerflow.exe`）。先运行 `source .venv/bin/activate`，就可以只写 `careerflow`。

## 4. 完成第一次设置

工作台首页有一份五步清单，做完一步会自动打勾：

1. **上传简历**：支持 Word（`.docx`）、PDF 和 Markdown。上传 Word，之后微调简历可以保留原排版导出。
2. **填写想找的岗位和城市**：在“系统配置 → 平台采集”。每个平台分开填写。
3. **接上 AI 服务**：在“系统配置 → AI 服务与模型”选择服务，填写 API Key 和模型名称。
4. **打开专用浏览器**：清单上的按钮可以直接打开。
5. **登录招聘平台**：在专用浏览器里手动登录。

API Key 只应在本地面板输入，不要粘贴到 Issue、聊天记录或提交文件中。更多字段说明见 [配置指南](CONFIGURATION.md)。

时间窗口按电脑本地时间执行，包含开始时间、不包含结束时间。例如 `09:00-12:00`、`14:00-16:00` 会在 12:00 至 14:00 之间暂停发送，16:00 后当天不再发送，也不会自动等到次日继续。结束时间必须晚于开始时间，不能跨午夜，重复、重叠或不完整的时间段不能保存。保留默认 `09:00-17:00` 或缩短时段即可，无需提高发送频率。保存后重新打开配置页，确认所有时间段与预期一致。

窗口外仍然可以评分、准备招呼语和检查 HR 回复，BOSS 直聘和实习僧也可以采集；智联招聘、51job 和猎聘的采集只在窗口内进行。单独发送的任务在当天最后一个窗口结束时停止，全流程和监测任务运行到当天 24:00。

「随机休息概率」每天只抽一次：抽中时当天不发送，也不采集智联招聘、51job 和猎聘，重新启动任务不会重抽。想在当天恢复，把它设为 0。

YAML 仍使用 `throttle.send_windows: ["09:00-12:00", "14:00-16:00"]` 字符串列表。旧配置的空列表 `[]` 表示不限制发送时间，后台任务也不会在当天结束时自动停止；界面会明确提示，首次使用建议保留有限时间段。

## 5. 开始运行

先点“检查运行环境”。有问题时它会说明原因，并带你去对应的设置。没有问题后：

- **单独采集**：只收集和打分，不会给任何人发消息，适合第一次试用。
- **运行全流程**：采集岗位 → AI 评分 → 你确认投递清单 → 生成招呼语 → 低频发送 → 监测回复。

也可以全部在命令行完成，见 [CLI 命令](CLI.md)。

BOSS 直聘和实习僧支持确认后的低频投递：BOSS 发送招呼语并监听回复，实习僧直接投递你存在网站上的简历并读取投递进度。智联招聘、前程无忧 51job 和猎聘仅支持只读采集和 AI 处理；请打开原平台链接手动投递，再回到岗位池标记“已发送”。

### 监测和回复 HR

- 监测会按间隔检查 BOSS 的 HR 消息。两次检查之间，可以照常打开 HR 对话、准备回复、改岗位状态；检查进行中需要用浏览器的操作会提示稍后再试，不用停止监测。
- 收到 HR 消息后，「沟通与监测」会给出建议回复。点「确认发送」才会在 BOSS 发出；发送前会核对对话里最新的 HR 消息，HR 又发了新消息或你已经回复过时不会发送。
- 已经自己在 BOSS 回复过，就点「我已手动回复」，只做记录。
- 实习僧的投递进度在「沟通与监测 → 实习僧投递进度」里，可以随时点「立即检查」。出现笔试、面试等新状态或新消息时，工作台顶部会提醒。
- 「自动跟进」默认关闭。开启后只在时间窗口内发送、计入每日上限，发送前会打开对话核对，HR 回复过或无法判断时不发送。

全流程和监测任务最晚在当天 24:00 停止，第二天需要重新启动任务。

## 6. 更新、备份和换电脑

**更新**：你的数据不受影响。数据库格式有变化时，会先自动留一份旧数据。

```bash
careerflow stop
git pull
./scripts/install.sh        # Windows 运行 scripts\install.ps1
careerflow start
```

**备份**：在“系统配置 → 关于与备份”下载，或运行 `careerflow backup`。文件里有岗位、投递记录、设置和简历，不含 API Key。

**换电脑**：在新电脑装好后运行下面的命令，再重新填写 API Key、登录招聘平台。

```bash
careerflow stop
careerflow restore 备份文件.zip
careerflow start
```

恢复前，现有数据会先移到 `data/backups/`，不会直接覆盖。

**卸载**：运行 `careerflow stop`，再删除项目文件夹。岗位、简历和密钥都在这个文件夹里。专用 Chrome 的登录状态在 `~/.careerflow-chrome`（Windows 是 `%LOCALAPPDATA%\CareerFlowChrome`），需要的话一并删除。

## 7. 遇到问题

先点工作台的“检查运行环境”，多数问题它会直接说明怎么处理。

| 现象 | 处理方式 |
|---|---|
| 安装脚本说缺 Python 或 Node.js | 按提示安装，打开新的终端再运行一次。 |
| 依赖下载失败或很慢 | 换成上面的国内镜像后重新运行安装脚本。 |
| Windows 提示 `npm.ps1` 或 `Activate.ps1` 被执行策略阻止 | 用上面的命令安装，不需要放开系统的执行策略。 |
| 工作台没有启动成功 | 命令会显示原因和记录文件的位置。端口被其他程序占用时，换一个：`careerflow start --port 8700`。 |
| 没有找到 Google Chrome | Chrome 装在别处时，用环境变量 `CAREERFLOW_CHROME` 指定它的完整路径。 |
| 检查显示没有连上浏览器 | 点“打开专用浏览器”。如果窗口已经开着，把它完全退出后再点一次。平时用的 Chrome 不能代替它。 |
| 检查显示没有登录 | 在专用窗口里登录，不是平时用的 Chrome。 |
| 投递时停下并提示登录失效 | 重新登录后再投递。没有发出的岗位还在待发送列表里。 |
| 遇到验证码 | 在专用窗口里手动完成。任务已经停下并进入冷却，冷却结束后再开始。 |
| 提示“现在还不能发送” | 当前不在发送时间内，或者当天休息、达到上限、正在安全冷却。提示里写了什么时候可以发。发送时间在“系统配置 → 评分与风控”里改，改完马上生效。 |

仍然解决不了时，在“系统配置 → 关于与备份”下载诊断信息，附到 [Issue](https://github.com/Alessmorelab/CareerFlow/issues) 里。里面没有 API Key、简历和沟通内容，发出前也请自己看一遍。

## 安全边界

- 所有投递必须经过人工确认。自动回复和自动跟进默认关闭，开启后不再逐条确认。
- 仅在配置的时间窗口内发送；招呼语和自动跟进还受随机间隔和每日上限约束。
- 检测到验证码、频率限制、登录墙或未知页面时停止，不尝试绕过。
- 即使采用保守策略，也无法保证账号绝对安全，请自行评估风险。
