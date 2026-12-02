import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, newPiece, pieceLabel, pieceWords, drawingWords, angleWords, distance, setLineLength, type Drawing } from "../../src/shared/pad-drawing.js";
import { readDrawing } from "../../src/store/pad-drawing.js";
import { changeDrawing, padList } from "../../src/shared/pad-changes.js";
import { paintDrawing } from "../../ui/src/shared/pad-paint.js";

const piece = newPiece("post", [0, 0]);
assert.equal(pieceLabel(piece), "(90) × (45)", "a starting piece size cannot look like a measurement: it is written in brackets");
const oldBot = { ...piece, by: "bot" as const, sized: true };
assert.match(pieceWords(oldBot), /suggestion/, "old bot pieces cannot claim owner measurements");
assert.doesNotMatch(JSON.stringify(padList({ session: "old-piece", revision: 1, drawing: { ...blankDrawing(), things: [oldBot] } })), /measured, typed by owner/, "a legacy flag cannot override the size source in bot words");
const oldAngle = { type: "angle" as const, id: "old-angle", by: "bot" as const, at: [0, 0] as [number, number], from_deg: 0, to_deg: 90, text: "90°" };
assert.match(angleWords(oldAngle), /bot suggestion, not measured/, "an old bot angle label cannot claim an owner measurement");
const mixed = { ...piece, sizeSources: { width: "said" as const, depth: "suggested" as const } };
assert.equal(pieceLabel(mixed), "90 × (45)");
assert.match(pieceWords(mixed), /width 90 mm \(measured, said by owner\).*depth 45 mm \(bot suggestion, not measured\)/);
const summary = drawingWords({ ...blankDrawing(), things: [mixed] });
assert.match(summary, /said sizes are measurements/);
const beforeScale = changeDrawing(blankDrawing(), [
  { op: "add", thing: { type: "line", by: "bot", id: "idea", a: [0, 0], b: [100, 0], length: { mm: 820, source: "suggested" } } },
  { op: "add", thing: { type: "rect", by: "bot", id: "idea-box", x: 0, y: 20, w: 100, h: 50, width: { mm: 1000, source: "suggested" }, height: { mm: 500, source: "suggested" } } },
]);
const real = { type: "line" as const, by: "owner" as const, id: "real", a: [0, 200] as [number, number], b: [200, 200] as [number, number] };
beforeScale.things.push(real); setLineLength(beforeScale, real, 2400);
const guess = beforeScale.things[0], guessBox = beforeScale.things[1];
assert.ok(guess.type === "line" && guessBox.type === "rect");
assert.ok(Math.abs(distance(guess.a, guess.b) * beforeScale.scale! - 820) < .001, "an earlier suggestion fits the scale once a real measurement establishes it");
assert.equal(guess.length?.source, "suggested");
assert.ok(Math.abs(guessBox.w * beforeScale.scale! - 1000) < .001 && Math.abs(guessBox.h * beforeScale.scale! - 500) < .001);

const start = changeDrawing(blankDrawing(), [{ op: "add", thing: newPiece("run", [0, 0]) }]);
const suggested = changeDrawing(start, [{ op: "length", id: start.things[0].id, side: "width", mm: 3000, source: "suggested" }]);
const run = suggested.things[0]; assert.ok(run.type === "piece");
assert.equal(run.sizeSources?.centres, "suggested", "working from a suggestion cannot promote it to a measured calculation");
const said = changeDrawing(start, [{ op: "length", id: start.things[0].id, side: "width", mm: 3000, source: "said" }]);
assert.ok(said.things[0].type === "piece" && said.things[0].sizeSources?.centres === "worked");
const fixed = { ...start.things[0], sizeSources: { width: "worked" as const, centres: "typed" as const, depth: "suggested" as const } };
assert.throws(() => changeDrawing({ ...blankDrawing(), things: [fixed] }, [{ op: "length", id: fixed.id, side: "width", mm: 3000, source: "suggested" }]), /another measured size/);
const paired = changeDrawing({ ...blankDrawing(), things: [fixed] }, [
  { op: "length", id: fixed.id, side: "width", mm: 3000, source: "said" },
  { op: "length", id: fixed.id, side: "centres", mm: 600, source: "said" },
]);
assert.ok(paired.things[0].type === "piece" && paired.things[0].width === 3000 && paired.things[0].centres === 600, "two explicitly supplied sizes are checked together");
const impossible = { ...run, sizeSources: { width: "worked", centres: "worked", depth: "suggested" } };
assert.throws(() => readDrawing({ ...blankDrawing(), things: [impossible] }), /recorded|independent|size/, "two computed sizes need an independent size");

const scaled: Drawing = { ...blankDrawing(), scale: 10, things: [
  { id: "typed", type: "line", by: "owner", a: [0, 0], b: [100, 0], length: { mm: 1000, source: "typed" } },
  { id: "said", type: "dim", by: "bot", a: [0, 10], b: [100, 10], offset: 10, measurement: { mm: 820, source: "said" } },
  { id: "worked", type: "rect", by: "owner", x: 0, y: 20, w: 100, h: 50, width: { mm: 1000, source: "worked" }, height: { mm: 500, source: "worked" } },
  { id: "suggested", type: "angle", by: "bot", at: [0, 0], from_deg: 0, to_deg: 90, source: "suggested" },
] };
assert.deepEqual(readDrawing(JSON.parse(JSON.stringify(scaled))), scaled);
const list = padList({ session: "source-test", revision: 1, drawing: scaled, newest: "suggested" });
for (const [index, word] of [[0, "measured"], [1, "said by owner"], [2, "worked out"], [3, "bot suggestion"]] as const) assert.ok(JSON.stringify(list.things[index]).includes(word));
for (const thing of scaled.things) {
  const forged = structuredClone(thing); forged.id = "extra";
  if (forged.type === "angle") forged.source = "typed";
  if (forged.type === "dim") forged.measurement.source = "typed";
  assert.throws(() => changeDrawing(scaled, [{ op: "add", thing: forged }]), /said|suggested/);
}
const labels: { text: string; colour: unknown }[] = [];
const context = new Proxy({ canvas: { width: 1200, height: 1200 }, fillStyle: "", getTransform: () => ({ a: 1, d: 1 }), measureText: (text: string) => ({ width: text.length * 7 }), fillText(text: string) { labels.push({ text, colour: this.fillStyle }); } }, {
  get(target, key) { return key in target ? target[key as keyof typeof target] : () => {}; },
}) as unknown as CanvasRenderingContext2D;
paintDrawing(context, { ...scaled, things: [...scaled.things, mixed, oldAngle] }, { s: 1, x: 300, y: 600 }, undefined, true);
assert.equal(labels.filter(label => label.text === "(90°)").length, 2, "the old bot angle also shows on paper that nobody measured it");
for (const word of ["1000", "820", "≈ 1000", "≈ 500", "(90°)", "90 × (45)"]) assert.ok(labels.some(label => label.text === word), `the paper says ${word}`);
assert.ok(!labels.some(label => /suggested/.test(label.text)), "the word is not written on the paper; the brackets say it");
assert.ok(labels.filter(label => label.text.startsWith("≈")).every(label => label.colour === "#66736c"), "worked out sizes use lighter ink too");
console.log("Sizes keep their sources through pieces, calculations, saved data and bot words.");
