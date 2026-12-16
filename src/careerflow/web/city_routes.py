"""CareerFlow city routes."""

from bottle import request

from careerflow.cities import CityRefreshError, get_city_map, load_city_snapshot, refresh_city_cache
from careerflow.collection.platforms.job51 import load_51job_city_snapshot
from careerflow.collection.platforms.liepin import load_liepin_city_snapshot
from careerflow.collection.platforms.zhilian import load_zhilian_city_snapshot
from careerflow.web.city_lookup import CityLookupError, lookup_city
from careerflow.web.routing import route


class CityRoutes:
    @route("/api/config/cities")
    def api_cities(self):
        return self._json_response(get_city_map(cache_path=self.data_dir / "cities.cache.json"))

    @route("/api/config/cities/lookup", method="POST")
    def api_city_lookup(self):
        try:
            body = request.json or {}
            city = str(body.get("city") or "").strip()
            city_code = get_city_map(cache_path=self.data_dir / "cities.cache.json").get(city)
            if city_code:
                return self._json_response({"name": city, "code": city_code})
            return self._json_response(lookup_city(city))
        except CityLookupError as exc:
            return self._json_response({"error": str(exc)}, 400)

    @route("/api/cities")
    def api_city_snapshot(self):
        platform = request.params.get("platform", "").strip().lower()
        if platform == "shixiseng":
            # Only names are shared. BOSS region codes have no meaning on /interns.
            names = get_city_map(cache_path=self.data_dir / "cities.cache.json")
            cities = [{"name": name} for name in names if name != "全国"]
            return self._json_response(
                {
                    "ok": True,
                    "source": "names",
                    "count": len(cities),
                    "note": "实习僧直接使用城市名称搜索，支持同时多选多个城市或单独选择「不限（全国）」，无需平台城市编码。",
                    "cities": cities,
                }
            )
        if platform == "zhilian":
            snapshot = load_zhilian_city_snapshot()
            return self._json_response(
                {
                    "ok": True,
                    "source": snapshot["source"],
                    "count": len(snapshot["cities"]),
                    "updated_at": snapshot.get("fetched_at"),
                    "note": snapshot.get("note", ""),
                    "cities": snapshot["cities"],
                }
            )
        if platform == "51job":
            snapshot = load_51job_city_snapshot()
            return self._json_response(
                {
                    "ok": True,
                    "source": snapshot["source"],
                    "count": len(snapshot["cities"]),
                    "note": snapshot.get("note", ""),
                    "cities": snapshot["cities"],
                }
            )
        if platform == "liepin":
            snapshot = load_liepin_city_snapshot()
            return self._json_response(
                {
                    "ok": True,
                    "source": snapshot["source"],
                    "count": len(snapshot["cities"]),
                    "note": snapshot.get("note", ""),
                    "cities": snapshot["cities"],
                }
            )
        try:
            snapshot = load_city_snapshot(cache_path=self.data_dir / "cities.cache.json")
            return self._json_response(
                {
                    "ok": True,
                    "source": snapshot.get("source", "bundled"),
                    "count": len(snapshot.get("cities", [])),
                    "updated_at": snapshot.get("fetched_at"),
                    "cities": snapshot.get("cities", []),
                }
            )
        except (OSError, RuntimeError, ValueError):
            return self._json_response(
                {
                    "ok": False,
                    "source": "bundled",
                    "count": 0,
                    "cities": [],
                    "error": "本地城市列表不可用",
                },
                500,
            )

    @route("/api/cities/refresh", method="POST")
    def api_city_refresh(self):
        platform = request.params.get("platform", "").strip().lower()
        if platform == "shixiseng":
            return self._json_response(
                {"ok": False, "source": "local", "using_local_data": True, "error": "实习僧使用通用城市名称，无需联网刷新。"},
                409,
            )
        if platform in {"zhilian", "51job", "liepin"}:
            label = "智联" if platform == "zhilian" else "51job" if platform == "51job" else "猎聘"
            return self._json_response(
                {
                    "ok": False,
                    "source": "local",
                    "using_local_data": True,
                    "error": f"{label}使用内置城市目录，不执行联网刷新；岗位采集窗口会根据城市名称自动匹配编码。",
                },
                409,
            )
        try:
            snapshot = refresh_city_cache(self.data_dir / "cities.cache.json")
            return self._json_response(
                {
                    "ok": True,
                    "source": "cache",
                    "count": len(snapshot.get("cities", [])),
                    "updated_at": snapshot.get("fetched_at"),
                    "cities": snapshot.get("cities", []),
                }
            )
        except CityRefreshError as exc:
            return self._json_response(
                {
                    "ok": False,
                    "source": "local",
                    "using_local_data": True,
                    "error": str(exc),
                },
                502,
            )
