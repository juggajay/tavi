// A routine's slots as the rules see them, and what happens at Finish: each slot's ticked work sets go through its rule
// (progress.ts), the new state and the sentence are kept, and a rotation moves on to the next day. Opening the workout
// again (or deleting it) puts the states back as they were, if nothing has changed them since. service.ts calls this
// (so it must never import service.ts); routines.ts builds on it.
import { db, newId } from "../store/db.js";
import { localDay } from "../time.js";
import { getExercise } from "./library.js";
import { advance, defaultStep, epley, isLower, startState, type Round, type RuleName, type SlotRule, type SlotState, type Target } from "./progress.js";
import { roundToBar, roundToStep, type Kit, type WarmSet } from "./plates.js";
import type { Exercise, Settings } from "./shape.js";
import { PROG } from "./words.js";

export type SlotRow = {
  id: string; day: string; position: number; exercise: string; sets: number; reps: number; reps_max: number | null; amrap: number; rule: RuleName;
  tier: 1 | 2 | 3 | null; start_kg: number | null; one_rm: number | null; step_kg: number | null; rest_seconds: number | null; warmups: number;
  superset: string; note: string; state_json: string;
};
export type Slot = Omit<SlotRow, "amrap" | "warmups" | "state_json"> & { amrap: boolean; warmups: boolean; state: SlotState };
const slotOf = (r: SlotRow): Slot => {
  const { state_json, ...rest } = r;
  return { ...rest, amrap: !!r.amrap, warmups: !!r.warmups, state: { kg: null, misses: 0, ...JSON.parse(state_json) } };
};
export const getSlot = (id: string) => { const r = db.prepare("SELECT * FROM training_slots WHERE id = ?").get(id) as SlotRow | undefined; return r ? slotOf(r) : null; };
export function mustSlot(id: string) { const s = getSlot(id); if (!s) throw new Error("That exercise is no longer in the routine."); return s; }
export const slotsOfDay = (day: string) => (db.prepare("SELECT * FROM training_slots WHERE day = ? ORDER BY position, rowid").all(day) as SlotRow[]).map(slotOf);

/* ---------- rounding and the rule's view of a slot ---------- */
export const kitOf = (s: Settings): Kit => ({ bar_kg: s.bar_kg, plates: s.plates, counts: s.plate_counts });
export const isBarbell = (e: Pick<Exercise, "equipment"> | null) => e?.equipment === "barbell";
/** How an exercise's weights round: his own step for it, else his bar and plates for a barbell lift, else his weight step. */
export function rounder(e: Pick<Exercise, "id" | "equipment"> | null, s: Settings): Round {
  const own = e ? s.exercise_steps[e.id] : undefined;
  if (own) return (kg, how) => roundToStep(kg, own, how);
  if (isBarbell(e)) { const kit = kitOf(s); return (kg, how) => roundToBar(kg, kit, how); }
  return (kg, how) => roundToStep(kg, s.step_kg, how);
}
/** The step added after a success: the slot's own, his step for the exercise, or 2.5 kg upper body / 5 kg lower. */
export const stepOf = (slot: Pick<Slot, "step_kg" | "exercise">, e: Pick<Exercise, "primary"> | null, s: Settings) => slot.step_kg ?? s.exercise_steps[slot.exercise] ?? defaultStep(e?.primary ?? []);
export function ruleOf(slot: Pick<Slot, "rule" | "sets" | "reps" | "reps_max" | "amrap" | "tier" | "step_kg" | "exercise">, e: Exercise | null, s: Settings): SlotRule {
  return { rule: slot.rule, sets: slot.sets, reps: slot.reps, reps_max: slot.reps_max, amrap: slot.amrap, tier: slot.tier, step: stepOf(slot, e, s), lower: isLower(e?.primary ?? []), bodyweight: !!e?.bodyweight };
}

/** His record of an exercise: the heaviest work weight last time, and his best estimated one-rep max. */
export function history(exercise: string) {
  const rows = db.prepare(`SELECT t.kg, t.reps, t.session FROM training_sets t JOIN training_sessions s ON s.id = t.session
    WHERE t.exercise = ? AND t.done_at IS NOT NULL AND t.kind != 'warmup' AND t.kg IS NOT NULL AND t.reps > 0 ORDER BY s.started_at DESC`).all(exercise) as { kg: number; reps: number; session: string }[];
  if (!rows.length) return null;
  return { last: Math.max(...rows.filter(r => r.session === rows[0].session).map(r => r.kg)), best: Math.max(...rows.map(r => epley(r.kg, r.reps))) };
}
/** A slot's first state: its start weight; "find it" takes last time's weight when he has done the exercise; 5/3/1
 * without a one-rep max takes 90% of his best estimated one from the record. */
export function freshState(o: Pick<Slot, "rule" | "exercise" | "start_kg" | "one_rm">, e: Exercise | null, s: Settings): SlotState {
  const round = rounder(e, s), st = startState(o, { start_kg: o.start_kg, one_rm: o.one_rm }, round);
  if (e?.bodyweight) return st;
  const h = (o.rule === "531" ? st.tm == null : st.kg === null) ? history(o.exercise) : null;
  if (!h) return st;
  if (o.rule === "531") { const tm = round(h.best * 0.9, "down"); return { ...st, tm, why: PROG.tmFromRecord(tm, h.best) }; }
  const kg = round(h.last);
  return { ...st, kg, why: PROG.fromLast(kg) };
}

/* ---------- state and its history ---------- */
// A lift on two days of one routine with the same rule (the squat on Day A and Day B of a full-body routine) is one
// lift: its slots share their state and history, so it moves on every session it is done. Different tiers stay apart.
const SIBLINGS = `SELECT s2.id FROM training_slots s1 JOIN training_days d1 ON d1.id = s1.day JOIN training_days d2 ON d2.routine = d1.routine
  JOIN training_slots s2 ON s2.day = d2.id WHERE s1.id = ? AND s2.exercise = s1.exercise AND s2.rule = s1.rule AND IFNULL(s2.tier, 0) = IFNULL(s1.tier, 0)`;
/** The other slots that share this one's state (same routine, exercise, rule and tier). */
export const siblingOf = (slot: string) => (db.prepare(SIBLINGS).all(slot) as { id: string }[]).map(r => r.id).find(id => id !== slot) ?? null;
export const saveState = (slot: string, state: SlotState) => db.prepare(`UPDATE training_slots SET state_json = ? WHERE id IN (${SIBLINGS})`).run(JSON.stringify(state), slot);
export function logSlot(slot: string, kind: "session" | "override" | "reset" | "change", before: SlotState, after: SlotState, words: string, session: string | null = null, now = new Date()) {
  db.prepare("INSERT INTO training_slot_log(id,slot,at,local_day,session,kind,before_json,after_json,words) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(newId("trlog"), slot, now.toISOString(), localDay(now), session, kind, JSON.stringify(before), JSON.stringify(after), words);
}
export type LogEntry = { at: string; day: string; kind: string; words: string; before: SlotState; after: SlotState; from_workout: boolean };
export const slotLog = (slot: string, limit = 50): LogEntry[] => (db.prepare(`SELECT * FROM training_slot_log WHERE slot IN (${SIBLINGS}) ORDER BY at DESC, rowid DESC LIMIT ?`).all(slot, limit) as { at: string; local_day: string; kind: string; words: string; before_json: string; after_json: string; session: string | null }[])
  .map(r => ({ at: r.at, day: r.local_day, kind: r.kind, words: r.words, before: JSON.parse(r.before_json), after: JSON.parse(r.after_json), from_workout: r.session !== null }));

/* ---------- a workout laid out from a routine ---------- */
/** What the workout page shows on an exercise's card from its slot: the work in words, why, the targets, rest, superset. */
export type PlanInfo = {
  slot: string; day: string; what: string; why: string; rule: RuleName; rule_name: string; targets: Target[]; warmups: WarmSet[];
  rest: number; superset: string; barbell: boolean; note: string; swapped_from: string | null;
};
type PlanRow = { session: string; slot: string; exercise: string; position: number; info_json: string; applied: number; before_json: string | null };
export function addPlan(session: string, slot: string, exercise: string, position: number, info: PlanInfo) {
  db.prepare("INSERT INTO training_session_plan(session,slot,exercise,position,info_json,applied) VALUES(?,?,?,?,?,0) ON CONFLICT(session, slot) DO UPDATE SET exercise = excluded.exercise, info_json = excluded.info_json")
    .run(session, slot, exercise, position, JSON.stringify(info));
}
export const planRows = (session: string) => db.prepare("SELECT * FROM training_session_plan WHERE session = ? ORDER BY position").all(session) as PlanRow[];
/** Each exercise's plan in a workout, by exercise id (none for a free workout). */
export function planOf(session: string): Map<string, PlanInfo> {
  return new Map(planRows(session).map(p => [p.exercise, JSON.parse(p.info_json) as PlanInfo]));
}

/** At Finish: each slot's rule runs on his ticked work sets, the state and sentence are kept, and a rotation moves on.
 * Returns a line per exercise: "Barbell Squat: All sets hit 5: up 5 kg to 105 kg." */
/** One slot's rule on this workout's ticked work sets: the state and sentence kept. The line, or null with nothing done. */
function applySlot(session: string, p: PlanRow, s: Settings, now: Date): string | null {
  const slot = getSlot(p.slot);
  if (!slot) return null;
  const e = getExercise(p.exercise), name = e?.name ?? p.exercise;
  const done = (db.prepare("SELECT kg, reps FROM training_sets WHERE session = ? AND exercise = ? AND done_at IS NOT NULL AND kind != 'warmup' ORDER BY position, rowid").all(session, p.exercise) as { kg: number | null; reps: number | null }[]);
  if (!done.length) return null;
  if (slot.exercise !== p.exercise) return `${name}: ${PROG.swapped}`;
  const r = advance(ruleOf(slot, e, s), slot.state, done, rounder(e, s));
  if (r.change !== "none") {
    saveState(slot.id, r.state);
    db.prepare("UPDATE training_session_plan SET applied = 1, before_json = ? WHERE session = ? AND slot = ?").run(JSON.stringify(slot.state), session, slot.id);
    logSlot(slot.id, "session", slot.state, r.state, r.words, session, now);
  }
  return `${name}: ${r.words}`;
}
export function applyPlan(session: string, s: Settings, now = new Date()): string[] {
  const lines: string[] = [];
  for (const p of planRows(session).filter(r => !r.applied)) { const line = applySlot(session, p, s, now); if (line) lines.push(line); }
  // A rotation: the next day after the one done.
  const ref = (db.prepare("SELECT routine_ref FROM training_sessions WHERE id = ?").get(session) as { routine_ref: string | null } | undefined)?.routine_ref;
  const day = ref ? db.prepare("SELECT d.routine, r.schedule FROM training_days d JOIN training_routines r ON r.id = d.routine WHERE d.id = ?").get(ref) as { routine: string; schedule: string } | undefined : undefined;
  if (day?.schedule === "rotation") {
    const order = (db.prepare("SELECT id FROM training_days WHERE routine = ? ORDER BY position, rowid").all(day.routine) as { id: string }[]).map(d => d.id);
    db.prepare("UPDATE training_routines SET next_day = ? WHERE id = ?").run((order.indexOf(ref!) + 1) % Math.max(1, order.length), day.routine);
  }
  return lines;
}
/** A slot's newest decision (its own or a sibling's): a workout's, an override, a reset or a change. */
const lastDecision = (slot: string) => db.prepare(`SELECT id, session, kind, at FROM training_slot_log WHERE slot IN (${SIBLINGS}) ORDER BY at DESC, rowid DESC LIMIT 1`).get(slot) as { id: string; session: string | null; kind: string; at: string } | undefined;
/**
 * A finished workout's sets were changed (on the desktop): each changed exercise's slot runs its rule again from the
 * state before this workout, only while this workout is still the slot's latest decision. A later workout, override or
 * change is never rewritten; the line says so. Returns a line for each slot looked at, saying what was recalculated.
 */
export function replanSession(session: string, exercises: readonly string[], s: Settings, now = new Date()): string[] {
  const row = db.prepare("SELECT state, started_at, ended_at FROM training_sessions WHERE id = ?").get(session) as { state: string; started_at: string; ended_at: string | null } | undefined;
  if (row?.state !== "done") return [];
  const lines: string[] = [];
  for (const p of planRows(session).filter(r => exercises.includes(r.exercise))) {
    if (!getSlot(p.slot)) continue;
    const name = getExercise(p.exercise)?.name ?? p.exercise, last = lastDecision(p.slot);
    const latest = p.applied ? last?.session === session && last.kind === "session" : !last || last.at <= (row.ended_at ?? row.started_at);
    if (!latest) { lines.push(PROG.notRecalculated(name)); continue; }
    if (p.applied && p.before_json && last) {
      saveState(p.slot, JSON.parse(p.before_json));
      db.prepare("DELETE FROM training_slot_log WHERE id = ?").run(last.id);
      db.prepare("UPDATE training_session_plan SET applied = 0, before_json = NULL WHERE session = ? AND slot = ?").run(session, p.slot);
    }
    const again = applySlot(session, { ...p, applied: 0, before_json: null }, s, now);
    lines.push(again ? PROG.recalculated(again) : PROG.recalculatedNone(name));
  }
  return lines;
}
/** Opening a finished workout again or deleting it: each slot it moved goes back, if nothing has changed it since. */
export function unapplyPlan(session: string) {
  for (const p of planRows(session).filter(r => r.applied && r.before_json)) {
    if (!getSlot(p.slot)) continue;
    const last = db.prepare(`SELECT id, session, kind FROM training_slot_log WHERE slot IN (${SIBLINGS}) ORDER BY at DESC, rowid DESC LIMIT 1`).get(p.slot) as { id: string; session: string | null; kind: string } | undefined;
    if (last?.session === session && last.kind === "session") {
      saveState(p.slot, JSON.parse(p.before_json!));
      db.prepare("DELETE FROM training_slot_log WHERE id = ?").run(last.id);
    }
    db.prepare("UPDATE training_session_plan SET applied = 0, before_json = NULL WHERE session = ? AND slot = ?").run(session, p.slot);
  }
}
