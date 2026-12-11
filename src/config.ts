import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";

export interface AppConfig {
  server: { host: string; port: number; publicBaseUrl: string; cookieSecure: boolean };
  database: { path: string; busyTimeoutMs: number };
  auth: { databasePath: string; sessionTtlSeconds: number };
  search: { defaultLimit: number; maxLimit: number; snippetLength: number };
  japaneseSearch: {
    enabled: boolean;
    indexPath?: string;
    extensionPath?: string;
    busyTimeoutMs: number;
    maxLimit: number;
    maxPendingRequests: number;
  };
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid config section: " + label);
  return value as Record<string, unknown>;
}
function string(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error("Invalid config value: " + label);
  return value;
}
function integer(value: unknown, label: string, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || (value as number) < min || (value as number) > max) {
    throw new Error("Invalid config value: " + label);
  }
  return value as number;
}

export function loadConfig(): AppConfig {
  const configPath = resolve(process.env.WEB_UI_CONFIG_PATH ?? "config/config.json");
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  const root = object(raw, "root");
  const server = object(root.server, "server");
  const database = object(root.database, "database");
  const auth = object(root.auth, "auth");
  const search = object(root.search, "search");
  const japanese = object(root.japaneseSearch, "japaneseSearch");
  const enabled = japanese.enabled ?? true;
  if (server.cookieSecure !== undefined && typeof server.cookieSecure !== "boolean") throw new Error("Invalid config value: server.cookieSecure");
  if (typeof enabled !== "boolean") throw new Error("Invalid config value: japaneseSearch.enabled");
  const result: AppConfig = {
    server: {
      host: string(server.host ?? "127.0.0.1", "server.host"),
      port: integer(server.port ?? 3100, "server.port", 1, 65535),
      publicBaseUrl: string(server.publicBaseUrl, "server.publicBaseUrl"),
      cookieSecure: server.cookieSecure === undefined ? true : server.cookieSecure === true,
    },
    database: {
      path: string(database.path, "database.path"),
      busyTimeoutMs: integer(database.busyTimeoutMs ?? 500, "database.busyTimeoutMs", 0, 120000),
    },
    auth: {
      databasePath: string(auth.databasePath, "auth.databasePath"),
      sessionTtlSeconds: integer(auth.sessionTtlSeconds ?? 43200, "auth.sessionTtlSeconds", 300, 2592000),
    },
    search: {
      defaultLimit: integer(search.defaultLimit ?? 20, "search.defaultLimit", 1, 50),
      maxLimit: integer(search.maxLimit ?? 50, "search.maxLimit", 1, 100),
      snippetLength: integer(search.snippetLength ?? 160, "search.snippetLength", 40, 1000),
    },
    japaneseSearch: {
      enabled,
      ...(japanese.indexPath !== undefined ? { indexPath: string(japanese.indexPath, "japaneseSearch.indexPath") } : {}),
      ...(japanese.extensionPath !== undefined ? { extensionPath: string(japanese.extensionPath, "japaneseSearch.extensionPath") } : {}),
      busyTimeoutMs: integer(japanese.busyTimeoutMs ?? 500, "japaneseSearch.busyTimeoutMs", 0, 120000),
      maxLimit: integer(japanese.maxLimit ?? 20, "japaneseSearch.maxLimit", 1, 50),
      maxPendingRequests: integer(japanese.maxPendingRequests ?? 4, "japaneseSearch.maxPendingRequests", 1, 64),
    },
  };
  const publicUrl = new URL(result.server.publicBaseUrl);
  if (publicUrl.username || publicUrl.password || publicUrl.search || publicUrl.hash) throw new Error("server.publicBaseUrl must be a plain base URL");
  if (publicUrl.pathname !== "/web" && publicUrl.pathname !== "/web/") throw new Error("server.publicBaseUrl must end in /web");
  if (result.server.cookieSecure && publicUrl.protocol !== "https:") throw new Error("Secure cookies require an HTTPS publicBaseUrl");
  if (result.search.defaultLimit > result.search.maxLimit) throw new Error("search.defaultLimit must not exceed search.maxLimit");
  if (!isAbsolute(result.database.path) || !isAbsolute(result.auth.databasePath)) throw new Error("Database paths must be absolute");
  if (resolve(result.database.path) === resolve(result.auth.databasePath)) throw new Error("OCR DB and auth DB must be separate files");
  if (result.japaneseSearch.indexPath && !isAbsolute(result.japaneseSearch.indexPath)) {
    throw new Error("Japanese search index path must be absolute");
  }
  if (result.japaneseSearch.extensionPath && !isAbsolute(result.japaneseSearch.extensionPath)) {
    throw new Error("Japanese search extension path must be absolute");
  }
  if (result.japaneseSearch.indexPath && (
    resolve(result.japaneseSearch.indexPath) === resolve(result.database.path) ||
    resolve(result.japaneseSearch.indexPath) === resolve(result.auth.databasePath)
  )) {
    throw new Error("Japanese search index must be separate from OCR and auth databases");
  }
  return result;
}