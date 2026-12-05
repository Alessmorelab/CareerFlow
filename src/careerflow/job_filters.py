"""Shared job filtering helpers."""

import math
import re
import unicodedata

CITY_SEPARATOR = "·"


def escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def job_keyword_match_clause(keyword: str) -> tuple[str, list[str]]:
    """Build a literal substring match across the searchable job fields."""
    # Escape backslashes first so user input cannot become LIKE syntax.
    escaped = escape_like(keyword)
    pattern = f"%{escaped}%"
    columns = ("title", "company", "jd", "score_reason")
    clause = " OR ".join(f"{column} LIKE ? ESCAPE '\\'" for column in columns)
    return f"({clause})", [pattern] * len(columns)


def city_base_name(city: str) -> str:
	"""Return the city part of a platform label such as 上海·浦东新区."""
	return str(city or "").strip().split(CITY_SEPARATOR)[0].strip()


def city_match_clause(cities: list[str]) -> tuple[str, list[str]]:
	"""Build a SQL condition matching whole cities, district-suffixed labels included."""
	clauses: list[str] = []
	params: list[str] = []
	for city in cities:
		base = city_base_name(city)
		if not base:
			continue
		clauses.append("TRIM(COALESCE(city, '')) = ? OR TRIM(COALESCE(city, '')) LIKE ? ESCAPE '\\'")
		params.extend([base, f"{escape_like(base)}{CITY_SEPARATOR}%"])
	return (f"({' OR '.join(clauses)})" if clauses else "1=0"), params


def matching_deal_breaker(text: str, deal_breakers: list[str]) -> str | None:
    """Return the first deal-breaker keyword found in text."""
    text_lower = text.lower()
    for keyword in deal_breakers:
        cleaned_keyword = keyword.strip()
        if cleaned_keyword and cleaned_keyword.lower() in text_lower:
            return keyword
    return None


def matching_blocked_company(company: str, blocked_companies: list[str]) -> str | None:
    """Return the first blocked-company rule contained in a company name."""
    company_lower = str(company or "").strip().lower()
    for rule in blocked_companies or []:
        cleaned_rule = str(rule or "").strip()
        if cleaned_rule and cleaned_rule.lower() in company_lower:
            return cleaned_rule
    return None


def blocked_company_clause(blocked_companies: list[str]) -> tuple[str, list[str]]:
    """Build literal substring exclusions using the same rules as prefilter."""
    rules = [value.strip().lower() for value in blocked_companies or [] if isinstance(value, str) and value.strip()]
    conditions = ["instr(lower(COALESCE(company, '')), ?) = 0" for _ in rules]
    return (" AND ".join(conditions) or "1=1"), rules


def job_numeric_filters(salary_min, salary_max, hr_days) -> tuple[list[str], list]:
    conditions, params = [], []
    for expression, value in (
        ("salary_max_k >= ?", salary_min),
        ("salary_min_k <= ?", salary_max),
        ("hr_active_days <= ?", hr_days),
    ):
        if value is not None:
            conditions.append(expression)
            params.append(value)
    return conditions, params


_HR_ACTIVE_NOISE = ("来自boss直聘", "boss直聘", "kanzhun", "直聘", "boss", "来自")
_HR_ACTIVE_DAY_PATTERNS = (
    (re.compile(r"(\d+)\s*日内"), 1),
    (re.compile(r"(\d+)\s*周内"), 7),
    (re.compile(r"(\d+)\s*月内"), 30),
    (re.compile(r"(\d+)\s*年内"), 365),
)


def parse_hr_active_days(value: str) -> int | None:
    """Parse BOSS 招聘者活跃度文案为“最多多少天前活跃”，无法识别时返回 None。

    BOSS 详情页会把渠道水印插进文案（如「刚刚kanzhun活跃」「2直聘月内活跃」），
    先剔除这些噪声再匹配。未知活跃度返回 None，由调用方决定是否保留。
    """
    text = str(value or "").strip().lower()
    for noise in _HR_ACTIVE_NOISE:
        text = text.replace(noise, "")
    text = text.replace(" ", "")
    if not text:
        return None
    if any(marker in text for marker in ("刚刚", "今日", "在线")):
        return 0
    for pattern, unit_days in _HR_ACTIVE_DAY_PATTERNS:
        match = pattern.search(text)
        if match:
            return int(match.group(1)) * unit_days
    if "本周" in text:
        return 7
    if "本月" in text:
        return 30
    if "半年前" in text:
        # 半年前 = 超过半年，避免与「近半年活跃」在 180 天阈值上混淆。
        return 181
    if "半年" in text:
        return 180
    return None


def hr_active_limit_days(profile: dict) -> int:
    """Return the configured maximum HR inactivity in days (0 = 不限制)."""
    try:
        value = int(profile.get("hr_active_max_days", 0) or 0)
    except (TypeError, ValueError):
        return 0
    return max(value, 0)


_SALARY_PATTERN = re.compile(
    r"(?P<first>\d+(?:\.\d+)?)\s*(?P<first_unit>[kw万千元])?"
    r"(?:\s*[-~—–至]\s*(?P<second>\d+(?:\.\d+)?)\s*(?P<second_unit>[kw万千元])?)?",
    re.IGNORECASE,
)
_SALARY_UNIT = {"k": 1, "千": 1, "w": 10, "万": 10, "元": 0.001}
_DAILY_SALARY = re.compile(r"(?:/|每)\s*(?:天|日)|日薪|日结")
_YEARLY_SALARY = re.compile(r"/\s*(?:年|12\s*个月)|年薪")
_OTHER_PERIOD = re.compile(r"(?:/|每)\s*(?:周|小时|时)|周薪|时薪|周结")


def parse_monthly_salary_k(salary: str, *, include_daily: bool = True) -> tuple[float, float] | None:
    """Normalize salary ranges into K per month, including comparable day rates."""
    text = unicodedata.normalize("NFKC", str(salary or "")).lower()
    text = re.sub(r"(?<=\d),(?=\d{3}(?!\d))", "", text)
    daily = bool(_DAILY_SALARY.search(text))
    if _OTHER_PERIOD.search(text) or (daily and not include_daily):
        return None
    match = _SALARY_PATTERN.search(text)
    if not match:
        return None
    start, start_unit, end, end_unit = match.groups()
    if not (start_unit or end_unit):
        return None
    first = float(start) * _SALARY_UNIT[start_unit or end_unit]
    last = float(end) * _SALARY_UNIT[end_unit or start_unit] if end else first
    factor = 21.75 if daily else (1 / 12 if _YEARLY_SALARY.search(text) else 1)
    if first <= 0 or last <= 0 or not math.isfinite(max(first, last) * factor):
        return None
    return round(min(first, last) * factor, 12), round(max(first, last) * factor, 12)
