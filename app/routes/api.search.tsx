import type { Route } from "./+types/api.search";
import { getAuthRuntime, getRuntime } from "../../src/runtime.server.js";
import { createSearchAction } from "../../src/search-api.server.js";

const handleSearchAction = createSearchAction({ getAuthRuntime, getRuntime });

export function action({ request }: Route.ActionArgs): Promise<Response> {
  return handleSearchAction(request);
}

export function loader(): Response {
  return Response.json(
    { error: "このエンドポイントは POST のみ対応しています。", code: "METHOD_NOT_ALLOWED" },
    { status: 405, headers: { "Cache-Control": "no-store" } },
  );
}
