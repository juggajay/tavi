export const READ_SCHEMA = `
CREATE TABLE file_reads (
  id TEXT PRIMARY KEY,
  stamp TEXT NOT NULL,
  state TEXT NOT NULL,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  scans INTEGER NOT NULL DEFAULT 0,
  scanned INTEGER NOT NULL DEFAULT 0,
  reason TEXT
);
CREATE TABLE file_read_pages (
  file TEXT NOT NULL REFERENCES file_reads(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY(file, page)
);
CREATE VIRTUAL TABLE file_read_fts USING fts5(file UNINDEXED, page UNINDEXED, text);
`;
