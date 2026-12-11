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
  japaneseUnavailableReason: string | null;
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
  const japaneseConfigured = auth.config.japaneseSearch.enabled &&
    !!auth.config.japaneseSearch.indexPath && !!auth.config.japaneseSearch.extensionPath;
  let search: OcrSearch;
  let japaneseUnavailable = !japaneseConfigured;
  let japaneseUnavailableReason: string | null = !auth.config.japaneseSearch.enabled
    ? "日本語検索が設定で無効です。日本語検索 index を有効にしてサーバーを再起動してください。"
    : !japaneseConfigured
      ? "日本語検索 index または SQLite 拡張のパスが未設定です。運用手順に従って index と拡張を準備してください。"
      : null;
  try {
    search = new OcrSearch({
      database,
      standard: auth.config.search,
      ...(japaneseConfigured ? {
        japanese: {
          indexPath: auth.config.japaneseSearch.indexPath!,
          extensionPath: auth.config.japaneseSearch.extensionPath!,
          busyTimeoutMs: auth.config.japaneseSearch.busyTimeoutMs,
          maxPendingRequests: auth.config.japaneseSearch.maxPendingRequests,
          required: true,
        },
      } : {}),
    });
  } catch (error) {
    if (!japaneseConfigured) {
      database.close();
      throw error;
    }
    try {
      // Keep SSR and login available; the API gate must reject every search in this state.
      search = new OcrSearch({ database, standard: auth.config.search });
      japaneseUnavailable = true;
      japaneseUnavailableReason = "日本語検索 index または Worker を初期化できませんでした。index の状態と設定を確認し、サーバーを再起動してください。";
    } catch (fallbackError) {
      database.close();
      throw fallbackError;
    }
  }
  const japaneseReady = !japaneseConfigured || japaneseUnavailable
    ? Promise.resolve(false)
    : search.ready(AbortSignal.timeout(180_000)).then(() => true).catch(() => false);
  runtime = { ...auth, database, search, japaneseReady, japaneseUnavailable, japaneseUnavailableReason };
  if (japaneseConfigured && !japaneseUnavailable) {
    void japaneseReady.then((ready) => {
      if (!ready && runtime?.search === search) {
        runtime.japaneseUnavailable = true;
        const status = search.getJapaneseStatus();
        runtime.japaneseUnavailableReason = status?.code === "JAPANESE_INDEX_INITIALIZATION_FAILED"
          ? "日本語検索 index の初期化に失敗しました。index と SQLite 拡張の設定を確認してください。"
          : "日本語検索 Worker を起動できませんでした。index と Worker の状態を確認し、サーバーを再起動してください。";
      }
    });
  }
  return runtime;
}
