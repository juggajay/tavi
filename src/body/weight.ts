// Body weight in the daily record: weight_kg facts (source "weight"), entered by a bot when he asks or on the Body part
// of the Health space. The trend is a smoothed line, worked out here: each day trend += 0.1 x (weight - trend), and a
// day with no weighing carries the trend over unchanged. A day with two weighings uses their average. Kilograms only.
import { addDays, localDay } from "../time.js";
import { addFact, changed, factsBetween, getFact, isDay, registerDayPart, removeFact, type Fact } from "./day.js";

export const SMOOTH = 0.1;
const FIRST = "2000-01-01";
export type WeightEntry = { id: string; day: string; at: string; kg: number };
export type TrendPoint = { day: string; kg: number | null; trend: number };

const round = (n: number, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const entry = (f: Fact): WeightEntry => ({ id: f.id, day: f.local_day, at: f.at, kg: f.value! });

/** The smoothed line through daily weights, one point a day from the first weighing to the last (or to `until`). */
export function weightTrend(points: readonly { day: string; kg: number }[], until?: string): TrendPoint[] {
  const byDay = new Map<string, number[]>();
  for (const p of points) byDay.set(p.day, [...(byDay.get(p.day) ?? []), p.kg]);
  const days = [...byDay.keys()].sort();
  if (!days.length) return [];
  const last = until && until > days.at(-1)! ? until : days.at(-1)!;
  const out: TrendPoint[] = [];
  let trend: number | null = null;
  for (let day = days[0]; day <= last; day = addDays(day, 1)) {
    const list = byDay.get(day);
    const kg = list ? list.reduce((a, b) => a + b, 0) / list.length : null;
    if (kg !== null) trend = trend === null ? kg : trend + SMOOTH * (kg - trend);
    out.push({ day, kg: kg === null ? null : round(kg, 2), trend: round(trend!, 2) });
  }
  return out;
}

export function checkKg(kg: unknown): number {
  if (typeof kg !== "number" || !Number.isFinite(kg) || kg < 20 || kg > 400) throw new Error("Give a body weight in kilograms, between 20 and 400.");
  return round(kg, 1);
}
/** A weighing on a day (today when none is given). */
export function addWeight(kg: number, day?: string, now = new Date()): WeightEntry {
  const value = checkKg(kg), today = localDay(now);
  if (day !== undefined && !isDay(day)) throw new Error("Write the day as 2026-12-07.");
  if (day && day > today) throw new Error("A weight can't be for a day that hasn't come yet.");
  const saved = entry(addFact({ source: "weight", kind: "weight_kg", value, unit: "kg", ...(day && day !== today ? { day, at: now } : { at: now }) }, now));
  changed("weight");
  return saved;
}
export function removeWeight(id: string) {
  const fact = getFact(id);
  if (!fact || fact.kind !== "weight_kg") throw new Error("That weight is no longer here.");
  removeFact(id);
  changed("weight");
  return { deleted: id };
}
export function weightsBetween(from: string, to: string): WeightEntry[] {
  const all = factsBetween(from, to, ["weight_kg"]).filter(f => f.value !== null);
  // His own entry wins: a weight the Watch's packet brought (source watch) is left out on a day he typed one.
  const typed = new Set(all.filter(f => f.source !== "watch").map(f => f.local_day));
  return all.filter(f => f.source !== "watch" || !typed.has(f.local_day)).map(entry);
}

/** The Body part's weight: the entries in the window (newest first), the trend line through it, and where it stands. */
export function weightScreen(days = 84, now = new Date()) {
  const today = localDay(now), from = addDays(today, -(Math.max(7, Math.min(730, days)) - 1));
  const all = weightsBetween(FIRST, today);
  const line = weightTrend(all, today);
  const series = line.filter(p => p.day >= from);
  const last = all.at(-1) ?? null;
  const now4 = line.at(-1)?.trend ?? null, then4 = line.find(p => p.day === addDays(today, -28))?.trend ?? null;
  return {
    from, to: today,
    entries: all.filter(e => e.day >= from).reverse().slice(0, 120),
    series,
    last,
    trend: now4,
    words: weightWords(last, now4, then4 === null || now4 === null ? null : round(now4 - then4, 1)),
  };
}
/** Fixed words about his weight: the last weighing and the trend, against his own four weeks ago. Never a verdict. */
export function weightWords(last: WeightEntry | null, trend: number | null, change4w: number | null) {
  if (!last || trend === null) return "No weight logged yet.";
  const change = change4w === null ? "" : change4w === 0 ? " Level with four weeks ago." : ` ${Math.abs(change4w)} kg ${change4w > 0 ? "above" : "below"} four weeks ago.`;
  return `Last weighed ${last.kg} kg. Trend ${round(trend, 1)} kg.${change}`;
}

registerDayPart("weight", day => {
  const that = weightsBetween(day, day);
  if (!that.length) return null;
  const kg = round(that.reduce((a, e) => a + e.kg, 0) / that.length, 1);
  const trend = weightTrend(weightsBetween(FIRST, day), day).at(-1)!.trend;
  return {
    title: "Weight",
    figures: [{ label: "Weight", value: kg, unit: "kg" }, { label: "Trend", value: round(trend, 1), unit: "kg" }],
    words: `Weight ${kg} kg, trend ${round(trend, 1)} kg.`,
  };
});
