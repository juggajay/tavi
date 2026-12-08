/// <reference path="../../ui/src/shared/model3d-viewer/three.d.ts" />
// See it in the room for an arrangement: one file, at true size, with the base's slab left out (the real floor is there)
// and its outline drawn as a thin light strip on the floor to line up with the real edges; the floor is the base's top.
// Without a base it is as before. The room tool's words for an arrangement.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import type { WebSocket } from "ws";
import { roomFile, type RoomOpts } from "../../ui/src/shared/model3d-viewer/room.js";
import { isRoomFile, noteRoomDevice, roomView } from "../../src/workshop/room.js";
import { arrangeModels } from "../../src/workshop/arrange.js";
import { newTurn } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { clients } from "../../src/gateway/clients.js";
import type { Item, ModelPart, ModelPayload } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
function panel(length: number): ModelPayload {
  const parts: ModelPart[] = [{ id: "bottom", name: "Bottom rail", material: "pine", stock: { type: "box", size: [length, 90, 45] } }, { id: "top", name: "Top rail", material: "pine", stock: { type: "box", size: [length, 90, 45] }, at: [0, 0, 2355] }];
  const xs = Array.from({ length: 8 }, (_, i) => (i * (length - 45)) / 7);
  xs.forEach((x, i) => parts.push({ id: `u${i}`, name: `Upright ${i + 1}`, material: "pine", stock: { type: "box", size: [45, 90, 2310] }, at: [x, 0, 45] }));
  return { parts };
}
/** Each mesh in the file: its name, its points in metres (x across, y up, z towards you) and its colour. */
async function read(payload: ModelPayload, opts: RoomOpts = {}) {
  const bytes = Buffer.from(await (await roomFile(payload, opts)).arrayBuffer());
  assert.equal(isRoomFile(bytes), true);
  const files = new Map<string, string>();
  for (let offset = 0; bytes.readUInt32LE(offset) === 0x04034b50; ) {
    const size = bytes.readUInt32LE(offset + 18), name = bytes.readUInt16LE(offset + 26), extra = bytes.readUInt16LE(offset + 28), start = offset + 30 + name + extra;
    files.set(bytes.subarray(offset + 30, offset + 30 + name).toString("utf8"), bytes.subarray(start, start + size).toString("utf8"));
    offset = start + size;
  }
  const scene = [...files].filter(([name]) => !name.startsWith("geometries/")).map(([, text]) => text).join("\n");
  const pointsIn = (text: string) => [...text.matchAll(/point3f\[\] points\s*=\s*\[([^\]]*)\]/g)].flatMap((m) => [...m[1].matchAll(/\(([-\d.e+]+),\s*([-\d.e+]+),\s*([-\d.e+]+)\)/gi)].map((p) => p.slice(1).map(Number)));
  // only the Xforms that point at a geometry file: the scene's own wrappers are not meshes (and would swallow the first one)
  const meshes = [...scene.matchAll(/def Xform "([^"]+)"\s*\((\s*prepend references = @[\s\S]*?)\)\s*\{([\s\S]*?)\}/g)].map((m) => {
    const geometry = /@\.\/(geometries\/[^@]+)@/.exec(m[2])?.[1] ?? "", material = /Materials\/(Material_\d+)/.exec(m[3])?.[1] ?? "";
    const colour = new RegExp(`def Material "${material}"[\\s\\S]*?diffuseColor = \\(([^)]*)\\)`).exec(scene)?.[1].split(",").map(Number) ?? [];
    return { name: m[1], points: pointsIn(files.get(geometry) ?? ""), colour };
  });
  const points = meshes.flatMap((m) => m.points);
  const extent = (k: number, ps = points) => [Math.min(...ps.map((p) => p[k])), Math.max(...ps.map((p) => p[k]))];
  return { scene, meshes, points, extent };
}
const near = (a: number[], b: number[]) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} is not ${b}`));

const turn = newTurn();
const save = (title: string, payload: ModelPayload) => createItem(turn, { kind: "model", title, payload }) as Model;
const A = save("Panel A", panel(6000)), B = save("Panel B", panel(3910));
const pieces = [{ item: A.id, name: "Front", at: [0, 0] }, { item: B.id, name: "Left", at: [0, 90], turn: 90 }];
const onBase = getItem(arrangeModels(turn, { title: "Two panels", base: { length: 6000, width: 4000, thickness: 100 }, pieces }).item) as Model;
const room = await read(onBase.payload);
assert.equal(room.meshes.length, 2 * 10 + 4 + 8, "every part of both pieces, four outline strips and eight sight strips; no slab");
// true size, held by the base's first corner: the file's own zero point is that corner, the base runs 6 m one way and
// 4 m the other from it, 2.4 m tall, standing on the base's top: the 100 mm slab is not in the file
const guide = (m: { name: string }) => /^(Outline|Sight|Handle)/.test(m.name);
const solid = room.meshes.filter((m) => !guide(m)).flatMap((m) => m.points);
near(room.extent(0, solid), [0, 6]);
near(room.extent(2, solid), [-3.91 - 0.09, 0]);
near(room.extent(1, solid), [0, 2.4]);
// the outline: four strips, 30 mm wide and 2 mm high, just inside each edge, on the floor, in a light colour
const strips = room.meshes.filter((m) => /^Outline/.test(m.name));
assert.equal(strips.length, 4);
const strip = strips.flatMap((m) => m.points);
near(room.extent(1, strip), [0, 0.002]);
near(room.extent(0, strip), [0, 6]);
near(room.extent(2, strip), [-4, 0]);
assert.ok(strip.every((p) => p[0] <= 0.03 + 1e-6 || p[0] >= 5.97 - 1e-6 || p[2] >= -0.03 - 1e-6 || p[2] <= -3.97 + 1e-6), "only a 30 mm border, nothing across the middle");
for (const m of strips) assert.ok(m.colour.length === 3 && m.colour[0] > 0.8 && m.colour[1] > 0.7, `light: ${m.colour}`);
// each edge carries on a metre past its corners, flat on the floor, so an edge can be sighted along the real one;
// the two at the first corner are orange and cross at the file's zero point: that corner is the handle
const sights = room.meshes.filter((m) => /^Sight/.test(m.name)), handles = room.meshes.filter((m) => /^Handle/.test(m.name));
assert.equal(sights.length, 6); assert.equal(handles.length, 2);
const guides = [...sights, ...handles].flatMap((m) => m.points);
near(room.extent(1, guides), [0, 0.002]);
near(room.extent(0, guides), [-1, 7]);
near(room.extent(2, guides), [-5, 1]);
assert.ok(guides.every((p) => p[0] <= 1e-6 || p[0] >= 6 - 1e-6 || p[2] >= -1e-6 || p[2] <= -4 + 1e-6), "the sight strips lie outside the base");
const handle = handles.flatMap((m) => m.points);
near(room.extent(0, handle), [-1, 0.02]);
near(room.extent(2, handle), [-0.02, 1]);
for (const m of handles) assert.ok(m.colour[0] > 0.8 && m.colour[1] < 0.6 && m.colour[2] < 0.3, `orange: ${m.colour}`);
// table size (the 1:20 choice): the whole thing at 1:20 with its slab, held by its middle; none of the setting-out
// strips, only a thin strip round it on the floor (1.8 mm wide and 1 mm high as placed: 0.6% of its 300 mm)
const small = await read(onBase.payload, { scale: 20 });
assert.equal(small.meshes.length, 2 * 10 + 1 + 4, "every part, the slab and the four strips round it");
assert.ok(!small.meshes.some(guide));
const body = small.meshes.filter((m) => !/^Footprint/.test(m.name)).flatMap((m) => m.points), round = small.meshes.filter((m) => /^Footprint/.test(m.name)).flatMap((m) => m.points);
near(small.extent(0, body), [-0.15, 0.15]);
near(small.extent(2, body), [-0.1, 0.1]);
near(small.extent(1, body), [0, 0.125]);
near(small.extent(0, round), [-0.1518, 0.1518]);
near(small.extent(2, round), [-0.1018, 0.1018]);
near(small.extent(1, round), [0, 0.001]);
// without a base it is as before: the lowest point on the floor, nothing extra
const loose = getItem(arrangeModels(turn, { title: "Loose", pieces }).item) as Model;
const plain = await read(loose.payload);
assert.equal(plain.meshes.length, 20);
assert.ok(!plain.meshes.some((m) => /^Outline/.test(m.name)));
near(plain.extent(1), [0, 2.4]);
near(plain.extent(0), [-3, 3]);
near(plain.extent(2), [-2, 2]);

// The room tool on an arrangement: one object, slid and turned until the outline lines up.
const ws = {} as WebSocket;
clients.set(ws, { id: "arrange-phone", kind: "phone", v: 2, connectedAt: 0, screen: null });
try {
  noteRoomDevice("arrange-phone", true);
  const phone = newTurn({ origin: { client: "phone", id: "arrange-phone" } });
  const said = await roomView(phone, onBase.id);
  assert.match(said.message, /one object/);
  assert.match(said.message, /outline/);
  assert.match(said.message, /pinching does not resize/i);
  assert.equal((getItem(said.item!) as Model).payload.arrangement?.pieces.length, 2, "the room copy is the arrangement");
  assert.doesNotMatch((await roomView(phone, loose.id)).message, /outline/);
} finally { clients.clear(); }
console.log("Arrangement room file: true size, no slab, the base outline on the floor, as before without a base, and the room words pass.");
