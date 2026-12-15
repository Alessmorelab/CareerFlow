"""Strict read-only platform contracts, including tests that fail before registration."""

import csv
import io
import json
from contextlib import closing
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import Mock

import pytest
from qa_offline import offline_app_fixture  # noqa: F401

from careerflow.collection.capabilities import PLATFORM_CAPABILITIES
from careerflow.collection.models import JobCandidate, PlatformCollectionResult
from careerflow.collection.orchestrator import CollectionOrchestrator
from careerflow.collection.registry import CollectorRegistry
from careerflow.db import get_db, insert_job, update_job_status
from careerflow.job_export import export_jobs
from careerflow.web.preflight import collect_preflight_checks

pytestmark = pytest.mark.usefixtures("offline_app")
PLATFORM = "shixiseng"
JOB = JobCandidate(
    platform=PLATFORM,
    source_job_id="inn_synthetic_qa_1",
    title="数据实习生",
    company="示例公司",
    city="上海",
    salary="150-200元/天",
    education="本科",
    experience="每周4天",
    jd="参与数据清洗和指标分析，维护产品数据报表。",
    company_industry="软件",
    company_size="50-150人",
    url="https://www.shixiseng.com/intern/inn_synthetic_qa_1",
)


def options():
    return {
        "platform_order": [PLATFORM],
        "auto_score": False,
        "platforms": {PLATFORM: {"keywords": ["数据"], "cities": ["上海"], "max_pages": 1}},
    }


@pytest.fixture
def db(offline_app):
    service, _ = offline_app
    with closing(get_db(service.db_path)) as conn:
        insert_job(conn, JOB.as_job_record())
        yield conn


def test_registered_collector(tmp_path):
    registry = CollectionOrchestrator({}, db_path=tmp_path / "jobs.db").registry
    assert PLATFORM in registry.platforms()
    assert callable(registry.get(PLATFORM).collect)


def test_read_only_capabilities():
    assert PLATFORM_CAPABILITIES[PLATFORM] == {"collect", "score"}


def test_dispatch_and_deduplicate_with_platform_identity(tmp_path):
    path = tmp_path / "jobs.db"
    requests = []

    class Collector:
        def collect(self, request, hooks):
            requests.append(request)
            for _ in range(2):
                if hooks.on_list_candidate(JOB):
                    hooks.on_candidate(JOB)
            return PlatformCollectionResult(PLATFORM, "completed", "search_exhausted", "结束")

    with closing(get_db(path)) as conn:
        insert_job(conn, replace(JOB, platform="boss", url="https://boss.example/1").as_job_record())
        runs = [
            CollectionOrchestrator({}, db_path=path, registry=CollectorRegistry({PLATFORM: Collector})).run(options())
            for _ in range(2)
        ]
        assert [req.platform for req in requests] == [PLATFORM, PLATFORM]
        assert all(req.cities == ["上海"] and req.keywords == ["数据"] for req in requests)
        assert [run["collected_job_ids"] for run in runs] == [["shixiseng:inn_synthetic_qa_1"], []]
        assert [run["results"][0]["counts"]["duplicate"] for run in runs] == [1, 2]
        assert conn.execute("SELECT count(*) FROM jobs").fetchone()[0] == 2
        row = conn.execute("SELECT * FROM jobs WHERE id=?", (JOB.storage_id,)).fetchone()
        for field in ("source_platform", "source_job_id", "jd", "city", "education", "salary", "company_industry"):
            assert row[field] == JOB.as_job_record()[field]


@pytest.mark.parametrize("route", ["deliver", "greetings"])
def test_automatic_actions_denied_before_scheduling(offline_app, db, monkeypatch, route):
    service, post = offline_app
    update_job_status(db, JOB.storage_id, "approved")
    monkeypatch.setattr("careerflow.ai.greeter.greeting_config_error", lambda *_: None)
    status, body = post(f"/api/workbench/{route}", {"job_ids": [JOB.storage_id]})
    assert status == 403 and body["error"], body
    service.task_runner.start.assert_not_called()
    assert db.execute("SELECT status FROM jobs").fetchone()[0] == "approved"


def test_manual_send_record_only(offline_app, db):
    service, post = offline_app
    status, body = post("/api/jobs/manual-sent", {"job_ids": [JOB.storage_id], "confirmed": True})
    assert status == 200 and body["affected_count"] == 1, body
    assert db.execute("SELECT status FROM jobs").fetchone()[0] == "sent"
    history = db.execute("SELECT action FROM history WHERE job_id=?", (JOB.storage_id,))
    assert [row[0] for row in history] == ["manual_sent"]
    service.task_runner.start.assert_not_called()


def test_export_platform_filter_and_label(db):
    insert_job(db, replace(JOB, platform="boss", source_job_id="other").as_job_record())
    content, _, _ = export_jobs(db, format="csv", scope="filtered", filters={"platform": [PLATFORM]})
    (row,) = csv.DictReader(io.StringIO(content.decode("utf-8-sig")))
    assert row["岗位 ID"] == JOB.storage_id
    assert row["来源平台"] == "实习僧"


def test_city_and_education_are_searchable_independently_of_platform_label(db):
    insert_job(db, replace(JOB, source_job_id="other-city", city="杭州").as_job_record())
    insert_job(db, replace(JOB, source_job_id="other-degree", education="硕士").as_job_record())
    content, _, _ = export_jobs(db, format="csv", scope="filtered", filters={"city": ["上海"], "education": ["本科"]})
    (row,) = csv.DictReader(io.StringIO(content.decode("utf-8-sig")))
    assert (row["岗位 ID"], row["城市"], row["学历要求"]) == (JOB.storage_id, "上海", "本科")


def test_collect_preflight_without_ai_or_boss(monkeypatch):
    ai = Mock(return_value=[])
    monkeypatch.setattr("careerflow.web.preflight.check_ai_connection", ai)
    diagnostics = {
        "runtime": True,
        "chrome": True,
        "shixiseng_tab": {"url": JOB.url},
        "shixiseng_page": {"status": "ready"},
    }
    monkeypatch.setattr("careerflow.web.preflight.run_browser_diagnostics", lambda *_: diagnostics)
    checks = collect_preflight_checks("collect", {}, options())
    ai.assert_not_called()
    assert not [c for c in checks if c["status"] == "error" or c["id"].startswith("boss_")]
    assert any(PLATFORM in str(c) or "实习僧" in str(c) for c in checks)


# Provisional browser injection follows the existing Liepin collector contract.
# Keep the platform-specific page adapter here, separate from orchestration assertions.
def page_collector(card, detail, monkeypatch):
    from careerflow.collection.platforms import shixiseng

    monkeypatch.setattr("careerflow.throttle.SendWindowChecker.is_active", lambda *_: True)
    monkeypatch.setattr(shixiseng, "should_take_day_off", lambda *_: False, raising=False)

    def evaluate(target, script):
        if script == shixiseng.JS_EXTRACT_LIST:
            return json.dumps({"status": "ready", "jobs": [card]})
        assert script == shixiseng.JS_EXTRACT_DETAIL
        return json.dumps({"status": "ready", **detail})

    browser = SimpleNamespace(
        new_tab=lambda url, **kw: url,
        close_tab=lambda target: True,
        evaluate=evaluate,
        wait_for_load=lambda *a, **kw: True,
        scroll=lambda *a, **kw: True,
        navigate_action=None,
    )
    return shixiseng.ShixisengCollector(browser=browser, sleep=lambda _: None)


@pytest.mark.parametrize("legacy", [False, True], ids=["retain-detail", "backfill-old-card"])
def test_detail_enrichment_and_city_attribution(tmp_path, legacy, monkeypatch):
    path = tmp_path / "jobs.db"
    card = {"source_job_id": JOB.source_job_id, "title": JOB.title, "company": JOB.company, "url": JOB.url}
    detail = {
        **card,
        "city": "上海",
        "jd": JOB.jd,
        "education": "本科",
        "salary": JOB.salary,
        "company_industry": JOB.company_industry,
        "company_size": JOB.company_size,
    }
    collector = page_collector(card, detail, monkeypatch)
    with closing(get_db(path)) as conn:
        if legacy:
            insert_job(
                conn, replace(JOB, jd="", education="", salary="", company_industry="", company_size="").as_job_record()
            )
        run = CollectionOrchestrator({}, db_path=path, registry=CollectorRegistry({PLATFORM: lambda: collector}))
        result = run.run(options())
        assert result["collected_job_ids"] == ([] if legacy else [JOB.storage_id]), result
        (row,) = conn.execute("SELECT * FROM jobs")
        assert row["id"] == JOB.storage_id
        for field in ("city", "education", "jd", "salary", "company_size", "company_industry"):
            assert row[field] == detail[field]
