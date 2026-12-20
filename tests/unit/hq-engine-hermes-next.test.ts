// The engine moved to Hermes 1.0.3 (15 December 2026), set never to install, update or fetch anything by itself, and to
// behave as 0.23.5 did. Made-up bots.
// - Every settings file written for the engine (the team's root, each bot, each work twin) carries the same lines, once:
//   the four plugins 1.0.3 installs into every home by itself switched off, no plugin update check, no fetching of a
//   missing library, no usage figures, no fetching of the makers' model lists, and one compression block with the two
//   summary settings as 0.23.5 had them. No setting name appears twice, at the top or inside a block.
// - An optional setting, engine.summarise_at_tokens, for when the engine summarises a long conversation: set, every file
//   carries compression.threshold_tokens inside that one block; unset, it is left out; out of range is refused.
// - The engine's 503 "gateway_draining" (it is finishing other work) is tried again a few times, shortly, on both
//   routes, before the usual plain failure; any other 503 is the engine down at once, as before.
// - The pinned version, v1.0.7 at its commit, lives in one place (box/install-hermes.sh): the app and setup read it from
//   there. The gateway and the installer's runs carry HERMES_DISABLE_LAZY_INSTALLS=1.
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
import type { Bot, EngineEvent } from "../../src/hq/contract.js";
// @ts-expect-error Setup uses plain JavaScript.
import { checkBox } from "../../scripts/setup/box.mjs";

fakeAccountProtection();
const ENGINE_OWN = 'plugins:\n  disabled: ["hermes-mobile-app-connector", "google", "qqbot", "weixin"]\n  auto_update_check_hours: 0\n  auto_apply: false\n' +
  "security:\n  allow_lazy_installs: false\n  require_https_downloads: true\ntelemetry:\n  shared_metrics:\n    enabled: false\nmodel_catalog:\n  enabled: false\ndisplay:\n  prompt_suggestions: false\n";
const COMPRESSION = "compression:\n  prepare_ahead: true\n  codex_responses_native: false\n";
const bot = createBot({ id: "pip", name: "Pip", fallbacks: [DEFAULT_CHOICES.openai] });
const servers = { calc: { url: "http://172.22.160.1:3090/mcp/pip/calc", headers: { Authorization: "Bearer made-up" }, timeout: 600, connect_timeout: 30 } };
const withComputer: Bot = { ...bot, computer: true, box: { user: "bot-pip", display: 1, vncPort: 5911, cdpPort: 9211 } };
const files = () => ({ own: configYaml(bot, servers), computer: configYaml(withComputer, servers, true), twin: configYaml({ ...bot, computer: false }, servers), root: teamConfigYaml() });
/** Setting names at the top of a file, and inside each block one level down (list items and comments aside). */
const names = (text: string) => {
  let top = "";
  return text.split("\n").flatMap((line) => {
    const m = /^( {0,2})([A-Za-z_"][^:]*):/.exec(line);
    if (!m) return [];
    if (!m[1]) top = m[2];
    return [m[1] ? `${top}.${m[2]}` : top];
  });
};
const once = (text: string, part: string) => text.split(part).length === 2;

/* ---------------- nothing fetched or installed by the engine itself, in every file, once ---------------- */
{
  for (const [name, text] of Object.entries(files())) {
    assert.ok(once(text, ENGINE_OWN), `${name}: plugins off, no lazy installs, no figures, no model lists, once`);
    assert.ok(text.endsWith(COMPRESSION), `${name}: one compression block, last, without a threshold while the setting is unset`);
    assert.ok(once(text, "compression:") && !text.includes("threshold_tokens"), `${name}: no threshold while unset`);
    const seen = names(text);
    assert.deepEqual(seen.filter((n, i) => seen.indexOf(n) !== i), [], `${name}: no setting name twice`);
    for (const top of ["plugins", "security", "telemetry", "model_catalog", "display", "compression"]) assert.ok(seen.includes(top), `${name}: ${top}`);
  }
  assert.equal(teamConfigYaml(), "platform_toolsets:\n  api_server: []\nauth:\n  adopt_external_logins: false\nupdates:\n  check: false\ncurator:\n  enabled: false\n" + ENGINE_OWN + COMPRESSION,
    "the root's file: as it was, with the engine's own fetching switched off and the two summary settings");
  const computer = configYaml(withComputer, servers, true);
  assert.ok(computer.includes("curator:\n  enabled: false\n" + ENGINE_OWN + "mcp_servers:\n"), "a bot's file: the same lines, before its tool servers");
}

/* ---------------- when the engine summarises a long conversation: an optional setting ---------------- */
{
  assert.equal(getSettings()["engine.summarise_at_tokens"], null, "unset unless he sets it");
  const before = files();
  for (const [value, words] of [[1000, /40,000 to 400,000/], [500_000, /40,000 to 400,000/], [150_000.5, /whole number/], ["200000", /whole number|number/], [true, /number/]] as const) {
    assert.throws(() => updateSettings({ "engine.summarise_at_tokens": value }, "local"), (e: unknown) => e instanceof SettingsError && words.test(e.message), `refused in plain words: ${value}`);
  }
  assert.throws(() => updateSettings({ "engine.summarise_at_tokens": 150_000 }, "phone"), /on the PC/, "changed on the PC only");
  assert.throws(() => updateSettings({ "engine.summarise_at_tokens": 150_000 }, "brain"), /on the PC/, "a bot can't change it");
  assert.equal(getSettings()["engine.summarise_at_tokens"], null, "nothing saved by a refusal");
  updateSettings({ "engine.summarise_at_tokens": 150_000 }, "desktop");
  const after = files();
  for (const k of ["own", "computer", "twin", "root"] as const) {
    assert.equal(after[k], before[k] + "  threshold_tokens: 150000\n", `${k}: the same file with the one setting added inside the one compression block`);
    assert.ok(after[k].endsWith(COMPRESSION + "  threshold_tokens: 150000\n") && once(after[k], "compression:"), `${k}: still one compression block`);
    const seen = names(after[k]);
    assert.deepEqual(seen.filter((n, i) => seen.indexOf(n) !== i), [], `${k}: no setting name twice with the threshold set`);
  }
  updateSettings({ "engine.summarise_at_tokens": null }, "desktop");
  assert.deepEqual(files(), before, "unset again: exactly as before");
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
  assert.deepEqual(pin, { tag: "v1.0.7", commit: "364f6582025d4c9c85690e1030924699f175b02d", version: "1.0.7" }, "Hermes 1.0.7");
  // nothing fetched by name-less installs while installing, nor by the gateway; the browser and screen driver by name
  assert.ok(installer.includes("env HOME=/opt/hermes HERMES_HOME=/opt/hermes HERMES_DISABLE_LAZY_INSTALLS=1 bash /opt/hermes/install.sh"), "the installer's run");
  assert.ok(installer.includes("HERMES_DISABLE_LAZY_INSTALLS=1 /opt/hermes/.local/bin/hermes pm install chromium cua-driver\n"), "the by-name install");
  const gatewayScript = readFileSync(new URL("../../box/run-gateway.sh", import.meta.url), "utf8");
  assert.ok(gatewayScript.indexOf("export HERMES_DISABLE_LAZY_INSTALLS=1\n") > 0 && gatewayScript.indexOf("export HERMES_DISABLE_LAZY_INSTALLS=1\n") < gatewayScript.indexOf("exec "), "the gateway, before it starts");
  assert.doesNotMatch(installer + gatewayScript, /\r/, "Linux scripts keep Linux line ends");
  assert.match(pin.tag, /^v\d+\.\d+\.\d+$/);
  assert.match(pin.commit, /^[0-9a-f]{40}$/);
  assert.ok(installer.includes(`PIN_TAG="${pin.tag}"\n`) && installer.includes(`PIN_COMMIT="${pin.commit}"\n`), "read from the installer's own two lines");
  const root = fileURLToPath(new URL("../..", import.meta.url));
  assert.ok(checkBox(root).includes(`test "$(cat /opt/lh/hermes-version)" = '${pin.tag} ${pin.commit}'\n`), "setup's check uses the same pin");
  assert.match(checkBox(path.join(root, "no-such-folder")), /= 'no pinned version'\n/, "no installer, no pin: a check that can only fail");
  assert.equal(pin.version, pin.tag.slice(1));
  assert.throws(() => hermesPin("PIN_TAG=\"v1\"\n"), /pinned engine version/);
}

console.log("Hermes 1.0.3: nothing fetched or installed by the engine itself, in every file, once; one compression block, the threshold only when set, in range, on the PC; a draining engine tried again shortly on both routes; the pin read from one place.");
