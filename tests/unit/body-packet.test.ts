// The Watch's daily packet (POST /api/shortcut/watch): its door is the Shortcut door's own (the same key and checks,
// copied from shortcut.test.ts: a good key in X-Tavi-Key or Bearer, one plain refusal for any fault, the rate limit, a
// key taken away stops at once, and no key in anything printed or kept). Its three shapes (Tavi's JSON, Health Auto
// Export's JSON, plain lines in loose formats, as text, a form or form fields); one fact a kind a day, a later packet
// replacing the earlier; range checks; zero as empty; his own weight winning; unknown names counted; the one-line
// answer word for word. Made-up figures only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays, localDay } from "../../src/time.js";
import { allow, checkShortcutKey, LIMITS, PACKET_LIMITS, pairShortcut, REFUSED, resetLimits, TOO_MANY, unpairShortcut } from "../../src/gateway/shortcut.js";
import { handleWatchPacket } from "../../src/body/packet-door.js";
import { daysWords, lastPacket, packetWords } from "../../src/body/packet.js";
import { fieldValue, minutesOf, numberAndUnit, whenOf } from "../../src/body/packet-parse.js";
import { factsBetween, factsFor } from "../../src/body/day.js";
import { addWeight, weightsBetween } from "../../src/body/weight.js";

const printed: string[] = [];
for (const k of ["log", "warn", "error", "info"] as const) {
  const orig = console[k].bind(console);
  console[k] = (...a: unknown[]) => (printed.push(a.map(String).join(" ")), orig(...a));
}
setSetting("time.zone", "Australia/Sydney");
const today = localDay(), yesterday = addDays(today, -1);

/* ---------- loose values and dates ---------- */
assert.deepEqual(numberAndUnit("8,421 steps"), { n: 8421, unit: "steps" });
assert.deepEqual(numberAndUnit("82,4 kg"), { n: 82.4, unit: "kg" });
assert.deepEqual(numberAndUnit("1,234,567"), { n: 1234567, unit: "" });
assert.equal(numberAndUnit("none"), null);
for (const [raw, min] of [["6h 40m", 400], ["6 h 40 min", 400], ["6 hr 40 min", 400], ["6 hours, 40 minutes", 400], ["6:40:00", 400], ["402 min", 402], ["24000 s", 400], ["6.5 h", 390]] as const)
  assert.equal(Math.round(minutesOf(raw)!.min), min, raw);
assert.deepEqual(minutesOf("402"), { min: 402, bare: true });
// clock text as Shortcuts prints a duration: h:mm:ss over an hour, mm:ss under; h:mm only for an hours field or unit
assert.equal(minutesOf("6:12:30")!.min, 372.5);
assert.equal(minutesOf("45:00")!.min, 45);
assert.equal(Math.round(minutesOf("6:40")!.min * 60), 400, "6:40 alone is 6 min 40 s");
assert.equal(minutesOf("6:40", { hours: true })!.min, 400);
assert.equal(minutesOf("6:40 h")!.min, 400);
assert.equal(minutesOf("45:00 min")!.min, 45);
// the first number, whatever follows it
assert.equal(fieldValue("resting_pulse", "52 count/min"), 52);
assert.equal(fieldValue("weight_kg", "81.4 kg"), 81.4);
assert.equal(fieldValue("steps", "8,421"), 8421);
// the recovery measure in seconds is made ms, never dropped
assert.equal(fieldValue("hrv_ms", "0.048"), 48);
assert.equal(fieldValue("hrv_ms", "0.05 s"), 50);
assert.equal(fieldValue("hrv_ms", "48 ms"), 48);
assert.equal(fieldValue("hrv_ms", 0.051, "s"), 51);
assert.equal(fieldValue("distance_m", "6.2 km"), 6200);
assert.equal(fieldValue("distance_m", "3.1"), 3100, "a bare small distance is kilometres");
assert.equal(Math.round(fieldValue("active_kcal", "1724 kJ")!), 412);
assert.equal(Math.round(fieldValue("weight_kg", "181.6 lb")! * 10) / 10, 82.4);
assert.equal(fieldValue("blood_oxygen_pct", "0.97"), 97);
const clock = { today: "2026-12-08", at: (day: string, h: number, m: number) => Date.parse(`${day}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00+11:00`) };
for (const raw of ["2026-12-08", "8 Dec 2026", "8 December 2026", "Tuesday, 8 December 2026", "Dec 8, 2026", "December 8, 2026", "08/12/2026", "8/12/26", "today"])
  assert.equal(whenOf(raw, clock)?.day, "2026-12-08", raw);
assert.equal(whenOf("12/31/2026")?.day, "2026-12-31", "month first when the day can't be the month");
assert.equal(whenOf("yesterday", clock)?.day, "2026-12-07");
assert.equal(new Date(whenOf("8 Dec 2026 at 6:12 am", clock)!.ms!).toISOString(), "2026-12-07T19:12:00.000Z", "a time with no offset is his local time");
assert.equal(new Date(whenOf("2026-12-08 06:12:00 +1100")!.ms!).toISOString(), "2026-12-07T19:12:00.000Z");
assert.equal(new Date(whenOf("Dec 8, 2026 at 10:05 PM", clock)!.ms!).toISOString(), "2026-12-08T11:05:00.000Z");
assert.equal(whenOf("not a date", clock), null);
assert.equal(daysWords(["2026-12-08"]), "8 Dec");
assert.equal(daysWords(["2026-12-07", "2026-12-08"]), "7 and 8 Dec");
assert.equal(daysWords(["2026-11-30", "2026-12-01"]), "30 Nov and 1 Dec");
assert.equal(daysWords(["2026-12-04", "2026-12-05", "2026-12-08"]), "3 days, 4 to 8 Dec");

/* ---------- the door ---------- */
const { key } = pairShortcut("iPhone");
const server = createServer((req, res) => void handleWatchPacket(req, res, new URL(req.url ?? "/", "http://local")));
await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/shortcut/watch`;
// Each packet starts with the limit cleared, except where the limit itself is tried (counted: true).
const post = async (o: { key?: string | null; header?: string; json?: unknown; body?: BodyInit; type?: string; query?: string; counted?: boolean }) => {
  if (!o.counted) resetLimits();
  const headers: Record<string, string> = {};
  if (o.key !== null) headers[o.header ?? "X-Tavi-Key"] = (o.header === "Authorization" ? "Bearer " : "") + (o.key ?? key);
  if (o.json !== undefined) headers["Content-Type"] = "application/json";
  else if (o.type) headers["Content-Type"] = o.type;
  const r = await fetch(`${base}${o.query ?? ""}`, { method: "POST", headers, body: o.json !== undefined ? JSON.stringify(o.json) : o.body });
  return { status: r.status, text: await r.text(), type: r.headers.get("content-type") ?? "" };
};
const watch = (day: string, kind: string) => factsBetween(day, day, [kind]).filter(f => f.source === "watch");

// A bad or missing key: the same plain refusal, whatever was wrong; nothing kept
const refusals = [await post({ key: "ABCD-EFGH-JKMN-PQRS", json: { day: "2026-11-20", steps: 1 } }), await post({ key: null, json: { steps: 1 } }), await post({ key: "", json: { steps: 1 } }), await post({ header: "Authorization", key: "nope", json: { steps: 1 } }), await post({ key: "x".repeat(500), json: { steps: 1 } })];
for (const x of refusals) assert.deepEqual([x.status, x.text], [401, REFUSED], "the same refusal, saying nothing about why");
assert.equal((db.prepare("SELECT COUNT(*) n FROM body_facts").get() as { n: number }).n, 0, "nothing kept from a refused packet");
assert.equal(lastPacket(), null);

/* ---------- shape 1: Tavi's own packet ---------- */
let r = await post({ json: {
  day: "2026-11-20", source: "shortcut",
  sleep: { asleep_min: 402, in_bed_min: 455, core_min: 230, deep_min: 62, rem_min: 110, awake_min: 18, start: "2026-11-19T23:10:00+11:00", end: "2026-11-20T06:20:00+11:00" },
  resting_pulse: 52, hrv_ms: 48, walking_pulse: 96, breaths_per_min: 14.2, blood_oxygen_pct: 0.96, wrist_temp_delta: -0.12, vo2max: 41.3,
  steps: 8421, distance_m: 6200, flights: 9, active_kcal: 512, exercise_min: 34, stand_hours: 11,
  workouts: [{ type: "Traditional Strength Training", start: "2026-11-20T17:30:00+11:00", end: "2026-11-20T18:18:00+11:00", active_kcal: 320, avg_pulse: 112, max_pulse: 156 }],
  favourite_colour: "green", mood: 7,
} });
assert.equal(r.status, 200, r.text);
assert.match(r.type, /^text\/plain/);
assert.equal(r.text, "Took 14 figures and 1 workout for 20 Nov. 2 names not known.");
assert.equal(watch("2026-11-20", "resting_pulse")[0].value, 52);
assert.equal(watch("2026-11-20", "resting_pulse")[0].unit, "a minute");
assert.equal(watch("2026-11-20", "blood_oxygen")[0].value, 96, "a fraction is a percentage");
const sleep = watch("2026-11-20", "sleep_min")[0];
assert.equal(sleep.value, 402);
assert.deepEqual(sleep.detail, { in_bed_min: 455, core_min: 230, deep_min: 62, rem_min: 110, awake_min: 18, start: "2026-11-19T12:10:00.000Z", end: "2026-11-19T19:20:00.000Z" });
const workouts = watch("2026-11-20", "workouts")[0];
assert.equal(workouts.value, 1);
assert.deepEqual(workouts.detail.list, [{ type: "Traditional Strength Training", start: "2026-11-20T06:30:00.000Z", end: "2026-11-20T07:18:00.000Z", minutes: 48, active_kcal: 320, avg_pulse: 112, max_pulse: 156 }]);
assert.ok(factsFor("2026-11-20").every(f => f.source === "watch" && f.ref === "2026-11-20"), "every fact is the Watch's, its ref the day");
const last = lastPacket()!;
assert.equal(last.via, "packet"); assert.deepEqual(last.days, ["2026-11-20"]); assert.equal(last.figures, 15);

// The same day again: replaced, never doubled; kinds it doesn't carry stay as they were
r = await post({ json: { day: "2026-11-20", steps: 9100, resting_pulse: 53 } });
assert.equal(r.text, "Took 2 figures for 20 Nov.");
assert.deepEqual(watch("2026-11-20", "steps").map(f => f.value), [9100]);
assert.deepEqual(watch("2026-11-20", "resting_pulse").map(f => f.value), [53]);
assert.equal(watch("2026-11-20", "hrv_ms")[0].value, 48, "a kind the later packet didn't carry is kept");

// Several days in one request, as a list and as { days }; ranges; zero is empty; JSON answer with ?format=json
r = await post({ json: [{ day: "2026-11-21", resting_pulse: 400, steps: 7000, sleep: { asleep_min: 1800 } }, { day: "2026-11-22", resting_pulse: 0, steps: "8,000", hrv_ms: 51 }], query: "?format=json" });
assert.equal(r.status, 200);
let j = JSON.parse(r.text);
assert.equal(j.reply, "Took 3 figures for 21 and 22 Nov. Dropped 2: resting pulse 400 out of range, sleep 30 h 00 out of range. 1 figure empty.");
assert.deepEqual(j.took.days, ["2026-11-21", "2026-11-22"]);
assert.equal(watch("2026-11-21", "resting_pulse").length, 0, "a resting pulse of 400 is never kept");
assert.equal(watch("2026-11-21", "sleep_min").length, 0, "nor a 30 hour sleep");
assert.equal(watch("2026-11-22", "steps")[0].value, 8000);
r = await post({ json: { days: [{ day: "2026-11-23", hrv_ms: 47 }] } });
assert.equal(r.text, "Took 1 figure for 23 Nov.");
r = await post({ json: { day: addDays(today, 5), steps: 100 } });
assert.match(r.text, /^Nothing to keep in that packet\. Dropped 1: figures for \d{4}-\d{2}-\d{2}, a day that can't be right\.$/);
assert.deepEqual([(await post({ body: "{not json", type: "application/json" })).text], ["That isn't readable JSON."]);
assert.equal((await post({ json: { day: "the 40th" } })).status, 400);

/* ---------- weight: his own entry wins ---------- */
addWeight(83.1, "2026-11-24");
r = await post({ json: [{ day: "2026-11-24", weight_kg: 84.0 }, { day: "2026-11-25", weight_kg: "185 lb" }] });
assert.equal(r.text, "Took 1 figure for 25 Nov. Kept your own weight for 24 Nov.");
assert.deepEqual(weightsBetween("2026-11-24", "2026-11-25").map(w => w.kg), [83.1, 83.9]);
addWeight(82.6, "2026-11-25"); // typed after the Watch's: his is the one
assert.deepEqual(weightsBetween("2026-11-25", "2026-11-25").map(w => w.kg), [82.6]);

/* ---------- shape 2: Health Auto Export ---------- */
const hae = { data: {
  metrics: [
    { name: "step_count", units: "count", data: [
      { date: "2026-11-26 00:00:00 +1100", qty: 6000, source: "Pat's iPhone" }, { date: "2026-11-26 00:00:00 +1100", qty: 7400, source: "Pat's Apple Watch" },
      { date: "2026-11-27 00:00:00 +1100", qty: 3000, source: "Pat's iPhone" }, { date: "2026-11-27 12:00:00 +1100", qty: 2500, source: "Pat's iPhone" },
    ] },
    { name: "Resting Heart Rate", units: "count/min", data: [{ date: "2026-11-26 00:00:00 +1100", qty: 51 }, { date: "2026-11-27 00:00:00 +1100", qty: 55 }] },
    { name: "heart_rate_variability", units: "ms", data: [{ date: "2026-11-26 00:00:00 +1100", qty: 40 }, { date: "2026-11-26 03:00:00 +1100", qty: 50 }] },
    { name: "active_energy", units: "kJ", data: [{ date: "2026-11-26 00:00:00 +1100", qty: 2092 }] },
    { name: "weight_body_mass", units: "lb", data: [{ date: "2026-11-26 07:00:00 +1100", qty: 182 }] },
    { name: "blood_oxygen_saturation", units: "%", data: [{ date: "2026-11-26 00:00:00 +1100", qty: 97 }] },
    { name: "sleep_analysis", units: "hr", data: [{ date: "2026-11-26 00:00:00 +1100", totalSleep: 6.5, core: 3.9, deep: 0.9, rem: 1.7, awake: 0.3, inBed: 7.1, sleepStart: "2026-11-25 23:20:00 +1100", sleepEnd: "2026-11-26 06:20:00 +1100" }] },
    { name: "mindful_minutes", units: "min", data: [{ date: "2026-11-26 00:00:00 +1100", qty: 5 }] },
    { name: "dietary_water", units: "mL", data: [] },
  ],
  workouts: [{ name: "Functional Strength Training", start: "2026-11-26 17:00:00 +1100", end: "2026-11-26 17:52:00 +1100", duration: 3120,
    activeEnergyBurned: { qty: 300, units: "kcal" }, avgHeartRate: { qty: 118, units: "bpm" }, maxHeartRate: { qty: 160, units: "bpm" } }],
} };
r = await post({ json: hae });
assert.equal(r.text, "Took 9 figures and 1 workout for 26 and 27 Nov. 2 names not known.");
assert.equal(watch("2026-11-26", "steps")[0].value, 7400, "one source a day: the Watch's, never phone and Watch added");
assert.equal(watch("2026-11-27", "steps")[0].value, 5500, "the phone's pieces summed when it is the only source");
assert.equal(watch("2026-11-26", "hrv_ms")[0].value, 45);
assert.equal(watch("2026-11-26", "active_kcal")[0].value, 500, "kJ to Calories");
assert.equal(watch("2026-11-26", "weight_kg")[0].value, 82.6);
assert.equal(watch("2026-11-26", "sleep_min")[0].value, 390, "its hours in minutes");
assert.equal(watch("2026-11-26", "sleep_min")[0].detail.deep_min, 54);
assert.equal(watch("2026-11-26", "sleep_min")[0].detail.end, "2026-11-25T19:20:00.000Z");
assert.deepEqual(watch("2026-11-26", "workouts")[0].detail.list, [{ type: "Functional Strength Training", start: "2026-11-26T06:00:00.000Z", end: "2026-11-26T06:52:00.000Z", minutes: 52, active_kcal: 300, avg_pulse: 118, max_pulse: 160 }]);
assert.equal(lastPacket()!.via, "auto_export");

// Its raw sleep pieces from two sources over the same night: counted once, from the Watch, given to the day he woke
r = await post({ json: { data: { metrics: [{ name: "sleep_analysis", units: "hr", data: [
  { startDate: "2026-11-27 22:00:00 +1100", endDate: "2026-11-28 06:00:00 +1100", value: "In Bed", qty: 8, source: "Pat's iPhone" },
  { startDate: "2026-11-27 22:30:00 +1100", endDate: "2026-11-28 05:30:00 +1100", value: "Asleep", qty: 7, source: "Pat's iPhone" },
  { startDate: "2026-11-27 23:00:00 +1100", endDate: "2026-11-28 02:00:00 +1100", value: "Core", qty: 3, source: "Pat's Apple Watch" },
  { startDate: "2026-11-28 01:00:00 +1100", endDate: "2026-11-28 02:00:00 +1100", value: "Core", qty: 1, source: "Pat's Apple Watch" }, // overlaps the one above
  { startDate: "2026-11-28 02:00:00 +1100", endDate: "2026-11-28 03:00:00 +1100", value: "Deep", qty: 1, source: "Pat's Apple Watch" },
  { startDate: "2026-11-28 03:00:00 +1100", endDate: "2026-11-28 03:20:00 +1100", value: "Awake", qty: 0.33, source: "Pat's Apple Watch" },
  { startDate: "2026-11-28 03:20:00 +1100", endDate: "2026-11-28 06:00:00 +1100", value: "REM", qty: 2.67, source: "Pat's Apple Watch" },
] }] } } });
assert.equal(r.text, "Took 1 figure for 28 Nov.");
const night = watch("2026-11-28", "sleep_min")[0];
assert.equal(night.value, 400, "3 h core (the overlap once) + 1 h deep + 2 h 40 REM, the Watch's: not the phone's 7 h added");
assert.deepEqual({ in_bed: night.detail.in_bed_min, core: night.detail.core_min, deep: night.detail.deep_min, rem: night.detail.rem_min, awake: night.detail.awake_min }, { in_bed: 480, core: 180, deep: 60, rem: 160, awake: 20 });

/* ---------- shape 3: plain lines ---------- */
resetLimits();
r = await post({ type: "text/plain", body: [
  `day=${yesterday}`, "steps=8,421", "Active energy: 412 kcal", "exercise=34 min", "distance=6.2 km",
  "workout_type=Traditional Strength Training", `workout_start=${yesterday} 17:30`, "workout_minutes=48", "workout_kcal=320", "workout_avg_pulse=112", "workout_max_pulse=156",
  "workout=Outdoor Walk", "workout_minutes=35 min", "workout_distance=2.9 km",
  "day=today", "sleep_asleep=6h 40m", "sleep_deep=55:00", "sleep_rem=1 hr 20 min", "sleep_core=4:05:00", "Resting pulse: 52 bpm", "hrv=48 ms", "weight=82.4 kg", "steps=", "mystery_number=3",
].join("\n") });
assert.equal(r.text, `Took 8 figures and 2 workouts for ${daysWords([yesterday, today])}. 1 name not known.`);
assert.equal(watch(yesterday, "steps")[0].value, 8421);
assert.equal(watch(yesterday, "distance_m")[0].value, 6200);
assert.equal(watch(today, "sleep_min")[0].value, 400);
assert.deepEqual([watch(today, "sleep_min")[0].detail.deep_min, watch(today, "sleep_min")[0].detail.rem_min, watch(today, "sleep_min")[0].detail.core_min], [55, 80, 245]);
assert.equal(watch(today, "resting_pulse")[0].value, 52);
const walked = watch(yesterday, "workouts")[0].detail.list as { type: string; minutes: number; distance_m?: number; start?: string }[];
assert.deepEqual(walked.map(w => [w.type, w.minutes, w.distance_m ?? null]), [["Traditional Strength Training", 48, null], ["Outdoor Walk", 35, 2900]]);
assert.equal(lastPacket()!.via, "lines");
// a bare night in seconds or in hours is read as such (the night's largest part decides)
await post({ type: "text/plain", body: "day=2026-11-29\nsleep_asleep=24000\nsleep_deep=3300" });
assert.deepEqual([watch("2026-11-29", "sleep_min")[0].value, watch("2026-11-29", "sleep_min")[0].detail.deep_min], [400, 55]);
await post({ type: "text/plain", body: "day=2026-11-30\nsleep_asleep=6.5\nsleep_deep=0.75" });
assert.deepEqual([watch("2026-11-30", "sleep_min")[0].value, watch("2026-11-30", "sleep_min")[0].detail.deep_min], [390, 45]);
// a form with the lines in one field (what the Shortcut's Request Body Form sends), and a form of separate fields
const form = new FormData();
form.set("packet", "day=1 Dec 2026\nsteps=9,012\nresting_pulse=54");
r = await post({ body: form });
assert.equal(r.text, "Took 2 figures for 1 Dec.");
assert.equal(watch("2026-12-01", "steps")[0].value, 9012);
r = await post({ body: new URLSearchParams({ day: "02/12/2026", steps: "7,777", hrv_ms: "49" }), type: "application/x-www-form-urlencoded" });
assert.equal(r.text, "Took 2 figures for 2 Dec.");
assert.equal(watch("2026-12-02", "hrv_ms")[0].value, 49);
assert.equal((await post({ type: "text/plain", body: "day=sometime\nsteps=1" })).text, "Write the day as 2026-12-08.");
assert.equal(packetWords({ days: [], figures: 0, workouts: 0, dropped: [], empty: 0, kept_own_weight: [], unknown: 0 }), "Nothing to keep in that packet.");

/* ---------- the corrected Shortcut's own packet: two day blocks, sleep pieces, the first number on a line ---------- */
// Sent on the morning of 16 Oct: yesterday's steps, resting pulse and weight; today's recovery measure (its Unit left
// as seconds); then every sleep piece from the start of yesterday on: the tail of the night that ended yesterday
// morning, and the whole of last night, in the forms Shortcuts prints a sample's Value.
await post({ json: { day: "2026-10-15", sleep: { asleep_min: 430 } } }); // yesterday's night, kept from yesterday's packet
const piece = (v: string, a: string, b: string) => `sleep_piece=${v} | 2026-10-${a}:00+11:00 | 2026-10-${b}:00+11:00`;
const lastNight = [
  piece("Asleep Core", "15T22:40", "16T01:00"), piece("Sleep: Deep", "16T01:00", "16T02:00"), piece("REM", "16T02:00", "16T03:30"),
  piece("Awake", "16T03:30", "16T03:45"), piece("core", "16T03:45", "16T06:15"), piece("In Bed", "15T22:30", "16T06:30"),
];
r = await post({ type: "text/plain", body: [
  "day=2026-10-15", "steps=8,421", "resting_pulse=52 count/min", "weight_kg=81.4 kg", "day=2026-10-16", "hrv_ms=0.047",
  piece("Core", "15T00:10", "15T03:00"), piece("REM", "15T03:00", "15T04:00"), ...lastNight, "sleep_piece=Nothing | then | later",
].join("\n") });
assert.equal(r.text, "Took 5 figures for 15 and 16 Oct. 1 sleep piece could not be read.");
assert.deepEqual([watch("2026-10-15", "steps")[0].value, watch("2026-10-15", "resting_pulse")[0].value, watch("2026-10-15", "weight_kg")[0].value], [8421, 52, 81.4], "each day= sets the day for the lines after it");
assert.equal(watch("2026-10-16", "hrv_ms")[0].value, 47, "seconds made ms");
assert.equal(watch("2026-10-15", "sleep_min")[0].value, 430, "the tail of the night that ended yesterday never replaces yesterday's night");
const pieced = watch("2026-10-16", "sleep_min")[0];
assert.equal(pieced.value, 440, "last night from its pieces, filed under the day he woke");
assert.deepEqual([pieced.detail.core_min, pieced.detail.deep_min, pieced.detail.rem_min, pieced.detail.awake_min, pieced.detail.in_bed_min], [290, 60, 90, 15, 480]);
assert.equal(pieced.detail.end, "2026-10-15T19:15:00.000Z");
// a later run that day holding only a nap: the longer night is kept
r = await post({ type: "text/plain", body: ["day=2026-10-16", piece("Core", "16T13:00", "16T13:40")].join("\n") });
assert.equal(r.text, "Nothing to keep in that packet. Kept the longer night already here for 16 Oct.");
assert.equal(watch("2026-10-16", "sleep_min")[0].value, 440);
// the same night with more of it written since: at least as long, so it replaces
r = await post({ type: "text/plain", body: ["day=2026-10-16", ...lastNight, piece("Core", "16T06:15", "16T06:25")].join("\n") });
assert.equal(r.text, "Took 1 figure for 16 Oct.");
assert.equal(watch("2026-10-16", "sleep_min")[0].value, 450);

/* ---------- a name given more than once in a day ---------- */
// A list printed into a Text puts one item a line: the line after steps= carries on steps.
r = await post({ type: "text/plain", body: ["day=2026-10-17", "steps=4,000", "3,000", "resting_pulse=52 count/min", "resting_pulse=55 count/min", "active_energy=200 kcal", "active_energy=150"].join("\n") });
assert.equal(r.text, "Took 3 figures for 17 Oct. Steps given 2 times for 17 Oct: added together. Resting pulse given 2 times for 17 Oct: the last kept. And more.");
assert.deepEqual([watch("2026-10-17", "steps")[0].value, watch("2026-10-17", "resting_pulse")[0].value, watch("2026-10-17", "active_kcal")[0].value], [7000, 55, 350]);
assert.equal((await post({ type: "text/plain", body: "123\nday=2026-10-17\nhrv_ms=50" })).text, "Took 1 figure for 17 Oct. 1 name not known.", "a number with no name above it is counted, not guessed");

/* ---------- Health Auto Export's display names ---------- */
r = await post({ json: { data: { metrics: [
  { name: "Weight & Body Mass", units: "kg", data: [{ date: "2026-10-18 07:00:00 +1100", qty: 82.2 }] },
  { name: "Walking + Running Distance", units: "km", data: [{ date: "2026-10-18 00:00:00 +1100", qty: 5.1 }] },
  { name: "Step Count", units: "count", data: [{ date: "2026-10-18 00:00:00 +1100", qty: 9100 }] },
  { name: "Apple Stand Time", units: "min", data: [{ date: "2026-10-18 00:00:00 +1100", qty: 95 }] },
] } } });
assert.equal(r.text, "Took 3 figures for 18 Oct. 1 name not known.", "stand time is minutes: never taken as stand hours");
assert.deepEqual([watch("2026-10-18", "weight_kg")[0].value, watch("2026-10-18", "distance_m")[0].value, watch("2026-10-18", "stand_hours").length], [82.2, 5100, 0]);

/* ---------- the rate limit (its own, apart from Siri's), a key taken away, and the key nowhere ---------- */
resetLimits();
for (let i = 0; i < PACKET_LIMITS.perMinute; i++) assert.equal((await post({ json: { day: "2026-12-03", steps: 1000 + i }, counted: true })).status, 200);
r = await post({ json: { day: "2026-12-03", steps: 5 }, counted: true });
assert.deepEqual([r.status, r.text], [429, TOO_MANY]);
assert.equal(watch("2026-12-03", "steps")[0].value, 1000 + PACKET_LIMITS.perMinute - 1, "the one over the limit was never read");
assert.equal(allow("iphone"), true, "his Siri shortcuts still go: the packets count apart");
resetLimits();
const t0 = Date.now();
for (let i = 0; i < 30; i++) assert.equal(allow("watch:ipad", t0 + i * 110_000, PACKET_LIMITS), true);
assert.equal(allow("watch:ipad", t0 + 30 * 110_000, PACKET_LIMITS), false, "a 31st within the hour is refused");
assert.equal(allow("watch:ipad", t0 + 3_600_001, PACKET_LIMITS), true, "and taken once the first is an hour old");
assert.equal(LIMITS.perMinute, 6, "the Siri door's own limit is unchanged");
resetLimits();
assert.equal((await post({ header: "Authorization", json: { day: "2026-12-04", steps: 4000 } })).status, 200, "Bearer works as at the door");
assert.equal(unpairShortcut("iphone"), true);
assert.equal((await post({ json: { day: "2026-12-04", steps: 1 } })).status, 401);
assert.equal(checkShortcutKey(key), null);
const everything = JSON.stringify(db.prepare("SELECT * FROM shortcut_keys").all()) + JSON.stringify(db.prepare("SELECT * FROM audit_log").all()) + JSON.stringify(db.prepare("SELECT * FROM settings").all());
for (const k of [key, key.replace(/-/g, "")]) {
  assert.ok(!everything.includes(k), "no key in the database or the audit log");
  assert.ok(!printed.some(l => l.includes(k)), "no key in anything printed");
}
const noted = db.prepare("SELECT detail FROM audit_log WHERE event = 'watch.packet'").all() as { detail: string }[];
assert.ok(noted.length > 5 && noted.every(n => !/8421|402|"resting_pulse"/.test(n.detail)), "each packet is noted by counts, never a figure");

server.close();
console.log("body packet: ok");
