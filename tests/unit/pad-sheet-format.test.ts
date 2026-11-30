import "../isolate.js";
import assert from "node:assert/strict";
import { drawingWords, refreshLengths, type Drawing } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";
const d: Drawing = { version: 1, paper: { type: "sheet", sheet: "sht_0000000000000000", file: "a".repeat(64), page: 2, box: [.1, .2, .6, .7], w: 2560, h: 1800, number: "P-04", title: "Sample room", revision: "C" }, things: [
  { id: "typed", type: "dim", by: "owner", a: [0, 0], b: [100, 0], offset: 10, measurement: { mm: 2400, source: "typed" } },
  { id: "said", type: "line", by: "bot", a: [0, 10], b: [100, 10], length: { mm: 3600, source: "said" } },
  { id: "idea", type: "line", by: "bot", a: [0, 20], b: [100, 20], length: { mm: 820, source: "suggested" } },
] };
assert.deepEqual(readDrawing(d), d);
const words = drawingWords(d);
for (const phrase of ["P-04", "Sample room", "revision C", "page 3", "not to scale", "2400 mm (measured)", "3600 mm (measured, said by owner)", "820 mm (bot suggestion, not measured)"]) assert.ok(words.includes(phrase), phrase);
const photo = { ...d, paper: { type: "photo" as const, file: "doc_0000000000000000", w: 100, h: 100 } };
for (const background of [d, photo]) {
  assert.throws(() => readDrawing({ ...background, scale: 1 }));
  assert.throws(() => readDrawing({ ...background, things: [{ ...d.things[1], length: { mm: 100, source: "worked" } }] }));
  const clean = structuredClone(background); refreshLengths(clean); assert.deepEqual(clean.things, background.things);
}
for (const paper of [{ ...d.paper, page: -1 }, { ...d.paper, file: "../file" }, { ...d.paper, box: [0, 0, 0, 1] }, { ...d.paper, box: [0, 0, 2, 1] }]) assert.throws(() => readDrawing({ ...d, paper }));
const angle = { id: "angle", type: "angle" as const, by: "owner" as const, at: [0, 0] as [number, number], from_deg: 0, to_deg: 90 };
assert.throws(() => readDrawing({ ...d, things: [angle] }), /angle.*sheet|sheet.*angle/, "placing arms on a sheet cannot supply a measured angle");
assert.doesNotThrow(() => readDrawing({ ...d, things: [{ ...angle, source: "typed", text: "90°" }] }));
assert.doesNotThrow(() => readDrawing({ ...d, things: [{ ...angle, by: "bot", source: "suggested" }] }));
assert.doesNotThrow(() => readDrawing({ ...photo, things: [angle] }), "older photo drawings still open");
console.log("Sheet paper keeps its page and part, with no scale or invented measurements.");
