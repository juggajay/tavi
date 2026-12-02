import "./pad.css";
import { blankDrawing, distance, refreshLengths, parseLength, setLineLength, setRectLength, snapPoint, measureWords, measureShort, newPiece, pieceSource, angleFromPoints, sheetPadUrl, quietSizes, isGiven, type Measure, type Piece, type Drawing, type DrawingThing } from "../../../src/shared/pad-drawing";
import type { Pt } from "../../../src/shared/protocol";
import { drawingBounds, hitThing, paintDrawing, paintTags, screenPoint, shiftThing, points, type View, type TagFace } from "./pad-paint";
import { clearDraft, keepDraft, loadDraft, savedDrawings, type Draft } from "./pad-save";
import { postDrawing, postPadPicture, postShown } from "./pad-save";
import { readDrawing } from "../../../src/store/pad-drawing";
import { changeDrawing, canFollowGesture } from "../../../src/shared/pad-changes";
import { tidyDrawing } from "../../../src/shared/pad-tidy";
import type { PadReport } from "../../../src/shared/pad-drawing";
import type { SurfaceCommand } from "../../../src/shared/protocol";
export { postDrawing as postPadDrawing } from "./pad-save";

export type PadOver = { file: string; src: string; w: number; h: number };
export type PadOpts = {
  prompt?: string; over?: PadOver; drawing?: Drawing;
  onSend?: (picture: Blob, info: { w: number; h: number; over?: string; drawing: Drawing }) => Promise<void | { file: string }>;
  onSent?: (file: string) => void;
  onClose?: () => void; onState?: (open: boolean) => void;
  onReport?: (report: PadReport | undefined) => void;
  /** The name of the bot he is working with, when the app knows it: the Show button says "Show Pebble". */
  bot?: () => string | undefined;
  /** Send a picture of the pad as it is on this screen to the bot. Left out, it goes to the gateway to hold for the bot. */
  onShow?: (picture: Blob) => Promise<void>;
  /** The picture has gone. Off a call the app sends his short line with it; on a call the voice is told by the gateway. */
  onShown?: () => void;
};
type PadCommand = Extract<SurfaceCommand, { cmd: "pad_change" | "pad_picture" }>;
type Tool = "pen" | "select" | "erase" | "line" | "rect" | "dim" | "note" | "mark" | "angle" | "piece";
type PadTag = TagFace & { thing: string; side?: "width" | "height"; measure?: Measure; bot: boolean };
/** How long a picture of the pad for a bot is on its long side, in pixels. */
const PICTURE_SIDE = 1400;
const copy = <T>(v: T): T => structuredClone(v);
const drawingKey = (v: Drawing | undefined) => JSON.stringify(v, (_, value) => value && typeof value === "object" && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
/** The bottom row's faces: drawn, so they look the same on every phone. */
const ICON = {"close":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M6 6l12 12M18 6L6 18\"/></svg>","undo":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M9 14L4 9l5-5\"/><path d=\"M4 9h10a6 6 0 0 1 0 12h-3\"/></svg>","redo":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M15 14l5-5-5-5\"/><path d=\"M20 9H10a6 6 0 0 0 0 12h3\"/></svg>","ink":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" aria-hidden=\"true\"><circle cx=\"12\" cy=\"12\" r=\"8\" fill=\"currentColor\"/></svg>","tools":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M12 5v14M5 12h14\"/></svg>","send":"<svg viewBox=\"0 0 24 24\" width=\"22\" height=\"22\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"2\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M12 19V5M5 12l7-7 7 7\"/></svg>"};
const button = (a: string, label: string, face = label) => `<button type="button" data-a="${a}" aria-label="${label}">${face}</button>`;
let current: Pad | null = null;
export const padOpen = () => !!current;
/** A bot's change to the open pad, or its request for a picture of the pad as this screen is drawing it. */
export function changeOpenPad(c: PadCommand) { if (c.cmd === "pad_picture") void current?.sendPictures(c.req); else current?.receive(c); }
/** Show a reply on the open pad for a while: it covers the conversation, and he may be waiting on the bot. */
export function sayOnPad(text: string) { current?.hear(text); }
export function openPad(o: PadOpts) { if (current) return current; if (o.drawing) o = { ...o, drawing: readDrawing(o.drawing) }; return current = new Pad(o); }
export async function openPadReady(o: PadOpts) {
  if (current) return current;
  if (o.over && (!o.over.w || !o.over.h)) {
    const image = new Image(); image.src = o.over.src;
    try { await image.decode(); } catch { return; }
    if (!image.naturalWidth || !image.naturalHeight) return;
    o = { ...o, over: { ...o.over, w: image.naturalWidth, h: image.naturalHeight } };
  }
  return openPad(o);
}

class Pad {
  readonly root = document.createElement("div");
  drawing: Drawing;
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private ro: ResizeObserver;
  private tool: Tool = "pen";
  private ink: "dark" | "red" = "dark";
  private undo: Drawing[] = [];
  private redo: Drawing[] = [];
  private selected?: string;
  private live: DrawingThing | null = null;
  private predicted: Pt[] = [];
  private before?: Drawing;
  private start?: Pt;
  private last?: Pt;
  private pointers = new Map<number, Pt>();
  private blocked = false;
  private pan = false;
  private pen = false;
  private space = false;
  private pinch?: { mid: Pt; len: number; view: View };
  private view: View = { s: 1, x: 0, y: 0 };
  private photo: HTMLImageElement | null = null;
  private sending = false;
  private closed = false;
  private snapOff = false;
  private grid = false;
  private nextLength?: number;
  private nextWidth?: number;
  private nextHeight?: number;
  private endpoint?: "a" | "b";
  private snapLabel = "";
  private magnify?: Pt;
  private editDone?: (value: string) => boolean;
  private anglePoints: Pt[] = [];
  private draftOffer?: Draft;
  private failed = false;
  private lastSave = 0;
  private pieceKind: Piece["piece"] = "door";
  private session = crypto.randomUUID();
  private revision = 0;
  private reportTimer?: ReturnType<typeof setTimeout>;
  private messageTimer?: ReturnType<typeof setTimeout>;
  private pending: { command: Extract<SurfaceCommand, { cmd: "pad_change" }>; base: Drawing }[] = [];
  private tidyBefore?: Drawing;
  private sheetAllowed = false;
  private backgroundLoad = 0;
  private receipts: NonNullable<PadReport["receipts"]> = [];
  private who = false;
  private showing: "" | "sending" | "sent" | "failed" = "";
  private showTimer?: ReturnType<typeof setTimeout>;

  constructor(private o: PadOpts) {
    this.drawing = copy(o.drawing ?? (o.over ? { version: 1, paper: { type: "photo", file: o.over.file, w: o.over.w, h: o.over.h }, things: [] } : blankDrawing()));
    const r = this.root; r.className = `pad${this.drawing.paper.type === "photo" ? " over" : ""}`;
    r.setAttribute("role", "dialog"); r.setAttribute("aria-label", "Sketch pad");
    r.innerHTML = `<canvas class="pad-c" aria-label="Draw here"></canvas><p class="pad-q"></p><p class="pad-msg" role="status" hidden></p><i class="pad-top" aria-hidden="true"></i><div class="pad-tools" hidden></div><div class="pad-selection" hidden><span class="pad-who" hidden></span>${button("edit", "Edit")}${button("delete", "Delete")}</div><div class="pad-ask" hidden><p>Keep this drawing for later?</p><div>${button("keep", "Keep drawing")}${button("save-close", "Keep and close")}${button("toss", "Throw away")}</div></div><p class="pad-key" hidden></p><button type="button" class="pad-show" data-a="show"></button><nav class="pad-bar">${button("close", "Close", ICON.close)}${button("undo", "Undo", ICON.undo)}${button("redo", "Redo", ICON.redo)}${button("ink", "Ink: dark. Tap for red", ICON.ink)}${button("tools", "Tools", ICON.tools)}${button("send", "Send", ICON.send)}</nav>`;
    r.querySelector(".pad-q")!.textContent = o.prompt ?? "";
    r.querySelector(".pad-tools")!.innerHTML = `${button("pen", "Pen")}${button("line", "Line")}${button("rect", "Rectangle")}${button("dim", "Dimension")}${button("note", "Note")}${button("mark", "Numbered mark")}${button("angle", "Angle")}${button("select", "Select")}${button("erase", "Eraser")}${button("snap", "Free drawing")}${button("next-length", "Next line length")}${button("grid", "Grid: 100 mm")}${button("fit", "Fit everything")}${button("clear", "Clear")}`;
    r.querySelector(".pad-tools")!.insertAdjacentHTML("beforeend", button("saved", "Sent drawings"));
    r.querySelector(".pad-tools")!.insertAdjacentHTML("beforeend", button("next-rect", "Next rectangle sizes"));
    r.querySelector(".pad-tools")!.insertAdjacentHTML("beforeend", button("tidy", "Tidy"));
    r.querySelector(".pad-tools")!.insertAdjacentHTML("beforeend", button("who", "Whose is whose"));
    this.showFace();
    for (const [kind, name] of [["door", "Door"], ["window", "Window"], ["opening", "Opening"], ["post", "Post or stud"], ["run", "Run of members"]]) r.querySelector(".pad-tools")!.insertAdjacentHTML("beforeend", button(`piece-${kind}`, name));
    const tray = r.querySelector<HTMLElement>(".pad-tools")!, list = document.createElement("div"); list.className = "pad-tool-list";
    list.append(...tray.children); tray.append(list);
    const tabs = document.createElement("nav"); tabs.className = "pad-tool-tabs"; tabs.setAttribute("aria-label", "Tool groups");
    for (const [key, label] of [["draw", "Draw"], ["measure", "Measure"], ["pieces", "Pieces"], ["more", "More"]]) tabs.insertAdjacentHTML("beforeend", button(`group-${key}`, label));
    tray.prepend(tabs);
    for (const b of list.querySelectorAll<HTMLElement>("button")) { const a = b.dataset.a!; b.dataset.group = a.startsWith("piece-") ? "pieces" : ["pen", "select", "erase", "note", "mark"].includes(a) ? "draw" : ["fit", "clear", "saved", "tidy", "who"].includes(a) ? "more" : "measure"; b.hidden = b.dataset.group !== "draw"; }
    tabs.querySelector("button")!.setAttribute("aria-pressed", "true");
    r.insertAdjacentHTML("beforeend", `<div class="pad-resume pad-ask" hidden><p>Carry on with your drawing?</p><span>Your unfinished drawing is kept on this device.</span><div>${button("restore", "Carry on")}${button("fresh", "Start fresh")}</div></div><div class="pad-saved" hidden><h2>Sent drawings</h2><p>Open a card to change it. Sending makes a new version.</p><div class="pad-cards"></div>${button("saved-close", "Back to drawing")}</div>`);
    r.insertAdjacentHTML("beforeend", `<div class="pad-tags"></div><canvas class="pad-loupe" width="240" height="240" aria-label="Close-up of the point" hidden></canvas><p class="pad-snap" role="status" hidden></p><form class="pad-editor" hidden><label></label><input maxlength="200" autocomplete="off"><p class="pad-error" role="status"></p><div>${button("cancel-edit", "Cancel")}<button type="submit">Keep</button></div></form>`);
    r.insertAdjacentHTML("beforeend", `<div class="pad-tidy pad-ask" hidden><p>Tidied your drawing</p><div>${button("tidy-keep", "Keep")}${button("tidy-back", "Put it back")}</div></div>`);
    r.insertAdjacentHTML("beforeend", `<p class="pad-sheet-name"></p><div class="pad-sheet-warning pad-ask" hidden><p></p><div>${button("sheet-keep", "Draw on this revision")}${button("sheet-close", "Cancel")}</div></div>`);
    r.querySelector("form")!.addEventListener("submit", e => {
      e.preventDefault(); const input = r.querySelector<HTMLInputElement>(".pad-editor input")!;
      if (this.editDone?.(input.value)) { r.querySelector<HTMLElement>(".pad-editor")!.hidden = true; this.editDone = undefined; this.drain(); }
      else r.querySelector(".pad-error")!.textContent = "Use a size such as 2400, 2.4m or 2,400.";
    });
    document.body.append(r); this.canvas = r.querySelector("canvas")!; this.ctx = this.canvas.getContext("2d")!;
    this.loadPhoto();
    for (const name of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) this.canvas.addEventListener(name, e => name === "pointerdown" ? this.down(e) : name === "pointermove" ? this.move(e) : this.up(e, name === "pointercancel"));
    this.canvas.addEventListener("wheel", e => { e.preventDefault(); this.zoom(Math.exp(-e.deltaY * .002), this.local(e)); this.draw(); }, { passive: false });
    this.canvas.addEventListener("contextmenu", e => e.preventDefault());
    r.addEventListener("click", e => this.act((e.target as Element).closest<HTMLElement>("[data-a]")?.dataset.a));
    window.addEventListener("keydown", this.key); window.addEventListener("keyup", this.key);
    document.addEventListener("visibilitychange", this.saveOnLeave); window.addEventListener("pagehide", this.saveOnLeave);
    this.ro = new ResizeObserver(() => this.draw()); this.ro.observe(this.canvas);
    const saved = loadDraft();
    if (saved && saved.drawing.things.length) { this.draftOffer = saved; r.querySelector<HTMLElement>(".pad-resume")!.hidden = false; }
    this.fit(); this.changed(false); this.report(true); requestAnimationFrame(() => r.classList.add("in")); o.onState?.(true);
  }
  private key = (e: KeyboardEvent) => {
    if ((e.target as Element)?.matches("input,textarea")) return;
    if (e.code === "Space") { this.space = e.type === "keydown"; e.preventDefault(); }
    if (e.type === "keydown" && e.key === "Delete") this.act("delete");
    if (e.type === "keydown" && (e.ctrlKey || e.metaKey) && e.key === "z") { e.preventDefault(); this.act(e.shiftKey ? "redo" : "undo"); }
  };
  private loadPhoto() {
    const load = ++this.backgroundLoad, paper = this.drawing.paper;
    this.root.classList.toggle("over", paper.type !== "blank");
    this.root.querySelector(".pad-sheet-name")!.textContent = paper.type === "sheet" ? `${paper.number ?? "Sheet"} · ${paper.title ?? ""} · Rev ${paper.revision ?? "?"}` : "";
    this.root.querySelector<HTMLElement>(".pad-sheet-warning")!.hidden = true;
    this.sheetAllowed = false;
    if (paper.type === "blank") { this.photo = null; return; }
    const img = new Image(); img.onload = () => this.draw(); img.onerror = () => this.say("The photo couldn't be opened. Your marks are still kept.");
    this.photo = img;
    if (paper.type === "photo") { img.src = this.o.over?.file === paper.file ? this.o.over.src : `/api/files/${paper.file}/image-2048.jpg`; return; }
    this.say("Opening the sheet…");
    fetch(sheetPadUrl(paper)).then(async r => {
      if (!r.ok) throw new Error("The original sheet couldn't be opened. Your marks are still kept.");
      const data = await r.json(); if (this.closed || load !== this.backgroundLoad) return;
      const p = data.drawing.paper;
      if (p.w !== paper.w || p.h !== paper.h) throw new Error("The sheet picture has changed size. Your marks are still kept.");
      img.src = data.over.src;
      if (data.warning) { const warning = this.root.querySelector<HTMLElement>(".pad-sheet-warning")!; warning.querySelector("p")!.textContent = data.warning; warning.hidden = false; this.say(""); }
      else { this.sheetAllowed = true; this.say(""); }
    }).catch(error => { if (!this.closed && load === this.backgroundLoad) this.say(error.message); });
  }
  private local(e: { clientX: number; clientY: number }): Pt { const b = this.canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }
  private paper(p: Pt): Pt { return [(p[0] - this.view.x) / this.view.s, (this.view.y - p[1]) / this.view.s]; }
  private fit() {
    const w = this.canvas.clientWidth || 390, h = this.canvas.clientHeight || 700, b = drawingBounds(this.drawing);
    const x0 = b.x0 - 70, x1 = b.x1 + 70, y0 = b.y0 - 100, y1 = b.y1 + 100;
    // A drawing in millimetres is big in paper units, so a margin in paper units alone leaves almost none on the
    // screen: keep room at the edges for the numbers that stand outside the outermost dimension lines.
    // The top of the paper is where a notice or the bot's question is written: a fitted drawing keeps clear of it.
    const top = (this.root.querySelector<HTMLElement>(".pad-top")?.offsetHeight ?? 0) + 56, room = this.drawing.things.length ? Math.min((w - 76) / Math.max(1, b.x1 - b.x0), (h - top - 72) / Math.max(1, b.y1 - b.y0)) : Infinity;
    const s = Math.min(w / (x1 - x0), (h - top) / (y1 - y0), room);
    this.view = { s, x: w / 2 - (x0 + x1) / 2 * s, y: (top + h - 24) / 2 + (y0 + y1) / 2 * s }; this.draw();
  }
  private zoom(f: number, p: Pt) { const q = this.paper(p), s = Math.max(.005, Math.min(30, this.view.s * f)); this.view = { s, x: p[0] - q[0] * s, y: p[1] + q[1] * s }; }
  /** The paper under the ink: white, or the photo or plan sheet at its place in this view. */
  private paintPaper(c: CanvasRenderingContext2D, view: View, w: number, h: number) {
    c.fillStyle = "#fff"; c.fillRect(0, 0, w, h);
    if (this.drawing.paper.type !== "blank") { c.fillStyle = "#e5e8e4"; c.fillRect(0, 0, w, h); const p = this.drawing.paper; if (this.photo?.complete && this.photo.naturalWidth) c.drawImage(this.photo, view.x, view.y - p.h * view.s, p.w * view.s, p.h * view.s); }
    if (this.grid && this.drawing.paper.type === "blank" && this.drawing.scale) {
      const step = 100 / this.drawing.scale * view.s;
      if (step > 8) { c.strokeStyle = "#e1e6df"; c.lineWidth = .7; c.beginPath(); for (let x = (view.x % step + step) % step; x < w; x += step) { c.moveTo(x, 0); c.lineTo(x, h); } for (let y = (view.y % step + step) % step; y < h; y += step) { c.moveTo(0, y); c.lineTo(w, y); } c.stroke(); }
    }
  }
  /**
   * The length tags for a view of the drawing. Each is a small tag beside its line or side: the bare number when the
   * owner gave it, in brackets when it is a suggestion, with "≈" when worked out. To keep the paper clear:
   * a line with no length only offers "Set length" while it is selected, or is his own newest thing; a side that a
   * dimension already measures shows no tag of its own unless the thing is selected; and the same number is not
   * written twice in one spot (two rectangles sharing an edge). picture: a still for a bot, with no offers to tap.
   */
  private tagList(view: View, w: number, h: number, picture = false): PadTag[] {
    const out: PadTag[] = [], newest = this.drawing.things.at(-1)?.id;
    const dims = this.drawing.things.filter((t): t is Extract<DrawingThing, { type: "dim" }> => t.type === "dim");
    const measured = (a: Pt, b: Pt, size?: Measure) => {
      const len = distance(a, b) || 1, near = Math.max(3 / view.s, len * .01), ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len;
      const along = (p: Pt) => (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
      return dims.some(m => {
        if (distance(m.a, a) <= near && distance(m.b, b) <= near || distance(m.a, b) <= near && distance(m.b, a) <= near) return true;
        // A dimension standing further off that spans the same stretch and gives the same number covers this side too.
        if (!size || isGiven(m.measurement.source) !== isGiven(size.source) || Math.abs(m.measurement.mm / size.mm - 1) > .005 || Math.abs((m.b[0] - m.a[0]) * uy - (m.b[1] - m.a[1]) * ux) > near) return false;
        const p = along(m.a), q = along(m.b);
        return Math.abs(p) <= near && Math.abs(q - len) <= near || Math.abs(q) <= near && Math.abs(p - len) <= near;
      });
    };
    for (const t of this.drawing.things) {
      const chosen = t.id === this.selected && !picture;
      const tag = (p: Pt, m: Measure | undefined, ask: string, side: "width" | "height" | undefined, shift: Pt, covered: boolean) => {
        if (!m && !chosen && (picture || t.id !== newest || t.by === "bot")) return;
        if (m && covered && !chosen) return;
        const q = screenPoint(p, view); if (q[0] < 0 || q[0] > w || q[1] < 0 || q[1] > h) return;
        const text = m ? measureShort(m) : ask, half = Math.min(w / 2 - 4, text.length * 4.2 + 14);
        const x = Math.max(half, Math.min(w - half, q[0] + shift[0])), y = Math.max(24, Math.min(h - 24, q[1] + shift[1]));
        if (m && !chosen && out.some(o => o.text === text && Math.hypot(o.x - x, o.y - y) < 30)) return;
        out.push({ x, y, text, kind: !m ? "ask" : isGiven(m.source) ? "given" : "quiet", thing: t.id, side, measure: m, bot: t.by === "bot" || t.changedBy === "bot" });
      };
      if (t.type === "line") {
        // Beside the middle of the line, on the side that is up on the screen.
        const a = screenPoint(t.a, view), b = screenPoint(t.b, view); let r = Math.atan2(b[1] - a[1], b[0] - a[0]); if (r > Math.PI / 2) r -= Math.PI; if (r < -Math.PI / 2) r += Math.PI;
        tag([(t.a[0] + t.b[0]) / 2, (t.a[1] + t.b[1]) / 2], t.length, "Set length", undefined, [Math.sin(r) * 18 + (Math.abs(Math.sin(r)) > .7 ? Math.sign(Math.sin(r) || 1) * 14 : 0), -Math.cos(r) * 18], measured(t.a, t.b, t.length));
      }
      if (t.type === "rect") {
        const p = points(t);
        tag([(p[2][0] + p[3][0]) / 2, (p[2][1] + p[3][1]) / 2], t.width, "Set width", "width", [0, -18], measured(p[0], p[1], t.width) || measured(p[3], p[2], t.width));
        tag([(p[1][0] + p[2][0]) / 2, (p[1][1] + p[2][1]) / 2], t.height, "Set height", "height", [34, 0], measured(p[1], p[2], t.height) || measured(p[0], p[3], t.height));
      }
    }
    return out;
  }
  private draw() {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight; if (!w || !h) return;
    const k = devicePixelRatio || 1;
    if (this.canvas.width !== Math.round(w * k)) this.canvas.width = Math.round(w * k);
    if (this.canvas.height !== Math.round(h * k)) this.canvas.height = Math.round(h * k);
    const c = this.ctx; c.setTransform(k, 0, 0, k, 0, 0); this.paintPaper(c, this.view, w, h);
    const things = this.live ? [...this.drawing.things, this.live.type === "stroke" ? { ...this.live, points: [...this.live.points, ...this.predicted] } : this.live] : this.drawing.things;
    paintDrawing(c, { ...this.drawing, things }, this.view, this.selected, false, this.live?.id, this.who);
    // The tags are painted on the paper with everything else, so a picture of the canvas is the whole of what he sees.
    // Each also has a button over it, 44 high for a finger, that carries its full words for a screen reader.
    const faces = this.tagList(this.view, w, h); paintTags(c, faces);
    this.root.dataset.zoom = String(this.view.s); this.root.dataset.strokes = String(this.drawing.things.length);
    this.root.dataset.view = `${this.view.x},${this.view.y}`;
    const chosen = this.drawing.things.find(t => t.id === this.selected);
    this.root.querySelector<HTMLElement>(".pad-selection")!.hidden = !chosen;
    // Ink no longer says who drew a thing (a bot draws in whatever ink it is asked for), so the selection says it.
    // It is said in the selection's own box, beside Edit and Delete.
    const whose = this.root.querySelector<HTMLElement>(".pad-who")!; whose.textContent = !chosen ? "" : chosen.by === "bot" ? "A bot drew this" : chosen.changedBy === "bot" ? "You drew this · a bot changed it" : "You drew this";
    whose.hidden = !chosen;
    const tags = this.root.querySelector<HTMLElement>(".pad-tags")!; tags.replaceChildren();
    for (const face of faces) {
      const m = face.measure, b = document.createElement("button"); b.type = "button";
      b.className = `pad-tag${m?.source === "worked" ? " worked" : m?.source === "suggested" ? " suggested" : ""}${face.bot ? " bot" : ""}${m ? "" : " ask"}`; b.setAttribute("aria-label", `Change ${face.side ?? "line length"}: ${m ? measureWords(m) : face.text}`);
      const words = document.createElement("span"); words.textContent = face.text; b.append(words);
      b.style.left = `${face.x}px`; b.style.top = `${face.y}px`; b.onclick = () => this.editThing(face.thing, face.side); tags.append(b);
    }
    // One short line of key, only while the paper has a size he did not give or the "whose is whose" band is on.
    const quiet = quietSizes(this.drawing), key = this.root.querySelector<HTMLElement>(".pad-key")!;
    const parts = [quiet.suggested ? "<i>(600)</i> suggested, not measured" : "", quiet.worked ? "<i>≈ 600</i> worked out" : "", this.who ? "<b></b> drawn by a bot" : ""].filter(Boolean);
    const words = parts.join("<span> · </span>"); if (key.dataset.key !== words) { key.dataset.key = words; key.innerHTML = words; key.hidden = !words; }
    const snap = this.root.querySelector<HTMLElement>(".pad-snap")!; snap.textContent = this.snapLabel; snap.hidden = !this.snapLabel;
    const loupe = this.root.querySelector<HTMLCanvasElement>(".pad-loupe")!; loupe.hidden = !this.magnify;
    if (this.magnify) {
      const p = this.magnify; loupe.style.left = `${Math.max(64, Math.min(w - 64, p[0]))}px`; loupe.style.top = `${p[1] > 180 ? p[1] - 150 : p[1] + 150}px`;
      const lc = loupe.getContext("2d")!; lc.fillStyle = "white"; lc.fillRect(0, 0, 240, 240); lc.drawImage(this.canvas, (p[0] - 24) * k, (p[1] - 24) * k, 48 * k, 48 * k, 0, 0, 240, 240); lc.strokeStyle = "#d66b28"; lc.lineWidth = 2; lc.beginPath(); lc.moveTo(100, 120); lc.lineTo(140, 120); lc.moveTo(120, 100); lc.lineTo(120, 140); lc.stroke();
    }
  }
  private snap(a: Pt, p: Pt, off: boolean) { const s = snapPoint(a, p, this.drawing.things.filter(t => t.id !== this.selected), 12 / this.view.s, this.snapOff || off); this.snapLabel = s.label; return s.point; }
  private down(e: PointerEvent) {
    if (this.passing) { this.passing = false; clearTimeout(this.messageTimer); this.say(""); }
    if (this.sending || this.draftOffer || this.editDone || this.tidyBefore || this.root.querySelector(".pad-piece-editor") || e.button > 1) return;
    if (this.drawing.paper.type === "sheet" && (!this.sheetAllowed || !this.photo?.complete || !this.photo.naturalWidth)) return;
    if (this.drawing.things.length >= 300 && !["select", "erase"].includes(this.tool)) { this.say("This drawing has 300 things. Erase a few, or send it and start another."); return; }
    e.preventDefault(); const p = this.local(e); this.pointers.set(e.pointerId, p); try { this.canvas.setPointerCapture(e.pointerId); } catch {}
    if (e.pointerType === "pen") this.pen = true;
    if (this.pointers.size > 1) {
      if (this.before) this.drawing = this.before;
      this.live = null; this.before = undefined; this.blocked = true; this.save();
      const [a, b] = [...this.pointers.values()]; this.pinch = { mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], len: distance(a, b) || 1, view: { ...this.view } }; this.draw(); return;
    }
    this.pan = e.button === 1 || this.space || (this.pen && e.pointerType === "touch"); this.last = p; if (this.pan || this.blocked) return;
    this.start = this.paper(p); this.before = copy(this.drawing); this.predicted = [];
    if (this.tool === "pen") this.live = { type: "stroke", id: crypto.randomUUID(), by: "owner", ink: this.ink, points: [this.start] };
    if (this.tool === "line" || this.tool === "rect") {
      this.start = this.snap(this.start, this.start, e.altKey); const base = { id: crypto.randomUUID(), by: "owner" as const, ink: this.ink };
      this.live = this.tool === "line" ? { ...base, type: "line", a: this.start, b: this.start } : { ...base, type: "rect", x: this.start[0], y: this.start[1], w: 1, h: 1 }; this.magnify = p;
    }
    if (this.tool === "dim") { const a = this.snap(this.start, this.start, e.altKey); this.live = { type: "dim", id: crypto.randomUUID(), by: "owner", ink: this.ink, a, b: a, offset: 30 / this.view.s, measurement: { mm: 1, source: "typed" } }; this.magnify = p; }
    if (this.tool === "piece") { this.start = this.snap(this.start, this.start, e.altKey); this.live = { ...newPiece(this.pieceKind, this.start), ink: this.ink }; this.magnify = p; }
    if (this.tool === "select") {
      this.selected = hitThing(this.drawing, this.start, 16 / this.view.s)?.id; this.endpoint = undefined;
      const t = this.drawing.things.find(t => t.id === this.selected);
      if (t?.type === "line" || t?.type === "dim") for (const key of ["a", "b"] as const) if (distance(this.start, t[key]) * this.view.s < 16) this.endpoint = key;
    }
    if (this.tool === "erase") this.erase(this.start);
    this.root.classList.add("drawing"); this.draw();
  }
  private erase(p: Pt) { const t = hitThing(this.drawing, p, 15 / this.view.s); if (t) this.drawing.things = this.drawing.things.filter(x => x !== t); }
  private move(e: PointerEvent) {
    if (!this.pointers.has(e.pointerId)) return;
    const p = this.local(e); this.pointers.set(e.pointerId, p);
    if (this.pinch && this.pointers.size >= 2) {
      const [a, b] = [...this.pointers.values()], g = this.pinch; this.view = { ...g.view }; this.zoom(distance(a, b) / g.len, g.mid);
      this.view.x += (a[0] + b[0]) / 2 - g.mid[0]; this.view.y += (a[1] + b[1]) / 2 - g.mid[1]; this.draw(); return;
    }
    if (this.pan && this.last) { this.view.x += p[0] - this.last[0]; this.view.y += p[1] - this.last[1]; this.last = p; this.draw(); return; }
    if (this.blocked || !this.before) return;
    if (this.live?.type === "stroke") {
      const events = e.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e]) { const q = this.paper(this.local(ev)); if (this.live.points.length < 6000 && distance(q, this.live.points.at(-1)!) * this.view.s > .7) this.live.points.push(q); }
      this.predicted = (e.getPredictedEvents?.() ?? []).map(ev => this.paper(this.local(ev)));
    }
    if (this.live?.type === "line") { this.live.b = this.snap(this.live.a, this.paper(p), e.altKey); this.magnify = screenPoint(this.live.b, this.view); }
    if (this.live?.type === "dim") { this.live.b = this.snap(this.live.a, this.paper(p), e.altKey); this.magnify = screenPoint(this.live.b, this.view); }
    if (this.live?.type === "rect" && this.start) { const q = this.snap(this.start, this.paper(p), e.altKey); this.live.x = Math.min(q[0], this.start[0]); this.live.y = Math.min(q[1], this.start[1]); this.live.w = Math.max(1, Math.abs(q[0] - this.start[0])); this.live.h = Math.max(1, Math.abs(q[1] - this.start[1])); this.magnify = screenPoint(q, this.view); }
    if (this.live?.type === "piece" && this.start) {
      const q = this.snap(this.start, this.paper(p), e.altKey);
      if (distance(q, this.start) * this.view.s > 8) {
        this.live.rotation = Math.atan2(q[1] - this.start[1], q[0] - this.start[0]) * 180 / Math.PI;
        if (this.live.piece === "run") { this.live.width = Math.max(1, distance(q, this.start) * (this.drawing.scale ?? 10)); this.live.centres = this.live.width / (this.live.count - 1); }
      }
      this.magnify = screenPoint(q, this.view);
    }
    if (this.tool === "erase") {
      const a = this.last ?? p, count = Math.max(1, Math.ceil(distance(a, p) / 5));
      for (let i = 0; i <= count; i++) this.erase(this.paper([a[0] + (p[0] - a[0]) * i / count, a[1] + (p[1] - a[1]) * i / count]));
    }
    if (this.tool === "select" && this.selected && this.last) {
      const t = this.drawing.things.find(x => x.id === this.selected);
      if (t && this.endpoint && (t.type === "line" || t.type === "dim")) { t[this.endpoint] = this.snap(t[this.endpoint === "a" ? "b" : "a"], this.paper(p), e.altKey); if (t.type === "line") t.length = undefined; this.magnify = screenPoint(t[this.endpoint], this.view); }
      else if (t) { shiftThing(t, (p[0] - this.last[0]) / this.view.s, -(p[1] - this.last[1]) / this.view.s); if (t.type === "piece") { const q = this.snap(t.at, t.at, e.altKey); t.at = q; this.magnify = screenPoint(q, this.view); } }
    }
    this.last = p; this.draw();
    if (performance.now() - this.lastSave > 200) { this.save(); this.lastSave = performance.now(); }
  }
  private up(e: PointerEvent, cancelled: boolean) {
    if (!this.pointers.has(e.pointerId)) return; this.pointers.delete(e.pointerId);
    if (!this.blocked && !this.pan && this.before) {
      if (cancelled) this.drawing = this.before;
      else if (this.live?.type === "dim") {
        const dim = this.live, before = this.before;
        if (distance(dim.a, dim.b) > 1) this.edit("Measurement in mm", "", value => { const mm = parseLength(value); if (!mm) return false; dim.measurement = { mm, source: "typed" }; this.drawing.things.push(dim); this.commit(before); return true; });
      } else if ((this.tool === "note" || this.tool === "mark") && this.start) {
        const at = this.paper(this.local(e)), leader = distance(at, this.start) * this.view.s > 12 ? this.start : undefined;
        const label: Extract<DrawingThing, { type: "label" }> = { type: "label", id: crypto.randomUUID(), by: "owner", ink: this.ink, at, ...(leader ? { leader } : {}), text: "" }, before = this.before;
        if (this.tool === "mark") { label.text = String(1 + Math.max(0, ...this.drawing.things.filter(t => t.type === "label" && /^\d+$/.test(t.text)).map(t => Number((t as Extract<DrawingThing, { type: "label" }>).text)))); this.drawing.things.push(label); this.commit(before); }
        else this.edit("Note (drag first for a leader)", "", value => { if (!value.trim()) return false; label.text = value.trim().slice(0, 200); this.drawing.things.push(label); this.commit(before); return true; });
      } else if (this.tool === "angle" && this.start) {
        this.anglePoints.push(this.start);
        if (this.anglePoints.length === 3) {
          const [a, at, b] = this.anglePoints, before = this.before;
          const angle: Extract<DrawingThing, { type: "angle" }> = { type: "angle", id: crypto.randomUUID(), by: "owner", ink: this.ink, at, ...angleFromPoints(a, at, b) };
          this.anglePoints = [];
          if (this.drawing.paper.type === "sheet") this.edit("Measured angle in degrees", "", value => {
            const n = Number(value); if (!value.trim() || !Number.isFinite(n) || n <= 0 || n > 360) return false;
            angle.text = `${n}°`; angle.source = "typed"; this.drawing.things.push(angle); this.commit(before); return true;
          });
          else { this.drawing.things.push(angle); this.commit(before); }
        }
        this.say(this.anglePoints.length === 1 ? "Now tap the corner." : this.anglePoints.length === 2 ? "Tap the second arm." : this.editDone ? "Type the measured angle." : "Angle added. Use Select to change its number.");
      } else { if (this.live && !(this.live.type === "line" && distance(this.live.a, this.live.b) < 1)) { this.drawing.things.push(this.live); if (this.live.type === "line" && this.nextLength) setLineLength(this.drawing, this.live, this.nextLength); if (this.live.type === "rect") { if (this.nextWidth) setRectLength(this.drawing, this.live, "width", this.nextWidth); if (this.nextHeight) setRectLength(this.drawing, this.live, "height", this.nextHeight); } } this.commit(this.before); }
    }
    this.live = null; this.predicted = []; this.before = undefined; this.pinch = undefined;
    this.magnify = undefined; this.snapLabel = "";
    if (!this.pointers.size) { this.blocked = false; this.pan = false; } else { this.pan = true; this.last = [...this.pointers.values()][0]; } this.draw(); this.report(); this.drain();
  }
  private commit(before: Drawing, keepHistory = false) {
    refreshLengths(this.drawing);
    try { readDrawing(this.drawing); } catch (error) { this.drawing = before; this.live = null; this.say(error instanceof Error ? error.message : "Please use a smaller drawing."); this.draw(); return; }
    if (JSON.stringify(before) !== JSON.stringify(this.drawing)) { this.undo.push(before); if (!keepHistory && this.undo.length > 60) this.undo.shift(); this.redo = []; } this.changed();
  }
  private changed(clearMessage = true) { refreshLengths(this.drawing); this.revision++; if (clearMessage) this.say(""); this.save(); this.draw(); this.report(); }
  private report(immediate = false) {
    if (immediate) { clearTimeout(this.reportTimer); this.reportTimer = undefined; }
    if (this.reportTimer) return;
    const send = () => {
      this.reportTimer = undefined;
      if (this.closed || this.before || this.live) return;
      const report: PadReport = { session: this.session, revision: this.revision, drawing: copy(this.drawing), ...(this.selected ? { selected: this.selected } : {}), ...(this.drawing.things.at(-1) ? { newest: this.drawing.things.at(-1)!.id } : {}), ...(this.receipts.length ? { receipts: this.receipts } : {}) };
      this.root.dataset.revision = String(this.revision);
      try { this.o.onReport?.(report); } catch {}
    };
    if (immediate) send(); else this.reportTimer = setTimeout(send, 200);
  }
  /** The words on the Show button: the bot's name where the app knows it. */
  private showName() { return this.o.bot?.()?.trim().slice(0, 24) || "the bot"; }
  private showFace() {
    const b = this.root.querySelector<HTMLButtonElement>(".pad-show")!, name = this.showName();
    b.textContent = this.showing === "sending" ? "Showing…" : this.showing === "sent" ? `Shown to ${name}` : this.showing === "failed" ? "Not shown. Try again" : `Show ${name}`;
    b.dataset.state = this.showing; this.root.dataset.show = this.showing;
    b.setAttribute("aria-label", this.showing ? b.textContent : `Show ${name} the pad as it is on your screen`);
  }
  /**
   * One tap sends what is on this screen now, as a picture, to the bot he is working with. The pad stays open: showing
   * is not sending. The picture is his screen, so it is handed over and not kept on this device.
   */
  private async show() {
    if (this.showing === "sending" || this.closed) return;
    clearTimeout(this.showTimer); this.showing = "sending"; this.showFace();
    const name = this.showName();
    try {
      const picture = await this.screenPicture();
      await (this.o.onShow ? this.o.onShow(picture) : postShown(picture));
      if (this.closed) return;
      this.showing = "sent"; this.say(""); this.o.onShown?.();
    } catch {
      if (this.closed) return;
      this.showing = "failed"; this.say(`Couldn't show it to ${name}. Check the connection, then tap Show again.`);
    }
    this.showFace(); this.showTimer = setTimeout(() => { this.showing = ""; this.showFace(); }, this.showing === "sent" ? 2600 : 5000);
  }
  /** A canvas as a picture file: line work on white keeps its edges as PNG; a photo or sheet underneath goes as JPEG. */
  private toPicture(canvas: HTMLCanvasElement) {
    return new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("The picture couldn't be made.")), this.drawing.paper.type === "blank" ? "image/png" : "image/jpeg", .85));
  }
  /** His screen now: the pad's own canvas, at his zoom and position, made no bigger than a bot needs. */
  private screenPicture() {
    this.draw();
    const from = this.canvas, k = Math.min(1, PICTURE_SIDE / Math.max(from.width, from.height, 1));
    const canvas = document.createElement("canvas"); canvas.width = Math.max(1, Math.round(from.width * k)); canvas.height = Math.max(1, Math.round(from.height * k));
    const c = canvas.getContext("2d")!; c.imageSmoothingQuality = "high"; c.drawImage(from, 0, 0, canvas.width, canvas.height);
    return this.toPicture(canvas);
  }
  /** Whether any of the drawing, or of the photo or sheet under it, is off his screen at this zoom. */
  private partOffScreen() {
    if (this.drawing.paper.type === "blank" && !this.drawing.things.length) return false;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight, b = drawingBounds(this.drawing);
    const a = screenPoint([b.x0, b.y1], this.view), z = screenPoint([b.x1, b.y0], this.view);
    return a[0] < -3 || a[1] < -3 || z[0] > w + 3 || z[1] > h + 3;
  }
  /** The whole drawing, painted the same way, with a dashed frame round the part that is on his screen. */
  private wholePicture() {
    const b = drawingBounds(this.drawing), wide = Math.max(1, b.x1 - b.x0), tall = Math.max(1, b.y1 - b.y0), edge = 56, side = PICTURE_SIDE / 2;
    const s = (side - edge * 2) / Math.max(wide, tall), w = Math.round(wide * s + edge * 2), h = Math.round(tall * s + edge * 2);
    const view: View = { s, x: edge - b.x0 * s, y: h - edge + b.y0 * s };
    const canvas = document.createElement("canvas"); canvas.width = w * 2; canvas.height = h * 2;
    const c = canvas.getContext("2d")!; c.setTransform(2, 0, 0, 2, 0, 0); this.paintPaper(c, view, w, h);
    paintDrawing(c, this.drawing, view, undefined, false, undefined, this.who); paintTags(c, this.tagList(view, w, h, true));
    const a = screenPoint(this.paper([0, 0]), view), z = screenPoint(this.paper([this.canvas.clientWidth, this.canvas.clientHeight]), view);
    c.setLineDash([9, 6]); c.lineWidth = 2; c.strokeStyle = "#df671c"; c.strokeRect(a[0], a[1], z[0] - a[0], z[1] - a[1]); c.setLineDash([]);
    return this.toPicture(canvas);
  }
  /**
   * A bot asked to see the pad. It gets this screen as it is being painted, and, when part of the drawing is off the
   * screen, the whole drawing as well. Nothing is kept here; a failure is left for the bot's tool to time out on.
   */
  async sendPictures(req: string) {
    if (this.closed) return;
    try {
      const whole = this.partOffScreen();
      const pictures: { kind: "screen" | "whole"; blob: Blob }[] = [{ kind: "screen", blob: await this.screenPicture() }];
      if (whole) pictures.push({ kind: "whole", blob: await this.wholePicture() });
      await Promise.all(pictures.map((p, n) => postPadPicture(p.blob, { req, n, of: pictures.length, kind: p.kind, session: this.session, revision: this.revision })));
    } catch { /* The bot is told the picture could not be had. */ }
  }
  receive(command: Extract<SurfaceCommand, { cmd: "pad_change" }>) {
    if (this.drawing.paper.type === "sheet" && !this.sheetAllowed) { this.finishChange(command, "The sheet is still opening or waiting for you to accept its revision. Read the pad again after that."); return; }
    if (command.session !== this.session || command.revision !== this.revision || this.draftOffer || this.sending || this.tidyBefore || this.pending.length) { this.finishChange(command, "The pad has changed or an edit is waiting. Read it again."); return; }
    const base = copy(this.before ?? this.drawing);
    try { changeDrawing(base, command.changes); } catch (error) { this.finishChange(command, error instanceof Error ? error.message : "That change couldn't be made."); return; }
    this.pending.push({ command: copy(command), base }); this.drain();
  }
  private finishChange(c: Extract<SurfaceCommand, { cmd: "pad_change" }>, error?: string) {
    if (c.request) this.receipts = [...this.receipts, { request: c.request, revision: this.revision, ...(error ? { error } : {}) }].slice(-16);
    if (error) this.say(error); this.report();
  }
  private drain() {
    if (this.closed || this.pointers.size || this.editDone || this.root.querySelector(".pad-piece-editor") || this.tidyBefore) return;
    const next = this.pending.shift(); if (!next) return;
    const { command, base } = next;
    if (!canFollowGesture(base, this.drawing, command.changes)) { this.finishChange(command, "Your drawing changed there. Read the pad again."); return; }
    try {
      let future: Drawing[];
      try { future = this.redo.map(drawing => changeDrawing(drawing, command.changes)); }
      catch { this.finishChange(command, "That change conflicts with a drawing kept for Redo. Finish that edit first."); return; }
      const before = copy(this.drawing); this.drawing = changeDrawing(this.drawing, command.changes);
      const changed = JSON.stringify(before) !== JSON.stringify(this.drawing);
      if (this.selected && !this.drawing.things.some(t => t.id === this.selected)) this.selected = undefined;
      this.commit(before, true);
      this.redo = future;
      // A bot's first drawing on an empty page is brought into view, as is any change it asks to be fitted. Otherwise
      // his view stays where he put it.
      if (changed && (command.fit || !before.things.length)) this.fit();
      this.finishChange(command);
      if (changed && command.changes.some(c => c.op === "tidy")) this.offerTidy(before);
      this.pass(command.message, 4000);
      if (!matchMedia("(prefers-reduced-motion: reduce)").matches) this.canvas.animate([{ opacity: .65 }, { opacity: 1 }], { duration: 220, easing: "ease-out" });
    } catch (error) { this.finishChange(command, error instanceof Error ? error.message : "That change couldn't be made."); }
  }
  private offerTidy(before: Drawing) { this.tidyBefore = before; this.root.querySelector<HTMLElement>(".pad-tidy")!.hidden = false; }
  private saveOnLeave = () => this.save();
  private save() {
    if (this.draftOffer || this.closed) return false;
    const drawing = this.live?.type === "stroke" && !this.drawing.things.some(t => t.id === this.live!.id) ? { ...this.drawing, things: [...this.drawing.things, this.live] } : this.drawing;
    const kept = keepDraft(drawing, this.failed);
    if (!kept) this.say("This device couldn't save your drawing. Keep the pad open until you send it.");
    return kept;
  }
  private act(a?: string) {
    if (!a || this.sending && !["close", "save-close", "keep"].includes(a)) return;
    if (this.editDone && a !== "cancel-edit" || this.root.querySelector(".pad-piece-editor") && a !== "cancel-piece") return;
    const tray = this.root.querySelector<HTMLElement>(".pad-tools")!, ask = this.root.querySelector<HTMLElement>(".pad-ask")!;
    if (this.pointers.size) return;
    if (this.drawing.paper.type === "sheet" && !this.sheetAllowed && !["sheet-keep", "sheet-close", "close", "save-close", "keep", "toss", "restore", "fresh"].includes(a)) return;
    if (this.tidyBefore && !["tidy-keep", "tidy-back", "undo", "close", "save-close", "keep", "toss"].includes(a)) return;
    if (a === "tools") tray.hidden = !tray.hidden;
    else if (a === "sheet-keep") { this.sheetAllowed = true; this.root.querySelector<HTMLElement>(".pad-sheet-warning")!.hidden = true; }
    else if (a === "sheet-close") { this.save(); this.close(); }
    else if (a === "tidy") { const before = copy(this.drawing); this.drawing = tidyDrawing(this.drawing); this.commit(before); tray.hidden = true; if (JSON.stringify(before) !== JSON.stringify(this.drawing)) this.offerTidy(before); else this.say("Nothing needs tidying."); }
    else if (a === "tidy-keep") { this.tidyBefore = undefined; this.root.querySelector<HTMLElement>(".pad-tidy")!.hidden = true; this.drain(); }
    else if (a === "tidy-back") { this.act("undo"); }
    else if (a.startsWith("group-")) { for (const b of tray.querySelectorAll<HTMLElement>("[data-group]")) b.hidden = b.dataset.group !== a.slice(6); for (const b of tray.querySelectorAll(".pad-tool-tabs button")) b.setAttribute("aria-pressed", String((b as HTMLElement).dataset.a === a)); }
    else if (a === "restore") {
      if (this.draftOffer) { this.drawing = copy(this.draftOffer.drawing); this.failed = !!this.draftOffer.failed; }
      this.draftOffer = undefined; this.root.querySelector<HTMLElement>(".pad-resume")!.hidden = true; this.root.classList.toggle("over", this.drawing.paper.type === "photo"); this.loadPhoto(); this.fit(); this.changed(false); if (this.failed) this.say("Couldn't send it. Tap Send to try again.");
    }
    else if (a === "fresh") { this.draftOffer = undefined; clearDraft(); this.root.querySelector<HTMLElement>(".pad-resume")!.hidden = true; this.changed(); }
    else if (a === "saved") { tray.hidden = true; void this.showSaved(); }
    else if (a === "saved-close") this.root.querySelector<HTMLElement>(".pad-saved")!.hidden = true;
    else if (a.startsWith("piece-")) { this.tool = "piece"; this.pieceKind = a.slice(6) as Piece["piece"]; this.selected = undefined; tray.hidden = true; this.hint = "Piece · tap to place, drag to turn · Select to change sizes"; }
    else if (["pen", "select", "erase", "line", "rect", "dim", "note", "mark", "angle"].includes(a)) { this.tool = a as Tool; this.anglePoints = []; tray.hidden = true; this.selected = undefined; this.hint = ({ pen: "Pen · draw with one finger", erase: "Eraser · drag across things", select: "Select · tap or move a thing", line: "Line · drag, then tap its length", rect: "Rectangle · drag, then set its sides", dim: "Dimension · drag between the measured points", note: "Note · tap, or drag for a leader", mark: "Numbered mark · tap a point", angle: "Angle · tap first arm, corner, second arm" } as Record<string, string>)[a]; }
    else if (a === "undo" || a === "redo") { const from = a === "undo" ? this.undo : this.redo, to = a === "undo" ? this.redo : this.undo; const next = from.pop(); if (next) { to.push(copy(this.drawing)); this.drawing = next; this.selected = undefined; this.changed(); } }
    else if (a === "clear" || a === "delete") { const before = copy(this.drawing); this.drawing.things = a === "clear" ? [] : this.drawing.things.filter(t => t.id !== this.selected); if (a === "clear") this.drawing.scale = undefined; this.selected = undefined; this.commit(before); tray.hidden = true; }
    else if (a === "ink") { this.ink = this.ink === "dark" ? "red" : "dark"; const b = this.root.querySelector<HTMLElement>('[data-a="ink"]')!; b.setAttribute("aria-label", this.ink === "dark" ? "Ink: dark. Tap for red" : "Ink: red. Tap for dark"); b.style.color = this.ink === "red" ? "#c93228" : ""; }
    else if (a === "fit") { tray.hidden = true; this.fit(); }
    else if (a === "snap") { this.snapOff = !this.snapOff; this.root.querySelector('[data-a="snap"]')!.textContent = this.snapOff ? "Snapping off" : "Free drawing"; this.root.querySelector('[data-a="snap"]')!.setAttribute("aria-pressed", String(this.snapOff)); }
    else if (a === "grid") { this.grid = !this.grid; tray.hidden = true; if (!this.drawing.scale) this.say("Set a paper length first to use the 100 mm grid."); }
    else if (a === "next-length") { tray.hidden = true; this.edit("Next line length in mm (empty clears it)", this.nextLength ? String(this.nextLength) : "", value => { if (!value.trim()) { this.nextLength = undefined; return true; } const mm = parseLength(value); if (!mm) return false; this.nextLength = mm; return true; }); }
    else if (a === "next-rect") { tray.hidden = true; this.edit("Next rectangle: width x height in mm (empty clears)", this.nextWidth && this.nextHeight ? `${this.nextWidth} x ${this.nextHeight}` : "", value => { if (!value.trim()) { this.nextWidth = this.nextHeight = undefined; return true; } const parts = value.split(/[x×]/i); if (parts.length !== 2) return false; const w = parseLength(parts[0]), h = parseLength(parts[1]); if (!w || !h) return false; this.nextWidth = w; this.nextHeight = h; return true; }); }
    else if (a === "edit" && this.selected) this.editThing(this.selected);
    else if (a === "cancel-edit") { this.root.querySelector<HTMLElement>(".pad-editor")!.hidden = true; this.editDone = undefined; this.drain(); }
    else if (a === "close") { if (this.sending) { if (this.save()) this.close(); } else if (this.drawing.things.length) ask.hidden = false; else this.close(); }
    else if (a === "keep") ask.hidden = true;
    else if (a === "save-close") { if (this.save()) this.close(); }
    else if (a === "toss") { clearDraft(); this.close(); }
    else if (a === "send") void this.send();
    else if (a === "show") { if (this.draftOffer) return; tray.hidden = true; void this.show(); }
    else if (a === "who") { this.who = !this.who; tray.hidden = true; const b = this.root.querySelector<HTMLElement>('[data-a="who"]')!; b.setAttribute("aria-pressed", String(this.who)); if (this.who && !this.drawing.things.some(t => t.by === "bot")) this.say("Nothing here was drawn by a bot."); }
    if (a === "undo" && this.tidyBefore) { this.tidyBefore = undefined; this.root.querySelector<HTMLElement>(".pad-tidy")!.hidden = true; this.drain(); }
    this.draw(); this.report(); this.drain();
  }
  hear(text: string) {
    const words = text.replace(/\s+/g, " ").trim(); if (!words || this.closed) return;
    this.pass(words.length > 240 ? `${words.slice(0, 237)}…` : words, Math.min(16000, 5000 + words.length * 45));
  }
  /** What the chosen tool does: said once when it is chosen, then out of the way. */
  private set hint(t: string) { this.pass(t, 2600); }
  /** A line that passes by itself (what the bot did or said): it goes after a while, or when he touches the paper. */
  private pass(t: string, ms: number) { this.say(t); clearTimeout(this.messageTimer); this.passing = true; this.messageTimer = setTimeout(() => { this.passing = false; this.say(""); }, ms); }
  private passing = false;
  private say(t: string) { this.passing = false; const m = this.root.querySelector<HTMLElement>(".pad-msg")!; m.textContent = t; m.hidden = !t; }
  private async showSaved(offset = 0) {
    if (this.drawing.things.length) { this.say("Send this drawing or start fresh before opening a sent drawing."); return; }
    const panel = this.root.querySelector<HTMLElement>(".pad-saved")!, cards = panel.querySelector<HTMLElement>(".pad-cards")!;
    panel.hidden = false; cards.textContent = "Opening your drawings…";
    try {
      const result = await savedDrawings(undefined, offset) as { drawings: { file: string; name: string }[]; next?: number }; cards.replaceChildren();
      if (!result.drawings.length) cards.textContent = "Your sent drawings will be here.";
      for (const row of result.drawings) {
        const b = document.createElement("button"), img = new Image(), label = document.createElement("span");
        img.src = `/api/files/${row.file}/image-1024.jpg`; img.alt = ""; label.textContent = row.name; b.append(img, label); b.setAttribute("aria-label", `Open drawing ${row.name}`);
        b.onclick = async () => {
          try {
            const result = await savedDrawings(row.file) as { drawing: Drawing };
            const before = copy(this.drawing); this.drawing = copy(result.drawing); this.drawing.previous = row.file; this.selected = undefined; panel.hidden = true; this.root.classList.toggle("over", this.drawing.paper.type === "photo"); this.loadPhoto(); this.commit(before); this.fit();
          } catch { this.say("The drawing couldn't be opened. Try again later."); }
        }; cards.append(b);
      }
      if (offset > 0) { const b = document.createElement("button"); b.textContent = "Newer drawings"; b.onclick = () => void this.showSaved(Math.max(0, offset - 60)); cards.append(b); }
      if (result.next !== undefined) { const b = document.createElement("button"); b.textContent = "Older drawings"; b.onclick = () => void this.showSaved(result.next); cards.append(b); }
    } catch { cards.textContent = "Couldn't open your sent drawings. Try again later."; }
  }
  private edit(label: string, value: string, done: (value: string) => boolean) {
    const f = this.root.querySelector<HTMLElement>(".pad-editor")!, input = f.querySelector<HTMLInputElement>("input")!;
    f.querySelector("label")!.textContent = label; input.setAttribute("aria-label", label); input.value = value; f.querySelector(".pad-error")!.textContent = "";
    this.editDone = done; f.hidden = false; input.focus(); input.select();
  }
  private editThing(id: string, side?: "width" | "height") {
    const t = this.drawing.things.find(t => t.id === id); if (!t) return;
    const before = copy(this.drawing);
    if (t.type === "line" || t.type === "rect") {
      const m = t.type === "line" ? t.length : t[side ?? "width"];
      this.edit(`${t.type === "line" ? "Length" : side ?? "width"} in mm`, m ? String(m.mm) : "", value => {
        const mm = parseLength(value); if (!mm) return false;
        if (t.type === "line") setLineLength(this.drawing, t, mm); else setRectLength(this.drawing, t, side ?? "width", mm);
        this.commit(before); return true;
      });
    }
    if (t.type === "dim") this.edit("Measurement in mm", String(t.measurement.mm), value => { const mm = parseLength(value); if (!mm) return false; t.measurement = { mm, source: "typed" }; this.commit(before); return true; });
    if (t.type === "label") this.edit("Note", t.text, value => { if (!value.trim()) return false; t.text = value.trim().slice(0, 200); this.commit(before); return true; });
    if (t.type === "angle") this.edit("Angle in degrees", t.text?.replace(/[^\d.]/g, "") ?? String(Math.round(((t.to_deg - t.from_deg) % 360 + 360) % 360)), value => { const n = Number(value); if (!value.trim() || !Number.isFinite(n) || n <= 0 || n > 360) return false; t.text = `${n}°`; t.source = "typed"; this.commit(before); return true; });
    if (t.type === "piece") this.editPiece(t, before);
  }
  private editPiece(t: DrawingThing & Piece, before: Drawing) {
    this.root.querySelector(".pad-piece-editor")?.remove();
    const f = document.createElement("form"); f.className = "pad-editor pad-piece-editor";
    const typed = new Set<string>();
    const field = (key: string, label: string, value: number) => { const l = document.createElement("label"); l.textContent = label; const input = document.createElement("input"); input.name = key; input.value = String(Math.round(value * 10) / 10); input.setAttribute("aria-label", label); input.inputMode = "decimal"; input.addEventListener("input", () => typed.add(key)); l.append(input); f.append(l); };
    field("width", t.piece === "run" ? "Run length in mm" : "Width in mm", t.width);
    if (t.piece === "post" || t.piece === "run") field("depth", "Depth in mm", t.depth);
    field("rotation", "Turn in degrees", t.rotation);
    if (t.piece === "door") { const l = document.createElement("label"); l.textContent = "Hand"; const select = document.createElement("select"); select.name = "hand"; select.setAttribute("aria-label", "Hand"); for (const name of ["left", "right"]) { const o = new Option(name, name); o.selected = t.hand === name; select.append(o); } l.append(select); f.append(l); }
    if (t.piece === "run") {
      const l = document.createElement("label"); l.textContent = "Space by"; const select = document.createElement("select"); select.name = "spacing"; select.setAttribute("aria-label", "Space by"); select.append(new Option("Count", "count"), new Option("Centres", "centres")); l.append(select); f.append(l);
      field("count", "How many", t.count); field("centres", "Centres in mm", t.centres);
    }
    const error = document.createElement("p"); error.className = "pad-error"; error.setAttribute("role", "status"); f.append(error);
    const controls = document.createElement("div"); controls.innerHTML = `${button("cancel-piece", "Cancel")}<button type="submit">Keep sizes</button>`; controls.querySelector("[data-a]")!.addEventListener("click", () => f.remove()); f.append(controls);
    f.onsubmit = e => {
      e.preventDefault(); const data = new FormData(f), width = parseLength(String(data.get("width"))), depth = data.has("depth") ? parseLength(String(data.get("depth"))) : t.depth, rotation = Number(data.get("rotation"));
      if (!width || !depth || !Number.isFinite(rotation) || Math.abs(rotation) > 360) { error.textContent = "Check the sizes and turn, then try again."; return; }
      const next = { ...t, width, depth, rotation, sized: true };
      if (t.piece === "door") next.hand = data.get("hand") as "left" | "right";
      if (t.piece === "run") {
        if (data.get("spacing") === "count") { const count = Number(data.get("count")); if (!Number.isInteger(count) || count < 2 || count > 100) { error.textContent = "Use from 2 to 100 members."; return; } next.count = count; next.centres = width / (count - 1); }
        else { const centres = parseLength(String(data.get("centres"))); if (!centres || centres > width || Math.floor(width / centres) + 1 > 100) { error.textContent = "Check the centres: use from 2 to 100 members."; return; } next.centres = centres; next.count = Math.floor(width / centres) + 1; next.width = (next.count - 1) * centres; }
      }
      const sizeSources = { width: pieceSource(t, "width"), depth: pieceSource(t, "depth"), centres: pieceSource(t, "centres") };
      for (const key of ["width", "depth", "centres"] as const) if (typed.has(key)) sizeSources[key] = "typed";
      if (t.piece === "run") {
        const from = data.get("spacing") === "count" ? "width" : "centres", to = from === "width" ? "centres" : "width";
        sizeSources[to] = sizeSources[from] === "suggested" ? "suggested" : "worked";
      }
      Object.assign(t, next); t.sizeSources = sizeSources; this.commit(before); f.remove(); this.drain();
    };
    this.root.append(f); f.querySelector("input")!.focus();
  }
  async picture(): Promise<{ blob: Blob; w: number; h: number }> {
    const canvas = document.createElement("canvas"), c = canvas.getContext("2d")!; let v: View;
    if (this.drawing.paper.type !== "blank") {
      const p = this.drawing.paper; if (!this.photo?.complete || !this.photo.naturalWidth) throw new Error("The photo is still opening.");
      const s = Math.min(1, 2560 / Math.max(p.w, p.h)); canvas.width = Math.round(p.w * s); canvas.height = Math.round(p.h * s); c.drawImage(this.photo, 0, 0, canvas.width, canvas.height); v = { s, x: 0, y: canvas.height };
    } else {
      const b = drawingBounds(this.drawing), x0 = b.x0 - 100, y0 = b.y0 - 100, w = b.x1 - x0 + 100, h = b.y1 - y0 + 100, s = 2048 / Math.max(w, h);
      canvas.width = Math.max(1, Math.round(w * s)); canvas.height = Math.max(1, Math.round(h * s)); c.fillStyle = "white"; c.fillRect(0, 0, canvas.width, canvas.height); v = { s, x: -x0 * s, y: canvas.height + y0 * s };
    }
    paintDrawing(c, this.drawing, v, undefined, true);
    return { blob: await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("The picture couldn't be made.")), this.drawing.paper.type === "photo" ? "image/jpeg" : "image/png", .9)), w: canvas.width, h: canvas.height };
  }
  private async send() {
    if (!this.drawing.things.length) return this.say("Draw something first.");
    this.sending = true; this.save(); const sentDrawing = drawingKey(this.drawing); this.root.classList.add("sending"); this.say("Sending your drawing…");
    try {
      const p = await this.picture(); const sent = this.o.onSend ? await this.o.onSend(p.blob, { w: p.w, h: p.h, drawing: copy(this.drawing), over: this.drawing.paper.type === "photo" ? this.drawing.paper.file : undefined }) : await postDrawing(p.blob, copy(this.drawing));
      if (sent) this.o.onSent?.(sent.file);
      if (drawingKey(loadDraft()?.drawing) === sentDrawing) clearDraft(); this.close();
    }
    catch { this.failed = true; if (!this.closed) this.save(); else if (drawingKey(loadDraft()?.drawing) === sentDrawing) keepDraft(this.drawing, true); this.say("Couldn't send it. Tap Send to try again."); }
    finally { this.sending = false; this.root.classList.remove("sending"); }
  }
  close() { if (this.closed) return; this.closed = true; clearTimeout(this.reportTimer); clearTimeout(this.messageTimer); clearTimeout(this.showTimer); this.pending = []; this.o.onReport?.(undefined); this.ro.disconnect(); window.removeEventListener("keydown", this.key); window.removeEventListener("keyup", this.key); document.removeEventListener("visibilitychange", this.saveOnLeave); window.removeEventListener("pagehide", this.saveOnLeave); this.root.remove(); if (current === this) current = null; this.o.onState?.(false); this.o.onClose?.(); }
}
