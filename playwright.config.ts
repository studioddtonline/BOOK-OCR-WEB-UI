import { defineConfig } from "@playwright/test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createOcrDatabase } from "./src/test-support/ocr-database.js";
import { LoginTokenStore } from "./src/auth/token-store.js";

const port = 3187;
const origin = `http://127.0.0.1:${port}`;
const fixtureDir = mkdtempSync(join(tmpdir(), "book-ocr-web-e2e-"));
const ocrDatabasePath = join(fixtureDir, "ocr.sqlite");
const authDatabasePath = join(fixtureDir, "auth.sqlite");
const configPath = join(fixtureDir, "config.json");
const fixtureStatePath = join(fixtureDir, "fixture.json");

createOcrDatabase(ocrDatabasePath);
const tokenStore = new LoginTokenStore(authDatabasePath);
const loginToken = tokenStore.create({ name: "playwright-e2e" }).token;
tokenStore.close();

writeFileSync(configPath, JSON.stringify({
  server: {
    host: "127.0.0.1",
    port,
    publicBaseUrl: `${origin}/web/`,
    cookieSecure: false,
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
writeFileSync(fixtureStatePath, JSON.stringify({ authDatabasePath, loginToken }));
process.env.E2E_FIXTURE_STATE_PATH = fixtureStatePath;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "test-results/playwright-report", open: "never" }]],
  outputDir: "test-results/playwright",
  use: {
    baseURL: `${origin}/web/`,
    browserName: "chromium",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: {
    command: "node scripts/e2e-server.mjs",
    url: `${origin}/web/login`,
    timeout: 30_000,
    reuseExistingServer: false,
    env: {
      ...process.env,
      NODE_ENV: "production",
      WEB_UI_CONFIG_PATH: configPath,
      E2E_FIXTURE_DIR: fixtureDir,
    },
    stdout: "pipe",
    stderr: "pipe",
  },
});
