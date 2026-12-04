import "../isolate.js"; // first
// "A newer version of Tavi is available": the check asks the Git remote for its branch's newest commit id only (no fetch,
// no pull), and every way of not knowing is quiet. A made-up git stands in, so no real git or network is used here.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TEST_DIR } from "../isolate.js";
import { rig } from "./hq-api-fixture.test.js";
import { checkForUpdate, startUpdateChecks, updateState, updateWords, runQuietly, savedUpdate, GIT_ENV, GIT_FIRST, LIMIT_MS, type Git, type GitResult } from "../../src/updates/check.js";
import { UPDATE_LINE } from "../../src/shared/update-line.js";
import { getSettings, updateSettings, SettingsError } from "../../src/store/settings.js";
import { db } from "../../src/store/db.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { showTools } from "../../src/brain/showTools.js";
// @ts-expect-error The command is plain JavaScript.
import { main, UPDATE_LINE as STATUS_LINE } from "../../scripts/tavi.mjs";

const HERE = "a".repeat(40), NEWER = "b".repeat(40), AFTER = "c".repeat(40);
// A made-up remote address holding a made-up sign-in, put together at run time; it must never show anywhere.
const secret = ["made", "up", "sign", "in", String(process.pid)].join("-");
const address = `https://someone:${secret}@example.invalid/tavi.git`;
const captured: string[] = [];
for (const name of ["log", "warn", "error", "info"] as const) {
  const original = console[name].bind(console);
  console[name] = (...words: unknown[]) => { captured.push(words.map(String).join(" ")); original(...words); };
}

type Plan = { head?: string | null; branch?: string | null; remote?: string | null; merge?: string | null; listed?: string | GitResult; known?: boolean; ancestor?: boolean; all?: GitResult };
function fakeGit(plan: Plan = {}) {
  const p = { head: HERE, branch: "main", remote: "origin", merge: "refs/heads/main", listed: `${NEWER}\trefs/heads/main`, known: false, ancestor: true, ...plan };
  const calls: string[][] = [];
  const ok = (out: string): GitResult => ({ ok: true, out }), no: GitResult = { ok: false, why: "exit" };
  const git: Git = async (args) => {
    calls.push(args);
    if (p.all) return p.all;
    if (args[0] === "rev-parse") return p.head ? ok(p.head) : no;
    if (args[0] === "symbolic-ref") return p.branch ? ok(`refs/heads/${p.branch}`) : no;
    if (args[0] === "config") return args[2].endsWith(".remote") ? (p.remote ? ok(p.remote) : no) : (p.merge ? ok(p.merge) : no);
    if (args[0] === "ls-remote") return typeof p.listed === "string" ? ok(p.listed) : p.listed;
    if (args[0] === "cat-file") return p.known ? ok("") : no;
    if (args[0] === "merge-base") return p.ancestor ? ok("") : no;
    return no;
  };
  return { git, calls };
}
const asked = (calls: string[][]) => calls.filter((c) => c[0] === "ls-remote");
const never = (calls: string[][]) => assert.ok(calls.every((c) => !["fetch", "pull", "push", "remote", "clone"].includes(c[0]) && !c.some((w) => /url/i.test(w))), "nothing is downloaded and the remote's address is never asked for");
const now = new Date("2026-12-03T06:00:00.000Z");
const none = { available: false, checked_at: null };

// Newer on the remote: the remote's commit is not known here.
let g = fakeGit();
assert.deepEqual(await checkForUpdate(g.git, now), { result: "newer" });
assert.deepEqual(asked(g.calls), [["ls-remote", "origin", "refs/heads/main"]], "only the remote's name and the branch go to git");
assert.deepEqual(g.calls.at(-1), ["cat-file", "-e", `${NEWER}^{commit}`]);
never(g.calls);
assert.deepEqual(updateState(), { available: true, checked_at: now.toISOString() });
assert.equal(updateWords(), UPDATE_LINE);

// The same commit: nothing to say, and no local check is needed.
g = fakeGit({ listed: `${HERE}\trefs/heads/main` });
assert.deepEqual(await checkForUpdate(g.git, now), { result: "same" });
assert.ok(!g.calls.some((c) => c[0] === "cat-file"));
assert.deepEqual(updateState(), { available: false, checked_at: now.toISOString() });
assert.match(updateWords(), /^No newer version was found when Tavi last looked \(3 December 2026\)\.$/);

// This copy is ahead: the remote's commit is an ancestor of the running commit.
g = fakeGit({ known: true });
assert.deepEqual(await checkForUpdate(g.git, now), { result: "same" });
assert.equal(updateState().available, false);

// Fetching a descendant or a different line of history does not install it.
g = fakeGit({ known: true, ancestor: false });
assert.deepEqual(await checkForUpdate(g.git, now), { result: "newer" });
assert.deepEqual(g.calls.at(-1), ["merge-base", "--is-ancestor", NEWER, HERE]);
assert.equal(updateState().available, true);
never(g.calls);

// A detached head, no upstream, a local upstream, an upstream that is an address, a branch the remote doesn't have, no
// git, not a Git folder: not known, nothing shown, and the remote is never asked.
await checkForUpdate(fakeGit().git, now);
for (const [plan, why] of [[{ branch: null }, "detached"], [{ remote: null }, "no upstream"], [{ merge: null }, "no upstream"], [{ remote: "." }, "no upstream"],
  [{ remote: address }, "no upstream"], [{ remote: "--upload-pack=example" }, "no upstream"], [{ listed: `${NEWER}\trefs/heads/other` }, "branch not on remote"],
  [{ all: { ok: false, why: "not_run" } }, "git not found"], [{ head: null }, "not a git folder"]] as [Plan, string][]) {
  await checkForUpdate(fakeGit().git, now); assert.equal(updateState().available, true);
  g = fakeGit(plan);
  assert.deepEqual(await checkForUpdate(g.git, now), { result: "unknown", why });
  if (why !== "branch not on remote") assert.equal(asked(g.calls).length, 0, `${why}: the remote is not asked`);
  assert.deepEqual(updateState(), none, `${why}: nothing is shown`);
  assert.match(updateWords(), /^Not known yet/);
  never(g.calls);
}

// Offline, a remote that wants a sign-in (git refuses at once), or too slow: not known, and the last answer stays.
await checkForUpdate(fakeGit().git, now);
for (const [listed, why] of [[{ ok: false, why: "exit" }, "remote did not answer"], [{ ok: false, why: "timeout" }, "timed out"]] as [GitResult, string][]) {
  const started = Date.now();
  assert.deepEqual(await checkForUpdate(fakeGit({ listed }).git, new Date("2026-12-04T06:00:00.000Z")), { result: "unknown", why });
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(updateState(), { available: true, checked_at: now.toISOString() }, `${why}: the earlier answer stands`);
}
assert.deepEqual(await checkForUpdate(fakeGit({ all: { ok: false, why: "timeout" } }).git, now), { result: "unknown", why: "timed out" });
assert.equal(updateState().available, true, "a slow local git keeps the answer too");

// The real runner: an argument list with no shell, its time limit, no prompts, and git's own error words (which can
// name the address) never kept. A small Node program stands in for git.
assert.equal(LIMIT_MS, 15_000);
assert.deepEqual(GIT_FIRST, ["-c", "credential.helper=", "-c", "core.askPass="]);
assert.equal(GIT_ENV.GIT_TERMINAL_PROMPT, "0"); assert.equal(GIT_ENV.GCM_INTERACTIVE, "never"); assert.equal(GIT_ENV.GIT_ASKPASS, "");
assert.match(GIT_ENV.GIT_SSH_COMMAND, /BatchMode=yes/);
assert.deepEqual(await runQuietly(process.execPath, ["-e", "console.log(process.argv[1])", "two words; echo shell"]), { ok: true, out: "two words; echo shell" });
assert.deepEqual(await runQuietly(process.execPath, ["-e", "console.log([process.env.GIT_TERMINAL_PROMPT, process.env.GCM_INTERACTIVE].join())"], 10_000, GIT_ENV), { ok: true, out: "0,never" });
const refused = await runQuietly(process.execPath, ["-e", `process.stderr.write(${JSON.stringify(`fatal: could not read Password for '${address}': terminal prompts disabled`)}); process.exit(128)`]);
assert.deepEqual(refused, { ok: false, why: "exit" });
let started = Date.now();
assert.deepEqual(await runQuietly(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], 400), { ok: false, why: "timeout" });
assert.ok(Date.now() - started < 10_000, "the time limit ends it");
assert.deepEqual(await runQuietly(`tavi-no-such-program-${process.pid}`, ["--version"]), { ok: false, why: "not_run" });

// A restart: the saved answer shows without asking the remote. After an update (a different commit here) it does not.
await checkForUpdate(fakeGit().git, now);
g = fakeGit();
let stop = startUpdateChecks({ git: g.git, firstMs: 60_000, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 50)); stop();
assert.deepEqual(g.calls, [["rev-parse", "--verify", "-q", "HEAD"]], "only this copy's own commit is read at start");
assert.deepEqual(updateState(), { available: true, checked_at: now.toISOString() });
stop = startUpdateChecks({ git: fakeGit({ head: AFTER }).git, firstMs: 60_000, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 50)); stop();
assert.deepEqual(updateState(), none, "an answer from before an update is not shown after it");
stop = startUpdateChecks({ git: fakeGit().git, firstMs: 60_000, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 50)); stop();
assert.deepEqual(Object.keys(savedUpdate()!).sort(), ["available", "checked_at", "head"]);

// The schedule runs the check by itself, and a failure is logged as a short reason only.
g = fakeGit({ remote: address });
stop = startUpdateChecks({ git: g.git, firstMs: 5, everyMs: 60_000 });
for (let i = 0; i < 100 && !captured.some((l) => l.startsWith("[updates]")); i++) await new Promise((resolve) => setTimeout(resolve, 10));
stop();
assert.ok(captured.includes("[updates] whether a newer version is available is not known (no upstream)"));
g = fakeGit();
stop = startUpdateChecks({ git: g.git, firstMs: 5, everyMs: 60_000 });
for (let i = 0; i < 100 && !asked(g.calls).length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
await new Promise((resolve) => setTimeout(resolve, 20)); stop();
assert.equal(asked(g.calls).length, 1); assert.equal(updateState().available, true);

// Off: the remote is never asked and nothing is shown; at start only this copy's own commit is read (on the PC, no
// network). Only the PC may change it.
assert.equal(getSettings()["updates.check"], "on");
for (const by of ["brain", "remote", "phone"] as const) assert.throws(() => updateSettings({ "updates.check": "off" }, by), SettingsError);
updateSettings({ "updates.check": "off" }, "desktop");
g = fakeGit();
assert.deepEqual(await checkForUpdate(g.git, now), { result: "unknown", why: "off" });
assert.deepEqual(g.calls, [], "a check when it is off runs no git at all");
stop = startUpdateChecks({ git: g.git, firstMs: 5, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 100)); stop();
assert.deepEqual(g.calls, [["rev-parse", "--verify", "-q", "HEAD"]], "no git command that contacts the remote runs when it is off");
assert.deepEqual(updateState(), none);
assert.equal(updateWords(), "Looking for a newer version is turned off in Settings on the PC.");
assert.ok(!captured.some((l) => l.includes("(off)")), "nothing is logged for it");
updateSettings({ "updates.check": "on" }, "local");
assert.equal(updateState().available, true);
// Turned back on after this copy changed: the old answer stays hidden until a new look.
stop = startUpdateChecks({ git: fakeGit({ head: AFTER }).git, firstMs: 60_000, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 50)); stop();
assert.deepEqual(updateState(), none);
stop = startUpdateChecks({ git: fakeGit().git, firstMs: 60_000, everyMs: 60_000 });
await new Promise((resolve) => setTimeout(resolve, 50)); stop();

// The state the screens read: exactly { available, checked_at }.
await checkForUpdate(fakeGit().git, now);
const r = await rig(undefined, { toolboxHost: null });
try {
  const state = await r.request("/state");
  assert.equal(state.status, 200);
  assert.deepEqual(state.data.update, { available: true, checked_at: now.toISOString() });
  assert.deepEqual(Object.keys(state.data.update).sort(), ["available", "checked_at"]);
  assert.ok(!state.text.includes(HERE) && !state.text.includes(NEWER), "no commit ids");
} finally { await r.close(); }

// node scripts/tavi.mjs status: the same words, from the app's saved answer; status itself asks nothing of git.
assert.equal(STATUS_LINE, UPDATE_LINE);
const root = path.join(TEST_DIR, "commands"), folder = path.join(root, "saved");
mkdirSync(folder, { recursive: true }); mkdirSync(path.join(root, "desktop"), { recursive: true });
writeFileSync(path.join(folder, "run.json"), JSON.stringify({ port: 4321, distro: "tavi-test", mode: "real", voice: false }));
writeFileSync(path.join(folder, "setup-state.json"), JSON.stringify({ done: {}, spaceId: "ours", distro: "tavi-test" }));
for (const available of [true, false]) {
  const output: string[] = [], used: string[] = [];
  const ops = { live: async () => { used.push("live"); return { rows: [], health: { ok: true }, hq: { guard: "up", safety: { level: "open" }, bots: [], update: { available, checked_at: now.toISOString() } }, engines: {} }; },
    inspect: async () => { used.push("inspect"); return { spaces: [] }; }, run: async () => { used.push("run"); return ""; } };
  assert.equal(await main(["status", "--data", folder], { root, source: {}, ops, print: (line: string) => output.push(line) }), 0);
  assert.equal(output.includes(UPDATE_LINE), available);
  assert.deepEqual(used, ["live", "inspect"], "status runs no command of its own");
}

// whats_new: one short field saying it, and how to get it.
const ctx = newTurnCtx(); ctx.turn = newTurn({ job_id: "job_update_check" });
const whatsNewTool = showTools(ctx).find((t) => t.name === "whats_new")!;
const reply = async () => JSON.parse((await whatsNewTool.handler({}, {})).content.map((c) => ("text" in c ? c.text : "")).join(""));
assert.equal((await reply()).newer_version, UPDATE_LINE);
await checkForUpdate(fakeGit({ known: true }).git, now);
assert.match((await reply()).newer_version, /^No newer version was found/);

// The made-up address and its sign-in appear nowhere: not in results, saved settings, the audit log or the console.
const everything = JSON.stringify([db.prepare("SELECT * FROM settings").all(), db.prepare("SELECT * FROM audit_log").all(), captured, updateState(), updateWords(), savedUpdate(),
  await checkForUpdate(fakeGit({ remote: address }).git, now), await checkForUpdate(fakeGit({ listed: { ok: false, why: "exit" } }).git, now), refused]);
assert.ok(!everything.includes(secret) && !everything.includes("example.invalid"), "the remote's address is never kept or shown");

console.log("update-check: newer, same, ahead, every way of not knowing, the real runner's limits, a restart, off, the state, status and whats_new all passed");
