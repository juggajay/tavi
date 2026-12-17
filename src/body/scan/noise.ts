// The smallest change worth reporting for each scan figure: 2.77 x the standard deviation his own repeat test found
// (repeat.ts). Until the test is done there is none, and a scan's changes are shown as figures with the fixed line that
// small changes may be noise. Kept apart so the Measurements section can read it without loading the measuring engine.
import { db } from "../../store/db.js";
import { getSetting } from "../../store/proactive.js";
import type { MeasureKey } from "../measure-words.js";

/** The settings row the repeat test writes: { at, scans, sd: { waist: 0.42, ... }, smallest: { waist: 1.2, ... } }. */
export const NOISE_SETTING = "body.scan_noise";
export type Noise = { at: string; scans: number; sd: Record<string, number>; smallest: Record<string, number> };

export function readNoise(): Noise | null {
  try {
    const raw = getSetting(NOISE_SETTING);
    if (!raw) return null;
    const v = JSON.parse(raw) as Noise;
    return v && typeof v === "object" && v.smallest && typeof v.smallest === "object" ? v : null;
  } catch { return null; }
}
/** For a site: the smallest change worth reporting in its own unit, or null when the repeat test is not done. */
export function scanNoise(): (key: MeasureKey) => number | null {
  const noise = readNoise();
  return key => noise && typeof noise.smallest[key] === "number" ? noise.smallest[key] : null;
}
/** His height as the latest measured body scan found it (cm), for the waist against height; null without one. The app
 * has no other height: he never types one in. */
export function scanHeight(): number | null {
  try {
    const rows = db.prepare("SELECT figures_json FROM body_scans WHERE state = 'measured' ORDER BY taken_at DESC, rowid DESC LIMIT 20").all() as { figures_json: string }[];
    for (const r of rows) {
      const f = r.figures_json ? JSON.parse(r.figures_json) as { ok?: boolean; height?: { cm?: unknown } } : null;
      const cm = f?.ok ? f.height?.cm : null;
      if (typeof cm === "number" && cm >= 100 && cm <= 250) return cm;
    }
  } catch { /* no scans table or a figure that can't be read: no height */ }
  return null;
}
