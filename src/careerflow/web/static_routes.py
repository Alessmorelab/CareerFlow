"""CareerFlow static routes."""

import mimetypes
import re
from html import escape
from pathlib import Path

from bottle import HTTPError, response, static_file

from careerflow.web.routing import route

_STATIC_MIME_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".cjs": "text/javascript; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
}


class StaticRoutes:
    def _serve_static(self, filename: str, root: Path):
        """Serve static assets with stable MIME types while retaining range/cache support.

        Reads the file bytes directly instead of relying on ``bottle.static_file``,
        which gates on ``os.access(..., os.R_OK)``. On macOS (sandboxed/TCC-restricted
        processes) that check can report a false 403 denial even though the file is
        actually readable, which makes the dashboard fail to load.
        """
        file_path = (root / filename).resolve()
        resolved_root = root.resolve()
        if not file_path.is_relative_to(resolved_root):
            raise HTTPError(404)
        if file_path.is_file():
            try:
                data = file_path.read_bytes()
                if filename == "index.html" and root == self.frontend_dir:
                    meta = f'<meta name="careerflow-csrf-token" content="{escape(self.csrf_token, quote=True)}" />'
                    text = data.decode("utf-8")
                    text, inserted = re.subn(
                        r"<head\b[^>]*>", lambda match: match[0] + meta, text, count=1, flags=re.IGNORECASE
                    )
                    data = (text if inserted else f"<head>{meta}</head>{text}").encode("utf-8")
                    response.headers["Cache-Control"] = "no-store"
            except OSError:
                pass
            else:
                mimetype = _STATIC_MIME_TYPES.get(Path(filename).suffix.lower(), "auto")
                if mimetype == "auto":
                    mimetype, _ = mimetypes.guess_type(filename)
                response.content_type = mimetype or "application/octet-stream"
                response.headers["Content-Length"] = str(len(data))
                return data

        return static_file(str(file_path.relative_to(resolved_root)), root=str(resolved_root), mimetype="auto")

    @route("/assets/<filepath:path>")
    def serve_assets(self, filepath):
        root = self.frontend_dir.resolve()
        assets = (root / "assets").resolve()
        if not assets.is_relative_to(root):
            raise HTTPError(404)
        return self._serve_static(filepath, assets)

    @route("/")
    @route("/<filepath:path>")
    def serve_spa(self, filepath="index.html"):
        if str(filepath).startswith("api/"):
            return self._json_response({"error": "Not found"}, 404)

        # Try serving the exact file first
        root = self.frontend_dir.resolve()
        file_path = (root / filepath).resolve()
        if not file_path.is_relative_to(root) or ".." in Path(filepath).parts:
            raise HTTPError(404)
        if file_path.is_file():
            return self._serve_static(filepath, self.frontend_dir)
        # SPA fallback: return index.html for all non-API routes
        return self._serve_static("index.html", self.frontend_dir)
