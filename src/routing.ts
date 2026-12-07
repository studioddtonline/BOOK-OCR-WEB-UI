export const APP_BASE_PATH = "/web/";

export function canonicalRootRedirectLocation(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  const rootPath = APP_BASE_PATH.endsWith("/")
    ? APP_BASE_PATH.slice(0, -1)
    : APP_BASE_PATH;

  if (url.pathname !== rootPath) return null;
  return APP_BASE_PATH + url.search;
}
