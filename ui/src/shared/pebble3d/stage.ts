// Puts the 3D Pebble on the phone's home screen: its picture sits inside the big bot's own host, laid over the flat
// drawing so the body is in the same place at the same size, with room around it for the thought bubble, the hop and
// the rings. This file owns the drawing loop (and stopping it), touch, and noticing when the screen cannot keep up.
// Fetched late with three.js; nothing here is in the phone's first load.
import "./pebble3d.css";
import { createScene } from "./scene";
import { FrameWatch, frameDue, type Scene as Doing } from "./logic";

/** The flat Pebble's body inside its host, as parts of the host's width and height (measured from its drawing at rest:
 *  132 wide and a little over 115 tall, in a 200 by 186 box). The 3D body is framed to fill the same box. */
const BODY = { cx: 0.5, cy: 0.5355, w: 0.66, h: 0.6194 };
/** Room above and below the host for the bubble, the hop and the rings on the floor, as parts of the host's width.
 *  Above, it never reaches past what the app says must stay clear (the row of faces at the top). */
const ROOM = { up: 0.42, least: 0.15, down: 0.2, wide: 2.6 };

export type StageOptions = {
  /** The big bot's host: the picture goes inside it, so whatever dims or fades the host does the same to this. */
  host: HTMLElement;
  /** The button around it. Touches are only listened to; the button's own tap and long press are left alone. */
  button: HTMLElement;
  app: HTMLElement;
  base: string;
  tint: string;
  doing: Doing;
  /** Under this many frames a second for several seconds, it gives up (0: never). */
  minFps: number;
  /** How far down the screen the things at the top reach: the picture starts below them. */
  clear: () => number;
  /** Something is over the stage, so nothing would be seen. */
  covered: () => boolean;
  /** The size of the voice's sound right now. */
  level: () => number;
  /** It cannot carry on here (the graphics context went, or the screen is too slow). The flat Pebble takes over. */
  onLost: (why: "context" | "slow") => void;
};

const reduceQuery = () => matchMedia("(prefers-reduced-motion: reduce)");
function isDark(el: Element) {
  const m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(getComputedStyle(el).backgroundColor);
  return !m || 0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3] < 128;
}

export async function mount(o: StageOptions) {
  const canvas = document.createElement("canvas");
  canvas.className = "p3-canvas";
  canvas.setAttribute("aria-hidden", "true");
  o.host.append(canvas);
  let scene: ReturnType<typeof createScene>;
  try {
    scene = createScene(canvas, { base: o.base, tint: o.tint, dark: isDark(o.app), reduced: reduceQuery().matches });
  } catch (error) {
    canvas.remove();
    throw error;
  }
  let doing = o.doing;
  let gone = false, running = false, held = false, shown = true;
  let raf = 0, lastOffer = 0, lastDrawn = 0, frames = 0;
  const watch = new FrameWatch(o.minFps);
  const stops: (() => void)[] = [];
  const on = <E extends Event = Event>(target: EventTarget, type: string, fn: (e: E) => void) => {
    target.addEventListener(type, fn as EventListener, { passive: true });
    stops.push(() => target.removeEventListener(type, fn as EventListener));
  };

  function layout() {
    const hostW = o.host.clientWidth, hostH = o.host.clientHeight;
    if (!hostW || !hostH) return;
    const w = Math.round(Math.min(o.app.clientWidth || hostW, hostW * ROOM.wide));
    const up = Math.round(Math.min(hostW * ROOM.up, Math.max(hostW * ROOM.least, o.host.getBoundingClientRect().top - o.clear()))), h = Math.round(hostH + up + hostW * ROOM.down);
    canvas.style.width = w + "px";
    canvas.style.height = h + "px";
    canvas.style.left = (hostW - w) / 2 + "px";
    canvas.style.top = -up + "px";
    scene.frame({ w, h, ratio: Math.min(window.devicePixelRatio || 1, 2), cx: w / 2, cy: up + hostH * BODY.cy, bodyW: hostW * BODY.w, bodyH: hostH * BODY.h });
  }
  /** One picture now, outside the loop: for when it is held still, or something changed while it was not running. */
  function drawOnce() {
    if (gone || running || document.hidden || !shown) return;
    scene.step(1 / 60);
    scene.draw();
  }

  function lost(why: "context" | "slow") {
    if (gone) return;
    stop();
    o.onLost(why);
  }
  function offer(now: number) {
    raf = requestAnimationFrame(offer);
    const gap = lastOffer ? now - lastOffer : 0;
    lastOffer = now;
    if (gap && watch.frame(gap)) return lost("slow");
    const since = now - lastDrawn;
    if (lastDrawn && !frameDue(since, scene.calm())) return; // resting: about half the frames are let go by
    const first = !lastDrawn;
    lastDrawn = now;
    scene.level(o.level());
    scene.step(first ? 1 / 60 : since / 1000);
    scene.draw();
    frames++;
  }
  function stop() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(raf);
    endTouch("yield");
  }
  /** Draw only while there is something to see: not when the page is hidden or in the background, not under a
   *  pulled-up page, the conversation or a sheet, and not while it is held still by the safety switch. */
  function refresh() {
    if (gone) return;
    const should = !document.hidden && shown && !held && !doing.still && !o.covered();
    if (should && !running) {
      running = true;
      lastOffer = lastDrawn = 0;
      watch.reset();
      raf = requestAnimationFrame(offer);
    } else if (!should) stop();
  }

  /* ---------- touch: only ever listening. A tap is still the button's; a swipe across the stage is still the page's. ---------- */
  const touch = { id: -1, x: 0, y: 0, x0: 0, y0: 0, at: 0, moved: 0 };
  const point = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2] as const;
  };
  function endTouch(how: "tap" | "let-go" | "yield") {
    if (touch.id < 0) return;
    touch.id = -1;
    scene.touchEnd(how);
  }
  on<PointerEvent>(o.button, "pointerdown", e => {
    if (!running || touch.id >= 0 || (e.pointerType === "mouse" && e.button !== 0)) return;
    const [nx, ny] = point(e);
    if (!scene.touchStart(nx, ny)) return;
    Object.assign(touch, { id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, at: performance.now(), moved: 0 });
  });
  on<PointerEvent>(window, "pointermove", e => {
    if (e.pointerId !== touch.id) return;
    const dx = e.clientX - touch.x, dy = e.clientY - touch.y;
    touch.x = e.clientX; touch.y = e.clientY;
    touch.moved += Math.abs(dx) + Math.abs(dy);
    // A steady drag to the left is the page's swipe for its menu: the character lets go and leaves it to the page.
    if (touch.x0 - touch.x > 36 && Math.abs(touch.y - touch.y0) < 60 && scene.turns === 0) return endTouch("yield");
    const [nx, ny] = point(e);
    scene.touchMove(nx, ny, dx, dy);
  });
  on<PointerEvent>(window, "pointerup", e => {
    if (e.pointerId === touch.id) endTouch(performance.now() - touch.at < 400 && touch.moved < 10 ? "tap" : "let-go");
  });
  on<PointerEvent>(window, "pointercancel", e => {
    if (e.pointerId === touch.id) endTouch("yield");
  });

  /* ---------- the page around it ---------- */
  on(document, "visibilitychange", refresh);
  on(window, "pagehide", () => { shown = false; refresh(); });
  on(window, "pageshow", () => { shown = true; refresh(); });
  on(canvas, "webglcontextlost", () => lost("context"));
  const resize = new ResizeObserver(() => { if (!gone) { layout(); drawOnce(); } });
  resize.observe(o.host);
  resize.observe(o.app);
  stops.push(() => resize.disconnect());
  const reduce = reduceQuery(), scheme = matchMedia("(prefers-color-scheme: dark)");
  const motion = () => scene.reduced(reduce.matches);
  const theme = () => { scene.theme(isDark(o.app)); drawOnce(); };
  reduce.addEventListener("change", motion);
  scheme.addEventListener("change", theme);
  const themed = new MutationObserver(theme);
  themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  stops.push(() => { reduce.removeEventListener("change", motion); scheme.removeEventListener("change", theme); themed.disconnect(); });

  layout();
  scene.act(doing);
  scene.settle(1.2);
  scene.arrive();
  try {
    await scene.warm();
    if (!gone) scene.draw();
  } catch (error) {
    dispose();
    throw error;
  }

  function dispose() {
    if (gone) return;
    stop();
    gone = true;
    for (const undo of stops.splice(0)) undo();
    scene.dispose();
    canvas.remove();
  }
  return {
    /** What the app is doing now. Held still (stopped by safety): one plain picture, and the drawing stops. */
    set(next: Doing) {
      if (gone) return;
      const was = doing.still;
      doing = next;
      scene.act(next);
      if (next.still && !was) { scene.settle(1.5); stop(); drawOnce(); }
      refresh();
    },
    colours(base: string, tint: string) {
      if (gone) return;
      scene.colours(base, tint);
      drawOnce();
    },
    look(x: number, y: number) {
      if (running) scene.look(x, y);
    },
    hop() {
      if (running) scene.hop();
    },
    celebrate() {
      if (running) scene.celebrate();
    },
    refresh,
    dispose,
    get gone() {
      return gone;
    },
    /** For the checks, and for taking pictures of motion: stop the clock and step it by hand. */
    test: {
      info: () => ({ ...scene.info(), frames, running, calm: scene.calm(), minFps: watch.minFps, width: canvas.clientWidth, height: canvas.clientHeight, pixels: [canvas.width, canvas.height] }),
      hold(on: boolean) { held = on; refresh(); },
      advance(seconds: number) { scene.settle(seconds); scene.draw(); },
      minFps(n: number) { watch.minFps = n; watch.reset(); },
      act: (next: Doing) => { doing = next; scene.act(next); },
      celebrate: () => scene.celebrate(),
      lose: () => lost("context"),
    },
  };
}
export type Stage = Awaited<ReturnType<typeof mount>>;
