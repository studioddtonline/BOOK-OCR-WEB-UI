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
    const fts = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='images_fts'").get() as { sql: string | null } | undefined;
    if (!fts || !fts.sql ||
        !/USING\s+fts5\s*\(/i.test(fts.sql) ||
        !/content\s*=\s*['"]source_images['"]/i.test(fts.sql) ||
        !/content_rowid\s*=\s*['"]id['"]/i.test(fts.sql) ||
        !/tokenize\s*=\s*['"]trigram['"]/i.test(fts.sql)) {
      throw new Error("OCR database images_fts definition is incompatible");
    }
    const expectedTriggers = [
      ["source_images_ai", /AFTER\s+INSERT\s+ON\s+source_images/i, [
        /INSERT\s+INTO\s+images_fts\s*\(\s*rowid\s*,\s*ocr_text\s*\)\s*VALUES\s*\(\s*new\.id\s*,\s*new\.ocr_text\s*\)/i,
      ]],
      ["source_images_ad", /AFTER\s+DELETE\s+ON\s+source_images/i, [
        /INSERT\s+INTO\s+images_fts\s*\(\s*images_fts\s*,\s*rowid\s*,\s*ocr_text\s*\)\s*VALUES\s*\(\s*['"]delete['"]\s*,\s*old\.id\s*,\s*old\.ocr_text\s*\)/i,
      ]],
      ["source_images_au", /AFTER\s+UPDATE\s+OF\s+ocr_text\s+ON\s+source_images/i, [
        /INSERT\s+INTO\s+images_fts\s*\(\s*images_fts\s*,\s*rowid\s*,\s*ocr_text\s*\)\s*VALUES\s*\(\s*['"]delete['"]\s*,\s*old\.id\s*,\s*old\.ocr_text\s*\)/i,
        /INSERT\s+INTO\s+images_fts\s*\(\s*rowid\s*,\s*ocr_text\s*\)\s*VALUES\s*\(\s*new\.id\s*,\s*new\.ocr_text\s*\)/i,
      ]],
    ] as const;
    for (const [name, operation, statements] of expectedTriggers) {
      const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name=?").get(name) as { sql: string } | undefined;
      if (!trigger || !operation.test(trigger.sql) || statements.some((pattern) => !pattern.test(trigger.sql))) {
        throw new Error("OCR database FTS trigger contract is incompatible");
      }
    }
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