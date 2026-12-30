# CareerFlow 配置指南

推荐运行 `careerflow web`，在 `http://127.0.0.1:8686` 的本地面板完成配置。需要手动编辑时，可复制仓库根目录的 [`config.example.yaml`](../config.example.yaml) 为 `config.yaml`。

面板中填写的 AI API Key 或 Auth Token 会保存在与配置文件同目录的隐藏凭据文件（默认 `.config.credentials.yaml`），并以仅当前用户可读写的权限写入；普通 `config.yaml`、配置下载和浏览器接口都不包含原始凭据。旧版写在 `config.yaml` 中的凭据会在下次启动 CareerFlow 时自动迁移。不要分享隐藏凭据文件。

## 核心配置

| 配置段 | 关键字段 | 说明 |
|---|---|---|
| `profile` | `resume_path`, `salary_min/max`, `deal_breakers` | 简历、期望薪资与排除条件 |
| `search` | `keywords`, `cities`, `max_pages` | 默认搜索策略 |
| `platforms` | `boss`, `zhilian`, `51job`, `liepin`, `shixiseng` | 各平台开关与独立搜索条件 |
| `collection` | `daily_search_page_limit`, `risk_pause_*` | 采集额度与风险暂停策略 |
| `scoring` | `threshold` | 评分阈值。原始分达标、只因硬性要求缺少证据被压到阈值以下的岗位，会列在工作台的「高分但被压分」，由你决定 |
| `throttle` | `daily_limit`, `interval_min/max`, `send_windows`, `day_off_probability` | 低频发送策略，见下文 |
| `ai` | `service`, `provider`, `model`, `base_url` | AI 服务与接口；凭据由本地面板单独保存 |
| `monitor` | `interval`, `auto_reply_hr_questions`, `max_conversations_per_cycle` | 回复监听设置；自动回复默认关闭 |
| `follow_up` | `enabled`, `interval_hours`, `skip_weekends` | 自动跟进策略，默认关闭 |
| `browser` | `chrome_ports`, `proxy_port` | Chrome 与本地代理连接 |

完整字段、默认值和注释以 [`config.example.yaml`](../config.example.yaml) 为准。

## 发送频率

- `daily_limit`：每个平台每天最多主动联系的次数，各平台分别计数。BOSS 直聘按招呼语和自动跟进合计，回复 HR 不计入；实习僧按当天投递数计算，你自己在网站上投的也算。
- `send_windows`：允许发送的时间段。窗口外仍可评分和检查 HR 回复，BOSS 直聘和实习僧也可以采集；智联招聘、51job 和猎聘的采集只在窗口内进行。
- `day_off_probability`：每天抽一次是否休息，同一天内结果不变。抽中时当天不发送，也不采集智联招聘、51job 和猎聘。设为 0 立即恢复。
- 全流程和监测任务在当天 24:00 停止，单独发送的任务在最后一个窗口结束时停止。`send_windows` 为空列表时两者都不自动停止。

## 不经逐条确认就会发送的开关

两项默认都是 `false`，只对 BOSS 直聘生效，且只在 `send_windows` 内发送：

- `monitor.auto_reply_hr_questions`：AI 直接回复 HR 的消息。关闭时只生成建议，你点「确认发送」后才发出。
- `follow_up.enabled`：HR 超过 `interval_hours` 没有回复时自动跟进，每个岗位最多一次。发送前会打开对话核对；HR 回复过就改为"已回复"，对话里有认不出发送方的消息就不发送，并在记录里注明。

## 平台配置边界

- BOSS 直聘：支持采集、AI 处理，以及人工确认后的低频发送和回复监听。
- 智联招聘：支持只读采集和 AI 处理，不进入自动发送、简历发送或监听。
- 前程无忧 51job：支持只读采集和 AI 处理，不进入自动发送、简历发送或监听。
- 猎聘：支持只读采集和 AI 处理，不进入自动发送、简历发送或监听。
- 实习僧：支持采集、AI 评分、人工确认后逐个投递，以及读取投递进度；需要开启 `profile.allow_internship`。不生成招呼语，也不能在 CareerFlow 里回复 HR。
  - 投出的是你存在实习僧上、当前选中的简历。想用定制简历，先下载 PDF，在实习僧上传并选中它。
  - `platforms.shixiseng.search.filters`：每周到岗、实习时长、学历、日薪、转正机会、知名企业和发布时间，每项单选。
  - `platforms.shixiseng.apply`：投递窗口要填的到岗时间、实习时长和每周出勤。留空则沿用你上次在网站填写的内容。
  - 监测运行时约每 30 分钟读取一次投递记录和未读消息数，不打开消息，也不发送任何内容。

外部只读平台应通过岗位池打开经域名校验的原平台链接，人工投递后再标记“已发送”。

## AI 服务

配置页可选择 Claude、DeepSeek、豆包或其他 OpenAI 兼容接口：

- Claude / Anthropic：Anthropic Messages，可通过 `ANTHROPIC_API_KEY` 提供 Key。
- DeepSeek：OpenAI Chat Completions，可通过 `DEEPSEEK_API_KEY` 提供 Key。
- 豆包 / 火山方舟：OpenAI Chat Completions，可通过 `ARK_API_KEY` 提供 Key。
- 其他 OpenAI 兼容接口：填写服务商提供的 Base URL 和模型 ID，可通过 `OPENAI_API_KEY` 提供 Key。

不要把真实 Key 写入示例、Issue、聊天或 Git 提交。CareerFlow 不读取 Codex、Claude Code、ChatGPT 等工具自身的 OAuth、Cookie 或登录凭证。

保存后运行：

```bash
careerflow ai-status
```

只有检测通过后再运行完整流程。

## 简历

配置项 `profile.resume_path` 必须指向本人的真实简历。支持 Markdown（`.md`）、Word（`.docx`）和带文字层的 PDF（`.pdf`）；加密、损坏、扫描版或无文字层 PDF 无法直接解析，扫描件应先进行 OCR。旧版二进制 `.doc` 暂不支持。

## 推荐的保守设置

- 保持合理的 `daily_limit` 和随机发送间隔。
- 限定 `send_windows`，避免长时间连续运行。
- 不关闭人工确认。
- 不提高默认访问频率，也不要尝试绕过验证码、登录墙或平台限制。

## 求职类型

采集弹窗里可以选「不限 / 全职 / 兼职 / 实习」，对这次采集的所有平台生效，会记住上次的选择，对应
`platforms.<平台>.search.filters.job_type`。

- **前程无忧、智联招聘、猎聘**：选「实习」或「兼职」时，自动在关键词后加上这个词搜索，并且只保存写明是该类型的岗位；
  选「全职」时，写明是实习或兼职的岗位不入库。
- **实习僧**：只有实习岗位，选「全职」或「兼职」时不参加采集。
- **BOSS 直聘**：见下文。

选定一种后，采集器用 BOSS 自己的筛选搜索，
并在读完详情后再核对一次，标题或 JD 写明是其他类型的岗位不入库。
选「全职」或「兼职」只影响本次采集，不影响岗位池里已有的岗位；选「实习」还会按下面的规则拦截评分和投递。

### 仅实习

- 将求职类型设为「实习」，并启用 `profile.allow_internship`。
  同时选择全职/兼职时，不会启用「仅实习」拦截；其他平台不受此规则影响。
  若未开启接受实习却选择仅实习，启动时会明确报配置冲突，不打开浏览器或入库。
  即使没有仅实习筛选，BOSS 详情明确为实习且未开启接受实习时，详情后和发送前仍会拦截。
- 采集器同时核对搜索 URL 与页面选中项。若无法确认筛选已生效，会停止该平台本轮采集，
  提示人工核对，不悄悄退回不带筛选的搜索。滚动加载每一批新岗位前会再次做同样的只读核对。
- 列表缺少类型时继续读详情。实习判定看标题与 JD 中明确的职位类型；仅实习筛选已确认生效时，
  BOSS 卡片上的「X天/周」或「X个月」标签会记为 `employment_source=boss_internship_card`，
  作为一条实习证据。该证据只在来源平台为 BOSS 且值精确匹配时生效。
  BOSS 岗位同时标着日薪和「X天/周」时也算实习证据，不依赖筛选。
  「校招」、只有日薪、「有实习经历优先」不单独构成实习证据；「不接受短期实习」不算拒绝实习。标题或 JD 出现全职、兼职，
  或「非实习」「不招实习」「不接受实习」等冲突信号时，岗位仍会被过滤。
- AI 预筛、面板展示和发送前会从数据库重新核对，因此只存在于当次采集内存中的标签不能代替已保存的证据；
  没有该证据的旧岗位仍按原规则拦截。
  原有人工确认、薪资/排除词规则、发送额度、节流、验证码及风险暂停机制保持不变。
- 页面展示独立的职位类型和待核实原因；不修改已有记录中的校招/社招字段。
  `jobs` 表通过幂等迁移新增可空列 `employment_source`。旧行保持 NULL，重复初始化不会重写已有证据或校招/社招字段。
