import { createReadStream } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getDoc, getFolder } from "./library.js";

/** What a kept file is, by its ending, so his phone opens it in the right viewer. Always a download, never shown in the
 *  app's own window, and never sniffed; anything else stays plain bytes. */
const TYPES: Record<string, string> = {
  ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".zip": "application/zip",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".csv": "text/csv; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};

export async function fileDownload(req: IncomingMessage, res: ServerResponse, pathname: string) {
  const m = /^\/api\/files\/(doc_[a-f0-9]{16})\/download$/.exec(pathname);
  if (!m || req.method !== "GET") return false;
  const d = getDoc(m[1]), f = d && getFolder(d.folder_id);
  try {
    if (!d || !f?.enabled) throw new Error();
    const root = await realpath(f.path), actual = await realpath(d.path), rel = path.relative(root, actual);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || actual.toLowerCase() !== path.resolve(d.path).toLowerCase()) throw new Error();
    let part = root;
    for (const name of rel.split(path.sep)) { part = path.join(part, name); if ((await lstat(part)).isSymbolicLink()) throw new Error(); }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(d.name).toLowerCase()] ?? "application/octet-stream", "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(d.name)}`, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
    const stream = createReadStream(actual); stream.on("error", () => res.destroy()); stream.pipe(res);
  } catch { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("That file is no longer available."); }
  return true;
}
