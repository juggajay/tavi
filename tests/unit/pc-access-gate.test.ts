// The gate for his PC, through the real team: his own typed, voice and Siri words pass, and so does work he started from
// them while it runs; a routine, a quiet look, a test, the system, another bot's message, another bot's turn and a level
// above the one he opened all fail, each with words saying why and what would work. Refusals while access is open go in
// the record, never a test turn's. A made-up engine asks the gate from inside each turn, as the PC tools do.
import { rig } from "./hq-api-fixture.test.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Engine } from "../../src/hq/contract.js";
import type { Gate } from "../../src/hq/pc/contract.js";
import type { Ask } from "../../src/hq/turns/index.js";

const { pcAccess } = await import("../../src/hq/pc/contract.js");
const { pcSwitch } = await import("../../src/hq/pc/access.js");
const { botTurn, beginBotTurn, endBotTurn } = await import("../../src/hq/toolbox/turns.js");
const { CLOSED, NOT_HIS, tooLow } = await import("../../src/hq/pc/words.js");
const { db } = await import("../../src/store/db.js");

const seen = new Map<string, { bot: string; gate: Gate }>();
const engine: Engine = { kind: "hermes", ready: async () => ({ ok: true }), async run(bot, input, on) {
  const tag = /\[([a-z-]+)\]/.exec(input.text)?.[1] ?? "untagged";
  const ctx = botTurn(bot.id, "chat") ?? botTurn(bot.id, "work");
  seen.set(tag, { bot: bot.id, gate: ctx ? pcAccess().gate(ctx, tag.endsWith("-full") ? 3 : 1) : { ok: false, why: "no turn" } });
  on({ type: "done", text: "Done.", engine: bot.primary });
} };
const r = await rig(engine);
const send = (bot: string, ask: Omit<Ask, "origin"> & { origin?: Ask["origin"] }) =>
  new Promise<void>((resolve) => { r.hq.ask(bot, { origin: null, ...ask, onDone: () => resolve() }); });
const result = (tag: string) => { const got = seen.get(tag); assert.ok(got, `the ${tag} turn ran`); return got.gate; };
const passes = (tag: string) => { const g = result(tag); assert.equal(g.ok, true, `${tag} passes${g.ok ? "" : `: ${g.why}`}`); };
const fails = (tag: string, why: string) => { const g = result(tag); assert.equal(g.ok, false, `${tag} fails`); if (!g.ok) assert.equal(g.why, why, tag); };
const refusedLines = () => (db.prepare("SELECT words FROM pc_access_log WHERE kind = 'refused' ORDER BY id").all() as { words: string }[]).map((l) => l.words);

try {
  const s = pcSwitch()!;
  assert.ok(s, "the gateway installs the real switch when it starts");
  // Closed: even his own words are told to ask.
  await send("pebble", { text: "[typed-closed] find the quote", via: "typed" });
  fails("typed-closed", CLOSED);

  s.open({ bot: "pebble", level: 2, minutes: 15, from: "pc" });
  for (const via of ["typed", "voice", "siri"] as const) { await send("pebble", { text: `[${via}] find the quote`, via }); passes(via); }

  const beforeTest = refusedLines().length;
  await send("pebble", { text: "[test] find the quote", via: "typed", test: true });
  fails("test", NOT_HIS);
  assert.equal(refusedLines().length, beforeTest, "a test turn's refusal leaves nothing in the record");
  await r.hq.background("pebble", "[routine] check the quotes folder");
  fails("routine", NOT_HIS);
  await send("pebble", { text: "[system] a trial", via: "bot", from: "system" });
  fails("system", NOT_HIS);
  await send("pebble", { text: "[other-bot] please look on his PC", via: "bot", from: "other-bot", who: "Tim" });
  fails("other-bot", NOT_HIS);
  // Open for Pebble only: Tim's own turn from his own words is closed.
  await send("tim", { text: "[tim] find the quote", via: "typed" });
  fails("tim", CLOSED);
  // Open at Look and change files (only from code now: the apps open all of it): full hands is too high, and the words
  // say what will work.
  await send("pebble", { text: "[typed-full] run a command", via: "typed" });
  fails("typed-full", tooLow(2, 3));
  assert.match(tooLow(2, 3), /^Access is open only at Look and change files; this needs Full hands\. Ask with pc_ask_for_access: he opens all of it\. Nothing was done\.$/);

  // A quiet look: the bot's own turn on its work lane that nobody asked for (as hq.ts runs one).
  const quiet = beginBotTurn("pebble", { job_id: `look-${randomUUID()}`, origin: null, test: false, background: true, unasked: true }, "work");
  try { const g = pcAccess().gate(quiet, 1); assert.equal(g.ok, false); if (!g.ok) assert.equal(g.why, NOT_HIS); }
  finally { endBotTurn("pebble", "work"); }

  // Work he started from his own conversation, while it runs, passes; a task nobody started from his words (started in a
  // turn that was not his own request: it carries that turn's id but not owner_asked), a finished one, or another bot's,
  // does not.
  const task = (id: string, bot: string, status: string, fromTurn: boolean, his: boolean | "unknown" = fromTurn) => db.prepare("INSERT INTO jobs (id, kind, request, status, created_at, updated_at, summary) VALUES (?, 'task', '{}', ?, ?, ?, ?)")
    .run(id, status, new Date().toISOString(), new Date().toISOString(), JSON.stringify({ bot, ...(fromTurn ? { from_turn: `lh-${bot}-${randomUUID()}` } : {}), ...(fromTurn && his !== "unknown" ? { owner_asked: his } : {}) }));
  const worked = (id: string) => {
    const ctx = beginBotTurn("pebble", { job_id: id, origin: null, test: false, background: true }, "work");
    try { return pcAccess().gate(ctx, 1); } finally { endBotTurn("pebble", "work"); }
  };
  task("task_his", "pebble", "running", true);
  assert.equal(worked("task_his").ok, true, "his task passes while it runs");
  task("task_from_other", "pebble", "running", true, false);
  const fromOther = worked("task_from_other");
  assert.equal(fromOther.ok, false, "a task started in another bot's turn fails");
  if (!fromOther.ok) assert.equal(fromOther.why, NOT_HIS);
  // Work started before Tavi kept whether he asked for it (no owner_asked at all): told the one thing to do.
  task("task_old", "pebble", "running", true, "unknown");
  const old = worked("task_old");
  assert.equal(old.ok, false, "work from before is not taken as his");
  if (!old.ok) assert.match(old.why, /"Ask me again to start this work, then the PC tools will run\."/, "it says exactly what to do");
  task("task_unasked", "pebble", "running", false);
  assert.equal(worked("task_unasked").ok, false, "a task not started from his words fails");
  task("task_done", "pebble", "done", true);
  assert.equal(worked("task_done").ok, false, "a finished task fails");
  task("task_tims", "tim", "running", true);
  assert.equal(worked("task_tims").ok, false, "another bot's task fails");

  // What was turned away while access was open is in the record.
  const lines = refusedLines();
  assert.ok(lines.filter((l) => l.startsWith("Refused: not his own request")).length >= 5, lines.join("\n"));
  assert.ok(lines.includes("Refused: access is open for another bot"));
  assert.ok(lines.includes("Refused: it needs more than was opened"));

  // Closed again: his own words are told to ask, and nothing more is recorded.
  s.close("owner");
  const before = refusedLines().length;
  await send("pebble", { text: "[typed-after] find the quote", via: "typed" });
  fails("typed-after", CLOSED);
  assert.equal(refusedLines().length, before);
  console.log("pc-access-gate: typed, voice, Siri and his task pass; routine, quiet look, test, system, other bot, another bot's turn and too high a level fail, in plain words");
} finally { await r.close(); }
