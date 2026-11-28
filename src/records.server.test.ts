import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { getBook, getRecord, hashVersion, updateBook, updateRecord } from "./records.server.js";

function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE source_images(id INTEGER PRIMARY KEY,file_path TEXT,file_name TEXT,ocr_text TEXT,reviewed INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE books(id INTEGER PRIMARY KEY,title TEXT,title_yomi TEXT,author TEXT,author_yomi TEXT,publisher TEXT,pub_year INTEGER,volume TEXT,memo TEXT);
    CREATE TABLE pages(id INTEGER PRIMARY KEY,source_image_id INTEGER NOT NULL,book_id INTEGER,page_no INTEGER,note TEXT);
    CREATE VIRTUAL TABLE images_fts USING fts5(ocr_text, tokenize='trigram');
    CREATE TRIGGER source_images_au AFTER UPDATE OF ocr_text ON source_images BEGIN
      INSERT INTO images_fts(rowid,ocr_text) VALUES(new.id,new.ocr_text);
    END;
    INSERT INTO source_images VALUES(1,'Book A','001.webp','old OCR',0);
    INSERT INTO books VALUES(1,'Title',NULL,'Author',NULL,'Publisher',2020,NULL,NULL);
    INSERT INTO pages VALUES(1,1,1,1,NULL);
  `);
  return db;
}

test("record edit updates OCR and page metadata transactionally", () => {
  const db = fixture();
  try {
    const record = getRecord(db, 1)!;
    const form = new FormData();
    form.set("ocrText", "corrected OCR");
    form.set("reviewed", "1");
    form.set("ocrVersion", hashVersion([record.ocrText, record.reviewed]));
    form.set("page_1_version", hashVersion([1, 1, null]));
    form.set("page_1_bookId", "1");
    form.set("page_1_pageNo", "2");
    form.set("page_1_note", "checked");
    updateRecord(db, 1, form);
    assert.equal(getRecord(db, 1)?.ocrText, "corrected OCR");
    assert.equal(getRecord(db, 1)?.reviewed, 1);
    assert.equal(getRecord(db, 1)?.pages[0]?.pageNo, 2);
    assert.equal(getRecord(db, 1)?.pages[0]?.note, "checked");
    const history = db.prepare("SELECT source_image_id,old_text,new_text,old_bytes,new_bytes FROM mcp_ocr_edit_history").get() as
      { source_image_id: number; old_text: string; new_text: string; old_bytes: number; new_bytes: number };
    assert.deepEqual({ ...history }, {
      source_image_id: 1, old_text: "old OCR", new_text: "corrected OCR",
      old_bytes: Buffer.byteLength("old OCR"), new_bytes: Buffer.byteLength("corrected OCR"),
    });
  } finally { db.close(); }
});

test("record edit rejects stale form versions without overwriting", () => {
  const db = fixture();
  try {
    db.prepare("UPDATE source_images SET ocr_text='newer text' WHERE id=1").run();
    const form = new FormData();
    form.set("ocrText", "stale text");
    form.set("reviewed", "0");
    form.set("ocrVersion", hashVersion(["old OCR", 0]));
    assert.throws(() => updateRecord(db, 1, form), /別の操作で更新/);
    assert.equal((db.prepare("SELECT ocr_text FROM source_images WHERE id=1").get() as { ocr_text: string }).ocr_text, "newer text");
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mcp_ocr_edit_history'").get(), undefined);
  } finally { db.close(); }
});

test("page conflicts roll back OCR text and shared edit history", () => {
  const db = fixture();
  try {
    const record = getRecord(db, 1)!;
    const form = new FormData();
    form.set("ocrText", "corrected OCR");
    form.set("reviewed", "1");
    form.set("ocrVersion", hashVersion([record.ocrText, record.reviewed]));
    form.set("page_1_version", hashVersion([1, 1, null]));
    form.set("page_1_bookId", "1");
    form.set("page_1_pageNo", "2");
    form.set("page_1_note", "checked");
    db.prepare("UPDATE pages SET note='concurrent change' WHERE id=1").run();
    assert.throws(() => updateRecord(db, 1, form), /別の操作で更新/);
    assert.equal(getRecord(db, 1)?.ocrText, "old OCR");
    assert.equal(getRecord(db, 1)?.pages[0]?.note, "concurrent change");
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='mcp_ocr_edit_history'").get(), undefined);
  } finally { db.close(); }
});

test("OCR text size limits are enforced before any write", () => {
  const db = fixture();
  try {
    const record = getRecord(db, 1)!;
    const form = new FormData();
    form.set("ocrText", "x".repeat(20_001));
    form.set("reviewed", "0");
    form.set("ocrVersion", hashVersion([record.ocrText, record.reviewed]));
    assert.throws(() => updateRecord(db, 1, form), /入力値が不正/);
    assert.equal(getRecord(db, 1)?.ocrText, "old OCR");
  } finally { db.close(); }
});

test("book edit validates and updates existing bibliographic metadata", () => {
  const db = fixture();
  try {
    const book = getBook(db, 1)!;
    const form = new FormData();
    form.set("bookVersion", hashVersion([book.title,book.titleYomi,book.author,book.authorYomi,book.publisher,book.pubYear,book.volume,book.memo]));
    form.set("title", "New Title");
    form.set("titleYomi", "New Title Yomi");
    form.set("author", "Author");
    form.set("authorYomi", "");
    form.set("publisher", "Publisher");
    form.set("pubYear", "2025");
    form.set("volume", "2");
    form.set("memo", "memo");
    updateBook(db, 1, form);
    assert.equal(getBook(db, 1)?.title, "New Title");
    assert.equal(getBook(db, 1)?.pubYear, 2025);
  } finally { db.close(); }
});