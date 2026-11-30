import "../isolate.js";
import assert from "node:assert/strict";
import { blankDrawing, measureShort, drawingWords, angleWords, newPiece } from "../../src/shared/pad-drawing.js";
import { readDrawing, readPadReport } from "../../src/store/pad-drawing.js";
import { changeDrawing, padList, canFollowGesture } from "../../src/shared/pad-changes.js";
import { checkedPad, describeScreen } from "../../src/gateway/surface.js";
import { clients } from "../../src/gateway/clients.js";
import { changePad, readPad, showTools } from "../../src/brain/showTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import type { WebSocket } from "ws";

const d = blankDrawing();
d.things.push({ id: "wall", type: "line", by: "owner", a: [0, 0], b: [240, 0], length: { mm: 2400, source: "typed" } });
d.scale = 10;
const original = structuredClone(d);
const changed = changeDrawing(d, [{ op: "length", id: "wall", mm: 3600, source: "said" }]);
assert.deepEqual(d, original, "a proposed change cannot touch the owner's drawing");
assert.equal(changed.things[0].type === "line" && changed.things[0].length?.source, "said");
assert.throws(() => changeDrawing(d, [{ op: "remove", id: "wall" }, { op: "remove", id: "missing" }]));
assert.deepEqual(d, original, "a refused batch leaves every thing alone");
for (const source of ["typed", "said", "worked", "suggested"] as const) {
  const next = structuredClone(d);
  if (next.things[0].type === "line") next.things[0].length = { mm: 2400, source };
  assert.equal(readDrawing(next).things[0].type, "line");
  const words = drawingWords(next);
  assert.match(words, new RegExp(source === "typed" ? "measured" : source === "said" ? "said" : source === "worked" ? "worked out" : "suggest"));
  assert.equal(measureShort({ mm: 2400, source }), source === "worked" ? "≈ 2400" : source === "suggested" ? "2400 suggested" : "2400");
}
assert.throws(() => readDrawing({ ...d, paper: { type: "photo", file: "doc_0000000000000000", w: 100, h: 100 }, scale: undefined, things: [{ ...d.things[0], length: { mm: 2400, source: "worked" } }] }));
const report = readPadReport({ session: "pad-one", revision: 4, drawing: d, selected: "wall", newest: "wall" });
assert.match(JSON.stringify(padList(report)), /wall/);
assert.throws(() => readPadReport({ ...report, selected: "missing" }));
assert.throws(() => readPadReport({ ...report, revision: -1 }));
assert.equal(checkedPad(false, report), undefined, "closing the pad forgets its report");
assert.equal(checkedPad(true, { ...report, drawing: { ...d, scale: -1 } }), undefined);
assert.deepEqual(checkedPad(true, report), report);
const socket = {} as WebSocket;
const client = { id: "pad-test", v: 2 as const, kind: "phone" as const, connectedAt: Date.now(), screen: { item_id: null, pad: true, pad_drawing: report } };
clients.set(socket, client);
const turn = newTurn({ persist: false, origin: { client: "phone", id: client.id } });
assert.match(describeScreen(client.id)!, /2400 mm \(measured\)/);
const live = await readPad(turn); assert.ok("revision" in live); assert.equal(live.revision, 4);
assert.equal(changePad(turn, { session: report.session, revision: 3, changes: [{ op: "remove", id: "wall" }] }).revision, 4);
assert.match(changePad(turn, { session: report.session, revision: 4, changes: [{ op: "remove", id: "missing" }] }).error!, /no longer/);
assert.deepEqual(client.screen.pad_drawing.drawing, original);
const ctx = newTurnCtx(); ctx.test = true; ctx.turn = turn;
const preview = await showTools(ctx).find(tool => tool.name === "change_pad")!.handler({ session: report.session, revision: 4, changes: [{ op: "remove", id: "wall" }] }, {});
assert.match(JSON.stringify(preview), /test run: nothing was saved/);
assert.deepEqual(client.screen.pad_drawing.drawing, original, "a test turn never changes the owner's device draft");
clients.delete(socket);
assert.ok("error" in await readPad(turn));

const add = changeDrawing(blankDrawing(), [{ op: "add", thing: { type: "line", by: "owner", id: "new", a: [0, 0], b: [100, 0], length: { mm: 1000, source: "suggested" } } }]);
assert.equal(add.scale, undefined, "a suggestion cannot establish a measured scale");
assert.equal(add.things[0].by, "bot");
const spokenStart = changeDrawing(blankDrawing(), [{ op: "add", thing: { type: "line", by: "bot", id: "spoken", a: [0, 0], b: [100, 0], length: { mm: 2400, source: "said" } } }]);
assert.equal(spokenStart.scale, 24, "a first spoken measurement sets scale just like a typed one");
const proposed = changeDrawing(spokenStart, [{ op: "add", thing: { type: "line", by: "bot", id: "proposed", a: [0, 20], b: [100, 20], length: { mm: 1200, source: "suggested" } } }]);
assert.ok(proposed.things[1].type === "line" && proposed.things[1].b[0] === 50, "a suggested length uses the known scale without becoming a measurement");
assert.throws(() => changeDrawing(d, [{ op: "add", thing: { ...d.things[0], id: "invented" } }]));
assert.throws(() => changeDrawing(d, [{ op: "add", thing: { ...d.things[0], id: "wall" } }]));
const changedTwice = changeDrawing(changed, [{ op: "move", id: "wall", dx: 10, dy: 20 }, { op: "turn", id: "wall", degrees: 90 }]);
assert.ok(changedTwice.things[0].type === "line" && Math.abs(changedTwice.things[0].b[1] - 380) < .01);
assert.equal(changedTwice.things[0].type === "line" && changedTwice.things[0].length?.source, "said");
const kinds = readDrawing({ ...blankDrawing(), things: [
  { id: "note", type: "label", by: "owner", at: [0, 0], text: "Keep" },
  { id: "dim", type: "dim", by: "owner", a: [0, 0], b: [10, 0], offset: 10, measurement: { mm: 100, source: "typed" } },
  { id: "rect", type: "rect", by: "owner", x: 0, y: 0, w: 100, h: 50 },
] });
const all = changeDrawing(kinds, [{ op: "note", id: "note", text: "Leave clear" }, { op: "length", id: "dim", mm: 1200, source: "said" }, { op: "length", id: "rect", side: "height", mm: 900, source: "suggested" }, { op: "turn", id: "rect", degrees: 30 }]);
assert.match(JSON.stringify(padList({ ...report, drawing: all })), /Leave clear/);
assert.equal(all.things[1].type === "dim" && all.things[1].measurement.source, "said");
assert.equal(all.things[2].type === "rect" && all.things[2].height?.source, "suggested");
assert.equal(all.scale, undefined);
assert.equal(changeDrawing(all, [{ op: "remove", id: "note" }]).things.length, 2);
assert.throws(() => changeDrawing(kinds, [{ op: "move", id: "note", dx: 300000, dy: 0 }]));
assert.throws(() => changeDrawing(kinds, [{ op: "note", id: "dim", text: "Bad target" }]));
const gesture = structuredClone(d); gesture.things.push({ id: "stroke", by: "owner", type: "stroke", points: [[0, 0], [1, 1]] });
assert.ok(canFollowGesture(d, gesture, [{ op: "length", id: "wall", mm: 3600, source: "said" }]));
gesture.things[0] = { ...gesture.things[0], name: "Changed" };
assert.ok(!canFollowGesture(d, gesture, [{ op: "length", id: "wall", mm: 3600, source: "said" }]));
assert.ok(!canFollowGesture(d, gesture, [{ op: "tidy" }]));
const everyKind = changeDrawing(blankDrawing(), [
  { op: "add", thing: { type: "stroke", id: "ink", by: "owner", points: [[0, 0], [10, 10]] } },
  { op: "add", thing: { type: "rect", id: "box", by: "owner", x: 0, y: 0, w: 100, h: 50, width: { mm: 2400, source: "said" } } },
  { op: "add", thing: { type: "dim", id: "dim", by: "owner", a: [0, 0], b: [10, 0], offset: 10, measurement: { mm: 820, source: "suggested" } } },
  { op: "add", thing: { type: "angle", id: "corner", by: "owner", at: [0, 0], from_deg: 0, to_deg: 90 } },
  ...(["door", "window", "opening", "post", "run"] as const).map(piece => ({ op: "add" as const, thing: { ...newPiece(piece, [0, 0]), id: piece } })),
]);
assert.ok(everyKind.things.every(t => t.by === "bot"));
const corner = everyKind.things.find(t => t.type === "angle")!;
assert.ok(corner.type === "angle"); assert.doesNotMatch(angleWords(corner), /worked out|measured, said/);
assert.match(drawingWords(everyKind), /bot suggestion, not measured/);
const run = changeDrawing(everyKind, [{ op: "length", id: "run", side: "width", mm: 3000, source: "said" }]).things.find(t => t.id === "run")!;
assert.ok(run.type === "piece" && run.sizeSources?.width === "said" && run.sizeSources.centres === "worked", "a size calculated from a spoken size was never itself said");
const busy = readDrawing({ ...d, things: Array.from({ length: 300 }, (_, i) => ({ ...d.things[0], id: `wall-${i}` })) });
const listed = padList({ ...report, drawing: busy, selected: "wall-2", newest: "wall-299" });
assert.equal(listed.things.length, 300); assert.equal(listed.selected, "wall-2"); assert.equal(listed.newest, "wall-299");
assert.ok(listed.things.every(t => String(t.sizes).includes("measured")));
console.log("Drawing changes keep the original and keep size sources apart.");
