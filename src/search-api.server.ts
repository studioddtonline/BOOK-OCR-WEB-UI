import { randomUUID } from "node:crypto";
import {
  SearchBusyError,
  SearchCancelledError,
  SearchQueryValidationError,
  SearchUnavailableError,
  SearchWorkerError,
  parseSearchQuery,
} from "ocr-search";
import type { QueryNode, SearchDiagnostics, SearchExecutionOptions } from "ocr-search";
import { assertSameOrigin, readCookie } from "./auth/http.js";
import type { AuthRuntime, Runtime } from "./runtime.server.js";
import {
  createJapaneseSearchStatusResponse,
  createJapaneseSearchUnavailableResponse,
  getJapaneseSearchAvailability,
  runJapaneseSearchWhenReady,
} from "./japanese-search-policy.js";

export const MAX_SEARCH_REQUEST_BYTES = 64 * 1024;
const MAX_OFFSET = 1_000_000;

type SearchAuthRuntime = Pick<AuthRuntime, "config" | "sessions">;
type SearchRuntime = Pick<Runtime, "config" | "japaneseUnavailableReason" | "search">;

export interface SearchApiDependencies {
  getAuthRuntime(): SearchAuthRuntime;
  getRuntime(): SearchRuntime;
}

class RequestTooLargeError extends Error {
  constructor() {
    super("Search request body exceeds the configured limit.");
    this.name = "RequestTooLargeError";
  }
}

type SummarySearchDiagnostics = Omit<SearchDiagnostics, "detail" | "level"> & { level: "summary" };

function summaryDiagnostics(value: unknown): SummarySearchDiagnostics | undefined {
  if (!value || typeof value !== "object") return undefined;
  const diagnostics = value as SearchDiagnostics;
  if (diagnostics.level !== "summary" || !diagnostics.stages || !diagnostics.counts) return undefined;
  return {
    schemaVersion: 1,
    requestId: diagnostics.requestId,
    level: "summary",
    outcome: diagnostics.outcome,
    mode: diagnostics.mode,
    stages: {
      parse: { ...diagnostics.stages.parse },
      tokenize: { ...diagnostics.stages.tokenize },
      compile: { ...diagnostics.stages.compile },
      database: { ...diagnostics.stages.database },
    },
    counts: { ...diagnostics.counts },
    totalDurationMs: diagnostics.totalDurationMs,
  };
}

function jsonError(
  message: string,
  status: number,
  code?: string,
  diagnostics?: Omit<SearchDiagnostics, "detail">,
): Response {
  return Response.json(
    { error: message, ...(code ? { code } : {}), ...(diagnostics ? { diagnostics } : {}) },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

async function readBoundedBody(request: Request): Promise<string> {
  const declaredLength = request.headers.get("Content-Length");
  if (declaredLength && /^\d+$/.test(declaredLength.trim()) &&
      Number(declaredLength) > MAX_SEARCH_REQUEST_BYTES) {
    throw new RequestTooLargeError();
  }

  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > MAX_SEARCH_REQUEST_BYTES) {
        try { await reader.cancel(); } catch { /* Preserve the size-limit error. */ }
        throw new RequestTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

export function createSearchAction(dependencies: SearchApiDependencies) {
  return async function searchAction(request: Request): Promise<Response> {
    const auth = dependencies.getAuthRuntime();
    const sessionId = readCookie(request);
    if (!sessionId || !auth.sessions.verify(sessionId)) {
      return jsonError("ログインが必要です。", 401, "AUTH_REQUIRED");
    }

    try {
      assertSameOrigin(request, auth.config);
    } catch {
      return jsonError("リクエストを確認できませんでした。", 403, "ORIGIN_REJECTED");
    }

    const mediaType = request.headers.get("Content-Type")
      ?.split(";", 1)[0]
      ?.trim()
      .toLowerCase();
    if (mediaType !== "application/json") {
      return jsonError("JSON 形式の検索要求が必要です。", 415, "JSON_REQUIRED");
    }

    let raw: string;
    try {
      raw = await readBoundedBody(request);
    } catch (error) {
      if (error instanceof RequestTooLargeError) {
        return jsonError("検索要求がサイズ上限を超えています。", 413, "REQUEST_TOO_LARGE");
      }
      if (request.signal.aborted) {
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      }
      return jsonError("検索要求を読み取れませんでした。", 400, "REQUEST_READ_FAILED");
    }
    if (request.signal.aborted) {
      return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
    }

    let body: unknown;
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      return jsonError("検索要求の JSON が不正です。", 400, "INVALID_JSON");
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return jsonError("検索要求の形式が不正です。", 400, "INVALID_REQUEST");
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
        return jsonError(error.message, 400, "INVALID_QUERY");
      }
      return jsonError("検索条件が不正です。", 400, "INVALID_QUERY");
    }

    const limit = input.limit ?? auth.config.search.defaultLimit;
    const offset = input.offset ?? 0;
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 ||
        (limit as number) > auth.config.search.maxLimit) {
      return jsonError(
        `検索件数は1〜${auth.config.search.maxLimit}の整数で指定してください。`,
        400,
        "INVALID_LIMIT",
      );
    }
    if (!Number.isSafeInteger(offset) || (offset as number) < 0 || (offset as number) > MAX_OFFSET) {
      return jsonError(`検索位置は0〜${MAX_OFFSET}の整数で指定してください。`, 400, "INVALID_OFFSET");
    }

    let runtime: SearchRuntime;
    try {
      runtime = dependencies.getRuntime();
    } catch {
      return jsonError("検索データベースまたは検索エンジンを初期化できませんでした。", 500, "SEARCH_INITIALIZATION_FAILED");
    }

    try {
      const diagnosticsRequest = input.diagnostics === true
        ? { level: "summary" as const, requestId: randomUUID() }
        : undefined;
      const executionOptions: SearchExecutionOptions | undefined = diagnosticsRequest
        ? { diagnostics: diagnosticsRequest }
        : undefined;
      const execution = await runJapaneseSearchWhenReady(
        () => getJapaneseSearchAvailability(
          runtime.config.japaneseSearch.enabled,
          runtime.japaneseUnavailableReason,
          runtime.search.getJapaneseStatus(),
        ),
        () => runtime.search.ready(request.signal),
        () => runtime.search.search(
          { query, limit: limit as number, offset: offset as number, includeTotalCount: true },
          request.signal,
          executionOptions,
        ),
      );
      if (execution.state === "unavailable") {
        return createJapaneseSearchUnavailableResponse(execution.availability) ??
          jsonError("日本語検索を利用できません。", 503, "JAPANESE_SEARCH_UNAVAILABLE");
      }
      const diagnostics = summaryDiagnostics(execution.result.diagnostics);
      const { diagnostics: _internalDiagnostics, ...result } = execution.result;
      return Response.json(
        { result, ...(diagnostics ? { diagnostics } : {}) },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      const diagnostics = summaryDiagnostics(
        error && typeof error === "object" ? (error as { diagnostics?: unknown }).diagnostics : undefined,
      );
      if (error instanceof SearchCancelledError || request.signal.aborted) {
        return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
      }
      if (error instanceof SearchQueryValidationError) {
        return jsonError(error.message, 400, "INVALID_QUERY", diagnostics);
      }
      if (error instanceof SearchBusyError) {
        return jsonError("データベースまたは検索 Worker が使用中です。少し待ってから再試行してください。", 503, "SEARCH_BUSY", diagnostics);
      }
      if (error instanceof SearchUnavailableError || error instanceof SearchWorkerError) {
        const availability = getJapaneseSearchAvailability(
          runtime.config.japaneseSearch.enabled,
          runtime.japaneseUnavailableReason,
          runtime.search.getJapaneseStatus(),
        );
        const unavailableResponse = createJapaneseSearchUnavailableResponse(availability);
        if (unavailableResponse) {
          if (!diagnostics) return unavailableResponse;
          const payload = await unavailableResponse.json() as Record<string, unknown>;
          return Response.json(
            { ...payload, diagnostics },
            { status: unavailableResponse.status, headers: { "Cache-Control": "no-store" } },
          );
        }
        return jsonError("日本語検索 Worker の処理に失敗しました。状態を確認して再試行してください。", 503, "JAPANESE_SEARCH_TRANSIENT_FAILURE", diagnostics);
      }
      return jsonError("検索を実行できませんでした。検索条件と DB の状態を確認してください。", 500, "SEARCH_FAILED", diagnostics);
    }
  };
}

export function createSearchStatusLoader(dependencies: SearchApiDependencies) {
  return function searchStatusLoader(request: Request): Response {
    const auth = dependencies.getAuthRuntime();
    const sessionId = readCookie(request);
    const authorized = Boolean(sessionId && auth.sessions.verify(sessionId));
    return createJapaneseSearchStatusResponse(authorized, () => {
      const runtime = dependencies.getRuntime();
      return getJapaneseSearchAvailability(
        runtime.config.japaneseSearch.enabled,
        runtime.japaneseUnavailableReason,
        runtime.search.getJapaneseStatus(),
      );
    });
  };
}
