// The body scan's stage 2 (girths from the whole turn) and stage 3 (the small model) on made-up bodies: trunk girths
// within 2 cm at 256 x 192 and 1.5 cm at 576 x 768, the same for a repeat scan with other noise, sway, breathing and
// steps; the legs within 2 cm or withheld (they cross while he turns), never guessed; a half turn withholds what wasn't
// seen; the trunk's volume; the model small. Then his repeatability from a set-up test, and the fixed sentences.
// Made-up bodies only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { measure, type Measured } from "../../src/body/scan/engine.js";
import { girthStage } from "../../src/body/scan/girth.js";
import { repeatability, MDC } from "../../src/body/scan/repeat.js";
import { changeWords, NO_REPEAT } from "../../src/body/scan/words.js";
import { NEVER } from "../../src/body/words.js";
import { makeBody, synthScan, type SynthOptions } from "./scan-synth.js";

const TRUNK = ["chest", "waist", "hips", "neck"] as const, LEGS = ["thigh_l", "thigh_r", "calf_l", "calf_r"] as const;
function girths(name: string, o: SynthOptions, tol: number) {
  const s = synthScan(o), st = girthStage(), r = measure(s, undefined, st.run) as Measured;
  assert.ok(r.ok, `${name}: measured`);
  const L = r.landmarks as unknown as Record<string, number>, errs: string[] = [];
  for (const k of TRUNK) {
    const g = r.girths[k], want = s.truth.torso(L[k] / 100).girth;
    assert.ok(g.cm !== null, `${name}: ${k} measured (${g.withheld})`);
    assert.ok(Math.abs(g.cm! - want) <= tol, `${name}: ${k} ${g.cm} for ${want.toFixed(2)} (within ${tol})`);
    assert.ok(g.seen >= 0.7 && g.agree <= 1.5, `${name}: ${k} seen and agreeing`);
    errs.push(`${k} ${(g.cm! - want).toFixed(2)}`);
  }
  for (const k of LEGS) {
    const g = r.girths[k], want = s.truth.leg(L[k.slice(0, -2)] / 100).girth;
    if (g.cm === null) { assert.match(g.withheld!, /of the outline was seen|disagreed/); errs.push(`${k} withheld`); continue; }
    assert.ok(Math.abs(g.cm - want) <= 2, `${name}: ${k} ${g.cm} for ${want.toFixed(2)}`);
    errs.push(`${k} ${(g.cm - want).toFixed(2)}`);
  }
  console.log(`${name}: ${errs.join(", ")}`);
  return { s, r, model: st.model() as { rings: { h: number; part: string; pts: [number, number][] }[] } };
}
const a = girths("256x192", { res: "256x192", fps: 2.5 }, 2);
girths("576x768", { res: "576x768", fps: 2 }, 1.5);
const b = girths("256x192 repeat, no phases", { res: "256x192", fps: 4, seed: 9, phases: false, motion: { stepError: [-2.5, 1, -1.5, 3, -2, 1.5, -1, 0], sway: 0.012 } }, 2);
// each scan is held to the targets against the body itself (above); how far the two scans' figures differ is what his
// own set-up test measures on real scans, so it is shown here, not held to a number
console.log(`repeat against the first: ${TRUNK.map(k => `${k} ${(b.r.girths[k].cm! - a.r.girths[k].cm!).toFixed(1)} (heights ${a.r.landmarks[k]} and ${b.r.landmarks[k]})`).join(", ")}`);
girths("256x192 another body", { res: "256x192", fps: 2.5, body: makeBody({ scale: 0.93, waist: 1.18, armAngle: 32 }), camera: { distance: 2.4 } }, 2);

// the trunk's volume against the made-up body's own (its sections' areas, crotch to armpit)
const L = a.r.landmarks;
let truthVol = 0; for (let h = L.crotch; h < L.armpit; h += 0.5) truthVol += a.s.truth.torso(h / 100).area * 0.5 / 1000;
assert.ok(Math.abs(a.r.volumes.trunk - truthVol) / truthVol < 0.05, `trunk volume ${a.r.volumes.trunk} L for ${truthVol.toFixed(1)} L`);
// the model: rings of the trunk and both legs, small
assert.ok(a.model.rings.some(r => r.part === "trunk") && a.model.rings.some(r => r.part === "leg_l") && a.model.rings.some(r => r.part === "leg_r"));
assert.ok(JSON.stringify(a.model).length < 200_000, "a few hundred kB at most");
// a quarter turn (each frame's two edges see two directions, so a quarter turn sees half the outline): what wasn't seen
// is withheld, never guessed
const half = synthScan({ res: "256x192", fps: 2.5, motion: { seconds: 14, steps: 2, total: 90 } }), hr = measure(half, undefined, girthStage().run) as Measured;
assert.ok(hr.ok); assert.ok(Object.values(hr.girths).some(g => g.cm === null), "a half turn leaves girths withheld");
assert.ok(hr.notes.some(n => /You turned about \d+ degrees/.test(n)), hr.notes.join(" | "));

/* ---------- his repeatability ---------- */
const rep = repeatability([
  { day: "2026-12-08", values: { waist: 86.2, chest: 104.0 } }, { day: "2026-12-08", values: { waist: 86.6, chest: 104.4 } }, { day: "2026-12-08", values: { waist: 86.4, chest: 103.6 } },
  { day: "2026-12-09", values: { waist: 85.6, chest: 104.1 } }, { day: "2026-12-09", values: { waist: 85.8, chest: 104.3 } }, { day: "2026-12-09", values: { waist: 85.4, chest: 103.9 } },
]);
// waist: within each day the readings are 0.2 either side of the day's mean: sum of squares 0.08 + 0.08, 4 degrees of freedom
assert.equal(rep.sd.waist, 0.2); assert.equal(rep.smallest.waist, Math.round(MDC * 0.2 * 10) / 10);
assert.ok(rep.sd.chest > rep.sd.waist); assert.equal(rep.scans, 6);
assert.deepEqual(repeatability([{ day: "2026-12-08", values: { waist: 86 } }, { day: "2026-12-09", values: { waist: 85 } }]).sd, {}, "too few to say");

/* ---------- the sentences ---------- */
assert.equal(changeWords("Waist", 86.4, { value: 88.2, day: "2026-03-02" }, "2026-12-08", 1.2), "Waist 86.4 cm, down 1.8 cm since 2 Mar. Changes under 1.2 cm are within this scan's noise.");
assert.equal(changeWords("Waist", 86.4, { value: 86.9, day: "2026-03-02" }, "2026-12-08", 1.2), "Waist 86.4 cm, no measurable change since 2 Mar. Changes under 1.2 cm are within this scan's noise.");
assert.equal(changeWords("Waist", 86.4, { value: 86.9, day: "2026-03-02" }, "2026-12-08", null), "Waist 86.4 cm, down 0.5 cm since 2 Mar.");
assert.equal(changeWords("Chest", 104.1, null, "2026-12-08", null), "Chest 104.1 cm. The first scan figure.");
assert.equal(NO_REPEAT, "Repeat test not done yet: take small changes as noise.");
for (const w of [changeWords("Waist", 86.4, { value: 88.2, day: "2026-03-02" }, "2026-12-08", 1.2), NO_REPEAT]) for (const n of NEVER) assert.ok(!n.test(w));
console.log(`scan-girth: girths within targets, legs measured or withheld, a half turn withheld, volume ${a.r.volumes.trunk} L (made-up ${truthVol.toFixed(1)} L), repeatability and sentences`);
