// What a bot can do to the sketch pad, and what it is given back: every kind of change and its refusals, things placed
// to meet still meeting on the painted paper, the ink it asks for, straight lines staying straight, dimensions drawn
// with a gap, sizes without the word "suggested", drawings saved before all this still reading and looking as they
// did, and the picture of the pad that comes back with a read or a change (or a plain sentence when it cannot).
import "../isolate.js"; // first
import assert from "node:assert/strict";
import type { WebSocket } from "ws";
import { blankDrawing, measureShort, measureWords, quietSizes, setLineLength, drawingWords, type Drawing, type DrawingThing, type Measure } from "../../src/shared/pad-drawing.js";
import { changeDrawing, changeDrawingNoted, canFollowGesture, padList, type PadChange } from "../../src/shared/pad-changes.js";
import { readDrawing, readPadReport } from "../../src/store/pad-drawing.js";
import { paintDrawing, INK_COLOURS, DIM_GAP, DIM_PAST } from "../../ui/src/shared/pad-paint.js";
import { clients } from "../../src/gateway/clients.js";
import { bus } from "../../src/events.js";
import { changePad, changePadSeen, readPadSeen } from "../../src/brain/showTools.js";
import { deliverPadPicture, keepShown, shownWaiting, forgetShown, SHOWN_KEPT_MS } from "../../src/gateway/padLink.js";
import { pictureVoiceLine, PAD_SHOWN_VOICE_LINE } from "../../src/gateway/live.js";
import { describeScreen } from "../../src/gateway/surface.js";
import { sentPictures, picturesGiven } from "../../src/hq/turns/pictures.js";
import { newTurn } from "../../src/brain/turn.js";

type Rect = Extract<DrawingThing, { type: "rect" }>;
const said = (mm: number) => ({ mm, source: "said" as const }), suggested = (mm: number) => ({ mm, source: "suggested" as const });
const add = (thing: DrawingThing): PadChange => ({ op: "add", thing });
const rect = (d: Drawing, id: string) => d.things.find(t => t.id === id) as Rect;

/* ---------- a paper that records what is painted on it ---------- */
type Stroke = { points: [number, number][]; curves: number; colour: string; width: number; dash: number[] };
function paint(d: Drawing, view = { s: 1, x: 100, y: 900 }, lengths = false) {
  const strokes: Stroke[] = [], words: { text: string; colour: string; font: string }[] = [];
  let path: [number, number][] = [], curves = 0, dash: number[] = [];
  const target = {
    canvas: { width: 4000, height: 4000 }, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "",
    getTransform: () => ({ a: 1, d: 1 }), measureText: (text: string) => ({ width: text.length * 7 }),
    beginPath() { path = []; curves = 0; }, moveTo(x: number, y: number) { path.push([x, y]); }, lineTo(x: number, y: number) { path.push([x, y]); },
    quadraticCurveTo(_a: number, _b: number, x: number, y: number) { path.push([x, y]); curves++; }, closePath() { if (path.length) path.push(path[0]); },
    setLineDash(next: number[]) { dash = next; },
    stroke() { strokes.push({ points: path, curves, colour: String(this.strokeStyle), width: Number(this.lineWidth), dash }); },
    fillText(text: string) { words.push({ text, colour: String(this.fillStyle), font: String(this.font) }); },
  };
  const context = new Proxy(target, { get(t, key) { return key in t ? t[key as keyof typeof t] : () => {}; }, set(t, key, value) { (t as Record<string | symbol, unknown>)[key] = value; return true; } }) as unknown as CanvasRenderingContext2D;
  paintDrawing(context, d, view, undefined, lengths);
  return { strokes, words };
}
const box = (s: Stroke) => { const xs = s.points.map(p => p[0]), ys = s.points.map(p => p[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };
const close = (a: number, b: number, why: string) => assert.ok(Math.abs(a - b) < .01, `${why}: ${a} against ${b}`);

/* ---------- things placed to meet still meet (the opening and its two leaves) ---------- */
const opening = (extra: Partial<Rect> = {}): PadChange => add({ type: "rect", id: "opening", by: "bot", x: 0, y: 0, w: 1200, h: 2050, height: suggested(2050), ...extra });
const leaf = (id: string, x: number, width: Measure = said(600)): PadChange => add({ type: "rect", id, by: "bot", x, y: 0, w: 600, h: 2050, width, height: suggested(2050) });
const doorway = [opening(), leaf("left", 0), leaf("right", 600)];
/** On the painted paper the leaves fill the opening edge to edge, and meet in the middle. */
function meets(d: Drawing, why: string) {
  const painted = paint(d).strokes.filter(s => s.points.length === 5), [o, l, r] = ["opening", "left", "right"].map(id => box(painted[d.things.findIndex(t => t.id === id) - d.things.filter((t, i) => i < d.things.findIndex(x => x.id === id) && t.type !== "rect").length]));
  close(l[0], o[0], `${why}: the left leaf starts at the opening's left edge`); close(r[2], o[2], `${why}: the right leaf ends at the opening's right edge`);
  close(l[2], r[0], `${why}: the leaves meet`); close(l[2], (o[0] + o[2]) / 2, `${why}: they meet in the middle of the opening`);
  for (const b of [l, r]) { close(b[1], o[1], `${why}: tops line up`); close(b[3], o[3], `${why}: bottoms line up`); }
}
{
  // A fresh pad: drawn a unit to the millimetre, the first said size sets that scale and nothing moves.
  const fresh = changeDrawing(blankDrawing(), doorway);
  assert.equal(fresh.scale, 1); meets(fresh, "fresh pad");
  // The fault as it was found: the paper already had a scale from an earlier length. Each rectangle used to shrink
  // towards its own corner, which left the second leaf standing outside the opening.
  const scaled = blankDrawing(); const wall: DrawingThing = { type: "line", id: "wall", by: "owner", a: [-300, -200], b: [0, -200] };
  scaled.things.push(wall); setLineLength(scaled, wall as Extract<DrawingThing, { type: "line" }>, 900);
  assert.equal(scaled.scale, 3);
  const { drawing: onScaled, notes } = changeDrawingNoted(scaled, [opening({ width: suggested(1200) }), leaf("left", 0), leaf("right", 600)]);
  meets(onScaled, "paper that already had a scale");
  close(rect(onScaled, "right").x, 200, "the second leaf moved with the first, to the paper's scale"); close(rect(onScaled, "opening").w, 400, "the opening is 1200 mm at three to the unit");
  assert.match(notes.join(" "), /paper's scale is 3 mm to one unit.*sized at 1 mm to one unit.*0\.3333 times/, "the bot is told its drawing was moved to the paper's scale");
  // Leaves sent in a later change than the opening still land on it: every change is moved about the same point.
  let apart = changeDrawing(scaled, [opening({ width: suggested(1200) })]);
  apart = changeDrawing(apart, [leaf("left", 0)]); apart = changeDrawing(apart, [leaf("right", 600)]);
  meets(apart, "three separate changes");
  // Dimensions and notes drawn with them travel with them.
  const dimmed = changeDrawing(scaled, [...doorway, add({ type: "dim", id: "span", by: "bot", a: [0, 0], b: [1200, 0], offset: -150, measurement: suggested(1200) }), add({ type: "label", id: "word", by: "bot", at: [600, 2200], text: "Opening" })]);
  const span = dimmed.things.find(t => t.id === "span")!; assert.ok(span.type === "dim");
  close(span.b[0], rect(dimmed, "opening").x + rect(dimmed, "opening").w, "the dimension still ends on the opening's corner"); close(span.offset, -50, "and stands off in proportion");
  // Suggested sizes first, then his own first measurement on a finger line drawn a little off: the bot's drawing
  // used to be pulled apart by two per cent, each rectangle about its own corner.
  const first = changeDrawing(blankDrawing(), [opening({ width: suggested(1200) }), leaf("left", 0, suggested(600)), leaf("right", 600, suggested(600))]);
  assert.equal(first.scale, undefined, "suggestions set no scale");
  const his: DrawingThing = { type: "line", id: "his", by: "owner", a: [0, -150], b: [587, -150] }; first.things.push(his); setLineLength(first, his as Extract<DrawingThing, { type: "line" }>, 600);
  meets(first, "his first measurement after the bot's suggestions");
  close(rect(first, "left").w * first.scale!, 600, "and each leaf is still 600 at the new scale");
  // A scale left behind by something since removed is not kept on an empty page.
  let stale = changeDrawing(blankDrawing(), [add({ type: "line", id: "try", by: "bot", a: [0, 0], b: [300, 0], length: said(1200) })]);
  assert.equal(stale.scale, 4); stale = changeDrawing(stale, [{ op: "remove", id: "try" }]);
  assert.equal(stale.scale, undefined, "an empty page has no scale"); meets(changeDrawing(stale, doorway), "after an earlier try was removed");
  // One thing whose stated size disagrees with the rest is still redrawn to its size, from its own corner.
  const odd = changeDrawing(blankDrawing(), [...doorway, add({ type: "rect", id: "odd", by: "bot", x: 2000, y: 0, w: 300, h: 100, width: suggested(100) })]);
  close(rect(odd, "odd").w, 100, "a size wins over how long the thing was drawn"); close(rect(odd, "odd").x, 2000, "from its own corner"); meets(odd, "with one odd thing beside it");
  // A dimension across his own rough ink is not to scale and stays where it was put.
  const rough = structuredClone(scaled); rough.things.push({ type: "stroke", id: "rough", by: "owner", points: [[10, 10], [60, 14], [120, 9]] });
  const noted = changeDrawing(rough, [add({ type: "dim", id: "about", by: "bot", a: [10, 10], b: [120, 9], offset: 20, measurement: said(2400) })]).things.find(t => t.id === "about")!;
  assert.ok(noted.type === "dim"); assert.deepEqual(noted.a, [10, 10]); assert.deepEqual(noted.b, [120, 9]);
}

/* ---------- every new change, each all or nothing ---------- */
const base = changeDrawing({ ...blankDrawing(), things: [{ type: "stroke", id: "his-ink", by: "owner", points: [[0, 0], [5, 9], [20, 4]] }, { type: "label", id: "his-note", by: "owner", at: [0, 50], text: "Mine" }] }, [
  add({ type: "line", id: "line", by: "bot", a: [0, 0], b: [100, 0] }),
  add({ type: "rect", id: "box", by: "bot", x: 0, y: 100, w: 100, h: 50 }),
  add({ type: "poly", id: "outline", by: "bot", points: [[0, 0], [50, 0], [50, 50]], ink: "red", style: "dashed", weight: 3 }),
  add({ type: "dim", id: "dim", by: "bot", a: [0, 0], b: [100, 0], offset: 20, measurement: suggested(1000) }),
  add({ type: "label", id: "note", by: "bot", at: [10, 10], text: "Check", leader: [0, 0] }),
  add({ type: "angle", id: "angle", by: "bot", at: [0, 0], from_deg: 0, to_deg: 45 }),
]);
{
  const before = structuredClone(base);
  const poly = base.things.find(t => t.id === "outline")!; assert.ok(poly.type === "poly" && poly.ink === "red" && poly.style === "dashed" && poly.weight === 3 && poly.by === "bot");
  // set: how a thing is drawn, on every kind of thing.
  const restyled = changeDrawing(base, base.things.map(t => ({ op: "set" as const, id: t.id, ink: "green" as const, style: "dashed" as const, weight: 1 as const, name: `the ${t.type}` })));
  assert.ok(restyled.things.every(t => t.ink === "green" && t.style === "dashed" && t.weight === 1 && t.name === `the ${t.type}` && t.changedBy === "bot"));
  assert.equal(restyled.things[0].by, "owner", "restyling his ink does not make it the bot's");
  // set: shape and words, in place.
  const shaped = changeDrawing(base, [
    { op: "set", id: "line", a: [10, 10], b: [10, 200] },
    { op: "set", id: "box", x: 5, y: 6, w: 70, h: 80, rotation: 15, fill: "hatch" },
    { op: "set", id: "outline", points: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true, fill: "tint" },
    { op: "set", id: "dim", a: [0, 100], b: [100, 100], offset: 35, side: "right" },
    { op: "set", id: "note", text: "Check this", at: [30, 30], leader: null },
    { op: "set", id: "angle", at: [5, 5], from_deg: 10, to_deg: 80 },
    { op: "set", id: "his-ink", points: [[0, 0], [9, 9]] },
  ]);
  const by = (id: string) => shaped.things.find(t => t.id === id)!;
  const [line, boxed, outline, dim, note, angle] = ["line", "box", "outline", "dim", "note", "angle"].map(by);
  assert.ok(line.type === "line" && line.b[1] === 200 && boxed.type === "rect" && boxed.w === 70 && boxed.rotation === 15 && boxed.fill === "hatch");
  assert.ok(outline.type === "poly" && outline.closed && outline.points.length === 4 && outline.fill === "tint");
  assert.ok(dim.type === "dim" && dim.offset === -35 && dim.a[1] === 100, "side right puts the dimension line to the right of a to b");
  assert.ok(note.type === "label" && note.text === "Check this" && note.leader === undefined && angle.type === "angle" && angle.to_deg === 80);
  assert.deepEqual(base, before, "none of it touched the drawing it started from");
  // set refusals: nothing to change, a field the thing does not have, a thing that is gone.
  assert.throws(() => changeDrawing(base, [{ op: "set", id: "line" }]), /Say what to change/);
  assert.throws(() => changeDrawing(base, [{ op: "set", id: "line", text: "No" }]), /A line has no text/);
  assert.throws(() => changeDrawing(base, [{ op: "set", id: "note", w: 10 }]), /A label has no w/);
  assert.throws(() => changeDrawing(base, [{ op: "set", id: "gone", ink: "red" }]), /no longer on the pad/);
  assert.throws(() => changeDrawing(base, [{ op: "set", id: "line", ink: "purple" } as unknown as PadChange]), /check the changes/);
  // On scaled paper a stated size wins when a thing is redrawn: resize with length, not by redrawing.
  const sized = changeDrawing(blankDrawing(), [add({ type: "line", id: "wall", by: "bot", a: [0, 0], b: [240, 0], length: said(2400) })]);
  const redrawn = changeDrawing(sized, [{ op: "set", id: "wall", a: [0, 0], b: [0, 50] }]).things[0];
  assert.ok(redrawn.type === "line" && Math.abs(redrawn.b[1] - 240) < .001 && redrawn.b[0] === 0, "turned to the new direction, still 2400 long");
  // remove: several, and everything a bot drew.
  assert.deepEqual(changeDrawing(base, [{ op: "remove", ids: ["line", "box"] }]).things.map(t => t.id), ["his-ink", "his-note", "outline", "dim", "note", "angle"]);
  assert.deepEqual(changeDrawing(base, [{ op: "remove", all: "bot" }]).things.map(t => t.id), ["his-ink", "his-note"], "everything a bot drew, and nothing of his");
  assert.throws(() => changeDrawing(base, [{ op: "remove", ids: ["line", "missing"] }]), /no longer on the pad/);
  assert.throws(() => changeDrawing(base, [{ op: "remove" }]), /one id, a list of ids/);
  assert.throws(() => changeDrawing(base, [{ op: "remove", id: "line", all: "bot" }]), /one id, a list of ids/);
  // replace: the whole drawing in one step. His own ink stays unless he asked for it to go.
  const fresh = [{ type: "rect" as const, id: "new-box", by: "bot" as const, x: 0, y: 0, w: 900, h: 2100, width: said(900) }];
  const replaced = changeDrawing(base, [{ op: "replace", things: fresh }]);
  assert.deepEqual(replaced.things.map(t => t.id), ["his-ink", "his-note", "new-box"], "his ink is kept and the bot's old work is gone");
  assert.throws(() => changeDrawing(base, [{ op: "replace", things: fresh, his_ink: "remove" }]), /would remove what the owner drew himself/);
  assert.deepEqual(changeDrawing(base, [{ op: "replace", things: fresh, his_ink: "remove", owner_asked: true }]).things.map(t => t.id), ["new-box"]);
  assert.deepEqual(changeDrawing(changeDrawing(base, [{ op: "remove", ids: ["his-ink", "his-note"] }]), [{ op: "replace", things: fresh, his_ink: "remove" }]).things.map(t => t.id), ["new-box"], "with nothing of his on the paper there is nothing to ask about");
  assert.throws(() => changeDrawing(base, [{ op: "move", id: "line", dx: 1, dy: 1 }, { op: "replace", things: fresh }]), /has to be the first change/);
  assert.throws(() => changeDrawing(base, [{ op: "replace", things: [fresh[0], fresh[0]] }]), /already a thing called new-box/);
  // The rule about sizes holds on every way in: a bot cannot mark a size as typed or worked out.
  for (const source of ["typed", "worked"] as const) {
    assert.throws(() => changeDrawing(base, [add({ type: "line", id: "forged", by: "owner", a: [0, 0], b: [10, 0], length: { mm: 100, source } })]), /never typed or measured/);
    assert.throws(() => changeDrawing(base, [{ op: "replace", things: [{ type: "dim", id: "forged", by: "bot", a: [0, 0], b: [10, 0], offset: 5, measurement: { mm: 100, source } }] }]), /never typed or measured/);
    assert.throws(() => changeDrawing(base, [{ op: "length", id: "line", mm: 100, source } as unknown as PadChange]), /check the changes/);
  }
  // Too many at once, and too many things.
  assert.throws(() => changeDrawing(base, Array.from({ length: 101 }, () => ({ op: "move" as const, id: "line", dx: 1, dy: 0 }))), /check the changes|1 to 100/);
  assert.throws(() => changeDrawing(base, [{ op: "replace", things: Array.from({ length: 299 }, (_, i) => ({ type: "label" as const, id: `n${i}`, by: "bot" as const, at: [0, i] as [number, number], text: "x" })) }]), /at most 300 things/);
  assert.deepEqual(base, before, "and no refusal changed a thing");
  // A change that waits for his finger cannot follow if he touched what it touches.
  const touched = structuredClone(base); touched.things.push({ type: "stroke", id: "more", by: "owner", points: [[0, 0], [1, 1]] });
  assert.ok(canFollowGesture(base, touched, [{ op: "set", id: "line", ink: "red" }, { op: "remove", all: "bot" }, { op: "remove", ids: ["box"] }]));
  assert.ok(!canFollowGesture(base, touched, [{ op: "replace", things: fresh }]), "a replace needs the drawing it was checked against");
  (touched.things.find(t => t.id === "box") as Rect).w = 99;
  assert.ok(!canFollowGesture(base, touched, [{ op: "remove", all: "bot" }]) && !canFollowGesture(base, touched, [{ op: "set", id: "box", ink: "red" }]) && canFollowGesture(base, touched, [{ op: "set", id: "line", ink: "red" }]));
}

/* ---------- what is painted ---------- */
{
  const d: Drawing = { ...blankDrawing(), things: [
    { type: "stroke", id: "finger", by: "owner", points: [[0, 0], [30, 40], [60, 0], [90, 40]] },
    { type: "stroke", id: "bot-stroke", by: "bot", ink: "red", points: [[0, 100], [30, 140], [60, 100]] },
    { type: "poly", id: "tick", by: "bot", ink: "grey", style: "dashed", weight: 1, points: [[0, 200], [100, 200]] },
    { type: "line", id: "plain", by: "bot", a: [0, 300], b: [100, 300] },
    { type: "line", id: "dark", by: "bot", ink: "dark", weight: 3, a: [0, 320], b: [100, 320] },
    { type: "line", id: "his-red", by: "owner", ink: "red", changedBy: "bot", a: [0, 340], b: [100, 340] },
  ] };
  const { strokes } = paint(d), [finger, botStroke, tick, plain, dark, hisRed] = strokes;
  assert.ok(finger.curves > 0, "a finger stroke is smoothed");
  assert.equal(botStroke.curves, 0, "a bot's stroke is drawn point to point, so a straight tick stays straight");
  assert.equal(botStroke.colour, INK_COLOURS.red, "a bot's red is red");
  assert.equal(tick.colour, INK_COLOURS.grey); assert.ok(tick.dash.length === 2 && tick.curves === 0 && tick.width < plain.width, "grey, dashed, light and straight");
  assert.equal(plain.colour, INK_COLOURS.blue, "a bot's thing with no ink named is blue, as it always was");
  assert.equal(dark.colour, INK_COLOURS.dark, "and dark when it asks for dark"); assert.ok(dark.width > plain.width);
  assert.equal(hisRed.colour, INK_COLOURS.red, "his own red line stays red after a bot moves it");
  // A dimension: extension lines start a gap off the measured points and stop just past the dimension line.
  const dimmed: Drawing = { ...blankDrawing(), things: [{ type: "dim", id: "dim", by: "bot", ink: "red", a: [0, 0], b: [200, 0], offset: -60, measurement: suggested(2000) }] };
  const view = { s: 1, x: 100, y: 500 }, drawn = paint(dimmed, view), [extA, extB, across, tickA, tickB] = drawn.strokes;
  assert.equal(drawn.strokes.length, 5, "two extension lines, the dimension line and two end marks");
  close(extA.points[0][1], 500 + DIM_GAP, "the extension line starts a gap below the measured point, not on it"); close(extA.points[1][1], 560 + DIM_PAST, "and stops just past the dimension line");
  close(extA.points[0][0], 100, "under the first point"); close(extB.points[0][0], 300, "and under the second");
  close(across.points[0][1], 560, "the dimension line stands off by the offset"); close(across.points[1][0] - across.points[0][0], 200, "and is as long as what it measures");
  for (const mark of [tickA, tickB]) assert.ok(Math.hypot(mark.points[1][0] - mark.points[0][0], mark.points[1][1] - mark.points[0][1]) < 14, "a short stroke marks each end");
  assert.ok(drawn.strokes.every(s => s.colour === INK_COLOURS.red));
  assert.deepEqual(drawn.words.map(w => w.text), ["(2000)"], "the number, in brackets because nobody measured it");
  assert.match(drawn.words[0].font, /italic/, "and slanted and lighter"); assert.notEqual(drawn.words[0].colour, INK_COLOURS.red);
  const given = paint({ ...dimmed, things: [{ ...dimmed.things[0], measurement: said(2000) } as DrawingThing] }, view).words[0];
  assert.equal(given.text, "2000"); assert.doesNotMatch(given.font, /italic/); assert.equal(given.colour, INK_COLOURS.red, "a size he gave is upright, in the thing's own ink");
  // A dimension too close to stand off has no extension lines to run through anything.
  assert.equal(paint({ ...dimmed, things: [{ ...dimmed.things[0], offset: 0 } as DrawingThing] }, view).strokes.length, 3);
  // No word "suggested" anywhere on the paper, in the pad or in the picture that is sent.
  const every = changeDrawing({ ...blankDrawing(), scale: 10, things: [{ type: "line", id: "his", by: "owner", a: [0, 0], b: [100, 0], length: { mm: 1000, source: "typed" } }, { type: "line", id: "ink", by: "owner", a: [0, 20], b: [50, 20] }] }, [
    add({ type: "line", id: "l", by: "bot", a: [0, 40], b: [82, 40], length: suggested(820) }), add({ type: "rect", id: "r", by: "bot", x: 0, y: 60, w: 100, h: 50, width: suggested(1000), height: suggested(500) }),
    add({ type: "dim", id: "d", by: "bot", a: [0, 0], b: [100, 0], offset: 30, measurement: suggested(1000) }), add({ type: "angle", id: "a", by: "bot", at: [0, 0], from_deg: 0, to_deg: 30 }),
    add({ type: "piece", id: "p", by: "bot", piece: "door", at: [0, 200], rotation: 0, width: 820, depth: 100, hand: "left", count: 6, centres: 450 }),
  ]);
  const written = paint(every, { s: 1, x: 300, y: 600 }, true).words.map(w => w.text);
  assert.ok(written.length >= 8 && !written.some(text => /suggest/i.test(text)), `nothing on the paper says suggested: ${written.join(" | ")}`);
  for (const text of ["1000", "≈ 500", "(820)", "(1000)", "(500)", "(30°)", "Door (820)"]) assert.ok(written.includes(text), `the paper says ${text}`);
  assert.equal(measureShort(suggested(820)), "(820)"); assert.equal(measureWords(suggested(820)), "820 mm (bot suggestion, not measured)", "the words a bot reads still name the source in full");
  assert.match(drawingWords(every), /bot suggestion, not measured/); assert.match(JSON.stringify(padList({ session: "s", revision: 1, drawing: every, newest: "p" })), /bot suggestion, not measured/);
  assert.deepEqual(quietSizes(every), { suggested: true, worked: true }, "the key is shown for a drawing like this");
  assert.deepEqual(quietSizes({ ...blankDrawing(), things: [every.things[0]] }), { suggested: false, worked: false }, "and not for one with only sizes he gave");
  // A shape a bot drew gets no size it did not state: the paper is not covered in numbers nobody asked for.
  const bare = changeDrawing({ ...blankDrawing(), scale: 10, things: [every.things[0]] }, [add({ type: "rect", id: "bare", by: "bot", x: 0, y: 0, w: 50, h: 50 }), add({ type: "line", id: "bare-line", by: "bot", a: [0, 0], b: [50, 50] })]);
  assert.ok(bare.things.slice(1).every(t => t.type === "rect" ? !t.width && !t.height : t.type === "line" && !t.length));
}

/* ---------- drawings saved before these changes ---------- */
{
  const old = { version: 1, paper: { type: "blank" }, scale: 10, things: [
    { type: "stroke", id: "s", by: "owner", ink: "dark", points: [[0, 0], [10, 10], [20, 0]] },
    { type: "line", id: "l", by: "owner", ink: "red", a: [0, 0], b: [100, 0], style: "dashed", weight: 3, length: { mm: 1000, source: "typed" } },
    { type: "rect", id: "r", by: "bot", changedBy: "bot", x: 0, y: 20, w: 100, h: 50, fill: "hatch", width: { mm: 1000, source: "suggested" }, height: { mm: 500, source: "suggested" } },
    { type: "dim", id: "d", by: "bot", changedBy: "bot", a: [0, 0], b: [100, 0], offset: 20, measurement: { mm: 1000, source: "said" } },
    { type: "label", id: "n", by: "owner", changedBy: "bot", at: [0, 0], text: "Note", leader: [10, 10] },
    { type: "angle", id: "a", by: "bot", at: [0, 0], from_deg: 0, to_deg: 90, text: "90°" },
    { type: "piece", id: "p", by: "owner", piece: "door", at: [0, 0], rotation: 0, width: 820, depth: 100, hand: "left", count: 6, centres: 450, sized: true },
  ] };
  const read = readDrawing(JSON.parse(JSON.stringify(old)));
  assert.deepEqual(read, old, "an old drawing reads exactly as it was saved, with nothing added to it");
  assert.deepEqual(readPadReport({ session: "old", revision: 3, drawing: old, newest: "p" }).drawing, old);
  const { strokes, words } = paint(read, { s: 1, x: 300, y: 600 });
  assert.ok(strokes.filter(s => s.colour === INK_COLOURS.blue).length >= 5, "what a bot drew with no ink named is still blue");
  assert.ok(strokes.some(s => s.colour === INK_COLOURS.red && s.dash.length === 2), "his red dashed line is red and now dashed, as it was saved");
  assert.ok(strokes.filter(s => s.curves > 0).length === 1 && strokes.find(s => s.curves > 0)!.colour === INK_COLOURS.dark, "his finger stroke is still smooth and dark");
  assert.ok(words.some(w => w.text === "1000") && words.some(w => w.text === "(90°)") && words.some(w => w.text === "Door 820"));
  // It can still be changed with the old changes, and saved again.
  const changed = changeDrawing(read, [{ op: "move", id: "r", dx: 5, dy: 5 }, { op: "note", id: "n", text: "New" }, { op: "length", id: "d", mm: 900, source: "said" }, { op: "turn", id: "l", degrees: 90 }, { op: "remove", id: "a" }]);
  assert.equal(readDrawing(JSON.parse(JSON.stringify(changed))).things.length, 6);
}

/* ---------- the picture a bot is given ---------- */
{
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up picture bytes")]);
  const socket = {} as WebSocket;
  const report = readPadReport({ session: "pad-seen", revision: 7, drawing: base, newest: base.things.at(-1)!.id });
  const client = { id: "pad-seen-phone", v: 2 as const, kind: "phone" as const, connectedAt: Date.now(), screen: { item_id: null, pad: true, pad_drawing: report } };
  clients.set(socket, client);
  const turn = newTurn({ persist: false, origin: { client: "phone", id: client.id } });
  // A stand-in for the device: it applies a change the way the pad does, and answers a request for pictures.
  let silent = false, pictures = 1; const asked: string[] = [];
  const device = ({ client_id, cmd }: { client_id: string; cmd: { cmd: string } & Record<string, unknown> }) => {
    if (client_id !== client.id) return;
    asked.push(cmd.cmd);
    if (cmd.cmd === "pad_change") {
      const now = client.screen.pad_drawing, drawing = changeDrawing(now.drawing, cmd.changes as PadChange[]);
      client.screen.pad_drawing = { ...now, revision: now.revision + 1, drawing, newest: drawing.things.at(-1)?.id, receipts: [{ request: String(cmd.request), revision: now.revision + 1 }] };
    }
    if (cmd.cmd === "pad_picture" && !silent) for (let n = 0; n < pictures; n++) setTimeout(() => deliverPadPicture(String(cmd.req), { n, of: pictures, kind: n ? "whole" : "screen", session: client.screen.pad_drawing.session, revision: client.screen.pad_drawing.revision }, PNG), 20);
  };
  bus.on("surface", device as never);
  type Result = { content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[] };
  const images = (r: Result) => r.content.filter(part => part.type === "image"), words = (r: Result) => JSON.parse((r.content[0] as { text: string }).text);
  // read_pad: the list and the picture.
  const seen = await readPadSeen(turn) as Result;
  assert.equal(images(seen).length, 1); assert.deepEqual(images(seen)[0], { type: "image", data: PNG.toString("base64"), mimeType: "image/png" });
  assert.equal(words(seen).revision, 7); assert.match(words(seen).picture, /exactly as the owner's screen is drawing it now.*All of the drawing is on his screen/);
  assert.match(words(seen).units, /paper units/);
  // Zoomed in: his screen, then the whole drawing, and the words say which is which.
  pictures = 2; const zoomed = await readPadSeen(turn) as Result;
  assert.equal(images(zoomed).length, 2); assert.match(words(zoomed).picture, /The first is the pad exactly as the owner's screen is drawing it now.*The second is the whole drawing/);
  pictures = 1;
  // A device that stays silent costs the picture and nothing else.
  silent = true; const started = Date.now(), blind = await readPadSeen(turn, undefined, 250) as Result;
  assert.ok(Date.now() - started < 1500, "it gives up after the wait it was given"); assert.equal(images(blind).length, 0);
  assert.equal(words(blind).revision, 7, "the list is still given"); assert.equal(words(blind).things.length, base.things.length);
  assert.match(words(blind).picture, /could not be had this time: the device did not answer/);
  assert.equal(deliverPadPicture("pad_made_up", { n: 0, of: 1, kind: "screen", session: "x", revision: 1 }, PNG), false, "a picture nobody asked for is refused");
  silent = false;
  // change_pad: applied by the device, then the pad as it looks afterwards.
  const after = await changePadSeen(turn, { session: "pad-seen", revision: 7, changes: [{ op: "set", id: "line", ink: "red" }], fit: true }) as Result;
  assert.equal(words(after).changed, true); assert.equal(words(after).revision, 8); assert.equal(images(after).length, 1, "the bot sees the effect of what it just did");
  assert.deepEqual(asked.slice(-2), ["pad_change", "pad_picture"], "the picture is asked for after the device has applied the change");
  assert.equal(client.screen.pad_drawing.drawing.things.find(t => t.id === "line")!.ink, "red");
  // Refusals come back as words with no picture: a stale revision, and a size passed off as measured.
  const stale = await changePadSeen(turn, { session: "pad-seen", revision: 7, changes: [{ op: "remove", id: "line" }] }) as Result;
  assert.match(words(stale).error, /has changed. Read the pad again/); assert.equal(words(stale).revision, 8); assert.equal(images(stale).length, 0);
  assert.match(changePad(turn, { session: "pad-seen", revision: 8, changes: [add({ type: "dim", id: "forged", by: "bot", a: [0, 0], b: [1, 0], offset: 1, measurement: { mm: 5, source: "typed" } })] }).error!, /never typed or measured/);
  assert.match(changePad(turn, { session: "pad-seen", revision: 8, changes: [{ op: "replace", things: [], his_ink: "remove" }] }).error!, /would remove what the owner drew himself/);
  assert.equal(client.screen.pad_drawing.revision, 8, "and nothing was sent to the device");
  // A sent drawing read by file, or no pad open: no picture is asked for.
  const before = asked.length; clients.delete(socket);
  assert.match(words(await readPadSeen(turn) as Result).error, /no drawing reported/); assert.equal(asked.length, before);
  clients.set(socket, client);

  /* ---------- Show: his screen, sent by him ---------- */
  forgetShown();
  assert.equal(keepShown(Buffer.from("not a picture")), null, "only a picture is kept");
  const kept = keepShown(PNG)!; assert.equal(shownWaiting()?.id, kept.id);
  assert.match(describeScreen(client.id)!, /He tapped Show \d+ seconds ago.*look at the picture before you answer/);
  // It goes with his next words to the bot he is talking to, once, and is let go when that bot has answered.
  const first = await sentPictures("home", "lh-home-show");
  assert.deepEqual(first.ids, [kept.id]); assert.equal(first.images[0], `data:image/png;base64,${PNG.toString("base64")}`);
  assert.match(first.words, /the sketch pad exactly as his screen was drawing it when he tapped Show, \d+ seconds ago/);
  assert.equal((await sentPictures("home", "lh-home-show")).ids.length, 1, "a turn that never answered gets it again");
  picturesGiven("lh-home-show", first.ids);
  assert.equal(shownWaiting(), null, "once the bot has it, it is not kept"); assert.deepEqual((await sentPictures("home", "lh-home-show")).ids, []);
  assert.doesNotMatch(describeScreen(client.id)!, /tapped Show/);
  // Showing again replaces the last one; one left waiting too long is dropped; looking at the pad drops it too.
  keepShown(PNG); const second = keepShown(PNG)!; assert.equal(shownWaiting()?.id, second.id);
  assert.equal(shownWaiting(Date.now() + SHOWN_KEPT_MS + 1000), null, "ten minutes on, it is gone");
  keepShown(PNG); await readPadSeen(turn); assert.equal(shownWaiting(), null, "a fresh look at the pad makes the older picture out of date");
  // On a call the voice is told at once, and told to hand his next words over.
  assert.equal(pictureVoiceLine("pad"), PAD_SHOWN_VOICE_LINE); assert.match(PAD_SHOWN_VOICE_LINE, /tapped Show on the sketch pad.*SpawnThinking/);
  assert.notEqual(pictureVoiceLine("sketch"), pictureVoiceLine("pad")); assert.notEqual(pictureVoiceLine("photo"), pictureVoiceLine("pad"));
  bus.off("surface", device as never); clients.delete(socket);
}
console.log("Pad control, placing, painting, old drawings and the bot's pictures passed.");
process.exit(0);
