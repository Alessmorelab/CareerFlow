from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from io import BytesIO
from threading import Barrier

import httpx
from openpyxl import load_workbook
import pytest

from careerflow import cities
from careerflow.config import save_config
from careerflow.db import (
    add_history, get_db, insert_job, query_jobs, reject_jobs, restore_jobs, soft_delete_jobs,
    update_job_score, update_job_status,
)
from careerflow.job_export import EXPORT_COLUMNS, build_xlsx
from careerflow.job_filters import city_match_clause
from careerflow.web import server
from contract_support import job


def test_recycle_bin_preserves_status_and_ignores_stale_mutation(tmp_path):
    with closing(get_db(tmp_path / "fixture.db")) as db:
        insert_job(db, job("fixture"))
        update_job_status(db, "fixture", "approved")
        assert soft_delete_jobs(db, ["fixture"], confirmed=True)["affected_count"] == 1
        assert query_jobs(db, deleted="active")[1] == 0
        update_job_status(db, "fixture", "sent")
        rows, total = query_jobs(db, deleted="only")
        assert total == 1 and rows[0]["status"] == "approved" and rows[0]["deleted_at"]
        assert restore_jobs(db, ["fixture"], confirmed=True)["affected_count"] == 1
        rows, total = query_jobs(db, deleted="active")
        assert total == 1 and rows[0]["status"] == "approved" and rows[0]["deleted_at"] is None


def test_rejection_optimistic_check_leaves_batch_untouched_when_status_is_stale(tmp_path):
    with closing(get_db(tmp_path / "fixture.db")) as db:
        for job_id in ("first", "second"):
            insert_job(db, job(job_id))
            update_job_status(db, job_id, "ready")
        update_job_status(db, "second", "approved")
        result = reject_jobs(db, ["first", "second"], expected_statuses={"first": "ready", "second": "ready"})
        assert result == {"affected_count": 0, "invalid_ids": ["second"]}
        assert not db.in_transaction
        assert dict(db.execute("SELECT id, status FROM jobs").fetchall()) == {"first": "ready", "second": "approved"}
        assert db.execute("SELECT COUNT(*) FROM history").fetchone()[0] == 0
        result = reject_jobs(db, ["first", "second"], expected_statuses={"first": "ready", "second": "approved"})
        assert result == {"affected_count": 2, "invalid_ids": []}
        assert db.execute("SELECT COUNT(*) FROM history WHERE action='rejected'").fetchone()[0] == 2


def test_reject_jobs_rolls_back_status_and_history_on_a_partial_write(tmp_path):
    with closing(get_db(tmp_path / "fixture.db")) as db:
        for job_id in ("first", "second"):
            insert_job(db, job(job_id))
            update_job_status(db, job_id, "ready")
        db.execute("""CREATE TRIGGER fixture_history_failure BEFORE INSERT ON history
                   WHEN NEW.job_id = 'second' BEGIN SELECT RAISE(ABORT, 'fixture failure'); END""")
        assert reject_jobs(db, ["first", "second"])["affected_count"] == 0
        assert not db.in_transaction
        assert {row[0] for row in db.execute("SELECT status FROM jobs")} == {"ready"}
        assert db.execute("SELECT COUNT(*) FROM history").fetchone()[0] == 0


SALARIES = [
    ("k", "9K", "在线", 9.0, 9.0, 0), ("currency", "12000元/月", "3日内活跃", 12.0, 12.0, 3),
    ("thousands", "13-14千", "本周活跃", 13.0, 14.0, 7), ("range-k", "15k-25k·14薪", "本月活跃", 15.0, 25.0, 30),
    ("monthly", "2万/月", "近半年活跃", 20.0, 20.0, 180), ("annual", "30万/年", "刚刚活跃", 25.0, 25.0, 0),
    ("daily", "200-300元/天", "", 4.35, 6.525, None), ("unknown", "面议", "未知", None, None, None),
]


@pytest.mark.contract_pending
def test_salary_and_activity_columns_backfill_legacy_jobs_and_have_indexes(tmp_path):
    path = tmp_path / "legacy.db"
    columns = ("salary_min_k", "salary_max_k", "hr_active_days")
    with closing(get_db(path)) as db:
        existing = {row[1] for row in db.execute("PRAGMA table_info(jobs)")}
        with db:
            db.execute("PRAGMA user_version=0")
            for column in columns:
                if column in existing:
                    db.execute(f"DROP INDEX IF EXISTS idx_jobs_{column}")
                    db.execute(f"ALTER TABLE jobs DROP COLUMN {column}")
            db.executemany("INSERT INTO jobs (id, title, company, salary, hr_active) VALUES (?, 'Role', 'Company', ?, ?)",
                           [(job_id, salary, activity) for job_id, salary, activity, *_ in SALARIES])
    with closing(get_db(path)) as db:
        indexes = {row[1] for row in db.execute("PRAGMA index_list(jobs)")}
        assert {f"idx_jobs_{name}" for name in columns} <= indexes
        for job_id, _, _, low, high, activity in SALARIES:
            row = db.execute("SELECT salary_min_k, salary_max_k, hr_active_days FROM jobs WHERE id=?", (job_id,)).fetchone()
            assert tuple(row) == (pytest.approx(low) if low is not None else None,
                                  pytest.approx(high) if high is not None else None, activity)


@pytest.mark.contract_pending
@pytest.mark.parametrize("path", ["/api/jobs", "/api/jobs/search"])
def test_salary_and_activity_api_filtering_and_numeric_sorting(web, path):
    with closing(get_db(web.db_path)) as db:
        for job_id, salary, activity, *_ in SALARIES:
            insert_job(db, job(job_id, salary=salary, hr_active=activity))

    def ids(query):
        response = web.request(f"{path}?{query}")
        assert response.status == 200
        data = response.json()
        rows = data if isinstance(data, list) else data["items"]
        return [row["id"] for row in rows]

    ordered = ["daily", "k", "currency", "thousands", "range-k", "monthly", "annual"]
    assert ids("sort_by=salary_min_k&sort_order=asc") == [*ordered, "unknown"]
    assert ids("sort_by=salary_min_k&sort_order=desc") == [*reversed(ordered), "unknown"]
    assert ids("salary_min_k=11&salary_max_k=18&hr_active_max_days=3&sort_by=salary_max_k") == ["currency"]


@pytest.mark.contract_pending
@pytest.mark.parametrize("city", ["港_区", "新%城", r"河\北", "O'城"])
def test_city_matching_treats_sql_pattern_characters_as_literal(tmp_path, city):
    with closing(get_db(tmp_path / "fixture.db")) as db:
        fixtures = {"whole": city, "district": f"{city}·高新区", "nearby": "港A区·高新区",
                    "other": "新旧城·新区", "same_prefix": f"{city}新区", "no-slash": "河北·新区"}
        for job_id, label in fixtures.items():
            insert_job(db, job(job_id, city=label))
        clause, params = city_match_clause([city])
        assert {row[0] for row in db.execute(f"SELECT id FROM jobs WHERE {clause}", params)} == {"whole", "district"}


@pytest.mark.contract_pending
def test_export_omits_blocked_companies_in_filtered_export(web):
    save_config({"profile": {"blocked_companies": ["外包商"]}}, web.config_path)
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("keep", company="示例科技"))
        insert_job(db, job("exclude", company="示例外包商"))
    response = web.request("/api/jobs/export", "POST", payload={"format": "xlsx", "scope": "all"})
    assert response.status == 200
    with closing(load_workbook(BytesIO(response.body))) as workbook:
        values = list(workbook.active.values)
    companies = [row[values[0].index("公司")] for row in values[1:]]
    assert companies == ["示例科技"]
    assert response.headers["x-exported-count"] == "1"


@pytest.mark.parametrize("url,linked", [
    ("https://jobs.example/role", True), ("http://jobs.example/role", True),
    pytest.param("file:///synthetic-path", False, marks=pytest.mark.contract_pending),
    pytest.param("ftp://jobs.example/role", False, marks=pytest.mark.contract_pending),
])
def test_xlsx_links_only_use_expected_url_protocols(url, linked):
    data = build_xlsx([job("fixture", url=url)])
    index = next(i for i, (_, key) in enumerate(EXPORT_COLUMNS, start=1) if key == "url")
    with closing(load_workbook(BytesIO(data))) as workbook:
        cell = workbook.active.cell(2, index)
        assert cell.value == url
        assert (cell.hyperlink.target if cell.hyperlink else None) == (url if linked else None)


@pytest.mark.contract_pending
def test_database_connection_uses_required_safety_pragmas(tmp_path):
    with closing(get_db(tmp_path / "fixture.db")) as db:
        assert db.execute("PRAGMA busy_timeout").fetchone()[0] == 10_000
        assert db.execute("PRAGMA foreign_keys").fetchone()[0] == 1


def test_parallel_job_scores_and_history_writes_preserve_all_rows(tmp_path):
    path = tmp_path / "fixture.db"
    count = 8
    barrier = Barrier(count, timeout=5)
    with closing(get_db(path)) as db:
        for index in range(count):
            insert_job(db, job(f"fixture-{index}"))

    def worker(index):
        job_id = f"fixture-{index}"
        with closing(get_db(path)) as db:
            barrier.wait()
            for _ in range(4):
                update_job_score(db, job_id, 80 + index, "test score")
                add_history(db, job_id, "scored")
                assert query_jobs(db)[1] == count

    with ThreadPoolExecutor(max_workers=count) as pool:
        list(pool.map(worker, range(count)))
    with closing(get_db(path)) as db:
        assert db.execute("SELECT COUNT(*) FROM jobs WHERE score >= 80").fetchone()[0] == count
        assert db.execute("SELECT COUNT(*) FROM history WHERE action='scored'").fetchone()[0] == count * 4


@pytest.mark.parametrize("bad_json", [False, True])
def test_failed_city_refresh_preserves_previous_lookup(web, monkeypatch, bad_json):
    path = web.data_dir / "cities.cache.json"
    before = web.request("/api/cities").json()["cities"]
    original = path.read_bytes() if path.exists() else None

    def fetch(url, **kwargs):
        if bad_json:
            return httpx.Response(200, json={"unexpected": []}, request=httpx.Request("GET", url))
        raise httpx.ConnectError("synthetic upstream error")

    monkeypatch.setattr(cities.httpx, "get", fetch)
    result = web.request("/api/cities/refresh", "POST")
    assert result.status == 502
    assert result.json()["error"]
    assert (path.read_bytes() if path.exists() else None) == original
    assert web.request("/api/cities").json()["cities"] == before


def test_resume_upload_read_delete_round_trip_updates_configuration(web):
    response = web.upload("fixture.md", b"# Resume\n\nSynthetic job history.\n")
    assert response.status == 200
    uploaded = web.request("/api/resume").json()
    assert "Synthetic job history" in uploaded["content"]
    assert web.request("/api/resume", "DELETE").status == 200
    assert web.request("/api/resume").json() is None
    from careerflow.config import load_config

    assert not load_config(web.config_path)["profile"]["resume_path"]


@pytest.mark.contract_pending
@pytest.mark.parametrize("endpoint", [
    "/api/jobs/soft-delete", "/api/jobs/restore", "/api/jobs/status", "/api/jobs/manual-sent",
    "/api/jobs/permanent-delete", "/api/jobs/export", "/api/workbench/deliver", "/api/workbench/reject",
])
def test_batch_api_rejects_over_limit_before_mutating_jobs(web, endpoint):
    payload = {"job_ids": [f"fixture-{i}" for i in range(1001)], "confirmed": True, "status": "rejected",
               "scope": "selected", "direct_send": True}
    response = web.request(endpoint, "POST", payload=payload)
    assert response.status == 400
    assert response.json()["error"]


@pytest.mark.contract_pending
def test_recycle_batch_reports_protected_and_missing_jobs_while_deleting_eligible_jobs(web):
    with closing(get_db(web.db_path)) as db:
        insert_job(db, job("eligible"))
        insert_job(db, job("protected"))
        update_job_status(db, "protected", "sent")
        add_history(db, "protected", "sent")
    response = web.request("/api/jobs/soft-delete", "POST", payload={
        "job_ids": ["eligible", "protected", "missing"], "confirmed": True,
    })
    assert response.status == 200
    result = response.json()
    assert result["affected_count"] == 1
    assert result["not_found"] == ["missing"]
    assert "protected" in str(result["blocked"])
    with closing(get_db(web.db_path)) as db:
        rows, total = query_jobs(db, deleted="only")
    assert total == 1 and rows[0]["id"] == "eligible"


def test_server_preserves_wsgi_entry_point():
    from bottle import Bottle

    assert isinstance(server.app, Bottle)
