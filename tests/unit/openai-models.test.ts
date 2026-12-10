// The one home for which OpenAI model Tavi uses (src/guest/openaiModels.ts, 11 December 2026). OpenAI stopped offering
// gpt-6.1-sol, gpt-6.1-terra and gpt-6-astra on ChatGPT plans, and every look for finds failed for days with nothing
// said. With stand-ins for the Codex program (tests/fixtures/fake-codex.mjs, pages/maker.mjs) and the engine
// (tests/fake-hermes.ts); nothing here reaches OpenAI.
// - The catalog `codex debug models` prints is read leniently; a refusal is told apart from every other failure.
// - In dev and tests the plan is never asked unless a stand-in is named.
// - A configured name the plan does not list, or that was refused, is replaced at the moment of use (the default when
//   offered, else the plan's first for picking), and the next rename is handled the same way.
// - A refusal is remembered, the owner is told once for each name (the problem list, and whatever listens), and the
//   work is tried once more on the model offered: a bot's turn on both engine routes, the round table, web look-ups,
//   page pictures. The engine's settings file never names a refused model. A trial turn remembers and tells nothing.
import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TEST_DIR } from "../isolate.js";
import { fakeAccountProtection, fakeHermes, frame, scripts } from "../fake-hermes.js";
import { db } from "../../src/store/db.js";
import { createBot } from "../../src/hq/bots.js";
import { HermesEngine, configYaml } from "../../src/hq/engines/hermes.js";
import { failure } from "../../src/hq/engines/failures.js";
import { getSettings, updateSettings } from "../../src/store/settings.js";
import { listProblems } from "../../src/store/problems.js";
import { DEFAULT_CHOICES } from "../../src/hq/bots.js";
import { turnRecorder } from "../../src/hq/turns/record.js";
import type { EngineEvent } from "../../src/hq/contract.js";
import {
  OPENAI_DEEP_MODEL, OPENAI_MODEL, forgetOpenaiModels, lookUpOffered, modelRefused, onModelRefused, openaiChoice, openaiModel,
  readCatalog, refusedModel, refusedWords,
} from "../../src/guest/openaiModels.js";

fakeAccountProtection();
const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.join(here, "..", "fixtures", "fake-codex.mjs");
const LOG = path.join(TEST_DIR, "fake-codex.log");
type Run = { args: string[]; prompt: string | null };
const runs = (): Run[] => (existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const lookups = () => runs().filter((r) => r.args[0] === "debug").length;
const catalogOf = (...models: [string, string, number][]) => JSON.stringify({ models: models.map(([slug, visibility, priority]) => ({ slug, visibility, priority, base_instructions: "x".repeat(50) })) });
/** Start again from nothing kept: the memory and the settings table. */
const fresh = () => { db.prepare("DELETE FROM settings WHERE key IN ('openai:catalog', 'openai:refused')").run(); forgetOpenaiModels(); };
const REFUSAL = "HTTP 400: The 'gpt-6.1-sol' model is not supported when using Codex with a ChatGPT account.";

/* ---------------- the names, the catalog and the refusal, read ---------------- */
{
  assert.equal(OPENAI_MODEL, "gpt-6-luna");
  assert.equal(OPENAI_DEEP_MODEL, "gpt-6-luna");
  assert.equal(DEFAULT_CHOICES.openai.model, OPENAI_MODEL, "a new bot's OpenAI choice");
  const s = getSettings();
  for (const key of ["guest.model", "guest.deep_model", "pages.picture_model"] as const) assert.equal(s[key], "gpt-6-luna", key);

  // the real program's shape: {"models":[{slug, visibility, priority, …}]}, not in priority order
  assert.deepEqual(readCatalog(catalogOf(["gpt-5.6-luna", "list", 9], ["gpt-reserve", "hide", 20], ["gpt-6-luna", "list", 4], ["gpt-5.6-terra", "hide", 8], ["codex-auto-review", "hide", 43])),
    { listed: ["gpt-6-luna", "gpt-5.6-luna"], hidden: ["gpt-5.6-terra", "gpt-reserve", "codex-auto-review"] });
  assert.deepEqual(readCatalog('a line first\n[{"id":"m-2"},"m-1",{"slug":"bad name"}]'), { listed: ["m-2", "m-1"], hidden: [] }, "a list, ids, plain names");
  for (const junk of ["", "not json", "{}", '{"models":[]}', '{"models":[{"slug":"no good"}]}']) assert.equal(readCatalog(junk), null, junk);

  assert.equal(refusedModel(REFUSAL), "gpt-6.1-sol");
  assert.equal(refusedModel(JSON.stringify({ error: { message: "The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account.", code: "model_not_found", subreason: "model_not_in_accessible_catalog" } })), "gpt-6-astra");
  assert.equal(refusedModel('{"code":"model_not_found","x-request-id":"req-9","model":"gpt-6.1-terra"}'), "gpt-6.1-terra", "the code and the model's name");
  assert.equal(refusedModel("The model `gpt-9` does not exist or you do not have access to it."), "gpt-9");
  for (const other of ["Usage limit reached. Retry in 2 minutes.", "not logged in", "The model is not supported for this request.",
    "The 'gpt-6-luna' model does not support reasoning effort 'minimal'.", '{"code":"model_not_found","x-request-id":"req-abc"}', "connection refused"])
    assert.equal(refusedModel(other), null, other);

  // the engine's failure: an error of its own kind, never a limit, a sign-in or the engine down
  const failed = failure(REFUSAL, 400);
  assert.equal(failed.reason, "error");
  assert.equal(failed.refusedModel, "gpt-6.1-sol");
  assert.match(failed.message, /does not offer the model gpt-6\.1-sol/);
  assert.equal(failure("Usage limit reached.").refusedModel, undefined);
  // the turn record says why
  const record = turnRecorder({ bot: "pip", lane: "finds", choice: { provider: "openai-codex", model: "gpt-6.1-sol" }, test: false });
  record.event(failed);
  assert.equal(record.end().why, "model_refused");

  assert.match(refusedWords("gpt-6.1-sol", "gpt-6-luna"), /stopped offering the model gpt-6\.1-sol .* now uses gpt-6-luna in its place/);
  assert.match(refusedWords("gpt-6.1-sol", null), /could not find out which models your plan offers/);
}

/* ---------------- in dev and tests the plan is never asked without a stand-in ---------------- */
{
  fresh();
  delete process.env.LH_CODEX;
  assert.equal(await lookUpOffered({ force: true }), false);
  assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6.1-sol", "nothing known: the name as configured");
  assert.equal(openaiModel(""), OPENAI_MODEL, "no name: the default");
  assert.deepEqual(openaiChoice({ provider: "anthropic", model: "claude-opus-5-5" }), { provider: "anthropic", model: "claude-opus-5-5" }, "Claude is never touched");
  assert.equal(lookups(), 0);
}

process.env.LH_CODEX = FAKE;
process.env.FAKE_CODEX_LOG = LOG;
process.env.FAKE_CODEX_MODE = "";

/* ---------------- what the plan offers, asked and kept ---------------- */
{
  fresh();
  const t0 = Date.now();
  assert.equal(openaiModel("gpt-6.1-sol", t0), "gpt-6.1-sol", "a turn never waits for the look-up");
  await lookUpOffered({ now: t0 }); // the one already started in the background
  assert.equal(lookups(), 1, "asked once, in the background");
  assert.equal(openaiModel("gpt-6.1-sol", t0), "gpt-6-luna", "not offered: the default, which the plan offers");
  assert.equal(openaiModel("gpt-5.6-luna", t0), "gpt-5.6-luna", "an offered choice is kept");
  assert.equal(openaiModel("gpt-5.6-terra", t0), "gpt-5.6-terra", "a hidden one the plan still lists is kept too");
  assert.deepEqual(openaiChoice({ provider: "openai-codex", model: "gpt-6-astra", effort: "high" as const }, t0), { provider: "openai-codex", model: "gpt-6-luna", effort: "high" });
  assert.deepEqual(openaiChoice({ provider: "openai-api", model: "gpt-6-astra" }, t0), { provider: "openai-api", model: "gpt-6-astra" }, "the pay-per-use service has its own list");
  assert.equal(await lookUpOffered({ now: t0 + 60_000 }), false, "fresh for six hours");
  assert.equal(lookups(), 1);
  // kept across a restart
  forgetOpenaiModels();
  assert.equal(openaiModel("gpt-6.1-sol", t0 + 60_000), "gpt-6-luna", "read back from the settings table");
  assert.equal(lookups(), 1);
  // stale after six hours: asked again in the background, and meanwhile the kept answer is used
  assert.equal(openaiModel("gpt-6.1-sol", t0 + 7 * 3_600_000), "gpt-6-luna");
  await lookUpOffered({ now: t0 + 7 * 3_600_000 });
  assert.equal(lookups(), 2);
  // a look-up that fails changes nothing, and is not repeated in the background for ten minutes
  process.env.FAKE_CODEX_MODELS = "fail";
  const later = Date.now() + 7 * 3_600_000;
  assert.equal(await lookUpOffered({ force: true, now: later }), false);
  assert.equal(openaiModel("gpt-6.1-sol", later), "gpt-6-luna", "the last good answer stands");
  const before = lookups();
  assert.equal(await lookUpOffered({ now: later + 60_000 }), false);
  assert.equal(lookups(), before, "not asked again within ten minutes of a failure");
  delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- the next rename: the default itself gone ---------------- */
{
  fresh();
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-7-nova", "list", 2], ["gpt-7-mini", "list", 5], ["codex-auto-review", "hide", 1]);
  await lookUpOffered({ force: true });
  assert.equal(openaiModel("gpt-6-luna"), "gpt-7-nova", "the plan's first for picking, in its own order (never a hidden one)");
  assert.equal(openaiModel("gpt-7-mini"), "gpt-7-mini");
  delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- a refusal: remembered, told once for each name ---------------- */
const heard: { model: string; instead: string | null; bot: string | null }[] = [];
const off = onModelRefused((h) => heard.push(h));
const pip = createBot({ id: "pip", name: "Pip", primary: { provider: "openai-codex", model: "gpt-6.1-sol", effort: "high" }, fallbacks: [DEFAULT_CHOICES.anthropic] });
{
  fresh();
  // the program fell back to the catalog it was shipped with, which still lists the retired names
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-sol", "list", 1], ["gpt-6-astra", "list", 2], ["gpt-6-luna", "list", 4]);
  await lookUpOffered({ force: true });
  assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6.1-sol", "listed, so tried");
  // a trial turn: nothing remembered, nobody told
  assert.equal(await modelRefused("gpt-6.1-sol", { bot: "pip", where: "bot turn", test: true }), "gpt-6-luna");
  assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6.1-sol");
  assert.equal(heard.length, 0);
  assert.equal(listProblems().length, 0);

  assert.equal(await modelRefused("gpt-6.1-sol", { bot: "pip", where: "bot turn" }), "gpt-6-luna");
  assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6-luna", "refused: never used again, whatever the catalog says");
  assert.deepEqual(heard, [{ model: "gpt-6.1-sol", instead: "gpt-6-luna", bot: "pip", where: "bot turn" }]);
  const problems = listProblems();
  assert.equal(problems.length, 1);
  assert.deepEqual({ name: problems[0].name, kind: problems[0].kind, tool: problems[0].tool }, { name: "Pip", kind: "model_refused", tool: "gpt-6.1-sol" });
  assert.equal(problems[0].detail, refusedWords("gpt-6.1-sol", "gpt-6-luna"));
  // the same name again (another lane meeting it before the switch): not told twice
  assert.equal(await modelRefused("gpt-6.1-sol", { bot: null, where: "round table" }), "gpt-6-luna");
  assert.equal(heard.length, 1);
  assert.equal(listProblems()[0].count, 1);
  // kept across a restart, still told only once
  forgetOpenaiModels();
  assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6-luna");
  await modelRefused("gpt-6.1-sol", { where: "web look-up" });
  assert.equal(heard.length, 1);
  // another name: told, under the lead when no bot is named
  await modelRefused("gpt-6-astra", { where: "round table" });
  assert.equal(heard.length, 2);
  assert.equal(listProblems().find((p) => p.tool === "gpt-6-astra")?.kind, "model_refused");
  // the engine's settings file never names a refused model
  const yaml = configYaml(pip, {});
  assert.match(yaml, /model:\n {2}default: "gpt-6-luna"\n {2}provider: "openai-codex"/);
  assert.ok(!yaml.includes("gpt-6.1-sol"));
  const fallbackYaml = configYaml({ ...pip, primary: DEFAULT_CHOICES.anthropic, fallbacks: [{ provider: "openai-codex", model: "gpt-6-astra" }] }, {});
  assert.match(fallbackYaml, /fallback_providers:\n {2}- provider: "openai-codex"\n {4}model: "gpt-6-luna"/);
  delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- a bot's turn, on both routes: told once, and carried on with the model offered ---------------- */
const guard = { level: () => "open" as const } as never;
const refusedScript = (model: string) => frame("response.failed", { response: { error: { code: "model_not_found", message: `HTTP 400: The '${model}' model is not supported when using Codex with a ChatGPT account.` } } });
for (const route of ["sessions", "responses"] as const) {
  fresh(); heard.length = 0;
  updateSettings({ "engine.route": route }, "local");
  // the bundled catalog again, so the first try is on the retired name, as on the live system
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-sol", "list", 1], ["gpt-6-luna", "list", 4]);
  await lookUpOffered({ force: true });
  const bot = createBot({ id: `${route}-sol`, name: "Sol", primary: { provider: "openai-codex", model: "gpt-6.1-sol", effort: "high" }, fallbacks: [] });
  const gateway = await fakeHermes({ reply: (body) => ({ script: body.model === "gpt-6.1-sol" ? refusedScript("gpt-6.1-sol") : scripts.plain }) });
  try {
    const engine = new HermesEngine({ guard, gatewayUrl: () => gateway.url });
    const turn = { text: "Anything new worth a look?", instructions: "", conversation: bot.id, choice: bot.primary };
    const events: EngineEvent[] = [];
    await engine.run(bot, turn, (e) => events.push(e), new AbortController().signal);
    const sent = gateway.requests.filter((r) => r.path.endsWith("/chat/stream") || r.path.endsWith("/v1/responses")).map((r) => r.body.model);
    assert.deepEqual(sent, ["gpt-6.1-sol", "gpt-6-luna"], `${route}: tried once more on the model offered`);
    assert.ok(events.some((e) => e.type === "status" && e.text === "OpenAI no longer offers gpt-6.1-sol on your plan, carrying on with gpt-6-luna."), `${route}: said in the conversation`);
    assert.ok(events.some((e) => e.type === "done"), `${route}: answered`);
    assert.ok(!events.some((e) => e.type === "failed"));
    assert.equal(heard.length, 1, `${route}: told once`);
    assert.equal(heard[0].bot, bot.id);
    // the next turn goes straight to the model offered, and nobody is told again
    const again: EngineEvent[] = [];
    await engine.run(bot, turn, (e) => again.push(e), new AbortController().signal);
    const after = gateway.requests.filter((r) => r.path.endsWith("/chat/stream") || r.path.endsWith("/v1/responses")).map((r) => r.body.model);
    assert.deepEqual(after.slice(2), ["gpt-6-luna"]);
    assert.ok(!again.some((e) => e.type === "status"));
    assert.equal(heard.length, 1);
  } finally { await gateway.close(); }
}
{
  // a turn that started in words before failing is not sent again (never a doubled answer), but the switch still holds
  fresh(); heard.length = 0;
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-sol", "list", 1], ["gpt-6-luna", "list", 4]);
  await lookUpOffered({ force: true });
  updateSettings({ "engine.route": "responses" }, "local");
  const bot = createBot({ id: "half-sol", name: "Half", primary: { provider: "openai-codex", model: "gpt-6.1-sol" }, fallbacks: [] });
  const gateway = await fakeHermes({ reply: () => ({ script: frame("response.output_text.delta", { delta: "Let me" }) + refusedScript("gpt-6.1-sol") }) });
  try {
    const events: EngineEvent[] = [];
    await new HermesEngine({ guard, gatewayUrl: () => gateway.url }).run(bot, { text: "x", instructions: "", conversation: bot.id, choice: bot.primary }, (e) => events.push(e), new AbortController().signal);
    assert.equal(gateway.requests.filter((r) => r.path.endsWith("/v1/responses")).length, 1);
    const failed = events.find((e) => e.type === "failed");
    assert.ok(failed && failed.type === "failed" && failed.refusedModel === "gpt-6.1-sol");
    assert.equal(heard.length, 1, "still told");
    assert.equal(openaiModel("gpt-6.1-sol"), "gpt-6-luna", "and the next turn uses the model offered");
  } finally { await gateway.close(); }
  delete process.env.FAKE_CODEX_MODELS;
}
{
  // the engine's own fallback refused (Claude first, the retired OpenAI name behind it): the next choice, offered
  fresh(); heard.length = 0;
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-sol", "list", 1], ["gpt-6-luna", "list", 4]);
  await lookUpOffered({ force: true });
  updateSettings({ "engine.route": "responses" }, "local");
  const bot = createBot({ id: "lead-sol", name: "Lead", primary: DEFAULT_CHOICES.anthropic, fallbacks: [{ provider: "openai-codex", model: "gpt-6.1-sol" }] });
  const gateway = await fakeHermes({ reply: (body) => ({ script: body.provider === "anthropic" ? refusedScript("gpt-6.1-sol") : scripts.plain }) });
  try {
    const events: EngineEvent[] = [];
    await new HermesEngine({ guard, gatewayUrl: () => gateway.url }).run(bot, { text: "x", instructions: "", conversation: bot.id, choice: bot.primary }, (e) => events.push(e), new AbortController().signal);
    const sent = gateway.requests.filter((r) => r.path.endsWith("/v1/responses")).map((r) => `${r.body.provider}/${r.body.model}`);
    assert.deepEqual(sent, ["anthropic/claude-opus-5-5", "openai-codex/gpt-6-luna"]);
    assert.ok(events.some((e) => e.type === "status" && /OpenAI no longer offers gpt-6\.1-sol on your plan, carrying on with OpenAI \(gpt-6-luna\)\./.test(e.text)));
    assert.ok(events.some((e) => e.type === "done"));
  } finally { await gateway.close(); }
  delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- the round table's guest ---------------- */
{
  fresh(); heard.length = 0;
  const { Guest, guestConfig } = await import("../../src/guest/guest.js");
  // not offered: the first run is already on the model offered, nothing refused, nobody told
  await lookUpOffered({ force: true });
  const n = runs().length;
  const g = new Guest("tbl_models1", { ...guestConfig(), model: "gpt-6.1-terra", deepModel: "gpt-6-astra", timeoutMs: 15_000 });
  const r = await g.turn(() => "Should I?");
  assert.ok(r.ok);
  const mine = runs().slice(n).filter((x) => x.args[0] === "exec");
  assert.equal(mine.length, 1);
  assert.equal(mine[0].args[mine[0].args.indexOf("-m") + 1], "gpt-6-luna");
  assert.equal(heard.length, 0);
  // listed but refused: once more on the model offered, and told
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6-astra", "list", 1], ["gpt-6-luna", "list", 4]);
  process.env.FAKE_CODEX_GONE = "gpt-6-astra";
  await lookUpOffered({ force: true });
  const m = runs().length;
  const review = await g.review("Sleep on it.", 15_000);
  assert.ok(review.ok, JSON.stringify(review));
  const tried = runs().slice(m).filter((x) => x.args[0] === "exec").map((x) => x.args[x.args.indexOf("-m") + 1]);
  assert.deepEqual(tried, ["gpt-6-astra", "gpt-6-luna"]);
  assert.equal(heard.length, 1);
  const sentRows = (db.prepare("SELECT detail FROM audit_log WHERE actor = 'guest' AND event = 'sent' AND ref = 'tbl_models1'").all() as { detail: string }[]).map((x) => JSON.parse(x.detail).model);
  assert.deepEqual(sentRows, ["gpt-6-luna", "gpt-6-astra", "gpt-6-luna"], "what was sent says the model it went to");
  await g.close();
  delete process.env.FAKE_CODEX_GONE; delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- web look-ups ---------------- */
{
  fresh(); heard.length = 0;
  const { codexText, webArgs } = await import("../../src/web/process.js");
  assert.equal(webArgs(false)[webArgs(false).indexOf("-m") + 1], "gpt-6-luna");
  process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-sol", "list", 1], ["gpt-6-luna", "list", 4]);
  process.env.FAKE_CODEX_GONE = "gpt-6.1-sol";
  await lookUpOffered({ force: true });
  const m = runs().length;
  const answer = await codexText("public dates", AbortSignal.timeout(15_000), false, "gpt-6.1-sol");
  assert.ok(answer.text);
  assert.deepEqual(runs().slice(m).filter((x) => x.args[0] === "exec").map((x) => x.args[x.args.indexOf("-m") + 1]), ["gpt-6.1-sol", "gpt-6-luna"]);
  assert.equal(heard.length, 1);
  delete process.env.FAKE_CODEX_GONE; delete process.env.FAKE_CODEX_MODELS;
}

/* ---------------- page pictures ---------------- */
{
  fresh(); heard.length = 0;
  const { runMadePicture } = await import("../../src/pages/made.js");
  const home = path.join(TEST_DIR, "picture-home"); mkdirSync(home, { recursive: true });
  const pictureLog = path.join(TEST_DIR, "picture-runs.jsonl");
  process.env.CODEX_HOME = home; process.env.TAVI_CODEX_BIN = path.join(here, "..", "fixtures", "pages", "maker.mjs");
  process.env.FAKE_CODEX_LOG = pictureLog; process.env.FAKE_CODEX_MODE = "ok"; process.env.FAKE_CODEX_GONE = "gpt-6.1-terra";
  const resize = async (src: string, out: string, width: number) => { await writeFile(out, await readFile(src)); return { w: width, h: 1 }; };
  // the catalog (from the main stand-in) lists the retired name, so the picture program is tried on it and refuses
  process.env.FAKE_CODEX_LOG = LOG; process.env.FAKE_CODEX_MODELS = catalogOf(["gpt-6.1-terra", "list", 1], ["gpt-6-luna", "list", 4]);
  await lookUpOffered({ force: true });
  process.env.FAKE_CODEX_LOG = pictureLog;
  assert.match(await runMadePicture({ prompt: "A bowl of soup.", style: "Soft light.", width: 900, model: "gpt-6.1-terra" }, { resize, timeoutMs: 5000 }), /^data:image\/png;base64,/);
  const models = readFileSync(pictureLog, "utf8").trim().split("\n").map((l) => JSON.parse(l).args as string[]).filter((a) => a[0] === "exec").map((a) => a.includes("-m") ? a[a.indexOf("-m") + 1] : null);
  assert.deepEqual(models, ["gpt-6.1-terra", "gpt-6-luna"], "the model offered, not the program's own default");
  assert.equal(heard.length, 1);
  delete process.env.FAKE_CODEX_GONE; delete process.env.FAKE_CODEX_MODELS;
}

off();
console.log("openai-models: ok");
