// Between the phone's team layer and the 3D Pebble. It decides whether the 3D character is wanted (the switch in
// settings is on, the chosen bot's look is a pebble, the screen can draw it), fetches it late, fades it in over the
// flat one, and passes on what the app is doing through the signals the flat character already gets. When it cannot be
// shown, or stops being able to, the flat Pebble is simply there as before. This file is small and has no three.js in
// it; the character and three.js are fetched by load().
import type { Animator } from "../pebble/pebble";
import type { WorkKind } from "../../../../src/shared/faces/work-kind";
import { sceneFor, wants3d } from "./logic";
import type { Stage } from "./stage";

type Options = {
  animator: Animator;
  app: HTMLElement;
  /** A call is on: not the moment to fetch and build it. */
  busy: () => boolean;
  /** How far down the screen the row at the top reaches. */
  clear: () => number;
  /** Something is over the stage (the conversation, a sheet, settings), so there is nothing to see or it is behind a blur. */
  covered: () => boolean;
  /** It came or went, so whoever draws the 2D bubble should look again. */
  changed: () => void;
};
const testing = new URLSearchParams(location.search).has("test");

let able: boolean | undefined;
/** Whether this screen can draw 3D at all. Asked once. */
function canDraw() {
  if (able !== undefined) return able;
  try {
    const gl = document.createElement("canvas").getContext("webgl2");
    gl?.getExtension("WEBGL_lose_context")?.loseContext(); // only asking: hand it straight back
    able = !!gl;
  } catch {
    able = false;
  }
  return able;
}

export function link3d(o: Options) {
  const host = document.getElementById("charStage")!, button = document.getElementById("charBtn")!;
  let look: { pebble: boolean; base: string; tint: string } | null = null;
  let teamState = "idle", kind: WorkKind | null = null;
  let stage: Stage | null = null;
  let showing = false, loading = false, waiting = false, gaveUp = false, fetched = false;
  let attempt = 0, losses = 0;
  // Under 20 frames a second for four seconds and the flat one comes back. The checks run on a drawn-in-software
  // screen that is far slower than a phone, so there it is off unless a check sets it.
  let minFps = testing ? 0 : 20;

  const wanted = () => wants3d({ setting: o.app.dataset.pebble3d, shape: look?.pebble ? "pebble" : "other", gaveUp });
  // (a pulled-up page and the round table's own screen are the phone's; the app's classes say when they are up)
  const covered = () => o.app.classList.contains("pulled") || o.app.classList.contains("table") || o.covered();

  // While the 3D one is showing, the flat one underneath is not redrawn.
  const slot = o.animator.slots.find(s => s.host === host);
  if (slot) {
    const hidden = slot.hidden;
    slot.hidden = () => showing || !!hidden?.();
  }
  // The flat character is told where the finger is and when to hop for attention; the 3D one hears the same.
  const lookAt = o.animator.look.bind(o.animator), attention = o.animator.attention.bind(o.animator);
  o.animator.look = (x, y) => { lookAt(x, y); stage?.look(x, y); };
  o.animator.attention = times => { attention(times); stage?.hop(); };

  function drop() {
    attempt++;
    stage?.dispose();
    stage = null;
    if (!showing) return;
    showing = false;
    o.app.classList.remove("p3-on", "p3-in");
    o.changed();
  }
  async function load() {
    const mine = ++attempt;
    loading = true;
    try {
      const { mount } = await import("./stage");
      fetched = true;
      if (mine !== attempt || !wanted() || !look) return;
      const made = look;
      const next = await mount({
        host, button, app: o.app, base: made.base, tint: made.tint, doing: sceneFor(teamState, kind), minFps, covered, clear: o.clear,
        level: () => o.animator.level,
        onLost: why => {
          // Too slow: the flat one for the rest of this visit. The graphics context taken away (a phone does that to
          // an app left in the background): try again when there is a quiet moment, but not for ever.
          if (why === "slow" || ++losses >= 2) gaveUp = true;
          drop();
        },
      });
      // The flat one may be in the middle of its hello hop: wait for it to land, so the two are in the same place.
      for (let i = 0; i < 90 && o.animator.P.hop > 0.01 && !document.hidden; i++) await new Promise(r => setTimeout(r, 50));
      if (mine !== attempt || !wanted() || !look) return next.dispose();
      stage = next;
      if (look !== made) next.colours(look.base, look.tint);
      next.set(sceneFor(teamState, kind));
      showing = true;
      o.app.classList.add("p3-in", "p3-on");
      setTimeout(() => o.app.classList.remove("p3-in"), 700);
      next.refresh();
      o.changed();
    } catch {
      if (mine === attempt) gaveUp = true; // no 3D on this screen, or it would not build: the flat one stays
    } finally {
      loading = false;
    }
  }
  /** Look again at whether it should be there, and whether it should be drawing. Cheap; called whenever something changes. */
  function sync() {
    if (!wanted()) return drop();
    if (stage) return stage.refresh();
    if (loading || waiting) return;
    // Late and out of the way: the page is up, in view, nothing over the stage and no call on.
    if (document.readyState !== "complete" || document.hidden || o.busy() || covered()) return;
    if (!canDraw()) { gaveUp = true; return; }
    waiting = true;
    const go = () => { waiting = false; if (wanted() && !stage && !loading && !document.hidden && !o.busy() && !covered()) void load(); };
    if ("requestIdleCallback" in window) requestIdleCallback(go, { timeout: 4000 });
    else setTimeout(go, 1200);
  }
  new MutationObserver(sync).observe(o.app, { attributes: true, attributeFilter: ["data-pebble3d", "class"] });
  if (document.readyState !== "complete") addEventListener("load", sync, { once: true });

  if (testing) {
    (window as unknown as { __pebble3d: unknown }).__pebble3d = {
      state: () => ({ showing, loading, gaveUp, fetched, wanted: wanted(), teamState, kind, ...stage?.test.info() }),
      hold: (on: boolean) => stage?.test.hold(on),
      advance: (seconds: number) => stage?.test.advance(seconds),
      act: (state: string, k: WorkKind | null = null) => stage?.test.act(sceneFor(state, k)),
      celebrate: () => stage?.test.celebrate(),
      lose: () => stage?.test.lose(),
      minFps: (n: number) => { minFps = n; stage?.test.minFps(n); },
    };
  }

  return {
    /** The chosen bot's look: its shape decides whether there is a 3D character at all, its colours are the body's. */
    look(next: { pebble: boolean; base: string; tint: string }) {
      const same = look && look.base === next.base && look.tint === next.tint;
      look = next;
      if (stage && next.pebble && !same) stage.colours(next.base, next.tint);
      sync();
    },
    /** What the team layer has worked out the bot is doing, and the kind of work for the bubble's picture. */
    state(state: string, next: WorkKind | null) {
      teamState = state;
      kind = next;
      stage?.set(sceneFor(state, next));
      sync();
    },
    /** An answer has just arrived. */
    done() {
      stage?.celebrate();
    },
    sync,
    get showing() {
      return showing;
    },
  };
}
