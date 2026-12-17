// Body measurements: tape girths and a scale's figures into the daily record (source manual), a day's figure for a site
// entered again replaces it, ranges refused, a day's figures removed together; each site's line with tape and scan kept
// apart and the fixed sentences; the day part; the routes; and the two tools (saving only on a turn he asked for, a
// test turn saves nothing, reading on any turn, figures and words only). Made-up figures only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { setSetting } from "../../src/store/proactive.js";
import { db } from "../../src/store/db.js";
import { addFact, factsBetween } from "../../src/body/day.js";
import { daySummary } from "../../src/body/day-parts.js";
import { logMeasurements, measureScreen, measurementsForBot, removeMeasurementsFor } from "../../src/body/measure.js";
import { changeWords, lineWords, TAPE_NOTE, waistHeightWords } from "../../src/body/measure-words.js";
import { scanHeight } from "../../src/body/scan/noise.js";
import { bodyRoute } from "../../src/body/routes.js";
import { NEVER } from "../../src/body/words.js";
import { createBot } from "../../src/hq/bots.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { bodyMeasureTools } from "../../src/hq/toolbox/body-measure.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");
const at = (day: string) => new Date(`${day}T01:00:00Z`); // 11 or 12 in the morning in Sydney, the same day

/* ---------- the words ---------- */
assert.equal(changeWords(86, 87.8, "2026-03-02", "2026-12-07", "cm"), "down 1.8 cm since 2 Mar");
assert.equal(changeWords(87, 86.6, "2025-11-30", "2026-12-07", "cm"), "up 0.4 cm since 30 Nov 2025");
assert.equal(changeWords(86, 86, "2026-11-30", "2026-12-07", "cm"), "the same as on 30 Nov");
assert.equal(lineWords({ name: "Waist (at the navel)", unit: "cm" }, [{ id: "a", day: "2026-12-07", value: 86, source: "tape" }], "2026-12-07"), "Waist 86.0 cm (tape, 7 Dec). The first entry.");
assert.equal(lineWords({ name: "Waist (at the navel)", unit: "cm" }, [
  { id: "a", day: "2026-10-12", value: 88, source: "tape" }, { id: "b", day: "2026-11-30", value: 86.5, source: "tape" }, { id: "c", day: "2026-12-07", value: 86, source: "tape" },
], "2026-12-07"), "Waist 86.0 cm (tape, 7 Dec), down 0.5 cm since 30 Nov, and down 2.0 cm since 12 Oct.");
assert.equal(lineWords({ name: "Waist (at the navel)", unit: "cm" }, [
  { id: "a", day: "2026-11-30", value: 86.4, source: "scan" }, { id: "b", day: "2026-12-07", value: 86.0, source: "scan" },
], "2026-12-07", 1.2), "Waist 86.0 cm (scan, 7 Dec), down 0.4 cm since 30 Nov. That is within 1.2 cm, this way of measuring's own spread.");

/* ---------- saving ---------- */
const first = logMeasurements({ items: [{ site: "waist", value: 88 }, { site: "chest", value: 104.04 }, { site: "upper_arm_l", value: 36.5 }] }, at("2026-10-12"));
assert.equal(first.day, "2026-10-12");
assert.deepEqual(first.saved.map(s => [s.site, s.value, s.unit]), [["waist", 88, "cm"], ["chest", 104, "cm"], ["upper_arm_l", 36.5, "cm"]]);
assert.equal(first.words, "Tape: waist 88.0 cm, chest 104.0 cm, left upper arm 36.5 cm.");
const facts = factsBetween("2026-10-12", "2026-10-12");
assert.ok(facts.every(f => f.source === "manual" && f.ref === "tape:2026-10-12" && f.unit === "cm"), "tape figures are his own entries, a ref a day");
assert.deepEqual(facts.map(f => f.kind).sort(), ["girth_chest", "girth_upper_arm_l", "girth_waist"]);
// The same site again that day replaces it.
logMeasurements({ items: [{ site: "waist", value: 87.5 }] }, at("2026-10-12"));
assert.equal(factsBetween("2026-10-12", "2026-10-12", ["girth_waist"]).length, 1);
assert.equal(factsBetween("2026-10-12", "2026-10-12", ["girth_waist"])[0].value, 87.5);
logMeasurements({ items: [{ site: "waist", value: 86.5 }, { site: "body_fat", value: 21.4 }, { site: "lean_mass", value: 63 }], from: "scale" }, at("2026-11-30"));
const scale = factsBetween("2026-11-30", "2026-11-30", ["body_fat_pct"])[0];
assert.equal(scale.unit, "%"); assert.equal(scale.detail.from, "scale", "labelled as he gave it");
logMeasurements({ items: [{ site: "waist", value: 86 }] }, at("2026-12-07"));
// Refused: out of range, an unknown site, twice in one session, a day to come, nothing.
const refused = (input: Parameters<typeof logMeasurements>[0], why: RegExp) => assert.throws(() => logMeasurements(input, at("2026-12-07")), why);
refused({ items: [{ site: "waist", value: 8.6 }] }, /outside 40 to 200 cm/);
refused({ items: [{ site: "elbow", value: 30 }] }, /Choose a site/);
refused({ items: [{ site: "waist", value: 86 }, { site: "waist", value: 87 }] }, /given twice/);
refused({ items: [{ site: "waist", value: 86 }], day: "2026-12-09" }, /hasn't come yet/);
refused({ items: [] }, /between 1 and 20/);
refused({ items: [{ site: "body_fat", value: 20 }], from: "guess" }, /scale, dexa or other/);

/* ---------- the screen, with a scan's figures beside the tape ---------- */
addFact({ source: "scan", kind: "girth_waist", value: 86.4, unit: "cm", ref: "scan_0000000000000001", day: "2026-11-30", at: at("2026-11-30") });
addFact({ source: "scan", kind: "girth_waist", value: 85.9, unit: "cm", ref: "scan_0000000000000002", day: "2026-12-07", at: at("2026-12-07") });
let screen = measureScreen(at("2026-12-07"));
const waist = screen.lines.find(l => l.key === "waist")!;
assert.deepEqual(waist.tape.map(e => [e.day, e.value]), [["2026-10-12", 87.5], ["2026-11-30", 86.5], ["2026-12-07", 86]], "tape alone");
assert.deepEqual(waist.scan.map(e => [e.day, e.value]), [["2026-11-30", 86.4], ["2026-12-07", 85.9]], "scan alone, never in the tape line");
assert.equal(waist.words, "Waist 85.9 cm (scan, 7 Dec), down 0.5 cm since 30 Nov.", "the newest kind's own line");
assert.deepEqual(screen.lines.map(l => l.key), ["chest", "waist", "upper_arm_l", "body_fat", "lean_mass"], "the apps' order");
assert.deepEqual(screen.tape_days.map(d => d.day), ["2026-12-07", "2026-11-30", "2026-10-12"]);
assert.equal(screen.note, TAPE_NOTE);
// With his repeat test done, a scan's change under the smallest worth reporting says so.
screen = measureScreen(at("2026-12-07"), key => key === "waist" ? 1.2 : null);
assert.match(screen.lines.find(l => l.key === "waist")!.words!, /within 1\.2 cm/);
for (const l of screen.lines) for (const w of NEVER) assert.ok(!w.test(l.words ?? ""), `${l.words} must not say ${w}`);
// The waist against his height (NICE NG246, src/body/ranges.ts), only with a height a body scan measured.
assert.ok(!/height/.test(measureScreen(at("2026-12-07")).lines.find(l => l.key === "waist")!.words!), "no height, no ratio");
assert.equal(scanHeight(), null, "no scan, no height");
{
  const row = db.prepare("INSERT INTO body_scans(id,taken_at,local_day,source,device,frames,state,files,set_up,created_at,figures_json) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  row.run("scan_00000000000000a1", "2026-12-01T08:00:00.000Z", "2026-12-01", "tavi-app", "", 100, "measured", "{}", null, "2026-12-01T08:00:00.000Z", JSON.stringify({ ok: true, height: { cm: 177.6 }, girths: {} }));
  row.run("scan_00000000000000a2", "2026-12-05T08:00:00.000Z", "2026-12-05", "tavi-app", "", 100, "failed", "{}", null, "2026-12-05T08:00:00.000Z", "{}");
  assert.equal(scanHeight(), 177.6, "the latest measured scan's height");
  db.exec("DELETE FROM body_scans");
}
screen = measureScreen(at("2026-12-07"), undefined, 178);
assert.equal(screen.lines.find(l => l.key === "waist")!.words, "Waist 85.9 cm (scan, 7 Dec), down 0.5 cm since 30 Nov. With your scanned height of 178 cm, your waist is 0.48 of your height, within the guideline range of 0.40 to 0.49.");
assert.ok(!/height/.test(screen.lines.find(l => l.key === "chest")!.words!), "the waist line only");
const ratio = [waistHeightWords(68, 178), waistHeightWords(92, 178), waistHeightWords(110, 178)];
assert.deepEqual(ratio, [
  "With your scanned height of 178 cm, your waist is 0.38 of your height, under the guideline range of 0.40 to 0.49.",
  "With your scanned height of 178 cm, your waist is 0.52 of your height. The guideline range is 0.40 to 0.49; 0.50 to 0.59 counts as increased risk.",
  "With your scanned height of 178 cm, your waist is 0.62 of your height. The guideline range is 0.40 to 0.49; 0.60 or more counts as high risk.",
]);
for (const text of ratio) for (const w of NEVER) assert.ok(!w.test(text), `${text} must not say ${w}`);
assert.deepEqual(measurementsForBot(90, at("2026-12-07"), undefined, 178).sites.find(x => x.site === "waist")!.words, screen.lines.find(l => l.key === "waist")!.words, "a bot hears the same line");

/* ---------- the day part ---------- */
const part = daySummary("2026-12-07").parts.measure;
assert.equal(part.words, "Tape: waist 86.0 cm. Body scan: waist 85.9 cm.");
assert.deepEqual(part.figures.map(f => f.label), ["Waist (tape)", "Waist (scan)"]);
assert.equal(daySummary("2026-11-30").parts.measure.words, "Tape: waist 86.5 cm. As given: body fat 21.4%, lean mass 63.0 kg. Body scan: waist 86.4 cm.");
assert.ok(!("measure" in daySummary("2026-12-01").parts), "nothing that day");

/* ---------- removing a day ---------- */
assert.deepEqual(removeMeasurementsFor("2026-10-12"), { deleted: 3, day: "2026-10-12" });
assert.throws(() => removeMeasurementsFor("2026-10-12"), /no measurements/);
assert.equal(factsBetween("2026-11-30", "2026-11-30", ["girth_waist"]).length, 2, "the scan's figure on another day's ref stays");

/* ---------- the routes ---------- */
const route = async (tail: string, method = "GET", data?: unknown) => {
  let status = 0, value: unknown;
  const handled = await bodyRoute(`/body${tail}`, method, new URL(`http://local/api/hq/body${tail}`), async () => (data ?? {}) as Record<string, unknown>, (s, v) => { status = s; value = v; }, () => undefined);
  return { handled, status, value: value as Record<string, unknown> };
};
let r = await route("/measurements");
assert.equal(r.status, 200); assert.ok(Array.isArray(r.value.lines));
r = await route("/measurements", "POST", { items: [{ site: "hips", value: 101 }], day: "2026-12-07" });
assert.equal(r.status, 200); assert.equal(r.value.words, "Tape: hips 101.0 cm.");
await assert.rejects(route("/measurements", "POST", { items: [{ site: "hips", value: 101 }], colour: "red" }), /can't be changed here/);
r = await route("/measurements/day/2026-12-07", "DELETE");
assert.equal(r.value.deleted, 2);
assert.equal((await route("/measurements", "PUT")).status, 405);

/* ---------- the tools ---------- */
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
let job = 0;
const turn = (o: { asked?: boolean; background?: boolean; test?: boolean } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.bot = lead.id; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.test) ctx.test = true;
  return ctx;
};
const call = async (ctx: TurnCtx, name: string, args: Record<string, unknown> = {}) => {
  const result = await bodyMeasureTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  const text = (result.content[0] as { text: string }).text;
  try { return JSON.parse(text); } catch { return { text }; }
};
const asked = await call(turn({ asked: true }), "log_measurements", { items: [{ site: "waist", value: 85.5 }, { site: "chest", value: 103 }] });
assert.equal(asked.message, "Saved 2 measurements for 2026-12-07.".replace("2026-12-07", asked.day));
assert.deepEqual(asked.saved, [{ site: "Waist (at the navel)", value: 85.5, unit: "cm" }, { site: "Chest", value: 103, unit: "cm" }]);
assert.ok(!JSON.stringify(asked).includes("fact_"), "no ids");
const before = factsBetween("2000-01-01", "2100-01-01").length;
assert.match((await call(turn({ asked: false }), "log_measurements", { items: [{ site: "waist", value: 85 }] })).error, /only when the owner asks/);
assert.match((await call(turn({ asked: true, background: true }), "log_measurements", { items: [{ site: "waist", value: 85 }] })).error, /only when the owner asks/);
const test = await call(turn({ asked: true, test: true }), "log_measurements", { items: [{ site: "waist", value: 85 }] });
assert.ok(!test.saved && /nothing was saved/.test(test.text), "a test turn saves nothing");
assert.equal(factsBetween("2000-01-01", "2100-01-01").length, before);
const read = await call(turn({ background: true }), "read_measurements", { days: 365 });
assert.ok(read.sites.some((s: { site: string; tape: unknown[] }) => s.site === "waist" && s.tape.length));
assert.match(read.note, /about 2 cm/);
const description = bodyMeasureTools(turn()).map(t => t.description).join(" ");
assert.match(description, /Never comment on how he looks/); assert.match(description, /never work out a body fat figure yourself/);

console.log("body-measure: tape and scale figures saved, replaced and removed by day; tape and scan apart; the day part, routes and tools");
