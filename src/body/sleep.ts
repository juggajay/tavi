// A night's sleep from the separate pieces Apple Health keeps (in bed, asleep, core, deep, REM, awake), as the history
// import and a raw Health Auto Export packet give them. Worked out here in code:
// - pieces less than 3 hours apart (any source) are one night, and a night belongs to the day he woke (the day its last
//   piece ends, as written); when two nights end on one day (a nap), the longer asleep is kept;
// - asleep and the stages come from ONE source a night: the Watch when it has any, otherwise the source with the most
//   time asleep; within it, pieces that overlap are counted once (the union of their times);
// - time in bed is the union of every source's in-bed pieces, so a phone and a Watch saying the same are not added.
import type { Sleep } from "./watch-shape.js";

export type Stage = "in_bed" | "asleep" | "core" | "deep" | "rem" | "awake";
/** One piece: its stage, its start and end in ms, which source wrote it, whether that is a Watch, and the day it ends. */
export type Piece = { stage: Stage; start: number; end: number; source: string; watch: boolean; endDay: string };

const GAP = 3 * 3600_000;
const ASLEEP: Stage[] = ["asleep", "core", "deep", "rem"];

/** How long a set of times covers, overlaps counted once, in minutes. */
export function unionMinutes(spans: readonly { start: number; end: number }[]): number {
  const sorted = spans.filter(s => s.end > s.start).sort((a, b) => a.start - b.start);
  let total = 0, from = -Infinity, to = -Infinity;
  for (const s of sorted) {
    if (s.start > to) { if (to > from) total += to - from; from = s.start; to = s.end; }
    else to = Math.max(to, s.end);
  }
  if (to > from) total += to - from;
  return total / 60_000;
}

/** The nights in a set of pieces, by the day he woke. */
export function nights(pieces: readonly Piece[]): Map<string, Sleep> {
  const sorted = pieces.filter(p => p.end > p.start).sort((a, b) => a.start - b.start);
  const clusters: Piece[][] = [];
  let end = -Infinity;
  for (const p of sorted) {
    if (!clusters.length || p.start > end + GAP) { clusters.push([p]); end = p.end; }
    else { clusters.at(-1)!.push(p); end = Math.max(end, p.end); }
  }
  const out = new Map<string, Sleep>();
  for (const night of clusters) {
    const sleep = oneNight(night);
    if (!sleep) continue;
    const last = night.reduce((a, b) => (b.end > a.end ? b : a));
    const was = out.get(last.endDay);
    if (!was || (sleep.asleep_min ?? 0) > (was.asleep_min ?? 0)) out.set(last.endDay, sleep);
  }
  return out;
}

function oneNight(night: readonly Piece[]): Sleep | null {
  const asleepBy = new Map<string, { watch: boolean; minutes: number }>();
  for (const source of new Set(night.filter(p => ASLEEP.includes(p.stage)).map(p => p.source))) {
    const own = night.filter(p => p.source === source && ASLEEP.includes(p.stage));
    asleepBy.set(source, { watch: own.some(p => p.watch), minutes: unionMinutes(own) });
  }
  const chosen = [...asleepBy].sort(([, a], [, b]) => Number(b.watch) - Number(a.watch) || b.minutes - a.minutes)[0]?.[0];
  const inBed = unionMinutes(night.filter(p => p.stage === "in_bed"));
  if (chosen === undefined && !inBed) return null;
  const sleep: Sleep = {};
  if (inBed) sleep.in_bed_min = Math.round(inBed);
  if (chosen !== undefined) {
    const own = night.filter(p => p.source === chosen);
    const asleep = own.filter(p => ASLEEP.includes(p.stage));
    sleep.asleep_min = Math.round(unionMinutes(asleep));
    for (const [stage, key] of [["core", "core_min"], ["deep", "deep_min"], ["rem", "rem_min"], ["awake", "awake_min"]] as const) {
      const m = unionMinutes(own.filter(p => p.stage === stage));
      if (m) sleep[key] = Math.round(m);
    }
    sleep.start = new Date(Math.min(...asleep.map(p => p.start))).toISOString();
    sleep.end = new Date(Math.max(...asleep.map(p => p.end))).toISOString();
  } else {
    const bed = night.filter(p => p.stage === "in_bed");
    sleep.start = new Date(Math.min(...bed.map(p => p.start))).toISOString();
    sleep.end = new Date(Math.max(...bed.map(p => p.end))).toISOString();
  }
  return sleep;
}

/** Apple's sleep values in plain stages: HKCategoryValueSleepAnalysisAsleepCore, "Core" from Health Auto Export, and
 * what a Shortcut prints ("Core", "Asleep Core", "Sleep: Deep", "In Bed"), case, spaces and marks loose. */
export function stageOf(raw: string): Stage | null {
  let v = raw.replace(/^HKCategoryValueSleepAnalysis/, "").toLowerCase().replace(/[^a-z]/g, "");
  v = v.replace(/^sleepanalysis/, "");
  if (v.startsWith("sleep") && v.length > 5) v = v.slice(5);
  if (v === "inbed") return "in_bed";
  if (v === "asleep" || v === "asleepunspecified" || v === "unspecified") return "asleep";
  if (v === "asleepcore" || v === "core") return "core";
  if (v === "asleepdeep" || v === "deep") return "deep";
  if (v === "asleeprem" || v === "rem") return "rem";
  if (v === "awake") return "awake";
  return null;
}
