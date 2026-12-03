// The newsletter's two files, by the card they belong to (like a saved page's file): /api/items/<item>/newsletter-file
// ?file=<doc>. The PDF opens in the browser, so a phone can read it and use its own Share button. The web page is a
// download, or with view=1 a preview for the desktop's viewer, shown with the strictest rules: no scripts, nothing
// fetched, only inside Tavi's own page, and a story's link opens outside it.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { getDoc } from "../files/library.js";
import { fileMeta } from "../hq/ownership.js";

const PREVIEW_RULES = "sandbox allow-popups allow-popups-to-escape-sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

export async function newsletterFile(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  const route = /^\/api\/items\/(itm_[\w]{1,40})\/newsletter-file$/.exec(url.pathname);
  if (!route || req.method !== "GET") return false;
  const file = getDoc(url.searchParams.get("file") ?? "");
  const meta = file ? fileMeta(file) : {};
  if (!file || file.type !== "made" || meta.kind !== "newsletter" || meta.item !== route[1] || !existsSync(file.path)) {
    res.writeHead(404, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "That newsletter file isn't kept any more." }));
    return true;
  }
  const name = `filename*=UTF-8''${encodeURIComponent(file.name)}`;
  const common = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (meta.format === "pdf") res.writeHead(200, { ...common, "Content-Type": "application/pdf", "Content-Disposition": `inline; ${name}` });
  else if (url.searchParams.get("view") === "1") res.writeHead(200, { ...common, "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `inline; ${name}`, "Content-Security-Policy": PREVIEW_RULES });
  else res.writeHead(200, { ...common, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; ${name}` });
  res.end(await readFile(file.path));
  return true;
}
