// The alertness test's own full-screen page on the phone: 3 minutes of tapping the moment a counter starts, timed as
// the published 3-minute test (Basner, Mollicone and Dinges 2011). The next counter starts 1 to 4 seconds after each
// response (drawn from the phone's own random source), and his time stays frozen on the screen for the first second
// of that wait. A tap's time is the touch event's own time stamp; the counter's start is the frame after the one that
// paints it, when it has reached the screen. Before it starts, the screen's frame interval is measured and sent with
// the taps; the PC works out the figures in code (src/body/alert.ts). Hidden part way, the test is void.
import "./checks.css";
import { ALERT_STEPS } from "../../../../src/body/words";
import type { BodyCheck } from "../../../../src/body/shape";
import { el, keepAwake, platform, postCheck, testSettings } from "./common";

type Trial = { outcome: "tap"; wait: number; rt: number } | { outcome: "false_start"; wait: number; rt?: number } | { outcome: "miss"; wait: number };
const TOO_SOON = 100, MISS = 5000, FEEDBACK = 1000, MEASURE = 500;
/** A second touch this soon after a response is the same touch landing twice, not a false start. */
const BOUNCE = 250;

/** A wait of 1 to 4 seconds after a response, evenly spread. */
function waitMs() { const u = new Uint32Array(1); crypto.getRandomValues(u); return 1000 + u[0] / 2 ** 32 * 3000; }

export function openAlertTest(onClose: () => void) {
  const LENGTH = testSettings().alertMs ?? 180_000;
  const root = el("div", "", "check-screen check-alert");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Alertness test");
  root.innerHTML = `<header class="check-top"><h2>Alertness test</h2><button type="button" class="check-cancel">Cancel</button></header>
    <div class="check-bar" aria-hidden="true"><i></i></div>
    <div class="check-stage"><p class="check-steps"></p><p class="check-small">Hold the phone the same way each time.</p><output class="check-counter" aria-live="off"></output><p class="check-status" role="status" aria-live="polite"></p></div>
    <div class="check-result" hidden></div>
    <div class="check-actions"></div>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  $("p.check-steps").textContent = ALERT_STEPS;
  const stage = $<HTMLElement>(".check-stage"), counter = $<HTMLOutputElement>(".check-counter"), status = $<HTMLElement>(".check-status");
  const actions = $<HTMLElement>(".check-actions"), result = $<HTMLElement>(".check-result"), bar = $<HTMLElement>(".check-bar i");
  // No double-tap zoom or delay, and a second finger is ignored below.
  root.style.touchAction = stage.style.touchAction = "manipulation";
  let state: "idle" | "measure" | "wait" | "shown" | "sending" | "done" = "idle", closed = false, running = false;
  /** The state is on the screen's own element too, for its look and for the browser tests. */
  const to = (next: typeof state) => { state = next; root.dataset.state = next; };
  let trials: Trial[] = [], began = 0, wait = 0, responded = 0, shownAt = NaN, frameMs: number | undefined;
  let timers: number[] = [], frame = 0, awake: (() => void) | null = null;

  const button = (label: string, fn: () => void, main = false) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; actions.append(b); return b; };
  const later = (fn: () => void, ms: number) => { timers.push(window.setTimeout(fn, ms)); };
  const clear = () => { timers.forEach(clearTimeout); timers = []; cancelAnimationFrame(frame); };
  function stop() { running = false; clear(); awake?.(); awake = null; root.classList.remove("running"); }
  function close() { if (closed) return; closed = true; stop(); removeEventListener("visibilitychange", hidden); removeEventListener("pagehide", hidden); root.remove(); onClose(); }
  function hidden(e: Event) {
    if (!running || !(e.type === "pagehide" || document.visibilityState === "hidden")) return;
    stop(); trials = []; to("idle"); counter.textContent = "";
    status.textContent = "The test stopped when the app was put away, so it doesn't count. Nothing was saved.";
    actions.replaceChildren(); button("Start again", () => void begin(), true);
  }
  addEventListener("visibilitychange", hidden); addEventListener("pagehide", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;
  $<HTMLButtonElement>(".check-cancel").addEventListener("pointerdown", e => e.stopPropagation());

  /** The time of the touch itself; a browser that gives no usable stamp falls back to now. */
  const when = (e: PointerEvent) => { const now = performance.now(), t = e.timeStamp; return t > 0 && t <= now + 5 && now - t < 1000 ? t : now; };
  const elapsed = () => performance.now() - began;
  /**
   * A response (a tap, a tap too soon, or none in time) ends a trial. After 3 minutes that is the end of the test;
   * otherwise the next counter is 1 to 4 s away, and what happened shows for the first second of that wait.
   */
  function respond(at: number, show: { time?: number; words?: string }) {
    clear();
    responded = at;
    if (elapsed() >= LENGTH) { void finish(); return; }
    to("wait"); shownAt = NaN;
    counter.textContent = show.time === undefined ? "" : String(show.time);
    stage.classList.toggle("frozen", show.time !== undefined);
    status.textContent = show.words ?? "";
    wait = waitMs();
    later(() => { if (state === "wait") { counter.textContent = ""; status.textContent = ""; stage.classList.remove("frozen"); } }, FEEDBACK);
    later(() => { frame = requestAnimationFrame(paint); }, Math.max(0, wait - (performance.now() - at)));
  }
  /** The frame that paints the counter; the next frame is when it has reached the screen, and his time counts from there. */
  function paint() {
    if (!running || state !== "wait") return;
    to("shown"); counter.textContent = "0"; stage.classList.remove("frozen"); status.textContent = "";
    frame = requestAnimationFrame(reached => {
      if (state !== "shown") return;
      shownAt = reached;
      const tick = (now: number) => { if (state !== "shown") return; counter.textContent = String(Math.max(0, Math.floor(now - shownAt))); bar.style.transform = `scaleX(${Math.min(1, elapsed() / LENGTH)})`; frame = requestAnimationFrame(tick); };
      frame = requestAnimationFrame(tick);
    });
    later(() => {
      if (state !== "shown") return;
      trials.push({ outcome: "miss", wait: Math.round(wait) });
      respond(performance.now(), { words: "Tap when you see the counter" });
    }, MISS);
  }
  root.addEventListener("pointerdown", e => {
    if (!running || !e.isPrimary || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const at = when(e);
    if (state === "wait") {
      if (at - responded < BOUNCE) return;
      trials.push({ outcome: "false_start", wait: Math.round(wait) });
      respond(at, { words: "Too soon" });
      return;
    }
    if (state !== "shown") return;
    const rt = at - shownAt;
    if (!(rt >= TOO_SOON)) {
      trials.push(Number.isNaN(rt) ? { outcome: "false_start", wait: Math.round(wait) } : { outcome: "false_start", wait: Math.round(wait), rt: Math.round(Math.max(0, rt)) });
      respond(at, { words: "Too soon" });
      return;
    }
    trials.push({ outcome: "tap", wait: Math.round(wait), rt: Math.round(rt) });
    respond(at, { time: Math.round(rt) });
  });
  /** The screen's frame interval over about half a second: the median gap between frames. */
  function measure() {
    return new Promise<number>(done => {
      const times: number[] = [];
      const step = (t: number) => {
        times.push(t);
        if (t - times[0] < MEASURE || times.length < 4) { frame = requestAnimationFrame(step); return; }
        const gaps = times.slice(1).map((v, i) => v - times[i]).sort((a, b) => a - b);
        done(gaps[gaps.length >> 1]);
      };
      frame = requestAnimationFrame(step);
    });
  }
  async function begin() {
    actions.replaceChildren(); result.hidden = true; trials = []; counter.textContent = ""; status.textContent = "Getting ready…";
    root.classList.add("running"); bar.style.transform = "scaleX(0)";
    to("measure");
    awake = await keepAwake();
    if (closed) { stop(); return; }
    running = true;
    frameMs = await measure();
    if (!running || closed) return;
    status.textContent = "";
    began = performance.now();
    respond(began, {});
  }
  async function finish() {
    stop(); to("sending"); counter.textContent = ""; stage.classList.remove("frozen"); status.textContent = "Working it out…";
    await send({ kind: "alert", trials, length_ms: Math.round(LENGTH), device: platform(), ...(frameMs === undefined ? {} : { frame_ms: Math.round(frameMs * 10) / 10 }) });
  }
  async function send(input: unknown) {
    actions.replaceChildren();
    try {
      const check = await postCheck<BodyCheck>(input);
      if (closed) return;
      to("done"); status.textContent = "";
      result.hidden = false; result.replaceChildren(el("p", check.words, "check-words"));
      button("Done", close, true); button("Take it again", () => void begin());
    } catch {
      if (closed) return;
      status.textContent = "That could not be sent. Check the connection and try again.";
      button("Send again", () => void send(input), true); button("Cancel", close);
    }
  }
  button("Start", () => void begin(), true);
  return { close };
}
