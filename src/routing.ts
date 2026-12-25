export const APP_BASE_PATH = "/web/";

// React Router's basename is a route prefix, not the canonical URL. Keep the
// trailing slash in APP_BASE_PATH for generated URLs, but normalize it here so
// ancestor paths such as "/web" can still be stripped during route discovery.
export const APP_ROUTER_BASENAME =
  APP_BASE_PATH.replace(/\/+$/, "") || "/";

export function canonicalRootRedirectLocation(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  const rootPath = APP_BASE_PATH.endsWith("/")
    ? APP_BASE_PATH.slice(0, -1)
    : APP_BASE_PATH;

  if (url.pathname !== rootPath) return null;
  return APP_BASE_PATH + url.search;
}
