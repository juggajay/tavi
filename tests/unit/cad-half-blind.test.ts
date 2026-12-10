// Half-blind (lapped) dovetails through the CAD engine's real worker: a drawer side into its 20 front. The lap (5 by
// default, a quarter of the front, never under 5) is left on the front's face; the tails are shorter by it, the sockets
// stop short of the front's outside face by it, and the side is shorter by it. Volumes worked out by hand to within
// 0.001 mm³, the side's finished length, the defaults, each mistake in a plain sentence, the cut list, no false clash,
// the STEP file read back, and the shop drawings' notes passing every drawing check. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { jointLine } from "../../src/cad/facts.js";
import { cadChecked } from "../../src/brain/modelTools.js";
import { modelProblem } from "../../src/store/model.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadModelInfo, CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { type SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";
import { HALF_BLIND } from "./cad-joints-fixtures.js";

const EXACT = 0.001; // mm³
const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < EXACT, `${what}: got ${got}, want ${want}`);
const build = async (m: ModelPayload) => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  return r.info;
};
const part = (info: CadModelInfo, id: string) => info.parts.find((p) => p.id === id)!;
const lost = (p: CadPartInfo) => p.stock_volume - p.volume;
const allChecksPass = (info: CadModelInfo, what: string) => {
  for (const c of info.checks) assert.ok(c.ok, `${what}: ${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  assert.deepEqual(info.warnings, [], `${what} warnings`);
};
const refused = async (m: ModelPayload, re: RegExp) => {
  const r = await cadModel(m);
  assert.equal(r.ok, false, `refused: ${re}`);
  if (!r.ok) assert.match(r.error, re);
};
const withJoint = (j: Record<string, unknown>, front: Partial<ModelPart> = {}): ModelPayload => ({ parts: [{ ...HALF_BLIND.parts[0], joints: [{ kind: "dovetail", mate: "front", ...j } as never] }, { ...HALF_BLIND.parts[1], ...front }] });
/** n tails, 1:slope, w wide at the end, each `long` into the pin board, through a tail board t thick. */
const tails = (n: number, w: number, slope: number, long: number, t: number) => n * ((w + (w - (2 * long) / slope)) / 2) * long * t;

// The side (15 thick, 120 high) placed running to the front's outside face; the front 20 thick. Lap 5: the tails 15
// long, 2 of them 45 wide at the end. The front loses exactly the tails (its 5 lap untouched); the side loses the lap's
// 5 of its end and what lies between its tails over the 15.
{
  const info = await build(HALF_BLIND);
  const T = tails(2, 45, 7, 15, 15);
  near(lost(part(info, "front")), T, "the front loses only the tails' sockets");
  near(lost(part(info, "side")), 5 * 15 * 120 + (15 * 15 * 120 - T), "the side: the lap and the pins' room");
  assert.deepEqual(part(info, "side").size, [395, 15, 120], "the side shorter by the lap");
  assert.deepEqual(part(info, "side").min, [5, 0, 0], "starting 5 in from the front's face");
  // the sockets stop 5 short of the front's outside face (x = 0)
  const pins = part(info, "front").feats!.find((f) => f.k === "dovetail")!;
  assert.ok(pins.k === "dovetail" && pins.role === "pins" && pins.lap === 5 && pins.depth === 15);
  assert.equal(pins.box.min[0], 5);
  assert.deepEqual(info.joints[0].sizes, { tails: 2, slope: "1:7", pin_narrow: 15, tail_wide: 45, tail_narrow: 40.714, depth: 15, lap: 5 });
  assert.equal(jointLine(info.joints[0]), "dovetail, Drawer side into Drawer front: half-blind, lap 5, 2 tails at 1:7, 45 wide at the end and 40.714 at the base, pins 15 at their narrow end, 15 deep");
  assert.deepEqual(part(info, "side").notes, ["half-blind dovetails, 5 short of Drawer front's face"]);
  assert.deepEqual(part(info, "front").notes, ["half-blind dovetail sockets 15 deep, lap 5"]);
  allChecksPass(info, "half-blind");
  const cut = makeCutList(HALF_BLIND, "Drawer corner", undefined, info);
  assert.deepEqual(cut.rows.map((r) => [r.name, r.length, r.note]), [
    ["DRAWER SIDE", 395, "half-blind dovetails, 5 short of Drawer front's face"],
    ["DRAWER FRONT", 300, "half-blind dovetail sockets 15 deep, lap 5"],
  ]);
  const checked = checkModel(HALF_BLIND, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
}

// The lap's default is a quarter of the front, never under 5: a 28 front gets 7 (tails 21); a given lap is kept.
{
  const thick = withJoint({ lap: true }, { stock: { type: "box", size: [28, 300, 120] } });
  const info = await build(thick);
  assert.equal(info.joints[0].sizes.lap, 7);
  assert.equal(info.joints[0].sizes.depth, 21);
  assert.deepEqual(part(info, "side").size, [393, 15, 120]);
  const given = await build(withJoint({ lap: 8 }));
  assert.deepEqual([given.joints[0].sizes.lap, given.joints[0].sizes.depth], [8, 12]);
  assert.deepEqual(part(given, "side").size, [392, 15, 120]);
  allChecksPass(given, "a given lap");
  // without a lap: through dovetails as before
  const through = await build(withJoint({}));
  assert.equal(through.joints[0].sizes.lap, undefined);
  assert.deepEqual(part(through, "side").size, [400, 15, 120]);
}

// Mistakes, each one plain sentence.
const said = (m: ModelPayload) => modelProblem(m) ?? "";
assert.match(said(withJoint({ lap: "yes" })), /^Part 1 \(Drawer side\), joint 1 \(lap\): lap must be true \(the usual size\) or the thickness left on the pin board's face, in mm\.$/);
assert.match(said(withJoint({ lap: -2 })), /^Part 1 \(Drawer side\), joint 1 \(lap\): must be above zero\.$/);
await refused(withJoint({ lap: 15 }), /^A 15 lap leaves the tails less than 6 mm into Drawer front \(20 thick\); give a smaller lap, or leave it out for through dovetails\.$/);

// The STEP file: a solid for each part, each volume the engine's.
{
  const { R } = await loadReplicad();
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = console.warn = console.error = console.info = () => {};
  const r = await cadStep(HALF_BLIND);
  Object.assign(console, quiet);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const shape = await R.importSTEP(new Blob([new Uint8Array(r.bytes)]));
  const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
  const got = solids.map((s) => R.measureVolume(s as never)).sort((a, b) => a - b);
  const want = (await build(HALF_BLIND)).parts.map((p) => p.volume).sort((a, b) => a - b);
  assert.equal(got.length, want.length);
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `solid ${i}: ${v} against ${want[i]}`));
  shape.delete();
}

// The shop drawings: the side's tails and the front's pins noted (half-blind, the lap), the side at its finished
// length with its tails' 15; every drawing check passing.
{
  const input: SetInput = { model: HALF_BLIND, title: "HALF BLIND", number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" };
  const set = await shopSet(input);
  assert.ok(set.cad);
  assert.deepEqual(set.cad!.plain, []);
  const outlines = await exactOutlines(HALF_BLIND, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), []);
  const texts = set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
  for (const s of ["DOVETAILS, 2 TAILS, SLOPE 1:7, 15 LONG (HALF-BLIND)", "PINS FOR 2 HALF-BLIND DOVETAILS, SLOPE 1:7, SOCKETS 15 DEEP, LAP 5"]) assert.ok(texts.includes(s), `${s}: ${texts.join(" | ")}`);
  // the schedule says what is at each end
  assert.ok(texts.some((s) => /DOVETAILS ONE END/.test(s)) && texts.some((s) => /DOVETAIL PINS ONE END/.test(s)), "the schedule names the dovetails and pins");
  const mk = set.marks.find((m) => m.label === "DRAWER SIDE")!.mark;
  const sh = set.sheets.find((s) => s.meta.views.some((v) => v.kind === "part" && v.mark === mk))!;
  const ids = new Set(sh.meta.views.filter((v) => v.kind === "part" && v.mark === mk).map((v) => v.id));
  const sideTexts = sh.prims.filter((p): p is Text => p.t === "text" && !!p.view && ids.has(p.view)).map((p) => p.s);
  for (const n of ["395", "15", "380"]) assert.ok(sideTexts.includes(n), `the side's ${n}: ${sideTexts.join(" | ")}`);
}

await stopCadEngine();
console.log("cad half-blind tests passed");
