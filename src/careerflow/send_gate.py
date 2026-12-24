"""Whether greetings and applications may go out right now, and if not, why and from when."""

from datetime import datetime, time, timedelta
from typing import Any

from careerflow.clock import Clock
from careerflow.config import DEFAULT_SEND_WINDOWS
from careerflow.throttle import should_take_day_off, validate_send_windows

_WEEKDAYS = "一二三四五六日"
_DAYS_AHEAD = 30


def _windows(throttle: dict[str, Any]) -> list[tuple[time, time]]:
    configured = validate_send_windows(throttle.get("send_windows", list(DEFAULT_SEND_WINDOWS)))
    return [(time(start_h, start_m), time(end_h, end_m)) for start_h, start_m, end_h, end_m in configured]


def _rests_on(throttle: dict[str, Any], moment: datetime) -> str:
    if throttle.get("skip_weekends") is True and moment.weekday() >= 5:
        return "weekend"
    if should_take_day_off(throttle.get("day_off_probability", 0.05), moment.date()):
        return "day_off"
    return ""


def _next_opening(throttle: dict[str, Any], now: datetime) -> datetime | None:
    starts = [start for start, _end in _windows(throttle)] or [time.min]
    for ahead in range(_DAYS_AHEAD):
        day = now + timedelta(days=ahead)
        if _rests_on(throttle, day):
            continue
        for start in starts:
            opening = day.replace(hour=start.hour, minute=start.minute, second=0, microsecond=0)
            if opening > now:
                return opening
    return None


def _spoken(moment: datetime, now: datetime) -> str:
    days = (moment.date() - now.date()).days
    day = {0: "今天", 1: "明天"}.get(days, f"周{_WEEKDAYS[moment.weekday()]}" if days < 7 else f"{moment:%m 月 %d 日}")
    return f"{day} {moment:%H:%M}"


def sending_block(config: dict[str, Any], lock: dict[str, str] | None = None) -> dict[str, Any] | None:
    """Return the rule that holds back every message now, or None when sending is allowed.

    The sender applies the same rules again. This is for telling the user beforehand:
    a task that quietly sends nothing looks the same as one that worked.
    """
    now = Clock.localnow()
    if lock:
        until = Clock.parse_utc(str(lock["locked_until"])).astimezone(now.tzinfo)
        return {
            "reason": "persistent_risk_lock", "opens_at": until.isoformat(timespec="minutes"), "setting": None,
            "message": f"招聘平台刚提示过风险，正在安全冷却。{_spoken(until, now)}之后再发送。",
        }
    throttle = config.get("throttle", {})
    windows = _windows(throttle)
    reason = _rests_on(throttle, now)
    if not reason and windows and not any(start <= now.time() < end for start, end in windows):
        reason = "outside_window"
    if not reason:
        return None
    hours = "、".join(f"{start:%H:%M}-{end:%H:%M}" for start, end in windows)
    opening = _next_opening(throttle, now)
    message = {
        "weekend": "你设置了周末不发送。",
        "day_off": "今天抽中了随机休息日，全天不发送。",
        "outside_window": f"现在是 {now:%H:%M}，不在你设置的发送时间（{hours}）内。",
    }[reason] + (f"{_spoken(opening, now)} 起可以发送。" if opening else "")
    return {
        "reason": reason, "opens_at": opening.isoformat(timespec="minutes") if opening else None,
        "setting": {"weekend": "修改周末设置", "day_off": "修改休息概率"}.get(reason, "修改发送时间"), "message": message,
    }
