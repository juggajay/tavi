// Upgrade step: the skin spots he keeps an eye on. Each photo session of a spot is a body_checks row of kind skin whose
// values name the spot; its photo and thumbnail are files beside the other check recordings. area: from a short fixed
// list (src/body/skin.ts); side: left, right, middle or empty. archived_at: put away, kept with its photos.
export const SKIN_SCHEMA = `
  CREATE TABLE body_spots (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    area TEXT NOT NULL,
    side TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    archived_at TEXT
  );
`;
