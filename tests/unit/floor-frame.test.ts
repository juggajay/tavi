import "../isolate.js";
import assert from "node:assert/strict";
import { makeFloorFrame, type FloorMade } from "../../src/workshop/floor-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { FLOOR_RECIPE, modelProblem } from "../../src/store/model.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages, labelsPdf } from "../../src/workshop/labels.js";
import { provedLayouts } from "../../src/workshop/layout.js";
import { checkLayout } from "../../src/shared/cutting/checker.js";
import type { CuttingInput } from "../../src/shared/cutting/types.js";

const near = (a: number, b: number, label = "measurement", tolerance = 0.1) => assert.ok(Math.abs(a - b) <= tolerance, `${label}: ${a} versus ${b}`);
const make = (raw: Record<string, unknown>): FloorMade => { const got = makeFloorFrame(raw); assert.ok(!("error" in got), "error" in got ? got.error : ""); return got as FloorMade; };
const refuse = (raw: Record<string, unknown>, pattern: RegExp) => { const got = makeFloorFrame(raw); assert.ok("error" in got); assert.match(got.error, pattern); assert.equal(got.error.match(/[.!?](?:\s|$)/g)?.length, 1, "one refusal sentence"); return got; };
const base = {
  tag: "F1", outline: { length: 6000, width: 4000 }, floor_height: 1000, bearer_direction: "x",
  supports: { grid: { lines: [100, 3000, 5900] }, size: [100, 100], height: 670 },
  bearers: { size: [190, 90], grid: { lines: [100, 2000, 3900] }, ends: "outline", stock_length: 6000 },
  joists: { size: [140, 45], spacing: 450, set_out_from: "start", ends: "outline" },
  end_joists: { size: [140, 45] }, rim: { size: [140, 45] }, blocking: { size: [140, 45], rows: [1000] }, material: "pine",
};

/** Independent renderer audit: measures vertices, uses ray crossing (no maker plan helpers). */
function audit(m: FloorMade) {
  assert.equal(modelProblem(m.payload), null);
  const built = buildModel(m.payload), f = m.facts, U = Math.max(...m.geom.outline.map(p => p[0]));
  // Top and depth must exist: measured frame top + counted finish, then subtract stump top.
  near(f.heights_mm.floor_top, built.bbox.max[2] + (f.flooring?.thickness_mm ?? 0), "built floor top");
  near(f.heights_mm.overall_depth, built.bbox.max[2] + (f.flooring?.thickness_mm ?? 0) - f.heights_mm.stump_top, "built depth");
  assert.equal(built.parts.length, f.parts); assert.equal(m.payload.made_by!.recipe, FLOOR_RECIPE);
  const counts: Record<string, number> = {}, totals = new Map<string, number>(), starts = new Map<string, number>();
  const inside = (x: number, y: number) => {
    const poly = f.outline_mm; let odd = false;
    for (let n = 0, prev = poly.length - 1; n < poly.length; prev = n++) {
      const a = poly[prev], b = poly[n];
      if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) odd = !odd;
    }
    return odd;
  };
  for (const solid of built.parts) {
    const record = f.members.find(q => q.id === solid.id)!; assert.ok(record);
    const verts = solid.polys.flatMap(p => p.v), mins = [0, 1, 2].map(k => Math.min(...verts.map(v => v[k]))), maxs = [0, 1, 2].map(k => Math.max(...verts.map(v => v[k]))), size = maxs.map((v, k) => v - mins[k]);
    const axis = solid.grain === "x" ? 0 : solid.grain === "y" ? 1 : 2;
    near(size[axis], record.length_mm, `${record.id} length`);
    counts[record.kind] = (counts[record.kind] ?? 0) + 1;
    const section = record.size.join(" x "); totals.set(section, (totals.get(section) ?? 0) + size[axis]);
    for (const k of [0, 1, 2]) near(mins[k], record.at_mm[k], `${record.id} position`);
    const uAxis = m.input.bearer_direction === "x" ? 0 : 1, vAxis = 1 - uAxis, origin = m.input.at ?? [0, 0];
    const u0 = mins[uAxis] - origin[uAxis], u1 = maxs[uAxis] - origin[uAxis], v0 = mins[vAxis] - origin[vAxis], v1 = maxs[vAxis] - origin[vAxis];
    for (const [a, b] of [[u0, record.rect[0]], [u1, record.rect[2]], [v0, record.rect[1]], [v1, record.rect[3]], [mins[2], record.z[0]], [maxs[2], record.z[1]]]) near(a, b, "reported bounds");
    if (record.axis === "u") near((v0 + v1) / 2, record.centre_mm, "row centre");
    else near(m.input.joists!.set_out_from === "end" ? U - (u0 + u1) / 2 : (u0 + u1) / 2, record.centre_mm, "running centre");
    const face = solid.polys.find(p => Math.abs(p.p.n[axis]) > 0.99)!;
    assert.ok(face, "real square end face");
    near(record.angle_deg, axis === 2 ? 90 : axis === 0 ? 0 : 90, "grain angle", 1e-6);
    near(solid.volume, size[0] * size[1] * size[2], "solid volume", 1);
    for (const v of verts) {
      const cx = (mins[0] + maxs[0]) / 2 - origin[0], cy = (mins[1] + maxs[1]) / 2 - origin[1];
      const x = v[0] - origin[0], y = v[1] - origin[1];
      assert.ok(inside(x + (cx - x) * 0.00001, y + (cy - y) * 0.00001), `${record.id} within outline`);
    }
    for (let k = 1; k < record.supports.length; k++) near(record.spans_mm[k - 1], record.supports[k].at_mm - record.supports[k - 1].at_mm, "span stations");
    for (const support of record.supports) {
      const stump = m.geom.stumps.find(s => s.id === support.id), other = built.parts.find(q => q.id === support.id);
      if (stump) {
        near(stump.u, support.at_mm, "stump support station");
        if (other) near((other.bbox.min[uAxis] + other.bbox.max[uAxis]) / 2 - origin[uAxis], support.at_mm, "solid stump station");
      } else if (other) {
        const sf = f.members.find(q => q.id === support.id)!;
        const station = sf.kind === "trimmer" ? Math.abs(other.bbox.max[vAxis] - origin[vAxis] - v0) < 0.1 ? v0 : v1 : (other.bbox.min[vAxis] + other.bbox.max[vAxis]) / 2 - origin[vAxis];
        near(support.at_mm, station, "real support station");
      } else assert.fail("unknown support");
    }
    starts.set(solid.id, record.axis === "u" ? u0 : v0);
  }
  assert.deepEqual(counts, f.counts);
  for (const t of f.metres_by_section) {
    if (t.counted_only) { const pieces = f.flooring!.pieces.filter(p => `${p.width_mm} x ${f.flooring!.thickness_mm} (flooring)` === t.section); assert.equal(pieces.length, t.count); near(pieces.reduce((s, p) => s + p.length_mm, 0), t.length_mm, "counted flooring metres"); continue; }
    near(t.length_mm, totals.get(t.section)!, "section total"); near(t.metres * 1000, t.length_mm, "metres precision");
    const same = f.members.filter(m => m.size.join(" x ") === t.section); assert.equal(t.count, same.length);
    const byLength = new Map<number, number>(); for (const m of same) byLength.set(m.length_mm, (byLength.get(m.length_mm) ?? 0) + 1);
    near([...byLength].reduce((sum, [length, count]) => sum + length * count, 0), t.length_mm, "count times each length");
  }
  for (let i = 0; i < built.parts.length; i++) for (let j = i + 1; j < built.parts.length; j++) {
    const a = built.parts[i].bbox, b = built.parts[j].bbox;
    assert.ok([0, 1, 2].some(k => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) <= 0.1), `${built.parts[i].id} overlaps ${built.parts[j].id}`);
  }
  assert.equal(f.stump_grid.count, m.geom.stumps.length);
  if (!f.stump_grid.marked_only) assert.equal(f.counts.stump, f.stump_grid.count);
  for (const connection of f.end_connections) {
    const end = built.parts.find(p => p.id === connection.member)!.bbox, rim = built.parts.find(p => p.id === connection.rim)!.bbox;
    let contact = 0;
    for (const normal of [0, 1]) if (end.max[normal] === rim.min[normal] || end.min[normal] === rim.max[normal]) {
      contact += [0, 1, 2].filter(k => k !== normal).reduce((area, k) => area * Math.max(0, Math.min(end.max[k], rim.max[k]) - Math.max(end.min[k], rim.min[k])), 1);
    }
    assert.ok(contact > 0, "rim connection has a real face"); near(contact, connection.face_area_mm2, "rim contact area");
  }
  for (const end of f.members.filter(q => q.kind === "end_joist" && q.supports.length < 2)) {
    assert.equal(m.input.end_joists && m.input.end_joists.connections, "rim");
    assert.ok(end.supports.length + f.end_connections.filter(c => c.member === end.id).length >= 2);
  }
  for (const join of f.joins) {
    const support = m.geom.stumps.find(s => s.id === join.support)!; assert.ok(support); near(support.u, join.at_mm);
    const pieces = f.members.filter(m => m.kind === "bearer" && m.id.startsWith(`${join.bearer}-p`));
    assert.equal(pieces.filter(p => Math.abs(p.rect[0] - join.at_mm) < 0.1 || Math.abs(p.rect[2] - join.at_mm) < 0.1).length, 2);
  }
  if (f.flooring) { near(f.flooring.pieces.reduce((s, p) => s + p.length_mm * p.width_mm, 0), f.flooring.area_mm2, "flooring area"); assert.equal(f.flooring.count, f.flooring.pieces.length); }
}

/** Independent completeness sweep: sample polygon bands across the full joist width. */
function auditJoistRuns(m: FloorMade) {
  const poly = m.geom.outline, U = Math.max(...poly.map(p => p[0])), V = Math.max(...poly.map(p => p[1]));
  const t = m.input.joists!.size![1], spacing = m.input.joists!.spacing!;
  const fixed = m.geom.members.filter(q => ["rim", "end_joist", "trimmer", "trimming_joist"].includes(q.kind));
  const inside = (x: number, y: number) => {
    let odd = false;
    for (let i = 0, k = poly.length - 1; i < poly.length; k = i++) if ((poly[i][1] > y) !== (poly[k][1] > y) && x < (poly[k][0] - poly[i][0]) * (y - poly[i][1]) / (poly[k][1] - poly[i][1]) + poly[i][0]) odd = !odd;
    return odd;
  };
  const obstacles = [...fixed.map(q => q.rect), ...m.facts.openings.map(q => q.clear)];
  const ys = [...new Set([0, V, ...poly.map(p => p[1]), ...obstacles.flatMap(r => [r[1], r[3]])])].sort((a, b) => a - b);
  const said = m.facts.omitted.join(" | ");
  for (let distance = spacing; distance <= U; distance += spacing) {
    const x0 = m.input.joists!.set_out_from === "start" ? distance : U - distance, id = `j${distance}`;
    if (x0 - t / 2 < 0 || x0 + t / 2 > U) continue;
    // A station standing clear of an end or trimming joist by less than its own thickness is left out (or kept and
    // said, when it runs on past that member); a station moved to share the bigger space is said with its move.
    const within = (q: (typeof fixed)[number], a: number, c: number) => { const g = Math.max(q.rect[0] - c, a - q.rect[2]); return g > -1e-6 && g < t - 1e-6; };
    const sides = fixed.filter(q => q.kind === "end_joist" || q.kind === "trimming_joist"), pieces = m.geom.members.filter(q => q.kind === "joist" && (q.id === id || q.id.startsWith(`${id}-p`)));
    if (new RegExp(`(^| )${id}: left out`).test(said)) {
      assert.ok(sides.some(q => within(q, x0 - t / 2, x0 + t / 2)), `${id} is said to be left out but no fixed member is within a joist of it`);
      assert.equal(pieces.length, 0, `${id} is said to be left out but is there`);
      continue;
    }
    // (one beside such a member, within a joist of it, for any part of its length must have been said kept)
    if (pieces.length && sides.some(q => within(q, pieces[0].rect[0], pieces[0].rect[2]) && pieces.some(p => Math.min(p.rect[3], q.rect[3]) - Math.max(p.rect[1], q.rect[1]) > 1e-6))) assert.ok(new RegExp(`(^| )${id}: kept`).test(said), `${id} is within a joist of a fixed member and neither left out nor said kept`);
    const shift = Number(new RegExp(`(^| )${id} moved (\\d+) mm`).exec(said)?.[2] ?? 0);
    const x = shift ? pieces[0].rect[0] + t / 2 : x0, lo = x - t / 2, hi = x + t / 2;
    if (shift) near(Math.abs(x - x0), shift, `${id}'s move`);
    const xs = [lo, ...poly.map(p => p[0]).filter(v => v > lo && v < hi), hi].sort((a, b) => a - b);
    for (let k = 1; k < ys.length; k++) {
      const a = ys[k - 1], b = ys[k];
      const fits = xs.slice(1).every((right, i) => inside((xs[i] + right) / 2, (a + b) / 2));
      if (!fits || obstacles.some(r => Math.min(hi, r[2]) > Math.max(lo, r[0]) && Math.min(b, r[3]) > Math.max(a, r[1]))) continue;
      assert.ok(m.geom.members.some(q => q.kind === "joist" && q.rect[0] === lo && q.rect[2] === hi && q.rect[1] <= a && q.rect[3] >= b), `missing joist at ${x}, run ${a}..${b}`);
    }
  }
}

// Rectangle hand sums: 13 common centres at 450 through 5850; two end joists.
// Rim faces at 45 and 3955 make every joist 3910; 14 blocking bays:
// first 382.5, twelve at 405, last 82.5 => 5325; 190+140 = 330 depth.
const rectangle = make(base); audit(rectangle);
assert.deepEqual(rectangle.facts.counts, { stump: 9, bearer: 3, rim: 2, end_joist: 2, joist: 13, blocking: 14 });
assert.deepEqual(rectangle.facts.members.filter(m => m.kind === "joist").map(m => m.centre_mm), Array.from({ length: 13 }, (_, n) => 450 * (n + 1)));
assert.ok(rectangle.facts.members.filter(m => ["joist", "end_joist"].includes(m.kind)).every(m => m.length_mm === 3910));
near(rectangle.facts.members.filter(m => m.kind === "blocking").reduce((s, m) => s + m.length_mm, 0), 382.5 + 12 * 405 + 82.5);
near(rectangle.facts.metres_by_section.find(t => t.section === "140 x 45")!.length_mm, 15 * 3910 + 2 * 6000 + 5325);
assert.equal(rectangle.facts.heights_mm.overall_depth, 330);
assert.deepEqual(rectangle.facts.members.find(m => m.id === "j450")!.spans_mm, [1900, 1900]);
assert.deepEqual(rectangle.facts.members.find(m => m.id === "j450")!.overhangs_mm, [55, 55]);
assert.equal(checkModel(rectangle.payload).clashes.length, 0);

// L hand sums: lower leg 6000 by 2000, upper leg 3000 by 2000 => 18 square metres.
// Two bearers 6000, one 3000; stump rows 5+5+3; six long common joists and seven short.
// Three end joists: 3910, 1910, 2000; horizontal rims total 12000.
const lInput = { ...base, end_joists: { size: [140, 45], connections: "rim" }, outline: { points: [[0, 0], [6000, 0], [6000, 2000], [3000, 2000], [3000, 4000], [0, 4000]] }, supports: { ...base.supports, grid: { lines: [100, 1500, 2900, 4500, 5900] } }, bearers: { ...base.bearers, grid: { lines: [100, 1900, 3900] } }, blocking: { ...base.blocking, rows: [1000, 3000] } };
const l = make(lInput); audit(l);
assert.equal(l.facts.stump_grid.count, 13); assert.equal(l.facts.parts, 56);
assert.deepEqual(l.facts.members.filter(m => m.kind === "bearer").map(m => m.length_mm), [6000, 6000, 3000]);
near(l.facts.members.filter(m => m.kind === "joist").reduce((s, q) => s + q.length_mm, 0), 6 * 3910 + 7 * 1910);
assert.deepEqual(l.facts.members.filter(m => m.kind === "end_joist").map(m => m.length_mm).sort((a, b) => a - b), [1910, 2000, 3910]);
near(l.facts.members.filter(m => m.kind === "blocking").reduce((s, q) => s + q.length_mm, 0), 5325 + 2640);
const tFloor = make({ ...lInput, outline: { points: [[0, 0], [6000, 0], [6000, 2000], [4000, 2000], [4000, 4000], [2000, 4000], [2000, 2000], [0, 2000]] }, supports: { ...base.supports, grid: { lines: [100, 2100, 3900, 5900] } } }); audit(tFloor);
const uFloor = make({ ...lInput, outline: { points: [[0, 0], [6000, 0], [6000, 4000], [4000, 4000], [4000, 2000], [2000, 2000], [2000, 4000], [0, 4000]] }, supports: { ...base.supports, grid: { lines: [100, 1900, 4100, 5900] } } }); audit(uFloor);
// At T/U boundaries x=2000 and 4000, the lower runs are 1955-45=1910 each;
// 14 internal 400 centres must survive, including 2*1910=3820 of boundary runs.
for (const shape of [tFloor.input.outline, uFloor.input.outline]) {
  const boundary = { ...lInput, outline: shape, supports: { ...base.supports, grid: { lines: [100, 1900, 2100, 3900, 4100, 5900] } }, joists: { ...base.joists, spacing: 400 } };
  const made = make(boundary); audit(made);
  assert.equal(made.facts.counts.joist, 14);
  for (const x of [2000, 4000]) assert.deepEqual(made.geom.members.find(m => m.id === `j${x}`)!.rect, [x - 22.5, 45, x + 22.5, 1955]);
  for (const x of [2000, 4000]) {
    const added = make({ ...boundary, overrides: [{ do: "remove", member: `j${x}` }, { do: "add", at: x }] });
    assert.equal(added.facts.overrides[1].result, "done"); assert.equal(added.geom.members.find(m => m.id === `a${x}`)!.length_mm, 1910);
    const moved = make({ ...boundary, overrides: [{ do: "remove", member: `j${x}` }, { do: "move", member: `j${x - 400}`, by: 400 }] });
    assert.equal(moved.facts.overrides[1].result, "done"); assert.equal(moved.geom.members.find(m => m.id === `j${x - 400}`)!.length_mm, 1910);
    const doubled = make({ ...boundary, overrides: [{ do: "double", member: `j${x}`, side: "end" }] });
    assert.equal(doubled.facts.overrides[0].result, "done"); audit(doubled);
  }
}
// Reflex joint: 3955-1955=2000 length and 45*140=6300 of side-face contact.
const reflexEnd = l.geom.members.find(m => m.kind === "end_joist" && m.rect[0] === 2955)!;
const reflexRim = l.geom.members.find(m => m.kind === "rim" && m.rect[0] === 3000)!;
assert.equal(reflexEnd.length_mm, 2000);
assert.equal((Math.min(reflexEnd.rect[3], reflexRim.rect[3]) - Math.max(reflexEnd.rect[1], reflexRim.rect[1])) * 140, 6300);
// Only the 3900 bearer lies in 1955..3955: one bearer plus explicit rim contacts.
refuse({ ...lInput, end_joists: { size: [140, 45] } }, /state end_joists connections/);
refuse({ ...lInput, end_joists: { size: [140, 45], connections: "bearers_only" } }, /fewer than two stated/);
assert.equal(reflexEnd.supports.length, 1);
assert.ok(l.facts.end_connections.some(c => c.member === reflexEnd.id && c.rim === reflexRim.id && c.face_area_mm2 === 6300));
refuse({ ...lInput, rim: false }, /fewer than two stated/);
// Both ends are excluded: 6000 is 100 past the final support at 5900;
// 0 is 100 before the first support, even if a stump is explicitly at an end.
for (const at of [0, 6000]) refuse({ ...base, bearers: { ...base.bearers, joins: [{ line: 100, at: [at] }] } }, /internal join/);
for (const at of [0, 6000]) refuse({ ...base, supports: { grid: { lines: [0, 3000, 6000] } }, bearers: { ...base.bearers, joins: [{ line: 100, at: [at] }] } }, /internal join/);
// Row 4100 has its near face at 4100-45/2=4077.5, beyond 4000.
for (const row of [4100, 0, 4000]) refuse({ ...base, blocking: { size: [140, 45], rows: [row] } }, /blocking row/);
// Without vertical framing there are zero eligible bays, despite a 6000 run.
const emptyBlocks = make({ ...base, end_joists: false, joists: { ...base.joists, spacing: 1500 }, overrides: [1500, 3000, 4500].map(x => ({ do: "remove", member: `j${x}` })) });
assert.ok(emptyBlocks.facts.omitted.some(s => /blocking row 1000.*no eligible bays/.test(s)));
const marked = make({ ...base, supports: { grid: base.supports.grid } }); audit(marked); assert.equal(marked.facts.stump_grid.count, 9); assert.equal(marked.facts.stump_grid.marked_only, true); assert.equal(marked.facts.counts.stump, undefined);
const spaced = make({ ...base, bearers: { ...base.bearers, grid: { spacing: 1900, first: 100, last: 3900 } }, supports: { ...base.supports, grid: { spacing: 2900, first: 100, last: 5900 } } }); assert.deepEqual(spaced.payload.parts, rectangle.payload.parts);

// Regression: 670+190=860, so an absent 140 layer cannot produce top 1000 or depth 330.
const narrowInput = { ...base, outline: { length: 300, width: 3000 }, supports: { grid: { lines: [50, 250] }, size: [50, 50], height: 670 }, bearers: { ...base.bearers, grid: { lines: [100, 2900] }, stock_length: 300 }, rim: false, end_joists: false, blocking: false };
for (const end of ["start", "end"]) {
  refuse({ ...narrowInput, joists: { ...base.joists, set_out_from: end } }, /no joist layer remains/);
  refuse({ ...narrowInput, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 300, joints: [] }, joists: { ...base.joists, set_out_from: end } }, /no joist layer remains/);
  const added = make({ ...narrowInput, joists: { ...base.joists, set_out_from: end }, overrides: [{ do: "add", at: 150 }] });
  assert.equal(added.facts.counts.joist, 1); assert.equal(added.facts.heights_mm.floor_top, 670 + 190 + 140); audit(added);
  const noPerimeter = { ...base, rim: false, end_joists: false, blocking: false };
  const all = make(noPerimeter).geom.members.filter(m => m.kind === "joist");
  refuse({ ...noPerimeter, overrides: all.map(m => ({ do: "remove", member: m.id })) }, /no joist layer remains/);
}

// Regression: normal x4500 has 3 supports; x5500 has only 3900 in 2045..3955.
// 3955-2045=1910; rejecting that candidate must leave the original 3955-45=3910 run.
const staleBase = { ...base, supports: { ...base.supports, grid: { lines: [100, 1900, 4100, 5900] } }, bearers: { ...base.bearers, grid: { lines: [100, 1900, 3900] } }, joists: { ...base.joists, spacing: 1500 }, end_joists: { size: [140, 45], connections: "rim" }, blocking: false };
const staleOriginal = make({ ...staleBase, overrides: [{ do: "move", member: "j4500", by: 1000 }] });
assert.equal(staleOriginal.facts.overrides[0].result, "done");
const wingOutline = { points: [[0, 0], [5000, 0], [5000, 2000], [6000, 2000], [6000, 4000], [0, 4000]] };
const wing = make({ ...staleBase, outline: wingOutline });
for (const action of [{ do: "move", member: "j4500", by: 1000 }, { do: "add", at: 5500 }]) {
  const kept = make({ ...staleBase, outline: wingOutline, overrides: [action] });
  assert.match(kept.facts.overrides[0].result, /not applied.*fewer than two/);
  assert.deepEqual(kept.payload.parts, wing.payload.parts); assert.equal((kept.payload.made_by!.params.overrides as unknown[]).length, 1);
  assert.equal(kept.geom.members.find(m => m.id === "j4500")!.length_mm, 3955 - 45); audit(kept);
}
// Double crosses the same support boundary: 4500+45=4545 lies in the one-support wing.
const doubleWing = { ...staleBase, end_joists: false, outline: { points: [[0, 0], [4522.5, 0], [4522.5, 2000], [6000, 2000], [6000, 4000], [0, 4000]] } };
const doubleBase = make(doubleWing), rejectedDouble = make({ ...doubleWing, overrides: [{ do: "double", member: "j4500", side: "end" }] });
assert.match(rejectedDouble.facts.overrides[0].result, /not applied.*fewer than two/); assert.deepEqual(rejectedDouble.payload.parts, doubleBase.payload.parts);
// Wall actions use the same candidate check, but must plainly refuse an unapplied request.
refuse({ ...staleBase, outline: wingOutline, wall_lines: [{ action: "add", at: 5500 }] }, /wall line.*fewer than two/);

// Opening hand sums: a clear 800 by 600 hole, one 45 header each end and two 45 sides each side.
// Two common joists become 310 and 1910; seven remain 2910; four sides at 2910; two headers at 800.
const openingInput = { ...base, outline: { length: 4000, width: 3000 }, supports: { ...base.supports, grid: { lines: [100, 2000, 3900] } }, bearers: { ...base.bearers, grid: { lines: [100, 1500, 2900] } }, joists: { ...base.joists, spacing: 400 }, blocking: false, openings: [{ tag: "H1", at: [1000, 400], length: 800, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 2 }] };
const opening = make(openingInput); audit(opening);
// Suspicion: separate 800*600 clear holes at y400 and y2400 share four
// full-length sides. Explicit sharing counts 4*(4000-2*45)=15640, not twice that;
// four headers total 4*800=3200; split common runs are 310+1310+910=2530.
const alignedInput = { ...base, joists: { ...base.joists, spacing: 400 }, blocking: false, openings: [openingInput.openings[0], { ...openingInput.openings[0], tag: "H2", at: [1000, 2400] }] };
refuse(alignedInput, /state openings side_framing as shared on both/);
refuse({ ...alignedInput, openings: alignedInput.openings.map((o, i) => ({ ...o, ...(i ? { side_framing: "shared" } : {}) })) }, /state openings side_framing/);
refuse({ ...alignedInput, openings: alignedInput.openings.map(o => ({ ...o, side_framing: "independent" })) }, /state openings side_framing/);
const sharedInput = { ...alignedInput, openings: alignedInput.openings.map(o => ({ ...o, side_framing: "shared" })) };
const sharedOpenings = make(sharedInput); audit(sharedOpenings);
// Identical stated faces retain the maker's 0.001 mm output precision on reuse.
const sharedFractional = make({ ...sharedInput, openings: sharedInput.openings.map(o => ({ ...o, at: [1000.1234, o.at[1]] })) });
assert.equal(sharedFractional.facts.counts.trimming_joist, 4); audit(sharedFractional);
assert.equal(sharedOpenings.facts.counts.trimming_joist, 4); assert.equal(sharedOpenings.facts.counts.trimmer, 4);
assert.equal(sharedOpenings.geom.members.filter(m => m.kind === "trimming_joist").reduce((s, m) => s + m.length_mm, 0), 4 * (4000 - 2 * 45));
assert.equal(sharedOpenings.geom.members.filter(m => m.kind === "trimmer").reduce((s, m) => s + m.length_mm, 0), 4 * 800);
assert.deepEqual(sharedOpenings.geom.members.filter(m => m.id.startsWith("j1200")).map(m => m.length_mm), [310, 1310, 910]);
assert.equal(sharedOpenings.facts.openings[0].members.filter(id => sharedOpenings.facts.openings[1].members.includes(id)).length, 4);
assert.deepEqual(make(sharedOpenings.payload.made_by!.params).payload.parts, sharedOpenings.payload.parts);
const sharedBoards = make({ ...sharedInput, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints: [] } });
assert.equal(sharedBoards.facts.flooring!.area_mm2, 6000 * 4000 - 2 * 800 * 600); audit(sharedBoards);
// Sharing can concern one side only: 1800..1890 serves both holes, while
// the two outside packs remain separate => 2+2+2=6 side members, not 8.
const oneSharedSide = make({ ...sharedInput, openings: sharedInput.openings.map((o, i) => i ? { ...o, at: [1890, 2400] } : o) });
assert.equal(oneSharedSide.facts.counts.trimming_joist, 6);
assert.equal(oneSharedSide.facts.openings[0].members.filter(id => oneSharedSide.facts.openings[1].members.includes(id)).length, 2); audit(oneSharedSide);
for (const direction of ["x", "y"]) for (const end of ["start", "end"]) for (const reverse of [false, true]) {
  const openings = sharedInput.openings.map(o => ({ ...o, at: direction === "x" ? o.at : [o.at[1], o.at[0]], length: direction === "x" ? 800 : 600, width: direction === "x" ? 600 : 800 }));
  const shared = make({ ...sharedInput, outline: { length: direction === "x" ? 6000 : 4000, width: direction === "x" ? 4000 : 6000 }, bearer_direction: direction, joists: { ...sharedInput.joists, set_out_from: end }, openings: reverse ? openings.reverse() : openings });
  assert.equal(shared.facts.counts.trimming_joist, 4);
  assert.equal(shared.facts.openings[0].members.filter(id => shared.facts.openings[1].members.includes(id)).length, 4); audit(shared);
  assert.deepEqual(make(shared.payload.made_by!.params).payload.parts, shared.payload.parts);
}
refuse({ ...sharedInput, openings: sharedInput.openings.map((o, i) => i ? { ...o, trimming_joist: [140, 70] } : o) }, /different faces/);
const separateOpenings = make({ ...alignedInput, openings: alignedInput.openings.map((o, i) => ({ ...o, at: [i ? 3000 : 1000, i ? 2400 : 400], side_framing: "independent" })) });
assert.equal(separateOpenings.facts.counts.trimming_joist, 8); audit(separateOpenings);
// Reported split IDs address the line: 355-45=310 and 2955-1045=1910.
for (const piece of ["j1200-p1", "j1200-p2"]) {
  const removed = make({ ...openingInput, overrides: [{ do: "remove", member: piece }] });
  assert.equal(removed.facts.overrides[0].result, "done");
  assert.ok(!removed.geom.members.some(m => m.id.startsWith("j1200")));
  const moved = make({ ...openingInput, overrides: [{ do: "move", member: piece, by: 10 }] });
  assert.deepEqual(moved.geom.members.filter(m => m.id.startsWith("j1200")).map(m => [m.centre_mm, m.length_mm]), [[1210, 310], [1210, 1910]]);
  const doubled = make({ ...openingInput, overrides: [{ do: "double", member: piece, side: "end" }] });
  assert.deepEqual(doubled.geom.members.filter(m => m.id.startsWith("j1200-d1")).map(m => [m.centre_mm, m.length_mm]), [[1245, 310], [1245, 1910]]);
  audit(removed); audit(moved); audit(doubled);
}
const addedSplit = make({ ...openingInput, overrides: [{ do: "add", at: 1400 }, { do: "remove", member: "a1400-p2" }] });
assert.ok(!addedSplit.geom.members.some(m => m.id.startsWith("a1400")));
assert.equal(addedSplit.facts.overrides[1].result, "done");
assert.match(make({ ...openingInput, overrides: [{ do: "remove", member: "j1200-p3" }] }).facts.overrides[0].result, /absent/);
assert.equal(opening.facts.parts, 33);
assert.deepEqual(opening.facts.members.filter(m => m.id.startsWith("j1200")).map(m => m.length_mm), [310, 1910]);
near(opening.facts.members.filter(m => m.kind === "joist").reduce((s, q) => s + q.length_mm, 0), 7 * 2910 + 2 * (310 + 1910));
assert.equal(opening.facts.counts.trimmer, 2); assert.equal(opening.facts.counts.trimming_joist, 4);
assert.ok(opening.facts.members.filter(m => m.kind === "trimmer").every(m => m.length_mm === 800));

// Joined bearers: three 6000 runs, cut at the stated 3000 support => six pieces at 3000,
// six measured spans of 2900 between stump centres, three butt joins, still nine stumps.
const joinedInput = { ...base, bearers: { ...base.bearers, stock_length: 3600, joins: [100, 2000, 3900].map(line => ({ line, at: [3000] })) } };
const joined = make(joinedInput); audit(joined);
assert.equal(joined.facts.counts.bearer, 6); assert.equal(joined.facts.joins.length, 3);
assert.ok(joined.facts.members.filter(m => m.kind === "bearer").every(m => m.length_mm === 3000 && m.spans_mm[0] === 2900));
refuse({ ...joinedInput, bearers: { ...joinedInput.bearers, joins: [{ line: 100, at: [2800] }] } }, /not over a stump/);
refuse({ ...joinedInput, bearers: { ...joinedInput.bearers, joins: [] } }, /longer than the stated stock/);
// Suspicion: cutting at first/last stump gives 100-0=100 or 6000-5900=100,
// each with just one support; the uncut run has three. No connection design is inferred.
for (const at of [100, 5900]) for (const supports of [base.supports, { grid: base.supports.grid }]) {
  refuse({ ...base, supports, bearers: { ...base.bearers, joins: [{ line: 2000, at: [at] }] } }, /fewer than two stated stumps after splitting/);
}
// Minimum-piece guard still runs: 0.5-0=0.5 is too short; 1-0=1 reaches
// that boundary but still has one support and no modeled connection design.
for (const at of [0.5, 1]) refuse({ ...base, supports: { grid: { lines: [at, 3000, 5900] } }, bearers: { ...base.bearers, joins: [{ line: 2000, at: [at] }] } }, at < 1 ? /under 1 mm/ : /fewer than two stated stumps after splitting/);

// Flooring is a counted family: 4 rows by 3 supported sheet columns = 12 sheets, 24 square metres.
const sheetInput = { ...base, floor_height: 1018, joists: { ...base.joists, spacing: 600 }, flooring: { kind: "sheets", size: [2400, 1200], thickness: 18, joints: [2400, 4800], edge: "tongue_groove" } };
const sheets = make(sheetInput); audit(sheets);
// Two touching faces give 2400-2355=45 left and 2445-2400=45 right.
// Rims plus joists cover 45+3910+45=4000; (2400+2400+1200)*(1200+1200+1200+400).
const pairedInput = { ...sheetInput, blocking: false, overrides: [{ do: "move", member: "j2400", by: -22.5 }, { do: "double", member: "j2400", side: "end" }] };
const paired = make(pairedInput); audit(paired);
assert.equal(paired.facts.flooring!.count, 3 * 4);
assert.equal(paired.facts.flooring!.area_mm2, 6000 * 4000);
const pairedBoards = make({ ...pairedInput, floor_height: 1019, flooring: { kind: "boards", width: 90, stock_length: 2400, thickness: 19, joints: [2400, 4800] } });
assert.equal(pairedBoards.facts.flooring!.count, 3 * 45); audit(pairedBoards);
// A real 1 mm gap at 2400..2401 leaves the right side unsupported.
refuse({ ...pairedInput, overrides: [pairedInput.overrides[0], { do: "add", at: 2423.5 }] }, /misses a joist/);
refuse({ ...pairedInput, overrides: [pairedInput.overrides[0]] }, /misses a joist/);
// Global opening row cuts at 400 and 1000 are not factory edges at 1200 centres.
// The wings need backing across 1000 + (4000-1800)=3200 at each cut.
const cutSheets = { ...openingInput, floor_height: 1018, flooring: { kind: "sheets", size: [6000, 1200], thickness: 18, joints: [], edge: "tongue_groove" } };
refuse(cutSheets, /cut sheet long edge at 400.*backing/);
const backedSheets = make({ ...cutSheets, blocking: { size: [140, 45], rows: [400, 1000] } });
assert.equal(backedSheets.facts.flooring!.area_mm2, 4000 * 3000 - 800 * 600); audit(backedSheets);
// Edge bearing: 3910-90=3820 cut; 140-90=50 and 3910-3860=50 contacts.
// Stations stay 70 and 3930, so centre span=3860 and signed end offsets=-20 each.
const edgeInput = { ...base, blocking: false, supports: { grid: { lines: [100, 5900] }, size: [140, 140], height: 670 }, bearers: { ...base.bearers, size: [190, 140], grid: { lines: [70, 3930] } }, rim: { size: [140, 90] }, end_joists: { size: [140, 45], connections: "bearers_only" } };
const edge = make(edgeInput); audit(edge);
for (const member of edge.geom.members.filter(m => ["joist", "end_joist"].includes(m.kind))) {
  assert.equal(member.length_mm, 3820); assert.deepEqual(member.supports.map(s => s.at_mm), [70, 3930]);
  assert.deepEqual(member.spans_mm, [3860]); assert.deepEqual(member.overhangs_mm, [-20, -20]);
}
// Opening side members also bear 50 each: 2910-90=2820, centres 70 and 2930.
const edgeOpening = make({ ...openingInput, rim: { size: [140, 90] }, supports: { grid: { lines: [100, 2000, 3900] }, size: [140, 140], height: 670 }, bearers: { ...openingInput.bearers, size: [190, 140], grid: { lines: [70, 2930] } }, end_joists: { size: [140, 45], connections: "bearers_only" } });
for (const member of edgeOpening.geom.members.filter(m => m.kind === "trimming_joist")) {
  assert.equal(member.length_mm, 2820); assert.deepEqual(member.supports.map(s => s.at_mm), [70, 2930]);
}
audit(edgeOpening);
assert.equal(sheets.facts.flooring!.count, 12); assert.equal(sheets.facts.flooring!.area_m2, 24); assert.equal(sheets.facts.heights_mm.overall_depth, 348);
const boards = make({ ...base, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints: [] } });
assert.equal(boards.facts.flooring!.count, 45); assert.equal(boards.facts.flooring!.area_m2, 24); audit(boards);
const lBoards = make({ ...lInput, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints: [] } });
near(lBoards.facts.flooring!.area_mm2, 6000 * 2000 + 3000 * 2000);
const holeBoards = make({ ...openingInput, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints: [] } });
near(holeBoards.facts.flooring!.area_mm2, 4000 * 3000 - 800 * 600);
refuse({ ...sheetInput, flooring: { ...sheetInput.flooring, joints: [2200, 4400] } }, /misses a joist/);

// A common joist almost touching a fixed member is left out, and the bigger space is shared.
{
  const commons = (m: FloorMade) => m.geom.members.filter(q => q.kind === "joist").map(q => (q.rect[0] + q.rect[2]) / 2).filter((v, i, all) => all.indexOf(v) === i).sort((a, b) => a - b);
  // 5940 long: end joists 0..45 and 5895..5940. The 5850 joist's face 5872.5 is 22.5 clear, under one joist (45),
  // and the end joist runs its whole length: left out. From the end joist (5917.5) to 5400 is 517.5, 67.5 over 450:
  // 5400 moves 2/3*67.5=45 and 4950 moves 22.5 -> 23, three spaces of about 472.
  const wide = { ...base, outline: { length: 5940, width: 4000 }, supports: { ...base.supports, grid: { lines: [100, 3000, 5840] } } };
  const spread = make(wide); audit(spread); auditJoistRuns(spread);
  assert.deepEqual(commons(spread), [450, 900, 1350, 1800, 2250, 2700, 3150, 3600, 4050, 4500, 4973, 5445]);
  assert.deepEqual(spread.facts.omitted, ["j5850: left out, 22.5 mm clear of end joist end_joists-1-0 (less than one joist, 45 mm); the space from end_joists-1-0 to j5400 would be 517.5 mm centre to centre, 67.5 over the stated 450, so j5400 moved 45 mm and j4950 moved 23 mm toward end_joists-1-0: the spaces there are now 472.5, 472 and 473 mm"]);
  assert.equal(spread.facts.members.find(q => q.id === "j5400")!.centre_mm, 5445);
  // the blocking row is cut between the joists where they now are: 12 commons and 2 end joists, 13 bays
  const vertical = spread.geom.members.filter(q => q.kind === "joist" || q.kind === "end_joist").map(q => q.rect).sort((a, b) => a[0] - b[0]);
  const blocks = spread.geom.members.filter(q => q.kind === "blocking").map(q => q.rect).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(blocks.map(r => [r[0], r[2]]), vertical.slice(1).map((r, i) => [vertical[i][2], r[0]]));
  // 5917.5 long: 5850 touches the end joist (0 clear): left out; 5895-5400=495 is one joist over: nothing moves.
  const touching = make({ ...wide, outline: { length: 5917.5, width: 4000 } }); audit(touching); auditJoistRuns(touching);
  assert.deepEqual(commons(touching).slice(-2), [4950, 5400]);
  assert.match(touching.facts.omitted[0], /^j5850: left out, 0 mm clear .* is 495 mm centre to centre, no more than one joist over the stated 450, so it stays$/);
  // His own: with 5400 moved by him, nothing beyond is free and the space stays; with 4950 his, only 5400 moves, by half (34).
  const none = make({ ...wide, overrides: [{ do: "move", member: "j5400", by: 10 }] }); audit(none);
  assert.deepEqual(commons(none).slice(-2), [4950, 5410]);
  assert.match(none.facts.omitted[0], /57\.5 over the stated 450, and it stays: your joist j5400 is fixed, so no joist is free to move$/);
  const one = make({ ...wide, overrides: [{ do: "move", member: "j4950", by: 10 }] }); audit(one);
  assert.deepEqual(commons(one).slice(-2), [4960, 5434]);
  // A joist he moved or added within a joist of the end joist is his: never left out.
  assert.deepEqual(make({ ...wide, overrides: [{ do: "move", member: "j5850", by: -10 }] }).facts.omitted, []);
  // A joist under a stated flooring joint never moves; one carrying a joint is kept although close.
  const boards = (joints: number[]) => ({ ...wide, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints } });
  const underJoint = make(boards([5400])); audit(underJoint);
  assert.deepEqual(commons(underJoint).slice(-2), [4950, 5400]);
  assert.match(underJoint.facts.omitted[0], /and it stays because j5400 carries the flooring joint at 5400$/);
  const carrying = make(boards([5850])); audit(carrying);
  assert.deepEqual(carrying.facts.omitted, ["j5850: kept although 22.5 mm clear of end joist end_joists-1-0, because it carries the flooring joint at 5850"]);
  // Tails inside an opening: hole u 1300..1900; the 1350 tails stand 1327.5-1300=27.5 clear of the trimming joist
  // (1255..1300), which runs their whole length: left out. From it (1277.5) to the 1800 tails is 522.5, 72.5 over;
  // beyond them is the far trimming joist, so only they move, by half (36): 1764.
  const hole = make({ ...base, blocking: false, openings: [{ tag: "H3", at: [1300, 400], length: 600, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 1 }] }); audit(hole); auditJoistRuns(hole);
  assert.deepEqual(hole.facts.omitted, ["j1350: left out, 27.5 mm clear of trimming joist H3-side0-0 (less than one joist, 45 mm); the space from H3-side0-0 to j1800 would be 522.5 mm centre to centre, 72.5 over the stated 450, so j1800 moved 36 mm toward H3-side0-0, sharing it over two spaces because trimming joist H3-side1-0 beyond it is fixed: the spaces there are now 486.5 and 158.5 mm"]);
  assert.deepEqual(hole.geom.members.filter(q => q.id.startsWith("j1800")).map(q => [q.id, (q.rect[0] + q.rect[2]) / 2, q.supports.length]), [["j1800-p1", 1764, 2], ["j1800-p2", 1764, 3]]);
  assert.ok(!hole.geom.members.some(q => q.id.startsWith("j1350")));
}

// Boundaries, exact divisions and an exact end landing (it is reported and omitted).
assert.ok(make({ ...base, joists: { ...base.joists, spacing: 600 } }).facts.omitted.includes("j6000: on the end or side framing"));
const tiny = make({ tag: "Tiny", outline: { length: 300, width: 300 }, floor_height: 100, bearer_direction: "x", supports: { grid: { lines: [50, 250] }, size: [50, 50], height: 62 }, bearers: { size: [19, 10], grid: { lines: [50, 250] }, ends: "outline", stock_length: 300 }, joists: { size: [19, 10], spacing: 100, set_out_from: "start", ends: "outline" } }); audit(tiny); assert.equal(tiny.facts.parts, 8);
const large = make({ tag: "Large", outline: { length: 30000, width: 30000 }, floor_height: 11200, bearer_direction: "x", supports: { grid: { lines: [300, 15000, 29700] }, size: [600, 600], height: 10000 }, bearers: { size: [600, 300], grid: { lines: [300, 15000, 29700] }, ends: "outline", stock_length: 30000 }, joists: { size: [600, 300], spacing: 1500, set_out_from: "end", ends: "outline" } }); audit(large); assert.equal(large.facts.parts, 31);
const house = make({ ...base, tag: "House", outline: { length: 15000, width: 10000 }, floor_height: 1219, supports: { ...base.supports, grid: { lines: [100, 3000, 6000, 9000, 12000, 14900] }, height: 770 }, bearers: { size: [240, 90], grid: { lines: [100, 3300, 6600, 9900] }, ends: "outline", stock_length: 6000, joins: [100, 3300, 6600, 9900].map(line => ({ line, at: [6000, 12000] })) }, joists: { ...base.joists, size: [190, 45] }, rim: { size: [190, 45] }, end_joists: { size: [190, 45] }, blocking: { size: [190, 45], rows: [2500, 5000, 8000] }, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 15000, joints: [] } }); audit(house); assert.equal(house.facts.parts, 175); assert.equal(house.facts.flooring!.count, 112);
// 30-thick joists at 100: 40 clear of each other, of the 45 end joists and of each double's copy, more than a
// joist, so none is left out: 9+3+2+2 + 59 joists + 5*60 blocking + 25 doubles = 400.
const limitInput = { ...base, joists: { ...base.joists, size: [140, 30], spacing: 100 }, blocking: { ...base.blocking, rows: [500, 1000, 1500, 2500, 3000] }, overrides: Array.from({ length: 25 }, (_, n) => ({ do: "double", member: `j${(n + 1) * 100}`, side: "end" })) };
const limit = make(limitInput); assert.equal(limit.facts.parts, 400); audit(limit);
refuse({ ...limitInput, overrides: [...limitInput.overrides, { do: "double", member: "j2600", side: "end" }] }, /401 members/);
const missing = makeFloorFrame({ tag: "Missing", openings: [{ tag: "H1", at: [100, 100], length: 300, width: 300 }] }); assert.ok("error" in missing && missing.missing && missing.missing.length >= 15);
refuse({ ...base, outline: { points: [[0, 0], [6000, 0], [3000, 4000], [0, 4000]] } }, /sloping side/);
refuse({ ...base, bearers: { ...base.bearers, grid: { spacing: 1300, first: 100, last: 3900 } } }, /does not land/);
refuse({ ...base, joists: { ...base.joists, spacing: 20 } }, /floor/);
refuse({ ...base, openings: [{ ...openingInput.openings[0], at: [1000, 1800] }] }, /crosses a bearer/);
refuse({ ...base, steel_beams: true }, /not supported/);

// Model-only downstream compatibility: every solid appears once in cut list, labels and proved length layouts.
for (const model of [rectangle, l, opening, joined, sheets]) {
  const list = makeCutList(model.payload, "Sample floor"); assert.equal(list.pieces, model.facts.parts);
  for (const row of list.rows) for (const index of row.parts) {
    const member = model.facts.members.find(m => m.id === model.payload.parts[index].id)!;
    near(row.length, member.length_mm, "cut list length follows grain, including short blocks");
    assert.deepEqual([row.thickness, row.width].sort((a, b) => a - b), [...member.size].sort((a, b) => a - b));
  }
  const pages = labelPages(list, "medium", "2026-01-01"); assert.equal(pages.reduce((s, p) => s + p.labels.length, 0), list.pieces);
  assert.ok(Buffer.from(labelsPdf(list, "medium", "2026-01-01")).subarray(0, 4).equals(Buffer.from("%PDF")));
  const pieces = list.rows.flatMap(row => Array.from({ length: row.quantity }, (_, n) => ({ id: `${row.mark}:${n}`, mark: row.mark, length: row.length, width: row.width, thickness: row.thickness, material: row.material, grain: "length" as const })));
  const uniqueStock = new Map(pieces.map(p => [`${p.width}:${p.thickness}:${p.material}`, { id: `S${p.width}-${p.thickness}`, length: 7200, width: p.width, thickness: p.thickness, material: p.material, count: 400, offcut: false, grain: "length" as const }]));
  const input: CuttingInput = { mode: "lengths", pieces, onHand: [], buy: [...uniqueStock.values()], blade: 3, trim: 5, allowTurning: false };
  const layouts = provedLayouts(input); assert.ok(layouts.length); assert.ok(layouts.every(layout => checkLayout(input, layout).ok));
}

// Keep the original 220 seeded cases, then add 128 T/U cases with unequal perimeter
// thicknesses, boundary landings, reversed windings and rotated starting corners.
let state = 0x7fa21; const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
for (let n = 0; n < 348; n++) {
  const L = [4800, 6000, 7200][Math.floor(random() * 3)], W = [3200, 4000, 4800][Math.floor(random() * 3)], D = [120, 140, 190, 240][Math.floor(random() * 4)], t = [35, 45][Math.floor(random() * 2)], spacing = [300, 400, 450, 600][Math.floor(random() * 4)], end = random() > 0.5 ? "start" : "end";
  const isL = n < 220 && n % 4 === 0, isT = n >= 220 && n % 2 === 0, isU = n >= 220 && !isT, notched = isL || isT || isU, yDirection = n % 3 === 0;
  let pts = isL ? [[0, 0], [L, 0], [L, W / 2], [L / 2, W / 2], [L / 2, W], [0, W]] : isT ? [[0, 0], [L, 0], [L, W / 2], [2 * L / 3, W / 2], [2 * L / 3, W], [L / 3, W], [L / 3, W / 2], [0, W / 2]] : isU ? [[0, 0], [L, 0], [L, W], [2 * L / 3, W], [2 * L / 3, W / 2], [L / 3, W / 2], [L / 3, W], [0, W]] : [[0, 0], [L, 0], [L, W], [0, W]];
  if (n >= 220) { if (n % 4 < 2) pts.reverse(); const corner = n % pts.length; pts = [...pts.slice(corner), ...pts.slice(0, corner)]; }
  const lines = [100, W / 2 - (notched ? 100 : 0), W - 100], along = isL ? [100, L / 4, L / 2 - 100, 3 * L / 4, L - 100] : isT || isU ? [100, L / 3 - 100, L / 3 + 100, 2 * L / 3 - 100, 2 * L / 3 + 100, L - 100] : [100, L / 2, L - 100];
  const input = { ...base, outline: { points: yDirection ? pts.map(([x, y]) => [y, x]) : pts }, at: [n * 2, -n], bearer_direction: yDirection ? "y" : "x", supports: { ...base.supports, grid: { lines: along }, height: 1000 - 190 - D }, bearers: { ...base.bearers, grid: { lines }, stock_length: L, ...(n % 5 === 0 && !notched ? { stock_length: L / 2 + 100, joins: lines.map(line => ({ line, at: [L / 2] })) } : {}) }, joists: { ...base.joists, size: [D, t], spacing, set_out_from: end }, end_joists: { size: [D, n >= 220 ? [35, 45, 70][n % 3] : t], connections: "rim" }, rim: { size: [D, n >= 220 ? [35, 45, 70][(n + 1) % 3] : t] }, blocking: { size: [D, t], rows: [W / 4, 3 * W / 4] }, ...(n < 220 && n % 4 === 2 ? { openings: [{ tag: "Access", at: yDirection ? [W / 4 - 250, L / 2 + 200] : [L / 2 + 200, W / 4 - 250], length: yDirection ? 500 : 600, width: yDirection ? 600 : 500, trimmer: [D, t], trimmer_pieces: 1, trimming_joist: [D, t], trimming_pieces: 2 }] } : {}), ...(n % 7 === 0 ? { floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: L, joints: [] } } : {}) };
  const first = make(input); audit(first); auditJoistRuns(first); assert.deepEqual(make(input).payload, first.payload);
  if (n >= 220) {
    const reordered = make({ ...input, outline: { points: [...input.outline.points].reverse() } }); audit(reordered); auditJoistRuns(reordered);
    const geometry = (made: FloorMade) => made.geom.members.map(m => JSON.stringify([m.kind, m.rect, m.z])).sort();
    assert.deepEqual(geometry(reordered), geometry(first), "winding preserves every solid");
    for (const at of [L / 3, 2 * L / 3]) refuse({ ...input, bearers: { ...input.bearers, joins: [{ line: W - 100, at: [at] }] } }, /internal join/);
    // The far face is W+t/2>W; this row has zero full-thickness runs.
    refuse({ ...input, blocking: { size: [D, t], rows: [W] } }, /blocking row/);
  }
  const movable = first.facts.members.find(m => m.kind === "joist" && !m.id.includes("-p"))!; assert.ok(movable);
  const moved = make({ ...input, overrides: [{ do: "move", member: movable.id, by: 12 }] }); audit(moved);
  const opposite = make({ ...input, overrides: [{ do: "move", member: movable.id, by: 12 }, { do: "move", member: movable.id, by: -12 }] });
  assert.deepEqual(opposite.payload.parts, first.payload.parts, "opposite move restores every solid");
  const doubled = make({ ...input, overrides: [{ do: "double", member: movable.id, side: "end" }] });
  assert.equal(doubled.facts.overrides.at(-1)!.result, "done"); audit(doubled);
  const rebuilt = make({ ...doubled.payload.made_by!.params, material: "hardwood" });
  assert.deepEqual(rebuilt.payload.parts.map(p => p.id), doubled.payload.parts.map(p => p.id), "double survives rebuild");
  const removed = make({ ...input, overrides: [{ do: "remove", member: movable.id }] }); audit(removed); assert.ok(!removed.payload.parts.some(p => p.id === movable.id));
  const added = make({ ...input, overrides: [{ do: "add", at: spacing * 1.5 }] }); audit(added); assert.equal(added.facts.overrides[0].result, "done");
  refuse({ ...input, supports: { ...input.supports, height: 10 } }, /height and floor height disagree/);
  const stale = make({ ...input, overrides: [{ do: "move", member: "j29999", by: 10 }] }); assert.match(stale.facts.overrides[0].result, /absent/); assert.equal((stale.payload.made_by!.params.overrides as unknown[]).length, 1);
}
// Add 96 cases drawn from the second review's input classes, retaining the seed above.
// Hand sums: a rim t leaves W-2*t cut length; bearing=bt-t at each end,
// true centre span=W-bt; split near piece=400-45-t; paired sheet joint has 45 each side.
for (let n = 0; n < 96; n++) {
  const L = [4800, 6000, 7200][Math.floor(random() * 3)], W = [3200, 4000, 4800][Math.floor(random() * 3)];
  const t = [80, 90, 100][Math.floor(random() * 3)], bt = 140, yDirection = n % 2 === 0, end = random() > 0.5 ? "start" : "end";
  const withHole = n % 3 === 0, withSheets = n % 3 === 1, distance = end === "start" ? 2400 : L - 2400;
  const input = { ...base, outline: { length: yDirection ? W : L, width: yDirection ? L : W }, bearer_direction: yDirection ? "y" : "x", blocking: false,
    supports: { grid: { lines: [100, L / 2, L - 100] }, size: [100, bt], height: 670 },
    bearers: { size: [190, bt], grid: { lines: [bt / 2, W - bt / 2] }, ends: "outline", stock_length: L },
    joists: { ...base.joists, spacing: withSheets ? 600 : 400, set_out_from: end }, rim: { size: [140, t] }, end_joists: { size: [140, 45], connections: "bearers_only" },
    ...(withHole ? { openings: [{ ...openingInput.openings[0], at: yDirection ? [400, 1000] : [1000, 400], length: yDirection ? 600 : 800, width: yDirection ? 800 : 600 }] } : {}),
    ...(withSheets ? { floor_height: 1018, flooring: { kind: "sheets", size: [2400, 1200], thickness: 18, joints: Array.from({ length: Math.ceil(L / 2400) - 1 }, (_, i) => (i + 1) * 2400), edge: "tongue_groove" }, overrides: [{ do: "move", member: `j${distance}`, by: -22.5 }, { do: "double", member: `j${distance}`, side: "end" }] } : {}) };
  const made = make(input); audit(made);
  assert.deepEqual(make(made.payload.made_by!.params).payload.parts, made.payload.parts);
  for (const m of made.geom.members.filter(m => m.kind === "end_joist" || m.kind === "trimming_joist" || m.kind === "joist" && !m.id.includes("-p"))) {
    assert.equal(m.length_mm, W - 2 * t); assert.deepEqual(m.supports.map(s => s.at_mm), [70, W - 70]);
    for (const s of m.supports) {
      const b = made.geom.members.find(b => b.id === s.id)!;
      assert.equal(Math.min(m.rect[3], b.rect[3]) - Math.max(m.rect[1], b.rect[1]), bt - t);
    }
  }
  if (withHole) {
    const q = made.geom.members.find(m => m.kind === "joist" && m.id.endsWith("-p1"))!;
    assert.equal(q.length_mm, 400 - 45 - t);
    const removed = make({ ...input, overrides: [{ do: "remove", member: q.id }] }); audit(removed);
    assert.ok(!removed.geom.members.some(m => m.id.startsWith(q.id.replace(/-p1$/, ""))));
  }
  if (withSheets) assert.equal(made.facts.flooring!.count, Math.ceil(L / 2400) * Math.ceil(W / 1200));
}
// The small-floor seed includes the review replay 0x257d4cb7; keep the first 444
// inputs above intact. Hand height sum is 670+190+140=1000, plus any counted finish.
state = 0x7013beef;
const pick = <T>(values: T[]) => values[Math.floor(random() * values.length)];
let smallBuilt = 0, smallRefused = 0;
for (let n = 0; n < 600; n++) {
  const U = pick([300, 450, 600, 900, 1200, 1800, 2400]), V = pick([1800, 2400, 3000]), dir = pick(["x", "y"]);
  const raw = { ...base, outline: { length: dir === "x" ? U : V, width: dir === "x" ? V : U }, bearer_direction: dir,
    supports: { grid: { lines: [50, U - 50] }, size: [50, 50], height: 670 }, bearers: { ...base.bearers, grid: { lines: [100, V - 100] }, stock_length: U },
    joists: { ...base.joists, spacing: pick([450, 600, 900, 1200, 1500]), set_out_from: pick(["start", "end"]) },
    rim: pick([false, { size: [140, 45] }]), end_joists: pick([false, { size: [140, 45], connections: "rim" }]), blocking: pick([false, { size: [90, 35], rows: [V / 2] }]) };
  const result = makeFloorFrame(raw);
  if ("error" in result) {
    // No whole-width common line fits: floor(U/spacing) excludes a line on the end.
    assert.equal(raw.rim, false); assert.equal(raw.end_joists, false);
    assert.ok(raw.joists.spacing + 45 / 2 > U); assert.match(result.error, /no joist layer remains/); smallRefused++;
    const restored = make({ ...raw, overrides: [{ do: "add", at: U / 2 }] }); audit(restored);
    assert.equal(restored.facts.heights_mm.floor_top, 670 + 190 + 140);
  } else {
    smallBuilt++; audit(result); auditJoistRuns(result);
    assert.deepEqual(make(result.payload.made_by!.params).payload.parts, result.payload.parts);
    const commons = result.geom.members.filter(m => m.kind === "joist");
    const removed = { ...raw, overrides: commons.map(m => ({ do: "remove", member: m.id })) };
    if (!raw.rim && !raw.end_joists) refuse(removed, /no joist layer remains/);
    else audit(make(removed));
  }
}
assert.equal(smallBuilt, 522); assert.equal(smallRefused, 78);

// 96 stale move/add/double candidates across both axes, set-out ends and mirrored wings.
// Normal run=V-2*45 with three supports; candidate wing=V/2-45 with one.
for (let n = 0; n < 96; n++) {
  const U = pick([6000, 7500, 9000]), V = pick([3200, 4000, 4800]), jd = pick([120, 140, 190]), jt = pick([35, 45, 70]);
  const dir = n % 2 ? "x" : "y", end = n % 4 < 2 ? "start" : "end", mirror = n % 8 < 4, action = n % 3;
  const centre = U - 1500, cut = action === 2 ? centre + jt / 2 : U - 1000;
  let points = [[0, 0], [cut, 0], [cut, V / 2], [U, V / 2], [U, V], [0, V]];
  if (mirror) points = points.map(([x, y]) => [x, V - y]);
  if (dir === "y") points = points.map(([x, y]) => [y, x]);
  const raw = { ...base, outline: { points }, bearer_direction: dir,
    supports: { grid: { lines: [100, U / 4, U - 1600, U - 100] }, size: [100, 100], height: 1000 - 190 - jd },
    bearers: { ...base.bearers, grid: { lines: [100, V / 2 + (mirror ? 100 : -100), V - 100] }, stock_length: U },
    joists: { ...base.joists, size: [jd, jt], spacing: 1500, set_out_from: end }, rim: { size: [jd, 45] }, end_joists: false, blocking: false };
  const member = `j${end === "start" ? centre : U - centre}`;
  const override = action === 0 ? { do: "move", member, by: 1000 } : action === 1 ? { do: "add", at: U - 500 } : { do: "double", member, side: "end" };
  const unchanged = make(raw), retained = make({ ...raw, overrides: [override] });
  assert.match(retained.facts.overrides[0].result, /not applied.*fewer than two/);
  assert.deepEqual(retained.payload.parts, unchanged.payload.parts); audit(retained);
  assert.deepEqual(make(retained.payload.made_by!.params).payload.parts, retained.payload.parts);
}
console.log(`floor frame: rectangle ${rectangle.facts.parts}, L ${l.facts.parts}, opening ${opening.facts.parts}, joined ${joined.facts.parts}; 1140 seeded inputs (1062 built, 78 explicit empty-layer refusals), rebuilds and variants audited; zero missing joist runs; exact 400-part boundary; cut lists, labels and layouts passed`);
