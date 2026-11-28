import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AppConfig } from "./config.js";
import { openOcrDatabase } from "./db.js";

function testConfig(path: string): AppConfig {\n  return {\n    server: { host: "127.0.0.1", port: 3100, publicBaseUrl: "https://example.test/web", cookieSecure: true },\n    database: { path, busyTimeoutMs: 500 },\n    auth: { databasePath: "/tmp/ocr-web-auth.sqlite", sessionTtlSeconds: 43200 },\n    search: { defaultLimit: 20, maxLimit: 50, snippetLength: 160 },\n    japaneseSearch: { enabled: false, busyTimeoutMs: 500, maxLimit: 20, maxPendingRequests: 4 },\n  };\n}\n\nfunction createSchema(path: string, omitUpdateTrigger = false): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE source_images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT,
        file_name TEXT,
        ocr_text TEXT,
        reviewed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT,title_yomi TEXT,author TEXT,author_yomi TEXT,
        publisher TEXT,pub_year INTEGER,volume TEXT,memo TEXT
      );
      CREATE TABLE pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_image_id INTEGER NOT NULL,
        book_id INTEGER,page_no INTEGER,note TEXT
      );
      CREATE VIRTUAL TABLE images_fts USING fts5(
        ocr_text, content='source_images', content_rowid='id', tokenize='trigram'
      );
      CREATE TRIGGER source_images_ai AFTER INSERT ON source_images BEGIN
        INSERT INTO images_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
      END;
      CREATE TRIGGER source_images_ad AFTER DELETE ON source_images BEGIN
        INSERT INTO images_fts(images_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
      END;
    `);
    if (!omitUpdateTrigger) {
      db.exec(`
        CREATE TRIGGER source_images_au AFTER UPDATE OF ocr_text ON source_images BEGIN
          INSERT INTO images_fts(images_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
          INSERT INTO images_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
        END;
      `);
    }
  } finally { db.close(); }
}

test("OCR database validates the external-content trigram FTS contract without migrating it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-db-"));
  const path = join(dir, "ocr.sqlite");
  createSchema(path);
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
  createSchema(path, true);
  try {
    assert.throws(
      () => openOcrDatabase({ database: { path, busyTimeoutMs: 500 } } as AppConfig),
      /FTS trigger contract is incompatible/,
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});