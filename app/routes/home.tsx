import { Form, Link, redirect } from "react-router";
import type { Route } from "./+types/home";
import { requireSession } from "../../src/auth/http.js";
import { getRuntime } from "../../src/runtime.server.js";
import { canonicalRootRedirectLocation } from "../../src/routing.js";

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
  const { query, standard, japanese, standardError, japaneseError, japaneseEnabled, japaneseUnavailable } = loaderData;
  return (
    <>
      <header>
        <Link to="/">BOOK-OCR Web UI</Link>
        <Form method="post" action="/logout"><button type="submit">ログアウト</button></Form>
      </header>
      <main className="container">
        <h1>OCR 検索</h1>
        <section className="panel">
          <Form method="get">
            <label htmlFor="q">検索語</label>
            <input id="q" name="q" type="search" defaultValue={query} maxLength={500} autoFocus />
            <div className="actions"><button type="submit">検索</button></div>
          </Form>
          {query ? <p className="meta">検索語: {query}</p> : <p className="meta">通常検索と日本語検索を同時に実行します。</p>}
        </section>
        {query ? (
          <>
            <section>
              <h2>通常検索</h2>
              {standardError ? <p className="error" role="status">{standardError}</p> : null}
              {standard ? <p className="meta">{standard.returned} 件</p> : null}
              {standard?.results.map((hit) => (
                <article className="result" key={"s-" + hit.id}>
                  <h3><Link to={"/records/" + hit.id}>{hit.label || "（ラベルなし）"} / {hit.fileName || "（ファイル名なし）"}</Link></h3>
                  <p className="meta">ID: {hit.id} · {hit.reviewed !== 0 ? "レビュー済み" : "未レビュー"}</p>
                  <p className="snippet">{hit.snippet}</p>
                </article>
              ))}
              {standard && standard.results.length === 0 ? <p>該当する結果はありません。</p> : null}
            </section>
            <section>
              <h2>日本語検索</h2>
              {!japaneseEnabled ? <p className="meta">日本語検索は無効です。設定ファイルで有効化できます。</p> : null}
              {japaneseUnavailable ? <p className="error" role="status">日本語検索を初期化できませんでした。通常検索は引き続き利用できます。</p> : null}
              {japaneseError ? <p className="error" role="status">{japaneseError}</p> : null}
              {japanese ? <p className="meta">{japanese.returned} 件 · index: {japanese.index.indexedAt || "不明"}</p> : null}
              {japanese?.results.map((hit) => (
                <article className="result" key={"j-" + hit.id}>
                  <h3><Link to={"/records/" + hit.id}>{hit.label || "（ラベルなし）"} / {hit.fileName || "（ファイル名なし）"}</Link></h3>
                  <p className="meta">ID: {hit.id} · {hit.reviewed !== 0 ? "レビュー済み" : "未レビュー"} · BM25 {hit.score.toFixed(3)}</p>
                  <p className="snippet">{hit.snippet}</p>
                </article>
              ))}
              {japanese && japanese.results.length === 0 ? <p>該当する結果はありません。</p> : null}
            </section>
          </>
        ) : null}
      </main>
    </>
  );
}
