from contextlib import closing, contextmanager
from datetime import datetime, timedelta
import sys
from threading import Barrier, Event

import pytest

from careerflow import db as db_module
from careerflow.ai import greeter, scorer
from careerflow.collection.orchestrator import CollectionOrchestrator
from careerflow.config import save_config
from careerflow.db import add_history, get_active_platform_safety_lock, get_db, insert_job, update_job_greeting, update_job_status
from careerflow.executor import monitor, sender
from careerflow.scoring_run_store import get_scoring_run
from careerflow.throttle import ProgressiveBackoff
from careerflow.web import tasks
from contract_support import job


@pytest.fixture
def queue(tmp_path):
    path = tmp_path / "jobs.db"
    with closing(get_db(path)) as db:
        for index in range(4):
            job_id = f"fixture-{index}"
            insert_job(db, job(job_id))
            update_job_greeting(db, job_id, "您好，期待沟通")
            db.execute("UPDATE jobs SET status='ready' WHERE id=?", (job_id,))
        db.commit()
    return path


@pytest.mark.parametrize("reason", ["captcha", "rate_limit", "blocked"])
def test_delivery_risk_opens_circuit_and_blocks_the_next_batch(monkeypatch, queue, reason):
    attempts = []

    def result(job, greeting, config):
        attempts.append(job["id"])
        return {"success": False, "error": reason}, None

    monkeypatch.setattr(sender, "_send_greeting_once", result)
    config = {"throttle": {"send_windows": [], "day_off_probability": 0}}
    assert sender.send_greetings(config, db_path=queue) == 0
    assert len(attempts) == 1
    assert config["_workbench_send_report"]["stop_reason"] == reason
    with closing(get_db(queue)) as db:
        assert get_active_platform_safety_lock(db)["reason"] == reason
        assert db.execute("SELECT COUNT(*) FROM jobs WHERE status='ready'").fetchone()[0] == 3

    assert sender.send_greetings(config, db_path=queue) == 0
    assert len(attempts) == 1
    assert config["_workbench_send_report"]["stop_reason"] == "persistent_risk_lock"


def test_consecutive_delivery_failures_back_off_and_stop_before_fourth_attempt(monkeypatch, queue):
    attempts = []
    waits = []

    def result(job, greeting, config):
        attempts.append(job["id"])
        return {"success": False, "error": "fixture_failure"}, None

    monkeypatch.setattr(sender, "_send_greeting_once", result)
    monkeypatch.setattr(sender, "_sleep_or_stop", lambda seconds, event: waits.append(seconds) or False)
    monkeypatch.setattr(sender.RequestThrottle, "wait", lambda self, event: False)
    config = {"throttle": {"send_windows": [], "day_off_probability": 0}}
    assert sender.send_greetings(config, db_path=queue) == 0
    report = config["_workbench_send_report"]
    assert report["stop_reason"] == "consecutive_errors"
    assert report["failed_count"] == len(set(attempts)) == 3
    assert waits == [60, 120]
    with closing(get_db(queue)) as db:
        assert get_active_platform_safety_lock(db)["reason"] == "consecutive_errors"

    backoff = ProgressiveBackoff()
    assert [backoff.record_error() for _ in range(3)] == [60, 120, 1800]
    assert backoff.should_pause_long
    backoff.record_success()
    assert not backoff.should_pause_long
    assert backoff.record_error() == 60


def test_delivery_stop_does_not_write_a_send_error(monkeypatch, queue):
    stop = Event()

    def result(job, greeting, config):
        assert config["_workbench_stop_event"] is stop
        stop.set()
        return {"success": False, "error": "stopped"}, None

    monkeypatch.setattr(sender, "_send_greeting_once", result)
    config = {"_workbench_stop_event": stop, "throttle": {"send_windows": [], "day_off_probability": 0}}
    assert sender.send_greetings(config, db_path=queue) == 0
    assert config["_workbench_send_report"]["stop_reason"] == "stopped"
    assert config["_workbench_send_report"]["failed_count"] == 0
    with closing(get_db(queue)) as db:
        assert db.execute("SELECT DISTINCT status FROM jobs").fetchone()[0] == "ready"
        assert db.execute("SELECT COUNT(*) FROM history WHERE action='error'").fetchone()[0] == 0
        assert get_active_platform_safety_lock(db) is None


@pytest.mark.contract_pending
def test_delivery_does_not_adopt_or_close_a_preexisting_chat_tab(monkeypatch, fake_browser):
    existing = fake_browser.new_tab("https://jobs.example/web/geek/chat")
    worker = fake_browser.new_tab("https://jobs.example/job/fixture")
    opened = fake_browser.new_tab("https://jobs.example/web/geek/chat")
    old = {existing}
    monkeypatch.setattr(sender, "evaluate", fake_browser.evaluate)
    monkeypatch.setattr(sender, "get_page_targets", fake_browser.list_tabs)
    monkeypatch.setattr(sender, "_chat_target_matches_job", lambda target, job: True)
    monkeypatch.setattr(sender, "_sleep_or_stop", lambda seconds, event: False)
    monkeypatch.setattr(sender, "close_tab", fake_browser.close_tab)
    result = sender._wait_for_chat_page(worker, Event(), attempts=1, job=job("fixture"), excluded_target_ids=old)
    assert result["success"]
    adopted = sender._adopt_chat_target(worker, result)
    fake_browser.close_tab(adopted)
    assert adopted == opened
    assert existing in fake_browser.targets and existing not in fake_browser.closed


@pytest.mark.parametrize("cancel", [False, True], ids=["exception", "stop"])
def test_workbench_runner_releases_deadline_and_browser_ownership(monkeypatch, web, cancel):
    started = Event()
    released = Event()
    canceled = []

    class Deadline:
        def __init__(self, delay, callback, args):
            assert delay > 0

        def start(self):
            pass

        def cancel(self):
            canceled.append(True)

    @contextmanager
    def browser_ownership():
        released.clear()
        try:
            yield
        finally:
            released.set()

    def executor(task, config):
        started.set()
        if cancel:
            assert task.stop_requested.wait(3)
        raise RuntimeError("synthetic worker interruption")

    monkeypatch.setattr(tasks, "Timer", Deadline)
    monkeypatch.setattr(tasks, "browser_execution", browser_ownership)
    monkeypatch.setattr(tasks, "_deadline_from_config", lambda mode, config: datetime.now() + timedelta(hours=1))
    runner = web.runner
    runner._executors["full"] = executor
    active = runner.start("full", {})
    assert started.wait(3)
    if cancel:
        runner.stop(active["id"])
    runner.wait(timeout=3)
    status = runner.status()
    assert status["active"] is None
    assert status["last_task"]["status"] == ("stopped" if cancel else "failed")
    if cancel:
        assert status["last_task"]["error"] is None
    assert released.is_set() and canceled == [True]
    runner._executors["full"] = lambda task, config: None
    runner.start("full", {})
    runner.wait(timeout=3)
    assert runner.status()["last_task"]["status"] == "completed"
    assert released.is_set() and canceled == [True, True]


@pytest.mark.parametrize("platform", ["zhilian", "51job", "liepin", "shixiseng"])
def test_readonly_platform_cannot_auto_deliver_but_can_record_a_manual_send(web, platform):
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("fixture", source_platform=platform))
    deliver = web.request("/api/workbench/deliver", "POST", payload={"job_ids": ["fixture"], "direct_send": True})
    assert deliver.status in {400, 403}
    assert deliver.json()["error"]
    sent = web.request("/api/jobs/manual-sent", "POST", payload={"job_ids": ["fixture"], "confirmed": True})
    assert sent.status == 200
    with closing(get_db(web.db_path)) as db:
        assert db.execute("SELECT status FROM jobs WHERE id='fixture'").fetchone()[0] == "sent"
        assert db.execute("SELECT action FROM history WHERE job_id='fixture'").fetchone()[0] == "manual_sent"


@pytest.mark.contract_pending
@pytest.mark.parametrize("platform", ["zhilian", "51job", "liepin", "shixiseng"])
def test_readonly_platform_reply_route_rejects_unsupported_action(web, platform):
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("fixture", source_platform=platform))
        add_history(db, "fixture", "reply_pending", "synthetic reply")
        history_id = db.execute("SELECT id FROM history").fetchone()[0]
    response = web.request(f"/api/history/{history_id}/reply", "POST", payload={"message": "您好"})
    assert response.status in {400, 403}
    assert response.json()["error"]


@pytest.mark.parametrize("platform", ["zhilian", "51job", "liepin", "shixiseng"])
def test_readonly_platform_chat_route_does_not_open_a_browser(web, platform, monkeypatch):
    def no_browser(*args, **kwargs):
        pytest.fail("collection-only job must not open a chat tab")

    monkeypatch.setattr(monitor, "_open_conversation_from_chat_list", no_browser)
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("fixture", source_platform=platform))
        add_history(db, "fixture", "reply_pending", "synthetic reply")
        history_id = db.execute("SELECT id FROM history").fetchone()[0]
    response = web.request(f"/api/history/{history_id}/open-chat", "POST")
    assert response.status in {400, 403}
    assert response.json()["error"]


@pytest.mark.contract_pending
def test_concurrent_scoring_resumes_only_unfinished_jobs_and_preserves_total(web, monkeypatch):
    resume = web.data_dir / "fixture.md"
    resume.parent.mkdir(parents=True, exist_ok=True)
    resume.write_text("# Synthetic resume", encoding="utf-8")
    save_config({"profile": {"resume_path": str(resume)}, "ai": {"scoring_concurrency": 2}}, web.config_path)
    with closing(get_db(web.db_path)) as db:
        for job_id in ("completed-first", "pause-and-retry"):
            insert_job(db, job(job_id))

    first_pass = Barrier(2, timeout=5)
    initial_write_finished = Event()
    calls = []
    result = scorer.ScoreResult(
        score=85, raw_score=85, reason="synthetic valid result", components={}, caps=(),
        summary_reason="fixture", missing="", structured=False, role_summary="", component_evidence={},
        hard_gaps=(), reviewed=False,
    )

    def provider(job, resume_text, config, max_attempts):
        job_id = job["id"]
        calls.append(job_id)
        if calls.count(job_id) == 1:
            first_pass.wait()
            if job_id == "pause-and-retry":
                assert initial_write_finished.wait(5)
                return scorer.ScoreOutcome(pause_reason="synthetic quota pause")
        return scorer.ScoreOutcome(result=result)

    def score_written(conn, job_id, status, **kwargs):
        update_job_status(conn, job_id, status, **kwargs)
        if job_id == "completed-first" and status == "ready":
            initial_write_finished.set()

    monkeypatch.setattr(scorer, "get_db", lambda *args, **kwargs: get_db(web.db_path))
    monkeypatch.setattr(db_module, "DB_PATH", web.db_path)
    monkeypatch.setattr(scorer, "_load_resume", lambda config: "synthetic resume")
    monkeypatch.setattr(scorer, "quick_score", lambda job, config: (80, "pass"))
    monkeypatch.setattr(scorer, "_score_job_with_ai", provider)
    monkeypatch.setattr(scorer, "update_job_status", score_written)
    monkeypatch.setattr(web.service, "_preflight_messages", lambda *args, **kwargs: [])
    web.runner._executors["score"] = web.service._execute_score
    started = web.request("/api/scoring/start", "POST", payload={"scope": "pending"})
    assert started.status == 200, started.body
    run_id = started.json()["run"]["id"]
    web.runner.wait(timeout=8)
    run = get_scoring_run(web.db_path, run_id)
    assert run["status"] == "paused"
    assert run["remaining_job_ids"] == ["pause-and-retry"]

    resumed = web.request(f"/api/scoring/runs/{run_id}/resume", "POST", payload={})
    assert resumed.status == 200, resumed.body
    web.runner.wait(timeout=8)
    run = get_scoring_run(web.db_path, run_id)
    assert run["status"] == "completed"
    assert run["remaining_job_ids"] == []
    assert calls.count("completed-first") == 1
    assert calls.count("pause-and-retry") == 2
    with closing(get_db(web.db_path)) as db:
        count = db.execute("SELECT COUNT(*) FROM jobs WHERE status='ready' AND score=85").fetchone()[0]
    progress = run["progress"]
    assert progress.get("ai_completed", progress.get("completed")) == count == 2


@pytest.mark.contract_pending
def test_full_workflow_requires_confirmation_and_publishes_stage_transitions(web, monkeypatch, fake_browser):
    options = {"_collection_options": {}, "throttle": {"send_windows": [], "day_off_probability": 0},
               "monitor": {"initial_cooldown_minutes": 0}}
    save_config({"throttle": options["throttle"], "monitor": options["monitor"]}, web.config_path)
    snapshots = []
    waiting = Event()
    original_log = web.service._log

    def log(task, line):
        original_log(task, line)
        if task.context.get("waiting_confirmation"):
            waiting.set()

    def capture():
        active = web.runner.status()["active"]
        snapshots.append((active.get("stage"), active["progress"].get("current")))

    def collect(orchestrator, settings):
        assert settings["auto_score"] is True
        capture()
        with closing(get_db(web.db_path)) as db:
            insert_job(db, job("confirmed"))
            update_job_status(db, "confirmed", "ready")
            db_module.update_job_score(db, "confirmed", 85, "synthetic score")
        for completed in (0, 1):
            orchestrator.config["_workbench_score_progress"]({
                "completed": completed, "total": 1, "scored": completed, "filtered": 0, "failed": 0,
            })
            capture()
        return {"status": "completed", "collected_job_ids": ["confirmed"]}

    def greet(config, db_path):
        capture()
        assert config["_workbench_job_ids"] == ["confirmed"]
        with closing(get_db(db_path)) as db:
            assert db.execute("SELECT status FROM jobs WHERE id='confirmed'").fetchone()[0] == "approved"
            update_job_greeting(db, "confirmed", "您好")
        return 1

    def send(job, greeting, config):
        capture()
        target = fake_browser.new_tab(job["url"])
        fake_browser.send(target, greeting)
        fake_browser.close_tab(target)
        return {"success": True}, None

    def observe(config):
        capture()
        config["_workbench_stop_event"].set()
        return {}

    workflow = sys.modules[web.service._execute_monitor.__module__]
    monkeypatch.setattr(web.service, "_log", log)
    monkeypatch.setattr(CollectionOrchestrator, "run", collect)
    monkeypatch.setattr(greeter, "generate_greetings", greet)
    monkeypatch.setattr(sender, "_send_greeting_once", send)
    monitor_source = workflow if hasattr(workflow, "monitor_and_send_resumes") else monitor
    monkeypatch.setattr(monitor_source, "monitor_and_send_resumes", observe)
    web.runner._executors["full"] = web.service._execute_full

    task = web.runner.start("full", options)
    try:
        assert waiting.wait(3), web.runner.status()
        assert fake_browser.sent == []
        response = web.request("/api/workbench/deliver", "POST", payload={"job_ids": ["confirmed"]})
        assert response.status == 200, response.body
        web.runner.wait(timeout=3)
        assert web.runner.status()["active"] is None
        assert [stage for stage, current in snapshots] == [
            "collecting", "scoring", "scoring", "greeting", "delivering", "monitoring",
        ]
        assert [current for stage, current in snapshots if stage == "scoring"] == [0, 1]
        assert [text for _, text in fake_browser.sent] == ["您好"]
        with closing(get_db(web.db_path)) as db:
            assert db.execute("SELECT status FROM jobs WHERE id='confirmed'").fetchone()[0] == "sent"
    finally:
        if web.runner.status()["active"]:
            web.runner.stop(task["id"])
            web.runner.wait(timeout=3)
