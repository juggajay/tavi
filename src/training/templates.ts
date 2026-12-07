// Routines he can start from and then change: each a set of days and slots built from the rules in progress.ts. The
// programmes are the publicly described ones (no code copied from any app). Every exercise is a library id; the unit
// test checks each is there, and any can be swapped for another of the same main muscle.
import type { RuleName } from "./progress.js";

/** exercise, sets, reps (or the bottom of a range), top of the range, and anything else for the slot. */
export type TemplateSlot = [string, number, number, number | null, { rule?: RuleName; tier?: 1 | 2 | 3; amrap?: boolean; warmups?: boolean; superset?: string }?];
export type Template = {
  key: string; name: string; words: string; names: string[];
  schedule: "rotation" | "weekdays"; per_week: number | null; rule: RuleName;
  days: { name: string; weekdays?: number[]; slots: TemplateSlot[] }[];
};

const SQUAT = "barbell-squat", BENCH = "barbell-bench-press-medium-grip", OHP = "standing-military-press", DEAD = "barbell-deadlift",
  ROW = "bent-over-barbell-row", PULLUP = "pullups", CHIN = "chin-up", PULLDOWN = "wide-grip-lat-pulldown", CABLE_ROW = "seated-cable-rows",
  RDL = "romanian-deadlift", LEG_PRESS = "leg-press", LEG_CURL = "lying-leg-curls", LEG_EXT = "leg-extensions", CALF = "standing-calf-raises",
  INCLINE_DB = "incline-dumbbell-press", DB_PRESS = "dumbbell-shoulder-press", RAISE = "side-lateral-raise", PUSHDOWN = "triceps-pushdown",
  CURL = "barbell-curl", HAMMER = "hammer-curls", FACE = "face-pull", DIPS = "dips-triceps-version", DB_ROW = "one-arm-dumbbell-row",
  SPLIT = "split-squat-with-dumbbells", LEG_RAISE = "hanging-leg-raise", CRUNCH = "cable-crunch";
const W = { warmups: true };
const MON = 1, TUE = 2, WED = 3, THU = 4, FRI = 5, SAT = 6;

const push: TemplateSlot[] = [[BENCH, 3, 6, 10, W], [OHP, 3, 6, 10, W], [INCLINE_DB, 3, 8, 12], [RAISE, 3, 12, 15], [PUSHDOWN, 3, 10, 15]];
const pull: TemplateSlot[] = [[ROW, 3, 6, 10, W], [PULLDOWN, 3, 8, 12], [CABLE_ROW, 3, 8, 12], [FACE, 3, 12, 15], [CURL, 3, 10, 15]];
const legs: TemplateSlot[] = [[SQUAT, 3, 6, 10, W], [RDL, 3, 8, 12, W], [LEG_PRESS, 3, 10, 15], [LEG_CURL, 3, 10, 15], [CALF, 3, 10, 15]];

export const TEMPLATES: Template[] = [
  {
    key: "full-body-3", name: "Full body, 3 days", names: ["full body", "fullbody", "full body 3", "3 day full body", "beginner"],
    words: "Two workouts in turn, three times a week: squat every time, bench and overhead press taking turns, rows and deadlifts taking turns. Linear progression: every session all sets reach the reps, the weight goes up.",
    schedule: "rotation", per_week: 3, rule: "linear",
    days: [
      { name: "Day A", slots: [[SQUAT, 3, 5, null, W], [BENCH, 3, 5, null, W], [ROW, 3, 5, null, W]] },
      { name: "Day B", slots: [[SQUAT, 3, 5, null, W], [OHP, 3, 5, null, W], [DEAD, 1, 5, null, W]] },
    ],
  },
  {
    key: "upper-lower-4", name: "Upper / Lower, 4 days", names: ["upper lower", "upper and lower", "upper lower 4", "upper/lower"],
    words: "Upper body Monday and Thursday, lower body Tuesday and Friday. Double progression: work in the rep range at one weight; when every set reaches the top, the weight goes up.",
    schedule: "weekdays", per_week: null, rule: "double",
    days: [
      { name: "Upper A", weekdays: [MON], slots: [[BENCH, 3, 6, 10, W], [ROW, 3, 6, 10, W], [DB_PRESS, 3, 8, 12], [PULLDOWN, 3, 8, 12], [CURL, 2, 10, 15, { superset: "A" }], [PUSHDOWN, 2, 10, 15, { superset: "A" }]] },
      { name: "Lower A", weekdays: [TUE], slots: [[SQUAT, 3, 6, 10, W], [RDL, 3, 8, 12, W], [LEG_PRESS, 3, 10, 15], [LEG_CURL, 3, 10, 15], [CALF, 3, 10, 15]] },
      { name: "Upper B", weekdays: [THU], slots: [[OHP, 3, 6, 10, W], [PULLUP, 3, 6, 10], [INCLINE_DB, 3, 8, 12], [CABLE_ROW, 3, 8, 12], [RAISE, 3, 12, 15, { superset: "A" }], [HAMMER, 2, 10, 15, { superset: "A" }]] },
      { name: "Lower B", weekdays: [FRI], slots: [[DEAD, 3, 5, 8, W], [SPLIT, 3, 8, 12], [LEG_EXT, 3, 10, 15], [LEG_CURL, 3, 10, 15], [CALF, 3, 10, 15]] },
    ],
  },
  {
    key: "ppl-3", name: "Push / Pull / Legs, 3 days", names: ["push pull legs", "ppl", "push pull legs 3", "ppl 3"],
    words: "Push Monday, pull Wednesday, legs Friday. Double progression in each exercise's rep range.",
    schedule: "weekdays", per_week: null, rule: "double",
    days: [{ name: "Push", weekdays: [MON], slots: push }, { name: "Pull", weekdays: [WED], slots: pull }, { name: "Legs", weekdays: [FRI], slots: legs }],
  },
  {
    key: "ppl-6", name: "Push / Pull / Legs, 6 days", names: ["push pull legs 6", "ppl 6", "push pull legs six", "6 day ppl"],
    words: "Push, pull and legs twice a week, Monday to Saturday. Double progression in each exercise's rep range.",
    schedule: "weekdays", per_week: null, rule: "double",
    days: [{ name: "Push", weekdays: [MON, THU], slots: push }, { name: "Pull", weekdays: [TUE, FRI], slots: pull }, { name: "Legs", weekdays: [WED, SAT], slots: legs }],
  },
  {
    key: "531-4", name: "5/3/1, 4 days", names: ["531", "5 3 1", "five three one", "wendler", "531 4"],
    words: "One main lift a day (press, deadlift, bench, squat) on the 5/3/1 wave from a training max of 90% of your one-rep max, with simple assistance in a rep range. The training max goes up after each four-week wave.",
    schedule: "weekdays", per_week: null, rule: "531",
    days: [
      { name: "Press", weekdays: [MON], slots: [[OHP, 3, 5, null, { rule: "531", warmups: true }], [CHIN, 3, 6, 10, { rule: "double" }], [DIPS, 3, 8, 12, { rule: "double" }]] },
      { name: "Deadlift", weekdays: [TUE], slots: [[DEAD, 3, 5, null, { rule: "531", warmups: true }], [LEG_CURL, 3, 10, 15, { rule: "double" }], [LEG_RAISE, 3, 10, 15, { rule: "double" }]] },
      { name: "Bench", weekdays: [THU], slots: [[BENCH, 3, 5, null, { rule: "531", warmups: true }], [DB_ROW, 3, 8, 12, { rule: "double" }], [PUSHDOWN, 3, 10, 15, { rule: "double" }]] },
      { name: "Squat", weekdays: [FRI], slots: [[SQUAT, 3, 5, null, { rule: "531", warmups: true }], [LEG_PRESS, 3, 10, 15, { rule: "double" }], [CRUNCH, 3, 10, 15, { rule: "double" }]] },
    ],
  },
  {
    key: "gzclp-4", name: "GZCLP, 4 days", names: ["gzclp", "gzcl", "gzclp 4"],
    words: "Four workouts in turn, about three a week: a heavy tier 1 lift, a tier 2 lift in sets of 10 and a light tier 3 exercise. A missed session steps down the sets and reps before the weight changes.",
    schedule: "rotation", per_week: 3, rule: "gzclp",
    days: [
      { name: "Day 1", slots: [[SQUAT, 5, 3, null, { tier: 1, warmups: true }], [BENCH, 3, 10, null, { tier: 2 }], [PULLDOWN, 3, 15, null, { tier: 3 }]] },
      { name: "Day 2", slots: [[OHP, 5, 3, null, { tier: 1, warmups: true }], [DEAD, 3, 10, null, { tier: 2 }], [DB_ROW, 3, 15, null, { tier: 3 }]] },
      { name: "Day 3", slots: [[BENCH, 5, 3, null, { tier: 1, warmups: true }], [SQUAT, 3, 10, null, { tier: 2 }], [PULLDOWN, 3, 15, null, { tier: 3 }]] },
      { name: "Day 4", slots: [[DEAD, 5, 3, null, { tier: 1, warmups: true }], [OHP, 3, 10, null, { tier: 2 }], [DB_ROW, 3, 15, null, { tier: 3 }]] },
    ],
  },
];

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** The template he means, from its key, its name or the words he says for it; null when none is clear. */
export function templateFor(words: string): Template | null {
  const q = plain(words);
  if (!q) return null;
  const exact = TEMPLATES.find(t => t.key === words || plain(t.name) === q || t.names.includes(q));
  if (exact) return exact;
  const six = /\b(6|six)\b/.test(q);
  const hits = TEMPLATES.filter(t => t.names.some(n => q.includes(n) || n.includes(q)));
  const ppl = hits.find(t => t.key === (six ? "ppl-6" : "ppl-3"));
  return ppl ?? (hits.length === 1 ? hits[0] : null);
}
