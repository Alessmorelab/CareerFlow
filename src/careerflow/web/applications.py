"""Progress of applications as the recruiting site reports it."""

from contextlib import closing

from careerflow.application_store import list_applications, mark_seen
from careerflow.collection.base import CollectionError
from careerflow.web.routing import route

PLATFORM = "shixiseng"


class ApplicationRoutes:
    def _applications(self, **extra):
        with closing(self._get_web_db()) as db:
            return self._json_response({**list_applications(db, PLATFORM), **extra})

    @route("/api/applications")
    def api_applications(self):
        return self._applications()

    @route("/api/applications/check", method="POST")
    def api_applications_check(self):
        """Read the site now instead of waiting for the next monitoring round."""
        from careerflow.executor.shixiseng import check_applications

        with self.job_mutation_lock:
            conflict = self._active_task_mutation_error()
            if conflict is not None:
                return conflict
        with self._browser_execution() as config:
            try:
                result = check_applications(config, db_path=self.db_path)
            except CollectionError as exc:
                self._save_application_error(PLATFORM, exc.message)
                return self._json_response({"error": exc.message, "code": exc.code}, 409)
        return self._applications(news_count=len(result["news"]))

    @route("/api/applications/seen", method="POST")
    def api_applications_seen(self):
        with closing(self._get_web_db()) as db:
            mark_seen(db, PLATFORM)
        return self._applications()
