import { Form, Link, redirect, data } from "react-router";
import type { Route } from "./+types/book";
import { assertSameOrigin, requireSession } from "../../src/auth/http.js";
import { getRuntime } from "../../src/runtime.server.js";
import { EditError, getBook, hashVersion, updateBook } from "../../src/records.server.js";
import { APP_BASE_PATH } from "../../src/routing.js";

function bookId(value: string | undefined): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Response("書誌レコードが見つかりません", { status: 404 });
  return id;
}
function versionValues(book: NonNullable<ReturnType<typeof getBook>>) {
  return [book.title,book.titleYomi,book.author,book.authorYomi,book.publisher,book.pubYear,book.volume,book.memo];
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  const id = bookId(params.id);
  const book = getBook(runtime.database, id);
  if (!book) throw new Response("書誌レコードが見つかりません", { status: 404 });
  const pages = runtime.database.prepare(`
    SELECT p.id,p.source_image_id,p.page_no,p.note,s.file_path,s.file_name
    FROM pages p JOIN source_images s ON s.id=p.source_image_id
    WHERE p.book_id=? ORDER BY p.page_no,p.id
  `).all(id) as Array<{ id: number; source_image_id: number; page_no: number | null; note: string | null; file_path: string | null; file_name: string | null }>;
  return { book, version: hashVersion(versionValues(book)), pages, saved: new URL(request.url).searchParams.get("saved") === "1" };
}

export async function action({ request, params }: Route.ActionArgs) {
  const runtime = getRuntime();
  requireSession(request, runtime.sessions);
  assertSameOrigin(request, runtime.config);
  const id = bookId(params.id);
  try { updateBook(runtime.database, id, await request.formData()); }
  catch (error) { return data({ error: error instanceof EditError ? error.message : "保存に失敗しました。時間をおいて再試行してください。" }, { status: 400 }); }
  return redirect("/books/" + id + "?saved=1");
}

export default function BookPage({ loaderData, actionData }: Route.ComponentProps) {
  const { book, version, pages, saved } = loaderData;
  return (
    <>
      <header><a href={APP_BASE_PATH}>BOOK-OCR Web UI</a><a href={APP_BASE_PATH}>検索へ戻る</a></header>
      <main className="container">
        <h1>書誌情報 #{book.id}</h1>
        {saved ? <p className="notice" role="status">保存しました。</p> : null}
        {actionData?.error ? <p className="error" role="alert">{actionData.error}</p> : null}
        <section className="panel">
          <Form method="post">
            <input type="hidden" name="bookVersion" value={version} />
            <label htmlFor="title">書名</label><input id="title" name="title" defaultValue={book.title ?? ""} />
            <label htmlFor="titleYomi">書名よみ</label><input id="titleYomi" name="titleYomi" defaultValue={book.titleYomi ?? ""} />
            <label htmlFor="author">著者</label><input id="author" name="author" defaultValue={book.author ?? ""} />
            <label htmlFor="authorYomi">著者よみ</label><input id="authorYomi" name="authorYomi" defaultValue={book.authorYomi ?? ""} />
            <label htmlFor="publisher">出版社</label><input id="publisher" name="publisher" defaultValue={book.publisher ?? ""} />
            <label htmlFor="pubYear">出版年</label><input id="pubYear" name="pubYear" type="number" min="0" max="9999" defaultValue={book.pubYear ?? ""} />
            <label htmlFor="volume">巻号</label><input id="volume" name="volume" defaultValue={book.volume ?? ""} />
            <label htmlFor="memo">メモ</label><textarea id="memo" name="memo" rows={6} defaultValue={book.memo ?? ""} />
            <div className="actions"><button type="submit">書誌情報を保存</button></div>
          </Form>
        </section>
        <section>
          <h2>関連ページ</h2>
          {pages.map((page) => (
            <article className="result" key={page.id}>
              <Link to={"/records/" + page.source_image_id}>{page.file_path || "（ラベルなし）"} / {page.file_name || "（ファイル名なし）"}</Link>
              <p className="meta">ページ番号: {page.page_no ?? "未設定"} · 関連 ID: {page.id}</p>
              {page.note ? <p>{page.note}</p> : null}
            </article>
          ))}
          {pages.length === 0 ? <p>関連ページはありません。</p> : null}
        </section>
      </main>
    </>
  );
}
