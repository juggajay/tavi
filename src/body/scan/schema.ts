// Upgrade step 37: body scans. One row a scan: when it was taken, where it came from (tavi-app: Tavi's own iPhone app's
// upload; record3d: a Record3D recording brought in), how many frames, its state while it is measured (measuring,
// measured, refused with the plain reason why, failed), the quality, every figure the engine worked out (figures_json),
// which files are kept (files: JSON, the raw recording, the small model, a few thumbnails), his own note, the engine's
// version (a scan can be measured again after a fix), the set-up test it belongs to (set_up, a group id), and how its
// frames are read (options_json: a quarter turn, a mirror, gravity's sign, the principal point; shape.ts). The files
// themselves live in <data>/body/scans/<id>/, served only to his own apps. Self-contained: it reads no other table.
export const BODY_SCANS_SCHEMA = `
  CREATE TABLE body_scans (
    id TEXT PRIMARY KEY,
    taken_at TEXT NOT NULL,
    local_day TEXT NOT NULL,
    source TEXT NOT NULL,
    device TEXT NOT NULL DEFAULT '',
    frames INTEGER NOT NULL DEFAULT 0,
    quality TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'measuring',
    why TEXT NOT NULL DEFAULT '',
    figures_json TEXT NOT NULL DEFAULT '{}',
    files TEXT NOT NULL DEFAULT '{}',
    note TEXT NOT NULL DEFAULT '',
    engine INTEGER NOT NULL DEFAULT 0,
    set_up TEXT,
    options_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX body_scans_day ON body_scans(local_day);
`;
