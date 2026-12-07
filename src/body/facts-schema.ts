// Upgrade step 31: the daily record. One row a fact about his day, from any source (a body check, the gym, the Watch,
// food, body weight, something he typed). value: a number or null; detail_json: anything else the source keeps with it.
// ref: the id of the thing it came from, so saving that thing again replaces its fact and deleting it removes it
// (unique on source, kind and ref where ref is set). Self-contained: it reads no other table.
export const BODY_FACTS_SCHEMA = `
  CREATE TABLE body_facts (
    id TEXT PRIMARY KEY,
    local_day TEXT NOT NULL,
    at TEXT NOT NULL,
    source TEXT NOT NULL,
    kind TEXT NOT NULL,
    value REAL,
    unit TEXT NOT NULL DEFAULT '',
    detail_json TEXT NOT NULL DEFAULT '{}',
    ref TEXT
  );
  CREATE INDEX body_facts_day ON body_facts(local_day, kind);
  CREATE INDEX body_facts_kind ON body_facts(kind, local_day);
  CREATE UNIQUE INDEX body_facts_ref ON body_facts(source, kind, ref) WHERE ref IS NOT NULL;
`;
