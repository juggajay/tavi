// The vision test's own full-screen page on the phone: a turning E, one eye at a time, at 40 cm, sized from his bank
// card (once a phone) by the same arithmetic the PC checks against (src/body/sight.ts). Where the face tracker runs,
// it checks the distance from the width of his iris before the letters; otherwise the result says the distance was
// not checked. Then an optional grid check. The answers go to the PC, which scores them in code.
import "./checks.css";
import "./eyes.css";
import { CAMERA_STEPS, CARD_STEPS, GRID_STEPS, SEE_SOMEONE, SIGHT_ANSWER, SIGHT_COVER, SIGHT_LIMITS, SIGHT_STEPS } from "../../../../src/body/words";
import { CARD_MM, IRIS_MM, SIGHT, drawableLines, letterEdges, type LetterLine } from "../../../../src/body/sight";
import type { BodyCheck } from "../../../../src/body/shape";
import { el, faceTracker, keepAwake, platform, postCheck } from "./common";
import type { FaceTracker } from "./face";
import { LEFT_EYE, RIGHT_EYE, irisWidth } from "./eye-frame";

type Way = "up" | "right" | "down" | "left";
type Side = "right" | "left";
type Line = { logmar: number; shown: Way[]; answered: Way[] };
type Setup = { px_per_mm?: number; focal?: number };
const WAYS: Way[] = ["up", "right", "down", "left"];
const ARROWS: Record<Way, string> = { up: "↑", right: "→", down: "↓", left: "←" };
/** The distance he is nudged into: 40 cm, give or take 4. */
const NEAR = 360, FAR = 440, HOLD_MS = 1000, MEASURE_FRAMES = 15;
/** An Amsler square is 5 mm. */
const SQUARE_MM = 5;
type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number) => void) => number };

/** A uniformly random direction from the phone's own random source. */
function anyWay(): Way { const u = new Uint32Array(1); crypto.getRandomValues(u); return WAYS[u[0] % 4]; }
async function api<T>(tail: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/hq/body/${tail}`, { method: body === undefined ? "GET" : "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? "That could not be sent.");
  return value as T;
}
/** Draws the E with its arms pointing `way`, every bar's edge on a whole device pixel. */
export function drawLetter(canvas: HTMLCanvasElement, line: LetterLine, way: Way, dpr: number) {
  const e = letterEdges(line.stroke_device), size = e[5];
  canvas.width = canvas.height = size;
  canvas.style.width = canvas.style.height = `${size / dpr}px`;
  // Arms pointing right: the upright on the left, three arms across.
  let rects: [number, number, number, number][] = [[0, 0, e[1], size], [0, e[0], size, e[1] - e[0]], [0, e[2], size, e[3] - e[2]], [0, e[4], size, e[5] - e[4]]];
  // Each quarter turn clockwise: right, down, left, up.
  for (let k = 0; k < { right: 0, down: 1, left: 2, up: 3 }[way]; k++) rects = rects.map(([x, y, w, h]) => [size - y - h, x, h, w]);
  const pen = canvas.getContext("2d")!;
  pen.clearRect(0, 0, size, size); pen.fillStyle = "#000";
  for (const [x, y, w, h] of rects) pen.fillRect(x, y, w, h);
  canvas.dataset.way = way;
}

export function openVisionTest(onClose: () => void) {
  const dpr = devicePixelRatio || 1;
  const device = `${platform()} ${screen.width}x${screen.height}@${dpr}`.slice(0, 200);
  const root = el("div", "", "check-screen check-sight");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Vision test");
  root.innerHTML = `<header class="check-top"><h2>Vision test</h2><button type="button" class="check-cancel">Cancel</button></header>
    <p class="check-limits"></p>
    <div class="sight-stage"></div>
    <p class="check-status" role="status" aria-live="polite"></p>
    <p class="check-hint" aria-live="polite"></p>
    <div class="check-result" hidden></div>
    <div class="check-actions"></div>
    <details class="check-fold"><summary>When to see someone</summary><p></p></details>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  $(".check-limits").textContent = SIGHT_LIMITS; $(".check-fold p").textContent = SEE_SOMEONE;
  const stage = $<HTMLElement>(".sight-stage"), status = $<HTMLElement>(".check-status"), hint = $<HTMLElement>(".check-hint");
  const actions = $<HTMLElement>(".check-actions"), result = $<HTMLElement>(".check-result");

  let phase = "setup", closed = false, setup: Setup = {}, lines: LetterLine[] = [];
  let distance: { checked: boolean; mm?: number } = { checked: false };
  const answers: Record<Side, Line[]> = { right: [], left: [] };
  let grid: { right?: "yes" | "no"; left?: "yes" | "no" } = {};
  let tracker: FaceTracker | null = null, stream: MediaStream | null = null, live = false, awake: (() => void) | null = null;
  let onKey: ((e: KeyboardEvent) => void) | null = null;
  /** The step is on the screen's own element too, for its look and the browser tests. */
  const go = (next: string) => { phase = next; root.dataset.phase = next; };
  const say = (words: string) => { status.textContent = words; };
  const button = (label: string, fn: () => void, main = false, where = actions) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; where.append(b); return b; };
  const clear = () => { stage.replaceChildren(); actions.replaceChildren(); hint.textContent = ""; say(""); if (onKey) removeEventListener("keydown", onKey); onKey = null; };

  function stopCamera() {
    live = false;
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    awake?.(); awake = null;
  }
  function close() {
    if (closed) return; closed = true; stopCamera(); tracker?.close(); tracker = null; clear();
    removeEventListener("visibilitychange", hidden); root.remove(); onClose();
  }
  function hidden() { if (live && document.visibilityState === "hidden") { stopCamera(); distanceStep("The camera stopped when the app was put away."); } }
  addEventListener("visibilitychange", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;

  go("setup"); say("Getting ready…");
  api<{ setup: Setup | null }>(`screen?device=${encodeURIComponent(device)}`).then(answer => {
    if (closed) return;
    setup = answer.setup ?? {};
    if (setup.px_per_mm) distanceStep(); else cardStep();
  }, () => { if (!closed) { say("Your PC couldn't be reached. Connect and try again."); button("Close", close, true); } });

  /* ---------- the screen's size, from a bank card ---------- */
  function cardStep() {
    clear(); go("card");
    stage.append(el("p", CARD_STEPS, "check-steps"));
    const card = el("div", "", "sight-card"), edge = el("button", "", "sight-card-edge");
    edge.type = "button"; edge.setAttribute("aria-label", "The box's lower edge: drag it, or use the arrow keys");
    card.append(edge);
    let tall = Math.round((setup.px_per_mm ?? 6) * CARD_MM);
    const room = () => Math.max(200, innerHeight - 260);
    const size = () => { tall = Math.max(120, Math.min(room(), tall)); card.style.height = `${tall}px`; card.style.width = `${tall * 53.98 / CARD_MM}px`; card.dataset.tall = String(tall); };
    size(); stage.append(card);
    let from: { y: number; tall: number } | null = null;
    edge.addEventListener("pointerdown", e => { from = { y: e.clientY, tall }; edge.setPointerCapture(e.pointerId); e.preventDefault(); });
    edge.addEventListener("pointermove", e => { if (from) { tall = from.tall + (e.clientY - from.y); size(); } });
    edge.addEventListener("pointerup", () => { from = null; });
    edge.addEventListener("keydown", e => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { tall += (e.key === "ArrowDown" ? 1 : -1) * (e.shiftKey ? 10 : 1); size(); e.preventDefault(); } });
    const fine = el("div", "", "sight-adjust");
    button("Shorter", () => { tall -= 0.5; size(); }, false, fine); button("Longer", () => { tall += 0.5; size(); }, false, fine);
    stage.append(fine);
    button("It matches", () => {
      const pxPerMm = Math.round(tall / CARD_MM * 1000) / 1000;
      actions.replaceChildren(); say("Keeping it for this phone…");
      api<Setup>("screen", { device, px_per_mm: pxPerMm }).then(saved => { if (!closed) { setup = { ...setup, ...saved }; distanceStep(); } },
        () => { if (!closed) { say("That couldn't be kept. Connect and try again."); button("Try again", cardStep, true); } });
    }, true);
  }

  /* ---------- the distance ---------- */
  function distanceStep(words = "") {
    clear(); go("distance");
    lines = drawableLines(setup.px_per_mm!, dpr);
    if (!lines.length) { say("This screen can't draw the letters truly. Try another phone."); button("Close", close, true); return; }
    stage.append(el("p", SIGHT_STEPS, "check-steps"), el("p", "Where the face tracker runs, the front camera checks the distance from the width of your iris. No picture is kept.", "check-small"));
    if (words) say(words);
    button("Check the distance", () => void camera(), true);
    button("Go without", () => { distance = { checked: false }; coverStep("right"); });
    const again = el("button", "Measure the screen again", "check-second"); again.type = "button"; again.onclick = cardStep; actions.append(again);
  }
  async function camera() {
    clear(); go("camera"); say("Getting the face tracker ready…");
    try {
      tracker ??= await faceTracker();
      if (closed) return;
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, frameRate: { ideal: 30 } }, audio: false });
      const video = el("video", "", "eye-preview sight-preview") as VideoWithFrames;
      video.muted = true; video.playsInline = true; video.setAttribute("aria-label", "Your face, for the distance. Nothing is kept.");
      const ring = el("div", "", "check-ring eye-ring"); ring.append(video); stage.append(ring);
      video.srcObject = stream; await video.play();
      awake = await keepAwake();
      if (closed) { stopCamera(); return; }
      live = true;
      button("Go without", () => { stopCamera(); distance = { checked: false }; coverStep("right"); });
      measure(video);
    } catch {
      stopCamera();
      if (!closed) distanceStep("The distance couldn't be checked on this phone. Go without, at about 40 cm.");
    }
  }
  /** The iris's width each frame; with the camera's focal length known, the distance, and a nudge into 40 cm. */
  function measure(video: VideoWithFrames) {
    const widths: number[] = [], seen: number[] = [];
    let inRange = 0, measuring = false;
    const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s[s.length >> 1]; };
    if (!setup.focal) {
      stage.prepend(el("p", CAMERA_STEPS, "check-steps"));
      const measured = button("Measured", () => { measuring = true; widths.length = 0; say("Hold still…"); }, true);
      measured.classList.add("sight-measured"); actions.prepend(measured);
    } else say("Hold the phone where you'll read it.");
    const next = () => { if (!live) return; if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame); else requestAnimationFrame(frame); };
    const frame = (now: number) => {
      if (!live || !tracker) return;
      next();
      if (video.readyState < 2 || !video.videoWidth) return;
      const look = tracker.look(video, now);
      if (!look) { hint.textContent = "Bring your face into the picture"; inRange = 0; return; }
      const w = video.videoWidth, h = video.videoHeight;
      const iris = (irisWidth(look.points, RIGHT_EYE, w, h) + irisWidth(look.points, LEFT_EYE, w, h)) / 2;
      if (!setup.focal) {
        hint.textContent = "";
        if (!measuring) return;
        widths.push(iris);
        if (widths.length < MEASURE_FRAMES) return;
        // At 400 mm an iris of 11.7 mm is this many pixels: the camera's focal length, as a share of the picture's width.
        const focal = Math.round(median(widths) * SIGHT.distanceMm / (IRIS_MM * w) * 10000) / 10000;
        measuring = false; live = false;
        api<Setup>("screen", { device, focal }).then(saved => {
          if (closed) return;
          setup = { ...setup, ...saved };
          stage.querySelector(".check-steps")?.remove(); actions.querySelector(".sight-measured")?.remove();
          live = true; say("Hold the phone where you'll read it."); next();
        }, () => { stopCamera(); if (!closed) distanceStep("That couldn't be kept. Go without, at about 40 cm."); });
        return;
      }
      const mm = setup.focal * w * IRIS_MM / iris;
      seen.push(mm); if (seen.length > 30) seen.shift();
      root.dataset.distance = String(Math.round(mm));
      if (mm < NEAR) { hint.textContent = "A little further away"; inRange = 0; return; }
      if (mm > FAR) { hint.textContent = "A little closer"; inRange = 0; return; }
      hint.textContent = "Good. Hold it there.";
      inRange ||= now;
      if (now - inRange >= HOLD_MS) { distance = { checked: true, mm: Math.round(median(seen)) }; stopCamera(); coverStep("right"); }
    };
    next();
  }

  /* ---------- the letters ---------- */
  function coverStep(side: Side) {
    clear(); go("cover");
    stage.append(el("p", SIGHT_COVER[side], "check-steps"), el("p", SIGHT_ANSWER, "check-small"));
    if (distance.checked) stage.append(el("p", "Keep the phone where it is.", "check-small"));
    button("Ready", () => letters(side), true);
  }
  function letters(side: Side) {
    clear(); go("letters"); root.dataset.eye = side;
    answers[side] = [];
    // Its own pad, so a swipe listener goes when the pad does.
    const pad = el("div", "", "sight-stage sight-pad"), where = el("p", "", "sight-where"), canvas = el("canvas", "", "sight-letter"), ways = el("div", "", "sight-ways");
    canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "A letter E");
    pad.append(where, canvas, ways); stage.append(pad);
    let index = 0, current: Line = { logmar: lines[0].logmar, shown: [], answered: [] }, way = anyWay(), waiting = false;
    const show = () => {
      where.textContent = `Line ${index + 1} of ${lines.length} · letter ${current.shown.length + 1} of ${SIGHT.letters}`;
      way = anyWay(); drawLetter(canvas, lines[index], way, dpr); canvas.style.visibility = "visible"; waiting = false;
    };
    const answer = (picked: Way) => {
      if (waiting || phase !== "letters") return;
      waiting = true;
      current.shown.push(way); current.answered.push(picked);
      canvas.style.visibility = "hidden";
      if (current.shown.length < SIGHT.letters) { setTimeout(show, 150); return; }
      answers[side].push(current);
      const right = current.shown.filter((d, i) => d === current.answered[i]).length;
      if (right >= SIGHT.pass && index + 1 < lines.length) {
        index++; current = { logmar: lines[index].logmar, shown: [], answered: [] }; setTimeout(show, 250); return;
      }
      // The first line not passed, or the smallest this screen draws truly: this eye is done.
      if (side === "right") coverStep("left"); else gridAsk();
    };
    for (const w of WAYS) { const b = el("button", ARROWS[w]); b.type = "button"; b.dataset.way = w; b.setAttribute("aria-label", `Arms point ${w}`); b.onclick = () => answer(w); ways.append(b); }
    let from: { x: number; y: number } | null = null;
    pad.addEventListener("pointerdown", e => { if (!(e.target as Element).closest("button")) from = { x: e.clientX, y: e.clientY }; });
    pad.addEventListener("pointerup", e => {
      if (!from) return;
      const dx = e.clientX - from.x, dy = e.clientY - from.y; from = null;
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 30) return;
      answer(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up"));
    });
    onKey = e => { const w = ({ ArrowUp: "up", ArrowRight: "right", ArrowDown: "down", ArrowLeft: "left" } as Record<string, Way>)[e.key]; if (w) { e.preventDefault(); answer(w); } };
    addEventListener("keydown", onKey);
    show();
  }

  /* ---------- the grid, optional ---------- */
  function gridAsk() {
    clear(); go("grid-ask");
    stage.append(el("p", "One more, if you like: the grid check. A minute, one eye at a time.", "check-steps"));
    button("Do the grid check", () => gridStep("right"), true);
    button("Skip", () => void send());
  }
  function gridStep(side: Side) {
    clear(); go("grid"); root.dataset.eye = side;
    const square = SQUARE_MM * setup.px_per_mm!;
    // As much of the 10 cm grid as fits the screen, in whole 5 mm squares, an even number each way, centred on the dot.
    const fit = (room: number) => Math.max(2, Math.min(20, 2 * Math.floor(room / square / 2)));
    const across = fit(Math.min(innerWidth - 32, 100 * setup.px_per_mm!)), down = fit(Math.min(innerHeight * 0.5, 100 * setup.px_per_mm!));
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const w = across * square, h = down * square;
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("width", String(w)); svg.setAttribute("height", String(h)); svg.setAttribute("class", "sight-grid");
    svg.setAttribute("role", "img"); svg.setAttribute("aria-label", `A grid of ${across} by ${down} squares, 5 mm each, with a dot in the middle`);
    const line = (x1: number, y1: number, x2: number, y2: number) => { const l = document.createElementNS("http://www.w3.org/2000/svg", "line"); l.setAttribute("x1", String(x1)); l.setAttribute("y1", String(y1)); l.setAttribute("x2", String(x2)); l.setAttribute("y2", String(y2)); svg.append(l); };
    for (let i = 0; i <= across; i++) line(i * square, 0, i * square, h);
    for (let j = 0; j <= down; j++) line(0, j * square, w, j * square);
    const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle"); dot.setAttribute("cx", String(w / 2)); dot.setAttribute("cy", String(h / 2)); dot.setAttribute("r", String(Math.max(3, square / 4))); svg.append(dot);
    stage.append(el("p", side === "right" ? "Right eye: cover your left eye." : "Left eye: cover your right eye.", "check-small"), el("p", GRID_STEPS, "check-steps"), svg);
    const pick = (said: "yes" | "no") => { grid = { ...grid, [side]: said }; if (side === "right") gridStep("left"); else void send(); };
    button("Yes", () => pick("yes")); button("No", () => pick("no"), true);
  }

  /* ---------- the result ---------- */
  async function send() {
    clear(); go("sending"); say("Working it out…");
    const input = {
      kind: "sight" as const, right: { lines: answers.right }, left: { lines: answers.left },
      px_per_mm: setup.px_per_mm!, dpr, distance, ...(grid.right && grid.left ? { grid: { right: grid.right, left: grid.left } } : {}), device,
    };
    try {
      const check = await postCheck<BodyCheck>(input);
      if (closed) return;
      go("done"); say(""); delete root.dataset.eye;
      result.hidden = false; result.replaceChildren(el("p", check.words, "check-words"));
      button("Done", close, true);
    } catch {
      if (closed) return;
      say("That could not be sent. Check the connection and try again.");
      button("Send again", () => void send(), true); button("Cancel", close);
    }
  }
  return { close };
}
