// The CAD engine as a service on the PC: cadModel(payload) gives one model's file (src/shared/model3d/cadWire.ts:
// each part's mesh, sharp edges, finished size and checks), or one plain sentence why not. The engine runs in a
// worker thread (src/cad/worker.ts), started on the first model that needs it, never at start-up, and let go after
// ten minutes idle. One job at a time. Results are kept by a hash of the parts (the solids depend on nothing else),
// so the same model again is instant. A job that takes too long, or a worker that dies, is answered plainly and the
// next job gets a fresh worker. Only models that use the CAD fields come here (usesCad); the rest never touch it,
// except for a STEP file, which only the engine can write and is made only when asked for (cadStep).
// Four kinds of job: the model's file (cadModel), a STEP file of the whole model (cadStep), each part's outline seen
// face on with its true arcs and circles, for a part's DXF (cadOutlines), and the views a shop drawing draws, its
// hidden lines worked out by the engine (cadViews).
import { createHash } from "node:crypto";
import { Worker } from "node:worker_threads";
import { type CadModelInfo, decodeCad, partsText, readCadInfo } from "../shared/model3d/cadWire.js";
import { type CadDrawn, cadDrawn, withCadMeshes } from "../shared/model3d/cadMesh.js";
import type { BuiltModel } from "../shared/model3d/build.js";
import { usesCad } from "../shared/model3d/cadFields.js";
import type { ModelPayload } from "../shared/protocol.js";
import { modelProblem } from "../store/model.js";
import { type Member, membersOf, mergeMembers } from "./members.js";
import type { CadPackages } from "./oc.js";
import type { CadOutline, CadOutlineAsk, CadStepCheck, CadView, CadViewAsk, FromWorker, ToWorker } from "./worker.js";

export type { CadOutline, CadOutlineAsk, CadStepCheck, CadView, CadViewAsk } from "./worker.js";
export const CAD_NOT_INSTALLED = "The CAD engine isn't installed on this PC, so joints, rounded edges, holes and curved outlines can't be worked out. Running npm install in Tavi's folder fixes it.";
const STOPPED = "The CAD engine stopped while working out that model. It starts afresh for the next one: try again.";
/** Raise this when the engine's output changes, so nothing older is served from the cache (2: small curves meshed no
 *  finer than they need to be, and a dowel placed with its piece in an arrangement; 3: each part's box corner and what
 *  was made on it, for the shop drawings; 4: mitres, haunches, half-blind dovetails and panel grooves, a groove's
 *  tenon its width, and splines and mitre dowels turned in their own frames; 5: an arrangement worked out a piece at a
 *  time, its pieces measured against each other, and its views drawn with each piece where it stands; 6: a panel
 *  groove stopped short of its mate's ends). */
const ENGINE_REV = "6";
const TIMEOUT_MS = 60_000;
/** The longest any one job may take: a whole arrangement's STEP file or drawings (timeFor). */
const MOST_MS = 10 * 60_000;
const CACHE_MOST = 32;
const CACHE_BYTES = 96 * 2 ** 20;

type Failure = { ok: false; why: "refused" | "not-installed" | "too-long" | "stopped" | "failed"; error: string };
export type CadResult = { ok: true; info: CadModelInfo; bytes: Uint8Array; cached: boolean; ms: number } | Failure;
/** A STEP file of the whole model (millimetres), with what reading it back found. */
export type CadStepResult = { ok: true; bytes: Uint8Array; check: CadStepCheck; cached: boolean; ms: number } | Failure;
/** Each asked-for part's outline seen face on: lines, true arcs and true circles, in millimetres. */
export type CadOutlinesResult = { ok: true; outlines: CadOutline[]; cached: boolean; ms: number } | Failure;
/** The views asked for, each part's edges seen and (when asked) behind, in millimetres on the paper. */
export type CadViewsResult = { ok: true; views: CadView[]; cached: boolean; ms: number } | Failure;
type JobStats = { load_ms?: number; wasm_mb: number; rss_mb: number; ms: number };
type Kept = { bytes: Uint8Array; info?: CadModelInfo; extra?: unknown };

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
const cache = new Map<string, Kept>();

/** The same parts always hash the same (keys in order: partsText). */
const keyOf = (m: ModelPayload) => createHash("sha256").update(ENGINE_REV).update(partsText(m.parts)).digest("hex");
/** What a model's CAD result is kept under: the same parts give the same key (a route can send it as its ETag). */
export const cadKey = keyOf;
/** The hash of the parts alone (no engine revision): what the viewer works out from the parts it is drawing, to be sure
 *  the file it fetched is theirs. */
export const partsHash = (m: ModelPayload) => createHash("sha256").update(partsText(m.parts)).digest("hex");

function remember(key: string, entry: Kept) {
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

type Job = { type: "build"; payload: ModelPayload } | { type: "step"; payload: ModelPayload } | { type: "outlines"; payload: ModelPayload; ask: CadOutlineAsk[] } | { type: "views"; payload: ModelPayload; asks: CadViewAsk[] };

/** One job through the worker (queued behind any other): its bytes and what came with them, or why not. */
async function run(job: Job, key: string, timeoutMs: number): Promise<({ ok: true } & Kept & { cached: boolean; ms: number }) | Failure> {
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
    w.postMessage({ ...job, id } satisfies ToWorker);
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
  const kept: Kept = { bytes, ...(job.type === "build" ? { info: readCadInfo(bytes) } : {}), ...(answer.extra !== undefined ? { extra: answer.extra } : {}) };
  state.lastJob = { ...answer.stats, ms: performance.now() - t0 };
  remember(key, kept);
  return { ok: true, ...kept, cached: false, ms: performance.now() - t0 };
}

/** Checked at the door, then queued: the same for every kind of job. */
function queued(payload: ModelPayload, job: Job, key: string, timeoutMs: number) {
  const problem = modelProblem(payload);
  if (problem) return Promise.resolve<Failure>({ ok: false, why: "refused", error: problem });
  const hit = cache.get(key);
  if (hit) return Promise.resolve({ ok: true as const, ...hit, cached: true, ms: 0 });
  const p = chain.then(() => run(job, key, timeoutMs)).catch((e): Failure => ({ ok: false, why: "failed", error: `The CAD engine couldn't work out that model (${e instanceof Error ? e.message : String(e)}).` }));
  chain = p.catch(() => undefined);
  return p;
}

/**
 * One model through the CAD engine: its file (the meshes for the viewer, each part's finished size including its
 * joints, the joints' sizes and the checks), or one plain sentence why not. Checked at the door first, so a mistake in
 * the model's fields is answered without starting the engine.
 */
export async function cadModel(payload: ModelPayload, o: { timeoutMs?: number } = {}): Promise<CadResult> {
  const members = payload.arrangement ? membersOf(payload) : null;
  if (members) return arranged(payload, members, o);
  // (an arrangement that can't be split, a joint between two pieces: whole, as before, with a model's time for each)
  const r = await queued(payload, { type: "build", payload }, keyOf(payload), o.timeoutMs ?? timeFor(payload));
  return r.ok ? { ok: true, info: r.info!, bytes: r.bytes, cached: r.cached, ms: r.ms } : r;
}

/**
 * An arrangement a piece at a time (src/cad/members.ts): each piece that uses the fields checked at the door, queued,
 * timed and kept as a model of its own (two of the same cabinet: one job), then the pieces put into one file where they
 * stand and measured against each other. A piece that can't be had answers for the whole, naming the piece. The file
 * put together is not kept (its pieces are; putting them together again is quick).
 */
async function arranged(payload: ModelPayload, members: Member[], o: { timeoutMs?: number }): Promise<CadResult> {
  const problem = modelProblem(payload);
  if (problem) return { ok: false, why: "refused", error: problem };
  const t0 = performance.now();
  const files: Uint8Array[] = [];
  let cached = true;
  for (const mb of members) {
    const r = await queued(mb.payload, { type: "build", payload: mb.payload }, keyOf(mb.payload), o.timeoutMs ?? TIMEOUT_MS);
    if (!r.ok) return r.why === "refused" || r.why === "failed" ? { ...r, error: `${mb.name}: ${r.error}` } : r;
    files.push(r.bytes);
    cached &&= r.cached;
  }
  const bytes = mergeMembers(members, files);
  return { ok: true, info: readCadInfo(bytes), bytes, cached, ms: performance.now() - t0 };
}

/** A job on a whole model at once (its STEP file, its drawings' views, its parts' outlines): a model's time, and for an
 *  arrangement a model's time for each piece that uses the fields, up to ten minutes. */
function timeFor(m: ModelPayload) {
  const pieces = m.arrangement ? m.arrangement.pieces.filter((pc) => usesCad({ parts: m.parts.filter((p) => pc.parts.includes(p.id)) })).length : 1;
  return Math.min(TIMEOUT_MS * Math.max(1, pieces), MOST_MS);
}

/**
 * The whole model as a STEP file (AP214, millimetres): every finished part as a solid of its own, named and coloured,
 * placed as in the model (an arrangement's pieces where they stand). Read back by the engine before it is given out:
 * the same number of solids, each volume within 0.01 mm³. Any model, made only when asked for.
 */
export async function cadStep(payload: ModelPayload, o: { timeoutMs?: number } = {}): Promise<CadStepResult> {
  const key = `step:${keyOf(payload)}`;
  const r = await queued(payload, { type: "step", payload }, key, o.timeoutMs ?? timeFor(payload));
  return r.ok ? { ok: true, bytes: r.bytes, check: r.extra as CadStepCheck, cached: r.cached, ms: r.ms } : r;
}

/**
 * Parts' outlines seen face on (src/shared/drawing/dxf.ts writes them): for each part asked for (its id, and the turn
 * from its own frame to the frame it is drawn in), the edges seen looking along +y of that frame, its x across and z
 * up: straight lines, true arcs and true circles; anything else (an oval's edge) as points along it.
 */
export async function cadOutlines(payload: ModelPayload, ask: CadOutlineAsk[], o: { timeoutMs?: number } = {}): Promise<CadOutlinesResult> {
  const key = `outlines:${createHash("sha256").update(keyOf(payload)).update(JSON.stringify(ask)).digest("hex")}`;
  const r = await queued(payload, { type: "outlines", payload, ask }, key, o.timeoutMs ?? timeFor(payload));
  return r.ok ? { ok: true, outlines: r.extra as CadOutline[], cached: r.cached, ms: r.ms } : r;
}

/**
 * The views a shop drawing draws of a model that uses the CAD fields (src/drawings/exact.ts asks): each ask's parts
 * looked at as it says, with the engine's own hidden-line removal; kept like any other job, by the parts and the asks.
 */
export async function cadViews(payload: ModelPayload, asks: CadViewAsk[], o: { timeoutMs?: number } = {}): Promise<CadViewsResult> {
  const key = `views:${createHash("sha256").update(keyOf(payload)).update(JSON.stringify(asks)).digest("hex")}`;
  const r = await queued(payload, { type: "views", payload, asks }, key, o.timeoutMs ?? timeFor(payload));
  return r.ok ? { ok: true, views: JSON.parse(new TextDecoder().decode(r.bytes)) as CadView[], cached: r.cached, ms: r.ms } : r;
}

/**
 * For what is made from a model (the cut list, labels, cutting layouts, checks, 3D files, line pictures): the engine's
 * result for a model that uses its fields, or why it can't be had (they then use the plain boards and say so in a
 * plain sentence); null for a model without them, which never starts the engine.
 */
export const cadFor = (payload: ModelPayload): Promise<CadResult> | null => (usesCad(payload) ? cadModel(payload) : null);

/**
 * A model's plain build (buildModel with meshes) with the engine's exact shapes in (cadMesh.ts withCadMeshes), for the
 * files and pictures made here on the PC: the GLB and Blender's files, the line pictures. A model without the CAD
 * fields: the build as given, and the engine never starts. One whose shapes can't be had: the build as given, and the
 * plain sentence why (said: to pass on).
 */
export async function cadDrawnBuild(payload: ModelPayload, built: BuiltModel): Promise<{ built: BuiltModel; drawn?: CadDrawn[]; said?: string }> {
  const job = cadFor(payload);
  if (!job) return { built };
  const r = await job;
  if (!r.ok) return { built, said: r.error };
  const { info, arrays } = decodeCad(r.bytes);
  const drawn = cadDrawn(payload, info, arrays);
  return typeof drawn === "string" ? { built, said: drawn } : { built: withCadMeshes(built, drawn), drawn };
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
