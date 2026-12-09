// The CAD engine's joints and features against volumes worked out by hand (the trial's closed forms), through the real
// worker: blind and through tenons, housings (plain and stopped), a rebate, a half lap, dowels, a run of shelf-pin
// holes, a through dovetail, a rounded and a chamfered edge, an arched rail and a round top. Every one to within
// 0.001 mm³. Then the plain sentences for joints that can't be made, and that sharp edges stay sharp. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadModel, stopCadEngine } from "../../src/cad/service.js";
import { decodeCad, type CadModelInfo, type CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { CASES, CLOSED, TABLE } from "./cad-fixtures.js";

const EXACT = 0.001; // mm³
const near = (got: number, want: number, what: string, tol = EXACT) => assert.ok(Math.abs(got - want) < tol, `${what}: got ${got}, want ${want} (off by ${Math.abs(got - want)})`);
const build = async (m: ModelPayload) => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(`${JSON.stringify(m).slice(0, 60)}: ${r.error}`);
  return r;
};
const part = (info: CadModelInfo, id: string) => info.parts.find((p) => p.id === id)!;
const lost = (p: CadPartInfo) => p.stock_volume - p.volume;
const gained = (p: CadPartInfo) => p.volume - p.stock_volume;
const allChecksPass = (info: CadModelInfo, what: string) => {
  assert.ok(info.checks.length > 0, `${what} has checks`);
  for (const c of info.checks) assert.ok(c.ok, `${what}: ${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  assert.deepEqual(info.warnings, [], `${what} warnings`);
};
const worst: [string, number][] = [];
const exact = (got: number, want: number, what: string) => {
  worst.push([what, Math.abs(got - want)]);
  near(got, want, what);
};

// Blind tenon: a third of the 35 rail (12), two thirds into the 70 post (47), full width (shoulders a ninth, at least 5).
{
  const { info } = await build(CASES.tenon_blind);
  exact(lost(part(info, "post")), CLOSED.tenon_blind.tenon, "the mortise is the tenon");
  exact(gained(part(info, "rail")), CLOSED.tenon_blind.tenon, "the rail gains the tenon");
  assert.deepEqual(part(info, "rail").size, [447, 35, 90], "finished length is shoulder to shoulder plus the tenon");
  assert.deepEqual(part(info, "rail").added, [{ axis: "x", mm: 47, what: "blind tenon 12 x 70 x 47" }]);
  assert.deepEqual(info.joints[0], { part: "Rail", mate: "Post", kind: "tenon", sizes: { type: "blind", thick: 12, width: 70, length: 47, shoulders: [10, 10] } });
  allChecksPass(info, "blind tenon");
}
// Through tenon: the post's whole depth, flush with its far face.
{
  const { info } = await build(CASES.tenon_through);
  exact(lost(part(info, "post")), CLOSED.tenon_through.tenon, "the through mortise");
  assert.deepEqual(part(info, "rail").size, [470, 35, 90]);
  assert.ok(info.checks.some((c) => /flush with the far face/.test(c.check) && c.ok));
  allChecksPass(info, "through tenon");
}
// Housings: a third of the 18 side (6) deep; stopped 15 short of the front.
{
  const { info } = await build(CASES.housing);
  exact(lost(part(info, "side")), CLOSED.housing.removed, "housing");
  assert.deepEqual(part(info, "shelf").size, [506, 280, 18]);
  allChecksPass(info, "housing");
  const stopped = (await build(CASES.housing_stopped)).info;
  exact(lost(part(stopped, "side")), CLOSED.housing_stopped.removed, "stopped housing");
  assert.match(part(stopped, "shelf").added[0].what, /stopped 15 from the front/);
  allChecksPass(stopped, "stopped housing");
}
// Rebate 12 wide and 9 deep along the back of the right face, the side's whole height.
{
  const { info } = await build(CASES.rebate);
  exact(lost(part(info, "side")), CLOSED.rebate.removed, "rebate");
  assert.deepEqual(part(info, "side").size, [18, 300, 720]);
  allChecksPass(info, "rebate");
}
// Half lap: each cross rail loses half the crossing.
{
  const { info } = await build(CASES.half_lap);
  exact(lost(part(info, "a")), CLOSED.half_lap.removedEach, "half lap, the first rail");
  exact(lost(part(info, "b")), CLOSED.half_lap.removedEach, "half lap, the second rail");
  allChecksPass(info, "half lap");
}
// Dowels: two 8 x 40 at 32, half of each in each part; the dowels are parts of their own, sitting in their holes.
{
  const { info } = await build(CASES.dowels);
  exact(lost(part(info, "stile")), CLOSED.dowels.removedEach, "dowel holes in the stile");
  exact(lost(part(info, "rail")), CLOSED.dowels.removedEach, "dowel holes in the rail");
  const dowels = info.parts.filter((p) => p.made === "dowel");
  assert.equal(dowels.length, 2);
  for (const d of dowels) {
    exact(d.volume, Math.PI * 16 * 40, "a dowel");
    assert.deepEqual([...d.size].sort((a, b) => a - b), [8, 8, 40]);
    assert.equal(d.name, "Dowel 8 x 40");
  }
  allChecksPass(info, "dowels");
}
// Shelf pins: two rows of 17, 5 across and 10 deep.
{
  const { info } = await build(CASES.shelf_pins);
  exact(lost(part(info, "side")), CLOSED.shelf_pins.removed, "34 shelf-pin holes");
  assert.ok(part(info, "side").notes.some((n) => /^34 holes 5 across, 10 deep, at 32 centres in the right face$/.test(n)));
  allChecksPass(info, "shelf pins");
}
// Through dovetail: tails and pins fill the corner; the pin board loses exactly the tails.
{
  const { info } = await build(CASES.dovetail);
  exact(lost(part(info, "side")) + lost(part(info, "front")), CLOSED.dovetail.corner, "tails and pins fill the corner");
  exact(lost(part(info, "front")), CLOSED.dovetail.tails, "the pin board loses the tails");
  assert.deepEqual(info.joints[0].sizes, { tails: 2, slope: "1:7", pin_narrow: 15, tail_wide: 45, tail_narrow: 39.286, depth: 20 });
  allChecksPass(info, "dovetail");
}
// A 3 round on the top edges, a 5 chamfer on the bottom edges (the corners where two meet worked out too).
{
  const { info } = await build(CASES.fillet_top);
  exact(lost(part(info, "top")), CLOSED.fillet_top.removed, "rounded top edges");
  const ch = (await build(CASES.chamfer_bottom)).info;
  exact(lost(part(ch, "top")), CLOSED.chamfer_bottom.removed, "chamfered bottom edges");
}
// An arched rail (span 1200, rise 40: radius 4520) and a round top with a rounded top edge and a chamfered bottom one.
{
  const { info } = await build(CASES.arched_rail);
  exact(lost(part(info, "rail")), CLOSED.arched_rail.removed, "the arch's segment");
  assert.ok(part(info, "rail").notes.includes("arched bottom edge: span 1200, rise 40, radius 4520"));
  const round = (await build(CASES.round_top)).info;
  exact(part(round, "top").volume, CLOSED.round_top.volume, "round top (Pappus)");
  assert.deepEqual(part(round, "top").size, [1000, 1000, 32]);
  assert.ok(part(round, "top").notes.includes("round, 1000 across"));
}

// Sharp edges stay sharp, smooth ones smooth: on the round top every face keeps its own corners, the chamfer's two edges
// are outlined and the round's two (where it runs smoothly into the top and the side) are not, nor the side's seam.
{
  const r = await build(CASES.round_top);
  const { arrays, info } = decodeCad(r.bytes);
  const a = arrays[0]!;
  assert.ok(info.parts[0].mesh!.faces.n >= 10, "one run of triangles per face");
  const heights = new Set<number>();
  for (let i = 2; i < a.edges.length; i += 3) heights.add(Math.round(a.edges[i] * 10) / 10);
  assert.deepEqual([...heights].sort((x, y) => x - y), [0, 10], "outlines only where the chamfer meets the bottom and the side");
  // corners at the same point from two faces: about 45° apart at the chamfer, 0 across the round
  const at = new Map<string, number[][]>();
  for (let i = 0; i < a.positions.length; i += 3) {
    const k = `${a.positions[i].toFixed(2)},${a.positions[i + 1].toFixed(2)},${a.positions[i + 2].toFixed(2)}`;
    (at.get(k) ?? at.set(k, []).get(k)!).push([a.normals[i], a.normals[i + 1], a.normals[i + 2]]);
  }
  let crisp = 0,
    smooth = 0;
  for (const ns of at.values())
    for (let i = 0; i < ns.length; i++)
      for (let j = i + 1; j < ns.length; j++) {
        const deg = (Math.acos(Math.max(-1, Math.min(1, ns[i][0] * ns[j][0] + ns[i][1] * ns[j][1] + ns[i][2] * ns[j][2]))) * 180) / Math.PI;
        if (Math.abs(deg - 45) < 2) crisp++;
        if (deg < 2) smooth++;
      }
  assert.ok(crisp > 100 && smooth > 100, `crisp ${crisp}, smooth ${smooth}`);
}

// A part given turned (a side apron drawn along x, turned 90° into place): the joints are made where it sits in the
// model, and its finished size and what was added come back in its own frame; its frame puts its mesh where it sits.
{
  const turned = { parts: [TABLE.parts[0], TABLE.parts[2], { ...TABLE.parts[6], stock: { type: "box", size: [480, 22, 100] }, rot: [0, 0, 90], at: [58, 85, 592] }] } as ModelPayload;
  const r = await build(turned);
  const apron = part(r.info, "apron_l");
  // (no front or back apron here, so nothing to clear: both tenons stay 37)
  assert.deepEqual(apron.size, [554, 22, 100], "own frame: its length along its own x");
  assert.deepEqual(apron.added.map((a) => [a.axis, a.mm]), [["x", 37], ["x", 37]]);
  const { arrays } = decodeCad(r.bytes);
  const a = arrays[r.info.parts.indexOf(apron)]!;
  const f = apron.frame;
  let lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < a.positions.length; i += 3) {
    const p = [a.positions[i], a.positions[i + 1], a.positions[i + 2]];
    const q = [0, 1, 2].map((k) => f[k * 3] * p[0] + f[k * 3 + 1] * p[1] + f[k * 3 + 2] * p[2] + f[9 + k]);
    lo = lo.map((v, k) => Math.min(v, q[k]));
    hi = hi.map((v, k) => Math.max(v, q[k]));
  }
  assert.deepEqual([...lo, ...hi].map((v) => Math.round(v * 1000) / 1000), [36, 48, 592, 58, 602, 692], "placed by its frame: 85 - 37 to 565 + 37 along y");
}

// A model with no CAD fields still builds (exact cylinders, not 32 flats): a 10 hole through a board.
{
  const { info } = await build({ parts: [{ id: "b", name: "Board", material: "pine", stock: { type: "box", size: [100, 50, 20] }, cuts: [{ type: "cyl", r: 5, h: 20, axis: "z", at: [50, 25, 0] }] }] });
  exact(lost(part(info, "b")), Math.PI * 25 * 20, "an exact round hole");
}
// A prism stock in each plane keeps its volume (area x depth), whichever way round its outline is given.
for (const [plane, pts] of [["xy", [[0, 0], [40, 0], [0, 30]]], ["xz", [[0, 0], [0, 30], [40, 0]]], ["yz", [[0, 0], [40, 0], [0, 30]]]] as const) {
  const { info } = await build({ parts: [{ id: "w", name: "Wedge", material: "oak", stock: { type: "prism", points: pts.map((p) => [...p]) as [number, number][], plane, depth: 25 } }] });
  exact(part(info, "w").volume, 600 * 25, `a ${plane} prism`);
}

// Joints that can't be made come back as one plain sentence, saying what would work.
const refused = async (m: ModelPayload, re: RegExp) => {
  const r = await cadModel(m);
  assert.equal(r.ok, false, `refused: ${re}`);
  if (!r.ok) {
    assert.equal(r.why, "refused");
    assert.match(r.error, re);
  }
};
const post = CASES.tenon_blind.parts[0];
const rail = CASES.tenon_blind.parts[1];
await refused({ parts: [post, { ...rail, at: [80, 17.5, 300] }] }, /^Rail doesn't touch Post end-on; place it so its end butts against Post's face\.$/);
await refused({ parts: [post, { ...rail, joints: [{ kind: "tenon", mate: "post", length: 90 }] }] }, /^A 90 tenon is longer than Post is deep \(70\); make it through or shorter\.$/);
await refused({ parts: [post, { ...rail, joints: [{ kind: "tenon", mate: "post", thick: 40 }] }] }, /^A 40 tenon is as thick as Rail or thicker \(35\); give a thinner one \(thick\), a third of the rail is usual\.$/);
await refused({ parts: [post, { ...rail, at: [70, 0, 300], stock: { type: "box", size: [400, 10, 90] } }] }, /^The mortise would break out of Post's face: Rail sits too near its edge for a 6 tenon; centre it on Post or give a thinner tenon \(thick\)\.$/);
await refused({ parts: [post, { ...rail, joints: [{ kind: "tenon", mate: "post", shoulders: [40, 45] }] }] }, /^The shoulders leave less than 10 mm of tenon on Rail; give smaller shoulders\.$/);
await refused({ parts: CASES.housing.parts.map((p) => (p.id === "shelf" ? { ...p, joints: [{ kind: "housing", mate: "side", depth: 16 }] } : p)) }, /^A 16 housing leaves less than 3 mm of Side; make it shallower\.$/);
await refused({ parts: [CASES.half_lap.parts[0], { ...CASES.half_lap.parts[1], at: [255, 400, 0] }] }, /^Cross rail and Cross rail don't overlap; for a half lap place both running to the outside so they cross at the joint\.$/);
await refused({ parts: [CASES.dowels.parts[0], { ...CASES.dowels.parts[1], joints: [{ kind: "dowels", mate: "stile", length: 100 }] }] }, /^Dowels 100 long go too far into Stile \(45 deep\); use shorter dowels \(length\)\.$/);
await refused({ parts: [{ ...CASES.fillet_top.parts[0], edges: [{ kind: "round", edge: "top", size: 30 }] }] }, /^Top's 30 round on its top edges couldn't be made: it's probably bigger than the part allows there\. Try a smaller size\.$/);
await refused({ parts: [{ ...CASES.arched_rail.parts[0], profile: { shape: "arch", rise: 130 } }] }, /^The arch's rise \(130\) must be less than Arched rail's height \(120\)\.$/);
await refused({ parts: [{ ...CASES.shelf_pins.parts[0], holes: [{ face: "right", inset: 37, from: 96, to: 760 }] }] }, /^A hole at 736 is past the end of Side \(720 long; a 5 hole needs 2\.5 clear\); end the row sooner \(to\)\.$/);
// two tenons given lengths that meet inside a leg
const legs = { parts: [{ id: "leg", name: "Leg", material: "oak", stock: { type: "box", size: [55, 55, 600] } }, { id: "a", name: "Front apron", material: "oak", stock: { type: "box", size: [400, 22, 90] }, at: [55, 6, 400], joints: [{ kind: "tenon", mate: "leg", length: 45 }] }, { id: "b", name: "Side apron", material: "oak", stock: { type: "box", size: [22, 400, 90] }, at: [6, 55, 400], joints: [{ kind: "tenon", mate: "leg", length: 45 }] }] } satisfies ModelPayload;
await refused(legs, /^Side apron's 45 tenon would meet Front apron's tenon inside Leg; make it 32 or shorter, or leave length out and it is shortened to clear\.$/);

await stopCadEngine();
worst.sort((a, b) => b[1] - a[1]);
console.log(`CAD engine: ${worst.length} closed-form checks within ${EXACT} mm³ (largest difference ${worst[0][1].toExponential(2)} mm³, ${worst[0][0]}); sharp edges kept; plain sentences for joints that can't be made.`);
