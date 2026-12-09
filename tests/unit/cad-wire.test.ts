// The CAD engine's result as one binary file per model (src/shared/model3d/cadWire.ts): a small JSON header (names,
// finished sizes, checks) and the meshes and edge lines as typed arrays the viewer hands straight to three.js. Made-up
// numbers only; no engine needed.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { CAD_WIRE_VERSION, decodeCad, encodeCad, readCadInfo, type CadModelData, type CadPartArrays } from "../../src/shared/model3d/cadWire.js";

const part = (id: string, name: string) => ({
  id,
  name,
  material: "oak" as const,
  grain: "x" as const,
  frame: [1, 0, 0, 0, 1, 0, 0, 0, 1, 60, 0, 630],
  apart: [0, 0, 40] as [number, number, number],
  size: [460, 22, 70] as [number, number, number],
  stock_size: [380, 22, 70] as [number, number, number],
  volume: 600_000,
  stock_volume: 585_200,
  added: [{ axis: "x" as const, mm: 40, what: "blind tenon 7 x 44 x 40" }],
  notes: ["shoulder to shoulder 380"],
});
const model: CadModelData = { v: 1, engine: "made-up engine", parts: [part("rail", "Top rail"), part("pin", "Dowel 8 x 40")], joints: [{ part: "Top rail", mate: "Stile", kind: "tenon", sizes: { thick: 7, length: 40, shoulders: [8, 18] } }], checks: [{ joint: "tenon Top rail into Stile", check: "the mortise took out exactly the tenon", got: 12320, want: 12320, ok: true }], warnings: [], ms: { build: 12.5, mesh: 3.25 } };
const small: CadPartArrays = {
  positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
  normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  index: new Uint16Array([0, 1, 2]),
  faces: new Uint32Array([0, 3]),
  edges: new Float32Array([0, 0, 0, 1, 0, 0]),
};
// more than 65,535 corners needs 32-bit indexes
const big: CadPartArrays = { positions: new Float32Array(70_000 * 3).map((_, i) => i * 0.5), normals: new Float32Array(70_000 * 3).fill(1), index: new Uint32Array([0, 69_999, 12]), faces: new Uint32Array([0, 3]), edges: new Float32Array(0) };

const bytes = encodeCad(model, [small, big]);
assert.equal(new TextDecoder().decode(bytes.subarray(0, 4)), "TCAD");
assert.equal(new DataView(bytes.buffer, bytes.byteOffset).getUint32(4, true), CAD_WIRE_VERSION);
assert.equal((12 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(8, true)) % 4, 0, "the arrays start on a 4-byte boundary");

const back = decodeCad(bytes);
assert.equal(back.info.parts.length, 2);
assert.deepEqual(back.info.parts[0].size, [460, 22, 70]);
assert.deepEqual(back.info.joints, model.joints);
assert.deepEqual(back.info.checks, model.checks);
assert.equal(back.info.parts[0].mesh!.index.bits, 16);
assert.equal(back.info.parts[1].mesh!.index.bits, 32);
assert.equal(back.info.parts[1].edges!.n, 0);
for (const k of ["positions", "normals", "index", "faces", "edges"] as const) {
  assert.deepEqual(Array.from(back.arrays[0]![k]), Array.from(small[k]), k);
  assert.deepEqual(Array.from(back.arrays[1]![k]), Array.from(big[k]), k);
}
assert.ok(back.arrays[0]!.index instanceof Uint16Array);
assert.ok(back.arrays[1]!.index instanceof Uint32Array);
// views, not copies, when the bytes are aligned (no parsing for three.js)
assert.equal(back.arrays[1]!.positions.buffer, bytes.buffer);
assert.equal(bytes.byteLength, back.info.bytes);

// the header alone, without touching the arrays
assert.deepEqual(readCadInfo(bytes).parts.map((p) => p.name), ["Top rail", "Dowel 8 x 40"]);
// a part with no mesh (nothing left of it) keeps its place
const none = decodeCad(encodeCad(model, [small, null]));
assert.equal(none.info.parts[1].mesh, null);
assert.equal(none.arrays[1], null);
// bytes that arrive at an odd offset (inside a bigger buffer) still read
const odd = new Uint8Array(bytes.byteLength + 3);
odd.set(bytes, 3);
assert.deepEqual(Array.from(decodeCad(odd.subarray(3)).arrays[0]!.positions), Array.from(small.positions));
// an ArrayBuffer straight from fetch
assert.equal(decodeCad(bytes.slice().buffer).info.engine, "made-up engine");

// plain words for a file that isn't one, or is newer than this reader
assert.throws(() => decodeCad(new TextEncoder().encode("not a model at all")), /^Error: That isn't a CAD model file\.$/);
const newer = bytes.slice();
new DataView(newer.buffer).setUint32(4, CAD_WIRE_VERSION + 1, true);
assert.throws(() => decodeCad(newer), new RegExp(`^Error: That CAD model was made by a newer Tavi \\(format ${CAD_WIRE_VERSION + 1}\\); this one reads format ${CAD_WIRE_VERSION}\\.$`));

console.log(`CAD wire: ${bytes.byteLength} bytes for two parts, views not copies, odd offsets read, plain words for a bad file.`);
