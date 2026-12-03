// The newsletter's PDF: the same page, printed to A4 by the PC's own Microsoft Edge with no window, in a fresh
// throwaway profile (never the owner's, never Tavi's browsing profile). That browser may not reach anything: scripts
// are off, it is offline, and every request is refused, so the PDF holds exactly what the saved page holds. One at a
// time, with a time limit, and the browser is always closed, whatever happened.
import { chromium } from "playwright-core";

export class PdfProblem extends Error {}
type Browserish = { newContext: (options: Parameters<import("playwright-core").Browser["newContext"]>[0]) => Promise<import("playwright-core").BrowserContext>; close: () => Promise<void> };
export type PdfDeps = { timeoutMs?: number; launch?: () => Promise<Browserish>; executablePath?: string };

const launchEdge = (executablePath?: string) => chromium.launch({ ...(executablePath ? { executablePath } : { channel: "msedge" }), headless: true, timeout: 30_000, args: ["--no-first-run", "--disable-extensions", "--disable-sync"] });

/** Plain words for what went wrong; the details of the browser's own message stay out of the conversation. */
function plain(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  if (/is not found at|distribution .* is not found|executable doesn't exist|ENOENT|spawn .* (?:ENOENT|EACCES)|failed to launch/i.test(text)) return "Microsoft Edge could not be started on this PC, so the PDF could not be made. The web page file was still made.";
  return "Edge stopped while making the PDF, so it could not be made this time. The web page file was still made.";
}

let line: Promise<unknown> = Promise.resolve();
/** The PDF's bytes, or a PdfProblem with a plain reason. Calls wait for each other so only one Edge runs for this. */
export function newsletterPdf(html: string, deps: PdfDeps = {}): Promise<Buffer> {
  const run = line.then(() => makePdf(html, deps));
  line = run.catch(() => undefined);
  return run;
}

async function makePdf(html: string, deps: PdfDeps): Promise<Buffer> {
  const limit = deps.timeoutMs ?? 60_000;
  const starting = (deps.launch ?? (() => launchEdge(deps.executablePath)))();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = (async () => {
    const browser = await starting;
    const context = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: "block", acceptDownloads: false });
    await context.route("**/*", route => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: limit });
    const pdf = await page.pdf({ printBackground: true, preferCSSPageSize: true, format: "A4", outline: false, tagged: true });
    if (pdf.length < 800 || pdf.toString("latin1", 0, 5) !== "%PDF-") throw new Error("not a PDF");
    return pdf;
  })();
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new PdfProblem("Edge took too long to make the PDF, so it was stopped. The web page file was still made.")), limit); })]);
  } catch (e) { throw e instanceof PdfProblem ? e : new PdfProblem(plain(e)); }
  finally {
    if (timer) clearTimeout(timer);
    work.catch(() => undefined);
    // Close it now if it started; if it is still starting, close it the moment it does. Never wait on it for ever.
    const closing = starting.then(b => b.close(), () => undefined).catch(() => undefined);
    await Promise.race([closing, new Promise(r => setTimeout(r, 5000))]);
  }
}
