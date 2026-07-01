export type AppRoute = { page: "dashboard" } | { page: "viewer" } | { page: "scene" };

export function parseRoute(): AppRoute {
  const pathname = window.location.pathname;
  if (pathname === "/scene" || pathname.startsWith("/scene/")) {
    return { page: "scene" };
  }
  if (pathname === "/viewer" || pathname.startsWith("/viewer/")) {
    return { page: "viewer" };
  }
  return { page: "dashboard" };
}

export function navigateTo(route: AppRoute): void {
  const path = route.page === "viewer" ? "/viewer" : route.page === "scene" ? "/scene" : "/";
  if (window.location.pathname === path) {
    return;
  }
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
