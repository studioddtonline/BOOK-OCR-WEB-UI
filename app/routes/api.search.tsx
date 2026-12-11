import { SearchBusyError, SearchCancelledError, SearchQueryValidationError, SearchUnavailableError, SearchWorkerError, parseSearchQuery } from "ocr-search";
import type { Route } from "./+types/api.search";
import type { QueryNode } from "ocr-search";
import { assertSameOrigin, readCookie } from "../../src/auth/http.js";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";
import { createJapaneseSearchUnavailableResponse, getJapaneseSearchAvailability } from "../../src/japanese-search-policy.js";
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_OFFSET = 1_000_000;
function jsonError(message: string, status: number, code?: string): Response {
  return Response.json({ error: message, ...(code ? { code } : {}) }, { status, headers: { "Cache-Control": "no-store" } });
}
export async function action({ request }: Route.ActionArgs): Promise<Response> {
  const auth = getAuthRuntime();
  const sessionId = readCookie(request);
  if (!sessionId || !auth.sessions.verify(sessionId)) return jsonError("ログインが必要です。", 401, "AUTH_REQUIRED");
  try { assertSameOrigin(request, auth.config); } catch { return jsonError("リクエストを確認できませんでした。", 403, "ORIGIN_REJECTED"); }
  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) return jsonError("JSON 形式の検索要求が必要です。", 415, "JSON_REQUIRED");
  let raw: string;
  try { raw = await request.text(); } catch { return jsonError("検索要求を読み取れませんでした。", 400, "REQUEST_READ_FAILED"); }
  if (Buffer.byteLength(raw, "utf8") > MAX_REQUEST_BYTES) return jsonError("検索要求がサイズ上限を超えています。", 413, "REQUEST_TOO_LARGE");
  let body: unknown;
  try { body = JSON.parse(raw) as unknown; } catch { return jsonError("検索要求の JSON が不正です。", 400, "INVALID_JSON"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return jsonError("検索要求の形式が不正です。", 400, "INVALID_REQUEST");
  const input = body as Record<string, unknown>;
  let query: QueryNode;
  try { query = parseSearchQuery(input.query); } catch (error) {
    if (error instanceof SearchCancelledError || request.signal.aborted) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    if (error instanceof SearchQueryValidationError) return jsonError(error.message, 400, "INVALID_QUERY");
    return jsonError("検索条件が不正です。", 400, "INVALID_QUERY");
  }
  const limit = input.limit ?? auth.config.search.defaultLimit;
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > auth.config.search.maxLimit) return jsonError(`検索件数は1〜${auth.config.search.maxLimit}の整数で指定してください。`, 400, "INVALID_LIMIT");
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > MAX_OFFSET) return jsonError(`検索位置は0〜${MAX_OFFSET}の整数で指定してください。`, 400, "INVALID_OFFSET");

  let runtime: ReturnType<typeof getRuntime>;
  try {
    runtime = getRuntime();
  } catch {
    return jsonError("検索データベースまたは検索エンジンを初期化できませんでした。", 500, "SEARCH_INITIALIZATION_FAILED");
  }
  try {
    let availability = getJapaneseSearchAvailability(runtime.config.japaneseSearch.enabled, runtime.japaneseUnavailableReason, runtime.search.getJapaneseStatus());
    if (availability.state === "initializing") {
      await runtime.japaneseReady;
      availability = getJapaneseSearchAvailability(runtime.config.japaneseSearch.enabled, runtime.japaneseUnavailableReason, runtime.search.getJapaneseStatus());
    }
    const unavailableResponse = createJapaneseSearchUnavailableResponse(availability);
    if (unavailableResponse) return unavailableResponse;
    const result = await runtime.search.search({ query, limit: limit as number, offset: offset as number, includeTotalCount: true }, request.signal);
    return Response.json({ result }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SearchCancelledError || request.signal.aborted) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    if (error instanceof SearchQueryValidationError) return jsonError(error.message, 400, "INVALID_QUERY");
    if (error instanceof SearchBusyError) return jsonError("データベースまたは検索 Worker が使用中です。少し待ってから再試行してください。", 503, "SEARCH_BUSY");
    if (error instanceof SearchUnavailableError || error instanceof SearchWorkerError) {
      const availability = getJapaneseSearchAvailability(runtime.config.japaneseSearch.enabled, runtime.japaneseUnavailableReason, runtime.search.getJapaneseStatus());
      const unavailableResponse = createJapaneseSearchUnavailableResponse(availability);
      if (unavailableResponse) return unavailableResponse;
      return jsonError("日本語検索 Worker の処理に失敗しました。状態を確認して再試行してください。", 503, "JAPANESE_SEARCH_TRANSIENT_FAILURE");
    }
    return jsonError("検索を実行できませんでした。検索条件と DB の状態を確認してください。", 500, "SEARCH_FAILED");
  }
}
export function loader(): Response { return jsonError("このエンドポイントは POST のみ対応しています。", 405, "METHOD_NOT_ALLOWED"); }
