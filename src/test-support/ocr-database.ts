import { DatabaseSync } from "node:sqlite";

/**
 * Create the minimal, empty OCR database accepted by openOcrDatabase().
 * This is test support only; it does not migrate or seed application data.
 */
export function createOcrDatabase(path: string, options: { omitUpdateTrigger?: boolean } = {}): void {
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      CREATE TABLE source_images (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_path TEXT,
        file_name TEXT,
        ocr_text TEXT,
        reviewed INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE books (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT,title_yomi TEXT,author TEXT,author_yomi TEXT,
        publisher TEXT,pub_year INTEGER,volume TEXT,memo TEXT
      );
      CREATE TABLE pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_image_id INTEGER NOT NULL,
        book_id INTEGER,page_no INTEGER,note TEXT
      );
      CREATE VIRTUAL TABLE images_fts USING fts5(
        ocr_text, content='source_images', content_rowid='id', tokenize='trigram'
      );
      CREATE TRIGGER source_images_ai AFTER INSERT ON source_images BEGIN
        INSERT INTO images_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
      END;
      CREATE TRIGGER source_images_ad AFTER DELETE ON source_images BEGIN
        INSERT INTO images_fts(images_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
      END;
    `);
    if (!options.omitUpdateTrigger) {
      db.exec(`
        CREATE TRIGGER source_images_au AFTER UPDATE OF ocr_text ON source_images BEGIN
          INSERT INTO images_fts(images_fts, rowid, ocr_text) VALUES ('delete', old.id, old.ocr_text);
          INSERT INTO images_fts(rowid, ocr_text) VALUES (new.id, new.ocr_text);
        END;
      `);
    }
  } finally {
    db.close();
  }
}
