import "../isolate.js";
import assert from "node:assert/strict";
import { rig, until } from "./hq-api-fixture.test.js";
import { db } from "../../src/store/db.js";
import { getBot } from "../../src/hq/bots.js";
import type { Engine } from "../../src/hq/contract.js";

// Found 15 December 2026: after Windows restarted itself, the address the bots' space reaches the PC by was not there
// yet when Tavi started. It said so once and never looked again, so no bot could start for three days, and every
// request was told "I've asked it to start". Here the address comes only once the safety switch has been asked to start
// the space (the case where it cannot come by itself): Tavi must keep looking, ask for the space, tell him the truth
// meanwhile, and when the address comes open the toolbox and start the bots exactly as a start would, once.
let spaceAsked = false, allow = false, looks = 0, rigged = false;
const address = () => { looks++; return spaceAsked && allow ? "127.0.0.1" : null; };
// The made-up engine is up for a bot once its settings have been written, as the real one is only after its set-up.
let up = (_bot: string) => false;
const engine: Engine = { kind: "hermes",
  ready: async (bot) => !rigged || up(bot.id) ? { ok: true } : { ok: false, reason: "engine_down", why: "The team's engine is not answering." },
  run: async (bot, _input, on) => on(up(bot.id) ? { type: "done", text: "Here and ready.", engine: bot.primary } : { type: "failed", reason: "engine_down", message: "" }) };
const r = await rig(engine, { toolboxHost: undefined, linkLookup: { address, everyMs: 10, askEveryMs: 200 } }, 1,
  (method, route) => { if (method === "POST" && route === "/space/start") spaceAsked = true; return undefined; });
rigged = true;
up = (id) => r.files.has(`/bots/${id}/file/config.yaml`);
const audits = (event: string) => (db.prepare("SELECT detail FROM audit_log WHERE event = ?").all(event) as { detail: string }[]).map((a) => JSON.parse(a.detail));
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const machinery = /engine|linux|wsl|toolbox|model|hermes|asked it to start/i;
try {
  const name = getBot("pebble")!.name;
  // At the start: no address, so no toolbox, and that is on the record.
  assert.equal((await r.request("/state")).data.toolbox, "off");
  assert.equal(r.hq.trialState().toolboxAddress, null);
  assert.deepEqual(audits("team.link_missing").map((a) => a.why), ["missing"]);

  // While it waits, a request is told the truth in plain words: not ready yet, still being started; never that a start
  // was asked for, and nothing about the machinery.
  const waiting = await r.hq.answer("Are you there?", { via: "typed", origin: { kind: "voice" }, test: true });
  assert.equal(waiting.ok, false); assert.equal(waiting.failed, "engine_down");
  assert.match(waiting.text, new RegExp(`^${name} isn't ready yet\\. (The PC restarted, and )?I'm still starting the bots\\. Try again in a minute\\.$`));
  assert.doesNotMatch(waiting.text, machinery);
  // The bot's own state on both apps says the same, as starting.
  const state = await r.hq.engineState(getBot("pebble")!);
  assert.equal(state.status, "starting"); assert.equal(state.why, waiting.text);

  // Still missing, so the switch is asked to start the space, as any start asks.
  await until(() => spaceAsked, 3000);
  assert.equal(r.hq.trialState().toolboxAddress, null, "asked while the address was still missing");
  assert.ok(looks > 3, "it went on looking");

  // The address comes: the toolbox opens and every bot is set up as at a start, with the toolbox's address in its
  // settings, the same as if it had been there all along.
  allow = true;
  await until(() => r.hq.trialState().toolboxAddress !== null, 3000);
  const toolbox = r.hq.trialState().toolboxAddress!;
  assert.match(toolbox, /^http:\/\/127\.0\.0\.1:\d+$/);
  await until(() => up("pebble") && up("tim"), 10_000);
  for (const id of ["pebble", "tim"]) assert.ok(r.files.get(`/bots/${id}/file/config.yaml`)!.includes(`${toolbox}/mcp/${id}/`), `${id}'s settings name the toolbox`);
  assert.equal((await r.request("/state")).data.toolbox, "up");
  await until(() => db.prepare("SELECT value FROM settings WHERE key='team:restart-needed'").get()?.value === "no", 10_000);

  // Once, on the record, with when the space was asked for; and the looking has stopped.
  const late = audits("team.late_start");
  assert.equal(late.length, 1);
  assert.equal(typeof late[0].waited_s, "number"); assert.equal(typeof late[0].space_asked_after_s, "number"); assert.ok(late[0].asks >= 1);
  const seen = looks; await delay(100);
  assert.equal(looks, seen, "no more looking once the toolbox is open");
  assert.equal(audits("team.late_start").length, 1);
  assert.equal(r.calls.filter((c) => c.route === "/space/start").length, 1, "the space was started once");

  // And the bots answer as usual.
  const after = await r.hq.answer("Are you there now?", { via: "typed", origin: { kind: "voice" }, test: true });
  assert.equal(after.ok, true); assert.equal(after.text, "Here and ready.");
  assert.equal((await r.hq.engineState(getBot("pebble")!)).status, "ready");
  console.log("hq-late-link: a missing address is looked for, the space is asked for, and the bots start once it comes");
} finally { await r.close(); }
