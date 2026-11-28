import { OcrSearch } from "ocr-search";
import type { DatabaseSync } from "node:sqlite";
import { loadConfig, type AppConfig } from "./config.js";
import { LoginTokenStore } from "./auth/token-store.js";
import { SessionStore } from "./auth/session-store.js";
import { openOcrDatabase } from "./db.js";

export interface Runtime {
  config: AppConfig;
  database: DatabaseSync;
  tokens: LoginTokenStore;
  sessions: SessionStore;
  search: OcrSearch;
  japaneseReady: Promise<boolean>;
}

let runtime: Runtime | undefined;

export function getRuntime(): Runtime {
  if (runtime) return runtime;
  const config = loadConfig();
  const database = openOcrDatabase(config);
  const tokens = new LoginTokenStore(config.auth.databasePath);
  const sessions = new SessionStore(config.auth.databasePath);
  let search: OcrSearch;
  try {
    search = new OcrSearch({
      database,
      standard: config.search,
      ...(config.japaneseSearch.enabled ? {
        japanese: {
          indexPath: config.japaneseSearch.indexPath!,
          extensionPath: config.japaneseSearch.extensionPath!,
          busyTimeoutMs: config.japaneseSearch.busyTimeoutMs,
          maxLimit: config.japaneseSearch.maxLimit,
          maxPendingRequests: config.japaneseSearch.maxPendingRequests,
        },
      } : {}),
    });
  } catch (error) {
    sessions.close();
    tokens.close();
    database.close();
    throw error;
  }
  const japaneseReady = search.japaneseEnabled
    ? search.ready(AbortSignal.timeout(180_000)).then(() => true).catch(() => false)
    : Promise.resolve(false);
  runtime = { config, database, tokens, sessions, search, japaneseReady };
  const shutdown = (exitCode: number) => {
    try { search.close(); } catch { /* shutdown */ }
    try { sessions.close(); } catch { /* shutdown */ }
    try { tokens.close(); } catch { /* shutdown */ }
    try { database.close(); } catch { /* shutdown */ }
    runtime = undefined;
    process.exit(exitCode);
  };
  process.once("SIGINT", () => shutdown(130));
  process.once("SIGTERM", () => shutdown(143));
  return runtime;
}