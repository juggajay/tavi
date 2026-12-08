// Running one command on his PC: Windows PowerShell, started through run.ps1, which puts the command and everything it
// starts in a Windows job object that ends them all when the wrapper ends. The bot's words travel only inside
// -EncodedCommand (UTF-16, base64), handed to the wrapper on standard input: none of them is on any command line in
// clear. Stopping closes the wrapper's input: it ends everything in its job at once and says so, then ends any hidden
// Office program the command started through automation (Windows starts those itself, outside the job), and goes. A
// wrapper that does not say so at once, or that could not make a job, has its whole tree killed (taskkill /T /F).
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import type { Env } from "../files/drivers.js";
import { inTest } from "../hands/helper.js";
import { commandEnv, powershellPath } from "./env.js";

export { commandEnv };

export const RUN_PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), "run.ps1");
/** Set before the bot's words: no progress bars, and output in UTF-8. */
export const PRELUDE = "$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$OutputEncoding = [Console]::OutputEncoding\n";
export const encodeCommand = (text: string) => Buffer.from(PRELUDE + text, "utf16le").toString("base64");

/** exit: the command's own exit code (null if it never finished); left: programs it started still running (-1 unknown);
 *  hidden: hidden automation programs it started (Excel through New-Object -ComObject, say) that the wrapper ended. */
export type RunEnd = { exit: number | null; left: number; job: boolean; hidden?: string[] };
export type Running = {
  /** The command itself has ended (or was stopped). */
  ended: Promise<RunEnd>;
  /** The wrapper, and with it everything the command started, is gone. */
  gone: Promise<void>;
  /** Ends it all; resolves once it is gone (or after 5 seconds of trying). */
  stop(): Promise<void>;
};
export type RunStart = { encoded: string; folder: string; env: Env; onOut(text: string): void; onErr(text: string): void };
export interface CommandRunner { start(o: RunStart): Running }

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export type RunnerOptions = {
  spawn?: typeof spawn;
  /** Kills a process and its whole tree. */
  taskkill?: (pid: number, env: Env) => Promise<void>;
  /** How long the wrapper has to say it has ended everything in its job, before its tree is killed. */
  ackMs?: number;
  /** How long it then has to end hidden programs and go. */
  sweepMs?: number;
};

const realTaskkill = (pid: number, env: Env) => new Promise<void>((r) => {
  const exe = path.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
  execFile(exe, ["/T", "/F", "/PID", String(pid)], { windowsHide: true, timeout: 10_000 }, () => r());
});

export function powerShellRunner(o: RunnerOptions = {}): CommandRunner {
  const start = o.spawn ?? spawn;
  const taskkill = o.taskkill ?? realTaskkill;
  const ackMs = o.ackMs ?? 600, sweepMs = o.sweepMs ?? 4000;
  return {
    start({ encoded, folder, env, onOut, onErr }) {
      const nonce = randomBytes(16).toString("hex");
      const child = start(powershellPath(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", RUN_PS1], { cwd: folder, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
      let job = false, finished = false, exited = false;
      const hidden: string[] = [];
      let pending = "";
      let endWith!: (e: RunEnd) => void;
      const ended = new Promise<RunEnd>((r) => (endWith = r));
      let stoppingNow!: () => void;
      const stopping = new Promise<void>((r) => (stoppingNow = r));
      const gone = new Promise<void>((resolve) => {
        const done = () => {
          if (exited) return;
          exited = true;
          if (!finished) {
            if (pending) onOut(pending);
            finished = true;
            endWith({ exit: null, left: 0, job, ...(hidden.length ? { hidden: [...hidden] } : {}) });
          }
          resolve();
        };
        child.on("close", done);
        child.on("error", done);
      });
      const out = new StringDecoder("utf8"), err = new StringDecoder("utf8");
      const keep = nonce.length + 64;
      // The wrapper's own lines are read for as long as it runs (it says "stopping" even after the command has ended);
      // the command's output is passed on only until the command ends.
      const take = (text: string) => {
        pending += text;
        for (;;) {
          const at = pending.indexOf(nonce);
          if (at < 0) {
            // Nothing from the wrapper yet: pass on all but a short tail (a marker may be arriving in pieces).
            if (pending.length > keep) { if (!finished) onOut(pending.slice(0, -keep)); pending = pending.slice(-keep); }
            return;
          }
          const lineEnd = pending.indexOf("\n", at);
          if (lineEnd < 0) return;
          const before = pending.slice(0, at).replace(/\n$/, "");
          if (before && !finished) onOut(before);
          const words = pending.slice(at + nonce.length, lineEnd).trim();
          pending = pending.slice(lineEnd + 1);
          const started = /^start job=(yes|no)$/.exec(words);
          if (started) job = started[1] === "yes";
          if (words === "stopping") stoppingNow();
          const ended = /^hidden names=([\w.,-]*)$/.exec(words);
          if (ended) for (const n of ended[1].split(",")) if (n && hidden.length < 20) hidden.push(n);
          const end = /^end exit=(-?\d+) left=(-?\d+)$/.exec(words);
          if (end && !finished) { finished = true; endWith({ exit: Number(end[1]), left: Number(end[2]), job, ...(hidden.length ? { hidden: [...hidden] } : {}) }); }
        }
      };
      child.stdout.on("data", (b: Buffer) => take(out.write(b)));
      child.stderr.on("data", (b: Buffer) => { if (!finished) onErr(err.write(b)); });
      child.stdin.on("error", () => {});
      // sweep: whether the wrapper ends hidden automation programs it finds. Never inside a test: there the programs it
      // would find could be his own.
      child.stdin.write(JSON.stringify({ nonce, encoded, sweep: !inTest() }) + "\n");
      return {
        ended,
        gone,
        async stop() {
          if (exited) return;
          // Its input closing tells the wrapper to end everything in its job (it says "stopping" once it has), then any
          // hidden program the command started, then itself.
          try { child.stdin.end(); } catch { /* already closed */ }
          let told = false;
          if (job) {
            await Promise.race([stopping.then(() => { told = true; }), gone, sleep(ackMs)]);
            if (told) await Promise.race([gone, sleep(sweepMs)]);
          }
          // No job, no word from it, or it is taking too long: its whole tree, as before.
          if (!exited && child.pid) await taskkill(child.pid, env);
          try { child.kill(); } catch { /* already gone */ }
          await Promise.race([gone, sleep(5000)]);
        },
      };
    },
  };
}
