// Loads the CAD engine's library: Replicad and its OpenCascade build (23 MB of WebAssembly). Only the CAD worker
// (src/cad/worker.ts) calls this, on its first job; nothing at start-up and nothing in the app imports it. The
// packages are imported by name when asked, so a PC without them still starts, and says so plainly when asked for a
// model that needs them. OpenCascade's own console output (its banner, the STEP writer's tables) is kept quiet.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type * as Replicad from "replicad";

export type CadPackages = { oc: string; lib: string; wasm?: string };
export const CAD_PACKAGES: CadPackages = { oc: "replicad-opencascadejs", lib: "replicad" };

type OcModule = { default: (o: Record<string, unknown>) => Promise<{ wasmMemory?: { buffer: ArrayBuffer } }> };

export async function loadReplicad(pk: CadPackages = CAD_PACKAGES): Promise<{ R: typeof Replicad; ms: number; wasmMb: () => number }> {
  const t0 = performance.now();
  const ocMod = (await import(pk.oc)) as OcModule;
  const R = (await import(pk.lib)) as typeof Replicad;
  const wasmPath = pk.wasm ?? createRequire(import.meta.url).resolve(`${pk.oc}/wasm`);
  const wasmBinary = await readFile(wasmPath);
  const quiet = () => {};
  const oc = await ocMod.default({ wasmBinary, locateFile: () => wasmPath, print: quiet, printErr: quiet });
  R.setOC(oc as unknown as Parameters<typeof R.setOC>[0]);
  return { R, ms: performance.now() - t0, wasmMb: () => (oc.wasmMemory?.buffer.byteLength ?? 0) / 2 ** 20 };
}
