// The glow round the screen a bot is driving, as Tavi asks the screen helper for it, against the made-up helper (the
// glow's own painting is checked by the real helper's self-test, in pc-hands-helper). Checked here: every sign carries
// the bot's own colour as "#rrggbb" (the two first bots' colours, every colour a bot can have, and the old orange for a
// colour it does not know); "acting" is true while an input action is under way and for a moment after it, false for
// a look, false once he has taken the mouse and keyboard, and false again once the moment has passed, when the sign is
// brought up to date so the pulse stops; and its one timer goes when access closes or the helper stops.
import "../isolate.js";
import assert from "node:assert/strict";
import { getBot, seedTeam } from "../../src/hq/bots.js";
import { pcEvents, setPcAccess } from "../../src/hq/pc/contract.js";
import { setHandsLaunch } from "../../src/hq/pc/hands/helper.js";
import { GLOW_ORANGE, glowColour, handsSessionOf, handsTiming, stopAllHands } from "../../src/hq/pc/hands/session.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { colours } from "../../src/shared/faces/shapes.js";
import { callHands, fakeAccess, FakeHelper } from "./pc-hands-fake.js";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const within = async (ms: number, f: () => boolean, what: string) => {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await wait(5);
  assert.ok(f(), `waited for ${what}`);
};

/* ---------------- the colour: halfway between the two shades of the bot's colour ---------------- */
assert.equal(glowColour("orange"), "#f48a3f", "orange: #E96324 and #FFB15A");
assert.equal(glowColour("slate"), "#7d96ac", "slate: #526D88 and #A7BED0");
assert.equal(glowColour("blue"), "#4a96e1", "blue, a new bot's colour: #2876C8 and #6BB5FA");
for (const [name, [base, tint]] of Object.entries(colours)) {
  const glow = glowColour(name);
  assert.match(glow, /^#[0-9a-f]{6}$/, name);
  for (const i of [1, 3, 5]) {
    const [a, b, c] = [base, tint, glow].map((x) => parseInt(x.slice(i, i + 2), 16));
    assert.ok(c >= Math.min(a, b) && c <= Math.max(a, b), `${name}: between its two shades`);
  }
}
assert.equal(GLOW_ORANGE, "#f28c28", "the old frame's orange");
for (const unknown of ["crimson", "", "Orange", " orange", "__proto__", "hasOwnProperty", "constructor", undefined, null, 42, {}])
  assert.equal(glowColour(unknown), GLOW_ORANGE, `${String(unknown)}: the old orange`);

/* ---------------- the two first bots: each sign carries the bot's own colour ---------------- */
seedTeam();
assert.deepEqual([getBot("pebble")?.look.colour, getBot("tim")?.look.colour], ["orange", "slate"]);
handsTiming.settleMs = 1;
handsTiming.actingMs = 150;
const fake = new FakeHelper();
setHandsLaunch(fake.launch);

const timSwitch = fakeAccess([], "tim");
setPcAccess(timSwitch.access);
const timTurn = beginBotTurn("tim", { job_id: "job-tim", origin: null, test: false, background: false });
let r = await callHands(timTurn, "pc_look");
assert.equal(r.error, false, r.text);
assert.ok(fake.signs.length >= 1 && fake.signs.every((s) => s.colour === "#7d96ac"), "Tim's sign is slate");
assert.match(fake.signs.at(-1)!.text as string, /^Tim can use your PC/);
endBotTurn("tim");
stopAllHands("test");

const sw = fakeAccess();
setPcAccess(sw.access);
const turn = beginBotTurn("pebble", { job_id: "job-1", origin: null, test: false, background: false });
let signs = fake.signs.length;
r = await callHands(turn, "pc_look");
assert.equal(r.error, false, r.text);
const session = () => handsSessionOf("pebble")!;
assert.ok(fake.signs.slice(signs).every((s) => s.colour === "#f48a3f"), "Pebble's sign is orange");

/* ---------------- a look is not acting ---------------- */
assert.ok(fake.signs.slice(signs).length >= 1 && fake.signs.slice(signs).every((s) => s.acting === false), "looking: steady");
assert.equal(session().acting, false);
signs = fake.signs.length;
await callHands(turn, "pc_look", { screen: 2 });
await callHands(turn, "pc_send_screenshot", { caption: "Your screen" });
await callHands(turn, "pc_windows");
assert.ok(fake.signs.slice(signs).every((s) => s.acting === false), "a look, a screenshot for him, the list of windows: still steady");

/* ---------------- an input action: acting while it is under way and for a moment after ---------------- */
fake.hold.add("click");
signs = fake.signs.length;
const clicking = callHands(turn, "pc_click", { screen: 1, x: 100, y: 100, look_after: false });
await within(2_000, () => fake.ops("click").length === 1, "the click");
assert.equal(session().acting, true, "acting while the click is under way");
assert.deepEqual(fake.signs.slice(signs).map((s) => s.acting), [true], "one sign as it starts, pulsing");
assert.deepEqual(fake.signs.at(-1)!.frame, { left: 0, top: 0, width: 3840, height: 2160, dpi: 144 }, "round the screen it is driving");
fake.hold.clear();
fake.release();
r = await clicking;
assert.equal(r.error, false, r.text);
const ended = Date.now();
assert.equal(session().acting, true, "still acting just after it");
assert.equal(fake.signs.at(-1)!.acting, true, "no sign yet to stop the pulse");
await within(3_000, () => fake.signs.at(-1)!.acting === false, "the pulse to stop");
assert.ok(Date.now() - ended >= handsTiming.actingMs - 20, "only once the moment has passed");
assert.equal(session().acting, false);
assert.equal(fake.signs.at(-1)!.colour, "#f48a3f");

/* ---------------- actions one after another keep it pulsing, with no flicker between them ---------------- */
signs = fake.signs.length;
for (let i = 0; i < 3; i++) await callHands(turn, "pc_click", { screen: 1, x: 100 + i, y: 100, look_after: false });
assert.deepEqual(fake.signs.slice(signs).map((s) => s.acting), [true], "pulsing from the first, and not stopped between them");
await within(3_000, () => fake.signs.at(-1)!.acting === false, "the pulse to stop");
assert.deepEqual(fake.signs.slice(signs).map((s) => s.acting), [true, false]);

/* ---------------- every kind of input counts ---------------- */
const inputs: [string, Record<string, unknown>][] = [
  ["pc_hover", { screen: 1, x: 10, y: 10 }], ["pc_drag", { screen: 1, x: 10, y: 10, to_x: 50, to_y: 50 }],
  ["pc_scroll", { screen: 1, x: 10, y: 10, direction: "down" }], ["pc_type", { text: "made-up words" }], ["pc_keys", { keys: "ctrl+s" }],
  ["pc_focus", { window: "1002" }], ["pc_open", { target: "https://example.com/made-up" }],
];
for (const [name, args] of inputs) {
  signs = fake.signs.length;
  r = await callHands(turn, name, { ...args, look_after: false });
  assert.equal(r.error, false, `${name}: ${r.text}`);
  assert.equal(fake.signs.slice(signs)[0]?.acting, true, `${name} is acting`);
  await within(3_000, () => fake.signs.at(-1)!.acting === false, `${name}: the pulse to stop`);
}

/* ---------------- he takes the mouse and keyboard: not acting, at once ---------------- */
fake.hold.add("click");
signs = fake.signs.length;
const clicks = fake.ops("click").length;
const cut = callHands(turn, "pc_click", { screen: 1, x: 100, y: 100, look_after: false });
await within(2_000, () => fake.ops("click").length === clicks + 1, "the click");
assert.equal(fake.signs.at(-1)!.acting, true);
fake.owner("move");
await within(2_000, () => session().ownerHasControl, "his takeover");
assert.equal(session().acting, false, "not acting once he has control, even with the click still under way");
assert.deepEqual([fake.signs.at(-1)!.acting, fake.signs.at(-1)!.colour], [false, "#f48a3f"], "the sign says so at once");
assert.match(fake.signs.at(-1)!.text as string, /^You have the mouse and keyboard/);
fake.hold.clear();
fake.release();
r = await cut;
assert.equal(r.error, true, "the helper refused the click");
assert.equal(session().acting, false, "and the click's end does not start the pulse again");
signs = fake.signs.length;
await wait(handsTiming.actingMs + 100);
assert.ok(fake.signs.slice(signs).every((s) => s.acting === false), "nothing pulses while he has them");
pcEvents.emit("hand-back", { bot: "pebble" });
await within(2_000, () => !session().ownerHasControl && !fake.ownerControl, "the hand-back");
assert.equal(session().acting, false, "handed back: steady until the bot acts again");
assert.ok(fake.signs.slice(signs).every((s) => s.acting === false));
r = await callHands(turn, "pc_click", { screen: 1, x: 100, y: 100, look_after: false });
assert.equal(r.error, false, r.text);
assert.equal(fake.signs.at(-1)!.acting, true, "and pulses again when it does");
await within(3_000, () => fake.signs.at(-1)!.acting === false, "the pulse to stop");

/* ---------------- its one timer goes when access closes, or the helper stops ---------------- */
const QUIET = 4_321;
handsTiming.actingMs = QUIET;
const made: unknown[] = [], cleared = new Set<unknown>();
const realSet = globalThis.setTimeout, realClear = globalThis.clearTimeout;
globalThis.setTimeout = ((fn: () => void, ms?: number) => { const t = realSet(fn, ms); if (ms === QUIET) made.push(t); return t; }) as unknown as typeof setTimeout;
globalThis.clearTimeout = ((t: Parameters<typeof clearTimeout>[0]) => { cleared.add(t); realClear(t); }) as typeof clearTimeout;
try {
  for (let i = 0; i < 3; i++) await callHands(turn, "pc_click", { screen: 1, x: 100, y: 100 + i, look_after: false });
  assert.equal(made.length, 3, "one timer after each action");
  assert.ok(made.slice(0, 2).every((t) => cleared.has(t)), "each replaced by the next, never two at once");
  assert.equal(session().acting, true);
  sw.close("owner");
  assert.ok(made.every((t) => cleared.has(t)), "access closed: the timer is gone");
  assert.equal(handsSessionOf("pebble"), null);

  sw.open(3, "grant-2");
  r = await callHands(turn, "pc_click", { screen: 1, x: 100, y: 100, look_after: false });
  assert.match(r.text, /Look at screen 1 first/, "a new access starts afresh");
  await callHands(turn, "pc_look");
  r = await callHands(turn, "pc_click", { screen: 1, x: 100, y: 100, look_after: false });
  assert.equal(r.error, false, r.text);
  assert.equal(made.length, 4);
  const live = handsSessionOf("pebble")!;
  fake.die();
  await within(2_000, () => live.stopped !== null, "the helper to stop");
  assert.ok(made.every((t) => cleared.has(t)), "the helper stopped: the timer is gone");
  assert.equal(live.acting, false, "and a stopped helper is never acting");
} finally {
  globalThis.setTimeout = realSet;
  globalThis.clearTimeout = realClear;
}

stopAllHands("test");
endBotTurn("pebble");
setPcAccess(null);
setHandsLaunch(null);
console.log("pc-hands-glow: ok");
