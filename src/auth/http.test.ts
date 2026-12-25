import assert from "node:assert/strict";
import { test } from "node:test";
import type { AppConfig } from "../config.js";
import { clearSessionCookie, sessionCookie } from "./http.js";

function config(publicBaseUrl: string): AppConfig {
  return {
    server: {
      host: "127.0.0.1",
      port: 3100,
      publicBaseUrl,
      cookieSecure: true,
    },
    database: { path: "/tmp/ocr.sqlite", busyTimeoutMs: 500 },
    auth: { databasePath: "/tmp/auth.sqlite", sessionTtlSeconds: 300 },
    search: { defaultLimit: 20, maxLimit: 50, snippetLength: 160 },
    japaneseSearch: { enabled: true, busyTimeoutMs: 500, maxLimit: 20, maxPendingRequests: 4 },
  };
}

test("session cookie path is canonical for either public base URL slash form", () => {
  for (const publicBaseUrl of [
    "https://example.test/web",
    "https://example.test/web/",
  ]) {
    assert.match(sessionCookie("session-id", 300, config(publicBaseUrl)), /; Path=\/web\//);
    assert.match(clearSessionCookie(config(publicBaseUrl)), /; Path=\/web\//);
  }
});
