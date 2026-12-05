# CareerFlow 专项回归验收

`careerflow-qa` 从 `careerflow-base` 的 `b36e44612f85fb83e9cefcb14cc9a10a9aa65a32` 开始。CI 在 Python 3.11 和 3.12 上运行 Ruff、CLI/导入冒烟和全量 pytest。前端沿用 Node 20 与项目的 npm lockfile，浏览器运行时使用 Node 22。所有步骤均为强制门禁。

`contract_pending` 支持在 Phase 0 上筛选用例。CI 默认执行这些断言。`baseline_upstream` 标记已废弃的 Star 链接用例。新 WSGI 测试使用临时数据目录，安全用例通过内存 WSGI、mock HTTP/CDP 和合成凭据校验边界。

## 覆盖矩阵

| 契约 | 回归位置 | 断言 |
| --- | --- | --- |
| P0-1 | `test_security_regression.py` | Host 回环白名单，Origin/Referer，四种写方法的 CSRF，首页和 SPA fallback 的 meta token，同源写请求 |
| P0-2 | `test_security_regression.py` | 草稿切换服务或目标时零出站，禁止协议和元数据地址，规范化同地址凭据复用 |
| P0-3 | `browser/cdp-proxy.test.mjs`、`test_security_regression.py`、`test_browser_runtime_discovery.py` | 回环监听、公开 health 脱敏、来源与 token 校验，截图/PDF 的 GET 方法拒绝、Python 客户端鉴权和受控 CDP 发现 |
| P0-4 | `test_security_regression.py`、`browser/cdp-proxy.test.mjs` | SPA/静态及上传、读取、删除、导出文件的路径边界，旧 `profile.resume_path`，上传超限立即停止、DOCX 膨胀上限、PDF 安全响应头 |
| P0-5 | `test_security_regression.py` | 合成密钥和敏感路径脱敏，安全 500 与追踪 ID，失败任务快照脱敏 |
| P1-1 | `test_careerflow_contract_api.py` | 空配置、示例 YAML 和 Web schema 默认值 |
| P1-2、P1-3 | `test_careerflow_contract_api.py` | 屏蔽公司增删查、持久化和校验，空闲/运行任务与安全锁健康状态 |
| P1-4、P1-5 | `test_careerflow_contract_api.py`、`test_delivery_state_machine.py` | 工作台结构化阶段、评分进度单调更新、SSE 首帧和日志帧，历史分类分页与 sender 归一化 |
| P1-6 | `test_db_and_filters_regression.py` | 旧库迁移和索引，K/万元/千元/元及日报价换算，数值排序空值置尾，HR 活跃度筛选 |
| P1-7 | `test_db_and_filters_regression.py` | SQLite busy timeout 和外键配置，并发评分、历史写入和查询一致性 |
| P1-8 | `test_delivery_state_machine.py` | 异常和取消进入终态，释放浏览器占用和计时器，后续任务可以启动 |
| P1-9 | `test_delivery_state_machine.py` | 两个并发评分任务，暂停恢复后只重试未完成岗位，累计进度与落库数一致 |
| P1-10 | `test_delivery_state_machine.py`、`test_timezone_and_monitor.py` | 三个只读平台的自动投递、回复和聊天打开拒绝，手动发送记录，跟进仅 BOSS |
| P1-11 | `test_timezone_and_monitor.py`、既有 `SendWindowsInput.test.tsx` 与 `test_monitor_safety.py` | 起止边界、跨午夜、空窗口、非法时间、周末和冷却/取消 |
| P1-12、P1-13 | `test_db_and_filters_regression.py` | 简历上传→读取→删除的配置回写，城市刷新遇到错误时查询和缓存保留 |
| P1-14、P1-15 | `test_db_and_filters_regression.py`、既有 `test_web_*.py` | 批量上限、可处理/保护/缺失混合反馈，Bottle 应用入口以及 Web 路由全量回归 |
| 派工补充 | `test_delivery_state_machine.py`、`test_timezone_and_monitor.py`、`test_db_and_filters_regression.py` | 投递熔断和退避、stop 不记 error、已有聊天标签页保护、UTC+8 配额与漏斗/七日趋势、Z 跟进时间、回收站与 `reject_jobs` 事务、城市通配符、屏蔽公司导出和 XLSX URL 协议 |

## 派工与冻结契约的编号对应

| 派工编号与范围 | 冻结契约对应 |
| --- | --- |
| `task_7090cd690d0b` 的安全专项 P0-1 至 P0-5 | §4.1 P0-1 至 P0-5，另外按 §3.1、§3.6 和 §3.8 验证接口 |
| `task_7090cd690d0b` 的派工 P1-1～3 投递状态机 | §4.2 P1-8 任务收尾、P1-10 执行隔离、P1-11 冷却。熔断、退避和 `excluded_target_ids` 是派工追加验收点 |
| `task_7090cd690d0b` 的派工 P1-4～5 时区与监测 | §3.8 统计/漏斗，§4.2 P1-10、P1-11。UTC+8 零点、七日趋势和历史 Z 时间兼容是派工追加验收点 |
| `task_7090cd690d0b` 的派工 P1-6～8、15 数据库与筛选 | §3.7 薪资和 HR 活跃度，§3.8 岗位管理，§4.2 P1-6、P1-7、P1-14、P1-15。事务、城市字面匹配、屏蔽公司导出和 Excel URL 协议是派工追加验收点 |
| `task_7090cd690d0b` 的 API 与其余 P1 | §§3.2–3.6 与 §4.2 P1-1 至 P1-5。并发评分、简历生命周期与城市刷新对应 §4.2 P1-9、P1-12、P1-13 |
| `task_222dd84a8858` 的 `/screenshot`、`/pdf` | §4.1 P0-3 控制路由权限、P0-4 文件边界。带正确 token 的 GET 仍返回 405，带正确 token 的 POST 也拒绝写入同前缀兄弟目录或链接到该目录的父路径。HTTP、TCP 与写入/重命名均受 mock 约束 |
| `task_222dd84a8858` 的旧 `profile.resume_path` | §3.8 配置与简历、§4.1 P0-4 路径边界、§4.2 P1-12 路径一致性。`POST /api/config`、`GET/DELETE /api/resume` 各验证外部绝对路径和根内链接，检查配置、配对文件与读删调用 |
| `task_222dd84a8858` 的前端静态目录和上传流 | §4.1 P0-4。SPA 与 `/assets` 各验证同前缀兄弟目录及根内可用文件。超限请求长度在读取 WSGI 流前拒绝，已解析附件读取到首个超限字节后停止，合成尾块保持未读 |

## 本地命令

```sh
.venv/bin/pytest --collect-only
.venv/bin/pytest -q -m 'not contract_pending and not baseline_upstream'
.venv/bin/pytest -q -m contract_pending
.venv/bin/pytest -q
.venv/bin/ruff check tests/
.venv/bin/ruff check src tests
.venv/bin/careerflow --version
.venv/bin/careerflow --help
.venv/bin/python -c 'import careerflow; print(careerflow.__version__)'
node --test tests/browser/*.test.mjs
```

前端从 `src/careerflow/web/frontend` 依次运行 `npm ci`、`npx tsc --noEmit`、`npm test`、`npm run build` 和 `test -f dist/index.html`。

## 执行结果

以下是首轮派工的执行记录。补测后的当前结果见下节。

| 环境 | 命令 | 结果 |
| --- | --- | --- |
| QA 基线，Python 3.12.14 | `pytest --collect-only` | 收集 1603 项 |
| QA 基线，Python 3.12.14 | `pytest -q -m 'not contract_pending and not baseline_upstream'` | 1532 通过，另有 301 subtests 通过，71 项未选中 |
| QA 基线，Python 3.12.14 | `pytest -q -m contract_pending` | 7 通过、63 失败，1533 项未选中 |
| QA 基线，Python 3.12.14 | `pytest -q` | 1539 通过、63 失败、1 个废弃用例跳过，另有 301 subtests 通过。63 项失败均归入 `contract_pending` |
| QA 基线，Ruff 0.15.20 | `ruff check tests/`、`ruff check src tests` | 测试目录通过，全部目录发现八项基线源码 lint |
| QA 基线，Python 3.12.14 | `careerflow --version`、`careerflow --help`、`import careerflow` | 全部通过，版本 0.1.0 |
| QA 基线，Node 20.20.2 | 前端完整命令 | 类型检查通过，16 个文件 102 个测试通过，构建生成 `dist/index.html` |
| QA 基线，Node 22.23.5 | `node --test tests/browser/*.test.mjs` | 1 通过、7 失败（包含子测试汇总），基线缺少 CDP 鉴权和诊断脱敏 |
| 后端未提交工作快照 | `pytest -o pythonpath=../careerflow-backend/src -q`，仅指定五个专项文件 | 103 通过、9 失败。另用本套 Node 测试检查该工作快照的 `cdp-proxy.mjs`，8 个 Node 测试和子测试全部通过 |
| 前端未提交工作快照 | 前端完整命令（临时副本） | 首轮类型检查及构建通过，Vitest 54 通过、5 失败。包含新增测试的后续快照在 `useWorkbenchStream.test.ts` 的 JSX 解析处失败。仅在临时副本验证后缀改为 `.tsx` 后，继续发现 `apiClient.test.ts` 的 fetch mock 参数推断错误 |

### `task_222dd84a8858` 补测结果

| 环境 | 命令 | 结果 |
| --- | --- | --- |
| QA 基线，Python 3.12.14 | `.venv/bin/pytest --collect-only` | 收集 1612 项 |
| QA 基线，Python 3.12.14 | `.venv/bin/pytest -q -m 'not contract_pending and not baseline_upstream'` | 1532 通过、80 项未选中，另有 301 subtests 通过 |
| QA 基线，Python 3.12.14 | `.venv/bin/pytest -q -m contract_pending` | 7 通过、72 失败，1533 项未选中 |
| QA 基线，Ruff 0.15.20 | `.venv/bin/ruff check tests/` | 通过 |
| QA 基线 | `.venv/bin/pytest -q tests/test_security_regression.py -k 'same_prefix or legacy_resume_profile or stops_at_first or before_reading_body'` | 10 项待集成断言失败，涵盖 9 项新增和 1 项加强的静态目录用例 |
| QA 基线，Node 22.23.5 | `node --test tests/browser/*.test.mjs` | 1 通过、11 失败，包含 4 项新增文件权限子测试与 1 项父测试汇总 |
| 后端未提交工作快照 | `.venv/bin/pytest -o pythonpath=../careerflow-backend/src -q tests/test_security_regression.py` | 41 通过、2 失败。`POST /api/config` 对根外绝对路径、根内链接两种输入均返回 200。GET/DELETE、静态目录和上传流专项通过 |
| 后端未提交工作快照，Node 22.23.5 | 用该快照的 `cdp-proxy.mjs` 运行同一 Node 测试文件（临时副本） | 全部 12 项通过，含父测试汇总 |

## 契约第 7 节的四项上游失败

四项均在修改前单独运行并复现。

| 失败 | 分类和处理 |
| --- | --- |
| `test_transient_collection_risk_is_ignored_without_locking` | mock 位置序列用完，抛出 `StopIteration`。现按 JavaScript 检查类型返回合成结果，保留短暂风险不加锁断言。 |
| `test_dashboard_refresh_prevents_overlapping_requests` | 旧内部变量名断言失效，已移除。现有 `useDashboard.test.ts` 覆盖过期请求取消、超时恢复与旧响应顺序。新版工作台应继续用 deferred fetch 断言同一个 query key 在并发刷新时去重。 |
| `test_sidebar_star_link_places_github_icon_left_and_centers_star_label` | 旧样式断言失效，且契约删除 Star 链接。已明确标记废弃。前端导航验收应检查新路由和折叠后的可访问名称。 |
| `test_workbench_returns_today_and_cumulative_funnel_counts` | 旧夹具只有岗位 `sent` 状态，缺少实际 `sent` 历史。已补当日与历史发送事件并以 UTC 存入测试库。 |

## 合入前检查

- 后端保留 `careerflow.web.server:app`。用 QA 单侧旧测试对后端源码执行 `pytest -o pythonpath=../careerflow-backend/src --collect-only` 时，`test_collection_preflight.py`、`test_collection_safety.py` 和 `test_scraper_background.py` 引用已移动的旧工作台符号导致导入失败。合入时需结合后端工作区的旧测试迁移，关注与 QA 同时改动的 `test_collection_safety.py`、`test_regression_small_fixes.py`、`test_scraper_background.py` 和 `test_web_api_routes.py`。
- 后端未提交快照的九项专项失败集中于只读平台回复（3 项）、并发评分恢复累计（1 项）、跟进时间及平台隔离（2 项）、批量状态和拒绝上限（2 项），以及回收站混合保护反馈（1 项）。这是合入前预检，三分支合并后仍需运行全部门禁。
- SSE 已验证同一条流返回 `task_state` 和 `task_log`。`Connection` 是传输层头，真实进程的长连接行为与传输层响应头需在合入后验证。
- 前端工作快照需要对齐既有 Vitest 夹具的 QueryClientProvider、事件名、请求选项与刷新行为。当前派工只可写 `tests/` 和 CI，前端源码目录下的用例迁移、四页 mock E2E 与四处默认值中的前端表单需要后续合入验收。
- Ruff 默认门禁仍检查全部源码。Phase 0 有八项 `src` 预存问题，涉及 `cities.py`、`scraper/jobs.py`、`web/preflight.py` 和 `web/server.py`。本分支已修复 `tests/` 中的同类检查问题。

### 共同改动的旧测试

使用 `git merge-file -p` 对 QA、冻结基线和后端工作区中的四个同名文件做了只读三方预演，四个文件均可自动合并。若后续出现冲突，按以下最小范围保留双方意图。

| 文件 | 最小保留建议 |
| --- | --- |
| `test_collection_safety.py` | 保留后端 service 测试夹具和冷却 mock 路径，同时保留 QA 按 JS 检查类型分配采集响应的断言 |
| `test_regression_small_fixes.py` | 保留后端迁移后的 `health` 调用，同时保留 QA 对旧 Star 测试的废弃标记及移除过时 Dashboard 变量名断言 |
| `test_scraper_background.py` | 保留后端迁移后的执行器引用，同时保留 QA 的未使用导入清理 |
| `test_web_api_routes.py` | 保留后端迁移后的 WSGI 请求夹具，同时保留 QA 的 UTC 日期与 `sent` 事件夹具和未使用变量清理 |
