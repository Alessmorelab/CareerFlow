# CareerFlow

[![CI](https://github.com/Alessmorelab/CareerFlow/actions/workflows/ci.yml/badge.svg)](https://github.com/Alessmorelab/CareerFlow/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue.svg)
![Node.js 22+](https://img.shields.io/badge/node.js-22%2B-blue.svg)

**在自己电脑上运行的 AI 求职工作台。** 它从招聘平台收集岗位，按你的简历打分，写好招呼语，等你确认后再慢慢投递；HR 回消息或要简历时，它会提醒你。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workbench-dark.png">
  <img alt="CareerFlow 工作台" src="docs/images/workbench.png">
</picture>

<sub>截图均为演示数据，公司和人名都是虚构的。</sub>

[快速开始](#快速开始) · [平台支持](#平台支持) · [什么时候会发消息](#什么时候会发消息) · [你的数据去了哪里](#你的数据去了哪里) · [文档](#文档)

> [!WARNING]
> 自动化访问招聘平台可能触发账号限制或风控。请只用于个人求职，保持低频，遵守各平台规则，并自行承担风险。本项目与任何招聘平台都没有隶属或合作关系。

## 它能帮你做什么

- **收集岗位**：按关键词和城市搜索五个招聘平台，自动去掉薪资不符、匿名公司、含排除词和已屏蔽公司的岗位。
- **按简历打分**：从核心职责、可迁移经验、硬性要求等五个方面给分，每一项都写明依据和缺口。
- **写招呼语**：根据岗位和你的经历起草，你可以修改、重新生成或放弃。
- **低频投递**：确认后在设定的时间段内一条条发送，有随机间隔和每日上限。
- **跟进回复**：HR 提问时起草回复，HR 要简历时提醒你。
- **微调简历**：以你上传的简历为底稿，AI 只对个别句子提建议，由你逐条采纳、修改或拒绝；上传的是 Word 就能保留原排版导出。

## 界面

| 岗位池 | 岗位详情与评分依据 |
|---|---|
| ![岗位池](docs/images/jobs.png) | ![岗位详情](docs/images/job-detail.png) |
| **沟通与监测** | **系统配置** |
| ![沟通与监测](docs/images/outreach.png) | ![系统配置](docs/images/settings.png) |

**微调简历**：绿色是 AI 建议的改动，每一条由你决定。

![微调简历](docs/images/resume.png)

支持浅色、深色和跟随系统。界面按桌面浏览器设计，没有手机版。

## 快速开始

**需要准备**：Windows 10/11 或 macOS、Python 3.10+、Node.js 22+、Google Chrome，以及一个 AI 服务的 API Key（Anthropic、DeepSeek、豆包，或其他 OpenAI 兼容接口）。

**macOS**

```bash
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow
./scripts/install.sh              # 检查环境、构建界面、安装依赖，可以重复运行
.venv/bin/careerflow start        # 在后台启动，并打开专用的 Chrome 窗口
```

**Windows**（PowerShell）

```powershell
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\install.ps1   # 会在桌面放一个启动图标
.\.venv\Scripts\careerflow.exe start
```

以后启动可以双击桌面图标（macOS 先运行一次 `scripts/macos/install_launcher.command`）。停止用 `careerflow stop`，关掉浏览器页面不会停止它。

**第一次使用**：工作台首页有一份五步清单，做完一步会自动打勾：

1. 上传简历。
2. 填写想找的岗位和城市。
3. 接上 AI 服务。
4. 打开专用浏览器。
5. 在专用浏览器里手动登录招聘平台。CareerFlow 不会代你登录，也不保存平台密码。

然后点“运行全流程”，或先用“单独采集”试一次。

更新、卸载、换电脑，或遇到报错，见[完整上手指南](docs/QUICKSTART.md)。

## 平台支持

| 平台 | 采集与评分 | 招呼语 | 定制简历 | 投递与回复 |
|---|:---:|:---:|:---:|---|
| BOSS 直聘 | ✓ | ✓ | ✓ | 你确认后低频发送，并监测 HR 回复 |
| 智联招聘 | ✓ | ✓ | ✓ | 在原平台手动投递，回来标记“已投” |
| 前程无忧 51job | ✓ | ✓ | ✓ | 同上 |
| 猎聘 | ✓ | ✓ | ✓ | 同上 |
| 实习僧 | ✓ | 不需要 | ✓ | 你确认后逐个投递，并读取投递进度 |

实习僧投出的是你存在实习僧上的简历，不是定制简历；HR 的消息只提醒，回复要用实习僧 App。智联招聘、51job 和猎聘是只读的，自动发送和监测请求会被后端拦截。遇到验证码、频率限制、登录墙或无法识别的页面时，采集会立即停下，不会尝试绕过。

## 什么时候会发消息

```mermaid
flowchart LR
    A[采集岗位] --> B{硬性条件}
    B -- 不符合 --> X[已过滤]
    B -- 符合 --> C[AI 评分]
    C -- 分数不够 --> X
    C -- 分数达标 --> D[写招呼语]
    D --> E{你确认}
    E -- 放弃 --> R[已拒绝]
    E -- BOSS 直聘 --> F[低频发送]
    E -- 实习僧 --> K[逐个投递简历]
    E -- 其他平台 --> G[你去原平台投递]
    K --> L[读取投递进度]
    F --> H[监测回复]
    H -- HR 提问 --> I[起草回复<br/>你点「确认发送」]
    H -- HR 要简历 --> J[提醒你<br/>微调简历后手动发送]
```

**默认设置下，没有你的确认，什么都不会发出去。** 有两个开关会改变这一点。它们默认关闭，打开后不再逐条确认：

- **自动回复 HR 问题**：AI 直接回复 HR。
- **自动跟进**：HR 超时没有回复时，自动发一条跟进消息，每个岗位最多一次。

## 你的数据去了哪里

- **留在本机**：岗位、沟通记录、简历文件和 API Key。工作台只监听 `127.0.0.1`，CareerFlow 没有自己的服务器，也不需要注册账号。
- **发给你选的 AI 服务**：评分和招呼语会发送简历正文和岗位信息；微调简历发送同样的内容，但去掉姓名和联系方式所在的行；回复建议会发送最近的 HR 对话和简历开头部分。
- **发给招聘平台**：你确认发送的招呼语和回复，以及你开启自动发送后产生的消息。

除微调简历外，简历里的姓名、电话和邮箱**不会自动去掉**，介意的话请先从上传的简历里删除。也可以接本机运行的 OpenAI 兼容模型，这样内容不会离开你的电脑。每一步发送的内容见[常见问题](docs/FAQ.md#我的简历和数据会发到哪里)。

<details>
<summary><b>安全设计</b></summary>

| 方面 | 做法 |
|---|---|
| 投递 | 只在设定的时间段内发送；随机间隔；招呼语和自动跟进合计每日上限；触发风控立即停止并冷却 |
| Web 服务 | 默认只绑定 `127.0.0.1`；所有 `/api/*` 校验回环 `Host` 和同源 `Origin` / `Referer`；写请求必须带 `X-CareerFlow-Token` |
| 密钥 | 存在独立的本地凭据文件（`.*.credentials.yaml`，已被 git 忽略）；切换 AI 服务或地址时不复用旧密钥；拦截非 http(s) 和元数据地址 |
| 浏览器 | 内置 CDP 代理只监听本机，控制端点校验 `Host` / `Origin` 和进程级令牌 |
| 文件 | 简历上传、读取和下载都做路径边界校验；上限 10MB；限制 DOCX 解压膨胀 |
| 日志 | 异常和日志自动脱敏，不输出密钥和本机路径 |

</details>

## 命令行

不用界面也能完成整个流程：

```bash
careerflow start       # 在后台启动工作台，并打开专用 Chrome
careerflow stop        # 停止工作台
careerflow backup      # 把岗位、设置和简历备份成一个文件
careerflow connect     # 检查 Chrome 连接
careerflow ai-status   # 检查 AI 服务（不显示密钥）
careerflow run         # 采集 → 评分 → 确认 → 招呼语 → 发送
careerflow monitor     # 监测 HR 回复
careerflow status      # 查看投递统计
```

`scrape`、`score`、`confirm`、`greet`、`send` 和 `resume` 可以单独运行其中一步，参数见[命令行手册](docs/CLI.md)。

## 开发

<details>
<summary><b>架构与目录</b></summary>

```mermaid
flowchart LR
    subgraph local [你的电脑]
        UI[React 工作台<br/>127.0.0.1:8686]
        subgraph backend [Python 后端]
            API[Bottle API<br/>CSRF / 同源校验]
            TASK[后台任务<br/>采集 · 评分 · 投递 · 监测]
            DB[(SQLite)]
        end
        CDP[Node CDP 代理<br/>仅本机]
        CHROME[专用 Chrome<br/>已登录招聘平台]
    end
    AI[你选的 AI 服务]
    SITES[招聘平台]

    UI -- HTTP + SSE --> API
    API --> TASK
    API <--> DB
    TASK <--> DB
    TASK --> AI
    TASK --> CDP --> CHROME --> SITES
```

```text
src/careerflow/
├── main.py            # 命令行入口
├── config.py, db.py   # 配置、SQLite 迁移与事务读写
├── ai/                # 预筛、评分、招呼语、定制简历、AI 凭据
├── browser/           # CDP 客户端与内置 Node Browser Runtime
├── collection/        # 五个平台的采集器与会话编排
├── executor/          # 低频发送、回复监测、自动跟进
└── web/               # Web API、安全中间件、SSE
    └── frontend/      # React 前端
```

- **后端**：Python、Bottle、SQLite、httpx、Anthropic SDK、Click、Rich
- **前端**：React 18、TypeScript、Vite、Tailwind CSS、TanStack Query、Zustand、Recharts
- **浏览器运行时**：Node.js 22 原生 HTTP 到 CDP 的代理

</details>

<details>
<summary><b>岗位状态流转</b></summary>

```mermaid
stateDiagram-v2
    [*] --> 待评分: 采集入库
    待评分 --> 已过滤: 预筛不通过 / 分数低于阈值
    待评分 --> 待确认: 分数达到阈值
    已过滤 --> 待确认: 高分但被压分，由你放行
    待确认 --> 已确认: 你确认投递
    待确认 --> 已拒绝: 放弃
    待确认 --> 已发送: 只读平台手动标记
    已确认 --> 已发送: 发送成功
    已确认 --> 发送失败: 发送失败
    发送失败 --> 已发送: 重试成功
    已发送 --> 已回复: HR 回复
    已发送 --> 已跟进: 超时自动跟进（需开启）
    已跟进 --> 已回复: HR 回复
    已回复 --> 待手动发简历: HR 要简历
    待手动发简历 --> 简历已发: 标记已发送
```

</details>

怎么搭环境、跑测试和提交改动，见[参与开发](CONTRIBUTING.md)。每次提交都会在 [CI](.github/workflows/ci.yml) 里检查：

- 在 Windows 上运行 Python 3.10 到 3.13 的全部测试，以及最新依赖版本下的测试；macOS 上再运行一遍；
- 在两个系统的真实 Chrome 里，对着本机的假招聘网站和假 AI 服务走完“采集、评分、确认、发送、回复、导出简历”；
- 在 Windows 和 macOS 上照安装说明装一遍，再启动和停止。

改前端时，在 `src/careerflow/web/frontend` 下运行 `npm run dev` 可以热更新，请求会转发到本地后端 `127.0.0.1:8686`。

## 文档

| 使用 | 深入 |
|---|---|
| [完整上手指南](docs/QUICKSTART.md) | [架构与接口约定](docs/CAREERFLOW_CONTRACT.md) |
| [配置说明](docs/CONFIGURATION.md) | [本地 Agent API](docs/AGENT_API.md) |
| [命令行手册](docs/CLI.md) | [评分依据接口](docs/score-trace-api.md) |
| [常见问题](docs/FAQ.md) | [招呼语审阅](docs/greeting-review.md) |
| [更新记录](CHANGELOG.md) · [报告安全问题](SECURITY.md) | [参与开发](CONTRIBUTING.md) |
| [macOS 启动器](docs/macos-launcher.md) · [Windows 启动器](docs/windows-launcher.md) | [外包识别](docs/outsourcing.md) |

## 许可与致谢

[MIT License](LICENSE)。部分实现改编自或受启发于 [BossHunter](https://github.com/powerycy/BossHunter)，详见 [NOTICE.md](NOTICE.md)。
