import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, drawingWords, newPiece, piecePaths, pieceWords, pieceLabel } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";
for (const kind of ["door", "window", "opening", "post", "run"] as const) {
  const piece = newPiece(kind, [0, 0]); const d = blankDrawing(); d.things.push(piece); assert.deepEqual(readDrawing(d), d);
  const p = piecePaths(piece, 1); assert.ok(p.length >= 2); assert.ok(p.flat().every(point => point.every(Number.isFinite)));
  assert.equal(Math.round(Math.max(...p.flat().map(p => p[0]))), piece.width + (kind === "run" ? piece.depth : 0));
  piece.rotation = 90; const turned = piecePaths(piece, 1); assert.ok(Math.abs(turned[0][0][0] + p[0][0][1]) < .001);
  assert.match(drawingWords(d), /starting size, not measured/);
}
const door = newPiece("door", [0, 0]); door.hand = "right"; assert.equal(piecePaths(door, 1)[1][0][0], 820);
const run = newPiece("run", [0, 0]); assert.equal(piecePaths(run, 1).length, 12); assert.match(pieceWords(run), /6 at 450 mm \(bot suggestion, not measured\) centres/);
assert.throws(() => readDrawing({ ...blankDrawing(), things: [{ ...run, count: 1000 }] }));
assert.throws(() => readDrawing({ ...blankDrawing(), things: [{ ...run, width: 1 }] }));
// A size nobody gave is written in brackets, never as a bare number and never with a word beside it.
assert.equal(pieceLabel(run), "6 at (450) centres"); assert.equal(pieceLabel(door), "Door (820)"); assert.equal(pieceLabel(newPiece("post", [0, 0])), "(90) × (45)");
console.log("Each piece's sizes, paths, rotation and run count passed.");
