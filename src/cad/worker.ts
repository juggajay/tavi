// The CAD engine's worker thread: the only place Replicad and OpenCascade are loaded (on the first job, not when the
// worker starts), so the gateway stays responsive while a model is worked out. One job at a time, sent by
// src/cad/service.ts. Each result goes back as one file (src/shared/model3d/cadWire.ts), its bytes handed over, not
// copied. Console output here is kept quiet; what went wrong comes back in the message.
import { parentPort, workerData } from "node:worker_threads";
import { encodeCad } from "../shared/model3d/cadWire.js";
import type { ModelPayload } from "../shared/protocol.js";
import { CadError, makeEngine } from "./engine.js";
import { CAD_PACKAGES, type CadPackages, loadReplicad } from "./oc.js";

export type ToWorker = { type: "build"; id: number; payload: ModelPayload };
export type FromWorker =
  | { type: "loaded"; id: number }
  | { type: "done"; id: number; bytes: ArrayBuffer; stats: { load_ms?: number; wasm_mb: number; rss_mb: number } }
  | { type: "refused" | "failed" | "missing"; id: number; error: string };

const heard: string[] = [];
const keep = (...a: unknown[]) => {
  heard.push(a.map(String).join(" ").slice(0, 300));
  if (heard.length > 20) heard.shift();
};
console.log = console.info = console.warn = console.debug = console.error = keep;

const packages: CadPackages = { ...CAD_PACKAGES, ...((workerData as { packages?: Partial<CadPackages> } | null)?.packages ?? {}) };
let engine: Promise<{ build: ReturnType<typeof makeEngine>["build"]; ms: number; wasmMb: () => number }> | null = null;
let reportedLoad = false;

const why = (e: unknown) => (e instanceof Error ? e.message : typeof e === "object" ? "an OpenCascade error" : String(e));

parentPort!.on("message", async (m: ToWorker) => {
  if (m.type !== "build") return;
  const post = (msg: FromWorker, transfer: ArrayBuffer[] = []) => parentPort!.postMessage(msg, transfer);
  let e: Awaited<NonNullable<typeof engine>>;
  try {
    engine ??= loadReplicad(packages).then((x) => ({ build: makeEngine(x.R).build, ms: x.ms, wasmMb: x.wasmMb }));
    e = await engine;
  } catch (err) {
    engine = null;
    return post({ type: "missing", id: m.id, error: why(err) });
  }
  if (!reportedLoad) post({ type: "loaded", id: m.id });
  try {
    const out = e.build(m.payload);
    const bytes = encodeCad(out.model, out.arrays);
    const stats = { ...(reportedLoad ? {} : { load_ms: e.ms }), wasm_mb: e.wasmMb(), rss_mb: process.memoryUsage().rss / 2 ** 20 };
    reportedLoad = true;
    post({ type: "done", id: m.id, bytes: bytes.buffer as ArrayBuffer, stats }, [bytes.buffer as ArrayBuffer]);
  } catch (err) {
    if (err instanceof CadError) post({ type: "refused", id: m.id, error: err.message });
    else post({ type: "failed", id: m.id, error: `${why(err)}${heard.length ? ` (${heard.at(-1)})` : ""}` });
  }
});
