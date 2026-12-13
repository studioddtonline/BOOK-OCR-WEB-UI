import assert from "node:assert/strict";
import { test } from "node:test";
import { SearchBusyError, SearchWorkerError } from "ocr-search";
import type { Runtime } from "./runtime.server.js";
import type { AppConfig } from "./config.js";
import { createSearchAction, createSearchStatusLoader, MAX_SEARCH_REQUEST_BYTES } from "./search-api.server.js";

const config: AppConfig = {
  server: { host: "127.0.0.1", port: 3100, publicBaseUrl: "https://example.test/web/", cookieSecure: true },
  database: { path: "/tmp/ocr.sqlite", busyTimeoutMs: 500 },
  auth: { databasePath: "/tmp/auth.sqlite", sessionTtlSeconds: 43200 },
  search: { defaultLimit: 20, maxLimit: 50, snippetLength: 160 },
  japaneseSearch: { enabled: true, busyTimeoutMs: 500, maxLimit: 20, maxPendingRequests: 4 },
};

const searchResult = {
  results: [],
  returned: 0,
  offset: 0,
  limit: 20,
  hasMore: false,
  nextAfterId: null,
  totalCount: 0,
};

function setup(options: {
  authorized?: boolean;
  status?: "starting" | "ready" | "recovering" | "unavailable";
  unavailableReason?: string | null;
  runtimeFailure?: boolean;
  searchError?: unknown;
} = {}) {
  let status = options.status ?? "ready";
  let searchError = options.searchError;
  const calls = { getRuntime: 0, ready: 0, search: 0 };
  let lastSearchRequest: unknown;
  let lastSearchExecution: unknown;
  const diagnosticsSnapshot = (requestId: string) => ({
    schemaVersion: 1 as const,
    requestId,
    level: "summary" as const,
    outcome: "success" as const,
    mode: "standard+japanese" as const,
    stages: {
      parse: { outcome: "success" as const, durationMs: 0.2 },
      tokenize: { outcome: "success" as const, durationMs: 0.3 },
      compile: { outcome: "success" as const, durationMs: 0.1 },
      database: { outcome: "success" as const, durationMs: 0.4 },
    },
    counts: { astNodes: 1, terms: 1, phraseTerms: 0, tokens: 1, returned: 0 },
    totalDurationMs: 1,
  });
  const search = {
    getJapaneseStatus: () => ({
      state: status,
      code: "JAPANESE_SEARCH_" + status.toUpperCase(),
      retryable: status === "starting" || status === "recovering",
    }),
    ready: async () => {
      calls.ready += 1;
      if (status === "starting" || status === "recovering") status = "ready";
    },
    search: async (request: unknown, _signal?: AbortSignal, execution?: { diagnostics?: { level: string; requestId: string } }) => {
      calls.search += 1;
      lastSearchRequest = request;
      lastSearchExecution = execution;
      if (searchError) throw searchError;
      return execution?.diagnostics
        ? { ...searchResult, diagnostics: diagnosticsSnapshot(execution.diagnostics.requestId) }
        : searchResult;
    },
  } as unknown as Runtime["search"];

  const dependencies = {
    getAuthRuntime: () => ({
      config,
      sessions: {
        verify: (id: string) => options.authorized === false || id !== "valid"
          ? undefined
          : { tokenName: "test", expiresAt: 1_900_000_000 },
      },
    }) as unknown as ReturnType<import("./search-api.server.js").SearchApiDependencies["getAuthRuntime"]>,
    getRuntime: () => {
      calls.getRuntime += 1;
      if (options.runtimeFailure) throw new Error("runtime unavailable");
      return {
        config,
        japaneseUnavailableReason: options.unavailableReason ?? null,
        search,
      } as unknown as ReturnType<import("./search-api.server.js").SearchApiDependencies["getRuntime"]>;
    },
  };

  return {
    action: createSearchAction(dependencies),
    statusLoader: createSearchStatusLoader(dependencies),
    calls,
    get lastSearchRequest() { return lastSearchRequest; },
    get lastSearchExecution() { return lastSearchExecution; },
    diagnosticsSnapshot,
    setSearchError(error: unknown) { searchError = error; },
  };
}

function searchRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request("https://example.test/web/api/search", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://example.test",
      Cookie: "ocrweb_session=valid",
      ...headers,
    },
    body,
  });
}

test("search API rejects unauthenticated requests before initializing search", async () => {
  const app = setup({ authorized: false });
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京" }), { Cookie: "" }));
  assert.equal(response.status, 401);
  assert.equal((await response.json() as { code: string }).code, "AUTH_REQUIRED");
  assert.equal(app.calls.getRuntime, 0);
});

test("search API rejects cross-origin requests before initializing search", async () => {
  const app = setup();
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京" }), { Origin: "https://attacker.test" }));
  assert.equal(response.status, 403);
  assert.equal((await response.json() as { code: string }).code, "ORIGIN_REJECTED");
  assert.equal(app.calls.getRuntime, 0);
});

test("search API accepts application/json with parameters but rejects application/jsonp", async () => {
  const app = setup();
  const rejected = await app.action(searchRequest(JSON.stringify({ query: "東京" }), { "Content-Type": "application/jsonp" }));
  assert.equal(rejected.status, 415);
  assert.equal((await rejected.json() as { code: string }).code, "JSON_REQUIRED");
  const accepted = await app.action(searchRequest(JSON.stringify({ query: "東京" }), { "Content-Type": "Application/JSON; charset=utf-8" }));
  assert.equal(accepted.status, 200);
  assert.equal(app.calls.search, 1);
});

test("search API enforces the request byte limit while reading the body", async () => {
  const app = setup();
  const oversized = JSON.stringify({ query: "x".repeat(MAX_SEARCH_REQUEST_BYTES) });
  const response = await app.action(searchRequest(oversized));
  assert.equal(response.status, 413);
  assert.equal((await response.json() as { code: string }).code, "REQUEST_TOO_LARGE");
  assert.equal(app.calls.getRuntime, 0);
});

test("search API distinguishes malformed JSON, invalid query, limit and offset", async () => {
  const app = setup();
  const malformed = await app.action(searchRequest("{"));
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json() as { code: string }).code, "INVALID_JSON");

  const invalidQuery = await app.action(searchRequest(JSON.stringify({ query: {} })));
  assert.equal(invalidQuery.status, 400);
  assert.equal((await invalidQuery.json() as { code: string }).code, "INVALID_QUERY");

  const invalidLimit = await app.action(searchRequest(JSON.stringify({ query: "東京", limit: 0 })));
  assert.equal(invalidLimit.status, 400);
  assert.equal((await invalidLimit.json() as { code: string }).code, "INVALID_LIMIT");

  const invalidOffset = await app.action(searchRequest(JSON.stringify({ query: "東京", offset: -1 })));
  assert.equal(invalidOffset.status, 400);
  assert.equal((await invalidOffset.json() as { code: string }).code, "INVALID_OFFSET");
  assert.equal(app.calls.getRuntime, 0);
});

test("search API waits for Japanese Worker readiness before executing", async () => {
  const app = setup({ status: "starting" });
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京", limit: 5, offset: 10 })));
  assert.equal(response.status, 200);
  assert.equal(app.calls.ready, 1);
  assert.equal(app.calls.search, 1);
  assert.deepEqual(app.lastSearchRequest, {
    query: { type: "term", value: "東京" },
    limit: 5,
    offset: 10,
    includeTotalCount: true,
  });
});

test("search API returns Japanese-unavailable without invoking standard-only search", async () => {
  const app = setup({ status: "unavailable" });
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京" })));
  assert.equal(response.status, 503);
  assert.equal((await response.json() as { code: string }).code, "JAPANESE_SEARCH_UNAVAILABLE");
  assert.equal(app.calls.search, 0);
});

test("search API maps busy and Worker failures to stable responses", async () => {
  const busy = setup({ searchError: new SearchBusyError() });
  const busyResponse = await busy.action(searchRequest(JSON.stringify({ query: "東京" })));
  assert.equal(busyResponse.status, 503);
  assert.equal((await busyResponse.json() as { code: string }).code, "SEARCH_BUSY");

  const worker = setup({ searchError: new SearchWorkerError() });
  const workerResponse = await worker.action(searchRequest(JSON.stringify({ query: "東京" })));
  assert.equal(workerResponse.status, 503);
  assert.equal((await workerResponse.json() as { code: string }).code, "JAPANESE_SEARCH_TRANSIENT_FAILURE");
});

test("search API reports runtime initialization failure without leaking details", async () => {
  const app = setup({ runtimeFailure: true });
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京" })));
  assert.equal(response.status, 500);
  const body = await response.json() as { code: string; error: string };
  assert.equal(body.code, "SEARCH_INITIALIZATION_FAILED");
  assert.equal(body.error, "検索データベースまたは検索エンジンを初期化できませんでした。");
  assert.equal(body.error.includes("runtime unavailable"), false);
});


test("search API opts into server-generated summary diagnostics only", async () => {
  const app = setup();
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京", diagnostics: true })));
  assert.equal(response.status, 200);
  const body = await response.json() as { diagnostics: { level: string; requestId: string; detail?: unknown } };
  assert.equal(body.diagnostics.level, "summary");
  assert.match(body.diagnostics.requestId, /^[0-9a-f-]{36}$/i);
  assert.equal(body.diagnostics.detail, undefined);
  assert.deepEqual(app.lastSearchExecution, {
    diagnostics: { level: "summary", requestId: body.diagnostics.requestId },
  });
});

test("search API does not accept browser-selected diagnostics detail options", async () => {
  const app = setup();
  const response = await app.action(searchRequest(JSON.stringify({
    query: "東京",
    diagnostics: { level: "detail", requestId: "browser-controlled" },
  })));
  assert.equal(response.status, 200);
  const body = await response.json() as { diagnostics?: unknown };
  assert.equal(body.diagnostics, undefined);
  assert.equal(app.lastSearchExecution, undefined);
});

test("search API includes only summary diagnostics attached to search errors", async () => {
  const app = setup();
  const failure = new Error("internal failure") as Error & { diagnostics?: unknown };
  failure.diagnostics = {
    ...app.diagnosticsSnapshot("server-error-id"),
    detail: { sqlTemplate: "SELECT private_sql", bindParameters: [] },
    outcome: "error",
  };
  app.setSearchError(failure);
  const response = await app.action(searchRequest(JSON.stringify({ query: "東京", diagnostics: true })));
  assert.equal(response.status, 500);
  const body = await response.json() as { diagnostics?: { requestId: string; detail?: unknown; outcome: string } };
  assert.equal(body.diagnostics?.requestId, "server-error-id");
  assert.equal(body.diagnostics?.outcome, "error");
  assert.equal(body.diagnostics?.detail, undefined);
});

test("search status loader does not initialize search for unauthenticated callers", async () => {
  const app = setup({ authorized: false });
  const response = app.statusLoader(new Request("https://example.test/web/api/search/status"));
  assert.equal(response.status, 401);
  assert.equal((await response.json() as { code: string }).code, "AUTH_REQUIRED");
  assert.equal(app.calls.getRuntime, 0);
});

test("search status loader returns authenticated readiness state", async () => {
  const app = setup({ status: "recovering" });
  const response = app.statusLoader(new Request("https://example.test/web/api/search/status", {
    headers: { Cookie: "ocrweb_session=valid" },
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json() as { state: string }).state, "recovering");
  assert.equal(app.calls.getRuntime, 1);
});
