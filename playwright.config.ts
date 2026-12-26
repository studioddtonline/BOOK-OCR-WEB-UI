import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const appPort = 3187;
const appOrigin = `http://127.0.0.1:${appPort}`;
const caddyHttpOrigin = "http://127.0.0.1:3189";
const caddyHttpsOrigin = "https://localhost:3188";
const fixtureDir = mkdtempSync(join(tmpdir(), "book-ocr-web-e2e-"));
const configPath = join(fixtureDir, "config.json");
const fixtureStatePath = join(fixtureDir, "fixture.json");

export default defineConfig({
  metadata: { fixtureStatePath },
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"], ["html", { outputFolder: "test-results/playwright-report", open: "never" }]],
  outputDir: "test-results/playwright",
  use: {
    baseURL: `${caddyHttpsOrigin}/web/`,
    browserName: "chromium",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: [
    {
      command: "node --import tsx scripts/e2e-server.mjs",
      url: `${appOrigin}/web/login`,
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
    {
      command: "node scripts/e2e-caddy.mjs",
      url: `${caddyHttpOrigin}/web/login`,
      timeout: 30_000,
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
    },
  ],
});
