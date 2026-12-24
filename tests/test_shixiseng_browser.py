"""Test the default Chrome path without connecting to a real recruitment account."""

import json
import shutil
import subprocess
from threading import Event
from unittest.mock import patch

import pytest
from contract_support import job as fixture_job

from careerflow.ai.prefilter import quick_score
from careerflow.ai.scorer import _build_scoring_prompt
from careerflow.collection.base import CollectionError, CollectorHooks
from careerflow.collection.models import PlatformCollectionRequest
from careerflow.collection.orchestrator import CollectionOrchestrator
from careerflow.collection.platforms.shixiseng_browser import (
    CLICK_NEXT_RESULTS,
    READ_DETAIL,
    READ_RESULTS,
    READ_SESSION,
    BrowserShixisengCollector,
    build_candidate,
    job_url,
    normalize_shixiseng_search_filters,
    search_url,
)
from careerflow.db import get_active_platform_safety_lock, get_db, insert_job
from careerflow.platform_safety import PlatformSafetyStop
from careerflow.web.preflight import check_browser_connection

BASE = "https://www.shixiseng.com"
SEARCH = BASE + "/interns?keyword=python"
JOB = BASE + "/intern/inn_sample"


class InstantEvent(Event):
    def wait(self, timeout=None):
        return self.is_set()


class FixtureRuntime:
    def __init__(self, risk=""):
        self.risk = risk
        self.created = 0
        self.opened = []
        self.closed = []

    def get_page_targets(self):
        return [{"id": "search", "url": SEARCH}]

    def new_tab(self, url):
        assert url == "about:blank"
        self.created += 1
        return "results" if self.created == 1 else "detail"

    def navigate(self, tab, url):
        assert tab == ("results" if "/interns?" in url else "detail")
        self.opened.append(url)
        return True

    def close_tab(self, tab):
        self.closed.append(tab)

    def wait_for_load(self, tab, timeout):
        return True

    def evaluate(self, tab, script, timeout):
        if script == READ_SESSION:
            assert tab == "search"
            return {"loggedIn": True}
        if script == READ_RESULTS:
            return {"url": SEARCH, "jobs": [JOB], "page": 1, "hasNext": False}
        assert tab == "detail" and script == READ_DETAIL
        if self.risk:
            return {"risk": self.risk}
        return {
            "url": JOB,
            "title": "Python 开发实习生",
            "company": "示例公司",
            "jd": "编写数据工具",
            "facts": "150-220/天 上海 本科 4 天／周 实习3个月",
        }


def test_browser_collection_checks_city_keyword_and_terms(tmp_path):
    db = get_db(tmp_path / "jobs.db")
    emitted = []
    hooks = CollectorHooks(
        InstantEvent(),
        lambda c: True,
        lambda c: not emitted.append(c),
        print,
        lambda **_: None,
        last_save_receipt=lambda: {"inserted": bool(emitted)},
    )
    runtime = FixtureRuntime()
    request = PlatformCollectionRequest("shixiseng", ["python"], ["上海"], {})
    with db:
        result = BrowserShixisengCollector({}, db, runtime=runtime).collect(request, hooks)
    assert result.status == "completed"
    [row] = emitted
    assert (row.salary, row.city, row.education) == ("150-220/天", "上海", "本科")
    assert "实习安排：4 天／周，实习3个月" in row.jd
    assert runtime.opened == [search_url("上海", "python"), JOB] and runtime.closed == ["detail", "results"]
    db.close()


@pytest.mark.parametrize(("address", "cities", "facts", "expected_city"), [
    ("上海市浦东新区张江路", ["上海"], "", "上海"),
    ("上海浦东新区张江路", ["上海"], "", "上海"),
    ("北京市海淀区中关村大街1号", ["上海"], "180/天 上海", None),
    ("北京海淀区中关村大街1号", ["上海"], "", None),
    ("北京/海淀区", ["上海"], "", None),
    ("北京市海淀区中关村大街1号", ["全国"], "", "北京"),
    ("北京市海淀区省级研究中心", ["上海"], "", None),
    ("广东省深圳市南山区科技路", ["深圳"], "", "深圳"),
    ("吉林省/长春市/朝阳区", ["吉林"], "", None),
    ("中关村大街1号", ["上海"], "", ""),
    ("北京银行大厦", ["上海"], "", ""),
])
def test_detail_city_filter_recognizes_continuous_addresses(address, cities, facts, expected_city):
    candidate = build_candidate({"url": JOB, "address": address, "facts": facts}, cities, "Python")
    if expected_city is None:
        assert candidate is None
    else:
        assert candidate.city == expected_city


def _read_visible_detail(visible_text, *, posting_header=""):
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    script = f"""
const location = new URL({json.dumps(JOB)});
const header = {json.dumps(posting_header)};
const document = {{title: 'Python 实习生实习招聘-示例公司-实习僧', readyState: 'complete',
    body: {{innerText: {json.dumps(visible_text)}}}, querySelectorAll: () => [],
    querySelector: selector => selector === '.intern-detail-page .job-header' && header ? {{innerText: header}} : null}};
console.log(JSON.stringify({READ_DETAIL}));
"""
    result = subprocess.run([node, "-e", script], check=True, capture_output=True, text=True, encoding="utf-8", timeout=5)
    return json.loads(result.stdout)


@pytest.mark.parametrize("education_line", ["本科", "学历要求：本科"])
def test_detail_script_preserves_a_standalone_education_line_for_the_candidate(education_line):
    visible_text = (
        f"Python 实习生\n150/天\n{education_line}\n4 天／周\n实习3个月\n职位描述：\n"
        "编写数据工具\n工作地点：\n上海市浦东新区张江路\n公司简介\n示例公司"
    )
    candidate = build_candidate(_read_visible_detail(visible_text), ["上海"], "Python")
    assert (candidate.city, candidate.salary, candidate.education) == ("上海", "150/天", "本科")
    assert "编写数据工具" in candidate.jd


@pytest.mark.parametrize(("header", "address", "expected_city"), [
    ("150/天\n上海", "工作地点：北京市海淀区中关村大街1号", None),
    ("150/天\n北京", "工作地点：\n中关村大街1号", None),
    ("上海市", "工作地点：\n张江路", "上海"),
    ("150/天", "工作地点：\n张江路", ""),
])
def test_detail_script_filters_inline_addresses_and_standalone_cities(header, address, expected_city):
    # The site navigation city is separate from the job's own header.
    rendered = f"上海\n150/天\n{header}\n职位描述：\n编写数据工具\n{address}\n公司简介\n示例公司"
    job = build_candidate(_read_visible_detail(rendered, posting_header=header), ["上海"], "Python")
    if expected_city is None:
        assert job is None
    else:
        assert job.city == expected_city
        assert job.salary == "150/天"


@pytest.mark.parametrize("trailing_section", ["", "\n公司简介\n示例公司", "\n工作地点：上海市浦东新区张江路"])
def test_detail_script_retains_description_without_independent_end_markers(trailing_section):
    rendered = f"150/天\n职位描述：编写数据工具\n维护接口{trailing_section}"
    job = build_candidate(_read_visible_detail(rendered), ["全国"], "Python")
    assert job.jd == "编写数据工具\n维护接口"


@pytest.mark.parametrize(("salary", "days", "months"), [
    ("150－220元/天", "3-5天/周", "实习3-6个月"),
    ("25—35元／小时", "3～5天／周", "实习3至6个月"),
    ("150/天", "5天/周", "实习6个月"),
])
def test_detail_script_preserves_numeric_ranges(salary, days, months):
    rendered = f"{salary}\n{days}\n{months}\n职位描述：\n编写数据工具\n工作地点：\n上海市浦东新区张江路"
    job = build_candidate(_read_visible_detail(rendered), ["上海"], "Python")
    assert job.salary == salary
    assert job.jd == f"实习安排：{days}，{months}\n编写数据工具"


def test_workbench_outcome_matches_the_saved_browser_jobs(tmp_path):
    config = {"_workbench_stop_event": InstantEvent(), "profile": {"allow_internship": True}}
    options = {
        "platform_order": ["shixiseng"],
        "platforms": {"shixiseng": {"cities": ["上海"], "keywords": ["Python"], "max_pages": 1}},
    }
    db_path = tmp_path / "jobs.db"

    def make_collector(config, conn):
        return BrowserShixisengCollector(config, conn, runtime=FixtureRuntime())

    def run():
        with patch("careerflow.collection.orchestrator.BrowserShixisengCollector", side_effect=make_collector):
            return CollectionOrchestrator(config, db_path=db_path).run(options)

    first = run()
    assert first["status"] == "completed"
    assert first["collected_job_ids"] == ["shixiseng:inn_sample"]
    second = run()
    assert second["status"] == "completed_with_shortage"
    assert second["collected_job_ids"] == []


def test_recollection_fills_old_list_record_without_creating_a_duplicate(tmp_path):
    config = {"_workbench_stop_event": InstantEvent(), "profile": {"allow_internship": True}}
    options = {
        "platform_order": ["shixiseng"],
        "platforms": {"shixiseng": {"cities": ["上海"], "keywords": ["Python"], "max_pages": 1}},
    }
    db_path = tmp_path / "jobs.db"
    db = get_db(db_path)
    old_job = build_candidate({"url": JOB}, ["上海"], "Python", fallback_title="列表职位").as_job_record()
    insert_job(db, old_job)
    with db:
        db.execute("UPDATE jobs SET status='sent', score=85, salary='180/天' WHERE id=?", (old_job["id"],))

    def make_collector(config, conn):
        return BrowserShixisengCollector(config, conn, runtime=FixtureRuntime())

    def run():
        with patch("careerflow.collection.orchestrator.BrowserShixisengCollector", side_effect=make_collector):
            return CollectionOrchestrator(config, db_path=db_path).run(options)

    try:
        result = run()
        assert result["status"] == "completed" and result["collected_job_ids"] == []
        assert result["platforms"]["shixiseng"]["duplicate"] == 0
        assert "补齐 1 条已有岗位" in result["platforms"]["shixiseng"]["message"]
        [row] = db.execute("SELECT * FROM jobs").fetchall()
        assert (row["title"], row["salary"], row["status"], row["score"]) == ("列表职位", "180/天", "sent", 85)
        assert (row["company"], row["city"], row["education"]) == ("示例公司", "上海", "本科")
        assert "编写数据工具" in row["jd"]
        retry = run()
        assert retry["platforms"]["shixiseng"]["duplicate"] == 1
        with db:
            db.execute("UPDATE jobs SET city='', deleted_at=CURRENT_TIMESTAMP WHERE id=?", (old_job["id"],))
        recycled = run()
        assert recycled["platforms"]["shixiseng"]["duplicate"] == 1
        [row] = db.execute("SELECT city, deleted_at FROM jobs").fetchall()
        assert row["city"] == "" and row["deleted_at"] is not None
    finally:
        db.close()


@pytest.mark.parametrize(("failure", "reason"), [
    ("blocked", "restricted_page"),
    ("login_required", "login_required"),
    ("timeout", "selector_changed"),
    ("wrong_job", "selector_changed"),
    ("quota", "daily_detail_limit"),
])
def test_detail_failure_retains_safe_list_cards_and_stops_navigation(tmp_path, failure, reason):
    second_job = BASE + "/intern/inn_second"
    existing_job = BASE + "/intern/inn_existing"
    tracked_job = JOB + "?ref=list"
    wrong_origin = "https://www.shixiseng.com.example.org/intern/inn_wrong"
    non_card_link = BASE + "/intern/inn_noncard"

    class DetailFailure(FixtureRuntime):
        def wait_for_load(self, tab, timeout):
            return failure != "timeout" or tab != "detail"

        def evaluate(self, tab, script, timeout):
            if script == READ_RESULTS:
                return {
                    "url": SEARCH, "jobs": [tracked_job, JOB, second_job, wrong_origin, non_card_link, existing_job],
                    "titles": {tracked_job: "列表职位一", JOB: "重复标题", second_job: "列表职位二",
                               wrong_origin: "外站职位", existing_job: "列表里的已有职位"},
                    "page": 1, "hasNext": True,
                }
            if script == READ_DETAIL and failure == "wrong_job":
                return {"url": second_job, "title": "其他详情", "jd": "不能归到列表职位一"}
            return super().evaluate(tab, script, timeout)

    runtime = DetailFailure(risk=failure)
    db_path = tmp_path / "jobs.db"
    with get_db(db_path) as db:
        insert_job(db, build_candidate({"url": existing_job, "title": "已有职位", "jd": "已有详情"},
                                       ["上海"], "Python").as_job_record())
    db.close()

    def make_collector(config, conn):
        collector = BrowserShixisengCollector(config, conn, runtime=runtime)
        if failure == "quota":
            reserve = collector.guard.reserve

            def reserve_search_only(action, *, daily_limit):
                if action == "detail":
                    raise PlatformSafetyStop("daily_detail_limit")
                reserve(action, daily_limit=daily_limit)

            collector.guard.reserve = reserve_search_only
        return collector

    options = {
        "platform_order": ["shixiseng"],
        "platforms": {"shixiseng": {"cities": ["上海"], "keywords": ["Python"], "max_pages": 2}},
    }
    config = {"_workbench_stop_event": InstantEvent(), "profile": {"allow_internship": True}}
    with patch("careerflow.collection.orchestrator.BrowserShixisengCollector", side_effect=make_collector):
        result = CollectionOrchestrator(config, db_path=db_path).run(options)

    assert result["status"] == "completed_with_errors"
    assert result["collected_job_ids"] == ["shixiseng:inn_sample", "shixiseng:inn_second"]
    platform = result["platforms"]["shixiseng"]
    assert platform["reason_code"] == reason
    assert "已保留 2 条列表岗位" in platform["message"]
    assert runtime.opened == [search_url("上海", "Python")] + ([JOB] if failure != "quota" else [])
    assert runtime.closed == (["detail"] if failure != "quota" else []) + ["results"]
    db = get_db(db_path)
    try:
        rows = {row["id"]: row for row in db.execute("SELECT * FROM jobs")}
        assert len(rows) == 3 and rows["shixiseng:inn_existing"]["jd"] == "已有详情"
        for job_id, title, url in [("inn_sample", "列表职位一", JOB), ("inn_second", "列表职位二", second_job)]:
            row = rows["shixiseng:" + job_id]
            assert (row["title"], row["url"], row["company"]) == (title, url, "公司未知")
            assert (row["jd"], row["salary"], row["city"]) == ("", "", "")
        assert bool(get_active_platform_safety_lock(db)) == (failure == "blocked")
    finally:
        db.close()


def test_session_blocks_a_visible_challenge_but_ignores_the_transparent_preload():
    node = shutil.which("node")
    if not node:
        pytest.skip("node is not installed")
    setup = """
const location = {protocol: 'https:', host: 'www.shixiseng.com', pathname: '/'};
const getComputedStyle = el => ({visibility: 'visible', opacity: el.opacity});
const element = (opacity, parentElement = null) => ({opacity, parentElement, getClientRects: () => [1]});
const container = element('0');
const frame = element('1', container);
const document = {
    title: '实习僧', readyState: 'complete', body: {innerText: ''},
    querySelectorAll: selector => selector.includes('captcha') ? [container, frame] :
        selector.includes('.logined') ? [element('1')] : [],
};
"""
    script = setup + f"""
const readSession = () => {READ_SESSION};
const preloaded = readSession();
container.opacity = '1';
const visible = readSession();
console.log(JSON.stringify([preloaded, visible]));
"""
    result = subprocess.run([node, "-e", script], capture_output=True, text=True, encoding="utf-8", check=True, timeout=5)
    assert json.loads(result.stdout) == [{"loggedIn": True}, {"risk": "blocked"}]


def test_links_must_remain_on_site_and_in_the_same_search():
    assert job_url(JOB + "?ref=1") == ("inn_sample", JOB)
    assert not job_url("https://www.shixiseng.com.example.org/intern/inn_sample")
    assert not job_url(BASE.replace("https://", "https://other@") + "/intern/inn_sample")


def test_search_address_uses_the_values_of_the_site_filters():
    from urllib.parse import parse_qsl, urlsplit

    filters = {
        "months": "3个月以上", "days": "5天", "degree": "本科", "salary": "300以上", "official": "提供转正",
        "enterprise": "知名企业", "publish_time": ["一月内"], "unknown": "x",
    }
    url = search_url("上海", "Python", filters, "newest")
    assert dict(parse_qsl(urlsplit(url).query)) == {
        "keyword": "Python", "city": "上海", "type": "intern", "months": "4", "days": "5", "degree": "本科",
        "salary": "300-", "official": "entry", "enterprise": "china500", "publishTime": "mon", "sortType": "zj",
    }
    assert normalize_shixiseng_search_filters({"days": "9天", "degree": ["本科", "硕士"]}) == {"degree": "本科"}
    assert normalize_shixiseng_search_filters(None) == {}


class PagedRuntime(FixtureRuntime):
    """Three result pages; the page number changes one read before the jobs do."""

    def __init__(self, *, stuck=False):
        super().__init__()
        self.page, self.pending, self.stuck = 1, False, stuck

    def evaluate(self, tab, script, timeout):
        if script == CLICK_NEXT_RESULTS:
            assert tab == "results" and tab not in self.closed
            self.page, self.pending = self.page + 1, True
            return {"clicked": True}
        if script == READ_RESULTS:
            shown = self.page - 1 if self.pending else self.page
            self.pending = self.stuck and self.pending
            jobs = [f"{JOB}{shown}{letter}" for letter in "abcdefghijkl"]
            return {"url": SEARCH, "jobs": jobs, "page": self.page, "hasNext": self.page < 3}
        if script == READ_DETAIL:
            return {**super().evaluate(tab, script, timeout), "url": self.opened[-1]}
        return super().evaluate(tab, script, timeout)


def _collect_pages(tmp_path, runtime, max_pages):
    emitted = []
    hooks = CollectorHooks(InstantEvent(), lambda c: True, lambda c: not emitted.append(c), print,
                           lambda **_: None, last_save_receipt=lambda: {"inserted": True})
    request = PlatformCollectionRequest("shixiseng", ["python"], ["上海"], {}, max_pages=max_pages, max_jobs=60)
    db = get_db(tmp_path / "jobs.db")
    try:
        result = BrowserShixisengCollector({}, db, runtime=runtime).collect(request, hooks)
        searches = db.execute("SELECT COUNT(*) FROM platform_access_events WHERE action='search'").fetchone()[0]
    finally:
        db.close()
    return result, [job.source_job_id for job in emitted], searches


@pytest.mark.parametrize(("max_pages", "pages"), [(1, 1), (2, 2), (5, 3)])
def test_following_pages_are_read_through_the_site_button(tmp_path, max_pages, pages):
    runtime = PagedRuntime()
    result, collected, searches = _collect_pages(tmp_path, runtime, max_pages)
    assert result.status == "completed"
    assert collected == [f"inn_sample{page}{letter}" for page in range(1, pages + 1) for letter in "abcdefghijkl"]
    assert [url for url in runtime.opened if "/interns" in url] == [search_url("上海", "python")]
    assert searches == pages
    assert runtime.closed.count("results") == 1 and runtime.closed[-1] == "results"


def test_a_page_that_does_not_load_is_not_read_twice(tmp_path):
    runtime = PagedRuntime(stuck=True)
    with pytest.raises(CollectionError, match="翻页"):
        _collect_pages(tmp_path, runtime, 2)
    assert runtime.closed[-1] == "results"


def test_browser_preflight_uses_existing_shixiseng_tab():
    diagnostics = {"runtime": True, "chrome": True, "targets": FixtureRuntime().get_page_targets()}
    with patch("careerflow.web.preflight.run_browser_diagnostics", return_value=diagnostics):
        checks = check_browser_connection({}, {"platform_order": ["shixiseng"]})
    assert any(row["id"] == "shixiseng_tab" and row["status"] == "pass" for row in checks)


def test_detail_with_missing_fields_keeps_exact_platform_identity(tmp_path):
    class MissingDetail(FixtureRuntime):
        def evaluate(self, tab, script, timeout):
            if script == READ_RESULTS:
                return {"url": SEARCH, "jobs": [JOB], "titles": {JOB: "结果卡标题"}}
            if script == READ_DETAIL:
                return {"url": JOB}
            return super().evaluate(tab, script, timeout)

    db = get_db(tmp_path / "jobs.db")
    rows = []
    hooks = CollectorHooks(InstantEvent(), lambda _: True, lambda job: not rows.append(job), print,
                           lambda **_: None, last_save_receipt=lambda: {"inserted": True})
    try:
        result = BrowserShixisengCollector({}, db, runtime=MissingDetail()).collect(
            PlatformCollectionRequest("shixiseng", ["Python"], ["上海"], {}), hooks,
        )
        assert result.status == "completed"
        [job] = rows
        assert (job.url, job.storage_id, job.title, job.company) == (JOB, "shixiseng:inn_sample", "结果卡标题", "公司未知")
        assert (job.jd, job.salary, job.city) == ("", "", "")
    finally:
        db.close()


@pytest.mark.parametrize("salary", ["200 元/天", "900元／周", "30元/小时"])
def test_preserved_nonmonthly_units_skip_the_monthly_threshold_in_scoring(salary):
    candidate = build_candidate({"url": JOB, "title": "Python 实习", "company": "示例公司", "facts": salary}, ["全国"], "Python")
    job = candidate.as_job_record()
    config = {"profile": {"allow_internship": True, "salary_min": 15, "filter_unparsed_salary": True}}
    assert job["salary"] == salary
    assert quick_score(job, config)[0] == 100
    assert "岗位使用非月薪单位" in _build_scoring_prompt(job, "合成简历", config)
    assert quick_score(job, {"profile": {"allow_internship": False}})[0] == 0


def test_workbench_search_and_manual_sent_reuse_the_existing_routes(web):
    job = build_candidate({"url": JOB, "title": "Python 实习", "company": "示例公司", "facts": "200 元/天"},
                          ["全国"], "Python").as_job_record()
    db = get_db(web.db_path)
    try:
        insert_job(db, job)
        insert_job(db, fixture_job("boss-sample"))
        [row] = web.request("/api/jobs/search?source_platform=shixiseng").json()["items"]
        assert (row["id"], row["url"], row["salary"]) == (job["id"], JOB, "200 元/天")
        assert row["source_platform_label"] == "实习僧" and row["supports_collection"] is True
        assert row["supports_auto_greeting"] is False and row["supports_delivery"] is True
        payload = {"job_ids": [job["id"]]}
        assert web.request("/api/jobs/manual-sent", "POST", payload=payload).status == 400
        response = web.request("/api/jobs/manual-sent", "POST", payload={**payload, "confirmed": True})
        assert response.status == 200 and response.json()["affected_count"] == 1
        assert db.execute("SELECT status FROM jobs WHERE id=?", (job["id"],)).fetchone()[0] == "sent"
        history = db.execute("SELECT detail FROM history WHERE job_id=? AND action='manual_sent'", (job["id"],))
        assert "实习僧" in history.fetchone()[0]
    finally:
        db.close()


def test_config_plan_cities_and_export(web):
    from careerflow.collection.orchestrator import normalize_collection_options
    from careerflow.job_export import _row_values

    search = {"keywords": ["Python"], "cities": ["全国"], "sort": "newest", "max_jobs": 2,
              "filters": {"days": "5天", "degree": "本科"}}
    config = {"collection": {"default_order": ["shixiseng"]}, "profile": {"allow_internship": True},
              "platforms": {"shixiseng": {"enabled": True, "search": search}}}
    assert web.request("/api/config", "POST", payload=config).status == 200
    saved = web.request("/api/config").json()
    assert normalize_collection_options(saved)["platforms"]["shixiseng"] == {
        **search, "city_codes": {}, "max_pages": 1,
    }
    with pytest.raises(ValueError, match="实习"):
        normalize_collection_options({**saved, "profile": {}})
    search["max_jobs"] = 0
    with pytest.raises(ValueError, match="上限"):
        normalize_collection_options(config)
    cities = web.request("/api/cities?platform=shixiseng").json()
    assert cities["ok"] and cities["cities"]
    assert web.request("/api/cities/refresh?platform=shixiseng", "POST", payload={}).status == 409
    assert "实习僧" in _row_values({"source_platform": "shixiseng"})


def test_mixed_batch_can_be_delivered_but_internships_get_no_greeting(web):
    from careerflow.ai.greeter import generate_greetings
    from careerflow.collection.capabilities import platform_supports

    assert platform_supports("shixiseng", "collect")
    assert platform_supports("shixiseng", "deliver")
    assert not platform_supports("shixiseng", "chat")
    assert not platform_supports("shixiseng", "greet")
    db = get_db(web.db_path)
    ids = ["boss-sample", "shixiseng:inn_sample"]
    try:
        insert_job(db, fixture_job(ids[0]))
        insert_job(db, fixture_job(ids[1], source_job_id="inn_sample", source_platform="shixiseng", url=JOB))
        with db:
            db.execute("UPDATE jobs SET status='approved'")
        with patch.object(web.runner, "start") as start:
            response = web.request("/api/workbench/greetings", "POST", payload={"job_ids": ids})
            assert response.status == 409, response.json()
            start.assert_not_called()
        config = {"profile": {"ai_greeting_enabled": False, "fixed_greeting": "你好，期待交流。"}}
        assert generate_greetings(config, ids, web.db_path) == 1
        assert not db.execute("SELECT greeting FROM jobs WHERE id=?", (ids[1],)).fetchone()[0]
    finally:
        db.close()


def test_max_jobs_stops_before_next_detail(web):
    class TwoResults(FixtureRuntime):
        def evaluate(self, tab, script, timeout):
            result = super().evaluate(tab, script, timeout)
            if script == READ_RESULTS:
                result["jobs"].append(JOB + "2")
            return result

    runtime = TwoResults()
    db = get_db(web.db_path)
    try:
        hooks = CollectorHooks(InstantEvent(), lambda _: True, lambda _: True, print,
                               lambda **_: None, last_save_receipt=lambda: {"inserted": True})
        request = PlatformCollectionRequest("shixiseng", ["Python"], ["上海"], {}, max_jobs=1)
        assert BrowserShixisengCollector({}, db, runtime=runtime).collect(request, hooks).status == "completed"
        assert runtime.opened == [search_url("上海", "Python"), JOB]
    finally:
        db.close()


def test_sender_filters_mixed_platforms_before_scheduling(web):
    from careerflow.executor.sender import send_greetings

    config = {"profile": {"allow_internship": True}, "throttle": {"daily_limit": 0}}
    ready = [fixture_job("boss-sample"), fixture_job("shixiseng:inn_sample", source_platform="shixiseng")]
    with patch("careerflow.executor.sender.get_jobs_ready_to_send", return_value=ready), \
            patch("careerflow.executor.sender._send_greeting_once") as send:
        assert send_greetings(config, force=True, db_path=web.db_path) == 0
        send.assert_not_called()
    report = config["_workbench_send_report"]
    assert report["unsupported_platform_ids"] == ["shixiseng:inn_sample"]
    assert report["eligible_count"] == 1


def test_missing_tab_and_full_flow_preflight():
    from careerflow.web.preflight import collect_preflight_checks

    config = {"profile": {"allow_internship": True}}
    options = {"platform_order": ["shixiseng"], "platforms": {"shixiseng": {"cities": ["上海"], "keywords": ["Python"]}}}
    with patch("careerflow.web.preflight.run_browser_diagnostics", return_value={"chrome": True, "runtime": True}), \
            patch("careerflow.web.preflight.check_ai_connection", return_value=[]):
        checks = collect_preflight_checks("collect", config, options)
        assert any(c["id"] == "shixiseng_tab" and c["status"] == "error" for c in checks)
        checks = collect_preflight_checks("full", config, options)
        assert any(c["id"] == "shixiseng_tab" and c["status"] == "error" for c in checks)
        assert any(c["id"] == "full_flow_platform" and c["status"] == "pass" for c in checks)


def _collect_company_detail(db_path, detail):
    class CompanyRuntime(FixtureRuntime):
        def evaluate(self, tab, script, timeout):
            if script == READ_DETAIL:
                return detail
            return super().evaluate(tab, script, timeout)

    config = {"_workbench_stop_event": InstantEvent(), "profile": {"allow_internship": True}}
    options = {"platform_order": ["shixiseng"], "platforms": {"shixiseng": {"cities": ["上海"], "keywords": ["Python"]}}}
    with patch("careerflow.collection.orchestrator.BrowserShixisengCollector",
               side_effect=lambda cfg, conn: BrowserShixisengCollector(cfg, conn, runtime=CompanyRuntime())):
        return CollectionOrchestrator(config, db_path=db_path).run(options)


def test_new_job_persists_clean_company_fields_from_raw_detail(tmp_path):
    path = tmp_path / "jobs.db"
    raw = FixtureRuntime().evaluate("detail", READ_DETAIL, 5)
    raw.update(company_industry="  企业服务/\u00a0  咨询  ", company_size=" 50-150人 ")
    assert _collect_company_detail(path, raw)["collected_job_ids"] == ["shixiseng:inn_sample"]
    db = get_db(path)
    try:
        [row] = db.execute("SELECT company_industry, company_size FROM jobs")
        assert tuple(row) == ("企业服务/ 咨询", "50-150人")
        raw.update(company_industry="软件", company_size="2000人以上")
        assert _collect_company_detail(path, raw)["platforms"]["shixiseng"]["duplicate"] == 1
        [row] = db.execute("SELECT company_industry, company_size FROM jobs")
        assert tuple(row) == ("企业服务/ 咨询", "50-150人")
    finally:
        db.close()


def test_old_job_backfills_only_valid_company_fields_from_visible_detail(tmp_path):
    path = tmp_path / "jobs.db"
    rendered = ("职位描述：带领50人团队\n工作地点：上海市浦东新区\n公司简介\n示例公司\n"
                "“我们的愿景”\n氛围好\n周末双休\n互联网/游戏/软件\n民营企业\n2000人以上\n全国\n职位百科\n其他行业\n15人以下")
    raw = _read_visible_detail(rendered)
    db = get_db(path)
    try:
        old = build_candidate(raw, ["上海"], "Python").as_job_record()
        insert_job(db, {**old, "company_industry": "", "company_size": ""})
        for industry, size in [("软\ue000件", "1\uf8ff人"), ("行" * 201, "1" * 201 + "人"), ("", "周末双休")]:
            bad = {**raw, "company_industry": industry, "company_size": size}
            assert _collect_company_detail(path, bad)["platforms"]["shixiseng"]["duplicate"] == 1
        result = _collect_company_detail(path, raw)
        assert result["collected_job_ids"] == [] and result["platforms"]["shixiseng"]["duplicate"] == 0
        [row] = db.execute("SELECT company_industry, company_size FROM jobs")
        assert tuple(row) == ("互联网/游戏/软件", "2000人以上")
    finally:
        db.close()


@pytest.mark.parametrize(("legacy", "expected"), [
    ("上海", ["上海"]),
    (["不限"], ["全国"]),
    (["不限（全国）"], ["全国"]),
    (["全国"], ["全国"]),
    (["杭州", "上海", "杭州市"], ["杭州", "上海"]),
    ("杭州，上海, 杭州", ["杭州", "上海"]),
])
def test_city_plan_roundtrip_and_browser_queries(web, legacy, expected):
    from urllib.parse import parse_qs, urlsplit

    from careerflow.collection.orchestrator import normalize_collection_options

    search = {"keywords": ["Agent开发", "AI 应用", "Agent开发"], "cities": legacy,
              "city_codes": {"上海": "101020100"}}
    config = {"profile": {"allow_internship": True, "target_cities": ["北京"]},
              "platforms": {"boss": {"enabled": False}, "shixiseng": {"enabled": True, "search": search}}}
    assert web.request("/api/config", "POST", payload=config).status == 200
    saved = web.request("/api/config").json()
    assert saved["platforms"]["shixiseng"]["search"]["cities"] == expected
    assert saved["platforms"]["shixiseng"]["search"]["city_codes"] == {}
    plan = normalize_collection_options(saved)
    assert plan["platform_order"] == ["shixiseng"]
    params = plan["platforms"]["shixiseng"]
    assert params["city_codes"] == {}

    class MultiRuntime(FixtureRuntime):
        def navigate(self, tab, url):
            self.opened.append(url)
            return True

    runtime = MultiRuntime()
    emitted = []
    hooks = CollectorHooks(InstantEvent(), lambda c: True, lambda c: not emitted.append(c), print,
                           lambda **_: None, last_save_receipt=lambda: {"inserted": True})
    db = get_db(web.db_path)
    try:
        request = PlatformCollectionRequest("shixiseng", **params)
        BrowserShixisengCollector({}, db, runtime=runtime).collect(request, hooks)
    finally:
        db.close()
    assert [parse_qs(urlsplit(url).query) for url in runtime.opened if url != JOB] == [
        {"keyword": [keyword], "city": [city], "type": ["intern"]}
        for city in expected for keyword in ["Agent开发", "AI 应用"]
    ]
    assert runtime.opened.count(JOB) == 1
    assert [job.city for job in emitted] == ["上海"]


def test_shixiseng_search_url_and_build_candidate_handle_buxian():
    from careerflow.collection.platforms.shixiseng_browser import search_url

    assert "city=%E5%85%A8%E5%9B%BD" in search_url("不限", "Python")
    assert "city=%E5%85%A8%E5%9B%BD" in search_url("不限（全国）", "Python")
    raw = {"url": JOB, "title": "Python 实习", "company": "示例公司", "address": "杭州市西湖区"}
    candidate = build_candidate(raw, ["不限"], "Python")
    assert candidate is not None and candidate.city == "杭州"


def test_shixiseng_cities_api_returns_catalog_and_clear_note(web):
    payload = web.request("/api/cities?platform=shixiseng").json()
    assert payload["ok"] is True
    assert payload["source"] == "names"
    assert payload["count"] > 100
    assert "无需平台城市编码" in payload["note"]
    assert all("code" not in item for item in payload["cities"])
    assert not any(item["name"] == "全国" for item in payload["cities"])


def test_conflicting_city_scope_rejected_on_save_and_preflight(web):
    from careerflow.web.preflight import collect_preflight_checks

    search = {"keywords": ["开发"], "cities": ["不限", "杭州"]}
    config = {"profile": {"allow_internship": True}, "collection": {"default_order": ["shixiseng"]},
              "platforms": {"shixiseng": {"enabled": True, "search": search}}}
    assert web.request("/api/config", "POST", payload=config).status == 400
    with patch("careerflow.web.preflight.check_browser_connection", return_value=[]):
        checks = collect_preflight_checks("collect", config)
    assert any(c["status"] == "error" and "不能与具体城市" in c["message"] for c in checks)


def test_standalone_preflight_distinguishes_runtime_from_chrome(web):
    config = {"profile": {"allow_internship": True}, "platforms": {
        "boss": {"enabled": False},
        "shixiseng": {"enabled": True, "search": {"keywords": ["开发"], "cities": ["全国"]}},
    }}
    assert web.request("/api/config", "POST", payload=config).status == 200
    with patch("careerflow.browser.diagnostics.ensure_runtime", return_value=False), \
            patch("careerflow.browser.diagnostics.check_node_available", return_value={"available": True}), \
            patch("careerflow.browser.diagnostics.is_runtime_healthy", return_value=True), \
            patch("careerflow.browser.diagnostics.runtime_health", return_value={"status": "ok", "runtime": "careerflow", "connected": False}), \
            patch("careerflow.web.preflight.check_ai_connection", return_value=[]):
        result = web.request("/api/workbench/preflight?mode=collect").json()
        checks = {item["id"]: item for item in result["checks"]}
        assert not result["ok"] and "full_flow_platform" not in checks
        assert checks["browser_runtime"]["status"] == "pass"
        assert checks["chrome_connection"]["status"] == "error"
        assert "还没有连接到 CareerFlow 专用的 Chrome" in checks["chrome_connection"]["message"]
        assert "打开专用浏览器" in checks["chrome_connection"]["detail"]
        full = web.request("/api/workbench/preflight?mode=full").json()
        assert any(
            c["id"] == "full_flow_platform" and c["status"] == "pass" and "实习僧" in c["detail"]
            for c in full["checks"]
        )
