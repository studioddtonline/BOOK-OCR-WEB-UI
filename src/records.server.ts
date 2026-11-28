import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { inTransaction } from "./db.js";

export interface RecordDetail {
  id: number; label: string | null; fileName: string | null; ocrText: string | null; reviewed: number;
  pages: Array<{ id: number; bookId: number | null; pageNo: number | null; note: string | null; bookTitle: string | null }>;
}
export interface BookDetail {
  id: number; title: string | null; titleYomi: string | null; author: string | null; authorYomi: string | null;
  publisher: string | null; pubYear: number | null; volume: string | null; memo: string | null;
}
export const hashVersion = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function getRecord(db: DatabaseSync, id: number): RecordDetail | undefined {
  const row = db.prepare("SELECT id,file_path,file_name,ocr_text,reviewed FROM source_images WHERE id=?").get(id) as
    { id: number; file_path: string | null; file_name: string | null; ocr_text: string | null; reviewed: number } | undefined;
  if (!row) return undefined;
  const pages = db.prepare(`
    SELECT p.id,p.book_id,p.page_no,p.note,b.title AS book_title
    FROM pages p LEFT JOIN books b ON b.id=p.book_id
    WHERE p.source_image_id=? ORDER BY p.id
  `).all(id) as Array<{ id: number; book_id: number | null; page_no: number | null; note: string | null; book_title: string | null }>;
  return {
    id: row.id, label: row.file_path, fileName: row.file_name, ocrText: row.ocr_text, reviewed: row.reviewed,
    pages: pages.map((p) => ({ id: p.id, bookId: p.book_id, pageNo: p.page_no, note: p.note, bookTitle: p.book_title })),
  };
}

export function getBook(db: DatabaseSync, id: number): BookDetail | undefined {
  const row = db.prepare("SELECT id,title,title_yomi,author,author_yomi,publisher,pub_year,volume,memo FROM books WHERE id=?")
    .get(id) as { id: number; title: string | null; title_yomi: string | null; author: string | null; author_yomi: string | null; publisher: string | null; pub_year: number | null; volume: string | null; memo: string | null } | undefined;
  if (!row) return undefined;
  return { id: row.id, title: row.title, titleYomi: row.title_yomi, author: row.author, authorYomi: row.author_yomi, publisher: row.publisher, pubYear: row.pub_year, volume: row.volume, memo: row.memo };
}

export function listBooks(db: DatabaseSync): Array<{ id: number; title: string | null }> {
  return db.prepare("SELECT id,title FROM books ORDER BY title,id").all() as Array<{ id: number; title: string | null }>;
}

function field(form: FormData, key: string, max: number): string {
  const value = form.get(key);
  if (typeof value !== "string" || value.length > max) throw new Error("入力値が不正です: " + key);
  return value;
}

export function updateRecord(db: DatabaseSync, id: number, form: FormData): void {
  const text = field(form, "ocrText", 2_000_000);
  const reviewedRaw = field(form, "reviewed", 1);
  if (reviewedRaw !== "0" && reviewedRaw !== "1") throw new Error("レビュー状態が不正です");
  const pages = db.prepare("SELECT id,book_id,page_no,note FROM pages WHERE source_image_id=?").all(id) as
    Array<{ id: number; book_id: number | null; page_no: number | null; note: string | null }>;
  inTransaction(db, () => {
    const current = db.prepare("SELECT ocr_text,reviewed FROM source_images WHERE id=?").get(id) as { ocr_text: string | null; reviewed: number } | undefined;
    if (!current) throw new Error("対象レコードが見つかりません");
    if (hashVersion([current.ocr_text, current.reviewed]) !== field(form, "ocrVersion", 64)) throw new Error("OCR本文が別の操作で更新されています。再読み込みしてください");
    const result = current.ocr_text === text
      ? db.prepare("UPDATE source_images SET reviewed=? WHERE id=?").run(Number(reviewedRaw), id)
      : db.prepare("UPDATE source_images SET ocr_text=?,reviewed=? WHERE id=?").run(text, Number(reviewedRaw), id);
    if (Number(result.changes) !== 1) throw new Error("OCR本文を更新できませんでした");
    for (const page of pages) {
      const prefix = "page_" + page.id + "_";
      const version = hashVersion([page.book_id, page.page_no, page.note]);
      if (field(form, prefix + "version", 64) !== version) throw new Error("ページ情報が別の操作で更新されています。再読み込みしてください");
      const bookRaw = field(form, prefix + "bookId", 20);
      const pageRaw = field(form, prefix + "pageNo", 12);
      const note = field(form, prefix + "note", 4000);
      const bookId = bookRaw === "" ? null : Number(bookRaw);
      const pageNo = pageRaw === "" ? null : Number(pageRaw);
      if (bookId !== null && (!Number.isSafeInteger(bookId) || !db.prepare("SELECT 1 FROM books WHERE id=?").get(bookId))) throw new Error("書誌IDが不正です");
      if (pageNo !== null && (!Number.isSafeInteger(pageNo) || pageNo < 0 || pageNo > 1_000_000)) throw new Error("ページ番号が不正です");
      const updated = db.prepare("UPDATE pages SET book_id=?,page_no=?,note=? WHERE id=? AND source_image_id=?")
        .run(bookId, pageNo, note || null, page.id, id);
      if (Number(updated.changes) !== 1) throw new Error("ページ情報を更新できませんでした");
    }
  });
}

export function updateBook(db: DatabaseSync, id: number, form: FormData): void {
  const values = {
    title: field(form, "title", 1000),
    title_yomi: field(form, "titleYomi", 1000),
    author: field(form, "author", 1000),
    author_yomi: field(form, "authorYomi", 1000),
    publisher: field(form, "publisher", 1000),
    volume: field(form, "volume", 500),
    memo: field(form, "memo", 10000),
  };
  const yearRaw = field(form, "pubYear", 4);
  const year = yearRaw === "" ? null : Number(yearRaw);
  if (year !== null && (!Number.isSafeInteger(year) || year < 0 || year > 9999)) throw new Error("出版年が不正です");
  inTransaction(db, () => {
    const current = db.prepare("SELECT title,title_yomi,author,author_yomi,publisher,pub_year,volume,memo FROM books WHERE id=?").get(id) as Record<string, unknown> | undefined;
    if (!current) throw new Error("書誌レコードが見つかりません");
    const currentValues = [current.title,current.title_yomi,current.author,current.author_yomi,current.publisher,current.pub_year,current.volume,current.memo];
    if (hashVersion(currentValues) !== field(form, "bookVersion", 64)) throw new Error("書誌情報が別の操作で更新されています。再読み込みしてください");
    const result = db.prepare("UPDATE books SET title=?,title_yomi=?,author=?,author_yomi=?,publisher=?,pub_year=?,volume=?,memo=? WHERE id=?")
      .run(values.title || null, values.title_yomi || null, values.author || null, values.author_yomi || null, values.publisher || null, year, values.volume || null, values.memo || null, id);
    if (Number(result.changes) !== 1) throw new Error("書誌情報を更新できませんでした");
  });
}