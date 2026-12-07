// Bringing a recording in from his own apps (the phone's scan page or the desktop's Body part): a Record3D recording is
// 50 to 300 MB, too big for one request, so the page sends it in 4 MB pieces, each at its offset; a piece that didn't
// arrive is sent again from where the PC says it got to. The owner's signed-in apps only (hq/api.ts checks that
// before any of these routes); the pieces are written under the data folder (body/scans/incoming/), never served, and
// once whole the file is taken in like any scan and measured.
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { INCOMING_DIR, takeIn } from "./service.js";

export const CHUNK = 4 * 1024 * 1024, MAX_RECORDING = 400 * 1024 * 1024;
const UP_ID = /^up_[a-f0-9]{16}$/;
type Upload = { id: string; bytes: number; name: string; setUp: string | null; started: number };
const uploads = new Map<string, Upload>();
const fileOf = (id: string) => path.join(INCOMING_DIR, `${id}.r3d.part`);
const received = (id: string) => existsSync(fileOf(id)) ? statSync(fileOf(id)).size : 0;

/** Begin: the file's name and size (and the set-up test group, when it is one). */
export function startUpload(data: Record<string, unknown>, now = Date.now()) {
  const name = typeof data.name === "string" ? data.name.slice(0, 200) : "";
  if (!/\.r3d$/i.test(name)) throw new Error("Choose a Record3D recording (a file ending .r3d).");
  const bytes = data.bytes;
  if (typeof bytes !== "number" || !Number.isInteger(bytes) || bytes < 1000) throw new Error("That file is empty or too small to be a recording.");
  if (bytes > MAX_RECORDING) throw new Error(`That recording is over ${MAX_RECORDING / 1048576} MB. Record for 20 to 40 seconds.`);
  const setUp = typeof data.set_up === "string" && /^setup_[a-f0-9]{12}$/.test(data.set_up) ? data.set_up : null;
  for (const [id, u] of uploads) if (now - u.started > 6 * 3600_000) { uploads.delete(id); rmSync(fileOf(id), { force: true }); }
  if (uploads.size >= 3) { const oldest = [...uploads.values()].sort((a, b) => a.started - b.started)[0]; uploads.delete(oldest.id); rmSync(fileOf(oldest.id), { force: true }); }
  const id = `up_${randomBytes(8).toString("hex")}`;
  mkdirSync(INCOMING_DIR, { recursive: true });
  uploads.set(id, { id, bytes, name, setUp, started: now });
  return { id, chunk: CHUNK, received: 0 };
}
const one = (id: string) => { const u = UP_ID.test(id) ? uploads.get(id) : undefined; if (!u) throw new Error("That upload has ended. Pick the recording again."); return u; };
/** Where it got to (to resume). */
export const uploadState = (id: string) => { const u = one(id); return { id, bytes: u.bytes, received: received(id) }; };
/** One piece at its offset, read from the request as it comes (at most a piece and a little). */
export async function putChunk(id: string, offset: number, stream: AsyncIterable<Buffer> | undefined) {
  const u = one(id), have = received(id);
  if (!stream) throw new Error("No piece arrived.");
  if (!Number.isInteger(offset) || offset !== have) { for await (const _ of stream) { /* drain */ } return { id, received: have, again: true }; }
  const out = createWriteStream(fileOf(id), { flags: "a" });
  let n = 0;
  try {
    for await (const c of stream) {
      n += c.length;
      if (n > CHUNK + 1024 || have + n > u.bytes) throw new Error("That piece is larger than it should be.");
      if (!out.write(c)) await new Promise(r => out.once("drain", r));
    }
  } catch (e) { out.destroy(); throw e; }
  await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => err ? reject(err) : resolve()));
  return { id, received: received(id) };
}
/** Whole: taken in as a scan and measured. */
export function finishUpload(id: string) {
  const u = one(id);
  if (received(id) !== u.bytes) throw new Error(`Only ${received(id)} of ${u.bytes} bytes arrived. Send the rest.`);
  uploads.delete(id);
  const scan = takeIn({ kind: "r3d", from: fileOf(id), set_up: u.setUp });
  return { scan };
}
/** Half-sent pieces left from before a restart. */
export function clearPageUploads() {
  if (!existsSync(INCOMING_DIR)) return;
  for (const f of readdirSync(INCOMING_DIR)) if (/^up_[a-f0-9]{16}\.r3d\.part$/.test(f) && !uploads.has(f.slice(0, 19))) rmSync(path.join(INCOMING_DIR, f), { force: true });
}
