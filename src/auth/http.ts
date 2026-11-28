import { redirect } from "react-router";
import type { AppConfig } from "../config.js";
import type { SessionStore } from "./session-store.js";

export const COOKIE_NAME = "ocrweb_session";

export function readCookie(request: Request, name = COOKIE_NAME): string | undefined {
  const header = request.headers.get("Cookie") ?? "";
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) {
      try { return decodeURIComponent(part.slice(separator + 1).trim()); } catch { return undefined; }
    }
  }
  return undefined;
}

function cookiePath(config: AppConfig): string {
  const pathname = new URL(config.server.publicBaseUrl).pathname;\n  const path = pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  return (path || "") + "/";
}

export function sessionCookie(id: string, maxAge: number, config: AppConfig): string {
  return COOKIE_NAME + "=" + encodeURIComponent(id) +
    "; Path=" + cookiePath(config) +
    "; Max-Age=" + String(maxAge) +
    "; HttpOnly" + (config.server.cookieSecure ? "; Secure" : "") + "; SameSite=Lax";
}

export function clearSessionCookie(config: AppConfig): string {
  return COOKIE_NAME + "=; Path=" + cookiePath(config) + "; Max-Age=0; HttpOnly" +
    (config.server.cookieSecure ? "; Secure" : "") + "; SameSite=Lax";
}

export function requireSession(request: Request, sessions: SessionStore): { tokenName: string; expiresAt: number } {
  const id = readCookie(request);
  const session = id ? sessions.verify(id) : undefined;
  if (!session) throw redirect("/web/login");
  return session;
}

export function assertSameOrigin(request: Request, config: AppConfig): void {
  const origin = request.headers.get("Origin");
  if (!origin) throw new Response("Origin header required", { status: 403 });
  let actual: string;
  try { actual = new URL(origin).origin; } catch { throw new Response("Forbidden", { status: 403 }); }
  if (actual !== new URL(config.server.publicBaseUrl).origin) throw new Response("Forbidden", { status: 403 });
}

export function safeReturnTo(value: FormDataEntryValue | null): string {
  if (typeof value !== "string" || !value.startsWith("/web/") || value.startsWith("//")) return "/web/";
  return value;
}