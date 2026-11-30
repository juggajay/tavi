import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const PYTHON = path.join(ROOT, ".venv", "Scripts", "python.exe");
const run = promisify(execFile);
export async function filePython<T>(script: string, spec: string, signal?: AbortSignal): Promise<T> {
  const { stdout } = await run(PYTHON, ["-I", path.join(ROOT, "src", "files", "helpers", script), spec], {
    windowsHide: true, timeout: 120_000, maxBuffer: 32 * 1024 * 1024, signal,
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  return JSON.parse(stdout.replace(/^\uFEFF/, "")) as T;
}
