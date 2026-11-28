import { redirect } from "react-router";
import type { Route } from "./+types/logout";
import { assertSameOrigin, clearSessionCookie, readCookie } from "../../src/auth/http.js";
import { getAuthRuntime } from "../../src/runtime.server.js";

export async function action({ request }: Route.ActionArgs) {
  const runtime = getAuthRuntime();
  assertSameOrigin(request, runtime.config);
  const sessionId = readCookie(request);
  if (sessionId) runtime.sessions.revoke(sessionId);
  return redirect("/web/login", {
    headers: { "Set-Cookie": clearSessionCookie(runtime.config) },
  });
}

export async function loader() {
  return redirect("/web/login");
}