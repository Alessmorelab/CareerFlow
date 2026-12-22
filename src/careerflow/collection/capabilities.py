"""Server-side capability boundaries for platform-specific workflows."""

PLATFORM_LABELS = {
    "boss": "BOSS 直聘",
    "zhilian": "智联招聘",
    "51job": "前程无忧",
    "liepin": "猎聘",
    "shixiseng": "实习僧",
}

PLATFORM_CAPABILITIES: dict[str, frozenset[str]] = {
    # "chat" covers everything typed into a conversation: greetings, replies, resume images.
    "boss": frozenset({"collect", "score", "greet", "deliver", "monitor", "chat"}),
    # New platforms start read-only. Delivery and monitoring stay locked until
    # an authorized real-account acceptance test has verified the live DOM and
    # the maintainer explicitly enables those capabilities in a later change.
    "zhilian": frozenset({"collect", "score", "greet"}),
    "51job": frozenset({"collect", "score", "greet"}),
    # 实习僧 takes a resume without a greeting, so it delivers but never greets.
    "shixiseng": frozenset({"collect", "score", "deliver", "monitor"}),
    "liepin": frozenset({"collect", "score", "greet"}),
}


# Platforms that take an application without a greeting.
DIRECT_APPLY_PLATFORMS = frozenset(
    name for name, supported in PLATFORM_CAPABILITIES.items() if "deliver" in supported and "greet" not in supported
)


def configured_platform_order(config: dict) -> list[str]:
    """Return the platforms a collection without explicit options will really use."""
    platforms = config.get("platforms") if isinstance(config.get("platforms"), dict) else {}
    collection = config.get("collection") if isinstance(config.get("collection"), dict) else {}
    enabled = [
        name for name in PLATFORM_LABELS
        if isinstance(settings := platforms.get(name, {}), dict) and settings.get("enabled", name == "boss")
    ]
    configured = collection.get("default_order")
    order = configured if isinstance(configured, list) else ["boss"]
    return [name for name in order if name in enabled] or enabled


def platform_supports(platform: str, capability: str) -> bool:
    return capability in PLATFORM_CAPABILITIES.get(str(platform), frozenset())
