import { Form, Link, redirect } from "react-router";
import type { Route } from "./+types/home";
import { requireSession } from "../../src/auth/http.js";
import { getRuntime } from "../../src/runtime.server.js";
import { APP_BASE_PATH, canonicalRootRedirectLocation } from "../../src/routing.js";

export async function loader({ request }: Route.LoaderArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  const canonicalLocation = canonicalRootRedirectLocation(request.url);
  if (canonicalLocation) throw redirect(canonicalLocation);

  const url = new URL(request.url);
  const query = (url.searchParams.get("q") ?? "").trim();
  if (!query) {
    return {
      query,
      result: null,
      searchError: null,
      japaneseEnabled: runtime.config.japaneseSearch.enabled,
      japaneseUnavailable: runtime.japaneseUnavailable,
    };
  }

  const japaneseReady = runtime.config.japaneseSearch.enabled
    ? await runtime.japaneseReady
    : false;
  const result = await runtime.search.search({
    query,
    limit: runtime.config.search.defaultLimit,
  }).catch(() => null);

  return {
    query,
    result,
    searchError: result ? null : "検索を実行できませんでした。検索条件と DB の状態を確認してください。",
    japaneseEnabled: runtime.config.japaneseSearch.enabled,
    japaneseUnavailable: runtime.japaneseUnavailable ||
      (runtime.config.japaneseSearch.enabled && !japaneseReady),
  };
}

export default function Home({ loaderData }: Route.ComponentProps) {
  const { query, result, searchError, japaneseEnabled, japaneseUnavailable } = loaderData;
  return (
    <>
      <header>
        <a href={APP_BASE_PATH}>BOOK-OCR Web UI</a>
        <Form method="post" action="/logout"><button type="submit">ログアウト</button></Form>
      </header>
      <main className="container">
        <h1>OCR 検索</h1>
        <section className="panel">
          <Form method="get" action="/">
            <label htmlFor="q">検索語</label>
            <input id="q" name="q" type="search" defaultValue={query} maxLength={500} autoFocus />
            <div className="actions"><button type="submit">検索</button></div>
          </Form>
          {query ? <p className="meta">検索語: {query}</p> : <p className="meta">通常検索と日本語検索を統合して検索します。</p>}
        </section>
        {query ? (
          <section>
            <h2>検索結果</h2>
            {!japaneseEnabled ? <p className="meta">日本語 index は無効です。通常検索で検索しています。</p> : null}
            {japaneseUnavailable ? <p className="meta">日本語検索を利用できないため、通常検索の結果を表示しています。</p> : null}
            {searchError ? <p className="error" role="status">{searchError}</p> : null}
            {result ? <p className="meta">{result.returned} 件</p> : null}
            {result?.results.map((hit) => (
              <article className="result" key={hit.id}>
                <h3><Link to={"/records/" + hit.id}>{hit.label || "（ラベルなし）"} / {hit.fileName || "（ファイル名なし）"}</Link></h3>
                <p className="meta">ID: {hit.id} · {hit.reviewed !== 0 ? "レビュー済み" : "未レビュー"}</p>
                <p className="snippet">{hit.snippet}</p>
              </article>
            ))}
            {result && result.results.length === 0 ? <p>該当する結果はありません。</p> : null}
          </section>
        ) : null}
      </main>
    </>
  );
}
