// The card a tapped tag opens on a plan to tap through (show_tap_plan, 16 December 2026): the tag and its title, its rows,
// a note and a picture, about one phone screen tall and scrolling on its own when longer. It lies over the plan and never
// touches the viewer, so closing it leaves the plan exactly as it was. Closed by its button, a swipe down, a tap on the
// dimmed plan, or Escape; ‹ › step to the item before or after. The phone, the desktop and the saved web page share it.
import "./tap-card.css";
import { Trail } from "../trail";
import type { Tap } from "../../../../src/shared/protocol";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const CLOSE = `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5.5 5.5l9 9M14.5 5.5l-9 9"/></svg>`;
const reduce = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Only Tavi's own crops, or (in the saved web page) a picture inside the file. */
const okPicture = (src: string) => /^\/api\/drawings\/crop\/crop_[a-f0-9]{16}\.png$/.test(src) || /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]+$/.test(src);
let n = 0;

export class TapCard {
  readonly el: HTMLElement;
  private card: HTMLElement;
  private body: HTMLElement;
  private taps: Tap[] = [];
  private i = -1;
  private before: HTMLElement | null = null;
  private shutTimer = 0 as ReturnType<typeof setTimeout> | 0;

  constructor(parent: HTMLElement, private opts: { onShow?: (i: number) => void; onClose?: () => void } = {}) {
    const id = `tapTitle${++n}`;
    parent.insertAdjacentHTML(
      "beforeend",
      `<div class="tap-layer" hidden><div class="tap-scrim"></div><section class="tap-card" role="dialog" aria-modal="true" aria-labelledby="${id}" tabindex="-1"><header class="tap-head"><span class="tap-grab" aria-hidden="true"></span><div class="tap-name"><span class="tap-tag"></span><h2 class="tap-title" id="${id}"></h2></div><button class="tap-x" type="button" aria-label="Close">${CLOSE}</button></header><div class="tap-body"></div><footer class="tap-foot"><button class="tap-prev" type="button"></button><span class="tap-of"></span><button class="tap-next" type="button"></button></footer></section></div>`,
    );
    this.el = parent.lastElementChild as HTMLElement;
    this.card = this.el.querySelector(".tap-card")!;
    this.body = this.el.querySelector(".tap-body")!;
    this.el.querySelector(".tap-x")!.addEventListener("click", () => this.close());
    this.el.querySelector(".tap-scrim")!.addEventListener("click", () => this.close());
    this.el.querySelector(".tap-prev")!.addEventListener("click", () => this.step(-1));
    this.el.querySelector(".tap-next")!.addEventListener("click", () => this.step(1));
    // nothing under the card or the dimmed plan moves while it's open (the plan's own gestures never see these)
    for (const type of ["pointerdown", "wheel", "touchstart"]) this.el.addEventListener(type, (e) => e.stopPropagation(), { passive: true });
    this.swipeToClose();
  }

  get isOpen() {
    return this.i >= 0;
  }
  get index() {
    return this.i;
  }

  /** Open on item i of taps (or move to it if already open). */
  open(taps: Tap[], i: number) {
    if (!taps[i]) return;
    const was = this.isOpen;
    this.taps = taps;
    this.i = i;
    this.fill();
    if (!was) {
      if (this.shutTimer) (clearTimeout(this.shutTimer), (this.shutTimer = 0));
      this.before = document.activeElement instanceof HTMLElement || document.activeElement instanceof SVGElement ? (document.activeElement as HTMLElement) : null;
      this.el.hidden = false;
      this.card.style.transform = "";
      void this.el.offsetWidth;
      this.el.classList.add("on");
      addEventListener("keydown", this.onKey, true);
      this.card.focus({ preventScroll: true }); // the card itself (a ring round its close button would shout); Tab goes on from there
    }
    this.opts.onShow?.(i);
  }

  close() {
    if (!this.isOpen) return;
    this.i = -1;
    removeEventListener("keydown", this.onKey, true);
    this.el.classList.remove("on");
    this.card.style.transform = "";
    this.card.style.transition = "";
    const done = () => ((this.shutTimer = 0), this.isOpen || (this.el.hidden = true));
    if (reduce()) done();
    else this.shutTimer = setTimeout(done, 280);
    if (this.before?.isConnected) this.before.focus({ preventScroll: true });
    this.before = null;
    this.opts.onClose?.();
  }

  destroy() {
    removeEventListener("keydown", this.onKey, true);
    if (this.shutTimer) clearTimeout(this.shutTimer);
    this.el.remove();
  }

  private step(d: number) {
    const next = this.i + d;
    if (next >= 0 && next < this.taps.length) this.open(this.taps, next);
  }

  private fill() {
    const t = this.taps[this.i];
    this.el.querySelector(".tap-tag")!.textContent = t.tag;
    this.el.querySelector(".tap-title")!.textContent = t.title || t.tag;
    const rows = t.rows.length ? `<dl class="tap-rows">${t.rows.map((r) => `<div><dt>${esc(r.label)}</dt><dd>${esc(r.value)}</dd></div>`).join("")}</dl>` : "";
    const note = t.note ? `<p class="tap-note">${esc(t.note)}</p>` : "";
    const pic = t.picture?.src && okPicture(t.picture.src) ? `<figure class="tap-pic">${t.picture.caption ? `<figcaption>${esc(t.picture.caption)}</figcaption>` : ""}<img src="${esc(t.picture.src)}" alt="${esc(t.picture.caption ?? `${t.tag} on the drawings`)}"></figure>` : "";
    this.body.innerHTML = rows + note + pic || `<p class="tap-none">Nothing more is written for this one.</p>`;
    this.body.scrollTop = 0;
    const many = this.taps.length > 1;
    const foot = this.el.querySelector<HTMLElement>(".tap-foot")!;
    foot.hidden = !many;
    const prev = this.taps[this.i - 1], next = this.taps[this.i + 1];
    const pb = foot.querySelector<HTMLButtonElement>(".tap-prev")!, nb = foot.querySelector<HTMLButtonElement>(".tap-next")!;
    pb.disabled = !prev;
    nb.disabled = !next;
    pb.textContent = prev ? `‹ ${prev.tag}` : "";
    nb.textContent = next ? `${next.tag} ›` : "";
    pb.setAttribute("aria-label", prev ? `Previous: ${prev.tag}` : "Previous");
    nb.setAttribute("aria-label", next ? `Next: ${next.tag}` : "Next");
    foot.querySelector(".tap-of")!.textContent = many ? `${this.i + 1} of ${this.taps.length}` : "";
  }

  /** Escape closes it, ← → step, and Tab stays inside the card while it's open (it's above everything else). */
  private onKey = (e: KeyboardEvent) => {
    if (!this.isOpen) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.close();
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      e.stopImmediatePropagation();
      this.step(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Tab") {
      const stops = [...this.card.querySelectorAll<HTMLElement>("button:not([disabled]),[href]")].filter((b) => !b.closest("[hidden]"));
      if (!stops.length) return;
      const at = stops.indexOf(document.activeElement as HTMLElement);
      if (at < 0 || (e.shiftKey && at === 0) || (!e.shiftKey && at === stops.length - 1)) {
        e.preventDefault();
        stops[e.shiftKey ? stops.length - 1 : 0].focus({ preventScroll: true });
      }
    }
  };

  /** A swipe down closes it: from its top (any time) or from its words once they're scrolled to the top. */
  private swipeToClose() {
    const head = this.el.querySelector<HTMLElement>(".tap-head")!;
    const trail = new Trail();
    let y0 = 0, dy = 0, dragging = false;
    const start = (y: number) => ((y0 = y), (dy = 0), trail.start(0, y));
    const move = (y: number) => {
      trail.add(0, y);
      dy = Math.max(0, y - y0);
      this.card.style.transition = "none";
      this.card.style.transform = `translateY(${dy}px)`;
    };
    const end = () => {
      if (!dragging) return;
      dragging = false;
      const v = trail.velocity().y;
      this.card.style.transition = "";
      if (dy > Math.min(120, this.card.offsetHeight * 0.25) || (v > 0.5 && dy > 12)) this.close();
      else this.card.style.transform = "";
    };
    head.addEventListener("pointerdown", (e) => {
      if ((e.target as Element).closest("button") || (e.pointerType === "mouse" && e.button !== 0)) return;
      dragging = true;
      start(e.clientY);
      try {
        head.setPointerCapture(e.pointerId);
      } catch {}
    });
    head.addEventListener("pointermove", (e) => dragging && move(e.clientY));
    head.addEventListener("pointerup", end);
    head.addEventListener("pointercancel", end);
    // the words scroll; pulled down past their top they bring the card down instead
    let armed = false;
    this.body.addEventListener("touchstart", (e) => {
      armed = e.touches.length === 1 && this.body.scrollTop <= 0;
      if (armed) start(e.touches[0].clientY);
    }, { passive: true });
    this.body.addEventListener("touchmove", (e) => {
      if (!armed) return;
      const y = e.touches[0].clientY;
      if (!dragging) {
        if (y - y0 > 6 && this.body.scrollTop <= 0) dragging = true;
        else if (y - y0 < -2) return void (armed = false);
        else return;
      }
      e.preventDefault();
      move(y);
    }, { passive: false });
    this.body.addEventListener("touchend", () => ((armed = false), end()));
    this.body.addEventListener("touchcancel", () => ((armed = false), end()));
  }
}
