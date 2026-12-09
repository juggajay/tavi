// The CAD engine as a service on the PC: cadModel(payload) gives one model's file (src/shared/model3d/cadWire.ts:
// each part's mesh, sharp edges, finished size and checks), or one plain sentence why not. The engine runs in a
// worker thread (src/cad/worker.ts), started on the first model that needs it, never at start-up, and let go after
// ten minutes idle. One job at a time. Results are kept by a hash of the parts (the solids depend on nothing else),
// so the same model again is instant. A job that takes too long, or a worker that dies, is answered plainly and the
// next job gets a fresh worker. Only models that use the CAD fields come here (usesCad); the rest never touch it.
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { type CadModelInfo, partsText, readCadInfo } from "../shared/model3d/cadWire.js";
import type { ModelPayload } from "../shared/protocol.js";
import { modelProblem } from "../store/model.js";
import type { CadPackages } from "./oc.js";
import type { FromWorker, ToWorker } from "./worker.js";

export const CAD_NOT_INSTALLED = "The CAD engine isn't installed on this PC, so joints, rounded edges, holes and curved outlines can't be worked out. Running npm install in Tavi's folder fixes it.";
const STOPPED = "The CAD engine stopped while working out that model. It starts afresh for the next one: try again.";
/** Raise this when the engine's output changes, so nothing older is served from the cache (2: small curves meshed no
 *  finer than they need to be, and a dowel placed with its piece in an arrangement). */
const ENGINE_REV = "2";
const TIMEOUT_MS = 60_000;
const CACHE_MOST = 32;
const CACHE_BYTES = 96 * 2 ** 20;

export type CadResult = { ok: true; info: CadModelInfo; bytes: Uint8Array; cached: boolean; ms: number } | { ok: false; why: "refused" | "not-installed" | "too-long" | "stopped" | "failed"; error: string };
type JobStats = { load_ms?: number; wasm_mb: number; rss_mb: number; ms: number };

let worker: Worker | null = null;
/** Workers whose engine has loaded: one lost after that crashed; one lost before means the engine is missing or broken. */
const loadedIn = new WeakSet<Worker>();
let pending: { id: number; worker: Worker; settle: (m: FromWorker | { type: "gone" }) => void } | null = null;
let nextId = 1;
let chain: Promise<unknown> = Promise.resolve();
let idleMs = 10 * 60_000;
let idleTimer: NodeJS.Timeout | null = null;
let packages: Partial<CadPackages> | undefined;
const state = { jobs: 0, restarts: 0, starts: 0, lastJob: undefined as JobStats | undefined };
const cache = new Map<string, { bytes: Uint8Array; info: CadModelInfo }>();

/** The same parts always hash the same (keys in order: partsText). */
const keyOf = (m: ModelPayload) => createHash("sha256").update(ENGINE_REV).update(partsText(m.parts)).digest("hex");
/** What a model's CAD result is kept under: the same parts give the same key (a route can send it as its ETag). */
export const cadKey = keyOf;
/** The hash of the parts alone (no engine revision): what the viewer works out from the parts it is drawing, to be sure
 *  the file it fetched is theirs. */
export const partsHash = (m: ModelPayload) => createHash("sha256").update(partsText(m.parts)).digest("hex");

function remember(key: string, entry: { bytes: Uint8Array; info: CadModelInfo }) {
  cache.delete(key);
  cache.set(key, entry);
  let total = [...cache.values()].reduce((n, e) => n + e.bytes.byteLength, 0);
  for (const [k, e] of cache) {
    if (cache.size <= CACHE_MOST && total <= CACHE_BYTES) break;
    cache.delete(k);
    total -= e.bytes.byteLength;
  }
}

function end(w: Worker | null) {
  if (!w) return;
  if (w === worker) worker = null;
  void w.terminate();
}

function start(): Worker {
  if (worker) return worker;
  if (state.starts++) state.restarts++;
  const w = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { packages } });
  w.unref(); // an idle engine never keeps the gateway (or a test) running
  w.on("message", (m: FromWorker) => {
    if (m.type === "loaded") return void loadedIn.add(w);
    if (pending && m.id === pending.id) pending.settle(m);
  });
  // (a worker stopped on purpose may only say so after the next one has started: it answers only for its own job)
  const gone = () => {
    if (w === worker) worker = null;
    if (pending?.worker === w) pending.settle({ type: "gone" });
  };
  w.on("error", gone);
  w.on("exit", gone);
  worker = w;
  return w;
}

function idle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!pending) end(worker);
  }, idleMs);
  idleTimer.unref();
}

async function run(payload: ModelPayload, key: string, timeoutMs: number): Promise<CadResult> {
  const hit = cache.get(key);
  if (hit) return { ok: true, ...hit, cached: true, ms: 0 };
  const t0 = performance.now();
  let w: Worker;
  try {
    w = start();
  } catch (e) {
    return { ok: false, why: "failed", error: `The CAD engine couldn't start here (${e instanceof Error ? e.message : String(e)}).` };
  }
  const id = nextId++;
  state.jobs++;
  const answer = await new Promise<FromWorker | { type: "gone" } | { type: "too-long" }>((resolve) => {
    let done = false;
    // a ref'd timer keeps the process waiting for the answer (the worker itself is unref'd)
    const timer = setTimeout(() => settle({ type: "too-long" }), timeoutMs);
    function settle(m: FromWorker | { type: "gone" } | { type: "too-long" }) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      pending = null;
      resolve(m);
    }
    pending = { id, worker: w, settle };
    w.postMessage({ type: "build", id, payload } satisfies ToWorker);
  });
  const wasLoaded = loadedIn.has(w);
  if (answer.type === "too-long") {
    end(w);
    const said = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} seconds` : `${timeoutMs} ms`;
    return { ok: false, why: "too-long", error: `Working out that model took too long (over ${said}), so it was stopped. Try fewer holes or simpler edges, or show it as smaller models.` };
  }
  if (answer.type === "gone") {
    end(w);
    // a worker lost before the engine ever loaded: the engine itself is missing or broken
    return wasLoaded ? { ok: false, why: "stopped", error: STOPPED } : { ok: false, why: "not-installed", error: CAD_NOT_INSTALLED };
  }
  if (answer.type === "missing") {
    end(w);
    return { ok: false, why: "not-installed", error: CAD_NOT_INSTALLED };
  }
  idle();
  if (answer.type === "refused") return { ok: false, why: "refused", error: answer.error };
  if (answer.type === "failed") return { ok: false, why: "failed", error: `The CAD engine couldn't work out that model (${answer.error}). Try simpler edges or move the parts a little.` };
  if (answer.type !== "done") return { ok: false, why: "stopped", error: STOPPED };
  const bytes = new Uint8Array(answer.bytes);
  const info = readCadInfo(bytes);
  state.lastJob = { ...answer.stats, ms: performance.now() - t0 };
  remember(key, { bytes, info });
  return { ok: true, info, bytes, cached: false, ms: performance.now() - t0 };
}

/**
 * One model through the CAD engine: its file (the meshes for the viewer, each part's finished size including its
 * joints, the joints' sizes and the checks), or one plain sentence why not. Checked at the door first, so a mistake in
 * the model's fields is answered without starting the engine.
 */
export function cadModel(payload: ModelPayload, o: { timeoutMs?: number } = {}): Promise<CadResult> {
  const problem = modelProblem(payload);
  if (problem) return Promise.resolve({ ok: false, why: "refused", error: problem });
  const key = keyOf(payload);
  const hit = cache.get(key);
  if (hit) return Promise.resolve({ ok: true, ...hit, cached: true, ms: 0 });
  const job = chain.then(() => run(payload, key, o.timeoutMs ?? TIMEOUT_MS)).catch((e): CadResult => ({ ok: false, why: "failed", error: `The CAD engine couldn't work out that model (${e instanceof Error ? e.message : String(e)}).` }));
  chain = job.catch(() => undefined);
  return job;
}

/** Whether the engine is running, and what it has done (for the checks and the notes' timings). */
export const cadEngineState = () => ({ started: !!worker, busy: !!pending, loaded: !!worker && loadedIn.has(worker), jobs: state.jobs, restarts: state.restarts, cached: cache.size, cacheBytes: [...cache.values()].reduce((n, e) => n + e.bytes.byteLength, 0), lastJob: state.lastJob });

/** Lets the engine go (the gateway closing; the tests). The cache is kept. */
export async function stopCadEngine() {
  if (idleTimer) clearTimeout(idleTimer);
  const w = worker;
  worker = null;
  if (w) await w.terminate();
}

/** For the tests only: point at other packages, kill the worker mid-job, forget the cache, idle sooner. */
export const cadForTests = {
  setPackages(p?: Partial<CadPackages>) {
    packages = p;
    end(worker);
  },
  killWorker() {
    void worker?.terminate();
  },
  clearCache() {
    cache.clear();
  },
  setIdle(ms: number) {
    idleMs = ms;
  },
};
