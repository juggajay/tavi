// Is there a newer version of Tavi? Once a few minutes after the app starts, then once a day, it asks the Git remote this
// copy came from for the newest commit id on its branch (git ls-remote). Nothing is downloaded and nothing in the
// folder changes: no fetch, no pull. Getting the newer version stays the owner's own step on the PC.
// Every way of not knowing (no Git, no upstream, offline, a remote that wants a sign-in, too slow) is quiet: nothing is
// shown, and at most a short reason is logged. The remote's address is never read, logged, kept or returned, because
// it can hold a sign-in; git is only ever given the remote's name.
import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { db } from "../store/db.js";
import { getSetting } from "../store/proactive.js";
import { getSettings } from "../store/settings.js";
import { formatLocal } from "../time.js";
import { UPDATE_LINE } from "../shared/update-line.js";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const KEY = "updates:last"; // bookkeeping in the settings table, not a setting
const SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
export const LIMIT_MS = 15_000;

export type GitResult = { ok: true; out: string } | { ok: false; why: "not_run" | "timeout" | "exit" };
export type Git = (args: string[]) => Promise<GitResult>;
export type Saved = { available: boolean; checked_at: string; head: string };
export type CheckResult = { result: "newer" | "same" } | { result: "unknown"; why: string };

// No prompt of any kind: no terminal question, no sign-in window from Git's credential manager, no saved helper
// asked, no askpass program, and ssh never stops to ask. A remote that wants a sign-in just fails, at once.
export const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "", SSH_ASKPASS_REQUIRE: "never", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
export const GIT_FIRST = ["-c", "credential.helper=", "-c", "core.askPass="];

/** Runs a program with a list of words, never through a shell, with a time limit. Its error words are never kept:
 *  they can name the remote's address. */
export function runQuietly(program: string, args: string[], timeout = LIMIT_MS, env: Record<string, string> = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(program, args, { cwd: ROOT, env: { ...process.env, ...env }, timeout, killSignal: "SIGKILL", windowsHide: true, maxBuffer: 256 * 1024, encoding: "utf8" }, (error, stdout) => {
      if (!error) return resolve({ ok: true, out: stdout.trim() });
      const e = error as { code?: unknown; killed?: boolean };
      resolve({ ok: false, why: e.killed ? "timeout" : typeof e.code === "number" ? "exit" : "not_run" });
    });
  });
}
export const realGit: Git = (args) => runQuietly("git", [...GIT_FIRST, ...args], LIMIT_MS, GIT_ENV);

const off = () => getSettings()["updates.check"] === "off";
let knownHead: string | null | undefined; // undefined: not read yet this run; null: could not be read

export function savedUpdate(): Saved | null {
  try {
    const v = JSON.parse(getSetting(KEY) || "null");
    return v && typeof v.available === "boolean" && typeof v.checked_at === "string" && typeof v.head === "string" ? { available: v.available, checked_at: v.checked_at, head: v.head } : null;
  } catch { return null; }
}

/** What the screens are given: whether a newer version is available and when that was last looked at. Nothing else. */
export function updateState(): { available: boolean; checked_at: string | null } {
  const saved = savedUpdate();
  // An answer about another commit was found before this copy changed (it has been updated since), so it says nothing now.
  if (off() || !saved || knownHead === null || (knownHead && saved.head !== knownHead)) return { available: false, checked_at: null };
  return { available: saved.available, checked_at: saved.checked_at };
}

/** One short line for the whats_new tool, so a bot asked "am I up to date?" can say. */
export function updateWords(): string {
  if (off()) return "Looking for a newer version is turned off in Settings on the PC.";
  const state = updateState();
  if (state.available) return UPDATE_LINE;
  if (state.checked_at) return `No newer version was found when Tavi last looked (${formatLocal(state.checked_at, { day: "numeric", month: "long", year: "numeric" })}).`;
  return "Not known yet: Tavi has not been able to look for a newer version.";
}

/** Ask the remote once. A known answer is saved. When the folder itself rules out knowing (no Git, no upstream, a
 *  detached head) the last answer is forgotten, so nothing shows; when only the asking failed (offline, a sign-in, too
 *  slow) the last answer stays, as it most likely still holds. */
export async function checkForUpdate(git: Git = realGit, now = new Date()): Promise<CheckResult> {
  if (off()) return { result: "unknown", why: "off" }; // nothing runs at all
  const unknown = (why: string, forget = why !== "timed out"): CheckResult => {
    if (forget) db.prepare("DELETE FROM settings WHERE key = ?").run(KEY);
    return { result: "unknown", why };
  };
  const local = (r: Extract<GitResult, { ok: false }>, otherwise: string) => unknown(r.why === "timeout" ? "timed out" : r.why === "not_run" ? "git not found" : otherwise);
  const head = await git(["rev-parse", "--verify", "-q", "HEAD"]);
  if (!head.ok) { knownHead = head.why === "timeout" ? knownHead : null; return local(head, "not a git folder"); }
  if (!SHA.test(head.out)) { knownHead = null; return unknown("no commit"); }
  knownHead = head.out;
  const ref = await git(["symbolic-ref", "-q", "HEAD"]);
  if (!ref.ok) return local(ref, "detached");
  if (!/^refs\/heads\/[\w./-]+$/.test(ref.out)) return unknown("detached");
  const branch = ref.out.slice("refs/heads/".length);
  const remote = await git(["config", "--get", `branch.${branch}.remote`]);
  if (!remote.ok && remote.why !== "exit") return local(remote, "no upstream");
  const merge = await git(["config", "--get", `branch.${branch}.merge`]);
  if (!merge.ok && merge.why !== "exit") return local(merge, "no upstream");
  // Only a remote's name goes on to git (a URL written there instead is not used), and never one that looks like an option.
  if (!remote.ok || !merge.ok || !/^[A-Za-z0-9_][\w./-]*$/.test(remote.out) || !/^refs\/heads\/[\w./-]+$/.test(merge.out)) return unknown("no upstream");
  const listed = await git(["ls-remote", remote.out, merge.out]);
  if (!listed.ok) return unknown(listed.why === "timeout" ? "timed out" : "remote did not answer", false);
  const newest = listed.out.split("\n").map((line) => line.trim().split(/\s+/)).find(([sha, name]) => name === merge.out && SHA.test(sha ?? ""))?.[0];
  if (!newest) return unknown("branch not on remote");
  let result: "newer" | "same" = "same";
  if (newest !== head.out) {
    // A fetched commit can still be ahead of the running copy. Only an ancestor of HEAD is already installed.
    const known = await git(["cat-file", "-e", `${newest}^{commit}`]);
    if (!known.ok && known.why !== "exit") return unknown(known.why === "timeout" ? "timed out" : "local check failed", false);
    result = "newer";
    if (known.ok) {
      const ancestor = await git(["merge-base", "--is-ancestor", newest, head.out]);
      if (!ancestor.ok && ancestor.why !== "exit") return unknown(ancestor.why === "timeout" ? "timed out" : "local check failed", false);
      if (ancestor.ok) result = "same";
    }
  }
  const saved: Saved = { available: result === "newer", checked_at: now.toISOString(), head: head.out };
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KEY, JSON.stringify(saved));
  return { result };
}

/** Look once a few minutes after the start (never slowing it) and then once a day. The gateway starts this only for
 *  the real app: never in tests, practice or the other development modes. Returns how to stop it. */
export function startUpdateChecks({ git = realGit, firstMs = 4 * 60_000, everyMs = 24 * 3600_000 }: { git?: Git; firstMs?: number; everyMs?: number } = {}) {
  let busy = false;
  // Which commit this copy is on now (local, no network; also when looking is off, so an answer saved before it was
  // turned off and the copy updated is not shown when it is turned back on).
  knownHead = undefined;
  void git(["rev-parse", "--verify", "-q", "HEAD"]).then((r) => { if (knownHead === undefined) knownHead = r.ok ? (SHA.test(r.out) ? r.out : null) : r.why === "timeout" ? undefined : null; });
  const run = async () => {
    if (busy) return; busy = true;
    try {
      const r = await checkForUpdate(git);
      if (r.result === "unknown" && r.why !== "off") console.warn(`[updates] whether a newer version is available is not known (${r.why})`);
    } catch { console.warn("[updates] whether a newer version is available is not known (error)"); }
    finally { busy = false; }
  };
  const first = setTimeout(() => void run(), firstMs), timer = setInterval(() => void run(), everyMs);
  first.unref(); timer.unref();
  return () => { clearTimeout(first); clearInterval(timer); };
}
