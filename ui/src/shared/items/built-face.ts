// The bot's face over a page a bot built, in full screen (19 December 2026): one small round button of Tavi's own, in
// Tavi's page above the page's frame (never anything inside the frame), on the phone and the PC.
//
// A tap is a tap; a drag moves it. It settles against the nearer side edge, clear of the notch and the home bar, and
// keeps its place for each page (a new page starts where the last one was left). Its height is kept as a share of the
// room it has, so it stays put when the phone turns. Whatever happens to the room (turning, a smaller window, a changed
// safe area, a place kept from a bigger screen), it is put back inside it.

export type FacePlace = { side: "l" | "r"; y: number };
const KEY = "tavi-built-face", MAX_PAGES = 60, EDGE = 8, MOVE = 8;
const DEFAULT: FacePlace = { side: "r", y: 0.72 };
type Kept = { last?: FacePlace; pages: Record<string, FacePlace> };

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT.y);
/** A place as kept, made sound: a side it knows, a height inside the room. */
const sound = (p: unknown): FacePlace | null => {
  if (!p || typeof p !== "object") return null;
  const { side, y } = p as { side?: unknown; y?: unknown };
  return { side: side === "l" ? "l" : "r", y: clamp01(typeof y === "number" ? y : Number.NaN) };
};
function read(): Kept {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Kept>;
    return { last: v.last, pages: v.pages && typeof v.pages === "object" ? v.pages : {} };
  } catch { return { pages: {} }; }
}
/** Where the face goes over this page: where it was left on it, else where it was last left, else low on the right. */
export function placeFor(id: string | null): FacePlace {
  const kept = read();
  return sound(id ? kept.pages[id] : null) ?? sound(kept.last) ?? DEFAULT;
}
export function keepPlace(id: string | null, place: FacePlace) {
  const kept = read();
  kept.last = place;
  if (id) {
    delete kept.pages[id]; // newest last, so the oldest go first
    kept.pages[id] = place;
    const ids = Object.keys(kept.pages);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_PAGES))) delete kept.pages[old];
  }
  try { localStorage.setItem(KEY, JSON.stringify(kept)); } catch { /* a private window: it is kept until the app closes */ }
}

export type FaceOptions = {
  /** The face itself: a button, positioned absolutely at the top left of room (moved with a transform). */
  face: HTMLElement;
  /** What it moves within: its positioned parent. */
  room: HTMLElement;
  /** The part of the screen clear of notches and bars, on the screen (the room's own box where there are none). */
  safe: () => DOMRect;
  /** While something of Tavi's covers the bottom (the talk strip): its top on the screen, which the face keeps above. */
  above?: () => number | null;
  /** Which page's place this is. */
  id: () => string | null;
  onTap: () => void;
  /** A finger or button goes down on the face, and comes up: the page's frame stops taking the pointer in between, so a
   *  drag carries on over it whatever the browser does with pointer capture across frames. */
  holding?: (on: boolean) => void;
  /** More things whose size changing should put the face back in place. */
  watch?: Element[];
};
export type FloatingFace = { place(): void; reset(): void; side(): "l" | "r"; destroy(): void };

export function floatingFace(o: FaceOptions): FloatingFace {
  let at = placeFor(o.id()), x = 0, y = 0;
  let press: { id: number; dx: number; dy: number; x0: number; y0: number } | null = null, dragging = false;
  let handled = 0; // when a press last ended (a tap, or the end of a drag): the click the browser may send after it is not another
  const size = () => ({ w: o.face.offsetWidth || 48, h: o.face.offsetHeight || 48 });
  /** The room the face has, in the room's own coordinates: inside the safe part, a little in from every edge. */
  function bounds() {
    const r = o.room.getBoundingClientRect(), s = o.safe(), { w, h } = size();
    const left = Math.max(r.left, s.left) - r.left + EDGE, top = Math.max(r.top, s.top) - r.top + EDGE;
    const right = Math.max(left, Math.min(r.right, s.right) - r.left - EDGE - w), bottom = Math.max(top, Math.min(r.bottom, s.bottom) - r.top - EDGE - h);
    return { left, top, right, bottom, roomTop: r.top, w, h };
  }
  const put = (nx: number, ny: number) => {
    x = Math.round(nx); y = Math.round(ny);
    o.face.style.transform = `translate(${x}px,${y}px)`;
    o.face.dataset.side = nx + size().w / 2 < o.room.clientWidth / 2 ? "l" : "r";
  };
  function place() {
    if (dragging) return;
    const b = bounds();
    let ny = b.top + at.y * (b.bottom - b.top);
    const lid = o.above?.();
    if (lid != null) ny = Math.max(b.top, Math.min(ny, lid - b.roomTop - EDGE - b.h)); // clear of the strip while it is up
    put(at.side === "l" ? b.left : b.right, ny);
    o.face.dataset.side = at.side;
  }
  const down = (e: PointerEvent) => {
    if (press || (e.pointerType === "mouse" && e.button !== 0)) return;
    press = { id: e.pointerId, dx: e.clientX - x, dy: e.clientY - y, x0: e.clientX, y0: e.clientY };
    // held from the start: a drag carries on wherever the pointer goes, the page's frame included (it stops taking the
    // pointer while the face is held, and the moves are heard on the whole of Tavi's page, not the face alone)
    try { o.face.setPointerCapture(e.pointerId); } catch { /* the whole page hears it anyway */ }
    o.holding?.(true);
    addEventListener("pointermove", move, true);
    addEventListener("pointerup", up, true);
    addEventListener("pointercancel", up, true);
  };
  const move = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    if (!dragging) {
      if (Math.hypot(e.clientX - press.x0, e.clientY - press.y0) < MOVE) return;
      dragging = true;
      o.face.classList.add("is-dragging");
    }
    // under the finger, never out of the room while it moves
    const { w, h } = size();
    put(Math.max(0, Math.min(o.room.clientWidth - w, e.clientX - press.dx)), Math.max(0, Math.min(o.room.clientHeight - h, e.clientY - press.dy)));
  };
  const up = (e: PointerEvent) => {
    if (!press || e.pointerId !== press.id) return;
    press = null;
    removeEventListener("pointermove", move, true);
    removeEventListener("pointerup", up, true);
    removeEventListener("pointercancel", up, true);
    o.holding?.(false);
    handled = performance.now();
    // Not moved: a tap, taken here rather than from the click (a browser may send no click after a touch whose
    // surroundings changed under it, as the frame's does). A cancelled touch is neither.
    if (!dragging) { if (e.type === "pointerup") o.onTap(); return; }
    dragging = false;
    o.face.classList.remove("is-dragging");
    o.face.classList.add("is-settling"); // it glides to the edge (only then: elsewhere it is simply there)
    setTimeout(() => o.face.classList.remove("is-settling"), 400);
    const b = bounds();
    at = { side: x + b.w / 2 < o.room.clientWidth / 2 ? "l" : "r", y: b.bottom > b.top ? clamp01((y - b.top) / (b.bottom - b.top)) : 0 };
    keepPlace(o.id(), at);
    place();
  };
  // a click with no press just before it is the keyboard (or a screen reader) pressing the button
  const click = (e: MouseEvent) => {
    if (performance.now() - handled < 700) { handled = 0; e.preventDefault(); return; }
    o.onTap();
  };
  o.face.addEventListener("pointerdown", down);
  o.face.addEventListener("click", click);
  o.face.addEventListener("dragstart", (e) => e.preventDefault());
  const again = () => place();
  const sizes = new ResizeObserver(again);
  for (const el of [o.room, ...(o.watch ?? [])]) sizes.observe(el);
  addEventListener("resize", again);
  addEventListener("orientationchange", again);
  place();
  return {
    place,
    /** Another page (or the same one opened again): its own place. */
    reset() { at = placeFor(o.id()); place(); },
    side: () => at.side,
    destroy() {
      sizes.disconnect();
      removeEventListener("resize", again);
      removeEventListener("orientationchange", again);
      o.face.removeEventListener("pointerdown", down);
      o.face.removeEventListener("click", click);
      removeEventListener("pointermove", move, true);
      removeEventListener("pointerup", up, true);
      removeEventListener("pointercancel", up, true);
    },
  };
}
