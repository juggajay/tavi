import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, drawingWords, angleFromPoints } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";
const d = blankDrawing();
d.things = [
  { type: "dim", id: "dim", by: "owner", a: [0, 0], b: [100, 0], offset: 20, measurement: { mm: 2400, source: "typed" }, name: "Opening" },
  { type: "label", id: "note", by: "owner", at: [0, 10], text: "Keep this clear", leader: [10, 10] },
  { type: "label", id: "mark", by: "owner", at: [0, 20], text: "1" },
  { type: "angle", id: "angle", by: "owner", at: [0, 0], from_deg: 0, to_deg: 45 },
];
assert.deepEqual(readDrawing(d), d);
const words = drawingWords(d); assert.match(words, /Opening: 2400 mm \(measured\)/); assert.match(words, /Keep this clear/); assert.match(words, /Note: 1/); assert.match(words, /45 degrees \(worked out\)/);
assert.ok(drawingWords({ ...d, things: Array.from({ length: 100 }, (_, i) => ({ ...d.things[1], id: `n${i}` })) }).split('\n').length <= 20);
for (const b of [[0, 10], [0, -10]] as [number, number][]) { const a = angleFromPoints([10, 0], [0, 0], b); assert.equal(((a.to_deg - a.from_deg) % 360 + 360) % 360, 90); }
console.log("Dimensions, notes, marks, angles and short summaries passed.");
