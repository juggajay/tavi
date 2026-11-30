export const HOME_SCHEMA = `
  CREATE TABLE home_food (key TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE home_reviews (
    id TEXT PRIMARY KEY, bot TEXT NOT NULL, generation INTEGER NOT NULL,
    boundary INTEGER NOT NULL, revision INTEGER NOT NULL, created INTEGER NOT NULL, cart TEXT NOT NULL, origin TEXT,
    say TEXT NOT NULL, approval TEXT, tapped INTEGER NOT NULL DEFAULT 0,
    used INTEGER NOT NULL DEFAULT 0, placed INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE home_orders (
    review TEXT PRIMARY KEY REFERENCES home_reviews(id), number TEXT NOT NULL,
    total REAL NOT NULL, expected TEXT NOT NULL, recorded TEXT NOT NULL
  );
`;
