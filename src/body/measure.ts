// Body measurements in the daily record: tape girths he types or says (source manual, ref tape:<day>, so a day's
// figure for a site entered again replaces it), a scale's or a DEXA report's body fat and lean mass as he gave them,
// and a body scan's girths (source scan, ref the scan's id; written by src/body/scan/service.ts). Every figure is
// stored as given or measured in code; every sentence is made in measure-words.ts. Tape and scan are never mixed.
import { addDays, localDay } from "../time.js";
import { addFact, changed, factsBetween, isDay, registerDayPart, removeFactsFor, type Fact } from "./day.js";
import {
  COMPOSITION_NOTE, dayWordsFor, FROM, lineWords, measureByKey, measureByKind, MEASURE_KINDS, MEASURES, TAPE_NOTE, waistHeightWords,
  type From, type MeasureDef, type MeasureEntry, type MeasureKey, type MeasureLine, type MeasureScreen,
} from "./measure-words.js";

const FIRST = "2000-01-01";
const round1 = (n: number) => Math.round(n * 10) / 10;
export type MeasureItem = { site: string; value: number };
export type Saved = { site: MeasureKey; name: string; value: number; unit: string };

/** Check one figure against its site's range; the value rounded to one decimal. */
export function checkItem(item: unknown): { def: MeasureDef; value: number } {
  const o = item as { site?: unknown; value?: unknown; cm?: unknown; percent?: unknown; kg?: unknown } | null;
  const def = typeof o?.site === "string" ? measureByKey(o.site) : null;
  if (!def) throw new Error(`Choose a site: ${MEASURES.map(m => m.key).join(", ")}.`);
  const raw = o!.value ?? (def.unit === "cm" ? o!.cm : def.unit === "%" ? o!.percent : o!.kg);
  if (typeof raw !== "number" || !Number.isFinite(raw)) throw new Error(`Give the ${def.short} as a number in ${def.unit === "%" ? "per cent" : def.unit}.`);
  if (raw < def.min || raw > def.max) throw new Error(`A ${def.short} of ${raw} ${def.unit} is outside ${def.min} to ${def.max} ${def.unit}. Check the figure.`);
  return { def, value: round1(raw) };
}

/** A session of tape figures (and any scale figures) for one day, today when left out. The same site on the same day
 * again replaces the earlier figure. from: where a body fat or lean mass figure came from (scale, dexa, other). */
export function logMeasurements(input: { items?: unknown; day?: unknown; from?: unknown }, now = new Date()) {
  const today = localDay(now);
  if (input.day !== undefined && !isDay(input.day)) throw new Error("Write the day as 2026-12-07.");
  const day = (input.day as string | undefined) ?? today;
  if (day > today) throw new Error("Measurements can't be for a day that hasn't come yet.");
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 20) throw new Error("Give between 1 and 20 measurements.");
  const checked = input.items.map(checkItem);
  const seen = new Set<string>();
  for (const c of checked) { if (seen.has(c.def.key)) throw new Error(`The ${c.def.short} is given twice.`); seen.add(c.def.key); }
  if (input.from !== undefined && !(FROM as readonly unknown[]).includes(input.from)) throw new Error("Say where the body fat figure came from: scale, dexa or other.");
  const from = input.from as From | undefined;
  const saved: Saved[] = [];
  for (const c of checked) {
    const composition = c.def.unit !== "cm";
    addFact({ source: "manual", kind: c.def.kind, value: c.value, unit: c.def.unit, day, at: now, ref: `tape:${day}`, detail: composition ? { from: from ?? "other" } : { tape: true } }, now);
    saved.push({ site: c.def.key, name: c.def.name, value: c.value, unit: c.def.unit });
  }
  changed("measure");
  return { day, saved, words: dayWordsFor("tape", checked) };
}
/** Every tape (and scale) figure he gave for a day, gone. */
export function removeMeasurementsFor(day: unknown) {
  if (!isDay(day)) throw new Error("Write the day as 2026-12-07.");
  const n = removeFactsFor("manual", `tape:${day}`);
  if (!n) throw new Error("There are no measurements for that day.");
  changed("measure");
  return { deleted: n, day };
}

const entryOf = (f: Fact): MeasureEntry => ({ id: f.id, day: f.local_day, value: f.value!, source: f.source === "scan" ? "scan" : "tape", ...(typeof f.detail.from === "string" ? { from: f.detail.from } : {}) });
/** The measurement facts between two days, oldest first: tape (manual) and scan only. */
export function measureFacts(from = FIRST, to?: string, now = new Date()) {
  return factsBetween(from, to ?? localDay(now), MEASURE_KINDS).filter(f => (f.source === "manual" || f.source === "scan") && f.value !== null);
}
/** Each site's line: its tape and scan figures apart, a day a figure (a later one on the same day wins), and its sentence.
 * height: his height from a body scan, for the waist against height (none without one). */
export function measureLines(facts: readonly Fact[], today: string, noise: (key: MeasureKey) => number | null = () => null, height: number | null = null): MeasureLine[] {
  const out: MeasureLine[] = [];
  for (const def of MEASURES) {
    const mine = facts.filter(f => f.kind === def.kind);
    if (!mine.length) continue;
    const byDay = (source: "tape" | "scan") => {
      const m = new Map<string, MeasureEntry>();
      for (const f of mine.map(entryOf).filter(e => e.source === source)) m.set(f.day, f);
      return [...m.values()].sort((a, b) => a.day.localeCompare(b.day));
    };
    const tape = byDay("tape"), scan = byDay("scan");
    const latest = [tape.at(-1), scan.at(-1)].filter(Boolean).sort((a, b) => a!.day.localeCompare(b!.day)).at(-1)!;
    let words = lineWords(def, latest.source === "scan" ? scan : tape, today, latest.source === "scan" ? noise(def.key) : null);
    if (def.key === "waist" && height && words) words = `${words} ${waistHeightWords(latest.value, height)}`;
    out.push({ key: def.key, name: def.name, unit: def.unit, tape, scan, words });
  }
  return out;
}
/** The Measurements section: every site's lines, the days he typed figures on, and the two fixed notes. */
export function measureScreen(now = new Date(), noise?: (key: MeasureKey) => number | null, height: number | null = null): MeasureScreen {
  const today = localDay(now), facts = measureFacts(FIRST, today, now);
  const days = new Map<string, number>();
  for (const f of facts.filter(f => f.source === "manual")) days.set(f.local_day, (days.get(f.local_day) ?? 0) + 1);
  return {
    lines: measureLines(facts, today, noise, height),
    tape_days: [...days].map(([day, count]) => ({ day, count })).sort((a, b) => b.day.localeCompare(a.day)),
    note: TAPE_NOTE, composition_note: COMPOSITION_NOTE,
    last_day: facts.length ? facts.reduce((a, f) => f.local_day > a ? f.local_day : a, facts[0].local_day) : null,
  };
}
/** For a bot: the figures in the last `days` days (tape and scan apart), every site's latest with its sentence. */
export function measurementsForBot(days = 90, now = new Date(), noise?: (key: MeasureKey) => number | null, height: number | null = null) {
  const today = localDay(now), from = addDays(today, -(Math.max(1, Math.min(730, days)) - 1));
  const lines = measureLines(measureFacts(FIRST, today, now), today, noise, height);
  return {
    from, to: today,
    sites: lines.map(l => {
      const recent = (list: MeasureEntry[]) => list.filter(e => e.day >= from).map(e => ({ day: e.day, value: e.value, ...(e.from ? { from: e.from } : {}) }));
      return { site: l.key, name: l.name, unit: l.unit, words: l.words, tape: recent(l.tape), scan: recent(l.scan) };
    }).filter(s => s.tape.length || s.scan.length),
    note: `${TAPE_NOTE} ${COMPOSITION_NOTE}`,
  };
}

registerDayPart("measure", day => {
  const facts = factsBetween(day, day, MEASURE_KINDS).filter(f => (f.source === "manual" || f.source === "scan") && f.value !== null);
  if (!facts.length) return null;
  const pick = (source: "manual" | "scan") => {
    const m = new Map<string, { def: MeasureDef; value: number }>();
    for (const f of facts.filter(f => f.source === source)) { const def = measureByKind(f.kind); if (def) m.set(def.key, { def, value: f.value! }); }
    return MEASURES.map(d => m.get(d.key)).filter((x): x is { def: MeasureDef; value: number } => !!x);
  };
  const tape = pick("manual"), scan = pick("scan");
  return {
    title: "Measurements",
    figures: [...tape.map(f => ({ label: `${f.def.name.replace(/ \(at the navel\)$/, "")} (tape)`, value: f.value, unit: f.def.unit })),
      ...scan.map(f => ({ label: `${f.def.name.replace(/ \(at the navel\)$/, "")} (scan)`, value: f.value, unit: f.def.unit }))],
    words: [dayWordsFor("tape", tape), dayWordsFor("scan", scan)].filter(Boolean).join(" "),
  };
});
