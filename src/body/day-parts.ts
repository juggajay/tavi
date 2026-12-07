// Every domain's part of the day summary, loaded once here so the summary always has them all. A later track adds its
// own file here, one line each (the Watch's night, food); its part shows after these, in this order.
import "./checks-day.js";
import "../training/day.js";
import "./weight.js";
import "./watch.js";
import "../eating/day.js";
import "./measure.js";
export { dayLine, dayPartNames, type DayPart } from "./day.js";
import { addDays, localDay } from "../time.js";
import { daySummary as partsOf, dayLine, isDay, type DaySummary as Parts } from "./day.js";
import { db } from "../store/db.js";
import { joinDay } from "./joined-day.js";
import { dueWords, joinLines, shownLines, tidyPart, type JoinedLine, type Made } from "./joined.js";

/** One day: its parts, and the joined-up lines that connect them (joined.ts), at most three, at the top. A sentence a
 * joined line says again is taken out of its part, so it is said once. due: every check coming due as of that day. */
export type DaySummary = Parts & { joined: JoinedLine[]; due: string[] };
/** The parts in the order the Today page and the bots read them: last night, training, food, weight, checks, then any other. */
export const PART_ORDER = ["watch", "training", "food", "weight", "checks"];
const rank = (name: string) => { const i = PART_ORDER.indexOf(name); return i < 0 ? PART_ORDER.length : i; };
export function daySummary(day: string, now = new Date()): DaySummary {
  const summary = partsOf(day);
  let made: Made[] = [], due: string[] = [];
  try { const digest = joinDay(day, now); made = joinLines(digest); due = dueWords(digest.checks); }
  catch (error) { console.error("The joined-up lines of the day could not be read.", (error as Error).name); }
  const parts = Object.fromEntries(Object.entries(summary.parts).sort(([a], [b]) => rank(a) - rank(b)).map(([name, part]) => [name, tidyPart(part, made)]));
  return { day, parts, joined: shownLines(made), due };
}
/** Nothing ever logged in Health (a new install): the Today page says how to start instead of an empty day. */
export const fresh = () => !["body_facts", "body_checks", "training_sessions", "eating_log"].some(t => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get());
/** Several days, newest first: the last `days` up to `to` (today when left out), at most 62. */
export function daySummaries(days: number, to?: string, now = new Date()) {
  const end = to ?? localDay(now);
  if (!isDay(end)) throw new Error("Write the day as 2026-12-07.");
  const n = Math.max(1, Math.min(62, Math.floor(days)));
  return Array.from({ length: n }, (_, i) => daySummary(addDays(end, -i), now));
}
/** Today's summary and its one line for the phone's Health home: the first joined-up line, or the parts' plain line. */
export function today(now = new Date()) {
  const summary = daySummary(localDay(now), now);
  const plain = dayLine(summary);
  return { ...summary, line: summary.joined[0]?.words ?? plain, day_line: plain, fresh: fresh() };
}
