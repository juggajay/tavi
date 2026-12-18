// He takes over, and the hands stop. Against a made-up screen helper: typing goes in pieces of at most 20 characters,
// so his key press or mouse move stops it part-way, whether the helper tells Tavi first or refuses the next piece
// itself; then every hands tool refuses until he hands back (his tap, or his next message, both arrive as "hand-back").
// No input is sent while the heartbeat that proves his own input is watched is missing. Typing stops when the turn
// ends or access closes. His record keeps how much was typed, never what.
import "../isolate.js";
import assert from "node:assert/strict";
import { pcEvents, setPcAccess } from "../../src/hq/pc/contract.js";
import { setHandsLaunch } from "../../src/hq/pc/hands/helper.js";
import { typingPieces } from "../../src/hq/pc/hands/index.js";
import { handsSessionOf, handsTiming, stopAllHands } from "../../src/hq/pc/hands/session.js";
import * as W from "../../src/hq/pc/hands/words.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { callHands, CLOSED_WORDS, fakeAccess, FakeHelper } from "./pc-hands-fake.js";

const log: string[] = [];
const sw = fakeAccess(log);
setPcAccess(sw.access);
const fake = new FakeHelper(log);
setHandsLaunch(fake.launch);
handsTiming.settleMs = 1;
const events: Record<string, unknown>[] = [];
pcEvents.on("hands", (e) => events.push(e));
const tick = () => new Promise((r) => setImmediate(r));
const until = async (f: () => boolean) => { for (let i = 0; i < 500 && !f(); i++) await tick(); assert.ok(f(), "waited for it"); };

let turn = beginBotTurn("pebble", { job_id: "job-1", origin: null, test: false, background: false });
const text = (n: number) => Array.from({ length: n }, (_, i) => "abcdefghij"[i % 10]).join("");

/* ---------------- pieces of at most 20 characters, never splitting one ---------------- */
assert.deepEqual(typingPieces("a".repeat(45)).map((p) => p.length), [20, 20, 5]);
const emoji = `${"a".repeat(19)}😀${"b".repeat(25)}`;
assert.deepEqual(typingPieces(emoji).map((p) => Array.from(p).length), [20, 20, 5], "a two-half character counts as one, and stays whole");
assert.equal(typingPieces(emoji)[0].endsWith("😀"), true);
assert.deepEqual(typingPieces(""), []);

let r = await callHands(turn, "pc_type", { text: `${emoji}\r\nnext line`, look_after: false });
assert.equal(r.error, false, r.text);
assert.equal(fake.typed, `${emoji}\nnext line`, "everything typed, a new line as Enter");
assert.ok(fake.ops("type").every((q) => Array.from(q.text as string).length <= 20));
assert.equal(fake.ops("type").length, 3);
assert.deepEqual(sw.lines.at(-1), { tool: "pc_type", kind: "hands", words: "Typing 55 characters", done: { ok: true, words: "Typed 55 characters into 'Untitled - Notepad'" } });
assert.equal(r.text, "Typed 55 characters into 'Untitled - Notepad'.");
r = await callHands(turn, "pc_type", { text: "bell \u0007" });
assert.match(r.text, /control character a keyboard can't type/);

/* ---------------- he moves the mouse mid-typing: the helper tells Tavi, the next piece is never sent ---------------- */
fake.typed = "";
let pieces = 0;
// The second piece is typed, and then he moves the mouse: the helper's event reaches Tavi before that piece's answer.
fake.onRequest = (q) => {
  if (q.op !== "type" || ++pieces !== 2) return null;
  const typed = fake.answer(q);
  fake.owner("move");
  return typed;
};
const sent = fake.ops("type").length;
r = await callHands(turn, "pc_type", { text: text(100) });
assert.equal(r.error, true);
assert.equal(r.text, `Typed 40 of 100 characters into 'Untitled - Notepad', then stopped. ${W.OWNER}`);
assert.equal(fake.ops("type").length - sent, 2, "the third piece was never sent");
assert.equal(fake.typed, text(40));
assert.deepEqual(sw.lines.at(-1), { tool: "pc_type", kind: "hands", words: "Typing 100 characters", done: { ok: false, words: "Typed 40 of 100 characters into 'Untitled - Notepad', then stopped: he had taken the mouse and keyboard" } });
assert.deepEqual(events.filter((e) => e.ownerHasControl).at(0), { bot: "pebble", driving: true, ownerHasControl: true, locked: false, watch: "hooks" }, "the switch hears at once");
assert.equal(events.at(-1)?.ownerHasControl, true);
assert.equal(events.at(-1)?.driving, false);
assert.match(fake.signs.at(-1)!.text as string, /^You have the mouse and keyboard · pebble is waiting · Hand back in Tavi$/, "the sign says he has them");
fake.onRequest = undefined;

/* ---------------- until he hands back, every hands tool refuses, and nothing is sent ---------------- */
const before = fake.requests.length;
for (const [name, args] of [["pc_click", { screen: 1, x: 10, y: 10 }], ["pc_type", { text: "more" }], ["pc_keys", { keys: "enter" }], ["pc_look", {}], ["pc_windows", {}], ["pc_open", { target: "notepad" }], ["pc_scroll", { screen: 1, x: 1, y: 1, direction: "up" }]] as const) {
  r = await callHands(turn, name, args);
  assert.deepEqual([r.error, r.text], [true, W.OWNER], `${name} refuses while he has the mouse and keyboard`);
  assert.equal(sw.lines.at(-1)!.words, "Refused: he had taken the mouse and keyboard");
}
assert.equal(fake.requests.slice(before).filter((q) => q.op !== "sign").length, 0, "nothing at all was sent to the helper");
// A hand-back for another bot changes nothing.
pcEvents.emit("hand-back", { bot: "another" });
await tick();
assert.equal(handsSessionOf("pebble")?.ownerHasControl, true);

/* ---------------- he hands back: the helper forgets his takeover, and typing works again ---------------- */
pcEvents.emit("hand-back", { bot: "pebble" });
await until(() => fake.ops("hand-back").length === 1 && !fake.ownerControl);
assert.equal(events.at(-1)?.ownerHasControl, false);
assert.match(fake.signs.at(-1)!.text as string, /^pebble can use your PC/);
r = await callHands(turn, "pc_type", { text: "carry on", look_after: false });
assert.equal(r.error, false, r.text);
// An owner event that was on its way before the hand-back (same count) does not take control again.
fake.emit({ event: "owner", seq: fake.seq, what: "key" });
fake.beat();
await tick(); await tick();
assert.equal(handsSessionOf("pebble")?.ownerHasControl, false, "an old takeover, already handed back, is ignored");
fake.emit({ event: "owner", seq: fake.seq + 1, what: "key" });
await until(() => handsSessionOf("pebble")?.ownerHasControl === true);
fake.seq++;
fake.ownerControl = true;
pcEvents.emit("hand-back", { bot: "pebble" });
await until(() => !fake.ownerControl && handsSessionOf("pebble")?.ownerHasControl === false);

/* ---------------- he presses a key before Tavi hears: the helper refuses the next piece itself ---------------- */
fake.typed = "";
pieces = 0;
fake.onRequest = (q) => {
  if (q.op !== "type" || ++pieces !== 2) return null;
  fake.ownerControl = true; fake.seq++; // seen by the helper's hook; the event is not out yet
  return { ok: false, why: "owner", seq: fake.seq };
};
r = await callHands(turn, "pc_type", { text: text(70) });
assert.equal(r.text, `Typed 20 of 70 characters into 'Untitled - Notepad', then stopped. ${W.OWNER}`);
assert.equal(fake.typed, text(20));
assert.equal(handsSessionOf("pebble")?.ownerHasControl, true, "Tavi learns it from the refusal");
fake.onRequest = undefined;
r = await callHands(turn, "pc_keys", { keys: "ctrl+s" });
assert.deepEqual([r.error, r.text], [true, W.OWNER]);
pcEvents.emit("hand-back", { bot: "pebble" });
await until(() => handsSessionOf("pebble")?.ownerHasControl === false && !fake.ownerControl);

/* ---------------- no heartbeat, no input ---------------- */
fake.beats = false;
const now = handsTiming.now;
handsTiming.now = () => Date.now() + handsTiming.beatMs + 1_000;
const inputs = () => fake.requests.filter((q) => ["click", "hover", "drag", "scroll", "type", "keys", "focus"].includes(q.op)).length;
let sentInputs = inputs();
for (const [name, args] of [["pc_click", { screen: 1, x: 10, y: 10 }], ["pc_type", { text: "x" }], ["pc_keys", { keys: "tab" }], ["pc_focus", { window: "1001" }], ["pc_drag", { screen: 1, x: 1, y: 1, to_x: 5, to_y: 5 }]] as const) {
  r = await callHands(turn, name, args);
  assert.deepEqual([r.error, r.text], [true, W.NO_WATCH], `${name}: no heartbeat, no hands`);
}
assert.equal(inputs(), sentInputs, "no input was sent");
assert.equal(sw.lines.at(-1)!.words, "Refused: his own use of the mouse and keyboard could not be checked (watch)", "the record line carries the code the helper's log uses");
r = await callHands(turn, "pc_look");
assert.equal(r.error, false, "looking sends no input, so it does not need the heartbeat");
handsTiming.now = now;
fake.beats = true;
fake.beat();
await tick(); await tick();
// The helper finds its hooks gone (Windows removes a slow one without a word) and cannot prove them even put back: it
// refuses, and Tavi says why; the first time in an access he is also told, in the bot's conversation (pc-hands-rehook).
fake.onRequest = (q) => (q.op === "click" ? { ok: false, why: "watch" } : null);
r = await callHands(turn, "pc_click", { screen: 1, x: 10, y: 10 });
assert.deepEqual([r.error, r.text], [true, `${W.NO_WATCH} ${W.LOST_TOLD}`]);
fake.onRequest = undefined;
fake.beat();
await tick(); await tick();
r = await callHands(turn, "pc_click", { screen: 1, x: 10, y: 10, look_after: false });
assert.equal(r.error, false, "a fresh heartbeat lets it go on");

/* ---------------- the turn ends mid-typing: it stops ---------------- */
fake.typed = "";
fake.hold.add("type");
sentInputs = fake.ops("type").length;
let pending = callHands(turn, "pc_type", { text: text(60) });
await until(() => fake.ops("type").length === sentInputs + 1);
endBotTurn("pebble");
fake.hold.clear();
fake.release();
r = await pending;
assert.equal(fake.ops("type").length, sentInputs + 1, "no piece after the turn ended");
assert.equal(r.text, `Typed 20 of 60 characters into 'Untitled - Notepad', then stopped. ${W.TURN_ENDED}`);
assert.equal(sw.lines.at(-1)!.done!.words, "Typed 20 of 60 characters into 'Untitled - Notepad', then stopped: the request ended");
turn = beginBotTurn("pebble", { job_id: "job-2", origin: null, test: false, background: false });

/* ---------------- access closes mid-typing: the helper is killed, the typing stops ---------------- */
fake.hold.add("type");
sentInputs = fake.ops("type").length;
pending = callHands(turn, "pc_type", { text: text(60) });
await until(() => fake.ops("type").length === sentInputs + 1);
const kills = fake.kills;
sw.close("owner");
assert.equal(fake.kills, kills + 1, "killed the moment access closed");
r = await pending;
assert.deepEqual([r.error, r.text], [true, CLOSED_WORDS], "the switch's own words");
assert.equal(sw.lines.at(-1)!.done!.ok, false);
assert.equal(sw.lines.at(-1)!.done!.words, "Refused: access closed");
assert.equal(fake.ops("type").length, sentInputs + 1);
assert.deepEqual(events.at(-1), { bot: "pebble", driving: false, ownerHasControl: false, locked: false, watch: "hooks" });
fake.hold.clear();

/* ---------------- what was kept ---------------- */
const kept = JSON.stringify(sw.lines) + JSON.stringify(events);
for (const words of ["abcdefghij", "carry on", "next line", "😀"]) assert.ok(!kept.includes(words), `no typed text kept: ${words}`);
assert.ok(events.every((e) => Object.keys(e).sort().join() === "bot,driving,locked,ownerHasControl,watch"), "the hands event carries only these");

stopAllHands("test");
endBotTurn("pebble");
setPcAccess(null);
setHandsLaunch(null);
console.log("pc-hands-owner: ok");
