import { spawn, execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rm, stat } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../store/db.js";
import { PYTHON } from "../files/python.js";

export type SpeechPiece = { start: number; end: number; text: string };
export interface SpeechEngine {
  transcribe(file: string, signal: AbortSignal, piece: (p: SpeechPiece) => void): Promise<void>;
}
/** An owner-installed adapter reads one JSON spec path and writes timed pieces as JSON lines. */
export function programEngine(program: string, model: string): SpeechEngine {
  return { async transcribe(file, signal, piece) {
    if (!path.isAbsolute(program) || !path.isAbsolute(model) || /^\\\\/.test(program) || /^\\\\/.test(model) || !/\.(exe|py)$/i.test(program) || !(await stat(program)).isFile() || !(await stat(model)).isFile()) throw new Error("Choose an installed speech program and its model file on this PC.");
    const parent = path.join(DATA_DIR, "recording-work"); await mkdir(parent, { recursive: true });
    const work = await mkdtemp(path.join(parent, "speech-"));
    try {
      const spec = path.join(work, "spec.json");
      await writeFile(spec, JSON.stringify({ input: file, model, local_only: true, format: "timed-json-lines", version: 1 }));
      signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        const python = /\.py$/i.test(program);
        const child = spawn(python ? PYTHON : program, python ? ["-I", program, spec] : [spec], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
        let buffer = "", size = 0, invalid = false;
        const stop = () => {
          if (!child.pid || child.exitCode !== null) return;
          if (process.platform === "win32") execFile("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, timeout: 3000 }, () => child.kill());
          else child.kill("SIGKILL");
        };
        const line = (text: string) => { if (!text.trim()) return; try { piece(JSON.parse(text)); } catch { invalid = true; stop(); } };
        const timer = setTimeout(stop, 4 * 60 * 60_000);
        signal.addEventListener("abort", stop, { once: true }); if (signal.aborted) stop();
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", data => {
          size += data.length;
          if (size > 8 * 1024 * 1024) { invalid = true; stop(); return; }
          buffer += data.toString("utf8"); let i: number;
          while ((i = buffer.indexOf("\n")) >= 0) { line(buffer.slice(0, i)); buffer = buffer.slice(i + 1); }
        });
        child.once("error", () => { clearTimeout(timer); signal.removeEventListener("abort", stop); reject(new Error("The installed speech program could not start.")); });
        child.once("close", code => {
          clearTimeout(timer); signal.removeEventListener("abort", stop); if (buffer) line(buffer);
          if (code !== 0 || signal.aborted || invalid) reject(new Error("The recording stopped before it was typed up.")); else resolve();
        });
      });
    } finally { await rm(work, { recursive: true, force: true }); }
  } };
}
