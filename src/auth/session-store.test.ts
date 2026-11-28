import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionStore } from "./session-store.js";

test("session identifiers are opaque, hash-only and revocable", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-session-"));
  const store = new SessionStore(join(dir, "auth.sqlite"));
  try {
    const session = store.create("owner", 3600);
    assert.match(session.id, /^ocrweb_session_/);
    assert.equal(store.verify(session.id)?.tokenName, "owner");
    const row = store.db.prepare("SELECT session_hash FROM sessions").get() as { session_hash: string };
    assert.notEqual(row.session_hash, session.id);
    store.revoke(session.id);
    assert.equal(store.verify(session.id), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});