// The switch for his PC, on its own with a made-up clock: every way access closes (his tap, the bot, the timer, the time
// checked on every call, a restart, the safety switch, opening for another bot, the bot leaving), each told to whatever
// is running; a bot's ask and how it ends; the hands and handing back; the record written before acting; and a test
// turn that writes nothing. No real PC, no network.
import "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Closed, Grant } from "../../src/hq/pc/contract.js";

const { installPc, pcSwitch, askTimes } = await import("../../src/hq/pc/access.js");
const { pcAccess, pcEvents } = await import("../../src/hq/pc/contract.js");
const { beginBotTurn, endBotTurn } = await import("../../src/hq/toolbox/turns.js");
const { noteRequester } = await import("../../src/hq/turns/requester.js");
const { toolsFor } = await import("../../src/hq/toolbox/tools.js");
const { db } = await import("../../src/store/db.js");
const { CLOSED } = await import("../../src/hq/pc/words.js");

class Time {
  time = Date.parse("2026-12-08T09:00:00Z");
  tasks: { at: number; fn: () => void; active: boolean }[] = [];
  now = () => this.time;
  later = (fn: () => void, ms: number) => { const task = { at: this.time + ms, fn, active: true }; this.tasks.push(task); return () => { task.active = false; }; };
  advance(ms: number) { this.time += ms; for (const task of [...this.tasks]) if (task.active && task.at <= this.time) { task.active = false; task.fn(); } }
}
const time = new Time();
let level: "open" | "paused" | "walled" | "killed" = "open";
let levelChanged = () => {};
const allowed = new Set(["pebble", "tim"]), told: [string, Closed][] = [], notices: string[] = [];
let changes = 0;
const install = () => installPc({
  now: time.now, later: time.later, level: () => level, allowed: (bot) => allowed.has(bot), pinSet: () => true,
  changed: () => { changes++; }, closed: (g, why) => { told.push([g.bot, why]); }, notice: (_bot, text) => { notices.push(text); },
  name: (bot) => bot === "pebble" ? "Pebble" : "Tim",
  onLevel: (fn) => { levelChanged = fn; return () => { levelChanged = () => {}; }; },
});
const why = (g: Grant) => (db.prepare("SELECT closed_why FROM pc_access WHERE id = ?").get(g.id) as { closed_why: string | null } | undefined)?.closed_why;
function ownTurn(bot = "pebble", lane: "chat" | "work" = "chat", test = false) {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, true);
  return beginBotTurn(bot, { job_id: job, origin: null, test, background: false }, lane);
}
type Reply = { isError?: boolean; content: { text: string }[] };
const status = (r: Reply) => (JSON.parse(r.content[0].text) as { status: string }).status;
const call = (ctx: ReturnType<typeof ownTurn>, name: string, args: Record<string, unknown>) =>
  toolsFor(ctx, "pc").find((t) => t.name === name)!.handler(args, {}) as Promise<Reply>;

// Before the gateway installs the switch, everything refuses: access is closed.
{
  const ctx = ownTurn();
  const g = pcAccess().gate(ctx, 1);
  assert.equal(g.ok, false); assert.equal(pcAccess().current(), null);
  endBotTurn("pebble");
}

let installed = install();
const s = pcSwitch()!;
assert.equal(pcAccess(), s, "the real switch is installed");
const stopped: [string, Closed][] = [];
const off = s.onClose((g, w) => stopped.push([g.bot, w]));
const open = (bot = "pebble", minutes: 15 | 60 | null = 15, lvl: 1 | 2 | 3 = 1) => s.open({ bot, level: lvl, minutes, from: "pc" });
const closesAs = (g: Grant, expected: Closed) => {
  assert.notEqual(s.current()?.id, g.id, `${expected}: closed`);
  assert.equal(why(g), expected, `${expected}: recorded`);
  assert.deepEqual(stopped.at(-1), [g.bot, expected], `${expected}: whatever is running is told`);
  assert.deepEqual(told.at(-1), [g.bot, expected], `${expected}: he and the safety switch are told`);
};

// His tap.
{ const g = open(); s.close("owner"); closesAs(g, "owner"); }
// The bot closes it (pc_access close), on its own turn; a test turn changes nothing.
{
  const g = open();
  const test = ownTurn("pebble", "chat", true);
  assert.match(status(await call(test, "pc_access", { close: true })), /^\(test run: nothing was changed\)/);
  endBotTurn("pebble");
  assert.equal(s.current()?.id, g.id);
  const ctx = ownTurn();
  // A level below all of it is possible only from code; the words then say how much.
  assert.match(status(await call(ctx, "pc_access", {})), /^Access to his PC is open for you, 15 min left: only Look\./);
  assert.match(status(await call(ctx, "pc_access", { close: true })), /^Closed\./);
  endBotTurn("pebble");
  closesAs(g, "bot");
}
// The timer.
{ const g = open("pebble", 15); time.advance(15 * 60_000); closesAs(g, "timer"); }
// The time is also checked on every call, even if the timer has not fired.
{
  const g = open("pebble", 60);
  time.time += 60 * 60_000;
  const ctx = ownTurn();
  const gate = s.gate(ctx, 1);
  endBotTurn("pebble");
  assert.equal(gate.ok, false); if (!gate.ok) assert.equal(gate.why, CLOSED);
  closesAs(g, "timer");
}
// Until he closes it: no timer at all.
{ const g = open("pebble", null); time.advance(24 * 3600_000); assert.equal(s.current()?.id, g.id); s.close("owner"); }
// The safety switch leaving open, told by the guard's events; and found on the next call if the event is missed.
{
  const g = open(); level = "paused"; levelChanged(); closesAs(g, "safety"); level = "open";
  const h = open(); level = "walled"; assert.equal(s.current(), null); closesAs(h, "safety"); level = "open";
  assert.throws(() => { level = "killed"; open(); }, /safety switch is on/); level = "open";
}
// Opening for another bot (or again) replaces what was open: one bot at a time.
{ const g = open("pebble"); const t = open("tim"); closesAs(g, "replaced"); assert.equal(s.current()?.id, t.id); s.close("owner"); }
// The bot leaving the team, or losing its PC tools.
{ const g = open("tim"); allowed.delete("tim"); s.check(); closesAs(g, "bot-gone"); assert.throws(() => open("tim"), /Choose a bot with the PC tools/); allowed.add("tim"); }
// A restart: the gateway stopping closes it, and the next start begins closed, closing anything the record left open.
{
  const g = open();
  installed.close();
  assert.equal(why(g), "restart"); assert.deepEqual(stopped.at(-1), ["pebble", "restart"]);
  assert.equal(pcSwitch(), null); assert.equal(pcAccess().current(), null);
  const ctx = ownTurn(); assert.equal(pcAccess().gate(ctx, 1).ok, false); endBotTurn("pebble");
  // A crash: the record still says open.
  db.prepare("INSERT INTO pc_access (id, bot, level, opened_at, until, opened_from) VALUES ('acc_00000000000000ff', 'pebble', 3, ?, NULL, 'phone')").run(new Date(time.now()).toISOString());
  db.prepare("INSERT INTO pc_access_log (access, ts, bot, job, tool, kind, words, state) VALUES ('acc_00000000000000ff', ?, 'pebble', NULL, 'pc_run', 'run', 'Ran in Documents: dir', 'running')").run(new Date(time.now()).toISOString());
  installed = install();
  assert.equal(pcSwitch()!.current(), null, "nothing is read back from the record as access");
  assert.equal((db.prepare("SELECT closed_why FROM pc_access WHERE id = 'acc_00000000000000ff'").get() as { closed_why: string }).closed_why, "restart");
  assert.equal((db.prepare("SELECT state FROM pc_access_log WHERE access = 'acc_00000000000000ff'").get() as { state: string }).state, "failed");
}
off();
const s2 = pcSwitch()!;

// The record: a line before acting, finished after; a test turn writes nothing.
{
  const g = s2.open({ bot: "pebble", level: 2, minutes: 15, from: "phone" });
  const ctx = ownTurn();
  const line = s2.note(g, ctx, "pc_read", "look", "Read Quote v2.docx (Documents)");
  const row = () => db.prepare("SELECT * FROM pc_access_log WHERE access = ? ORDER BY id DESC LIMIT 1").get(g.id) as { state: string; words: string; kind: string; job: string; ms: number | null };
  assert.equal(row().state, "running", "written before acting");
  assert.equal(row().job, ctx.turn.job_id);
  time.advance(1200); line.done(true);
  assert.deepEqual([row().state, row().ms], ["done", 1200]);
  s2.note(g, ctx, "pc_write", "change", "Wrote notes.txt (Desktop)").done(false, "Could not write notes.txt: the disk is full");
  assert.deepEqual([row().state, row().words], ["failed", "Could not write notes.txt: the disk is full"]);
  endBotTurn("pebble");
  const test = ownTurn("pebble", "chat", true);
  const count = () => (db.prepare("SELECT count(*) n FROM pc_access_log").get() as { n: number }).n, before = count();
  s2.note(g, test, "pc_read", "look", "Read secret.txt").done(true);
  assert.equal(count(), before, "a test turn writes nothing");
  endBotTurn("pebble");
  assert.equal(s2.view().recorded, 2);
  assert.equal(s2.view().grant?.from, "phone");
  s2.close("owner");
}

// A bot's ask: shown until he opens access, says no, two minutes pass, or its request ends.
askTimes.pollMs = 20;
// The ask's own watch does not hold the process open (in the app the server does): this does, while asks wait here.
const keepAlive = setInterval(() => {}, 1000);
{
  // Not on a request he made himself.
  const routine = beginBotTurn("pebble", { job_id: `routine-${randomUUID()}`, origin: null, test: false, background: true });
  assert.equal((await call(routine, "pc_ask_for_access", { level: 1, why: "look" })).isError, true);
  endBotTurn("pebble");
  assert.equal(s2.asked, null);

  // He says no. A level from the bot is still accepted (for bots that send one) and changes nothing: all of it.
  let ctx = ownTurn();
  let waiting = call(ctx, "pc_ask_for_access", { level: 2, minutes: 60, why: "to tidy the quotes folder" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual({ ...s2.asked!, id: "", at: 0 }, { id: "", bot: "pebble", level: 3, minutes: 60, why: "to tidy the quotes folder", at: 0 });
  assert.equal(notices.at(-1), "Pebble asks to use your PC for an hour: to tidy the quotes folder");
  assert.equal(s2.decline(), true);
  let answer = await waiting;
  assert.equal(answer.isError, true); assert.match(status(answer), /^He said no/);
  assert.equal(s2.asked, null); assert.equal(s2.current(), null);

  // He opens it (as both apps do: all of it), for the time he chose.
  waiting = call(ctx, "pc_ask_for_access", { why: "to find last week's quote" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(s2.view().asked?.minutes, 15, "15 minutes unless the bot says otherwise");
  assert.equal(notices.at(-1), "Pebble asks to use your PC for 15 minutes: to find last week's quote");
  s2.open({ bot: "pebble", level: 3, minutes: 60, from: "pc" });
  answer = await waiting;
  assert.equal(answer.isError, false);
  assert.equal(status(answer), "He opened access for you, 60 min left: all of it (files, commands, his screen, mouse and keyboard). Carry on with what he asked.");
  // Already open: no ask.
  assert.match(status(await call(ctx, "pc_ask_for_access", { level: 1, why: "again" })), /^Access is already open for you, 60 min left: all of it/);
  s2.close("owner");
  // Open lower than all of it (only from code): the words say so.
  waiting = call(ctx, "pc_ask_for_access", { why: "to run a command" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  s2.open({ bot: "pebble", level: 2, minutes: 15, from: "pc" });
  assert.match(status(await waiting), /^He opened access for you, 15 min left: only Look and change files\. Do only what that allows/);
  s2.close("owner");

  // Two minutes pass.
  waiting = call(ctx, "pc_ask_for_access", { level: 1, why: "to find a photo" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  time.advance(120_000);
  assert.match(status(await waiting), /^He did not answer within two minutes/);
  assert.equal(s2.asked, null);

  // The request ends while it waits.
  waiting = call(ctx, "pc_ask_for_access", { level: 1, why: "to find a photo" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  endBotTurn("pebble");
  assert.match(status(await waiting), /^This request ended before he answered/);
  assert.equal(s2.asked, null);

  // The safety switch while it waits.
  ctx = ownTurn();
  waiting = call(ctx, "pc_ask_for_access", { level: 1, why: "to find a photo" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  level = "paused";
  assert.match(status(await waiting), /^The safety switch was used/);
  level = "open";
  endBotTurn("pebble");
}
clearInterval(keepAlive);

// The hands: he takes the mouse and keyboard, the band offers Hand back; his tap (or his next own message) gives it back.
{
  const handedBack: unknown[] = [];
  const listen = (e: unknown) => handedBack.push(e);
  pcEvents.on("hand-back", listen);
  s2.open({ bot: "pebble", level: 3, minutes: 15, from: "pc" });
  pcEvents.emit("hands", { bot: "tim", driving: true, ownerHasControl: true, locked: false });
  assert.equal(s2.hands.ownerHasControl, false, "another bot's report is not this access's");
  pcEvents.emit("hands", { bot: "pebble", driving: true, ownerHasControl: true, locked: false });
  assert.deepEqual(s2.view().hands, { driving: true, ownerHasControl: true, locked: false });
  assert.match(notices.at(-1)!, /^You took the mouse and keyboard, so Pebble stopped\. Tap Hand back/);
  assert.equal(s2.handBack("tim"), false);
  assert.equal(s2.handBack(), true);
  assert.deepEqual(handedBack, [{ bot: "pebble" }]);
  assert.equal(s2.view().hands.ownerHasControl, false);
  assert.equal(s2.handBack(), false, "nothing to hand back now");
  s2.close("owner");
  assert.deepEqual(s2.view().hands, { driving: false, ownerHasControl: false, locked: false }, "closing clears the hands");
  pcEvents.off("hand-back", listen);
}
assert.ok(changes > 10, "both apps were told of each change");
installed.close();
console.log("pc-access-switch: every way access closes, the ask, the hands and the record pass");
