import { Form, Link, data, redirect } from "react-router";
import type { Route } from "./+types/record";
import { assertSameOrigin, requireSession } from "../../src/auth/http.js";
import { getRuntime } from "../../src/runtime.server.js";
import { EditError, getRecord, hashVersion, listBooks, updateRecord } from "../../src/records.server.js";
import { APP_BASE_PATH } from "../../src/routing.js";

function recordId(value: string | undefined): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("レコードが見つかりません", { status: 404 });
  return id;
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  const id = recordId(params.id);
  const record = getRecord(runtime.database, id);
  if (!record) throw new Response("レコードが見つかりません", { status: 404 });
  return {
    record,
    books: listBooks(runtime.database),
    ocrVersion: hashVersion([record.ocrText, record.reviewed]),
    pageVersions: Object.fromEntries(record.pages.map((p) => [p.id, hashVersion([p.bookId, p.pageNo, p.note])])),
    saved: new URL(request.url).searchParams.get("saved") === "1",
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  assertSameOrigin(request, runtime.config);
  const id = recordId(params.id);
  try {
    updateRecord(runtime.database, id, await request.formData());
  } catch (error) {
    return data({ error: error instanceof EditError ? error.message : "保存に失敗しました。時間をおいて再試行してください。" }, { status: 400 });
  }
  return redirect("/records/" + id + "?saved=1");
}

export default function RecordPage({ loaderData, actionData }: Route.ComponentProps) {
  const { record, books, ocrVersion, pageVersions, saved } = loaderData;
  return (
    <>
      <header><a href={APP_BASE_PATH}>BOOK-OCR Web UI</a><a href={APP_BASE_PATH}>検索へ戻る</a></header>
      <main className="container">
        <h1>{record.label || "（ラベルなし）"} / {record.fileName || "（ファイル名なし）"}</h1>
        <p className="meta">レコード ID: {record.id}</p>
        {saved ? <p className="notice" role="status">保存しました。日本語検索 index は再構築まで古い可能性があります。</p> : null}
        {actionData?.error ? <p className="error" role="alert">{actionData.error}</p> : null}
        <section className="panel">
          <h2>OCR 本文・レビュー状態</h2>
          <Form method="post">
            <input type="hidden" name="ocrVersion" value={ocrVersion} />
            <label htmlFor="ocrText">OCR 本文</label>
            <textarea id="ocrText" name="ocrText" defaultValue={record.ocrText ?? ""} rows={28} maxLength={20000} />
            <p className="meta">上限: 20,000文字 / UTF-8 64 KiB。本文を変更した場合は共有編集履歴にも保存されます。</p>
            <label htmlFor="reviewed">レビュー状態</label>
            <select id="reviewed" name="reviewed" defaultValue={record.reviewed === 0 ? "0" : "1"}>
              <option value="0">未レビュー</option>
              <option value="1">レビュー済み</option>
            </select>
            {record.pages.map((page) => (
              <fieldset className="panel" key={page.id}>
                <legend>ページ関連情報 #{page.id}</legend>
                <input type="hidden" name={"page_" + page.id + "_version"} value={pageVersions[page.id]} />
                <label htmlFor={"book-" + page.id}>書誌レコード</label>
                <select id={"book-" + page.id} name={"page_" + page.id + "_bookId"} defaultValue={page.bookId === null ? "" : String(page.bookId)}>
                  <option value="">未関連付け</option>
                  {books.map((book) => <option key={book.id} value={book.id}>{book.title || "（タイトルなし）"} [#{book.id}]</option>)}
                </select>
                {page.bookId ? <p><Link to={"/books/" + page.bookId}>書誌情報を編集</Link></p> : null}
                <label htmlFor={"pageNo-" + page.id}>ページ番号</label>
                <input id={"pageNo-" + page.id} name={"page_" + page.id + "_pageNo"} type="number" min="0" defaultValue={page.pageNo ?? ""} />
                <label htmlFor={"note-" + page.id}>ページメモ</label>
                <textarea id={"note-" + page.id} name={"page_" + page.id + "_note"} rows={3} defaultValue={page.note ?? ""} />
              </fieldset>
            ))}
            <div className="actions"><button type="submit">変更を保存</button></div>
          </Form>
        </section>
      </main>
    </>
  );
}
