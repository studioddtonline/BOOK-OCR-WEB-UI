export type JapaneseSearchAvailabilityState = "initializing" | "ready" | "recovering" | "unavailable";
export interface JapaneseSearchStatusLike { state: "starting" | "ready" | "recovering" | "unavailable" | "closed"; code: string; retryable: boolean; }
export interface JapaneseSearchAvailability { state: JapaneseSearchAvailabilityState; code: string; message: string; }
export function getJapaneseSearchAvailability(enabled: boolean, unavailableReason: string | null, status: JapaneseSearchStatusLike | null): JapaneseSearchAvailability {
  if (!enabled) return { state: "unavailable", code: "JAPANESE_SEARCH_UNAVAILABLE", message: unavailableReason ?? "日本語検索が設定で無効です。日本語検索 index を設定してサーバーを再起動してください。" };
  if (unavailableReason) return { state: "unavailable", code: "JAPANESE_SEARCH_UNAVAILABLE", message: unavailableReason };
  if (!status) return { state: "unavailable", code: "JAPANESE_SEARCH_UNAVAILABLE", message: "日本語検索 index または Worker が利用できません。設定と起動ログを確認してください。" };
  switch (status.state) {
    case "ready": return { state: "ready", code: "JAPANESE_SEARCH_READY", message: "日本語検索を利用できます。" };
    case "starting": return { state: "initializing", code: "JAPANESE_SEARCH_INITIALIZING", message: "日本語検索 Worker を初期化しています。完了するまで検索要求は待機します。" };
    case "recovering": return { state: "recovering", code: "JAPANESE_SEARCH_RECOVERING", message: "日本語検索 Worker を復旧しています。復旧完了まで検索できません。" };
    case "unavailable":
    case "closed": return { state: "unavailable", code: "JAPANESE_SEARCH_UNAVAILABLE", message: "日本語検索 Worker を利用できません。index と Worker の状態を確認し、サーバーを再起動してください。" };
  }
}

export function createJapaneseSearchUnavailableResponse(availability: JapaneseSearchAvailability): Response | null {
  if (availability.state === "ready") return null;
  return Response.json(
    { error: availability.message, code: availability.code },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
}
export function isJapaneseSearchAvailabilityCode(code: unknown): boolean {
  return code === "JAPANESE_SEARCH_UNAVAILABLE" ||
    code === "JAPANESE_SEARCH_RECOVERING" ||
    code === "JAPANESE_SEARCH_INITIALIZING";
}

export type JapaneseSearchExecution<T> =
  | { state: "ready"; availability: JapaneseSearchAvailability; result: T }
  | { state: "unavailable"; availability: JapaneseSearchAvailability };

export async function runJapaneseSearchWhenReady<T>(
  getAvailability: () => JapaneseSearchAvailability,
  waitForReady: () => Promise<unknown>,
  executeSearch: () => Promise<T>,
): Promise<JapaneseSearchExecution<T>> {
  let availability = getAvailability();
  if (availability.state === "initializing") {
    await waitForReady();
    availability = getAvailability();
  }
  if (availability.state !== "ready") return { state: "unavailable", availability };
  return { state: "ready", availability, result: await executeSearch() };
}

export function createJapaneseSearchStatusResponse(
  authorized: boolean,
  getAvailability: () => JapaneseSearchAvailability,
): Response {
  if (!authorized) {
    return Response.json({ error: "ログインが必要です。", code: "AUTH_REQUIRED" }, {
      status: 401,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return Response.json(getAvailability(), { headers: { "Cache-Control": "no-store" } });
}
