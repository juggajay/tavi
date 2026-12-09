// Three whole made-up pieces through the CAD engine's worker, end to end: a framed door (four tenons), a bookcase
// (six housings, two of them stopped, rebates for the back, 96 shelf-pin holes) and a table (eight tenons, two of each
// pair shortened to clear the other inside the leg; arched aprons; a top with rounded corners and edges). Each part's
// finished size includes what its joints added; every check passes; every part has a mesh and its edge lines; and the
// times and memory are printed (cold start first).
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadEngineState, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { decodeCad, type CadModelInfo } from "../../src/shared/model3d/cadWire.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, DOOR, TABLE, sorted } from "./cad-fixtures.js";

const rss = () => Math.round(process.memoryUsage().rss / 2 ** 20);
const before = rss();
const lines: string[] = [];
const run = async (name: string, m: ModelPayload) => {
  const t0 = performance.now();
  const r = await cadModel(m);
  const ms = performance.now() - t0;
  if (!r.ok) assert.fail(`${name}: ${r.error}`);
  const { info, arrays } = decodeCad(r.bytes);
  for (const c of info.checks) assert.ok(c.ok, `${name}: ${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  assert.deepEqual(info.warnings, [], `${name} warnings`);
  info.parts.forEach((p, i) => {
    const a = arrays[i]!;
    assert.ok(a && a.index.length > 0 && a.positions.length === a.normals.length, `${name}: ${p.name} has a mesh`);
    assert.ok(a.edges.length >= 6 * 12, `${name}: ${p.name} has its edge lines`);
    assert.equal(a.faces.length % 2, 0);
  });
  const verts = arrays.reduce((n, a) => n + a!.positions.length / 3, 0);
  const tris = arrays.reduce((n, a) => n + a!.index.length / 3, 0);
  const st = cadEngineState();
  lines.push(`${name}: ${Math.round(ms)} ms in all (build ${Math.round(info.ms.build)}, mesh ${Math.round(info.ms.mesh)}${st.lastJob?.load_ms ? `, engine start ${Math.round(st.lastJob.load_ms)}` : ""}), ${info.parts.length} parts, ${verts} corners, ${tris} triangles, ${Math.round(r.bytes.byteLength / 1024)} KB to send, ${info.checks.length} checks; OpenCascade's memory ${Math.round(st.lastJob?.wasm_mb ?? 0)} MB, this process ${rss()} MB`);
  return { info, ms };
};
const sizes = (info: CadModelInfo, name: string) => info.parts.filter((p) => p.name === name).map((p) => sorted(p.size));
const sizeOf = (info: CadModelInfo, id: string) => sorted(info.parts.find((p) => p.id === id)!.size);

// The door: rails 380 shoulder to shoulder, each with two 40 tenons into 60 stiles.
const door = (await run("door (cold start)", DOOR)).info;
assert.deepEqual(sizes(door, "Stile"), [[22, 60, 700], [22, 60, 700]]);
assert.deepEqual(sizeOf(door, "rail_t"), [22, 70, 460]);
assert.deepEqual(sizeOf(door, "rail_b"), [22, 90, 460]);
assert.deepEqual(door.joints.map((j) => j.sizes), [
  { type: "blind", thick: 7, width: 44, length: 40, shoulders: [8, 18] },
  { type: "blind", thick: 7, width: 44, length: 40, shoulders: [8, 18] },
  { type: "blind", thick: 7, width: 57, length: 40, shoulders: [23, 10] },
  { type: "blind", thick: 7, width: 57, length: 40, shoulders: [23, 10] },
]);
assert.deepEqual(door.parts.find((p) => p.id === "rail_t")!.added.map((a) => a.what), ["blind tenon 7 x 44 x 40", "blind tenon 7 x 44 x 40"]);
const doorWarm = (await run("door again (cached)", DOOR)).ms;
assert.ok(doorWarm < 50, `a repeat comes from the cache (${doorWarm} ms)`);

// The bookcase: top, bottom and fixed shelf 764 between the sides, each housed 6 into both (776 long).
const bookcase = (await run("bookcase", BOOKCASE)).info;
for (const id of ["top", "bottom", "fixed"]) assert.deepEqual(sizeOf(bookcase, id), [18, 241, 776], id);
assert.deepEqual(sizes(bookcase, "Side"), [[18, 250, 1200], [18, 250, 1200]]);
assert.deepEqual(sizes(bookcase, "Loose shelf"), [[18, 230, 762], [18, 230, 762]]);
assert.deepEqual(sizeOf(bookcase, "back"), [9, 782, 1200]);
assert.deepEqual(sizeOf(bookcase, "plinth"), [18, 80, 764]);
assert.deepEqual(bookcase.joints.map((j) => j.sizes.depth), [6, 6, 6, 6, 6, 6]);
assert.deepEqual(bookcase.joints.map((j) => j.sizes.stopped), [0, 0, 0, 0, 10, 10]);
const side = bookcase.parts.find((p) => p.id === "side_l")!;
assert.deepEqual(side.notes.filter((n) => /holes/.test(n)), ["22 holes 5 across, 10 deep, at 32 centres in the right face", "26 holes 5 across, 10 deep, at 32 centres in the right face"]);

// The table: arched aprons 930 + 2 x 37 tenons; side aprons 480 + 2 x 32 (each shortened to clear the other tenon).
const table = (await run("table", TABLE)).info;
assert.deepEqual(sizes(table, "Arched apron"), [[22, 100, 1004], [22, 100, 1004]]);
assert.deepEqual(sizes(table, "Side apron"), [[22, 100, 544], [22, 100, 544]]);
assert.deepEqual(sizes(table, "Leg"), Array(4).fill([55, 55, 692]));
assert.deepEqual(sizeOf(table, "top"), [28, 650, 1100]);
assert.deepEqual(table.joints.map((j) => j.sizes.length), [37, 37, 37, 37, 32, 32, 32, 32]);
assert.equal(table.parts.filter((p) => p.notes.some((n) => /^tenon into Leg shortened to 32 to clear the other tenon$/.test(n))).length, 2);
assert.ok(table.parts.find((p) => p.id === "apron_f")!.notes.includes("arched bottom edge: span 930, rise 30, radius 3618.75"));

const st = cadEngineState();
assert.equal(st.started, true);
assert.equal(st.restarts, 0);
await stopCadEngine();
assert.equal(cadEngineState().started, false);
console.log(`CAD examples (this process ${before} MB before the engine):\n  ${lines.join("\n  ")}`);
