import "../isolate.js";
import assert from "node:assert/strict";
import { makeRoofFrame, type RoofMade } from "../../src/workshop/roof-frame.js";
import { modelProblem, MAX_ROOF_PARTS } from "../../src/store/model.js";
import { buildModel, buildPart } from "../../src/shared/model3d/build.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { rafterProfile } from "../../src/workshop/roof-planes.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { contactOf } from "../../src/shared/drawing/joints.js";
import { apply } from "../../src/shared/model3d/math.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { assemble, pieceParts } from "../../src/workshop/arrange.js";

type V = [number, number, number];
type Q = [number, number];
type Equation = { n: V; w: number };
type Line = { id: string; pair: [number, number]; a: V; b: V; kind: string };
const rad = Math.PI / 180, pitch = 25, plate = 2700, D = 140, th = 45, ridgeTh = 45, diagonalTh = 45, seat = 90, eave = 450;
const near = (a: number, b: number, what: string, tol = 0.1) => assert.ok(Math.abs(a - b) < tol, `${what}: ${a} versus ${b}`);
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i], 0);
const minus = (a: V, b: V): V => a.map((v, i) => v - b[i]) as V;
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => a.map(v => v / Math.hypot(...a)) as V;
const dist = (a: V, b: V) => Math.hypot(...minus(a, b));
// Independent numeric linear algebra. No roof engine, angle helper, profile or maker formula is used by the oracle.
function solve(e: Equation[]): V | null {
  const a = e.map(v => [...v.n, v.w]);
  for (let k = 0; k < 3; k++) {
    let pivot = k;
    for (let j = k + 1; j < 3; j++) if (Math.abs(a[j][k]) > Math.abs(a[pivot][k])) pivot = j;
    if (Math.abs(a[pivot][k]) < 1e-10) return null;
    [a[k], a[pivot]] = [a[pivot], a[k]];
    const scale = a[k][k]; for (let j = k; j < 4; j++) a[k][j] /= scale;
    for (let i = 0; i < 3; i++) if (i !== k) { const f = a[i][k]; for (let j = k; j < 4; j++) a[i][j] -= f * a[k][j]; }
  }
  return a.map(v => v[3]) as V;
}
function plainPlanes(points: Q[]) {
  const area = points.reduce((s, a, i) => { const b = points[(i + 1) % points.length]; return s + a[0] * b[1] - a[1] * b[0]; }, 0);
  return points.map((a, i) => {
    const b = points[(i + 1) % points.length], along = unit([b[0] - a[0], b[1] - a[1], 0]);
    const up: V = [-Math.sign(area) * along[1], Math.sign(area) * along[0], 0];
    const rising: V = [up[0] * Math.cos(pitch * rad), up[1] * Math.cos(pitch * rad), Math.sin(pitch * rad)];
    let n = unit(cross(along, rising)); if (n[2] < 0) n = n.map(v => -v) as V;
    return { a: [a[0], a[1], plate] as V, along, up, axis: rising, eq: { n, w: dot(n, [a[0], a[1], plate]) } };
  });
}
const roofs: Record<string, Q[]> = {
  rectangle: [[0, 0], [9000, 0], [9000, 6000], [0, 6000]],
  equalL: [[0, 0], [12000, 0], [12000, 6000], [6000, 6000], [6000, 12000], [0, 12000]],
  narrowL: [[0, 0], [12000, 0], [12000, 6000], [4000, 6000], [4000, 10000], [0, 10000]],
  tee: [[0, 0], [12000, 0], [12000, 6000], [8000, 6000], [8000, 10000], [4000, 10000], [4000, 6000], [0, 6000]],
};
const common = { tag: "H1", pitch, plate_height: plate, plate_width: seat, rafters: { size: [D, th], spacing: 600 }, ridge: { size: [190, ridgeTh] }, hip: { size: [190, diagonalTh] }, valley: { size: [190, diagonalTh] }, eave_overhang: eave, tail_cut: "plumb" };
const input = (points: Q[], more: Record<string, unknown> = {}) => ({ ...common, kind: "hip-and-valley", outline: { points, edges: points.map(() => "eave") }, ...more });
const make = (o: Record<string, unknown>) => { const m = makeRoofFrame(o); assert.ok(!("error" in m), "error" in m ? m.error : ""); return m as RoofMade; };
// The rafters are set out from the rafters at the ridge ends and the crowns unless a roof says otherwise. A case
// below that names a rafter by its place on the older set-out (each plane's centres from its own eave corner:
// P1-r3600 is 3600 from P1's corner) states that set-out, so it still tests the joint it was written for.
const fromCorner = <T extends Record<string, unknown>>(spec: T) => ({ ...spec, rafters: { ...(spec.rafters as Record<string, unknown>), set_out: "corner" } });
const stepped: Q[] = [[0, 0], [2000, 0], [2000, 2000], [4000, 2000], [4000, 4000], [6000, 4000], [6000, 6000], [8000, 6000], [8000, 8000], [10000, 8000], [10000, 10000], [0, 10000]];
const reviewSections = { rafters: { size: [190, 45], spacing: 600 }, ridge: { size: [240, 45] }, hip: { size: [240, 45] }, valley: { size: [240, 45] } };
const rigid = (points: Q[], degrees: number, mirror = false): Q[] => {
  const a = degrees * rad, c = Math.cos(a), s = Math.sin(a);
  return points.map(([x, y]) => [700 + x * c - (mirror ? -y : y) * s, -900 + x * s + (mirror ? -y : y) * c]);
};
function finitePlates(m: RoofMade) {
  const { r, skeleton: sk } = m.geom, points = sk!.outline;
  const winding = Math.sign(points.reduce((sum, a, i) => { const b = points[(i + 1) % points.length]; return sum + a[0] * b[1] - a[1] * b[0]; }, 0));
  const angle = Math.atan2(r.dir[1], r.dir[0]);
  return sk!.edges.flatMap((edge, i) => {
    if (edge.kind !== "eave") return [];
    const a = points[i], b = points[(i + 1) % points.length], c = points[(i + 2) % points.length], run = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // At an inside corner between two eave walls (every one here square) the walls' plates close the corner: the one
    // arriving runs on through it by the plate width, so the square inside both walls' lines is plate too.
    const turn = ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * winding;
    const length = run + (sk!.edges[(i + 1) % points.length].kind === "eave" && turn < -1e-6 ? r.front.w : 0);
    const dx = (b[0] - a[0]) / run, dy = (b[1] - a[1]) / run, offset = winding < 0 ? r.front.w : 0;
    const x = a[0] + dy * offset, y = a[1] - dx * offset;
    return [buildPart({ id: `finite-plate-${i}`, name: "Sample plate", material: "pine", stock: { type: "box", size: [length, r.front.w, 45] }, at: [r.origin[0] + x * Math.cos(angle) - y * Math.sin(angle), r.origin[1] + x * Math.sin(angle) + y * Math.cos(angle), r.front.z - 45], rot: [0, 0, (angle + Math.atan2(dy, dx)) / rad] })];
  });
}
// These checks also run first against an unmodified source snapshot, collecting
// all review regressions instead of hiding later failures behind the first one.
const fourthReview: [string, () => void][] = [
  ["a flush valley bears on the plates' inside corner in every orientation", () => {
    // Finished valley: x<=4000 and y<=6000. The east plate (y 5910 to 6000) and the north plate (x 3910 to 4000)
    // meet it only on lines, but the walls close the corner between their inside lines: the square x 3910 to 4000,
    // y 5910 to 6000 is plate too (the arriving wall's runs on through it). The valley's centre line crosses that
    // square on its diagonal: 90*sqrt(2)=127.279221 mm of bearing. (It was refused while the plates stopped at the
    // corner: "no finite member contact at its low end and no finite plate bearing".)
    near(90 * Math.SQRT2, 127.279221, "corner square's diagonal", 0.000001);
    for (const pitch of [5, 25, 45]) for (const [angle, mirror] of [[0, false], [0, true], [37, false], [37, true]] as const) {
      const points = rigid(roofs.narrowL, angle, mirror), label = `${pitch}/${angle}/${mirror}`;
      const m = make(input(points, { ...reviewSections, pitch, eave_overhang: 0 })), built = buildModel(m.payload), plates = finitePlates(m);
      const valley = m.facts.cutting!.find(q => q.kind === "valley")!, solid = built.parts.find(q => q.id === valley.id)!;
      near(valley.birdsmouth!.bearing_mm, 90 * Math.SQRT2, `${label}: flush valley's centre-line bearing`, 0.001);
      assert.equal(valley.birdsmouth!.bearing_faces_mm!.length, 1, `${label}: one plate contact`);
      assert.ok(plates.some(p => contactOf(solid.polys, p.polys)?.faces.some(f => f.n[2] < -0.999999 && f.area > 1)), `${label}: the valley's seat is on a plate`);
      const checked = checkModel(m.payload);
      assert.deepEqual(checked.errors, [], label); assert.deepEqual(checked.floating, [], label);
      for (const part of built.parts) for (const plate of plates) assert.ok(volumeOf(intersect(part.polys, plate.polys)) < 0.1, `${label}: ${part.id} clear of ${plate.id}`);
    }
  }],
  ["crowns and ordinary rafters clear every finite plate", () => {
    // Crown width in the perpendicular plate=45/2=22.5. With u=-450..0,
    // top=190/cos(25)-90*tan(25)+u*tan(25); underside=(u-90)*tan(25).
    // Integrate max(0,min(0,top)-max(-45,underside)) piecewise linearly.
    const t = Math.tan(25 * rad), top = 190 / Math.cos(25 * rad) - 90 * t;
    const breaks = [-450, 0, -top / t, (-45 - top) / t, 90, 90 - 45 / t].filter(u => u >= -450 && u <= 0).sort((a, b) => a - b);
    const height = (u: number) => Math.max(0, Math.min(0, top + u * t) - Math.max(-45, (u - 90) * t));
    let integral = 0;
    for (let i = 1; i < breaks.length; i++) integral += (breaks[i] - breaks[i - 1]) * (height(breaks[i]) + height(breaks[i - 1])) / 2;
    near(22.5 * integral, 412511.748955, "old crown plate volume", 0.000001);
    for (const pitch of [5, 25, 45]) for (const tail_cut of ["plumb", "square"]) for (const [angle, mirror] of [[0, false], [37, true]] as const) {
      const m = make(input(rigid(stepped, angle, mirror), { ...reviewSections, pitch, tail_cut })), built = buildModel(m.payload), plates = finitePlates(m);
      for (const solid of built.parts) for (const plate of plates) assert.ok(volumeOf(intersect(solid.polys, plate.polys)) < 0.1, `${pitch}/${tail_cut}/${angle}: ${solid.id}/${plate.id}`);
      const cut = m.facts.cutting!.find(q => q.id === "P3-crown-0")!;
      assert.ok(cut.birdsmouth!.seat_faces_mm!.length > 1, "compound crown seat polygons are reported");
      assert.ok(cut.birdsmouth!.bearing_faces_mm!.length);
      if (pitch === 25 && tail_cut === "plumb" && angle === 0) {
        const part = m.payload.parts.find(q => q.id === cut.id)!;
        const control = buildPart({ ...part, cuts: part.cuts?.filter(q => !(q.type === "box" && q.size[1] === 90 && q.size[2] === 22000)) });
        near(volumeOf(intersect(control.polys, plates[1].polys)), 22.5 * integral, "old crown reconstructed", 0.05);
      }
    }
    // Same omitted finite cut on a non-crown at a boundary: choose an explicit
    // 10 station. Its cheek reaches 10+22.5-45/sqrt(2)=0.680195 mm.
    const m = make(input(roofs.rectangle, { overrides: [{ do: "move", member: "P1-r3600", by: 10 - 3600 }] }));
    assert.equal(m.facts.overrides![0].result, "done");
    const cut = m.facts.cutting!.find(q => q.id === "P1-r3600")!;
    assert.ok(cut.birdsmouth!.bearing_faces_mm!.length);
    near(cut.birdsmouth!.bearing_mm, 0, "off-centre contact has no centre-line interval", 0.000001);
  }],
  ["large rotated rectangles retain perpendicularity and coordinate boundaries", () => {
    // (L*cos(a),L*sin(a)) dot (-B*sin(a),B*cos(a))=0 for every L,B.
    // At 20000 and 7 degrees the old inverse left 1.455e-7 mm2 residue.
    for (const [length, width] of [[20000, 20000], [30000, 20000], [29999, 19999], [30000, 10000], [500, 30000]]) {
      const points: Q[] = [[0, 0], [length, 0], [length, width], [0, width]];
      const spec = input(points, { ...reviewSections, rafters: { size: [190, 45], spacing: 1500 } }), original = make(spec);
      for (const angle of [1, 7, 37, 73, 137]) {
        const next = make({ ...spec, outline: { points: rigid(points, angle), edges: points.map(() => "eave") } });
        assert.equal(next.facts.parts, original.facts.parts);
        for (const cut of original.facts.cutting!) near(next.facts.cutting!.find(q => q.id === cut.id)!.length_mm, cut.length_mm, "rigid large length", 0.001);
      }
    }
    // Genuine 0.01 excess beyond 30000 and genuine 0.01 off-axis are refused.
    for (const points of [[[0, 0], [30000.01, 0], [30000.01, 10000], [0, 10000]], [[0, 0], [20000, 0], [20000.01, 20000], [0, 20000]]] as Q[][]) {
      const m = makeRoofFrame(input(rigid(points, 7), { ...reviewSections, rafters: { size: [190, 45], spacing: 1500 } }));
      assert.ok("error" in m && /coordinates must be within|right-angled/.test(m.error));
    }
  }],
  ["inverse rotation retains the exact 30000 coordinate limit", () => {
    // 30000*(cos(73)^2+sin(73)^2)=30000. Binary evaluation of
    // the inverse transform formerly produced 30000.000000000004.
    const a = 73 * rad, c = Math.cos(a), s = Math.sin(a);
    const points = [[0, 0], [30000, 0], [30000, 20000], [0, 20000]].map(([x, y]): Q => [x * c - y * s, x * s + y * c - 3000]);
    const m = make(input(points, { ...reviewSections, rafters: { size: [190, 45], spacing: 1500 } }));
    near(m.facts.outline_mm.length, 30000, "exact coordinate limit", 0.000001);
    const outside = [[0, 0], [30000.000001, 0], [30000.000001, 20000], [0, 20000]].map(([x, y]): Q => [x * c - y * s, x * s + y * c - 3000]);
    const refused = makeRoofFrame(input(outside, { ...reviewSections, rafters: { size: [190, 45], spacing: 1500 } }));
    assert.ok("error" in refused && /outline coordinates must be within 30000/.test(refused.error));
  }],
  ["half-millimetre crown ids survive a rigid turn", () => {
    // End crown station=4555/2=2277.5. Math.round chooses 2278, also
    // when inverse-transform arithmetic leaves 2277.4999999999995.
    const points: Q[] = [[0, 0], [9100, 0], [9100, 4555], [0, 4555]];
    for (const angle of [0, 7, 37, 73]) {
      const m = make(input(rigid(points, angle), reviewSections));
      assert.deepEqual(m.facts.cutting!.filter(q => q.kind === "crown_rafter").map(q => q.id).sort(), ["P2-crown-2278", "P4-crown-2278"]);
      assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload);
    }
    const a = rad, c = Math.cos(a), s = Math.sin(a);
    const turned = [[0, 0], [9000, 0], [9000, 4555], [0, 4555]].map(([x, y]): Q => [x * c - y * s, x * s + y * c - 3000]);
    const m = make(fromCorner(input(turned, { ...reviewSections, overrides: [{ do: "move", member: "P1-r3600", by: 50 }] })));
    assert.deepEqual(m.facts.cutting!.filter(q => q.kind === "crown_rafter").map(q => q.id).sort(), ["P2-crown-2278", "P4-crown-2278"]);
    assert.equal(m.facts.overrides![0].result, "done");
    near(m.facts.rafter_centres_mm["P1-r3600"], 3650, "override stays at its explicit station", 0.001);
    assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload);
  }],
  ["non-flush compound valleys report zero plate bearing and real member contacts", () => {
    // A 3000 cap extension consumes the lower plate seat. The surviving
    // horizontal face is beyond the finite 35-wide plate: contact area=0.
    // It still butts a crown at its low end; retain that cut, report bearing=0.
    const m = make(input(stepped, { rafters: { size: [90, 70], spacing: 900, set_out_from: "end" }, ridge: { size: [140, 190] }, hip: { size: [140, 19] }, valley: { size: [140, 19] }, seat: 25, plate_width: 35, compound_cap_extension_mm: 3000 }));
    const built = buildModel(m.payload), plates = finitePlates(m);
    for (const id of ["valley-P2-P3", "valley-P8-P9"]) {
      const cut = m.facts.cutting!.find(q => q.id === id)!, solid = built.parts.find(q => q.id === id)!;
      near(cut.birdsmouth!.bearing_mm, 0, "no compound plate interval", 0.000001);
      assert.deepEqual(cut.birdsmouth!.bearing_faces_mm, []);
      assert.ok(cut.birdsmouth!.seat_faces_mm!.length, "retain the real cut even without plate contact");
      const contacts = built.parts.filter(q => q !== solid).flatMap(q => contactOf(solid.polys, q.polys)?.faces ?? []), axis = [solid.frame.r[0], solid.frame.r[3], solid.frame.r[6]];
      assert.ok(contacts.some(f => dot(axis, f.n) < -1e-6), `${id}: actual lower member contact`);
      assert.equal(plates.flatMap(p => contactOf(solid.polys, p.polys)?.faces.filter(f => f.n[2] < -0.999999) ?? []).length, 0);
    }
  }],
  ["ordinary corner seats retain their measured partial-width contacts", () => {
    // Edge length=2440, station=2400 leaves 40 to the corner. A 19-wide
    // rafter's cheek reaches a=40+19/2-70/sqrt(2)=0.002525316942 mm.
    // Actual horizontal contact is a right triangle: a*a/2=0.000003188613 mm2.
    // A 0.1 mm2 sampling threshold flags it, but its exact geometry is positive.
    const points: Q[] = [[4880, 4880], [7320, 4880], [7320, 9760], [0, 9760], [0, 0], [2440, 0], [2440, 7320], [4880, 7320]];
    const a = 40 + 19 / 2 - 70 / Math.SQRT2, handArea = a * a / 2;
    near(handArea, 0.000003188613, "small corner triangle hand sum", 0.000000000001);
    // These three are creepers only 152.3 mm long, which the maker leaves out (under 300) unless he placed them
    // himself: a move of 0 makes each his own, so the contact this was written for is still made.
    const ids = ["P1-r2400", "P5-r2400", "P8-r2400"];
    const plain = make(input(points, { pitch: 10, rafters: { size: [140, 19], spacing: 600, set_out: "corner" }, ridge: { size: [190, 19] }, hip: { size: [190, 70] }, valley: { size: [190, 70] }, seat: 25, plate_width: 35, eave_overhang: 150, tail_cut: "square", compound_cap_extension_mm: 300 }));
    for (const id of ids) assert.ok(plain.facts.left_out!.some(s => s.startsWith(`${id}: left out, a creeper only`)), `${id} is left out as too short`);
    const m = make({ ...plain.payload.made_by!.params, overrides: ids.map(member => ({ do: "move", member, by: 0 })) });
    assert.deepEqual(m.facts.overrides!.map(o => o.result), ["done", "done", "done"]);
    for (const id of ids) {
      const bird = m.facts.cutting!.find(q => q.id === id)!.birdsmouth!;
      assert.equal(bird.bearing_faces_mm!.length, 1);
      const face = bird.bearing_faces_mm![0];
      let measured = 0;
      for (let i = 2; i < face.length; i++) measured += Math.hypot(...cross(minus(face[i - 1], face[0]), minus(face[i], face[0]))) / 2;
      near(measured, handArea, "small finite contact polygon", 0.000000001);
      near(bird.bearing_mm, 0, "partial-width contact misses the centre line", 0.000001);
    }
  }],
];
const fourthFailures: string[] = [];
for (const [name, test] of fourthReview) {
  try { test(); console.log(`fourth review passed: ${name}`); }
  catch (e) { fourthFailures.push(name); console.error(`fourth review failed: ${name}`, e); }
}
assert.deepEqual(fourthFailures, []);
const multiRecess: Record<string, Q[]> = {
  u: [[0, 0], [14000, 0], [14000, 12000], [10000, 12000], [10000, 6000], [4000, 6000], [4000, 12000], [0, 12000]],
  h: [[0, 0], [4000, 0], [4000, 4000], [10000, 4000], [10000, 0], [14000, 0], [14000, 12000], [10000, 12000], [10000, 8000], [4000, 8000], [4000, 12000], [0, 12000]],
  comb: [[0, 0], [20000, 0], [20000, 12000], [16000, 12000], [16000, 6000], [12000, 6000], [12000, 12000], [8000, 12000], [8000, 6000], [4000, 6000], [4000, 12000], [0, 12000]],
};
// Test fixtures explicitly choose the vertical through ridges in the H's two T joints.
// Keep normal production questions visible; never retry a refusal as a passing audit case.
function withHAssembly(spec: Record<string, unknown>) {
  // Collinear inside edges merge to the first representative: P2 and P4 in either winding.
  return { ...spec, ridge_junctions: [{ through: "ridge-P12-P2", incoming: "ridge-P3-P9" }, { through: "ridge-P4-P6", incoming: "ridge-P3-P9" }] };
}
const made = Object.fromEntries(Object.entries(roofs).map(([name, points]) => [name, make(input(points))]));

// Hand sums, written independently of the maker. Set-out lengths stop at centre lines before thickness or tails.
// Rectangle: half span is 3000; ridge is 9000 less two end runs of 3000. Each hip moves 3000 on each plan axis.
const tan = Math.tan(25 * rad), cos = Math.cos(25 * rad), sin = Math.sin(25 * rad);
const rise = 3000 * tan, commonSetout = 3000 / cos, hipSetout = Math.sqrt(3000 ** 2 + 3000 ** 2 + rise ** 2);
near(rise, 1398.922974, "rectangle rise"); near(commonSetout, 3310.133757, "rectangle common set-out"); near(hipSetout, 4467.324198, "rectangle hip set-out");
const hipPitch = Math.atan(tan / Math.sqrt(2)), hipDrop = 22.5 * tan / Math.sqrt(2);
near(hipPitch / rad, 18.248902, "hip pitch"); near(hipDrop, 7.419568, "vertical hip drop");
// Overall common/crown: run to the ridge face, eave, then the underside-to-top axial offset at the plumb tail.
const commonOverall = (3000 - 22.5 + 450) / cos + 140 * tan;
near(commonOverall, 3847.110889, "common overall by hand");
const crown = made.rectangle.facts.cutting!.filter(c => c.kind === "crown_rafter");
assert.equal(crown.length, 2); crown.forEach(c => near(c.length_mm, commonOverall, c.id));
for (const c of crown) {
  near(c.top_edge_mm, (3450 - 22.5) / cos, "crown top edge");
  near(c.to_each_cut_mm["birdsmouth heel line"], 450 / cos, "crown tail to heel on top edge");
  near(c.to_each_cut_mm["birdsmouth seat end line"], (450 + 90) / cos, "crown tail to seat end on top edge");
  near(c.birdsmouth!.plumb_mm, 90 * tan, "common bird plumb"); near(c.birdsmouth!.square_mm, 90 * sin, "common bird square");
}
// The set-out. The ridge runs from x 3000 to x 6000, so each side plane has a common at each end of it (3000 and
// 6000 along its eave) and each end plane a crown at 3000. Between the two ridge-end commons the centres run from the
// one at the start: 3000 + 600, + 1200, + 1800, + 2400 = 3600, 4200, 4800, 5400, and the last space to 6000 is 600.
// Past each ridge-end common the creepers run out to the corner: 3000 - 600k = 2400, 1800, 1200, 600 (0 is the corner
// itself, where no run is left on the plate), and the same the other way: 6600, 7200, 7800, 8400. On an end plane the
// creepers run both ways from the crown: 3000 -+ 600k = 2400, 1800, 1200, 600 and 3600, 4200, 4800, 5400.
const centresOn = (plane: string, kind: string) => made.rectangle.geom.members.filter(q => q.plane === plane && q.kind === kind).map(q => q.centre!).sort((a, b) => a - b);
for (const side of ["P1", "P3"]) {
  assert.deepEqual(centresOn(side, "rafter"), [3000, 3600, 4200, 4800, 5400, 6000], `${side}: commons from the ridge-end common at the start`);
  assert.deepEqual(centresOn(side, "creeper"), [600, 1200, 1800, 2400, 6600, 7200, 7800, 8400], `${side}: creepers out from each ridge-end common`);
  for (const at of [3000, 6000]) assert.equal(made.rectangle.facts.rafter_centres_mm[`${side}-r${at}`], at, `${side}: the ridge-end common's place is in the facts`);
}
for (const end of ["P2", "P4"]) {
  assert.deepEqual(centresOn(end, "crown_rafter"), [3000]);
  assert.deepEqual(centresOn(end, "creeper"), [600, 1200, 1800, 2400, 3600, 4200, 4800, 5400], `${end}: creepers both ways from the crown`);
}
// Members: 1 ridge, 2 crowns, 4 hips, 2 x 6 commons, 2 x 8 + 2 x 8 creepers = 51.
assert.deepEqual(made.rectangle.facts.members, { Ridge: 1, "Crown end rafter": 2, "Common rafter": 12, Hip: 4, "Hip creeper": 32 });
assert.equal(made.rectangle.facts.left_out, undefined, "nothing lands too near another rafter on this roof");
// A hip tail has two eave faces meeting at the diagonal corner. At its top it is cut into the corner between the
// crown's side and the ridge-end common's side, each 22.5 from the node, so the two cheeks meet in a point on its
// centre line 22.5*sqrt(2) short of the node in plan: that point is its long point. (Before the ridge-end commons
// were made it had one cheek, against the crown and the ridge, whose long point ran 22.5 further.)
const hipOverall = (3450 * Math.sqrt(2) - 22.5 * Math.sqrt(2)) / Math.cos(hipPitch) + 190 * Math.tan(hipPitch);
near(hipOverall, 5166.566464, "hip overall by hand");
for (const c of made.rectangle.facts.cutting!.filter(c => c.kind === "hip")) {
  near(c.length_mm, hipOverall, c.id); near(c.drop_mm, hipDrop, "hip drop"); near(c.plumb_to_edge_deg, 90 - hipPitch / rad, "hip plumb");
  near(c.ridge_reduction_mm, 22.5 * Math.sqrt(2) / Math.cos(hipPitch), "hip ridge reduction");
  // both cheeks are there: one against the crown (the ridge's side is in the same line), one against the ridge-end common
  assert.ok(c.meets.some(id => /-crown-3000$/.test(id)) && c.meets.some(id => /^P[13]-r(3000|6000)$/.test(id)), `${c.id}: cut to the crown and the ridge-end common`);
}
// The ridge-end commons are whole commons: the same length as the crown.
for (const id of ["P1-r3000", "P1-r6000", "P3-r3000", "P3-r6000"]) near(made.rectangle.facts.cutting!.find(c => c.id === id)!.length_mm, commonOverall, id);
// Where each creeper of a plane meets a hip: the high end of its set-out line, along the hip in plan from its low end.
const meetsAlong = (m: RoofMade, hip: string, plane: string) => {
  const l = m.geom.skeleton!.lines.find(q => q.id === hip)!;
  return m.geom.members.filter(x => x.plane === plane && /creeper$/.test(x.kind) && x.cutting!.meets.includes(hip)).map(x => Math.hypot(x.cutting!.setout_ends[1][0] - l.a[0], x.cutting!.setout_ends[1][1] - l.a[1])).sort((a, b) => a - b);
};
{
  // A plain hip roof whose ridge is not a whole number of centres: 9300 x 6100, half span 3050, ridge x 3050 to
  // 6250 (3200 long). Sides: ridge-end rafters at 3050 and 6250, commons 3650, 4250, 4850, 5450, 6050 from the start
  // one (the last space, 6050 to 6250, is 200), creepers 3050 - 600k = 2450 ... 50 and 6250 + 600k = 6850 ... 9250.
  // Ends: crowns at 3050, creepers 3050 -+ 600k. So every hip has five creepers a side, 50, 650, 1250, 1850 and 2450
  // from its corner along each eave, meeting it in pairs at (50 + 600k) * sqrt(2) along it.
  const plain = make({ ...common, kind: "hip", outline: { length: 9300, width: 6100 } });
  const on = (plane: string, kind: string) => plain.geom.members.filter(q => q.plane === plane && q.kind === kind).map(q => q.centre!).sort((a, b) => a - b);
  // (P3 runs the other way along its eave, from x 9300: the same commons at 9300 - x, from its rafter at 6250 = x 3050)
  assert.deepEqual(on("P1", "rafter"), [3050, 3650, 4250, 4850, 5450, 6050, 6250], "P1: commons from the ridge-end rafter at the start");
  assert.deepEqual(on("P3", "rafter"), [3050, 3250, 3850, 4450, 5050, 5650, 6250], "P3: the same commons, measured from its own corner");
  for (const side of ["P1", "P3"]) assert.deepEqual(on(side, "creeper"), [50, 650, 1250, 1850, 2450, 6850, 7450, 8050, 8650, 9250], `${side}: creepers out from each ridge-end rafter`);
  for (const end of ["P2", "P4"]) assert.deepEqual(on(end, "creeper"), [50, 650, 1250, 1850, 2450, 3650, 4250, 4850, 5450, 6050], `${end}: creepers both ways from the crown`);
  const pairs = [0, 1, 2, 3, 4].map(k => (50 + 600 * k) * Math.SQRT2);
  near(pairs[4], 3464.823228, "fifth pair along the hip by hand", 0.000001);
  for (const line of plain.geom.skeleton!.lines.filter(l => l.kind === "hip")) for (const plane of line.planes) {
    const along = meetsAlong(plain, line.id, plane);
    assert.equal(along.length, 5, `${line.id} ${plane}: five creepers`);
    along.forEach((d, k) => near(d, pairs[k], `${line.id}: pair ${k + 1} on ${plane} meets it where the other side's does`, 0.001));
  }
  assert.equal(plain.facts.left_out, undefined);
  assert.deepEqual(plain.facts.set_out_planes!.map(p => [p.plane, p.from, p.at_mm]), [["P1", "its ridge-end rafters", [3050, 6250]], ["P2", "its crown end rafter", [3050]], ["P3", "its ridge-end rafters", [3050, 6250]], ["P4", "its crown end rafter", [3050]]]);
  // The old way when stated: each plane from its own corner, 0, 600, 1200 ... with the crowns at 3050.
  const old = make({ ...common, kind: "hip", outline: { length: 9300, width: 6100 }, rafters: { size: [D, th], spacing: 600, set_out: "corner" } });
  assert.deepEqual(old.geom.members.filter(q => q.plane === "P1" && q.kind !== "crown_rafter").map(q => q.centre!).sort((a, b) => a - b), [600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5400, 6000, 6600, 7200, 7800, 8400, 9000]);
  assert.match(old.facts.set_out, /from each plane's representative directed eave edge's start/);
  // A last space under two thicknesses: 9060 x 6000, ridge x 3000 to 6060; the common at 3000 + 5 x 600 = 6000 is
  // 60 from the ridge-end rafter at 6060, 60 - 45 = 15 clear, so it is left out and said; the space from that rafter
  // back to the common at 5400 is 660. On P3 (from x 9060) the same rafter is at 9060 - 6000 = 3060, beside its
  // ridge-end rafter at 9060 - 6060 = 3000.
  const tight = make({ ...common, kind: "hip", outline: { length: 9060, width: 6000 } });
  assert.deepEqual(tight.facts.left_out, ["P1-r6000: left out, 15 mm clear of ridge-end rafter P1-r6060 (less than one rafter, 45 mm); the space from P1-r6060 to the next rafter that side is 660 mm centre to centre", "P3-r3060: left out, 15 mm clear of ridge-end rafter P3-r3000 (less than one rafter, 45 mm); the space from P3-r3000 to the next rafter that side is 660 mm centre to centre"]);
  assert.ok(!tight.payload.parts.some(p => p.id === "P1-r6000" || p.id === "P3-r3060"));
  // A plane with no ridge end or crown of its own: the main hip end beside a shallow 1100 wing. The main ridge's
  // west end is x 1100 + 12400 / 2 = 7300, past the end wall P6 (x 1100, y 0 to 6000), so P6 has no crown; it takes
  // its set-out across hip-P1-P6 from P1's ridge-end rafter at 6200 along P1: P1's creepers are 200, 800 ... 5600
  // from the corner, P6's the same, at 6000 - 200 = 5800, 5200 ... 400 along P6 (its datum 6000 - 6200 = -200).
  const wingPoints: Q[] = [[1100, 0], [19000, 0], [19000, 12400], [0, 12400], [0, 6000], [1100, 6000]];
  const wing = make(input(wingPoints));
  const p6 = wing.facts.set_out_planes!.find(p => p.plane === "P6")!;
  assert.deepEqual([p6.from, p6.at_mm], ["the rafters on P1 across hip-P1-P6, so the creepers meet it in pairs", [-200]]);
  // (P6's eleventh, at 6200 from the corner, is level with the ridge: it meets the hip's top beside P1's ridge-end rafter)
  const a1 = meetsAlong(wing, "hip-P1-P6", "P1"), a6 = meetsAlong(wing, "hip-P1-P6", "P6");
  assert.equal(a1.length, 10); assert.equal(a6.length, 11);
  a1.forEach((d, k) => { near(d, (200 + 600 * k) * Math.SQRT2, `wing hip-P1-P6 P1 pair ${k + 1}`, 0.001); near(a6[k], d, `wing hip-P1-P6 pair ${k + 1} on P6`, 0.001); });
  near(a6[10], 6200 * Math.SQRT2, "wing: P6's rafter level with the ridge", 0.001);
  assert.deepEqual(checkModel(wing.payload).errors, []);
}
const jackDifference = 600 / cos;
near(jackDifference, 662.026751, "creeper difference by hand");
for (const c of made.rectangle.facts.cutting!.filter(c => c.kind === "creeper")) {
  near(c.neighbour_difference_mm!, jackDifference, c.id); near(c.plumb_to_edge_deg, 65, "creeper plumb");
  c.edge_cuts.filter(e => e.end === "high").forEach(e => near(e.off_square_deg, Math.atan(1 / cos) / rad, "creeper cheek"));
}
// Equal L: two spans of 6000. Both ridges are 6000 long at the same rise. The internal corner runs 3000 each way
// to their common node, so the valley has the same set-out length as a full hip.
const equalLines = made.equalL.geom.skeleton!.lines;
equalLines.filter(l => l.kind === "ridge").forEach(l => { near(l.length, 12000 - 2 * 3000, "equal L ridge"); near(l.a[2] - plate, rise, "equal L height"); });
near(equalLines.find(l => l.kind === "valley")!.length, hipSetout, "equal L valley");
const trimmedBird = made.equalL.facts.cutting!.find(c => c.id === "P3-r6000")!.birdsmouth!;
assert.equal(trimmedBird.heel_removed, true); assert.equal(trimmedBird.plumb_mm, 0);
near(trimmedBird.remaining_seat_mm, 90 - 45 / Math.sqrt(2), "remaining seat after a valley end cut");
near(trimmedBird.bearing_mm, 90 - 45 / Math.sqrt(2), "remaining plate bearing");
// Narrow L: main span 6000, wing span 4000. Minor ridge is 2000*tan(25) up, ending at (2000,4000), where
// the major north plane has run 6000-4000. Valley runs 2000 each way, then a broken hip runs 1000 each way.
const wingRise = 2000 * tan, shortDiagonal = Math.sqrt(2000 ** 2 + 2000 ** 2 + wingRise ** 2);
near(wingRise, 932.615316, "minor rise by hand"); near(shortDiagonal, 2978.216132, "minor diagonal by hand");
const narrowLines = made.narrowL.geom.skeleton!.lines;
near(narrowLines.find(l => l.id === "ridge-P1-P3")!.length, 6000, "narrow L main ridge");
near(narrowLines.find(l => l.id === "ridge-P4-P6")!.length, 10000 - 2000 - 4000, "narrow L minor ridge");
near(narrowLines.find(l => l.kind === "valley")!.length, shortDiagonal, "narrow L valley");
near(narrowLines.find(l => l.id === "hip-P3-P6")!.length, Math.sqrt(1000 ** 2 + 1000 ** 2 + (1000 * tan) ** 2), "broken hip");
assert.equal(made.narrowL.facts.members["Cripple creeper"], 1); // one further member reaches the major ridge at the hip node
near(made.narrowL.facts.cutting!.find(c => c.kind === "cripple_creeper")!.neighbour_difference_mm!, 2 * 600 / cos, "cripple step between converging hip and valley");
// T: main ridge stays 6000 long. The centred 4000 wing's ridge runs from y4000 to y8000. Its two valleys
// rise 2000*tan(25), one from each internal corner. They meet at the minor ridge; no broken hip is required.
const teeLines = made.tee.geom.skeleton!.lines;
near(teeLines.find(l => l.id === "ridge-P1-P3")!.length, 6000, "T main ridge");
near(teeLines.find(l => l.id === "ridge-P4-P6")!.length, 4000, "T minor ridge");
assert.equal(teeLines.filter(l => l.kind === "valley").length, 2);
teeLines.filter(l => l.kind === "valley").forEach(l => near(l.length, shortDiagonal, "T valley"));

// Independent plane oracle: the topology below is the hand-drawn edge graph, not a graph read from the maker.
// Each internal node is a numeric intersection of three 3D planes. Each leaf intersects two planes and plate z.
function oracle(name: string, points: Q[]) {
  const planes = plainPlanes(points), z: Equation = { n: [0, 0, 1], w: plate };
  const aliases = planes.map((p, i) => planes.findIndex(q => Math.hypot(...minus(p.eq.n, q.eq.n)) < 1e-8 && Math.abs(p.eq.w - q.eq.w) < 1e-6));
  const node = (ids: number[]) => solve(ids.map(i => planes[i - 1].eq))!;
  const corner = (i: number, j: number) => solve([planes[i - 1].eq, planes[j - 1].eq, z])!;
  const lines: Line[] = [];
  const line = (kind: string, i: number, j: number, a: V, b: V) => lines.push({ id: `${kind}-P${i}-P${j}`, kind, pair: [i - 1, j - 1], a, b });
  const hip = (i: number, j: number, top: V) => line("hip", i, j, corner(i, j), top);
  const valley = (i: number, j: number, top: V) => line("valley", i, j, corner(i, j), top);
  if (name === "rectangle") {
    const a = node([1, 3, 4]), b = node([1, 2, 3]);
    line("ridge", 1, 3, a, b); hip(1, 4, a); hip(3, 4, a); hip(1, 2, b); hip(2, 3, b);
  } else if (name === "equalL" || name === "narrowL") {
    const a = node([1, 3, 6]), b = node([1, 2, 3]), d = node([4, 5, 6]), c = node([3, 4, 6]);
    line("ridge", 1, 3, a, b); line("ridge", 4, 6, c, d);
    hip(1, 2, b); hip(2, 3, b); hip(1, 6, a); hip(4, 5, d); hip(5, 6, d); valley(3, 4, c);
    if (name === "narrowL") line("hip", 3, 6, c, a);
  } else {
    const a = node([1, 3, 8]), b = node([1, 2, 3]), c = node([3, 4, 6]), d = node([4, 5, 6]);
    line("ridge", 1, 3, a, b); line("ridge", 4, 6, c, d);
    hip(1, 2, b); hip(2, 3, b); hip(1, 8, a); hip(3, 8, a); hip(4, 5, d); hip(5, 6, d); valley(3, 4, c); valley(3, 6, c);
  }
  for (const l of lines) {
    const actual = made[name].geom.skeleton!.lines.find(q => q.id === l.id)!;
    assert.ok(actual, `${name} missing ${l.id}`);
    const reverse = dist(l.a, actual.a) > dist(l.a, actual.b);
    near(dist(l.a, reverse ? actual.b : actual.a), 0, `${name} ${l.id} start`);
    near(dist(l.b, reverse ? actual.a : actual.b), 0, `${name} ${l.id} end`);
    near(actual.length, dist(l.a, l.b), `${name} ${l.id} length`);
    // Pairwise intersection direction is also independent of the supplied end-node topology.
    const axis = unit(cross(planes[l.pair[0]].eq.n, planes[l.pair[1]].eq.n));
    near(Math.abs(dot(unit(minus(l.b, l.a)), axis)), 1, "numeric plane intersection direction", 1e-7);
  }
  assert.equal(lines.length, made[name].geom.skeleton!.lines.length, `${name}: every skeleton member checked`);
  return { planes, lines, aliases };
}

/** Enumerate all vertices of a convex solid from numeric 3D plane intersections. No CSG or roof formulas. */
function vertices(bounds: Equation[]) {
  const out: V[] = [];
  for (let i = 0; i < bounds.length; i++) for (let j = i + 1; j < bounds.length; j++) for (let k = j + 1; k < bounds.length; k++) {
    const p = solve([bounds[i], bounds[j], bounds[k]]);
    if (p && bounds.every(e => dot(e.n, p) <= e.w + 1e-5)) out.push(p);
  }
  return out;
}
// Check the entire face, including where its edges cross roof seams and where a roof
// node lies inside it. Vertex-only checks can miss a valley passing through a large face.
function assertRoofEnvelope(m: RoofMade, built: ReturnType<typeof buildModel>, label: string, ridgesOnly = false) {
  const faces = m.geom.faces!, tangent = Math.tan(m.geom.r.pitch * rad);
  const roofNodes = faces.lines.flatMap(l => [l.a, l.b]);
  const polygons = faces.faces.map(f => ({ ...f, minX: Math.min(...f.points.map(q => q[0])), maxX: Math.max(...f.points.map(q => q[0])), minY: Math.min(...f.points.map(q => q[1])), maxY: Math.max(...f.points.map(q => q[1])) }));
  const inPolygon = (points: Q[], q: V) => pointIn(points, q) || points.some((a, i) => {
    const b = points[(i + 1) % points.length], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    return len > 0 && Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) <= 0.001 * len && (q[0] - a[0]) * dx + (q[1] - a[1]) * dy >= -0.001 && (q[0] - b[0]) * dx + (q[1] - b[1]) * dy <= 0.001;
  });
  for (const part of built.parts.filter(p => !ridgesOnly || p.name === "Ridge")) for (const poly of part.polys) {
    const samples = [...poly.v];
    for (const a of roofNodes) {
      if (Math.abs(poly.p.n[2]) < 1e-6 || !inPolygon(poly.v.map(q => [q[0], q[1]]), [a[0], a[1], 0])) continue;
      samples.push([a[0], a[1], (poly.p.w - poly.p.n[0] * a[0] - poly.p.n[1] * a[1]) / poly.p.n[2]]);
    }
    for (let i = 0; i < poly.v.length; i++) {
      const a = poly.v[i], b = poly.v[(i + 1) % poly.v.length], dx = b[0] - a[0], dy = b[1] - a[1];
      for (const line of faces.lines) {
        const ex = line.b[0] - line.a[0], ey = line.b[1] - line.a[1], det = dx * ey - dy * ex;
        if (Math.abs(det) < 1e-8) continue;
        const u = ((line.a[0] - a[0]) * ey - (line.a[1] - a[1]) * ex) / det;
        const v = ((line.a[0] - a[0]) * dy - (line.a[1] - a[1]) * dx) / det;
        if (u > 0 && u < 1 && v >= 0 && v <= 1) samples.push(a.map((x, k) => x + (b[k] - x) * u) as V);
      }
    }
    for (const q of samples) {
      const face = polygons.find(f => q[0] >= f.minX - 0.001 && q[0] <= f.maxX + 0.001 && q[1] >= f.minY - 0.001 && q[1] <= f.maxY + 0.001 && inPolygon(f.points, q));
      assert.ok(face, `${label} ${part.id}: within outline`);
      const pl = faces.planes.find(p => p.id === face.plane)!;
      const z = pl.z0 + m.geom.top0 + ((q[0] - pl.a[0]) * pl.up[0] + (q[1] - pl.a[1]) * pl.up[1]) * tangent;
      assert.ok(q[2] <= z + 0.001, `${label} ${part.id}: above roof by ${q[2] - z}`);
    }
  }
}
/** The largest piece of a solid's underside lying on a plate's top, worked exactly: each downward face at the plate's
 *  top height clipped to each upward face of the plate (convex), however small, as the maker's bearing faces are. (contactOf leaves out a contact under
 *  0.5 mm²; the maker reports any positive seat area on a plate as bearing, as "ordinary corner seats" above shows, and a
 *  creeper's tip cut by a valley can just reach over the plates' inside corner.) */
function seatOnPlate(solid: { polys: { p: { n: V }; v: V[] }[] }, plate: { polys: { p: { n: V }; v: V[] }[] }) {
  const shoelace = (q: Q[]) => q.reduce((s, a, i) => { const b = q[(i + 1) % q.length]; return s + a[0] * b[1] - a[1] * b[0]; }, 0) / 2;
  let largest = 0;
  for (const top of plate.polys.filter(p => p.p.n[2] > 0.999999)) {
    const z = top.v[0][2], window = top.v.map((v): Q => [v[0], v[1]]), turn = Math.sign(shoelace(window));
    for (const face of solid.polys) {
      if (face.p.n[2] > -0.999999 || !face.v.every(v => Math.abs(v[2] - z) < 0.001)) continue;
      let poly = face.v.map((v): Q => [v[0], v[1]]);
      for (let i = 0; i < window.length && poly.length; i++) {
        const a = window[i], b = window[(i + 1) % window.length], side = (q: Q) => turn * ((b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]));
        const next: Q[] = [];
        poly.forEach((p, j) => {
          const q = poly[(j + 1) % poly.length], sp = side(p), sq = side(q);
          if (sp >= 0) next.push(p);
          if ((sp >= 0) !== (sq >= 0)) next.push([p[0] + (q[0] - p[0]) * sp / (sp - sq), p[1] + (q[1] - p[1]) * sp / (sp - sq)]);
        });
        poly = next;
      }
      if (poly.length > 2) largest = Math.max(largest, Math.abs(shoelace(poly)));
    }
  }
  return largest;
}
function assertEndContacts(m: RoofMade, built: ReturnType<typeof buildModel>, label: string) {
  const plates = finitePlates(m);
  for (const cut of m.facts.cutting!.filter(c => c.kind !== "ridge")) {
    const solid = built.parts.find(p => p.id === cut.id)!, axis = [solid.frame.r[0], solid.frame.r[3], solid.frame.r[6]];
    const contacts = built.parts.filter(p => p !== solid).flatMap(p => contactOf(solid.polys, p.polys)?.faces ?? []);
    // (a seat over a plate stands in for a low end butting a member only where contactOf sees it, 0.5 mm² or more)
    const plateContacts = plates.flatMap(p => contactOf(solid.polys, p.polys)?.faces.filter(f => f.n[2] < -0.999999) ?? []);
    if (cut.birdsmouth) assert.equal(!!cut.birdsmouth.bearing_faces_mm?.length, plates.some(p => seatOnPlate(solid, p) > 1e-6), `${label} ${cut.id}: independently measured plate bearing`);
    for (const sign of [-1, 1]) {
      if (sign === -1 && plateContacts.length) continue;
      assert.ok(contacts.some(f => f.area > 1 && dot(axis, f.n) * sign > 1e-6), `${label} ${cut.id}: finite ${sign === 1 ? "high" : "low"} contact`);
    }
  }
}
const pointIn = (poly: readonly (readonly number[])[], q: V) => {
  let yes = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if ((poly[i][1] > q[1]) !== (poly[j][1] > q[1]) && q[0] < (poly[j][0] - poly[i][0]) * (q[1] - poly[i][1]) / (poly[j][1] - poly[i][1]) + poly[i][0]) yes = !yes;
  return yes;
};
function numericRafters(name: string, points: Q[]) {
  const o = oracle(name, points), model = made[name];
  // Extend leaves to the eave plane by solving another set of 3D equations.
  const ext = o.lines.map(l => ({ ...l, a: Math.abs(l.a[2] - plate) < 0.01 ? solve([o.planes[l.pair[0]].eq, o.planes[l.pair[1]].eq, { n: [0, 0, 1], w: plate - eave * Math.tan(pitch * rad) }])! : l.a }));
  const faces = new Map<number, V[]>();
  for (const i of [...new Set(o.aliases)]) {
    const segments = ext.filter(l => l.pair.includes(i)).map(l => [l.a, l.b]);
    for (let j = 0; j < points.length; j++) if (o.aliases[j] === i) {
      const before = (j + points.length - 1) % points.length, after = (j + 1) % points.length;
      const tailZ: Equation = { n: [0, 0, 1], w: plate - eave * Math.tan(pitch * rad) };
      segments.push([solve([o.planes[j].eq, o.planes[before].eq, tailZ])!, solve([o.planes[j].eq, o.planes[after].eq, tailZ])!]);
    }
    const remaining = [...segments], poly = [remaining[0][0]], first = remaining.shift()!;
    let current = first[1];
    while (dist(current, poly[0]) > 1e-5) {
      poly.push(current);
      const k = remaining.findIndex(s => dist(s[0], current) < 1e-5 || dist(s[1], current) < 1e-5);
      assert.ok(k >= 0, `${name} P${i + 1}: independent face closes`);
      const s = remaining.splice(k, 1)[0]; current = dist(s[0], current) < 1e-5 ? s[1] : s[0];
    }
    assert.equal(remaining.length, 0); faces.set(i, poly);
  }
  for (const member of model.geom.members.filter(m => m.plane && m.centre !== undefined)) {
    const pindex = Number(member.plane!.slice(1)) - 1, pl = o.planes[pindex], v = member.centre!, poly = faces.get(pindex)!;
    const station = { n: pl.along, w: dot(pl.along, pl.a) + v };
    const intersections: V[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], edge = minus(b, a), n = unit(cross(edge, [0, 0, 1]));
      const q = solve([pl.eq, station, { n, w: dot(n, a) }]);
      if (q && dot(minus(q, a), edge) >= -1e-5 && dot(minus(q, b), edge) <= 1e-5) intersections.push(q);
    }
    intersections.sort((a, b) => dot(pl.axis, a) - dot(pl.axis, b));
    const endPoints = member.cutting!.setout_ends;
    const lo = intersections.find(q => dist(q, endPoints[0]) < 0.1), hi = intersections.find(q => dist(q, endPoints[1]) < 0.1);
    assert.ok(lo && hi, `${name} ${member.id}: both ends independently on the face`);
    const centre = lo.map((x, i) => (x + hi[i]) / 2) as V;
    const bounds: Equation[] = [station, { n: pl.along.map(x => -x) as V, w: -station.w + th / 2 }];
    bounds[0] = { n: pl.along, w: station.w + th / 2 };
    // Underside passes through the inside edge of the seat at plate level. The top is D normal to it.
    const inner = pl.a.map((x, i) => x + pl.up[i] * seat) as V;
    const bottomW = dot(pl.eq.n, inner), topW = bottomW + D;
    bounds.push({ n: pl.eq.n, w: topW }, { n: pl.eq.n.map(x => -x) as V, w: -bottomW });
    const addEnd = (q: V, end: "low" | "high") => {
      if (end === "low" && Math.abs(q[2] - (plate - eave * Math.tan(pitch * rad))) < 0.01) {
        const n = pl.up.map(x => -x) as V; bounds.push({ n, w: dot(n, pl.a) + eave }); return;
      }
      if (member.kind === "crown_rafter") {
        const n: V = [...pl.up]; bounds.push({ n, w: dot(n, q) - th / 2 }); return;
      }
      // A rafter square to a ridge at its end, on one of that ridge's two planes, is set first: it butts the ridge's
      // side alone, and the hips are cut to it (as to the crown).
      const ridgeEnd = ext.find(l => l.kind === "ridge" && l.pair.includes(pindex) && (dist(l.a, q) < 1e-4 || dist(l.b, q) < 1e-4));
      if (end === "high" && ridgeEnd) {
        const axis = unit(minus(ridgeEnd.b, ridgeEnd.a)), across = unit(cross(axis, [0, 0, 1])), sign = Math.sign(dot(minus(centre, ridgeEnd.a), across)), n = across.map(v => -sign * v) as V;
        bounds.push({ n, w: dot(n, ridgeEnd.a) - ridgeTh / 2 }); return;
      }
      const cap = ext.find(l => l.kind === "ridge" && !l.pair.includes(pindex) && (dist(l.a, q) < 1e-4 || dist(l.b, q) < 1e-4) && Math.abs(dot(unit(minus(l.b, l.a)), pl.up)) > 0.999);
      if (cap) {
        const sign = Math.sign(dot(minus(centre, q), pl.up)), n = pl.up.map(v => -sign * v) as V;
        bounds.push({ n, w: dot(n, q) - th / 2 }); return;
      }
      for (const l of ext.filter(l => l.pair.includes(pindex))) {
        const axis = unit(minus(l.b, l.a)), across = unit(cross(axis, [0, 0, 1]));
        const project = dot(minus(q, l.a), axis), len = dist(l.a, l.b), offset = dot(minus(q, l.a), across);
        if (project < -th || project > len + th || Math.abs(offset) > th + 0.01) continue;
        const sign = Math.sign(dot(minus(centre, l.a), across)), n = across.map(v => -sign * v) as V;
        bounds.push({ n, w: dot(n, l.a) - (l.kind === "ridge" ? ridgeTh : diagonalTh) / 2 });
      }
    };
    addEnd(lo, "low"); addEnd(hi, "high");
    const verts = member.cutting!.birdsmouth ? [
      ...vertices([...bounds, { n: pl.up, w: dot(pl.up, pl.a) }]),
      ...vertices([...bounds, { n: [0, 0, -1], w: -plate }]),
    ] : vertices(bounds);
    assert.ok(verts.length >= 4, "independent board has a solid");
    const positions = verts.map(q => dot(pl.axis, q)), length = Math.max(...positions) - Math.min(...positions);
    near(member.length, length, `${name} ${member.id}: independent solid length`);
    // All independently found vertices stay inside the face in plan (half a member width at a crown is allowed).
    if (member.kind !== "crown_rafter") for (const q of verts) assert.ok(pointIn(poly, q) || poly.some(a => Math.hypot(a[0] - q[0], a[1] - q[1]) < 0.1) || intersections.some(a => Math.hypot(a[0] - q[0], a[1] - q[1]) < th), `${member.id}: independent board inside face`);
  }
  // Structural boards use a separate numeric solid too. Joint names select the adjoining members, while every
  // joint plane is rebuilt from the independent centre-line graph and the caller's section widths.
  for (const member of model.geom.members.filter(m => !m.plane)) {
    const l = o.lines.find(l => l.id === member.id)!;
    const axis = unit(minus(l.b, l.a)), horizontal = unit([axis[0], axis[1], 0]), across = unit(cross([0, 0, 1], horizontal));
    const up = unit(cross(axis, across));
    const pl = o.planes[l.pair[0]], inner = pl.a.map((x, i) => x + pl.up[i] * seat) as V;
    const hap = (dot(pl.eq.n, inner) + D - pl.eq.w) / pl.eq.n[2];
    const drop = l.kind === "hip" ? (() => {
      const atSide = l.a.map((x, i) => x + across[i] * diagonalTh / 2) as V;
      const zs = l.pair.map(i => (o.planes[i].eq.w - o.planes[i].eq.n[0] * atSide[0] - o.planes[i].eq.n[1] * atSide[1]) / o.planes[i].eq.n[2]);
      return l.a[2] - Math.min(...zs);
    })() : 0;
    const ridgeLower = l.kind === "ridge" ? (() => {
      const side = l.a.map((x, i) => x + across[i] * ridgeTh / 2) as V;
      return l.a[2] - (pl.eq.w - pl.eq.n[0] * side[0] - pl.eq.n[1] * side[1]) / pl.eq.n[2];
    })() : 0;
    const topPoint = l.a.map((v, i) => v + (i === 2 ? hap - drop - ridgeLower : 0)) as V;
    const topW = dot(up, topPoint), width = l.kind === "ridge" ? ridgeTh : diagonalTh;
    const bounds: Equation[] = [
      { n: across, w: dot(across, l.a) + width / 2 }, { n: across.map(x => -x) as V, w: -dot(across, l.a) + width / 2 },
      { n: up, w: topW }, { n: up.map(x => -x) as V, w: -topW + 190 },
    ];
    if (l.kind === "ridge") {
      bounds.push({ n: horizontal.map(x => -x) as V, w: -dot(horizontal, l.a) + th / 2 }, { n: horizontal, w: dot(horizontal, l.b) + th / 2 });
    }
    for (const id of member.cutting!.meets) {
      if (id.startsWith("tail-")) {
        const i = Number(id.slice(6)) - 1, n = o.planes[i].up.map(x => -x) as V;
        bounds.push({ n, w: dot(n, o.planes[i].a) + eave }); continue;
      }
      const hostLine = o.lines.find(l => l.id === id);
      let hostDir: V, hostA: V, hostB: V, hostWidth: number;
      if (hostLine) { hostDir = unit([hostLine.b[0] - hostLine.a[0], hostLine.b[1] - hostLine.a[1], 0]); hostA = hostLine.a; hostB = hostLine.b; hostWidth = hostLine.kind === "ridge" ? ridgeTh : diagonalTh; }
      else {
        const crown = model.geom.members.find(m => m.id === id)!;
        const pp = o.planes[Number(crown.plane!.slice(1)) - 1];
        hostDir = pp.up; hostA = pp.a.map((x, i) => x + pp.along[i] * crown.centre!) as V;
        hostB = o.lines.flatMap(l => [l.a, l.b]).find(q => Math.abs(dot(minus(q, hostA), pp.along)) < 0.01 && dot(minus(q, hostA), pp.up) > 0)!;
        hostWidth = th;
      }
      const corner = dist(l.a, hostA) < 0.01 || dist(l.a, hostB) < 0.01 ? l.a : l.b;
      const away = minus(corner === l.a ? l.b : l.a, corner), side = unit(cross([0, 0, 1], hostDir));
      const sign = Math.sign(dot(side, away)), n = side.map(x => -sign * x) as V;
      assert.ok(sign, "diagonal approaches a host side"); bounds.push({ n, w: dot(n, hostA) - hostWidth / 2 });
    }
    const verts = member.cutting!.birdsmouth ? [...vertices([...bounds, { n: horizontal, w: dot(horizontal, l.a) }]), ...vertices([...bounds, { n: [0, 0, -1], w: -plate }])] : vertices(bounds);
    assert.ok(verts.length >= 4, `${name} ${member.id}: independent structural solid`);
    const along = verts.map(q => dot(axis, q)), overall = Math.max(...along) - Math.min(...along);
    near(member.length, overall, `${name} ${member.id}: independent finished structural length`);
    const top = verts.filter(q => Math.abs(dot(up, q) - topW) < 1e-5).map(q => dot(axis, q));
    near(member.cutting!.top_edge_mm, Math.max(...top) - Math.min(...top), `${member.id}: top edge`);
  }
  const built = buildModel(model.payload);
  const pl = o.planes[0], inner = pl.a.map((v, i) => v + pl.up[i] * seat) as V;
  const hap = (dot(pl.eq.n, inner) + D - pl.eq.w) / pl.eq.n[2];
  const onBoundary = (poly: V[], q: V) => poly.some((a, i) => {
    const b = poly[(i + 1) % poly.length], dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
    return Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) < 0.001 * len && (q[0] - a[0]) * dx + (q[1] - a[1]) * dy >= -0.001 && (q[0] - b[0]) * dx + (q[1] - b[1]) * dy <= 0.001;
  });
  for (const part of built.parts) for (const poly of part.polys) {
    // Split every solid face at the independent roof boundaries. A linear face minus a piecewise linear roof
    // reaches its maximum at a face vertex, an edge/boundary crossing, or a roof node within the face.
    const centre = poly.v.reduce((s, v) => s.map((x, i) => x + v[i] / poly.v.length) as V, [0, 0, 0] as V);
    const samples = [...poly.v, centre];
    for (let i = 0; i < poly.v.length; i++) {
      const a = poly.v[i], b = poly.v[(i + 1) % poly.v.length], d = minus(b, a), times = [0, 1];
      for (const roofPoly of faces.values()) for (let j = 0; j < roofPoly.length; j++) {
        const r = roofPoly[j], s = roofPoly[(j + 1) % roofPoly.length], e = minus(s, r), det = d[0] * e[1] - d[1] * e[0];
        if (Math.abs(det) < 1e-8) continue;
        const t = ((r[0] - a[0]) * e[1] - (r[1] - a[1]) * e[0]) / det;
        const u = ((r[0] - a[0]) * d[1] - (r[1] - a[1]) * d[0]) / det;
        if (t > 0 && t < 1 && u >= 0 && u <= 1) times.push(t);
      }
      times.sort((a, b) => a - b);
      for (let j = 0; j < times.length; j++) {
        samples.push(a.map((v, k) => v + d[k] * times[j]) as V);
        if (j) samples.push(a.map((v, k) => v + d[k] * (times[j] + times[j - 1]) / 2) as V);
      }
    }
    if (Math.abs(poly.p.n[2]) > 1e-6) for (const roofPoly of faces.values()) for (const r of roofPoly) {
      const q: V = [r[0], r[1], (poly.p.w - poly.p.n[0] * r[0] - poly.p.n[1] * r[1]) / poly.p.n[2]];
      if (pointIn(poly.v, q) || onBoundary(poly.v, q)) samples.push(q);
    }
    for (const q of samples) {
      const face = [...faces].find(([, polygon]) => pointIn(polygon, q) || onBoundary(polygon, q));
      assert.ok(face, `${name} ${part.id}: solid stays within roof outline`);
      const eq = o.planes[face[0]].eq, roofZ = (eq.w - eq.n[0] * q[0] - eq.n[1] * q[1]) / eq.n[2] + hap;
      assert.ok(q[2] <= roofZ + 0.1, `${name} ${part.id}: solid stays below roof plane by ${roofZ - q[2]}`);
    }
  }
}

for (const [name, points] of Object.entries(roofs)) {
  numericRafters(name, points);
  const m = made[name];
  assert.equal(modelProblem(m.payload), null, name);
  assert.ok(m.payload.parts.length <= MAX_ROOF_PARTS);
  const built = buildModel(m.payload), checked = checkModel(m.payload, built);
  assert.deepEqual(checked.errors, [], name); assert.deepEqual(checked.floating, [], name); assert.deepEqual(checked.cuts, [], name);
  // Use real solid faces for contact, including both ends of a cripple, not centre-line distances or boxes.
  for (const mb of m.geom.members.filter(m => ["creeper", "valley_creeper", "cripple_creeper"].includes(m.kind))) {
    const part = built.parts.find(p => p.id === mb.id)!;
    const against = mb.cutting!.meets.filter(id => /^(hip|valley)-/.test(id));
    assert.ok(against.length, `${name} ${mb.id} has a hip or valley end`);
    for (const id of against) assert.ok((contactOf(part.polys, built.parts.find(p => p.id === id)!.polys)?.area ?? 0) > 1, `${name} ${mb.id} touches ${id}`);
  }
  assert.deepEqual(make(input(points)).payload, m.payload, `${name}: exact rebuild`);
  const families = new Map<string, typeof m.geom.members>();
  for (const mb of m.geom.members.filter(m => ["creeper", "valley_creeper", "cripple_creeper"].includes(m.kind))) {
    const key = [mb.plane, mb.kind, Boolean(mb.cutting!.birdsmouth), [...mb.cutting!.meets].sort().join("/")].join("|");
    families.set(key, [...(families.get(key) ?? []), mb]);
  }
  for (const family of families.values()) {
    family.sort((a, b) => a.centre! - b.centre!);
    for (let i = 1; i < family.length; i++) {
      const a = family[i - 1], b = family[i];
      near(Math.abs(b.length - a.length), a.cutting!.neighbour_difference_mm! * (b.centre! - a.centre!) / 600, `${name}: actual neighbouring creeper lengths`);
    }
  }
  const steeper = make(input(points, { pitch: 30 }));
  assert.deepEqual(steeper.payload.parts.map(p => p.id), m.payload.parts.map(p => p.id), `${name}: ids survive pitch`);
  console.log(`${name}: ${m.payload.parts.length} parts; every ridge, hip, valley and rafter checked within 0.1 mm; no solid clashes; every creeper touches`);
}

// Either winding gives the same skeleton; centres are measured from the supplied edges' starts.
const reversed = make(input([...roofs.narrowL].reverse()));
const lengthList = (m: RoofMade) => m.geom.skeleton!.lines.map(l => l.length).sort((a, b) => a - b);
lengthList(reversed).forEach((l, i) => near(l, lengthList(made.narrowL)[i], "reverse winding skeleton"));
assert.deepEqual(checkModel(reversed.payload).errors, []);
const phi = 0.37, rotatedPoints = roofs.rectangle.map(([x, y]): Q => [1000 + x * Math.cos(phi) - y * Math.sin(phi), 2000 + x * Math.sin(phi) + y * Math.cos(phi)]);
const rotated = make(input(rotatedPoints));
assert.deepEqual(checkModel(rotated.payload).errors, []);
near(rotated.geom.members.reduce((s, m) => s + m.length, 0), made.rectangle.geom.members.reduce((s, m) => s + m.length, 0), "rotated total");
for (const options of [{ eave_overhang: 0 }, { tail_cut: "square" }]) {
  const variant = make(input(roofs.rectangle, options));
  const checked = checkModel(variant.payload);
  assert.deepEqual(checked.errors, []); assert.deepEqual(checked.floating, []); assert.deepEqual(checked.cuts, []);
}

// Actual supporting walls and every roof vertex undergo the same rigid 37-degree turn.
const angle37 = 37 * rad, c37 = Math.cos(angle37), s37 = Math.sin(angle37);
const turnPlan = ([x, y]: Q): Q => [1200 + x * c37 - y * s37, 2300 + x * s37 + y * c37];
const wallSpecs = [{ at: [0, 0], length: 9000, angle: 0 }, { at: [0, 5910], length: 9000, angle: 0 }, { at: [90, 90], length: 5820, angle: 90 }, { at: [9000, 90], length: 5820, angle: 90 }];
const supportPieces = wallSpecs.map((spec, i) => {
  const wall = makeWallFrame({ tag: `W${i + 1}`, length: spec.length, height: plate, studs: [90, 45], spacing: 600, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } });
  assert.ok(!("error" in wall));
  const a = spec.angle * rad, ca = Math.cos(a), sa = Math.sin(a);
  const corners = [[0, 0], [spec.length, 0], [spec.length, seat], [0, seat]].map(([x, y]) => turnPlan([spec.at[0] + x * ca - y * sa, spec.at[1] + x * sa + y * ca]));
  return { name: `W${i + 1}`, item: `sample-wall-${i + 1}`, title: `Sample wall ${i + 1}`, at: [Math.min(...corners.map(q => q[0])), Math.min(...corners.map(q => q[1])), 0] as V, turn: spec.angle + 37, ...pieceParts(wall.payload, String(i + 1))! };
});
const supports = buildModel(assemble(supportPieces).payload);
const turned37 = make(input(roofs.rectangle.map(turnPlan), { kind: "hip" }));
const unturnedSolids = buildModel(made.rectangle.payload), turnedSolids = buildModel(turned37.payload);
for (const original of unturnedSolids.parts) {
  const turned = turnedSolids.parts.find(p => p.id === original.id)!;
  const expected = original.polys.flatMap(p => p.v).map(v => [...turnPlan([v[0], v[1]]), v[2]] as V);
  const actual = turned.polys.flatMap(p => p.v);
  for (const v of expected) assert.ok(Math.min(...actual.map(q => dist(v, q))) < 0.05, `${original.id}: exact rigid placement`);
}
let checkedHeels = 0;
for (const member of turned37.geom.members.filter(m => m.plane && m.cutting!.birdsmouth)) {
  const bird = member.profile!.birds[0], solid = turnedSolids.parts.find(p => p.id === member.id)!;
  const heel = apply(solid.frame, [bird.heel[0], member.size[1] / 2, bird.heel[1]]);
  const plateFaces = supports.parts.flatMap(p => p.polys).filter(p => p.p.n[2] > 0.999999 && p.v.every(v => Math.abs(v[2] - plate) < 0.01));
  assert.ok(plateFaces.some(face => face.v.every((a, i) => {
    const b = face.v[(i + 1) % face.v.length];
    return ((b[0] - a[0]) * (heel[1] - a[1]) - (b[1] - a[1]) * (heel[0] - a[0])) / dist(a, b) >= -0.05;
  })), `${member.id}: heel lies on an actual turned wall plate`);
  checkedHeels++;
}
assert.ok(checkedHeels > 20);
assert.deepEqual(checkModel(turned37.payload).errors, []);

// A flush L is built: its valley's foot sits on the plates' inside corner (the fourth review's case above). Flush
// hip and valley roofs: retained heels report the actual timber over their own plates.
for (const [kind, points] of [["hip", roofs.rectangle], ["hip-and-valley", roofs.narrowL]] as const) {
  const flush = make(input(points, { kind, eave_overhang: 0 }));
  const solids = buildModel(flush.payload);
  let checkedBirds = 0;
  for (const member of flush.geom.members) {
    const bird = member.cutting!.birdsmouth;
    if (!bird || bird.heel_removed) continue;
    const expected = 140 / cos - seat * tan - member.cutting!.drop_mm;
    const reported = bird.height_above_plate_mm;
    assert.equal(typeof reported, "number", `${member.id}: height is included in cutting facts`);
    near(reported!, expected, `${member.id}: remaining plumb timber`, 0.001);
    if (member.plane) {
      const solid = solids.parts.find(p => p.id === member.id)!;
      const heel = apply(solid.frame, [member.profile!.birds[0].heel[0], member.size[1] / 2, member.profile!.birds[0].heel[1]]);
      const pl = flush.geom.planes.find(p => p.id === member.plane)!;
      const atHeel = solid.polys.flatMap(p => p.v).filter(v => Math.abs((v[0] - heel[0]) * pl.up[0] + (v[1] - heel[1]) * pl.up[1]) < 0.01);
      near(Math.max(...atHeel.map(v => v[2])) - plate, expected, `${member.id}: flush solid agrees`, 0.01);
    }
    checkedBirds++;
  }
  assert.ok(checkedBirds > 20);
  assert.deepEqual(checkModel(flush.payload).errors, []);
  if (kind === "hip-and-valley") {
    // (a rafter at the inside corner itself: set out from that corner, as the default set-out has none there; with
    // no eave and with the usual one)
    for (const eave_overhang of [0, eave]) {
      const corner = make(fromCorner(input(points, { eave_overhang }))).facts.cutting!.find(c => c.id === "P4-r0")!;
      assert.equal(corner.kind, "valley_creeper");
      assert.ok(corner.meets.includes("valley-P3-P4"), "the flush corner still butts the valley");
      assert.equal(corner.birdsmouth!.heel_removed, true);
      assert.equal(corner.birdsmouth!.height_above_plate_mm, undefined, "no height at a heel removed by the valley cut");
      near(corner.birdsmouth!.remaining_seat_mm, seat - diagonalTh / Math.SQRT2, `flush corner remaining seat, eave ${eave_overhang}`, 0.001);
    }
  }
}
const unsupportedStuds = makeRoofFrame(input(roofs.rectangle, { kind: "hip", gable_studs: { size: [90, 45], spacing: 600 } }));
assert.ok("error" in unsupportedStuds);
assert.equal(unsupportedStuds.error, "H1: gable studs on hip roofs aren't built yet.");
const square = make({ ...common, kind: "hip", outline: { length: 6000, width: 6000 }, ridge: undefined, valley: undefined });
assert.equal(square.geom.skeleton!.lines.filter(l => l.kind === "ridge").length, 0);
assert.equal(square.facts.members.Hip, 4);
assert.deepEqual(checkModel(square.payload).errors, []);

// Refusals, all missing sizes once, caller sizes over style sizes, stable overrides.
const error = (more: Record<string, unknown>) => { const m = makeRoofFrame(input(roofs.narrowL, more)); assert.ok("error" in m); return m as { error: string; missing?: string[] }; };
assert.equal(error({ pitch: undefined, rafters: undefined, ridge: undefined, hip: undefined, valley: undefined }).missing?.join("; "), ["the pitch", "the rafters' size", "the rafter spacing", "the ridge's size", "the hips' size", "the valleys' size"].join("; "));
for (const [more, message] of [[{ pitches: [25, 30] }, `pitches isn't how a hip roof takes unequal pitches: give each outline edge whose plane is at another pitch its own pitch (an edge given as { "kind": "eave", "pitch": 35 }); pitch is the pitch of the edges that give none`], [{ plate_heights: [2700, 2800] }, `plate_heights isn't how a hip roof takes different heights: give each outline edge whose plate is at another height its own plate_height (an edge given as { "kind": "eave", "plate_height": 2435 }); plate_height is the height of the edges that give none`], [{ dormers: true }, "dormers aren't built yet"], [{ outline: { points: [[0, 0], [9000, 0], [9000.05, 6000], [0, 6000]], edges: Array(4).fill("eave") } }, "corner 2 is 0.00048 degrees off a right angle: give it right-angled if its walls are square, or 0.5 degrees off at least"]] as const) assert.equal(error(more).error, `H1: ${message}.`);
// (a corner that isn't a right angle is built since roof-angled.ts: roof-angled.test.ts; this trapezoid was refused before)
assert.ok(!("error" in makeRoofFrame(input(roofs.narrowL, { outline: { points: [[0, 0], [9000, 0], [8000, 6000], [0, 6000]], edges: Array(4).fill("eave") } }))), "a trapezoid is built");
// (unequal pitches are built since roof-angled.ts, every eave at one height: roof-angled.test.ts; one overhang at two pitches is refused, saying the overhangs that would do)
assert.equal(error({ outline: { points: roofs.narrowL, edges: roofs.narrowL.map((_, i) => ({ kind: "eave", pitch: i ? 25 : 30 })) } }).error, "H1: with unequal pitches every eave is at one height so far (each edge's overhang times the tangent of its pitch the same all round): with edge 1's overhang of 450 at 30 degrees, give edges 2, 3, 4, 5 and 6 (25 degrees) an overhang of 557.2.");
// (an edge's own plate height is built now: roof-plate-heights.test.ts)
assert.ok(!("error" in makeRoofFrame(input(roofs.narrowL, { outline: { points: roofs.narrowL, edges: roofs.narrowL.map((_, i) => ({ kind: "eave", plate_height: i ? 2700 : 2800 })) } }))), "an edge's own plate height is built");
const overridden = make(input(roofs.rectangle, { overrides: [{ do: "move", member: "P1-r4200", by: 100 }, { do: "double", member: "P1-r4800" }, { do: "remove", member: "P2-r600" }, { do: "add", plane: "P1", at: 3900 }] }));
assert.deepEqual(overridden.facts.overrides!.map(o => o.result), Array(4).fill("done"));
assert.equal(overridden.facts.rafter_centres_mm["P1-r4200"], 4300);
assert.deepEqual(make(overridden.payload.made_by!.params).payload, overridden.payload);
assert.deepEqual(checkModel(overridden.payload).errors, []);
console.log("hip roof hand sums, numeric plane intersections, independent solid lengths, contacts, rebuilds and refusals passed");

// Each regression has an independent plan or volume sum. Collect failures so a run against the old source
// demonstrates every fault, rather than stopping at the first one.
const solidOverlap = (m: RoofMade, a: string, b: string) => {
  const solids = buildModel(m.payload);
  return volumeOf(intersect(solids.parts.find(p => p.id === a)!.polys, solids.parts.find(p => p.id === b)!.polys));
};
const wideT: Q[] = [[0, 0], [10000, 0], [10000, 6000], [8000, 6000], [8000, 11000], [2000, 11000], [2000, 6000], [0, 6000]];
const narrowT: Q[] = [[0, 0], [10000, 0], [10000, 6000], [7000, 6000], [7000, 11000], [3000, 11000], [3000, 6000], [0, 6000]];
const largeSections = { rafters: { size: [190, 45], spacing: 450 }, ridge: { size: [240, 45] }, hip: { size: [240, 45] }, valley: { size: [240, 45] } };
const regressions: [string, () => void][] = [
  ["extended stock cannot reverse the end fitted to a host", () => {
    // Middle ridge set-out is y=4000..10000; a 15524 extension reaches
    // y=-11524. At 5 degrees the 1000 run difference gives only 87.488664
    // height difference, so the cap intersects the 240-deep main ridge.
    // That contact at y=3000 is below the LOW node, regardless of stock midpoint.
    near(1000 * Math.tan(5 * rad), 87.488664, "low-pitch ridge difference", 0.000001);
    const m = make(input(multiRecess.comb, { ...largeSections, pitch: 5, rafters: { size: [190, 70], spacing: 1500 }, ridge: { size: [240, 19] }, compound_cap_extension_mm: 15524 }));
    const built = buildModel(m.payload), ridge = built.parts.find(p => p.id === "ridge-P6-P8")!;
    assert.ok(ridge.bbox.min[1] < 4000 && ridge.bbox.max[1] >= 10000, "retain the full 6000 set-out arm");
    assertRoofEnvelope(m, built, "extended stock end identity");
    assertEndContacts(m, built, "extended stock end identity");
  }],
  ["valley cheek tails stop at the full-width eave boundary", () => {
    // P3 station 8100 has x=11364-8100=3264, near cheek x=3264-70/2=3229.
    // Valley near side x+y=3404.5+5634-35/sqrt(2), so the old cheek
    // reached y=5784.751263, past the 5634+150=5784 eave by 0.751263.
    near(3404.5 + 5634 - 35 / Math.SQRT2 - 3229 - 5784, 0.751263, "old eave overrun", 0.000001);
    const points: Q[] = [[0, 0], [11364, 0], [11364, 5634], [7959.5, 5634], [7959.5, 10641], [3404.5, 10641], [3404.5, 5634], [0, 5634]];
    for (const tail of ["plumb", "square"]) {
      const m = make(input(points, { ...largeSections, pitch: 17.531308410689235, outline: { points, edges: points.map((_, j) => j === 7 ? "gable" : "eave") }, rafters: { size: [190, 70], spacing: 450, set_out: "corner" }, ridge: { size: [240, 19] }, hip: { size: [240, 35] }, valley: { size: [240, 35] }, eave_overhang: 150, tail_cut: tail, compound_cap_extension_mm: 100 }));
      const built = buildModel(m.payload);
      near(built.parts.find(p => p.id === "P3-r8100")!.bbox.max[1], 5784, "finished cheek at eave", 0.001);
      assert.equal(m.facts.cutting!.find(c => c.id === "P3-r8100")!.tail, `${tail} tail with a member cheek cut`);
      assertRoofEnvelope(m, built, "valley cheek eave");
      assertEndContacts(m, built, "valley cheek eave");
    }
  }],
  ["extended compound caps follow remote finite roof faces", () => {
    // Middle wing ridge is at x=10000 with top run 4000/2-19/2=1990.5.
    // A 5000 extension from y=4000 reaches -1000. At y=0 the old
    // horizontal cap exceeds the front plane by 1990.5*tan(25)=928.185394.
    near(1990.5 * tan, 928.185393, "old remote cap excess", 0.001);
    for (const cap of [100, 1000, 5000, 10000, 30000]) {
      const m = make(input(multiRecess.comb, { ...largeSections, rafters: { size: [190, 70], spacing: 1500 }, ridge: { size: [240, 19] }, compound_cap_extension_mm: cap }));
      const built = buildModel(m.payload);
      assertRoofEnvelope(m, built, `extended cap ${cap}`);
      assertEndContacts(m, built, `extended cap ${cap}`);
      if (cap >= 5000) assert.ok(m.facts.cutting!.find(c => c.id === "ridge-P6-P8")!.roof_plane_cuts?.some(c => c.plane === "P1"));
    }
  }],
  ["wide ridge hips retain finite end contact", () => {
    // Infinite side cut: x<=3000-140/2+45/sqrt(2)=2961.819805.
    // Finite ridge starts at 3000-45/2=2977.5: the old gap is 15.680195.
    near(2977.5 - (2930 + 45 / Math.SQRT2), 15.680195, "old wide-ridge gap", 0.000001);
    for (const width of [90, 140, 190]) {
      const m = make(input(roofs.rectangle, { ...largeSections, ridge: { size: [240, width] } })), built = buildModel(m.payload);
      assertRoofEnvelope(m, built, "wide ridge");
      for (const cut of m.facts.cutting!.filter(c => c.kind === "hip")) {
        const solid = built.parts.find(p => p.id === cut.id)!, axis = unit(minus(cut.setout_ends[1], cut.setout_ends[0]));
        assert.ok(built.parts.some(p => p !== solid && contactOf(solid.polys, p.polys)?.faces.some(f => dot(axis, f.n) > 1e-6)), `${cut.id}: finite high end contact`);
      }
    }
  }],
  ["finite widths stop at stationary gables", () => {
    // Node x=5000 is inside a gable at 5001, but the old 45-wide hip
    // reached 5000-22.5+45/sqrt(2)=5009.319805, an 8.319805 overrun.
    near(5000 - 22.5 + 45 / Math.SQRT2 - 5001, 8.319805, "old gable overrun", 0.000001);
    for (const length of [5000.1, 5001, 5005, 5009, 5010]) for (const reverse of [false, true]) {
      const points: Q[] = [[0, 0], [length, 0], [length, 10000], [0, 10000]];
      const ps = reverse ? [...points].reverse() : points;
      const edges = ps.map((q, i) => q[0] === length && ps[(i + 1) % ps.length][0] === length ? "gable" : "eave");
      const m = make(input(ps, { ...largeSections, outline: { points: ps, edges } })), built = buildModel(m.payload);
      for (const solid of built.parts) assert.ok(solid.bbox.max[0] <= length + 0.001, `${solid.id}: stationary gable`);
      assertRoofEnvelope(m, built, "gable width");
    }
  }],
  ["crowns are clipped to adjoining convex roof faces", () => {
    // Corner (3000-70/2,3000-45/2): old top exceeded the west
    // slope by (70-45)/2*tan(25)=5.828846. Both sides need the trim.
    near((70 - 45) / 2 * tan, 5.828846, "old crown excess", 0.000001);
    for (const points of [roofs.equalL, [...roofs.equalL].reverse()]) {
      const m = make(input(points, { ...largeSections, rafters: { size: [190, 70], spacing: 600 } })), built = buildModel(m.payload);
      assertRoofEnvelope(m, built, "wide crown");
      assert.ok(m.facts.cutting!.some(c => c.kind === "crown_rafter" && c.roof_plane_cuts?.length));
    }
  }],
  ["valleys stop at finite third convex roof faces", () => {
    // At (2009.5,4000+9.5-70/sqrt(2)), square-top run is
    // ((4000-x)+(6000-y))/2. Its excess over west run x is
    // (70/(2*sqrt(2))-19)*tan(25)=2.680680.
    near((70 / (2 * Math.SQRT2) - 19) * tan, 2.680680, "old valley excess", 0.000001);
    for (const points of [roofs.narrowL, [...roofs.narrowL].reverse()]) {
      const m = make(input(points, { ...largeSections, ridge: { size: [240, 19] }, valley: { size: [240, 70] } })), built = buildModel(m.payload);
      assertRoofEnvelope(m, built, "wide valley third face");
      assert.ok(m.facts.cutting!.find(c => c.kind === "valley")!.roof_plane_cuts?.length);
    }
  }],
  ["L partitions and finished solids survive arbitrary rigid turns", () => {
    // Rotation preserves x^2+y^2 because cos(a)^2+sin(a)^2=1.
    // Main ridge=12000-6000=6000; broken hip=1000*sqrt(2+tan(25)^2).
    const spec = { ...largeSections, rafters: { size: [190, 45], spacing: 600 } };
    const original = make(input(roofs.narrowL, spec));
    assert.equal(original.facts.parts, 87);
    for (const degrees of [37, 45]) for (const offset of [[0, 0], [700, -900]]) {
      const angle = degrees * rad, ca = Math.cos(angle), sa = Math.sin(angle);
      const points = roofs.narrowL.map(([x, y]): Q => [x * ca - y * sa + offset[0], x * sa + y * ca + offset[1]]);
      const m = make(input(points, spec));
      assert.equal(m.facts.parts, original.facts.parts);
      assert.ok(m.geom.faces!.faces.every(f => Math.abs(f.points.reduce((sum, a, i) => { const b = f.points[(i + 1) % f.points.length]; return sum + a[0] * b[1] - a[1] * b[0]; }, 0)) > 1e-6));
      for (const cut of original.facts.cutting!) near(m.facts.cutting!.find(c => c.id === cut.id)!.length_mm, cut.length_mm, `turned ${cut.id}`, 0.001);
      near(m.geom.skeleton!.lines.find(l => l.kind === "hip" && l.a[2] > plate + 1)!.length, 1000 * Math.sqrt(2 + tan ** 2), "turned broken hip", 0.001);
      const turned = buildModel(m.payload);
      for (const part of buildModel(original.payload).parts) {
        const actual = turned.parts.find(p => p.id === part.id)!.polys.flatMap(p => p.v);
        for (const v of part.polys.flatMap(p => p.v)) {
          const expected: V = [v[0] * ca - v[1] * sa + offset[0], v[0] * sa + v[1] * ca + offset[1], v[2]];
          assert.ok(actual.some(q => dist(q, expected) < 0.001), `turned ${part.id}: rigid finished solid`);
        }
      }
    }
  }],
  ["interior ridge crossings require split assembly", () => {
    // Four 4000-wide arms meet at (6000,6000). The east ridge must cover
    // 6022.5..10022.5: 10022.5-6022.5=4000. One half-space loses that entire arm.
    const points: Q[] = [[4000, 0], [8000, 0], [8000, 4000], [12000, 4000], [12000, 8000], [8000, 8000], [8000, 12000], [4000, 12000], [4000, 8000], [0, 8000], [0, 4000], [4000, 4000]];
    for (const ps of [points, [...points].reverse(), [...points.slice(4), ...points.slice(0, 4)]]) {
      const m = makeRoofFrame(input(ps, largeSections));
      assert.ok("error" in m && /interior ridge crossing.*split.*assembly/.test(m.error));
    }
  }],
  ["collinear hips meet the finished apex cap", () => {
    // Apex=(3000,3000), projection (y-x)/sqrt(2)=0. The old stock extends
    // 2*45=90 beyond the cap, shortening the incoming hip by 90/cos(beta)=94.766257.
    // Correct overall=3450*sqrt(2)/cos(beta)+240*tan(beta)=5216.557861;
    // the perpendicular apex cap has no oblique cheek extension.
    near(90 / Math.cos(hipPitch), 94.766257, "old apex shortfall", 0.000001);
    for (const points of [[[0, 0], [6000, 0], [6000, 6000], [0, 6000]] as Q[], [[0, 6000], [6000, 6000], [6000, 0], [0, 0]] as Q[]]) {
      const m = make(input(points, { ...largeSections, rafters: { size: [190, 45], spacing: 600 } }));
      const solids = buildModel(m.payload);
      const incoming = m.facts.cutting!.filter(q => q.kind === "hip" && q.meets.some(id => id.startsWith("hip-")));
      assert.ok(incoming.length);
      for (const cut of incoming) {
        const solid = solids.parts.find(q => q.id === cut.id)!;
        for (const id of cut.meets.filter(id => id.startsWith("hip-"))) {
          const host = solids.parts.find(q => q.id === id)!;
          assert.ok((contactOf(solid.polys, host.polys)?.area ?? 0) > 1, `${cut.id} touches finished ${id}`);
        }
      }
      near(m.facts.cutting!.find(q => q.id === "hip-P3-P4")!.length_mm, 3450 * Math.SQRT2 / Math.cos(hipPitch) + 240 * Math.tan(hipPitch), "finished opposite hip", 0.001);
    }
  }],
  ["stationary gables cannot truncate unsupported faces or diagonals", () => {
    // At length=3000, width=10000, the side slopes need 5000 run to meet;
    // the end slope instead hits x=3000. Old high=3000+3*45=3135,
    // excess=135/cos(25)=148.956019; plumb length=3450/cos(25)+190*tan(25).
    near(135 / cos, 148.956019, "old gable overlength", 0.000001);
    near(3450 / cos + 190 * tan, 3895.252275, "boundary length", 0.000001);
    for (const length of [3000, 4999, 5000]) {
      const m = makeRoofFrame({ ...common, ...largeSections, kind: "hip", outline: { length, width: 10000, edges: ["eave", "gable", "eave", "eave"] } });
      assert.ok("error" in m && /gable.*end framing.*isn't built/.test(m.error));
    }
    // A ridge exists for length=6000: 6000-5000=1000. Its supported gable works.
    const supported = make({ ...common, ...largeSections, kind: "hip", outline: { length: 6000, width: 10000, edges: ["eave", "gable", "eave", "eave"] } });
    near(supported.geom.skeleton!.lines.find(q => q.kind === "ridge")!.length, 1000, "supported ridge", 0.001);
  }],
  ["ridge caps follow end roof planes and describe their cuts", () => {
    // Node x=3000, stock cap=3000-70/2=2965. Horizontal ridge top drops
    // only 45/2*tan(25), leaving (70-45)/2*tan(25)=5.828846 above the end plane.
    near((70 - 45) / 2 * tan, 5.828846, "old ridge protrusion", 0.000001);
    const m = make(input(roofs.rectangle, { ...largeSections, rafters: { size: [190, 70], spacing: 600 } }));
    const ridge = buildModel(m.payload).parts.find(q => q.name === "Ridge")!;
    const offset = 190 / cos - 90 * tan;
    for (const v of ridge.polys.flatMap(q => q.v)) {
      assert.ok(v[2] <= plate + offset + Math.min(v[0], 9000 - v[0], v[1], 6000 - v[1]) * tan + 0.001);
    }
    const cuts = m.facts.cutting!.find(q => q.id === ridge.id)!.roof_plane_cuts!;
    assert.equal(cuts.length, 2);
    for (const cut of cuts) {
      near(Math.hypot(...cut.normal), 1, "unit cut normal", 0.000001);
      assert.ok(cut.face_mm.length >= 3);
      for (const v of cut.face_mm) near(dot(cut.normal, v), cut.offset_mm, "cut face equation", 0.001);
    }
    assert.deepEqual(checkModel(m.payload).errors, []);
  }],
  ["near compound nodes omit only diagonals consumed by fitted joints", () => {
    // A 6002 wing on a 6000 main span leaves a theoretical broken hip moving
    // 1 on each plan axis: sqrt(2+tan(25)^2)=1.489108. Both 45-wide ridge
    // strips contain that interval; the finished ridges butt without needing a tiny insert.
    near(Math.sqrt(2 + tan ** 2), 1.489108, "tiny diagonal set-out", 0.000001);
    for (const width of [5998, 5999, 6001, 6002, 6100]) {
      const x = (10000 - width) / 2;
      const points: Q[] = [[0, 0], [10000, 0], [10000, 6000], [x + width, 6000], [x + width, 11000], [x, 11000], [x, 6000], [0, 6000]];
      const m = make(input(points, largeSections)), built = buildModel(m.payload);
      assert.deepEqual(checkModel(m.payload).errors, []);
      const ridge = built.parts.find(p => p.id === "ridge-P4-P6")!;
      if (width === 6001 || width === 6002) {
        assert.equal(m.facts.left_out!.filter(s => /diagonal.*no timber remains/.test(s)).length, 2);
        for (const host of built.parts.filter(p => p.id.startsWith("ridge-P1-P3"))) {
          assert.ok((contactOf(ridge.polys, host.polys)?.area ?? 0) > 1, "finished ridges meet across consumed diagonal");
        }
      }
      for (let a = 0; a < built.parts.length; a++) for (let b = 0; b < a; b++) {
        const A = built.parts[a], B = built.parts[b];
        if (A.bbox.min.some((v, j) => v >= B.bbox.max[j] || A.bbox.max[j] <= B.bbox.min[j])) continue;
        assert.ok(volumeOf(intersect(A.polys, B.polys)) < 0.1);
      }
    }
  }],
  ["short diagonals construct the seat before trimming the peak", () => {
    // A 500 square has only 250*sqrt(2)=353.553391 plan run. At pitch 5,
    // beta=atan(tan(5)/sqrt(2)); a 240-deep hip's full notched stock needs
    // seat=(240/cos(beta)-(190/cos(5)-90*tan(5)-22.5*tan(5)/sqrt(2)))/tan(beta).
    // That exceeds 353.553391+2*45 temporary high; its finished peak still stays at the apex.
    const p = 5 * rad, beta = Math.atan(Math.tan(p) / Math.SQRT2);
    const fullSeat = (240 / Math.cos(beta) - (190 / Math.cos(p) - 90 * Math.tan(p) - 22.5 * Math.tan(p) / Math.SQRT2)) / Math.tan(beta);
    assert.ok(fullSeat > 250 * Math.SQRT2 + 90);
    const m = make({ ...common, ...largeSections, kind: "hip", pitch: 5, outline: { length: 500, width: 500 } });
    const built = buildModel(m.payload);
    assertRoofEnvelope(m, built, "short diagonal");
    for (const cut of m.facts.cutting!.filter(c => c.kind === "hip")) {
      near(cut.setout_length_mm, 250 * Math.sqrt(2 + Math.tan(p) ** 2), "short hip set-out", 0.001);
      assert.ok(cut.birdsmouth && cut.birdsmouth.remaining_seat_mm < fullSeat);
      const solid = built.parts.find(p => p.id === cut.id)!;
      assert.ok(built.parts.some(p => p !== solid && p.name === "Hip" && (contactOf(solid.polys, p.polys)?.area ?? 0) > 1));
    }
  }],
  ["compound valley nodes use a finished cap even with a thinner ridge", () => {
    // The comb's middle ridge begins at y=4000 with cap y=4000-45/2=3977.5.
    // Cutting against the two valley sides instead stops the rafter's centre at
    // y=4000-45/sqrt(2)=3968.180195, a gap of 45/sqrt(2)-22.5=9.319805.
    near(45 / Math.SQRT2 - 22.5, 9.319805, "old compound end gap", 0.000001);
    for (const thick of [35, 45, 70]) {
      const spec = input(multiRecess.comb, { ...largeSections, rafters: { size: [190, thick], spacing: 600, set_out: "corner" }, ridge: { size: [240, 19] } });
      const question = makeRoofFrame(spec);
      assert.ok("error" in question && /give compound_cap_extension_mm/.test(question.error));
      const tooShort = makeRoofFrame({ ...spec, compound_cap_extension_mm: 1 });
      assert.ok("error" in tooShort && /give compound_cap_extension_mm/.test(tooShort.error));
      // Explicit fixture choice: 100 >= thick/2+45/sqrt(2), at most 66.819805 here.
      // The square cap is y=4000-100=3900 and clears both full-width valley cheeks.
      const m = make({ ...spec, compound_cap_extension_mm: 100 });
      const built = buildModel(m.payload), rafter = built.parts.find(p => p.id === "P5-r6000")!, ridge = built.parts.find(p => p.id === "ridge-P6-P8")!;
      near(rafter.bbox.max[1], 3900, "explicit finished ridge cap", 0.001);
      assert.ok((contactOf(rafter.polys, ridge.polys)?.area ?? 0) > 1);
      assert.ok(m.facts.cutting!.find(p => p.id === rafter.id)!.meets.includes(ridge.id));
    }
  }],
  ["nearby finite diagonals cannot cut a rafter they do not reach", () => {
    // At x=4800 a 120-wide rafter occupies 4740..4860. The broken hip
    // begins near x=4950, so its infinite side must not shorten this rafter.
    // Main ridge face is y=3000-70/2=2965; overall=(2965+450)/cos(25)+190*tan(25).
    const x = 1950, wing = 6100;
    const points: Q[] = [[0, 0], [10000, 0], [10000, 6000], [x + wing, 6000], [x + wing, 11000], [x, 11000], [x, 6000], [0, 6000]];
    const m = make(input([...points].reverse(), { ...largeSections, rafters: { size: [190, 120], spacing: 600, set_out_from: "end", set_out: "corner" }, ridge: { size: [240, 70] } }));
    const built = buildModel(m.payload), rafter = built.parts.find(p => p.id === "P7-r4800")!, ridge = built.parts.find(p => p.id === "ridge-P1-P7-2")!;
    near(rafter.bbox.max[1], 2965, "real high end", 0.001);
    near(m.facts.cutting!.find(c => c.id === rafter.id)!.length_mm, 3415 / cos + 190 * tan, "common length with finite hosts", 0.001);
    assert.ok((contactOf(rafter.polys, ridge.polys)?.area ?? 0) > 1);
  }],
  ["opposed compound trims request a station instead of leaving an unsupported end", () => {
    // Station 10000 on the 12819 edge gives x=2819; its strip is 2796.5..2841.5.
    // Ridge x=5547/2=2773.5, side=2808.5: only 12 of the strip overlaps.
    // Opposed end trims consume that contact. Explicit move -50 gives x=2869,
    // near face=2846.5, clearance from the ridge side=2846.5-2808.5=38.
    const points: Q[] = [[0, 0], [12819, 0], [12819, 6140], [5547, 6140], [5547, 11005], [0, 11005]];
    const spec = input(points, { pitch: 19.838436860591173, outline: { points, edges: ["eave", "eave", "eave", "eave", "gable", "eave"] }, rafters: { size: [190, 45], spacing: 400, set_out: "corner" }, ridge: { size: [240, 70] }, hip: { size: [240, 35] }, valley: { size: [240, 35] } });
    const question = makeRoofFrame(spec);
    assert.ok("error" in question && /P3-r10000 has no finite member contact at its low end/.test(question.error));
    const m = make({ ...spec, overrides: [{ do: "move", member: "P3-r10000", by: -50 }] });
    assert.equal(m.facts.overrides![0].result, "done");
    const built = buildModel(m.payload), member = built.parts.find(p => p.id === "P3-r10000")!;
    near(member.bbox.min[0], 2846.5, "explicit station", 0.001);
    for (const id of ["valley-P3-P4", "hip-P3-P6"]) assert.ok((contactOf(member.polys, built.parts.find(p => p.id === id)!.polys)?.area ?? 0) > 1);
    // End-datum variant from the independent review seed: x=1914-900=1014,
    // near face=991.5 versus ridge side=1914/2+35=992: just 0.5 overlap.
    // Explicit plane move -50 gives near face 1041.5 and 49.5 clearance.
    const endPoints: Q[] = [[0, 0], [16129, 0], [16129, 7722], [1914, 7722], [1914, 12279], [0, 12279]];
    const endSpec = input(endPoints, { ...largeSections, pitch: 36.637350376695395, rafters: { size: [190, 45], spacing: 900, set_out_from: "end", set_out: "corner" }, ridge: { size: [240, 70] } });
    const endQuestion = makeRoofFrame(endSpec);
    assert.ok("error" in endQuestion && /P3-r-900 has no finite member contact at its low end/.test(endQuestion.error));
    const moved = make({ ...endSpec, overrides: [{ do: "move", member: "P3-r-900", by: -50 }] });
    assert.equal(moved.facts.overrides![0].result, "done");
    near(buildModel(moved.payload).parts.find(p => p.id === "P3-r-900")!.bbox.min[0], 1041.5, "explicit end-datum station", 0.001);
  }],
  ["wide rafter corners also stop at adjacent end roof planes", () => {
    // A 3500 span has end node y=1750. Rafter centre=1800, width=120 gives
    // near edge=1740. Thin ridge face leaves run=1750-19/2=1740.5, so the
    // old corner was 0.5*tan(5.008833948522806)=0.043822014 mm above the end plane.
    const p = 5.008833948522806;
    near(0.5 * Math.tan(p * rad), 0.043822014, "old rafter corner protrusion", 0.000001);
    const points: Q[] = [[0, 10000], [3500, 10000], [3500, 0], [0, 0]];
    const m = make(input(points, { ...largeSections, pitch: p, rafters: { size: [190, 120], spacing: 600, set_out_from: "end", set_out: "corner" }, ridge: { size: [240, 19] } }));
    assertRoofEnvelope(m, buildModel(m.payload), "wide corner");
    assert.ok(m.facts.cutting!.find(c => c.id === "P2-r1800")!.roof_plane_cuts?.length);
  }],
  ["end set-out covers every merged eave", () => {
    // P3's representative edge ends at v=4000, but its plane covers 0..12000.
    // k=-8: 4000-(-8*600)=8800; world x=12000-8800=3200.
    const m = make(input(roofs.tee, { rafters: { size: [140, 45], spacing: 600, set_out_from: "end", set_out: "corner" } }));
    assert.ok(m.geom.members.some(q => q.plane === "P3" && q.centre === 8800));
    near(m.facts.rafter_centres_mm["P3-r-4800"], -4800, "signed end datum station", 0.001);
    assert.deepEqual(checkModel(m.payload).errors, []);
  }],
  ["short seats are made before the compound trim", () => {
    const m = make(fromCorner({ ...common, kind: "hip", outline: { length: 9050, width: 6000 } }));
    const plateSolid = buildPart({ id: "sample-plate", name: "Sample plate", material: "pine", stock: { type: "box", size: [9050, 90, 45] }, at: [0, 0, 2655] });
    // Corner distance=9050-9000=50. The long cheek reaches 50+22.5-45/sqrt(2).
    // The missing notch used to occupy integral tan(25)*(90*a^2/2-a^3/6)=29493.676 mm3.
    const a = 50 + 22.5 - 45 / Math.SQRT2, hand = tan * (90 * a ** 2 / 2 - a ** 3 / 6);
    near(hand, 29493.676, "unnotched plate overlap integral", 0.001);
    for (const id of ["P1-r9000", "P3-r9000"]) {
      const solid = buildModel(m.payload).parts.find(p => p.id === id)!;
      assert.ok(volumeOf(intersect(solid.polys, plateSolid.polys)) < 0.1);
      const bird = m.facts.cutting!.find(q => q.id === id)!.birdsmouth!;
      near(bird.remaining_seat_mm, 50 - 45 / Math.SQRT2, "partial centre seat", 0.001);
    }
    // Control: put back the unnotched profile without changing the hip cuts or frame.
    const part = m.payload.parts.find(p => p.id === "P1-r9000")!;
    const unnotched = rafterProfile(25, 140, 140 / cos - 90 * tan, [{ kind: "tail", u: -450, shape: "plumb" }, { kind: "ridge", u: 50 + 3 * 45 }]);
    assert.ok(typeof unnotched !== "string");
    const control = buildPart({ ...part, stock: { type: "prism", points: unnotched.pts, plane: "xz", depth: 45 } });
    near(volumeOf(intersect(control.polys, plateSolid.polys)), hand, "unnotched solid agrees with hand integral", 0.05);
  }],
  ["merged planes retain both gable boundaries", () => {
    for (const gables of [[7], [1, 7]]) {
      const m = make(input(roofs.tee, { outline: { points: roofs.tee, edges: roofs.tee.map((_, i) => gables.includes(i) ? "gable" : "eave") } }));
      const ends = m.geom.members.filter(q => q.kind === "end_rafter");
      assert.equal(ends.length, gables.length * 2);
      // At x=0, centre=45/2=22.5 and outer face=0; at x=12000, centre=11977.5.
      const solids = buildModel(m.payload);
      for (const x of gables.map(i => i === 7 ? 0 : 12000)) {
        assert.equal(ends.filter(q => {
          const solid = solids.parts.find(p => p.id === q.id)!;
          return Math.abs((x === 0 ? solid.bbox.min[0] : solid.bbox.max[0]) - x) < 0.001;
        }).length, 2);
      }
      assert.deepEqual(checkModel(m.payload).errors, []);
    }
  }],
  ["diagonal seats follow the actual corner plate footprints", () => {
    // At the reflex corner, one side of a 45-wide diagonal enters each plate before
    // the centre-line heel. Its triangular plan area is 45^2/8=253.125.
    // The unnotched underside is below the full 45 plate thickness: old overlap per plate
    // is 45^2/8*45=11390.625 mm3. A whole-width rectangular extension would overcut.
    const plateSolid = buildPart({ id: "corner-plate", name: "Sample corner plate", material: "pine", stock: { type: "box", size: [8000, 90, 45] }, at: [4000, 5910, 2655] });
    for (const points of [roofs.narrowL, [...roofs.narrowL].reverse()]) {
      const m = make(input(points)), member = m.geom.members.find(q => q.kind === "valley")!;
      const part = m.payload.parts.find(q => q.id === member.id)!;
      const control = buildPart({ ...part, cuts: part.cuts?.filter(q => !(q.type === "box" && q.size[1] === 90 && q.size[2] === 22000)) });
      near(volumeOf(intersect(control.polys, plateSolid.polys)), 45 ** 2 / 8 * 45, "diagonal plate overlap hand sum", 0.05);
      assert.ok(volumeOf(intersect(buildPart(part).polys, plateSolid.polys)) < 0.1);
      assert.ok(member.cutting!.birdsmouth!.seat_faces_mm!.length);
      assert.match(member.cutting!.measured, /seat_faces_mm/);
    }
  }],
  ["T ridge assembly is explicit and fits", () => {
    const spec = input(wideT, { ...largeSections, rafters: { size: [190, 45], spacing: 600 } });
    const unanswered = makeRoofFrame(spec);
    assert.ok("error" in unanswered && /give ridge_junctions with through ridge-P1-P3 and incoming ridge-P4-P6/.test(unanswered.error));
    const m = make({ ...spec, ridge_junctions: [{ through: "ridge-P1-P3", incoming: "ridge-P4-P6" }] });
    // Both spans=6000; junction=(5000,3000). Old overlap=45*45*240=486000 mm3.
    // Main ridge=10000-6000+45=4045; incoming=5000-22.5+22.5=5000.
    near(45 * 45 * 240, 486000, "old crossing volume", 0.001);
    assert.ok(solidOverlap(m, "ridge-P1-P3", "ridge-P4-P6") < 0.1);
    near(m.facts.cutting!.find(q => q.id === "ridge-P1-P3")!.length_mm, 4045, "continuous main ridge", 0.001);
    near(m.facts.cutting!.find(q => q.id === "ridge-P4-P6")!.length_mm, 5000, "incoming ridge butt", 0.001);
    assert.deepEqual(checkModel(m.payload).errors, []);
    assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload);
  }],
  ["regular grids clear fixed ends on representative and merged eaves", () => {
    // With 70 thickness and length 9100, the fixed centre is 9100-35=9065.
    // A grid centre at 9000 leaves 9065-9000-70=-5 clear: it must be omitted.
    const rect = make({ ...common, kind: "hip", outline: { length: 9100, width: 6000, edges: ["eave", "gable", "eave", "eave"] }, rafters: { size: [190, 70], spacing: 450, set_out: "corner" } });
    assert.ok(!rect.payload.parts.some(p => p.id === "P1-r9000"));
    assert.ok(rect.facts.left_out!.some(s => s.startsWith("P1-r9000: left out, it would sit on end rafter P1-end;")), "and is said");
    assert.deepEqual(checkModel(rect.payload).errors, []);
    const points: Q[] = [[0, 0], [9100, 0], [9100, 6000], [7000, 6000], [7000, 10000], [3000, 10000], [3000, 6000], [0, 6000]];
    const merged = make(input(points, { outline: { points, edges: points.map((_, i) => i === 7 ? "gable" : "eave") }, rafters: { size: [190, 70], spacing: 450, set_out: "corner" } }));
    assert.ok(!merged.payload.parts.some(p => p.id === "P3-r9000"));
    assert.deepEqual(checkModel(merged.payload).errors, []);
  }],
  ["coincident valley tails on either wing side", () => {
    const m = make(fromCorner(input(narrowT, { ...largeSections, overrides: [{ do: "add", plane: "P6", at: 4550 }] })));
    assert.equal(m.facts.overrides![0].result, "done");
    // y=6450, right tail x=7450. Side x-y=1000-45/sqrt(2)=968.180195.
    // Left tail x=2550. Side x+y=9000+45/sqrt(2)=9031.819805.
    // Both centre tails shorten by 45/sqrt(2)/cos(25)=35.109270 along the slope.
    near(45 / Math.SQRT2 / cos, 35.109270, "valley tail centre reduction", 0.000001);
    for (const [id, host, sign, limit] of [["P4-r450", "valley-P3-P4", -1, 1000 - 45 / Math.SQRT2], ["P6-a4550", "valley-P3-P6", 1, 9000 + 45 / Math.SQRT2]] as const) {
      assert.ok(solidOverlap(m, id, host) < 0.1);
      assert.ok(m.facts.cutting!.find(q => q.id === id)!.meets.includes(host));
      const vertices = buildModel(m.payload).parts.find(p => p.id === id)!.polys.flatMap(p => p.v);
      for (const v of vertices) assert.ok(sign === -1 ? v[0] - v[1] <= limit + 0.001 : v[0] + v[1] >= limit - 0.001);
    }
  }],
  ["finite full-width host contacts include adjacent ridges and crowns", () => {
    const m = make(fromCorner(input(narrowT, { ...largeSections, ridge: { size: [240, 70] } })));
    // Rafter strip=5050+-22.5=5027.5..5072.5; ridge=5000+-35=4965..5035.
    // Width overlap=5035-5027.5=7.5, although their centre lines miss.
    near(5035 - 5027.5, 7.5, "width overlap", 0.001);
    assert.ok(solidOverlap(m, "P3-r4950", "ridge-P4-P6") < 0.1);
    assert.ok(m.facts.cutting!.find(q => q.id === "P3-r4950")!.meets.includes("ridge-P4-P6"));
    const wideCrown = make(input(roofs.equalL, { ridge: { size: [240, 70] } }));
    assert.ok(solidOverlap(wideCrown, "P1-crown-3000", "ridge-P1-P3") < 0.1);
    // The 70-wide main ridge side is 35 from its centre, before the other ridge's 22.5 cap.
    near(wideCrown.facts.cutting!.find(q => q.id === "P1-crown-3000")!.length_mm, (3000 - 35 + 450) / cos + 140 * tan, "crown clears both ridges", 0.001);
    const closeT: Q[] = [[0, 0], [10000, 0], [10000, 6000], [7950, 6000], [7950, 11000], [2050, 11000], [2050, 6000], [0, 6000]];
    const close = make(input(closeT, { ...largeSections, ridge: { size: [240, 70] } }));
    // The smaller ridge starts y=6000-5900/2=3050. Its cap starts 3027.5;
    // the main ridge ends at y=3035: a further 7.5 overlap without an exact skeleton node.
    assert.ok(solidOverlap(close, "ridge-P1-P3", "ridge-P4-P6") < 0.1);
    for (const id of ["valley-P3-P4", "valley-P3-P6"]) assert.ok(solidOverlap(close, id, "ridge-P1-P3") < 0.1);
    assert.deepEqual(checkModel(close.payload).errors, []);
  }],
  ["temporary stock ends do not inherit a square eave cut", () => {
    // At P6 station 5100: y=11000-5100=5900; valley x+y=9000 gives low u=100.
    // Temporary stock low=100-3*45=-35. A square stock end would put its underside at
    // -35+190*sin(25)=45.297470, past the heel at zero, before the valley trims it away.
    const m = make(fromCorner(input(narrowT, { ...largeSections, tail_cut: "square", overrides: [{ do: "add", plane: "P6", at: 5100 }] })));
    assert.equal(m.facts.overrides![0].result, "done");
    assert.ok(solidOverlap(m, "P6-a5100", "valley-P3-P6") < 0.1);
    assert.equal(m.facts.cutting!.find(q => q.id === "P6-a5100")!.tail, "no tail: cut against a member");
  }],
  ["adding beside a fixed gable does not target the end rafter", () => {
    const spec = { ...common, kind: "hip", outline: { length: 9000, width: 6000, edges: ["eave", "gable", "eave", "eave"] } };
    const m = make({ ...spec, overrides: [{ do: "add", plane: "P1", at: 3900 }] });
    // New centre 3900 lies between 3600 and 4200: each clear gap=300-45=255.
    near(3900 - 3600 - 45, 255, "add clearance", 0.001);
    assert.equal(m.facts.overrides![0].result, "done");
    assert.ok(m.payload.parts.some(q => q.id === "P1-a3900"));
    const refused = make({ ...spec, overrides: [{ do: "move", member: "P1-end", by: -100 }] });
    assert.equal(refused.facts.overrides![0].result, "not done: an end rafter stays flush with the gable");
  }],
  ["corner overrides either retain a measured seat or leave the original unchanged", () => {
    // At centre zero the long cheek ends 22.5-45/sqrt(2)=-9.319805 before the plate.
    // At centre 10 its long cheek reaches 0.680195, so a partial width seat can exist.
    for (const at of [-450, -449, -440, -100, 0, 1, 10, 30, 50]) {
      const m = make({ ...common, kind: "hip", outline: { length: 9000, width: 6000 }, overrides: [{ do: "move", member: "P1-r3600", by: at - 3600 }] });
      const result = m.facts.overrides![0].result;
      if (at < 10) {
        assert.match(result, /^no longer fits:/);
        assert.equal(m.facts.rafter_centres_mm["P1-r3600"], 3600);
      } else {
        assert.equal(result, "done");
        assert.ok(m.facts.cutting!.find(q => q.id === "P1-r3600")!.birdsmouth);
      }
      assert.ok(m.facts.cutting!.every(q => Number.isFinite(q.length_mm)));
    }
    const add = make({ ...common, kind: "hip", outline: { length: 9000, width: 6000 }, overrides: [{ do: "add", plane: "P1", at: 0 }] });
    assert.match(add.facts.overrides![0].result, /^no longer fits:/);
    assert.ok(!add.payload.parts.some(q => q.id === "P1-a0"));
  }],
  ["directed set-out has a specified winding-dependent datum", () => {
    // Reverse keeping corner zero: the old first edge becomes the last edge, with reversed direction.
    // At length 9050 a 600 station from its old start is 8450 from its reversed start.
    const points: Q[] = [[0, 0], [9050, 0], [9050, 6000], [0, 6000]], reverse = [points[0], ...points.slice(1).reverse()];
    const a = make(fromCorner(input(points))), b = make(input(reverse, { rafters: { size: [140, 45], spacing: 600, set_out_from: "end", set_out: "corner" } }));
    const centreXs = (m: RoofMade, plane: string) => m.geom.members.filter(q => q.plane === plane && q.kind !== "crown_rafter").map(q => (q.x[0] + q.x[1]) / 2).sort((a, b) => a - b);
    const xsA = centreXs(a, "P1"), xsB = centreXs(b, "P4");
    assert.equal(xsA.length, xsB.length); xsA.forEach((x, i) => near(x, xsB[i], "same physical grid with reversed datum", 0.001));
    assert.match(a.facts.set_out, /start/); assert.match(b.facts.set_out, /end/);
    // Set out from the ridge ends, start and end are the roof's own lower and higher x (or y), whichever way the
    // outline runs: the reversed outline gives the same grid with the same word. Ridge x 3000 to 6050: commons
    // 3000 + 600k up to 5400 (6000 is 50 from the end's rafter at 6050, so left out), creepers 3000 - 600k and
    // 6050 + 600k out to the corners.
    const c = make(input(points)), d = make(input(reverse));
    const xsC = centreXs(c, "P1"), xsD = centreXs(d, "P4");
    assert.deepEqual(xsC.map(x => Math.round(x)), [600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5400, 6050, 6650, 7250, 7850, 8450]);
    assert.deepEqual(xsD.map(x => Math.round(x)), xsC.map(x => Math.round(x)), "same grid whichever way the outline runs");
    assert.ok(c.facts.left_out!.some(s => s.startsWith("P1-r6000: left out, 5 mm clear of ridge-end rafter P1-r6050 (less than one rafter, 45 mm); the space from P1-r6050 to the next rafter that side is 650 mm centre to centre")));
  }],
  ["overhang refuses a closed or reversed recess", () => {
    const points: Q[] = [[0, 0], [10000, 0], [10000, 10000], [6000, 10000], [6000, 4000], [5000, 4000], [5000, 10000], [0, 10000]];
    // Recess width after offset=1000-2*eave: 100 at 450, zero at 500, -200 at 600.
    make(input(points, { eave_overhang: 450 }));
    for (const eave of [500, 600, 1500]) {
      const m = makeRoofFrame(input(points, { eave_overhang: eave }));
      assert.ok("error" in m && /overhang closes or reverses a recess/.test(m.error));
    }
  }],
];
const regressionFailures: string[] = [];
for (const [name, test] of regressions) {
  try { test(); console.log(`regression passed: ${name}`); }
  catch (e) { regressionFailures.push(name); console.error(`regression failed: ${name}`, e); }
}
assert.deepEqual(regressionFailures, []);

// Repeat the review seed and its 180 original rectangle/L/T inputs, then add 120 inputs with reversed set-out,
// gables, differing widths, square tails and short seats. No collision is counted as a passing property.
// The fixtures explicitly choose 100 mm compound cap extensions; all original assertions remain.
let auditSeed = 0x20261204;
const random = () => ((auditSeed = Math.imul(auditSeed, 1664525) + 1013904223 >>> 0) / 2 ** 32);
let auditedMembers = 0, auditFlush = 0;
for (let i = 0; i < 300; i++) {
  const w = 3000 + Math.floor(random() * 5000), initialLength = w + 3000 + Math.floor(random() * 5000);
  const wing = i % 5 === 0 ? w : 1500 + Math.floor(random() * (w - 1500)), h = w + 4000 + Math.floor(random() * 3000);
  const shape = i % 3, pitch = 5 + random() * 40, ridgeWidth = [19, 35, 45, 70][Math.floor(random() * 4)], diagonalWidth = [35, 45, 70][Math.floor(random() * 3)];
  const spacing = [400, 450, 600][Math.floor(random() * 3)], originalEave = [0, 150, 450][Math.floor(random() * 3)];
  const l = i >= 180 && shape === 0 ? Math.ceil(initialLength / spacing) * spacing + 50 : initialLength, x = (l - wing) / 2;
  const points: Q[] = shape === 1 ? [[0, 0], [l, 0], [l, w], [wing, w], [wing, h], [0, h]] : [[0, 0], [l, 0], [l, w], [x + wing, w], [x + wing, h], [x, h], [x, w], [0, w]];
  const gable = i >= 180 && i % 4 === 0 ? (shape === 1 ? 4 : 7) : -1;
  const thick = i >= 180 ? [35, 45, 70][i % 3] : 45, squareTail = i >= 180 && i % 5 === 0;
  const eave = squareTail ? Math.max(150, originalEave) : i >= 180 && i % 4 === 1 ? spacing : originalEave;
  const spec = { ...common, kind: shape === 0 ? "hip" : "hip-and-valley", pitch, compound_cap_extension_mm: 100,
    outline: shape === 0 ? { length: l, width: w } : { points, edges: points.map((_, j) => j === gable ? "gable" : "eave") },
    rafters: { size: [190, thick], spacing, set_out_from: i >= 180 && i % 2 ? "end" : "start", ...(i === 232 ? { set_out: "corner" } : {}) },
    ridge: { size: [240, ridgeWidth] }, hip: { size: [240, diagonalWidth] }, valley: { size: [240, diagonalWidth] }, eave_overhang: eave, tail_cut: squareTail ? "square" : "plumb",
    ...(shape === 2 && wing === w ? { ridge_junctions: [{ through: "ridge-P1-P3", incoming: "ridge-P4-P6" }] } : {}),
    // This fixture chooses its station explicitly after opposed compound trims
    // proved the original one had no low-end contact. No station is moved by default.
    ...(i === 232 ? { overrides: [{ do: "move", member: "P3-r10000", by: -50 }] } : {}),
  };
  const result = makeRoofFrame(spec);
  assert.ok(!("error" in result), `audit ${i}: ${JSON.stringify(spec)} ${"error" in result ? result.error : ""}`);
  if (shape !== 0 && eave === 0) {
    // Each flush valley's foot sits on the plates' inside corner: its centre line crosses the 90 x 90 square there on
    // its diagonal, 90*sqrt(2) (these were refused while the plates stopped at the corner).
    for (const q of (result as RoofMade).facts.cutting!.filter(q => q.kind === "valley" && q.birdsmouth)) near(q.birdsmouth!.bearing_mm, 90 * Math.SQRT2, `audit ${i} ${q.id}: flush valley bearing`, 0.001);
    auditFlush++;
  }
  const m = result as RoofMade, built = buildModel(m.payload), cosine = Math.cos(pitch * rad), tangent = Math.tan(pitch * rad);
  assertRoofEnvelope(m, built, `audit ${i}`);
  assertEndContacts(m, built, `audit ${i}`);
  auditedMembers += built.parts.length;
  assert.equal(m.facts.parts, built.parts.length);
  assert.equal(Object.values(m.facts.members).reduce((a, b) => a + b, 0), built.parts.length);
  for (const q of m.facts.cutting!) {
    near(q.length_mm, built.parts.find(p => p.id === q.id)!.size[0], `audit ${i} ${q.id}: finished length`, 0.001);
    near(q.setout_length_mm, dist(...q.setout_ends), `audit ${i} ${q.id}: set-out length`, 0.001);
    assert.ok(Number.isFinite(q.top_edge_mm));
  }
  for (const section of m.facts.metres_by_section) {
    const sum = m.geom.members.filter(q => q.size.join(" x ") === section.section).reduce((s, q) => s + q.length, 0);
    near(section.metres, Math.round(sum / 100) / 10, `audit ${i}: section total at stated precision`, 0.000001);
  }
  // Hand sums: rectangle ridge=l-w; each hip moves w/2 in both axes and rises (w/2)*tan(p).
  if (shape === 0) {
    near(m.geom.skeleton!.lines.find(q => q.kind === "ridge")!.length, l - w, `audit ${i}: ridge`, 0.001);
    for (const q of m.facts.cutting!.filter(q => q.kind === "hip")) {
      near(q.setout_length_mm, w / 2 * Math.sqrt(2 + tangent ** 2), `audit ${i}: hip length`, 0.001);
      near(q.drop_mm, diagonalWidth / 2 * tangent / Math.SQRT2, `audit ${i}: hip drop`, 0.001);
    }
    // Independent count for a rectangle set out from the ridge ends (half span h=w/2, ridge R=l-w). Each long side: a
    // rafter at each end of the ridge; the commons between, from one of them at the centres, while they stay at
    // least max(2t, t+20) centre to centre (one thickness clear) short of the other; and the creepers out from each
    // ridge end, h-k*spacing from the corner, while that run along the eave is more than one thickness. Each end:
    // the crown and the same creepers both ways. A creeper under 300 long is left out and said instead.
    const h = w / 2, R = l - w, apart = Math.max(2 * thick, thick + 20);
    const commons = Math.floor((R - apart + 1e-6) / spacing), creepers = Array.from({ length: Math.ceil(h / spacing) }, (_, k) => h - (k + 1) * spacing).filter(v => v > thick).length;
    const short = (m.facts.left_out ?? []).filter(s => /^P[1-4]-r-?\d+: left out, a creeper only [\d.]+ mm long \(under 300\)$/.test(s));
    assert.equal(built.parts.length + short.length, 7 + 2 * (2 + commons + 2 * creepers) + 2 * (2 * creepers), `audit ${i}: rectangle count`);
    for (const s of short) assert.ok(Number(/only ([\d.]+) mm/.exec(s)![1]) < 300, `audit ${i}: ${s}`);
    assert.ok(m.geom.members.filter(q => /creeper$/.test(q.kind)).every(q => q.length >= 300 - 1e-6), `audit ${i}: no creeper under 300 kept`);
    // This full-width common sum applies away from the hip/ridge transition; all compound cases
    // still have their reported length checked against the finished solid above.
    for (const q of m.geom.members.filter(q => q.kind === "rafter" && Math.min(q.centre!, l - q.centre!) > w / 2 + 200)) {
      const tailOffset = squareTail ? 0 : 190 * tangent, flush = eave === 0 ? 90 * tangent * Math.sin(pitch * rad) : 0;
      near(q.length, (w / 2 - ridgeWidth / 2 + eave) / cosine + tailOffset - flush, `audit ${i}: common length`, 0.001);
    }
  }
  for (let a = 0; a < built.parts.length; a++) for (let b = 0; b < a; b++) {
    const A = built.parts[a], B = built.parts[b];
    if (A.bbox.min.some((v, j) => v >= B.bbox.max[j] || A.bbox.max[j] <= B.bbox.min[j])) continue;
    assert.ok(volumeOf(intersect(A.polys, B.polys)) < 0.1, `audit ${i}: ${A.id} overlaps ${B.id}`);
  }
  // Check every original eave's real plate, including both disjoint edges of a merged plane,
  // against every roof solid (also the hips and valleys).
  const skeleton = m.geom.skeleton!;
  for (const [edgeIndex, edge] of skeleton.edges.entries()) {
    if (edge.kind !== "eave") continue;
    const a = skeleton.outline[edgeIndex], edgeEnd = skeleton.outline[(edgeIndex + 1) % skeleton.outline.length];
    const length = Math.hypot(edgeEnd[0] - a[0], edgeEnd[1] - a[1]);
    const dir: Q = [(edgeEnd[0] - a[0]) / length, (edgeEnd[1] - a[1]) / length];
    const pl = m.geom.planes.find(pl => dot(dir, pl.dir) > 0.999999 && Math.abs(dot([a[0] - pl.a[0], a[1] - pl.a[1]], pl.up)) < 0.001)!;
    const at: V = [a[0] + pl.up[0] * (pl.dir[0] * pl.up[1] - pl.dir[1] * pl.up[0] < 0 ? 90 : 0), a[1] + pl.up[1] * (pl.dir[0] * pl.up[1] - pl.dir[1] * pl.up[0] < 0 ? 90 : 0), plate - 45];
    const support = buildPart({ id: "audit-plate", name: "Sample plate", material: "pine", stock: { type: "box", size: [length, 90, 45] }, at, rot: [0, 0, Math.atan2(pl.dir[1], pl.dir[0]) / rad] });
    for (const solid of built.parts) {
      if (solid.bbox.min.some((v, j) => v >= support.bbox.max[j] || solid.bbox.max[j] <= support.bbox.min[j])) continue;
      const overlap = volumeOf(intersect(solid.polys, support.polys));
      assert.ok(overlap < 0.1, `audit ${i}: ${solid.id} occupies plate edge ${edgeIndex + 1}: ${overlap} mm3; ${JSON.stringify(spec)}`);
    }
  }
  if (i < 9 || i >= 291) assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload, `audit ${i}: exact rebuild`);
}
console.log(`seeded roof audit: 300 accepted roofs (${auditFlush} with flush valleys on the plates' inside corners), ${auditedMembers} measured members; counts, hand lengths, section totals, rebuilds, all solid pairs and bearing plates passed`);

// Continue the same seed with squares, reversed aspect ratios, thin ridges, wide
// rafters, truncated gables, near compound nodes and multiple recesses. The 300
// original inputs above retain every geometry check, their flush valleys
// included (on the plates' inside corners).
let extraAccepted = 0, extraRefused = 0, extraMembers = 0;
for (let i = 0; i < 120; i++) {
  const shape = i % 8, reverse = Math.floor(i / 8) % 2 === 1, pitch = 5 + random() * 40;
  const thick = [19, 35, 45, 70, 120][Math.floor(random() * 5)], ridgeWidth = [19, 35, 45, 70][Math.floor(random() * 4)];
  let points: Q[], edges: string[] | undefined;
  if (shape === 0) {
    const side = [500, 3000, 6000, 12000][Math.floor(random() * 4)];
    points = [[0, 0], [side, 0], [side, side], [0, side]];
  } else if (shape === 1) {
    points = [[0, 0], [3000, 0], [3000, 10000], [0, 10000]];
    edges = ["eave", "gable", "eave", "eave"];
  } else if (shape === 2) points = [[4000, 0], [8000, 0], [8000, 4000], [12000, 4000], [12000, 8000], [8000, 8000], [8000, 12000], [4000, 12000], [4000, 8000], [0, 8000], [0, 4000], [4000, 4000]];
  else if (shape === 3) {
    const wing = [5998, 5999, 6000, 6001, 6002, 6100][Math.floor(i / 8) % 6], x = (10000 - wing) / 2;
    points = [[0, 0], [10000, 0], [10000, 6000], [x + wing, 6000], [x + wing, 11000], [x, 11000], [x, 6000], [0, 6000]];
  } else if (shape < 7) points = multiRecess[["u", "h", "comb"][shape - 4]];
  else points = [[0, 0], [3500, 0], [3500, 10000], [0, 10000]];
  edges ??= points.map(() => "eave");
  if (reverse) { points = [...points].reverse(); edges = points.map((_, j) => edges![(points.length - 2 - j + points.length) % points.length]); }
  let spec: Record<string, unknown> = input(points, { pitch, compound_cap_extension_mm: 100, outline: { points, edges }, rafters: { size: [190, thick], spacing: 600, set_out_from: reverse ? "end" : "start" }, ridge: { size: [240, ridgeWidth] }, hip: { size: [240, 45] }, valley: { size: [240, 45] }, tail_cut: i % 3 ? "plumb" : "square", eave_overhang: 450 });
  if (shape === 5) spec = withHAssembly(spec);
  if (shape === 3 && Math.floor(i / 8) % 6 === 2) spec.ridge_junctions = [{ through: reverse ? "ridge-P1-P7" : "ridge-P1-P3", incoming: reverse ? "ridge-P2-P4" : "ridge-P4-P6" }];
  const result = makeRoofFrame(spec);
  if (shape === 1 || shape === 2) {
    assert.ok("error" in result && (shape === 1 ? /gable.*end framing isn't built/.test(result.error) : /interior ridge crossing.*split ridge assembly/.test(result.error)), `extra ${i}: required explicit refusal`);
    extraRefused++; continue;
  }
  assert.ok(!("error" in result), `extra ${i}: ${JSON.stringify(spec)} ${"error" in result ? result.error : ""}`);
  const m = result as RoofMade, built = buildModel(m.payload);
  extraAccepted++; extraMembers += built.parts.length;
  assertRoofEnvelope(m, built, `extra ${i}`);
  assert.equal(m.facts.parts, built.parts.length);
  assert.deepEqual(checkModel(m.payload).errors, [], `extra ${i}`);
  for (const cut of m.facts.cutting!) near(cut.length_mm, built.parts.find(p => p.id === cut.id)!.size[0], `extra ${i}: finished length`, 0.001);
  for (const line of m.geom.skeleton!.lines.filter(l => l.kind === "ridge")) {
    const solid = built.parts.find(p => p.id === line.id)!;
    for (const t of [0.2, 0.5, 0.8]) for (const k of [0, 1]) {
      const coordinate = line.a[k] + t * (line.b[k] - line.a[k]);
      assert.ok(coordinate >= solid.bbox.min[k] - 0.001 && coordinate <= solid.bbox.max[k] + 0.001, `extra ${i}: ${line.id} retains its ridge arms`);
    }
  }
  for (const cut of m.facts.cutting!.filter(c => c.kind !== "ridge")) {
    const solid = built.parts.find(p => p.id === cut.id)!, axis = unit(minus(cut.setout_ends[1], cut.setout_ends[0]));
    const contacts = built.parts.filter(p => p !== solid && /^(Ridge|Hip|Valley|Crown end rafter)$/.test(p.name)).flatMap(p => contactOf(solid.polys, p.polys)?.faces ?? []);
    // End identity follows its outward normal. An oblique short member's high
    // contact centroid can lie behind its overall axial bounding-box midpoint.
    assert.ok(contacts.some(f => f.area > 1 && dot(axis, f.n) > 1e-6), `extra ${i}: ${cut.id} finished high end touches a member`);
    if (!cut.birdsmouth && !["hip", "crown_rafter"].includes(cut.kind)) assert.ok(contacts.some(f => f.area > 1 && dot(axis, f.n) < -1e-6), `extra ${i}: ${cut.id} finished low end touches a member`);
  }
  // Square: both plan coordinates move side/2, rise=(side/2)*tan(p).
  // Every hip must physically touch another hip at its finished apex.
  if (shape === 0) for (const cut of m.facts.cutting!.filter(c => c.kind === "hip")) {
    const side = points[1][0] === points[0][0] ? Math.abs(points[1][1] - points[0][1]) : Math.abs(points[1][0] - points[0][0]);
    near(cut.setout_length_mm, side / 2 * Math.sqrt(2 + Math.tan(pitch * rad) ** 2), `extra ${i}: square hip hand sum`, 0.001);
    const solid = built.parts.find(p => p.id === cut.id)!;
    assert.ok(built.parts.some(p => p !== solid && p.name === "Hip" && (contactOf(solid.polys, p.polys)?.area ?? 0) > 1), `extra ${i}: ${cut.id} apex contact`);
  }
  // Multi-recess hand sums: U's main ridge=14000-6000=8000;
  // comb's main ridge=20000-6000=14000; H's cross ridge=12000-2000=10000.
  if (shape >= 4 && shape <= 6) {
    const expected = shape === 4 ? 8000 : shape === 5 ? 10000 : 14000;
    assert.ok(m.geom.skeleton!.lines.some(l => l.kind === "ridge" && Math.abs(l.length - expected) < 0.001), `extra ${i}: multi-recess ridge hand sum`);
  }
  for (let a = 0; a < built.parts.length; a++) for (let b = 0; b < a; b++) {
    const A = built.parts[a], B = built.parts[b];
    if (A.bbox.min.some((v, j) => v >= B.bbox.max[j] || A.bbox.max[j] <= B.bbox.min[j])) continue;
    assert.ok(volumeOf(intersect(A.polys, B.polys)) < 0.1, `extra ${i}: ${A.id}/${B.id}`);
  }
  const winding = Math.sign(points.reduce((sum, a, j) => { const b = points[(j + 1) % points.length]; return sum + a[0] * b[1] - a[1] * b[0]; }, 0));
  for (let j = 0; j < points.length; j++) {
    const a = points[j], b = points[(j + 1) % points.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / len, dy = (b[1] - a[1]) / len;
    const support = buildPart({ id: "extra-plate", name: "Sample plate", material: "pine", stock: { type: "box", size: [len, 90, 45] }, at: [a[0] + (winding < 0 ? dy * 90 : 0), a[1] - (winding < 0 ? dx * 90 : 0), plate - 45], rot: [0, 0, Math.atan2(dy, dx) / rad] });
    for (const solid of built.parts) {
      if (solid.bbox.min.some((v, k) => v >= support.bbox.max[k] || solid.bbox.max[k] <= support.bbox.min[k])) continue;
      assert.ok(volumeOf(intersect(solid.polys, support.polys)) < 0.1, `extra ${i}: ${solid.id} / plate ${j + 1}`);
    }
  }
  assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload, `extra ${i}: rebuild`);
}
console.log(`extended seeded audit: ${extraAccepted} accepted roofs, ${extraMembers} measured members, ${extraRefused} required assembly/end-framing refusals; full roof envelope, finished end contacts, retained ridge arms, multi-recess hand sums, lengths, solid pairs, plates and rebuilds passed`);

// Continue the same seed across the newly exposed width and partition cases.
// Six prongs separated by five recesses give 4+5*4=24 corners.
const sixProngs: Q[] = [[0, 0], [22000, 0], [22000, 10000]];
for (let x = 20000; x >= 2000; x -= 4000) sixProngs.push([x, 10000], [x, 6000], [x - 2000, 6000], [x - 2000, 10000]);
sixProngs.push([0, 10000]);
assert.equal(sixProngs.length, 24);
let widthMembers = 0;
for (let i = 0; i < 60; i++) {
  const shape = i % 6, pitch = i < 6 ? 5 : i < 12 ? 45 : 5 + 40 * random();
  const length = 5000.1 + 10 * random();
  const points: Q[] = shape === 0 ? roofs.rectangle : shape === 1 ? roofs.equalL : shape === 2 ? roofs.narrowL : shape === 3 ? [[0, 0], [length, 0], [length, 10000], [0, 10000]] : shape === 4 ? sixProngs : multiRecess.comb;
  const thick = shape === 1 ? [70, 90, 120][Math.floor(random() * 3)] : shape >= 4 ? 70 : 45;
  const ridgeWidth = shape === 0 ? [90, 140, 190][Math.floor(random() * 3)] : shape === 3 ? 45 : 19;
  const valleyWidth = shape === 2 ? [70, 90][Math.floor(random() * 2)] : 45;
  const edges = points.map((_, j) => shape === 3 && j === 1 ? "gable" : "eave");
  const cap = shape === 5 ? 5000 + 25000 * random() : 100;
  const spec = input(points, { tag: `Width${i}`, pitch, ...largeSections, rafters: { size: [190, thick], spacing: shape >= 4 ? 1500 : 600 }, ridge: { size: [240, ridgeWidth] }, valley: { size: [240, valleyWidth] }, outline: { points, edges }, compound_cap_extension_mm: cap });
  const m = make(spec), built = buildModel(m.payload);
  widthMembers += built.parts.length;
  assertRoofEnvelope(m, built, `width audit ${i}`);
  assertEndContacts(m, built, `width audit ${i}`);
  assert.equal(m.facts.parts, built.parts.length);
  assert.deepEqual(checkModel(m.payload).errors, []);
  for (const cut of m.facts.cutting!) near(cut.length_mm, built.parts.find(p => p.id === cut.id)!.size[0], `width audit ${i}: finished length`, 0.001);
  for (let a = 0; a < built.parts.length; a++) for (let b = 0; b < a; b++) {
    const A = built.parts[a], B = built.parts[b];
    if (A.bbox.min.some((v, k) => v >= B.bbox.max[k] || A.bbox.max[k] <= B.bbox.min[k])) continue;
    assert.ok(volumeOf(intersect(A.polys, B.polys)) < 0.1, `width audit ${i}: ${A.id}/${B.id}`);
  }
  for (const [j, edge] of edges.entries()) {
    if (edge !== "eave") continue;
    const a = points[j], b = points[(j + 1) % points.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const support = buildPart({ id: "width-plate", name: "Sample plate", material: "pine", stock: { type: "box", size: [len, 90, 45] }, at: [a[0], a[1], plate - 45], rot: [0, 0, Math.atan2(b[1] - a[1], b[0] - a[0]) / rad] });
    for (const solid of built.parts) {
      if (solid.bbox.min.some((v, k) => v >= support.bbox.max[k] || solid.bbox.max[k] <= support.bbox.min[k])) continue;
      assert.ok(volumeOf(intersect(solid.polys, support.polys)) < 0.1, `width audit ${i}: ${solid.id}/plate ${j + 1}`);
    }
  }
  // 37 and 45 exposed categorical failures; also exercise fresh site angles.
  const angle = (i % 3 === 0 ? 37 : i % 3 === 1 ? 45 : 13 + random() * 70) * rad, ca = Math.cos(angle), sa = Math.sin(angle);
  const turnedPoints = points.map(([x, y]): Q => [700 + x * ca - y * sa, -900 + x * sa + y * ca]);
  const turned = make({ ...spec, outline: { points: turnedPoints, edges } });
  assert.equal(turned.facts.parts, m.facts.parts, `width audit ${i}: rigid count`);
  for (const cut of m.facts.cutting!) near(turned.facts.cutting!.find(c => c.id === cut.id)!.length_mm, cut.length_mm, `width audit ${i}: rigid length`, 0.001);
  assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload, `width audit ${i}: rebuild`);
}
console.log(`width and rotation seeded audit: 60 roofs and 60 rigid copies, ${widthMembers} base members; full surface envelope, exact end contacts, gable widths, 24 corners, remote caps, lengths, solid pairs, plates and rebuilds passed`);

// Continue the feature's seed across the fourth review's finite plate/crown
// failures, half stations and exact coordinate limits. Refusals are checked
// separately and never counted as passing solids.
let finiteAccepted = 0, finiteFlush = 0, finiteMembers = 0, finitePlatePairs = 0;
for (let i = 0; i < 100; i++) {
  const family = i % 5, angle = [7, 37, 73, 137][Math.floor(random() * 4)], mirror = random() < 0.5;
  const pitch = i % 11 === 0 ? 5 : i % 13 === 0 ? 45 : 5 + random() * 40;
  const length = [20000, 30000][Math.floor(random() * 2)], width = [4555, 19999, 20000][Math.floor(random() * 3)];
  const step = [1500, 2000, 2500][Math.floor(random() * 3)];
  const points: Q[] = family === 0 ? [[0, 0], [length, 0], [length, width], [0, width]] : family === 1 ? stepped.map(([x, y]) => [x * step / 2000, y * step / 2000]) : family === 2 ? stepped : roofs.narrowL;
  const plateWidth = family === 4 ? [35, 90, 140][Math.floor(random() * 3)] : 90;
  const spec = input(points, { ...reviewSections, pitch, tail_cut: family !== 3 && i % 2 ? "square" : "plumb", rafters: { size: [190, 45], spacing: family === 0 ? 1500 : 600, set_out_from: i % 2 ? "end" : "start" }, plate_width: plateWidth, seat: family === 4 ? 25 : 90, eave_overhang: family === 3 ? 0 : 450,
    ...(family === 2 ? { pitch: 25, rafters: { size: [90, 70], spacing: 900, set_out_from: "end" }, ridge: { size: [140, 190] }, hip: { size: [140, 19] }, valley: { size: [140, 19] }, seat: 25, plate_width: 35, compound_cap_extension_mm: 3000 } : {}),
  });
  const world = rigid(points, angle, mirror), turnedSpec = { ...spec, outline: { points: world, edges: world.map(() => "eave") } };
  const result = makeRoofFrame(turnedSpec);
  assert.ok(!("error" in result), `finite audit ${i}: ${"error" in result ? result.error : ""}`);
  const m = result as RoofMade, built = buildModel(m.payload), original = make(spec);
  finiteAccepted++; finiteMembers += built.parts.length;
  if (family === 3) {
    // The flush valley regression under a rigid transform: its foot on the plates' inside corner, 90*sqrt(2) on its
    // centre line (these were refused while the plates stopped at the corner).
    near(m.facts.cutting!.find(q => q.kind === "valley")!.birdsmouth!.bearing_mm, 90 * Math.SQRT2, `finite audit ${i}: flush valley bearing`, 0.001);
    finiteFlush++;
  }
  assertEndContacts(m, built, `finite audit ${i}`);
  assert.equal(m.facts.parts, original.facts.parts, `finite audit ${i}: rigid count`);
  assert.deepEqual(checkModel(m.payload).errors, [], `finite audit ${i}`);
  for (const cut of original.facts.cutting!) {
    const next = m.facts.cutting!.find(q => q.id === cut.id)!;
    assert.ok(next, `finite audit ${i}: same ids`);
    near(next.length_mm, cut.length_mm, `finite audit ${i}: rigid length`, 0.001);
    near(next.length_mm, built.parts.find(q => q.id === cut.id)!.size[0], `finite audit ${i}: measured length`, 0.001);
    if (cut.birdsmouth) near(next.birdsmouth!.bearing_mm, cut.birdsmouth.bearing_mm, `finite audit ${i}: rigid bearing`, 0.001);
  }
  const plates = finitePlates(m);
  for (const solid of built.parts) for (const plate of plates) {
    if (solid.bbox.min.some((v, k) => v >= plate.bbox.max[k] || solid.bbox.max[k] <= plate.bbox.min[k])) continue;
    finitePlatePairs++;
    assert.ok(volumeOf(intersect(solid.polys, plate.polys)) < 0.1, `finite audit ${i}: ${solid.id}/${plate.id}`);
  }
  for (let a = 0; a < built.parts.length; a++) for (let b = 0; b < a; b++) {
    const A = built.parts[a], B = built.parts[b];
    if (A.bbox.min.some((v, k) => v >= B.bbox.max[k] || A.bbox.max[k] <= B.bbox.min[k])) continue;
    assert.ok(volumeOf(intersect(A.polys, B.polys)) < 0.1, `finite audit ${i}: ${A.id}/${B.id}`);
  }
  assert.deepEqual(make(m.payload.made_by!.params).payload, m.payload, `finite audit ${i}: exact rebuild`);
}
console.log(`finite plate seeded audit: ${finiteAccepted} accepted rigid roofs (${finiteFlush} with a flush valley on the plates' inside corner), ${finiteMembers} members, ${finitePlatePairs} plate pairs; independent finite bearing, member ends, compound crowns, lengths, ids, solid pairs and rebuilds passed`);
