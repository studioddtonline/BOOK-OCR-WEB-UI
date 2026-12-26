import { spawn } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createOcrDatabase } from "../src/test-support/ocr-database.js";
import { LoginTokenStore } from "../src/auth/token-store.js";

const fixtureDir = process.env.E2E_FIXTURE_DIR;
const configPath = process.env.WEB_UI_CONFIG_PATH;
if (!fixtureDir || !configPath) {
  throw new Error("E2E_FIXTURE_DIR and WEB_UI_CONFIG_PATH are required");
}

const port = 3187;
const publicOrigin = "https://localhost:3188";
const ocrDatabasePath = join(fixtureDir, "ocr.sqlite");
const authDatabasePath = join(fixtureDir, "auth.sqlite");

createOcrDatabase(ocrDatabasePath);
const tokenStore = new LoginTokenStore(authDatabasePath);
const loginToken = tokenStore.create({ name: "playwright-e2e" }).token;
tokenStore.close();

writeFileSync(configPath, JSON.stringify({
  server: {
    host: "127.0.0.1",
    port,
    publicBaseUrl: `${publicOrigin}/web/`,
    cookieSecure: true,
  },
  database: { path: ocrDatabasePath, busyTimeoutMs: 500 },
  auth: { databasePath: authDatabasePath, sessionTtlSeconds: 43200 },
  search: { defaultLimit: 20, maxLimit: 50, snippetLength: 160 },
  japaneseSearch: {
    enabled: false,
    busyTimeoutMs: 500,
    maxLimit: 20,
    maxPendingRequests: 4,
  },
}, null, 2));
writeFileSync(
  process.env.E2E_FIXTURE_STATE_PATH ?? join(fixtureDir, "fixture.json"),
  JSON.stringify({ authDatabasePath, loginToken }),
);

const child = spawn(process.execPath, ["scripts/start.mjs"], {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    if (stopping) return;
    stopping = true;
    child.kill(signal);
  });
}

let exitCode = 1;
try {
  exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
} finally {
  rmSync(fixtureDir, { recursive: true, force: true });
}
process.exitCode = Number(exitCode);
