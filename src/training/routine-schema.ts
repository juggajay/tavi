// Upgrade step 35 (track E; 34 on its own branch, after the food log's at the merge): gym routines, their days and slots, each slot's progression state and the history of its
// decisions, and what a workout started from a routine laid out. Self-contained: it only refers to training_sessions
// (step 32, already merged) for the cascade when a workout is deleted.
//   training_routines: schedule 'rotation' (the next day in order each time he trains; next_day is its position) or
//     'weekdays' (each day's weekdays_json, 0 Sunday to 6 Saturday). per_week: sessions a week for a rotation's summary.
//     today_json: what he chose for one day, {day, skip?, pick?}, forgotten the next day. One routine is active.
//   training_days: in order of position. training_slots: one exercise each, in order of position; reps (or the bottom
//     of a range) and reps_max (the top); start_kg empty is "find it"; step_kg, rest_seconds empty fall back to his
//     settings; superset: a letter shared by the slots done in turn; rule and tier; one_rm for 5/3/1; state_json the
//     rule's state (src/training/progress.ts).
//   training_slot_log: every change of a slot's target, with its sentence: after a workout, his override, a reset.
//   training_session_plan: per workout started from a routine, each slot's exercise (another one when swapped for
//     today), what was laid out (info_json), and the state before the rule ran at Finish (so opening it again undoes it).
export const ROUTINE_SCHEMA = `
  CREATE TABLE training_routines (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    schedule TEXT NOT NULL DEFAULT 'rotation',
    per_week INTEGER,
    next_day INTEGER NOT NULL DEFAULT 0,
    today_json TEXT NOT NULL DEFAULT '{}',
    template TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX training_routines_one_active ON training_routines(active) WHERE active = 1;
  CREATE TABLE training_days (
    id TEXT PRIMARY KEY,
    routine TEXT NOT NULL REFERENCES training_routines(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    weekdays_json TEXT NOT NULL DEFAULT '[]'
  );
  CREATE INDEX training_days_routine ON training_days(routine, position);
  CREATE TABLE training_slots (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL REFERENCES training_days(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    exercise TEXT NOT NULL,
    sets INTEGER NOT NULL,
    reps INTEGER NOT NULL,
    reps_max INTEGER,
    amrap INTEGER NOT NULL DEFAULT 0,
    rule TEXT NOT NULL,
    tier INTEGER,
    start_kg REAL,
    one_rm REAL,
    step_kg REAL,
    rest_seconds INTEGER,
    warmups INTEGER NOT NULL DEFAULT 0,
    superset TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    state_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX training_slots_day ON training_slots(day, position);
  CREATE TABLE training_slot_log (
    id TEXT PRIMARY KEY,
    slot TEXT NOT NULL REFERENCES training_slots(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    local_day TEXT NOT NULL,
    session TEXT,
    kind TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    words TEXT NOT NULL
  );
  CREATE INDEX training_slot_log_slot ON training_slot_log(slot, at);
  CREATE TABLE training_session_plan (
    session TEXT NOT NULL REFERENCES training_sessions(id) ON DELETE CASCADE,
    slot TEXT NOT NULL,
    exercise TEXT NOT NULL,
    position INTEGER NOT NULL,
    info_json TEXT NOT NULL,
    applied INTEGER NOT NULL DEFAULT 0,
    before_json TEXT,
    PRIMARY KEY (session, slot)
  );
`;
