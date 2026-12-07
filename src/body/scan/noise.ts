// The smallest change worth reporting for each scan figure: 2.77 x the standard deviation his own repeat test found
// (repeat.ts). Until the test is done there is none, and a scan's changes are shown as figures with the fixed line that
// small changes may be noise. Kept apart so the Measurements section can read it without loading the measuring engine.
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
