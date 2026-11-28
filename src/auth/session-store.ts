import { createHash, randomBytes } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const PREFIX = "ocrweb_session_";
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const now = () => Math.floor(Date.now() / 1000);

export class SessionStore {
  readonly db: DatabaseSync;

  constructor(databasePath: string) {
    const path = resolve(databasePath);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    this.db = new DatabaseSync(path, { timeout: 500 });
    try {
      this.db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;");
      this.db.exec(\`
        CREATE TABLE IF NOT EXISTS sessions (
          session_hash TEXT PRIMARY KEY,
          token_name TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER
        ) STRICT;
        CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
      \`);
      chmodSync(path, 0o600);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  close(): void { this.db.close(); }

  create(tokenName: string, ttlSeconds: number): { id: string; expiresAt: number } {
    const id = PREFIX + randomBytes(32).toString("base64url");
    const timestamp = now();
    const expiresAt = timestamp + ttlSeconds;
    this.db.prepare("INSERT INTO sessions(session_hash,token_name,created_at,expires_at) VALUES(?,?,?,?)")
      .run(digest(id), tokenName, timestamp, expiresAt);
    return { id, expiresAt };
  }

  verify(id: string): { tokenName: string; expiresAt: number } | undefined {
    if (!id.startsWith(PREFIX) || id.length > 256) return undefined;
    const row = this.db.prepare("SELECT token_name,expires_at FROM sessions WHERE session_hash=? AND revoked_at IS NULL AND expires_at>?")
      .get(digest(id), now()) as { token_name: string; expires_at: number } | undefined;
    return row ? { tokenName: row.token_name, expiresAt: row.expires_at } : undefined;
  }

  revoke(id: string): void {
    if (!id.startsWith(PREFIX) || id.length > 256) return;
    this.db.prepare("UPDATE sessions SET revoked_at=? WHERE session_hash=? AND revoked_at IS NULL")
      .run(now(), digest(id));
  }
}