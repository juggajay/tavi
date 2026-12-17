// The eye check's working-out and every one of its sentences, on made-up recordings: blinks found on opening-ratio
// series at 30 and 15 frames a second with noise (counts exact, lengths within one frame), long closures, a look-away
// that is not a blink, the blink score taking over when the lids disagree badly, the poor branches, the whites'
// arithmetic and when they are left out, the two-checks-running yellow rule, and that no sentence names a condition
// or says his eyes are fine. Made-up numbers only; no picture of anyone.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { eyesDays, eyesNormal, eyesWords, workOutEyes } from "../../src/body/eyes.js";
import { readForBot, takeCheck, wordsFor } from "../../src/body/service.js";
import { readRaw } from "../../src/body/store.js";
import { daySummary } from "../../src/body/day-parts.js";
import { setSetting } from "../../src/store/proactive.js";
import type { BodyCheck, EyesInput, EyesValues } from "../../src/body/shape.js";
import * as say from "../../src/body/words.js";
import { LENGTHS, OPEN, WHITES, blinkShape, lengthBelow, record, spread, type Plan } from "./body-eyes-synth.js";

setSetting("time.zone", "Australia/Sydney");

/* ---------- blinks at 30 and 15 frames a second ---------- */
for (const fps of [30, 15]) {
  for (const seed of [1, 2, 3]) {
    const blinks = spread(LENGTHS);
    const r = workOutEyes(record({ fps, blinks, seed }));
    assert.equal(r.quality, "good", `${fps} a second: ${JSON.stringify(r.values)}`);
    const found = r.detail!.lids;
    assert.equal(found.length, blinks.length, `${fps} a second, seed ${seed}: every blink and no others (${found.map(b => Math.round(b.ms))})`);
    found.forEach((b, i) => {
      assert.ok(Math.abs(b.ms - blinks[i].ms) <= 1000 / fps, `${fps} a second: a ${blinks[i].ms} ms blink read as ${b.ms.toFixed(1)} ms`);
      assert.ok(Math.abs((b.start + b.end) / 2 - blinks[i].at) <= 1000 / fps / 2, "the blink is where it was");
    });
    const v = r.values;
    assert.equal(v.blink_source, "lids", "the lids and the blink score agree, so the lids time the blinks");
    assert.equal(v.blinks, blinks.length); assert.equal(v.shape_blinks, blinks.length);
    assert.equal(v.blinks_per_min, Math.round(blinks.length / v.seconds! * 60 * 10) / 10);
    assert.ok(Math.abs(v.fps! - fps) < 0.2, `frame rate ${v.fps}`);
    assert.ok(Math.abs(v.seconds! - 25) < 0.05);
    if (fps === 30) {
      assert.ok(Math.abs(v.median_ms! - 200) <= 1000 / fps, `median ${v.median_ms}`);
      assert.ok(Math.abs(v.longest_ms! - 340) <= 1000 / fps, `longest ${v.longest_ms}`);
    } else assert.ok(v.median_ms === undefined && v.longest_ms === undefined, "under 20 frames a second the blink lengths are left out");
    assert.ok(Math.abs(v.open_ratio! - OPEN) < 0.01);
  }
}
// The 55% line holds with twice the noise on ten recordings at each rate: every count exact, every length within a
// frame of the time each made-up blink spent below the line. (The notes compare it with 45% and 65%.)
for (const fps of [30, 15]) for (let seed = 11; seed <= 20; seed++) {
  const blinks = spread(LENGTHS), found = workOutEyes(record({ fps, blinks, seed, noise: 0.012 })).detail!.lids;
  assert.equal(found.length, blinks.length, `twice the noise, ${fps} a second, seed ${seed}`);
  found.forEach((b, i) => assert.ok(Math.abs(b.ms - lengthBelow(blinks[i], 0.55)) <= 1000 / fps, `twice the noise: ${blinks[i].ms} read as ${b.ms.toFixed(1)}`));
}

/* ---------- long closures and eyes mostly shut ---------- */
{
  const blinks = [...spread([180, 200, 190, 210], 1500, 2600), { at: 15000, ms: 1500 }, ...spread([190, 200], 19000, 2600)];
  const r = workOutEyes(record({ fps: 30, blinks, seed: 4 }));
  assert.equal(r.values.blinks, 7);
  assert.ok(Math.abs(r.values.longest_ms! - 1500) <= 34, `the longest closure ${r.values.longest_ms}`);
  const shut = blinks.reduce((s, b) => s + blinkShape(b).shut, 0) / (r.values.seconds! * 1000) * 100;
  assert.ok(Math.abs(r.values.shut_share! - shut) <= 0.6, `eyes mostly shut ${r.values.shut_share}% against ${shut.toFixed(2)}%`);
  const none = workOutEyes(record({ fps: 30, blinks: spread([150, 160]), seed: 5 }));
  assert.ok(none.values.shut_share! < 1.5);
}

/* ---------- a look-away, looking down and a lost face are not blinks ---------- */
{
  const blinks = spread([180, 200, 220, 190, 210, 200, 180, 230]);
  // (Between blinks: they are at 1.5 s and every 2.6 s after.)
  const away = workOutEyes(record({ fps: 30, blinks, away: [[2200, 3200]], down: [[7300, 8500]], seed: 6 }));
  assert.equal(away.values.blinks, blinks.length, "turned away or looking down, the eyes narrow but nothing is counted");
  assert.ok(away.values.seconds! < 24, "the time looking away is not counted either");
  // A blink cut in two by a lost face is not counted: it began before the face came back.
  const cut = workOutEyes(record({ fps: 30, blinks, lost: [[11500, 12300]], seed: 6 }));
  assert.equal(cut.values.blinks, blinks.length - 1, "the blink the lost face cut off is left out");
  assert.equal(cut.values.blinks_per_min, Math.round((blinks.length - 1) / cut.values.seconds! * 60 * 10) / 10, "the rate is over the time the face was seen");
}

/* ---------- the lids and the blink score ---------- */
{
  const blinks = spread([180, 200, 220, 190, 210, 200]);
  // The lid points snap shut for two frames six times (a small face at arm's length) while the blink score stays open,
  // each halfway between two blinks.
  const glitches = blinks.map(b => b.at + 1300);
  const bad = workOutEyes(record({ fps: 30, blinks, glitches, seed: 8 }));
  assert.equal(bad.values.lid_blinks, 12); assert.equal(bad.values.shape_blinks, 6);
  assert.equal(bad.values.blink_source, "shape", "they disagree badly: the blink score is used");
  assert.equal(bad.values.blinks, 6);
  assert.ok(Math.abs(bad.values.median_ms! - 200) <= 60, `the blink score's lengths ${bad.values.median_ms}`);
  const one = workOutEyes(record({ fps: 30, blinks, glitches: glitches.slice(0, 1), seed: 8 }));
  assert.equal(one.values.blink_source, "lids", "one apart is not a bad disagreement");
  assert.equal(one.values.blinks, 7);
  const noShape = workOutEyes(record({ fps: 30, blinks, noShape: true, seed: 8 }));
  assert.equal(noShape.values.blink_source, "lids"); assert.equal(noShape.values.shape_blinks, undefined);
}

/* ---------- poor checks keep no figures ---------- */
const poor = (p: Partial<Plan>, why: string) => {
  const r = workOutEyes(record({ fps: 30, blinks: spread([180, 200, 220]), ...p }));
  assert.deepEqual(r, { quality: "poor", values: { why } }, why);
};
poor({ lost: [[0, 14000]] }, "face_lost");
poor({ away: [[0, 14000]] }, "looking_away");
poor({ light: 35 }, "too_dark");
poor({ seconds: 0.8 }, "few_frames");
poor({ fps: 8 }, "few_frames");
poor({ lost: [[3000, 5000], [8000, 10000], [13000, 15000], [18000, 20000], [22000, 25600]] }, "face_lost");
poor({ away: [[3000, 5500], [8000, 10500], [13000, 15500], [18000, 20500]], lost: [[22000, 23000]] }, "looking_away");
assert.equal(wordsFor("eyes", "poor", { why: "too_dark" }, new Date(), []), "Couldn't get a good look. Face the light and try again. It was too dark.");
assert.equal(say.poorEyes(), say.POOR_EYES);

/* ---------- the whites ---------- */
{
  const v = workOutEyes(record({ fps: 30, blinks: spread([180, 200]) })).values;
  // (6 - 14 + 4 - 14) / 2 and (9 - 18 + 11 - 18) / 2: each eye less the skin, averaged.
  assert.equal(v.redness, -9); assert.equal(v.yellowness, -8);
  assert.equal(v.redness_right, -8); assert.equal(v.redness_left, -10); assert.equal(v.yellowness_right, -9); assert.equal(v.yellowness_left, -7);
  assert.equal(v.whites_why, undefined);
  const left = (w: Partial<NonNullable<EyesInput["whites"]>>, why: EyesValues["whites_why"]) => {
    const out = workOutEyes(record({ fps: 30, blinks: spread([180, 200]), whites: { ...WHITES, ...w } })).values;
    assert.equal(out.whites_why, why, JSON.stringify(w));
    assert.ok(out.redness === undefined && out.yellowness === undefined && out.redness_right === undefined, "no whites figures when they could not be read");
    assert.equal(out.blinks, 2, "the blinks still count");
  };
  left({ right: { ...WHITES.right, n: 99 } }, "few");
  left({ skin: { ...WHITES.skin, n: 50 } }, "few");
  left({ skin: { ...WHITES.skin, L: 29 } }, "dim");
  left({ left: { ...WHITES.left, L: 39 } }, "dim");
  left({ grey: { L: 50, a: 18, b: 18 } }, "coloured");
  left({ frames: 0 }, "none");
  assert.equal(workOutEyes(record({ fps: 30, blinks: spread([180]), whites: null })).values.whites_why, "none");
  assert.equal(workOutEyes(record({ fps: 30, blinks: spread([180]), whites: { ...WHITES, grey: { L: 50, a: 15, b: 20 } } })).values.redness, -9, "25 from grey exactly is still read");
}

/* ---------- the words ---------- */
const sentences: string[] = [];
const check = (day: string, values: EyesValues, hour = 7): BodyCheck => ({ id: `body_${day.replaceAll("-", "")}${String(hour).padStart(8, "0")}`, kind: "eyes", taken_at: `${day}T${String(hour).padStart(2, "0")}:00:00.000Z`, local_day: day, quality: "good", values, words: "" });
const usual: EyesValues = { blinks_per_min: 18, median_ms: 190, shut_share: 1, redness: -8, yellowness: -6, fps: 30 };
const week = ["2026-11-13", "2026-11-14", "2026-11-15", "2026-11-16", "2026-11-17", "2026-11-18", "2026-11-19"].map((d, i) => check(d, { ...usual, blinks_per_min: [17, 18, 19, 18, 17, 19, 18][i] }));
const today = "2026-11-20", at = `${today}T07:00:00.000Z`;
const words = (v: EyesValues, earlier = week, when = at, day = today) => { const w = eyesWords({ ...usual, ...v }, day, when, earlier); sentences.push(w); return w; };
assert.equal(words({}), "18 blinks a minute, about your normal. Whites about your usual.", "the brief's own example");
assert.equal(words({ blinks_per_min: 21 }), "21 blinks a minute, a little above your normal. Whites about your usual.");
assert.equal(words({ blinks_per_min: 22.4 }), "22 blinks a minute, well above your normal. Whites about your usual.");
assert.equal(words({ blinks_per_min: 13 }), "13 blinks a minute, well below your normal. Whites about your usual.");
assert.equal(words({ median_ms: 310 }), "18 blinks a minute, about your normal. Longer blinks than your normal today (median 310 ms against 190). That goes with tiredness. Whites about your usual.");
assert.equal(words({ median_ms: 215 }), "18 blinks a minute, about your normal. Whites about your usual.", "25 ms longer is under the 30 ms that is ever called longer");
assert.equal(words({ shut_share: 4 }), "18 blinks a minute, about your normal. More of the time with your eyes mostly shut than your normal (4% against 1%). That goes with tiredness. Whites about your usual.");
assert.equal(words({ shut_share: 4, median_ms: 310 }), "18 blinks a minute, about your normal. Longer blinks than your normal today (median 310 ms against 190). That goes with tiredness. More of the time with your eyes mostly shut than your normal (4% against 1%). Whites about your usual.");
assert.equal(words({ redness: -5 }), "18 blinks a minute, about your normal. Eyes redder than your usual. Dust, wind, sun and short sleep all do that.");
assert.equal(words({ redness: -11 }), "18 blinks a minute, about your normal. Whites about your usual.", "less red is about the usual");
assert.equal(words({ fps: 15, median_ms: undefined }), `18 blinks a minute, about your normal. ${say.SLOW_CAMERA} Whites about your usual.`);
for (const why of ["dim", "coloured", "few", "none"] as const)
  assert.equal(words({ whites_why: why, redness: undefined, yellowness: undefined }), `18 blinks a minute, about your normal. ${say.WHITES_NOT_READ[why]}`);
// Building: counted with this check; set on the seventh day; compared from the eighth.
assert.equal(say.blinkRange(24), "That's over the 8 to 21 a minute typical when quietly looking ahead, though looking at a screen, as in this check, usually lowers it.");
assert.equal(words({}, [], at), "18 blinks a minute. That's within the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it. Median blink 190 ms. Building your normal: 1 of 7 days.");
assert.equal(words({ fps: 15, median_ms: undefined }, week.slice(0, 2), at), `18 blinks a minute. That's within the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it. Building your normal: 3 of 7 days. ${say.SLOW_CAMERA}`);
assert.equal(words({}, week.slice(0, 6), at), "18 blinks a minute. That's within the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it. Median blink 190 ms. Your normal is set. The next check is compared with it.");
assert.equal(words({ blinks_per_min: 1 }, [], at), "1 blink a minute. That's under the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it. Median blink 190 ms. Building your normal: 1 of 7 days.");
assert.equal(words({}, [...week.slice(0, 6), check(week[5].local_day, usual, 9)], at), "18 blinks a minute. That's within the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it. Median blink 190 ms. Your normal is set. The next check is compared with it.", "two checks on one day are one day");
// Whites building while the blinks are compared: the redness normal needs its own seven days.
assert.equal(words({}, week.map(c => ({ ...c, values: { ...c.values, redness: undefined } }))), "18 blinks a minute, about your normal.");
// More yellow than his usual on two checks running.
const yellow = { yellowness: -3 };
assert.equal(words(yellow), "18 blinks a minute, about your normal. Whites about your usual.", "once is not yet worth a line");
const first = check(today, { ...usual, ...yellow });
assert.equal(words(yellow, [...week, first], "2026-11-21T07:00:00.000Z", "2026-11-21"), `18 blinks a minute, about your normal. Whites about your usual. ${say.YELLOW_TWICE}`);
const between = check("2026-11-21", usual);
assert.equal(words(yellow, [...week, first, between], "2026-11-22T07:00:00.000Z", "2026-11-22"), "18 blinks a minute, about your normal. Whites about your usual.", "a check in between at his usual breaks the run");
const unread = check("2026-11-21", { ...usual, yellowness: undefined, redness: undefined, whites_why: "dim" });
assert.equal(words(yellow, [...week, first, unread], "2026-11-22T07:00:00.000Z", "2026-11-22"), `18 blinks a minute, about your normal. Whites about your usual. ${say.YELLOW_TWICE}`, "a check that could not read the whites does not break it");
assert.equal(words({ ...yellow, redness: -5 }, [...week, first], "2026-11-21T07:00:00.000Z", "2026-11-21"), `18 blinks a minute, about your normal. ${say.REDDER} ${say.YELLOW_TWICE}`);

// His normal: one value a day (the median of that day's checks), the 28 days ending today, at least a spread of its own.
const days = eyesDays([...week, check(week[0].local_day, { ...usual, blinks_per_min: 21 }, 9), { ...check(week[1].local_day, usual, 9), quality: "poor", values: { why: "too_dark" } }]);
assert.equal(days.length, 7); assert.equal(days[0].blinks, 19, "the median of 17 and 21"); assert.equal(days[1].blinks, 18, "a poor check is not part of his normal");
const n = eyesNormal(days, today);
assert.equal(n.ready, true); assert.equal(n.blinks.sd, 1.5, "at least a spread of 1.5 blinks a minute"); assert.equal(n.median_ms.mean, 190); assert.equal(n.median_ms.sd, 15);
assert.equal(eyesNormal(days, "2026-12-20").ready, false, "28 days later it has gone");

/* ---------- taken, kept and read back ---------- */
let when = Date.parse("2026-11-01T20:00:00Z");
const take = (p: Partial<Plan> = {}) => { when += 86_400_000; const c = takeCheck(record({ fps: 30, blinks: spread([180, 200, 220, 190, 210, 200, 180, 230]), ...p }), new Date(when)); sentences.push(c.words); return c; };
const kept = take();
assert.equal(kept.kind, "eyes"); assert.equal(kept.quality, "good");
assert.match(kept.words, /^19 blinks a minute\. That's within the 8 to 21 a minute typical when quietly looking ahead; looking at a screen, as in this check, usually lowers it\. Median blink \d{3} ms\. Building your normal: 1 of 7 days\.$/);
const raw = readRaw(kept.id) as EyesInput;
assert.equal(raw.frames.t.length, 751, "what the phone sent is kept, to work out again after a fix");
assert.ok(!("image" in raw) && !JSON.stringify(raw).includes("data:"), "numbers only: never a picture");
const dark = take({ light: 30 });
assert.equal(dark.quality, "poor"); assert.deepEqual(dark.values, { why: "too_dark" }); assert.equal(dark.words, "Couldn't get a good look. Face the light and try again. It was too dark.");
for (let i = 0; i < 6; i++) take({ seed: 20 + i });
const read = readForBot("eyes", 30, new Date(when + 3600_000));
assert.ok(!("morning_check" in read.normal) && !("alertness_test" in read.normal) && !("vision_test" in read.normal));
const eye = read.normal.eye_check!;
assert.equal(eye.ready, true); assert.match(eye.words, /^Your normal: 19 blinks a minute, median blink \d{3} ms \(7 days in the last 28\)\.$/);
const latest = read.checks[0] as { kind: string; reading: string; figures: Record<string, unknown> };
assert.equal(latest.kind, "eyes"); assert.equal(latest.reading, "good");
assert.equal(latest.figures.blinks_per_min, 19.2); assert.equal(latest.figures.redness_index, -9);
assert.deepEqual((read.checks.find(c => c.reading === "could not be read") as { figures: object }).figures, {}, "no figures from a check that could not be read");
const text = JSON.stringify(read);
assert.ok(!/"frames"|"ear_r"|"t":|\.gz|body\//.test(text), "never a recording");
// The daily record's checks part: the day's eye check as blinks a minute and blink length, never the whites' indexes;
// one that could not be read shows no number.
const eyeDay = daySummary((read.checks[0] as { local_day: string }).local_day).parts.checks;
assert.equal(eyeDay?.words, "Eye check: 19 blinks a minute.");
assert.deepEqual(eyeDay?.figures[0], { label: "Blinks", value: 19.2, unit: "a minute" }); assert.equal(eyeDay?.figures[1].label, "Blink length");
assert.ok(!/redness|yellowness|whites/i.test(JSON.stringify(eyeDay?.figures)));
const darkDay = daySummary(dark.local_day).parts.checks;
assert.equal(darkDay?.words, "Eye check: couldn't be read."); assert.deepEqual(darkDay?.figures, []);
sentences.push(eyeDay!.words, darkDay!.words);

/* ---------- words it must never use ---------- */
const fixed = [say.EYES_STEPS, say.EYES_NOTHING_KEPT, say.SEE_SOMEONE, say.POOR_EYES, ...Object.values(say.POOR_EYES_WHY), say.SLOW_CAMERA, say.WHITES_USUAL, say.REDDER, say.YELLOW_TWICE, ...Object.values(say.WHITES_NOT_READ), say.EYES_NORMAL_SET];
const CONDITIONS = /jaundice|conjunctiv|pink ?eye|macula|glaucoma|cataract|dry eye|infection|disease|stroke|diabet|liver|myopi|presbyop|astigmat|detach|uveitis|allerg|disorder|syndrome/i;
for (const s of [...sentences, ...fixed]) {
  for (const never of say.NEVER) assert.ok(!never.test(s), `${never} in "${s}"`);
  assert.ok(!CONDITIONS.test(s), `names a condition: "${s}"`);
  assert.ok(!/\b(average|population|people|norm)\b/i.test(s), `another person's figure: "${s}"`);
  assert.ok(!/driv/i.test(s), `driving: "${s}"`);
}
console.log("Eye check: blinks at 30 and 15 frames a second, long closures, look-aways, the blink score, poor checks, the whites, his normal and every sentence.");
