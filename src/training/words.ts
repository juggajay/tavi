// Every sentence the gym says, in one place so it is easy to review. Made in code from stored figures, never by a model;
// no judgments of his training, his body or his health, and nothing about injuries.
import type { Best, SetRow } from "./shape.js";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const num = (n: number) => String(Math.round(n * 100) / 100);

/** "80 x 5, 5, 4" (sets in a row at the same weight share it), "85 x 3, 80 x 5", "bodyweight x 12, 10", "60 s", "500 m". */
export function setsWords(sets: readonly Pick<SetRow, "kind" | "kg" | "reps" | "seconds" | "metres">[]) {
  const work = sets.some(s => s.kind !== "warmup") ? sets.filter(s => s.kind !== "warmup") : sets;
  const groups: string[] = [];
  let prev: string | null = null, run: string[] = [];
  const flush = () => { if (run.length) groups.push(prev === "" ? run.join(", ") : `${prev} x ${run.join(", ")}`); run = []; };
  for (const s of work) {
    const head = s.reps === null ? "" : s.kg === null ? "bodyweight" : num(s.kg);
    const tail = s.reps !== null ? String(s.reps) : s.seconds !== null ? `${s.seconds} s` : s.metres !== null ? `${num(s.metres)} m` : s.kg !== null ? `${num(s.kg)} kg` : "done";
    if (head !== prev) { flush(); prev = head; }
    run.push(tail);
  }
  flush();
  return groups.join(", ");
}
export const lastWords = (words: string) => `Last: ${words}`;
export function bestWords(b: Omit<Best, "words">) {
  if (b.kind === "weight") return `New best: heaviest, ${num(b.value)} kg.`;
  if (b.kind === "e1rm") return `New best: estimated max ${num(b.value)} kg.`;
  return b.kg === null ? `New best: ${plural(b.value, "rep")}.` : `New best: ${plural(b.value, "rep")} at ${num(b.kg)} kg.`;
}
/** The day's line: "Trained 52 min: 5 exercises, 18 sets." */
export function dayWords(o: { minutes: number | null; exercises: number; sets: number; open: boolean }) {
  const what = `${plural(o.exercises, "exercise")}, ${plural(o.sets, "set")}`;
  if (o.open) return `Training now: ${what} so far.`;
  return o.minutes ? `Trained ${o.minutes} min: ${what}.` : `Trained: ${what}.`;
}
export const EMPTY_FINISH = "Nothing was ticked, so this workout was not kept.";

/* ---------- routines and progression (track E): the rules' sentences, made from figures worked out in code ---------- */
const kgw = (n: number) => `${num(n)} kg`;
/** Why a target is what it is, and what changes next time: one plain sentence each. Nothing scolds. */
export const PROG = {
  notDone: "Not done this time: the same target next time.",
  noWeight: "No weight was entered: enter what you lift next time and it becomes the start.",
  findIt: "First time: enter what you lift and it becomes the start.",
  bodyweight: "Bodyweight: aim for the reps.",
  startAt: (kg: number) => `Start: ${kgw(kg)}.`,
  started: (kg: number) => `Started at ${kgw(kg)}: that is the base from now on.`,
  up: (reps: number, by: number, kg: number) => `All sets hit ${reps}: up ${kgw(by)} to ${kgw(kg)}.`,
  miss: (kg: number | null) => kg === null ? "Missed the target on a set: the same again next time." : `Missed the target on a set: ${kgw(kg)} again next time.`,
  under: (lo: number, kg: number | null) => kg === null ? `A set fell under ${lo}: the same again next time.` : `A set fell under ${lo}: ${kgw(kg)} again next time.`,
  backoff: (kg: number) => `Missed reps three sessions running: back 10% to ${kgw(kg)}.`,
  range: (kg: number | null, top: number) => kg === null ? `In the range: aim for a rep more, up to ${top}.` : `In the range at ${kgw(kg)}: same weight, aim for a rep more, up to ${top}.`,
  topBodyweight: (reps: number) => `All sets hit ${reps}: add weight or a harder version when you want to.`,
  same: (kg: number) => `Same weight next time: ${kgw(kg)}.`,
  sameBodyweight: "The same again next time.",
  noTm: "No training max yet: enter a one-rep max on the PC, or do your sets and it is worked out from your best one.",
  tmIs: (tm: number) => `Training max ${kgw(tm)}.`,
  tmSet: (tm: number, best: number) => `Training max set at ${kgw(tm)}: 90% of an estimated ${kgw(best)}.`,
  tmBy: (tm: number) => `Training max set by you: ${kgw(tm)}.`,
  weekDone: (week: number) => week === 3 ? "Week 3 done: the easy week next." : `Week ${week} done: week ${week + 1} next.`,
  week3Missed: "Week 3's top set missed its 1 rep: the easy week next, then the training max goes back 10%.",
  waveUp: (by: number, tm: number) => `Wave done: training max up ${kgw(by)} to ${kgw(tm)}.`,
  waveBack: (tm: number) => `Wave done: training max back 10% to ${kgw(tm)}.`,
  stepDown: (n: number, r: number, n2: number, r2: number, kg: number | null) => `Missed reps at ${n} x ${r}: next time ${n2} x ${r2}${kg === null ? "" : ` at ${kgw(kg)}`}.`,
  toRetest: "Missed reps at 10 x 1: next time, work up to a new heaviest set of 5.",
  noFive: "No set of 5 was logged: the retest again next time.",
  retested: (best: number, kg: number) => `New 5-rep best ${kgw(best)}: 5 x 3 again from ${kgw(kg)} (85%).`,
  t2Restart: (kg: number, by: number) => `Missed reps at 3 x 6: 3 x 10 again at ${kgw(kg)}, ${kgw(by)} over your last 3 x 10.`,
  t3Up: (by: number, kg: number) => `Last set hit 25: up ${kgw(by)} to ${kgw(kg)}.`,
  t3Same: (last: number, kg: number | null) => kg === null ? `Last set ${last} of 25: the same again next time.` : `Last set ${last} of 25: ${kgw(kg)} again next time.`,
  setBy: (kg: number) => `Set by you: ${kgw(kg)}.`,
  fromLast: (kg: number) => `From your last time: ${kgw(kg)}.`,
  tmFromRecord: (tm: number, best: number) => `Training max ${kgw(tm)}: 90% of your best estimated ${kgw(best)}.`,
  changed: (name: string) => `Changed to ${name}: it starts again.`,
  reset: "Started again from the slot's start weight.",
  swapped: "Swapped for today: this slot's target is unchanged.",
  /** A finished workout's sets changed on the desktop: its rule ran again from the state before it. */
  recalculated: (line: string) => `Worked out again: ${line}`,
  recalculatedNone: (name: string) => `Worked out again: ${name}: no work sets ticked now, so its target is as it was before this workout.`,
  notRecalculated: (name: string) => `${name}: not worked out again, as a later workout or change has moved its target since. History stays as it was.`,
};
/** Each rule's name, and what it does in plain words (the desktop's Programmes page and the bots read these). */
export const RULE_NAMES = { none: "Same weight", linear: "Linear", double: "Double progression", "531": "5/3/1", gzclp: "GZCLP" } as const;
export const RULE_WORDS = {
  none: "Repeats the last weight.",
  linear: "Every session all sets reach the reps: the weight goes up a step. A miss: the same weight again. Three misses running: back 10%.",
  double: "Work in the rep range at one weight; when every set reaches the top, the weight goes up a step and you start at the bottom again. A set under the range three sessions running: back 10%.",
  "531": "A training max of 90% of your one-rep max and a four-week wave; the training max goes up a step after each wave, or back 10% if week 3's top set missed its rep.",
  gzclp: "Tier 1 heavy sets of 3, tier 2 sets of 10, tier 3 sets of 15 or more. A miss steps down the sets and reps before the weight changes.",
} as const;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], LONG_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
/** A routine's schedule and today's plan in words. */
export const routineWords = {
  weekdays: (days: { name: string; weekdays: number[] }[]) => {
    const at = days.flatMap(d => d.weekdays.map(w => [w, d.name] as const)).sort((a, b) => ((a[0] + 6) % 7) - ((b[0] + 6) % 7));
    return at.length ? at.map(([w, n]) => `${DAYS[w]} ${n}`).join(", ") : "No weekdays set yet";
  },
  rotation: (n: number, perWeek: number | null) => `${n === 1 ? "One day" : `${n} days in turn`}, the next each time you train${perWeek ? `, about ${perWeek} a week` : ""}`,
  ready: (day: string, i: number, n: number) => `Today: ${day} (day ${i} of ${n})`,
  open: (day: string) => `Training now: ${day}`,
  done: (day: string, next: string | null) => `Done today: ${day}.${next ? ` Next: ${next}.` : ""}`,
  skipped: (next: string | null) => `Skipped today.${next ? ` Next: ${next}.` : ""}`,
  rest: (next: string | null) => `Rest day.${next ? ` Next: ${next}.` : ""}`,
  on: (day: string, weekday: number) => `${day} on ${LONG_DAYS[weekday]}`,
  empty: "This routine has no days yet.",
  none: "No routine is set. Make one on the PC, or start a free workout.",
};
/** The work in words: "3 x 5", "3 x 8-12", "5 x 3, last as many as you can", 5/3/1's week. */
export const whatWords = {
  sets: (n: number, reps: number, max: number | null, amrap: boolean) => `${n} x ${max && max > reps ? `${reps}–${max}` : reps}${amrap ? ", last as many as you can" : ""}`,
  retest: "Work up to a new heaviest set of 5",
  wave: (week: number, sets: { pct: number; reps: number; plus: boolean }[], tm: number | null) =>
    `Week ${week}${week === 4 ? " (easy)" : ""}: ${sets.map(s => `${s.reps}${s.plus ? "+" : ""}`).join(", ")} at ${sets.map(s => `${s.pct}%`).join(", ")}${tm ? ` of ${kgw(tm)}` : ""}`,
};
/** "Each side: 20, 10, 2.5", "The bar alone", or the nearest weights that can be loaded. */
export function loadWords(r: { kg: number; exact: boolean; loading: { kg: number; side: number[] } | null; below: { kg: number; side: number[] } | null; above: { kg: number; side: number[] } | null }) {
  const side = (l: { side: number[] }) => l.side.length ? `each side: ${l.side.map(num).join(", ")}` : "the bar alone";
  const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
  if (r.exact && r.loading) return cap(side(r.loading));
  if (!r.below && r.above) return r.above.side.length ? `Can't load ${kgw(r.kg)} with your plates: ${kgw(r.above.kg)} (${side(r.above)}).` : `Under the bar's ${kgw(r.above.kg)}.`;
  const opts = [r.below, r.above].filter(Boolean).map(l => `${kgw(l!.kg)} (${side(l!)})`);
  return opts.length ? `Can't load ${kgw(r.kg)} exactly: ${opts.join(" or ")}.` : `Can't load ${kgw(r.kg)} with your plates.`;
}
/** Sets a week below this for a muscle is marked "light" in a routine's summary (general information, not advice). */
export const LIGHT_SETS = 4;
export const NOT_SURE = "Not sure which exercise that is. Ask him which one he means; nothing was saved.";
export const NOT_FOUND = "No exercise in the library matches those words. Ask him to say it another way, or add it as his own exercise; nothing was saved.";
export const GENERAL = "General information only. Never give medical or injury advice, never judge his training or his body, and never invent a figure: say only what the record holds.";
