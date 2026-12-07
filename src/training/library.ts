// The exercise library: loaded from library.json (built by scripts/training/make-library.mjs) into training_exercises at
// first use, and refreshed when the file's version changes, never touching his own exercises or what he changed on a
// library one (its spoken names, hidden). Finding an exercise from his spoken words is worked out here: an exact name or
// spoken name first, then word overlap and prefix scoring with a little room for a misspelling; when it is not clear,
// the best and up to 4 others come back so the bot can ask.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { db } from "../store/db.js";
import { EXERCISE_PATCH, OWN_EXERCISE, type Exercise, type ExerciseLine } from "./shape.js";

type LibraryEntry = Omit<Exercise, "source" | "credit" | "hidden"> & { category?: string };
export type LibraryFile = { version: string; credit: string; exercises: LibraryEntry[] };
type Row = {
  id: string; name: string; aliases_json: string; kind: Exercise["kind"]; mechanic: string | null; force: string | null; level: string | null; equipment: string | null;
  primary_json: string; secondary_json: string; instructions_json: string; pictures_json: string; source: Exercise["source"]; credit: string;
  hidden: number; bodyweight: number; per_side: number; edited_json: string;
};
const view = (r: Row): Exercise => ({
  id: r.id, name: r.name, aliases: JSON.parse(r.aliases_json), kind: r.kind, mechanic: r.mechanic, force: r.force, level: r.level, equipment: r.equipment,
  primary: JSON.parse(r.primary_json), secondary: JSON.parse(r.secondary_json), instructions: JSON.parse(r.instructions_json), pictures: JSON.parse(r.pictures_json),
  source: r.source, credit: r.credit, hidden: !!r.hidden, bodyweight: !!r.bodyweight, per_side: !!r.per_side,
});

let file: LibraryFile | null = null;
export const libraryFile = () => file ??= JSON.parse(readFileSync(fileURLToPath(new URL("./library.json", import.meta.url)), "utf8")) as LibraryFile;
let loaded = false;
/** Called by everything that reads exercises: the first time, loads or refreshes the library when its version changed. */
export function ensureLibrary() {
  if (loaded) return;
  const lib = libraryFile(), have = db.prepare("SELECT version FROM training_library WHERE id = 1").get() as { version: string } | undefined;
  if (have?.version !== lib.version) loadLibrary(lib);
  loaded = true;
}
/** Load a library file: new exercises go in; a library one already here takes the file's fields, except those he
 * changed; his own are never touched; one the file no longer has stays (his sets may use it). */
export function loadLibrary(lib: LibraryFile) {
  const find = db.prepare("SELECT source, edited_json FROM training_exercises WHERE id = ?");
  const insert = db.prepare(`INSERT INTO training_exercises(id,name,aliases_json,kind,mechanic,force,level,equipment,primary_json,secondary_json,instructions_json,pictures_json,source,credit,hidden,bodyweight,per_side,edited_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,'library',?,0,?,?,'[]')`);
  const update = db.prepare(`UPDATE training_exercises SET name=?, aliases_json=CASE WHEN ? THEN aliases_json ELSE ? END, kind=?, mechanic=?, force=?, level=?, equipment=?,
    primary_json=?, secondary_json=?, instructions_json=?, pictures_json=?, credit=?, bodyweight=?, per_side=? WHERE id=? AND source='library'`);
  db.exec("SAVEPOINT training_library");
  try {
    for (const e of lib.exercises) {
      const fields = [e.kind, e.mechanic, e.force, e.level, e.equipment, JSON.stringify(e.primary), JSON.stringify(e.secondary), JSON.stringify(e.instructions), JSON.stringify(e.pictures)] as const;
      const have = find.get(e.id) as { source: string; edited_json: string } | undefined;
      if (!have) insert.run(e.id, e.name, JSON.stringify(e.aliases), ...fields, lib.credit, e.bodyweight ? 1 : 0, e.per_side ? 1 : 0);
      else if (have.source === "library") update.run(e.name, JSON.parse(have.edited_json).includes("aliases") ? 1 : 0, JSON.stringify(e.aliases), ...fields, lib.credit, e.bodyweight ? 1 : 0, e.per_side ? 1 : 0, e.id);
    }
    db.prepare("INSERT INTO training_library(id, version) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET version = excluded.version").run(lib.version);
    db.exec("RELEASE training_library");
  } catch (error) { db.exec("ROLLBACK TO training_library; RELEASE training_library"); throw error; }
  index = null;
}

export function getExercise(id: string): Exercise | null {
  ensureLibrary();
  const row = db.prepare("SELECT * FROM training_exercises WHERE id = ?").get(id) as Row | undefined;
  return row ? view(row) : null;
}
export function mustExercise(id: string): Exercise {
  const e = getExercise(id);
  if (!e) throw new Error("That exercise is not in the library.");
  return e;
}
type Use = { exercise: string; n: number; last: string | null };
const usage = () => new Map((db.prepare("SELECT exercise, COUNT(*) n, MAX(done_at) last FROM training_sets WHERE done_at IS NOT NULL GROUP BY exercise").all() as Use[]).map(u => [u.exercise, u]));
const line = (e: Exercise, uses: Map<string, Use>): ExerciseLine => ({
  id: e.id, name: e.name, kind: e.kind, equipment: e.equipment, primary: e.primary, source: e.source, hidden: e.hidden, bodyweight: e.bodyweight, per_side: e.per_side,
  picture: e.pictures[0] ?? null, uses: uses.get(e.id)?.n ?? 0, last: uses.get(e.id)?.last ?? null,
});

/* ---------- finding from spoken words ---------- */
const SAME: Record<string, string> = { db: "dumbbell", dbs: "dumbbell", bb: "barbell", kb: "kettlebell", kbs: "kettlebell", ohp: "ohp", tricep: "triceps", bicep: "biceps" };
export const plain = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const stem = (t: string) => t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t;
const tokens = (s: string) => plain(s).split(" ").filter(Boolean).map(t => stem(SAME[t] ?? t));
const compact = (s: string) => tokens(s).join("");
function distance(a: string, b: string, cap: number) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...row) > cap) return cap + 1;
    prev = row;
  }
  return prev[b.length];
}
/** How well one spoken word matches one word of a name: 1 the same, less for a start of it or a near miss. */
function wordMatch(q: string, w: string) {
  if (q === w) return 1;
  if (q.length >= 3 && w.startsWith(q)) return 0.8;
  if (w.length >= 3 && q.startsWith(w)) return 0.7;
  const short = Math.min(q.length, w.length);
  if (short >= 4 && distance(q, w, 1) <= 1) return 0.85;
  if (short >= 7 && distance(q, w, 2) <= 2) return 0.75;
  return 0;
}
type Phrase = { id: string; words: string[]; compact: string };
let index: { phrases: Phrase[]; exercises: Map<string, Exercise> } | null = null;
function phrases() {
  ensureLibrary();
  if (index) return index;
  const all = (db.prepare("SELECT * FROM training_exercises").all() as Row[]).map(view);
  index = { exercises: new Map(all.map(e => [e.id, e])), phrases: all.filter(e => !e.hidden).flatMap(e => [e.name, ...e.aliases].map(p => ({ id: e.id, words: tokens(p), compact: compact(p) }))) };
  return index;
}
/** Scores every shown exercise against the words: the best phrase of each (its name or one of its spoken names). */
function score(words: string) {
  const q = tokens(words), qc = q.join("");
  const best = new Map<string, number>();
  if (!q.length) return best;
  for (const p of phrases().phrases) {
    let s: number;
    if (p.compact === qc) s = 1;
    else {
      let got = 0; const hit = new Set<number>();
      for (const t of q) {
        let top = 0, at = -1;
        p.words.forEach((w, i) => { const m = wordMatch(t, w); if (m > top) (top = m, at = i); });
        got += top; if (top >= 0.75) hit.add(at);
      }
      s = 0.7 * (got / q.length) + 0.3 * (hit.size / p.words.length);
      if (qc.length >= 6 && distance(qc, p.compact, 1) <= 1) s = Math.max(s, 0.95);
      s = Math.min(s, 0.99);
    }
    if (s > (best.get(p.id) ?? 0)) best.set(p.id, s);
  }
  return best;
}
export type Found = { certain: boolean; best: ExerciseLine | null; others: ExerciseLine[] };
/** The exercise he means. certain only when one stands clearly above the rest. */
export function findExercise(words: string): Found {
  const idx = phrases(), uses = usage();
  const exact = idx.exercises.get(words.trim());
  if (exact) return { certain: true, best: line(exact, uses), others: [] };
  const scores = [...score(words)].map(([id, s]) => [id, s + 0.03 * Math.min(1, (uses.get(id)?.n ?? 0) / 20)] as const).filter(([, s]) => s >= 0.4).sort((a, b) => b[1] - a[1]);
  if (!scores.length) return { certain: false, best: null, others: [] };
  const [top, next] = scores;
  const certain = top[1] >= 0.85 && (!next || top[1] - next[1] >= 0.1);
  return { certain, best: line(idx.exercises.get(top[0])!, uses), others: certain ? [] : scores.slice(1, 5).map(([id]) => line(idx.exercises.get(id)!, uses)) };
}

/** The library for the apps: with words, the best matches; without, the ones he uses (most recent first), then A to Z. */
export function listExercises(o: { q?: string; muscle?: string; equipment?: string; kind?: string; hidden?: boolean; limit?: number } = {}): ExerciseLine[] {
  const idx = phrases(), uses = usage(), limit = Math.max(1, Math.min(1000, o.limit ?? 200));
  const pass = (e: Exercise) => (o.hidden ? true : !e.hidden) && (!o.muscle || e.primary.includes(o.muscle) || e.secondary.includes(o.muscle))
    && (!o.equipment || e.equipment === o.equipment) && (!o.kind || e.kind === o.kind);
  if (o.q?.trim()) {
    const scores = score(o.q);
    if (o.hidden) for (const e of idx.exercises.values()) if (e.hidden && plain(e.name).includes(plain(o.q))) scores.set(e.id, 0.9);
    return [...scores].filter(([id, s]) => s >= 0.4 && pass(idx.exercises.get(id)!))
      .sort((a, b) => b[1] - a[1] || (uses.get(b[0])?.n ?? 0) - (uses.get(a[0])?.n ?? 0)).slice(0, limit).map(([id]) => line(idx.exercises.get(id)!, uses));
  }
  return [...idx.exercises.values()].filter(pass).map(e => line(e, uses))
    .sort((a, b) => (b.last ?? "").localeCompare(a.last ?? "") || b.uses - a.uses || a.name.localeCompare(b.name)).slice(0, limit);
}

/** One of his own, with a name and the muscles it works. */
export function addOwnExercise(input: unknown): Exercise {
  ensureLibrary();
  const o = OWN_EXERCISE.parse(input);
  const base = `own-${plain(o.name).replace(/ /g, "-").slice(0, 70) || "exercise"}`;
  let id = base, n = 1;
  while (db.prepare("SELECT 1 FROM training_exercises WHERE id = ?").get(id)) id = `${base}-${++n}`;
  db.prepare(`INSERT INTO training_exercises(id,name,aliases_json,kind,equipment,primary_json,secondary_json,instructions_json,pictures_json,source,credit,hidden,bodyweight,per_side,edited_json)
    VALUES(?,?,'[]',?,?,?,?,'[]','[]','own','',0,?,?,'[]')`).run(id, o.name, o.kind ?? "strength", o.equipment ?? null, JSON.stringify(o.muscles), JSON.stringify(o.secondary ?? []),
    o.equipment === "bodyweight" ? 1 : 0, (o.per_side ?? o.equipment === "dumbbell") ? 1 : 0);
  index = null;
  return getExercise(id)!;
}
/** His changes to an exercise: its spoken names, or hiding it. A library refresh keeps them. */
export function editExercise(id: string, input: unknown): Exercise {
  const before = mustExercise(id), patch = EXERCISE_PATCH.parse(input);
  const row = db.prepare("SELECT edited_json FROM training_exercises WHERE id = ?").get(id) as { edited_json: string };
  const edited = new Set<string>(JSON.parse(row.edited_json));
  if (patch.aliases) { edited.add("aliases"); db.prepare("UPDATE training_exercises SET aliases_json = ? WHERE id = ?").run(JSON.stringify([...new Set(patch.aliases.map(plain).filter(Boolean))]), id); }
  if (patch.hidden !== undefined) { edited.add("hidden"); db.prepare("UPDATE training_exercises SET hidden = ? WHERE id = ?").run(patch.hidden ? 1 : 0, id); }
  db.prepare("UPDATE training_exercises SET edited_json = ? WHERE id = ?").run(JSON.stringify([...edited]), id);
  index = null;
  return getExercise(before.id)!;
}
/** For the tests: forget what was read, as a fresh start of the app would. */
export function forgetLibrary() { loaded = false; index = null; }
