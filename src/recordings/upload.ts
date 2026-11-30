import type { IncomingMessage } from "node:http";
import { mkdir, open, rename, unlink, realpath } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DRAWINGS_DIR } from "../drawings/library.js";
import { readOneFile } from "../files/library.js";
import { cleanOfficeName } from "../office/service.js";

export async function keepRecording(req: IncomingMessage) {
  const raw = req.headers["x-file-name"];
  if (typeof raw !== "string") throw new Error("Give the recording's file name.");
  const name = decodeURIComponent(raw), ext = path.extname(name).toLowerCase();
  if (![".m4a", ".mp3", ".wav"].includes(ext)) throw new Error("Choose an m4a, mp3 or wav recording.");
  const folder = path.join(DRAWINGS_DIR, "recordings"); await mkdir(folder, { recursive: true });
  if ((await realpath(folder)).toLowerCase() !== path.resolve(folder).toLowerCase()) throw new Error("The recordings folder cannot be a link.");
  const file = path.join(folder, `${cleanOfficeName(path.basename(name, ext))} - ${randomUUID().slice(0, 8)}${ext}`);
  const partial = `${file}.part`, handle = await open(partial, "wx");
  try {
    let size = 0, head = Buffer.alloc(0);
    for await (const chunk of req) {
      const data = Buffer.from(chunk); size += data.length;
      if (size > 200 * 1024 * 1024) throw new Error("Keep recordings under 200 MB.");
      if (head.length < 16) head = Buffer.concat([head, data.subarray(0, 16 - head.length)]);
      await handle.writeFile(data);
    }
    const valid = ext === ".wav" ? head.toString("ascii", 0, 4) === "RIFF" && head.toString("ascii", 8, 12) === "WAVE" : ext === ".m4a" ? head.toString("ascii", 4, 8) === "ftyp" : head.toString("ascii", 0, 3) === "ID3" || head.length > 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
    if (!valid) throw new Error("Those bytes do not match that kind of recording.");
    await handle.close(); await rename(partial, file);
  } catch (e) { await handle.close().catch(() => {}); await unlink(partial).catch(() => {}); throw e; }
  const d = await readOneFile(file, { by: "owner" });
  return { file: d.id, name: d.name };
}
