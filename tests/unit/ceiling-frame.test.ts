import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { makeCeilingFrame, type CeilingMade, MAX_CEILING_PARTS } from "../../src/workshop/ceiling-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { modelProblem, CEILING_RECIPE } from "../../src/store/model.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages, labelsPdf } from "../../src/workshop/labels.js";
import { provedLayouts, layoutShapes } from "../../src/workshop/layout.js";
import { checkLayout } from "../../src/shared/cutting/checker.js";
import type { CuttingInput } from "../../src/shared/cutting/types.js";

const near = (a: number, b: number, why = "measurement") => assert.ok(Math.abs(a - b) <= 0.1, `${why}: ${a} versus ${b}`);
function made(raw: unknown): CeilingMade { const got = makeCeilingFrame(raw); assert.ok(!("error" in got), "error" in got ? `${got.error} Input: ${JSON.stringify(raw)}` : ""); return got as CeilingMade; }
function refused(raw: unknown) { const got = makeCeilingFrame(raw); assert.ok("error" in got, "expected a refusal"); return got as { error: string; missing?: string[] }; }
const base = { tag: "C1", outline: { length: 6000, width: 4000 }, plate_height: 2700, plate_width: 90, joists: { size: [140, 45], spacing: 450 } };

/** Independent solid audit: project actual CSG vertices onto the world grain vector.
 * It never calls the maker's plan helpers, station or support routines.
 */
function audit(m: CeilingMade) {
  assert.equal(modelProblem(m.payload), null);
  const b = buildModel(m.payload);
  assert.equal(b.parts.length, m.facts.parts);
  assert.equal(m.facts.positions.filter(p => p.modelled).length, b.parts.length);
  assert.equal(new Set(m.facts.positions.map(p => p.member)).size, m.facts.positions.length);
  const ph = (m.geom.r.input.site?.turn ?? 0) * Math.PI / 180;
  const origin = m.geom.r.input.site?.origin ?? [0, 0];
  const world = (p: number[]) => [origin[0] + p[0] * Math.cos(ph) - p[1] * Math.sin(ph), origin[1] + p[0] * Math.sin(ph) + p[1] * Math.cos(ph), p[2]];
  const measured = new Map<string, { name: string; length: number; sec: number[] }>();
  for (const p of b.parts) {
    const pos = m.facts.positions.find(f => f.member === p.id)!; assert.ok(pos && pos.modelled);
    const vs = p.polys.flatMap(f => f.v);
    const a = pos.from_mm, e = pos.to_mm;
    const expected = [[a[0], a[1], a[2]], [e[0], a[1], a[2]], [e[0], e[1], a[2]], [a[0], e[1], a[2]], [a[0], a[1], e[2]], [e[0], a[1], e[2]], [e[0], e[1], e[2]], [a[0], e[1], e[2]]].map(world);
    for (const v of vs) assert.ok(expected.some(q => Math.hypot(...v.map((x, k) => x - q[k])) <= 0.1), `${p.id} vertex not in reported box`);
    for (const v of expected) assert.ok(vs.some(q => Math.hypot(...v.map((x, k) => x - q[k])) <= 0.1), `${p.id} reported corner missing`);
    const angle = pos.angle_deg * Math.PI / 180;
    const u = pos.axis === "z" ? [0, 0, 1] : [Math.cos(angle), Math.sin(angle), 0];
    const n = pos.axis === "z" ? [1, 0, 0] : [-u[1], u[0], 0];
    const span = (ax: number[]) => { const qs = vs.map(v => v.reduce((s, x, i) => s + x * ax[i], 0)); return Math.max(...qs) - Math.min(...qs); };
    const len = span(u); near(len, pos.length_mm, `${p.id} length`);
    if ((p.name === "Ceiling joist" || p.name === "Trimming joist") && m.geom.r.joists.max_length !== undefined) assert.ok(len <= m.geom.r.joists.max_length + 1e-6, `${p.id} exceeds stock`);
    const depth = pos.axis === "z" ? span([0, 1, 0]) : span([0, 0, 1]), thick = span(n);
    measured.set(p.id, { name: p.name, length: len, sec: [depth, thick] });
    near(p.volume, (e[0] - a[0]) * (e[1] - a[1]) * (e[2] - a[2]), `${p.id} volume`);
    assert.deepEqual(p.cutEffects, []);
    // Every long edge really has the reported plan angle (modulo 180).
    if (pos.axis !== "z") {
      const faceEdges = p.polys.flatMap(f => f.v.map((v, i) => f.v[(i + 1) % f.v.length].map((x, k) => x - v[k])));
      assert.ok(faceEdges.some(v => Math.abs(Math.hypot(...v) - len) < 0.1 && Math.abs(v[2]) < 0.1 && Math.abs(v[0] * u[1] - v[1] * u[0]) < 0.1));
    }
  }
  if (!m.facts.batten_family) {
    for (const [name, count] of Object.entries(m.facts.members)) assert.equal(b.parts.filter(p => p.name === name).length, count);
    for (const row of m.facts.lengths) {
      const actual = [...measured.values()].filter(p => p.name === row.kind && Math.abs(p.length - row.length_mm) < 0.1 && [...p.sec].sort((a, b) => a - b).every((v, i) => Math.abs(v - [...row.section_mm].sort((a, b) => a - b)[i]) < 0.1));
      assert.equal(actual.length, row.count, `${row.kind} count for ${row.length_mm}`);
    }
    for (const tot of m.facts.metres_by_section) {
      const sizes = tot.section.split(" x ").map(Number).sort((a, b) => a - b);
      const actual = [...measured].filter(([id, p]) => b.parts.find(q => q.id === id)!.material !== "steel" && [...p.sec].sort((a, b) => a - b).every((v, i) => Math.abs(v - sizes[i]) < 0.1));
      near(actual.reduce((s, [, p]) => s + p.length, 0), tot.total_mm, "section total");
      assert.equal(actual.length, tot.members); near(tot.metres * 1000, tot.total_mm);
    }
  }
  for (const c of m.facts.joist_centres_mm) {
    const p = b.parts.find(p => p.id === c.member)!;
    const vs = p.polys.flatMap(f => f.v);
    const local = vs.map(v => [(v[0] - origin[0]) * Math.cos(ph) + (v[1] - origin[1]) * Math.sin(ph), -(v[0] - origin[0]) * Math.sin(ph) + (v[1] - origin[1]) * Math.cos(ph)]);
    const k = c.axis === "x" ? 1 : 0;
    const centre = (Math.min(...local.map(v => v[k])) + Math.max(...local.map(v => v[k]))) / 2;
    near(centre, c.plan_centre_mm, `${p.id} centre`);
    const r = m.facts.rooms.find(r => r.tag === c.room)!;
    const start = k === 0 ? r.x0 : r.y0, end = k === 0 ? r.x1 : r.y1;
    near(c.from_set_out_mm, m.geom.r.joists.set_out_from === "end" ? end - centre : centre - start);
    near(Math.min(...vs.map(v => v[2])), m.facts.underside_joists_mm);
  }
  for (const row of [...m.facts.joist_spans, ...m.facts.beam_spans]) {
    assert.ok(b.parts.some(p => p.id === row.member));
    assert.equal(row.spans_mm.length, row.supports.length - 1);
    assert.equal(new Set(row.supports.map(s => JSON.stringify([s.kind, s.tag, s.at_mm]))).size, row.supports.length, "one support entry per physical plate");
    row.spans_mm.forEach((s, i) => near(s, row.supports[i + 1].at_mm - row.supports[i].at_mm));
    for (const support of row.supports) {
      if (support.kind === "wall") {
        // A support's two explicit endpoints define its centre line independently of the layout.
        const w = [...m.geom.r.walls, ...m.geom.r["internal"]].find(w => w.tag === support.tag)!;
        assert.ok(w); const pos = m.facts.positions.find(p => p.member === row.member)!;
        near(support.at_mm, pos.axis === "x" ? (w.from[0] + w.to[0]) / 2 : (w.from[1] + w.to[1]) / 2);
      } else {
        const p = m.facts.positions.find(p => p.member === support.tag)!;
        assert.ok(p); const member = m.facts.positions.find(p => p.member === row.member)!;
        const k = member.axis === "x" ? 0 : 1; near(support.at_mm, (p.from_mm[k] + p.to_mm[k]) / 2);
      }
    }
  }
  for (const j of m.facts.joins) {
    const a = m.facts.positions.find(p => p.member === j.members[0])!, e = m.facts.positions.find(p => p.member === j.members[1])!;
    const k = a.axis === "x" ? 0 : 1, q = 1 - k;
    near(a.to_mm[k] - e.from_mm[k], j.length_mm);
    near((a.to_mm[k] + e.from_mm[k]) / 2, j.at_mm);
    if (j.kind === "lap") near(Math.abs((a.from_mm[q] + a.to_mm[q] - e.from_mm[q] - e.to_mm[q]) / 2), a.to_mm[q] - a.from_mm[q]);
    // Independently intersect each physical piece with the named plate footprint.
    const wall = m.geom.r["internal"].find(w => w.tag === j.wall)!;
    const wallLo = [Math.min(wall.from[0], wall.to[0]), Math.min(wall.from[1], wall.to[1])];
    const wallHi = [Math.max(wall.from[0], wall.to[0]), Math.max(wall.from[1], wall.to[1])];
    wallLo[k] -= wall.width / 2; wallHi[k] += wall.width / 2;
    for (const p of [a, e]) for (const d of [0, 1]) assert.ok(Math.min(p.to_mm[d], wallHi[d]) - Math.max(p.from_mm[d], wallLo[d]) > 1e-6, `${p.member} misses ${j.wall}`);
  }
  // For these right-angled solids a positive intersection in all three axes is a real overlap.
  const unturned = buildModel({ ...m.payload, parts: m.payload.parts.map(p => {
    if (!m.geom.r.input.site) return p;
    const pos = m.facts.positions.find(f => f.member === p.id)!;
    return { ...p, at: pos.from_mm as [number, number, number], rot: undefined };
  }) });
  for (let i = 0; i < unturned.parts.length; i++) for (let j = i + 1; j < unturned.parts.length; j++) {
    const a = unturned.parts[i].bbox, e = unturned.parts[j].bbox;
    assert.ok([0, 1, 2].some(k => Math.min(a.max[k], e.max[k]) - Math.max(a.min[k], e.min[k]) <= 0.001), `${unturned.parts[i].id} overlaps ${unturned.parts[j].id}`);
  }
  for (const o of m.geom.r.input.openings ?? []) {
    const lo = [...o.at, m.facts.underside_joists_mm], hi = [o.at[0] + o.length, o.at[1] + o.width, lo[2] + (o.clear_height ?? m.geom.r.joists.size![0])];
    for (const p of unturned.parts) assert.ok([0, 1, 2].some(k => Math.min(p.bbox.max[k], hi[k]) - Math.max(p.bbox.min[k], lo[k]) <= 0.001), `${p.id} enters ${o.tag} clear space`);
  }
  // Independent point-in-polygon ray casting at vertices, edge midpoints and cell midpoints.
  const poly = m.geom.r.poly;
  const contains = (x: number, y: number) => {
    let hits = 0;
    for (let i = 0; i < poly.length; i++) {
      const [ax, ay] = poly[i], [bx, by] = poly[(i + 1) % poly.length];
      if (Math.abs((bx - ax) * (y - ay) - (by - ay) * (x - ax)) < 0.01 && x >= Math.min(ax, bx) - 0.01 && x <= Math.max(ax, bx) + 0.01 && y >= Math.min(ay, by) - 0.01 && y <= Math.max(ay, by) + 0.01) return true;
      if ((ay > y) !== (by > y) && ax + (y - ay) * (bx - ax) / (by - ay) > x) hits++;
    }
    return hits % 2 === 1;
  };
  for (const p of m.facts.positions) for (const u of [0, 0.5, 1]) for (const v of [0, 0.5, 1]) assert.ok(contains(p.from_mm[0] + u * (p.to_mm[0] - p.from_mm[0]), p.from_mm[1] + v * (p.to_mm[1] - p.from_mm[1])), `${p.member} outside`);
  for (const p of m.geom.members.filter(p => p.name === "Ceiling batten")) for (const w of [...m.geom.r.walls, ...m.geom.r["internal"]]) {
    const horizontal = w.from[1] === w.to[1];
    const x0 = horizontal ? Math.min(w.from[0], w.to[0]) : w.from[0] - w.width / 2;
    const x1 = horizontal ? Math.max(w.from[0], w.to[0]) : w.from[0] + w.width / 2;
    const y0 = horizontal ? w.from[1] - w.width / 2 : Math.min(w.from[1], w.to[1]);
    const y1 = horizontal ? w.from[1] + w.width / 2 : Math.max(w.from[1], w.to[1]);
    assert.ok(Math.min(p.x1, x1) - Math.max(p.x0, x0) <= 0.001 || Math.min(p.y1, y1) - Math.max(p.y0, y0) <= 0.001, `${p.id} intersects plate ${w.tag}`);
  }
}

// Hand sums: 6000 / 450 = 13 remainder 150; centres 450 through 5850,
// plus two flush edge joists at 22.5 and 5977.5: 15 sticks of 4000 = 60000 mm.
// Outside plates 90 wide have centre lines at y 45 and 3955: span 3910.
const plain = made(base); audit(plain);
assert.equal(plain.payload.made_by!.recipe, CEILING_RECIPE);
assert.deepEqual(plain.facts.members, { "Ceiling joist": 15 });
assert.deepEqual(plain.facts.lengths, [{ kind: "Ceiling joist", section_mm: [140, 45], length_mm: 4000, count: 15 }]);
assert.deepEqual(plain.facts.joist_centres_mm.map(p => p.from_set_out_mm), [22.5, ...Array.from({ length: 13 }, (_, i) => 450 * (i + 1)), 5977.5]);
assert.ok(plain.facts.joist_spans.every(p => p.spans_mm.join() === "3910"));
assert.equal(plain.facts.metres_by_section[0].total_mm, 15 * 4000);
assert.match(plain.facts.rooms[0].why, /y is the short way/);

// The same sticks under a beam at y 2000: spans 2000 - 45 = 1955 each.
// Beam is 6000 square end to square end; wall centres x 45 to 5955 give 5910.
const beamIn = { ...base, hanging_beams: [{ tag: "HB1", from: [0, 2000], to: [6000, 2000], size: [240, 90] }] };
const beam = made(beamIn); audit(beam);
assert.equal(beam.payload.parts.length, 16);
assert.ok(beam.facts.joist_spans.every(p => p.spans_mm.join() === [1955, 1955].join()));
assert.deepEqual(beam.facts.beam_spans[0].spans_mm, [5910]);
assert.equal(beam.facts.metres_by_section.find(s => s.section === "240 x 90")!.total_mm, 6000);

// L: lower room 6000 by 2000, upper wing 3000 by 2000; internal wall at y 2000.
// Common x centres 450 through 2700 continue into the wing, plus x 22.5: 7 runs.
// Seven 4000 runs split with a 600 lap: each piece 2000 + 300 = 2300.
// Other lower runs: 8 of 2000; the upper edge x 2977.5 adds one 2000.
// Therefore 14 of 2300 + 9 of 2000 = 50200 mm, 23 sticks, seven laps.
const lInput = { ...base, outline: { points: [[0, 0], [6000, 0], [6000, 2000], [3000, 2000], [3000, 4000], [0, 4000]] }, internal_walls: [{ tag: "IW1", from: [0, 2000], to: [3000, 2000], width: 90 }], joists: { ...base.joists, max_length: 2500, joins: { kind: "lap", lap_length: 600 } } };
const l = made(lInput); audit(l);
assert.equal(l.facts.joins.length, 7); assert.equal(l.payload.parts.length, 23);
assert.equal(l.facts.lengths.find(x => x.length_mm === 2300)!.count, 14);
assert.equal(l.facts.lengths.find(x => x.length_mm === 2000)!.count, 9);
assert.equal(l.facts.metres_by_section[0].total_mm, 14 * 2300 + 9 * 2000);
assert.ok(l.facts.joins.every(j => j.wall === "IW1" && j.from_mm === 1700 && j.to_mm === 2300));
const butt = made({ ...lInput, joists: { ...base.joists, max_length: 2500, joins: { kind: "butt" } } }); audit(butt);
assert.ok(butt.facts.joins.every(j => j.length_mm === 0));

// Clear manhole x 1050..1650, y 1400..2000; framing all 140 by 45.
// Two full trimming joists of 4000 at x 1027.5 and 1672.5, each 1005-922.5 = 1777.5-1695 = 82.5
// clear of the 900 and 1800 joists, more than a joist, so none is left out.
// Set-out joists x 1350 split: near 1400 - 45 = 1355; far 4000 - 2045 = 1955.
// Fourteen full common/edge joists remain: 14*4000 + 1355 + 1955 = 59310.
// Two trimming joists add 8000 and two 600 trimmers add 1200: total 68510, 20 sticks.
const holeIn = { ...base, openings: [{ tag: "M1", at: [1050, 1400], length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }] };
const hole = made(holeIn); audit(hole);
assert.deepEqual(hole.facts.members, { "Trimming joist": 2, Trimmer: 2, "Ceiling joist": 16 });
assert.equal(hole.payload.parts.length, 20);
assert.equal(hole.facts.metres_by_section[0].total_mm, 14 * 4000 + 1355 + 1955 + 8000 + 1200);
assert.deepEqual(hole.facts.lengths.filter(x => x.kind === "Trimmer").map(x => [x.count, x.length_mm]), [[2, 600]]);

// Unchanged shop outputs: every solid is counted, labelled and fits a proved cutting layout.
for (const m of [plain, beam, l, hole, made({ ...holeIn, battens: { size: [70, 35], spacing: 450 } })]) {
  const list = makeCutList(m.payload, "Sample ceiling");
  assert.equal(list.pieces, m.payload.parts.length);
  assert.equal(labelPages(list, "medium", "2026-01-03").reduce((s, p) => s + p.labels.length, 0), list.pieces);
  assert.ok(labelsPdf(list, "small", "2026-01-03").length > 100);
  for (const row of list.rows) {
    const p = m.geom.members.find(p => p.id === m.payload.parts[row.parts[0]].id)!;
    near(row.length, p.length_mm); near(row.quantity, row.parts.length);
  }
  const groups = new Map<string, typeof list.rows>();
  for (const row of list.rows) { const k = [row.width, row.thickness].join("/"); groups.set(k, [...groups.get(k) ?? [], row]); }
  for (const rows of groups.values()) {
    const r = rows[0];
    const input: CuttingInput = { mode: "lengths", pieces: rows.flatMap(row => Array.from({ length: row.quantity }, (_, n) => ({ id: `${row.mark}:${n + 1}`, mark: row.mark, length: row.length, width: row.width, thickness: row.thickness, material: "pine", grain: "length" as const }))), onHand: [], buy: [{ id: "stock", length: 6500, width: r.width, thickness: r.thickness, material: "pine", grain: "length", count: 100, offcut: false }], blade: 3, trim: 0, allowTurning: false };
    const layouts = provedLayouts(input); assert.ok(layouts.length);
    for (const result of layouts) { assert.ok(checkLayout(input, result).ok); assert.equal(result.boards.reduce((s, b) => s + b.pieces.length, 0), input.pieces.length); assert.ok(layoutShapes(result, 0, "lengths").length); }
  }
}

// Explicit rectangular ties and secondary beams, with no invented hanger geometry.
for (const kind of ["bought_tie", "timber_tie"]) {
  const tied = made({ ...beamIn, hanging_beams: [{ ...beamIn.hanging_beams[0], fixing: { kind, size: [35, 10], length: 200 } }] }); audit(tied);
  assert.equal(tied.payload.parts.filter(p => p.name.endsWith("tie")).length, 15);
}
const furnishedRoom = made({ ...beamIn, hanging_beams: [{ ...beamIn.hanging_beams[0], fixing: { kind: "bought_tie", size: [35, 3], length: 200 } }], battens: { size: [70, 35], spacing: 600 } });
audit(furnishedRoom); assert.equal(furnishedRoom.payload.parts.length, 37);
assert.deepEqual(furnishedRoom.facts.members, { "Hanging beam": 1, "Ceiling joist": 15, "Bought tie": 15, "Ceiling batten": 6 });
assert.deepEqual(furnishedRoom.facts.lengths.filter(p => p.kind === "Ceiling batten").map(p => [p.count, p.length_mm]), [[6, 5820]]);
const secondary = made({ ...base, strutting_beams: [{ tag: "SB1", from: [0, 1600], to: [6000, 1600], size: [190, 45], underside: 3100 }], counter_beams: [{ tag: "CB1", from: [0, 2400], to: [6000, 2400], size: [190, 45], underside: 3100 }] }); audit(secondary);
const longNamesInput = { ...holeIn, joists: { ...base.joists, spacing: 450.123456 }, hanging_beams: [{ tag: "HB1234567890", from: [0, 3000], to: [6000, 3000], size: [240, 90], fixing: { kind: "bought_tie", size: [25, 3], length: 200 } }] };
const longNames = made(longNamesInput); audit(longNames);
assert.ok(longNames.payload.parts.every(p => p.id.length <= 40));
assert.deepEqual(made(longNamesInput).payload, longNames.payload);

// Boundaries: exact spacing divide does not create a centre on an outer face;
// the flush end stick occupies that end, with a distinct running centre.
const exact = made({ ...base, joists: { size: [140, 45], spacing: 600 } }); audit(exact);
assert.equal(exact.payload.parts.length, 11);
assert.ok(!exact.payload.parts.some(p => p.id.endsWith("s6000")));
const landed = made({ ...base, joists: { size: [140, 45], spacing: 600 }, overrides: [{ do: "move", member: "room1-J-s600", by: -577.5 }] });
assert.match(landed.facts.overrides[0].result, /overlap/);
audit(made({ ...base, outline: { length: 500, width: 500 }, joists: { size: [19, 10], spacing: 100 } }));
audit(made({ ...base, joists: { size: [600, 300], spacing: 1200 } }));
const limit = made({ ...base, outline: { length: 30000, width: 1000 }, joists: { size: [90, 35], spacing: 100 }, internal_walls: [{ tag: "I1", from: [0, 500], to: [9900, 500], width: 90 }], overrides: Array.from({ length: 33 }, (_, i) => ({ do: "double", member: `room1-J-s${(i + 1) * 100}`, side: "end" })) });
assert.ok(limit.payload.parts.length <= MAX_CEILING_PARTS);
const exactLimitInput = { ...base, outline: { length: 30000, width: 1000 }, joists: { size: [90, 35], spacing: 100, joins: { kind: "butt", walls: ["I1"] } }, internal_walls: [{ tag: "I1", from: [0, 500], to: [9800, 500], width: 90 }] };
const exactLimit = made(exactLimitInput); assert.equal(exactLimit.payload.parts.length, MAX_CEILING_PARTS); audit(exactLimit);
assert.match(refused({ ...exactLimitInput, internal_walls: [{ tag: "I1", from: [0, 500], to: [9900, 500], width: 90 }] }).error, /401 solid members/);
const family = made({ ...base, outline: { length: 30000, width: 25000 }, joists: { size: [240, 45], spacing: 100 }, battens: { size: [35, 19], spacing: 100 } });
assert.ok(family.facts.batten_family && family.payload.parts.length <= MAX_CEILING_PARTS);
assert.equal(family.facts.members["Ceiling batten"], 247);
assert.equal(makeCutList(family.payload, "Large sample").pieces, family.payload.parts.length, "counted family limitation is explicit");

// All missing values together; unknown nested fields, slopes, malformed outlines and impossible joins refused.
test("all missing values include clearance when a beam section is unresolved", () => {
  // The line y=1000 runs along the hole's y=1000 face; any positive
  // beam thickness crosses it. Ask for the section and height together.
  assert.deepEqual(refused({ tag: "C0", joists: {}, hanging_beams: [{ tag: "H0", from: [0, 1000], to: [6000, 1000], fixing: { kind: "timber_tie" } }], openings: [{ tag: "M0", at: [1000, 1000], length: 600, width: 600 }], battens: {} }).missing, ["the outline (rectangle length and width, or right-angled points)", "the plate height above the floor", "the outside plates' width", "the joist size", "the joist centres", "the batten size (width and thickness laid flat)", "the batten centres", "H0's beam size", "H0's tie size", "H0's tie length", "M0's trimmer size", "M0's trimming joist size", "M0's clear height above the joist underside"]);
});
for (const raw of [
  { ...base, slope: 5 }, { ...base, joists: { ...base.joists, spacing: 0 } }, { ...base, joists: { ...base.joists, guessed: true } },
  { ...base, outline: { points: [[0, 0], [6000, 0], [5900, 4000], [0, 4000]] } },
  { ...base, outline: { points: [[0, 0], [6000, 0], [6000, 4000], [2000, 4000], [2000, -1000], [0, -1000]] } },
  { ...base, joists: { ...base.joists, max_length: 2400, joins: { kind: "butt" } } },
  { ...base, joists: { ...base.joists, joins: { kind: "butt", walls: ["missing"] } } },
  { ...base, internal_walls: [{ tag: "I1", from: [3000, 0], to: [3000, 4000], width: 90 }], joists: { ...base.joists, direction: "y", joins: { kind: "butt", walls: ["I1"] } } },
  { ...beamIn, hanging_beams: [{ ...beamIn.hanging_beams[0], underside: 3000 }] },
  { ...holeIn, openings: [{ ...holeIn.openings[0], at: [0, 0] }] },
  { ...holeIn, openings: [{ ...holeIn.openings[0], trimmer: { size: [190, 45] } }] },
]) { const e = refused(raw).error; assert.ok(e.endsWith(".")); assert.ok(!e.includes("\n")); }

// A fixed seed covers rectangles, L outlines, internal-wall laps and butts, openings,
// hanging beams and ties, battens, both directions and set-out ends, fractional sizes.
let seed = 0x51c37;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
let count = 0, totalParts = 0;
for (let n = 0; n < 240; n++) {
  let dx = 4000 + Math.floor(random() * 4000), dy = 2800 + Math.floor(random() * 1000);
  const sp = [300, 450, 600][Math.floor(random() * 3)];
  if (n % 12 === 1) { dx = Math.floor(dx / sp) * sp; dy = Math.floor(dy / sp) * sp; }
  const raw: Record<string, unknown> = { ...base, outline: { length: dx, width: dy }, joists: { size: [90 + 10 * Math.floor(random() * 10), 35], spacing: sp, ...(n % 5 === 0 ? { direction: "x" } : {}), set_out_from: n % 2 ? "end" : "start" } };
  if (n % 6 === 0) { raw.outline = { points: [[0, 0], [dx, 0], [dx, dy / 2], [dx / 2, dy / 2], [dx / 2, dy], [0, dy]] }; raw.joists = { size: [140, 35], spacing: sp, direction: "y", joins: { kind: n % 12 ? "butt" : "lap", ...(n % 12 ? {} : { lap_length: 400 }), walls: ["I1"] } }; raw.internal_walls = [{ tag: "I1", from: [0, dy / 2], to: [dx / 2, dy / 2], width: 90 }]; }
  else if (n % 6 === 1) raw.hanging_beams = [{ tag: "H1", from: n % 5 === 0 ? [dx / 2, 0] : [0, dy / 2], to: n % 5 === 0 ? [dx / 2, dy] : [dx, dy / 2], size: [240, 90], ...(n % 12 === 1 ? { fixing: { kind: "bought_tie", size: [25, 3], length: 230 } } : {}) }];
  else if (n % 6 === 2) { raw.joists = { size: [140, 35], spacing: sp }; raw.openings = [{ tag: "M1", at: [sp * 2 - 100, 1000], length: 500, width: 600, trimmer: { size: [140, 35] }, trimming_joist: { size: [140, 35] } }]; }
  if (n % 4 === 0 && n % 6 !== 0) raw.battens = { size: [70, 19], spacing: 450 };
  const m = made(raw); audit(m); count++; totalParts += m.payload.parts.length;
  assert.deepEqual(made(raw).payload, m.payload, "stable IDs and solids");
  const saved = m.payload.made_by!.params;
  assert.deepEqual(made(saved).payload, m.payload, "saved parameters rebuild exactly");
  // A parameter change followed by its opposite restores the first model.
  const raised = made({ ...saved, plate_height: 2800 });
  assert.deepEqual(made({ ...raised.payload.made_by!.params, plate_height: 2700 }).payload, m.payload);
  // A removable owner change persists after an unrelated rebuild, and dropping it restores geometry.
  const target = m.geom.members.find(p => p.name === "Ceiling joist" && !p.id.includes("-p") && !p.id.includes("-near") && !p.id.includes("-far"))!;
  const own = made({ ...saved, overrides: [{ do: "remove", member: target.id }] });
  assert.equal(own.facts.overrides[0].result, "done");
  assert.deepEqual(made(own.payload.made_by!.params).payload, own.payload);
  assert.ok(!own.payload.parts.some(p => p.id === target.id));
  const opposite = { ...own.payload.made_by!.params }; delete opposite.overrides;
  assert.deepEqual(made(opposite).payload, m.payload);
  assert.match(refused({ ...raw, overhang: 100 }).error, /named values/);
}
assert.ok(count >= 200);
console.log(`ceiling maker: hand cases ${[plain, beam, l, hole].map(m => m.payload.parts.length).join(', ')} solids; seeded audit ${count} inputs, ${totalParts} solids, within 0.1 mm`);

test("opening side members require actual end supports on both axes", () => {
  for (const axis of ["x", "y"]) {
    // In y: near faces 955..1000, far faces 1600..1645; wall ends at 900.
    // Both members stop at 2000; next plate starts at 3910: 1910 of air.
    // Transposing all coordinates gives the same hand sum in x.
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const input = { ...base, outline: axis === "y" ? base.outline : { length: 4000, width: 6000 },
      joists: { ...base.joists, direction: axis },
      internal_walls: [{ tag: "I", from: swap([0, 2000]), to: swap([900, 2000]), width: 90 }],
      overrides: [{ do: "remove", member: "room1-J-s1350" }],
      openings: [{ tag: "O", at: swap([1000, 600]), length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }] };
    assert.match(refused(input).error, /O-TJ-(near|far).*support.*end/);
  }
});

test("lap pieces must both contact the named wall, including automatic joins", () => {
  for (const axis of ["x", "y"]) for (const automatic of [false, true]) {
    // Shifted centre 1350+45=1395, near face 1395-22.5=1372.5.
    // Wall ends at 1350: 22.5 gap. Transposition preserves the gap.
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const input = { ...base, outline: axis === "y" ? base.outline : { length: 4000, width: 6000 },
      internal_walls: [{ tag: "I1", from: swap([0, 2000]), to: swap([1350, 2000]), width: 90 }],
      joists: { ...base.joists, direction: axis, ...(automatic ? { max_length: 2600 } : {}),
        joins: { kind: "lap", lap_length: 600, ...(automatic ? {} : { walls: ["I1"] }) } } };
    if (automatic) assert.match(refused(input).error, /s1800.*cannot reach/);
    const removals = automatic ? [...Array.from({ length: 10 }, (_, i) => ({ do: "remove", member: `room1-J-s${1800 + i * 450}` })), { do: "remove", member: "room1-J-end" }] : [];
    const m = made({ ...input, overrides: removals }); audit(m);
    // Four runs cross I1 (edge,450,900,1350). 15*4000+4*600=62400.
    // The clear negative side has centre 1350-45=1305 and contacts I1.
    assert.equal(m.facts.metres_by_section[0].total_mm, automatic ? 4 * 4600 : 62400);
    assert.equal(m.facts.joist_centres_mm.find(c => c.member === "room1-J-s1350-p2")!.plan_centre_mm, 1305);
    // Block that side with an explicitly doubled run. The positive side still
    // misses the wall by 22.5, so neither side is available.
    assert.match(refused({ ...input, overrides: [...removals, { do: "double", member: "room1-J-s1350", side: "start" }] }).error, /lap piece has no clear side/);
  }
});

test("three and four aligned rooms merge fully before explicit or automatic joins", () => {
  for (const axis of ["x", "y"]) for (const automatic of [false, true]) for (const extra of [false, true]) {
    // 15 runs, walls at 1000 and 3000, cuts 1300+2600+1300=5200.
    // 15*5200=78000 and 15*2=30 laps. A fourth room adds a wall
    // at 5000 and 2000 of run plus 600 of lap: 15*7800=117000, 45 laps.
    const length = extra ? 6000 : 4000, stops = extra ? [1000, 3000, 5000] : [1000, 3000];
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const walls = stops.map((at, i) => ({ tag: `I${i + 1}`, from: swap([0, at]), to: swap([6300, at]), width: 90 }));
    const m = made({ ...base, outline: axis === "y" ? { length: 6300, width: length } : { length, width: 6300 }, internal_walls: walls,
      joists: { ...base.joists, direction: axis, max_length: 2600,
        joins: { kind: "lap", lap_length: 600, ...(automatic ? {} : { walls: walls.map(w => w.tag) }) } } });
    assert.equal(m.facts.joins.length, extra ? 45 : 30);
    assert.equal(m.facts.members["Ceiling joist"], extra ? 60 : 45);
    assert.equal(m.facts.metres_by_section[0].total_mm, extra ? 117000 : 78000);
    audit(m);
  }
});

test("outside plate footprints cannot block clear openings on any edge", () => {
  for (const at of [[45, 1000], [5355, 1000], [1000, 45], [1000, 3355]]) {
    // Plate depth 90 minus inset 45 = 45; 45*600=27000 blocked area.
    assert.match(refused({ ...holeIn, openings: [{ ...holeIn.openings[0], at }] }).error, /framing reaches a wall/);
  }
  // A flush framing face at x=90 has zero plate overlap; it must work.
  audit(made({ ...holeIn, openings: [{ ...holeIn.openings[0], at: [135, 1000] }] }));
});

test("touching end stations are set out, then left out beside the edge joist", () => {
  for (const axis of ["x", "y"]) for (const end of ["start", "end"]) {
    // 13 common centres plus 2 edges set out. Faces 5850+22.5 and 5895-22.5 both equal 5872.5:
    // the last common touches the edge joist (0 clear, under one joist), so it is left out.
    // The space from the edge (5895) back to 5400 is 495, one joist (45) over 450: nothing moves.
    // 12 commons + 2 edges = 14; 14*4000=56000.
    const m = made({ ...base, outline: axis === "y" ? { length: 5917.5, width: 4000 } : { length: 4000, width: 5917.5 },
      joists: { ...base.joists, direction: axis, set_out_from: end } });
    assert.equal(m.facts.members["Ceiling joist"], 14);
    assert.equal(m.facts.metres_by_section[0].total_mm, 56000); audit(m);
    const edge = end === "start" ? "room1-J-end" : "room1-J-start";
    assert.deepEqual(m.facts.omitted, [`room1-J-s5850: left out, 0 mm clear of edge joist ${edge} (less than one joist, 45 mm); the space from ${edge} to room1-J-s5400 is 495 mm centre to centre, no more than one joist over the stated 450, so it stays`]);
    // Batten width 200, room length 4300=10*400+1.5*200.
    // Row at 4000 ends at 4100; end row starts at 4300-200=4100.
    // Start/end rows sit over plates; 10 interior rows of 6000-180=5820 remain.
    const b = made({ ...base, outline: axis === "y" ? { length: 6000, width: 4300 } : { length: 4300, width: 6000 },
      joists: { ...base.joists, direction: axis, set_out_from: end }, battens: { size: [200, 19], spacing: 400 } });
    assert.equal(b.facts.members["Ceiling batten"], 10);
    assert.equal(b.facts.lengths.find(r => r.kind === "Ceiling batten")!.length_mm, 5820); audit(b);
  }
});

test("overhead opening clearance is supplied and checked against every beam kind", () => {
  for (const key of ["hanging_beams", "strutting_beams", "counter_beams"]) {
    const underside = key === "hanging_beams" ? 2840 : 3100;
    const beam = { tag: "B", from: [0, 1600], to: [6000, 1600], size: [240, 90], underside };
    const input = { ...holeIn, [key]: [beam] };
    // Joist underside 2700; hanging beam underside 2840: 140 clear.
    // Other beam undersides 3100: 400 clear. One more mm hits the beam.
    assert.deepEqual(refused(input).missing, ["M1's clear height above the joist underside"]);
    const gap = underside - 2700;
    const withHeight = (height: number) => ({ ...input, openings: [{ ...holeIn.openings[0], clear_height: height }] });
    audit(made(withHeight(gap)));
    assert.match(refused(withHeight(gap + 1)).error, /M1.*clear height.*B/);
    assert.match(refused(withHeight(139)).error, /clear height.*joist depth/);
    // A beam outside the hole needs no clearance decision for that opening.
    audit(made({ ...input, [key]: [{ ...beam, from: [0, 3000], to: [6000, 3000] }] }));
  }
});

test("two intermediate walls do not stand in for actual joist end supports", () => {
  // A declared site with only two internal supports at 1000 and 3000 has
  // 955 from the first plate face (1000-45) to the start, and 955 at the end.
  // Counting two supports used to hide both unsupported ends.
  assert.match(refused({ tag: "Ends", joists: { ...base.joists, direction: "y" },
    site: { item: "sample", arrangement: "Sample supports", origin: [0, 0], turn: 0,
      outline: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], plate_height: 2700, walls: [],
      internal_walls: [1000, 3000].map((at, i) => ({ tag: `I${i}`, from: [0, at], to: [6000, at], width: 90 })) } }).error, /support at its start end/);
});

test("wall-end contact uses the physical width rather than only the member centre", () => {
  // Shifted centre 1395; near face 1372.5. A plate ending there merely
  // touches it. Extending to 1372.625 gives 0.125 of physical contact.
  const input = (wallEnd: number) => ({ ...base,
    internal_walls: [{ tag: "I", from: [0, 2000], to: [wallEnd, 2000], width: 90 }],
    joists: { ...base.joists, direction: "y", joins: { kind: "lap", lap_length: 600, walls: ["I"] } } });
  const touching = made(input(1372.5)); audit(touching);
  // Positive side merely touches the plate end; negative side has real contact.
  assert.equal(touching.facts.joist_centres_mm.find(c => c.member === "room1-J-s1350-p2")!.plan_centre_mm, 1305);
  // Four joined runs: 15*4000+4*600=62400, unchanged by choosing the clear side.
  assert.equal(touching.facts.metres_by_section[0].total_mm, 62400);
  const m = made(input(1372.625)); audit(m);
  assert.equal(m.facts.joist_centres_mm.find(c => c.member === "room1-J-s1350-p2")!.plan_centre_mm, 1395);
  assert.ok(m.facts.joist_spans.find(s => s.member === "room1-J-s1350-p2")!.supports.some(s => s.tag === "I"));
});

test("equal centres and exactly two edge widths allow touching faces", () => {
  // A 500-wide room holds exactly two 250-wide edges: 2*250=500,
  // each 1000 long, for 2000 total. Their faces meet at coordinate 250.
  const edges = made({ ...base, outline: { length: 500, width: 1000 }, joists: { size: [300, 250], spacing: 450, direction: "y" } });
  assert.equal(edges.facts.members["Ceiling joist"], 2);
  assert.equal(edges.facts.metres_by_section[0].total_mm, 2000); audit(edges);
  // At 100 centres, 100-wide regular sticks touch. Flush edges remove
  // overlapping candidates at 100 and 900. The commons at 200 and 800 stand
  // 200-50-100=50 clear of the edges, under one joist, so they are left out; 300
  // and 700 cannot move toward the edges (they would come within a joist of them).
  // 2 edges + 5 commons = 7; seven cuts of 500 give 3500; regular faces still meet exactly.
  const equal = made({ ...base, outline: { length: 1000, width: 500 }, joists: { size: [140, 100], spacing: 100, direction: "y" } });
  assert.equal(equal.facts.members["Ceiling joist"], 7);
  assert.equal(equal.facts.metres_by_section[0].total_mm, 3500); audit(equal);
  assert.deepEqual(equal.facts.joist_centres_mm.map(c => c.plan_centre_mm).sort((a, b) => a - b), [50, 300, 400, 500, 600, 700, 950]);
  // Flat 200-wide battens at 200 centres: interior rows 400 and 600
  // touch at 500; outside rows are over plates. 2*(6000-180)=11640.
  const battens = made({ ...base, outline: { length: 6000, width: 1000 }, battens: { size: [200, 19], spacing: 200 } });
  assert.equal(battens.facts.members["Ceiling batten"], 2);
  assert.equal(battens.facts.metres_by_section.find(s => s.section === "19 x 200")!.total_mm, 11640); audit(battens);
  // Positive overlaps remain refusals: 101-100=1, 201-200=1,
  // and 2*250.5-500=1 for the two edge members.
  assert.match(refused({ ...base, joists: { size: [140, 101], spacing: 100 } }).error, /centres would overlap/);
  assert.match(refused({ ...base, battens: { size: [201, 19], spacing: 200 } }).error, /centres would overlap/);
  assert.match(refused({ ...base, outline: { length: 500, width: 1000 }, joists: { size: [300, 250.5], spacing: 450, direction: "y" } }).error, /too narrow/);
});

test("widened seeded audit covers boundary contact, long room chains and refused details", () => {
  let widenedSeed = 0xcea12026, accepted = 0, rejected = 0, solids = 0;
  const rand = () => { widenedSeed = (Math.imul(widenedSeed, 1664525) + 1013904223) >>> 0; return widenedSeed / 2 ** 32; };
  const accept = (raw: unknown) => {
    const m = made(raw); audit(m); accepted++; solids += m.payload.parts.length;
    assert.deepEqual(made(raw).payload, m.payload);
    assert.deepEqual(made(m.payload.made_by!.params).payload, m.payload);
    return m;
  };
  const reject = (raw: unknown, reason: RegExp) => { assert.match(refused(raw).error, reason); rejected++; };
  for (let n = 0; n < 144; n++) {
    const axis = rand() < 0.5 ? "x" : "y", end = rand() < 0.5 ? "start" : "end";
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const outline = (across: number, along: number) => axis === "y" ? { length: across, width: along } : { length: along, width: across };
    const common = { ...base, outline: outline(6000, 4000), joists: { ...base.joists, direction: axis, set_out_from: end } };
    const opening = { tag: "O", at: swap([1000, 600]), length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } };
    switch (n % 6) {
      case 0: {
        const spacing = [300, 450, 600][Math.floor(rand() * 3)], t = [35, 45, 70][Math.floor(rand() * 3)];
        const k = 8 + Math.floor(rand() * 8), span = 3000 + Math.floor(rand() * 1000);
        // Across = k*spacing+1.5*t: last regular face k*spacing+t/2
        // equals end member's inside face. Touching it (0 clear) it is left out;
        // the edge to the next common is spacing+t, one joist over: k-1 commons + 2 edges.
        const m = accept({ ...common, outline: outline(k * spacing + 1.5 * t, span), joists: { ...common.joists, size: [140, t], spacing } });
        assert.equal(m.facts.members["Ceiling joist"], k + 1);
        assert.equal(m.facts.metres_by_section[0].total_mm, (k + 1) * span);
        assert.equal(m.facts.omitted.length, 1);
        // The same face boundary for battens: k rows of 6300-180=6120.
        // At k*400 the far face equals the end row's near face.
        const b = accept({ ...common, outline: outline(6300, k * 400 + 300), battens: { size: [200, 19], spacing: 400 } });
        assert.equal(b.facts.members["Ceiling batten"], k);
        assert.equal(b.facts.metres_by_section.find(s => s.section === "19 x 200")!.total_mm, k * 6120);
        // Equal width/centres 100: the two edge overlaps omit common
        // candidates 100 and (k-1)*100; 200 and (k-2)*100 are 50 clear of the
        // edges and left out, none free to move: (k-5) commons + 2 edges, (k-3) cuts of 500.
        const equal = accept({ ...common, outline: outline(k * 100, 500), joists: { ...common.joists, size: [140, 100], spacing: 100 } });
        assert.equal(equal.facts.metres_by_section[0].total_mm, (k - 3) * 500);
        // Any width 2*t holds precisely two flush edge members: 2*1000.
        const thick = 250 + Math.floor(rand() * 51);
        const edges = accept({ ...common, outline: outline(2 * thick, 1000), joists: { ...common.joists, size: [300, thick] } });
        assert.equal(edges.facts.members["Ceiling joist"], 2);
        assert.equal(edges.facts.metres_by_section[0].total_mm, 2000);
        break;
      }
      case 1: {
        const rooms = 3 + Math.floor(rand() * 3), lap = [200, 400, 600][Math.floor(rand() * 3)];
        const span = (rooms - 1) * 2000;
        const walls = Array.from({ length: rooms - 1 }, (_, i) => ({ tag: `I${i}`, from: swap([0, 1000 + i * 2000]), to: swap([6300, 1000 + i * 2000]), width: 90 }));
        for (let i = walls.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [walls[i], walls[j]] = [walls[j], walls[i]]; }
        // 13 common + 2 edge runs; every join adds exactly lap to cut total.
        // End cuts 1000+lap/2; each middle cut 2000+lap.
        const m = accept({ ...common, outline: outline(6300, span), internal_walls: walls,
          joists: { ...common.joists, max_length: 2000 + lap, joins: { kind: "lap", lap_length: lap, ...(rand() < 0.5 ? { walls: walls.map(w => w.tag) } : {}) } } });
        assert.equal(m.facts.members["Ceiling joist"], 15 * rooms);
        assert.equal(m.facts.joins.length, 15 * (rooms - 1));
        assert.equal(m.facts.metres_by_section[0].total_mm, 15 * (span + (rooms - 1) * lap));
        break;
      }
      case 2: {
        // Positive shifted face 1372.5 misses; the negative side remains supported.
        const wallEnd = 1350 + Math.floor(rand() * 21);
        const input = { ...common, joists: { ...common.joists, set_out_from: "start", joins: { kind: "lap", lap_length: 600, walls: ["I"] } },
          internal_walls: [{ tag: "I", from: swap([0, 2000]), to: swap([wallEnd, 2000]), width: 90 }] };
        const m = accept(input);
        // Four joined runs add 4*600 to 15*4000=60000.
        assert.equal(m.facts.metres_by_section[0].total_mm, 62400);
        reject({ ...input, overrides: [{ do: "double", member: "room1-J-s1350", side: "start" }] }, /lap piece has no clear side/);
        break;
      }
      case 3: {
        // Trimming near face >=955, beyond wall end 900; end at 2000
        // is still 3910-2000=1910 short of the next outside plate.
        opening.at = swap([1000 + Math.floor(rand() * 76), 600]);
        reject({ ...common, joists: { ...common.joists, set_out_from: "start" },
          internal_walls: [{ tag: "I", from: swap([0, 2000]), to: swap([900, 2000]), width: 90 }],
          overrides: [{ do: "remove", member: "room1-J-s1350" }], openings: [opening] }, /O-TJ-near.*support.*end/);
        break;
      }
      case 4: {
        const inset = 45 + Math.floor(rand() * 45), edge = Math.floor(rand() * 4);
        // Blocked width 90-inset >0; clear rectangle covers 600*(90-inset).
        opening.at = swap([[inset, 1000], [5400 - inset, 1000], [1000, inset], [1000, 3400 - inset]][edge]);
        reject({ ...common, openings: [opening] }, /framing reaches a wall/);
        break;
      }
      case 5: {
        const key = ["hanging_beams", "strutting_beams", "counter_beams"][Math.floor(rand() * 3)];
        const gap = key === "hanging_beams" ? 140 : 400 + Math.floor(rand() * 1000);
        // Beam at 2700+gap permits exactly gap above the joist underside;
        // gap+1 includes 1 of beam depth and must be refused.
        const raw = { ...common, [key]: [{ tag: "B", from: swap([0, 900]), to: swap([6000, 900]), size: [240, 90], underside: 2700 + gap }], openings: [opening] };
        assert.deepEqual(refused(raw).missing, ["O's clear height above the joist underside"]); rejected++;
        accept({ ...raw, openings: [{ ...opening, clear_height: gap }] });
        reject({ ...raw, openings: [{ ...opening, clear_height: gap + 1 }] }, /O.*clear height.*B/);
        break;
      }
    }
  }
  assert.equal(accepted, 168); assert.equal(rejected, 120);
  console.log(`ceiling widened seed 0xcea12026: 144 scenarios, ${accepted} accepted audits, ${rejected} refusal checks, ${solids} solids`);
});

test("maximum joist stock also bounds both opening side members", () => {
  for (const axis of ["x", "y"]) {
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const input = { ...base, outline: axis === "y" ? { length: 2400, width: 4200 } : { length: 4200, width: 2400 },
      joists: { size: [140, 45], spacing: 600, direction: axis, max_length: 3000, joins: { kind: "butt" } },
      overrides: [{ do: "remove", member: "room1-J-start" }, { do: "remove", member: "room1-J-end" }],
      openings: [{ tag: "O", at: swap([622.5, 1400]), length: axis === "y" ? 1155 : 600, width: axis === "y" ? 600 : 1155, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }] };
    // Common tails: 1400-45=1355 and 4200-2045=2155, both <=3000.
    // Each side member is 4200, exceeding stock by 1200. No join wall exists.
    assert.match(refused(input).error, /O-TJ-near.*cut length exceeds the stated stock length/);
    assert.match(refused({ ...input, joists: { ...input.joists, max_length: 4199 } }).error, /stock length/);
    const m = made({ ...input, joists: { ...input.joists, max_length: 4200 } }); audit(m);
    // 2*4200 + 2*1155 + 1355 + 2155 = 14220; exactly six pieces.
    assert.equal(m.facts.parts, 6); assert.equal(m.facts.metres_by_section[0].total_mm, 14220);
    assert.equal(m.facts.lengths.find(r => r.kind === "Trimming joist")!.length_mm, 4200);
  }
});

test("explicit and automatic joins ignore wall array order on both axes", () => {
  for (const axis of ["x", "y"]) for (const automatic of [false, true]) for (const kind of ["lap", "butt"]) for (const reversed of [false, true]) {
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const walls = [1200, 3600].map((at, i) => ({ tag: `I${i}`, from: swap([0, at]), to: swap([6600, at]), width: 90 }));
    if (reversed) walls.reverse();
    const m = made({ ...base, outline: axis === "y" ? { length: 6600, width: 4800 } : { length: 4800, width: 6600 }, internal_walls: walls,
      joists: { ...base.joists, direction: axis, max_length: 3000, joins: { kind, ...(kind === "lap" ? { lap_length: 600 } : {}), ...(automatic ? {} : { walls: ["I1", "I0"] }) } } });
    // 16 runs. Lap cuts: 1500+3000+1500=6000, total 96000.
    // Butt cuts: 1200+2400+1200=4800, total 76800. Both have 32 joins.
    assert.equal(m.facts.parts, 48); assert.equal(m.facts.joins.length, 32);
    assert.equal(m.facts.metres_by_section[0].total_mm, kind === "lap" ? 96000 : 76800);
    assert.ok(m.facts.positions.every(p => p.length_mm <= 3000)); audit(m);
  }
});

test("mixed plate names preserve physical spans without inventing internal supports", () => {
  for (const axis of ["x", "y"]) {
    const swap = (p: number[]): [number, number] => axis === "y" ? [p[0], p[1]] : [p[1], p[0]];
    const line = (tag: string, from: number[], to: number[]) => ({ tag, from: swap(from), to: swap(to), width: 90 });
    // (6420 long: the last common at 6300 stands 6375-6322.5=52.5 clear of the edge joist, more than a joist)
    const site = { item: "sample", arrangement: "Sample mixed plates", origin: [0, 0], turn: 0, plate_height: 2700,
      outline: [[0, 0], [6420, 0], [6420, 2090], [3300, 2090], [3300, 4090], [0, 4090]].map(swap),
      walls: [line("W1", [0, 45], [6420, 45]), line("W2", [6375, 90], [6375, 2000]), line("Through", [3210, 2045], [6420, 2045]), line("W4", [3255, 2090], [3255, 4000]), line("W5", [0, 4045], [3300, 4045]), line("W6", [45, 90], [45, 4000])],
      internal_walls: [line("Through", [90, 2045], [3210, 2045])] };
    const raw = { tag: "Mixed", site, joists: { ...base.joists, direction: axis, joins: { kind: "lap", lap_length: 600, walls: ["Through"] } } };
    const m = made(raw); audit(m);
    // Seven joins, each 600. The edge x22.5 misses the plate at x90.
    // In y: 4090 + fourteen 2345 + nine 2090 = 55730, 24 cuts.
    // The x-first room decomposition after transposition carries the wing
    // edge through both rooms too: two 4090 + fourteen 2345 + eight 2090 = 57730.
    assert.equal(m.facts.joins.length, 7); assert.equal(m.facts.parts, 24);
    assert.equal(m.facts.metres_by_section[0].total_mm, axis === "y" ? 55730 : 57730);
    assert.equal(m.facts.lengths.find(p => p.length_mm === 4090)!.count, axis === "y" ? 1 : 2);
    assert.equal(m.facts.lengths.find(p => p.length_mm === 2090)!.count, axis === "y" ? 9 : 8);
    const q = axis === "y" ? 0 : 1;
    assert.ok(m.facts.joins.every(j => m.facts.positions.filter(p => j.members.includes(p.member)).every(p => p.from_mm[q] < 3210 && p.to_mm[q] > 90)));
    // Repeated names must still describe disjoint spans of the same plate.
    assert.match(refused({ ...raw, site: { ...site, internal_walls: [line("Through", [90, 2045], [3400, 2045])] } }).error, /used twice/);
    assert.match(refused({ ...raw, site: { ...site, internal_walls: [line("Through", [90, 1900], [3210, 1900])] } }).error, /used twice/);
    assert.match(refused({ ...raw, openings: [{ tag: "Through", at: [1000, 1000], length: 600, width: 600 }] }).error, /used twice/);
  }
  // Plain wall declarations cannot reuse names, even for disjoint lines.
  assert.match(refused({ ...base, internal_walls: [
    { tag: "I", from: [0, 2000], to: [1000, 2000], width: 90 },
    { tag: "I", from: [2000, 2000], to: [3000, 2000], width: 90 },
  ] }).error, /used twice/);
});

test("ties choose a side outside opening clear space on both axes", () => {
  for (const axis of ["x", "y"]) for (const kind of ["bought_tie", "timber_tie"]) {
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const m = made({ ...base, outline: axis === "y" ? { length: 6300, width: 4200 } : { length: 4200, width: 6300 }, joists: { ...base.joists, direction: axis },
      openings: [{ tag: "O", at: swap([1050, 1400]), length: 600, width: 600, clear_height: 140, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }],
      hanging_beams: [{ tag: "H", from: swap([0, 1700]), to: swap([6300, 1700]), size: [240, 90], fixing: { kind, size: [25, 3], length: 200 } }] });
    // Preferred 1050..1075 enters the hole. Opposite 1005-25..1005=980..1005
    // clears the common face 922.5 by 57.5 (a common closer than a joist, 45, would
    // now be left out). Tie reaches 2900-2840=60 into beam.
    const tie = m.facts.positions.find(p => p.member === "H-O-TJ-near-tie")!, k = axis === "y" ? 0 : 1;
    assert.equal(tie.from_mm[k], 980); assert.equal(tie.to_mm[k], 1005);
    assert.equal(tie.to_mm[2] - 2840, 60);
    assert.equal(m.geom.members.filter(p => p.axis === "z").length, 16);
    assert.equal(m.facts.parts, 37);
    // 16 ties * 200 = 3200; bought ties are excluded from timber totals.
    if (kind === "timber_tie") assert.equal(m.facts.metres_by_section.find(s => s.section === "25 x 3")!.total_mm, 3200);
    const opening = m.geom.r.input.openings![0];
    for (const p of m.geom.members) assert.ok(Math.min(p.x1, opening.at[0] + opening.length) <= Math.max(p.x0, opening.at[0]) || Math.min(p.y1, opening.at[1] + opening.width) <= Math.max(p.y0, opening.at[1]) || p.z0 >= 2840);
    audit(m);
  }
});

test("tie choices reserve the forced end side and propagate conflicts", () => {
  for (const axis of ["x", "y"]) for (const end of ["start", "end"]) {
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const input = { ...base, outline: axis === "y" ? { length: 6412.5, width: 4200 } : { length: 4200, width: 6412.5 }, joists: { ...base.joists, direction: axis, set_out_from: end },
      hanging_beams: [{ tag: "H", from: swap([0, 2100]), to: swap([6412.5, 2100]), size: [240, 90], fixing: { kind: "bought_tie", size: [25, 3], length: 200 } }] };
    const m = made(input); audit(m);
    // Gap 6367.5-6322.5=45 cannot hold 2*25=50 (and is a whole joist, so the
    // common stays). Common tie uses 6277.5-25..6277.5=6252.5..6277.5; end tie
    // uses 6342.5..6367.5. Reversing set-out mirrors the constrained pair at the start edge.
    const k = axis === "y" ? 0 : 1;
    if (end === "start") {
      assert.equal(m.facts.positions.find(p => p.member === "H-room1-J-s6300-tie")!.from_mm[k], 6252.5);
      assert.equal(m.facts.positions.find(p => p.member === "H-room1-J-end-tie")!.from_mm[k], 6342.5);
    }
    assert.equal(m.facts.parts, 33); assert.equal(m.geom.members.filter(p => p.axis === "z").length, 16);
    // 16*4200 + 6412.5 = 73612.5 of timber; 16*200=3200 of steel ties.
    assert.equal(m.facts.metres_by_section.reduce((sum, s) => sum + s.total_mm, 0), 73612.5);
    // In a 6617.5-wide outline the last gap is 6572.5-6322.5=250.
    // Every gap holds one 210 strap but not two (regular gaps 405<420).
    // Forced inward edge sides therefore propagate through the whole chain.
    assert.match(refused({ ...input, outline: axis === "y" ? { length: 6617.5, width: 4200 } : { length: 4200, width: 6617.5 },
      hanging_beams: [{ ...input.hanging_beams[0], to: swap([6617.5, 2100]), fixing: { kind: "bought_tie", size: [210, 3], length: 200 } }] }).error, /no complete arrangement of clear sides/);
  }
});

test("seeded stock, shuffled joins, opening ties and end constraints", () => {
  let seed = 0xcea22026, accepted = 0, rejected = 0, solids = 0;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const accept = (raw: unknown) => {
    const m = made(raw); audit(m); accepted++; solids += m.facts.parts;
    assert.deepEqual(made(m.payload.made_by!.params).payload, m.payload);
    return m;
  };
  for (let n = 0; n < 96; n++) {
    const axis = rand() < 0.5 ? "x" : "y", end = rand() < 0.5 ? "start" : "end";
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const outline = (a: number, b: number) => axis === "y" ? { length: a, width: b } : { length: b, width: a };
    const D = 90 + 10 * Math.floor(rand() * 11);
    const joists = { size: [D, 45], spacing: 450, direction: axis, set_out_from: end };
    switch (n % 4) {
      case 0: {
        const span = 3200 + Math.floor(rand() * 2000), s = [300, 450, 600][Math.floor(rand() * 3)];
        const input = { ...base, outline: outline(4 * s, span), joists: { ...joists, spacing: s, set_out_from: "start", max_length: span - 1, joins: { kind: "butt" } },
          overrides: [{ do: "remove", member: "room1-J-start" }, { do: "remove", member: "room1-J-end" }],
          openings: [{ tag: "O", at: swap([s + 22.5, 1000]), length: axis === "y" ? 2 * s - 45 : 600, width: axis === "y" ? 600 : 2 * s - 45, trimmer: { size: [D, 45] }, trimming_joist: { size: [D, 45] } }] };
        assert.match(refused(input).error, /O-TJ-near.*stock length/); rejected++;
        const m = accept({ ...input, joists: { ...input.joists, max_length: span } });
        // 2*span + 2*(2*s-45) + (1000-45) + (span-1645).
        assert.equal(m.facts.metres_by_section[0].total_mm, 3 * span + 4 * s - 780);
        assert.equal(m.facts.parts, 6);
        break;
      }
      case 1: {
        const rooms = 3 + Math.floor(rand() * 3), lap = rand() < 0.5 ? 0 : 200 * (1 + Math.floor(rand() * 3)), span = (rooms - 1) * 2000;
        const walls = Array.from({ length: rooms - 1 }, (_, i) => ({ tag: `I${i}`, from: swap([6300, 1000 + i * 2000]), to: swap([0, 1000 + i * 2000]), width: 90 }));
        for (let i = walls.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [walls[i], walls[j]] = [walls[j], walls[i]]; }
        const m = accept({ ...base, outline: outline(6300, span), internal_walls: walls, joists: { ...joists, max_length: 2000 + lap, joins: { kind: lap ? "lap" : "butt", ...(lap ? { lap_length: lap } : {}), ...(rand() < 0.5 ? { walls: walls.map(w => w.tag) } : {}) } } });
        // 15 runs, rooms cuts each; every wall adds lap once per run.
        assert.equal(m.facts.parts, 15 * rooms); assert.equal(m.facts.joins.length, 15 * (rooms - 1));
        assert.equal(m.facts.metres_by_section[0].total_mm, 15 * (span + (rooms - 1) * lap));
        break;
      }
      case 2: {
        const offset = Math.floor(rand() * 26), width = 20 + Math.floor(rand() * 11);
        // (the hole from 1050+offset: its trimming joists stand 82.5+offset and 82.5-offset clear of
        // the 900 and 1800 commons, more than a joist, so neither is left out)
        const m = accept({ ...base, outline: outline(6300, 4200), joists: { ...joists, set_out_from: "start" },
          openings: [{ tag: "O", at: swap([1050 + offset, 1400]), length: 600, width: 600, clear_height: D, trimmer: { size: [D, 45] }, trimming_joist: { size: [D, 45] } }],
          hanging_beams: [{ tag: "H", from: swap([0, 1700]), to: swap([6300, 1700]), size: [240, 90], fixing: { kind: "bought_tie", size: [width, 3], length: D + 60 } }] });
        // 14*4200 + 1355+2155 + 2*4200 + 2*600 = 71910.
        assert.equal(m.facts.metres_by_section.find(s => s.section === `${D} x 45`)!.total_mm, 71910);
        assert.equal(m.facts.parts, 37); assert.equal(m.geom.members.filter(m => m.axis === "z").length, 16);
        const k = axis === "y" ? 0 : 1;
        assert.equal(m.facts.positions.find(p => p.member === "H-O-TJ-near-tie")!.from_mm[k], 1005 + offset - width);
        break;
      }
      case 3: {
        // (the end gap is at least a joist, 45, so the last common is not left out beside the edge)
        const width = 25 + Math.floor(rand() * 6), gap = 45 + Math.floor(rand() * (2 * width - 45)), across = 6300 + 67.5 + gap;
        const m = accept({ ...base, outline: outline(across, 4200), joists,
          hanging_beams: [{ tag: "H", from: swap([0, 2100]), to: swap([across, 2100]), size: [240, 90], fixing: { kind: "bought_tie", size: [width, 3], length: D + 60 } }] });
        // gap >= width but gap < 2*width: exactly one strap fits the end gap.
        // 16*4200 common timber and one beam of across.
        assert.equal(m.facts.parts, 33);
        assert.equal(m.facts.metres_by_section.reduce((sum, s) => sum + s.total_mm, 0), 16 * 4200 + across);
        break;
      }
    }
  }
  assert.equal(accepted, 96); assert.equal(rejected, 24);
  console.log(`ceiling seed 0xcea22026: ${accepted} accepted audits, ${rejected} stock refusals, ${solids} solids`);
});

test("lap sides jointly clear the far edge on both axes and set-out ends", () => {
  for (const axis of ["x", "y"]) for (const end of ["start", "end"]) {
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const m = made({ ...base, outline: axis === "y" ? base.outline : { length: 4000, width: 6000 },
      internal_walls: [{ tag: "I", from: swap([0, 2000]), to: swap([6000, 2000]), width: 90 }],
      joists: { ...base.joists, direction: axis, set_out_from: end, joins: { kind: "lap", lap_length: 600, walls: ["I"] } } });
    // 13 commons + 2 edges; each run has 2300+2300 with 2300-1700=600 shared.
    // Total 15*4600=69000, 30 pieces. At the far edge the original shifted
    // centres 5895 and 5932.5 differ by 37.5, overlapping 45-wide stock by 7.5.
    assert.equal(m.facts.parts, 30); assert.equal(m.facts.metres_by_section[0].total_mm, 69000);
    assert.equal(m.facts.joins.length, 15); audit(m);
    assert.deepEqual(made(m.payload.made_by!.params).payload, m.payload);
  }
});

test("visible lap-piece ids target their run for move, double and remove", () => {
  const input = { ...base, outline: { length: 6300, width: 4000 },
    internal_walls: [{ tag: "I", from: [0, 2000], to: [6300, 2000], width: 90 }],
    joists: { ...base.joists, direction: "y", joins: { kind: "lap", lap_length: 600, walls: ["I"] } } };
  for (const doAction of ["move", "double", "remove"]) for (const piece of [1, 2]) {
    const m = made({ ...input, overrides: [{ do: doAction, member: `room1-J-s900-p${piece}`, by: 50, side: "end" }] });
    assert.equal(m.facts.overrides[0].result, "done"); audit(m);
    // 15 runs*4600=69000; double adds 4600, remove subtracts 4600.
    assert.equal(m.facts.metres_by_section[0].total_mm, 69000 + (doAction === "double" ? 4600 : doAction === "remove" ? -4600 : 0));
    if (doAction === "move") assert.equal(m.facts.joist_centres_mm.find(c => c.member === "room1-J-s900-p1")!.plan_centre_mm, 900 + 50);
  }
});

test("visible opening-tail ids also target their whole joist run", () => {
  for (const end of ["near", "far"]) for (const action of ["move", "double", "remove"]) {
    const m = made({ ...holeIn, overrides: [{ do: action, member: `room1-J-s1350-${end}`, by: 50, side: "end" }] });
    assert.equal(m.facts.overrides[0].result, "done"); audit(m);
    // Original 68510; the two tails total (1400-45)+(4000-2045)=3310.
    // A move keeps that sum, a double adds it, a removal subtracts it.
    assert.equal(m.facts.metres_by_section[0].total_mm, 68510 + (action === "double" ? 3310 : action === "remove" ? -3310 : 0));
    if (action === "move") for (const tail of ["near", "far"]) assert.equal(m.facts.joist_centres_mm.find(c => c.member === `room1-J-s1350-${tail}`)!.plan_centre_mm, 1350 + 50);
  }
});

test("a common run almost touching a fixed member is left out and the space shared", () => {
  const sorted = (m: CeilingMade) => m.facts.joist_centres_mm.map(c => c.plan_centre_mm).sort((a, b) => a - b);
  // Hole x 4000..4600: the 4050 tails' face 4027.5 stands 27.5 clear of the near trimming joist (3955..4000), under
  // one joist (45), and the trimming joist runs their whole length: left out. From it (3977.5) to the 4500 tails is
  // 522.5, 72.5 over 450; beyond them is the far trimming joist, so only they move, by half (36.25 -> 36): 4464.
  const tails = made({ ...base, openings: [{ tag: "M2", at: [4000, 600], length: 600, width: 600, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } }] }); audit(tails);
  assert.deepEqual(tails.facts.omitted, ["room1-J-s4050: left out, 27.5 mm clear of trimming joist M2-TJ-near (less than one joist, 45 mm); the space from M2-TJ-near to room1-J-s4500 would be 522.5 mm centre to centre, 72.5 over the stated 450, so room1-J-s4500 moved 36 mm toward M2-TJ-near, sharing it over two spaces because trimming joist M2-TJ-far beyond it is fixed: the spaces there are now 486.5 and 158.5 mm"]);
  assert.ok(!tails.facts.joist_centres_mm.some(c => c.member.includes("s4050")));
  assert.deepEqual(tails.facts.joist_centres_mm.filter(c => c.member.includes("s4500")).map(c => c.plan_centre_mm), [4464, 4464]);
  // Both moved tails still end on the trimmers' faces: (600-45) and (4000-1245).
  assert.deepEqual(tails.facts.joist_spans.filter(s => s.member.includes("s4500")).map(s => s.supports.map(q => q.kind)), [["wall", "trimmer"], ["trimmer", "wall"]]);
  // 5940 across: the 5850 joist's face 5872.5 is 22.5 clear of the edge joist (5895..5940). From the edge (5917.5)
  // to 5400 is 517.5, 67.5 over: 5400 moves 2/3*67.5=45 and 4950 moves 22.5 -> 23, three spaces of about 472.
  const wide = { ...base, outline: { length: 5940, width: 4000 } };
  const spread = made(wide); audit(spread);
  assert.deepEqual(sorted(spread), [22.5, 450, 900, 1350, 1800, 2250, 2700, 3150, 3600, 4050, 4500, 4973, 5445, 5917.5]);
  assert.deepEqual(spread.facts.omitted, ["room1-J-s5850: left out, 22.5 mm clear of edge joist room1-J-end (less than one joist, 45 mm); the space from room1-J-end to room1-J-s5400 would be 517.5 mm centre to centre, 67.5 over the stated 450, so room1-J-s5400 moved 45 mm and room1-J-s4950 moved 23 mm toward room1-J-end: the spaces there are now 472.5, 472 and 473 mm"]);
  // His own moved run is fixed and never moved: with 5400 his, nothing is free and the bigger space stays.
  const none = made({ ...wide, overrides: [{ do: "move", member: "room1-J-s5400", by: 10 }] }); audit(none);
  assert.deepEqual(sorted(none).slice(-4), [4500, 4950, 5410, 5917.5]);
  assert.match(none.facts.omitted[0], /would be 507\.5 mm centre to centre, 57\.5 over the stated 450, and it stays: your joist room1-J-s5400 is fixed, so no joist is free to move$/);
  // With 4950 his, only 5400 is free: it moves half of 67.5 (34) and 4950 stays where he put it.
  const one = made({ ...wide, overrides: [{ do: "move", member: "room1-J-s4950", by: 10 }] }); audit(one);
  assert.deepEqual(sorted(one).slice(-4), [4500, 4960, 5434, 5917.5]);
  // A run he moves within a joist of the edge is his: never left out.
  const kept = made({ ...wide, overrides: [{ do: "move", member: "room1-J-s5850", by: -10 }] }); audit(kept);
  assert.deepEqual(kept.facts.omitted, []); assert.ok(sorted(kept).includes(5840));
  // An existing override on a run the rule moves still finds it by its id, from its stated centre.
  assert.equal(made({ ...wide, overrides: [{ do: "remove", member: "room1-J-s4950" }] }).facts.overrides[0].result, "done");
  // Laps over a wall are made from the final runs: 14 runs of 4000, each lapped 600 over I.
  const lapped = made({ ...wide, internal_walls: [{ tag: "I", from: [0, 2000], to: [5940, 2000], width: 90 }], joists: { ...base.joists, joins: { kind: "lap", lap_length: 600, walls: ["I"] } } }); audit(lapped);
  assert.equal(lapped.facts.joins.length, 14); assert.equal(lapped.facts.metres_by_section[0].total_mm, 14 * 4600);
  assert.ok(lapped.facts.joins.some(j => j.joist === "room1-J-s5400") && !lapped.facts.joins.some(j => j.joist === "room1-J-s5850"));
  assert.ok(lapped.facts.joist_centres_mm.some(c => c.member === "room1-J-s5400-p1" && c.plan_centre_mm === 5445));
});

test("seeded near-edge laps keep clear supported sides and visible-id rebuilds", () => {
  let seed = 0xcea42026, solids = 0;
  const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let n = 0; n < 96; n++) {
    const axis = rand() < 0.5 ? "x" : "y", end = rand() < 0.5 ? "start" : "end";
    const t = [35, 45, 50, 70][Math.floor(rand() * 4)], spacing = [300, 450, 600][Math.floor(rand() * 3)];
    const commons = 3 + Math.floor(rand() * 10), gap = 2.5 * t + Math.floor(rand() * t), across = commons * spacing + gap;
    const walls = 1 + Math.floor(rand() * 4), span = (walls + 1) * 1600, lap = [200, 450, 600][Math.floor(rand() * 3)];
    const swap = (p: number[]) => axis === "y" ? p : [p[1], p[0]];
    const internal = Array.from({ length: walls }, (_, i) => ({ tag: `I${i}`, from: swap([0, (i + 1) * 1600]), to: swap([across, (i + 1) * 1600]), width: 90 })).reverse();
    const raw = { ...base, outline: axis === "y" ? { length: across, width: span } : { length: span, width: across }, internal_walls: internal,
      joists: { size: [140, t], spacing, direction: axis, set_out_from: end, max_length: 1600 + lap,
        joins: { kind: "lap", lap_length: lap, ...(rand() < 0.5 ? { walls: internal.map(w => w.tag) } : {}) } } };
    const m = made(raw); audit(m); solids += m.facts.parts;
    // The end gap is 2.5*t..3.5*t, so the nearest common fits beside the
    // edge, but both shifted pieces cannot use that gap. Each named wall
    // adds lap once per run: (commons+2)*(span+walls*lap), no omitted cuts.
    assert.equal(m.facts.parts, (commons + 2) * (walls + 1));
    assert.equal(m.facts.metres_by_section[0].total_mm, (commons + 2) * (span + walls * lap));
    assert.equal(m.facts.joins.length, (commons + 2) * walls);
    assert.deepEqual(made(m.payload.made_by!.params).payload, m.payload);
    const target = `room1-J-s${2 * spacing}-p2`;
    const moved = made({ ...raw, overrides: [{ do: "move", member: target, by: 10 }] });
    assert.equal(moved.facts.overrides[0].result, "done"); audit(moved);
    assert.equal(moved.facts.metres_by_section[0].total_mm, m.facts.metres_by_section[0].total_mm);
    assert.deepEqual(made(moved.payload.made_by!.params).payload, moved.payload);
  }
  console.log(`ceiling seed 0xcea42026: 96 near-edge layouts and 96 visible-id moves, ${solids} base solids`);
});
