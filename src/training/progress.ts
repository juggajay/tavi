// Progression rules: what to lift next time, worked out from a slot's settings, its state and what he actually did,
// with one plain sentence saying why. Pure functions (the only import is the words, which import nothing), so the
// desktop and the phone show the very same figures as the PC. Every weight goes through round(), which knows his bar,
// plates and steps; nothing here is ever worked out by a model.
//
//   none    repeat the last weight.
//   linear  all work sets reach the reps: add the step; a miss: repeat; three misses running: back 10%.
//   double  work in the rep range at one weight; every set at the top: add the step and start at the bottom again;
//           a set under the bottom three sessions running: back 10%.
//   531     a training max (90% of a one-rep max) and a four-week wave; after each wave the max goes up the step, or
//           back 10% if week 3's top set missed its 1 rep.
//   gzclp   tier 1: 5x3+, then 6x2+, then 10x1+, then a new 5-rep best and 85% of it; tier 2: 3x10, 3x8, 3x6, then 3x10
//           again 5 kg (upper) or 7.5 kg (lower) over the last 3x10; tier 3: 3x15+, more weight when the last set hits 25.
import { PROG, whatWords } from "./words.js";

export const RULES = ["none", "linear", "double", "531", "gzclp"] as const;
export type RuleName = (typeof RULES)[number];
/** The parts of a slot a rule reads. step: the kg added after a success (already resolved: the slot's own, his step
 * for that exercise, or 2.5 upper body / 5 lower body). */
export type SlotRule = { rule: RuleName; sets: number; reps: number; reps_max: number | null; amrap: boolean; tier: 1 | 2 | 3 | null; step: number; lower: boolean; bodyweight: boolean };
/** A slot's state between sessions. kg: the working weight next time (null: find it). misses: sessions running that
 * missed at this weight. reps: double progression's reps last time, set by set. tm, week, wave_missed: 5/3/1. stage,
 * base10: GZCLP. why: the sentence that explains the current target. */
export type SlotState = {
  kg: number | null; misses: number; reps?: number[]; tm?: number | null; week?: number; wave_missed?: boolean;
  stage?: number; base10?: number | null; why?: string;
};
export type DoneSet = { kg: number | null; reps: number | null };
export type Target = { kg: number | null; reps: number; amrap: boolean; pct?: number };
export type Round = (kg: number, how?: "nearest" | "down" | "up") => number;
export type Change = "up" | "same" | "down" | "start" | "none";
export type Advance = { state: SlotState; words: string; change: Change };

/** The estimated one-rep max, Epley: kg x (1 + reps / 30), reps counted up to 12. */
export const epley = (kg: number, reps: number) => Math.round(kg * (1 + Math.min(reps, 12) / 30) * 10) / 10;
/** The estimated one-rep max, Brzycki: kg x 36 / (37 - reps), reps counted up to 12. */
export const brzycki = (kg: number, reps: number) => Math.round(((kg * 36) / (37 - Math.min(Math.max(reps, 1), 12))) * 10) / 10;
/** 100% down to 50% of a one-rep max, each as worked out and as loaded. */
export const percentTable = (oneRm: number, round: (kg: number) => number) =>
  [100, 95, 90, 85, 80, 75, 70, 65, 60, 55, 50].map(pct => ({ pct, kg: Math.round(oneRm * pct) / 100, load: round((oneRm * pct) / 100) }));

const LOWER = new Set(["quadriceps", "hamstrings", "glutes", "calves", "adductors", "abductors", "lower back"]);
/** Lower body or upper, judged from the exercise's main muscle. */
export const isLower = (primary: readonly string[]) => LOWER.has(primary[0] ?? "");
/** The step added after a success when nothing else is set: 2.5 kg upper body, 5 kg lower body. */
export const defaultStep = (primary: readonly string[]) => (isLower(primary) ? 5 : 2.5);

/** 5/3/1's four weeks: percentage of the training max, reps, and whether it is the "+" set. */
export const WAVE: Record<number, [number, number, boolean][]> = {
  1: [[0.65, 5, false], [0.75, 5, false], [0.85, 5, true]],
  2: [[0.7, 3, false], [0.8, 3, false], [0.9, 3, true]],
  3: [[0.75, 5, false], [0.85, 3, false], [0.95, 1, true]],
  4: [[0.4, 5, false], [0.5, 5, false], [0.6, 5, false]],
};
/** GZCLP's stages: sets and reps. Tier 1's stage 3 is the retest (work up to a new 5-rep best). */
export const T1: [number, number][] = [[5, 3], [6, 2], [10, 1]];
export const T2: [number, number][] = [[3, 10], [3, 8], [3, 6]];
export const T3: [number, number] = [3, 15];

/** The state a new slot starts from: its start weight (or find it); for 5/3/1, a training max of 90% of a one-rep max. */
export function startState(slot: Pick<SlotRule, "rule">, o: { start_kg: number | null; one_rm: number | null }, round: Round): SlotState {
  const kg = o.start_kg === null ? null : round(o.start_kg);
  if (slot.rule === "531") return { kg: null, misses: 0, tm: o.one_rm ? round(o.one_rm * 0.9, "down") : null, week: 1, wave_missed: false };
  if (slot.rule === "gzclp") return { kg, misses: 0, stage: 0, base10: null };
  return { kg, misses: 0 };
}

/** What to do next session: each work set's weight and reps, and the words for it ("3 x 8-12"). */
export function targets(slot: SlotRule, state: SlotState, round: Round): { sets: Target[]; what: string; why: string } {
  const why = state.why ?? (slot.rule === "531" ? (state.tm ? PROG.tmIs(state.tm) : PROG.noTm) : state.kg === null && !slot.bodyweight ? PROG.findIt : state.kg === null ? PROG.bodyweight : PROG.startAt(state.kg));
  const same = (n: number, reps: number, amrap: boolean): Target[] => Array.from({ length: n }, (_, i) => ({ kg: state.kg, reps, amrap: amrap && i === n - 1 }));
  if (slot.rule === "531") {
    const week = state.week ?? 1, wave = WAVE[week] ?? WAVE[1];
    const sets = wave.map(([pct, reps, plus]) => ({ kg: state.tm ? round(state.tm * pct) : null, reps, amrap: plus, pct: Math.round(pct * 100) }));
    return { sets, what: whatWords.wave(week, wave.map(([pct, reps, plus]) => ({ pct: Math.round(pct * 100), reps, plus })), state.tm ?? null), why };
  }
  if (slot.rule === "gzclp") {
    const stage = state.stage ?? 0;
    if (slot.tier === 2) { const [n, r] = T2[Math.min(stage, 2)]; return { sets: same(n, r, false), what: whatWords.sets(n, r, null, false), why }; }
    if (slot.tier === 3) return { sets: same(T3[0], T3[1], true), what: whatWords.sets(T3[0], T3[1], null, true), why };
    if (stage >= 3) return { sets: [{ kg: state.kg, reps: 5, amrap: false }], what: whatWords.retest, why };
    const [n, r] = T1[stage]; return { sets: same(n, r, true), what: whatWords.sets(n, r, null, true), why };
  }
  if (slot.rule === "double" && slot.reps_max !== null && slot.reps_max > slot.reps) {
    const lo = slot.reps, hi = slot.reps_max;
    const sets = Array.from({ length: slot.sets }, (_, i) => ({ kg: state.kg, reps: state.reps?.[i] !== undefined ? Math.min(hi, Math.max(lo, state.reps[i] + 1)) : lo, amrap: slot.amrap && i === slot.sets - 1 }));
    return { sets, what: whatWords.sets(slot.sets, lo, hi, slot.amrap), why };
  }
  return { sets: same(slot.sets, slot.reps, slot.amrap), what: whatWords.sets(slot.sets, slot.reps, slot.reps_max, slot.amrap), why };
}

/* ---------- after a session ---------- */
const weighted = (work: readonly DoneSet[]) => work.filter(d => d.kg !== null) as { kg: number; reps: number }[];
/** Did the first n work sets each reach r reps at the target weight (or more)? used: the lightest of them. */
function judge(slot: SlotRule, T: number | null, work: readonly DoneSet[], n: number, r: number) {
  const first = work.slice(0, n);
  const at = (d: DoneSet) => T === null || (d.kg === null ? slot.bodyweight : d.kg >= T - 1e-9);
  const hit = first.length >= n && first.every(d => at(d) && (d.reps ?? 0) >= r);
  const kgs = weighted(first).map(d => d.kg);
  return { hit, first, at, used: kgs.length ? Math.min(...kgs) : T };
}
/** The next weight up: the step added and rounded to what can be loaded, never the same weight again. */
function up(base: number, step: number, round: Round) {
  const next = round(base + step);
  return next > base + 1e-9 ? next : round(base + step, "up");
}
const back = (T: number, round: Round) => round(T * 0.9);
const keep = (state: SlotState, words: string, change: Change, more: Partial<SlotState> = {}): Advance => ({ state: { ...state, ...more, why: words }, words, change });

/** The next target and state from what he did (his ticked work sets of this slot, in order; never warm-ups). */
export function advance(slot: SlotRule, state: SlotState, done: readonly DoneSet[], round: Round): Advance {
  const work = done.filter(d => d.reps !== null);
  if (!work.length) return { state, words: PROG.notDone, change: "none" };
  if (slot.rule === "531") return wave(slot, state, work, round);
  // Find it: the first time, what he lifts becomes the start.
  if (state.kg === null && !slot.bodyweight) {
    const kgs = weighted(work).map(d => d.kg);
    if (!kgs.length) return { state, words: PROG.noWeight, change: "none" };
    const kg = round(Math.max(...kgs));
    return keep(state, PROG.started(kg), "start", { kg, misses: 0, reps: undefined, ...(slot.rule === "gzclp" && slot.tier === 2 ? { base10: kg } : {}) });
  }
  const T = state.kg;
  if (slot.rule === "none") {
    const kgs = weighted(work).map(d => d.kg);
    const kg = kgs.length ? round(Math.max(...kgs)) : T;
    return keep(state, kg === null ? PROG.sameBodyweight : PROG.same(kg), "same", { kg, misses: 0 });
  }
  if (slot.rule === "gzclp") return gzclp(slot, state, work, round);
  if (slot.rule === "double" && slot.reps_max !== null && slot.reps_max > slot.reps) {
    const lo = slot.reps, hi = slot.reps_max;
    const top = judge(slot, T, work, slot.sets, hi), bottom = judge(slot, T, work, slot.sets, lo);
    if (top.hit) return T === null ? keep(state, PROG.topBodyweight(hi), "same", { misses: 0, reps: undefined }) : (() => { const kg = up(top.used ?? T, slot.step, round); return keep(state, PROG.up(hi, kg - T, kg), "up", { kg, misses: 0, reps: undefined }); })();
    if (!bottom.hit) return miss(state, T, round, PROG.under(lo, T));
    return keep(state, PROG.range(T, hi), "same", { misses: 0, reps: bottom.first.map(d => d.reps ?? 0) });
  }
  // linear (and double without a range: the same as linear)
  const j = judge(slot, T, work, slot.sets, slot.reps);
  if (j.hit) {
    if (T === null) return keep(state, PROG.topBodyweight(slot.reps), "same", { misses: 0 });
    const kg = up(j.used ?? T, slot.step, round);
    return keep(state, PROG.up(slot.reps, kg - T, kg), "up", { kg, misses: 0 });
  }
  return miss(state, T, round, PROG.miss(T));
}
/** A miss: the same target again; the third running backs off 10%. */
function miss(state: SlotState, T: number | null, round: Round, words: string): Advance {
  const misses = state.misses + 1;
  if (misses >= 3 && T !== null) { const kg = back(T, round); return keep(state, PROG.backoff(kg), "down", { kg, misses: 0, reps: undefined }); }
  return keep(state, words, "same", { misses });
}

function wave(slot: SlotRule, state: SlotState, work: readonly DoneSet[], round: Round): Advance {
  if (!state.tm) {
    const w = weighted(work).filter(d => d.reps > 0);
    if (!w.length) return { state, words: PROG.noWeight, change: "none" };
    const best = Math.max(...w.map(d => epley(d.kg, d.reps))), tm = round(best * 0.9, "down");
    return keep(state, PROG.tmSet(tm, best), "start", { tm, week: 1, wave_missed: false, misses: 0 });
  }
  const week = state.week ?? 1, tm = state.tm;
  if (week === 4) {
    if (state.wave_missed) { const next = back(tm, round); return keep(state, PROG.waveBack(next), "down", { tm: next, week: 1, wave_missed: false }); }
    const next = up(tm, slot.step, round);
    return keep(state, PROG.waveUp(next - tm, next), "up", { tm: next, week: 1, wave_missed: false });
  }
  if (week === 3) {
    const missed = (work[2]?.reps ?? 0) < 1;
    return keep(state, missed ? PROG.week3Missed : PROG.weekDone(3), "same", { week: 4, wave_missed: missed });
  }
  return keep(state, PROG.weekDone(week), "same", { week: week + 1 });
}

function gzclp(slot: SlotRule, state: SlotState, work: readonly DoneSet[], round: Round): Advance {
  const T = state.kg, stage = state.stage ?? 0;
  if (slot.tier === 3) {
    const [n] = T3, last = work[n - 1]?.reps ?? 0;
    const j = judge(slot, T, work, n, 1);
    if (j.hit && last >= 25 && T !== null) { const kg = up(j.used ?? T, slot.step, round); return keep(state, PROG.t3Up(kg - T, kg), "up", { kg, misses: 0 }); }
    return keep(state, PROG.t3Same(last, T), "same", {});
  }
  if (slot.tier === 2) {
    const [n, r] = T2[Math.min(stage, 2)], base10 = stage === 0 ? T : state.base10 ?? T;
    const j = judge(slot, T, work, n, r);
    if (j.hit) { if (T === null) return keep(state, PROG.topBodyweight(r), "same", { base10 }); const kg = up(j.used ?? T, slot.step, round); return keep(state, PROG.up(r, kg - T, kg), "up", { kg, base10 }); }
    if (stage < 2) { const [n2, r2] = T2[stage + 1]; return keep(state, PROG.stepDown(n, r, n2, r2, T), "same", { stage: stage + 1, base10 }); }
    const kg = round((base10 ?? T ?? 0) + (slot.lower ? 7.5 : 5));
    return keep(state, PROG.t2Restart(kg, kg - (base10 ?? T ?? 0)), "up", { kg, stage: 0, base10 });
  }
  // tier 1
  if (stage >= 3) {
    const fives = weighted(work).filter(d => d.reps >= 5).map(d => d.kg);
    if (!fives.length) return keep(state, PROG.noFive, "none", {});
    const best = Math.max(...fives), kg = round(best * 0.85);
    return keep(state, PROG.retested(best, kg), T !== null && kg < T ? "down" : "start", { kg, stage: 0, misses: 0 });
  }
  const [n, r] = T1[stage], j = judge(slot, T, work, n, r);
  if (j.hit) { if (T === null) return keep(state, PROG.topBodyweight(r), "same", {}); const kg = up(j.used ?? T, slot.step, round); return keep(state, PROG.up(r, kg - T, kg), "up", { kg }); }
  if (stage < 2) { const [n2, r2] = T1[stage + 1]; return keep(state, PROG.stepDown(n, r, n2, r2, T), "same", { stage: stage + 1 }); }
  return keep(state, PROG.toRetest, "same", { stage: 3 });
}

/** His own figure in place of the rule's: a next weight, or a training max. It becomes the new base. */
export function override(slot: Pick<SlotRule, "rule">, state: SlotState, o: { kg?: number | null; tm?: number | null }, round: Round): Advance {
  if (slot.rule === "531" && o.tm !== undefined) { const tm = o.tm === null ? null : round(o.tm, "down"); return keep(state, tm === null ? PROG.noTm : PROG.tmBy(tm), "none", { tm, misses: 0 }); }
  const kg = o.kg === undefined || o.kg === null ? null : round(o.kg);
  return keep(state, kg === null ? PROG.findIt : PROG.setBy(kg), "none", { kg, misses: 0, reps: undefined });
}
