// Getting ready for the engine's next version (Hermes 1.0) without changing how this one (0.23.5) runs. Made-up bots.
// - Every settings file written for the engine (the team's root, each bot, each work twin) keeps the default plugin
//   that installs itself on 1.0 (hermes-mobile-app-connector) switched off; 0.23.5 reads the same list and has no such
//   plugin, so nothing there changes.
// - An optional setting, engine.summarise_at_tokens, for when the engine summarises a long conversation: unset, the
//   files are exactly as they were; set, every file carries compression.threshold_tokens; out of range is refused.
// - The engine's 503 "gateway_draining" (it is finishing other work) is tried again a few times, shortly, on both
//   routes, before the usual plain failure; any other 503 is the engine down at once, as before.
// - The pinned version lives in one place (box/install-hermes.sh): the app and setup read it from there.
import "../isolate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fakeAccountProtection, fakeHermes, scripts } from "../fake-hermes.js";
import { createBot, DEFAULT_CHOICES } from "../../src/hq/bots.js";
import { HermesEngine, configYaml, teamConfigYaml, DRAIN_TRIES } from "../../src/hq/engines/hermes.js";
import { hermesPin } from "../../src/hq/engines/pin.js";
import { getSettings, updateSettings, SettingsError } from "../../src/store/settings.js";
import type { EngineEvent } from "../../src/hq/contract.js";
// @ts-expect-error Setup uses plain JavaScript.
import { checkBox } from "../../scripts/setup/box.mjs";

fakeAccountProtection();
const PLUGINS = 'plugins:\n  disabled: ["hermes-mobile-app-connector"]\n';
const bot = createBot({ id: "pip", name: "Pip", fallbacks: [DEFAULT_CHOICES.openai] });
const servers = { calc: { url: "http://172.22.160.1:3090/mcp/pip/calc", headers: { Authorization: "Bearer made-up" }, timeout: 600, connect_timeout: 30 } };

/* ---------------- the plugin that installs itself: switched off in every file ---------------- */
{
  const own = configYaml(bot, servers), twin = configYaml({ ...bot, computer: false }, servers), root = teamConfigYaml();
  for (const [name, text] of [["bot", own], ["twin", twin], ["root", root]] as const) {
    assert.equal(text.split(PLUGINS).length, 2, `${name}: the default plugin switched off, once`);
    assert.ok(text.endsWith("\n") && !text.includes("compression"), `${name}: nothing about summarising while the setting is unset`);
  }
  assert.equal(root, "platform_toolsets:\n  api_server: []\nauth:\n  adopt_external_logins: false\nupdates:\n  check: false\ncurator:\n  enabled: false\n" + PLUGINS,
    "the root's file is as it was, with the plugin list added");
}

/* ---------------- when the engine summarises a long conversation: an optional setting ---------------- */
{
  assert.equal(getSettings()["engine.summarise_at_tokens"], null, "unset unless he sets it");
  const before = { own: configYaml(bot, servers), twin: configYaml({ ...bot, computer: false }, servers), root: teamConfigYaml() };
  for (const [value, words] of [[1000, /40,000 to 400,000/], [500_000, /40,000 to 400,000/], [150_000.5, /whole number/], ["200000", /whole number|number/], [true, /number/]] as const) {
    assert.throws(() => updateSettings({ "engine.summarise_at_tokens": value }, "local"), (e: unknown) => e instanceof SettingsError && words.test(e.message), `refused in plain words: ${value}`);
  }
  assert.throws(() => updateSettings({ "engine.summarise_at_tokens": 150_000 }, "phone"), /on the PC/, "changed on the PC only");
  assert.throws(() => updateSettings({ "engine.summarise_at_tokens": 150_000 }, "brain"), /on the PC/, "a bot can't change it");
  assert.equal(getSettings()["engine.summarise_at_tokens"], null, "nothing saved by a refusal");
  updateSettings({ "engine.summarise_at_tokens": 150_000 }, "desktop");
  const after = { own: configYaml(bot, servers), twin: configYaml({ ...bot, computer: false }, servers), root: teamConfigYaml() };
  for (const k of ["own", "twin", "root"] as const) assert.equal(after[k], before[k] + "compression:\n  threshold_tokens: 150000\n", `${k}: the same file with the one setting added`);
  updateSettings({ "engine.summarise_at_tokens": null }, "desktop");
  assert.deepEqual({ own: configYaml(bot, servers), twin: configYaml({ ...bot, computer: false }, servers), root: teamConfigYaml() }, before, "unset again: exactly as before");
}

/* ---------------- the engine finishing other work (503 gateway_draining): tried again shortly ---------------- */
const DRAINING = JSON.stringify({ error: { message: "Gateway is draining existing work; retry shortly.", type: "invalid_request_error", param: null, code: "gateway_draining" } });
const guard = { level: () => "open" as const } as any;
for (const route of ["sessions", "responses"] as const) {
  updateSettings({ "engine.route": route }, "local");
  const turn = (b: typeof bot) => ({ text: "Check the list", instructions: "", conversation: b.id, choice: b.primary });
  const answers = (gateway: Awaited<ReturnType<typeof fakeHermes>>) => gateway.requests.filter((r) => r.path.endsWith("/chat/stream") || r.path.endsWith("/v1/responses")).length;
  // twice draining, then an answer: the bot answers, and nothing is said about the wait
  {
    const b = createBot({ id: `${route}-drain`, name: "Drain", fallbacks: [] });
    const gateway = await fakeHermes({ reply: (_body, index) => (index < 2 ? { status: 503, script: DRAINING } : { script: scripts.plain }) });
    try {
      const events: EngineEvent[] = [];
      await new HermesEngine({ guard, gatewayUrl: () => gateway.url, drainWaitMs: 5 }).run(b, turn(b), (e) => events.push(e), new AbortController().signal);
      assert.equal(answers(gateway), 3, `${route}: tried again twice`);
      assert.ok(events.some((e) => e.type === "done"), `${route}: answered once the engine was free`);
      assert.ok(!events.some((e) => e.type === "failed"));
    } finally { await gateway.close(); }
  }
  // draining every time: a few tries, then the usual plain failure
  {
    const b = createBot({ id: `${route}-drain-long`, name: "Drain", fallbacks: [] });
    const gateway = await fakeHermes({ reply: () => ({ status: 503, script: DRAINING }) });
    try {
      const events: EngineEvent[] = [];
      await new HermesEngine({ guard, gatewayUrl: () => gateway.url, drainWaitMs: 5 }).run(b, turn(b), (e) => events.push(e), new AbortController().signal);
      assert.equal(answers(gateway), DRAIN_TRIES, `${route}: ${DRAIN_TRIES} tries in all`);
      assert.ok(DRAIN_TRIES >= 3 && DRAIN_TRIES <= 5, "a few");
      assert.deepEqual(events.filter((e) => e.type === "failed").map((e) => e.type === "failed" && e.reason), ["engine_down"]);
    } finally { await gateway.close(); }
  }
  // any other 503 is the engine down, at once, as before
  {
    const b = createBot({ id: `${route}-down`, name: "Down", fallbacks: [] });
    const gateway = await fakeHermes({ reply: () => ({ status: 503, script: JSON.stringify({ error: { message: "Service unavailable", code: "unavailable" } }) }) });
    try {
      const events: EngineEvent[] = [];
      await new HermesEngine({ guard, gatewayUrl: () => gateway.url, drainWaitMs: 5 }).run(b, turn(b), (e) => events.push(e), new AbortController().signal);
      assert.equal(answers(gateway), 1, `${route}: not tried again`);
      assert.deepEqual(events.filter((e) => e.type === "failed").map((e) => e.type === "failed" && e.reason), ["engine_down"]);
    } finally { await gateway.close(); }
  }
  // stopped while waiting to try again: stopped, not tried again
  {
    const b = createBot({ id: `${route}-drain-stop`, name: "Drain", fallbacks: [] });
    const gateway = await fakeHermes({ reply: () => ({ status: 503, script: DRAINING }) });
    const controller = new AbortController();
    try {
      const events: EngineEvent[] = [];
      setTimeout(() => controller.abort(), 60);
      await new HermesEngine({ guard, gatewayUrl: () => gateway.url, drainWaitMs: 400 }).run(b, turn(b), (e) => events.push(e), controller.signal);
      assert.equal(answers(gateway), 1, `${route}: no try after the stop`);
      assert.deepEqual(events.filter((e) => e.type === "failed").map((e) => e.type === "failed" && e.reason), ["stopped"]);
    } finally { await gateway.close(); }
  }
}

/* ---------------- the pinned version, in one place ---------------- */
{
  const pin = hermesPin();
  const installer = readFileSync(new URL("../../box/install-hermes.sh", import.meta.url), "utf8");
  assert.match(pin.tag, /^v\d+\.\d+\.\d+$/);
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.ok(installer.includes(`PIN_TAG="${pin.tag}"\n`) && installer.includes(`PIN_COMMIT="${pin.commit}"\n`), "read from the installer's own two lines");
  const root = fileURLToPath(new URL("../..", import.meta.url));
  assert.ok(checkBox(root).includes(`test "$(cat /opt/lh/hermes-version)" = '${pin.tag} ${pin.commit}'\n`), "setup's check uses the same pin");
  assert.match(checkBox(path.join(root, "no-such-folder")), /= 'no pinned version'\n/, "no installer, no pin: a check that can only fail");
  assert.equal(pin.version, pin.tag.slice(1));
  assert.throws(() => hermesPin("PIN_TAG=\"v1\"\n"), /pinned engine version/);
}

console.log("Ready for the next engine: the self-installing plugin off in every file; summarising sooner only when set, in range, on the PC; a draining engine tried again shortly on both routes; the pin read from one place.");
