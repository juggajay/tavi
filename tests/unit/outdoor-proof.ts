import "../isolate.js";
import assert from "node:assert/strict";
import { buildModel } from "../../src/shared/model3d/build.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { boxesOverlap } from "../../src/shared/model3d/math.js";
import { modelProblem } from "../../src/store/model.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { provedLayouts } from "../../src/workshop/layout.js";
import type { CuttingInput } from "../../src/shared/cutting/types.js";
import type { DeckMade } from "../../src/workshop/deck.js";
import type { PergolaMade } from "../../src/workshop/pergola.js";

export const near = (a: number, b: number, what = "measurement", tolerance = 0.1) => assert.ok(Math.abs(a - b) <= tolerance, `${what}: ${a} != ${b}`);
export const deckInput = () => ({ tag: "D1", title: "Sample deck", outline: { length: 4800, width: 3000 }, height: 900, posts: { size: [90, 90], x: [100, 2400, 4700], y: [100, 2900] }, bearers: { size: [190, 90] }, joists: { size: [140, 45], spacing: 450, set_out_from: "start" }, boards: { width: 140, thickness: 22, gap: 5, angle: 0, overhang: 0, stock_length: 6000, joint_gap: 0 } });
export const pergolaInput = () => ({ tag: "P1", title: "Sample pergola", outline: { length: 3600, width: 3000 }, posts: { size: [140, 140], height: 2400, x: [100, 3500], y: [100, 2800] }, beams: { size: [190, 90], bearing: "housed", housing_depth: 35, overhang: [0, 0] }, rafters: { size: [140, 45], spacing: 600, set_out_from: "start", overhang: [0, 0], ends: "plumb" }, pitch: 0 });

/** Independent measurements from finished CSG vertices: no maker set-out, clipping or length helpers. */
export function audit(m: DeckMade | PergolaMade) {
  assert.equal(modelProblem(m.payload), null);
  const b = buildModel(m.payload), line = m.input.ledger?.datum;
  const angle = line ? Math.atan2(line.to[1] - line.from[1], line.to[0] - line.from[0]) : 0, co = Math.cos(angle), si = Math.sin(angle);
  const sectionTotals = new Map<string, { count: number; length: number }>();
  const counts: Record<string, number> = {};
  for (const p of b.parts) {
    assert.ok(p.volume > 0, p.id);
    const f = m.facts.members.find(f => f.id === p.id)!;
    assert.ok(f, p.id);
    const source = m.payload.parts.find(q => q.id === p.id)!, ax = ["x", "y", "z"].indexOf(source.grain!);
    const axes = [0, 1, 2].map(i => [p.frame.r[i], p.frame.r[3 + i], p.frame.r[6 + i]]);
    const points = p.polys.flatMap(q => q.v);
    const spans = axes.map(d => { const projections = points.map(v => v.reduce((s, x, k) => s + x * d[k], 0)); return Math.max(...projections) - Math.min(...projections); });
    near(f.length_mm, spans[ax], `${p.id} length`);
    const cross = spans.filter((_, i) => i !== ax);
    cross.forEach((v, i) => near(f.section[i], v, `${p.id} section`));
    const at = f.at_mm;
    const expected = line ? [line.from[0] + co * at[0] - si * at[1], line.from[1] + si * at[0] + co * at[1], at[2]] : at;
    expected.forEach((v, i) => near(v, p.frame.t[i], `${p.id} origin`));
    // Angle check from transformed basis vectors, independently recovered as Euler angles.
    const pitch = Math.asin(-p.frame.r[6]) * 180 / Math.PI;
    near(pitch, f.angles_deg[1], `${p.id} pitch`, 0.0001);
    const roll = Math.atan2(p.frame.r[7], p.frame.r[8]) * 180 / Math.PI;
    near(roll, f.angles_deg[0], `${p.id} roll`, 0.0001);
    const turn = Math.atan2(p.frame.r[3], p.frame.r[0]) * 180 / Math.PI;
    near(Math.sin(turn * Math.PI / 180), Math.sin((f.angles_deg[2] + angle * 180 / Math.PI) * Math.PI / 180), `${p.id} turn`, 0.0001);
    const key = cross.sort((x, y) => x - y).map(x => Math.round(x * 1e5) / 1e5).join("x"), total = sectionTotals.get(key) ?? { count: 0, length: 0 };
    total.count++; total.length += spans[ax]; sectionTotals.set(key, total); counts[p.name] = (counts[p.name] ?? 0) + 1;
  }
  if (!("board_family" in m.facts)) {
    assert.deepEqual(m.facts.counts, counts);
    for (const t of m.facts.metres_by_section) {
      const got = sectionTotals.get(t.section_mm.map(x => Math.round(x * 1e5) / 1e5).join("x"))!;
      assert.ok(got, JSON.stringify(t)); assert.equal(t.count, got.count); near(t.total_mm, got.length, "section total"); near(t.total_m * 1000, got.length, "metres");
    }
  }
  for (let i = 0; i < b.parts.length; i++) for (let j = 0; j < i; j++) {
    const a = b.parts[i], c = b.parts[j]; if (!boxesOverlap(a.bbox, c.bbox, 0.1)) continue;
    assert.ok(volumeOf(intersect(a.polys, c.polys)) <= 1, `${a.id} overlaps ${c.id}`);
  }
  if ("deck" in m.facts) {
    const deck = m as DeckMade, L = Math.max(...deck.geometry.outline.map(q => q[0]));
    for (const [id, distance] of Object.entries(deck.facts.joist_centres_mm)) {
      const q = b.parts.find(q => q.id === id)!;
      const inverseX = (v: number[]) => (v[0] - (line?.from[0] ?? 0)) * co + (v[1] - (line?.from[1] ?? 0)) * si;
      const xs = q.polys.flatMap(p => p.v.map(inverseX)), x = (Math.min(...xs) + Math.max(...xs)) / 2;
      near(distance, deck.input.joists!.set_out_from === "end" ? L - x : x, id);
    }
    for (const board of deck.facts.boards.filter(q => q.modelled)) {
      const q = b.parts.find(q => q.id === board.id)!; near(deck.facts.members.find(m => m.id === q.id)!.length_mm, board.length_mm);
      // Its reported outline is independently checked against actual installed vertices, both ways.
      const plan = q.polys.flatMap(p => p.v).map(v => [(v[0] - (line?.from[0] ?? 0)) * co + (v[1] - (line?.from[1] ?? 0)) * si, -(v[0] - (line?.from[0] ?? 0)) * si + (v[1] - (line?.from[1] ?? 0)) * co]);
      for (const v of board.outline_mm) assert.ok(plan.some(p => Math.hypot(p[0] - v[0], p[1] - v[1]) < 0.1), board.id);
      for (const v of plan) assert.ok(board.outline_mm.some(p => Math.hypot(p[0] - v[0], p[1] - v[1]) < 0.1), board.id);
    }
    const lastRow = Math.max(...deck.facts.boards.filter(q => q.row >= 0).map(q => q.row)), lastBoards = deck.facts.boards.filter(q => q.row === lastRow);
    const theta = (deck.input.boards!.angle ?? 0) * Math.PI / 180;
    const offsets = lastBoards.flatMap(q => q.outline_mm.map(v => -Math.sin(theta) * v[0] + Math.cos(theta) * v[1]));
    near(Math.max(...offsets) - Math.min(...offsets), deck.facts.last_row_width_mm, "last row width");
    for (const q of deck.facts.boards.filter(q => !q.modelled)) {
      const projections = q.outline_mm.map(v => Math.cos(theta) * v[0] + Math.sin(theta) * v[1]);
      near(Math.max(...projections) - Math.min(...projections), q.length_mm, "counted board length");
    }
  } else {
    const pergola = m as PergolaMade;
    for (const [id, distance] of Object.entries(pergola.facts.rafter_centres_mm)) {
      const q = b.parts.find(q => q.id === id)!;
      const xs = q.polys.flatMap(p => p.v.map(v => (v[0] - (line?.from[0] ?? 0)) * co + (v[1] - (line?.from[1] ?? 0)) * si));
      const x = (Math.min(...xs) + Math.max(...xs)) / 2;
      near(distance, pergola.input.rafters!.set_out_from === "end" ? pergola.input.outline!.length - x : x, "rafter centre");
    }
    for (const h of pergola.facts.housings) {
      const p = b.parts.find(q => q.id === h.post)!;
      if (!pergola.facts.post_top_reliefs.some(q => q.post === h.post)) near(p.stockVolume - p.volume, h.size_mm.reduce((s, x) => s * x, 1), "housing volume", 0.1);
      assert.equal(p.cutEffects.length, 0);
      // Real notch vertices locate the housing from the post's base.
      const notch = h.at_from_post_base_mm;
      const own = p.polys.flatMap(f => f.v).map(v => { const d = v.map((x, i) => x - p.frame.t[i]); return [0, 1, 2].map(i => d[0] * p.frame.r[i] + d[1] * p.frame.r[3 + i] + d[2] * p.frame.r[6 + i]); });
      assert.ok(own.some(v => Math.abs(v[1] - notch[1]) < 0.1 && Math.abs(v[2] - notch[2]) < 0.1));
    }
    const groups = pergola.facts.rafter_groups ?? [pergola.facts.rafters];
    assert.deepEqual(groups.flatMap(g => g.ids).sort(), b.parts.filter(q => q.name === "Rafter").map(q => q.id).sort());
    for (const raft of b.parts.filter(q => q.name === "Rafter")) near(groups.find(g => g.ids.includes(raft.id))!.length_mm, pergola.facts.members.find(q => q.id === raft.id)!.length_mm);
    // Independently recover seat faces and end bevels from the finished polygons.
    for (const raft of b.parts.filter(q => q.name === "Rafter")) {
      const cutting = groups.find(g => g.ids.includes(raft.id))!;
      const own = (v: number[]) => { const d = v.map((x, i) => x - raft.frame.t[i]); return [0, 1, 2].map(i => d[0] * raft.frame.r[i] + d[1] * raft.frame.r[3 + i] + d[2] * raft.frame.r[6 + i]); };
      const seats = raft.polys.filter(face => face.p.n[2] < -0.999999).map(face => {
        const pts = face.v.map(own), a = Math.min(...pts.map(v => v[0])), c = Math.max(...pts.map(v => v[0]));
        const plan = face.v.map(v => -(v[0] - (line?.from[0] ?? 0)) * si + (v[1] - (line?.from[1] ?? 0)) * co);
        return { heel: a, end: c, seat: Math.max(...plan) - Math.min(...plan), depth: Math.max(...pts.map(v => v[2])) - Math.min(...pts.map(v => v[2])) };
      }).sort((a, c) => a.heel - c.heel);
      if (Math.abs(pergola.facts.pitch_deg) > 0 && m.payload.parts.find(q => q.id === raft.id)!.stock.type === "prism") {
        assert.equal(seats.length, cutting.cuts.length);
        seats.forEach((seat, i) => { const fact = cutting.cuts[i]; near(seat.heel, fact.heel_mm, "heel position"); near(seat.end, fact.seat_end_mm, "seat end"); near(seat.seat, fact.seat_mm, "seat width"); near(seat.depth, fact.depth_square_mm, "seat depth"); });
      }
      const ax = ["x", "y", "z"].indexOf(m.payload.parts.find(q => q.id === raft.id)!.grain!);
      const grain = [raft.frame.r[ax], raft.frame.r[3 + ax], raft.frame.r[6 + ax]], projections = raft.polys.flatMap(face => face.v.map(v => v.reduce((s, x, i) => s + x * grain[i], 0))), low = Math.min(...projections), high = Math.max(...projections);
      const endFaces = raft.polys.filter(face => {
        const aligned = Math.abs(face.p.n.reduce((s, x, i) => s + x * grain[i], 0));
        return aligned > .6 && face.v.some(v => { const u = v.reduce((s, x, i) => s + x * grain[i], 0); return Math.min(Math.abs(u - low), Math.abs(u - high)) < .01; });
      });
      assert.equal(endFaces.length, 2);
      for (const face of endFaces) near(Math.acos(Math.min(1, Math.abs(face.p.n.reduce((s, x, i) => s + x * grain[i], 0)))) * 180 / Math.PI, cutting.end_cut_off_square_deg, "end bevel", .0001);
    }
    for (const beam of pergola.facts.beam_undersides_mm) {
      assert.ok(b.parts.some(p => ["Beam", "Ledger"].includes(p.name) && Math.abs(p.bbox.min[2] - beam.height) < 0.1));
    }
  }
  return b;
}
export function downstream(m: DeckMade | PergolaMade) {
  const cut = makeCutList(m.payload, "Sample outdoor frame");
  assert.equal(cut.pieces, m.payload.parts.length);
  assert.equal(labelPages(cut, "medium", "2026-01-02").reduce((s, p) => s + p.labels.length, 0), cut.pieces);
  const pieces = cut.rows.flatMap(r => Array.from({ length: r.quantity }, (_, i) => ({ id: `${r.mark}:${i}`, mark: r.mark, length: r.length, width: r.width, thickness: r.thickness, material: r.material, grain: "length" as const })));
  const onHand = pieces.map((p, i) => ({ id: `stock-${i}`, length: p.length + 10, width: p.width, thickness: p.thickness, material: p.material, count: 1, offcut: false, grain: "length" as const }));
  const input: CuttingInput = { mode: "lengths", pieces, onHand, buy: [{ ...onHand[0], id: "sample-buy", length: 12000, count: 400 }], blade: 3, trim: 0, allowTurning: false };
  const layouts = provedLayouts(input); assert.ok(layouts.length); assert.ok(layouts.every(l => l.boards.reduce((s, b) => s + b.pieces.length, 0) === pieces.length));
}
export function random(seed: number) { return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; }; }
