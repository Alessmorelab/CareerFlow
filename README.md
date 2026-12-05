# CareerFlow v0.1.0

**本地优先（Local-First）的个人 AI 求职工作台** — 聚合多平台岗位采集、结构化 AI 评分溯源、人工确认低频投递、HR 回复监测与定制简历辅助。

> [!WARNING]
> 本项目仅限个人非商用学习、研究与求职效率提升。自动化访问招聘平台存在账号限制或风控风险，请遵守各平台规则、保持保守频控，并自行承担使用风险。本项目与任何招聘平台及其关联公司均无隶属或合作关系。

---

## 核心特性

- **四平台协同，严格读写隔离**：BOSS 直聘支持完整采集、AI 评分、人工确认低频投递、HR 回复监测与定制简历；智联招聘、前程无忧（51job）、猎聘严格限定为只读采集、AI 评分、招呼语生成与手动标记「已发送」（`manual-sent`），系统在路由层与执行层双重拦截只读平台的自动发送与监测请求。
- **全新 4 页面工作台（React + TanStack Query + Zustand）**：
  - **工作台（`/workbench`）**：环境预检、全流程/单独采集/单独监测任务控制、6 阶段结构化进度条、SSE 实时日志流（`/api/workbench/stream`，断线自动降级轮询）、转化漏斗与今日/累计统计、待确认投递队列与招呼语原版/优化版审阅。
  - **岗位池（`/jobs`）**：多平台筛选、归一化数值薪资区间（K）与 HR 活跃天数筛选/排序、外包风险识别与徽章、岗位详情抽屉（完整 JD、评分 Trace、招呼语编辑、定制简历预览与本地 JD Markdown 导出）、批量回收站保护与一键屏蔽公司。
  - **沟通与监测（`/outreach`）**：真实服务端分页（`category` / `limit` / `offset`）、4 类发送者气泡（`hr` / `me` / `ai` / `system`）清晰区分、AI 建议回复审阅与人工确认发送、定制简历下载与失败重试。
  - **系统配置（`/settings`）**：5 分组标签页（档案与简历、多平台采集、AI 服务与模型拉取、评分与频控安全、沟通监测与跟进）、简历上传/原 PDF 与 Markdown 双预览、标准屏蔽公司黑名单管理（`/api/config/blocked-companies`）及脱敏 YAML 导出。
- **结构化 AI 评分与可解释溯源**：支持硬性预筛（薪资区间、实习/管培、匿名公司、标题与 JD 排除词）+ 分维度加权 AI 评分 + 可选边界复核，完整落库评分依据（Score Trace）；支持并发评分暂停与断点恢复。
- **本地优先安全边界**：
  - Web 服务默认绑定 `127.0.0.1`，全部 `/api/*` 启用回环 `Host` 白名单、`Origin`/`Referer` 同源校验，以及写请求强制 `X-CareerFlow-Token` CSRF 校验；
  - 独立本地凭据存储（`.*.credentials.yaml`），草稿切换 AI `service` 或 `base_url` 时严禁复用已保存密钥并拦截非 `http/https` 与元数据地址（SSRF 防护）；
  - 内置 Node CDP Browser Runtime 仅监听 `127.0.0.1`，控制端点校验 `Host`/`Origin` 与进程共享 `X-CareerFlow-Runtime-Token`，健康接口脱敏；
  - 简历上传/读取/下载/删除与静态资源全链路 `resolve()` 路径边界校验、10MB 体积上限、DOCX 膨胀限制与 `X-Content-Type-Options: nosniff`；
  - 全局异常与日志自动脱敏，防止密钥与本机路径泄露。

---

## 平台能力矩阵

| 平台 | 采集 / AI 评分 / 招呼语生成 | 投递 / 回复监测 / 定制简历 |
|---|---|---|
| **BOSS 直聘** (`boss`) | 支持 | 人工确认后低频投递、回复监测、自动跟进与定制简历 |
| **智联招聘** (`zhilian`) | 支持（只读） | 原平台手动投递，支持回填「已发送」状态（严禁自动发送/监测） |
| **前程无忧 51job** (`51job`) | 支持（只读） | 原平台手动投递，支持回填「已发送」状态（严禁自动发送/监测） |
| **猎聘** (`liepin`) | 支持（只读） | 原平台手动投递，支持回填「已发送」状态（严禁自动发送/监测） |

> 各平台串行采集；遇到验证码、频率限制、登录墙或页面结构异常时自动停止并触发安全冷却锁，不绕过任何平台风控。

---

## 环境要求

- **Python** `3.10+`（CI 验证 3.11 / 3.12）
- **Node.js** `22+`（内置 CDP Browser Runtime 依赖原生 `WebSocket` API；前端构建兼容 Node 20+）
- **Google Chrome**（开启本地远程调试端口）
- **AI API Key**（支持 Anthropic / DeepSeek / 豆包 / 其他 OpenAI 兼容接口）

---

## 快速开始

### 1. 构建前端静态资源

前端产物 `dist/` 不纳入版本控制，安装 Python 包前需先构建：

```bash
cd src/careerflow/web/frontend
npm ci
npm run build
cd ../../../..
```

### 2. 创建虚拟环境并安装 Python 包

```bash
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e .
```

### 3. 初始化配置并启动

复制示例配置（或直接启动 Web 面板在 `/settings` 页面完成配置与简历上传）：

```bash
cp config.example.yaml config.yaml
```

检测 Chrome 连接并启动本地 Web 工作台：

```bash
# 1) 检测本地 Browser Runtime 与 Chrome 远程调试连接
careerflow connect

# 2) 启动本地 Web 工作台（默认监听 http://127.0.0.1:8686）
careerflow web
```

也可使用平台一键启动脚本：

- **macOS**：`./scripts/macos/start_careerflow.sh`（安装桌面启动器：`scripts/macos/install_launcher.command`）
- **Windows**：`.\scripts\windows\start_careerflow.ps1`（创建桌面快捷方式：`scripts\windows\install_desktop_shortcut.ps1`）

---

## CLI 命令一览

运行 `careerflow --help` 查看完整帮助，常用子命令如下：

| 命令 | 说明 |
|---|---|
| `careerflow web` | 启动本地 Web 工作台（默认 `http://127.0.0.1:8686`） |
| `careerflow connect` | 检测 CareerFlow Browser Runtime 与 Chrome 连接状态 |
| `careerflow ai-status` | 安全检测 AI 服务配置与连通性（不输出明文密钥） |
| `careerflow run` | 一键运行完整流程：采集 → 评分 → 人工确认 → 招呼语 → 发送 |
| `careerflow scrape` | 单独采集岗位信息 |
| `careerflow score` | 对待评分岗位进行 AI 评分 |
| `careerflow confirm` | 终端展示高匹配岗位清单并人工确认 |
| `careerflow greet` | 为已确认岗位生成个性化招呼语 |
| `careerflow send` | 按窗口与频控低频发送已确认招呼语 |
| `careerflow monitor` | 监测 HR 回复、辅助生成回复或准备定制简历 |
| `careerflow resume` | 为指定岗位生成定制简历 PDF |
| `careerflow status` | 查看投递状态与转化统计 |

---

## 技术栈与项目结构

- **后端**：Python + Bottle（模块化拆分路由与安全中间件）+ SQLite（WAL / `busy_timeout` / 事务保护）+ httpx / Anthropic SDK + Click + Rich
- **前端**：React 18 + TypeScript + Vite + Tailwind CSS + TanStack Query + Zustand + Recharts + Lucide + Vitest
- **浏览器运行时**：Node.js 22+ 原生 HTTP-to-CDP 代理（`src/careerflow/browser/runtime/cdp-proxy.mjs`）

```text
src/careerflow/
├── main.py                  # CLI 入口（careerflow）
├── config.py / db.py        # 配置单真源、SQLite 迁移与事务读写
├── ai/                      # 预筛、结构化评分、招呼语生成、定制简历与模型校验
├── browser/                 # CDP 客户端与内置 Node Browser Runtime
├── collection/              # 四平台采集器（boss / zhilian / 51job / liepin）与会话编排
├── executor/                # 低频发送、HR 回复监测与自动跟进
└── web/                     # 模块化 Web API、CSRF/安全中间件、SSE 流与 React 前端
    └── frontend/            # CareerFlow 4 页面前端源码（Workbench / Jobs / Outreach / Settings）
```

---

## 本地开发与 CI 验证

本项目在 `.github/workflows/ci.yml` 中配置了全量强制门禁，本地可使用完全一致的命令验证：

```bash
# 1. 前端类型检查、单元测试与生产构建
cd src/careerflow/web/frontend
npm ci
npx tsc --noEmit
npm test
npm run build
test -f dist/index.html
cd ../../../..

# 2. Python 代码检查、CLI 冒烟与全量测试
ruff check src tests
careerflow --help
careerflow --version
python -c "import careerflow; print(careerflow.__version__)"
pytest

# 3. Node CDP Proxy 安全边界测试
node --test tests/browser/*.test.mjs
```

前端热更新开发模式（通过 Vite 代理转发至本地后端 `127.0.0.1:8686`）：

```bash
cd src/careerflow/web/frontend
npm run dev
```

---

## 文档索引

- [快速上手指南（docs/QUICKSTART.md）](docs/QUICKSTART.md)
- [配置说明（docs/CONFIGURATION.md）](docs/CONFIGURATION.md)
- [命令行手册（docs/CLI.md）](docs/CLI.md)
- [架构与接口冻结契约（docs/CAREERFLOW_CONTRACT.md）](docs/CAREERFLOW_CONTRACT.md)
- [Local Agent API 说明（docs/AGENT_API.md）](docs/AGENT_API.md)
- [常见问题（docs/FAQ.md）](docs/FAQ.md)

---

## 许可协议与归属声明

本项目基于 **BossHunter** 进行合规改造，为个人非商用衍生项目，继续严格遵循根目录 [LICENSE](LICENSE) 中的 **PolyForm Noncommercial License 1.0.0** 许可协议。完整的上游归属、非商用约束与免责声明请查阅 [NOTICE.md](NOTICE.md)。
