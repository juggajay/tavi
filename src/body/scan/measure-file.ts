// Measure one kept recording: read it into the internal shape, run the engine, and pick a few colour frames for
// thumbnails (the first facing frame, a side-on one, and their opposites). Used by the worker (worker.ts) and, if a
// worker can't start, in the server itself. No database.
import { measure, type Result } from "./engine.js";
import { readContractScan } from "./read-contract.js";
import { readR3d } from "./read-r3d.js";
import { girthStage } from "./girth.js";
import type { ReadOptions, Scan } from "./shape.js";

export type Job = { kind: "contract" | "r3d"; path: string; options?: ReadOptions | null };
export type Out = { result: Result; thumbs: Buffer[]; model: unknown | null; scan: { source: Scan["source"]; device: string; captured_at: string | null; frames: number; notes: string[] } };

export async function measureFile(job: Job, progress: (p: number) => void = () => undefined): Promise<Out> {
  const scan = job.kind === "contract" ? readContractScan(job.path, job.options) : await readR3d(job.path, job.options);
  const stage2 = girthStage();
  let result: ReturnType<typeof measure>;
  const thumbs: Buffer[] = [];
  try {
    result = measure(scan, progress, stage2.run);
    if (result.ok) {
      const picks = [...stage2.facing(), ...stage2.sideOn()].slice(0, 4);
      for (const i of picks) { const f = scan.frames.find(x => x.i === i); const jpg = f?.colour ? f.colour() : null; if (jpg && jpg.length < 4_000_000 && jpg[0] === 0xff && jpg[1] === 0xd8) thumbs.push(jpg); }
    }
  } finally { scan.dispose?.(); }
  return { result, thumbs, model: stage2.model(), scan: { source: scan.source, device: scan.device, captured_at: scan.captured_at, frames: scan.frames.length, notes: scan.notes } };
}
