// The CAD engine's exact shapes as the 3D viewer draws them (src/shared/model3d/cadMesh.ts), through the real worker:
// each part's triangles placed by its frame, three corners each, wound the way their normals face; runs of triangles by
// material, one run each, in order; the grain chosen face by face (end grain on the ends, long grain along, a curved face
// all one material, a ply part's faces veneer and its edges and hole walls its layers); the very same texture
// coordinates as the plain board wherever the two share a corner, so nothing jumps when the real shape swaps in; and
// dowels drawn with the part whose joint added them, in hardwood, placed with it in an arrangement. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadModel, stopCadEngine } from "../../src/cad/service.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { type CadDrawn, cadDrawn, faceWay } from "../../src/shared/model3d/cadMesh.js";
import { decodeCad } from "../../src/shared/model3d/cadWire.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, CASES, DOOR, TABLE } from "./cad-fixtures.js";

async function drawn(m: ModelPayload): Promise<CadDrawn[]> {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  const { info, arrays } = decodeCad(r.bytes);
  const out = cadDrawn(m, info, arrays);
  if (typeof out === "string") assert.fail(out);
  return out;
}
const byId = (d: CadDrawn[], id: string) => d.find((x) => x.id === id)!;
/** Each triangle: its group's material, its corners' mean normal, and its middle. */
function triangles(d: CadDrawn) {
  const out: { mat: number; n: number[]; c: number[]; area: number; agree: number }[] = [];
  for (const g of d.groups)
    for (let k = g.start; k < g.start + g.count; k += 3) {
      const P = [0, 1, 2].map((j) => [0, 1, 2].map((x) => d.positions[(k + j) * 3 + x]));
      const N = [0, 1, 2].map((x) => (d.normals[k * 3 + x] + d.normals[(k + 1) * 3 + x] + d.normals[(k + 2) * 3 + x]) / 3);
      const u = P[1].map((v, x) => v - P[0][x]),
        v = P[2].map((w, x) => w - P[0][x]);
      const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const area = Math.hypot(cr[0], cr[1], cr[2]) / 2;
      out.push({ mat: g.mat, n: N, c: [0, 1, 2].map((x) => (P[0][x] + P[1][x] + P[2][x]) / 3), area, agree: (cr[0] * N[0] + cr[1] * N[1] + cr[2] * N[2]) / (2 * area * Math.hypot(N[0], N[1], N[2]) || 1) });
    }
  return out;
}

/** Each corner as drawn: its place, normal, run's material, whether it is on a curved face (its look blended), and the
 *  looks it takes a share of: [material set (0 long grain or a ply face, 1 end grain or a ply edge), u, v, share]. */
type Corner = { p: number[]; n: number[]; mat: number; curved: boolean; looks: { set: number; uv: number[]; w: number }[] };
const TWO_LOOKS = new Set(["oak", "walnut", "pine", "hardwood", "ply"]);
function corners(d: CadDrawn): Corner[] {
  const out: Corner[] = [];
  for (const g of d.groups)
    for (let i = g.start; i < g.start + g.count; i++) {
      const set = g.mat % 2,
        other = TWO_LOOKS.has(d.materials[g.mat >> 1]) ? 1 - set : set;
      const wB = d.grainW[i * 2],
        wO = d.grainW[i * 2 + 1];
      const looks = [
        { set, uv: [d.uvs[i * 2], d.uvs[i * 2 + 1]], w: 1 - wB - wO },
        { set, uv: [d.uvB[i * 2], d.uvB[i * 2 + 1]], w: wB },
        { set: other, uv: [d.uvO[i * 2], d.uvO[i * 2 + 1]], w: wO },
      ].filter((l) => l.w > 1e-4);
      const n = [0, 1, 2].map((k) => d.normals[i * 3 + k]);
      out.push({ p: [0, 1, 2].map((k) => d.positions[i * 3 + k]), n, mat: g.mat, curved: wB > 1e-6 || wO > 1e-6 || Math.max(...n.map(Math.abs)) < 0.999, looks });
    }
  return out;
}
/** How much of a corner's look is end grain. */
const endShare = (c: Corner) => c.looks.filter((l) => l.set === 1).reduce((s, l) => s + l.w, 0);
/** Where two faces meet smoothly (corners at the same place facing the same way), each shows exactly what the other
 *  does: the same looks, the same texture coordinates, the same shares. A change of look is only at a sharp edge. */
function smooth(name: string, d: CadDrawn) {
  const at = new Map<string, Corner[]>();
  for (const c of corners(d)) {
    const k = c.p.map((v) => Math.round(v * 100)).join(",");
    (at.get(k) ?? at.set(k, []).get(k)!).push(c);
  }
  let met = 0;
  for (const list of at.values())
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i],
          b = list[j];
        if (a.n[0] * b.n[0] + a.n[1] * b.n[1] + a.n[2] * b.n[2] < 0.9999) continue;
        met++;
        for (const [x, y] of [[a, b], [b, a]])
          for (const l of x.looks.filter((q) => q.w > 0.01)) {
            const twin = y.looks.find((q) => q.set === l.set && Math.abs(q.uv[0] - l.uv[0]) < 1e-4 && Math.abs(q.uv[1] - l.uv[1]) < 1e-4);
            assert.ok(twin && Math.abs(twin.w - l.w) < 0.02, `${name}: the look breaks where two faces meet smoothly at ${a.p.map((v) => v.toFixed(1))} facing ${a.n.map((v) => v.toFixed(2))}: ${JSON.stringify(x.looks)} against ${JSON.stringify(y.looks)}`);
          }
      }
  return met;
}

const door = await drawn(DOOR),
  table = await drawn(TABLE),
  bookcase = await drawn(BOOKCASE);

// Every part is drawn, in the model's order, and the runs of triangles are one per material, in order, end to end.
for (const [name, m, d] of [["door", DOOR, door], ["table", TABLE, table], ["bookcase", BOOKCASE, bookcase]] as const) {
  assert.deepEqual(d.map((x) => x.id), m.parts.map((p) => p.id), `${name}: every part`);
  for (const p of d) {
    const corners = p.positions.length / 3;
    assert.equal(p.normals.length, corners * 3);
    assert.equal(p.uvs.length, corners * 2);
    assert.equal(corners % 3, 0, "three corners a triangle");
    assert.equal(p.triangles, corners / 3);
    let at = 0;
    p.groups.forEach((g, i) => {
      assert.equal(g.start, at, `${name} ${p.id}: the runs follow on`);
      assert.ok(g.count > 0 && g.count % 3 === 0);
      if (i) assert.ok(g.mat > p.groups[i - 1].mat, `${name} ${p.id}: one run per material, in order`);
      at += g.count;
    });
    assert.equal(at, corners, `${name} ${p.id}: the runs cover every corner`);
    assert.deepEqual(p.materials, [m.parts[p.index].material]);
    // wound the way they face: three.js draws only the front of each triangle
    const tris = triangles(p);
    const wrong = tris.filter((t) => t.area > 1e-3 && t.agree < 0.5);
    assert.equal(wrong.length, 0, `${name} ${p.id}: ${wrong.length} of ${tris.length} triangles wound against their normals`);
  }
}

// Placed by its frame, with what the joints added: the door's top rail runs 40 into each stile (460 long, 20 to 480).
assert.deepEqual([...byId(door, "rail_t").bbox.min, ...byId(door, "rail_t").bbox.max].map((v) => Math.round(v * 1000) / 1000), [20, 0, 630, 480, 22, 700]);
assert.deepEqual([...byId(table, "apron_l").bbox.min, ...byId(table, "apron_l").bbox.max].map((v) => Math.round(v * 1000) / 1000), [36, 53, 592, 58, 597, 692], "the side apron's tenons, shortened to 32, into the legs");

// Grain: a leg (grain up) has end grain on its top and bottom and long grain on its sides; the arched apron (grain along)
// end grain on its tenons' ends and shoulders, long grain on its faces and all along its arch.
{
  const leg = triangles(byId(table, "leg_fl"));
  for (const t of leg) {
    const along = Math.abs(t.n[2]) > 0.9;
    if (along || Math.max(Math.abs(t.n[0]), Math.abs(t.n[1])) > 0.9) assert.equal(t.mat, along ? 1 : 0, `a leg's face facing ${t.n.map((v) => v.toFixed(2))}`);
  }
  const apron = triangles(byId(table, "apron_f"));
  for (const t of apron) if (Math.abs(t.n[0]) > 0.9) assert.equal(t.mat, 1, "the apron's ends and shoulders are end grain");
  const arch = apron.filter((t) => t.n[2] < -0.5 && t.c[2] > 592.5);
  assert.ok(arch.length > 10, `the arch is drawn (${arch.length} triangles)`);
  assert.ok(arch.every((t) => t.mat === 0), "long grain all along the arch");
  assert.ok(arch.some((t) => Math.abs(t.n[0]) > 0.05), "and the arch curves (its normals lean)");
}

// A curved face is drawn in one material, its look blended corner by corner: the round top (a disc, grain along x) has
// no flat end, so all of it is in its long grain's material, with the end grain blended in where the rim faces along x.
{
  const [top] = await drawn(CASES.round_top);
  assert.deepEqual(top.groups.map((g) => g.mat), [0], "one material on the whole round top");
  const rim = corners(top).filter((c) => Math.abs(c.n[2]) < 0.01);
  assert.ok(rim.length > 50, `the rim is drawn (${rim.length} corners)`);
  for (const c of rim) {
    if (Math.abs(c.n[0]) > 0.995) assert.ok(endShare(c) > 0.95, `the rim facing along the grain is end grain (${c.n.map((v) => v.toFixed(2))}: ${endShare(c)})`);
    if (Math.abs(c.n[1]) > 0.995) assert.ok(endShare(c) < 0.01, `the rim facing across the grain is long grain (${endShare(c)})`);
  }
  assert.ok(smooth("round top", top) > 100, "the round top's smooth seams compared");
}

// Rounded and curved faces read as the wood would: the look runs on unbroken from every flat face a curve meets (the
// same look, the same texture coordinates, the same share), end grain where a curve faces along the grain and long grain
// where it faces across, any change of look only at a real (sharp) edge. The table top's 40 mm corners and 5 mm round,
// the arch, the ply's hole walls, and a fully round leg.
{
  const top = corners(byId(table, "top"));
  const corner = top.filter((c) => c.curved && Math.abs(c.n[2]) < 0.01);
  assert.ok(corner.length > 20, `the 40 mm corners are drawn (${corner.length} corners)`);
  for (const c of corner) {
    if (Math.abs(c.n[0]) > 0.995) assert.ok(endShare(c) > 0.95, `a corner facing along the grain shows end grain (${endShare(c)})`);
    if (Math.abs(c.n[1]) > 0.995) assert.ok(endShare(c) < 0.01, `a corner facing across the grain shows long grain (${endShare(c)})`);
  }
  assert.ok(corner.some((c) => endShare(c) > 0.2 && endShare(c) < 0.8), "and passes from one to the other round the corner");
  for (const [name, d] of [["table", table], ["door", door], ["bookcase", bookcase]] as const) for (const p of d) smooth(`${name} ${p.id}`, p);
  assert.ok(smooth("table top", byId(table, "top")) > 100, "the table top's smooth seams compared");
  const arch = corners(byId(table, "apron_f")).filter((c) => c.curved && c.n[2] < -0.5);
  assert.ok(arch.length > 10 && arch.every((c) => endShare(c) < 0.01), "the arch is long grain all along");
  const walls = corners(byId(bookcase, "side_l")).filter((c) => c.curved);
  assert.ok(walls.length > 96 * 8 && walls.every((c) => c.mat === 1 && c.looks.every((l) => l.set === 1 || l.w < 1e-3)), "the ply's hole walls show its layers all round");
  const [leg] = await drawn({ parts: [{ id: "leg", name: "Round leg", material: "oak", stock: { type: "box", size: [50, 50, 600] }, profile: { shape: "round" } }] });
  const round = corners(leg).filter((c) => c.curved);
  assert.ok(round.length > 30 && round.every((c) => endShare(c) < 1e-3), "a round leg is long grain all round");
  assert.ok(smooth("round leg", leg) > 4, "the round leg's seam compared");
}
// The way a face faces: a flat or gently curved face, its mean normal; one that curves right round (a hole's wall), the
// size of each way less the grain's, so it reads as long grain, never end grain.
{
  const band = (from: number, to: number, segs: number) => {
    const positions: number[] = [],
      normals: number[] = [],
      index: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const a = from + ((to - from) * i) / segs,
        n = [0, Math.cos(a), Math.sin(a)];
      for (const x of [0, 100]) (positions.push(x, 10 * n[1], 10 * n[2]), normals.push(...n));
      if (i) index.push(2 * i - 2, 2 * i, 2 * i - 1, 2 * i - 1, 2 * i, 2 * i + 1);
    }
    return { positions: new Float32Array(positions), normals: new Float32Array(normals), index: new Uint16Array(index), faces: new Uint32Array([0, index.length]), edges: new Float32Array(0) };
  };
  const unit = (v: number[]) => v.map((x) => Math.round((x / Math.hypot(v[0], v[1], v[2])) * 100) / 100);
  const quarter = band(0, Math.PI / 2, 8);
  assert.deepEqual(unit(faceWay(quarter, 0, quarter.index.length, 0)), [0, 0.71, 0.71], "a quarter round faces its middle");
  const round = band(0, Math.PI * 2, 32);
  assert.deepEqual(unit(faceWay(round, 0, round.index.length, 1)), [0, 0, 1], "a whole round, grain along y: no y in its way");
  const tube = { ...round, normals: round.normals.map((v, i) => (i % 3 === 1 ? v * 0.2 : v)) };
  assert.equal(unit(faceWay(tube, 0, tube.index.length, 2))[2], 0, "grain along z: no z in its way");
}

// Ply: the bookcase side's broad faces are veneer and its edges show the layers, and so do the walls of its holes.
{
  const side = triangles(byId(bookcase, "side_l"));
  for (const t of side) if (Math.abs(t.n[0]) > 0.99 && t.c[0] < 0.01) assert.equal(t.mat, 0, "its outside face is veneer");
  for (const t of side) if (Math.abs(t.n[1]) > 0.99 || Math.abs(t.n[2]) > 0.99) assert.equal(t.mat, 1, "its edges show the layers");
  const walls = side.filter((t) => Math.abs(t.n[0]) < 0.1 && t.c[0] > 8 && t.c[0] < 18 && t.c[2] > 200 && t.c[2] < 1100 && t.c[1] > 20 && t.c[1] < 230);
  assert.ok(walls.length > 96 * 4, `hole walls drawn (${walls.length} triangles)`);
  assert.ok(walls.every((t) => t.mat === 1), "the holes' walls show the layers");
}

// Nothing jumps when the real shape swaps in: wherever the plain board and the real shape share a corner (the same point,
// facing the same way), it has the same look and the very same texture coordinates.
for (const [name, m, d] of [["door", DOOR, door], ["table", TABLE, table], ["bookcase", BOOKCASE, bookcase]] as const) {
  const plain = buildModel(m, { mesh: true });
  let shared = 0;
  for (const p of d) {
    const pm = plain.parts[p.index].mesh!;
    const at = new Map<string, { n: number[]; uv: number[]; mat: number }[]>();
    const key = (a: Float32Array, i: number) => `${Math.round(a[i * 3] * 100)},${Math.round(a[i * 3 + 1] * 100)},${Math.round(a[i * 3 + 2] * 100)}`;
    for (const g of pm.groups) for (let i = g.start; i < g.start + g.count; i++) (at.get(key(pm.positions, i)) ?? at.set(key(pm.positions, i), []).get(key(pm.positions, i))!).push({ n: [pm.normals[i * 3], pm.normals[i * 3 + 1], pm.normals[i * 3 + 2]], uv: [pm.uvs[i * 2], pm.uvs[i * 2 + 1]], mat: g.mat });
    for (const g of p.groups)
      for (let i = g.start; i < g.start + g.count; i++) {
        const n = [p.normals[i * 3], p.normals[i * 3 + 1], p.normals[i * 3 + 2]];
        const twin = at.get(key(p.positions, i))?.find((q) => q.n[0] * n[0] + q.n[1] * n[1] + q.n[2] * n[2] > 0.9999);
        if (!twin) continue;
        shared++;
        assert.equal(g.mat, twin.mat, `${name} ${p.id}: the same look at a shared corner`);
        assert.ok(p.grainW[i * 2] + p.grainW[i * 2 + 1] < 1e-4, `${name} ${p.id}: nothing blended in at a shared corner`);
        assert.ok(Math.abs(p.uvs[i * 2] - twin.uv[0]) < 1e-5 && Math.abs(p.uvs[i * 2 + 1] - twin.uv[1]) < 1e-5, `${name} ${p.id}: the same grain at a shared corner (${p.uvs[i * 2]}, ${p.uvs[i * 2 + 1]} and ${twin.uv})`);
      }
  }
  assert.ok(shared > 50, `${name}: ${shared} shared corners compared`);
}

// Dowels: drawn with the rail whose joint added them, in hardwood (its third and fourth materials), inside the joint;
// and in an arrangement, placed with their piece (the engine once left them where the piece was before it was placed).
{
  const [stile, rail] = await drawn(CASES.dowels);
  assert.equal(stile.materials.length, 1);
  assert.deepEqual(rail.materials, ["oak", "hardwood"]);
  assert.deepEqual([...new Set(rail.groups.map((g) => g.mat))].sort(), [0, 1, 2, 3]);
  const place = { turn: 90, at: [1000, 500, 0] as [number, number, number] };
  const arranged: ModelPayload = {
    parts: CASES.dowels.parts.map((p) => ({ ...p, place })),
    arrangement: { pieces: [{ name: "Frame", item: "itm_made_up", title: "Frame", at: place.at, turn: 90, size: [395, 35, 700], parts: ["stile", "rail"] }] },
  } as ModelPayload;
  const [, placedRail] = await drawn(arranged);
  const plain = buildModel(arranged);
  const lo = [0, 1, 2].map((k) => Math.min(plain.parts[0].bbox.min[k], plain.parts[1].bbox.min[k]) - 0.5),
    hi = [0, 1, 2].map((k) => Math.max(plain.parts[0].bbox.max[k], plain.parts[1].bbox.max[k]) + 0.5);
  const dowels = placedRail.groups.filter((g) => g.mat >= 2);
  assert.ok(dowels.length, "the dowels are drawn");
  for (const g of dowels)
    for (let i = g.start; i < g.start + g.count; i++)
      for (let k = 0; k < 3; k++) assert.ok(placedRail.positions[i * 3 + k] >= lo[k] && placedRail.positions[i * 3 + k] <= hi[k], `a dowel corner at ${[0, 1, 2].map((x) => placedRail.positions[i * 3 + x].toFixed(1))} is outside the placed frame`);
}

// A file for another model is not drawn on this one.
{
  const r = await cadModel(DOOR);
  if (!r.ok) assert.fail(r.error);
  const { info, arrays } = decodeCad(r.bytes);
  assert.match(cadDrawn(TABLE, info, arrays) as string, /^The exact shapes are for a different model/);
}

await stopCadEngine();
const tris = (d: CadDrawn[]) => d.reduce((n, p) => n + p.triangles, 0);
console.log(`CAD drawn: door ${tris(door)}, table ${tris(table)}, bookcase ${tris(bookcase)} triangles; runs by material in order, wound as they face, grain face by face (end grain on the ends, a curved face one material, ply layers on edges and hole walls), the plain board's texture coordinates kept at every shared corner, dowels with their rail and placed in an arrangement.`);
