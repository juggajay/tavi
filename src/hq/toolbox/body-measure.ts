// Body measurements' tools, in the Health group (body). log_measurements saves tape girths (and a scale's or a DEXA
// report's body fat and lean mass, as he gave them) on a turn he asked for; a test turn saves nothing. read_measurements
// reads them on any turn. Figures and the app's fixed words only: never a judgement of how he looks.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { isDay } from "../../body/day.js";
import { logMeasurements, measurementsForBot } from "../../body/measure.js";
import { COMPOSITION_NOTE, MEASURES, TAPE_NOTE } from "../../body/measure-words.js";
import { scanHeight, scanNoise } from "../../body/scan/noise.js";
import { scansScreen } from "../../body/scan/screen.js";
import { LIMITS_SCAN, NAMES as SCAN_NAMES, NO_FAT } from "../../body/scan/words.js";
import { addDays, localDay } from "../../time.js";
import { bodyGuard, DAY_LIMITS } from "./body-guard.js";

const SITE_KEYS = MEASURES.map(m => m.key) as [string, ...string[]];
const SITE_WORDS = MEASURES.map(m => `${m.key}: ${m.name.toLowerCase()} (${m.unit === "%" ? "per cent" : m.unit})`).join("; ");
/** Said in every measurement tool: what the figures are and are not. */
export const MEASURE_LIMITS = `Measurements are figures only, tape against tape and scan against scan, never mixed. Never comment on how he looks or on his shape, never call a figure good, bad, high or low, never compare him with other people or with a norm, and never work out a body fat figure yourself (only the one his scale or report gave, as he gave it). ${TAPE_NOTE} ${COMPOSITION_NOTE}`;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, "Write the day as 2026-12-07.");

export function bodyMeasureTools(ctx: TurnCtx) {
  const { safe, asked } = bodyGuard(ctx, "Give each measurement as a site and a number, such as waist 86.");
  return testSafe(ctx, [
    tool("log_measurements", `Save his body measurements when he tells you them on this turn ("waist 86, chest 104", "left arm 37.5", "my scale says 18 percent body fat"). items: one per site, value in that site's unit, as he said it. Sites: ${SITE_WORDS}. Girths are taken with a tape; "arm" without a side is ambiguous, so ask which side. from: for body fat or lean mass, where it came from (scale, dexa or other). day: another day, as 2026-12-07; today when left out. The same site on the same day again replaces the earlier figure. Returns what was saved and the app's own words. ${MEASURE_LIMITS} ${DAY_LIMITS}`,
      { items: z.array(z.object({ site: z.enum(SITE_KEYS), value: z.number() })).min(1).max(20), day: day.optional(), from: z.enum(["scale", "dexa", "other"]).optional() },
      async a => safe(() => {
        asked("Save measurements");
        const out = logMeasurements(a);
        return { saved: out.saved.map(s => ({ site: s.name, value: s.value, unit: s.unit })), day: out.day, words: out.words, note: TAPE_NOTE, message: `Saved ${out.saved.length} measurement${out.saved.length === 1 ? "" : "s"} for ${out.day}.` };
      })),
    tool("read_measurements", `Read his body measurements: tape girths, body scan girths and a scale's or report's body fat and lean mass, each site's figures in the last days (90 when left out), and the app's own sentence for each site (its latest figure and the change since the previous and the first, of the same kind). For a scan figure, when his repeat test is done, the sentence says whether a change is within the scan's own spread: pass that on. Read-only, on any turn. ${MEASURE_LIMITS} ${DAY_LIMITS}`,
      { days: z.number().int().min(1).max(730).optional() }, async a => safe(() => measurementsForBot(a.days ?? 90, new Date(), scanNoise(), scanHeight()))),
    tool("read_scans", `Read his body scans (a LiDAR recording of him turning on the spot in front of his phone on a tripod, measured by the app in code): for each scan in the last days (90 when left out), its day, where it came from, its state (measuring, measured, or refused with the app's plain reason), its quality, his height and the girths it measured (chest, waist, hips, neck, each thigh and calf) with how much of each outline was seen, or why a girth was withheld; and the newest scan's girths against the scan before, each with the app's own sentence. Until his set-up test (three scans in a row) is done, small changes are noise: pass on the app's line about it. Once it is done the sentences say which changes are bigger than this way of measuring wobbles: say them as they are. ${SCAN_LIMITS} Read-only, on any turn. ${DAY_LIMITS}`,
      { days: z.number().int().min(1).max(730).optional() }, async a => safe(() => scansForBot(a.days ?? 90))),
  ], ["read_measurements", "read_scans"]);
}
/** Said in the scan tool: what a scan's figures are and are not. */
export const SCAN_LIMITS = `Figures and fixed words only: the app never sends a picture of him and you never see one. Never comment on how he looks or on his shape, never compare him with anyone or with a norm, never give or work out a body fat figure from a scan (${NO_FAT}), and never call a change real when the app's sentence says it is within the noise. ${LIMITS_SCAN}`;
/** The scans for a bot: figures and words, never a file, a frame or an id beyond the day. */
export function scansForBot(days: number, now = new Date()) {
  const today = localDay(now), from = addDays(today, -(Math.max(1, Math.min(730, days)) - 1));
  const screen = scansScreen(now);
  const scans = screen.scans.filter(s => s.local_day >= from).map(s => {
    const f = s.figures;
    return {
      day: s.local_day, source: s.source === "record3d" ? "Record3D recording" : "Tavi app", state: s.state, ...(s.why ? { why: s.why } : {}), quality: s.quality || undefined,
      ...(f?.ok ? {
        height_cm: f.height.cm,
        girths_cm: Object.fromEntries(Object.entries(f.girths).map(([k, g]) => [SCAN_NAMES[k] ?? k, g.cm === null ? `withheld: ${g.withheld}` : g.cm])),
        seen: Object.fromEntries(Object.entries(f.girths).filter(([, g]) => g.cm !== null).map(([k, g]) => [SCAN_NAMES[k] ?? k, `${Math.round(g.seen * 100)}%`])),
      } : {}),
    };
  });
  return {
    scans, latest: screen.latest ? { day: screen.latest.scan.local_day, words: screen.latest.lines.map(l => l.words) } : null,
    ...(screen.no_repeat ? { noise_line: screen.no_repeat } : { repeat_test: `done with ${screen.noise!.scans} scans` }),
    note: SCAN_LIMITS,
  };
}
