import assert from "node:assert/strict";
import { test } from "node:test";
import { getJapaneseSearchAvailability } from "./japanese-search-policy.js";
const status = (state: "starting" | "ready" | "recovering" | "unavailable" | "closed") => ({ state, code: state, retryable: state === "starting" || state === "recovering" });
test("disabled configuration and missing instance are unavailable", () => {
  assert.equal(getJapaneseSearchAvailability(false, null, null).state, "unavailable");
  assert.equal(getJapaneseSearchAvailability(true, null, null).state, "unavailable");
});
test("missing paths or initialization failure are unavailable without stopping SSR", () => {
  const result = getJapaneseSearchAvailability(true, "日本語検索 index または SQLite 拡張のパスが未設定です。", null);
  assert.equal(result.code, "JAPANESE_SEARCH_UNAVAILABLE");
});
test("Worker startup, ready, recovery and terminal failure are distinguished", () => {
  assert.equal(getJapaneseSearchAvailability(true, null, status("starting")).state, "initializing");
  assert.equal(getJapaneseSearchAvailability(true, null, status("ready")).state, "ready");
  assert.equal(getJapaneseSearchAvailability(true, null, status("recovering")).state, "recovering");
  assert.equal(getJapaneseSearchAvailability(true, null, status("unavailable")).state, "unavailable");
  assert.equal(getJapaneseSearchAvailability(true, null, status("closed")).state, "unavailable");
});

import { createJapaneseSearchUnavailableResponse, isJapaneseSearchAvailabilityCode } from "./japanese-search-policy.js";
test("only Japanese search readiness failures produce the dedicated 503 response", async () => {
  const unavailable = getJapaneseSearchAvailability(false, null, null);
  const response = createJapaneseSearchUnavailableResponse(unavailable);
  assert.ok(response);
  assert.equal(response.status, 503);
  const body = await response.json() as { code: string };
  assert.equal(body.code, "JAPANESE_SEARCH_UNAVAILABLE");
  const ready = getJapaneseSearchAvailability(true, null, status("ready"));
  assert.equal(createJapaneseSearchUnavailableResponse(ready), null);
});
test("generic service busy responses are not classified as Japanese search failures", () => {
  assert.equal(isJapaneseSearchAvailabilityCode("JAPANESE_SEARCH_UNAVAILABLE"), true);
  assert.equal(isJapaneseSearchAvailabilityCode("JAPANESE_SEARCH_RECOVERING"), true);
  assert.equal(isJapaneseSearchAvailabilityCode("SEARCH_BUSY"), false);
});

import { runJapaneseSearchWhenReady } from "./japanese-search-policy.js";
test("required Japanese search gate never invokes standard-only search while unavailable", async () => {
  let called = false;
  const gate = await runJapaneseSearchWhenReady(
    () => getJapaneseSearchAvailability(true, "index missing", null),
    async () => undefined,
    async () => { called = true; return ["standard-only"]; },
  );
  assert.equal(gate.state, "unavailable");
  assert.equal(called, false);
});
test("search waits for initial readiness and executes only after ready", async () => {
  let ready = false;
  let waited = false;
  let called = false;
  const gate = await runJapaneseSearchWhenReady(
    () => getJapaneseSearchAvailability(true, null, status(ready ? "ready" : "starting")),
    async () => { waited = true; ready = true; },
    async () => { called = true; return "combined-results"; },
  );
  assert.equal(waited, true);
  assert.equal(called, true);
  assert.deepEqual(gate, {
    state: "ready",
    availability: { state: "ready", code: "JAPANESE_SEARCH_READY", message: "日本語検索を利用できます。" },
    result: "combined-results",
  });
});
test("failed readiness wait prevents search execution", async () => {
  let called = false;
  const gate = await runJapaneseSearchWhenReady(
    () => getJapaneseSearchAvailability(true, null, status("starting")),
    async () => undefined,
    async () => { called = true; return "standard-only"; },
  );
  assert.equal(gate.state, "unavailable");
  assert.equal(called, false);
});

import { createJapaneseSearchStatusResponse } from "./japanese-search-policy.js";
test("status endpoint rejects unauthenticated callers without initializing search", async () => {
  let availabilityRead = false;
  const response = createJapaneseSearchStatusResponse(false, () => {
    availabilityRead = true;
    return getJapaneseSearchAvailability(true, null, status("ready"));
  });
  assert.equal(response.status, 401);
  assert.equal(availabilityRead, false);
  const body = await response.json() as { code: string };
  assert.equal(body.code, "AUTH_REQUIRED");
});
test("authenticated status response exposes the current readiness state", async () => {
  const response = createJapaneseSearchStatusResponse(true, () => getJapaneseSearchAvailability(true, null, status("recovering")));
  assert.equal(response.status, 200);
  const body = await response.json() as { state: string; code: string };
  assert.equal(body.state, "recovering");
  assert.equal(body.code, "JAPANESE_SEARCH_RECOVERING");
});
