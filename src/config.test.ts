import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { loadConfig } from "./config.js";
function withConfig(config: unknown, run: () => void): void {
  const directory = mkdtempSync(join(tmpdir(), "book-ocr-config-"));
  const path = join(directory, "config.json");
  const previous = process.env.WEB_UI_CONFIG_PATH;
  writeFileSync(path, JSON.stringify(config), "utf8");
  process.env.WEB_UI_CONFIG_PATH = path;
  try { run(); } finally {
    if (previous === undefined) delete process.env.WEB_UI_CONFIG_PATH;
    else process.env.WEB_UI_CONFIG_PATH = previous;
    rmSync(directory, { recursive: true, force: true });
  }
}
function baseConfig(japaneseSearch: Record<string, unknown> = {}): unknown {
  return { server: { publicBaseUrl: "https://example.test/web/", cookieSecure: true }, database: { path: "/tmp/ocr.sqlite" }, auth: { databasePath: "/tmp/auth.sqlite" }, search: {}, japaneseSearch };
}
test("Japanese search defaults to enabled but missing files do not prevent app startup", () => {
  withConfig(baseConfig(), () => {
    const config = loadConfig();
    assert.equal(config.japaneseSearch.enabled, true);
    assert.equal(config.japaneseSearch.indexPath, undefined);
    assert.equal(config.japaneseSearch.extensionPath, undefined);
  });
});
test("Japanese search can be explicitly disabled for diagnosis", () => {
  withConfig(baseConfig({ enabled: false }), () => assert.equal(loadConfig().japaneseSearch.enabled, false));
});
test("configured Japanese search paths must be absolute", () => {
  withConfig(baseConfig({ enabled: true, indexPath: "relative/index.sqlite", extensionPath: "/tmp/ext.so" }), () => {
    assert.throws(() => loadConfig(), /Japanese search index path must be absolute/);
  });
});
