// What the apps (and the bots, in fewer words) see of the body scans: every scan newest first with its state, figures and
// quality; the newest measured scan's girths against the scan before, each with its fixed sentence and, once his
// repeat test is done, whether the change is bigger than this way of measuring wobbles; the set-up test's progress;
// and the steps. Sentences from words.ts, figures from the stored scans.
import { randomBytes } from "node:crypto";
import { db } from "../../store/db.js";
import { localDay } from "../../time.js";
import { getSetting } from "../../store/proactive.js";
import { listScans, resumeMeasuring, type ScanView } from "./service.js";
import { readNoise } from "./noise.js";
import { clearIncoming } from "./door.js";
import { clearPageUploads } from "./page-upload.js";
import { changeWords, LIMITS_SCAN, NAMES, NO_FAT, NO_REPEAT, RECORD3D_STEPS, SETUP_WORDS, TRIPOD_STEPS } from "./words.js";

export const SETUP_SETTING = "body.scan_setup";
const GIRTHS = ["waist", "chest", "hips", "neck", "thigh_l", "thigh_r", "calf_l", "calf_r"];
let started = false;
type Line = { key: string; name: string; cm: number; before: { value: number; day: string } | null; smallest: number | null; words: string };

/** The newest measured scan's girths against the one before (each figure against the last scan that had it). */
export function latestLines(scans: ScanView[], today: string): { scan: ScanView; lines: Line[] } | null {
  const done = scans.filter(s => s.state === "measured" && s.figures?.ok);
  if (!done.length) return null;
  const [now, ...earlier] = done, noise = readNoise();
  const lines: Line[] = [];
  const fig = (s: ScanView, k: string) => { const f = s.figures; if (!f?.ok) return null; if (k === "height") return f.height.cm; const g = f.girths[k]; return g && g.cm !== null && !g.withheld ? g.cm : null; };
  for (const key of [...GIRTHS, "height"]) {
    const value = fig(now, key); if (value === null) continue;
    const prev = earlier.find(s => fig(s, key) !== null);
    const before = prev ? { value: fig(prev, key)!, day: prev.local_day } : null, smallest = noise?.smallest[key] ?? null;
    lines.push({ key, name: NAMES[key] ?? key, cm: value, before, smallest, words: changeWords(NAMES[key] ?? key, value, before, today, smallest) });
  }
  return { scan: now, lines };
}
/** The set-up test: the group being gathered (if any), how many of its scans are measured, and his noise. */
export function setupState() {
  const group = getSetting(SETUP_SETTING) || null;
  const measured = group ? (db.prepare("SELECT COUNT(*) AS n FROM body_scans WHERE set_up = ? AND state = 'measured'").get(group) as { n: number }).n : 0;
  const days = group ? (db.prepare("SELECT COUNT(DISTINCT local_day) AS n FROM body_scans WHERE set_up = ? AND state = 'measured'").get(group) as { n: number }).n : 0;
  return { group, measured, days, needed: 3, noise: readNoise(), words: SETUP_WORDS };
}
/** Start (or start again) the set-up test: a new group the next scans join. */
export function startSetup() {
  const group = `setup_${randomBytes(6).toString("hex")}`;
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SETUP_SETTING, group);
  return setupState();
}
export function scansScreen(now = new Date()) {
  if (!started) { started = true; resumeMeasuring(); clearIncoming(); clearPageUploads(); }
  const scans = listScans(), noise = readNoise();
  return {
    scans, latest: latestLines(scans, localDay(now)), noise, no_repeat: noise ? null : NO_REPEAT, setup: setupState(),
    steps: { tripod: TRIPOD_STEPS, record3d: RECORD3D_STEPS }, limits: LIMITS_SCAN, no_fat: NO_FAT,
  };
}
