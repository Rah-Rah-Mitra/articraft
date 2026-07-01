export type AppRoute = { page: "viewer" } | { page: "scene" };

export function parseRoute(): AppRoute {
  const pathname = window.location.pathname;
  if (pathname === "/scene" || pathname.startsWith("/scene/")) {
    return { page: "scene" };
  }
  return { page: "viewer" };
}

export function navigateTo(route: AppRoute): void {
  const path = route.page === "scene" ? "/scene" : "/viewer";
  if (window.location.pathname === path) {
    return;
  }
  window.history.pushState(null, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
