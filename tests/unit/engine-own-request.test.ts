// One yes per task, part one (11 December 2026): "When I ask Pebble to do something there's too many things in the way."
// With the default (commands.ask_each_time off), a command the engine asks about on a bot's own computer runs at once in
// his own request: his conversation (typed or on a call) and work he asked for. No card, no notice, nothing said; each
// answer is in the record with why and the engine's reason. Everything else is as before: words the app wrote for him
// still bring a card, work he did not ask for, a routine, another bot's message, a practice turn and a closed safety
// switch are still refused, a question with no name still gets a card. The setting both ways, and who may change it.
import "../isolate.js";
import { messageOf, sentWords } from "../fake-hermes.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { listBots, getBot } from "../../src/hq/bots.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { getSettings, updateSettings } from "../../src/store/settings.js";
import { engineQuestion } from "../../src/hq/engines/approvals.js";
import { alwaysAsks, plainCommand } from "../../src/hq/engines/plain-command.js";
import { noteRequester, forgetRequester } from "../../src/hq/turns/requester.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { createJob, startJob } from "../../src/store/jobs.js";
import { newTurnCtx } from "../../src/brain/turn.js";
import { commandSettingsTools } from "../../src/hq/toolbox/commandSettings.js";
import { standingFor } from "../../src/hq/engines/standing.js";
import type { Item } from "../../src/shared/protocol.js";

const r = await rig();
const bot = listBots()[0];
const cards: Item[] = [];
const shown = (event: { item: Item }) => { if (event.item.kind === "engine_approval") cards.push(event.item); };
bus.on("item", shown);
const answered = () => r.gateway.requests.filter(q => q.path.endsWith("/approval"));
const answers = () => (db.prepare("SELECT actor, detail FROM audit_log WHERE event = 'engine.answer' ORDER BY rowid").all() as { actor: string; detail: string }[]).map(a => ({ actor: a.actor, ...JSON.parse(a.detail) }));
const notices = () => (db.prepare("SELECT COUNT(*) AS n FROM notifications WHERE source LIKE 'command:%'").get() as { n: number }).n;
const idle = () => until(() => r.hq.turns.live(bot.id).state === "idle");
try {
  assert.equal(getSettings()["commands.ask_each_time"], false, "the default: his own requests need no card");
  for (const b of listBots()) await r.hq.ensure(b);
  await until(() => db.prepare("SELECT value FROM settings WHERE key='team:restart-needed'").get()?.value === "no");

  // His own typed words, and his words on a call: both commands of the turn run, by their own names, with no card.
  for (const via of ["typed", "voice"] as const) {
    r.gateway.options.approval = "wait"; r.gateway.options.approvalCount = 2;
    const before = cards.length, sent = answered().length, pushed = notices(), recorded = answers().length;
    r.hq.ask(bot.id, { text: "Clean up your draft files", via, origin: null });
    await until(() => answered().length >= sent + 2); await idle();
    assert.equal(cards.length, before, `${via}: no card`); assert.equal(notices(), pushed, `${via}: no notice, nothing said on a call`);
    assert.deepEqual(answered().slice(sent).map(q => q.body.choice), ["once", "once"]);
    assert.deepEqual(answered().slice(sent).map(q => String(q.body.request_id).replace(/^ask-run-\d+/, "")), ["", "-2"], "each by its own name");
    const mine = answers().slice(recorded);
    assert.equal(mine.length, 2);
    for (const a of mine) {
      assert.equal(a.actor, "system"); assert.equal(a.choice, "once"); assert.equal(a.who, "automatic"); assert.equal(a.why, "his own request");
      assert.equal(a.scope, "his conversation"); assert.equal(a.status, 200);
      // the engine's flagged reason and the command, as the engine gave them, and the plain sentence
      assert.match(a.description, /removes the bot's draft files/); assert.equal(a.pattern, "draft"); assert.match(a.command, /sweep-draft/);
      assert.equal(a.plain, `${bot.name} wants to delete some of its own working files.`);
    }
    assert.equal(r.hq.turns.live(bot.id).state, "idle");
  }
  r.gateway.options.approvalCount = undefined;

  // Words the app wrote for him (a tap, a button): still his conversation's card, as before.
  {
    const before = cards.length; r.gateway.options.approval = "wait";
    r.hq.ask(bot.id, { text: "Show the sketch", via: "typed", origin: null, byApp: true });
    await until(() => cards.length > before);
    const card = cards.at(-1)! as Extract<Item, { kind: "engine_approval" }>;
    assert.equal(card.payload.request, true); assert.equal(card.payload.plain, `${bot.name} wants to delete some of its own working files.`);
    assert.equal((await r.request(`/engine-approvals/${card.id}`, "POST", { choice: "deny" }, false, { origin: r.base })).status, 200);
    await idle();
  }
  // Not his own request: refused at once, no card, as before (the reason in the record).
  for (const [extra, why] of [[{ test: true }, "a practice turn"], [{ via: "routine" as const }, "a routine or other background turn"],
    [{ from: "other-bot" as const, via: "bot" as const }, "not his own request (another bot, the system or a routine)"]] as const) {
    const before = cards.length, sent = answered().length; r.gateway.options.approval = "wait";
    r.hq.ask(bot.id, { text: "Check draft files", via: "typed", origin: null, ...extra });
    await until(() => answered().length > sent); await idle();
    assert.equal(cards.length, before); assert.equal(answered().at(-1)!.body.choice, "deny"); assert.equal(answers().at(-1)!.why, why);
  }

  // Work he asked for (start_work keeps owner_asked): no card, and the job is told so up front. Work he did not start
  // himself is still refused, with no card.
  const work = (title: string, summary: Record<string, unknown>) => {
    const id = createJob("task", title, title);
    db.prepare("UPDATE jobs SET summary = ? WHERE id = ?").run(JSON.stringify(summary), id);
    return { id, done: r.hq.work(bot.id, { id, title, brief: title, origin: null }) };
  };
  {
    r.gateway.options.approval = "wait"; r.gateway.options.approvalCount = 3;
    const before = cards.length, sent = answered().length, pushed = notices();
    const mine = work("Make the club newsletter PDF", { owner_asked: true });
    await mine.done;
    assert.equal(cards.length, before); assert.equal(notices(), pushed);
    assert.deepEqual(answered().slice(sent).map(q => q.body.choice), ["once", "once", "once"]);
    assert.deepEqual(answers().slice(-3).map(a => [a.why, a.scope]), Array(3).fill(["his own request", "a job he asked for"]));
    const told = r.gateway.requests.filter(q => q.path.endsWith("/chat/stream") && messageOf(q.body).startsWith("Make the club newsletter PDF")).at(-1)!;
    assert.match(sentWords(told.body), /He asked for this job, so a command on your own computer needs no permission: do the work, then check it\./);
    await idle();
    r.gateway.options.approvalCount = 1;
    const sentOther = answered().length;
    const other = work("Tidy the shared folder", { owner_asked: false });
    await other.done;
    assert.equal(cards.length, before); assert.equal(answered().length, sentOther + 1); assert.equal(answered().at(-1)!.body.choice, "deny");
    assert.equal(answers().at(-1)!.why, "work he did not start himself (a routine, another bot or the system)");
    r.gateway.options.approvalCount = undefined;
    await idle();
  }

  // Straight from the engine's side: a closed safety switch still refuses; a question with no name still gets a card;
  // a turn that is no longer his own request is refused.
  {
    const sentHere: string[] = []; let open = true;
    const ask = (id: string, description = "recursive delete", pattern = "recursive delete") => engineQuestion(bot, "chat", "run-own", { id, command: "rm -rf build", description, pattern_key: pattern },
      () => open, async choice => { sentHere.push(choice); return 200; }, () => {}, async () => 200);
    const turnId = "lh-made-up-own-request";
    noteRequester(turnId, true); beginBotTurn(bot.id, { job_id: turnId, origin: null, test: false, background: false }, "chat");
    await ask("q-1"); assert.deepEqual(sentHere, ["once"]); assert.equal(answers().at(-1)!.why, "his own request");
    assert.equal(answers().at(-1)!.plain, `${bot.name} wants to delete some of its own working files.`);
    open = false; await ask("q-2"); assert.equal(sentHere.at(-1), "deny"); assert.equal(answers().at(-1)!.why, "the safety switch is not open"); open = true;
    const before = cards.length; await ask(""); assert.equal(cards.length, before + 1, "a question with no name gets a card");
    const card = cards.at(-1)! as Extract<Item, { kind: "engine_approval" }>;
    await r.request(`/engine-approvals/${card.id}`, "POST", { choice: "deny" }, false, { origin: r.base });
    // the kinds that always ask, even on his own request: a security scan's finding, a forced push, and a command the
    // engine's check could not read to the end (alone, or joined to another finding with "; " as the engine sends it)
    const long = "command too complex to scan fully; review before running";
    for (const [id, reason, pattern] of [["q-scan", "Security scan: look-alike address", "Security scan: look-alike address"],
      ["q-push", "git force push (rewrites remote history)", "git force push (rewrites remote history)"],
      ["q-long", long, long], ["q-long-too", `recursive delete; ${long}`, "recursive delete"]] as const) {
      const had = cards.length, sentBefore = sentHere.length; await ask(id, reason, pattern);
      assert.equal(cards.length, had + 1, `${reason}: a card`); assert.equal(sentHere.length, sentBefore, "nothing answered for him");
      const card = cards.at(-1)! as Extract<Item, { kind: "engine_approval" }>;
      if (id.startsWith("q-long")) assert.equal(card.payload.plain, `${bot.name} wants to run a command on its own computer that its safety check couldn't read all the way through.`);
      await r.request(`/engine-approvals/${card.id}`, "POST", { choice: "deny" }, false, { origin: r.base });
    }
    assert.equal(alwaysAsks("recursive delete", "recursive delete"), false); assert.equal(alwaysAsks("script execution via -e/-c flag"), false);
    assert.equal(alwaysAsks(long), true); assert.equal(alwaysAsks(`recursive delete; ${long}`, "recursive delete"), true);
    assert.equal(alwaysAsks("Command too complex to scan fully"), true, "matched loosely");
    forgetRequester(turnId); await ask("q-3"); assert.equal(sentHere.at(-1), "deny");
    assert.equal(answers().at(-1)!.why, "not his own request (another bot, the system or a routine)");
    endBotTurn(bot.id, "chat");
  }

  // The plain sentences: from the engine's reason, never the command; a sensible fallback.
  for (const [reason, says] of [
    ["recursive delete", "delete some of its own working files"], ["script execution via -e/-c flag", "run a short script on its own computer"],
    ["shell command via -c/-lc flag", "run a short script on its own computer"], ["pipe remote content to shell", "run a script straight from the internet on its own computer"],
    ["git reset --hard (destroys uncommitted changes)", "throw away unsaved changes in a project on its own computer"], ["SQL DELETE without WHERE", "delete saved data in a database on its own computer"],
    ["stop/disable system service", "stop a service on its own computer"], ["kill hermes/gateway process (self-termination)", "stop programs running on its own computer"],
    ["world/other-writable permissions", "change who can open some files on its own computer"], ["overwrite system config", "change a system setting on its own computer"],
    ["delete in root path", "delete files from the main folders of its own computer"], ["format filesystem", "wipe or copy a whole disk on its own computer"],
    ["Security scan: hidden characters", "run a command its safety check flagged on its own computer"], ["something new", "run a command on its own computer that needs your OK"],
    ["command too complex to scan fully; review before running", "run a command on its own computer that its safety check couldn't read all the way through"],
    ["recursive delete; command too complex to scan fully; review before running", "run a command on its own computer that its safety check couldn't read all the way through"],
  ] as const) assert.equal(plainCommand("Pebble", reason), `Pebble wants to ${says}.`, reason);
  assert.equal(plainCommand("", "recursive delete"), "The bot wants to delete some of its own working files.");

  // The setting, changed by asking a bot (command_settings). On whenever he asks; off again only on his own request.
  {
    const own = (extra: Partial<ReturnType<typeof newTurnCtx>> = {}) => {
      const ctx = newTurnCtx(); ctx.bot = bot.id; ctx.turn.job_id = `lh-made-up-${Math.random()}`; noteRequester(ctx.turn.job_id, true); Object.assign(ctx, extra); return ctx;
    };
    const call = async (ctx: ReturnType<typeof newTurnCtx>, args: Record<string, unknown>) => JSON.parse(((await commandSettingsTools(ctx)[0].handler(args as never, {})) as { content: { text: string }[] }).content[0].text);
    assert.deepEqual(await call(own(), {}), { ask_each_time: false });
    // a practice run changes nothing
    const practice = own(); practice.test = true;
    assert.match((await call(practice, { ask_each_time: true })).note, /Test run/); assert.equal(getSettings()["commands.ask_each_time"], false);
    // on: from his own request, and also from a routine (stricter is never a risk)
    const routine = newTurnCtx(true); routine.bot = bot.id;
    assert.equal((await call(routine, { ask_each_time: true })).ask_each_time, true);
    const changes = () => (db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event = 'settings.changed' AND detail LIKE '%commands.ask_each_time%'").get() as { n: number }).n;
    assert.ok(changes() >= 1, "audited as a settings change");
    // the bots' standing words follow it
    assert.match(standingFor(getBot(bot.id)!, true), /He has asked to be asked each time/);
    // with it on, his own request brings the card back
    {
      const before = cards.length; r.gateway.options.approval = "wait"; r.gateway.options.approvalCount = 1;
      r.hq.ask(bot.id, { text: "Clean up your draft files", via: "typed", origin: null });
      await until(() => cards.length > before);
      await r.request(`/engine-approvals/${cards.at(-1)!.id}`, "POST", { choice: "once" }, false, { origin: r.base }); await idle();
      r.gateway.options.approvalCount = undefined;
    }
    // off: never from a routine, a quiet look, another bot's message, a turn that read outside words, or words the
    // system wrote; only his own request
    const fromBot = newTurnCtx(); fromBot.bot = bot.id; fromBot.turn.job_id = "lh-made-up-bot"; noteRequester(fromBot.turn.job_id, false);
    const read = own(); read.external.add("the web");
    const quiet = own({ unasked: true });
    for (const ctx of [routine, fromBot, read, quiet]) {
      const said = await call(ctx, { ask_each_time: false });
      assert.match(said.error, /Only the owner's own request can stop the asking/); assert.equal(getSettings()["commands.ask_each_time"], true);
    }
    assert.equal((await call(own(), { ask_each_time: false })).ask_each_time, false);
    assert.match(standingFor(getBot(bot.id)!, true), /On his own request \(his own conversation, or work he asked for with start_work\), a command on your own computer needs no permission: simply do the work, then check it\./);
    // the phone cannot change it at all; the PC can
    assert.throws(() => updateSettings({ "commands.ask_each_time": true }, "remote"));
    updateSettings({ "commands.ask_each_time": true }, "local"); updateSettings({ "commands.ask_each_time": false }, "local");
  }
  // a bot with a computer is told to leave clean-up deletes out of other commands
  const withComputer = listBots().find(b => b.computer) ?? bot;
  assert.equal(standingFor(withComputer, true).includes("never tuck a clean-up delete into another command"), !!withComputer.computer);
  console.log("His own requests run commands on the bot's own computer with no card; everything else as before; the setting both ways.");
} finally { bus.off("item", shown); await r.close(); }
