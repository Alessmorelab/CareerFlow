# 参与开发

欢迎提 Issue 和 Pull Request。较大的改动请先开 Issue 说明想法，免得白做。

## 搭环境

```bash
git clone https://github.com/Alessmorelab/CareerFlow.git
cd CareerFlow
./scripts/install.sh
source .venv/bin/activate
pip install pytest==9.2.0 ruff==0.15.20
```

`careerflow web` 在当前终端里运行工作台。改界面时，另开一个终端在 `src/careerflow/web/frontend` 下运行 `npm run dev`，改动会立即显示，请求会转发到 `127.0.0.1:8686`。

用 `careerflow --config /tmp/demo/config.yaml web` 可以换一份独立的配置和数据，不影响你自己的求职记录。

## 提交前检查

```bash
ruff check src tests
pytest
node --test tests/browser/*.test.mjs

cd src/careerflow/web/frontend
npx tsc --noEmit && npm test && npm run build
```

改了采集、投递、监测、简历导出或启动方式时，再跑一遍端到端测试。它需要 Chrome 和 Node.js，约三分钟，用的是后台 Chrome，不会打开窗口，也不访问任何外部网站：

```bash
CAREERFLOW_E2E=1 pytest tests/e2e
```

## 几条约定

- **没有用户确认，不发消息。** 会给招聘平台发出内容的改动，都要有测试证明未确认时不会发送、同一条不会发两遍。
- **遇到验证码、登录墙和频率限制就停下**，不绕过。
- **测试不访问真实的招聘网站和 AI 服务，也不打开窗口。** 平台页面变了时，把脱敏后的页面片段放进 `tests/fixtures`。
- 给用户看的文字用中文，说清楚发生了什么、接下来怎么做。
- 界面按桌面浏览器设计，不做手机版。
- 接口有增减时，同步更新 [架构与接口约定](docs/CAREERFLOW_CONTRACT.md)；用户能感觉到的变化写进 [更新记录](CHANGELOG.md)。

## 更新依赖

改完 `pyproject.toml` 后重新生成 `constraints.txt`，命令写在文件开头。每周一 CI 会用当时最新的依赖再测一遍，并检查已知漏洞。

## 发布新版本

1. 把 `src/careerflow/__init__.py` 和前端 `package.json`、`package-lock.json` 里的版本号改成新版本。
2. 把更新记录里的“未发布”改成新版本号和日期，例如 `## [0.2.0] - 2027-01-10`。
3. 合并后推送标签：`git tag v0.2.0 && git push origin v0.2.0`。

[发布流程](.github/workflows/release.yml)会核对版本号、构建安装包、确认能装能跑，再发布到 Releases。
