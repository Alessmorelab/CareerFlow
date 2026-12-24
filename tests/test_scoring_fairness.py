"""Scoring uses the searched cities, survives short outages and leaves capped jobs to the user."""

import json
from contextlib import closing
from threading import Event
from unittest.mock import patch

import pytest

from careerflow.ai import resume as resume_module
from careerflow.ai import scorer
from careerflow.ai.credentials import AIRequestError
from careerflow.cancellation import OperationCancelled
from careerflow.cities import accepted_cities
from careerflow.config import DEFAULTS, save_config
from careerflow.db import (
    get_db,
    get_jobs_held_back,
    get_jobs_pending_confirmation,
    insert_job,
    persist_job_score_and_trace,
    update_job_status,
    update_jobs_manual_status,
)

JOB = {
    "id": "job", "title": "Agent开发", "company": "示例科技", "city": "武汉", "salary": "15-25K", "experience": "不限",
    "education": "本科", "jd": "负责 Agent 应用开发。", "source_platform": "boss",
}
ANSWER = json.dumps({
    **{key: {"score": score, "evidence": "有相关实践"} for key, score in zip(
        scorer.COMPONENT_LIMITS, (33, 24, 9, 8, 10), strict=True
    )},
    "reason": "项目相关", "caps": [], "hard_gaps": [],
}, ensure_ascii=False)


# --- cities -----------------------------------------------------------------------------


def searches(**platforms):
    return {
        "profile": {"target_cities": ["北京"]},
        "platforms": {
            name: {"enabled": enabled, "search": {"cities": cities}} for name, (enabled, cities) in platforms.items()
        },
    }


@pytest.mark.parametrize(("config", "platform", "expected"), [
    # The profile still holds its default while the user searches elsewhere.
    (searches(boss=(True, ["武汉", "杭州"])), "boss", ["武汉", "杭州"]),
    # The job came from a platform that is switched off now.
    (searches(boss=(True, ["武汉"]), shixiseng=(False, ["杭州", "上海"])), "shixiseng", ["武汉", "杭州", "上海"]),
    # A default city of a platform the user never used is not a preference.
    (searches(boss=(True, ["武汉"]), **{"51job": (False, ["上海"])}), "boss", ["武汉"]),
    (searches(boss=(True, ["武汉", "全国"])), "boss", ["全国"]),
    (searches(boss=(True, [])), "boss", ["北京"]),
    ({**searches(boss=(True, [])), "search": {"cities": ["深圳"]}}, "boss", ["深圳"]),
    # A resumed collection keeps the cities it started with.
    ({**searches(boss=(True, ["武汉"])), "_collection_options": {"platforms": {"boss": {"cities": ["成都"]}}}},
     "boss", ["成都", "武汉"]),
    ({}, "boss", []),
    ({"platforms": None, "profile": None, "search": []}, "", []),
])
def test_accepted_cities_follow_the_searches(config, platform, expected):
    assert accepted_cities(config, platform) == expected


def test_prompt_judges_the_city_by_the_searches():
    config = searches(boss=(True, ["武汉", "杭州"]))
    prompt = scorer._build_scoring_prompt(JOB, "简历", config)
    assert "目标城市：武汉、杭州（任一即可）" in prompt and "北京" not in prompt
    config["platforms"]["boss"]["search"]["cities"] = ["不限"]
    assert "目标城市：不限（全国均可）" in scorer._build_scoring_prompt(JOB, "简历", config)
    assert "目标城市：未填写" in scorer._build_scoring_prompt(JOB, "简历", {})


# --- retries ----------------------------------------------------------------------------


@pytest.fixture
def quick_retries(monkeypatch):
    monkeypatch.setattr(scorer, "TRANSIENT_RETRY_DELAYS", (0, 0, 0))


NETWORK = AIRequestError("network", "AI 服务连接失败或超时")


@pytest.mark.parametrize("error", [
    NETWORK, AIRequestError("rate_limit", "限流", 429), AIRequestError("request_failed", "AI 服务请求失败", 503),
    AIRequestError("request_failed", "AI 服务请求失败"),
])
def test_a_short_outage_is_retried(quick_retries, error):
    logs = []
    with patch.object(scorer, "_call_claude", side_effect=[error, error, ANSWER]) as call:
        outcome = scorer._request_score(JOB, "简历", {"_workbench_log": logs.append}, 2)
    assert outcome.result.score == 84 and not outcome.pause_reason
    assert call.call_count == 3
    assert ["1/3" in logs[0], "2/3" in logs[1], len(logs)] == [True, True, 2]


def test_a_lasting_outage_pauses_the_batch(quick_retries):
    with patch.object(scorer, "_call_claude", side_effect=NETWORK) as call:
        outcome = scorer._request_score(JOB, "简历", {}, 2)
    assert call.call_count == 4
    assert outcome.pause_reason == "AI 服务连接失败或超时，自动重试 3 次仍未恢复 (network)"


@pytest.mark.parametrize("error", [
    AIRequestError("auth", "密钥无效", 401), AIRequestError("token_quota", "余额不足", 402),
    AIRequestError("request_failed", "AI 服务请求失败", 404), AIRequestError("request_failed", "AI 服务请求失败", 200),
    AIRequestError("invalid_url", "地址无效"),
])
def test_a_problem_the_user_must_fix_is_not_retried(quick_retries, error):
    with patch.object(scorer, "_call_claude", side_effect=error) as call:
        outcome = scorer._request_score(JOB, "简历", {}, 2)
    assert call.call_count == 1 and outcome.pause_reason == str(error)


def test_stopping_ends_the_wait_at_once(monkeypatch):
    monkeypatch.setattr(scorer, "TRANSIENT_RETRY_DELAYS", (60,))
    stop = Event()
    config = {"_workbench_stop_event": stop, "_workbench_log": lambda _message: stop.set()}
    with patch.object(scorer, "_call_claude", side_effect=NETWORK) as call, pytest.raises(OperationCancelled):
        scorer._request_score(JOB, "简历", config, 2)
    assert call.call_count == 1


# --- capped jobs ------------------------------------------------------------------------


def store(path, name, raw, final, caps=("technical_required",), *, status="filtered", score=None):
    with closing(get_db(path)) as db:
        insert_job(db, {**JOB, "id": name, "url": f"https://www.zhipin.com/job_detail/{name}.html"})
        trace = {
            "schema_version": 1, "role_summary": "", "raw_score": raw, "final_score": final, "caps": list(caps),
            "components": {
                key: {"score": 0, "max_score": limit, "evidence": ""} for key, limit in scorer.COMPONENT_LIMITS.items()
            },
            "hard_gaps": ["熟悉 Linux→未体现"], "summary_reason": "", "missing": "", "review_status": "initial",
        }
        persist_job_score_and_trace(db, name, final if score is None else score, "理由", trace)
        update_job_status(db, name, status)


def held(path, threshold=70):
    with closing(get_db(path)) as db:
        return [job["id"] for job in get_jobs_held_back(db, threshold)]


def test_only_jobs_that_a_cap_kept_out_are_held_back(tmp_path):
    path = tmp_path / "jobs.db"
    store(path, "capped", 78, 55)
    store(path, "higher", 86, 55)
    store(path, "low", 60, 55)
    store(path, "uncapped", 69, 69, ())
    store(path, "passed", 90, 70, ("weak_core_transfer",), status="ready")
    store(path, "prefiltered-later", 86, 55, score=0)
    store(path, "broken", 86, 55)
    with closing(get_db(path)) as db, db:
        db.execute("UPDATE score_traces SET trace_json = '{oops' WHERE job_id = 'broken'")
    assert held(path) == ["higher", "capped"]
    assert held(path, 80) == ["higher"]


def test_the_user_decision_moves_the_job_and_sticks(tmp_path):
    path = tmp_path / "jobs.db"
    for name in ("yes", "no", "filtered"):
        store(path, name, 86, 55)
    with closing(get_db(path)) as db:
        update_jobs_manual_status(db, ["yes"], "ready")
        update_jobs_manual_status(db, ["no"], "skipped")
        update_jobs_manual_status(db, ["filtered"], "ready")
        update_jobs_manual_status(db, ["filtered"], "filtered")
        assert get_jobs_held_back(db, 70) == []
        assert [job["id"] for job in get_jobs_pending_confirmation(db, 70)] == ["yes"]
        # Without the user's word the threshold still decides.
        update_job_status(db, "no", "ready")
        assert [job["id"] for job in get_jobs_pending_confirmation(db, 70)] == ["yes"]
    with patch.object(resume_module, "generate_tailored_resume", return_value="done") as generate:
        resume_module.generate_all_resumes({"scoring": {"threshold": 70}, "_db_path": path})
    assert [call.args[0] for call in generate.call_args_list] == ["yes"]


def test_workbench_lists_held_back_jobs_and_accepts_them(web):
    save_config({**DEFAULTS, "scoring": {"threshold": 70}}, web.config_path)
    store(web.db_path, "capped", 78, 55)
    listed = web.request("/api/workbench").json()
    [job] = listed["held_back"]
    assert (job["id"], job["raw_score"], job["score"], job["score_caps"]) == ("capped", 78, 55, ["technical_required"])
    assert job["hard_gaps"] == ["熟悉 Linux→未体现"] and "score_trace" not in job
    assert listed["pending_confirmation"] == []

    response = web.request("/api/jobs/status", "POST", payload={"job_ids": ["capped"], "status": "ready"})
    assert response.status == 200, response.json()
    listed = web.request("/api/workbench").json()
    assert listed["held_back"] == []
    assert [job["id"] for job in listed["pending_confirmation"]] == ["capped"]
