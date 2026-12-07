// What the Progress routes send back (src/training/stats-data.ts), as the desktop reads it. The figures' own shapes come
// from the pure module (src/training/stats.ts); nothing here is worked out in the app.
import type { Best, LiftFigures, Trend, balance, muscleFigures, turningUp, weekSoFar, weeklyVolume } from "../../../../../src/training/stats";
export type { Best, Trend };

export type Range = "4w" | "12w" | "1y" | "all";
export const RANGES: { key: Range; label: string }[] = [{ key: "4w", label: "4 weeks" }, { key: "12w", label: "12 weeks" }, { key: "1y", label: "1 year" }, { key: "all", label: "All" }];
export type LiftCard = { id: string; name: string; measure: "e1rm" | "reps"; unit: "kg" | "reps"; pinned: boolean; points: { day: string; value: number }[]; trend: Trend | null; words: string; sessions: number; last: string | null };
export type ProgressScreen = {
  range: Range; from: string; to: string; empty: boolean; lifts: LiftCard[]; pinned: boolean;
  week: ReturnType<typeof weekSoFar>;
  muscles: ReturnType<typeof muscleFigures>;
  balance: ReturnType<typeof balance>;
  turning_up: ReturnType<typeof turningUp>;
  volume: ReturnType<typeof weeklyVolume>;
  weight: { series: { day: string; kg: number | null; trend: number }[]; last: { day: string; kg: number } | null; trend: number | null; change_4w: number | null; words: string };
};
export type LiftPage = Omit<LiftFigures, "series"> & {
  series: Omit<LiftFigures["series"][number], "session">[];
  range: Range; from: string; to: string; words: string; pinned: boolean;
};
