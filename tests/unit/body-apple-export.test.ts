// The one-off history import (src/body/apple-export.ts, scripts/body/import-apple-export.mjs) against a made-up
// export.xml written by this test: thousands of records from two sources (a phone and a Watch), a sleep across
// midnight with the phone's pieces overlapping the Watch's, a record written in another time-zone offset, nested
// records and metadata, a comment, workouts with their statistics, Apple's own daily summaries, read in small chunks
// that split tags and letters. Steps come from one source a day; the night goes to the day he woke and is counted
// once; --since; keeping the days through the packet's path (replaced, never doubled; his own weight kept); the
// script's dry run changes nothing; and the script streams a 200 MB file under a 64 MB heap (memory stays flat).
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createReadStream, createWriteStream, statSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays } from "../../src/time.js";
import { attr, readAppleExport, stamp, summaryWords, TagScanner } from "../../src/body/apple-export.js";
import { keepHistory, lastPacket, packetWords } from "../../src/body/packet.js";
import { factsBetween } from "../../src/body/day.js";
import { addWeight, weightsBetween } from "../../src/body/weight.js";

setSetting("time.zone", "Australia/Sydney");
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const script = path.join(repo, "scripts", "body", "import-apple-export.mjs");

/* ---------- the scanner's parts ---------- */
const seen: string[] = [];
const sc = new TagScanner();
for (const part of ["<a x=\"1\"/><!-- a > b --><Rec", "ord type=\"T\" v=\"&lt;&amp;&#8217;\"/>", "text<", "/a>"]) sc.push(part, t => seen.push(t));
assert.deepEqual(seen, ['a x="1"/', 'Record type="T" v="&lt;&amp;&#8217;"/', "/a"]);
assert.equal(attr(seen[1], "v"), "<&’");
assert.equal(attr(seen[1], "missing"), undefined);
assert.deepEqual(stamp("2026-11-10 22:30:00 -0500"), { day: "2026-11-10", ms: Date.parse("2026-11-11T03:30:00Z") });

/* ---------- a made-up export ---------- */
const PHONE = 'sourceName="Pat’s iPhone" sourceVersion="17.1" device="&lt;&lt;HKDevice: 0x1&gt;, name:iPhone, model:iPhone&gt;&gt;"';
const WATCH = 'sourceName="Pat&#8217;s Apple Watch" sourceVersion="10.1" device="&lt;&lt;HKDevice: 0x2&gt;, name:Apple Watch, model:Watch&gt;&gt;"';
const t = (day: string, h: number, m: number, off = "+1100") => { const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10), h, m)); return `${d.toISOString().slice(0, 10)} ${d.toISOString().slice(11, 19)} ${off}`; };
const rec = (type: string, src: string, unit: string, a: string, b: string, value: string | number, inner = "") =>
  ` <Record type="${type}" ${src} unit="${unit}" creationDate="${b}" startDate="${a}" endDate="${b}" value="${value}"${inner ? `>\n${inner}\n </Record>` : "/>"}\n`;
const sleep = (src: string, a: string, b: string, value: string) => ` <Record type="HKCategoryTypeIdentifierSleepAnalysis" ${src} creationDate="${b}" startDate="${a}" endDate="${b}" value="HKCategoryValueSleepAnalysis${value}"/>\n`;
const DAYS = Array.from({ length: 30 }, (_, i) => addDays("2026-11-01", i));
const lines: string[] = [
  '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE HealthData [\n<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary|ClinicalRecord)*)>\n<!ATTLIST HealthData locale CDATA #REQUIRED>\n]>\n',
  '<HealthData locale="en_AU">\n <ExportDate value="2026-12-07 08:00:00 +1100"/>\n <Me HKCharacteristicTypeIdentifierBiologicalSex="HKBiologicalSexNotSet"/>\n <!-- made up for the test -->\n',
];
let records = 0;
const add = (s: string) => { lines.push(s); records += (s.match(/<Record /g) ?? []).length; };
for (const [i, day] of DAYS.entries()) {
  const watchDay = i < 20; // the Watch was worn the first 20 days
  for (let k = 0; k < 96; k++) {
    const h = 7 + Math.floor(k / 6), m = (k % 6) * 10;
    add(rec("HKQuantityTypeIdentifierStepCount", PHONE, "count", t(day, h, m), t(day, h, m + 9), 50));
    if (watchDay) add(rec("HKQuantityTypeIdentifierStepCount", WATCH, "count", t(day, h, m), t(day, h, m + 9), 60));
  }
  for (let k = 0; k < 288; k++) add(rec("HKQuantityTypeIdentifierHeartRate", WATCH, "count/min", t(day, 0, k * 5), t(day, 0, k * 5), 60 + (k % 30), '  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="0"/>'));
  add(rec("HKQuantityTypeIdentifierRestingHeartRate", WATCH, "count/min", t(day, 18, 0), t(day, 18, 0), 50 + (i % 5)));
  add(rec("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", WATCH, "ms", t(day, 14, 0), t(day, 14, 1), 90, '  <HeartRateVariabilityMetadataList>\n   <InstantaneousBeatsPerMinute bpm="62" time="2:00:01.00 pm"/>\n  </HeartRateVariabilityMetadataList>'));
  if (i === 0) continue; // the first night ends on the second day
  const prev = DAYS[i - 1];
  add(sleep(PHONE, t(prev, 22, 45), t(day, 6, 40), "InBed"));
  add(sleep(PHONE, t(prev, 23, 0), t(day, 6, 30), "AsleepUnspecified"));
  if (watchDay) {
    for (const [a, b, v] of [[t(prev, 23, 10), t(day, 1, 0), "AsleepCore"], [t(prev, 23, 30), t(day, 0, 30), "AsleepCore"], [t(day, 1, 0), t(day, 2, 0), "AsleepDeep"], [t(day, 2, 0), t(day, 4, 0), "AsleepCore"],
      [t(day, 4, 0), t(day, 5, 30), "AsleepREM"], [t(day, 5, 30), t(day, 5, 40), "Awake"], [t(day, 5, 40), t(day, 6, 20), "AsleepCore"]]) add(sleep(WATCH, a, b, v));
    add(rec("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", WATCH, "ms", t(day, 3, 0), t(day, 3, 1), 40));
    add(rec("HKQuantityTypeIdentifierHeartRateVariabilitySDNN", WATCH, "ms", t(day, 3, 30), t(day, 3, 31), 50));
  }
}
// another offset: written as the evening of the 10th in New York, which is the 11th in Sydney: counted on the 10th, as written
add(rec("HKQuantityTypeIdentifierStepCount", WATCH, "count", "2026-11-10 22:30:00 -0500", "2026-11-10 22:39:00 -0500", 100));
add(rec("HKQuantityTypeIdentifierBodyMass", PHONE, "lb", t("2026-11-05", 7, 0), t("2026-11-05", 7, 0), 181.6));
add(rec("HKQuantityTypeIdentifierBodyMass", PHONE, "kg", t("2026-11-06", 7, 0), t("2026-11-06", 7, 0), 82));
add(rec("HKQuantityTypeIdentifierActiveEnergyBurned", WATCH, "Cal", t("2026-11-05", 9, 0), t("2026-11-05", 9, 30), 400));
lines.push(' <ActivitySummary dateComponents="2026-11-05" activeEnergyBurned="512" activeEnergyBurnedGoal="600" activeEnergyBurnedUnit="Cal" appleMoveTime="0" appleMoveTimeGoal="0" appleExerciseTime="34" appleExerciseTimeGoal="30" appleStandHours="11" appleStandHoursGoal="12"/>\n');
lines.push(` <Correlation type="HKCorrelationTypeIdentifierFood" ${PHONE} creationDate="${t("2026-11-05", 12, 0)}" startDate="${t("2026-11-05", 12, 0)}" endDate="${t("2026-11-05", 12, 0)}">\n`);
add(rec("HKQuantityTypeIdentifierBodyMass", PHONE, "kg", t("2026-11-05", 12, 0), t("2026-11-05", 12, 0), 999)); // inside a correlation: never read
lines.push(" </Correlation>\n");
lines.push(` <Workout workoutActivityType="HKWorkoutActivityTypeTraditionalStrengthTraining" duration="48" durationUnit="min" ${WATCH} creationDate="${t("2026-11-05", 18, 18)}" startDate="${t("2026-11-05", 17, 30)}" endDate="${t("2026-11-05", 18, 18)}">\n  <MetadataEntry key="HKIndoorWorkout" value="1"/>\n  <WorkoutStatistics type="HKQuantityTypeIdentifierActiveEnergyBurned" startDate="${t("2026-11-05", 17, 30)}" endDate="${t("2026-11-05", 18, 18)}" sum="320" unit="Cal"/>\n  <WorkoutStatistics type="HKQuantityTypeIdentifierHeartRate" startDate="${t("2026-11-05", 17, 30)}" endDate="${t("2026-11-05", 18, 18)}" average="112" minimum="80" maximum="156" unit="count/min"/>\n </Workout>\n`);
lines.push(` <Workout workoutActivityType="HKWorkoutActivityTypeWalking" duration="35" durationUnit="min" totalDistance="2.9" totalDistanceUnit="km" totalEnergyBurned="150" totalEnergyBurnedUnit="Cal" ${WATCH} creationDate="${t("2026-11-06", 7, 35)}" startDate="${t("2026-11-06", 7, 0)}" endDate="${t("2026-11-06", 7, 35)}"/>\n`);
lines.push("</HealthData>\n");
const file = path.join(TEST_DIR, "export.xml");
writeFileSync(file, lines.join(""));
assert.ok(records > 13000, `thousands of records: ${records}`);

/* ---------- reading it ---------- */
const read = await readAppleExport(createReadStream(file, { highWaterMark: 777 })); // small chunks: tags and letters split across them
const day = (d: string) => read.days.find(x => x.day === d)!;
assert.equal(read.summary.records, records, "every record seen, the one inside the correlation too");
assert.equal(read.summary.first, "2026-11-01"); assert.equal(read.summary.last, "2026-11-30"); assert.equal(read.summary.days, 30);
assert.equal(day("2026-11-03").values.steps, 5760, "the Watch's steps when both counted them, never 4800 + 5760");
assert.equal(day("2026-11-25").values.steps, 4800, "the phone's on a day the Watch wasn't worn");
assert.equal(day("2026-11-10").values.steps, 5860, "a record in another offset counts on the day it was written");
assert.equal(day("2026-11-11").values.steps, 5760);
assert.equal(read.summary.steps_watch, 20);
const night = day("2026-11-05").sleep!;
assert.deepEqual({ asleep: night.asleep_min, in_bed: night.in_bed_min, core: night.core_min, deep: night.deep_min, rem: night.rem_min, awake: night.awake_min },
  { asleep: 420, in_bed: 475, core: 270, deep: 60, rem: 90, awake: 10 }, "across midnight, the Watch's alone, its overlapping piece once; in bed from the phone");
assert.equal(night.start, new Date(Date.parse("2026-11-04T23:10:00+11:00")).toISOString());
assert.equal(night.end, new Date(Date.parse("2026-11-05T06:20:00+11:00")).toISOString());
assert.equal(day("2026-11-01").sleep, undefined, "no night ended on the first day");
assert.equal(day("2026-11-25").sleep!.asleep_min, 450, "the phone's when it is the only source");
assert.equal(day("2026-11-05").values.hrv_ms, 45, "the overnight samples, not the afternoon's");
assert.equal(day("2026-11-25").values.hrv_ms, 90, "that day's samples when none were taken asleep");
assert.equal(day("2026-11-05").values.resting_pulse, 54);
assert.equal(Math.round(day("2026-11-05").values.weight_kg! * 10) / 10, 82.4, "pounds to kilograms; the one inside the correlation never read");
assert.equal(day("2026-11-05").values.active_kcal, 512, "Apple's own daily summary wins");
assert.deepEqual([day("2026-11-05").values.exercise_min, day("2026-11-05").values.stand_hours], [34, 11]);
assert.deepEqual(day("2026-11-05").workouts, [{ type: "Traditional Strength Training", start: "2026-11-05T06:30:00.000Z", end: "2026-11-05T07:18:00.000Z", minutes: 48, active_kcal: 320, avg_pulse: 112, max_pulse: 156 }]);
assert.deepEqual(day("2026-11-06").workouts, [{ type: "Walking", start: "2026-11-05T20:00:00.000Z", end: "2026-11-05T20:35:00.000Z", minutes: 35, active_kcal: 150, distance_m: 2900 }]);
assert.equal(read.summary.workouts, 2); assert.equal(read.summary.nights, 29); assert.equal(read.summary.weight, 2);
assert.match(summaryWords(read.summary), /^Read [\d,]+ records \([\d,]+ used\), 2026-11-01 to 2026-11-30: 30 days\. Sleep on 29 nights, resting pulse on 30 days, recovery measure on 30, steps on 30 \(the Watch's on 20, another source's on 10\), weight on 2, 2 workouts\.$/);
const later = await readAppleExport(createReadStream(file), { since: "2026-11-21" });
assert.deepEqual([later.summary.first, later.summary.days, later.summary.steps_watch, later.summary.nights], ["2026-11-21", 10, 0, 10]);

/* ---------- the script's dry run: says what it found, changes nothing ---------- */
const facts = () => (db.prepare("SELECT COUNT(*) n FROM body_facts").get() as { n: number }).n;
const cli = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: repo, env: { ...process.env, LH_QUIET: "1" }, encoding: "utf8", timeout: 120_000 });
let out = cli(file, "--dry-run");
assert.equal(out.status, 0, out.stdout + out.stderr);
assert.match(out.stdout, /Read [\d,]+ records .* 30 days\./);
assert.match(out.stdout, /Dry run: nothing was changed\./);
assert.equal(facts(), 0);
assert.match(cli().stdout, /^Use: node scripts\/body\/import-apple-export\.mjs/);
assert.match(cli(file, "--since", "Nov").stdout, /Write --since as 2024-01-01\./);
assert.match(cli(path.join(TEST_DIR, "nothing.xml")).stdout, /There is no file at/);

/* ---------- keeping it: the packet's path ---------- */
addWeight(83, "2026-11-05"); // typed by him: kept
const took = keepHistory(read.days);
assert.equal(took.days.length, 30);
assert.deepEqual(took.kept_own_weight, ["2026-11-05"]);
assert.match(packetWords(took), /^Took \d+ figures and 2 workouts for 30 days, 1 to 30 Nov\. Kept your own weight for 5 Nov\.$/);
const watch = (d: string, kind: string) => factsBetween(d, d, [kind]).filter(f => f.source === "watch");
assert.deepEqual(watch("2026-11-03", "steps").map(f => f.value), [5760]);
assert.equal(watch("2026-11-05", "sleep_min")[0].value, 420);
assert.equal(watch("2026-11-05", "workouts")[0].value, 1);
assert.deepEqual(weightsBetween("2026-11-05", "2026-11-06").map(w => w.kg), [83, 82]);
assert.equal(lastPacket(), null, "the history is not a daily packet");
const kept = facts();
keepHistory(read.days);
assert.equal(facts(), kept, "brought in again: replaced, never doubled");

/* ---------- flat memory: a 200 MB file through the script under a 64 MB heap ---------- */
const big = path.join(TEST_DIR, "big-export.xml");
const one = rec("HKQuantityTypeIdentifierHeartRate", WATCH, "count/min", t("2026-10-01", 7, 0), t("2026-10-01", 7, 0), 72, '  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="0"/>');
const block = one.repeat(Math.ceil((1 << 20) / one.length));
const ws = createWriteStream(big);
ws.write(lines[0] + lines[1]);
for (let i = 0; i < 200; i++) if (!ws.write(block)) await once(ws, "drain");
ws.write(rec("HKQuantityTypeIdentifierStepCount", WATCH, "count", t("2026-10-01", 8, 0), t("2026-10-01", 8, 9), 4321) + "</HealthData>\n");
ws.end(); await once(ws, "finish");
assert.ok(statSync(big).size > 200 * (1 << 20));
const started = Date.now();
out = spawnSync(process.execPath, ["--max-old-space-size=64", script, big, "--dry-run"], { cwd: repo, env: { ...process.env, LH_QUIET: "1" }, encoding: "utf8", timeout: 240_000 });
assert.equal(out.status, 0, `the script ran out of memory or failed: ${out.stdout}${out.stderr}`);
assert.match(out.stdout, /2026-10-01 to 2026-10-01: 1 days?\./);
console.log(`(streamed ${(statSync(big).size / 1048576).toFixed(0)} MB under a 64 MB heap in ${((Date.now() - started) / 1000).toFixed(1)} s)`);

console.log("body apple export: ok");
