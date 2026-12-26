import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AppConfig } from "./config.js";
import { openOcrDatabase } from "./db.js";
import { createOcrDatabase } from "./test-support/ocr-database.js";

function testConfig(path: string): AppConfig {
  return {
    server: { host: "127.0.0.1", port: 3100, publicBaseUrl: "https://example.test/web", cookieSecure: true },
    database: { path, busyTimeoutMs: 500 },
    auth: { databasePath: "/tmp/ocr-web-auth.sqlite", sessionTtlSeconds: 43200 },
    search: { defaultLimit: 20, maxLimit: 50, snippetLength: 160 },
    japaneseSearch: { enabled: false, busyTimeoutMs: 500, maxLimit: 20, maxPendingRequests: 4 },
  };
}

test("OCR database validates the external-content trigram FTS contract without migrating it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-db-"));
  const path = join(dir, "ocr.sqlite");
  createOcrDatabase(path);
  const db = openOcrDatabase(testConfig(path));
  try {
    assert.equal((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 0);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='source_images_au'").get());
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("OCR database rejects a missing synchronization trigger", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-db-"));
  const path = join(dir, "ocr.sqlite");
  createOcrDatabase(path, { omitUpdateTrigger: true });
  try {
    assert.throws(
      () => openOcrDatabase({ database: { path, busyTimeoutMs: 500 } } as AppConfig),
      /FTS trigger contract is incompatible/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
