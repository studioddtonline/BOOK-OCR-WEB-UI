import { OcrSearch } from "ocr-search";
import type { DatabaseSync } from "node:sqlite";
import { loadConfig, type AppConfig } from "./config.js";
import { LoginTokenStore } from "./auth/token-store.js";
import { SessionStore } from "./auth/session-store.js";
import { openOcrDatabase } from "./db.js";

export interface AuthRuntime {
  config: AppConfig;
  tokens: LoginTokenStore;
  sessions: SessionStore;
}
export interface Runtime extends AuthRuntime {
  database: DatabaseSync;
  search: OcrSearch;
  japaneseReady: Promise<boolean>;
  japaneseUnavailable: boolean;
}

let authRuntime: AuthRuntime | undefined;
let runtime: Runtime | undefined;
let signalHandlersInstalled = false;

function installSignalHandlers(): void {
  if (signalHandlersInstalled) return;
  signalHandlersInstalled = true;
  const shutdown = (exitCode: number) => {
    if (runtime) {
      try { runtime.search.close(); } catch { /* shutdown */ }
      try { runtime.database.close(); } catch { /* shutdown */ }
      runtime = undefined;
    }
    if (authRuntime) {
      try { authRuntime.sessions.close(); } catch { /* shutdown */ }
      try { authRuntime.tokens.close(); } catch { /* shutdown */ }
      authRuntime = undefined;
    }
    process.exit(exitCode);
  };
  process.once("SIGINT", () => shutdown(130));
  process.once("SIGTERM", () => shutdown(143));
}

export function getAuthRuntime(): AuthRuntime {
  if (authRuntime) return authRuntime;
  const config = loadConfig();
  const tokens = new LoginTokenStore(config.auth.databasePath);
  let sessions: SessionStore;
  try {
    sessions = new SessionStore(config.auth.databasePath);
  } catch (error) {
    tokens.close();
    throw error;
  }
  authRuntime = { config, tokens, sessions };
  installSignalHandlers();
  return authRuntime;
}

export function getRuntime(): Runtime {
  if (runtime) return runtime;
  const auth = getAuthRuntime();
  const database = openOcrDatabase(auth.config);
  let search: OcrSearch;
  let japaneseUnavailable = false;
  try {
    search = new OcrSearch({
      database,
      standard: auth.config.search,
      ...(auth.config.japaneseSearch.enabled ? {
        japanese: {
          indexPath: auth.config.japaneseSearch.indexPath!,
          extensionPath: auth.config.japaneseSearch.extensionPath!,
          busyTimeoutMs: auth.config.japaneseSearch.busyTimeoutMs,
          maxLimit: auth.config.japaneseSearch.maxLimit,
          maxPendingRequests: auth.config.japaneseSearch.maxPendingRequests,
        },
      } : {}),
    });
  } catch (error) {
    if (!auth.config.japaneseSearch.enabled) {
      database.close();
      throw error;
    }
    try {
      search = new OcrSearch({ database, standard: auth.config.search });
      japaneseUnavailable = true;
    } catch (fallbackError) {
      database.close();
      throw fallbackError;
    }
  }
  const japaneseReady = search.japaneseEnabled
    ? search.ready(AbortSignal.timeout(180_000)).then(() => true).catch(() => false)
    : Promise.resolve(false);
  runtime = { ...auth, database, search, japaneseReady, japaneseUnavailable };
  return runtime;
}