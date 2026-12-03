import "../isolate.js";
import assert from "node:assert/strict";
import { measureShort, blankDrawing, drawingWords, measureWords, parseLength, refreshLengths, setLineLength, setRectLength, snapPoint, type DrawingThing } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";
for (const text of ["2400", "2.4m", "2,400", "2400 mm"]) assert.equal(parseLength(text), 2400);
assert.equal(measureWords({ mm: 2400.25, source: "typed" }), "2400.25 mm (measured)");
for (const text of ["nothing", "2,40", "-3", "0", "1e4", "2m extra", "200001"]) assert.equal(parseLength(text), null);
for (const deg of [0, 90, 45, 15, 22.5, 25, 30, 35]) {
  const r = (deg + .2) * Math.PI / 180;
  const s = snapPoint([0, 0], [100 * Math.cos(r), 100 * Math.sin(r)], [], 2);
  assert.ok(Math.abs(Math.atan2(s.point[1], s.point[0]) * 180 / Math.PI - deg) < .001, String(deg));
}
const other: DrawingThing = { type: "line", id: "other", by: "owner", a: [200, 300], b: [300, 320] };
assert.equal(snapPoint([0, 0], [201, 300], [other], 3).label, "End");
assert.equal(snapPoint([0, 0], [250, 311], [other], 3).label, "Middle");
for (const [end, word] of [[[100, 20], "In line"], [[-20, 100], "Square"]] as const) assert.equal(snapPoint([0, 0], [...end], [other], .01).label, word);
assert.equal(snapPoint([0, 0], [100, 1], [], 3, true).label, "");
// A direction pulls only from a few pixels away, however long the line. A 300-long line two degrees off level is a
// finger's width from level: it used to jump there, and the owner could not put the end where he wanted it.
{
  const reach = 12, off = (deg: number, len: number): [number, number] => [len * Math.cos(deg * Math.PI / 180), len * Math.sin(deg * Math.PI / 180)];
  assert.equal(snapPoint([0, 0], off(2, 300), [], reach).label, "", "two degrees off on a long line is left where it is");
  assert.deepEqual(snapPoint([0, 0], off(2, 300), [], reach).point, off(2, 300));
  assert.equal(snapPoint([0, 0], off(1, 300), [], reach).label, "Level", "a few pixels off level still settles on level");
  assert.equal(snapPoint([0, 0], off(2, 100), [], reach).label, "Level", "on a short line the same pull covers more degrees");
  // Between the common angles the end now moves freely: 27 degrees used to be taken by 25 or 30.
  for (const deg of [5, 10, 19, 27, 32.5, 40, 60, 80]) assert.equal(snapPoint([0, 0], off(deg, 300), [], reach).label, "", String(deg));
  // Every step along the way lands within the pull of where the finger is: no jump bigger than a few pixels.
  for (let deg = 0; deg <= 90; deg += 0.25) { const raw = off(deg, 300), s = snapPoint([0, 0], raw, [], reach).point; assert.ok(Math.hypot(s[0] - raw[0], s[1] - raw[1]) <= reach * 0.6 + 1e-9, String(deg)); }
  // A rectangle's corner, a shape's point and a measurement's end are places to land on, the nearest first.
  const box: DrawingThing = { type: "rect", id: "box", by: "owner", x: 400, y: 100, w: 200, h: 80 };
  assert.deepEqual(snapPoint([0, 0], [603, 178], [box], reach), { point: [600, 180], label: "Corner" });
  assert.equal(snapPoint([0, 0], [612, 178], [box], reach).label, "", "but only from close by");
  const turned: DrawingThing = { ...box, id: "turned", rotation: 90 };
  assert.deepEqual(snapPoint([0, 0], [401, 299], [turned], reach).point.map(Math.round), [400, 300]);
  const tape: DrawingThing = { type: "dim", id: "tape", by: "owner", a: [50, 500], b: [250, 500], offset: 30, measurement: { mm: 1, source: "typed" } };
  assert.deepEqual(snapPoint([0, 0], [252, 497], [tape], reach), { point: [250, 500], label: "End" });
  const ends: DrawingThing = { type: "line", id: "ends", by: "owner", a: [0, 700], b: [8, 700] };
  assert.deepEqual(snapPoint([0, 0], [7, 701], [ends], reach).point, [8, 700], "the nearest place wins, not the first in the list");
}
const d = blankDrawing();
const first: Extract<DrawingThing, { type: "line" }> = { type: "line", id: "one", by: "owner", a: [0, 0], b: [100, 0] };
const second: Extract<DrawingThing, { type: "line" }> = { ...first, id: "two", a: [0, 100], b: [50, 100] };
d.things.push(first, second); setLineLength(d, first, 2400);
assert.equal(d.scale, 24); assert.deepEqual(second.length, { mm: 1200, source: "worked" });
setLineLength(d, first, 1200); assert.deepEqual(first.b, [50, 0]); assert.equal(first.length?.source, "typed");
const rect: Extract<DrawingThing, { type: "rect" }> = { type: "rect", id: "rect", by: "owner", x: 0, y: 0, w: 100, h: 50 };
d.things.push(rect); setRectLength(d, rect, "width", 2400); assert.equal(rect.height?.mm, 1200); assert.equal(rect.height?.source, "worked");
assert.match(drawingWords(d), /to scale/); assert.match(drawingWords(d), /1200 mm \(worked out\)/);
const photo = { ...blankDrawing(), paper: { type: "photo" as const, file: "doc_1111111111111111", w: 800, h: 600 }, things: [structuredClone(first), { ...structuredClone(second), length: undefined }] };
setLineLength(photo, photo.things[0], 700); refreshLengths(photo); assert.equal(photo.scale, undefined); assert.equal(photo.things[1].length, undefined); assert.deepEqual(photo.things[0].b, first.b);
assert.match(drawingWords(photo), /only typed sizes/); assert.doesNotMatch(drawingWords(photo), /worked out/);
assert.throws(() => readDrawing({ ...photo, scale: 1 }));
assert.throws(() => readDrawing({ ...photo, things: [second] }));
assert.throws(() => readDrawing({ ...d, things: [{ ...second, length: { source: "worked", mm: 5000 } }] }));
// On the paper a typed size is the bare number; a worked out one always carries its sign.
assert.equal(measureShort({ mm: 2400.25, source: "typed" }), "2400.25"); assert.equal(measureShort({ mm: 1199.6, source: "worked" }), "≈ 1200");
console.log("Lengths, scale, measurement sources and all snaps passed.");
