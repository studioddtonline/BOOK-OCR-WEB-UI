export const APP_BASE_PATH = "/web/";

export function canonicalRootRedirectLocation(requestUrl: string): string | null {
  const url = new URL(requestUrl);
  if (url.pathname.endsWith("/")) return null;
  return url.pathname + "/" + url.search;
}
