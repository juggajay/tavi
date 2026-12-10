// The CAD engine's worker thread: the only place Replicad and OpenCascade are loaded (on the first job, not when the
// worker starts), so the gateway stays responsive while a model is worked out. One job at a time, sent by
// src/cad/service.ts. Each result goes back as bytes handed over, not copied: a model's file
// (src/shared/model3d/cadWire.ts), a STEP file, or parts' outlines as JSON. Console output here is kept quiet; what
// went wrong comes back in the message.
import { parentPort, workerData } from "node:worker_threads";
import { encodeCad } from "../shared/model3d/cadWire.js";
import type { ModelPayload } from "../shared/protocol.js";
import { CadError, makeEngine } from "./engine.js";
import { CAD_PACKAGES, type CadPackages, loadReplicad } from "./oc.js";
import type { CadOutline, CadOutlineAsk, CadStepCheck, CadViewAsk } from "../shared/model3d/cadWire.js";

export type { CadOutline, CadOutlineAsk, CadStepCheck, CadView, CadViewAsk } from "../shared/model3d/cadWire.js";
export type ToWorker =
  | { type: "build"; id: number; payload: ModelPayload }
  | { type: "step"; id: number; payload: ModelPayload }
  | { type: "outlines"; id: number; payload: ModelPayload; ask: CadOutlineAsk[] }
  | { type: "views"; id: number; payload: ModelPayload; asks: CadViewAsk[] };
export type FromWorker =
  | { type: "loaded"; id: number }
  | { type: "done"; id: number; bytes: ArrayBuffer; extra?: CadStepCheck | CadOutline[]; stats: { load_ms?: number; wasm_mb: number; rss_mb: number } }
  | { type: "refused" | "failed" | "missing"; id: number; error: string };

const heard: string[] = [];
const keep = (...a: unknown[]) => {
  heard.push(a.map(String).join(" ").slice(0, 300));
  if (heard.length > 20) heard.shift();
};
console.log = console.info = console.warn = console.debug = console.error = keep;

const packages: CadPackages = { ...CAD_PACKAGES, ...((workerData as { packages?: Partial<CadPackages> } | null)?.packages ?? {}) };
let engine: Promise<ReturnType<typeof makeEngine> & { ms: number; wasmMb: () => number }> | null = null;
let reportedLoad = false;

const why = (e: unknown) => (e instanceof Error ? e.message : typeof e === "object" ? "an OpenCascade error" : String(e));

parentPort!.on("message", async (m: ToWorker) => {
  if (m.type !== "build" && m.type !== "step" && m.type !== "outlines" && m.type !== "views") return;
  const post = (msg: FromWorker, transfer: ArrayBuffer[] = []) => parentPort!.postMessage(msg, transfer);
  let e: Awaited<NonNullable<typeof engine>>;
  try {
    engine ??= loadReplicad(packages).then((x) => ({ ...makeEngine(x.R), ms: x.ms, wasmMb: x.wasmMb }));
    e = await engine;
  } catch (err) {
    engine = null;
    return post({ type: "missing", id: m.id, error: why(err) });
  }
  if (!reportedLoad) post({ type: "loaded", id: m.id });
  try {
    let bytes: Uint8Array;
    let extra: CadStepCheck | CadOutline[] | undefined;
    if (m.type === "build") {
      const out = e.build(m.payload);
      bytes = encodeCad(out.model, out.arrays);
    } else if (m.type === "step") {
      const out = await e.step(m.payload);
      bytes = out.bytes;
      extra = out.check;
    } else if (m.type === "views") {
      // (as JSON bytes only: a set's views can be large, and bytes are handed over, not copied)
      bytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(e.views(m.payload, m.asks))));
    } else {
      extra = e.outlines(m.payload, m.ask);
      bytes = new Uint8Array(new TextEncoder().encode(JSON.stringify(extra)));
    }
    const stats = { ...(reportedLoad ? {} : { load_ms: e.ms }), wasm_mb: e.wasmMb(), rss_mb: process.memoryUsage().rss / 2 ** 20 };
    reportedLoad = true;
    // (a buffer of its own, so it can be handed over whole)
    const own = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
    post({ type: "done", id: m.id, bytes: own.buffer as ArrayBuffer, ...(extra !== undefined ? { extra } : {}), stats }, [own.buffer as ArrayBuffer]);
  } catch (err) {
    if (err instanceof CadError) post({ type: "refused", id: m.id, error: err.message });
    else post({ type: "failed", id: m.id, error: `${why(err)}${heard.length ? ` (${heard.at(-1)})` : ""}` });
  }
});
