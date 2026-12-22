"""Regression tests for the local Agent API workflow."""

from contextlib import closing
from threading import Thread

import pytest
import yaml
from test_web_api_routes import _agent_score, _job

from careerflow.agent_api import AgentRequestError, agent_preferences, apply_preferences, validate_agent_evaluations
from careerflow.ai.scorer import CAP_LIMITS, structured_score_errors, validate_structured_score_payload
from careerflow.collection.orchestrator import normalize_collection_options
from careerflow.config import load_config
from careerflow.db import get_db, insert_job

GREETING = "您好，我有相关产品经验，希望与您进一步交流这个岗位的职责和要求。"
BOSS_SEARCH = {"keywords": ["AI"], "cities": ["杭州"]}
SAVED = {"search": BOSS_SEARCH, "platforms": {"boss": {"enabled": True, "search": BOSS_SEARCH}}}


@pytest.fixture
def config_file(web):
    def write(config):
        web.config_path.write_text(yaml.safe_dump(config, allow_unicode=True), encoding="utf-8")
        return load_config(web.config_path)

    return write


def _add_jobs(web, *jobs):
    with closing(get_db(web.db_path)) as db:
        for job in jobs:
            insert_job(db, job)


def _evaluation(job_id, **score):
    return {"job_id": job_id, "score": {**_agent_score(), **score}, "greeting": GREETING}


def test_prefiltered_jobs_do_not_occupy_the_evaluation_batch(web, config_file):
    config_file({"profile": {"blocked_companies": ["Blocked"]}})
    _add_jobs(web, *({**_job(f"bad-{i}"), "company": "Blocked"} for i in range(12)), _job("good-1"), _job("good-2"))

    payload = web.request("/api/agent/evaluations/pending?limit=1").json()

    assert [item["id"] for item in payload["items"]] == ["good-1"]
    assert payload["eligible_total"] == 2
    assert payload["prefiltered"]["total"] == 12
    assert len(payload["prefiltered"]["items"]) == 10
    assert "Blocked" in payload["prefiltered"]["items"][0]["reason"]
    assert payload["submission"]["score_limits"]["core_duties"] == 40
    with closing(get_db(web.db_path)) as db:
        assert {row[0] for row in db.execute("SELECT status FROM jobs")} == {"pending"}


def test_submit_reports_every_prefiltered_job_at_once(web, config_file):
    config_file({"profile": {"blocked_companies": ["Blocked"]}})
    _add_jobs(web, _job("good"), *({**_job(name), "company": "Blocked"} for name in ("bad-1", "bad-2")))

    response = web.request(
        "/api/agent/evaluations", "POST", payload={"evaluations": [_evaluation(i) for i in ("bad-1", "good", "bad-2")]},
    )

    assert response.status == 409
    assert [item["job_id"] for item in response.json()["rejected"]] == ["bad-1", "bad-2"]
    with closing(get_db(web.db_path)) as db:
        assert {row[0] for row in db.execute("SELECT status FROM jobs")} == {"pending"}


def test_score_errors_name_the_job_and_every_invalid_field():
    evaluation = _evaluation("job-1", core_duties={"evidence": "x", "score": 41}, practical_fit=None, reason=" ")
    with pytest.raises(AgentRequestError) as error:
        validate_agent_evaluations([evaluation], 70)
    for expected in ("job-1", "core_duties.score 必须是 0-40 的整数", "practical_fit", "reason"):
        assert expected in str(error.value)


@pytest.mark.parametrize("change", [
    {}, {"core_duties": 1}, {"caps": "x"}, {"caps": None}, {"reason": None}, {"missing": None},
    {"transferable_evidence": {"score": 3.5}}, {"tools_industry": {"score": True}}, {"tools_industry": {"score": "3"}},
    {"core_duties": {"score": float("inf")}}, {"core_duties": {"score": float("nan")}}, {"core_duties": {"score": 34.0}},
])
def test_score_explanation_agrees_with_validation(change):
    score = {**_agent_score(), **change}
    assert (validate_structured_score_payload(score) is None) == bool(structured_score_errors(score))


def test_low_score_with_greeting_explains_capped_score():
    with pytest.raises(AgentRequestError, match="封顶后得分 55，未达到通过线 70"):
        validate_agent_evaluations([_evaluation("job-1", caps=["technical_required"])], 70)


@pytest.mark.parametrize("caps", [["technical_requirement"], ["technical_required", "too_junior"], [1]])
def test_unknown_caps_are_refused_with_the_valid_names(caps):
    with pytest.raises(AgentRequestError) as error:
        validate_agent_evaluations([_evaluation("job-1", caps=caps)], 70)

    message = str(error.value)
    assert "job-1" in message and str(caps[-1]) in message
    assert all(name in message for name in CAP_LIMITS)


def test_unknown_caps_from_an_ai_provider_are_still_ignored():
    result = validate_structured_score_payload({**_agent_score(), "caps": ["invented_by_model"]})
    assert result is not None and result.caps == ()


@pytest.mark.parametrize("value", [float("inf"), float("nan"), 70.9])
def test_non_whole_numbers_are_rejected_without_server_error(web, value):
    response = web.request("/api/agent/config/preview", "POST", payload={"preferences": {"score_threshold": value}})
    assert response.status == 400
    assert "score_threshold" in response.json()["error"]


def test_infinite_component_score_is_a_client_error(web):
    evaluation = _evaluation("job-1", core_duties={"evidence": "x", "score": float("inf")})
    response = web.request("/api/agent/evaluations", "POST", payload={"evaluations": [evaluation]})
    assert response.status == 400


def test_added_platform_inherits_current_keywords_and_cities(config_file):
    config = config_file(SAVED)
    updated, _ = apply_preferences(config, {"platform_order": ["boss", "zhilian", "51job"]})

    platforms = normalize_collection_options(updated)["platforms"]
    assert list(platforms) == ["boss", "zhilian", "51job"]
    for search in platforms.values():
        assert search["keywords"] == ["AI"]
        # 51job ships with Shanghai, which this user never chose.
        assert search["cities"] == ["杭州"]


def test_platform_keeps_its_own_saved_search(config_file):
    own = {"keywords": ["数据"], "cities": ["北京"]}
    config = config_file({**SAVED, "platforms": {**SAVED["platforms"], "zhilian": {"enabled": False, "search": own}}})
    updated, _ = apply_preferences(config, {"platform_order": ["boss", "zhilian"]})

    search = normalize_collection_options(updated)["platforms"]["zhilian"]
    assert (search["keywords"], search["cities"]) == (["数据"], ["北京"])


def test_enabled_platform_keeps_a_city_equal_to_the_default(config_file):
    enabled = {"enabled": True, "search": {"keywords": ["AI"], "cities": ["上海"]}}
    config = config_file({
        **SAVED, "collection": {"default_order": ["boss", "51job"]}, "platforms": {**SAVED["platforms"], "51job": enabled},
    })
    updated, _ = apply_preferences(config, {"platform_order": ["51job", "boss"]})
    assert updated["platforms"]["51job"]["search"]["cities"] == ["上海"]


def test_preferences_match_what_collection_uses_after_web_changes(config_file):
    # The Web workbench saves only the platform section when it starts a collection.
    config = config_file({
        "search": {"keywords": ["旧关键词"], "cities": ["北京"]}, "platforms": {"boss": {"enabled": True, "search": BOSS_SEARCH}},
    })
    preferences = agent_preferences(config)
    collected = normalize_collection_options(config)["platforms"]["boss"]
    assert preferences["keywords"] == collected["keywords"] == ["AI"]
    assert preferences["cities"] == collected["cities"] == ["杭州"]


def test_changes_go_to_the_enabled_platform_not_a_stale_order(config_file):
    config = config_file({**SAVED, "collection": {"default_order": ["zhilian"]}})
    updated, _ = apply_preferences(config, {"keywords": ["后端"]})
    options = normalize_collection_options(updated)
    assert agent_preferences(config)["platform_order"] == options["platform_order"] == ["boss"]
    assert options["platforms"]["boss"]["keywords"] == ["后端"]


def test_preview_and_onboarding_report_what_blocks_collection(web, config_file):
    config_file(SAVED)
    ready = web.request("/api/agent/onboarding").json()
    assert (ready["ready_for_collection"], ready["collection_blocker"]) == (True, None)

    change = {"preferences": {"platform_order": ["shixiseng"]}}
    assert "实习" in web.request("/api/agent/config/preview", "POST", payload=change).json()["collection_blocker"]
    applied = web.request("/api/agent/config/apply", "POST", payload={**change, "confirm": True})
    assert applied.status == 200
    blocked = web.request("/api/agent/onboarding").json()
    assert blocked["missing"] == ready["missing"]
    assert blocked["ready_for_collection"] is False
    assert "实习" in blocked["collection_blocker"]


def test_onboarding_accepts_preferences_saved_by_the_web_workbench(web, config_file):
    config_file({"platforms": {"boss": {"enabled": True, "search": BOSS_SEARCH}}})
    payload = web.request("/api/agent/onboarding").json()
    assert [item["key"] for item in payload["missing"]] == ["resume"]
    assert payload["ready_for_collection"] is True


def test_apply_does_not_lose_a_concurrent_settings_save(web, config_file, monkeypatch):
    config_file(SAVED)
    service, other = web.service, []
    original = service._agent_preferences_from_request

    def read_then_race():
        result = original()
        other.append(Thread(target=web.request, args=("/api/config/blocked-companies", "POST"),
                            kwargs={"payload": {"company": "Blocked"}}))
        other[0].start()
        # Long enough for the other save to finish if the lock is not held.
        other[0].join(timeout=0.5)
        return result

    monkeypatch.setattr(service, "_agent_preferences_from_request", read_then_race)
    response = web.request(
        "/api/agent/config/apply", "POST", payload={"preferences": {"score_threshold": 80}, "confirm": True},
    )
    other[0].join(timeout=5)

    assert response.status == 200
    saved = load_config(web.config_path)
    assert saved["scoring"]["threshold"] == 80
    assert saved["profile"]["blocked_companies"] == ["Blocked"]


def test_tools_explain_how_to_authenticate_without_returning_the_token(web):
    response = web.request("/api/agent/tools")
    assert response.json()["authentication"]["header"] == "X-CareerFlow-Token"
    assert web.token.encode() not in response.body
