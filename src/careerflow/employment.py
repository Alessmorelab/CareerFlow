"""Conservative employment-type checks, independent of campus/social recruitment."""

import re
from collections.abc import Mapping
from typing import Any, Literal

EmploymentType = Literal["internship", "full_time", "part_time", "unknown"]
_EXPLICIT_TYPE = re.compile(r"(?:职位|岗位|工作|招聘|用工)(?:类型|性质)\s*[:：]\s*(实习|全职|兼职)")
_TYPE_NAMES: dict[str, EmploymentType] = {"实习": "internship", "全职": "full_time", "兼职": "part_time"}
# Words that describe a candidate's past internship, not the role being hired.
# Optional spaces cover "实习 经验" the same as "实习经验".
_CANDIDATE_INTERN_TAIL = r"[\s　]*(?:经历|经验|背景)"
# One scan: negation, then a verb, then an optional "can't" (不了), then the role.
# 不会接受 / 并不接受 are negated acceptance. 不拒绝 / 拒绝不了 are negated refusal.
_ROLE_POLARITY = re.compile(
    "(?P<neg>请不要|请勿|不要|没法|无法|不能|不可|不会|并不|不再|没有|并未|并非|别|勿|不得|不|未)?"
    r"[\s　]*"
    "(?P<verb>谢绝|拒绝|拒收|婉拒|严禁|禁止|欢迎|接受|录用|招聘|招收|招)"
    "(?P<unable>不了|不得)?"
    r"(?P<scope>(?:[\s　]|[\u4e00-\u9fff]){0,6}?)"
    + rf"实习(?!{_CANDIDATE_INTERN_TAIL})"
)
# "不接受短期实习" turns down one kind of internship; the role itself can still be one.
_PARTIAL_REFUSAL = re.compile(r"短期|寒假|暑期|暑假|远程|线上|兼职")
_REFUSE_VERBS = frozenset({"谢绝", "拒绝", "拒收", "婉拒", "严禁", "禁止"})
_NON_INTERN_ROLE = re.compile(rf"非实习(?!{_CANDIDATE_INTERN_TAIL})")
# Affirmative full-time role. 接受全职 means "also acceptable", and 非/不是/并非 negates it.
_EXCLUSIVE_FULL_TIME_JOB = re.compile(
    r"只招正式|(?<!不是)(?<!并非)(?<!非)(?<!接受)(?<!应聘)(?<!竞聘)(?<!转)(?<!转为)"
    r"(?:全职岗位|正式岗位)"
)
# "本岗位为全职" / "岗位性质为全职" name the role. A candidate's 实习经验 does not cancel it.
_DECLARED_FULL_TIME = re.compile(
    r"(?:本岗位|该岗位|此岗位|此岗|岗位性质|岗位类型|工作性质|用工性质)"
    r"(?<!不)(?:是|为)[\s　]*全职"
)
# Conjunctions that name internship as a role alongside another type.
_JD_ALSO_INTERNSHIP = re.compile(
    rf"(?:或|和|及|与)实习(?!{_CANDIDATE_INTERN_TAIL})|实习或|实习亦可|亦可实习|也招实习"
)

# BOSS search-card tag such as 「5天/周」 or 「3个月」; the collector stamps
# BOSS_INTERNSHIP_CARD into employment_source only when the internship-only
# search filter has been verified, so classify_employment can treat the
# persisted evidence as one internship signal alongside title/JD signals.
BOSS_INTERNSHIP_CARD = "boss_internship_card"
# BOSS shows pay per day together with days per week only for internships.
_DAILY_PAY = re.compile(r"[/／]\s*天\s*$")
_DAYS_PER_WEEK = re.compile(r"^\s*\d+\s*天/周\s*$")
_INTERNSHIP_CARD_TAG = re.compile(r"^\s*\d+\s*(?:天/周|个月)\s*$")


def _role_marks(text: str) -> tuple[bool, bool]:
    """Return whether text denies the internship role, and whether it offers that role.

    A refusal verb counts only when it is not itself negated. An acceptance verb
    counts as denial when it is negated (不会接受). Candidate 经验/经历/背景 never counts.
    """
    denies = bool(_NON_INTERN_ROLE.search(text))
    offers = False
    for match in _ROLE_POLARITY.finditer(text):
        negated = bool(match.group("neg") or match.group("unable"))
        refuses = negated != (match.group("verb") in _REFUSE_VERBS)
        if refuses and _PARTIAL_REFUSAL.search(match.group("scope")):
            continue
        if match.group("verb") in _REFUSE_VERBS:
            if not negated:
                denies = True
        elif negated:
            denies = True
        else:
            offers = True
    return denies, offers


def _exclusive_full_time_jd(jd: str, offers_role: bool) -> bool:
    """True when the JD states a full-time role and does not also accept internship."""
    if offers_role or _JD_ALSO_INTERNSHIP.search(jd):
        return False
    return bool(_EXCLUSIVE_FULL_TIME_JOB.search(jd) or _DECLARED_FULL_TIME.search(jd))


def has_internship_card_tag(tags) -> bool:
    """卡片标签里有「X天/周」或「X个月」。"""
    return any(
        isinstance(tag, str) and _INTERNSHIP_CARD_TAG.fullmatch(tag)
        for tag in (tags or [])
    )


def _has_internship_pay(job: Mapping[str, Any]) -> bool:
    """BOSS lists both a daily wage and days per week, e.g. 「150-200元/天」 with 「5天/周」."""
    return bool(
        _DAILY_PAY.search(str(job.get("salary") or ""))
        and _DAYS_PER_WEEK.fullmatch(str(job.get("experience") or ""))
    )


def classify_employment(job: Mapping[str, Any]) -> EmploymentType:
    """Require positive evidence; contradictory title/JD signals remain unknown."""
    title = str(job.get("title") or "")
    jd = str(job.get("jd") or "")
    # A negative internship statement must not become positive internship evidence.
    # The same denial in the JD outranks a search-card tag.
    title_denies, title_offers = _role_marks(title)
    jd_denies, jd_offers = _role_marks(jd)
    denies_internship = title_denies or jd_denies
    signals: set[EmploymentType] = set()
    if denies_internship or re.search(r"全职(?![\s　]*实习)|正式岗", title) or _exclusive_full_time_jd(jd, title_offers or jd_offers):
        signals.add("full_time")
    if not denies_internship and re.search(r"实习|\bintern(?:ship)?\b", title, re.I):
        signals.add("internship")
    if re.search(r"兼职", title):
        signals.add("part_time")
    if (str(job.get("source_platform") or "boss") == "boss"
            and (job.get("employment_source") == BOSS_INTERNSHIP_CARD or _has_internship_pay(job))
            and not denies_internship):
        signals.add("internship")
    signals.update(_TYPE_NAMES[match] for match in _EXPLICIT_TYPE.findall(jd))
    # Daily pay alone, campus recruitment and past internship experience are not proof.
    return next(iter(signals)) if len(signals) == 1 else "unknown"


_LISTED_TYPES = {**{name: name for name in _TYPE_NAMES}, "实习生": "实习", "兼职/临时": "兼职"}


def chosen_job_type(filters: Any) -> str:
    """The one 求职类型 chosen for a platform other than BOSS; empty means 不限."""
    value = _mapping(filters).get("job_type")
    if isinstance(value, list):
        value = value[0] if value else ""
    label = str(value or "").strip()
    return label if label in _TYPE_NAMES else ""


def search_words(keyword: str, job_type: str) -> str:
    """Ask for the type in words: these sites have no filter code that could be verified."""
    return f"{keyword} {job_type}" if job_type in {"实习", "兼职"} and job_type not in keyword else keyword


def listed_job_type(item: Mapping[str, Any]) -> str:
    """The type a site states in one of the fields of a search result, if it states just one."""
    found = set()
    for value in item.values():
        for text in value if isinstance(value, list) else [value]:
            if isinstance(text, str) and text.strip() in _LISTED_TYPES:
                found.add(_LISTED_TYPES[text.strip()])
    return found.pop() if len(found) == 1 else ""


def job_type_of(job: Mapping[str, Any], listed: str = "") -> str:
    """全职 / 兼职 / 实习, or empty when unknown. A title outranks the field: many internships are listed as 全职."""
    kind = classify_employment(job)
    return next((name for name, value in _TYPE_NAMES.items() if value == kind), "") or listed


def job_type_rejection(job: Mapping[str, Any], job_type: str, listed: str = "") -> str:
    """Why a job does not match the type chosen for this collection run."""
    if not job_type:
        return ""
    title = str(job.get("title") or "")
    named = [name for name in _TYPE_NAMES if name in title]
    if len(named) > 1 and classify_employment(job) == "unknown":  # "AI实习生/兼职" takes both
        return "" if job_type in named else f"求职类型不符：这是{'或'.join(named)}岗位，本次只采集{job_type}"
    actual = job_type_of(job, listed)
    if actual == job_type:
        return ""
    if actual:
        return f"求职类型不符：这是{actual}岗位，本次只采集{job_type}"
    # Ordinary jobs rarely say that they are full-time; internships and part-time jobs always do.
    return "" if job_type == "全职" else f"没有写明是{job_type}岗位，本次只采集{job_type}"


RECRUITMENT_LABELS = {"internship": "实习", "campus": "校招", "experienced": "社招"}


def recruitment_category(job: Mapping[str, Any]) -> str:
    """The one hiring type a job is shown and filtered under.

    An internship for new graduates counts as 实习, so 校招 only holds permanent roles.
    """
    if job.get("source_platform") == "shixiseng" or classify_employment(job) == "internship":
        return "internship"
    value = job.get("recruitment_type")
    return value if value in RECRUITMENT_LABELS else "unknown"


def _mapping(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def selected_job_types(config: Mapping[str, Any]) -> frozenset[str]:
    """求职类型 chosen for BOSS (全职 / 兼职 / 实习); empty means 不限.

    Platform filters override legacy search filters, including an empty mapping.
    """
    boss = _mapping(_mapping(_mapping(config.get("platforms")).get("boss")).get("search"))
    filters = boss.get("filters") if "filters" in boss else _mapping(config.get("search")).get("filters")
    value = _mapping(filters).get("job_type", [])
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, list) or not value or not all(isinstance(item, str) for item in value):
        return frozenset()
    return frozenset(item.strip() for item in value)


def internship_only(config: Mapping[str, Any]) -> bool:
    """Only the explicit BOSS internship-only filter enables this guard.

    Mixed selections must not accidentally turn into an internship-only search.
    """
    return selected_job_types(config) == {"实习"}


def internship_config_error(config: Mapping[str, Any]) -> str:
    """An internship search never overrides the user's acceptance preference."""
    if internship_only(config) and _mapping(config.get("profile")).get("allow_internship") is not True:
        return "仅实习筛选与未开启“接受实习/管培岗位”冲突：请开启该设置或取消仅实习筛选"
    return ""


def internship_rejection(job: Mapping[str, Any], config: Mapping[str, Any]) -> str:
    if job.get("source_platform") == "shixiseng" and _mapping(config.get("profile")).get("allow_internship") is not True:
        return "当前设置不接受实习岗位"
    if str(job.get("source_platform") or "boss") != "boss":
        return ""
    conflict = internship_config_error(config)
    if conflict:
        return conflict
    kind = classify_employment(job)
    if kind == "internship" and _mapping(config.get("profile")).get("allow_internship") is not True:
        return "实习/管培岗位"  # preserve the existing prefilter rejection message
    if not internship_only(config):
        return ""
    if kind == "internship":
        return ""
    if kind in {"full_time", "part_time"}:
        return "仅实习：非实习岗位"
    return "仅实习：职位类型待核实，禁止自动投递"


def collection_type_rejection(job: Mapping[str, Any], config: Mapping[str, Any]) -> str:
    """Why a BOSS job does not match the 求职类型 chosen for this collection run.

    Collection only: collecting 全职 later must not hide internships already in the pool.
    An unverified type passes for 全职/兼职, because BOSS itself applied that filter.
    """
    reason = internship_rejection(job, config)
    selected = selected_job_types(config)
    if reason or not selected:
        return reason
    kind = classify_employment(job)
    label = next((name for name, value in _TYPE_NAMES.items() if value == kind), "")
    if label and label not in selected:
        return f"求职类型不符：这是{label}岗位，本次只采集{'、'.join(sorted(selected))}"
    return ""
