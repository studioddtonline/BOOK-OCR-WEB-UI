import {
  SearchBusyError,
  SearchCancelledError,
  SearchQueryValidationError,
  SearchUnavailableError,
  parseSearchQuery,
} from "ocr-search";
import type { Route } from "./+types/api.search";
import type { QueryNode } from "ocr-search";
import { assertSameOrigin, readCookie } from "../../src/auth/http.js";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";

const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_OFFSET = 1_000_000;

function jsonError(message: string, status: number): Response {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

export async function action({ request }: Route.ActionArgs): Promise<Response> {
  const auth = getAuthRuntime();
  const sessionId = readCookie(request);
  if (!sessionId || !auth.sessions.verify(sessionId)) {
    return jsonError("ログインが必要です。", 401);
  }

  try {
    assertSameOrigin(request, auth.config);
  } catch (error) {
    return jsonError("リクエストを確認できませんでした。", 403);
  }

  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json")) {
    return jsonError("JSON 形式の検索要求が必要です。", 415);
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return jsonError("検索要求を読み取れませんでした。", 400);
  }
  if (Buffer.byteLength(raw, "utf8") > MAX_REQUEST_BYTES) {
    return jsonError("検索要求がサイズ上限を超えています。", 413);
  }

  let body: unknown;
  try {
    body = JSON.parse(raw) as unknown;
  } catch {
    return jsonError("検索要求の JSON が不正です。", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonError("検索要求の形式が不正です。", 400);
  }

  const input = body as Record<string, unknown>;
  let query: QueryNode;
  try {
    query = parseSearchQuery(input.query);
  } catch (error) {
    if (error instanceof SearchCancelledError || request.signal.aborted) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (error instanceof SearchQueryValidationError) {
      return jsonError(error.message, 400);
    }
    return jsonError("検索条件が不正です。", 400);
  }

  const limit = input.limit ?? auth.config.search.defaultLimit;
  const offset = input.offset ?? 0;
  if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > auth.config.search.maxLimit) {
    return jsonError(`検索件数は1〜${auth.config.search.maxLimit}の整数で指定してください。`, 400);
  }
  if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > MAX_OFFSET) {
    return jsonError(`検索位置は0〜${MAX_OFFSET}の整数で指定してください。`, 400);
  }

  try {
    const runtime = getRuntime();
    const japaneseReady = runtime.config.japaneseSearch.enabled
      ? await runtime.japaneseReady
      : false;
    if (!runtime.config.japaneseSearch.enabled || runtime.japaneseUnavailable || !japaneseReady) {
      return jsonError(runtime.japaneseUnavailableReason ?? "日本語検索を利用できません。日本語検索 index と Worker の状態を確認してください。", 503);
    }
    const result = await runtime.search.search({
      query,
      limit: limit as number,
      offset: offset as number,
      includeTotalCount: true,
    }, request.signal);
    return Response.json({
      result,
      japaneseEnabled: true,
      japaneseUnavailable: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof SearchCancelledError || request.signal.aborted) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }
    if (error instanceof SearchQueryValidationError) {
      return jsonError(error.message, 400);
    }
    if (error instanceof SearchBusyError) {
      return jsonError("データベースが使用中です。少し待ってから再試行してください。", 503);
    }
    if (error instanceof SearchUnavailableError) {
      return jsonError("日本語検索を利用できません。日本語検索 index と Worker の状態を確認してください。", 503);
    }
    return jsonError("検索を実行できませんでした。検索条件と DB の状態を確認してください。", 500);
  }
}

export function loader(): Response {
  return jsonError("このエンドポイントは POST のみ対応しています。", 405);
}
