// The face check on the PC, on made-up recordings of a drawn face (tests/unit/body-face-synth.ts; never a photo of
// anyone): a made-up pulse found within 2 a minute at 30 and 15 frames a second with noise, and no number when the
// colours are only noise, the head sways or the camera's timing is unsteady; the left-right differences following a
// made-up offset and not a small turn of the head; the resting expression's medians ignoring a brief smile and a few
// words; colour left out under dim, coloured, uneven or back light; every way a check does not count; the schema's
// refusals; the words only comparing once his normal is set; the diary photo kept on this PC, served only to his own
// apps, deleted with its check, and never in any tool a bot can call or any prompt.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { NEVER } from "../../src/body/words.js";
import * as words from "../../src/body/face-words.js";
import { LOOK_OFF } from "../../src/body/face-look-words.js";
import { FACE, compare, faceDays, faceNormal, facePulse, pos, workOutFace } from "../../src/body/face.js";
import { FACE_INPUT, STILL_CHARS, type FaceInput, type FaceValues } from "../../src/body/face-shape.js";
import { faceDiary, faceScreen, readStill, takeFace } from "../../src/body/face-service.js";
import { checksScreen, readForBot, removeCheck, reworkCheck, takeCheck } from "../../src/body/service.js";
import { BODY_DIR, getCheck, listChecks, readRaw } from "../../src/body/store.js";
import { daySummary } from "../../src/body/day-parts.js";
import { healthExport } from "../../src/body/export.js";
import { stillMatrix } from "../../ui/src/shared/checks/face-frame.js";
import { synth } from "./body-synth.js";
import { COLOUR, LIGHT, W, H, drawnFace, faceRecord, jpeg, seen, type FacePlan } from "./body-face-synth.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const good = (plan: FacePlan = {}) => { const r = workOutFace(faceRecord(plan)); assert.equal(r.quality, "good", JSON.stringify(r.values)); return r; };

/* ---------- the face pulse ---------- */
// POS on its own: a colour change along the pulse's direction comes out as the pulse, whatever the skin's level.
{
  const n = 300, beat = (i: number) => Math.sin(2 * Math.PI * 1.2 * i / 30);
  const h = pos(Array.from({ length: n }, (_, i) => 180 * (1 + 0.001 * beat(i))), Array.from({ length: n }, (_, i) => 120 * (1 + 0.003 * beat(i))), Array.from({ length: n }, (_, i) => 100 * (1 + 0.002 * beat(i))), 48);
  const middle = h.slice(60, 240), corr = middle.reduce((s, v, i) => s + v * beat(i + 60), 0) / Math.sqrt(middle.reduce((s, v) => s + v * v, 0) * middle.reduce((s, _, i) => s + beat(i + 60) ** 2, 0));
  assert.ok(corr > 0.99, `POS follows the pulse (correlation ${corr.toFixed(3)})`);
}
// A made-up pulse at known rates, at 30 and 15 frames a second, with camera noise and the light's slow drift.
for (const [fps, cases] of [[30, [[52, 1], [66, 2], [88, 3], [118, 4], [150, 5]]], [15, [[58, 6], [75, 7], [96, 8]]]] as const) {
  for (const [bpm, seed] of cases) {
    const r = good({ fps, pulse: bpm, seed });
    assert.ok(r.values.pulse !== undefined, `${fps} a second, ${bpm} a minute: read (${JSON.stringify(r.detail?.pulse)})`);
    assert.ok(Math.abs(r.values.pulse! - bpm) <= 2, `${fps} a second: ${bpm} a minute read as ${r.values.pulse}`);
    assert.ok(r.values.pulse_snr! >= FACE.pulse.snr);
  }
}
// No number from colours that are only noise, from a swaying head, or from unsteady timing; the rest of the check still counts.
for (const fps of [30, 15]) for (let seed = 1; seed <= 12; seed++) {
  const r = good({ fps, pulse: null, seed: 300 + seed });
  assert.equal(r.values.pulse, undefined, `noise at ${fps} a second (seed ${seed}) gives no pulse: ${JSON.stringify(r.detail?.pulse)}`);
  assert.equal(r.values.pulse_why, "weak");
}
{
  const swaying = good({ sway: { amp: 0.5, hz: 1.2 }, seed: 9 });
  assert.equal(swaying.values.pulse, undefined); assert.equal(swaying.values.pulse_why, "movement");
  const dropping = good({ drop: 0.2, seed: 10 });
  assert.equal(dropping.values.pulse, undefined); assert.equal(dropping.values.pulse_why, "timing", "a fifth of the frames dropped");
  const jittery = good({ jitter: 15, seed: 11 });
  assert.equal(jittery.values.pulse_why, "timing", "frame times wandering 15 ms");
  const short = good({ lost: [[9000, 10500], [19000, 20500]], seed: 12 });
  assert.equal(short.values.pulse_why, "short", "no stretch of 15 seconds unbroken");
  assert.ok(good({ jitter: 4, seed: 13 }).values.pulse !== undefined, "a little jitter is fine");
}

/* ---------- left-right differences and the resting expression ---------- */
{
  const offsets = { eye: 0.02, brow: 0.03, mouth: 0.04 };
  const straight = good({ offsets, seed: 4 }).values;
  assert.ok(Math.abs(straight.eye_diff! - 2) <= 0.15 && Math.abs(straight.brow_diff! - 3) <= 0.15 && Math.abs(straight.mouth_diff! - 4) <= 0.15, `the made-up offsets: ${JSON.stringify(straight)}`);
  const none = good({ seed: 4 }).values;
  assert.ok([none.eye_diff, none.brow_diff, none.mouth_diff].every(v => Math.abs(v!) <= 0.15), "no offset, no difference");
  for (const pose of [{ yaw: -7 }, { yaw: 7 }, { pitch: -7 }, { pitch: 7 }, { roll: 7 }]) {
    const v = good({ offsets, seed: 4, ...pose }).values;
    for (const key of ["eye_diff", "brow_diff", "mouth_diff"] as const) assert.ok(Math.abs(v[key]! - straight[key]!) <= 0.15, `${JSON.stringify(pose)}: ${key} ${v[key]} against ${straight[key]}`);
  }
  const turned = good({ offsets, seed: 4, yaw: 11 }).values;
  assert.equal(turned.symmetry_why, "turned"); assert.equal(turned.eye_diff, undefined, "turned past 8 degrees: not read");
  // A brief smile and a few words are left out, and blinks are left out of the eyes' opening.
  const still = good({ seed: 5 }).values;
  const smile = good({ seed: 5, smile: [[12000, 18500]] }).values, talk = good({ seed: 5, talk: [[4000, 8000]] }).values, blinks = good({ seed: 5, blinkEvery: 3000 }).values;
  for (const v of [smile, talk, blinks]) {
    for (const key of ["brow", "mouth", "eyes_open"] as const) assert.ok(Math.abs(v[key]! - still[key]!) <= 0.3, `${key}: ${v[key]} against ${still[key]}`);
    assert.ok(Math.abs(v.parts!.lip_pull - still.parts!.lip_pull) <= 0.3 && Math.abs(v.parts!.squint - still.parts!.squint) <= 0.3);
  }
  assert.ok(smile.rest_seconds! < still.rest_seconds! - 6, "the smile's frames are left out");
  assert.ok(talk.rest_seconds! < still.rest_seconds! - 4, "the words' frames are left out");
  assert.ok(Math.abs(still.brow! - (0.075 + 0.06) / 2 * 100) <= 0.2, `brow tension, the mean of brow-down and inner-brow-raise: ${still.brow}`);
  assert.ok(Math.abs(still.eyes_open! - 14) <= 0.3, `eye openness at rest ${still.eyes_open}`);
}

/* ---------- colour ---------- */
{
  const v = good({ seed: 6 }).values;
  // The patches' mean a*, and the mean CIE76 difference between them.
  assert.equal(v.redness, 14.8);
  const de = (p: { L: number; a: number; b: number }, q: { L: number; a: number; b: number }) => Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b);
  assert.equal(v.evenness, Math.round((de(COLOUR.forehead, COLOUR.cheek_r) + de(COLOUR.forehead, COLOUR.cheek_l) + de(COLOUR.cheek_r, COLOUR.cheek_l)) / 3 * 10) / 10);
  assert.deepEqual(v.light, { luma: 150, uneven: 0.08, backlight: 0.9, cast: 6.7 }, "the light's readings kept beside them");
  const left = (plan: FacePlan, why: FaceValues["colour_why"]) => {
    const out = good({ seed: 6, ...plan }).values;
    assert.equal(out.colour_why, why, JSON.stringify(plan)); assert.ok(out.redness === undefined && out.evenness === undefined);
    assert.ok(out.light && out.brow !== undefined, "the rest still counts, the light still noted");
  };
  left({ light: { ...LIGHT, luma: 60 } }, "dim");
  left({ light: { ...LIGHT, grey: { L: 55, a: 20, b: 18 } } }, "coloured");
  left({ light: { ...LIGHT, uneven: 0.3 } }, "uneven");
  left({ light: { ...LIGHT, backlight: 2.2 } }, "backlight");
  left({ colour: { ...COLOUR, cheek_l: { ...COLOUR.cheek_l, n: 80 } } }, "few");
  left({ colour: { ...COLOUR, forehead: { ...COLOUR.forehead, L: 25 } } }, "dim");
  left({ colour: null }, "none");
  left({ colour: { ...COLOUR, frames: 0 } }, "none");
}

/* ---------- when it does not count ---------- */
const poor = (plan: FacePlan, why: string) => {
  const r = workOutFace(faceRecord({ seed: 7, ...plan }));
  assert.equal(r.quality, "poor", `${why}: ${JSON.stringify(r.values)}`); assert.deepEqual(r.values, { why });
};
poor({ seconds: 1.5 }, "few_frames");
poor({ fps: 8 }, "few_frames");
poor({ dark: 0.25 }, "too_dark");
poor({ lost: [[3000, 16000]] }, "face_lost");
poor({ size: 0.06 }, "too_small");
poor({ size: 0.32 }, "too_close");
poor({ yaw: 20 }, "turned");
poor({ pitch: -18 }, "turned");
poor({ talk: [[2000, 14000]] }, "talking");
poor({ smile: [[2000, 14000]] }, "smiling");
poor({ seconds: 9.5, talk: [[1000, 2500]] }, "few_usable");
{
  // A camera whose frames come in fits: every third gap is four times the others.
  const r = faceRecord({ seed: 7 }), t: number[] = [];
  r.frames.t.forEach((_, i) => t.push(i === 0 ? 1000 : t[i - 1] + (i % 3 === 0 ? 132 : 33)));
  assert.deepEqual(workOutFace({ ...r, frames: { ...r.frames, t } }).values, { why: "unsteady" });
}
assert.equal(words.poorFace("talking"), "Couldn't get a good look. Face the light, keep still and try again. Your mouth was moving for much of it. Keep your face still and relaxed.");

/* ---------- the schema refuses what it can't trust ---------- */
{
  const base = faceRecord({ seed: 8, still: true }), refuse = (change: (x: Record<string, unknown>) => void, why: string) => {
    const copy = JSON.parse(JSON.stringify(base)) as Record<string, unknown>; change(copy);
    assert.equal(FACE_INPUT.safeParse(copy).success, false, why);
  };
  assert.equal(FACE_INPUT.safeParse(JSON.parse(JSON.stringify(base))).success, true);
  const frames = (x: Record<string, unknown>) => x.frames as Record<string, number[]>, scores = (x: Record<string, unknown>) => x.scores as Record<string, number[]>;
  refuse(x => frames(x).yaw.pop(), "a column short");
  refuse(x => scores(x).smile_l.pop(), "a score column short");
  refuse(x => { frames(x).t[5] = 1; }, "time going backwards");
  refuse(x => { frames(x).light[3] = 300; }, "a level past 255");
  refuse(x => { scores(x).jaw_open[3] = 1.5; }, "a score past 1");
  refuse(x => { frames(x).open_r[3] = Number.NaN; }, "not a number");
  refuse(x => { frames(x).extra = [1]; }, "an unknown column");
  refuse(x => { x.photo = "x"; }, "an unknown field");
  refuse(x => { for (const k of Object.keys(frames(x))) frames(x)[k] = Array(3001).fill(k === "t" ? 1 : 0); for (const k of Object.keys(scores(x))) scores(x)[k] = Array(3001).fill(0); }, "too many frames");
  refuse(x => { (x.still as { w: number }).w = 400; }, "a photo of another size");
  refuse(x => { (x.still as { w: number; h: number }).w = 360; (x.still as { w: number; h: number }).h = 450; }, "the first photos' size is no longer taken");
  refuse(x => { (x.still as { jpeg: string }).jpeg = "not base64 at all!".repeat(10); }, "a photo that isn't base64");
  refuse(x => { (x.still as { jpeg: string }).jpeg = "A".repeat(STILL_CHARS + 4); }, "a photo too large");
  refuse(x => { (x.light as { backlight: number }).backlight = 99; }, "a backlight past the cap");
  refuse(x => { x.pauses = 4; }, "more pauses than the page allows");
  refuse(x => { (x.colour as { frames: number }).frames = 31; }, "more colour frames than the page reads");
}

/* ---------- the diary photo's template ---------- */
{
  // Wherever the face is and however it is rolled, the eyes land on the template, as in a mirror (his right eye on the right).
  const points = seen(drawnFace(), { yaw: 0, pitch: 0, roll: 9 }, { x: 0.43, y: 0.6, size: 0.15 }, () => 0);
  const [a, b, c, d, e, f] = stillMatrix(points, W, H), on = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
  const eye = (i: number, j: number) => [(points[i].x + points[j].x) / 2 * W, (points[i].y + points[j].y) / 2 * H];
  const [rx, ry] = on(...(eye(33, 133) as [number, number])), [lx, ly] = on(...(eye(263, 362) as [number, number]));
  assert.ok(Math.abs(rx - words.FACE_STILL.eyeX[1] * words.FACE_STILL.w) < 0.5 && Math.abs(ry - words.FACE_STILL.eyeY * words.FACE_STILL.h) < 0.5, `his right eye at ${rx}, ${ry}`);
  assert.ok(Math.abs(lx - words.FACE_STILL.eyeX[0] * words.FACE_STILL.w) < 0.5 && Math.abs(ly - words.FACE_STILL.eyeY * words.FACE_STILL.h) < 0.5, `his left eye at ${lx}, ${ly}`);
  assert.ok(a * d - b * c < 0, "a mirror image");
}

/* ---------- the words ---------- */
const sentences: string[] = [];
const say = (o: Partial<words.FaceWords>) => {
  const w = words.faceSentence({ saved: true, days: 9, needed: 7, ready: true, brow: "usual", mouth: "usual", eyes: "usual", symmetry: { eye: "usual", brow: "usual", mouth: "usual" }, colour: { redness: "usual", evenness: "usual" }, pulse: { bpm: 64, compare: "usual" }, ...o });
  sentences.push(w); return w;
};
assert.equal(say({}), "Resting expression about your usual. Left-right differences about your usual. Colour about your usual (low confidence, it depends on the light). Face pulse 64 a minute (experimental), about your usual. Saved to your face diary.");
assert.equal(say({ brow: "higher", eyes: "lower" }), "Brow tension higher than your usual. Eyes less open at rest than your usual. Left-right differences about your usual. Colour about your usual (low confidence, it depends on the light). Face pulse 64 a minute (experimental), about your usual. Saved to your face diary.");
assert.equal(say({ mouth: "lower", symmetry: { eye: "usual", brow: "higher", mouth: "lower" }, pulse: null }), "Jaw and mouth tension lower than your usual. Left-right difference changed from your usual: brow height and mouth corners. Colour about your usual (low confidence, it depends on the light). Couldn't read a pulse from the face this time. Saved to your face diary.");
assert.equal(say({ symmetry: null, colour: { why: "coloured" }, pulse: { bpm: 71, compare: "higher", finger: { bpm: 63, minutes: 6 } } }), "Resting expression about your usual. Left-right differences weren't read: your head wasn't level for long enough. Colour wasn't read this time: the light was coloured. Face pulse 71 a minute (experimental), higher than your usual. Your fingertip pulse 6 minutes earlier read 63. Saved to your face diary.");
assert.equal(say({ colour: { redness: "higher", evenness: "higher" } }).includes("Colour (low confidence, it depends on the light): redder than your usual and less even than your usual."), true);
assert.equal(say({ ready: false, days: 3, saved: false, brow: null, mouth: null, eyes: null, symmetry: { eye: null, brow: null, mouth: null }, colour: { redness: null, evenness: null }, pulse: { bpm: 64, compare: null, finger: { bpm: 66, minutes: -1 } } }),
  "Face pulse 64 a minute (experimental). Your fingertip pulse 1 minute later read 66. Building your normal: 3 of 7 days.", "nothing compared while his normal builds");
assert.equal(say({ ready: false, days: 7, brow: null, mouth: null, eyes: null, symmetry: null, colour: { why: "dim" }, pulse: null }), `${words.COLOUR_NOT_READ.dim} ${words.NO_FACE_PULSE} ${words.NORMAL_SET} Saved to your face diary.`);
assert.equal(words.faceNormalLine({ ready: false, days: 2, needed: 7 }), "Building your normal: 2 of 7 days.");
assert.equal(words.faceNormalLine({ ready: true, days: 9, needed: 7 }), "Your normal: 9 days in the last 28.");
const fixed = [...(Object.values(words) as unknown[]).flatMap(v => typeof v === "string" ? [v] : v && typeof v === "object" && !Array.isArray(v) ? Object.values(v).filter((x): x is string => typeof x === "string") : []), ...sentences];
for (const s of fixed) for (const word of [...NEVER, ...words.FACE_NEVER]) assert.ok(!word.test(s), `"${s}" must not say ${word}`);
assert.ok(fixed.length >= 45, `every fixed sentence is checked (${fixed.length})`);

/* ---------- kept, with his normal, the fingertip beside it, the diary and its photo ---------- */
const days = ["2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-07"];
// 7 am in Sydney is 8 pm the day before in UTC.
const sydney = (day: string, minute = 0) => new Date(Date.parse(`${day}T07:${String(minute).padStart(2, "0")}:00+11:00`));
// A fingertip pulse 6 minutes before the first face check, and one 40 minutes before the second (too far to compare).
takeCheck(synth({ bpm: 62, jitter: 3, noise: 0.1 }).input, new Date(sydney(days[0]).getTime() - 6 * 60_000));
takeCheck(synth({ bpm: 70, jitter: 3, noise: 0.1 }).input, new Date(sydney(days[1]).getTime() - 40 * 60_000));
const kept = days.map((day, i) => takeFace(faceRecord({ seed: 20 + i, still: true }), sydney(day)));
const first = kept[0], v0 = first.values as FaceValues;
assert.equal(first.kind, "face"); assert.equal(first.quality, "good"); assert.equal(first.local_day, days[0]);
assert.equal(v0.still, true); assert.equal(v0.finger_pulse, 62); assert.equal(v0.finger_minutes, 6); assert.equal(v0.pulse_diff, v0.pulse! - 62);
// Photo reading is "ask" until he answers the phone's question: nothing is sent, and the result says so first.
assert.equal(first.words, LOOK_OFF); assert.equal(v0.look_why, "off"); assert.equal(v0.look, undefined);
assert.equal(v0.measured_words, `Face pulse ${v0.pulse} a minute (experimental). Your fingertip pulse 6 minutes earlier read 62. Building your normal: 1 of 7 days. Saved to your face diary.`);
assert.equal((kept[1].values as FaceValues).finger_pulse, undefined, "40 minutes apart is not set beside it");
const measured = (c: { values: unknown }) => (c.values as FaceValues).measured_words ?? "";
assert.match(measured(kept[5]), /Building your normal: 6 of 7 days\. Saved to your face diary\.$/);
assert.match(measured(kept[6]), /Your normal is set\. The next check is compared with it\. Saved to your face diary\.$/);
for (const c of kept) assert.ok(!/usual/.test(measured(c)), `no comparison while his normal builds: ${measured(c)}`);
// The photo is its own file in the body folder; what the phone sent is kept without it.
const file = path.join(BODY_DIR, `${first.id}.face.jpg`);
assert.ok(existsSync(file)); assert.deepEqual(readFileSync(file), jpeg(words.FACE_STILL.w, words.FACE_STILL.h)); assert.deepEqual(readStill(first.id), jpeg(words.FACE_STILL.w, words.FACE_STILL.h));
const raw = readRaw(first.id) as Record<string, unknown>;
assert.ok(!("still" in raw) && !JSON.stringify(raw).includes(jpeg(words.FACE_STILL.w, words.FACE_STILL.h).toString("base64").slice(0, 40)), "the recording is kept without the photo");
assert.equal(readStill("body_0000000000000000"), null); assert.equal(readStill("../harness"), null);
// The eighth day: compared with his normal.
const tense = takeFace(faceRecord({ seed: 40, still: true, rest: { brow_down_r: 0.25, brow_down_l: 0.25, brow_inner_up: 0.2 } }), sydney("2026-11-08"));
assert.match(measured(tense), /^Brow tension higher than your usual\. Left-right differences about your usual\. Colour about your usual \(low confidence, it depends on the light\)\. Face pulse \d+ a minute \(experimental\), about your usual\. Saved to your face diary\.$/, measured(tense));
const lopsided = takeFace(faceRecord({ seed: 41, still: true, offsets: { mouth: 0.04 } }), sydney("2026-11-08", 30));
assert.match(measured(lopsided), /Resting expression about your usual\. Left-right difference changed from your usual: mouth corners\./, measured(lopsided));
const dim = takeFace(faceRecord({ seed: 42, still: true, light: { ...LIGHT, luma: 55 } }), sydney("2026-11-08", 45));
assert.match(measured(dim), /Colour wasn't read this time: the light was too dim\./);
// A check that doesn't count keeps no photo, and a photo that isn't the template's size is refused.
const lost = takeFace(faceRecord({ seed: 43, still: true, lost: [[2000, 20000]] }), sydney("2026-11-08", 50));
assert.equal(lost.quality, "poor"); assert.equal(lost.words, words.poorFace("face_lost")); assert.equal(readStill(lost.id), null);
assert.throws(() => takeFace({ ...faceRecord({ seed: 44 }), still: { w: 720, h: 900, jpeg: jpeg(720, 800).toString("base64") } }), /photo could not be read/);
assert.throws(() => takeFace({ ...faceRecord({ seed: 44 }), still: { w: 720, h: 900, jpeg: jpeg(360, 450).toString("base64") } }), /photo could not be read/, "a photo of the first size, sent as the new one");
assert.throws(() => takeFace({ ...faceRecord({ seed: 44 }), still: { w: 720, h: 900, jpeg: Buffer.from("plain words, not a picture at all, long enough to pass the length rule".repeat(3)).toString("base64") } }), /photo could not be read/);
assert.throws(() => takeFace({ kind: "face" }), /could not be read/);
// His normal, the Checks page's part, the diary.
const normal = faceNormal(faceDays(listChecks({ kind: "face" })), "2026-11-08");
assert.equal(normal.ready, true); assert.equal(normal.days, 8); assert.equal(normal.figures.pulse.ready, true);
assert.equal(compare(normal.figures.brow.mean! + 1, normal.figures.brow, "brow"), "usual");
const screen = checksScreen(new Date("2026-11-08T12:00:00Z")).face;
assert.equal(screen.last?.id, lost.id); assert.equal(screen.history.length, 11); assert.equal(screen.normal_words, "Your normal: 8 days in the last 28.");
assert.deepEqual(faceScreen(new Date("2026-11-08T12:00:00Z")).normal, screen.normal);
const diary = faceDiary();
assert.equal(diary.entries.length, 10, "every good check with a photo, not the one that didn't count");
assert.equal(diary.entries[0].id, dim.id); assert.equal(diary.entries.at(-1)!.id, first.id);
assert.ok(!JSON.stringify(diary).includes(".jpg"), "dates and words only: the photos come from their own route");
// Worked out again from what was sent: the same, the photo still there.
db.prepare("UPDATE body_checks SET values_json = json_set(values_json, '$.brow', 99) WHERE id = ?").run(tense.id);
const again = reworkCheck(tense.id);
assert.equal((again.values as FaceValues).brow, (tense.values as FaceValues).brow); assert.equal(again.words, tense.words); assert.equal(measured(again), measured(tense)); assert.equal((again.values as FaceValues).still, true);
// The day's record says a face check was taken, and the check's own words; never the photo.
const dayPart = daySummary(days[0]).parts.checks;
assert.ok(dayPart); assert.match(dayPart.words, /Face check: taken\./); assert.ok(dayPart.lines?.includes(first.words));
// The export has the figures, never the photos.
const made = healthExport({ from: "2026-11-01", to: "2026-11-08" });
assert.ok(!made.data.includes(jpeg(words.FACE_STILL.w, words.FACE_STILL.h).subarray(0, 40)) && !made.data.includes(Buffer.from(".face.jpg")), "no face photo in the export");
assert.ok(made.data.includes(Buffer.from("Face check")));

/* ---------- the owner's routes ---------- */
const r = await rig();
let sentId = "";
try {
  const sent = await r.request("/body/face/checks", "POST", faceRecord({ seed: 50, still: true }), true);
  assert.equal(sent.status, 200, sent.text.slice(0, 300)); sentId = sent.data.id;
  assert.equal(sent.data.kind, "face"); assert.equal(sent.data.values.still, true);
  const photo = await fetch(`${r.base}/api/hq/body/face/checks/${sentId}/still`, { headers: { "x-forwarded-for": "100.64.0.0" } });
  assert.equal(photo.status, 200); assert.equal(photo.headers.get("content-type"), "image/jpeg");
  assert.equal(photo.headers.get("cache-control"), "private, no-store"); assert.equal(photo.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), jpeg(words.FACE_STILL.w, words.FACE_STILL.h), "the photo as it was sent");
  const list = await r.request("/body/face", "GET", undefined, true);
  assert.equal(list.status, 200); assert.equal(list.data.entries[0].id, sentId);
  // Another website and Tavi's own browser get nothing: not the photo, the diary, or a save.
  for (const headers of [{ origin: "https://elsewhere.invalid" }, { "x-tavi-agent": "1" }] as Record<string, string>[]) {
    assert.equal((await fetch(`${r.base}/api/hq/body/face/checks/${sentId}/still`, { headers })).status, 403);
    assert.equal((await r.request("/body/face", "GET", undefined, false, headers)).status, 403);
    assert.equal((await r.request("/body/face/checks", "POST", faceRecord({ seed: 51, still: true }), false, headers)).status, 403);
    assert.equal((await r.request(`/body/checks/${sentId}`, "DELETE", undefined, false, headers)).status, 403);
  }
  assert.equal((await r.request("/body/face/checks/body_0000000000000000/still")).status, 404);
  assert.equal((await r.request("/body/face/checks/../../harness.db/still")).status, 404);
  assert.equal((await r.request(`/body/face/checks/${sentId}/still.jpg`)).status, 404);
  assert.equal((await r.request(`/body/face/checks/${sentId}/still`, "DELETE")).status, 405);
  assert.equal((await r.request(`/body/skin/sessions/${sentId}/photo`)).status, 404, "the skin route never serves a face photo");
  assert.equal((await r.request("/body/checks?kind=face", "GET", undefined, true)).data.checks.length, 12);
  const bad = await r.request("/body/face/checks", "POST", { kind: "face" }, true);
  assert.equal(bad.status, 400); assert.equal(bad.data.error, "That face check could not be read. Take it again.");
  assert.equal((await r.request("/body/checks", "POST", faceRecord({ seed: 52 }), true)).status, 400, "not through the other checks' route");
} finally { await r.close(); }
// Deleted: the row, the recording and the photo go.
removeCheck(sentId);
assert.equal(getCheck(sentId), null); assert.ok(!readdirSync(BODY_DIR).some(n => n.startsWith(sentId)), "its files are gone");

/* ---------- the bots: numbers and words, never the photo ---------- */
const { fakeAccountProtection } = await import("../fake-hermes.js");
const { leadBot, getBot } = await import("../../src/hq/bots.js");
const { newTurnCtx } = await import("../../src/brain/turn.js");
const { noteRequester } = await import("../../src/hq/turns/requester.js");
const { bodyTools } = await import("../../src/hq/toolbox/body.js");
const { buildContext } = await import("../../src/brain/context.js");
const { standingFor, turnLines } = await import("../../src/hq/engines/standing.js");
const { bus } = await import("../../src/events.js");
fakeAccountProtection();
const lead = leadBot()!;
let job = 0;
const turn = (o: { asked?: boolean; client?: "phone" | "desktop" } = {}) => {
  const ctx = newTurnCtx(); ctx.bot = lead.id; ctx.turn.bot = lead.id; ctx.turn.job_id = `face-job-${++job}`;
  if (o.asked !== undefined) noteRequester(ctx.turn.job_id, o.asked);
  if (o.client) ctx.turn.origin = { client: o.client, id: `${o.client}-1` };
  return ctx;
};
const call = async (ctx: ReturnType<typeof turn>, name: string, args: Record<string, unknown> = {}) => {
  const result = await bodyTools(ctx).find(t => t.name === name)!.handler(args as never, {});
  return { error: result.isError === true, value: JSON.parse((result.content[0] as { text: string }).text), text: (result.content[0] as { text: string }).text };
};
// What would give the photo away: its bytes (as sent and as base64), its file's name or place, the body folder.
const photoBase64 = jpeg(words.FACE_STILL.w, words.FACE_STILL.h).toString("base64");
const giveaways = (text: string) => [".face.jpg", "face.jpg", photoBase64.slice(0, 24), BODY_DIR, BODY_DIR.replaceAll("\\", "\\\\"), "/still", "\"still\""].filter(s => text.includes(s));
const shown: { item: { kind: string; title: string; payload: unknown } }[] = [];
const onItem = (e: { item: { kind: string; title: string; payload: unknown } }) => shown.push(e);
bus.on("item", onItem);
const opened = await call(turn({ asked: true, client: "phone" }), "open_body_check", { kind: "face" });
assert.ok(!opened.error, opened.text); assert.equal(opened.value.shown, "Face check"); assert.match(opened.value.message, /face check is open on his phone, waiting for him to press Start/);
assert.deepEqual(shown.at(-1)!.item.payload, { open: "face" });
bus.off("item", onItem);
// His normal as a bot reads it, on the eighth day: figures with their spreads, and the app's line.
const forBot = readForBot("face", 14, new Date("2026-11-08T12:00:00Z"));
assert.equal(forBot.normal.face_check!.words, "Your normal: 8 days in the last 28."); assert.equal(typeof (forBot.normal.face_check as Record<string, unknown>).usual_brow_tension, "number");
assert.ok(forBot.checks.every(c => c.kind === "face") && forBot.checks.length === 11, String(forBot.checks.length));
// A face check yesterday, poor and good ones in reach of the tools' days.
takeFace(faceRecord({ seed: 60, still: true }), new Date(Date.now() - 86_400_000));
const toolTexts: string[] = [opened.text];
for (const args of [{}, { kind: "face" }, { kind: "face", days: 90 }]) {
  const read = await call(turn({ asked: true }), "read_body_checks", args);
  assert.ok(!read.error, read.text); toolTexts.push(read.text);
  const faces = (read.value.checks as { kind: string; figures: Record<string, unknown>; words: string; reading: string }[]).filter(c => c.kind === "face");
  assert.ok(faces.length >= 1, JSON.stringify(args));
  assert.match(read.value.normal.face_check.words, /^(Building your normal: \d of 7 days|Your normal: \d+ days in the last 28)\.$/);
  for (const c of faces) {
    if (c.reading === "could not be read") { assert.deepEqual(c.figures, {}); continue; }
    assert.equal(typeof c.figures.brow_tension, "number"); assert.equal(typeof c.figures.jaw_and_mouth_tension, "number");
    assert.ok(Object.values(c.figures).every(x => typeof x === "number" || typeof x === "string" || x === true), "numbers and words only");
  }
  assert.match(read.value.note, /Colour is low confidence/); assert.match(read.value.note, /face pulse is experimental/);
}
const dayRead = await call(turn({ asked: true }), "read_day", { day: "2026-11-08", days: 14 });
assert.ok(!dayRead.error, dayRead.text); toolTexts.push(dayRead.text);
// Every body tool's description, and the prompts a bot is given, never hold the photo or its place either.
for (const t of bodyTools(turn())) toolTexts.push(t.description);
const bot = getBot(lead.id)!;
toolTexts.push(buildContext("how did my face check go", null, { bot: lead.id }), standingFor(bot), turnLines(bot));
for (const text of toolTexts) assert.deepEqual(giveaways(text), [], text.slice(0, 200));
// And nothing a bot can reach reads the photo: only the face check's own route and service know its file.
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".ts") ? [path.join(dir, e.name)] : []);
const knows = walk("src").filter(f => /readStill|face\.jpg|\/still\b/.test(readFileSync(f, "utf8"))).map(f => path.relative("src", f).replaceAll("\\", "/")).sort();
assert.deepEqual(knows, ["body/face-routes.ts", "body/face-service.ts", "body/store.ts"]);
console.log(`Face check: the pulse within 2 a minute at 30 and 15 a second and refused on noise, sway and unsteady timing; left-right differences follow the offsets through small turns; the resting expression ignores a smile and a few words; colour left out in poor light; every refusal; his normal; the photo kept on the PC for his apps only and never given to a bot.`);
