import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, type DrawingThing } from "../../src/shared/pad-drawing.js";
import { tidyDrawing } from "../../src/shared/pad-tidy.js";
import { readDrawing } from "../../src/store/pad-drawing.js";

const stroke = (id: string, points: [number, number][]): DrawingThing => ({ id, by: "owner", type: "stroke", points });
const d = blankDrawing();
d.things = [
  stroke("line", [[0, 0], [20, 1], [50, -1], [80, 1], [100, 0]]),
  stroke("box", [[0, 30], [50, 31], [100, 30], [99, 80], [100, 130], [50, 131], [0, 130], [1, 80], [0, 31]]),
  stroke("words", [[0, 200], [5, 230], [10, 200], [0, 220], [15, 220], [15, 200], [20, 230], [25, 200]]),
  { id: "join", by: "owner", type: "line", a: [102, 1], b: [200, 1] },
  { id: "size-one", by: "owner", type: "line", a: [0, 300], b: [100, 302], length: { mm: 2400, source: "typed" } },
  { id: "size-two", by: "owner", type: "line", a: [100, 302], b: [101, 450], length: { mm: 3600, source: "said" } },
];
const before = structuredClone(d), tidy = readDrawing(tidyDrawing(d));
assert.deepEqual(d, before);
assert.equal(tidy.things[0].type, "line");
assert.equal(tidy.things[1].type, "rect");
assert.deepEqual(tidy.things[2], d.things[2], "handwriting is left alone");
const first = tidy.things[0], joined = tidy.things[3];
assert.ok(first.type === "line" && joined.type === "line" && first.b.every((v, i) => v === joined.a[i]), "nearby ends join");
assert.deepEqual(tidy.things.slice(4), d.things.slice(4), "two measured lengths and their conflicting corner are kept");
const large = tidyDrawing({ ...blankDrawing(), things: [
  { id: "long-one", type: "line", by: "owner", a: [0, 0], b: [1000, 0] },
  { id: "long-two", type: "line", by: "owner", a: [1020, 0], b: [2000, 0] },
] });
assert.ok(large.things[0].type === "line" && large.things[1].type === "line" && large.things[0].b[0] === large.things[1].a[0], "joining uses a fraction of the line, so zoom and image size do not change its meaning");
const rotated = structuredClone(before.things[1]); assert.ok(rotated.type === "stroke");
rotated.points = rotated.points.map(([x, y]) => [x * Math.cos(.4) - y * Math.sin(.4), x * Math.sin(.4) + y * Math.cos(.4)]);
assert.equal(tidyDrawing({ ...blankDrawing(), things: [rotated] }).things[0].type, "rect", "a rough box can be turned on the page");
const square = tidyDrawing({ ...blankDrawing(), things: [
  { id: "base", type: "line", by: "owner", a: [0, 0], b: [100, 30] },
  { id: "upright", type: "line", by: "owner", a: [300, 0], b: [272, 100] },
] });
assert.ok(square.things[0].type === "line" && square.things[1].type === "line");
const [one, two] = square.things;
assert.ok(Math.abs((one.b[0] - one.a[0]) * (two.b[0] - two.a[0]) + (one.b[1] - one.a[1]) * (two.b[1] - two.a[1])) < .001, "nearly square lines become square even away from the page axes");
console.log("Tidy recognises simple ink and protects handwriting and measured sizes.");
