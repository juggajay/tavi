/// <reference path="../../ui/src/shared/model3d-viewer/three.d.ts" />
// The 3D files made from a model that uses the CAD fields take its exact shapes: the GLB the PC makes for Blender
// (src/shared/model3d/glb.ts, through cadDrawnBuild) and the room file (ui/src/shared/model3d-viewer/room.ts, as the app
// makes it from what it draws, withCadMeshes) have the engine's triangles, not twelve a board, and each part's size in
// them is its finished size (a rail with its tenons). A model without the fields makes the very same files as before and
// never starts the engine; with the engine not to be had, the plain boards and the sentence why. Through the real
// worker; made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { CAD_NOT_INSTALLED, cadDrawnBuild, cadEngineState, cadForTests, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { cadDrawn, withCadMeshes } from "../../src/shared/model3d/cadMesh.js";
import { decodeCad } from "../../src/shared/model3d/cadWire.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { isRoomFile } from "../../src/workshop/room.js";
import { roomFile } from "../../ui/src/shared/model3d-viewer/room.js";
import { CASES, DOOR, TABLE } from "./cad-fixtures.js";

type Gltf = { nodes: { name: string; mesh: number; extras: { part_id: string } }[]; meshes: { primitives: { attributes: { POSITION: number } }[] }[]; accessors: { count: number; min?: number[]; max?: number[] }[] };
/** A GLB's JSON (nodes, meshes, accessors). */
function gltfOf(glb: Uint8Array): Gltf {
  const dv = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + dv.getUint32(12, true))));
}
/** Each part's triangles and its size in its own frame (mm; glTF's x, -z, y back to the model's x, y, z). */
function partsIn(g: Gltf) {
  const out = new Map<string, { triangles: number; size: number[] }>();
  for (const n of g.nodes) {
    const prims = g.meshes[n.mesh].primitives.map((p) => g.accessors[p.attributes.POSITION]);
    const lo = [0, 1, 2].map((k) => Math.min(...prims.map((a) => a.min![k]))),
      hi = [0, 1, 2].map((k) => Math.max(...prims.map((a) => a.max![k])));
    const s = [0, 1, 2].map((k) => Math.round((hi[k] - lo[k]) * 1000 * 1000) / 1000);
    out.set(n.extras.part_id, { triangles: prims.reduce((t, a) => t + a.count / 3, 0), size: [s[0], s[2], s[1]] });
  }
  return out;
}
const triangles = (m: Map<string, { triangles: number }>) => [...m.values()].reduce((t, p) => t + p.triangles, 0);
const spread = (m: ModelPayload) => buildModel(m, { mesh: true, spread: true });

// A model without the fields: the very same GLB (byte for byte) and room file, and no engine.
const plain: ModelPayload = { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] };
const plainShapes = await cadDrawnBuild(plain, spread(plain));
assert.equal(plainShapes.drawn, undefined);
assert.ok(Buffer.from(modelFiles(plain, "Two boards", plainShapes.built).glb).equals(Buffer.from(modelFiles(plain, "Two boards").glb)), "the same GLB as always");
assert.equal(triangles(partsIn(gltfOf(modelFiles(plain, "Two boards").glb))), 24, "twelve a board");
assert.equal(cadEngineState().started, false, "a plain model's files never start the engine");

// The door's GLB: each part the engine's triangles, the rails at their finished length with their tenons.
const door = await cadDrawnBuild(DOOR, spread(DOOR));
assert.ok(door.drawn, door.said ?? "");
const doorParts = partsIn(gltfOf(modelFiles(DOOR, "Door frame", door.built).glb));
const drawnTriangles = door.drawn!.reduce((t, d) => t + d.triangles, 0);
assert.equal(triangles(doorParts), drawnTriangles, "every triangle the viewer draws");
assert.ok(drawnTriangles > 4 * 12 * 4, `more than plain boards (${drawnTriangles})`);
assert.deepEqual(doorParts.get("rail_t")!.size, [460, 22, 70]);
assert.deepEqual(doorParts.get("rail_b")!.size, [460, 22, 90]);
assert.deepEqual(doorParts.get("stile_l")!.size, [60, 22, 700]);
// the plain GLB of the same model, for contrast: twelve triangles a board, the rail without its tenons
const plainDoor = partsIn(gltfOf(modelFiles(DOOR, "Door frame").glb));
assert.equal(triangles(plainDoor), 48);
assert.deepEqual(plainDoor.get("rail_t")!.size, [380, 22, 70]);

// The table: the arched apron's curve and the dowels of a dowelled rail come through, each with the part it is in.
const table = await cadDrawnBuild(TABLE, spread(TABLE));
const tableParts = partsIn(gltfOf(modelFiles(TABLE, "Table", table.built).glb));
const apron = TABLE.parts.find((p) => p.name === "Arched apron")!.id;
assert.deepEqual(tableParts.get(apron)!.size, [1004, 22, 100]);
assert.ok(tableParts.get(apron)!.triangles > 40, "the arch is curved");
const dowelled = await cadDrawnBuild(CASES.dowels, spread(CASES.dowels));
const info = await cadModel(CASES.dowels);
assert.ok(info.ok);
const made = info.info.parts.filter((p) => p.made).length;
const railGlb = gltfOf(modelFiles(CASES.dowels, "Dowelled rail", dowelled.built).glb);
assert.equal(railGlb.nodes.length, 2, "the dowels go with the part whose joint added them");
assert.equal(railGlb.meshes[railGlb.nodes.findIndex((n) => n.extras.part_id === "rail")].primitives.length >= 3, true, `its own looks and the dowels' (${made} dowels)`);

// withCadMeshes is the same for the app: the exact shapes in, the rest of the build as it was
const { info: doorInfo, arrays } = decodeCad((await cadModel(DOOR) as { ok: true; bytes: Uint8Array }).bytes);
const drawn = cadDrawn(DOOR, doorInfo, arrays);
assert.ok(Array.isArray(drawn));
const exact = withCadMeshes(spread(DOOR), drawn);
assert.equal(exact.parts[2].mesh!.positions, drawn[2].positions);
assert.deepEqual(exact.parts.map((p) => p.apart), spread(DOOR).parts.map((p) => p.apart));

// The room file the app makes from what it draws: the engine's points, part by part.
type Entry = { name: string; text: string };
async function entries(blob: Blob): Promise<Entry[]> {
  const bytes = Buffer.from(await blob.arrayBuffer()), files: Entry[] = [];
  assert.equal(isRoomFile(bytes), true, "a USDZ Apple's viewer takes");
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50; ) {
    const size = bytes.readUInt32LE(offset + 18), name = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28), start = offset + 30 + name + extra;
    files.push({ name: bytes.subarray(offset + 30, offset + 30 + name).toString("utf8"), text: bytes.subarray(start, start + size).toString("utf8") });
    offset = start + size;
  }
  return files;
}
const pointsIn = (text: string) => [...text.matchAll(/point3f\[\] points\s*=\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/\(([-\d.e+]+),\s*([-\d.e+]+),\s*([-\d.e+]+)\)/gi)].map((p) => p.slice(1).map(Number)));
function roomMeshes(files: Entry[]) {
  const scene = files[0].text, byName = new Map(files.map((f) => [f.name, f.text]));
  return new Map([...scene.matchAll(/def Xform "([^"]+)"\s*\((\s*prepend references = @[\s\S]*?)\)\s*\{/g)].map((m) => [m[1], pointsIn(byName.get(/@\.\/(geometries\/[^@]+)@/.exec(m[2])?.[1] ?? "") ?? "")]));
}
const room = roomMeshes(await entries(await roomFile(DOOR, {}, exact)));
assert.equal(room.get("rail_t")!.length, drawn[2].positions.length / 3, "the rail's every corner");
const across = (ps: number[][]) => Math.round((Math.max(...ps.map((p) => p[0])) - Math.min(...ps.map((p) => p[0]))) * 1e6) / 1e3;
assert.equal(across(room.get("rail_t")!), 460, "the rail with its tenons, across the room file");
const plainRoom = roomMeshes(await entries(await roomFile(DOOR, {}, buildModel(DOOR, { mesh: true }))));
assert.equal(plainRoom.get("rail_t")!.length, 36, "the plain board's twelve triangles");
// a model without the fields: the same room file whichever build it is given
const same = async (b: Parameters<typeof roomFile>[2]) => (await entries(await roomFile(plain, {}, b))).map((f) => f.text.replace(/(Geometry|Material)_\d+/g, "$1"));
assert.deepEqual(await same(plainShapes.built), await same(buildModel(plain, { mesh: true, spread: true })));

// The engine not to be had: the plain boards, and why.
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
const without = await cadDrawnBuild(DOOR, spread(DOOR));
assert.equal(without.said, CAD_NOT_INSTALLED);
assert.equal(triangles(partsIn(gltfOf(modelFiles(DOOR, "Door frame", without.built).glb))), 48);
cadForTests.setPackages();
cadForTests.clearCache();

await stopCadEngine();
console.log("cad-files: ok");
