import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const LOGIN_TOKEN_PREFIX = "ocrweb_login_";
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const now = () => Math.floor(Date.now() / 1000);

export interface LoginTokenRecord {
  name: string;
  createdAt: number;
  expiresAt: number | null;
  revokedAt: number | null;
  lastUsedAt: number | null;
  status: "active" | "expired" | "revoked";
}

type TokenRow = {
  name: string; created_at: number; expires_at: number | null;
  revoked_at: number | null; last_used_at: number | null;
};

export class LoginTokenStore {
  readonly db: DatabaseSync;

  constructor(databasePath: string) {
    const path = resolve(databasePath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    this.db = new DatabaseSync(path, { timeout: 500 });
    try {
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
      this.db.exec(\`
        CREATE TABLE IF NOT EXISTS login_tokens (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          created_at INTEGER NOT NULL,
          expires_at INTEGER,
          revoked_at INTEGER,
          last_used_at INTEGER
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_login_tokens_active_name
          ON login_tokens(name) WHERE revoked_at IS NULL;
      \`);
      chmodSync(path, 0o600);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void { this.db.close(); }

  create(input: { name: string; expiresInDays?: number }): { token: string; record: LoginTokenRecord } {
    if (!NAME_RE.test(input.name)) throw new Error("Invalid token name");
    if (input.expiresInDays !== undefined &&
        (!Number.isFinite(input.expiresInDays) || input.expiresInDays <= 0 || input.expiresInDays > 3650)) {
      throw new Error("Invalid expiry");
    }
    const timestamp = now();
    const expiresAt = input.expiresInDays === undefined ? null : timestamp + Math.round(input.expiresInDays * 86400);
    const token = LOGIN_TOKEN_PREFIX + randomBytes(32).toString("base64url");
    try {
      this.db.prepare("INSERT INTO login_tokens(name,token_hash,created_at,expires_at) VALUES(?,?,?,?)")
        .run(input.name, digest(token), timestamp, expiresAt);
    } catch (error) {
      if (error instanceof Error && /UNIQUE/i.test(error.message)) throw new Error("An active token with this name already exists");
      throw error;
    }
    return { token, record: { name: input.name, createdAt: timestamp, expiresAt, revokedAt: null, lastUsedAt: null, status: "active" } };
  }

  verify(candidate: string): { name: string; expiresAt: number | null } | undefined {
    if (!candidate.startsWith(LOGIN_TOKEN_PREFIX) || candidate.length > 256) return undefined;
    const row = this.db.prepare(\`
      SELECT id,name,expires_at,last_used_at FROM login_tokens
      WHERE token_hash=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?)
    \`).get(digest(candidate), now()) as { id: number; name: string; expires_at: number | null; last_used_at: number | null } | undefined;
    if (!row) return undefined;
    const timestamp = now();
    if (row.last_used_at === null || row.last_used_at <= timestamp - 60) {
      try {
        this.db.prepare("UPDATE login_tokens SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at<=?)")
          .run(timestamp, row.id, timestamp - 60);
      } catch { /* Usage telemetry must not reject an otherwise valid token. */ }
    }
    return { name: row.name, expiresAt: row.expires_at };
  }

  list(): LoginTokenRecord[] {
    const timestamp = now();
    const rows = this.db.prepare("SELECT name,created_at,expires_at,revoked_at,last_used_at FROM login_tokens ORDER BY created_at DESC,id DESC")
      .all() as TokenRow[];
    return rows.map((row) => ({
      name: row.name, createdAt: row.created_at, expiresAt: row.expires_at,
      revokedAt: row.revoked_at, lastUsedAt: row.last_used_at,
      status: row.revoked_at !== null ? "revoked" : row.expires_at !== null && row.expires_at <= timestamp ? "expired" : "active",
    }));
  }

  revoke(name: string): boolean {
    return Number(this.db.prepare("UPDATE login_tokens SET revoked_at=? WHERE name=? AND revoked_at IS NULL")
      .run(now(), name).changes) > 0;
  }
}