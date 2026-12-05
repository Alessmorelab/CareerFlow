"""UTC timestamps and system-local calendar boundaries."""

from datetime import date, datetime, time, timedelta, timezone


class Clock:
    @staticmethod
    def utcnow() -> datetime:
        return datetime.now(timezone.utc)

    @classmethod
    def localnow(cls) -> datetime:
        return cls.utcnow().astimezone()

    @classmethod
    def day_bounds(cls, days: int = 1) -> tuple[str, str]:
        """Return UTC bounds for local calendar days, including today."""
        today = cls.localnow().date()
        return (
            cls._local_midnight_utc(today - timedelta(days=max(days - 1, 0))),
            cls._local_midnight_utc(today + timedelta(days=1)),
        )

    @staticmethod
    def _local_midnight_utc(day: date) -> str:
        return datetime.combine(day, time.min).astimezone(timezone.utc).isoformat(timespec="seconds")

    @staticmethod
    def parse_utc(value: str) -> datetime:
        timestamp = datetime.fromisoformat(value.removesuffix("Z") + ("+00:00" if value.endswith("Z") else ""))
        return timestamp.astimezone(timezone.utc) if timestamp.tzinfo else timestamp.replace(tzinfo=timezone.utc)
