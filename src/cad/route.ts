// GET /api/v2/model/<item>/cad (phone or PC, like the model's pictures beside it): the CAD engine's file for a model he
// was shown (src/shared/model3d/cadWire.ts: each part's exact shape, edges and finished size), for the 3D viewer to
// draw the real shapes. Read only: by item id, never a path; the engine works it out on the first ask and keeps it
// (src/cad/service.ts), and the file goes with its cache key as its ETag, so a screen that already has it is answered
// 304 without the engine. When the engine refuses or isn't there, the plain sentence comes back as JSON and the viewer
// keeps the plain parts. A model without joints, edges, holes or a profile never comes here (the viewer doesn't ask).
// The gateway compresses no responses, so neither does this one.
import type { IncomingMessage, ServerResponse } from "node:http";
import { usesCad } from "../shared/model3d/cadFields.js";
import { getItem } from "../store/items.js";
import { cadKey, cadModel, partsHash, type CadResult } from "./service.js";

export const NO_CAD = "That model has no joints, rounded edges, holes or curved outlines, so there's nothing for the CAD engine to work out; it's drawn from its plain parts.";

/** The status each kind of refusal is answered with: a model the engine can't make as asked, or an engine that can't
 *  work just now (missing, too long, stopped) or failed. */
const STATUS: Record<Exclude<CadResult, { ok: true }>["why"], number> = { refused: 422, "not-installed": 503, "too-long": 503, stopped: 503, failed: 500 };

/** Whether an If-None-Match header names this ETag (or any). */
const matches = (header: string | undefined, tag: string) => !!header && header.split(",").some((t) => ["*", tag].includes(t.trim().replace(/^W\//, "")));

export async function handleCadRoute(req: IncomingMessage, res: ServerResponse, url: URL, send: (res: ServerResponse, code: number, body: unknown) => void): Promise<boolean> {
  const m = /^\/api\/v2\/model\/(itm_[\w]{1,40})\/cad$/.exec(url.pathname);
  if (!m || (req.method !== "GET" && req.method !== "HEAD")) return false;
  const item = getItem(m[1]);
  if (!item || item.kind !== "model") return send(res, 404, { error: "not found" }), true;
  if (!usesCad(item.payload)) return send(res, 404, { error: NO_CAD, why: "plain" }), true;
  const tag = `"${cadKey(item.payload)}"`;
  const head = { ETag: tag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff", "X-Model-Parts": partsHash(item.payload) };
  if (matches(req.headers["if-none-match"], tag)) {
    res.writeHead(304, head);
    return res.end(), true;
  }
  const r = await cadModel(item.payload);
  if (!r.ok) return send(res, STATUS[r.why], { error: r.error, why: r.why }), true;
  res.writeHead(200, { ...head, "Content-Type": "application/octet-stream", "Content-Length": String(r.bytes.byteLength) });
  res.end(req.method === "HEAD" ? undefined : r.bytes);
  return true;
}
