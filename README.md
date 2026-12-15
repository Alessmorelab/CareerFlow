# CareerFlow

在自己电脑上运行的求职工作台：从招聘平台采集岗位，按你的简历打分，写好招呼语等你确认后再慢慢投递，HR 回消息或要简历时提醒你。

数据、简历和 API Key 都只存在本机。工作台只监听 `127.0.0.1`，不需要注册任何服务。

> [!WARNING]
> 自动化访问招聘平台可能触发账号限制或风控。请只用于个人求职，保持低频，遵守各平台规则，并自行承担风险。本项目与任何招聘平台都没有隶属或合作关系。

![工作台](docs/images/workbench.png)

<sub>截图使用演示数据，公司名均为虚构。</sub>

---

## 它是怎么工作的

```mermaid
flowchart LR
    A[采集岗位<br/>BOSS / 智联 / 51job / 猎聘] --> B{硬性预筛}
    B -- 不通过 --> X[已过滤]
    B -- 通过 --> C[AI 评分<br/>按简历逐项打分并留存依据]
    C -- 低于阈值 --> X
    C -- 达到阈值 --> D[待确认]
    D --> E[生成招呼语<br/>原版 / 润色版]
    E --> F{你来确认}
    F -- 放弃 --> R[已拒绝]
    F -- BOSS 直聘 --> G[按时间窗口和频控<br/>一条条发送]
    F -- 其他平台 --> H[打开原帖手动投递<br/>回来标记已发送]
    G --> M[监测回复]
    M -- HR 回消息 --> N[建议回复<br/>你确认后发送]
    M -- HR 要简历 --> P[生成定制简历<br/>你下载后发给 HR]
    M -- 久未回复 --> Q[自动跟进一次]
```

硬性预筛按薪资区间、实习/管培、匿名公司、标题和 JD 排除词、屏蔽公司过滤，不花 AI 调用。每一步都可以在工作台单独运行。**没有你的确认，什么都不会发出去。**

### 岗位状态

```mermaid
stateDiagram-v2
    [*] --> 待评分: 采集入库
    待评分 --> 已过滤: 预筛不通过 / 分数低于阈值
    待评分 --> 待确认: 分数达到阈值
    待确认 --> 已确认: 你确认投递
    待确认 --> 已拒绝: 放弃
    待确认 --> 已发送: 只读平台手动标记
    已确认 --> 已发送: 发送成功
    已确认 --> 发送失败: 发送失败
    发送失败 --> 已发送: 重试成功
    已发送 --> 已回复: HR 回复
    已发送 --> 已跟进: 超时自动跟进
    已回复 --> 待手动发简历: HR 要简历
    待手动发简历 --> 简历已发: 标记已发送
```

## 界面

| 岗位池 | 岗位详情与评分依据 |
|---|---|
| ![岗位池](docs/images/jobs.png) | ![岗位详情](docs/images/job-detail.png) |
| **沟通与监测** | **系统配置** |
| ![沟通与监测](docs/images/outreach.png) | ![系统配置](docs/images/settings.png) |

- **工作台**：启动全流程、单独采集或单独监测；看任务进度和实时日志；处理待确认岗位、待审招呼语和 HR 的简历请求。
- **岗位池**：按平台、状态、薪资、评分、HR 活跃度、外包风险等筛选和排序；批量移入回收站、屏蔽公司、导出 XLSX / CSV。
- **岗位详情**：完整 JD、各维度得分和扣分原因、招呼语编辑、定制简历预览、导出 JD Markdown 方便准备面试。
- **沟通与监测**：按"待处理 / 简历请求 / 自动跟进 / 已回复"分类，HR、我、AI、系统四种消息分开显示。
- **系统配置**：简历上传与预览、各平台关键词和城市、AI 服务与模型、评分阈值、发送频率和时间窗口、屏蔽公司名单。

支持浅色、深色和跟随系统三种主题。

<details>
<summary>深色模式</summary>

![深色模式](docs/images/workbench-dark.png)

</details>

## 平台支持

| 平台 | 采集、评分、写招呼语 | 投递与回复 |
|---|---|---|
| BOSS 直聘 | ✓ | 确认后低频自动发送，监测回复、自动跟进、定制简历 |
| 智联招聘 | ✓（只读） | 在原平台手动投递，回到岗位池标记"已发送" |
| 前程无忧 51job | ✓（只读） | 同上 |
| 猎聘 | ✓（只读） | 同上 |

只读平台在路由层和执行层都会拦截自动发送与监测请求。各平台按顺序串行采集，遇到验证码、频率限制、登录墙或看不懂的页面会立即停下并进入冷却，不会尝试绕过。

## 快速开始

需要 Python 3.10+、Node.js 22+、Google Chrome，以及一个 AI 服务的 API Key（Anthropic、DeepSeek、豆包或其他 OpenAI 兼容接口）。

```bash
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow

# 1. 构建前端（dist 不进仓库，安装 Python 包前必须先构建）
npm --prefix src/careerflow/web/frontend ci
npm --prefix src/careerflow/web/frontend run build

# 2. 安装
python3 -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -e .

# 3. 检查浏览器连接，然后打开工作台
careerflow connect
careerflow web                     # http://127.0.0.1:8686
```

第一次打开工作台后，在"系统配置"里上传简历、填关键词和城市、接上 AI 模型，再点"检查运行环境"。

招聘平台需要在**开启了远程调试的专用 Chrome 窗口**里手动登录（Chrome 136+ 必须搭配独立的 `--user-data-dir`）。也可以直接用一键启动器，它会帮你打开这个窗口和工作台：

- **macOS**：`./scripts/macos/start_careerflow.sh`，或运行 `scripts/macos/install_launcher.command` 在桌面生成启动入口
- **Windows**：`.\scripts\windows\start_careerflow.ps1`，或运行 `scripts\windows\install_desktop_shortcut.ps1` 生成桌面快捷方式

Windows 安装、Chrome 调试参数、时间窗口规则和常见报错，见 [完整上手指南](docs/QUICKSTART.md)。

## 安全设计

| 方面 | 做法 |
|---|---|
| 投递 | 必须人工确认；只在配置的时间窗口内发送；随机间隔加每日上限；触发风控立即停止并冷却 |
| Web 服务 | 默认只绑定 `127.0.0.1`；所有 `/api/*` 校验回环 `Host` 和同源 `Origin` / `Referer`；写请求必须带 `X-CareerFlow-Token` |
| 密钥 | 存在独立的本地凭据文件（`.*.credentials.yaml`，已被 git 忽略）；切换 AI 服务或地址时不会复用旧密钥；拦截非 http(s) 和元数据地址 |
| 浏览器 | 内置 CDP 代理只监听本机，控制端点校验 `Host` / `Origin` 和进程级令牌 |
| 文件 | 简历上传、读取、下载全程做路径边界校验；10MB 上限；限制 DOCX 解压膨胀 |
| 日志 | 异常和日志自动脱敏，不输出密钥和本机路径 |

## 架构

```mermaid
flowchart LR
    subgraph local [你的电脑]
        UI[React 工作台<br/>127.0.0.1:8686]
        subgraph backend [Python 后端]
            API[Bottle API<br/>CSRF / 同源校验]
            TASK[后台任务<br/>采集 · 评分 · 投递 · 监测]
            DB[(SQLite<br/>WAL)]
        end
        CDP[Node CDP 代理<br/>仅本机]
        CHROME[专用 Chrome<br/>已登录招聘平台]
    end
    AI[AI 服务<br/>Anthropic / DeepSeek / 豆包 / 兼容接口]
    SITES[招聘平台]

    UI -- HTTP + SSE 实时日志 --> API
    API --> TASK
    API <--> DB
    TASK <--> DB
    TASK -- 评分 / 招呼语 / 简历 --> AI
    TASK --> CDP --> CHROME --> SITES
```

```text
src/careerflow/
├── main.py            # 命令行入口（careerflow）
├── config.py, db.py   # 配置、SQLite 迁移与事务读写
├── ai/                # 预筛、结构化评分、招呼语、定制简历、AI 凭据
├── browser/           # CDP 客户端与内置 Node Browser Runtime
├── collection/        # 四个平台的采集器与采集会话编排
├── executor/          # 低频发送、回复监测、自动跟进
└── web/               # Web API、安全中间件、SSE
    └── frontend/      # React + TypeScript 前端
```

- **后端**：Python、Bottle、SQLite、httpx、Anthropic SDK、Click、Rich
- **前端**：React 18、TypeScript、Vite、Tailwind CSS、TanStack Query、Zustand、Recharts、Lucide
- **浏览器运行时**：Node.js 22 原生 HTTP 到 CDP 的代理（`src/careerflow/browser/runtime/cdp-proxy.mjs`）

## 命令行

工作台能做的事都可以用命令行完成，运行 `careerflow --help` 查看全部参数。

| 命令 | 作用 |
|---|---|
| `careerflow web` | 启动本地工作台 |
| `careerflow connect` | 检查 Browser Runtime 与 Chrome 的连接 |
| `careerflow ai-status` | 检查 AI 服务配置与连通性（不显示密钥） |
| `careerflow run` | 跑完整流程：采集 → 评分 → 人工确认 → 招呼语 → 发送 |
| `careerflow scrape` / `score` / `confirm` / `greet` / `send` | 单独执行其中一步 |
| `careerflow monitor` | 监测 HR 回复，辅助回复或准备定制简历 |
| `careerflow resume` | 为指定岗位生成定制简历 PDF |
| `careerflow status` | 查看投递状态与转化统计 |

详见 [命令行手册](docs/CLI.md)。

## 本地开发

CI（`.github/workflows/ci.yml`）跑的就是下面这些命令：

```bash
# 前端：类型检查、单元测试、生产构建
cd src/careerflow/web/frontend
npm ci && npx tsc --noEmit && npm test && npm run build
cd -

# 后端：代码检查、冒烟、全量测试
ruff check src tests
careerflow --help
pytest

# 浏览器代理的安全边界测试
node --test tests/browser/*.test.mjs
```

前端热更新：在 `src/careerflow/web/frontend` 下运行 `npm run dev`，Vite 会把请求转发到本地后端 `127.0.0.1:8686`。

## 文档

- [完整上手指南](docs/QUICKSTART.md)
- [配置说明](docs/CONFIGURATION.md)
- [命令行手册](docs/CLI.md)
- [常见问题](docs/FAQ.md)
- [评分依据接口](docs/score-trace-api.md)
- [招呼语审阅](docs/greeting-review.md)
- [外包识别](docs/outsourcing.md)
- [本地 Agent API](docs/AGENT_API.md)
- [Windows 启动器](docs/windows-launcher.md) · [macOS 启动器](docs/macos-launcher.md)
- [架构与接口约定](docs/CAREERFLOW_CONTRACT.md)

## 许可

[MIT License](LICENSE)。致谢与免责声明见 [NOTICE.md](NOTICE.md)。
