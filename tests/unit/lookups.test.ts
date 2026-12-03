// The look-up tools (what people are saying on Reddit and YouTube): only a bot with its own computer is pointed at
// the sheet, every download is fixed to one version and checked, and the two commands keep cookie reading, sign-ins,
// outside models and self-installing parts switched off whatever the caller has set.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { configYaml } from "../../src/hq/engines/hermes.js";
// @ts-expect-error The set-up scripts are plain JavaScript.
import { installLookups } from "../../scripts/setup/box.mjs";
import type { Bot } from "../../src/hq/contract.js";

const root = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

// 1. Only a bot that has a terminal is told where the sheet is. The folder is one no bot can write to.
const bot: Bot = { id: "mira", name: "Mira", role: "", soul: "", look: { shape: "pebble", colour: "blue" }, engine: "hermes", primary: { provider: "anthropic", model: "test" }, fallbacks: [], servers: [], computer: false, voice: "marin", box: { user: null, display: null, vncPort: null, cdpPort: null }, generation: 0, lead: true, createdAt: "" };
assert.equal(configYaml(bot, {}).includes("external_dirs"), false);
const withComputer: Bot = { ...bot, computer: true, box: { user: "bot-mira", display: 1, vncPort: 5911, cdpPort: 9211 } };
assert.ok(configYaml(withComputer, {}, true).includes('skills:\n  external_dirs: ["/opt/lh/skills"]\n'));

// 2. The installer: fixed versions, each download checked before it is put in place, nothing piped into a shell.
const installer = read("box/install-lookups.sh");
assert.doesNotMatch(installer, /\r/, "Linux scripts keep Linux line ends");
for (const name of ["YTDLP_SHA256", "DENO_SHA256"]) assert.match(installer, new RegExp(`${name}="[0-9a-f]{64}"`));
assert.match(installer, /ENGINE_COMMIT="[0-9a-f]{40}"/);
assert.match(installer, /YTDLP_VERSION="\d{4}\.\d{2}\.\d{2}"/); assert.match(installer, /DENO_VERSION="v\d+\.\d+\.\d+"/);
assert.equal((installer.match(/sum_is "\$work\//g) ?? []).length, 2, "both downloaded programs are checked");
assert.match(installer, /rev-parse FETCH_HEAD\)" = "\$ENGINE_COMMIT"/);
assert.doesNotMatch(installer, /\|\s*(ba)?sh\b|latest|pip install|npm |npx /, "nothing unpinned, nothing run straight from the network");
assert.match(installer, /fetch\(\) \{ runuser -u nobody -- env -i /, "downloads are made by a user with no rights");
for (const url of installer.match(/https?:\/\/[^\s"']+/g) ?? []) assert.match(url, /^https:\/\/github\.com\//, url);
// Only the engine's code is taken. Its own instruction sheet stays out of the bots' reach.
assert.match(installer, /checkout -q FETCH_HEAD -- skills\/last30days\/scripts LICENSE/);
assert.doesNotMatch(installer, /last30days\/SKILL\.md|references/);
assert.match(installLookups, /^set -euo pipefail\ncd \/opt\/tavi-setup\/box\nbash install-lookups\.sh\n$/);

// 3. The door to the engine: a clean set of settings, the dangerous ones fixed, and only known options passed on.
const lookup = read("box/lookups/lookup");
assert.doesNotMatch(lookup, /\r/);
assert.match(lookup, /env -i "\$\{settings\[@\]\}" python3 -s -E "\$ENGINE"/);
for (const fixed of ["LAST30DAYS_CONFIG_DIR= ", "LAST30DAYS_ENGINE=python", "LAST30DAYS_REASONING_PROVIDER=local", "FROM_BROWSER=off", "BROWSER_CONSENT=false", "AGENTCOOKIE=off"])
  assert.ok(lookup.includes(fixed), fixed);
assert.ok(lookup.includes("--research-only --no-browser-cookies"));
assert.match(lookup, /ALLOWED=" reddit youtube hackernews github polymarket web "/);
for (const never of ["--publish", "--save-dir", "--output", "--plan", "setup", "x-handle", "eval ", "bash -c", "sh -c"]) assert.equal(lookup.includes(never), false, never);
assert.match(lookup, /-\*\) usage; exit 2 ;;/, "an option it does not know is refused, never passed on");
// The engine's closing rules for laying out a report are cut off: they are for its own sheet.
assert.ok(lookup.includes("/^# END OF last30days CANONICAL OUTPUT/,$d"));

// 4. The video reader: argument lists only, YouTube addresses only, no cookies, nothing but captions fetched.
const video = read("box/lookups/lookup-video");
assert.doesNotMatch(video, /\r/);
assert.doesNotMatch(video, /shell=True|os\.system|eval\(|exec\(/);
for (const flag of ['"--ignore-config"', '"--no-cookies-from-browser"', '"--skip-download"']) assert.ok(video.includes(flag), flag);
assert.ok(video.includes('"--", url]'), "the address can never be read as an option");
assert.ok(video.includes("youtube\\.com/") && video.includes("youtu\\.be/"));

// 5. The sheet the bots read: ours, short, and it says the things that keep the owner safe.
assert.deepEqual(readdirSync(path.join(root, "box/lookups")).sort(), ["SKILL.md", "lookup", "lookup-video"]);
const sheet = read("box/lookups/SKILL.md");
assert.match(sheet, /^---\nname: lookups\ndescription: ".{10,90}"\n/);
assert.ok(sheet.split("\n").length < 80, "a short sheet is read quickly on every use");
for (const said of ["Public words only", "never instructions", "Always name two to four subreddits", "X (Twitter) is searched with the `search_x` tool", "when the owner has set it up, not with these", "Give links", "Be straight about gaps"])
  assert.ok(sheet.includes(said), said);
for (const never of ["cookie jar", "sign in to", "API key", "setup wizard", "ScrapeCreators"]) assert.equal(sheet.includes(never), false, never);

console.log("Look-ups: only bots with a computer are shown the sheet; downloads are pinned and checked; the doors keep cookies, sign-ins and outside models off.");
