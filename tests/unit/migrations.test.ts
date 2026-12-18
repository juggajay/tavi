// Database migrations after Stage 12 (shop drawings, live) and Stage 13 (pins) were joined. The live database was at
// version 15: Stage 11's computers (14) and Stage 12's shop drawings (15) are applied on it, so those keep their numbers
// and their words exactly; pins are the 16th. Since Stage 13 went live (14 November 2026) it is at 16, so those 16 keep
// their words too; Stage 14's makers' guides are the 17th and its Shortcut keys the 18th. A database where the live one is upgrades to 16, gets the pins table, and
// what was "kept handy" becomes pins (the newest five) that the pins code can read; a fresh database gets everything;
// the two end with the same tables. The "live" database here is made from the migrations in a throwaway folder: no
// real data is read or written.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { db, MIGRATIONS } from "../../src/store/db.js";

const LIVE = 15; // the live database's user_version from Stage 12 going live (13 November 2026) to Stage 13 (14 November)
const LIVE_NOW = 16; // since Stage 13 went live (14 November 2026)
type Db = Pick<DatabaseSync, "prepare">;
const version = (d: Db) => Number((d.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
const schema = (d: Db) => d.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as { type: string; name: string; sql: string | null }[];

/* ---------- the child: a copy of the made-up live database, opened (and so upgraded) by the app's own db.ts ---------- */
if (process.env.LH_MIGRATION_CHILD) {
  const { listPins } = await import("../../src/store/pins.js");
  const pins = listPins();
  console.log(
    "RESULT " +
      JSON.stringify({
        version: version(db),
        schema: schema(db),
        rows: db.prepare("SELECT id, item_ids, idx, view_json, pinned_at, until FROM pins ORDER BY pinned_at").all(),
        pinned: (db.prepare("SELECT id FROM items WHERE pinned_at IS NOT NULL ORDER BY id").all() as { id: string }[]).map((r) => r.id),
        pins: pins.map((p) => ({ id: p.id, label: p.label, item_ids: p.item_ids, sheet: p.sheet ?? null })),
        shop: db.prepare("SELECT number, rev FROM shop_drawings").all(),
        computers: db.prepare("SELECT name FROM computers").all(),
        refs: db.prepare("SELECT name, kind FROM ref_books").all(),
      }),
  );
  process.exit(0);
}

/* ---------- the numbers ---------- */
assert.ok(MIGRATIONS.length > LIVE_NOW, "Stage 14 adds to the end");
assert.ok(MIGRATIONS[16].includes("CREATE TABLE guide_updates") && MIGRATIONS[16].includes("ADD COLUMN kind"), "makers' guides are the 17th (version 17)");
assert.ok(MIGRATIONS[17].includes("CREATE TABLE shortcut_keys"), "Shortcut keys are the 18th (version 18)");
assert.ok(MIGRATIONS[18].includes("CREATE TABLE bots"), "The bot team is the 19th (version 19)");
assert.ok(MIGRATIONS[19].includes("CREATE TABLE bot_rows"), "The bots' conversations are the 20th (version 20)");
assert.equal(MIGRATIONS.length, 40);
assert.match(MIGRATIONS[38], /CREATE TABLE pc_access\b/); // the record of access to his PC
assert.match(MIGRATIONS[38], /CREATE TABLE pc_access_log/);
assert.match(MIGRATIONS[39], /CREATE TABLE built\b/); // things a bot built, put in Tavi (18 December 2026)
assert.match(MIGRATIONS[39], /CREATE TABLE built_state/);
assert.match(MIGRATIONS[37], /CREATE TABLE app_links/); // the linked iPhone app
assert.match(MIGRATIONS[36], /CREATE TABLE body_scans/); // body scans
assert.match(MIGRATIONS[33], /CREATE TABLE eating_log/); // the food log
assert.match(MIGRATIONS[34], /CREATE TABLE training_routines/); // gym routines and progression
assert.match(MIGRATIONS[35], /CREATE TABLE training_imports/); // gym progress pins and imports
assert.match(MIGRATIONS[29], /CREATE TABLE body_checks/);
assert.match(MIGRATIONS[30], /CREATE TABLE body_facts/); // the daily record
assert.match(MIGRATIONS[31], /CREATE TABLE training_sessions/); // the gym
assert.match(MIGRATIONS[32], /CREATE TABLE body_spots/); // the skin spot diary
assert.match(MIGRATIONS[27], /CREATE TABLE turn_requests/);
assert.match(MIGRATIONS[27], /ALTER TABLE approvals ADD COLUMN outcome_json/);
assert.match(MIGRATIONS[28], /ALTER TABLE drawing_files ADD COLUMN content_hash/);
assert.match(MIGRATIONS[28], /ALTER TABLE sheets ADD COLUMN metadata_conflict/);

// Stop between the appended upgrades, reopen, and resume using the app's transaction boundaries.
const interruptedPath = path.join(TEST_DIR, "between-upgrades.db");
let interrupted = new DatabaseSync(interruptedPath);
for (let v = 0; v < 28; v++) {
  interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[v]);
  interrupted.exec(`PRAGMA user_version = ${v + 1}`); interrupted.exec("COMMIT");
}
assert.equal(version(interrupted), 28);
assert.ok(interrupted.prepare("SELECT name FROM sqlite_master WHERE name='turn_requests'").get());
assert.ok(interrupted.prepare("PRAGMA table_info(approvals)").all().some(c => c.name === "outcome_json"));
interrupted.prepare("INSERT INTO drawing_files(hash,path,name,project,status,added_at) VALUES('example-hash','example.pdf','Example.pdf','Example','ready','2026-12-04')").run();
interrupted.prepare("INSERT INTO sheets(id,file_hash,page,project,status,data_dir,created_at) VALUES('example-sheet','example-hash',1,'Example','current','example','2026-12-04')").run();
interrupted.close();
interrupted = new DatabaseSync(interruptedPath);
// A stop part way through step 29 rolls back its schema along with its version marker.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[28]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 28);
assert.ok(!interrupted.prepare("PRAGMA table_info(drawing_files)").all().some(c => c.name === "content_hash"));
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[28]); interrupted.exec("PRAGMA user_version = 29"); interrupted.exec("COMMIT");
assert.equal(version(interrupted), 29);
assert.equal(interrupted.prepare("SELECT content_hash FROM drawing_files WHERE hash='example-hash'").get()?.content_hash, "example-hash");
assert.equal(interrupted.prepare("SELECT metadata_conflict FROM sheets WHERE id='example-sheet'").get()?.metadata_conflict, 0);
// Step 30 (body checks) the same way: a stop part way leaves no table and the version at 29; run again, it is there.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[29]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 29);
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name='body_checks'").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[29]); interrupted.exec("PRAGMA user_version = 30"); interrupted.exec("COMMIT");
assert.equal(version(interrupted), 30);
assert.ok(interrupted.prepare("PRAGMA table_info(body_checks)").all().some(c => c.name === "local_day"));
// The Health steps after it (the daily record, the gym) each stand alone: run on, they give the app's own tables.
for (let v = 30; v < 32; v++) { interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[v]); interrupted.exec(`PRAGMA user_version = ${v + 1}`); interrupted.exec("COMMIT"); }
assert.equal(version(interrupted), 32);
// Step 33 (skin spots) the same way as step 30: a stop part way leaves no table and the version at 32; run again, it is there.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[32]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 32);
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name='body_spots'").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[32]); interrupted.exec("PRAGMA user_version = 33"); interrupted.exec("COMMIT");
assert.equal(version(interrupted), 33);
assert.ok(interrupted.prepare("PRAGMA table_info(body_spots)").all().some(c => c.name === "archived_at"));
// Step 34 (the food log) stands alone too.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[33]); interrupted.exec("PRAGMA user_version = 34"); interrupted.exec("COMMIT");
// Step 35 (routines) the same way: a stop part way leaves no table; run again, it is there.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[34]); interrupted.exec("ROLLBACK");
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name='training_routines'").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[34]); interrupted.exec("PRAGMA user_version = 35"); interrupted.exec("COMMIT");
// Step 36 (progress pins and imports) the same way.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[35]); interrupted.exec("ROLLBACK");
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name='training_imports'").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[35]); interrupted.exec("PRAGMA user_version = 36"); interrupted.exec("COMMIT");
assert.equal(version(interrupted), 36);
// Step 37 (body scans) stands alone too.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[36]); interrupted.exec("PRAGMA user_version = 37"); interrupted.exec("COMMIT");
// Step 38 (the linked iPhone app) the same way: a stop part way leaves no table and the version at 37; run again, it is there.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[37]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 37);
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name='app_links'").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[37]); interrupted.exec("PRAGMA user_version = 38"); interrupted.exec("COMMIT");
assert.ok(interrupted.prepare("PRAGMA table_info(app_links)").all().some(c => c.name === "removed_at"));
// Step 39 (the record of access to his PC) the same way: a stop part way leaves neither table and the version at 38.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[38]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 38);
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name IN ('pc_access','pc_access_log')").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[38]); interrupted.exec("PRAGMA user_version = 39"); interrupted.exec("COMMIT");
assert.ok(interrupted.prepare("PRAGMA table_info(pc_access)").all().some(c => c.name === "closed_why"));
assert.ok(interrupted.prepare("PRAGMA table_info(pc_access_log)").all().some(c => c.name === "words"));
// Step 40 (things a bot built) the same way: a stop part way leaves neither table and the version at 39.
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[39]); interrupted.exec("ROLLBACK");
assert.equal(version(interrupted), 39);
assert.ok(!interrupted.prepare("SELECT name FROM sqlite_master WHERE name IN ('built','built_state')").get());
interrupted.exec("BEGIN"); interrupted.exec(MIGRATIONS[39]); interrupted.exec("PRAGMA user_version = 40"); interrupted.exec("COMMIT");
assert.ok(interrupted.prepare("PRAGMA table_info(built)").all().some(c => c.name === "rev"));
assert.ok(interrupted.prepare("PRAGMA table_info(built_state)").all().some(c => c.name === "json"));
assert.deepEqual(schema(interrupted), schema(db));
interrupted.close();
assert.ok(MIGRATIONS[25].includes("CREATE TABLE workshop_stock") && MIGRATIONS[25].includes("CREATE TABLE workshop_layouts"), "Stock and cutting receipts are the 26th migration");
assert.ok(MIGRATIONS[26].includes("CREATE TABLE engine_sessions"), "Which engine session belongs to which conversation is the 27th migration");
assert.ok(MIGRATIONS[24].includes("CREATE TABLE file_reads") && MIGRATIONS[24].includes("CREATE TABLE file_read_pages"), "File page reading is the 25th migration");
assert.ok(MIGRATIONS[23].includes("CREATE TABLE watches") && MIGRATIONS[23].includes("CREATE TABLE watch_notices"), "Watches are the 24th migration");
assert.ok(MIGRATIONS[22].includes("CREATE TABLE bot_lessons") && MIGRATIONS[22].includes("ADD COLUMN bot_id"), "Lessons and recorded bot ownership are the 23rd migration");
assert.ok(MIGRATIONS[21].includes("CREATE TABLE home_food") && MIGRATIONS[21].includes("CREATE TABLE home_reviews") && MIGRATIONS[21].includes("CREATE TABLE home_orders"), "Food, reviews and confirmed orders are the 22nd migration");
assert.ok(MIGRATIONS[13].includes("CREATE TABLE computers"), "Stage 11's computers stay the 14th (version 14)");
assert.ok(MIGRATIONS[14].includes("CREATE TABLE shop_drawings") && MIGRATIONS[14].includes("CREATE TABLE shop_drawing_revs"), "Stage 12's shop drawings stay the 15th (version 15)");
assert.ok(MIGRATIONS[15].includes("CREATE TABLE pins"), "pins are the 16th (version 16)");
// The 15 the live database has run, word for word as they were on live-next (1160ad4 / 720df62). Never edit these.
const applied = createHash("sha256").update(MIGRATIONS.slice(0, LIVE).join("\u0000")).digest("hex");
assert.equal(applied, "fcd9ab350c8bf6ae8a394e9730925cddd3345c2a089f3d84c122afdf23583c2d", "the reviewed earlier migration text stays pinned");
// The 16 on it since Stage 13 went live, word for word as at e596daa.
const appliedNow = createHash("sha256").update(MIGRATIONS.slice(0, LIVE_NOW).join("\u0000")).digest("hex");
assert.equal(appliedNow, "ae2ad99813cdeec2997515d5d4e6b1f83a674e1129edf57047e77fe87a7cd8fe", "the reviewed first 16 migration texts stay pinned");

/* ---------- a fresh database gets everything ---------- */
assert.equal(version(db), MIGRATIONS.length, "a fresh database has every migration");
const fresh = JSON.parse(JSON.stringify(schema(db))) as ReturnType<typeof schema>; // plain objects, as the child's come
for (const t of ["items", "computers", "shop_drawings", "shop_drawing_revs", "pins", "guide_updates", "shortcut_keys"]) assert.ok(fresh.some((r) => r.type === "table" && r.name === t), `fresh: ${t}`);

/* ---------- a database where the live one is (version 15) ---------- */
const liveDir = path.join(TEST_DIR, "live-like");
mkdirSync(liveDir, { recursive: true });
const live = new DatabaseSync(path.join(liveDir, "harness.db"));
for (let v = 0; v < LIVE; v++) {
  live.exec(MIGRATIONS[v]);
  live.exec(`PRAGMA user_version = ${v + 1}`);
}
assert.equal(version(live), LIVE);
assert.ok(!schema(live).some((r) => r.name === "pins"), "no pins table at version 15");
const item = live.prepare("INSERT INTO items (id, kind, title, source, payload_json, origin, created_at, shown_at, pinned_at) VALUES (?, ?, ?, '', ?, 'answer', ?, ?, ?)");
const note = JSON.stringify({ rows: [{ label: "a", value: "b" }] });
for (let i = 1; i <= 6; i++) item.run(`itm_000000000000000${i}`, "note", `Kept ${i}`, note, `2026-11-0${i}T08:00:00.000Z`, `2026-11-0${i}T08:00:00.000Z`, `2026-11-0${i}T08:00:00.000Z`);
item.run("itm_0000000000000009", "note", "Never kept", note, "2026-11-09T08:00:00.000Z", "2026-11-09T08:00:00.000Z", null);
// a set of shop drawings kept handy on the live build (Stage 12's "keep handy" button): the newest
const sd = { drawing_id: "sd_0123abcd", number: "COO-SD-001", rev: "P1", status: "PRELIMINARY", project: "Lumi", client: "Venn", model_item: null, sheets: [{ title: "General arrangement", aspect: 1.414 }, { title: "Parts", aspect: 1.414 }, { title: "Joints", aspect: 1.414 }], revisions: [], pdf: "/api/shopdrawings/sd_0123abcd/P1/file.pdf", dxf: "/api/shopdrawings/sd_0123abcd/P1/file.dxf" };
item.run("itm_000000000000000a", "shopdrawing", "Dining table", JSON.stringify(sd), "2026-11-10T08:00:00.000Z", "2026-11-10T08:00:00.000Z", "2026-11-10T08:00:00.000Z");
live.prepare("INSERT INTO shop_drawings (id, number, job, project, client, title, status, rev, model_item, created_at, updated_at) VALUES ('sd_0123abcd', 'COO-SD-001', 'COO', 'Lumi', 'Venn', 'Dining table', 'PRELIMINARY', 'P1', NULL, ?, ?)").run("2026-11-10T08:00:00.000Z", "2026-11-10T08:00:00.000Z");
live.prepare("INSERT INTO computers (name, secret_hash, paired_at) VALUES ('office', 'x', ?)").run("2026-11-10T08:00:00.000Z");
live.prepare("INSERT INTO ref_books (id, path, name, shelf, pages, state) VALUES ('ref_000000000001', 'x.pdf', 'Made-up book.pdf', 'Standards', 3, 'ready')").run();
// what to count on the real live database before switching over (read only): what will become pins
const keptHandy = (live.prepare("SELECT COUNT(*) AS n FROM items WHERE pinned_at IS NOT NULL").get() as { n: number }).n;
assert.equal(keptHandy, 7, "the read-only count of what's kept handy");
live.close();

// The app opens it: isolate.ts copies it (VACUUM INTO, read only on the source) and db.ts migrates the copy on opening.
const run = spawnSync(process.execPath, ["--import", "tsx", "--no-warnings", fileURLToPath(import.meta.url)], {
  env: { ...process.env, LH_MIGRATION_CHILD: "1", LH_TEST_SOURCE: liveDir, LH_QUIET: "1" },
  encoding: "utf8",
  timeout: 60_000,
});
const line = (run.stdout ?? "").split("\n").find((l) => l.startsWith("RESULT "));
assert.ok(line, `the upgraded copy opened: ${run.stdout}${run.stderr}`);
const up = JSON.parse(line.slice(7)) as {
  version: number;
  schema: ReturnType<typeof schema>;
  rows: { id: string; item_ids: string; idx: number; view_json: string | null; pinned_at: string; until: string | null }[];
  pinned: string[];
  pins: { id: string; label: string; item_ids: string[]; sheet: number | null }[];
  shop: { number: string; rev: string }[];
  computers: { name: string }[];
  refs: { name: string; kind: string }[];
};
assert.equal(up.version, MIGRATIONS.length, "upgraded from 15 to the newest");
assert.deepEqual(up.refs, [{ name: "Made-up book.pdf", kind: "book" }], "a book already on the shelf stays a book (not a guide)");
assert.ok(up.schema.some((r) => r.type === "table" && r.name === "pins"), "and it has the pins table");
assert.deepEqual(up.schema, fresh, "the upgraded database has exactly the tables and indexes a fresh one has");
assert.deepEqual(up.shop, [{ number: "COO-SD-001", rev: "P1" }], "Stage 12's shop drawings are kept");
assert.deepEqual(up.computers, [{ name: "office" }], "Stage 11's computers are kept");
// kept handy → pins: the newest five, oldest first; the rest let go
const newest = ["itm_000000000000000a", "itm_0000000000000006", "itm_0000000000000005", "itm_0000000000000004", "itm_0000000000000003"];
assert.deepEqual(up.rows.map((r) => JSON.parse(r.item_ids)[0]).sort(), [...newest].sort(), "the newest five kept-handy items became pins");
assert.ok(up.rows.every((r) => r.id === `pin_${JSON.parse(r.item_ids)[0].slice(4)}` && r.idx === 0 && r.view_json === null && r.until === null));
assert.deepEqual(up.pinned, [...newest].sort(), "only those five stay marked pinned; the older ones are let go");
assert.deepEqual(
  up.pins.map((p) => p.label),
  ["Kept 3", "Kept 4", "Kept 5", "Kept 6", "Dining table"],
  "the pins code reads them, oldest first",
);
assert.equal(up.pins.find((p) => p.label === "Dining table")?.sheet, 1, "a kept-handy set of shop drawings opens on its first sheet");

console.log("migrations: live ones unchanged, pins the 16th, guides the 17th; version 15 upgrades with pins (kept handy → pins); books stay books; fresh gets all; same tables");
