// Mitres through the CAD engine's real worker: a picture frame's (four parts, equal widths, 45°), one with a wider top
// rail (cut corner to corner: 36.9° and 53.1° off square), a box corner (through the thickness), and splined and
// dowelled mitres. Each part's loss against volumes worked out by hand to within 0.001 mm³; each listed at its long
// point; the spline and dowels are parts of their own, counted in the cut list; no false clash in the model checks;
// every mistake in a plain sentence; the shop drawings carry the mitre's note, its long and short points, and pass every
// drawing check; each part's DXF has its slanted ends. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadDrawnBuild, cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { cadDrawn } from "../../src/shared/model3d/cadMesh.js";
import { decodeCad } from "../../src/shared/model3d/cadWire.js";
import { jointLine } from "../../src/cad/facts.js";
import { cadChecked } from "../../src/brain/modelTools.js";
import { modelProblem } from "../../src/store/model.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { lappedPairs } from "../../src/shared/model3d/cadFields.js";
import type { CadModelInfo, CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { type DrawingSet, type SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOX_CORNER, BOX_CORNER_SPLINED, FRAME, FRAME_DOWELLED, FRAME_SPLINED, FRAME_WIDE_TOP } from "./cad-joints-fixtures.js";

const EXACT = 0.001; // mm³
const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < EXACT, `${what}: got ${got}, want ${want} (off by ${Math.abs(got - want)})`);
const build = async (m: ModelPayload) => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(`${JSON.stringify(m).slice(0, 60)}: ${r.error}`);
  return r.info;
};
const part = (info: CadModelInfo, id: string) => info.parts.find((p) => p.id === id)!;
const lost = (p: CadPartInfo) => p.stock_volume - p.volume;
const allChecksPass = (info: CadModelInfo, what: string) => {
  assert.ok(info.checks.length > 0, `${what} has checks`);
  for (const c of info.checks) assert.ok(c.ok, `${what}: ${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  assert.deepEqual(info.warnings, [], `${what} warnings`);
};
const refused = async (m: ModelPayload, re: RegExp) => {
  const r = await cadModel(m);
  assert.equal(r.ok, false, `refused: ${re}`);
  if (!r.ok) assert.match(r.error, re);
};
const input = (model: ModelPayload, title: string): SetInput => ({ model, title, number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" });
const texts = (set: DrawingSet) => set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const viewTexts = (set: DrawingSet, mark: number) => {
  const sh = set.sheets.find((s) => s.meta.views.some((v) => v.kind === "part" && v.mark === mark))!;
  const ids = new Set(sh.meta.views.filter((v) => v.kind === "part" && v.mark === mark).map((v) => v.id));
  return sh.prims.filter((p): p is Text => p.t === "text" && !!p.view && ids.has(p.view)).map((p) => p.s);
};
/** A GLB's parts: each node's size in mm in the model's x, y, z (glTF's x, -z, y), and its triangles. */
function glbParts(glb: Uint8Array) {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  type A = { count: number; min?: number[]; max?: number[] };
  const g = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true)))) as { nodes: { mesh: number; extras: { part_id: string } }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: A[] };
  const out = new Map<string, { size: number[]; triangles: number }>();
  for (const n of g.nodes) {
    const acc = g.meshes[n.mesh].primitives.map((p) => g.accessors[p.attributes.POSITION]);
    const s = [0, 1, 2].map((k) => Math.round((Math.max(...acc.map((a) => a.max![k])) - Math.min(...acc.map((a) => a.min![k]))) * 1e6) / 1000);
    out.set(n.extras.part_id, { size: [s[0], s[2], s[1]], triangles: acc.reduce((t, a) => t + a.count / 3, 0) });
  }
  return out;
}
/** The full set from the engine's views, every drawing check passing (its DXF and each part's read back too). */
const fullSet = async (model: ModelPayload, name: string) => {
  const set = await shopSet(input(model, name));
  assert.ok(set.cad, `${name}: drawn from the exact shapes`);
  assert.deepEqual(set.cad!.plain, [], `${name}: every view from the engine`);
  const outlines = await exactOutlines(model, set);
  assert.ok(outlines, `${name}: each part's exact outline`);
  const dxfs = set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) }));
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: dxfs }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), [], `${name}: every drawing check passes`);
  return { set, dxfs };
};

// The quick checks (no engine) know a mitre's parts cross on purpose.
assert.equal(modelProblem(FRAME), null);
assert.ok(lappedPairs(FRAME).size > 0, "mitred pairs are crossing on purpose");
assert.deepEqual(checkModel(FRAME).clashes, [], "no clash before the engine");

// A frame, 45 wide all round: each corner square 45 x 45 x 20 is split on its diagonal, so each part loses half of each
// square it is in (20250 each), and keeps its long point (its placed length).
{
  const info = await build(FRAME);
  for (const id of ["left", "right", "bottom", "top"]) near(lost(part(info, id)), 2 * (45 * 45 * 20) / 2, `${id} loses half of each corner`);
  assert.deepEqual(part(info, "bottom").size, [400, 45, 20], "a rail at its long point");
  assert.deepEqual(part(info, "left").size, [45, 300, 20], "a stile at its long point");
  assert.deepEqual(part(info, "top").notes, ["mitre 45°, long point", "mitre 45°, long point"]);
  assert.equal(info.parts.length, 4, "nothing added");
  assert.deepEqual(info.joints[0], { part: "Rail", mate: "Stile", kind: "mitre", sizes: { how: "frame", angle: 45, mate_angle: 45, mitre: 63.6 } });
  assert.equal(jointLine(info.joints[0]), "mitre, Rail and Stile: a frame corner, cut across the width, Rail at 45° and Stile at 45°, the mitre 63.6 long; each listed at its long point");
  allChecksPass(info, "frame");
  // no false clash once the engine has made them
  const checked = checkModel(FRAME, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
  // the cut list: long points, the mitre said
  const cut = makeCutList(FRAME, "Frame", undefined, info);
  assert.deepEqual(cut.rows.map((r) => [r.name, r.quantity, r.thickness, r.width, r.length, r.note]), [
    ["RAIL", 2, 20, 45, 400, "2 x mitre 45°, long point"],
    ["STILE", 2, 20, 45, 300, "2 x mitre 45°, long point"],
  ]);
}

// A wider top rail (60): its corners are cut on the line from the inside corner to the outside corner, so the rail is cut
// 36.9° off square and the stile 53.1°; each still loses half the 45 x 60 square.
{
  const info = await build(FRAME_WIDE_TOP);
  near(lost(part(info, "top")), 2 * (45 * 60 * 20) / 2, "the top rail");
  near(lost(part(info, "left")), (45 * 45 * 20) / 2 + (45 * 60 * 20) / 2, "a stile, one corner each kind");
  const top = info.joints.find((j) => j.part === "Top rail")!;
  assert.equal(top.sizes.angle, 36.9);
  assert.equal(top.sizes.mate_angle, 53.1);
  assert.equal(top.sizes.mitre, 75, "corner to corner: the 45 x 60 square's diagonal");
  assert.deepEqual(part(info, "left").notes, ["mitre 45°, long point", "mitre 53.1° off square, long point"]);
  allChecksPass(info, "unequal widths");
}

// A box corner, mitred through the 18 thickness: each loses half of 18 x 18 x 300.
{
  const info = await build(BOX_CORNER);
  near(lost(part(info, "top")), (18 * 18 * 300) / 2, "the top");
  near(lost(part(info, "side")), (18 * 18 * 300) / 2, "the side");
  assert.equal(info.joints[0].sizes.how, "box");
  allChecksPass(info, "box corner");
}

// A loose spline in each frame corner: a quarter of the parts thick (5), 10 into each, along the mitre stopped clear of
// both corners (63.6 - 2 x 12, down to 39): 5 x 20 x 39. Each part loses half its corners and half each spline; the
// splines are parts of their own, in the cut list and counted.
{
  const info = await build(FRAME_SPLINED);
  const splines = info.parts.filter((p) => p.made === "spline");
  assert.equal(splines.length, 4);
  for (const s of splines) near(s.volume, 5 * 20 * 39, "a spline");
  assert.deepEqual([...splines[0].size].sort((a, b) => a - b), [5, 20, 39]);
  for (const id of ["left", "bottom"]) near(lost(part(info, id)), 2 * ((45 * 45 * 20) / 2 + (5 * 20 * 39) / 2), `${id}: corners and half of each spline`);
  assert.match(jointLine(info.joints[0]), /; a loose spline 5 x 20 x 39 across it$/);
  allChecksPass(info, "splined frame");
  const cut = makeCutList(FRAME_SPLINED, "Frame", undefined, info);
  const row = cut.rows.find((r) => r.made === "spline")!;
  assert.deepEqual([row.name, row.quantity, row.thickness, row.width, row.length, row.grain], ["SPLINE 5 X 20 X 39", 4, 5, 20, 39, "grain across the width"]);
  assert.equal(row.note, "loose spline, cut to fit, grain across the joint; in the joints of Rail and Stile");
  assert.equal(cut.pieces, 8, "four parts and four splines");
}

// The box corner's spline: along the joint, stopped 10 from each end (280), 8 into each board (what fits, 2 clear of
// their faces).
{
  const info = await build(BOX_CORNER_SPLINED);
  const s = info.parts.find((p) => p.made === "spline")!;
  near(s.volume, 5 * 16 * 280, "the spline");
  near(lost(part(info, "top")), (18 * 18 * 300) / 2 + (5 * 16 * 280) / 2, "the top");
  allChecksPass(info, "splined box corner");
}

// Two dowels in each frame corner: 8 across (the parts are 20), each as long as fits clear of the outside corner (38),
// square to the mitre, half in each part.
{
  const info = await build(FRAME_DOWELLED);
  const dowels = info.parts.filter((p) => p.made === "dowel");
  assert.equal(dowels.length, 8);
  const one = Math.PI * 4 * 4 * 38;
  for (const d of dowels) near(d.volume, one, "a dowel");
  near(lost(part(info, "top")), 2 * ((45 * 45 * 20) / 2 + one), "the top rail: corners and half of four dowels");
  assert.match(jointLine(info.joints[0]), /; 2 dowels 8 x 38 across it, square to the mitre$/);
  allChecksPass(info, "dowelled frame");
  const cut = makeCutList(FRAME_DOWELLED, "Frame", undefined, info);
  assert.deepEqual(cut.rows.filter((r) => r.made).map((r) => [r.name, r.quantity]), [["DOWEL 8 X 38", 8]]);
}

// A real overlap at a mitred corner is still caught, by the quick checks and by the engine (the block's 30 x 30 x 15 in
// the corner square, split by the mitre).
{
  const blocked: ModelPayload = { parts: [...FRAME.parts, { id: "blk", name: "Block", material: "oak", stock: { type: "box", size: [30, 30, 30] }, at: [10, 10, 5] }] };
  assert.deepEqual(checkModel(blocked).errors, ["The stile and the block overlap: about 15 mm into each other (30 x 30 x 15 mm).", "The rail and the block overlap: about 15 mm into each other (30 x 30 x 15 mm)."]);
  await refused(blocked, /^Stile and Block pass into each other by about 6750 mm³ once the joints are made; Rail and Block pass into each other by about 6750 mm³ once the joints are made\. /);
}

// Mistakes, each one plain sentence.
const said = (m: ModelPayload) => modelProblem(m) ?? "";
const withJoint = (j: Record<string, unknown>): ModelPayload => ({ parts: [BOX_CORNER.parts[0], { ...BOX_CORNER.parts[1], joints: [j as never] }] });
assert.match(said(withJoint({ kind: "mitre", mate: "side", dowels: 2, spline: true })), /^Part 2 \(Top\), joint 1 \(spline\): a mitre takes dowels or a spline, not both; choose one\.$/);
assert.match(said(withJoint({ kind: "mitre", mate: "side", d: 8 })), /^Part 2 \(Top\), joint 1 \(d\): d is the dowels' size: give dowels \(how many\) too, or leave d out\.$/);
assert.match(said(withJoint({ kind: "mitre", mate: "side", thick: 4 })), /^Part 2 \(Top\), joint 1 \(thick\): thick is the spline's size: give spline true too, or leave thick out\.$/);
assert.match(said(withJoint({ kind: "mitre", mate: "side", spline: "yes" })), /^Part 2 \(Top\), joint 1 \(spline\): spline must be true \(a loose spline across the mitre\); give its sizes as thick and depth\.$/);
assert.match(said(withJoint({ kind: "mitre", mate: "side", dowels: 1.5 })), /^Part 2 \(Top\), joint 1 \(dowels\): must be a whole number/);
// a T, not a corner: the rail runs on past the stile
await refused({ parts: [FRAME.parts[0], { ...FRAME.parts[2], at: [-100, 0, 0], joints: [{ kind: "mitre", mate: "left" }] }] }, /^For a mitre Rail and Stile must meet at a corner, each running out to it and stopping there \(their ends cross in a square\); place them so, or use another joint\.$/);
// apart
await refused({ parts: [FRAME.parts[0], { ...FRAME.parts[2], at: [0, 100, 0], stock: { type: "box", size: [400, 45, 20] }, joints: [{ kind: "mitre", mate: "left" }] }] }, /^For a mitre Rail and Stile must meet at a corner/);
await refused({ parts: [FRAME.parts[0], { ...FRAME.parts[2], at: [0, 500, 0], joints: [{ kind: "mitre", mate: "left" }] }] }, /^Rail and Stile don't overlap; for a mitre place both running to the outside so they cross at the joint\.$/);
// not the same thickness where they meet
await refused({ parts: [FRAME.parts[0], { ...FRAME.parts[2], stock: { type: "box", size: [400, 45, 25] }, joints: [{ kind: "mitre", mate: "left" }] }] }, /^Mitred parts must be the same thickness and flush where they meet; Rail is 25 and Stile 20 there, or one is set back\.$/);
await refused(withJoint({ kind: "mitre", mate: "side", spline: true, thick: 5, depth: 12 }), /^A spline 12 deep would break out of the boards' faces at this mitre; make it 8 deep or less \(depth\)\.$/);
await refused({ parts: FRAME.parts.map((p) => (p.joints ? { ...p, joints: p.joints.map((j) => ({ ...j, spline: true as const, thick: 16 })) } : p)) }, /^A 16 spline is too thick for 20 parts: it needs 3 mm either side; give a thinner one \(thick\)\.$/);
await refused({ parts: FRAME.parts.map((p) => (p.joints ? { ...p, joints: p.joints.map((j) => ({ ...j, dowels: 2, length: 60 })) } : p)) }, /^2 dowels 60 long don't fit along this 63\.6 mitre; use fewer or shorter ones \(length 38 at most\)\.$/);
await refused(withJoint({ kind: "mitre", mate: "side", dowels: 2 }), /^Dowels across this mitre would go only 7 into each board; use a spline instead\.$/);

// The 3D view: the splines and dowels are drawn with the rail whose joint added them, turned square to the mitre and in
// place: at the bottom left corner the rail keeps the half below the mitre (y up to x), and what crosses the line is the
// spline's 10 or the dowels' 19 square to it (10√2 and 19√2 in y - x).
for (const [m, mat, reach] of [[FRAME_SPLINED, 0, 10], [FRAME_DOWELLED, 2, 19]] as const) {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  const { info, arrays } = decodeCad(r.bytes);
  const d = cadDrawn(m, info, arrays);
  if (typeof d === "string") assert.fail(d);
  const bottom = d.find((x) => x.id === "bottom")!;
  let most = -Infinity;
  for (const g of bottom.groups.filter((g) => g.mat >= mat))
    for (let i = g.start; i < g.start + g.count; i++) {
      const [x, y, z] = [0, 1, 2].map((k) => bottom.positions[i * 3 + k]);
      assert.ok(x > -0.01 && x < 400.01 && y > -0.01 && y < 45.01 && z > -0.01 && z < 20.01, `a corner at ${x}, ${y}, ${z} is outside the rail's corners`);
      if (x < 45) most = Math.max(most, y - x);
    }
  assert.ok(Math.abs(most - reach * Math.SQRT2) < 0.01, `across the mitre by ${most}, want ${reach * Math.SQRT2}`);
}

// The GLB: a node for each given part with every triangle the viewer draws, the splines with the rail that made them
// (each rail still 400 x 45 x 20 to its long points, the splines inside that).
{
  const shapes = await cadDrawnBuild(FRAME_SPLINED, buildModel(FRAME_SPLINED, { mesh: true, spread: true }));
  assert.ok(shapes.drawn, shapes.said ?? "");
  const parts = glbParts(modelFiles(FRAME_SPLINED, "Frame", shapes.built).glb);
  assert.deepEqual([...parts.keys()].sort(), ["bottom", "left", "right", "top"]);
  assert.deepEqual(parts.get("bottom")!.size, [400, 45, 20]);
  assert.deepEqual(parts.get("left")!.size, [45, 300, 20]);
  assert.equal([...parts.values()].reduce((t, x) => t + x.triangles, 0), shapes.drawn!.reduce((t, d) => t + d.triangles, 0));
}

// The STEP file: a solid for every part, the splines and dowels too, each volume the engine's.
{
  const { R } = await loadReplicad();
  for (const [m, n] of [[FRAME_SPLINED, 8], [FRAME_DOWELLED, 12], [BOX_CORNER, 2]] as const) {
    const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    console.log = console.warn = console.error = console.info = () => {};
    const r = await cadStep(m);
    Object.assign(console, quiet);
    assert.ok(r.ok, r.ok ? "" : r.error);
    const shape = await R.importSTEP(new Blob([new Uint8Array(r.bytes)]));
    const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
    const got = solids.map((x) => R.measureVolume(x as never)).sort((a, b) => a - b);
    const want = (await build(m)).parts.map((p) => p.volume).sort((a, b) => a - b);
    assert.equal(got.length, n);
    got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `solid ${i}: ${v} against ${want[i]}`));
    shape.delete();
  }
}

// The shop drawings: the mitre's note, its long point (the overall) and short point (a segment of the chain along it),
// the angle to 0.1° when it isn't 45, the spline's and dowels' sizes, and every drawing check passing.
{
  const { set, dxfs } = await fullSet(FRAME, "FRAME");
  const rail = set.marks.find((m) => m.label === "RAIL")!;
  const t = viewTexts(set, rail.mark);
  assert.ok(t.includes("2 MITRES 45°, LONG POINT"), t.join(" | "));
  for (const n of ["400", "310", "45"]) assert.ok(t.includes(n), `rail ${n}: ${t.join(" | ")}`);
  assert.ok(texts(set).some((s) => /^MITRE BOTH ENDS/.test(s)), "the schedule says where the mitres are");
  // its DXF outline has slanted ends: lines at 45° on the paper
  const ents = dxfs.find((d) => d.mark === rail.mark)!.dxf.entities.filter((e) => e.type === "LINE");
  const slanted = ents.filter((e) => {
    const [a, b] = e.pts;
    const dx = Math.abs(b[0] - a[0]),
      dy = Math.abs(b[1] - a[1]);
    return dx > 1 && Math.abs(dx - dy) < 0.01;
  });
  assert.ok(slanted.length >= 2, `the rail's DXF has its two 45° ends (${slanted.length})`);
}
{
  const { set } = await fullSet(FRAME_WIDE_TOP, "WIDE TOP");
  const stile = set.marks.find((m) => m.label === "STILE")!;
  const t = viewTexts(set, stile.mark);
  assert.ok(t.includes("MITRE 53.1° OFF SQUARE, LONG POINT") && t.includes("MITRE 45°, LONG POINT"), t.join(" | "));
  for (const n of ["300", "195", "60"]) assert.ok(t.includes(n), `stile ${n}: ${t.join(" | ")}`);
}
{
  const { set } = await fullSet(FRAME_SPLINED, "SPLINED");
  const all = texts(set);
  assert.ok(all.includes("SPLINE SLOT 5 WIDE, 10 DEEP, 39 LONG, SQUARE TO EACH MITRE"), "the slot under each part's title");
  const row = set.sheets.find((s) => s.meta.schedule)!.meta.schedule!.find((r) => r.made)!;
  assert.deepEqual([row.qty, row.T, row.W, row.L], [4, 5, 20, 39]);
  assert.match(row.note!, /^LOOSE SPLINE, CUT TO FIT, GRAIN ACROSS THE JOINT, IN THE JOINTS OF 1 & 2, NOT DRAWN SEPARATELY$/);
}
{
  const { set } = await fullSet(BOX_CORNER_SPLINED, "BOX CORNER");
  assert.ok(texts(set).includes("SPLINE SLOT 5 WIDE, 8 DEEP, 280 LONG, STOPPED 10 FROM EACH END, SQUARE TO THE MITRE"));
  const top = set.marks.find((m) => m.label === "TOP")!;
  const t = viewTexts(set, top.mark);
  for (const n of ["600", "582", "18"]) assert.ok(t.includes(n), `top ${n}: ${t.join(" | ")}`);
}
{
  const { set } = await fullSet(FRAME_DOWELLED, "DOWELLED");
  assert.ok(texts(set).includes("2 DOWEL HOLES Ø8, 19 DEEP, SQUARE TO EACH MITRE"));
}

await stopCadEngine();
console.log("cad mitre tests passed");
