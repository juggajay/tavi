// The face tracker for the eye check, the face check and the vision test: Google's MediaPipe Face Landmarker (the
// @mediapipe/tasks-vision package, Apache-2.0) run in the phone's browser. Its code, its WebAssembly and the model file
// (face_landmarker.task, beside this file) are the app's own files, hashed under /app/assets/ by the build and fetched
// only when a check that needs them opens; nothing comes from anywhere else, and no picture leaves the phone.
//
// MediaPipe also posts its own usage counts (the task's name, timings, the kind of phone; no pictures) to a Google
// address once a minute and when it closes. The app's page rules already refuse every address but its own; on top of
// that, while a tracker is loaded the page's fetch refuses any other address before a request is made, so not even
// an attempt leaves the phone.
import { FaceLandmarker } from "@mediapipe/tasks-vision";
import loader from "@mediapipe/tasks-vision/vision_wasm_internal.js?url";
import binary from "@mediapipe/tasks-vision/vision_wasm_internal.wasm?url";
import model from "./face_landmarker.task?url";

export type FacePoint = { x: number; y: number; z: number };
/** One frame: the 478 face points (0 to 1 across the picture), each eye's blink score, right eye first, and every
 * expression score by its MediaPipe name (the face check reads a few); null: no face. */
export type FaceLook = { points: FacePoint[]; blink: [number, number]; scores?: Record<string, number> } | null;
export type FaceTracker = { look(source: TexImageSource, at: number): FaceLook; close(): void; delegate: "GPU" | "CPU" };

let open = 0, own: typeof fetch | null = null;
const ours = (input: RequestInfo | URL) => {
  try { return new URL(input instanceof Request ? input.url : String(input), location.href).origin === location.origin; } catch { return false; }
};
function fence() {
  if (open++ > 0) return;
  own = globalThis.fetch;
  const kept = own;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => ours(input) ? kept(input, init) : Promise.reject(new TypeError("This app sends nothing to other addresses."));
}
function unfence() {
  if (open === 0 || --open > 0 || !own) return;
  globalThis.fetch = own; own = null;
}

async function make(delegate: "GPU" | "CPU", modelBytes: Uint8Array) {
  return FaceLandmarker.createFromOptions({ wasmLoaderPath: loader, wasmBinaryPath: binary }, {
    baseOptions: { modelAssetBuffer: modelBytes, delegate },
    runningMode: "VIDEO", numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: false,
  });
}

/** The files could not all be fetched (the connection dropped): the page offers to try again. */
export class NotFetched extends Error {}
/** done and total in bytes; total null when the PC didn't say a file's size. */
export type FaceProgress = (done: number, total: number | null) => void;
/**
 * The tracker's three files (its loader, its WebAssembly and the model: about 19 MB the first time, then the phone's own
 * cache, since the app's hashed files are kept for good), fetched here so the page can show how far along it is. The
 * loader and WebAssembly are then read by MediaPipe from that cache; the model's bytes are handed over directly.
 */
async function fetchFiles(progress?: FaceProgress): Promise<Uint8Array> {
  const sizes = new Map<string, number | null>(), got = new Map<string, number>();
  const tell = () => { const total = [...sizes.values()].every(n => n !== null) && sizes.size === 3 ? [...sizes.values()].reduce((a, b) => a! + b!, 0) : null; progress?.([...got.values()].reduce((a, b) => a + b, 0), total); };
  const one = async (url: string) => {
    let response: Response;
    try { response = await fetch(url, { cache: "force-cache" }); } catch { throw new NotFetched("The connection dropped."); }
    if (!response.ok || !response.body) throw new NotFetched("The PC didn't send the file.");
    const length = Number(response.headers.get("Content-Length"));
    sizes.set(url, Number.isFinite(length) && length > 0 ? length : null); got.set(url, 0); tell();
    const reader = response.body.getReader(), parts: Uint8Array[] = [];
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got.set(url, got.get(url)! + value.byteLength); tell(); }
    } catch { throw new NotFetched("The connection dropped."); }
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0; for (const p of parts) { out.set(p, at); at += p.byteLength; }
    return out;
  };
  const [, , bytes] = await Promise.all([one(loader), one(binary), one(model)]);
  return bytes;
}

/** The tracker, ready to read frames: the phone's graphics chip where it can, else its processor. */
export async function loadFace(progress?: FaceProgress): Promise<FaceTracker> {
  const modelBytes = await fetchFiles(progress);
  fence();
  let task: FaceLandmarker, delegate: "GPU" | "CPU" = "GPU";
  try {
    try { task = await make("GPU", modelBytes); } catch { delegate = "CPU"; task = await make("CPU", modelBytes); }
  } catch (error) { unfence(); throw error; }
  let last = -Infinity, closed = false;
  return {
    delegate,
    look(source, at) {
      if (closed) return null;
      // Video mode needs each frame's time to be later than the one before.
      last = Math.max(last + 1, Math.round(at));
      const found = task.detectForVideo(source, last);
      const points = found.faceLandmarks[0];
      if (!points?.length) return null;
      const scores = found.faceBlendshapes[0]?.categories ?? [];
      const score = (name: string) => scores.find(c => c.categoryName === name)?.score ?? NaN;
      // The blink shapes are named for his own face: eyeBlinkRight is his right eye.
      return { points: points.map(p => ({ x: p.x, y: p.y, z: p.z })), blink: [score("eyeBlinkRight"), score("eyeBlinkLeft")], scores: Object.fromEntries(scores.map(c => [c.categoryName, c.score])) };
    },
    close() {
      if (closed) return;
      closed = true;
      try { task.close(); } finally { unfence(); }
    },
  };
}
