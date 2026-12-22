"""Read job pages in the user's connected Chrome profile."""

from __future__ import annotations

import re
from collections.abc import Mapping
from threading import Event
from urllib.parse import urlencode, urlsplit

from careerflow import browser
from careerflow.cities import get_city_map
from careerflow.collection.base import CollectionError
from careerflow.collection.models import JobCandidate, PlatformCollectionResult
from careerflow.collection.text import clean_job_description
from careerflow.platform_safety import PlatformAccessGuard, PlatformSafetyStop

HOST = "www.shixiseng.com"
SEARCH_PATH = "/interns"
JOB_PATH = re.compile(r"/intern/(inn_[A-Za-z0-9]{1,80})")
RANGE_SEPARATOR = r"\s*[-‐‑‒–—−－~～至]\s*"
SOURCE_HINT = "请在 CareerFlow 连接的 Chrome 中登录实习僧，并保持实习僧标签页打开。"
SAFETY_STOP_HINT = "实习僧访问已达到页面额度或处于安全暂停。"
# The site filters by one value per group. Labels are what the settings page shows and
# stores; values are what the site puts in the address when its own filter is clicked.
SHIXISENG_FILTER_OPTIONS: dict[str, dict[str, str]] = {
    "months": {"1个月": "1", "2个月": "2", "3个月": "3", "3个月以上": "4"},
    "days": {"1天": "1", "2天": "2", "3天": "3", "4天": "4", "5天": "5", "6天及以上": "6"},
    "degree": {"大专": "大专", "本科": "本科", "硕士": "硕士", "博士": "博士"},
    "salary": {"100以下": "0-100", "100-150": "100-150", "150-200": "150-200", "200-300": "200-300", "300以上": "300-"},
    "official": {"提供转正": "entry", "不提供转正": "noentry", "面议": "notsure"},
    "enterprise": {"知名企业": "china500"},
    "publish_time": {"一天内": "day", "一周内": "wek", "一月内": "mon"},
}
SHIXISENG_FILTER_PARAMS = {
    "months": "months", "days": "days", "degree": "degree", "salary": "salary",
    "official": "official", "enterprise": "enterprise", "publish_time": "publishTime",
}
RISK_CHECK = r"""
const visible = el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
const displayed = el => {
    if (!visible(el)) return false;
    // The site preloads the challenge in a transparent wrapper before displaying it.
    for (let parent = el; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).opacity === '0') return false;
    }
    return true;
};
const text = el => el?.innerText?.trim() || '';
if (location.protocol !== 'https:' || location.host !== 'www.shixiseng.com') return {risk:'unexpected_page'};
if (document.readyState === 'loading') return {risk:'loading'};
const head = document.title + ' ' + (document.body?.innerText || '').slice(0, 500);
if (Array.from(document.querySelectorAll('iframe[src*="captcha"], [class*="captcha"], [id*="captcha"]')).some(displayed)
    || /安全验证|滑块验证|访问过于频繁|访问受限|请求被拦截|403 Forbidden/.test(head)) return {risk:'blocked'};
if (/^\/(?:user\/)?(?:login|signin)\b/.test(location.pathname)
    || Array.from(document.querySelectorAll('input[type="password"], input[placeholder*="短信验证码"]')).some(visible)
    || /登录后查看|登录后继续|登录失效/.test(head)) return {risk:'login_required'};
"""
READ_SESSION = (
    """(() => {
"""
    + RISK_CHECK
    + """
return {loggedIn: Array.from(document.querySelectorAll('.login-status .logined, .login-status.logined, .logined')).some(visible)};
})()"""
)
READ_RESULTS = (
    r"""(() => {
"""
    + RISK_CHECK
    + r"""
if (!/^\/interns\/?$/.test(location.pathname)) return {risk:'unexpected_page'};
if (/登录\s*[/／]\s*注册/.test(head)) return {risk:'login_required'};
const anchors = Array.from(document.querySelectorAll('a[href]')).filter(visible);
const cards = anchors.filter(a=>a.classList.contains('title'));
const links = (cards.length ? cards : anchors).filter(a=>/^https:\/\/www\.shixiseng\.com\/intern\/inn_[A-Za-z0-9]+(?:[?#]|$)/.test(a.href));
const jobs = [...new Set(links.map(a=>a.href))].slice(0,20);
const nextButton = Array.from(document.querySelectorAll('.el-pagination .btn-next')).find(visible);
const empty = Array.from(document.querySelectorAll('p,span,div')).some(e=>visible(e) && /^(暂无相关职位|没有找到相关职位|没有找到符合条件的职位)$/.test(text(e)));
const titles = Object.fromEntries(links.filter(a=>a.classList.contains('title')).map(a=>[a.href,text(a)]));
return {
  url: location.href, jobs, titles, empty,
  page: Number(text(document.querySelector('.el-pager .active'))) || 1,
  hasNext: Boolean(nextButton && !nextButton.disabled),
};
})()"""
)
CLICK_NEXT_RESULTS = (
    r"""(() => {
"""
    + RISK_CHECK
    + r"""
const button = Array.from(document.querySelectorAll('.el-pagination .btn-next')).find(visible);
if (!button || button.disabled) return {clicked:false};
button.click();
return {clicked:true};
})()"""
)
READ_DETAIL = (
    r"""(() => {
"""
    + RISK_CHECK
    + r"""
if (!/^\/intern\/inn_[A-Za-z0-9]+$/.test(location.pathname)) return {risk:'unexpected_page'};
const lines = value => value.split(/\n/).map(x=>x.trim()).filter(Boolean);
const bodyLines = lines(text(document.body));
const sections = bodyLines.map(x=>x.match(/^(职位描述|投递要求|工作地点|公司简介|职位百科|产品服务)(?:\s*[:：]\s*(.*))?$/));
const sectionIndex = label => sections.findIndex(match=>match?.[1] === label);
const sectionValue = label => {
  const index = sectionIndex(label);
  return index < 0 ? '' : (sections[index][2] || (!sections[index+1] && bodyLines[index+1]) || '');
};
const jdStart = sectionIndex('职位描述');
const jdEnd = sections.findIndex((match,i)=>i>jdStart && match);
const jobHeader = text(document.querySelector('.intern-detail-page .job-header'));
const nearby = jdStart >= 0 ? bodyLines.slice(Math.max(0,jdStart-18),jdStart) : bodyLines.slice(0,24);
const header = jobHeader ? lines(jobHeader) : nearby;
const jd = jdStart < 0 ? '' : [sections[jdStart][2], ...bodyLines.slice(jdStart+1,jdEnd < 0 ? undefined : jdEnd)]
  .filter(Boolean).join('\n').slice(0,12000);
const heading = Array.from(document.querySelectorAll('h1, h2')).find(e=>visible(e) && !/^(实习僧|职位描述)$/.test(text(e)));
const titleParts = document.title.split(/实习招聘-|招聘-|-实习僧$/);
const headingText = text(heading);
const properTitle = headingText && !/[\uE000-\uF8FF]/.test(headingText) ? headingText : (titleParts.length>=3 ? titleParts[0].trim() : '');
// The company card can contain a slogan and benefit tags before industry, ownership and size.
const companyStart = sectionIndex('公司简介');
const companyEnd = sections.findIndex((match,i)=>i>companyStart && match);
const info = companyStart < 0 ? [] : bodyLines.slice(
  companyStart + (sections[companyStart][2] ? 1 : 2), companyEnd < 0 ? undefined : companyEnd
);
const labeled = label => info.find(line=>label.test(line))?.replace(label, '').trim() || '';
const size = info.find(line=>/^\d+(?:\s*[-‐‑‒–—−－~～至]\s*\d+)?\s*人(?:以上|以下)?$/.test(line));
const ownership = /^(?:民营企业|私营企业|国有企业|国企|外资企业|外商独资|合资企业|中外合资|上市公司|事业单位|政府机关|非营利组织|其他)$/;
const ownershipIndex = info.findIndex(line=>ownership.test(line));
const industry = ownershipIndex > 0 ? info[ownershipIndex-1] : '';
return {
  url:location.href, title:properTitle, company:sectionValue('公司简介'), header,
  company_industry: labeled(/^(?:公司|所属)?行业\s*[:：]\s*/) || industry,
  company_size: labeled(/^(?:公司|人员)?规模\s*[:：]\s*/) || size || '',
  facts: [...new Set([...header, ...nearby])].filter(line => /[/／]\s*(?:天|日|周|小时|时)|实习.*个月|薪资面议/.test(line)
      || /^(?:学历(?:要求)?\s*[:：]\s*)?(?:大专|本科|硕士|博士|不限)$/.test(line)).join(' '),
  address: sectionValue('工作地点'), jd,
};
})()"""
)


def site_url(value):
    try:
        url = urlsplit(str(value or ""))
        if url.scheme == "https" and url.netloc == HOST:
            return url
    except ValueError:
        pass
    return None


def target_id(target):
    return str(target.get("targetId") or target.get("id") or "")


def platform_tabs(targets):
    return [row for row in targets if isinstance(row, Mapping) and target_id(row) and site_url(row.get("url"))]


NATIONWIDE_ALIASES = {"不限", "不限（全国）", "不限(全国)", "全国"}


def normalize_search_cities(values) -> list[str]:
    """The internship site accepts names, including 全国, without BOSS codes."""
    if isinstance(values, str):
        values = [values]
    if not isinstance(values, list) or not all(isinstance(item, str) for item in values):
        raise ValueError("实习僧城市必须是城市名称列表")
    catalog = get_city_map()
    names: list[str] = []
    for item in values:
        for part in re.split(r"[,，、\n]", item):
            name = part.strip()
            if not name:
                continue
            if name in NATIONWIDE_ALIASES:
                name = "全国"
            elif name not in catalog and name.removesuffix("市") in catalog:
                name = name.removesuffix("市")
            if name not in names:
                names.append(name)
    if "全国" in names and len(names) > 1:
        raise ValueError("实习僧城市不限（全国）不能与具体城市同时选择，请重新选择。")
    return names


def normalize_shixiseng_search_filters(filters) -> dict[str, str]:
    """Keep one known label per filter group and drop everything else."""
    if not isinstance(filters, dict):
        return {}
    normalized = {}
    for key, options in SHIXISENG_FILTER_OPTIONS.items():
        value = filters.get(key)
        if isinstance(value, list):
            value = value[0] if value else ""
        label = str(value or "").strip()
        if label in options:
            normalized[key] = label
    return normalized


def search_url(city: str, keyword: str, filters=None, sort: str = "default") -> str:
    cleaned = str(city or "").strip()
    city = "全国" if not cleaned or cleaned in NATIONWIDE_ALIASES else cleaned
    query = {"keyword": keyword, "city": city, "type": "intern"}
    for key, label in normalize_shixiseng_search_filters(filters).items():
        query[SHIXISENG_FILTER_PARAMS[key]] = SHIXISENG_FILTER_OPTIONS[key][label]
    if sort == "newest":
        query["sortType"] = "zj"
    return f"https://{HOST}{SEARCH_PATH}?" + urlencode(query)


def job_url(value):
    url = site_url(value)
    match = JOB_PATH.fullmatch(url.path) if url else None
    return (match[1], f"https://{HOST}{url.path}") if match else None


def read_page(runtime, tab, script, guard=None):
    raw = runtime.evaluate(tab, script, timeout=5)
    if not isinstance(raw, dict):
        raise CollectionError("selector_changed", "未读取到实习僧网页所需内容。")
    if raw.get("risk") == "blocked":
        if guard:
            guard.lock("shixiseng_browser_blocked")
        raise CollectionError("restricted_page", "实习僧网页出现访问限制，已停止。")
    if raw.get("risk") == "login_required":
        raise CollectionError("login_required", SOURCE_HINT)
    if raw.get("risk"):
        raise CollectionError("selector_changed", "实习僧网页未就绪或结构不匹配，已停止。")
    return raw


def _detail_city(address: str, facts: str, cities: list[str], header: list[str]) -> str:
    if not address and not facts and not header:
        return ""
    labels: dict[str, str] = {}
    for name in (*cities, *get_city_map()):
        if name != "全国" and (base := name.removesuffix("市")):
            labels.setdefault(base, name)

    # The explicit work address outranks a city token in the header. A province
    # prefix may be followed by slashes, or run directly into the city name.
    address = re.sub(r"^(?:(?![省市区县旗])[\u3400-\u9fff]){2,8}(?:省|自治区)[\s/／·]*", "", address, count=1)
    boundary = r"(?=$|市|[\s/／·,，、]|(?:(?![省市区县旗])[\u3400-\u9fff]){1,10}(?:区|县|旗))"
    for base in sorted(labels, key=len, reverse=True):
        if re.match(rf"{re.escape(base)}{boundary}", address):
            return labels[base]

    header_cities = {labels[key] for line in header if (key := line.removesuffix("市")) in labels}
    if len(header_cities) == 1:
        return header_cities.pop()
    for base, label in labels.items():
        if re.search(rf"(?<![\u4e00-\u9fff]){re.escape(base)}(?:市)?(?![\u4e00-\u9fff])", facts):
            return label
    return ""


def build_candidate(raw, cities, keyword, *, fallback_title=""):
    if not (identity := job_url(raw.get("url"))):
        return None
    title, company, jd, facts, address = (
        str(raw.get(k) or "").strip() for k in ("title", "company", "jd", "facts", "address")
    )

    def visible_name(value):
        return value if len(value) <= 200 and not any("\ue000" <= char <= "\uf8ff" for char in value) else ""

    def company_field(key):
        value = raw.get(key)
        if not isinstance(value, str) or len(value.strip().splitlines()) != 1:
            return ""
        return visible_name(clean_job_description(value))

    title = visible_name(title) or visible_name(fallback_title) or "职位名称待核对"
    company = visible_name(company) or "公司未知"
    industry = company_field("company_industry")
    size = company_field("company_size")
    if not re.fullmatch(rf"\d+(?:{RANGE_SEPARATOR}\d+)?\s*人(?:以上|以下)?", size):
        size = ""
    if industry in {"暂无", "未知", "不限", "公司简介", "所属行业", "公司行业"} or not re.search(r"[a-zA-Z\u3400-\u9fff]", industry):
        industry = ""
    header = raw.get("header")
    header = [line for line in header if isinstance(line, str)] if isinstance(header, list) else []
    city = _detail_city(address, facts, cities, header)
    normalized_cities = ["全国" if str(c or "").strip() in NATIONWIDE_ALIASES else str(c or "").strip() for c in cities]
    if city and "全国" not in normalized_cities and city not in normalized_cities:
        return None
    pay = re.search(
        rf"(?<![\d.])\d+(?:\.\d+)?(?:{RANGE_SEPARATOR}\d+(?:\.\d+)?)?\s*(?:元\s*)?[/／]\s*(?:天|日|周|小时|时)", facts,
    )
    salary = pay[0] if pay else "薪资面议" if "薪资面议" in facts else ""
    days = re.search(rf"(?<![0-9])([1-7])(?:{RANGE_SEPARATOR}([1-7]))?\s*天\s*[/／]\s*周", facts)
    month = re.search(rf"实习\s*[1-9][0-9]?(?:{RANGE_SEPARATOR}[1-9][0-9]?)?\s*个月", facts)
    degree = re.search(r"(?<![\u4e00-\u9fff])(大专|本科|硕士|博士|不限)(?![\u4e00-\u9fff])", facts)
    terms = [match[0] for match in (days, month) if match]
    if terms:
        jd = f"实习安排：{'，'.join(terms)}\n{jd}"
    return JobCandidate(
        platform="shixiseng",
        source_job_id=identity[0],
        url=identity[1],
        title=title,
        company=company,
        company_industry=industry,
        company_size=size,
        jd=jd,
        city=city,
        source_keyword=keyword,
        salary=salary,
        education=degree[1] if degree else "",
    )


class BrowserShixisengCollector:
    platform = "shixiseng"

    def __init__(self, config, conn, *, runtime=browser):
        self.runtime = runtime
        self.guard = PlatformAccessGuard(conn, config, "collect", platform=self.platform)
        self._results_tab = None

    def collect(self, request, hooks):
        stop = hooks.stop_event or Event()
        stopped = PlatformCollectionResult(self.platform, "stopped", "user_stopped", "实习僧采集已停止")
        details = {}
        handled = set()
        saved = 0
        updated = 0
        try:
            self.guard.ensure_unlocked()
            tabs = platform_tabs(self.runtime.get_page_targets())
            if not tabs:
                raise CollectionError("search_tab_required", SOURCE_HINT)
            # The signed-in header is a visible signal. Do not inspect cookies or saved credentials.
            session = read_page(self.runtime, target_id(tabs[0]), READ_SESSION, self.guard)
            if session.get("loggedIn") is not True:
                raise CollectionError("login_required", SOURCE_HINT)
            for city in request.cities:
                for keyword in request.keywords:
                    url = search_url(city, keyword, request.filters, request.sort)
                    for page in range(1, request.max_pages + 1):
                        if stop.wait(2):
                            return stopped
                        hooks.on_event(phase="searching", city=city, keyword=keyword, page=page)
                        if page == 1:
                            self._close_results()
                            hits = self._open_results(url)
                        else:
                            hits = self._next_results(hits, stop)
                            if hits is None:
                                return stopped
                        if not site_url(hits.get("url")) or not isinstance(hits.get("jobs"), list):
                            raise CollectionError("selector_changed", "未识别实习僧结果页。")
                        if not hits["jobs"]:
                            if hits.get("empty") is True:
                                break
                            raise CollectionError("selector_changed", "未找到可识别的岗位链接，已停止。")
                        titles = hits.get("titles") if isinstance(hits.get("titles"), dict) else {}
                        detail_failure = None
                        kept_from_list = 0
                        for link in hits["jobs"]:
                            if stop.is_set():
                                return stopped
                            if not (identity := job_url(link)) or identity[0] in handled:
                                continue
                            if detail_failure is None:
                                try:
                                    if identity[0] not in details:
                                        if stop.wait(2):
                                            return stopped
                                        detail = self._open_and_read(identity[1], READ_DETAIL, "detail", 60)
                                        if job_url(detail.get("url")) != identity:
                                            raise CollectionError("selector_changed", "详情页与预期岗位不一致。")
                                        details[identity[0]] = detail
                                except PlatformSafetyStop as exc:
                                    detail_failure = CollectionError(exc.reason, SAFETY_STOP_HINT)
                                except CollectionError as exc:
                                    detail_failure = exc
                            if stop.is_set():
                                return stopped
                            if detail_failure is not None:
                                # Only preserve recognized cards already read. Do not open another page.
                                if link not in titles:
                                    continue
                                detail = {"url": identity[1]}
                            else:
                                detail = details[identity[0]]
                            candidate = build_candidate(detail, [city], keyword, fallback_title=str(titles.get(link) or "").strip())
                            if not candidate:
                                continue
                            handled.add(identity[0])
                            if not hooks.on_list_candidate(candidate):
                                continue
                            if not hooks.on_candidate(candidate):
                                return stopped
                            if not hooks.can_checkpoint():
                                raise CollectionError("persistence_error", "保存实习僧岗位失败，已停止。")
                            receipt = hooks.last_save_receipt() if hooks.last_save_receipt else {}
                            updated += int(bool(receipt.get("updated")))
                            if receipt.get("inserted"):
                                saved += 1
                                if detail_failure is not None:
                                    kept_from_list += 1
                                if saved >= request.max_jobs:
                                    if detail_failure is not None:
                                        break
                                    return PlatformCollectionResult(self.platform, "completed", "completed", "已达到实习僧新增岗位上限")
                        if detail_failure is not None:
                            if kept_from_list:
                                raise CollectionError(
                                    detail_failure.code, f"{detail_failure.message}已保留 {kept_from_list} 条列表岗位。",
                                ) from detail_failure
                            raise detail_failure
                        if not hits.get("hasNext"):
                            break
            if not saved and not updated:
                return PlatformCollectionResult(
                    self.platform,
                    "completed_with_shortage",
                    "no_new_jobs",
                    "实习僧未新增岗位，请核对关键词、城市与实习条件。",
                )
            message = f"实习僧网页采集结束，补齐 {updated} 条已有岗位。" if updated else "实习僧网页采集结束"
            return PlatformCollectionResult(self.platform, "completed", "completed", message)
        except PlatformSafetyStop as exc:
            raise CollectionError(exc.reason, SAFETY_STOP_HINT) from None
        finally:
            self._close_results()

    def _open_results(self, url):
        self._results_tab, hits = self._open(url, READ_RESULTS, "search", 20)
        return hits

    def _close_results(self):
        if self._results_tab:
            self.runtime.close_tab(self._results_tab)
            self._results_tab = None

    def _next_results(self, previous, stop):
        """Turn the page with the site's own button; return None once a stop is requested.

        Opening an address with ``page=2`` does not work: the site goes back to page 1.
        """
        self.guard.reserve("search", daily_limit=20)
        clicked = read_page(self.runtime, self._results_tab, CLICK_NEXT_RESULTS, self.guard)
        if clicked.get("clicked") is True:
            # The page number changes at once, the jobs only when the new list has loaded.
            for _ in range(20):
                if stop.wait(0.5):
                    return None
                hits = read_page(self.runtime, self._results_tab, READ_RESULTS, self.guard)
                if hits.get("page") == previous.get("page", 1) + 1 and hits.get("jobs") != previous["jobs"]:
                    return hits
        raise CollectionError("selector_changed", "实习僧翻页后没有加载出新的岗位，已停止。")

    def _open_and_read(self, url, script, action, limit):
        tab, raw = self._open(url, script, action, limit)
        self.runtime.close_tab(tab)
        return raw

    def _open(self, url, script, action, limit):
        """Read a page in a new tab. The caller closes the tab unless reading failed."""
        self.guard.reserve(action, daily_limit=limit)
        # A fresh tab can report about:blank as complete before the requested navigation commits.
        tab = self.runtime.new_tab("about:blank")
        if not tab:
            raise CollectionError("browser_disconnected", "无法打开实习僧页面。")
        try:
            if not self.runtime.navigate(tab, url):
                raise CollectionError("selector_changed", "无法加载实习僧页面。")
            if not self.runtime.wait_for_load(tab, timeout=8):
                raise CollectionError("selector_changed", "实习僧页面未完成加载。")
            return tab, read_page(self.runtime, tab, script, self.guard)
        except BaseException:
            self.runtime.close_tab(tab)
            raise
