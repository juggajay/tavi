// Upgrade step 32: the gym. Field names follow the OpenWeight workout log where there is one (see docs/v3/NOTES.md,
// "The gym's tables and OpenWeight"), so an export is a straight mapping. Self-contained: it reads no other table.
//   training_exercises: the library (source 'library', loaded from src/training/library.json at first use and refreshed
//     when that file's version changes) and his own (source 'own'). edited_json lists the fields he changed (aliases,
//     hidden), which a refresh never overwrites. per_side: the weight is each hand's (dumbbells).
//   training_sessions: one workout. state 'open' while it runs (one at a time) or 'done'. routine_ref: the routine it
//     came from (later). ended_at is empty while open, and for a past session added without times.
//   training_sets: one set, in the order of position. done_at is empty for a set laid out but not yet ticked; kg is
//     empty for bodyweight; effort is RPE 1 to 10.
//   training_settings / training_library: one row each.
export const TRAINING_SCHEMA = `
  CREATE TABLE training_exercises (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    kind TEXT NOT NULL,
    mechanic TEXT,
    force TEXT,
    level TEXT,
    equipment TEXT,
    primary_json TEXT NOT NULL DEFAULT '[]',
    secondary_json TEXT NOT NULL DEFAULT '[]',
    instructions_json TEXT NOT NULL DEFAULT '[]',
    pictures_json TEXT NOT NULL DEFAULT '[]',
    source TEXT NOT NULL,
    credit TEXT NOT NULL DEFAULT '',
    hidden INTEGER NOT NULL DEFAULT 0,
    bodyweight INTEGER NOT NULL DEFAULT 0,
    per_side INTEGER NOT NULL DEFAULT 0,
    edited_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE TABLE training_sessions (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    local_day TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    routine_ref TEXT,
    state TEXT NOT NULL
  );
  CREATE INDEX training_sessions_day ON training_sessions(local_day, started_at);
  CREATE UNIQUE INDEX training_sessions_one_open ON training_sessions(state) WHERE state = 'open';
  CREATE TABLE training_sets (
    id TEXT PRIMARY KEY,
    session TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
    exercise TEXT NOT NULL,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'work',
    kg REAL,
    reps INTEGER,
    effort REAL,
    seconds INTEGER,
    metres REAL,
    done_at TEXT,
    note TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX training_sets_session ON training_sets(session, position);
  CREATE INDEX training_sets_exercise ON training_sets(exercise, done_at);
  CREATE TABLE training_settings (id INTEGER PRIMARY KEY CHECK (id = 1), settings_json TEXT NOT NULL);
  CREATE TABLE training_library (id INTEGER PRIMARY KEY CHECK (id = 1), version TEXT NOT NULL);
`;
