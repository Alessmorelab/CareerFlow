"""求职类型 (全职 / 兼职 / 实习) for the platforms that cannot filter by it themselves."""

import json
from contextlib import closing
from urllib.parse import unquote

import pytest

from careerflow.collection.models import JobCandidate, PlatformCollectionRequest, PlatformCollectionResult
from careerflow.collection.base import finished_searches_to_skip
from careerflow.collection.orchestrator import CollectionOrchestrator, normalize_collection_options
from careerflow.collection.summary import collection_summary
from careerflow.collection.platforms import job51, liepin, zhilian
from careerflow.db import get_db, mark_combo_collected
from careerflow.employment import listed_job_type, search_words

PLATFORMS = ("51job", "zhilian", "liepin")
PROFILE = {"allow_internship": True, "salary_min": 0, "salary_max": 0}
# What a search for "AI" on 51job really brought: senior jobs, although the user wants an internship.
LISTINGS = [
    ("AI架构师", "3-5万", "全职"), ("AI研发工程师", "2-4万", ""), ("AI应用开发实习生", "150-200元/天", "全职"),
    ("AI数据标注（兼职）", "100元/天", ""), ("AI产品岗", "4-6千", "实习"),
]
KEPT = {
    "": {title for title, _pay, _listed in LISTINGS},
    "全职": {"AI架构师", "AI研发工程师"}, "兼职": {"AI数据标注（兼职）"}, "实习": {"AI应用开发实习生", "AI产品岗"},
}


def options(platform, job_type, **profile):
    return normalize_collection_options({"profile": {**PROFILE, **profile}}, {
        "platform_order": [platform], "platforms": {platform: {
            "keywords": ["AI"], "cities": ["上海"], "filters": {"job_type": [job_type]} if job_type else {},
        }},
    })


@pytest.mark.parametrize("platform", PLATFORMS)
@pytest.mark.parametrize("job_type", KEPT)
def test_only_the_chosen_type_is_saved_on_every_platform(tmp_path, monkeypatch, platform, job_type):
    """The check sits where every platform saves, whatever the site returned and at whatever step."""
    class Collector:
        def __init__(self, **_kwargs):
            pass

        def collect(self, request, hooks):
            for number, (title, salary, listed) in enumerate(LISTINGS):
                candidate = JobCandidate(
                    platform=platform, source_job_id=str(number), title=title, company=f"示例{number}", salary=salary,
                    city="上海", jd="负责 AI 相关工作", listed_type=listed,
                )
                # Half of them skip the list step, like jobs whose details could not be opened.
                if number % 2 or hooks.on_list_candidate(candidate):
                    hooks.on_candidate(candidate)
            return PlatformCollectionResult(platform, "completed", "search_exhausted", "")

    name = {"51job": "Job51Collector", "zhilian": "ZhilianCollector", "liepin": "LiepinCollector"}[platform]
    monkeypatch.setattr(f"careerflow.collection.orchestrator.{name}", Collector)
    path = tmp_path / "careerflow.db"
    get_db(path).close()
    CollectionOrchestrator({"profile": PROFILE}, db_path=path).run(options(platform, job_type))
    with closing(get_db(path)) as db:
        saved = dict(db.execute("SELECT title, recruitment_type FROM jobs").fetchall())
    assert set(saved) == KEPT[job_type]
    assert {title for title, kind in saved.items() if kind == "internship"} == KEPT["实习"] & set(saved)


def test_a_description_that_names_another_type_is_refused():
    job = JobCandidate(platform="zhilian", source_job_id="1", title="AI工程师", company="示例", jd="岗位类型：实习")
    assert "这是实习岗位" in job.job_type_rejection("全职") and job.job_type_rejection("实习") == ""


@pytest.mark.parametrize(("item", "expected"), [
    ({"termStr": "全职"}, "全职"), ({"jobTags": ["五险一金", "实习"]}, "实习"), ({"experience": "实习生"}, "实习"),
    ({"a": "全职", "b": "兼职"}, ""), ({"jobName": "实习生管理专员"}, ""), ({}, ""),
])
def test_type_stated_by_the_site(item, expected):
    assert listed_job_type(item) == expected


def test_the_type_is_part_of_the_search_words():
    assert [search_words("AI", kind) for kind in ("", "全职", "兼职", "实习")] == ["AI", "AI", "AI 兼职", "AI 实习"]
    assert search_words("AI 实习", "实习") == "AI 实习"
    request = PlatformCollectionRequest("liepin", ["AI"], ["上海"], {"上海": "020"}, filters={"job_type": ["实习"]})
    assert "key=AI 实习&" in unquote(liepin.LiepinCollector.build_search_url(request, "上海", "AI"))


def test_51job_searches_for_internships_and_keeps_only_those(tmp_path):
    searched, saved = [], []

    def answer(_target, script, **_options):
        searched.append(unquote(script.split("&keyword=")[1].split("&")[0]))
        items = [
            {"jobId": str(number), "jobName": title, "provideSalaryString": salary, "termStr": listed, "fullCompanyName": "示例"}
            for number, (title, salary, listed) in enumerate(LISTINGS)
        ]
        body = json.dumps({"status": "1", "resultbody": {"job": {"items": items, "totalCount": len(items)}}})
        return json.dumps({"http_status": 200, "content_type": "application/json", "body": body})

    browser = job51.Job51Browser(
        get_page_targets=lambda: [{"url": "https://we.51job.com/pc/search", "targetId": "tab"}], evaluate=answer,
        new_tab=lambda *_a, **_k: "tab", close_tab=lambda _t: True, sleep=lambda _s: None,
    )
    request = PlatformCollectionRequest(
        "51job", ["AI"], ["上海"], {"上海": "020000"}, max_pages=1, filters={"job_type": ["实习"]},
    )
    from careerflow.collection.base import CollectorHooks
    from unittest.mock import Mock, patch

    config = {"profile": {**PROFILE, "filter_unparsed_salary": False}, "throttle": {"send_windows": [], "day_off_probability": 0}}
    with closing(get_db(tmp_path / "careerflow.db")) as db, patch.object(job51.time, "sleep"), \
            patch.object(job51, "_wait_or_stop", return_value=False):
        # A finished search for full-time jobs must not make this one look finished.
        mark_combo_collected(db, "51job:全职", "上海", "AI")
        hooks = CollectorHooks(
            stop_event=None, on_list_candidate=lambda job: not job.job_type_rejection("实习"),
            on_candidate=lambda job: saved.append(job.title) or True, on_event=Mock(), on_parse_failed=Mock(),
        )
        result = job51.Job51Collector(config=config, safety_conn=db, browser=browser, sleep=lambda _s: None).collect(request, hooks)
    assert result.status == "completed", result
    assert "AI 实习" in searched and set(saved) == KEPT["实习"]


@pytest.mark.parametrize("platform", PLATFORMS)
def test_internships_need_the_matching_preference(platform):
    with pytest.raises(ValueError, match="接受实习"):
        options(platform, "实习", allow_internship=False)
    assert options(platform, "实习")["platforms"][platform]["filters"] == {"job_type": ["实习"]}
    assert options(platform, "随便")["platforms"][platform]["filters"] == {}


def test_shixiseng_has_only_internships():
    with pytest.raises(ValueError, match="只有实习岗位"):
        options("shixiseng", "全职")
    assert options("shixiseng", "实习")["platforms"]["shixiseng"]["filters"] == {}


def test_each_type_remembers_its_own_finished_searches():
    keys = {
        PlatformCollectionRequest("zhilian", ["AI"], ["上海"], {}, filters={"job_type": [kind]} if kind else {}).progress_key
        for kind in KEPT
    }
    assert keys == {"zhilian", "zhilian:全职", "zhilian:兼职", "zhilian:实习"}
    assert zhilian.ZhilianCollector._progress_key == "zhilian"


def test_an_internship_keyword_is_not_a_topic():
    """"AI 实习" used to accept every internship, whatever the field."""
    assert not job51._is_relevant_to_keyword("行政实习生", "", "AI 实习") and job51._is_relevant_to_keyword("AI实习生", "", "AI 实习")


@pytest.mark.parametrize(("title", "keyword", "expected"), [
    ("AI Agent 实习生", "Agent开发", True), ("智能体工程师（实习）", "Agent开发", True), ("AI算法实习生", "AI应用开发", True),
    ("人工智能实习生", "AI应用开发", True), ("Java实习生", "Java开发", True), ("后端实习生", "后端", True),
    ("应用化学实习生", "AI应用开发", False), ("市场开发实习生", "Agent开发", False), ("JavaScript实习生", "Java开发", False),
    ("行政实习生", "后端", False), ("AI 助手产品实习生", "AI产品经理", True), ("AI销售实习生", "AI产品经理", False),
])
def test_a_title_need_not_repeat_the_keyword_word_for_word(title, keyword, expected):
    """The user searched for "Agent开发" and got nothing: every title without exactly these words was dropped."""
    assert job51._is_relevant_to_keyword(title, "", keyword) is expected


@pytest.mark.parametrize("title", ["百年企业招聘AI实习生/兼职", "数据标注（兼职/实习）"])
def test_a_title_that_offers_two_types_fits_both(title):
    job = JobCandidate(platform="51job", source_job_id="1", title=title, company="示例", listed_type="全职")
    assert [bool(job.job_type_rejection(kind)) for kind in ("实习", "兼职", "全职")] == [False, False, True]


def test_asking_again_searches_again_but_an_interrupted_run_continues():
    request = PlatformCollectionRequest("51job", ["AI", "Agent"], ["上海"], {"上海": "020000"})
    assert finished_searches_to_skip(request, {("上海", "AI")}) == {("上海", "AI")}
    assert finished_searches_to_skip(request, {("上海", "AI"), ("上海", "Agent"), ("武汉", "AI")}) == set()


def test_an_empty_collection_says_why():
    filtered = [{"reason": "求职类型不符：这是全职岗位，本次只采集实习"}] * 3 + [{"reason": "职位与搜索关键词不相关"}]
    text = collection_summary({
        "51job": {"status": "completed", "new": 0, "duplicate": 2, "filtered": 4, "filter_records": filtered},
        "liepin": {"status": "completed", "new": 0, "seen": 0},
        "zhilian": {"status": "blocked", "new": 1, "message": "要求完成验证。"},
        "boss": {"status": "completed", "new": 5},
    }).splitlines()
    assert text == [
        "前程无忧：没有新增岗位，2 个重复（已在岗位池或回收站），4 个不符合条件（最多的原因：求职类型不符）。",
        "猎聘：没有新增岗位。网站没有返回岗位，可以换一个更宽的关键词或城市。",
        "智联招聘：新增 1 个。要求完成验证。", "BOSS 直聘：新增 5 个。",
    ]


def test_a_page_without_new_jobs_reports_what_was_on_it(tmp_path):
    from unittest.mock import Mock, patch

    from careerflow.collection.base import CollectorHooks

    items = [{"jobId": "1", "jobName": "AI架构师", "termStr": "全职", "provideSalaryString": "3-5万"},
             {"jobId": "2", "jobName": "行政实习生", "termStr": "实习", "provideSalaryString": "3-4千"}]
    body = json.dumps({"status": "1", "resultbody": {"job": {"items": items, "totalCount": 2}}})
    browser = job51.Job51Browser(
        get_page_targets=lambda: [{"url": "https://we.51job.com/pc/search", "targetId": "tab"}],
        evaluate=lambda *_a, **_k: json.dumps({"http_status": 200, "content_type": "application/json", "body": body}),
        new_tab=lambda *_a, **_k: "tab", close_tab=lambda _t: True, sleep=lambda _s: None,
    )
    request = PlatformCollectionRequest("51job", ["AI"], ["上海"], {"上海": "020000"}, max_pages=1, filters={"job_type": ["实习"]})
    seen, events = [], Mock()
    config = {"profile": PROFILE, "throttle": {"send_windows": [], "day_off_probability": 0}}
    with closing(get_db(tmp_path / "careerflow.db")) as db, patch.object(job51.time, "sleep"), \
            patch.object(job51, "_wait_or_stop", return_value=False):
        hooks = CollectorHooks(
            stop_event=None, on_list_candidate=lambda job: seen.append(job.title), on_candidate=Mock(),
            on_event=events, on_parse_failed=Mock(),
        )
        for _again in range(2):
            job51.Job51Collector(config=config, safety_conn=db, browser=browser, sleep=lambda _s: None).collect(request, hooks)
    assert seen == ["AI架构师"] * 2
    assert sum(bool(call.kwargs.get("increment_filtered")) for call in events.call_args_list) == 2


def test_a_verification_page_says_what_to_do():
    assert "自己完成验证" in job51._problem({"note": "返回非 JSON（疑似滑块/验证墙），len=11027", "level": 3})
