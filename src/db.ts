import { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "./config.js";

const REQUIRED_COLUMNS: Record<string, string[]> = {
  source_images: ["id", "file_path", "file_name", "ocr_text", "reviewed"],
  books: ["id", "title", "title_yomi", "author", "author_yomi", "publisher", "pub_year", "volume", "memo"],
  pages: ["id", "source_image_id", "book_id", "page_no", "note"],
};

export function openOcrDatabase(config: AppConfig): DatabaseSync {
  const db = new DatabaseSync(config.database.path, { timeout: config.database.busyTimeoutMs });
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("PRAGMA busy_timeout = " + String(config.database.busyTimeoutMs));
    for (const [table, required] of Object.entries(REQUIRED_COLUMNS)) {
      const exists = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=?").get(table);
      if (!exists) throw new Error("OCR database schema is missing a required table");
      const columns = new Set((db.prepare("PRAGMA table_info(" + table + ")").all() as Array<{ name: string }>).map((c) => c.name));
      if (required.some((column) => !columns.has(column))) throw new Error("OCR database schema is incompatible");
    }
    const fts = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='images_fts'").get();
    if (!fts) throw new Error("OCR database is missing images_fts");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function inTransaction<T>(db: DatabaseSync, run: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try { db.exec("ROLLBACK"); } catch { /* Preserve original error. */ }
    throw error;
  }
}