// A plan to tap through (show_tap_plan, 16 December 2026) laid over a sheet in the viewer: a light mark on every tagged
// place, and a tap within a finger's width of one opens that item's card (tap-card.ts) instead of picking the word.
// Loaded only when such a plan is shown (on the phone with the sheet's own extras, pad-sheet.ts), so the phone's first
// load is as it was; it takes the viewer's single-tap pick (pickAt, which waits out the double-tap, so a double-tap on a
// tag still zooms) and watches its view, and the view never moves for it.
import { TapCard } from "./tap-card";
import type { SheetViewer } from "./viewer";
import type { Tap } from "../../../../src/shared/protocol";

/** The least a finger has to hit (screen px, square), and the least a mark is drawn at so it shows at any zoom. */
export const TAP_PX = 44;
const CUE_PX = 9;
const W = 1680; // the viewer's page width, in its own units
const NS = "http://www.w3.org/2000/svg";

export class TapLayer {
  private g: SVGGElement;
  private cueS = 0;
  private off: () => void;

  /** picks: whether a tap away from the tags still picks as before (the saved web page has nothing to pick). */
  constructor(private v: SheetViewer, readonly taps: Tap[], private open: (i: number) => void, picks = true) {
    const svg = v.host.querySelector("svg")!;
    this.g = document.createElementNS(NS, "g");
    this.g.setAttribute("class", "sv-taps");
    // under the viewer's own marks, over the drawing
    const marks = svg.querySelector(":scope > .sv-marks");
    if (marks) marks.before(this.g);
    else svg.appendChild(this.g);
    taps.forEach((t, i) => t.boxes.forEach((_, k) => {
      const r = document.createElementNS(NS, "rect");
      r.setAttribute("class", "sv-tap");
      r.setAttribute("data-tap", String(i));
      r.setAttribute("data-box", String(k));
      this.g.appendChild(r);
      if (k) return;
      // the first place of each can be reached by Tab, and Enter or Space opens it
      r.setAttribute("tabindex", "0");
      r.setAttribute("role", "button");
      r.setAttribute("aria-label", t.title ? `${t.tag}, ${t.title}` : t.tag);
      r.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") (e.preventDefault(), this.open(i));
      });
      // (focus would scroll the sheet's box to show it; the sheet is moved by its view only)
      r.addEventListener("focus", () => v.host.scrollTo(0, 0));
    }));
    // a single tap: on a tag its card (and any pick he had goes, as a tap away from the sheet clears it); elsewhere the pick
    const pick = v.pickAt.bind(v);
    v.pickAt = (p) => {
      const hit = this.at(p);
      if (hit < 0) return void (picks && pick(p));
      pick({ x: -1e9, y: -1e9 });
      this.open(hit);
    };
    // the marks keep their least size on screen as he zooms
    const seen = new MutationObserver(() => this.view());
    seen.observe(svg, { attributes: true, attributeFilter: ["viewBox"] });
    this.off = () => ((v.pickAt = pick), seen.disconnect());
    this.size();
  }

  private view() {
    if (Math.abs(Math.log(this.v.s / (this.cueS || 1e-9))) > 0.1) this.size();
  }

  /** The tag whose card is open, marked a little stronger on the plan (-1: none). */
  setActive(i: number) {
    for (const r of this.g.children) r.classList.toggle("on", Number(r.getAttribute("data-tap")) === i);
  }

  /** The tag under a tap (host px): within TAP_PX square of one of its places at this zoom, the nearest; -1 if none. */
  at(p: { x: number; y: number }) {
    const v = this.v, w = v.host.clientWidth, h = v.host.clientHeight;
    const x = v.cx + (p.x - w / 2) / v.s, y = v.cy + (p.y - h / 2) / v.s;
    let best = -1, near = Infinity;
    this.taps.forEach((t, i) => t.boxes.forEach((b) => {
      const x0 = b[0] * W, x1 = b[2] * W, y0 = b[1] * v.H, y1 = b[3] * v.H;
      const dx = Math.max(x0 - x, 0, x - x1) * v.s, dy = Math.max(y0 - y, 0, y - y1) * v.s;
      if (dx > Math.max(6, (TAP_PX - (x1 - x0) * v.s) / 2) || dy > Math.max(6, (TAP_PX - (y1 - y0) * v.s) / 2)) return;
      // nearest wins: by the distance to the tag, then (inside two) to its middle
      const d = Math.hypot(dx, dy) * 1000 + Math.hypot(x - (x0 + x1) / 2, y - (y0 + y1) / 2) * v.s;
      if (d < near) (near = d), (best = i);
    }));
    return best;
  }

  destroy() {
    this.off();
    this.g.remove();
  }

  /** Each mark: its tag with a small margin, and never smaller than CUE_PX on the screen at the zoom it's at. */
  private size() {
    const v = this.v;
    if (!v.s) return;
    this.cueS = v.s;
    const least = CUE_PX / v.s;
    for (const r of this.g.children) {
      const b = this.taps[Number(r.getAttribute("data-tap"))]?.boxes[Number(r.getAttribute("data-box"))];
      if (!b) continue;
      const bw = (b[2] - b[0]) * W, bh = (b[3] - b[1]) * v.H, pad = Math.max(bh * 0.3, 1.5 / v.s);
      const cw = Math.max(bw + pad * 2, least), ch = Math.max(bh + pad * 2, least);
      r.setAttribute("x", (((b[0] + b[2]) / 2) * W - cw / 2).toFixed(2));
      r.setAttribute("y", (((b[1] + b[3]) / 2) * v.H - ch / 2).toFixed(2));
      r.setAttribute("width", cw.toFixed(2));
      r.setAttribute("height", ch.toFixed(2));
      r.setAttribute("rx", (Math.min(cw, ch) * 0.3).toFixed(2));
    }
  }
}

/**
 * A plan to tap through on a viewer, its card made the first time a tag is tapped: over the whole pull-up on the phone
 * (above full screen's controls), otherwise beside the viewer's own box (so the viewer never sees the card's touches).
 * The card closes when the plan goes off the screen (another page, the pull-up put away), and both go with the viewer.
 */
export function tapThrough(v: SheetViewer, picks = true) {
  if (v.host.querySelector(".sv-taps")) return null; // already laid over this viewer
  const taps = v.sheet.taps ?? [];
  const parent = v.host.closest<HTMLElement>("#pull") ?? v.host.parentElement!;
  let card: TapCard | null = null;
  const layer: TapLayer = new TapLayer(v, taps, (i) => {
    card ??= new TapCard(parent, { onShow: (k) => layer.setActive(k), onClose: () => layer.setActive(-1) });
    card.open(taps, i);
  }, picks);
  const gone = new IntersectionObserver(([e]) => e.isIntersecting || card?.close());
  gone.observe(v.host);
  const destroy = v.destroy.bind(v);
  v.destroy = () => (gone.disconnect(), card?.destroy(), layer.destroy(), destroy());
  return { layer, card: () => card };
}
