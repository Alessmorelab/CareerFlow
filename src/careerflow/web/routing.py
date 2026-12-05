"""Bottle route declarations bound to the owning application instance."""


def route(path, *, method="GET"):
    def decorate(callback):
        callback.route_specs = [*getattr(callback, "route_specs", ()), (path, method)]
        return callback

    return decorate


def bind_routes(app, service, route_groups):
    for group in route_groups:
        for name, callback in vars(group).items():
            for path, method in getattr(callback, "route_specs", ()):
                app.route(path, method=method, callback=getattr(service, name))
