// A plan to tap through (show_tap_plan, 16 December 2026). A sheet shown with the things on it that have details of their
// own (doors with their hardware, windows, fittings): each tag found on the sheet by its exact text, every place it is
// printed, and what its card says. The owner taps a tag in Tavi's viewer and its card comes up; closing it leaves the
// plan where it was. For people without Tavi it is saved as a PDF (the plan with a link on each tag, then one small
// phone-shaped page per item, each with a way back that keeps the zoom) and as one web page that works with no
// connection.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { cropSheet, describeSheet, findSheet, sheetWords, type Sheet, type Word } from "./library.js";
import { renderJpeg, ROOT, tapPdf } from "./engine.js";
import { sheetById } from "./tiles.js";
import { createItem, getItem, MAX_TAPS, publishItem, updateItem } from "../store/items.js";
import { getDoc, MODELS_DIR, registerMadeFile } from "../files/library.js";
import { fileMeta, itemAccess, itemBot } from "../hq/ownership.js";
import { newTurn, type TurnInfo } from "../brain/turn.js";
import type { Box, Item, SheetPayload, Tap, TapFile } from "../shared/protocol.js";

/** An item's PDF page: this much of the plan's width wide, and TAP_SHAPE times as tall as it is wide (a phone's screen). At the
 *  zoom he reads the plan at on his phone (about an eighth of an A1 sheet across the screen) an item's page fills the screen. */
export const TAP_W = 1 / 8;
export const TAP_SHAPE = 2;
/** The web page's plan picture: at most this many pixels (iPhones draw pictures up to about 16.7 million whole). */
export const PAGE_PIXELS = 16_000_000;
const PAGE_QUALITY = 80;
/** A card's picture in the web page, pixels wide. */
const PICTURE_PX = 1000;
/** Most places one tag can sit on a plan. */
const MAX_PLACES = 12;
const MAX_SHOWN = 5; // as show_drawing: what fits on his screen in one turn

type SheetDims = Sheet & { width_pt?: number; height_pt?: number };
const asBox = (b: number[]) => b.map((v) => Math.min(1, Math.max(0, v))) as Box;
/** A word or tag as compared: brackets and stops round it dropped, dashes made plain, any case. */
const plain = (t: string) => t.normalize("NFKC").replace(/[\u2010-\u2015\u2212]/g, "-").replace(/^[([{"'\u201c\u2018]+|[)\]}"'\u201d\u2019,;:.!?]+$/g, "").toLowerCase();

/**
 * Every place a tag is printed on a sheet: its words exactly (any case, with brackets or a full stop round it), whole, so
 * D1 never finds D10 or D1A. A tag of two words ("WC 1") is two words side by side on one line. The same word drawn twice
 * on top of itself (some drawings do) counts once.
 */
export function tagPlaces(ws: Word[], tag: string): Box[] {
  const want = tag.split(/\s+/).map(plain).filter(Boolean);
  if (!want.length) return [];
  const out: Box[] = [];
  for (let i = 0; i + want.length <= ws.length; i++) {
    const run = ws.slice(i, i + want.length);
    if (!run.every((w, j) => plain(w[4]) === want[j])) continue;
    const h = Math.max(...run.map((w) => w[3] - w[1]));
    if (run.some((w, j) => j && (Math.abs(w[1] - run[j - 1][1]) > h * 0.6 || w[0] - run[j - 1][2] > h * 3))) continue;
    const b = asBox([Math.min(...run.map((w) => w[0])), Math.min(...run.map((w) => w[1])), Math.max(...run.map((w) => w[2])), Math.max(...run.map((w) => w[3]))]);
    if (out.some((o) => Math.abs(o[0] - b[0]) < h * 0.3 && Math.abs(o[1] - b[1]) < h * 0.3)) continue;
    out.push(b.map((v) => Number(v.toFixed(5))) as Box);
  }
  return out;
}

/** A line of a sheet round a found word (a schedule's row): the words on its line that run on from it, and a little room above and below. */
export function lineAround(ws: Word[], at: Box): Box {
  const h = at[3] - at[1], mid = (at[1] + at[3]) / 2;
  const line = ws.filter((w) => Math.abs((w[1] + w[3]) / 2 - mid) < h * 0.5).sort((a, b) => a[0] - b[0]);
  let x0 = at[0], x1 = at[2];
  // out from the word either way while the gaps are table-sized (a row's cells), never across the sheet
  for (const w of line.filter((w) => w[0] >= at[2])) if (w[0] - x1 < 0.15) x1 = Math.max(x1, w[2]); else break;
  for (const w of line.filter((w) => w[2] <= at[0]).reverse()) if (x0 - w[2] < 0.15) x0 = Math.min(x0, w[0]); else break;
  return asBox([x0 - 0.008, at[1] - h * 0.7, x1 + 0.008, at[3] + h * 0.7]);
}

export type TapPicture = { sheet: string; project?: string; around?: string; box?: number[]; caption?: string };
export type TapInput = { tag: string; title: string; rows?: { label: string; value: string }[]; note?: string; box?: number[]; picture?: TapPicture };
export type ShowTapPlanArgs = { sheet: string; project?: string; title: string; items: TapInput[] };

/** The plan on his screen with its tags to tap; what was placed, and which tags weren't found so the bot can fix them. */
export async function showTapPlan(turn: TurnInfo, a: ShowTapPlanArgs) {
  const s = findSheet(a.sheet, a.project) as SheetDims | undefined;
  if (!s) return { error: `No sheet "${a.sheet}" found. Use list_sheets or search_drawings.` };
  if (turn.items.length >= MAX_SHOWN) return { error: `Already showing ${MAX_SHOWN} things this turn; that's the most that fit.` };
  if (a.items.length > MAX_TAPS) return { error: `At most ${MAX_TAPS} items on one plan. Split it, e.g. one plan per floor.` };
  const ws = await sheetWords(s);
  const taps: Tap[] = [], notFound: string[] = [], repeated: string[] = [], many: Record<string, number> = {}, twice: Record<string, number> = {};
  const pictures: { tag: string; reason: string }[] = [];
  const seen = new Set<string>();
  const sheetsFor = new Map<string, { s: SheetDims; ws: Word[] } | null>();
  for (const it of a.items) {
    const tag = it.tag.trim();
    if (!tag) continue;
    if (seen.has(plain(tag))) { repeated.push(tag); continue; }
    seen.add(plain(tag));
    const found = it.box?.length === 4 ? [asBox(it.box)] : tagPlaces(ws, tag);
    if (!found.length) { notFound.push(tag); continue; }
    if (found.length > MAX_PLACES) many[tag] = found.length;
    else if (found.length > 1) twice[tag] = found.length;
    const tap: Tap = { id: `t${taps.length + 1}`, tag: tag.slice(0, 40), boxes: found.slice(0, MAX_PLACES), title: (it.title ?? "").slice(0, 200), rows: (it.rows ?? []).slice(0, 40).map((r) => ({ label: String(r.label).slice(0, 200), value: String(r.value).slice(0, 2000) })), ...(it.note ? { note: it.note.slice(0, 2000) } : {}) };
    if (it.picture) {
      const p = it.picture, key = `${p.sheet}\u0000${p.project ?? a.project ?? s.project}`;
      if (!sheetsFor.has(key)) {
        const ps = findSheet(p.sheet, p.project ?? a.project ?? s.project) as SheetDims | undefined;
        sheetsFor.set(key, ps ? { s: ps, ws: await sheetWords(ps) } : null);
      }
      const got = sheetsFor.get(key);
      let box: Box | null = null;
      if (!got) pictures.push({ tag, reason: `No sheet "${p.sheet}".` });
      else if (p.box?.length === 4) box = asBox(p.box);
      else if (p.around) {
        const hit = tagPlaces(got.ws, p.around)[0];
        if (hit) box = lineAround(got.ws, hit);
        else pictures.push({ tag, reason: `"${p.around}" isn't on ${got.s.sheet_no ?? p.sheet} as whole words; give a box instead.` });
      } else pictures.push({ tag, reason: "Give around (text on that sheet) or a box." });
      if (got && box && box[2] > box[0] && box[3] > box[1]) {
        try {
          const crop = await cropSheet(got.s, box, 1400);
          tap.picture = { sheet_id: got.s.id, box, src: `/api/drawings/crop/${crop.id}.png`, ...(p.caption ? { caption: p.caption.slice(0, 200) } : {}) };
        } catch { pictures.push({ tag, reason: "That part of the sheet couldn't be drawn." }); }
      }
    }
    taps.push(tap);
  }
  if (!taps.length) return { error: `None of the tags were found on ${describeSheet(s)}${ws.length ? "" : " (it has no text to search, so give each item a box: look with view_drawing)"}. Check how they are written with find_on_sheet and try again.`, not_found: notFound };
  const aspect = s.width_pt && s.height_pt ? s.width_pt / s.height_pt : Math.SQRT2;
  const payload: SheetPayload = { sheet_id: s.id, sheet_no: s.sheet_no, title: s.title, revision: s.revision, status: s.status, project: s.project, aspect, marks: [], view: [0, 0, 1, 1], taps };
  const item = createItem(turn, { kind: "sheet", title: a.title, source: describeSheet(s), payload });
  publishItem(item, turn);
  return {
    item,
    placed: taps.length,
    ...(Object.keys(twice).length ? { in_more_than_one_place: twice } : {}),
    ...(notFound.length ? { not_found: notFound } : {}),
    ...(repeated.length ? { given_twice: repeated } : {}),
    ...(Object.keys(many).length ? { too_many_places: many } : {}),
    ...(pictures.length ? { pictures_missing: pictures } : {}),
  };
}

/* ---------------- the two files ---------------- */

const kept = (f: TapFile | undefined) => !!f && !!getDoc(f.file_id) && existsSync(getDoc(f.file_id)!.path);
const fileBase = (title: string) => title.replace(/[^a-zA-Z0-9 -]/g, " ").trim().replace(/\s+/g, " ").slice(0, 80) || "Plan";

/**
 * The plan saved as a PDF and as one web page, kept with the item (made once; asked again, the same files). Both files
 * belong to the item and its maker, as a saved page's file does.
 */
export async function saveTapPlan(turn: TurnInfo, id: string, deps: { pdf?: typeof tapPdf } = {}, show = false) {
  const item = getItem(id);
  const p = item?.kind === "sheet" ? item.payload : null;
  if (!item || !p?.taps?.length) return { error: "Choose a plan to tap through that has already been shown (show_tap_plan)." };
  const refusal = itemAccess(turn, item);
  if (refusal) return { error: refusal };
  if (!turn.persist) return { test: true, message: "Nothing was saved on this test turn." };
  let files = p.files ?? {};
  if (!kept(files.pdf) || !kept(files.page)) {
    const s = sheetById(p.sheet_id);
    if (!s) return { error: "That drawing's file isn't kept any more, so the plan can't be saved." };
    const folder = path.join(MODELS_DIR, "plans");
    await mkdir(folder, { recursive: true });
    const base = path.join(folder, `${fileBase(item.title)} - ${item.id.slice(-6)}`);
    const made = { item: item.id, made_by_bot: itemBot(item), kind: "tap plan" };
    const link = (doc: { id: string; name: string; size?: number | null }): TapFile => ({ file_id: doc.id, name: doc.name, href: `/api/items/${item.id}/tap-plan-file?file=${doc.id}`, bytes: doc.size ?? 0 });
    const next: { pdf?: TapFile; page?: TapFile } = {};
    await (deps.pdf ?? tapPdf)(pdfSpec(item, p, s, `${base}.pdf`));
    next.pdf = link(await registerMadeFile(`${base}.pdf`, { ...made, format: "pdf" }));
    await writeFile(`${base}.html`, await tapPage(item, p, s), "utf8");
    next.page = link(await registerMadeFile(`${base}.html`, { ...made, format: "html" }));
    files = next;
    updateItem(item.id, { payload: { files } });
  }
  // asked for by talking: both come up on his screen as files to open or save, the way a bot sends him a file (on the
  // phone, that's how they're sent on; the plan's own caption has no Share, to keep the phone's first load as it was)
  if (show) for (const [f, label, text] of [
    [files.pdf!, "PDF", "The plan, with a link on each tag to a small page of its details, and Back to plan on each. Open it, then send it on from there."],
    [files.page!, "Web page", "The same as one web page file. In a browser, tap a tag to see its details. A phone's quick preview may not let it work, so the PDF is the one to send."],
  ] as const) publishItem(createItem(turn, { kind: "doc", title: f.name, source: item.title, payload: { file_id: f.file_id, name: f.name, part_label: label, text, more: false } }), turn);
  return {
    item_id: item.id,
    files: [
      { kind: "PDF: the plan with a link on each tag, and a small page for each item with a way back to the plan", name: files.pdf!.name, file_id: files.pdf!.file_id, download: files.pdf!.href },
      { kind: "web page: one .html file; in a browser, tap a tag to see its details (a phone's quick preview may not)", name: files.page!.name, file_id: files.page!.file_id, download: files.page!.href },
    ],
  };
}

function pdfSpec(item: Item, p: SheetPayload, s: SheetDims, out: string) {
  return {
    out, title: item.title, source: item.source, tap_w: TAP_W, tap_shape: TAP_SHAPE,
    plan: { pdf: s.path!, page: s.page },
    taps: p.taps!.map((t) => {
      const ps = t.picture ? sheetById(t.picture.sheet_id) : null;
      return { tag: t.tag, title: t.title, rows: t.rows, ...(t.note ? { note: t.note } : {}), boxes: t.boxes, ...(ps && t.picture ? { picture: { pdf: ps.path!, page: ps.page, box: t.picture.box, ...(t.picture.caption ? { caption: t.picture.caption } : {}) } } : {}) };
    }),
  };
}

/* ---------------- the web page ---------------- */

let bundled: Promise<{ js: string; css: string }> | null = null;
/** The viewer and its card for the web page, built from the apps' own code the first time (the esbuild that comes with tsx). */
function viewerCode() {
  return (bundled ??= (async () => {
    const { build } = await import("esbuild");
    const r = await build({
      entryPoints: [path.join(ROOT, "ui", "src", "shared", "sheet-viewer", "tap-page.ts")],
      bundle: true, format: "iife", write: false, minify: true, target: "es2020", outdir: "tap-page", legalComments: "none", logLevel: "silent",
      // the sketch pad's button never shows in the file
      plugins: [{ name: "no-pad", setup(b) {
        b.onResolve({ filter: /pad-sheet$/ }, () => ({ path: "pad-sheet", namespace: "no-pad" }));
        b.onLoad({ filter: /.*/, namespace: "no-pad" }, () => ({ contents: "export const sheetButton = () => undefined;", loader: "js" }));
      } }],
    });
    return { js: r.outputFiles.find((f) => f.path.endsWith(".js"))!.text, css: r.outputFiles.find((f) => f.path.endsWith(".css"))?.text ?? "" };
  })().catch((e) => { bundled = null; throw e; }));
}

const TOKENS = ":root{--f-ui:system-ui,-apple-system,'Segoe UI',sans-serif;--ease-out:cubic-bezier(.22,1,.36,1);--shadow:#14121825;--scrim:#14121880;--bg:#F5EEE5;--raised:#FFFAF4;--hover:#E4D8CC;--ink:#27252B;--ink-2:#514C49;--ink-3:#62564F;--line:#C9BBB0;--accent:#B74717;--accent-ink:#A63B10;--accent-soft:#F2D8C7;--ring:#A63B10;--paper:#FFFAF4;--desk:#E4D8CC;color-scheme:light}@media(prefers-color-scheme:dark){:root{--bg:#17181D;--raised:#202127;--hover:#34343B;--ink:#F4E7D9;--ink-2:#D0C3B8;--ink-3:#B6ABA2;--line:#49454A;--accent:#F78A4F;--accent-ink:#FFA16E;--accent-soft:#443025;--ring:#FFA16E;--paper:#EDE4DA;--desk:#101115;color-scheme:dark}}";
const PAGE_CSS = "html,body{margin:0;height:100%;overflow:hidden;background:var(--desk);color:var(--ink);font-family:var(--f-ui);-webkit-text-size-adjust:100%}body{position:relative;display:flex;flex-direction:column}body>header{flex:none;padding:calc(env(safe-area-inset-top,0px) + 10px) calc(env(safe-area-inset-right,0px) + 16px) 10px calc(env(safe-area-inset-left,0px) + 16px);background:var(--bg);border-bottom:1px solid var(--line)}body>header b{display:block;font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}body>header span{display:block;margin-top:2px;font-size:12.5px;color:var(--ink-3);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}#plan{flex:1;min-height:0}";
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** One .html file: the plan as a picture inside it, its tags to tap, each card's picture inside it too. Only its own code runs; nothing is fetched. */
export async function tapPage(item: Item, p: SheetPayload, s: SheetDims): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "tavi-tap-"));
  try {
    const aspect = p.aspect || Math.SQRT2;
    const width = Math.round(Math.sqrt(PAGE_PIXELS * aspect));
    await renderJpeg(s.path!, s.page, [0, 0, 1, 1], path.join(dir, "plan.jpg"), width, PAGE_QUALITY);
    const picture = `data:image/jpeg;base64,${(await readFile(path.join(dir, "plan.jpg"))).toString("base64")}`;
    const taps: Tap[] = [];
    for (const [i, t] of p.taps!.entries()) {
      const ps = t.picture ? sheetById(t.picture.sheet_id) : null;
      let src: string | undefined;
      if (ps && t.picture) {
        try {
          const out = path.join(dir, `p${i}.jpg`);
          await renderJpeg(ps.path!, ps.page, t.picture.box, out, PICTURE_PX, PAGE_QUALITY);
          src = `data:image/jpeg;base64,${(await readFile(out)).toString("base64")}`;
        } catch { /* the card goes without its picture */ }
      }
      const { picture: pic, ...rest } = t;
      taps.push(src && pic ? { ...rest, picture: { ...pic, src } } : rest);
    }
    const sheet: SheetPayload = { ...p, taps, marks: [], view: [0, 0, 1, 1] };
    delete sheet.files;
    const data = JSON.stringify({ sheet, picture }).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    const { js, css } = await viewerCode();
    const script = js.replace(/<\/(script)/gi, "<\\/$1");
    const hash = createHash("sha256").update(script).digest("base64");
    const sub = [p.sheet_no, p.revision ? `Rev ${p.revision}` : "", `${taps.length} ${taps.length === 1 ? "item" : "items"} to tap`].filter(Boolean).join(" · ");
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'"><title>${esc(item.title)}</title><style>${TOKENS}${css}${PAGE_CSS}</style></head><body><header><b>${esc(item.title)}</b><span>${esc(sub)}</span></header><main id="plan"></main><noscript>This page needs scripts turned on to tap through the plan. The PDF does the same without them.</noscript><script type="application/json" id="plan-data">${data}</script><script>${script}</script></body></html>`;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ---------------- routes ---------------- */

/**
 * /api/items/<item>/tap-plan-file?file=<doc>: the PDF (opens in the browser, so a phone can read it and use its own
 * Share) or the web page (a download). POST /api/items/<item>/tap-plan-files makes them (the PC's Save to send).
 */
export async function tapPlanRoute(req: IncomingMessage, res: ServerResponse, url: URL, sameOrigin: (req: IncomingMessage) => boolean): Promise<boolean> {
  const serve = /^\/api\/items\/(itm_[\w]{1,40})\/tap-plan-file$/.exec(url.pathname);
  const make = /^\/api\/items\/(itm_[\w]{1,40})\/tap-plan-files$/.exec(url.pathname);
  const json = (code: number, body: unknown) => (res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }), res.end(JSON.stringify(body)), true);
  if (make && req.method === "POST") {
    if (!sameOrigin(req)) return json(403, { error: "Not from this app." });
    const item = getItem(make[1]);
    if (!item) return json(404, { error: "That plan isn't kept any more." });
    try {
      const r = await saveTapPlan(newTurn({ bot: itemBot(item) ?? undefined }), item.id);
      if ("error" in r) return json(400, r);
      const files = (getItem(item.id)?.payload as SheetPayload).files;
      return json(200, { files });
    } catch { return json(500, { error: "The plan's files couldn't be made just now." }); }
  }
  if (!serve || req.method !== "GET") return false;
  const file = getDoc(url.searchParams.get("file") ?? "");
  const meta = file ? fileMeta(file) : {};
  if (!file || file.type !== "made" || meta.kind !== "tap plan" || meta.item !== serve[1] || !existsSync(file.path)) return json(404, { error: "That plan's file isn't kept any more." });
  const name = `filename*=UTF-8''${encodeURIComponent(file.name)}`;
  const common = { "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };
  if (meta.format === "pdf") res.writeHead(200, { ...common, "Content-Type": "application/pdf", "Content-Disposition": `inline; ${name}` });
  else res.writeHead(200, { ...common, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; ${name}` });
  res.end(await readFile(file.path));
  return true;
}
