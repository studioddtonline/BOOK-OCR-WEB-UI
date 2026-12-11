import type { Route } from "./+types/api.search.status";
import { readCookie } from "../../src/auth/http.js";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";
import { createJapaneseSearchStatusResponse, getJapaneseSearchAvailability } from "../../src/japanese-search-policy.js";
export function loader({ request }: Route.LoaderArgs): Response {
  const auth = getAuthRuntime();
  const sessionId = readCookie(request);
  const authorized = Boolean(sessionId && auth.sessions.verify(sessionId));
  return createJapaneseSearchStatusResponse(authorized, () => {
    const runtime = getRuntime();
    return getJapaneseSearchAvailability(runtime.config.japaneseSearch.enabled, runtime.japaneseUnavailableReason, runtime.search.getJapaneseStatus());
  });
}
