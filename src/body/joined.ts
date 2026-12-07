// Joined-up lines: the few fixed sentences that connect the pieces of Health for one day (the Watch's night with the
// day's training, protein with a finished workout, the weight trend with what he logged eating, checks coming due).
// Every line here is a pure function of one day's digest (`JoinDay`, built from the daily record for that day and the
// days before it by joined-day.ts): it gives one line with the figures it used, or nothing. Nothing here reads the
// database, and nothing is ever worked out by a model.
//
// The rules (the owner's guide and the notes have the same table):
// - at most three lines a day, in the order of LINE_ORDER below; a line never comes from missing data;
// - general information only: no line names a condition, judges him or pushes a target he did not set himself;
// - a line that says again what a part of the day already says takes that sentence out of the part (`replaces`), so it
//   is said once.
import type { DayFigure } from "./day.js";
import { runDownWords as watchRunDown, unloggedWords } from "./watch-words.js";
import { runDownWords as fingertipRunDown } from "./words.js";

export type JoinKey = "training_rest" | "run_down" | "protein" | "weight_intake" | "watch_workout" | "checks_due" | "turning_up";
/** One joined-up line: its fixed words and the figures it used (the apps can show them beside it). */
export type JoinedLine = { key: JoinKey; words: string; figures: DayFigure[] };
/** A line as made, before the summary takes its repeated sentences out of the parts. */
export type Made = JoinedLine & { replaces?: RegExp[] };

/** One day as the lines read it: plain figures and flags, already worked out by each domain's own code. */
export type JoinDay = {
  day: string;
  /** Monday, by his local day. */
  monday: boolean;
  /** 6 pm or later on that day by his clock (always true for a day already over). */
  evening: boolean;
  /** The Watch's night that ended this morning: asleep minutes and the app's own short-night flag. */
  night: { asleep_min: number; short: boolean } | null;
  /** The run-down flag as it stands on the day (the Watch's figures first, else that day's fingertip check). */
  run_down: { days: number; from: "watch" | "fingertip" } | null;
  /** Training that day: planned from his routine (today only), a workout open, a workout finished. */
  training: { planned: boolean; open: boolean; done: boolean };
  /** Protein logged that day so far, in grams (null: nothing eaten logged). */
  protein_g: number | null;
  /** His own protein target, when he has set one (low: the bottom of a range). */
  protein_target: { value: number; low: number | null } | null;
  /** Names of protein foods in the house food record (today only; empty when there is none or it isn't read). */
  house_protein: string[];
  /** The weight trend now and three weeks before, and how many weighings in those three weeks. */
  weight: { trend_now: number; trend_then: number; weighings: number } | null;
  /** The 21 days before: days with food logged and under a third of their energy rough, and their mean energy. */
  intake: { days: number; mean_cal: number } | null;
  /** His own energy target in Calories, when set. */
  energy_target_cal: number | null;
  /** Strength workouts the Watch recorded that day with no gym session logged (minutes each). */
  unlogged_watch_min: number[];
  /** Checks coming due as of the day. */
  checks: { skin_due: number; sight_days: number | null; pulse_gap: number | null; pulse_run: number };
  /** Monday only: finished gym sessions last week (Monday to Sunday), when he has a training record before it. */
  last_week_sessions: number | null;
};

/* ---------- the fixed words ---------- */

export const SHORT_TRAINING = "Short night and a training day. Keeping today's weights where they are is a reasonable call.";
export const runDownTraining = (days: number) => `Recovery has been down ${days} days and today is a training day. An easier session is worth thinking about.`;
const grams = (n: number) => `${Math.round(n)} g`;
export const proteinWords = (have: number, t: { value: number; low: number | null }) =>
  `Trained today and protein is at ${grams(have)} of your ${t.low !== null ? `${Math.round(t.low)} to ${grams(t.value)}` : grams(t.value)}.`;
export const houseWords = (names: readonly string[]) => `In the house: ${names.join(", ")}.`;
const calWords = (n: number) => Math.round(n).toLocaleString("en-AU");
export const weightIntakeWords = (change: number, meanCal: number, target: number | null) => {
  const trend = Math.abs(change) < 0.1 ? "Weight trend level over three weeks" : `Weight trend ${change > 0 ? "up" : "down"} ${Math.abs(change).toFixed(1)} kg in three weeks`;
  return `${trend} at about ${calWords(meanCal)} Cal a day logged${target === null ? "" : ` (your target ${calWords(target)})`}.`;
};
export const watchWorkoutWords = (minutes: number) => `Your Watch recorded a ${minutes} minute strength workout with nothing logged. Tell me what you did and I'll log it.`;
export const skinDueWords = (n: number) => `Skin spot photos are due for ${n} ${n === 1 ? "spot" : "spots"}.`;
export const sightDueWords = (days: number) => `Last vision test ${days} days ago: once a month keeps the trend.`;
export const pulseGapWords = (days: number) => `No morning check for ${days} days: your normal needs them to stay current.`;
export const GUIDELINE_SHORT = "The general guideline is muscle-strengthening activity on at least 2 days a week.";
export const turningUpWords = (n: number) => `Last week: ${n === 0 ? "no sessions" : `${n} ${n === 1 ? "session" : "sessions"}`}. ${GUIDELINE_SHORT}`;

/** Every sentence a line can say, with sample figures, for the tests' word checks. */
export const ALL_WORDS = [SHORT_TRAINING, runDownTraining(2), proteinWords(70, { value: 150, low: null }), houseWords(["tuna", "eggs"]),
  weightIntakeWords(-0.6, 2300, 2400), weightIntakeWords(0, 2300, null), watchWorkoutWords(48), skinDueWords(2), sightDueWords(41), pulseGapWords(3), turningUpWords(1)];

/* ---------- the cut-offs ---------- */

/** Protein logged under this share of his target after training. */
export const PROTEIN_SHARE = 0.6;
/** The weight trend needs this many weighings in the three weeks; the intake this many days logged. */
export const WEIGHINGS = 6, INTAKE_DAYS = 14, ROUGH_SHARE = 1 / 3;
/** A gap in the morning checks is said from 3 days to 7 (then it stops: nothing nags), after a run of 5 or more. */
export const PULSE_GAP = [3, 7] as const, PULSE_RUN = 5;
/** Skin photos are due after 30 days (skin.ts); the vision test is said after 35. */
export const SIGHT_DAYS = 35;
export const MAX_LINES = 3;

/** The two run-down sentences (the Watch's and the fingertip check's), with any count, to take out of the parts. */
const anyDays = (s: string) => new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("999", "\\d+"));
export const RUN_DOWN_SENTENCES = [anyDays(watchRunDown(999)), anyDays(fingertipRunDown(999))];
const fig = (label: string, value: number, unit: string): DayFigure => ({ label, value, unit });
const trainingDay = (d: JoinDay) => d.training.planned || d.training.open || d.training.done;

/* ---------- the lines, each alone ---------- */

/** A short night (or the run-down flag) on a day with training planned or done. */
export function restLine(d: JoinDay): Made | null {
  if (!trainingDay(d)) return null;
  if (d.run_down && d.run_down.days > 0)
    return { key: "training_rest", words: runDownTraining(d.run_down.days), figures: [fig("Days run down", d.run_down.days, "")], replaces: RUN_DOWN_SENTENCES };
  if (d.night?.short) return { key: "training_rest", words: SHORT_TRAINING, figures: [fig("Sleep", Math.round(d.night.asleep_min / 6) / 10, "h")] };
  return null;
}
/** Run down with nothing planned: the existing sentence of whichever figures gave the flag (the Watch's win), once. */
export function runDownLine(d: JoinDay): Made | null {
  if (!d.run_down || d.run_down.days < 1 || trainingDay(d)) return null;
  const words = d.run_down.from === "watch" ? watchRunDown(d.run_down.days) : fingertipRunDown(d.run_down.days);
  return { key: "run_down", words, figures: [fig("Days run down", d.run_down.days, "")], replaces: RUN_DOWN_SENTENCES };
}
/** Trained, and protein logged by the evening is under 60% of his own target. */
export function proteinLine(d: JoinDay): Made | null {
  const t = d.protein_target;
  if (!t || !d.training.done || !d.evening || d.protein_g === null) return null;
  const bar = t.low ?? t.value;
  if (!(bar > 0) || d.protein_g >= PROTEIN_SHARE * bar) return null;
  const words = proteinWords(d.protein_g, t) + (d.house_protein.length ? ` ${houseWords(d.house_protein.slice(0, 3))}` : "");
  return { key: "protein", words, figures: [fig("Protein", Math.round(d.protein_g), "g"), fig("Your protein target", t.low ?? t.value, "g")] };
}
/** The weight trend over three weeks beside the energy he logged in them: two figures, no judgement. */
export function weightIntakeLine(d: JoinDay): Made | null {
  if (!d.weight || !d.intake || d.weight.weighings < WEIGHINGS || d.intake.days < INTAKE_DAYS) return null;
  const change = Math.round((d.weight.trend_now - d.weight.trend_then) * 10) / 10, mean = Math.round(d.intake.mean_cal / 50) * 50;
  return { key: "weight_intake", words: weightIntakeWords(change, mean, d.energy_target_cal),
    figures: [fig("Weight trend change", change, "kg"), fig("Energy a day logged", mean, "Cal"), fig("Days counted", d.intake.days, "")] };
}
/** A strength workout the Watch recorded with no session logged: ask what he did (never log it for him). */
export function watchWorkoutLine(d: JoinDay): Made | null {
  const minutes = d.unlogged_watch_min[0];
  if (!minutes) return null;
  return { key: "watch_workout", words: watchWorkoutWords(minutes), figures: [fig("Watch workout", minutes, "min")], replaces: [anyDays(unloggedWords(999))] };
}
/** At most one check coming due: skin spot photos, then the vision test, then a gap in the morning checks. */
export function checksDueLine(d: JoinDay): Made | null {
  const c = d.checks;
  if (c.skin_due > 0) return { key: "checks_due", words: skinDueWords(c.skin_due), figures: [fig("Spots due", c.skin_due, "")] };
  if (c.sight_days !== null && c.sight_days > SIGHT_DAYS) return { key: "checks_due", words: sightDueWords(c.sight_days), figures: [fig("Days since the vision test", c.sight_days, "")] };
  if (c.pulse_gap !== null && c.pulse_gap >= PULSE_GAP[0] && c.pulse_gap <= PULSE_GAP[1] && c.pulse_run >= PULSE_RUN)
    return { key: "checks_due", words: pulseGapWords(c.pulse_gap), figures: [fig("Days without a morning check", c.pulse_gap, "")] };
  return null;
}
/** Every check coming due as of the day (the Today page's checks card lists them all; the joined line says one). */
export function dueWords(c: JoinDay["checks"]): string[] {
  return [c.skin_due > 0 && skinDueWords(c.skin_due), c.sight_days !== null && c.sight_days > SIGHT_DAYS && sightDueWords(c.sight_days),
    c.pulse_gap !== null && c.pulse_gap >= PULSE_GAP[0] && c.pulse_gap <= PULSE_GAP[1] && c.pulse_run >= PULSE_RUN && pulseGapWords(c.pulse_gap)].filter((x): x is string => !!x);
}
/** Mondays: last week's sessions against the general two-a-week guideline, one neutral line. */
export function turningUpLine(d: JoinDay): Made | null {
  if (!d.monday || d.last_week_sessions === null) return null;
  return { key: "turning_up", words: turningUpWords(d.last_week_sessions), figures: [fig("Sessions last week", d.last_week_sessions, "")] };
}

/** In order of importance: the first three that have something are the day's lines. */
export const LINE_ORDER = [restLine, runDownLine, proteinLine, weightIntakeLine, watchWorkoutLine, checksDueLine, turningUpLine] as const;

/** The day's joined-up lines: at most three, in order of importance. */
export function joinLines(d: JoinDay): Made[] {
  const out: Made[] = [];
  for (const make of LINE_ORDER) {
    if (out.length >= MAX_LINES) break;
    const line = make(d);
    if (line) out.push(line);
  }
  return out;
}

/** A part's words and lines with the joined lines' repeated sentences taken out (said once, at the top). */
export function tidyPart<P extends { words: string; lines?: string[] }>(part: P, lines: readonly Made[]): P {
  const gone = lines.flatMap(l => l.replaces ?? []);
  if (!gone.length) return part;
  const strip = (s: string) => gone.reduce((t, re) => t.replace(re, ""), s).replace(/\s{2,}/g, " ").trim();
  return { ...part, words: strip(part.words), ...(part.lines ? { lines: part.lines.map(strip).filter(Boolean) } : {}) };
}
/** What the apps and bots are given: the words and figures, never how the parts were tidied. */
export const shownLines = (lines: readonly Made[]): JoinedLine[] => lines.map(({ key, words, figures }) => ({ key, words, figures }));
