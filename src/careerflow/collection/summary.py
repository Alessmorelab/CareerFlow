"""One sentence per platform on how a collection ended, above all when it found nothing."""

from collections import Counter
from typing import Any

from careerflow.collection.capabilities import PLATFORM_LABELS


def _main_reason(state: dict[str, Any]) -> str:
    # "这是全职岗位，本次只采集实习" and similar differ per job only before the comma.
    reasons = Counter(str(record.get("reason") or "").split("：")[0] for record in state.get("filter_records") or [])
    return reasons.most_common(1)[0][0] if reasons else ""


def collection_summary(platforms: dict[str, dict[str, Any]]) -> str:
    sentences = []
    for platform, state in platforms.items():
        new, duplicate, filtered = (int(state.get(key) or 0) for key in ("new", "duplicate", "filtered"))
        parts = [f"新增 {new} 个" if new else "没有新增岗位"]
        if duplicate:
            parts.append(f"{duplicate} 个重复（已在岗位池或回收站）")
        if filtered:
            reason = _main_reason(state)
            parts.append(f"{filtered} 个不符合条件" + (f"（最多的原因：{reason}）" if reason else ""))
        text = "，".join(parts) + "。"
        if state.get("status") in {"blocked", "failed"} or state.get("reason_code") in {"outside_window", "day_off"}:
            text += str(state.get("message") or "采集中断，请稍后再试。")
        elif not (new or duplicate or filtered or state.get("seen")) and state.get("status") != "stopped":
            text += "网站没有返回岗位，可以换一个更宽的关键词或城市。"
        sentences.append(f"{PLATFORM_LABELS.get(platform, platform)}：{text}")
    return "\n".join(sentences)
