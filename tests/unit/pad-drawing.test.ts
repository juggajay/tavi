import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, drawingWords } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";

const d = blankDrawing();
d.things.push({ id: "one", by: "owner", type: "line", a: [0, 0], b: [120, 0] });
assert.deepEqual(readDrawing(d), d);
assert.match(drawingWords(d), /drawn by hand \(not to scale\)/);
for (const bad of [{ ...d, version: 2 }, { ...d, scale: Infinity }, { ...d, things: [{ ...d.things[0], type: "code" }] }, { ...d, things: Array(301).fill(d.things[0]) }, { ...d, things: [{ ...d.things[0], b: [NaN, 0] }] }, { ...d, extra: "x".repeat(1024 * 1024) }]) assert.throws(() => readDrawing(bad));
console.log("Drawing format checks passed.");
