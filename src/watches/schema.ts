export const WATCHES_SCHEMA = `
  CREATE TABLE watches (
    id TEXT PRIMARY KEY,
    bot TEXT NOT NULL,
    record_json TEXT NOT NULL
  );
  CREATE INDEX watches_bot ON watches(bot);
  CREATE TABLE watch_notices (
    id TEXT PRIMARY KEY,
    watch TEXT NOT NULL REFERENCES watches(id),
    text TEXT NOT NULL,
    values_json TEXT,
    judgement_started INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0
  );
`;
