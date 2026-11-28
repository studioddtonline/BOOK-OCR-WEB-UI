import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { LoginTokenStore, LOGIN_TOKEN_PREFIX } from "./token-store.js";

test("login tokens are named, hash-only, revocable and rotatable", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-token-"));
  const path = join(dir, "auth.sqlite");
  const store = new LoginTokenStore(path);
  try {
    const first = store.create({ name: "owner" });
    assert.ok(first.token.startsWith(LOGIN_TOKEN_PREFIX));
    const row = store.db.prepare("SELECT token_hash FROM login_tokens WHERE name='owner'").get() as { token_hash: string };
    assert.equal(row.token_hash, createHash("sha256").update(first.token).digest("hex"));
    assert.equal(store.verify(first.token)?.name, "owner");
    assert.throws(() => store.create({ name: "owner" }), /already exists/);
    assert.equal(store.revoke("owner"), true);
    assert.equal(store.verify(first.token), undefined);
    const second = store.create({ name: "owner", expiresInDays: 3 });
    assert.notEqual(first.token, second.token);
    assert.equal(store.verify(second.token)?.name, "owner");
    assert.equal(store.list().find((item) => item.name === "owner" && item.status === "revoked")?.status, "revoked");
    assert.ok(!JSON.stringify(store.list()).includes(second.token));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.ok(!readFileSync(path).includes(Buffer.from(second.token)));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("login token name and expiry validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-web-token-"));
  const store = new LoginTokenStore(join(dir, "auth.sqlite"));
  try {
    assert.throws(() => store.create({ name: "bad name" }), /Invalid token name/);
    assert.throws(() => store.create({ name: "x", expiresInDays: 0 }), /Invalid expiry/);
    assert.equal(store.verify("not-a-token"), undefined);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});