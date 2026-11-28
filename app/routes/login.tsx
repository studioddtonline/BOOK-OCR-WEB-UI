import { data, Form, redirect } from "react-router";
import type { Route } from "./+types/login";
import { assertSameOrigin, readCookie, sessionCookie } from "../../src/auth/http.js";
import { getAuthRuntime } from "../../src/runtime.server.js";

const failedLogins = new Map<string, number[]>();

function clientKey(request: Request): string {
  const forwarded = request.headers.get("X-Forwarded-For");
  const value = forwarded?.split(",")[0]?.trim();
  return value && value.length <= 128 ? value : "unknown";
}
const WINDOW_SECONDS = 15 * 60;
const MAX_FAILURES = 8;

export async function loader({ request }: Route.LoaderArgs) {
  const runtime = getAuthRuntime();
  const existing = readCookie(request);
  if (existing && runtime.sessions.verify(existing)) return redirect("/web/");
  return {};
}

export async function action({ request }: Route.ActionArgs) {
  const runtime = getAuthRuntime();
  assertSameOrigin(request, runtime.config);
  const now = Math.floor(Date.now() / 1000);
  for (const [client, timestamps] of failedLogins) {
    const active = timestamps.filter((time) => time > now - WINDOW_SECONDS);
    if (active.length) failedLogins.set(client, active);
    else failedLogins.delete(client);
  }
  const key = clientKey(request);
  const attempts = (failedLogins.get(key) ?? []).filter((time) => time > now - WINDOW_SECONDS);
  if (attempts.length >= MAX_FAILURES) {
    return data({ error: "ログイン試行が多すぎます。しばらく待ってから再試行してください。" }, { status: 429 });
  }
  const form = await request.formData();
  const tokenValue = form.get("loginToken");
  const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
  const verified = runtime.tokens.verify(token);
  if (!verified) {
    attempts.push(now);
    failedLogins.set(key, attempts);
    if (failedLogins.size > 512) failedLogins.delete(failedLogins.keys().next().value as string);
    return data({ error: "ログイントークンを確認できませんでした。" }, { status: 400 });
  }
  failedLogins.delete(key);
  const session = runtime.sessions.create(verified.name, runtime.config.auth.sessionTtlSeconds);
  return redirect("/web/", {
    headers: { "Set-Cookie": sessionCookie(session.id, runtime.config.auth.sessionTtlSeconds, runtime.config) },
  });
}

export default function Login({ actionData }: Route.ComponentProps) {
  const error = actionData?.error;
  return (
    <main className="container">
      <h1>BOOK-OCR Web UI</h1>
      <section className="panel">
        <h2>ログイン</h2>
        <p>サーバー管理者から発行されたログイントークンを入力してください。</p>
        {error ? <p className="error" role="alert">{error}</p> : null}
        <Form method="post">
          <label htmlFor="loginToken">ログイントークン</label>
          <input id="loginToken" name="loginToken" type="password" autoComplete="current-password" required defaultValue="" />
          <div className="actions"><button type="submit">ログイン</button></div>
        </Form>
      </section>
    </main>
  );
}