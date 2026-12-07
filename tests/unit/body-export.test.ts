// "Export my Health data" (src/body/export.ts) and the zip writer (src/shared/zip.ts): a store-only zip that reads back
// (and that Windows' own tar lists, where it is there); one archive with the daily record, the checks with the skin spot
// photos as files and an index, the gym in OpenWeight and CSV, the food log, his foods and targets, body weight and a
// README; days chosen with from and to; never the Shortcut door's key (nor its hash), a sign-in or a setting; the
// export_health tool only on a turn he asked for, handing the file over as a card; the desktop's route. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { db, newId, DATA_DIR } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { atLocal } from "../../src/time.js";
import { unzip, zip } from "../../src/shared/zip.js";
import { healthExport } from "../../src/body/export.js";
import { addFact } from "../../src/body/day.js";
import { saveCheck } from "../../src/body/store.js";
import { addSpot, writePhotos } from "../../src/body/skin-store.js";
import { addWeight } from "../../src/body/weight.js";
import { addSet, startSession } from "../../src/training/service.js";
import { saveDrafts } from "../../src/eating/log.js";
import { setTargets } from "../../src/eating/targets.js";
import { pairShortcut } from "../../src/gateway/shortcut.js";
import { createBot } from "../../src/hq/bots.js";
import { newTurnCtx, type TurnCtx } from "../../src/brain/turn.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { progressTools } from "../../src/hq/toolbox/progress.js";
import { bus } from "../../src/events.js";
import { getDoc } from "../../src/files/library.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { rig } from "./hq-api-fixture.test.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
setSetting("time.zone", "Australia/Sydney");

/* ---------- the zip writer ---------- */
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 0xff, 0xd9]);
const small = zip([{ name: "a.txt", data: "hello\r\n" }, { name: "folder/ü.csv", data: "x,y\r\n1,2\r\n" }, { name: "b.jpg", data: jpeg }], new Date(2026, 11, 7, 9, 30));
assert.equal(small.readUInt32LE(0), 0x04034b50, "starts as a zip");
assert.deepEqual(unzip(small).map(f => [f.name, f.data.toString("latin1")]), [["a.txt", "hello\r\n"], ["folder/ü.csv", "x,y\r\n1,2\r\n"], ["b.jpg", jpeg.toString("latin1")]]);
assert.throws(() => zip([{ name: "../x", data: "" }]), /plain, unique/); assert.throws(() => zip([{ name: "a", data: "" }, { name: "a", data: "" }]), /plain, unique/);
const damaged = Buffer.from(small); damaged[40] ^= 0xff;
assert.throws(() => unzip(damaged), /damaged|broken/, "a changed byte is caught by its check");
// Windows' own tar reads zips: where it is there, it lists the same files.
const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const tmp = path.join(DATA_DIR, "zip-check"); mkdirSync(tmp, { recursive: true });
if (existsSync(tar)) {
  writeFileSync(path.join(tmp, "small.zip"), small);
  // (tar prints names in the console's own code page, so the non-English one is compared by its folder only)
  const listed = execFileSync(tar, ["-tf", path.join(tmp, "small.zip")], { encoding: "utf8" }).trim().split(/\r?\n/);
  assert.equal(listed.length, 3); assert.equal(listed[0], "a.txt"); assert.match(listed[1], /^folder\/.+\.csv$/); assert.equal(listed[2], "b.jpg");
}

/* ---------- a made-up record across Health ---------- */
const at = (day: string, h: number) => atLocal(day, h, 0);
const NOW = new Date("2026-12-08T09:00:00Z");
addFact({ source: "watch", kind: "sleep_min", value: 410, unit: "min", ref: "2026-12-06", day: "2026-12-06", detail: { deep_min: 55 } }, NOW);
addFact({ source: "watch", kind: "steps", value: 8421, unit: "", ref: "2026-12-07", day: "2026-12-07" }, NOW);
saveCheck({ id: newId("body"), kind: "pulse", taken_at: at("2026-12-07", 6).toISOString(), local_day: "2026-12-07", quality: "good", values: { pulse: 58, rmssd: 44, ln_rmssd: Math.log(44), torch: true }, words: "Pulse 58. Recovery measure 44." }, {});
saveCheck({ id: newId("body"), kind: "alert", taken_at: at("2026-12-01", 7).toISOString(), local_day: "2026-12-01", quality: "poor", values: { why: "few" }, words: "That one didn't count." }, {});
const spot = addSpot({ name: "Left shoulder", area: "shoulder", side: "left", notes: "" }, NOW);
const skinId = newId("body");
saveCheck({ id: skinId, kind: "skin", taken_at: at("2026-12-07", 8).toISOString(), local_day: "2026-12-07", quality: "good",
  values: { spot: spot.id, scale: { kind: "10c", mm: 23.6 }, px_per_mm: 12, coin: { cx: 1, cy: 2, a: 3, b: 3, angle: 0, made: "auto" }, flat: 1, outline: [[1, 2], [3, 4]], width_mm: 6.1, across_mm: 4.2, area_mm2: 19.8, long: [[0, 0], [1, 1]], short: [[0, 0], [1, 1]], made: "auto", answers: {}, photo: { file: "x", w: 10, h: 10 }, thumb: { file: "y", x: 0, y: 0, side: 10, px: 480 } } as never,
  words: "6.1 mm across. First photo saved." }, {});
writePhotos(skinId, jpeg, Buffer.concat([jpeg, Buffer.from([7])]));
const s = startSession({ day: "2026-12-05", time: "07:00", minutes: 50, name: "Upper" }, NOW).view;
for (const reps of [5, 5, 4]) addSet(s.session.id, { exercise: "barbell-bench-press-medium-grip", kg: 80, reps, done: true }, NOW);
saveDrafts([{ words: "two weetbix", name: "Made-up wheat biscuits", food_ref: null, amount: 30, unit: "g", portion: "2 biscuits", confidence: "close", how: "said", estimated_by: "", counter: "", kj: 450, protein_g: 3.6, fat_g: 0.4, sat_fat_g: 0.1, carb_g: 20, sugars_g: 1, fibre_g: 3, sodium_mg: 80, alcohol_g: 0 } as never], { day: "2026-12-07", meal: "breakfast", now: NOW });
setTargets({ protein_g: 150, protein_low_g: 120 });
addWeight(82.4, "2026-12-06", NOW); addWeight(82.1, "2026-12-07", NOW);
const { key } = pairShortcut("iPhone"); // made up for this test; never printed
const hash = (db.prepare("SELECT key_hash FROM shortcut_keys WHERE name = 'iphone'").get() as { key_hash: string }).key_hash;

/* ---------- everything ---------- */
const all = healthExport({}, NOW), files = unzip(all.data), names = files.map(f => f.name);
assert.match(all.name, /^tavi-health-2026-12-08\.zip$/);
assert.deepEqual(names.filter(n => !n.endsWith(".jpg")), ["README.txt", "daily-record.csv", "checks.csv", "skin/index.csv", "training/workouts-openweight.json", "training/routines-openweight.json", "training/sets.csv", "food/log.csv", "food/my-foods.csv", "food/targets.csv", "body-weight.csv", "body-scans.csv"]);
const text = (n: string) => files.find(f => f.name === n)!.data.toString("utf8");
assert.match(text("README.txt"), /^Your Health data from Tavi\nEverything, made 2026-12-08T20:00:00\+11:00\./);
assert.match(text("README.txt"), /Not in here: any key, password or sign-in, and none of Tavi's settings\./);
const daily = text("daily-record.csv").trim().split("\r\n");
assert.equal(daily[0], "day,time,source,kind,value,unit,detail");
assert.ok(daily.some(l => l.startsWith("2026-12-06,") && l.includes(",watch,sleep_min,410,min,") && l.includes('"{""deep_min"":55}"')), "the Watch's figures, with the rest as JSON");
assert.ok(daily.some(l => l.includes(",weight,weight_kg,82.4,kg,")) && daily.some(l => l.includes(",training,training_session,")) && daily.some(l => l.includes(",food,food_kj,450,kJ,")));
const checks = text("checks.csv");
assert.match(checks, /2026-12-07,2026-12-07T06:00:00\+11:00,Morning check,good,"\{""pulse"":58/);
assert.match(checks, /2026-12-01,[^,]+,Alertness test,could not be read,,That one didn't count\./, "a reading that could not be read has no figures");
assert.match(checks, /Skin spot photos,good,"\{""spot"":""Left shoulder""/);
assert.ok(!/outline|"coin"|"long"|"thumb"|"photo"/.test(checks), "a skin check's figures only, never its outline or the coin's place");
const photo = names.find(n => /^skin\/2026-12-07-Left-shoulder-[a-f0-9]{6}\.jpg$/.test(n))!;
assert.ok(photo, names.join(", "));
assert.deepEqual(files.find(f => f.name === photo)!.data, jpeg, "the photo as kept");
assert.ok(names.includes(photo.replace(".jpg", "-close-up.jpg")));
assert.equal(text("skin/index.csv").trim().split("\r\n")[1], `${photo},${photo.replace(".jpg", "-close-up.jpg")},Left shoulder,"Shoulder, left",2026-12-07,6.1,4.2,19.8,6.1 mm across. First photo saved.`);
assert.equal(JSON.parse(text("training/workouts-openweight.json")).length, 1);
assert.equal(text("training/sets.csv").trim().split("\r\n").length, 4, "a header and three sets");
assert.match(text("food/log.csv"), /2026-12-07,[^,]+,breakfast,two weetbix,Made-up wheat biscuits,30,g,2 biscuits,108,450,3.6/);
assert.match(text("food/targets.csv"), /protein_g,150,120/);
assert.equal(text("body-weight.csv").trim().split("\r\n").length, 3);
assert.deepEqual(all.counts, { facts: all.counts.facts, checks: 3, photos: 1, food: 1, workouts: 1, sets: 3 });
// Never the Shortcut door's key, nor its hash, nor any sign-in.
for (const needle of [key, key.replace(/-/g, ""), hash]) assert.ok(!all.data.includes(Buffer.from(needle)), "no key in the export");
assert.ok(!/shortcut_keys|key_hash|password|secret/i.test(files.filter(f => !f.name.endsWith(".jpg") && f.name !== "README.txt").map(f => f.data.toString("utf8")).join("\n")), "no sign-in of any kind in the data files");
if (existsSync(tar)) {
  writeFileSync(path.join(tmp, all.name), all.data);
  assert.deepEqual(execFileSync(tar, ["-tf", path.join(tmp, all.name)], { encoding: "utf8" }).trim().split(/\r?\n/), names, "Windows reads it");
}
/* ---------- days chosen ---------- */
const some = healthExport({ from: "2026-12-06", to: "2026-12-06" }, NOW), part = unzip(some.data);
assert.equal(some.name, "tavi-health-2026-12-06-to-2026-12-06.zip");
assert.ok(!part.some(f => f.name.endsWith(".jpg")), "no photo outside the days");
assert.equal(part.find(f => f.name === "food/log.csv")!.data.toString("utf8").trim().split("\r\n").length, 1, "the header only");
assert.match(part.find(f => f.name === "README.txt")!.data.toString("utf8"), /^Your Health data from Tavi\nDays 2026-12-06 to 2026-12-06/);
assert.throws(() => healthExport({ from: "2026-12-07", to: "2026-12-01" }), /first day comes after/);

/* ---------- export_health and the desktop's route ---------- */
const lead = createBot({ id: "main", name: "Main", servers: ["calc"] });
const other = createBot({ id: "fern", name: "Fern", servers: ["calc"] });
const shown: Item[] = []; bus.on("item", (e: { item: Item }) => shown.push(e.item));
let job = 0;
const turn = (bot: string, o: { asked?: boolean; background?: boolean; test?: boolean } = {}): TurnCtx => {
  const ctx = newTurnCtx(); ctx.bot = bot; ctx.turn.bot = bot; ctx.turn.job_id = `job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.background) { ctx.background = true; ctx.turn.background = true; }
  if (o.test) ctx.test = true;
  return ctx;
};
const call = async (ctx: TurnCtx) => { const r = await progressTools(ctx).find(t => t.name === "export_health")!.handler({} as never, {}); const t = (r.content[0] as { text: string }).text; return { text: t, value: (() => { try { return JSON.parse(t); } catch { return {}; } })() }; };
assert.match((await call(turn(lead.id))).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: true, background: true }))).value.error, /only when the owner asks/);
assert.match((await call(turn(lead.id, { asked: true, test: true }))).text, /test run: nothing was saved/);
assert.match((await call(turn(other.id, { asked: true }))).value.error, /does not grant/);
assert.equal(shown.length, 0, "nothing handed over yet");
const made = await call(turn(lead.id, { asked: true }));
assert.equal(made.value.saved, true, made.text); assert.match(made.value.file, /^tavi-health-\d{4}-\d{2}-\d{2}\.zip$/);
const card = shown.at(-1)! as Extract<Item, { kind: "doc" }>;
assert.equal(card.kind, "doc"); assert.equal(card.payload.part_label, "Your Health data");
const doc = getDoc(card.payload.file_id)!;
assert.ok(doc && doc.path.includes(`${path.sep}models${path.sep}health${path.sep}`), "kept among the files Tavi made, never where the drawings are read");
assert.deepEqual(unzip(readFileSync(doc.path)).map(f => f.name).slice(0, 3), ["README.txt", "daily-record.csv", "checks.csv"]);
const r = await rig();
try {
  const res = await r.request("/body/export", "POST", {}, true);
  assert.equal(res.status, 200, res.text); assert.match(res.data.file_id, /^doc_[a-f0-9]{16}$/); assert.ok(res.data.bytes > 100);
  assert.equal((await r.request("/body/export", "POST", { from: "yesterday" }, true)).status, 400);
  assert.equal((await r.request("/body/export", "POST", { everything: true }, true)).status, 400, "only from and to");
  assert.equal((await r.request("/body/export", "POST", {}, false, { origin: "https://elsewhere.invalid" })).status, 403);
} finally { await r.close(); }
console.log("Export: one zip of everything in open formats, days chosen, never a key; handed over as a card on an asked turn only.");
