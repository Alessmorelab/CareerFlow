# CareerFlow CLI 命令

## 常用命令

| 命令 | 用途 |
|---|---|
| `careerflow start` | 在后台启动工作台，并打开专用 Chrome |
| `careerflow stop` | 停止工作台；有任务在运行时会拒绝 |
| `careerflow backup` | 把岗位、设置和简历备份成一个文件 |
| `careerflow restore 文件` | 用备份替换现有数据 |
| `careerflow connect` | 检查 Browser Runtime 与 Chrome 连接 |
| `careerflow ai-status` | 安全检查 AI 服务连接，不显示完整 Key |
| `careerflow run` | 运行完整流程 |
| `careerflow status` | 查看简要统计 |
| `careerflow status --full` | 查看完整状态仪表盘 |

## 分步执行

```bash
careerflow scrape -k "Python开发"   # 采集岗位
careerflow score                    # AI 评分
careerflow confirm                  # 人工确认投递清单
careerflow greet                    # 为已确认岗位生成招呼语
careerflow send                     # 发送已生成的招呼语
```

`careerflow scrape` 还支持 `--limit` / `-l` 限制本次最多采集的岗位数。`careerflow score --rescore-filtered` 可以重新评分此前被 AI 判为低分的岗位。

## 回复监听

```bash
careerflow monitor                 # 按配置间隔持续检查
careerflow monitor --once          # 只检查一次
careerflow monitor --interval 20   # 指定检查间隔，单位为分钟
```

监听在发送时间窗口外也会检查回复，但不发送任何消息。监听能力仅用于允许自动发送和监听的平台。外部只读平台不会进入自动监听流程。

## 定制简历

```bash
careerflow resume --job-id JOB_ID
```

该命令由 AI 为指定岗位整份生成定制简历 PDF。想逐句决定改什么，请用工作台岗位详情里的“微调简历”。简历请求仍应由用户检查后手动处理。

## 启动和停止工作台

```bash
careerflow start                  # 后台启动，打开专用 Chrome
careerflow start --skip-chrome    # 不打开专用 Chrome，用默认浏览器显示工作台
careerflow start --no-open        # 只在后台启动，不打开任何窗口
careerflow start --port 8700      # 换一个端口；停止时也要写 --port 8700
careerflow stop
```

`careerflow web` 在当前终端里运行工作台，按 `Ctrl+C` 停止，适合开发和排错；它也支持 `--port` 和 `--no-open`。

## 备份和恢复

```bash
careerflow backup                 # 存到 data/backups/
careerflow backup ~/Desktop       # 存到指定的文件夹或文件
careerflow restore 备份文件.zip    # 先运行 careerflow stop；加 --yes 不再询问
```

备份不含 API Key。恢复前，现有数据会先移到 `data/backups/`。

## 数据放在哪里

在源码目录里安装时，配置和数据就在这个目录（`config.yaml` 和 `data/`）。用发布的安装包安装时在 `~/.careerflow`。可以用环境变量 `CAREERFLOW_HOME` 换成别的文件夹，或用 `careerflow --config 路径` 指定配置文件，数据会放在它旁边。

如需查看当前版本的完整参数，以本地帮助为准：

```bash
careerflow --help
careerflow COMMAND --help
```
