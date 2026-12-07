// Upgrade step: the food log. Self-contained: it reads no other table (the daily record's facts are written by code).
// eating_foods: HIS foods, with figures per 100 g (basis g) or per 100 mL (basis ml): products he scanned, panels read
//   from a label, his own foods, and saved meals (basis meal: no figures of their own, items_json lists the parts).
//   source: label | openfoodfacts | own | meal; source_id: the barcode or the list it came from; house_key: the name
//   key of the house food record's item it is (the record's own shapes have no barcode, so the link is kept here).
// eating_log: one row a thing eaten, with the figures as eaten. food_ref: "ref:<public food key>" for the Australian
//   reference data, a food_ id for his own, or empty for a pure estimate. confidence: exact | close | rough. how: said
//   | scanned | snapped | typed | repeated. estimated_by: "bot" when the figures are a bot's own estimate (always rough).
//   counter: water | coffee | alcohol | '' (worked out in code when saved, for the day's quick counters).
// eating_targets: his own targets, if he sets any (none by default). eating_product_cache: Open Food Facts answers,
//   one barcode at a time, kept in the data folder and never committed.
export const EATING_SCHEMA = `
  CREATE TABLE eating_foods (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    name TEXT NOT NULL,
    brand TEXT NOT NULL DEFAULT '',
    basis TEXT NOT NULL DEFAULT 'g',
    kj REAL, protein_g REAL, fat_g REAL, sat_fat_g REAL, carb_g REAL, sugars_g REAL, fibre_g REAL, sodium_mg REAL, alcohol_g REAL,
    serve_g REAL,
    serve_name TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL,
    source_id TEXT,
    barcode TEXT,
    house_key TEXT,
    items_json TEXT NOT NULL DEFAULT '[]',
    checked_json TEXT NOT NULL DEFAULT '{}',
    uses INTEGER NOT NULL DEFAULT 0,
    last_used TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX eating_foods_barcode ON eating_foods(barcode) WHERE barcode IS NOT NULL;
  CREATE INDEX eating_foods_name ON eating_foods(kind, name);
  CREATE TABLE eating_log (
    id TEXT PRIMARY KEY,
    at TEXT NOT NULL,
    local_day TEXT NOT NULL,
    meal TEXT NOT NULL,
    words TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    food_ref TEXT,
    amount REAL,
    unit TEXT NOT NULL DEFAULT 'g',
    portion TEXT NOT NULL DEFAULT '',
    kj REAL NOT NULL,
    protein_g REAL, fat_g REAL, sat_fat_g REAL, carb_g REAL, sugars_g REAL, fibre_g REAL, sodium_mg REAL, alcohol_g REAL,
    confidence TEXT NOT NULL,
    how TEXT NOT NULL,
    estimated_by TEXT NOT NULL DEFAULT '',
    counter TEXT NOT NULL DEFAULT '',
    photo TEXT,
    note TEXT NOT NULL DEFAULT '',
    batch TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX eating_log_day ON eating_log(local_day, at);
  CREATE INDEX eating_log_food ON eating_log(food_ref, at);
  CREATE TABLE eating_targets (
    key TEXT PRIMARY KEY,
    value REAL NOT NULL,
    low REAL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE eating_product_cache (
    barcode TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    fetched_at TEXT NOT NULL,
    body_json TEXT NOT NULL DEFAULT '{}'
  );
`;
