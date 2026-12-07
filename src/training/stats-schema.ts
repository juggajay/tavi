// Upgrade step 36 (35 on its own branch): the gym's progress and its imports. Self-contained: it refers only to training_sessions (step 32).
//   training_progress: one row; the lifts he pinned to the Progress part's row (up to 8, in his order).
//   training_imports: one row per file brought in from Strong, Hevy or an OpenWeight file: where from, the file's name,
//     the unit its weights were in, how many sessions and sets went in and how many were already there (skipped).
//     undone_at is set when he took it back ("Undo this import").
//   training_imported: which sessions an import added (removed with the session), so an import comes out as one batch.
export const STATS_SCHEMA = `
  CREATE TABLE training_progress (id INTEGER PRIMARY KEY CHECK (id = 1), pins_json TEXT NOT NULL DEFAULT '[]');
  CREATE TABLE training_imports (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    source TEXT NOT NULL,
    file_name TEXT NOT NULL DEFAULT '',
    unit TEXT NOT NULL,
    sessions INTEGER NOT NULL,
    sets INTEGER NOT NULL,
    skipped INTEGER NOT NULL DEFAULT 0,
    undone_at TEXT
  );
  CREATE TABLE training_imported (
    session TEXT PRIMARY KEY REFERENCES training_sessions(id) ON DELETE CASCADE,
    batch TEXT NOT NULL REFERENCES training_imports(id) ON DELETE CASCADE
  );
  CREATE INDEX training_imported_batch ON training_imported(batch);
`;
