// Signing a subscription out (the safety switch's signOut script, src/guard/runner.ts) uses the engine's own command in
// the form both versions take: `hermes auth logout <provider>` (0.23.5 and 1.0, hermes_cli/subcommands/auth.py). The old
// script asked for `hermes auth remove <provider>`, which needs a second word (which saved sign-in) and always failed, and
// its fallback `auth logout --provider` is a form neither version has. Here the script is run by bash, where there is one,
// against a made-up engine command that answers as both versions' command lines do; nothing of the real engine runs.
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { scripts } from "../../src/guard/runner.js";

// A new bot's profile is made with the engine's own installs from the internet switched off (HERMES_DISABLE_LAZY_INSTALLS,
// read by both versions' hermes_cli/default_plugins.py): 1.0 would otherwise install its default plugin into it.
assert.equal(scripts.makeProfile, 'export HERMES_DISABLE_LAZY_INSTALLS=1\nexec bash /opt/lh/make-profile.sh "$1"\n');

const script = scripts.signOut;
// the engine's own command, the one form both versions take, only for the two subscriptions
assert.match(script, /\nexec \/opt\/hermes\/\.local\/bin\/hermes auth logout "\$1"\n$/);
assert.ok(!/auth remove|--provider/.test(script), "no form the engine doesn't take");
assert.match(script, /case "\$1" in openai-codex\|anthropic\) ;; \*\) exit 2;; esac/);
assert.match(script, /export HERMES_HOME=\/srv\/lh\/team\n/, "the team's own sign-ins, which every bot's profile reads");

// On Windows only Git's own bash: a bare "bash" there can be Windows' launcher into a Linux space, which must never run.
const gitBash = path.join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin", "bash.exe");
const bashPath = process.platform === "win32" ? (existsSync(gitBash) ? gitBash : null) : "bash";
const bash = bashPath ? spawnSync(bashPath, ["--version"], { windowsHide: true }) : null;
if (bashPath && bash?.status === 0) {
  const sh: string = bashPath;
  const dir = path.join(TEST_DIR, "sign-out"), team = path.join(dir, "team").replaceAll("\\", "/"), log = path.join(dir, "asked.txt").replaceAll("\\", "/");
  mkdirSync(team, { recursive: true });
  // A made-up engine command answering as both versions' argument rules do (argparse: logout takes one provider and, in
  // 1.0, --sub; remove takes a provider and a target; anything else is a usage error, exit 2).
  const fake = path.join(dir, "hermes").replaceAll("\\", "/");
  writeFileSync(fake, [
    "#!/bin/bash",
    `printf '%s|%s\\n' "$HERMES_HOME" "$*" >> '${log}'`,
    'if [ "$1" = auth ] && [ "$2" = --help ]; then echo "usage: hermes auth {add,list,remove,reset,priority,refresh,status,logout,upgrade}"; echo "    remove    Remove a pooled credential by index, id, or label"; exit 0; fi',
    'if [ "$1" = auth ] && [ "$2" = logout ]; then',
    '  if [ "$3" = --help ]; then echo "usage: hermes auth logout [-h] [--sub SUB] provider"; exit 0; fi',
    '  case "$3" in ""|-*) echo "hermes auth logout: error: unrecognized arguments or provider missing" >&2; exit 2;; esac',
    '  [ "$#" -eq 3 ] || { echo "hermes auth logout: error: unrecognized arguments" >&2; exit 2; }',
    '  echo "Logged out of $3."; exit 0',
    "fi",
    'if [ "$1" = auth ] && [ "$2" = remove ]; then [ "$#" -eq 4 ] || { echo "hermes auth remove: error: the following arguments are required: target" >&2; exit 2; }; exit 0; fi',
    "exit 2",
  ].join("\n") + "\n");
  const runnable = script.replaceAll("/opt/hermes/.local/bin/hermes", `bash '${fake}'`).replaceAll("/srv/lh/team", team);
  for (const provider of ["anthropic", "openai-codex"]) {
    const r = spawnSync(sh, ["-c", runnable, "sign-out", provider], { encoding: "utf8", windowsHide: true });
    assert.equal(r.status, 0, `${provider}: signed out (${r.stderr.trim()})`);
    assert.equal(r.stdout.trim(), provider === "anthropic" ? "Logged out of anthropic." : "Logged out of openai-codex.");
  }
  const asked = readFileSync(log, "utf8").trim().split("\n").map((line) => line.split("|"));
  assert.deepEqual(asked.map(([, args]) => args), ["auth logout anthropic", "auth logout openai-codex"], "one call each, the logout form");
  assert.ok(asked.every(([home]) => home === team), "in the team's home");
  // anything but the two subscriptions is refused before the engine is asked
  for (const provider of ["openrouter", "anthropic; echo no", ""]) assert.equal(spawnSync(sh, ["-c", runnable, "sign-out", provider], { windowsHide: true }).status, 2);
  assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2);
  assert.ok(existsSync(fake));
} else console.log("(no bash on this PC: the sign-out script's run was not tried; its words were checked)");
console.log("Sign-out: the engine's own `auth logout <provider>`, the form 0.23.5 and 1.0 both take, in the team's home, for the two subscriptions only.");
