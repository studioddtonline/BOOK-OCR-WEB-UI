export const APP_BASE_PATH = "/web/";

// The public URL keeps its trailing slash for canonical root and relative URLs.
// React Router's basename is a prefix; omitting the trailing slash also lets
// Lazy Route Discovery match the base ancestor path ("/web").
export const APP_ROUTER_BASENAME =
  APP_BASE_PATH.replace(/\/+$/, "") || "/";

export const APP_ROUTE_PATHS = {
  login: "login",
  logout: "logout",
  searchApi: "api/search",
  searchStatusApi: "api/search/status",
  record: "records/:id",
  book: "books/:id",
} as const;

export function canonicalRootRedirectLocation(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  const rootPath = APP_ROUTER_BASENAME;

  if (url.pathname !== rootPath) return null;
  return APP_BASE_PATH + url.search;
}
