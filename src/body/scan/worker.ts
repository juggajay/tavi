// The body scan's measuring, in a worker thread so the server stays responsive: read the recording (the app's upload
// folder, or a Record3D file), measure it (engine.ts, with stage 2 from girth.ts when present), and send progress, then
// the result and a few colour pictures for thumbnails (JPEG bytes as they were recorded, never decoded or sent on).
import { parentPort, workerData } from "node:worker_threads";
import { measureFile, type Job } from "./measure-file.js";

const job = workerData as Job;
try {
  const out = await measureFile(job, p => parentPort!.postMessage({ type: "progress", p }));
  parentPort!.postMessage({ type: "done", ...out });
} catch (error) {
  parentPort!.postMessage({ type: "failed", why: error instanceof Error ? error.message : "The scan could not be measured." });
}
