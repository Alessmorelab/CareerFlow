"""Normalize job IDs at the boundary of batch operations."""

from collections.abc import Mapping
from itertools import islice

MAX_JOB_IDS = 1000


class InvalidJobIDs(ValueError):
    """A job ID selection cannot be accepted as submitted."""


def normalize_job_ids(job_ids, *, required=False, limit=MAX_JOB_IDS, action="处理") -> list[str]:
    if job_ids is None:
        job_ids = ()
    if isinstance(job_ids, (str, bytes, Mapping)):
        raise InvalidJobIDs("岗位 ID 必须是数组")
    try:
        source = iter(job_ids)
    except TypeError as exc:
        raise InvalidJobIDs("岗位 ID 必须是数组") from exc

    values = list(source if limit is None else islice(source, limit + 1))
    if limit is not None and len(values) > limit:
        raise InvalidJobIDs(f"一次最多{action} {limit} 个岗位")
    if any(not isinstance(value, str) for value in values):
        raise InvalidJobIDs("岗位 ID 必须是字符串")
    normalized = list(dict.fromkeys(job_id for value in values if (job_id := value.strip())))
    if required and not normalized:
        raise InvalidJobIDs("岗位 ID 不能为空")
    return normalized
