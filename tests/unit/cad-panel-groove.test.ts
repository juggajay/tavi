// Panels in grooves through the CAD engine's real worker: a five-part door (two stiles, haunched rails, a 9 panel) and a
// drawer's 6 ply bottom in grooves in its front, back and sides. Each panel is placed touching the frame's inside
// edges, as it looks finished; each part round it gets a groove its whole length (as wide as the panel, 10 deep or half
// the part when that is less), and the panel grows into them less a 1 clearance; or, stopped, short of the part's end or
// ends (a back that starts above the sides' foot). Volumes worked out by hand to within
// 0.001 mm³, the panel's size in the cut list, the defaults, each mistake in a plain sentence, no clash, the STEP file
// read back, and the shop drawings (the grooves noted, the panel's size, a balloon for every part in the pulled-apart
// view) passing every drawing check. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadDrawnBuild, cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { jointLine } from "../../src/cad/facts.js";
import { cadChecked } from "../../src/brain/modelTools.js";
import { modelProblem } from "../../src/store/model.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadModelInfo, CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { type DrawingSet, type SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { DRAWER, PANEL_DOOR } from "./cad-joints-fixtures.js";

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
/** The door with the panel's joints changed. */
const panelJoints = (j: Record<string, unknown>, change: Record<string, unknown> = {}): ModelPayload => ({ parts: PANEL_DOOR.parts.map((p) => (p.id === "panel" ? { ...p, ...change, joints: p.joints!.map((x) => ({ ...x, ...j })) } : p)) });
const input = (model: ModelPayload, title: string): SetInput => ({ model, title, number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" });
const fullSet = async (model: ModelPayload, name: string) => {
  const set = await shopSet(input(model, name));
  assert.ok(set.cad, `${name}: drawn from the exact shapes`);
  assert.deepEqual(set.cad!.plain, [], `${name}: every view from the engine`);
  const outlines = await exactOutlines(model, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), [], `${name}: every drawing check passes`);
  return set;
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
const texts = (set: DrawingSet) => set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const said = (m: ModelPayload) => modelProblem(m) ?? "";

// The door: stiles 50 x 22 x 700, a 70 top rail and a 90 bottom rail haunched into them, a 9 panel 300 x 540 between.
// Each stile: a groove 9 x 10 its whole 700, then the two mortises (9 thick, the groove's width, 33 deep) less the 10 the
// groove took of them; the haunch slots lie in the groove. Each rail: a groove 9 x 10 its 300, and its two haunched
// tenons. The panel grows 9 into each groove: 318 x 558.
{
  const info = await build(PANEL_DOOR);
  near(lost(part(info, "ls")), 9 * 10 * 700 + 9 * 40 * 23 + 9 * 53 * 23, "a stile");
  near(lost(part(info, "rs")), 9 * 10 * 700 + 9 * 40 * 23 + 9 * 53 * 23, "the other stile");
  near(-lost(part(info, "top")), 2 * (9 * 40 * 33 + 9 * 20 * 10) - 9 * 10 * 300, "the top rail: two haunched tenons less its groove");
  near(-lost(part(info, "bot")), 2 * (9 * 53 * 33 + 9 * 27 * 10) - 9 * 10 * 300, "the bottom rail");
  near(-lost(part(info, "panel")), (318 * 558 - 300 * 540) * 9, "the panel grows 9 all round");
  assert.deepEqual(part(info, "panel").size, [318, 9, 558]);
  assert.deepEqual(part(info, "panel").min, [-9, 0, -9]);
  assert.deepEqual(part(info, "panel").added.map((a) => a.what), ["9 into a groove", "9 into a groove", "9 into a groove", "9 into a groove"]);
  // the defaults: as wide as the panel, 10 deep, 1 clear; the tenons as thick as the groove is wide
  const groove = info.joints.find((j) => j.kind === "groove")!;
  assert.deepEqual(groove.sizes, { width: 9, depth: 10, clearance: 1, into: 9, length: 700 });
  assert.equal(jointLine(groove), "groove, Panel into Stile: a groove 9 wide and 10 deep the whole 700 of Stile; Panel goes 9 into it, 1 clear");
  assert.ok(info.joints.filter((j) => j.kind === "tenon").every((j) => j.sizes.thick === 9));
  assert.deepEqual(part(info, "ls").notes, ["groove 9 x 10 its whole length, for Panel"]);
  allChecksPass(info, "panel door");
  // the cut list: the panel at its size in the grooves
  const cut = makeCutList(PANEL_DOOR, "Door", undefined, info);
  const panel = cut.rows.find((r) => r.name === "PANEL")!;
  assert.deepEqual([panel.thickness, panel.width, panel.length, panel.note], [9, 318, 558, "incl. 4 x 9 into a groove"]);
  assert.equal(cut.pieces, 5);
  // no clash, before the engine (the panel only touches the frame) and after
  assert.deepEqual(checkModel(PANEL_DOOR).clashes, []);
  const checked = checkModel(PANEL_DOOR, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
}

// Given sizes: a 10 wide, 12 deep groove with 2 clear; the panel goes 10 into each.
{
  const info = await build(panelJoints({ width: 10, depth: 12, clearance: 2 }));
  assert.deepEqual(part(info, "panel").size, [320, 9, 560]);
  const g = info.joints.find((j) => j.kind === "groove")!;
  assert.deepEqual([g.sizes.width, g.sizes.depth, g.sizes.clearance, g.sizes.into], [10, 12, 2, 10]);
  // the tenons follow: 10 thick (the groove's width), inner shoulders 12 (its depth), so 39 and 52 wide with haunches
  // of 19 and 26, 12 long; the mortises go 21 past the groove, the haunch slots lie in it
  near(lost(part(info, "ls")), 10 * 12 * 700 + 10 * 39 * 21 + 10 * 52 * 21, "a stile with the wider, deeper groove");
  allChecksPass(info, "given sizes");
}

// Stopped grooves (engine rev 6): two sides 18 x 300 x 800 standing 364 apart, a 6 back between them from 100 up, in
// grooves stopped 100 short of the sides' bottom end, so none shows below the back or out of the sides' foot. Each
// groove: 6 wide, 9 deep (half the side), 700 long; the back grows 8 into each: 380 wide.
const SIDES: ModelPayload["parts"] = [
  { id: "ls", name: "Side", material: "oak", stock: { type: "box", size: [18, 300, 800] } },
  { id: "rs", name: "Side", material: "oak", stock: { type: "box", size: [18, 300, 800] }, at: [382, 0, 0] },
];
const backIn = (z0: number, z1: number, stopped: unknown, more: ModelPayload["parts"] = [], joints: Record<string, unknown>[] = []): ModelPayload => ({
  parts: [
    ...SIDES,
    ...more,
    { id: "back", name: "Back", material: "ply", stock: { type: "box", size: [364, 6, z1 - z0] }, at: [18, 284, z0], grain: "z", joints: [{ kind: "groove", mate: "ls", stopped }, { kind: "groove", mate: "rs", stopped }, ...joints] as never },
  ],
});
{
  const m = backIn(100, 800, [100, 0]);
  const info = await build(m);
  near(lost(part(info, "ls")), 6 * 9 * 700, "a side: the groove from 100 up");
  near(lost(part(info, "rs")), 6 * 9 * 700, "the other side");
  near(-lost(part(info, "back")), (380 - 364) * 700 * 6, "the back grows 8 into each");
  assert.deepEqual(part(info, "back").size, [380, 6, 700]);
  const g = info.joints.find((j) => j.kind === "groove")!;
  assert.deepEqual(g.sizes, { width: 6, depth: 9, clearance: 1, into: 8, length: 700, stopped: [100, 0], low_end: "bottom", high_end: "top" });
  assert.equal(jointLine(g), "groove, Back into Side: a groove 6 wide and 9 deep, 700 long, stopped 100 short of Side's bottom end; Back goes 8 into it, 1 clear");
  assert.deepEqual(part(info, "ls").notes, ["groove 6 x 9, 700 long, stopped 100 short of its bottom end, for Back"]);
  assert.ok(info.checks.some((c) => c.check === "the groove took out its length"));
  allChecksPass(info, "stopped at the bottom");
  // in the side's own frame, the stop at one end of its length and none at the other
  const f = part(info, "ls").feats!.find((x) => x.k === "groove") as { stopped?: number[] };
  assert.deepEqual([...f.stopped!].sort((a, b) => a - b), [0, 100]);
  // the cut list and the drawings say so; every drawing check passes (A29: the stop's 100 on the side's sheet)
  const cut = makeCutList(m, "Cupboard", undefined, info);
  assert.ok(cut.rows.find((r) => r.name === "SIDE")!.note.includes("groove 6 x 9, 700 long, stopped 100 short of its bottom end, for Back"), JSON.stringify(cut.rows));
  const checked = checkModel(m, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
  const t = texts(await fullSet(m, "CUPBOARD"));
  assert.ok(t.includes("GROOVE 6 WIDE, 9 DEEP, STOPPED 100 SHORT OF ONE END"), t.join(" | "));
  assert.ok(!t.some((s) => s.includes("FULL LENGTH")), "no groove drawn its full length");
}
// stopped the same at both ends (one size), and differently at each
{
  const both = await build(backIn(100, 700, 100));
  near(lost(part(both, "ls")), 6 * 9 * 600, "a side, stopped 100 short of each end");
  const g = both.joints.find((j) => j.kind === "groove")!;
  assert.deepEqual([g.sizes.length, g.sizes.stopped], [600, [100, 100]]);
  assert.equal(jointLine(g), "groove, Back into Side: a groove 6 wide and 9 deep, 600 long, stopped 100 short of each end of Side; Back goes 8 into it, 1 clear");
  assert.deepEqual(part(both, "ls").notes, ["groove 6 x 9, 600 long, stopped 100 short of each end, for Back"]);
  const t = texts(await fullSet(backIn(100, 700, 100), "CUPBOARD"));
  assert.ok(t.includes("GROOVE 6 WIDE, 9 DEEP, STOPPED 100 SHORT OF EACH END"), t.join(" | "));
  const uneven = await build(backIn(100, 750, [100, 50]));
  near(lost(part(uneven, "ls")), 6 * 9 * 650, "a side, stopped 100 and 50 short");
  assert.equal(jointLine(uneven.joints.find((j) => j.kind === "groove")!), "groove, Back into Side: a groove 6 wide and 9 deep, 650 long, stopped 100 short of Side's bottom end and stopped 50 short of Side's top end; Back goes 8 into it, 1 clear");
  // stopped 0: as before, its whole length
  const none = await build(backIn(0, 800, 0));
  assert.deepEqual([none.joints.find((j) => j.kind === "groove")!.sizes.stopped, part(none, "ls").notes], [undefined, ["groove 6 x 9 its whole length, for Back"]]);
}
// Stopped-groove mistakes, each one plain sentence: a stop past where the back starts, a back that would grow past the
// stop into a groove in a bottom under it, and a stop that isn't a size or two.
await refused(backIn(100, 800, [150, 0]), /^The groove in Side stopped 150 short of its bottom end would stop before Back does \(Back comes to 100 from that end\); stop it 100 short at most, or leave stopped out\.$/);
await refused(backIn(100, 700, [100, 120]), /^The groove in Side stopped 120 short of its top end would stop before Back does \(Back comes to 100 from that end\); stop it 100 short at most, or leave stopped out\.$/);
await refused(
  backIn(100, 800, [100, 0], [{ id: "bottom", name: "Bottom", material: "oak", stock: { type: "box", size: [364, 300, 18] }, at: [18, 0, 82] }], [{ kind: "groove", mate: "bottom" }]),
  /^The groove in Side stopped 100 short of its bottom end would stop before Back does once Back goes into its other grooves \(it comes to 92 from that end\); stop it 92 short at most, or leave stopped out\.$/,
);
assert.match(said(backIn(100, 800, -5)), /^Part 3 \(Back\), joint 1 \(stopped\): must be zero or more\.$/);
assert.match(said(backIn(100, 800, [100, 0, 0])), /^Part 3 \(Back\), joint 1 \(stopped\): stopped must be how far short/);

// The drawer: a 20 front and 12 sides, half-blind dovetailed; a 12 back, through dovetailed; a 6 ply bottom placed
// 376 x 418 between them. Its grooves are 6 wide; 10 deep in the front, 6 (half) in the 12 sides and back; it goes 9
// into the front and 5 into the rest: 386 x 432. Where a groove runs through a dovetail corner, it runs through a tail.
{
  const info = await build(DRAWER);
  const halfBlind = 3 * ((37 + (37 - 30 / 7)) / 2) * 15 * 12,
    through = 3 * ((37 + (37 - 24 / 7)) / 2) * 12 * 12;
  near(lost(part(info, "front")), 400 * 6 * 10 + 2 * (halfBlind - 12 * 10 * 6), "the front: its groove and the sockets, less the groove's share");
  near(lost(part(info, "back")), 400 * 6 * 6 + 2 * (through - 12 * 6 * 6), "the back");
  near(lost(part(info, "ls")), 450 * 6 * 6 + (12 * 5 * 150 - 6 * 6 * 5) + (12 * 15 * 150 - halfBlind) + (12 * 12 * 150 - through), "a side");
  near(-lost(part(info, "bottom")), (386 * 432 - 376 * 418) * 6, "the bottom grows into its grooves");
  assert.deepEqual(part(info, "bottom").size, [386, 432, 6]);
  assert.deepEqual(part(info, "ls").size, [12, 445, 150]);
  assert.deepEqual(info.joints.filter((j) => j.kind === "groove").map((j) => [j.sizes.depth, j.sizes.into]), [[10, 9], [6, 5], [6, 5], [6, 5]]);
  allChecksPass(info, "drawer");
  const cut = makeCutList(DRAWER, "Drawer", undefined, info);
  const bottom = cut.rows.find((r) => r.name === "DRAWER BOTTOM")!;
  assert.deepEqual([bottom.thickness, bottom.width, bottom.length, bottom.note], [6, 386, 432, "incl. 9 into a groove, 3 x 5 into a groove"]);
  const checked = checkModel(DRAWER, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
}

// Mistakes, each one plain sentence.
assert.match(said(panelJoints({ clearance: 10 })), /^Part 5 \(Panel\), joint 1 \(clearance\): a clearance of 10 leaves the panel nothing in a 10 deep groove; make it smaller \(1 is usual\)\.$/);
assert.match(said(panelJoints({ depth: 5, clearance: 5 })), /^Part 5 \(Panel\), joint 1 \(clearance\): a clearance of 5 leaves the panel nothing in a 5 deep groove; make it smaller \(1 is usual\)\.$/);
assert.match(said(panelJoints({ width: -2 })), /^Part 5 \(Panel\), joint 1 \(width\): must be above zero\.$/);
await refused(panelJoints({ depth: 48 }), /^A 48 deep groove leaves less than 3 mm of Stile \(50\); make it shallower \(depth\)\.$/);
await refused(panelJoints({ width: 6 }), /^A 6 wide groove is narrower than Panel is thick \(9\); make it at least as wide, or leave width out\.$/);
await refused({ parts: DRAWER.parts.map((p) => (p.id === "bottom" ? { ...p, joints: p.joints!.map((j) => ({ ...j, clearance: 7 })) } : p)) }, /^A clearance of 7 leaves Drawer bottom nothing in a 6 deep groove; make it smaller \(1 is usual\)\.$/);
await refused(panelJoints({}, { at: [50, 1, 90] }), /^The groove would break out of Stile's face: Panel sits within 3 mm of it; place Panel further in \(centred is usual\), or use a narrower groove \(width\)\.$/);
await refused(panelJoints({}, { stock: { type: "box", size: [290, 9, 540] }, at: [55, 6.5, 90] }), /^Panel isn't against Stile's inside edge \(it stops short of it or runs into it\); place it touching that edge, as it looks finished, and the groove takes its edge\.$/);
await refused(panelJoints({}, { stock: { type: "box", size: [305, 9, 540] } }), /^Panel isn't against Stile's inside edge \(it stops short of it or runs into it\)/);
// a real overlap beside the grooves is still caught: a pin through the stile into the panel
await refused({ parts: [...PANEL_DOOR.parts, { id: "pin", name: "Pin", material: "oak", stock: { type: "box", size: [10, 10, 30] }, at: [45, 5, 300] }] }, /^Stile and Pin pass into each other by about 225 mm³ once the joints are made; Panel and Pin pass into each other by about 2550 mm³ once the joints are made\. /);

// The GLB: the panel and the drawer bottom at their size in the grooves, the grooved parts as they were.
for (const [m, id, size, other, otherSize] of [[PANEL_DOOR, "panel", [318, 9, 558], "ls", [50, 22, 700]], [DRAWER, "bottom", [386, 432, 6], "ls", [12, 445, 150]]] as const) {
  const shapes = await cadDrawnBuild(m, buildModel(m, { mesh: true, spread: true }));
  assert.ok(shapes.drawn, shapes.said ?? "");
  const parts = glbParts(modelFiles(m, "Made up", shapes.built).glb);
  assert.deepEqual(parts.get(id)!.size, size);
  assert.deepEqual(parts.get(other)!.size, otherSize);
}

// The STEP file: a solid for each part, each volume the engine's.
{
  const { R } = await loadReplicad();
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = console.warn = console.error = console.info = () => {};
  const r = await cadStep(PANEL_DOOR);
  Object.assign(console, quiet);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const shape = await R.importSTEP(new Blob([new Uint8Array(r.bytes)]));
  const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
  const got = solids.map((s) => R.measureVolume(s as never)).sort((a, b) => a - b);
  const want = (await build(PANEL_DOOR)).parts.map((p) => p.volume).sort((a, b) => a - b);
  assert.equal(got.length, want.length);
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `solid ${i}: ${v} against ${want[i]}`));
  shape.delete();
}

// The shop drawings. Neither model has moves of its own, so the pulled-apart view pulls them apart (as the 3D view
// does) and the panel and the drawer bottom, hidden inside when together, get their balloons (A12 among the checks).
{
  const door = await fullSet(PANEL_DOOR, "DOOR");
  const t = texts(door);
  for (const s of ["GROOVE 9 WIDE, 10 DEEP, FULL LENGTH", "IN GROOVES ALL ROUND, 9 INTO EACH, 1 CLEAR", "2 HAUNCHED TENONS 9 x 40, 33 LONG, HAUNCH 20 WIDE, 10 LONG"]) assert.ok(t.includes(s), `${s}: ${t.join(" | ")}`);
  const panelMark = door.marks.find((m) => m.label === "PANEL")!.mark;
  const row = door.sheets.find((s) => s.meta.schedule)!.meta.schedule!.find((r) => r.mark === panelMark)!;
  assert.deepEqual([row.T, row.W, row.L], [9, 318, 558]);
  const drawer = await fullSet(DRAWER, "DRAWER");
  assert.ok(texts(drawer).includes("IN GROOVES ALL ROUND, 9 INTO DRAWER FRONT, 5 INTO DRAWER BACK & DRAWER SIDE, 1 CLEAR"), texts(drawer).join(" | "));
}

await stopCadEngine();
console.log("cad panel groove tests passed");
