"""Collector protocol and explicit platform failure categories."""

from __future__ import annotations

from dataclasses import dataclass
from threading import Event
from typing import Any, Callable, Protocol

from careerflow.collection.models import (
    JobCandidate,
    PlatformCollectionRequest,
    PlatformCollectionResult,
)


class CollectionError(RuntimeError):
    """An expected, user-actionable collection failure."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def finished_searches_to_skip(request: PlatformCollectionRequest, finished: set[tuple[str, str]]) -> set[tuple[str, str]]:
    """Skip finished searches only to continue an interrupted run.

    When nothing is left, the user is asking for a new look at the same searches.
    """
    wanted = {(city, keyword) for city in request.cities for keyword in request.keywords}
    return set() if wanted <= finished else finished


class CollectionBlockedError(CollectionError):
    """The platform requires user action or has blocked the session."""


@dataclass
class CollectorHooks:
    """Callbacks supplied by the shared collection layer."""

    stop_event: Event | None
    on_list_candidate: Callable[[JobCandidate], bool]
    on_candidate: Callable[[JobCandidate], bool]
    on_parse_failed: Callable[[str], None]
    on_event: Callable[..., None]
    # Continuing a scan does not imply every candidate was saved reliably.
    can_checkpoint: Callable[[], bool] = lambda: True
    # Checkpoints belong to one explicitly selected run, never to global searches.
    completed_page: Callable[[str, str], int] = lambda city, keyword: 0
    on_page_complete: Callable[[str, str, int], None] = lambda city, keyword, page: None
    last_save_receipt: Callable[[], dict] | None = None
    on_city_start: Callable[[str, Any], None] = lambda city, tracker: None
    city_state: Callable[[str], dict] = lambda city: {}
    on_city_state: Callable[[str, dict], None] = lambda city, state: None


class Collector(Protocol):
    platform: str

    def collect(
        self,
        request: PlatformCollectionRequest,
        hooks: CollectorHooks,
    ) -> PlatformCollectionResult:
        ...
