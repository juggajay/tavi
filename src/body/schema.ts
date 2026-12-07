// Upgrade step 30: body checks. One row a check of any kind; the worked-out values are JSON so a new kind needs no new
// table. raw: the file under the data folder's body folder that keeps what the phone sent, so a reading can be worked
// out again after a fix (empty for none). words: what the app said at the time.
export const BODY_SCHEMA = `
  CREATE TABLE body_checks (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    local_day TEXT NOT NULL,
    quality TEXT NOT NULL,
    values_json TEXT NOT NULL,
    words TEXT NOT NULL,
    raw TEXT
  );
  CREATE INDEX body_checks_kind ON body_checks(kind, taken_at);
`;
