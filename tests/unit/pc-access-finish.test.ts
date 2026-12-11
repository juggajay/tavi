// Access to his PC lasting the task (11 December 2026): "If it's doing something on my computer and I have to give it
// permission, I want to give permission for the whole task." When its time runs out while a request of his is still
// running for that bot, it stays open for that request only, and closes the moment it is done, or at the cap (as long
// again as he chose, 30 minutes at most). Nothing new gets in: a new message, new work, a routine, a test or another
// bot. With nothing of his running it closes on time, as before. It never opens by itself. A made-up clock; no real PC.
import "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Closed, Grant } from "../../src/hq/pc/contract.js";
import type { TurnCtx } from "../../src/brain/turn.js";

const { installPc, pcSwitch, finishTimes } = await import("../../src/hq/pc/access.js");
const { beginBotTurn, endBotTurn, botTurn, ownersOwnRequest } = await import("../../src/hq/toolbox/turns.js");
const { noteRequester } = await import("../../src/hq/turns/requester.js");
const { db } = await import("../../src/store/db.js");
const { CLOSED, NOT_HIS, FINISHING, bandWords, accessLine } = await import("../../src/hq/pc/words.js");
const { turnLines } = await import("../../src/hq/engines/standing.js");

class Time {
  time = Date.parse("2026-12-11T09:00:00Z");
  tasks: { at: number; fn: () => void; active: boolean }[] = [];
  now = () => this.time;
  later = (fn: () => void, ms: number) => { const task = { at: this.time + ms, fn, active: true }; this.tasks.push(task); return () => { task.active = false; }; };
  advance(ms: number) {
    const end = this.time + ms;
    for (;;) {
      const next = this.tasks.filter(t => t.active && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.time = Math.max(this.time, next.at); next.active = false; next.fn();
    }
    this.time = end;
  }
}
const time = new Time();
let level: "open" | "paused" = "open";
let levelChanged = () => {};
const told: [string, Closed][] = [], notices: string[] = [];
const installed = installPc({
  now: time.now, later: time.later, level: () => level, allowed: () => true, pinSet: () => true, changed() {},
  closed: (g, why) => { told.push([g.bot, why]); }, notice: (_bot, text) => { notices.push(text); }, name: (bot) => bot === "pebble" ? "Pebble" : "Tim",
  onLevel: (fn) => { levelChanged = fn; return () => { levelChanged = () => {}; }; },
  // as the gateway wires it (hq.ts)
  ownTasks: (bot) => (["chat", "work"] as const).map((lane) => botTurn(bot, lane)).filter((ctx): ctx is TurnCtx => !!ctx && !ctx.test && ownersOwnRequest(ctx)),
});
const s = pcSwitch()!;
const why = (g: Grant) => (db.prepare("SELECT closed_why FROM pc_access WHERE id = ?").get(g.id) as { closed_why: string | null }).closed_why;
const turn = (bot = "pebble", lane: "chat" | "work" = "chat", o: { own?: boolean; test?: boolean; background?: boolean } = {}) => {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, o.own ?? true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: o.test ?? false, background: o.background ?? false }, lane);
};
const open = (minutes: 15 | 60 | null = 15, bot = "pebble") => s.open({ bot, level: 3, minutes, from: "pc" });
const MIN = 60_000;

// Nothing of his running when the time is up: it closes on time, as before.
{
  const g = open();
  time.advance(15 * MIN);
  assert.equal(s.current(), null); assert.equal(why(g), "timer");
}
// A routine, a quiet look, a test turn, a message the bot was sent by another bot, and another bot's own request do not
// keep it open.
for (const [bot, o] of [["pebble", { background: true }], ["pebble", { test: true }], ["pebble", { own: false }], ["tim", {}]] as const) {
  const ctx = turn(bot, "chat", o);
  const g = open();
  time.advance(15 * MIN);
  assert.equal(s.current(), null, `${bot} ${JSON.stringify(o)}: closed on time`); assert.equal(why(g), "timer");
  endBotTurn(bot, "chat"); void ctx;
}

// His request still running when the time is up: open for that request only, closed the moment it is done.
{
  const mine = turn("pebble", "chat");
  const g = open();
  notices.length = 0;
  time.advance(15 * MIN);
  const now = s.current()!;
  assert.equal(now.id, g.id); assert.equal(now.finishing, true);
  assert.equal(s.gate(mine, 3).ok, true, "the request that was running carries on");
  const view = s.view();
  assert.equal(view.grant?.finishing, true); assert.equal(view.left, 15 * MIN, "the most it can run on");
  assert.equal(bandWords("Pebble", { until: Date.now() + view.left!, finishing: view.grant!.finishing }, Date.now()), `Pebble has access to your PC · ${FINISHING}`);
  assert.match(notices.at(-1)!, /Its time with your PC is up, so Pebble is only finishing the task it was doing\. Access closes the moment that is done\./);
  assert.match(accessLine(now.until, time.now(), true), /only to finish the task you were doing/);
  assert.match(turnLines({ id: "pebble", servers: "all" } as never, time.now()), /its time is up/);
  // nothing new gets in: new work started now, a routine, another bot
  const fresh = turn("pebble", "work");
  const refused = s.gate(fresh, 1);
  assert.equal(refused.ok, false); assert.equal(!refused.ok && refused.why, CLOSED);
  endBotTurn("pebble", "work");
  const routine = turn("pebble", "work", { background: true });
  const r2 = s.gate(routine, 1); assert.equal(!r2.ok && r2.why, NOT_HIS);
  endBotTurn("pebble", "work");
  const lines = db.prepare("SELECT words FROM pc_access_log WHERE access = ? ORDER BY id").all(g.id) as { words: string }[];
  assert.ok(lines.some(l => /kept open for that task only/.test(l.words)), "in What it did");
  assert.ok(lines.some(l => /its time is up; it was open only to finish the task already running/.test(l.words)), "the refusal is in the record");
  // still running a while later: still open
  time.advance(5 * MIN);
  assert.equal(s.current()?.id, g.id);
  // done: closed at the next look
  endBotTurn("pebble", "chat");
  time.advance(finishTimes.pollMs);
  assert.equal(s.current(), null); assert.equal(why(g), "timer"); assert.deepEqual(told.at(-1), ["pebble", "timer"]);
  // and it never opens again by itself
  const again = turn("pebble", "chat");
  time.advance(60 * MIN);
  assert.equal(s.current(), null); assert.equal(s.gate(again, 1).ok, false);
  endBotTurn("pebble", "chat");
}
// Work he asked for counts as his request too; a new message from him while it finishes does not extend it.
{
  const work = turn("pebble", "work");
  const g = open();
  time.advance(15 * MIN);
  assert.equal(s.current()?.finishing, true);
  const message = turn("pebble", "chat");
  assert.equal(s.gate(message, 1).ok, false, "a new message is not the task that was running");
  endBotTurn("pebble", "work");
  time.advance(finishTimes.pollMs);
  assert.equal(s.current(), null, "the work is done, so it closed, even with his new message running"); assert.equal(why(g), "timer");
  endBotTurn("pebble", "chat"); void work;
}
// The cap: as long again as he chose (15 more minutes for 15), 30 minutes at most, even if the task is still running.
{
  turn("pebble", "chat");
  const g = open(15);
  time.advance(15 * MIN);
  assert.equal(s.current()?.finishing, true);
  time.advance(15 * MIN - 1);
  assert.equal(s.current()?.id, g.id);
  time.advance(1);
  assert.equal(s.current(), null); assert.equal(why(g), "timer");
  const g2 = open(60);
  time.advance(60 * MIN + 30 * MIN - 1);
  assert.equal(s.current()?.id, g2.id, "an hour: 30 more minutes at most");
  time.advance(1);
  assert.equal(s.current(), null);
  endBotTurn("pebble", "chat");
}
// While finishing, his Close and the safety switch still close it at once.
{
  turn("pebble", "chat");
  const g = open();
  time.advance(15 * MIN);
  assert.equal(s.current()?.finishing, true);
  s.close("owner");
  assert.equal(why(g), "owner");
  const g2 = open();
  time.advance(15 * MIN);
  level = "paused"; levelChanged();
  assert.equal(why(g2), "safety"); level = "open";
  endBotTurn("pebble", "chat");
}
// "Until I close it" is unchanged: never finishing, open until he closes it.
{
  turn("pebble", "chat");
  const g = open(null);
  time.advance(24 * 60 * MIN);
  assert.equal(s.current()?.id, g.id); assert.equal(s.current()?.finishing, undefined);
  s.close("owner");
  endBotTurn("pebble", "chat");
}
installed.close();
console.log("PC access lasts the task of his that was running when its time ran out, and nothing more.");
