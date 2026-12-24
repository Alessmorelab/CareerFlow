# 更新记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [未发布]

### 新增

- 安装脚本 `scripts/install.sh` 和 `scripts/install.ps1`：检查环境、构建界面、安装测试过的依赖版本。
- `careerflow start` / `stop`：在后台启动和停止工作台，并打开专用的 Chrome 窗口。
- 工作台首页的五步清单，带新用户从上传简历走到登录招聘平台。
- 备份和恢复：`careerflow backup` / `restore`，以及“系统配置 → 关于与备份”。数据库升级前会自动留一份旧数据。
- 可下载的诊断信息和本地运行记录，不含 API Key、简历和沟通内容。
- 简历微调：以你上传的简历为底稿逐句修改，AI 的建议由你逐条决定；上传 Word 时可以保留原排版导出。
- 采集前选择 BOSS 直聘的求职类型。
- 岗位池可以按“实习”筛选。以前实习岗位显示成“校招”或“未识别”，升级后会自动改正。
- 实习僧：确认后逐个投递，并读取投递进度。
- 端到端测试：在真实的 Chrome 里，对着本机的假招聘网站和假 AI 服务走完整个流程。

### 修复

- 在网页里启动监测时，会误报“浏览器正由其他后台任务使用”而停止。
- 确认发送 HR 回复只有一种发送方式，失败时没有退路；现在和发送招呼语用同一套做法。页面没有返回结果时不会重发，避免发两遍。
- 投递时登录失效，岗位会被记成发送失败；现在会停下来，岗位留在待发送列表。
- 在 Mac 上导出的 PDF 简历，部分汉字在文字层里是长得一样的部首字符，搜索“项目”“接口”找不到。上传这类 PDF 时也会改正。
- 电脑设置了代理时，新版 Anthropic SDK 无法调用。
- 总是思考的新款 Claude 模型不接受“关闭思考”和“思考预算”，选“开启思考”会失败，其他情况每次多发一个请求。
- 处理过的 HR 消息仍留在“待处理”里，数字也不减。
- 岗位池还没有岗位时，提示成“没有符合筛选条件的岗位”。
- 配置文件写错时显示一串程序错误；现在说明是哪一项不对。

### 变更

- 新安装默认使用 `claude-sonnet-5-6`。已有的模型设置不变。
- 去掉没有作用的设置 `scoring.max_candidates`、`monitor.max_resume_sends_per_cycle`、`browser.site_patterns`，以及 `pdf` 可选依赖。
- 前端依赖更新到没有已知漏洞的版本。

## [0.1.0] - 2026-12-05

首个公开版本。

[未发布]: https://github.com/Alessmorelab/CareerFlow/commits/main
[0.1.0]: https://github.com/Alessmorelab/CareerFlow/commit/a8026f6
