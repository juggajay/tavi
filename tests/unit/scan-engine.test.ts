// The body scan's measuring engine, stages 0 and 1, on made-up bodies (scan-synth.ts): height within 1 cm; front widths
// and side depths within 1 cm at 256 x 192 and 0.6 cm at 576 x 768; a repeat scan of the same body (other noise, sway,
// breathing and steps, no phases as from Record3D) within those too; no gravity (the floor gives the vertical);
// another body; each reason a scan is refused; and the time for a 150-frame scan. Made-up bodies only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { measure, type Measured, type Result } from "../../src/body/scan/engine.js";
import { REASONS } from "../../src/body/scan/scene.js";
import { makeBody, synthScan, type SynthOptions } from "./scan-synth.js";

type Synth = ReturnType<typeof synthScan>;
const TRUNK = ["chest", "waist", "hips", "neck"] as const;
/** Every width and depth against the made-up body's own at the height the engine chose for it. */
function check(name: string, s: Synth, r: Result, tol: number, heightTol = 1) {
  assert.ok(r.ok, `${name}: measured (${r.ok ? "" : r.why})`);
  const m = r as Measured, T = s.truth, L = m.landmarks as unknown as Record<string, number>;
  assert.ok(Math.abs(m.height.cm - T.height) <= heightTol, `${name}: height ${m.height.cm} for ${T.height}`);
  const errs: string[] = [];
  let worst = 0;
  for (const k of TRUNK) {
    for (const [what, got, want] of [["width", m.widths[k]?.cm, T.torso(L[k] / 100).width], ["depth", m.depths[k]?.cm, T.torso(L[k] / 100).depth]] as const) {
      assert.ok(got !== undefined, `${name}: ${k} ${what} measured`);
      const e = got! - want; worst = Math.max(worst, Math.abs(e)); errs.push(`${k} ${what} ${e >= 0 ? "+" : ""}${e.toFixed(2)}`);
      assert.ok(Math.abs(e) <= tol, `${name}: ${k} ${what} ${got} for ${want.toFixed(2)} (within ${tol})`);
    }
  }
  for (const k of ["thigh", "calf"] as const) {
    const leg = T.leg(L[k] / 100);
    for (const [what, got, want] of [["width left", m.widths[`${k}_l`]?.cm, leg.width], ["width right", m.widths[`${k}_r`]?.cm, leg.width], ["depth", m.depths[k]?.cm, leg.depth]] as const) {
      assert.ok(got !== undefined, `${name}: ${k} ${what} measured`);
      const e = got! - want; worst = Math.max(worst, Math.abs(e)); errs.push(`${k} ${what} ${e >= 0 ? "+" : ""}${e.toFixed(2)}`);
      assert.ok(Math.abs(e) <= tol, `${name}: ${k} ${what} ${got} for ${want.toFixed(2)} (within ${tol})`);
    }
  }
  // the landmarks land where the made-up body has them
  assert.ok(Math.abs(L.hips - T.hips) < 3 && Math.abs(L.waist - T.waist) < 3 && Math.abs(L.neck - T.neck) < 4 && Math.abs(L.crotch - T.crotch) < 5, `${name}: landmarks ${JSON.stringify(L)}`);
  console.log(`${name}: height ${(m.height.cm - T.height).toFixed(2)} cm; worst width or depth ${worst.toFixed(2)} cm; ${m.frames.front} facing, ${m.frames.side} side-on of ${m.frames.usable}; ${m.ms} ms`);
  return m;
}
const run = (o: SynthOptions) => { const s = synthScan(o); return { s, r: measure(s) }; };

/* ---------- accuracy ---------- */
const a = run({ res: "256x192", fps: 2.5 });
const first = check("256x192", a.s, a.r, 1);
assert.equal(first.quality, "good");
assert.ok(first.outlines.front.length > 150 && first.outlines.side.length > 150, "outlines for the apps, every centimetre");
const b = run({ res: "576x768", fps: 2 });
check("576x768", b.s, b.r, 0.6);
// The same body again: other noise, sway, breathing phase and steps, no phases (as Record3D gives), 5 frames a second.
const again = run({ res: "256x192", fps: 4, seed: 9, phases: false, motion: { stepError: [-2.5, 1, -1.5, 3, -2, 1.5, -1, 0], sway: 0.012 } });
const second = check("256x192 repeat, no phases", again.s, again.r, 1);
for (const k of TRUNK) assert.ok(Math.abs(second.widths[k].cm - first.widths[k].cm) <= 1 && Math.abs(second.depths[k].cm - first.depths[k].cm) <= 1, `repeat ${k}: ${JSON.stringify([first.widths[k], second.widths[k], first.depths[k], second.depths[k], first.landmarks, second.landmarks])}`);
// No gravity: the floor gives the vertical.
const flat = run({ res: "256x192", fps: 2, gravity: false, camera: { roll: 1.2, pitch: 3 } });
const level = check("256x192 without gravity", flat.s, flat.r, 1);
assert.ok(level.notes.some(n => /vertical was taken from the floor/.test(n)));
// Another body: smaller all over, a rounder middle, arms held lower.
const other = run({ res: "256x192", fps: 2.5, body: makeBody({ scale: 0.93, waist: 1.18, armAngle: 32 }), camera: { distance: 2.4 } });
check("256x192 another body", other.s, other.r, 1);

/* ---------- refused, each with its reason ---------- */
const refused = (o: SynthOptions, why: string) => {
  const r = measure(synthScan({ res: "256x192", fps: 1, ...o }));
  assert.ok(!r.ok, `refused: ${why}`); assert.equal((r as { why: string }).why, why);
};
refused({ absent: true }, REASONS.noPerson);
refused({ floor: false }, REASONS.noFloor);
refused({ moveAt: 16 }, REASONS.moved);
refused({ camera: { distance: 1.3, wall: 2.5 } }, REASONS.tooNear);
refused({ camera: { distance: 3.45, wall: 5 } }, REASONS.tooFar);
refused({ camera: { y: 0.5, pitch: 9 } }, REASONS.cutTop);
refused({ motion: { seconds: 6, still: 1, steps: 2 }, fps: 2 }, REASONS.fewFrames);

/* ---------- time: 150 frames measured in under a minute ---------- */
const big = synthScan({ res: "256x192", fps: 150 / 32 });
for (const f of big.frames) f.depth(); // cast them first: only the measuring is timed
const t0 = Date.now(), timed = measure(big);
const ms = Date.now() - t0;
assert.ok(timed.ok && big.frames.length >= 150, `150 frames measured (${big.frames.length})`);
assert.ok(ms < 60_000, `under a minute: ${ms} ms`);
console.log(`scan-engine: ${big.frames.length} frames at 256 x 192 measured in ${ms} ms`);
