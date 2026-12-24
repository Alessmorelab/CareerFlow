"""CareerFlow CLI - 主入口"""

import os
import re
import subprocess
import sys
import time
from copy import deepcopy
from pathlib import Path

import click
import httpx
from rich.console import Console

from careerflow import __version__
from careerflow.config import DEFAULTS, ConfigError, load_config, migrate_legacy_credentials

console = Console()


def _hint_web():
    """Print a one-line hint about the web dashboard."""
    console.print("[dim]💡 运行 careerflow web 可打开可视化看板[/dim]")


def _project_root() -> Path:
    """Return the installed project root used for config.yaml and runtime data."""
    return Path(__file__).resolve().parents[2]


def _runtime_base_dir(config_path: Path | None = None) -> Path:
    """Resolve where config.yaml and data/ should be read from.

    The folder must not depend on where the command happens to be typed, or a second
    start from another folder would look like all data had been lost.
    """
    if config_path is not None:
        return config_path.resolve().parent
    if configured := os.environ.get("CAREERFLOW_HOME"):
        return Path(configured).expanduser().resolve()

    def in_use(folder: Path) -> bool:
        return (folder / "config.yaml").exists() or (folder / "data/careerflow.db").exists()

    root, current = _project_root(), Path.cwd()
    if in_use(root):
        return root
    if in_use(current):
        return current
    return root if (root / "pyproject.toml").exists() else Path.home() / ".careerflow"


def _is_first_run(config_path: Path | None = None) -> bool:
    """Check if this is the first run (no config.yaml exists)."""
    path = config_path or _runtime_base_dir() / "config.yaml"
    return not path.exists()


def _prompt_setup(port: int = 8686) -> None:
    """Show first-run setup prompt pointing to Web Dashboard."""
    console.print()
    console.print("[bold cyan]═══ 欢迎使用 CareerFlow ═══[/bold cyan]")
    console.print()
    console.print("[yellow]检测到尚未配置，建议先进入 Web 端完成初始设置：[/yellow]")
    console.print()
    console.print(f"  [bold]careerflow start[/bold]  →  打开工作台和专用 Chrome (http://127.0.0.1:{port})")
    console.print()
    console.print("[dim]在面板中可以设置：[/dim]")
    console.print("[dim]  • 简历路径、期望薪资、一票否决词[/dim]")
    console.print("[dim]  • 搜索关键词、目标城市[/dim]")
    console.print("[dim]  • AI 评分阈值、发送频率限制[/dim]")
    console.print("[dim]  • 发送时间窗口、每日上限[/dim]")
    console.print()
    console.print("[dim]如需跳过，可手动创建 config.yaml（参考 config.example.yaml）[/dim]")
    console.print()


@click.group(name="careerflow", invoke_without_command=True)
@click.version_option(version=__version__, prog_name="careerflow")
@click.option("--config", "config_path", default=None, type=click.Path(exists=False), help="配置文件路径（默认 config.yaml）")
@click.pass_context
def cli(ctx: click.Context, config_path: str | None) -> None:
    """CareerFlow - 本地智能求职工作台"""
    ctx.ensure_object(dict)
    # A Windows console may lack some of the characters printed below.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="replace")
    path = Path(config_path).resolve() if config_path else None
    base_dir = _runtime_base_dir(path)
    if path is None and (base_dir / "config.yaml").exists():
        path = base_dir / "config.yaml"
    ctx.obj["base_dir"] = base_dir
    ctx.obj["config_path"] = path or base_dir / "config.yaml"
    try:
        if path is not None:
            migrate_legacy_credentials(path)
        ctx.obj["config"] = load_config(ctx.obj["config_path"])
    except ConfigError as exc:
        # These two have to work while the settings are broken.
        if ctx.invoked_subcommand not in {"stop", "restore"}:
            raise click.ClickException(f"{exc}\n文件位置：{ctx.obj['config_path']}") from exc
        ctx.obj["config"] = deepcopy(DEFAULTS)
    ctx.obj["config"].update(
        _db_path=base_dir / "data/careerflow.db", _data_dir=base_dir / "data", _config_path=ctx.obj["config_path"],
    )
    from careerflow.browser import configure
    configure(ctx.obj["config"])
    if ctx.invoked_subcommand in {"run", "scrape", "send", "monitor", "connect", "resume"}:
        from careerflow.browser.ownership import browser_execution
        ctx.with_resource(browser_execution())

    # First run: no subcommand and no config → prompt setup
    if ctx.invoked_subcommand is None:
        if _is_first_run(path):
            _prompt_setup()
        else:
            console.print("[bold cyan]CareerFlow[/bold cyan] 已就绪")
            console.print("[dim]运行 careerflow --help 查看可用命令[/dim]")
            _hint_web()


@cli.command()
@click.pass_context
def connect(ctx: click.Context) -> None:
    """检测 CareerFlow Browser Runtime 与 Chrome 连接"""
    from careerflow.browser import configure
    from careerflow.browser.diagnostics import print_browser_diagnostics

    config = ctx.obj["config"]
    configure(config)
    ok = print_browser_diagnostics(config, console)
    if not ok:
        raise SystemExit(1)

    console.print("\n[bold green]连接检测完成[/bold green]")


@cli.command(name="ai-status")
@click.pass_context
def ai_status(ctx: click.Context) -> None:
    """安全检测 AI 服务配置与连接状态（不显示 API Key）"""
    from careerflow.web.preflight import check_ai_connection

    checks = check_ai_connection(ctx.obj["config"], required=True)
    has_error = False
    for check in checks:
        status = check.get("status")
        if status == "pass":
            marker = "[green]✓[/green]"
        elif status == "warning":
            marker = "[yellow]![/yellow]"
        else:
            marker = "[red]✗[/red]"
            has_error = True
        console.print(f"{marker} {check.get('message', 'AI 检测结果')}")
        console.print(f"  [dim]{check.get('detail', '')}[/dim]")
    if has_error:
        raise SystemExit(1)


@cli.command()
@click.option("--keyword", "-k", default=None, help="搜索关键词（覆盖配置文件）")
@click.option("--limit", "-l", default=None, type=int, help="最多抓取岗位数（默认不限制）")
@click.pass_context
def scrape(ctx: click.Context, keyword: str | None, limit: int | None) -> None:
    """采集岗位信息"""
    from careerflow.scraper.jobs import scrape_jobs

    config = ctx.obj["config"]
    keywords = [keyword] if keyword else config["search"]["keywords"]

    console.print(f"[bold]开始采集岗位...[/bold] 关键词: {keywords}")
    count = scrape_jobs(config, keywords, limit)
    console.print(f"[green]✓[/green] 采集完成，共获取 {count} 个新岗位")
    _hint_web()


@cli.command()
@click.option("--rescore-filtered", is_flag=True, help="同时重新评分之前被 AI 判为低分的岗位")
@click.pass_context
def score(ctx: click.Context, rescore_filtered: bool) -> None:
    """对采集的岗位进行AI评分"""
    from careerflow.ai.scorer import score_jobs

    config = ctx.obj["config"]
    console.print("[bold]开始AI评分...[/bold]")
    scored, filtered = score_jobs(config, rescore_filtered=rescore_filtered)
    console.print(f"[green]✓[/green] 评分完成: {scored} 个通过, {filtered} 个过滤")


@cli.command()
@click.pass_context
def greet(ctx: click.Context) -> None:
    """为已确认的岗位生成招呼语"""
    from careerflow.ai.greeter import generate_greetings

    config = ctx.obj["config"]
    console.print("[bold]生成招呼语...[/bold]")
    count = generate_greetings(config)
    console.print(f"[green]✓[/green] 已生成 {count} 条招呼语")


@cli.command()
@click.pass_context
def confirm(ctx: click.Context) -> None:
    """展示投递清单并确认"""
    from careerflow.ui.confirm import show_confirmation

    config = ctx.obj["config"]
    show_confirmation(config)


@cli.command()
@click.option("--force", is_flag=True, help="跳过随机休息日检查")
@click.pass_context
def send(ctx: click.Context, force: bool) -> None:
    """自动发送已生成的招呼语"""
    from careerflow.executor.sender import send_greetings

    config = ctx.obj["config"]
    console.print("[bold]开始发送招呼语...[/bold]")
    sent = send_greetings(config, force=force)
    console.print(f"[green]✓[/green] 发送完成: {sent} 条")
    _hint_web()


@cli.command()
@click.option("--full", is_flag=True, help="完整仪表盘视图")
@click.pass_context
def status(ctx: click.Context, full: bool) -> None:
    """查看投递状态统计"""
    if full:
        from careerflow.tracker.status import show_dashboard
        show_dashboard(ctx.obj["config"]["_db_path"])
    else:
        from careerflow.tracker.status import show_status
        show_status(ctx.obj["config"]["_db_path"])


@cli.command()
@click.pass_context
def run(ctx: click.Context) -> None:
    """一键运行完整流程: 采集→评分→确认→招呼语→发送"""
    from careerflow.pipeline import run_pipeline

    config = ctx.obj["config"]
    console.print("[bold cyan]═══ CareerFlow 启动 ═══[/bold cyan]\n")
    run_pipeline(config)
    _hint_web()


@cli.command()
@click.option("--job-id", default=None, help="指定岗位ID生成简历")
@click.pass_context
def resume(ctx: click.Context, job_id: str | None) -> None:
    """为指定岗位生成定制简历PDF"""
    from careerflow.ai.resume import generate_tailored_resume

    config = ctx.obj["config"]
    if job_id:
        generate_tailored_resume(job_id, config)
    else:
        console.print("[yellow]请指定 --job-id[/yellow]")


@cli.command()
@click.option("--once", is_flag=True, help="只检查一次（不循环）")
@click.option("--interval", default=None, type=int, help="循环检查间隔(分钟)，默认读取配置文件")
@click.pass_context
def monitor(ctx: click.Context, once: bool, interval: int | None) -> None:
    """监控HR回复，自动回复或发送简历"""
    from careerflow.executor.monitor import (
        get_effective_monitor_interval_minutes,
        monitor_and_send_resumes,
    )

    config = ctx.obj["config"]
    interval_min = get_effective_monitor_interval_minutes(config, interval)
    interval_sec = interval_min * 60

    if once:
        console.print("[bold cyan]═══ 单次监听模式 ═══[/bold cyan]\n")
        summary = monitor_and_send_resumes(config)
        parts = [
            f"自动回复{summary.get('replied', 0)}条",
            f"跳过{summary.get('skipped', 0)}条",
        ]
        if summary.get("needs_resume"):
            parts.append(f"[bold yellow]待手动发简历{summary['needs_resume']}份[/bold yellow]")
        if summary.get("follow_up"):
            parts.append(f"跟进{summary['follow_up']}条")
        if summary.get("rejected"):
            parts.append(f"拒绝{summary['rejected']}条")
        console.print(f"\n[bold]本次: {', '.join(parts)}[/bold]")
        if summary.get("stop_reason"):
            console.print("[red]检测到平台风险信号，本次监测已安全停止[/red]")
    else:
        console.print(f"[bold cyan]═══ 持续监听模式 (间隔 {interval_min:g} 分钟) ═══[/bold cyan]\n")
        console.print("[dim]按 Ctrl+C 停止[/dim]\n")
        try:
            while True:
                try:
                    summary = monitor_and_send_resumes(config)
                    if summary.get("stop_reason"):
                        console.print("[red]检测到平台风险信号，持续监测已安全停止[/red]")
                        break
                except Exception as e:
                    console.print(f"[red]本轮监听出错: {e}[/red]")
                    console.print("[dim]将在下一轮重试...[/dim]")
                console.print(f"\n[dim]等待 {interval_min:g} 分钟后再次检查...[/dim]\n")
                import time
                time.sleep(interval_sec)
        except KeyboardInterrupt:
            console.print("\n[yellow]已停止监听[/yellow]")


@cli.command()
@click.option("--port", "-p", default=8686, help="服务端口（默认 8686）")
@click.option("--no-open", is_flag=True, help="不自动打开浏览器")
@click.pass_context
def web(ctx: click.Context, port: int, no_open: bool) -> None:
    """启动工作台，在当前终端里运行（按 Ctrl+C 停止）"""
    from careerflow.web.server import create_app, run_server, workbench_status

    url = f"http://127.0.0.1:{port}"
    if workbench_status(port):
        console.print(f"[green]✓[/green] CareerFlow 已经在运行：{url}")
        if not no_open:
            click.launch(url)
        return
    data_dir = ctx.obj["base_dir"] / "data"
    application = create_app(
        db_path=data_dir / "careerflow.db", config_path=ctx.obj["config_path"], data_dir=data_dir,
    )
    console.print(f"[bold cyan]CareerFlow 工作台[/bold cyan]  {url}")
    console.print(f"[dim]数据保存在 {data_dir}，按 Ctrl+C 停止[/dim]", soft_wrap=True)
    run_server(host="127.0.0.1", port=port, open_browser=not no_open, application=application)


def _start_in_background(config_path: Path, data_dir: Path, port: int) -> None:
    """Start the workbench so that it outlives this terminal, and wait until it answers."""
    from careerflow.logs import startup_log_path
    from careerflow.web.server import workbench_status

    output = startup_log_path(data_dir)
    output.parent.mkdir(parents=True, exist_ok=True)
    options = (
        {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW}
        if os.name == "nt" else {"start_new_session": True}
    )
    command = [
        sys.executable, "-m", "careerflow.main", "--config", str(config_path), "web", "--no-open", "--port", str(port),
    ]
    with open(output, "wb") as stream:
        process = subprocess.Popen(
            command, stdin=subprocess.DEVNULL, stdout=stream, stderr=subprocess.STDOUT, cwd=data_dir.parent,
            env={**os.environ, "PYTHONUTF8": "1"}, **options,
        )
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        if workbench_status(port):
            return
        if process.poll() is not None:
            break
        time.sleep(0.2)
    lines = output.read_text(encoding="utf-8", errors="replace").strip().splitlines()
    raise click.ClickException("\n".join(["工作台没有启动成功。", *lines[-6:], f"完整记录：{output}"]))


@cli.command()
@click.option("--port", "-p", default=8686, help="服务端口（默认 8686）")
@click.option("--skip-chrome", is_flag=True, help="不打开专用 Chrome，用默认浏览器显示工作台")
@click.option("--no-open", is_flag=True, help="只在后台启动，不打开任何窗口")
@click.pass_context
def start(ctx: click.Context, port: int, skip_chrome: bool, no_open: bool) -> None:
    """在后台启动工作台，并打开专用 Chrome"""
    from careerflow.browser import chrome
    from careerflow.browser.runtime import check_node_available
    from careerflow.collection.capabilities import configured_platform_order
    from careerflow.web.server import workbench_status

    config, url = ctx.obj["config"], f"http://127.0.0.1:{port}"
    if workbench_status(port):
        console.print("[green]✓[/green] 工作台已经在运行")
    else:
        _start_in_background(ctx.obj["config_path"], ctx.obj["base_dir"] / "data", port)
        console.print("[green]✓[/green] 工作台已启动")
    if not (node := check_node_available())["available"]:
        console.print(f"[yellow]![/yellow] 不能连接浏览器：{node['error']}。请从 https://nodejs.org 安装后重新启动。")
    if skip_chrome and not no_open:
        click.launch(url)
    elif not no_open:
        try:
            chrome.open_for_platforms(config, configured_platform_order(config))
            chrome.open_page(config, url)
            console.print("[green]✓[/green] 专用 Chrome 已打开，请在里面登录招聘平台")
        except chrome.ChromeError as exc:
            console.print(f"[yellow]![/yellow] {exc}")
            click.launch(url)
    console.print(f"工作台：{url}")
    console.print("[dim]需要停止时运行 careerflow stop[/dim]")


def _stop_workbench(port: int) -> bool:
    """Ask the workbench on this port to stop. Returns False when none is running."""
    from careerflow.web.server import workbench_status

    if not workbench_status(port):
        return False
    url = f"http://127.0.0.1:{port}"
    try:
        with httpx.Client(trust_env=False, timeout=5) as client:
            token = re.search(r'name="careerflow-csrf-token" content="([^"]+)"', client.get(url).text)
            response = client.post(f"{url}/api/shutdown", headers={"X-CareerFlow-Token": token[1] if token else ""})
    except httpx.HTTPError as exc:
        raise click.ClickException("工作台没有响应停止请求，请稍后再试。") from exc
    if response.status_code in {404, 405}:
        raise click.ClickException("正在运行的是旧版本，请先手动关闭它，再启动新版本。")
    if response.status_code != 200:
        try:
            message = response.json()["error"]
        except (ValueError, KeyError, TypeError):
            message = "工作台没有响应停止请求，请稍后再试。"
        raise click.ClickException(message)
    deadline = time.monotonic() + 15
    while workbench_status(port):
        if time.monotonic() > deadline:
            raise click.ClickException("工作台还没有退出，请稍后再试。")
        time.sleep(0.2)
    return True


@cli.command()
@click.option("--port", "-p", default=8686, help="服务端口（默认 8686）")
def stop(port: int) -> None:
    """停止工作台（有任务在运行时不会停止）"""
    if _stop_workbench(port):
        console.print("[green]✓[/green] 工作台已停止")
    else:
        console.print("工作台没有在运行")


@cli.command()
@click.argument("target", required=False, type=click.Path(path_type=Path))
@click.pass_context
def backup(ctx: click.Context, target: Path | None) -> None:
    """把岗位、设置和简历备份成一个文件（不含 API Key）"""
    from careerflow.backup import backup_name, create_backup

    data_dir = ctx.obj["base_dir"] / "data"
    if not (data_dir / "careerflow.db").is_file():
        raise click.ClickException(f"{ctx.obj['base_dir']} 里还没有数据，不需要备份。")
    target = target or data_dir / "backups" / backup_name()
    if target.is_dir():
        target = target / backup_name()
    if target.exists():
        raise click.ClickException(f"{target} 已经存在，请换一个文件名。")
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(create_backup(
        db_path=data_dir / "careerflow.db", config_path=ctx.obj["config_path"], data_dir=data_dir,
    ))
    target.chmod(0o600)
    console.print(f"[green]✓[/green] 已备份到 {target}", soft_wrap=True)


@cli.command()
@click.argument("source", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--port", "-p", default=8686, help="工作台端口（默认 8686）")
@click.option("--yes", is_flag=True, help="不再询问")
@click.pass_context
def restore(ctx: click.Context, source: Path, port: int, yes: bool) -> None:
    """用备份文件替换现在的数据（替换前会先保存一份）"""
    from careerflow.backup import BackupError, restore_backup
    from careerflow.web.server import workbench_status

    if workbench_status(port):
        raise click.ClickException("工作台正在运行，请先运行 careerflow stop。")
    data_dir = ctx.obj["base_dir"] / "data"
    if not yes:
        click.confirm(f"将用备份替换 {data_dir} 里的数据，确定吗？", abort=True)
    try:
        kept = restore_backup(
            source, db_path=data_dir / "careerflow.db", config_path=ctx.obj["config_path"], data_dir=data_dir,
        )
    except BackupError as exc:
        raise click.ClickException(str(exc)) from exc
    console.print("[green]✓[/green] 已恢复。如果换了电脑，请在系统配置里重新填写 API Key。")
    console.print(f"[dim]替换前的数据保存在 {kept}[/dim]", soft_wrap=True)


if __name__ == "__main__":
    cli()
