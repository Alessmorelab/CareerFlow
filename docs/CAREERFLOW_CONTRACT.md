# CareerFlow 架构与接口契约（Frozen Contract v1.0）

> 本文档为 **CareerFlow**（基于 `BossHunter` 合规改造的个人非商用衍生项目）Phase 0 冻结版唯一对齐真源。
> 后续并行开发的「后端工程师」「前端」「测试工程师」三支团队均以本文档为目录边界、接口契约、安全修复与验收门禁依据。
> 任何跨团队契约变更必须经协调者确认并同步更新本文档。

---

## 1. 合规与不可变前提

1. **许可协议**：根目录 `LICENSE`（PolyForm Noncommercial License 1.0.0）全文严禁修改；根目录 `NOTICE.md` 必须保留上游归属与非商用声明。
2. **品牌与命名空间**：
   - 项目名：`CareerFlow`
   - Python 包名与 CLI：`careerflow`（`src/careerflow/`，入口 `careerflow = "careerflow.main:cli"`）
   - 前端包名：`careerflow-dashboard`（`src/careerflow/web/frontend/`）
   - 环境变量前缀：`CAREERFLOW_*`（运行时允许向下兼容读取旧 `BOSSHUNTER_*`，但文档与新代码仅使用 `CAREERFLOW_*`）
   - 默认数据库路径：`./data/careerflow.db`；浏览器锁前缀：`careerflow-browser-`；导出文件前缀：`careerflow-jobs.*`
3. **五大平台能力边界**：
   - `boss`（BOSS 直聘）：采集、AI 评分、人工确认、招呼语、低频投递、回复监测、定制简历。
   - `zhilian`（智联招聘）、`51job`（前程无忧）、`liepin`（猎聘）：仅只读采集、AI 评分、招呼语生成与手动标记「已发送」（`manual-sent`）；严禁自动发送、自动回复或自动监测。
   - `shixiseng`（实习僧）：采集、AI 评分、人工确认后逐个投递存在实习僧上的简历、只读检查投递进度与未读消息数，以及手动标记「已发送」；不生成招呼语，不发送定制简历，严禁未经确认投递或自动回复。

---

## 2. 文件所有权矩阵（零冲突边界）

为保证三支团队并行开发无 Git 合并冲突，严格执行以下目录所有权：

| 团队角色 | 独占可写路径 | 只读参考路径 | 禁止直接修改 |
|---|---|---|---|
| **后端工程师** | `src/careerflow/`（**不含** `src/careerflow/web/frontend/`）、`scripts/`、`config.example.yaml`、`pyproject.toml` | `docs/CAREERFLOW_CONTRACT.md`、`tests/` | `src/careerflow/web/frontend/`、`.github/workflows/ci.yml`、`LICENSE`、`NOTICE.md` |
| **前端** | `src/careerflow/web/frontend/`（**不含** `src/careerflow/web/frontend/src/**/*.test.*` 与 `e2e/`） | `docs/CAREERFLOW_CONTRACT.md`、`src/careerflow/web/server.py` | `src/careerflow/`（除 frontend 外）、`tests/`、`.github/workflows/ci.yml`、`LICENSE`、`NOTICE.md` |
| **测试工程师** | `tests/`、`.github/workflows/ci.yml`、`src/careerflow/web/frontend/src/**/*.test.*`、`e2e/` | `docs/CAREERFLOW_CONTRACT.md`、`src/careerflow/` | 业务源码文件（发现 Bug 提交缺陷或退回责任团队修复）、`LICENSE`、`NOTICE.md` |

### 协作防冲突规则
- **前端测试文件归属**：前端若新增页面或重构组件导致既有 `*.test.tsx` 需同步更新，应在任务汇报中列出变更清单交由测试工程师补齐/更新，或在明确无测试团队并发修改同一文件时协调合入。
- **配置 Schema 联动**：后端修改 `config.example.yaml` 或 `src/careerflow/config.py` 默认值时，需同步维护 `src/careerflow/web/config_schema.json`（若存在），确保前后端共享同一真源。
- **契约冻结原则**：新增字段只能**向后兼容扩展**（不随意删除既有仍在使用的响应字段），字段名与枚举值严格按第 3 节定义。

---

## 3. 前后端冻结接口契约

所有 API 统一挂载于 `/api/*`，响应 `Content-Type: application/json; charset=utf-8`（SSE 与文件下载除外）。错误响应统一结构：`{ "error": "<可读中文说明>", "code": "<可选机器可读错误码>" }`。

### 3.1 本地鉴权与安全约定（全站生效）

1. **Token 签发与注入**：
   - Web 服务进程启动时生成 32 字节 CSPRNG Hex Token（`secrets.token_hex(32)`），若环境变量 `CAREERFLOW_CSRF_TOKEN` 非空则使用该值（仅限测试注入）。
   - `GET /` 及所有 SPA HTML fallback 返回 `index.html` 时，服务端在 `<head>` 内动态注入：
     ```html
     <meta name="careerflow-csrf-token" content="<token>" />
     ```
   - 可选同步下发同源 Cookie：`careerflow_csrf=<token>; Path=/; SameSite=Strict`（非 `HttpOnly`，供前端兜底读取，但鉴权以请求头为准）。
2. **Host / Origin 校验（防 DNS Rebinding 与跨站访问）**：
   - 所有 `/api/*` 请求必须校验 `Host` 头（去端口后）属于 `{"127.0.0.1", "localhost", "[::1]"}`，否则返回 `403 { "error": "非法 Host 请求", "code": "invalid_host" }`。
   - 若请求携带 `Origin`（或写请求携带 `Referer`），其 origin 必须与当前服务同源（或命中环境变量 `CAREERFLOW_DEV_ORIGINS` 显式允许的本地开发地址，如 `http://localhost:5173,http://127.0.0.1:5173`），否则返回 `403 { "error": "跨站请求已拒绝", "code": "invalid_origin" }`。
   - 严禁设置 `Access-Control-Allow-Origin: *`。
3. **写请求 CSRF Token 校验**：
   - 所有 `POST`、`PUT`、`PATCH`、`DELETE` 请求到 `/api/*` 必须携带请求头 `X-CareerFlow-Token: <token>`。
   - 服务端使用 `hmac.compare_digest` 恒定时间比对；缺失或错误时返回：
     - HTTP `403`
     - Body：`{ "error": "缺少或无效的安全令牌，请刷新页面后重试", "code": "csrf_failed" }`
4. **测试环境 Token 获取/注入规范**：
   - **集成/E2E 测试**：先请求 `GET /` 从 HTML 中提取 `<meta name="careerflow-csrf-token" content="...">`，将其放入后续所有写请求的 `X-CareerFlow-Token` 头。
   - **Python 单元测试**：在启动或构造 WSGI 测试客户端前设置环境变量 `CAREERFLOW_CSRF_TOKEN="test-csrf-token"`，或直接调用后端导出函数 `careerflow.web.server.get_csrf_token()` 获取当前进程令牌。
   - **兼容开关边界**：如需兼容旧版单测夹具，可提供 `CAREERFLOW_DISABLE_CSRF=1`（默认关闭，仅测试显式开启）；**安全回归测试套件严禁开启此开关**。

---

### 3.2 健康检查 `GET /api/health`

返回服务健康态、当前活跃任务摘要与平台安全锁状态（保留 `status: "ok"` 兼容既有探活脚本）：

```json
{
  "ok": true,
  "status": "ok",
  "app": "CareerFlow",
  "version": "0.1.0",
  "active_task": {
    "id": "550e8400-e29b-41d4-a716-446655440000",
    "mode": "collect",
    "status": "running",
    "stage": "collecting"
  },
  "safety_lock": {
    "locked": false,
    "reason": null,
    "locked_until": null
  }
}
```

- 无活跃任务时：`active_task: null`。
- 安全锁生效时：`safety_lock.locked = true`，`reason` 为具体触发原因（如验证码/频控），`locked_until` 为 ISO-8601 时间字符串。

---

### 3.3 屏蔽公司标准接口（替代前端误调 `/api/agent/*`）

前端增删查屏蔽公司全部迁移至以下标准端点，不再调用 `/api/agent/config/preview` 或 `/api/agent/config/apply`：

1. **查询屏蔽列表：`GET /api/config/blocked-companies`**
   - 响应 `200`：
     ```json
     { "companies": ["某外包公司", "示例科技"] }
     ```
2. **添加屏蔽公司：`POST /api/config/blocked-companies`**
   - 请求头：`X-CareerFlow-Token`
   - 请求体：`{ "company": "某外包公司" }`
   - 行为：trim 去空、按顺序去重后写入 `config.yaml` 的 `profile.blocked_companies`；若 `company` 为空或非字符串返回 `400 { "error": "公司名称不能为空", "code": "invalid_company" }`。
   - 响应 `200`：
     ```json
     { "ok": true, "companies": ["某外包公司", "示例科技"] }
     ```
3. **移除屏蔽公司：`DELETE /api/config/blocked-companies`**
   - 请求头：`X-CareerFlow-Token`
   - 请求体：`{ "company": "某外包公司" }`（服务端同时兼容查询参数 `?company=...` 以便不支持 DELETE body 的客户端调用）
   - 行为：移除匹配项并持久化（幂等：不存在时不报 500，返回最新列表）；参数缺失返回 `400`。
   - 响应 `200`：
     ```json
     { "ok": true, "companies": ["示例科技"] }
     ```

---

### 3.4 工作台任务结构化阶段字段 & SSE 实时流

#### 1) `GET /api/workbench` 中的 `active_task` 扩展契约

`active_task`（以及任务列表条目）在保留现有字段（`id`, `mode`, `label`, `status`, `logs`, `error`, `created_at`, `updated_at`, `deadline_at`, `stop_reason`, `stop_requested`, `metrics`）的基础上，**强制提供以下结构化字段**：

```json
{
  "id": "uuid",
  "mode": "full",
  "label": "运行全流程",
  "status": "running",
  "stage": "scoring",
  "progress": {
    "current": 12,
    "total": 40,
    "label": "正在进行 AI 评分 (12/40)"
  },
  "logs": ["..."],
  "error": null,
  "created_at": "2026-12-05T09:00:00",
  "updated_at": "2026-12-05T09:05:12",
  "deadline_at": "2026-12-06T00:00:00",
  "stop_reason": null,
  "stop_requested": false,
  "metrics": {}
}
```

- `stage` 枚举冻结为以下 7 个值之一：
  `"preflight" | "collecting" | "scoring" | "greeting" | "delivering" | "monitoring" | "idle"`
- `progress` 固定包含：
  - `current`: `number`（已完成数，不确定时为 `0`）
  - `total`: `number`（总数，未知时为 `0`）
  - `label`: `string`（当前阶段人类可读短文案）
- 前端**禁止**再使用正则解析中文日志来推断进度与阶段。

#### 2) 可选 SSE 实时流 `GET /api/workbench/stream`

- 响应头：`Content-Type: text/event-stream; charset=utf-8`、`Cache-Control: no-cache`、`Connection: keep-alive`、`X-Accel-Buffering: no`。
- 推送事件格式：
  - `event: task_state` — `data: <active_task JSON 或 {"active_task": null, "stage": "idle"}>`
  - `event: task_log` — `data: {"task_id": "...", "line": "...", "timestamp": "ISO-8601"}`
  - `event: heartbeat` — 每 15 秒推送 `data: {"ts": "ISO-8601"}` 保持连接活跃
- 鉴权：同样受 3.1 的 `Host` / `Origin` 同源校验约束。
- 降级约定：前端优先订阅 `EventSource('/api/workbench/stream')`，断线或服务端不支持时自动降级回 TanStack Query 轮询 `GET /api/workbench`。

---

### 3.5 历史与监测分页规范 `GET /api/history`

- **查询参数**：
  - `category`: `"pending_reply" | "resume_request" | "follow_up" | "replied" | "all"`（默认 `"all"`；非法值返回 `400`）
  - `limit`: 整数，默认 `50`，范围 `1..200`（超界自动 clamp 或返回 `400`，建议 clamp 并回显真实 `limit`）
  - `offset`: 整数，默认 `0`，必须 `>= 0`
  - 兼容可选参数：`job_id`、`platform`、`action`
- **响应格式（冻结）**：
  ```json
  {
    "items": [
      {
        "id": 101,
        "job_id": "boss_abc123",
        "platform": "boss",
        "job_title": "高级后端工程师",
        "company": "示例科技",
        "hr_name": "张女士",
        "action": "reply_pending",
        "category": "pending_reply",
        "sender": "hr",
        "detail": "请问目前方便发一份简历吗？",
        "messages": [
          {
            "sender": "me",
            "text": "您好，我对贵司后端岗位很感兴趣...",
            "timestamp": "2026-12-05T09:10:00"
          },
          {
            "sender": "hr",
            "text": "请问目前方便发一份简历吗？",
            "timestamp": "2026-12-05T09:22:00"
          }
        ],
        "created_at": "2026-12-05T09:22:00"
      }
    ],
    "total": 87,
    "limit": 50,
    "offset": 0
  }
  ```
- **消息发送者规范**：
  - 顶层记录与 `messages[]` 中每条消息必须显式携带 `sender` 字段，枚举严格为：
    `"hr" | "me" | "ai" | "system"`
  - 历史存量记录由后端在查询映射或迁移时兜底归一化，前端不自行通过字符串前缀猜测归属。

---

### 3.6 配置单一真源与模型拉取安全约定

#### 1) 冻结默认值（四处一致：`src/careerflow/config.py` `DEFAULTS`、`config.example.yaml`、配置 Schema、前端表单默认值）

| 配置项 | 冻结默认值 | 说明 |
|---|---|---|
| `scoring.threshold` | `70` | 统一修正旧 `config.py` 中 `71` 的漂移 |
| `throttle.send_windows` | `["09:00-17:00"]` | 统一修正旧 `config.py` 中 `09:00-16:00` 的漂移 |
| `follow_up.interval_hours` | `48` | 统一修正旧 `config.example.yaml` 中 `30` 的漂移 |

#### 2) `POST /api/config/models` 凭据隔离安全规则

- 请求体：`{ "ai": { "service": "...", "provider": "...", "base_url": "...", "api_key": "...", "auth_token": "..." } }`
- **严格校验规则**：
  1. 校验 `base_url`（若非空）协议必须为 `http` 或 `https`，拒绝 `file://`、`gopher://` 及云元数据地址（如 `169.254.169.254`、`metadata.google.internal`）。
  2. 规范化比较草稿与已保存配置的目标地址：对 `(service, normalized_base_url)`（去除首尾空白与末尾 `/`、小写 scheme/host）进行比对。
  3. **仅当草稿 `service` 与规范化 `base_url` 与已保存配置完全一致时**，若请求未携带新的 `api_key`/`auth_token`，后端才允许复用本地隐藏凭据文件中已保存的密钥。
  4. **一旦草稿变更了 `base_url` 或切换了 `service`**，后端**严禁**回填已保存密钥；若请求未显式提供 `api_key`（或对应 `auth_token`），直接返回：
     - HTTP `400`
     - Body：`{ "error": "修改服务地址或服务商后，请重新输入对应的 API Key", "code": "api_key_required_for_custom_base_url" }`

---

### 3.7 岗位筛选、薪资与 HR 活跃度归一化

1. **数据库新增归一化列**（`jobs` 表自动迁移 + 存量一次性回填）：
   - `salary_min_k REAL`：月薪下限（单位 K，即千元/月）
   - `salary_max_k REAL`：月薪上限（单位 K）
   - `hr_active_days INTEGER`：HR 活跃距今天数（如 `刚刚活跃`/`在线`/`今日活跃` → `0`，`3日内活跃` → `3`，`本周活跃` → `7`，`本月活跃` → `30`，`近半年活跃` → `180`，无法解析 → `NULL`）
   - 配套索引：`idx_jobs_salary_min_k`、`idx_jobs_salary_max_k`、`idx_jobs_hr_active_days`。
2. **薪资单位统一换算规则**：
   - `15-25K` / `15k-25k·14薪` → `salary_min_k = 15.0`, `salary_max_k = 25.0`
   - `1.5-2.5万/月` → `15.0`, `25.0`
   - `18-30万/年` → 除以 12 → `15.0`, `25.0`
   - `8000-12000元/月` / `8-12千` → `8.0`, `12.0`
   - `200-300元/天`（实习日薪）→ 按 21.75 工作日换算为 `4.35`, `6.525`（保留原始 `salary` 字符串供展示，并在实习过滤逻辑中兼容）
   - `面议` / 空值 / 无法解析 → `NULL`
3. **查询与排序契约（`GET /api/jobs` & `GET /api/jobs/search`）**：
   - 支持参数：`salary_min_k`、`salary_max_k`、`hr_active_max_days`、`platform`、`status`、`keyword`、`sort_by`（`score | salary_min_k | salary_max_k | hr_active_days | created_at | updated_at`）、`sort_order`（`asc | desc`）、`limit`、`offset`。
   - 薪资排序与区间筛选一律使用数值列，彻底消除 `"9K" > "15K"` 的字典序错误；`NULL` 值在升序/降序中统一置尾（`NULLS LAST` 语义）。

---

### 3.8 保留兼容的核心 REST 路由总表

以下现有路由均保持路径与核心语义兼容（写路由统一接入 3.1 安全中间件）：

- **统计与漏斗**：`GET /api/funnel`、`GET /api/stats`、`GET /api/activity`、`GET /api/top-companies`
- **工作台与预检**：`GET /api/workbench`、`GET|POST /api/workbench/preflight`、`POST /api/workbench/task`、`POST /api/workbench/task/<task_id>/stop`、`POST /api/workbench/deliver`、`POST /api/workbench/reject`、`POST /api/workbench/greetings`、`GET /api/diagnostics/ai`
  - `GET /api/workbench` 的 `send_block` 说明现在为什么不能发送（`reason`、`message`、`opens_at`、`setting`），可以发送时为 `null`。
  - `POST /api/workbench/deliver` 在不能发送时返回 `409` `sending_blocked`，附带 `send_block`，岗位状态不变。全流程正在等待确认时例外：照常受理，只准备招呼语。
- **采集与评分生命周期**：`GET /api/collection/runs`、`GET /api/collection/runs/<run_id>`、`GET /api/collection/sessions`、`POST /api/collection/sessions/<session_id>/<action>`、`POST /api/scoring/preview`、`POST /api/scoring/start`、`GET /api/scoring/runs`、`POST /api/scoring/runs/<run_id>/{pause,resume,end}`
- **岗位管理**：`GET /api/jobs`、`GET /api/jobs/search`、`GET /api/jobs/<job_id>`、`POST /api/jobs/<job_id>/greeting`、`POST /api/jobs/<job_id>/greeting-selection`、`GET /api/jobs/<job_id>/score-trace`、`POST /api/jobs/<job_id>/mark-resume-sent`、`GET /api/jobs/<job_id>/resume/download`、`GET|PUT /api/jobs/<job_id>/outreach-resume`、`POST /api/jobs/<job_id>/outreach-resume/review`、`GET|PUT /api/jobs/<job_id>/resume/tuning`、`POST /api/jobs/<job_id>/resume/tuning/{suggest,revise,export}`、`GET /api/jobs/<job_id>/resume/tuning/word`、`GET /api/jobs/<job_id>/outreach-resume/image`、`POST /api/jobs/{export,soft-delete,restore,manual-sent,status,permanent-delete}`
- **沟通历史与回复处理**：`GET /api/history`、`GET /api/history/unresolved-replies/count`、`POST /api/history/<history_id>/{open-chat,prepare-reply,reply,dismiss,resume-retry,resume-dismiss}`。`reply` 的请求体为 `{message, send?}`：`send: true` 在 BOSS 真正发送并核实后才记录；省略或为 `false` 时只记录为手动回复，不发送。响应含 `sent`，未发送时返回 `error` 和 `code`
- **配置、城市与简历**：`GET|POST /api/config`、`POST /api/config/models`、`GET /api/config/schema`、`GET /api/config/download`、`GET|POST|DELETE /api/config/blocked-companies`、`GET /api/config/cities`、`POST /api/config/cities/lookup`、`GET /api/cities`、`POST /api/cities/refresh`、`GET|DELETE /api/resume`、`GET /api/resume/original`、`POST /api/resume/upload`
- **首次设置、备份与运行**：`GET /api/setup`（五步清单）、`POST /api/browser/open`（打开专用 Chrome，未找到时 409 `chrome_unavailable`）、`GET /api/about`、`GET /api/backup`、`GET /api/diagnostics/report`、`POST /api/shutdown`（有任务在运行时 409）
- **Local Agent API（兼容保留）**：`GET /api/agent/{state,tools,onboarding,evaluations/pending}`、`POST /api/agent/{evaluations,config/preview,config/apply,tasks}`

---

## 4. 后端 5 项 P0 安全漏洞 + 15 项 P1 Bug 验收标准清单

### 4.1 5 项 P0 安全漏洞（阻断合入级）

| ID | 安全漏洞 | 修复要求 | 验收标准（测试可验证） |
|---|---|---|---|
| **P0-1** | **Web API 缺失 CSRF 与 Host/Origin 校验**（跨站请求伪造 & DNS Rebinding） | 实现统一 Bottle 安全钩子：校验 `Host` 仅限本地回环、校验 `Origin`/`Referer` 同源、所有写请求强制校验 `X-CareerFlow-Token`；`GET /` 注入 `meta[name="careerflow-csrf-token"]` | 1. 伪造 `Host: evil.com` 请求 `/api/health` 返回 `403`；<br>2. 带 `Origin: https://evil.com` 返回 `403`；<br>3. 无 `X-CareerFlow-Token` 或错误 Token 的 `POST/PUT/DELETE` 返回 `403`；<br>4. 携带正确 Token 同源请求正常 `200` |
| **P0-2** | **`POST /api/config/models` 凭据外泄与 SSRF 风险** | 严格按 3.6 规则：仅当草稿 `service` 与规范化 `base_url` 与已保存配置一致时才允许复用已保存密钥；变更 `base_url` 且未显式提供 `api_key` 时拒绝请求；校验 URL 仅允许 `http/https` 并拦截云元数据地址 | 1. 已保存 DeepSeek Key 时，传入 `base_url: "https://attacker.example/v1"` 且不传 `api_key`，返回 `400` 且**零出站 HTTP 请求**；<br>2. 传入 `file://` 或 `http://169.254.169.254/...` 返回 `400`；<br>3. 保持原 `base_url` 不变时可正常复用已保存 Key |
| **P0-3** | **本地 CDP Proxy (`cdp-proxy.mjs`) 缺乏来源校验与进程共享密钥** | `cdp-proxy.mjs` 强制仅监听 `127.0.0.1`；拒绝非本地 `Host` 和非白名单 `Origin`；增加启动期随机 Token（通过环境变量或本地 `0600` 权限运行时文件与 Python 客户端共享，请求头 `X-CareerFlow-Runtime-Token` 校验，保留兼容诊断健康接口只读脱敏） | 1. 从恶意 `Origin: https://evil.com` 访问 `127.0.0.1:3456` 的 `/eval`、`/navigate` 等控制端点返回 `403`；<br>2. 缺少或错误运行时 Token 的控制请求返回 `401/403`；<br>3. Python `careerflow.browser` 正常读写不受影响 |
| **P0-4** | **简历/定制简历与静态文件读取路径穿越、大文件 DoS 与 XSS 风险** | 所有文件读取/下载/删除路径必须 `Path.resolve()` 后校验 `is_relative_to(allowed_dir)`；限制上传简历体积上限（如 10MB）及 DOCX 解压膨胀上限；原文件与 PDF/图片下载强制响应头 `X-Content-Type-Options: nosniff` 及安全 `Content-Disposition`；拒绝 `serve_spa` 访问 `FRONTEND_DIR` 之外路径 | 1. 请求 `/../../config.yaml` 或 `/api/jobs/../../etc/passwd/resume/download` 返回 `400/403/404`；<br>2. 超过体积限制或畸形 Zip 炸弹 DOCX 上传返回 `400/413`；<br>3. 下载响应包含 `X-Content-Type-Options: nosniff` |
| **P0-5** | **异常响应与日志凭据泄露（信息暴露）** | 移除 `@app.error(500)` 及路由中直接回传 `str(e)` / 原始 traceback；实现统一脱敏工具遮蔽 `sk-*`、`Bearer ...`、已配置密钥值与绝对敏感路径；Web 服务默认严格绑定 `127.0.0.1` | 1. 模拟上游 AI 抛出含 `sk-secret-123456` 的异常时，HTTP 响应体与任务日志中均不包含明文密钥；<br>2. 500 响应仅返回安全通用中文提示与追踪 ID，不泄漏堆栈 |

---

### 4.2 15 项 P1 Bug 逐项验收标准清单

| ID | Bug 描述 | 修复目标 | 验收标准 |
|---|---|---|---|
| **P1-1** | 配置默认值多处不一致 | `config.py`、`config.example.yaml`、schema 统一为 `scoring.threshold=70`、`throttle.send_windows=["09:00-17:00"]`、`follow_up.interval_hours=48` | 空配置文件加载结果与 `config.example.yaml` 解析结果在上述三项完全一致 |
| **P1-2** | 屏蔽公司操作误调 `/api/agent/*` | 新增标准 `GET/POST/DELETE /api/config/blocked-companies` 端点并做去重/清洗/持久化 | 三种 HTTP 方法均通过单测；增删后重新 `GET` 与读取 `config.yaml` 一致 |
| **P1-3** | `/api/health` 缺少任务与安全锁信息 | 按 3.2 契约扩展返回 `ok`, `app`, `version`, `active_task`, `safety_lock` | 活跃任务运行中与安全锁激活时 `/api/health` 均准确反映实时状态 |
| **P1-4** | 工作台进度依赖正则解析中文日志 | 为 `WorkbenchTask` 增加标准 `stage` 与 `progress: {current, total, label}`，并提供 `GET /api/workbench/stream` SSE | 各模式任务运行中 `stage` 按阶段切换、`progress` 单调更新，SSE 正常推送 `task_state`/`task_log` |
| **P1-5** | `/api/history` 无真实分页且无 `sender` | 支持 `category`/`limit`/`offset`，返回 `{items, total, limit, offset}`，每条消息显式附带 `sender: hr\|me\|ai\|system` | 分页切片与 `total` 精确匹配；四类 `category` 过滤准确；所有消息 `sender` 均在合法枚举内 |
| **P1-6** | 薪资与 HR 活跃度筛选/排序错误 | `jobs` 表落库 `salary_min_k`、`salary_max_k`、`hr_active_days` 并支持存量回填与数值过滤/排序 | `9K`/`15K`/`2万/月`/`24万/年`/`12000元/月` 统一换算正确；升/降序按数值排序且 `NULL` 置尾 |
| **P1-7** | SQLite 多线程并发 `database is locked` | `get_db()` 统一配置 `timeout=30.0`、`PRAGMA busy_timeout=10000`、`PRAGMA foreign_keys=ON`，高并发写路径串行保护 | 多线程同时写入评分、历史与查询接口的并发压测零 `OperationalError: database is locked` |
| **P1-8** | 后台任务取消/异常后卡死在 `stopping`/`running` | `WorkbenchTaskRunner` 在 `finally` 中保证取消 deadline `Timer`、释放浏览器锁、强制落入终态并清理状态 | 模拟执行器抛异常或中途 `stop` 后，`active_task` 在合理超时内变为 `null` 且允许启动新任务 |
| **P1-9** | 并发评分暂停/恢复状态不一致 | `scoring_concurrency > 1` 时原子推进 `scoring_runs` 计数与检查点，暂停/恢复不重复扣配额或漏评 | 模拟中断并 `resume` 后，已评岗位不重复调用 AI，总完成数与数据库一致 |
| **P1-10** | 外部只读平台越权投递/监测风险 | 统一在执行层与路由层拦截 `zhilian`/`51job`/`liepin` 的自动发送、招呼语发送与聊天监测请求 | 对非 `boss` 岗位调用 `deliver`/回复/监测均返回 `400/403` 明确错误；`manual-sent` 正常工作 |
| **P1-11** | 发送窗口边界与冷却计算偏差 | 统一 `SendWindowChecker` 校验合法时间段（`HH:MM-HH:MM` 且起始 < 结束、禁止非法时段）、周末跳过与投递冷却 | 边界时间点（如 `09:00`、`17:00`、跨日、空配置）单测全部覆盖且前后端校验规则一致 |
| **P1-12** | 简历上传/删除后路径引用悬空 | 上传新简历或删除简历时原子同步 `profile.resume_path`、原始附件和解析 Markdown，不留下失效路径 | 上传→读取→删除→再次查询 `/api/resume` 全链路无 500 且状态准确 |
| **P1-13** | 城市目录在线刷新失败破坏本地缓存 | `/api/cities/refresh` 仅在拉取与校验成功后原子替换缓存；失败时保留原内置 JSON 快照并给出清晰错误 | Mock 网络异常或非法 JSON 返回时，现有城市查询结果保持不变 |
| **P1-14** | 批量岗位操作上限与部分冲突反馈不统一 | 全部批量端点统一强制 `len(job_ids) <= 1000`，对受保护已投递岗位返回结构化 `blocked` 与 `not_found` | 超限返回 `400`；混合可删/受保护/不存在 ID 时，合法项处理成功且受保护项明文列出在 `blocked` |
| **P1-15** | `server.py` 单文件过大难以维护 | 将安全中间件、配置、工作台、岗位、历史等路由与服务逐步拆分为子模块，同时保持 `careerflow.web.server:app` 导出不变 | 拆分后现有全部 `tests/test_web_*.py` 与新增路由测试全绿，模块边界清晰 |

---

## 5. 前端 4 页面改版规格

前端由「前端」团队在 `src/careerflow/web/frontend/` 内独立实现。

### 5.1 技术栈与基础架构升级
1. **数据层（TanStack Query）**：
   - 引入 `@tanstack/react-query`，统一封装 `src/lib/apiClient.ts`：
     - 自动读取 `document.querySelector('meta[name="careerflow-csrf-token"]')?.getAttribute('content')`；
     - 对所有 `POST`/`PUT`/`PATCH`/`DELETE` 请求自动注入 `X-CareerFlow-Token` 请求头；
     - 收到 `403` 且 `code === "csrf_failed"` 时提示刷新页面并可尝试重拉 Token。
   - 统一 Query Keys（`['health']`、`['workbench']`、`['jobs', filters]`、`['history', filters]`、`['config']`、`['blocked-companies']`），写操作成功后精准 `invalidateQueries`。
2. **UI 状态层（Zustand）**：
   - 引入 `zustand`，集中管理客户端轻量状态：侧边栏折叠态、岗位池筛选与批量勾选集合、主题模式（`light | dark | system`）、日志抽屉开关。
3. **全局交互组件**：
   - 新增统一 `ConfirmDialog` 与 `Toast` 通知体系；
   - **彻底移除**项目中全部 `window.confirm` 与 `window.alert` 调用。
4. **全品牌换肤与存储迁移**：
   - 清理全部残留 `BossHunter` 品牌字样、GitHub 外链与提示文案，统一替换为 `CareerFlow`；
   - `localStorage` key 统一迁名为 `careerflow-*`（如 `careerflow-theme`、`careerflow.sidebar.collapsed`），首次读取支持兼容迁移旧 `bosshunter-*` 键；
   - 自定义 DOM 事件迁名为 `careerflow:*`（如 `careerflow:start-onboarding`、`careerflow:config-saved`）。
5. **暗黑模式修复**：
   - `index.html` 首屏防闪烁脚本同步改为读取 `careerflow-theme`（兼容回退旧键）；
   - 修复浅色/暗黑模式下的文字对比度、卡片边框、输入框/下拉框背景、弹窗遮罩、徽章色彩及 Recharts 图表坐标轴/Tooltip 配色。

### 5.2 四个核心页面规格

| 路由 | 页面名称 | 核心模块与交互要求 |
|---|---|---|
| `/workbench`（`/` 默认重定向至此） | **工作台** | 1. 顶部安全锁横幅（消费 `/api/health` 的 `safety_lock`）与浏览器/AI 预检状态条；<br>2. 任务控制栏（全流程 / 采集 / AI 评分 / 生成招呼语 / 单独监测 / 停止任务）；<br>3. 结构化阶段进度卡片（直接渲染 `active_task.stage` 与 `progress: {current, total, label}`，彻底移除日志正则解析）；<br>4. 实时日志抽屉（优先订阅 SSE `GET /api/workbench/stream`，断线自动降级轮询）；<br>5. 转化漏斗与今日核心统计卡片（`/api/funnel`、`/api/stats`、`/api/activity`） |
| `/jobs` | **岗位池** | 1. 筛选栏：平台多选（BOSS / 智联 / 51job / 猎聘）、状态 Tab（待确认 / 待发送 / 已投递 / 已过滤 / 回收站）、归一化薪资区间（K）、HR 活跃天数、关键词搜索、数值排序（评分/薪资/活跃度/时间）；<br>2. 列表卡片/表格：清晰标识平台只读徽章、AI 分数、外包风险标记；<br>3. 岗位详情抽屉：完整 JD、评分 Trace（`/api/jobs/:id/score-trace`）、招呼语编辑与重生、定制简历预览与下载；<br>4. 批量与单条操作：确认投递（仅 BOSS，带 `ConfirmDialog`）、外部平台标记已发送（`manual-sent`）、软删/恢复/彻底删除、一键屏蔽公司（调用 `POST /api/config/blocked-companies`） |
| `/outreach` | **沟通与监测** | 1. 分类 Tab：`all` / `pending_reply`（待回复） / `resume_request`（索要简历） / `follow_up`（待跟进） / `replied`（已回复），接入真实分页（`limit`/`offset`/`total`）；<br>2. 会话详情区：严格依据 `sender: "hr" \| "me" \| "ai" \| "system"` 渲染不同左右对齐与样式的聊天气泡；<br>3. 快捷操作：生成 AI 建议回复（`prepare-reply`）、发送回复（`reply`）、打开原平台聊天（`open-chat`）、重试发送简历（`resume-retry`）、忽略待办（`dismiss`/`resume-dismiss`） |
| `/settings`（`/config` 重定向至此） | **设置中心** | 分组 Tab 表单（使用 `react-hook-form` + `zod`，默认值严格对齐 `70` / `09:00-17:00` / `48h`）：<br>1. **求职偏好与简历**：目标岗位/城市、薪资范围、学历/校招社招、简历上传/预览/删除；<br>2. **平台与采集**：四大平台开关、关键词/城市编码查询与刷新、采集限额；<br>3. **AI 服务配置**：服务商切换、模型列表拉取（若用户修改 `base_url` 或切换服务商，UI 明确提示并要求输入新的 `api_key` 后才可拉取模型）、连通性测试；<br>4. **频控与安全**：每日投递上限、发送窗口、间隔与冷却、跟进周期；<br>5. **屏蔽公司与风控**：直接对接 `GET/POST/DELETE /api/config/blocked-companies` 管理黑名单 + 配置 YAML 导出 |

---

## 6. 测试与 CI 门禁验收清单

由「测试工程师」负责在 `tests/`、前端测试文件、`e2e/` 与 `.github/workflows/ci.yml` 中落地并保障以下门禁全部通过：

### 6.1 CI 强制门禁（`.github/workflows/ci.yml`）
1. **Python 代码检查**：`ruff check src/ tests/` 必须通过（**移除**旧配置中的 `continue-on-error: true`）。
2. **Python 单元测试与回归测试**：`pytest` 全量通过（无真实公网与外部 Chrome 依赖，支持离线/沙盒执行）。
3. **前端静态类型检查与构建**：`npm ci && npm run build`（即 `tsc && vite build`）零错误通过并产出 `dist/index.html`。
4. **前端单测**：`npm test`（`vitest run`）全量通过。
5. **安装冒烟**：在 macOS、Windows 和 Linux 上运行安装脚本，再验证 `careerflow start`、`backup` 和 `stop`。
6. **端到端**：`tests/e2e` 用真实的 Chrome 和本机的假招聘网站、假 AI 服务走完整流程；每个页面都要能打开且没有脚本错误。

### 6.2 专项测试覆盖要求
1. **安全回归测试（`tests/test_security_regressions.py`）**：
   - 覆盖 P0-1 ~ P0-5 全部攻防用例（Host 伪造、Origin 跨站、CSRF Token 缺失/伪造、`/api/config/models` 变更 `base_url` 密钥不外泄、路径穿越、异常脱敏、CDP Proxy 鉴权）。
2. **核心状态机 Mock 测试（`tests/test_workflow_state_machine.py`）**：
   - 完整 Mock 浏览器与 AI 接口，验证 `collect → score → confirm/deliver → greet → monitor` 端到端状态流转、`stage`/`progress` 跃迁、任务取消/异常恢复、安全锁阻断、外部平台（智联/51job/猎聘）只读隔离。
3. **新契约接口测试**：
   - `/api/health` 扩展字段、`/api/config/blocked-companies` CRUD、`/api/workbench/stream` SSE 事件、`/api/history` 分页与 `sender` 枚举、`/api/jobs` 薪资与 HR 活跃度数值筛选排序。
4. **前端单元与 E2E 测试**：
   - 覆盖 `apiClient` CSRF Token 注入、4 个页面核心交互、`ConfirmDialog`/`Toast` 替代原生弹窗、屏蔽公司调用新端点、暗黑模式切换无异常；
   - `tests/e2e` 在真实的 Chrome 里打开 4 个页面，核对内容并检查脚本错误。

---

## 7. Phase 0 基线状态与已知上游遗留事项

Phase 0 仅执行合规清理、原子级命名空间迁移（`bosshunter` → `careerflow`）与契约冻结，未改动业务逻辑与前端页面重构。当前基线验证结果如下：

1. **前端单测与构建**：`npm test`（16 个测试文件，102 个用例）与 `npm run build`（`tsc && vite build`）全部通过。
2. **后端单测**：`.venv/bin/pytest -q` 共 1492 个用例，**1488 passed (+ 301 subtests passed)**，另有 **4 个上游 `origin/main`（`f6ea3d2`）预存失败**（均非迁名引入，后续由对应团队按职责清理）：
   - `tests/test_collection_safety.py::CollectionSafetyTests::test_transient_collection_risk_is_ignored_without_locking`：`evaluate` mock `side_effect` 序列少于 `boss.py` 当前 `JS_SEARCH_READY` 检查次数（`StopIteration`）。
   - `tests/test_regression_small_fixes.py::DashboardPageTests::test_dashboard_refresh_prevents_overlapping_requests`：源码断言仍检查旧变量名 `refreshingRef.current`（上游 `useDashboard.ts` 已改为 `refreshControllerRef.current`）。
   - `tests/test_regression_small_fixes.py::SidebarTests::test_sidebar_star_link_places_github_icon_left_and_centers_star_label`：源码断言仍检查旧 Tailwind 类名 `md:absolute md:left-3`（上游 `Sidebar.tsx` 已改为 `absolute left-[15px]`；前端 4 页面改版时该 Star 链接亦将移除）。
   - `tests/test_web_api_routes.py::WebApiRouteTests::test_workbench_returns_today_and_cumulative_funnel_counts`：上游 `0d25bb5` 调整「今日发送」统计口径后，该旧用例未写入 `sent` 历史记录导致 `funnel_today["发送"]` 为 `0`。
3. **前端遗留品牌标识**：Phase 0 仅完成 `package.json`（`careerflow-dashboard`）与 `index.html` 标题迁移；前端源码中剩余的 `BossHunter` UI 文案、GitHub 链接与 `localStorage` 键名（`bosshunter-theme` 等）按第 5.1 节由「前端」团队在 4 页面改版中统一完成换肤与键名迁移。

