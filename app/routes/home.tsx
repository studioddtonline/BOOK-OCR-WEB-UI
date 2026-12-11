import { Form, Link, redirect } from "react-router";
import type { Route } from "./+types/home";
import {
  MAX_QUERY_CHILDREN,
  MAX_QUERY_DEPTH,
  MAX_QUERY_NODES,
  MAX_QUERY_TERM_CODE_POINTS,
  parseSearchQuery,
} from "ocr-search";
import type { QueryNode } from "ocr-search";
import { requireSession } from "../../src/auth/http.js";
import { getRuntime } from "../../src/runtime.server.js";
import {
  APP_BASE_PATH,
  canonicalRootRedirectLocation,
} from "../../src/routing.js";
import { SearchBuilder } from "../components/search-builder.js";

export async function loader({ request }: Route.LoaderArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  const canonicalLocation = canonicalRootRedirectLocation(request.url);
  if (canonicalLocation) throw redirect(canonicalLocation);

  const url = new URL(request.url);
  const rawQuery = url.searchParams.get("q");
  let initialQuery: QueryNode | null = null;
  let initialQueryError: string | null = null;

  if (rawQuery) {
    try {
      const parsed: unknown = rawQuery.trimStart().startsWith("{")
        ? JSON.parse(rawQuery) as unknown
        : rawQuery;
      initialQuery = parseSearchQuery(parsed);
    } catch (error) {
      initialQueryError = error instanceof Error ? error.message : "URL の検索条件が不正です。";
    }
  }

  const japaneseReady = await runtime.japaneseReady;

  return {
    initialQuery,
    initialQueryError,
    limits: {
      maxDepth: MAX_QUERY_DEPTH,
      maxNodes: MAX_QUERY_NODES,
      maxChildren: MAX_QUERY_CHILDREN,
      maxTermCodePoints: MAX_QUERY_TERM_CODE_POINTS,
    },
    defaultLimit: runtime.config.search.defaultLimit,
    japaneseEnabled: runtime.config.japaneseSearch.enabled,
    japaneseUnavailable: runtime.japaneseUnavailable || !japaneseReady,
    japaneseUnavailableReason: runtime.japaneseUnavailableReason ?? (!japaneseReady
      ? "日本語検索 Worker を起動できませんでした。index と Worker の状態を確認し、サーバーを再起動してください。"
      : null),
  };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const {
    initialQuery,
    initialQueryError,
    limits,
    defaultLimit,
    japaneseEnabled,
    japaneseUnavailable,
    japaneseUnavailableReason,
  } = loaderData;

  return (
    <>
      <header>
        <a href={APP_BASE_PATH}>BOOK-OCR Web UI</a>
        <Form method="post" action="/logout"><button type="submit">ログアウト</button></Form>
      </header>
      <SearchBuilder
        initialQuery={initialQuery}
        initialQueryError={initialQueryError}
        limits={limits}
        defaultLimit={defaultLimit}
        japaneseEnabled={japaneseEnabled}
        japaneseUnavailable={japaneseUnavailable}
        japaneseUnavailableReason={japaneseUnavailableReason}
      />
    </>
  );
}
