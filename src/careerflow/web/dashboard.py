"""CareerFlow dashboard."""

from contextlib import closing

from careerflow import __version__
from careerflow.db import (
    get_active_platform_safety_lock,
    get_daily_activity,
    get_db,
    get_funnel_stats,
    get_stats,
    get_top_companies,
)
from careerflow.web.routing import route


class DashboardRoutes:
    @route("/api/health")
    def health(self):
        self.initialize()
        active = self.task_runner.status().get("active")
        with closing(get_db(self.db_path)) as db:
            lock = get_active_platform_safety_lock(db)
        return self._json_response(
            {
                "ok": True,
                "status": "ok",
                "app": "CareerFlow",
                "version": __version__,
                "active_task": {key: active[key] for key in ("id", "mode", "status", "stage")} if active else None,
                "safety_lock": {
                    "locked": bool(lock),
                    "reason": lock["reason"] if lock else None,
                    "locked_until": lock["locked_until"] if lock else None,
                },
            }
        )

    @route("/api/funnel")
    def api_funnel(self):
        db = self._get_web_db()
        try:
            data = get_funnel_stats(db)
            return self._json_response(data)
        finally:
            db.close()

    @route("/api/stats")
    def api_stats(self):
        db = self._get_web_db()
        try:
            data = get_stats(db)
            return self._json_response(data)
        finally:
            db.close()

    @route("/api/activity")
    def api_activity(self):
        try:
            days = self._integer_param("days", 7, minimum=-1, maximum=365)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)
        db = self._get_web_db()
        try:
            data = get_daily_activity(db, days)
            return self._json_response(data)
        finally:
            db.close()

    @route("/api/top-companies")
    def api_top_companies(self):
        try:
            limit = self._integer_param("limit", 5, minimum=1, maximum=200)
        except ValueError as exc:
            return self._json_response({"error": str(exc)}, 400)
        db = self._get_web_db()
        try:
            data = get_top_companies(db, limit)
            return self._json_response(data)
        finally:
            db.close()
