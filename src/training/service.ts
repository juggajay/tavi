// The gym: sessions and sets, last time's figures, bests and the day's line, all worked out here in code. The routes
// (routes.ts), the bots' tools (hq/toolbox/training.ts) and the day summary (day.ts) all come through here.
// One session is open at a time; finishing keeps only ticked sets and writes a training_session fact to the daily record
// (replaced when the session changes, removed when it is deleted or opened again).
import { db, newId } from "../store/db.js";
import { addDays, atLocal, localDay, minutesOfDay } from "../time.js";
import { addFact, changed, isDay, removeFactsFor } from "../body/day.js";
import { ensureLibrary, getExercise, mustExercise } from "./library.js";
import {
  DEFAULT_SETTINGS, SESSION_PATCH, SESSION_START, SET_INPUT, SET_PATCH, SETTINGS, epley,
  type Best, type Exercise, type Session, type SetRow, type Settings,
} from "./shape.js";
import { bestWords, dayWords, EMPTY_FINISH, lastWords, setsWords } from "./words.js";
import { applyPlan, planOf, replanSession, unapplyPlan } from "./plan.js";

/* ---------- settings ---------- */
export function trainingSettings(): Settings {
  const row = db.prepare("SELECT settings_json FROM training_settings WHERE id = 1").get() as { settings_json: string } | undefined;
  return { ...DEFAULT_SETTINGS, ...(row ? JSON.parse(row.settings_json) : {}) };
}
export function saveSettings(input: unknown): Settings {
  const next = { ...trainingSettings(), ...SETTINGS.parse(input) };
  next.plates = [...new Set(next.plates)].sort((a, b) => b - a);
  // A count only for a size he has, written the one way (2.50 and 2.5 are the same plate).
  next.plate_counts = Object.fromEntries(Object.entries(next.plate_counts).map(([k, v]) => [String(Number(k)), v] as const).filter(([k]) => next.plates.includes(Number(k))));
  db.prepare("INSERT INTO training_settings(id, settings_json) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json").run(JSON.stringify(next));
  changed("training");
  return next;
}

/* ---------- rows ---------- */
type SetDb = Omit<SetRow, "kind"> & { kind: string };
const setOf = (r: SetDb): SetRow => r as SetRow;
const getSession = (id: string) => db.prepare("SELECT * FROM training_sessions WHERE id = ?").get(id) as Session | undefined;
export function mustSession(id: string): Session {
  const s = getSession(id);
  if (!s) throw new Error("That workout is no longer here.");
  return s;
}
const setsOf = (session: string) => (db.prepare("SELECT * FROM training_sets WHERE session = ? ORDER BY position, rowid").all(session) as SetDb[]).map(setOf);
const getSet = (id: string) => db.prepare("SELECT * FROM training_sets WHERE id = ?").get(id) as SetDb | undefined;
function mustSet(id: string): SetRow {
  const s = getSet(id);
  if (!s) throw new Error("That set is no longer here.");
  return setOf(s);
}
export const openSession = () => db.prepare("SELECT * FROM training_sessions WHERE state = 'open'").get() as Session | undefined ?? null;

/* ---------- figures ---------- */
const counted = (s: SetRow) => s.done_at !== null && s.kind !== "warmup";
const minutesOf = (s: Session, now: Date) => s.ended_at ? Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.started_at)) / 60000)) : s.state === "open" ? Math.max(0, Math.round((now.getTime() - Date.parse(s.started_at)) / 60000)) : null;
export function totals(session: Session, sets: readonly SetRow[], now = new Date()) {
  let volume = 0;
  for (const s of sets) if (counted(s) && s.kg !== null && s.reps !== null) volume += s.kg * s.reps * (getExercise(s.exercise)?.per_side ? 2 : 1);
  return {
    exercises: new Set(sets.filter(s => s.done_at !== null).map(s => s.exercise)).size,
    sets: sets.filter(counted).length,
    volume_kg: Math.round(volume * 10) / 10,
    minutes: minutesOf(session, now),
  };
}
/** The sets in order, grouped by exercise in the order each first appears. */
function grouped(sets: readonly SetRow[]) {
  const out = new Map<string, SetRow[]>();
  for (const s of sets) out.set(s.exercise, [...(out.get(s.exercise) ?? []), s]);
  return out;
}

/** The last done session before this one that had this exercise: its day and the sets he did. */
export function lastTime(exercise: string, except?: string) {
  const rows = (db.prepare(`SELECT t.*, s.local_day AS day, s.started_at AS started FROM training_sets t JOIN training_sessions s ON s.id = t.session
    WHERE t.exercise = ? AND t.done_at IS NOT NULL AND s.id != ? ORDER BY s.started_at DESC, t.position LIMIT 200`).all(exercise, except ?? "") as (SetDb & { day: string })[]);
  if (!rows.length) return null;
  const sets = rows.filter(r => r.session === rows[0].session).map(setOf);
  return { day: rows[0].day, session: rows[0].session, sets: sets.map(s => ({ kind: s.kind, kg: s.kg, reps: s.reps, seconds: s.seconds, metres: s.metres })), words: setsWords(sets) };
}
/** Bests this set sets against every other set of the exercise he has done: heaviest, estimated max, most reps at this
 * weight. None for a warm-up, an unticked set, or the first time he does an exercise. */
export function bestsFor(set: SetRow): Best[] {
  if (!counted(set) || set.reps === null || set.reps < 1) return [];
  const others = (db.prepare("SELECT kg, reps FROM training_sets WHERE exercise = ? AND id != ? AND done_at IS NOT NULL AND kind != 'warmup' AND reps IS NOT NULL AND reps > 0").all(set.exercise, set.id) as { kg: number | null; reps: number }[]);
  if (!others.length) return [];
  const out: Omit<Best, "words">[] = [];
  if (set.kg === null) {
    const most = Math.max(...others.filter(o => o.kg === null).map(o => o.reps), -1);
    if (most >= 0 && set.reps > most) out.push({ kind: "reps", value: set.reps, kg: null, reps: set.reps });
  } else {
    const weighted = others.filter(o => o.kg !== null) as { kg: number; reps: number }[];
    if (weighted.length) {
      if (set.kg > Math.max(...weighted.map(o => o.kg))) out.push({ kind: "weight", value: set.kg, kg: set.kg, reps: set.reps });
      const e = epley(set.kg, set.reps);
      if (e > Math.max(...weighted.map(o => epley(o.kg, o.reps)))) out.push({ kind: "e1rm", value: e, kg: set.kg, reps: set.reps });
      const same = weighted.filter(o => o.kg === set.kg);
      if (same.length && set.reps > Math.max(...same.map(o => o.reps))) out.push({ kind: "reps", value: set.reps, kg: set.kg, reps: set.reps });
    }
  }
  return out.map(b => ({ ...b, words: bestWords(b) }));
}

/* ---------- a session as the apps see it ---------- */
const exerciseLine = (e: Exercise) => ({ id: e.id, name: e.name, equipment: e.equipment, primary: e.primary, bodyweight: e.bodyweight, per_side: e.per_side, picture: e.pictures[0] ?? null, kind: e.kind });
export function sessionView(id: string, now = new Date()) {
  const session = mustSession(id), sets = setsOf(id), t = totals(session, sets, now), plan = planOf(id);
  const exercises = [...grouped(sets)].map(([exercise, list]) => {
    const e = getExercise(exercise);
    const last = lastTime(exercise, id);
    return { exercise: e ? exerciseLine(e) : { id: exercise, name: "An exercise no longer in the library", equipment: null, primary: [], bodyweight: false, per_side: false, picture: null, kind: "other" as const },
      sets: list, last: last && { day: last.day, words: lastWords(last.words), sets: last.sets }, plan: plan.get(exercise) ?? null };
  });
  return { session, title: session.name || "Workout", exercises, totals: t, words: dayWords({ ...t, open: session.state === "open" }) };
}
export type SessionView = ReturnType<typeof sessionView>;

/** The session's fact in the daily record: written when it is done and has ticked sets, removed otherwise. */
export function refreshFact(id: string) {
  const session = getSession(id);
  if (!session || session.state !== "done") { removeFactsFor("training", id); return; }
  const sets = setsOf(id), t = totals(session, sets);
  if (!t.exercises) { removeFactsFor("training", id); return; }
  addFact({ source: "training", kind: "training_session", value: t.minutes, unit: "min", ref: id, day: session.local_day, at: session.started_at,
    detail: { sets: t.sets, volume_kg: t.volume_kg, minutes: t.minutes, exercises: t.exercises, name: session.name } });
}
const touch = (id: string) => { refreshFact(id); changed("training"); };

/* ---------- starting, changing, finishing ---------- */
const timeOf = (time: string | undefined) => {
  const [h, m] = (time ?? "12:00").split(":").map(Number);
  if (h > 23 || m > 59) throw new Error("Write the time as 18:30.");
  return { h, m };
};
/** Start a workout now (or return the one already open), or add a past one by hand (day, and a time and how long). */
export function startSession(input: unknown = {}, now = new Date()): { view: SessionView; started: boolean } {
  ensureLibrary();
  const o = SESSION_START.parse(input), today = localDay(now);
  if (o.day !== undefined) {
    if (!isDay(o.day) || o.day > today) throw new Error("Choose a day that has been, written as 2026-12-07.");
    const { h, m } = timeOf(o.time), start = atLocal(o.day, h, m);
    if (start > now) throw new Error("Choose a time that has been.");
    const id = newId("trs");
    db.prepare("INSERT INTO training_sessions(id,started_at,ended_at,local_day,name,notes,routine_ref,state) VALUES(?,?,?,?,?,'',NULL,'done')")
      .run(id, start.toISOString(), o.minutes ? new Date(start.getTime() + o.minutes * 60000).toISOString() : null, o.day, o.name ?? "");
    touch(id);
    return { view: sessionView(id, now), started: true };
  }
  const open = openSession();
  if (open && open.local_day < today) finishSession(open.id, lastTick(open.id) ?? new Date(open.started_at));
  else if (open) return { view: sessionView(open.id, now), started: false };
  const id = newId("trs");
  db.prepare("INSERT INTO training_sessions(id,started_at,ended_at,local_day,name,notes,routine_ref,state) VALUES(?,?,NULL,?,?,'',NULL,'open')").run(id, now.toISOString(), today, o.name ?? "");
  changed("training");
  return { view: sessionView(id, now), started: true };
}
const lastTick = (id: string) => { const r = db.prepare("SELECT MAX(done_at) at FROM training_sets WHERE session = ?").get(id) as { at: string | null }; return r.at ? new Date(r.at) : null; };

/** Add a set to a workout. done: ticked now (the bots and the desktop); left out, it is laid out to tick later. */
export function addSet(sessionId: string, input: unknown, now = new Date()): { set: SetRow; bests: Best[] } {
  const session = mustSession(sessionId), o = SET_INPUT.parse(input), e = mustExercise(o.exercise);
  const position = ((db.prepare("SELECT MAX(position) p FROM training_sets WHERE session = ?").get(sessionId) as { p: number | null }).p ?? 0) + 1;
  const done = o.done ? (session.state === "done" ? session.started_at : now.toISOString()) : null;
  const id = newId("tset");
  db.prepare("INSERT INTO training_sets(id,session,exercise,position,kind,kg,reps,effort,seconds,metres,done_at,note) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(id, sessionId, e.id, position, o.kind ?? "work", e.bodyweight && o.kg === undefined ? null : o.kg ?? null, o.reps ?? null, o.effort ?? null, o.seconds ?? null, o.metres ?? null, done, o.note ?? "");
  const set = mustSet(id);
  touch(sessionId);
  return { set, bests: bestsFor(set) };
}
/** Change a set: its figures, its kind, or ticking it (done true ticks it now; false unticks it). */
export function editSet(id: string, input: unknown, now = new Date()): { set: SetRow; bests: Best[] } {
  const before = mustSet(id), o = SET_PATCH.parse(input), session = mustSession(before.session);
  const fields: [string, unknown][] = [];
  for (const k of ["kind", "kg", "reps", "effort", "seconds", "metres", "note"] as const) if (o[k] !== undefined) fields.push([k, o[k]]);
  if (o.done !== undefined && o.done !== (before.done_at !== null)) fields.push(["done_at", o.done ? (session.state === "done" ? session.started_at : now.toISOString()) : null]);
  if (fields.length) db.prepare(`UPDATE training_sets SET ${fields.map(([k]) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...(fields.map(([, v]) => v) as (string | number | null)[]), id);
  const set = mustSet(id);
  touch(before.session);
  const figures = o.kg !== undefined || o.reps !== undefined || (o.done === true && before.done_at === null);
  return { set, bests: figures ? bestsFor(set) : [] };
}
export function removeSet(id: string) {
  const set = mustSet(id);
  db.prepare("DELETE FROM training_sets WHERE id = ?").run(id);
  touch(set.session);
  return { deleted: id, exercise: set.exercise, view: sessionView(set.session) };
}
/** Lay out last time's sets of an exercise again, to tick (or none when there was no last time). */
export function sameAsLast(sessionId: string, exercise: string, now = new Date()) {
  mustSession(sessionId); mustExercise(exercise);
  const last = lastTime(exercise, sessionId);
  if (!last) throw new Error("There is no last time for that exercise yet.");
  for (const s of last.sets) addSet(sessionId, { exercise, kind: s.kind, kg: s.kg, reps: s.reps, seconds: s.seconds, metres: s.metres }, now);
  return sessionView(sessionId, now);
}
export function removeExercise(sessionId: string, exercise: string) {
  mustSession(sessionId);
  db.prepare("DELETE FROM training_sets WHERE session = ? AND exercise = ?").run(sessionId, exercise);
  touch(sessionId);
  return sessionView(sessionId);
}
/** Put the exercises in a new order: each one's sets keep their own order. */
function reorder(sessionId: string, order: readonly string[]) {
  const groups = grouped(setsOf(sessionId)), seen = new Set<string>(), list: string[] = [];
  for (const e of [...order, ...groups.keys()]) if (groups.has(e) && !seen.has(e)) { seen.add(e); list.push(e); }
  const move = db.prepare("UPDATE training_sets SET position = ? WHERE id = ?");
  let n = 0;
  for (const e of list) for (const s of groups.get(e)!) move.run(++n, s.id);
}
/** Finish: unticked sets go, the time ends, and the day gets its fact. A workout with nothing ticked is not kept. */
export function finishSession(id: string, now = new Date()) {
  const session = mustSession(id);
  db.prepare("DELETE FROM training_sets WHERE session = ? AND done_at IS NULL").run(id);
  if (!setsOf(id).length) {
    db.prepare("DELETE FROM training_sessions WHERE id = ?").run(id); removeFactsFor("training", id); changed("training");
    return { kept: false as const, words: EMPTY_FINISH };
  }
  if (session.state === "open") db.prepare("UPDATE training_sessions SET state = 'done', ended_at = ? WHERE id = ?").run(new Date(Math.max(now.getTime(), Date.parse(session.started_at))).toISOString(), id);
  // A workout from a routine: each slot's rule runs now, and says what changes next time (plan.ts).
  const next = applyPlan(id, trainingSettings(), now);
  touch(id);
  const view = sessionView(id, now);
  return { kept: true as const, view, words: view.words, next };
}
export function reopenSession(id: string) {
  const session = mustSession(id), open = openSession();
  if (session.state === "open") return sessionView(id);
  if (open) throw new Error("Finish the workout that is open first.");
  unapplyPlan(id);
  db.prepare("UPDATE training_sessions SET state = 'open', ended_at = NULL WHERE id = ?").run(id);
  removeFactsFor("training", id); changed("training");
  return sessionView(id);
}
export function patchSession(id: string, input: unknown, now = new Date()) {
  const session = mustSession(id), o = SESSION_PATCH.parse(input);
  if (o.name !== undefined) db.prepare("UPDATE training_sessions SET name = ? WHERE id = ?").run(o.name, id);
  if (o.notes !== undefined) db.prepare("UPDATE training_sessions SET notes = ? WHERE id = ?").run(o.notes, id);
  if (o.order) reorder(id, o.order);
  if (o.day !== undefined || o.time !== undefined || o.minutes !== undefined) {
    if (session.state === "open") throw new Error("Change a workout's day and time once it is finished.");
    const day = o.day ?? session.local_day;
    if (!isDay(day) || day > localDay(now)) throw new Error("Choose a day that has been, written as 2026-12-07.");
    const was = minutesOfDay(new Date(session.started_at));
    const { h, m } = o.time ? timeOf(o.time) : { h: Math.floor(was / 60), m: was % 60 };
    const start = atLocal(day, h, m);
    if (start > now) throw new Error("Choose a time that has been.");
    const minutes = o.minutes === undefined ? minutesOf(session, now) : o.minutes;
    db.prepare("UPDATE training_sessions SET local_day = ?, started_at = ?, ended_at = ? WHERE id = ?").run(day, start.toISOString(), minutes ? new Date(start.getTime() + minutes * 60000).toISOString() : null, id);
  }
  if (o.state === "done" && session.state === "open") return { ...finishSession(id, now) };
  if (o.state === "open" && session.state === "done") return { kept: true, view: reopenSession(id) };
  touch(id);
  return { kept: true, view: sessionView(id, now) };
}
/** After a finished workout's sets of an exercise were changed by hand (the desktop's Sessions page): its routine slot's
 * rule runs again when this workout is still that slot's latest decision (plan.ts). The lines say what changed. */
export function replanAfterEdit(sessionId: string, exercise: string, now = new Date()): string[] {
  const session = getSession(sessionId);
  if (session?.state !== "done") return [];
  const lines = replanSession(sessionId, [exercise], trainingSettings(), now);
  if (lines.length) changed("training");
  return lines;
}
export function deleteSession(id: string) {
  mustSession(id);
  unapplyPlan(id);
  db.prepare("DELETE FROM training_sessions WHERE id = ?").run(id);
  removeFactsFor("training", id); changed("training");
  return { deleted: id };
}

/* ---------- lists and history ---------- */
export function listSessions(o: { from?: string; to?: string; limit?: number } = {}, now = new Date()) {
  const to = o.to ?? localDay(now), from = o.from ?? addDays(to, -365);
  const rows = db.prepare("SELECT * FROM training_sessions WHERE local_day >= ? AND local_day <= ? ORDER BY started_at DESC LIMIT ?").all(from, to, Math.max(1, Math.min(500, o.limit ?? 200))) as Session[];
  return rows.map(s => {
    const sets = setsOf(s.id), t = totals(s, sets, now);
    return { id: s.id, day: s.local_day, started_at: s.started_at, name: s.name || "Workout", state: s.state, totals: t, words: dayWords({ ...t, open: s.state === "open" }),
      exercises: [...grouped(sets).keys()].map(e => getExercise(e)?.name ?? e) };
  });
}
/** An exercise's page: last time, best set (highest estimated max), heaviest, most reps at each weight, and the best
 * estimated max of each session over time. Ticked sets that are not warm-ups only. */
export function exerciseHistory(id: string) {
  const exercise = mustExercise(id);
  const rows = db.prepare(`SELECT t.*, s.local_day AS day, s.started_at AS started FROM training_sets t JOIN training_sessions s ON s.id = t.session
    WHERE t.exercise = ? AND t.done_at IS NOT NULL AND t.kind != 'warmup' ORDER BY s.started_at, t.position`).all(id) as (SetDb & { day: string })[];
  const weighted = rows.filter(r => r.kg !== null && r.reps !== null && r.reps > 0) as (SetDb & { day: string; kg: number; reps: number })[];
  const e1 = (r: { kg: number; reps: number }) => epley(r.kg, r.reps);
  const bestSet = weighted.reduce<(typeof weighted)[number] | null>((b, r) => !b || e1(r) > e1(b) ? r : b, null);
  const heaviest = weighted.reduce<(typeof weighted)[number] | null>((b, r) => !b || r.kg > b.kg ? r : b, null);
  const atWeight = new Map<number, (typeof weighted)[number]>();
  for (const r of weighted) if (!atWeight.has(r.kg) || r.reps > atWeight.get(r.kg)!.reps) atWeight.set(r.kg, r);
  const bySession = new Map<string, { day: string; e1rm: number; top_kg: number; sets: number }>();
  for (const r of weighted) {
    const s = bySession.get(r.session) ?? { day: r.day, e1rm: 0, top_kg: 0, sets: 0 };
    s.e1rm = Math.max(s.e1rm, e1(r)); s.top_kg = Math.max(s.top_kg, r.kg); s.sets++; bySession.set(r.session, s);
  }
  const most = rows.filter(r => r.kg === null && r.reps !== null).reduce<(typeof rows)[number] | null>((b, r) => !b || r.reps! > b.reps! ? r : b, null);
  const pick = (r: { kg: number; reps: number; day: string } | null) => r && { kg: r.kg, reps: r.reps, e1rm: e1(r), day: r.day };
  return {
    exercise, last: lastTime(id),
    best_set: pick(bestSet), heaviest: pick(heaviest),
    most_reps_bodyweight: most && { reps: most.reps, day: most.day },
    best_reps: [...atWeight.values()].sort((a, b) => b.kg - a.kg).slice(0, 15).map(r => ({ kg: r.kg, reps: r.reps, e1rm: e1(r), day: r.day })),
    sessions: [...bySession.values()],
    sets_done: rows.length,
  };
}

/* ---------- for the bots ---------- */
/** Log sets the way he says them ("bench 80 for 5, three sets"): into the open workout (started when none is open
 * today), or a past day's. Ticked now, all at one moment so "undo" takes them together. */
export function logSets(o: { exercise: string; kg?: number | null; reps: number; sets?: number; effort?: number; kind?: SetRow["kind"]; day?: string }, now = new Date()) {
  const e = mustExercise(o.exercise), today = localDay(now);
  let session: Session;
  if (o.day && o.day !== today) {
    if (!isDay(o.day) || o.day > today) throw new Error("Choose a day that has been, written as 2026-12-07.");
    const there = db.prepare("SELECT * FROM training_sessions WHERE local_day = ? ORDER BY started_at DESC LIMIT 1").get(o.day) as Session | undefined;
    session = there ?? mustSession(startSession({ day: o.day }, now).view.session.id);
  } else session = mustSession(startSession({}, now).view.session.id);
  const before = lastTime(e.id, session.id);
  const added: SetRow[] = [], bests: Best[] = [];
  const at = new Date(now);
  for (let i = 0; i < Math.max(1, Math.min(20, o.sets ?? 1)); i++) {
    const r = addSet(session.id, { exercise: e.id, kind: o.kind, kg: e.bodyweight && (o.kg === undefined || o.kg === 0) ? null : o.kg ?? null, reps: o.reps, effort: o.effort, done: true }, at);
    added.push(r.set);
    if (i === 0) bests.push(...r.bests); // the sets are alike: only the first can beat what came before
  }
  return { session: sessionView(session.id, now), exercise: e, added, bests, before };
}
/** Take back the last sets logged (those ticked at the same moment, of one exercise) in the open or latest workout. */
export function undoLast(now = new Date()) {
  const session = openSession() ?? db.prepare("SELECT * FROM training_sessions WHERE local_day = ? ORDER BY started_at DESC LIMIT 1").get(localDay(now)) as Session | undefined;
  if (!session) throw new Error("There is no workout today to take sets back from.");
  const last = db.prepare("SELECT done_at, exercise FROM training_sets WHERE session = ? AND done_at IS NOT NULL ORDER BY done_at DESC, position DESC LIMIT 1").get(session.id) as { done_at: string; exercise: string } | undefined;
  if (!last) throw new Error("Nothing has been logged in this workout yet.");
  const ids = (db.prepare("SELECT id FROM training_sets WHERE session = ? AND done_at = ? AND exercise = ?").all(session.id, last.done_at, last.exercise) as { id: string }[]).map(r => r.id);
  db.prepare(`DELETE FROM training_sets WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids);
  touch(session.id);
  return { removed: ids.length, exercise: getExercise(last.exercise)?.name ?? last.exercise, view: sessionView(session.id, now) };
}

/** A day's workouts and their times, for the Watch's workouts to be matched to (src/body/watch.ts). */
export const sessionTimes = (day: string) => db.prepare("SELECT id, name, started_at, ended_at, state FROM training_sessions WHERE local_day = ? ORDER BY started_at").all(day) as Pick<Session, "id" | "name" | "started_at" | "ended_at" | "state">[];
