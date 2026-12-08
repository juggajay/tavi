// Running one command on his PC: Windows PowerShell, started through run.ps1, which puts the command and everything it
// starts in a Windows job object that ends them all when the wrapper ends. The bot's words travel only inside
// -EncodedCommand (UTF-16, base64), handed to the wrapper on standard input: none of them is on any command line in
// clear. Stopping kills the wrapper's whole tree (taskkill /T /F) and closes the job.
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { powershellExe, type Env } from "../files/drivers.js";

export const RUN_PS1 = path.join(path.dirname(fileURLToPath(import.meta.url)), "run.ps1");
/** Set before the bot's words: no progress bars, and output in UTF-8. */
export const PRELUDE = "$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)\n$OutputEncoding = [Console]::OutputEncoding\n";
export const encodeCommand = (text: string) => Buffer.from(PRELUDE + text, "utf16le").toString("base64");

/** exit: the command's own exit code (null if it never finished); left: programs it started still running (-1 unknown). */
export type RunEnd = { exit: number | null; left: number; job: boolean };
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

/** Only the usual Windows settings reach a command: never Tavi's own keys or settings from its environment. */
const KEEP = /^(SystemRoot|SystemDrive|windir|ComSpec|PATH|PATHEXT|TEMP|TMP|USERPROFILE|USERNAME|USERDOMAIN|USERDOMAIN_ROAMINGPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramFiles\(x86\)|CommonProgramW6432|PUBLIC|ALLUSERSPROFILE|COMPUTERNAME|LOGONSERVER|SESSIONNAME|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|PROCESSOR_LEVEL|PROCESSOR_REVISION|DriverData|OneDrive|OneDriveConsumer|OneDriveCommercial)$/i;
export const commandEnv = (env: Env): Record<string, string> => Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => KEEP.test(e[0]) && typeof e[1] === "string"));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function powerShellRunner(o: { spawn?: typeof spawn } = {}): CommandRunner {
  const start = o.spawn ?? spawn;
  return {
    start({ encoded, folder, env, onOut, onErr }) {
      const nonce = randomBytes(16).toString("hex");
      const child = start(powershellExe(env), ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", RUN_PS1], { cwd: folder, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] }) as ChildProcessWithoutNullStreams;
      let job = false, finished = false, exited = false;
      let pending = "";
      let endWith!: (e: RunEnd) => void;
      const ended = new Promise<RunEnd>((r) => (endWith = r));
      const gone = new Promise<void>((resolve) => {
        const done = () => {
          if (exited) return;
          exited = true;
          if (!finished) {
            if (pending) onOut(pending);
            finished = true;
            endWith({ exit: null, left: 0, job });
          }
          resolve();
        };
        child.on("close", done);
        child.on("error", done);
      });
      const out = new StringDecoder("utf8"), err = new StringDecoder("utf8");
      const keep = nonce.length + 64;
      const take = (text: string) => {
        pending += text;
        for (;;) {
          const at = pending.indexOf(nonce);
          if (at < 0) {
            // Nothing from the wrapper yet: pass on all but a short tail (a marker may be arriving in pieces).
            if (!finished && pending.length > keep) { onOut(pending.slice(0, -keep)); pending = pending.slice(-keep); }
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
          const end = /^end exit=(-?\d+) left=(-?\d+)$/.exec(words);
          if (end && !finished) { finished = true; endWith({ exit: Number(end[1]), left: Number(end[2]), job }); }
        }
      };
      child.stdout.on("data", (b: Buffer) => { if (!finished) take(out.write(b)); });
      child.stderr.on("data", (b: Buffer) => { if (!finished) onErr(err.write(b)); });
      child.stdin.on("error", () => {});
      child.stdin.write(JSON.stringify({ nonce, encoded }) + "\n");
      return {
        ended,
        gone,
        async stop() {
          if (exited) return;
          // The whole tree first, while it is all there; then the job closes with the wrapper.
          if (child.pid) {
            const taskkill = path.join(env.SystemRoot ?? env.windir ?? "C:\\Windows", "System32", "taskkill.exe");
            await new Promise<void>((r) => execFile(taskkill, ["/T", "/F", "/PID", String(child.pid)], { windowsHide: true, timeout: 10_000 }, () => r()));
          }
          try { child.stdin.end(); } catch { /* already closed */ }
          try { child.kill(); } catch { /* already gone */ }
          await Promise.race([gone, sleep(5000)]);
        },
      };
    },
  };
}
