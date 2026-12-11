import type { Route } from "./+types/api.search.status";
import { readCookie } from "../../src/auth/http.js";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";
import { getJapaneseSearchAvailability } from "../../src/japanese-search-policy.js";
export function loader({ request }: Route.LoaderArgs): Response {
  const auth = getAuthRuntime();
  const sessionId = readCookie(request);
  if (!sessionId || !auth.sessions.verify(sessionId)) {
    return Response.json({ error: "ログインが必要です。", code: "AUTH_REQUIRED" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const runtime = getRuntime();
  const availability = getJapaneseSearchAvailability(runtime.config.japaneseSearch.enabled, runtime.japaneseUnavailableReason, runtime.search.getJapaneseStatus());
  return Response.json(availability, { headers: { "Cache-Control": "no-store" } });
}
