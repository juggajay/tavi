// The two made-up test buildings (tests/fixtures/wall-drawings), end to end without a bot: each answer key turned into
// a framing style and wall inputs, every wall built, the walls put on their slab by their plan lines, and then: every
// wall builds (Set B's W1 only once its door's lintel is given, since the drawings leave it out), every opening's clear
// hole lands where the key says on the plan, the walls meet cleanly at every corner and junction, and the walls'
// outline is the slab's. This proves the maker and the placing can express both buildings; it does not prove a bot
// reads the drawings right.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem } from "../../src/store/items.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { workshopTools } from "../../src/workshop/tools.js";
import type { Item } from "../../src/shared/protocol.js";
import { type P2, keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const near = (a: number, b: number, what: string, tol = 0.01) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);

for (const set of ["a", "b"]) {
  const k = keyOf(set as "a" | "b"), tag = `Set ${set.toUpperCase()}`;
  // the style holds what the framing notes say; each wall its own facts and its plan line (tests/fixtures/wall-drawings/keys.ts)
  const style = await call("save_wall_style", styleFor(k, tag));
  assert.equal(style.error, undefined, style.error);
  const walls = wallsFor(k, tag, tag);
  // the table first: Set B is not ready (D01 has no lintel size), and it says so
  const table = await call("check_walls", { title: `${tag} walls`, walls: walls.map(({ line: _x, ...w }) => w) });
  assert.equal(table.error, undefined, table.error);
  if (set === "b") {
    assert.deepEqual(table.missing, ["W1 needs a lintel size for D01"]);
    assert.match(table.ask, /all of these at once/);
  } else assert.equal(table.missing, undefined);
  const rows = (getItem(table.item) as Extract<Item, { kind: "table" }>).payload.rows;
  assert.equal(rows.length, k.walls.length + k.openings.length + walls.reduce((n, w) => n + (w.junctions?.length ?? 0), 0));
  // every wall builds, but Set B's W1 is refused until its door's lintel is given
  const made: Record<string, { item: string; facts: Record<string, unknown> }> = {};
  for (const w of walls) {
    const { line: _line, ...input } = w;
    let r = await call("make_wall_frame", input);
    if (set === "b" && w.tag === "W1") {
      assert.equal(r.error, "W1 needs a lintel size for D01. Give them on the wall or in its framing style, then try again.");
      // the owner answers: a made-up size, standing in for whatever he or his engineer says
      r = await call("make_wall_frame", { ...input, openings: input.openings.map((o) => (o.tag === "D01" ? { ...o, lintel: { size: [240, 45], pieces: 2, on: "edge" } } : o)) });
    }
    assert.equal(r.error, undefined, `${tag} ${w.tag}: ${r.error}`);
    assert.equal(r.check, "Every member touches the frame and nothing overlaps.", `${tag} ${w.tag}`);
    assert.deepEqual(r.size_mm, { length: w.length, height: w.height, thickness: 90 });
    made[w.tag] = { item: r.item, facts: r };
    // every opening's clear hole is where the key says along the wall, and its height and sill
    for (const o of k.openings.filter((x) => x.wall === w.tag)) {
      const f = (r.openings as { tag: string; clear_hole_mm: number[]; sill: number; head: number }[]).find((x) => x.tag === o.tag)!;
      assert.deepEqual(f.clear_hole_mm, [o.offset_from_wall_start, o.offset_from_wall_start + o.width], `${tag} ${o.tag}`);
      assert.deepEqual([f.sill, f.head], [o.sill_height, o.head_height]);
    }
    // nothing pokes out of the wall's own box
    const m = getItem(r.item) as Model, b = buildModel(m.payload).bbox;
    assert.deepEqual([b.min, b.max].map((v) => v.map((x) => Math.round(x * 1000) / 1000)), [[0, 0, 0], [w.length, 90, w.height]]);
  }
  // put together on the slab by their lines
  const slab = k.slab;
  const arr = await call("arrange_models", { title: `${tag} on its slab`, base: { length: slab.overall_x, width: slab.overall_y }, pieces: walls.map((w) => ({ item: made[w.tag].item, name: w.tag, line: w.line })) });
  assert.equal(arr.error, undefined, arr.error);
  assert.equal(arr.overlaps, undefined, JSON.stringify(arr.overlaps));
  assert.equal(arr.past_the_base, undefined);
  assert.deepEqual(arr.overall_size_mm, [slab.overall_x, slab.overall_y, 2700 + 100], "the walls on a 100 slab");
  const corners = arr.meetings.filter((m: { how: string }) => m.how === "corner"), tees = arr.meetings.filter((m: { how: string }) => m.how === "T");
  assert.equal(corners.length + tees.length, arr.meetings.length, JSON.stringify(arr.meetings));
  assert.deepEqual([corners.length, tees.length], set === "a" ? [4, 0] : [7, 1], JSON.stringify(arr.meetings));
  if (set === "b") assert.equal(tees[0].where, "W7's start meets the side of W1, 4200 to 4290 from W1's start");
  assert.match(arr.check, /^No pieces overlap and nothing hangs past the base\. Every wall meets cleanly/);
  // each wall's footprint is exactly the key's
  for (const w of k.walls) {
    const c = arr.pieces.find((p: { name: string }) => p.name === w.tag).covers_mm, f = w.frame_footprint;
    assert.deepEqual([c.x, c.y], [[f.xmin, f.xmax], [f.ymin, f.ymax]], `${tag} ${w.tag} footprint`);
  }
  // every opening's clear hole lands on the plan where the key says: the jack studs' inner faces in the arranged model
  const set3 = getItem(arr.item) as Model, built = buildModel(set3.payload);
  for (const o of k.openings) {
    const pc = set3.payload.arrangement!.pieces.find((p) => p.name === o.wall)!, key0 = pc.parts[0].split("/")[0];
    const box = (id: string) => built.parts.find((p) => p.id === `${key0}/${id}`)!.bbox;
    const s1 = box(`${o.tag}-jack-s1`), e1 = box(`${o.tag}-jack-e1`);
    const ew = o.near_edge_point[1] === o.far_edge_point[1];
    const k0 = ew ? 0 : 1, lo = Math.min(o.near_edge_point[k0], o.far_edge_point[k0]), hi = Math.max(o.near_edge_point[k0], o.far_edge_point[k0]);
    const faces = [s1.min[k0], s1.max[k0], e1.min[k0], e1.max[k0]].sort((p, q) => p - q);
    near(faces[1], lo, `${tag} ${o.tag} near side`, 0.01);
    near(faces[2], hi, `${tag} ${o.tag} far side`, 0.01);
  }
  // the walls' outline is the slab's: just inside every slab edge is wall, just outside is not
  const foot = arr.pieces.map((p: { corners: P2[] }) => p.corners as P2[]);
  const inside = (q: P2) => foot.some((c: P2[]) => c.every((a, i) => { const b = c[(i + 1) % 4]; return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) >= -1e-6; }) || c.every((a, i) => { const b = c[(i + 1) % 4]; return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]) <= 1e-6; }));
  const o = slab.outline;
  let sampled = 0;
  o.forEach((a, i) => {
    const b = o[(i + 1) % o.length], len = Math.hypot(b[0] - a[0], b[1] - a[1]), u: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    // the outline runs anticlockwise, so inside is on the left
    const inward: P2 = [-u[1], u[0]];
    for (let s = 5; s < len; s += 10, sampled++) {
      const p: P2 = [a[0] + u[0] * s, a[1] + u[1] * s];
      assert.ok(inside([p[0] + inward[0], p[1] + inward[1]]), `${tag}: wall just inside the slab edge at ${p.map(Math.round)}`);
      assert.ok(!inside([p[0] - inward[0], p[1] - inward[1]]), `${tag}: nothing just outside the slab edge at ${p.map(Math.round)}`);
    }
  });
  // the arranged set passes the shape checks, and comes to the slab
  const checked = checkModel(set3.payload);
  assert.deepEqual(checked.errors, []);
  console.log(`${tag}: ${walls.length} walls, ${k.openings.length} openings, ${set3.payload.parts.length} parts; ${corners.length} corners and ${tees.length} T junctions meet cleanly; outline matches the slab at ${sampled} points.`);
}
