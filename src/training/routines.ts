// Routines: days and slots, the schedule (set weekdays, or a rotation that takes the next day each time he trains),
// today's plan with every target worked out, starting a workout from a day (each slot's warm-ups and work sets laid out
// with their targets), "swap for today", skipping or picking a day, templates, and what the desktop's set-up pages show
// (a routine with its weekly sets per muscle and session length, the Programmes page). Every figure comes from code:
// the rules in progress.ts, the plates in plates.ts. The routes (routine-routes.ts) and the bots' tools come here.
import { z } from "zod";
import { db, newId } from "../store/db.js";
import { addDays, localDay, weekdayOf } from "../time.js";
import { changed } from "../body/day.js";
import { ensureLibrary, findExercise, getExercise, listExercises, mustExercise, plain } from "./library.js";
import { addSet, mustSession, openSession, sessionView, startSession, trainingSettings, type SessionView } from "./service.js";
import { EXERCISE_ID, type Exercise, type ExerciseLine, type Settings } from "./shape.js";
import { override, RULES, T1, T2, T3, targets, type RuleName, type SlotState, type Target } from "./progress.js";
import { barJump, loadBar, warmups, type WarmSet } from "./plates.js";
import {
  addPlan, freshState, getSlot, history, isBarbell, kitOf, logSlot, mustSlot, planRows, rounder, ruleOf, saveState, siblingOf, slotLog, slotsOfDay, stepOf,
  type LogEntry, type PlanInfo, type Slot,
} from "./plan.js";
import { TEMPLATES, templateFor, type Template } from "./templates.js";
import { LIGHT_SETS, loadWords, PROG, RULE_NAMES, RULE_WORDS, routineWords } from "./words.js";

const ROUTINE_ID = /^trr_[a-f0-9]{16}$/, DAY_ID = /^trd_[a-f0-9]{16}$/, SLOT_ID = /^trsl_[a-f0-9]{16}$/;
type RoutineRow = {
  id: string; name: string; notes: string; schedule: "rotation" | "weekdays"; per_week: number | null; next_day: number; today_json: string;
  template: string; active: number; archived_at: string | null; created_at: string; updated_at: string;
};
type DayRow = { id: string; routine: string; position: number; name: string; weekdays_json: string };
export type Day = { id: string; routine: string; position: number; name: string; weekdays: number[] };
const dayOf = (r: DayRow): Day => ({ id: r.id, routine: r.routine, position: r.position, name: r.name, weekdays: JSON.parse(r.weekdays_json) });
const getRoutine = (id: string) => db.prepare("SELECT * FROM training_routines WHERE id = ?").get(id) as RoutineRow | undefined;
function mustRoutine(id: string) { const r = getRoutine(id); if (!r) throw new Error("That routine is no longer here."); return r; }
const daysOf = (routine: string) => (db.prepare("SELECT * FROM training_days WHERE routine = ? ORDER BY position, rowid").all(routine) as DayRow[]).map(dayOf);
function mustDay(id: string) { const r = db.prepare("SELECT * FROM training_days WHERE id = ?").get(id) as DayRow | undefined; if (!r) throw new Error("That day is no longer in the routine."); return dayOf(r); }
const activeRow = () => db.prepare("SELECT * FROM training_routines WHERE active = 1").get() as RoutineRow | undefined;
const routineOfSlot = (slot: Slot) => mustDay(slot.day).routine;
const touched = (routine: string, now = new Date()) => { db.prepare("UPDATE training_routines SET updated_at = ? WHERE id = ?").run(now.toISOString(), routine); changed("training"); };
function inSavepoint<T>(fn: () => T): T {
  db.exec("SAVEPOINT training_routine");
  try { const v = fn(); db.exec("RELEASE training_routine"); return v; } catch (error) { db.exec("ROLLBACK TO training_routine; RELEASE training_routine"); throw error; }
}

/* ---------- what the apps and the bots send ---------- */
const NAME = z.string().trim().min(1).max(60);
const WEEKDAYS = z.array(z.number().int().min(0).max(6)).max(7);
export const SLOT_INPUT = z.object({
  exercise: z.string().regex(EXERCISE_ID),
  sets: z.number().int().min(1).max(20).optional(),
  reps: z.number().int().min(1).max(100).optional(),
  reps_max: z.number().int().min(1).max(100).nullable().optional(),
  amrap: z.boolean().optional(),
  rule: z.enum(RULES).optional(),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable().optional(),
  start_kg: z.number().min(0).max(1000).nullable().optional(),
  one_rm: z.number().min(0).max(1000).nullable().optional(),
  step_kg: z.number().positive().max(50).nullable().optional(),
  rest_seconds: z.number().int().min(10).max(900).nullable().optional(),
  warmups: z.boolean().optional(),
  superset: z.string().regex(/^[A-Za-z]?$/).optional(),
  note: z.string().max(300).optional(),
}).strict();
export type SlotInput = z.infer<typeof SLOT_INPUT>;
const SLOT_PATCH = SLOT_INPUT.partial().strict();
const DAY_INPUT = z.object({ name: NAME, weekdays: WEEKDAYS.optional(), slots: z.array(SLOT_INPUT).max(30).optional() }).strict();
const ROUTINE_INPUT = z.object({
  name: z.string().trim().min(1).max(80).optional(), template: z.string().trim().max(60).optional(), notes: z.string().max(2000).optional(),
  schedule: z.enum(["rotation", "weekdays"]).optional(), per_week: z.number().int().min(1).max(14).nullable().optional(),
  days: z.array(DAY_INPUT).max(14).optional(), active: z.boolean().optional(),
}).strict();
const ROUTINE_PATCH = z.object({
  name: z.string().trim().min(1).max(80).optional(), notes: z.string().max(2000).optional(), schedule: z.enum(["rotation", "weekdays"]).optional(),
  per_week: z.number().int().min(1).max(14).nullable().optional(), order: z.array(z.string().regex(DAY_ID)).max(14).optional(),
  active: z.boolean().optional(), archived: z.boolean().optional(), next_day: z.string().regex(DAY_ID).optional(),
}).strict();
const DAY_PATCH = z.object({ name: NAME.optional(), weekdays: WEEKDAYS.optional(), order: z.array(z.string().regex(SLOT_ID)).max(40).optional() }).strict();

/* ---------- slots ---------- */
type Fields = Omit<Slot, "id" | "day" | "position" | "state">;
/** A slot's fields from what was sent, over what it had (new slots: double progression, 3 x 8-12). */
function fields(o: Partial<SlotInput>, was?: Slot): Fields {
  const rule: RuleName = o.rule ?? was?.rule ?? "double";
  const tier = rule === "gzclp" ? (o.tier ?? was?.tier ?? 1) : null;
  let sets = o.sets ?? was?.sets ?? 3, reps = o.reps ?? was?.reps ?? (rule === "double" ? 8 : 5);
  let reps_max = o.reps_max !== undefined ? o.reps_max : was && was.rule === rule ? was.reps_max : rule === "double" ? reps + 4 : null;
  if (rule === "531") [sets, reps, reps_max] = [3, 5, null];
  if (rule === "gzclp") [sets, reps, reps_max] = tier === 1 ? [...T1[0], null] : tier === 2 ? [...T2[0], null] : [...T3, null];
  if (reps_max !== null && reps_max < reps) throw new Error("The top of the rep range is below the bottom.");
  return {
    exercise: o.exercise ?? was!.exercise, sets, reps, reps_max, amrap: rule === "gzclp" ? tier !== 2 : rule === "531" ? true : o.amrap ?? was?.amrap ?? false,
    rule, tier, start_kg: o.start_kg !== undefined ? o.start_kg : was?.start_kg ?? null, one_rm: o.one_rm !== undefined ? o.one_rm : was?.one_rm ?? null,
    step_kg: o.step_kg !== undefined ? o.step_kg : was?.step_kg ?? null, rest_seconds: o.rest_seconds !== undefined ? o.rest_seconds : was?.rest_seconds ?? null,
    warmups: o.warmups ?? was?.warmups ?? false, superset: (o.superset ?? was?.superset ?? "").toUpperCase(), note: o.note ?? was?.note ?? "",
  };
}
function notTwice(day: string, exercise: string, except?: string) {
  const e = mustExercise(exercise);
  if (slotsOfDay(day).some(s => s.exercise === exercise && s.id !== except)) throw new Error(`${e.name} is on this day already.`);
  return e;
}
function insertSlot(day: string, f: Fields, s: Settings, position?: number) {
  const e = getExercise(f.exercise), id = newId("trsl");
  const at = position ?? ((db.prepare("SELECT MAX(position) p FROM training_slots WHERE day = ?").get(day) as { p: number | null }).p ?? -1) + 1;
  db.prepare(`INSERT INTO training_slots(id,day,position,exercise,sets,reps,reps_max,amrap,rule,tier,start_kg,one_rm,step_kg,rest_seconds,warmups,superset,note,state_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, day, at, f.exercise, f.sets, f.reps, f.reps_max, f.amrap ? 1 : 0, f.rule, f.tier, f.start_kg, f.one_rm, f.step_kg,
    f.rest_seconds, f.warmups ? 1 : 0, f.superset, f.note, JSON.stringify(freshState(f, e, s)));
  const sibling = siblingOf(id);
  if (sibling) saveState(id, mustSlot(sibling).state); // the same lift on another day: one state
  return id;
}

/* ---------- views ---------- */
type Brief = Pick<ExerciseLine, "id" | "name" | "equipment" | "primary" | "per_side" | "bodyweight" | "picture">;
const brief = (e: Exercise | null, id: string): Brief => e ? { id: e.id, name: e.name, equipment: e.equipment, primary: e.primary, per_side: e.per_side, bodyweight: e.bodyweight, picture: e.pictures[0] ?? null }
  : { id, name: "An exercise no longer in the library", equipment: null, primary: [], per_side: false, bodyweight: false, picture: null };
/** A slot as the desktop shows it: its settings, its state, and its next target with the reason. */
function slotView(slot: Slot, s: Settings) {
  const e = getExercise(slot.exercise), t = targets(ruleOf(slot, e, s), slot.state, rounder(e, s));
  return {
    id: slot.id, day: slot.day, position: slot.position, exercise: brief(e, slot.exercise), sets: slot.sets, reps: slot.reps, reps_max: slot.reps_max, amrap: slot.amrap,
    rule: slot.rule, rule_name: RULE_NAMES[slot.rule], tier: slot.tier, start_kg: slot.start_kg, one_rm: slot.one_rm, step_kg: slot.step_kg, rest_seconds: slot.rest_seconds,
    warmups: slot.warmups, superset: slot.superset, note: slot.note, state: slot.state, step: stepOf(slot, e, s), rest: slot.rest_seconds ?? s.rest_seconds,
    next: { what: t.what, why: t.why, sets: t.sets }, state_words: stateWords(slot),
  };
}
export type SlotView = ReturnType<typeof slotView>;
/** Where a rule stands, in words (5/3/1's week, GZCLP's stage, misses at this weight). */
function stateWords(slot: Slot) {
  const st = slot.state, kg = (n: number) => `${Math.round(n * 100) / 100} kg`;
  if (slot.rule === "531") return st.tm ? `Week ${st.week ?? 1} of the wave; training max ${kg(st.tm)}${st.wave_missed ? "; it goes back 10% after this wave" : ""}.` : "No training max yet.";
  if (slot.rule === "gzclp") {
    const stage = st.stage ?? 0;
    if (slot.tier === 3) return "Tier 3: 3 x 15 or more; more weight when the last set reaches 25.";
    if (slot.tier === 2) return `Tier 2: at ${T2[Math.min(stage, 2)].join(" x ")}${st.base10 ? `; last 3 x 10 at ${kg(st.base10)}` : ""}.`;
    return stage >= 3 ? "Tier 1: retest, a new heaviest set of 5." : `Tier 1: at ${T1[stage].join(" x ")}.`;
  }
  return st.misses ? `${st.misses} ${st.misses === 1 ? "session" : "sessions"} short of the target at this weight.` : "";
}
const workSets = (slot: Slot) => slot.rule === "531" ? 3 : slot.rule === "gzclp" ? (slot.tier === 1 ? T1[0][0] : 3) : slot.sets;
/** A day's length: 40 s a work set, 45 s a warm-up, and a rest after each round (a superset rests after the pair). */
function minutes(slots: Slot[], s: Settings) {
  let sec = 0;
  for (let i = 0; i < slots.length;) {
    const group = [slots[i]];
    while (slots[i].superset && slots[i + group.length]?.superset === slots[i].superset) group.push(slots[i + group.length]);
    i += group.length;
    for (const g of group) sec += workSets(g) * 40 + (g.warmups ? warmCount(g, s) * 45 : 0);
    sec += Math.max(...group.map(workSets)) * (group.at(-1)!.rest_seconds ?? s.rest_seconds);
  }
  return slots.length ? Math.max(5, Math.round(sec / 300) * 5) : 0;
}
function warmCount(slot: Slot, s: Settings) {
  const e = getExercise(slot.exercise), first = targets(ruleOf(slot, e, s), slot.state, rounder(e, s)).sets.find(t => t.kg !== null)?.kg;
  return first === undefined || first === null ? 3 : warmList(first, e, s).length;
}
const warmList = (first: number, e: Exercise | null, s: Settings): WarmSet[] =>
  warmups(first, { bar: isBarbell(e) ? s.bar_kg : null, round: rounder(e, s), jump: isBarbell(e) ? barJump(kitOf(s)) : (e && s.exercise_steps[e.id]) || s.step_kg });
/** Sets a week for each main muscle (a slot's work sets times how often its day comes round) and each day's length. */
function summaryOf(r: RoutineRow, days: { day: Day; slots: Slot[] }[], s: Settings) {
  const n = days.length, perWeek = r.per_week ?? n;
  const times = (d: Day) => r.schedule === "weekdays" ? d.weekdays.length : n ? perWeek / n : 0;
  const sets = new Map<string, number>();
  for (const { day, slots } of days) for (const slot of slots) for (const m of getExercise(slot.exercise)?.primary ?? []) sets.set(m, (sets.get(m) ?? 0) + workSets(slot) * times(day));
  const muscles = [...sets].map(([muscle, n2]) => ({ muscle, sets: Math.round(n2 * 10) / 10, light: n2 < LIGHT_SETS })).sort((a, b) => b.sets - a.sets || a.muscle.localeCompare(b.muscle));
  return {
    sessions_a_week: r.schedule === "weekdays" ? days.reduce((a, d) => a + d.day.weekdays.length, 0) : perWeek,
    muscles, days: days.map(({ day, slots }) => ({ id: day.id, name: day.name, minutes: minutes(slots, s), exercises: slots.length })),
    words: `Sets a week for each main muscle. Under about ${LIGHT_SETS} is marked light: general information, not advice.`,
  };
}
const line = (r: RoutineRow, days = daysOf(r.id)) => ({
  id: r.id, name: r.name, notes: r.notes, schedule: r.schedule, per_week: r.per_week, active: !!r.active, archived: !!r.archived_at, template: r.template,
  next_day: days[r.next_day % Math.max(1, days.length)]?.id ?? null,
  words: r.schedule === "weekdays" ? routineWords.weekdays(days) : routineWords.rotation(days.length, r.per_week),
  days: days.map(d => ({ id: d.id, name: d.name, weekdays: d.weekdays })),
  slots: days.reduce((n, d) => n + (db.prepare("SELECT COUNT(*) n FROM training_slots WHERE day = ?").get(d.id) as { n: number }).n, 0),
});
export type RoutineLine = ReturnType<typeof line>;
export function routineView(id: string) {
  ensureLibrary();
  const r = mustRoutine(id), s = trainingSettings(), days = daysOf(id).map(day => ({ day, slots: slotsOfDay(day.id) }));
  return {
    routine: line(r, days.map(d => d.day)),
    days: days.map(({ day, slots }) => ({ ...day, slots: slots.map(x => slotView(x, s)) })),
    summary: summaryOf(r, days, s),
  };
}
export type RoutineView = ReturnType<typeof routineView>;
export function listRoutines() {
  const rows = db.prepare("SELECT * FROM training_routines ORDER BY active DESC, archived_at IS NOT NULL, updated_at DESC").all() as RoutineRow[];
  return { routines: rows.map(r => line(r)), templates: TEMPLATES.map(t => ({ key: t.key, name: t.name, words: t.words, days: t.days.length })), rules: RULES.map(k => ({ key: k, name: RULE_NAMES[k], words: RULE_WORDS[k] })) };
}

/* ---------- making and changing routines ---------- */
const fromTemplate = (t: Template) => t.days.map(d => ({
  name: d.name, weekdays: d.weekdays,
  slots: d.slots.map(([exercise, sets, reps, reps_max, o]) => ({ exercise, sets, reps, reps_max, rule: o?.rule ?? t.rule, ...(o?.tier ? { tier: o.tier } : {}), amrap: o?.amrap, warmups: o?.warmups ?? false, superset: o?.superset ?? "" } as SlotInput)),
}));
/** A routine from a template (by its key or name) or from days and slots. The first routine becomes the active one. */
export function makeRoutine(input: unknown, now = new Date()) {
  ensureLibrary();
  const o = ROUTINE_INPUT.parse(input);
  const t = o.template ? TEMPLATES.find(x => x.key === o.template) ?? templateFor(o.template) : null;
  if (o.template && !t) throw new Error("No template has that name.");
  const days = o.days ?? (t ? fromTemplate(t) : []);
  for (const d of days) { const seen = new Set<string>(); for (const sl of d.slots ?? []) { const e = mustExercise(sl.exercise); if (seen.has(sl.exercise)) throw new Error(`${e.name} is on ${d.name} twice.`); seen.add(sl.exercise); fields(sl); } }
  const s = trainingSettings(), id = newId("trr"), at = now.toISOString();
  inSavepoint(() => {
    db.prepare("INSERT INTO training_routines(id,name,notes,schedule,per_week,next_day,today_json,template,active,archived_at,created_at,updated_at) VALUES(?,?,?,?,?,0,'{}',?,0,NULL,?,?)")
      .run(id, o.name ?? t?.name ?? "New routine", o.notes ?? "", o.schedule ?? t?.schedule ?? "rotation", o.per_week !== undefined ? o.per_week : t?.per_week ?? null, t?.key ?? "", at, at);
    days.forEach((d, i) => {
      const day = newId("trd");
      db.prepare("INSERT INTO training_days(id,routine,position,name,weekdays_json) VALUES(?,?,?,?,?)").run(day, id, i, d.name, JSON.stringify([...new Set(d.weekdays ?? [])].sort()));
      (d.slots ?? []).forEach((sl, j) => insertSlot(day, fields(sl), s, j));
    });
    if (o.active || !activeRow()) setActiveRow(id);
  });
  touched(id, now);
  return routineView(id);
}
function setActiveRow(id: string | null) {
  db.prepare("UPDATE training_routines SET active = 0 WHERE active = 1").run();
  if (id) db.prepare("UPDATE training_routines SET active = 1, archived_at = NULL WHERE id = ?").run(id);
}
/** Rename, notes, schedule, days' order, active, put away (archived) or back, a rotation's next day. */
export function patchRoutine(id: string, input: unknown, now = new Date()) {
  const r = mustRoutine(id), o = ROUTINE_PATCH.parse(input);
  inSavepoint(() => {
    for (const k of ["name", "notes", "schedule", "per_week"] as const) if (o[k] !== undefined) db.prepare(`UPDATE training_routines SET ${k} = ? WHERE id = ?`).run(o[k] as string | number | null, id);
    if (o.order) renumber("training_days", "routine", id, o.order);
    if (o.next_day) { const order = daysOf(id).map(d => d.id); if (!order.includes(o.next_day)) throw new Error("That day is not in this routine."); db.prepare("UPDATE training_routines SET next_day = ?, today_json = '{}' WHERE id = ?").run(order.indexOf(o.next_day), id); }
    if (o.archived === true) db.prepare("UPDATE training_routines SET archived_at = ?, active = 0 WHERE id = ?").run(now.toISOString(), id);
    if (o.archived === false) db.prepare("UPDATE training_routines SET archived_at = NULL WHERE id = ?").run(id);
    if (o.active === true) setActiveRow(id);
    if (o.active === false && r.active) setActiveRow(null);
  });
  touched(id, now);
  return routineView(id);
}
/** Put rows in the order given (any left out keep theirs, after). */
function renumber(table: "training_days" | "training_slots", parent: "routine" | "day", id: string, order: readonly string[]) {
  const have = (db.prepare(`SELECT id FROM ${table} WHERE ${parent} = ? ORDER BY position, rowid`).all(id) as { id: string }[]).map(r => r.id);
  const list = [...new Set([...order.filter(x => have.includes(x)), ...have])];
  list.forEach((x, i) => db.prepare(`UPDATE ${table} SET position = ? WHERE id = ?`).run(i, x));
}
export function setActive(id: string | null, now = new Date()) {
  if (id) mustRoutine(id);
  setActiveRow(id);
  if (id) touched(id, now); else changed("training");
  return id ? routineView(id) : null;
}
/** A copy to change: its days, slots and where each rule stands; not active. */
export function duplicateRoutine(id: string, now = new Date()) {
  const r = mustRoutine(id), copy = newId("trr"), at = now.toISOString();
  inSavepoint(() => {
    db.prepare("INSERT INTO training_routines(id,name,notes,schedule,per_week,next_day,today_json,template,active,archived_at,created_at,updated_at) VALUES(?,?,?,?,?,?,'{}',?,0,NULL,?,?)")
      .run(copy, `${r.name} (copy)`.slice(0, 80), r.notes, r.schedule, r.per_week, r.next_day, r.template, at, at);
    for (const d of daysOf(id)) {
      const day = newId("trd");
      db.prepare("INSERT INTO training_days(id,routine,position,name,weekdays_json) VALUES(?,?,?,?,?)").run(day, copy, d.position, d.name, JSON.stringify(d.weekdays));
      db.prepare(`INSERT INTO training_slots(id,day,position,exercise,sets,reps,reps_max,amrap,rule,tier,start_kg,one_rm,step_kg,rest_seconds,warmups,superset,note,state_json)
        SELECT 'trsl_' || lower(hex(randomblob(8))),?,position,exercise,sets,reps,reps_max,amrap,rule,tier,start_kg,one_rm,step_kg,rest_seconds,warmups,superset,note,state_json FROM training_slots WHERE day = ?`).run(day, d.id);
    }
  });
  touched(copy, now);
  return routineView(copy);
}
export function addDay(routine: string, input: unknown, now = new Date()) {
  mustRoutine(routine);
  const o = DAY_INPUT.parse(input), s = trainingSettings(), id = newId("trd");
  const at = ((db.prepare("SELECT MAX(position) p FROM training_days WHERE routine = ?").get(routine) as { p: number | null }).p ?? -1) + 1;
  inSavepoint(() => {
    db.prepare("INSERT INTO training_days(id,routine,position,name,weekdays_json) VALUES(?,?,?,?,?)").run(id, routine, at, o.name, JSON.stringify([...new Set(o.weekdays ?? [])].sort()));
    for (const sl of o.slots ?? []) { notTwice(id, sl.exercise); insertSlot(id, fields(sl), s); }
  });
  touched(routine, now);
  return routineView(routine);
}
export function patchDay(id: string, input: unknown, now = new Date()) {
  const d = mustDay(id), o = DAY_PATCH.parse(input);
  if (o.name !== undefined) db.prepare("UPDATE training_days SET name = ? WHERE id = ?").run(o.name, id);
  if (o.weekdays !== undefined) db.prepare("UPDATE training_days SET weekdays_json = ? WHERE id = ?").run(JSON.stringify([...new Set(o.weekdays)].sort()), id);
  if (o.order) renumber("training_slots", "day", id, o.order);
  touched(d.routine, now);
  return routineView(d.routine);
}
export function deleteDay(id: string, now = new Date()) {
  const d = mustDay(id);
  db.prepare("DELETE FROM training_days WHERE id = ?").run(id);
  renumber("training_days", "routine", d.routine, []);
  touched(d.routine, now);
  return routineView(d.routine);
}
export function addSlot(day: string, input: unknown, now = new Date()) {
  const d = mustDay(day), o = SLOT_INPUT.parse(input);
  notTwice(day, o.exercise);
  insertSlot(day, fields(o), trainingSettings());
  touched(d.routine, now);
  return routineView(d.routine);
}
/** Change a slot. A new exercise, rule or tier starts its rule again; a new start weight or one-rep max is his override;
 * anything else (sets, reps, rest, warm-ups, superset, note) keeps where the rule stands. */
export function patchSlot(id: string, input: unknown, now = new Date()) {
  const was = mustSlot(id), o = SLOT_PATCH.parse(input), s = trainingSettings();
  if (o.exercise && o.exercise !== was.exercise) notTwice(was.day, o.exercise, id);
  const f = fields(o, was), e = getExercise(f.exercise);
  db.prepare(`UPDATE training_slots SET exercise=?,sets=?,reps=?,reps_max=?,amrap=?,rule=?,tier=?,start_kg=?,one_rm=?,step_kg=?,rest_seconds=?,warmups=?,superset=?,note=? WHERE id=?`)
    .run(f.exercise, f.sets, f.reps, f.reps_max, f.amrap ? 1 : 0, f.rule, f.tier, f.start_kg, f.one_rm, f.step_kg, f.rest_seconds, f.warmups ? 1 : 0, f.superset, f.note, id);
  const round = rounder(e, s);
  if (f.exercise !== was.exercise || f.rule !== was.rule || f.tier !== was.tier) {
    const sibling = siblingOf(id), st = sibling ? mustSlot(sibling).state : freshState(f, e, s);
    const words = f.exercise !== was.exercise ? PROG.changed(e?.name ?? f.exercise) : `Now ${RULE_NAMES[f.rule]}: it starts again.`;
    saveState(id, st); logSlot(id, "change", was.state, st, words, null, now);
  } else if (f.rule === "531" && o.one_rm !== undefined && f.one_rm !== was.one_rm) {
    const a = override(f, was.state, { tm: f.one_rm === null ? null : f.one_rm * 0.9 }, round);
    saveState(id, a.state); logSlot(id, "override", was.state, a.state, a.words, null, now);
  } else if (f.rule !== "531" && o.start_kg !== undefined && f.start_kg !== was.start_kg) {
    const a = override(f, was.state, { kg: f.start_kg }, round);
    saveState(id, a.state); logSlot(id, "override", was.state, a.state, a.words, null, now);
  } else if (f.sets !== was.sets || f.reps !== was.reps || f.reps_max !== was.reps_max) saveState(id, { ...was.state, reps: undefined });
  const routine = routineOfSlot(was);
  touched(routine, now);
  return routineView(routine);
}
export function deleteSlot(id: string, now = new Date()) {
  const slot = mustSlot(id), routine = routineOfSlot(slot);
  db.prepare("DELETE FROM training_slots WHERE id = ?").run(id);
  renumber("training_slots", "day", slot.day, []);
  touched(routine, now);
  return routineView(routine);
}
/** His own figure for a slot's next target (kg, or a 5/3/1 training max) — it becomes the new base — or start again. */
export function setSlotState(id: string, input: unknown, now = new Date()) {
  const o = z.object({ kg: z.number().min(0).max(1000).nullable().optional(), tm: z.number().min(0).max(1000).nullable().optional(), reset: z.literal(true).optional() }).strict().parse(input);
  const slot = mustSlot(id), e = getExercise(slot.exercise), s = trainingSettings();
  if (o.reset) {
    const st = freshState(slot, e, s);
    saveState(id, st); logSlot(id, "reset", slot.state, st, PROG.reset, null, now);
  } else {
    if (o.kg === undefined && o.tm === undefined) throw new Error("Give a weight or a training max.");
    const a = override(slot, slot.state, o, rounder(e, s));
    saveState(id, a.state); logSlot(id, "override", slot.state, a.state, a.words, null, now);
  }
  touched(routineOfSlot(slot), now);
  return { slot: slotView(mustSlot(id), s), log: slotLog(id) };
}

/* ---------- today ---------- */
type Today = { day?: string; skip?: boolean; pick?: string };
const todayOf = (r: RoutineRow, day: string): Today => { const t = JSON.parse(r.today_json) as Today; return t.day === day ? t : {}; };
export type PlanSlot = {
  slot: string; exercise: Brief; what: string; why: string; rule: RuleName; rule_name: string; sets: Target[]; warmups: WarmSet[];
  rest: number; superset: string; loading: { kg: number; words: string }[]; note: string;
};
function planSlot(slot: Slot, e: Exercise, s: Settings): PlanSlot {
  const t = targets(ruleOf(slot, e, s), slot.state, rounder(e, s)), first = t.sets.find(x => x.kg !== null)?.kg ?? null;
  const weights = [...new Set(t.sets.map(x => x.kg).filter((kg): kg is number => kg !== null))];
  return {
    slot: slot.id, exercise: brief(e, e.id), what: t.what, why: t.why, rule: slot.rule, rule_name: RULE_NAMES[slot.rule], sets: t.sets,
    warmups: slot.warmups && first !== null ? warmList(first, e, s) : [], rest: slot.rest_seconds ?? s.rest_seconds, superset: slot.superset, note: slot.note,
    loading: isBarbell(e) ? weights.map(kg => ({ kg, words: loadWords(loadBar(kg, kitOf(s))) })) : [],
  };
}
export const planSlots = (day: Day, s = trainingSettings()) => slotsOfDay(day.id).flatMap(slot => { const e = getExercise(slot.exercise); return e ? [planSlot(slot, e, s)] : []; });
export type TodayPlan = {
  routine: { id: string; name: string } | null; state: "ready" | "open" | "done" | "skipped" | "rest" | "empty" | "none"; words: string;
  day: { id: string; name: string; index: number; count: number } | null; next: string | null; days: { id: string; name: string }[]; slots: PlanSlot[];
};
/** What today's workout is, with every target and its reason: the active routine's day for today (a rotation's next day,
 * or the day set for this weekday), or the day he picked; done, skipped, a rest day or in progress said plainly. */
export function todayPlan(now = new Date()): TodayPlan {
  ensureLibrary();
  const r = activeRow();
  if (!r) return { routine: null, state: "none", words: routineWords.none, day: null, next: null, days: [], slots: [] };
  const days = daysOf(r.id), n = days.length, base = { routine: { id: r.id, name: r.name }, days: days.map(d => ({ id: d.id, name: d.name })) };
  if (!n) return { ...base, state: "empty", words: routineWords.empty, day: null, next: null, slots: [] };
  const today = localDay(now), t = todayOf(r, today), s = trainingSettings();
  const at = (d: Day) => ({ id: d.id, name: d.name, index: days.indexOf(d) + 1, count: n });
  const next = () => {
    if (r.schedule === "rotation") return days[r.next_day % n].name;
    for (let i = 1; i <= 7; i++) { const wd = weekdayOf(addDays(today, i)), d = days.find(x => x.weekdays.includes(wd)); if (d) return routineWords.on(d.name, wd); }
    return null;
  };
  const mine = (db.prepare("SELECT id, state, routine_ref FROM training_sessions WHERE local_day = ? ORDER BY started_at DESC").all(today) as { id: string; state: string; routine_ref: string | null }[])
    .filter(x => days.some(d => d.id === x.routine_ref));
  const ready = (d: Day): TodayPlan => ({ ...base, state: "ready", words: routineWords.ready(d.name, days.indexOf(d) + 1, n), day: at(d), next: null, slots: planSlots(d, s) });
  const open = mine.find(x => x.state === "open");
  if (open) { const d = days.find(x => x.id === open.routine_ref)!; return { ...base, state: "open", words: routineWords.open(d.name), day: at(d), next: null, slots: planSlots(d, s) }; }
  const picked = t.pick ? days.find(x => x.id === t.pick) : undefined;
  if (picked) return ready(picked);
  const done = mine.find(x => x.state === "done");
  if (done) { const d = days.find(x => x.id === done.routine_ref)!, after = next(); return { ...base, state: "done", words: routineWords.done(d.name, after), day: at(d), next: after, slots: [] }; }
  if (t.skip) { const after = next(); return { ...base, state: "skipped", words: routineWords.skipped(after), day: null, next: after, slots: [] }; }
  const d = r.schedule === "rotation" ? days[r.next_day % n] : days.find(x => x.weekdays.includes(weekdayOf(today)));
  if (!d) { const after = next(); return { ...base, state: "rest", words: routineWords.rest(after), day: null, next: after, slots: [] }; }
  return ready(d);
}
/** Not training today: a rotation moves on to the day after (it comes up next time he trains). */
export function skipToday(now = new Date()) {
  const r = activeRow();
  if (!r) throw new Error(routineWords.none);
  const p = todayPlan(now), today = localDay(now);
  if (p.state === "open") throw new Error("A workout from this routine is open. Finish it first, or delete it.");
  if (r.schedule === "rotation" && p.state === "ready" && !todayOf(r, today).pick) db.prepare("UPDATE training_routines SET next_day = ? WHERE id = ?").run((r.next_day + 1) % Math.max(1, daysOf(r.id).length), r.id);
  db.prepare("UPDATE training_routines SET today_json = ? WHERE id = ?").run(JSON.stringify({ day: today, skip: true }), r.id);
  touched(r.id, now);
  return todayPlan(now);
}
/** Another day of the active routine for today (swapping days on the day). */
export function pickDay(dayId: string, now = new Date()) {
  const r = activeRow(), d = mustDay(dayId);
  if (!r || d.routine !== r.id) throw new Error("Pick a day of the routine you are on.");
  db.prepare("UPDATE training_routines SET today_json = ? WHERE id = ?").run(JSON.stringify({ day: localDay(now), pick: dayId }), r.id);
  touched(r.id, now);
  return todayPlan(now);
}
const START = z.object({ day: z.string().regex(DAY_ID).optional(), free: z.boolean().optional(), name: z.string().trim().max(120).optional() }).strict();
/** Start today's workout from the routine (or the day given): each slot's warm-ups and work sets laid out with their
 * targets, to tick. free: a workout without the routine. A workout already open today carries on. */
export function startDay(input: unknown = {}, now = new Date()): { view: SessionView; started: boolean } {
  const o = START.parse(input);
  if (o.free) return startSession(o.name ? { name: o.name } : {}, now);
  const open = openSession();
  if (open && open.local_day === localDay(now)) return { view: sessionView(open.id, now), started: false };
  let day: Day;
  if (o.day) day = mustDay(o.day);
  else {
    const p = todayPlan(now);
    if (p.state !== "ready" || !p.day) throw new Error(p.state === "none" ? routineWords.none : p.state === "done" ? "Today's workout is done. Pick a day to do another, or start a free workout." : "No day is set for today. Pick one, or start a free workout.");
    day = mustDay(p.day.id);
  }
  const { view, started } = startSession({ name: o.name ?? day.name }, now);
  if (!started) return { view, started };
  const sid = view.session.id, s = trainingSettings();
  db.prepare("UPDATE training_sessions SET routine_ref = ? WHERE id = ?").run(day.id, sid);
  planSlots(day, s).forEach((p, i) => {
    for (const w of p.warmups) addSet(sid, { exercise: p.exercise.id, kind: "warmup", kg: w.kg, reps: w.reps }, now);
    for (const t of p.sets) addSet(sid, { exercise: p.exercise.id, kind: "work", kg: t.kg ?? (p.exercise.bodyweight ? null : isBarbell(p.exercise) ? s.bar_kg : null), reps: t.reps }, now);
    addPlan(sid, p.slot, p.exercise.id, i, info(p, day.name));
  });
  changed("training");
  return { view: sessionView(sid, now), started: true };
}
const info = (p: PlanSlot, day: string, swapped: string | null = null): PlanInfo => ({
  slot: p.slot, day, what: p.what, why: p.why, rule: p.rule, rule_name: p.rule_name, targets: p.sets, warmups: p.warmups, rest: p.rest, superset: p.superset,
  barbell: isBarbell(p.exercise), note: p.note, swapped_from: swapped,
});
/** Exercises with the same main muscle, to swap in: the ones he uses first, then the same equipment, then those with
 * pictures (the common lifts), then A to Z. */
export function alternatives(id: string): ExerciseLine[] {
  const e = mustExercise(id), main = e.primary[0];
  if (!main) return [];
  const rank = (x: ExerciseLine) => [-x.uses, x.equipment === e.equipment ? 0 : 1, x.picture ? 0 : 1] as const;
  return listExercises({ muscle: main, limit: 1000 }).filter(x => x.id !== id && x.primary[0] === main && x.kind === e.kind)
    .sort((a, b) => { const ra = rank(a), rb = rank(b); return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2] || a.name.localeCompare(b.name); }).slice(0, 40);
}
const SWAP = z.object({ from: z.string().regex(EXERCISE_ID), to: z.string().regex(EXERCISE_ID), routine: z.boolean().optional() }).strict();
/** Swap an exercise in the open workout for another. For today only, the routine stays as it was (its slot's target
 * waits for next time); routine: true changes the routine too, and the slot starts its rule again on the new one. */
export function swapToday(sessionId: string, input: unknown, now = new Date()) {
  const o = SWAP.parse(input), session = mustSession(sessionId), to = mustExercise(o.to), s = trainingSettings();
  if (session.state !== "open") throw new Error("Swap an exercise in a workout that is open.");
  const rows = db.prepare("SELECT id, kind, reps, done_at FROM training_sets WHERE session = ? AND exercise = ? ORDER BY position, rowid").all(sessionId, o.from) as { id: string; kind: string; reps: number | null; done_at: string | null }[];
  if (!rows.length) throw new Error("That exercise is not in this workout.");
  if (o.from === o.to) return sessionView(sessionId, now);
  if (rows.some(r => r.done_at)) throw new Error("Some of its sets are ticked already. Add the other exercise instead.");
  if (db.prepare("SELECT 1 FROM training_sets WHERE session = ? AND exercise = ?").get(sessionId, o.to)) throw new Error(`${to.name} is in this workout already.`);
  const plan = planRows(sessionId).find(p => p.exercise === o.from), from = getExercise(o.from);
  let laid: PlanSlot | null = null;
  inSavepoint(() => {
    if (o.routine && plan) {
      const slot = mustSlot(plan.slot);
      patchSlot(slot.id, { exercise: o.to }, now);
      laid = planSlot(mustSlot(slot.id), to, s);
    }
    const h = to.bodyweight ? null : history(to.id), kg = to.bodyweight ? null : h?.last !== undefined ? rounder(to, s)(h.last) : isBarbell(to) ? s.bar_kg : null;
    db.prepare("DELETE FROM training_sets WHERE session = ? AND exercise = ? AND kind = 'warmup'").run(sessionId, o.from);
    rows.filter(r => r.kind !== "warmup").forEach((r, i) => {
      const t = (laid as PlanSlot | null)?.sets[i];
      db.prepare("UPDATE training_sets SET exercise = ?, kg = ?, reps = ? WHERE id = ?").run(o.to, t ? t.kg ?? kg : kg, t ? t.reps : r.reps, r.id);
    });
    if (plan) {
      const was = JSON.parse(plan.info_json) as PlanInfo;
      const next: PlanInfo = laid ? info(laid, was.day) : { ...was, why: PROG.swapped, targets: was.targets.map(t => ({ ...t, kg })), warmups: [], barbell: isBarbell(to), swapped_from: from?.name ?? o.from };
      addPlan(sessionId, plan.slot, o.to, plan.position, next);
    }
  });
  changed("training");
  return sessionView(sessionId, now);
}

/* ---------- the Programmes page ---------- */
/** Each lift in the active routine: its rule, where it stands, its next target, and the history of its changes. */
export function programmes() {
  ensureLibrary();
  const r = activeRow(), rules = RULES.map(k => ({ key: k, name: RULE_NAMES[k], words: RULE_WORDS[k] }));
  if (!r) return { routine: null, words: routineWords.none, rules, slots: [] as (SlotView & { day_name: string; log: LogEntry[] })[] };
  const s = trainingSettings();
  const slots = daysOf(r.id).flatMap(d => slotsOfDay(d.id).map(slot => ({ ...slotView(slot, s), day_name: d.name, log: slotLog(slot.id, 20) })));
  return { routine: line(r), words: "", rules, slots };
}

/* ---------- for the bots: by name ---------- */
/** The routine he names (the active one when he names none). */
export function findRoutine(words?: string): RoutineRow | null {
  const rows = db.prepare("SELECT * FROM training_routines WHERE archived_at IS NULL ORDER BY active DESC, updated_at DESC").all() as RoutineRow[];
  if (!words?.trim()) return rows.find(r => r.active) ?? null;
  const q = plain(words), exact = rows.find(r => plain(r.name) === q);
  if (exact) return exact;
  const some = rows.filter(r => plain(r.name).includes(q) || q.includes(plain(r.name)));
  return some.length === 1 ? some[0] : null;
}
/** A day of a routine by its name ("push", "day b") or its number ("day 2", "2"). */
export function findDay(routine: string, words: string): Day | null {
  const days = daysOf(routine), q = plain(words);
  const exact = days.find(d => plain(d.name) === q);
  if (exact) return exact;
  const num = /^(?:day )?(\d{1,2})$/.exec(q);
  if (num) return days[Number(num[1]) - 1] ?? null;
  const some = days.filter(d => plain(d.name).includes(q) || q.includes(plain(d.name)));
  return some.length === 1 ? some[0] : null;
}
/** The slot on a day (or anywhere in the routine) whose exercise he names. */
export function findSlot(routine: string, words: string, day?: Day | null): Slot | null {
  const slots = (day ? [day] : daysOf(routine)).flatMap(d => slotsOfDay(d.id));
  const f = findExercise(words), byId = f.best ? slots.filter(x => x.exercise === f.best!.id) : [];
  if (byId.length === 1) return byId[0];
  const q = plain(words), named = slots.filter(x => plain(getExercise(x.exercise)?.name ?? "").includes(q));
  return named.length === 1 ? named[0] : null;
}
export const routineRow = (id: string) => mustRoutine(id);
export { getSlot, ROUTINE_ID };
