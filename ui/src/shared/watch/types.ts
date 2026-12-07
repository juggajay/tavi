// What the Watch's routes send back, as the apps read it (the server's own shapes are in src/body/watch.ts and
// src/body/watch-steps.ts; these mirror the parts the apps use, without pulling server code into the apps).
import type { DayPart } from "../training/types";

export type WatchNight = { day: string; asleep_min: number | null; in_bed_min: number | null; core_min: number | null; deep_min: number | null; rem_min: number | null; awake_min: number | null; start: string | null; end: string | null; words: string; stages: string };
export type WatchScreen = {
  from: string; to: string;
  series: { day: string; sleep_h: number | null; resting_pulse: number | null; hrv_ms: number | null; steps: number | null }[];
  night: WatchNight | null;
  usual: { sleep_min: number | null; resting_pulse: number | null; recovery_measure_ms: number | null; steps: number | null; days: { sleep: number; resting_pulse: number; recovery_measure: number; steps: number }; needed: number };
  regularity: { nights: number; sd_min: number | null; band_min: number | null; words: string };
  latest: { day: string; part: DayPart | null } | null;
  packet: { at: string | null; via: string | null; days_ago: number | null; stale: boolean; words: string; stale_words?: string };
  words: string | null;
};
export type WatchSetup = {
  path: string; header: string; field: string; name: string; routes: { name: string; points: string[] }[];
  sections: { title: string; steps: { text: string; lines?: string[]; confirm?: boolean }[] }[]; lines: string[]; alternative: string[]; workouts: string; confirm: string;
};
export type SessionWatch = { watch: { type: string; minutes: number | null; avg_pulse: number | null; max_pulse: number | null; active_kcal: number | null; active_kj: number | null; words: string } | null };

/** 400 minutes as "6 h 40"; under an hour "40 min". */
export const hm = (minutes: number) => { const m = Math.round(minutes); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`; };
/** The stage bar's parts in order, with their share of the night. */
export function stageParts(n: WatchNight) {
  const parts = ([["deep", "Deep", n.deep_min], ["core", "Core", n.core_min], ["rem", "REM", n.rem_min], ["awake", "Awake", n.awake_min]] as const)
    .filter(([, , v]) => v !== null && v > 0) as unknown as [string, string, number][];
  const total = parts.reduce((s, [, , v]) => s + v, 0);
  return parts.map(([key, label, v]) => ({ key, label, minutes: v, share: total ? v / total : 0 }));
}
