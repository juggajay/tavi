// His own repeatability, from the set-up test: scans taken in a row (stepping off the mark between them), ideally a
// second group on another day. For each figure, the pooled standard deviation within each day's group (so a real
// change from one day to the next doesn't count as noise), and the smallest change worth reporting, 2.77 x that
// (1.96 x the square root of 2: the change two scans with this much noise would exceed only 1 time in 20 by chance).
// Pure maths here; repeatScans() reads and writes the database.
import { db } from "../../store/db.js";
import { NOISE_SETTING, type Noise } from "./noise.js";

export type Reading = { day: string; values: Record<string, number> };
export const MDC = 2.77;
/** Pooled within-day SD of each figure, and the smallest change worth reporting. Needs 3 or more scans with a figure,
 * and at least 2 on one day. */
export function repeatability(readings: Reading[]): { sd: Record<string, number>; smallest: Record<string, number>; scans: number } {
  const keys = new Set(readings.flatMap(r => Object.keys(r.values)));
  const sd: Record<string, number> = {}, smallest: Record<string, number> = {};
  for (const key of keys) {
    const byDay = new Map<string, number[]>();
    for (const r of readings) if (typeof r.values[key] === "number") byDay.set(r.day, [...(byDay.get(r.day) ?? []), r.values[key]]);
    let ss = 0, dof = 0, n = 0;
    for (const xs of byDay.values()) {
      n += xs.length;
      if (xs.length < 2) continue;
      const m = xs.reduce((a, b) => a + b, 0) / xs.length;
      ss += xs.reduce((a, x) => a + (x - m) ** 2, 0); dof += xs.length - 1;
    }
    if (n < 3 || dof < 2) continue;
    const s = Math.sqrt(ss / dof);
    sd[key] = Math.round(s * 100) / 100;
    // never claim more precision than the figures carry (a tenth of a centimetre)
    smallest[key] = Math.max(0.2, Math.round(MDC * s * 10) / 10);
  }
  return { sd, smallest, scans: readings.length };
}
/** The figures a set-up test compares (girths, widths, depths, height), from a scan's measured result. */
export function readingOf(day: string, figures: { height?: { cm: number }; girths?: Record<string, { cm: number | null }>; widths?: Record<string, { cm: number }>; depths?: Record<string, { cm: number }> }): Reading {
  const values: Record<string, number> = {};
  if (figures.height) values.height = figures.height.cm;
  for (const [k, g] of Object.entries(figures.girths ?? {})) if (g.cm !== null) values[k] = g.cm;
  for (const [k, w] of Object.entries(figures.widths ?? {})) values[`width_${k}`] = w.cm;
  for (const [k, d] of Object.entries(figures.depths ?? {})) values[`depth_${k}`] = d.cm;
  return { day, values };
}
/** Work out his noise from every measured scan of a set-up group and keep it (the settings row body.scan_noise). The
 * figures are his body's, so the row is written directly, never into the audit log. Null when too few yet. */
export function repeatScans(group: string, now = new Date()): Noise | null {
  const rows = db.prepare("SELECT local_day, figures_json FROM body_scans WHERE set_up = ? AND state = 'measured'").all(group) as { local_day: string; figures_json: string }[];
  const readings = rows.map(r => readingOf(r.local_day, JSON.parse(r.figures_json)));
  if (readings.length < 3) return null;
  const r = repeatability(readings);
  if (!Object.keys(r.smallest).length) return null;
  const noise: Noise = { at: now.toISOString(), scans: r.scans, sd: r.sd, smallest: r.smallest };
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(NOISE_SETTING, JSON.stringify({ ...noise, group }));
  return noise;
}
