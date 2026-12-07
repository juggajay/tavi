// The eye check's own full-screen page on the phone: 25 seconds looking at a dot by the front camera. The face tracker
// (face.ts) is fetched from the app's own files when this page opens, so the phone app's first load does not carry it.
// Each frame it reads the face's points (eye-frame.ts) into numbers: each eye's opening ratio and blink score, the
// face's size, its turn and tilt, and its brightness. A few open-eye frames also give the median colour of the whites
// and of a skin patch, worked out here from the frame's pixels, which are then dropped. Only numbers go to the PC,
// which works out the blinks and the whites' indexes in code (src/body/eyes.ts). No picture is kept or sent.
import "./checks.css";
import "./eyes.css";
import { EYES_NOTHING_KEPT, EYES_STEPS, SEE_SOMEONE } from "../../../../src/body/words";
import type { BodyCheck, EyesInput } from "../../../../src/body/shape";
import { el, faceTracker, keepAwake, megabytes, notFetched, platform, postCheck } from "./common";
const GETTING_READY = "Getting the eye check ready (one time)…";
const NOT_READY = "The eye check couldn't finish getting ready: the connection dropped. Try again when you have a signal.";
import type { FaceLook, FaceTracker } from "./face";
import { LEFT_EYE, RIGHT_EYE, allPixels, brightness, eyeArea, faceBox, faceSize, headTurn, lab, medianLab, openingRatio, skinAreas, whitePixels, type Pixels } from "./eye-frame";

const RING = 2 * Math.PI * 88;
const RECORD = 25_000;
/** Guidance before recording: the face's width as a share of the picture's, degrees of turn, brightness, evenness. */
const GUIDE = { small: 0.2, big: 0.65, turn: 15, dark: 70, uneven: 0.35, moved: 0.03, steady: 1000 };
/** While recording: turned further than this is looking away (as the PC counts it). */
const AWAY_DEG = 20;
const LOST_MS = 3000, PAUSES = 3, RESUME_MS = 500;
/** When in the recording the whites are read: about five open-eye frames spread through it. */
const WHITES_AT = [0.1, 0.3, 0.5, 0.7, 0.9];
/** The small picture the face's brightness is read from each frame. */
const SMALL = 64;

type Reading = { found: false } | { found: true; ear_r: number; ear_l: number; blink_r: number; blink_l: number; size: number; yaw: number; pitch: number; light: number; uneven: number; cx: number; cy: number };
type Columns = { t: number[]; face: (0 | 1)[]; ear_r: number[]; ear_l: number[]; blink_r: number[]; blink_l: number[]; size: number[]; yaw: number[]; pitch: number[]; light: number[] };
type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number) => void) => number };
const r = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
/** A box of a canvas's pixels, with where it sits. (An ImageData's fields are getters, so they are copied by name.) */
function pixels(pen: CanvasRenderingContext2D, a: { left: number; top: number; width: number; height: number }): Pixels {
  if (!(a.width > 0 && a.height > 0)) return { data: [], width: 0, height: 0, left: a.left, top: a.top };
  const image = pen.getImageData(a.left, a.top, a.width, a.height);
  return { data: image.data, width: image.width, height: image.height, left: a.left, top: a.top };
}

export function openEyeCheck(onClose: () => void) {
  const root = el("div", "", "check-screen check-eyes");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Eye check");
  root.innerHTML = `<span class="eye-dot" aria-hidden="true"></span>
    <header class="check-top"><h2>Eye check</h2><button type="button" class="check-cancel">Cancel</button></header>
    <p class="check-steps"></p>
    <div class="check-ring eye-ring"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="check-ring-back" cx="100" cy="100" r="88"/><circle class="check-ring-done" cx="100" cy="100" r="88" stroke-dasharray="${RING.toFixed(1)}" stroke-dashoffset="${RING.toFixed(1)}"/></svg><video class="eye-preview" playsinline muted autoplay aria-label="Your face, for centring it. Nothing is kept."></video></div>
    <p class="eye-count" aria-hidden="true"></p>
    <p class="check-status" role="status" aria-live="polite"></p>
    <p class="check-hint" aria-live="polite"></p>
    <div class="check-result" hidden></div>
    <div class="check-actions"></div>
    <p class="check-small"></p>
    <details class="check-fold"><summary>When to see someone</summary><p></p></details>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  $("p.check-steps").textContent = EYES_STEPS; $("p.check-small").textContent = EYES_NOTHING_KEPT; $(".check-fold p").textContent = SEE_SOMEONE;
  const video = $<VideoWithFrames>("video"), status = $<HTMLElement>(".check-status"), hint = $<HTMLElement>(".check-hint");
  const ring = $<SVGCircleElement>(".check-ring-done"), count = $<HTMLElement>(".eye-count"), actions = $<HTMLElement>(".check-actions"), result = $<HTMLElement>(".check-result");
  const small = document.createElement("canvas"), smallPen = small.getContext("2d", { willReadFrequently: true })!;
  const full = document.createElement("canvas"), fullPen = full.getContext("2d", { willReadFrequently: true })!;

  let tracker: FaceTracker | null = null, stream: MediaStream | null = null, awake: (() => void) | null = null;
  let phase: "loading" | "idle" | "guide" | "record" | "paused" | "sending" | "done" | "stopped" | "failed" = "loading";
  let live = false, closed = false, t0 = 0, lastT = -Infinity, prevT = 0, recorded = 0, goodSince = 0, lostSince = 0, pauses = 0, shapes = true;
  let cols: Columns = blank(), last: { cx: number; cy: number } | null = null, recent: number[] = [];
  let whites = { right: [] as [number, number, number][], left: [] as [number, number, number][], skin: [] as [number, number, number][], grey: [0, 0, 0], frames: 0 };
  /** The step is on the screen's own element too, for its look and the browser tests. */
  const go = (next: typeof phase) => { phase = next; root.dataset.phase = next; };
  const say = (words: string) => { status.textContent = words; };
  const button = (label: string, fn: () => void, main = false) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; actions.append(b); return b; };
  const progress = (part: number) => {
    ring.style.strokeDashoffset = String(RING * (1 - Math.max(0, Math.min(1, part))));
    count.textContent = phase === "record" || phase === "paused" ? String(Math.max(0, Math.ceil((RECORD - recorded) / 1000))) : "";
  };
  function blank(): Columns { return { t: [], face: [], ear_r: [], ear_l: [], blink_r: [], blink_l: [], size: [], yaw: [], pitch: [], light: [] }; }

  /** Camera and wake lock off, at once: at the end, on Cancel, when the app is put away and on any error. */
  function stopCamera() {
    live = false;
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    video.srcObject = null;
    awake?.(); awake = null;
  }
  function close() {
    if (closed) return; closed = true; stopCamera(); tracker?.close(); tracker = null;
    removeEventListener("visibilitychange", hidden); removeEventListener("pagehide", hidden); root.remove(); onClose();
  }
  function stopped(words: string) {
    stopCamera(); go("stopped"); hint.textContent = ""; progress(0); say(words);
    actions.replaceChildren(); button("Start again", () => void begin(), true);
  }
  function hidden(e: Event) { if (live && (e.type === "pagehide" || document.visibilityState === "hidden")) stopped("The check stopped when the app was put away. Start again when you're ready."); }
  addEventListener("visibilitychange", hidden); addEventListener("pagehide", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;

  // The tracker starts loading as the page opens, so it is ready by the time he presses Start. The first time it is about
  // 19 MB, so the page says how far along it is; a dropped connection gets a polite line and Try again.
  const load = () => {
    actions.replaceChildren();
    root.dataset.tracker = "loading"; go("loading"); say(GETTING_READY);
    faceTracker((done, total) => { if (!closed && phase === "loading") { say(`${GETTING_READY} ${megabytes(done, total)}`); if (total) progress(done / total); } }).then(t => {
      if (closed) { t.close(); return; }
      tracker = t; root.dataset.tracker = "ready"; root.dataset.delegate = t.delegate;
      progress(0); go("idle"); say(""); button("Start", () => void begin(), true);
    }, e => {
      if (closed) return;
      root.dataset.tracker = "failed"; go("failed"); progress(0);
      if (notFetched(e)) { say(NOT_READY); button("Try again", load, true); button("Close", close); return; }
      say("The face tracker could not start on this phone. Close other apps and try again later.");
      button("Close", close, true);
    });
  };
  load();

  async function begin() {
    if (!tracker) return;
    actions.replaceChildren(); result.hidden = true; hint.textContent = "";
    cols = blank(); recorded = 0; pauses = 0; goodSince = 0; lostSince = 0; prevT = 0; lastT = -Infinity; last = null; recent = []; shapes = true;
    whites = { right: [], left: [], skin: [], grey: [0, 0, 0], frames: 0 };
    say("Starting the camera…"); progress(0);
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 640 }, frameRate: { ideal: 30 } }, audio: false });
      video.srcObject = stream; await video.play();
      if (closed) { stopCamera(); return; }
      awake = await keepAwake();
      if (closed || !stream) { stopCamera(); return; }
      live = true; t0 = performance.now(); go("guide"); say("Look at the dot.");
      next();
    } catch (error) {
      stopped((error as Error).name === "NotAllowedError" ? "The camera wasn't allowed. Allow the camera for this app, then start again." : "The camera could not start. Close other apps using it and start again.");
    }
  }
  function next() {
    if (!live) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
    else requestAnimationFrame(frame);
  }
  function frame(now: number) {
    if (!live || !tracker) return;
    next();
    if (video.readyState < 2 || !video.videoWidth || !(now > lastT)) return;
    lastT = now;
    try {
      const w = video.videoWidth, h = video.videoHeight;
      const look = tracker.look(video, now);
      small.width = SMALL; small.height = Math.max(1, Math.round(SMALL * h / w));
      smallPen.drawImage(video, 0, 0, small.width, small.height);
      const picture = pixels(smallPen, { left: 0, top: 0, width: small.width, height: small.height });
      const reading = read(look, w, h, picture);
      if (phase === "guide") guide(now, reading);
      else if (phase === "record") record(now, reading, look, w, h, picture);
      else if (phase === "paused") paused(now, reading);
    } catch { stopped("The check stopped: the camera picture couldn't be read. Start again."); }
  }
  function read(look: FaceLook, w: number, h: number, picture: Pixels): Reading {
    if (!look) return { found: false };
    const p = look.points, box = faceBox(p, w, h), turn = headTurn(p, w, h), k = picture.width / w;
    const light = brightness(picture, { x0: box.x0 * k, x1: box.x1 * k, y0: box.y0 * k, y1: box.y1 * k });
    if (!Number.isFinite(look.blink[0]) || !Number.isFinite(look.blink[1])) shapes = false;
    return {
      found: true, ear_r: openingRatio(p, RIGHT_EYE, w, h), ear_l: openingRatio(p, LEFT_EYE, w, h), blink_r: look.blink[0], blink_l: look.blink[1],
      size: faceSize(p, w, h), yaw: turn.yaw, pitch: turn.pitch, light: light.mean,
      uneven: Math.max(light.left, light.right) ? Math.abs(light.left - light.right) / Math.max(light.left, light.right) : 0,
      cx: (box.x0 + box.x1) / 2 / w, cy: (box.y0 + box.y1) / 2 / h,
    };
  }
  /** What is wrong before recording, in a short line; empty when all is well. */
  function wrong(x: Reading) {
    if (!x.found) return "Bring your face into the picture";
    if (x.size < GUIDE.small) return "Come closer";
    if (x.size > GUIDE.big) return "Move back a little";
    if (Math.abs(x.yaw) > GUIDE.turn || Math.abs(x.pitch) > GUIDE.turn) return "Look straight at the dot";
    if (x.light < GUIDE.dark || x.uneven > GUIDE.uneven) return "Face the light";
    if (last && Math.hypot(x.cx - last.cx, x.cy - last.cy) > GUIDE.moved) return "Hold still";
    return "";
  }
  function guide(now: number, x: Reading) {
    const problem = wrong(x);
    last = x.found ? { cx: x.cx, cy: x.cy } : null;
    hint.textContent = problem;
    if (problem) { goodSince = 0; return; }
    goodSince ||= now;
    if (now - goodSince >= GUIDE.steady) { go("record"); hint.textContent = ""; prevT = 0; lostSince = 0; say("Keep looking at the dot."); progress(0); }
  }
  function push(now: number, x: Reading) {
    cols.t.push(r(now - t0, 1));
    if (!x.found) { cols.face.push(0); for (const k of ["ear_r", "ear_l", "blink_r", "blink_l", "size", "yaw", "pitch", "light"] as const) cols[k].push(0); return; }
    cols.face.push(1); cols.ear_r.push(r(x.ear_r, 4)); cols.ear_l.push(r(x.ear_l, 4));
    cols.blink_r.push(Number.isFinite(x.blink_r) ? r(Math.min(1, Math.max(0, x.blink_r)), 3) : 0); cols.blink_l.push(Number.isFinite(x.blink_l) ? r(Math.min(1, Math.max(0, x.blink_l)), 3) : 0);
    cols.size.push(r(Math.min(2, x.size), 3)); cols.yaw.push(r(Math.max(-180, Math.min(180, x.yaw)), 1)); cols.pitch.push(r(Math.max(-180, Math.min(180, x.pitch)), 1)); cols.light.push(Math.round(x.light));
  }
  function record(now: number, x: Reading, look: FaceLook, w: number, h: number, picture: Pixels) {
    const away = !x.found || Math.abs(x.yaw) > AWAY_DEG || Math.abs(x.pitch) > AWAY_DEG;
    if (away) {
      lostSince ||= now;
      if (now - lostSince > LOST_MS) {
        pauses++;
        if (pauses >= PAUSES) { stopped("The check stopped: your face was out of view three times. Start again when you're ready."); return; }
        go("paused"); goodSince = 0; say("Paused. Look back at the dot."); progress(recorded / RECORD); return;
      }
    } else lostSince = 0;
    push(now, x);
    if (prevT) recorded += Math.min(now - prevT, 250);
    prevT = now;
    if (x.found && !away) whitesFrom(x, look!, w, h, picture);
    progress(recorded / RECORD);
    hint.textContent = away ? "Look back at the dot" : "";
    if (recorded >= RECORD) void finish();
  }
  function paused(now: number, x: Reading) {
    const good = x.found && Math.abs(x.yaw) <= GUIDE.turn && Math.abs(x.pitch) <= GUIDE.turn;
    if (!good) { goodSince = 0; return; }
    goodSince ||= now;
    if (now - goodSince >= RESUME_MS) { go("record"); prevT = 0; lostSince = 0; say("Keep looking at the dot."); }
  }
  /** The whites, a few times through the recording, from a frame with both eyes well open and no blink. */
  function whitesFrom(x: Extract<Reading, { found: true }>, look: NonNullable<FaceLook>, w: number, h: number, picture: Pixels) {
    const mean = (x.ear_r + x.ear_l) / 2;
    recent.push(mean); if (recent.length > 30) recent.shift();
    if (whites.frames >= WHITES_AT.length || recorded < WHITES_AT[whites.frames] * RECORD || recent.length < 10) return;
    const usual = [...recent].sort((a, b) => a - b)[recent.length >> 1];
    if (mean < 0.85 * usual || (shapes && Math.max(x.blink_r, x.blink_l) > 0.3)) return;
    full.width = w; full.height = h;
    fullPen.drawImage(video, 0, 0, w, h);
    const grab = (a: { left: number; top: number; width: number; height: number }) => pixels(fullPen, a);
    whites.right.push(...whitePixels(grab(eyeArea(look.points, RIGHT_EYE, w, h)), look.points, RIGHT_EYE, w, h));
    whites.left.push(...whitePixels(grab(eyeArea(look.points, LEFT_EYE, w, h)), look.points, LEFT_EYE, w, h));
    for (const area of skinAreas(look.points, w, h)) whites.skin.push(...allPixels(grab(area)));
    // The whole picture's mean colour (grey-world), from the small picture.
    let sr = 0, sg = 0, sb = 0;
    for (let k = 0; k < picture.data.length; k += 4) { sr += picture.data[k]; sg += picture.data[k + 1]; sb += picture.data[k + 2]; }
    const n = picture.data.length / 4;
    whites.grey = whites.grey.map((v, i) => v + [sr, sg, sb][i] / n);
    whites.frames++;
  }
  async function finish() {
    if (phase !== "record") return;
    stopCamera(); go("sending"); hint.textContent = ""; count.textContent = "";
    const frames: EyesInput["frames"] = shapes ? cols : (({ blink_r: _r, blink_l: _l, ...rest }) => rest)(cols);
    const grey = whites.frames ? lab(...(whites.grey.map(v => v / whites.frames) as [number, number, number])) : null;
    const input = {
      kind: "eyes" as const, frames, pauses, device: platform(),
      ...(grey ? { whites: { right: medianLab(whites.right), left: medianLab(whites.left), skin: medianLab(whites.skin), grey: { L: r(grey[0], 2), a: r(grey[1], 2), b: r(grey[2], 2) }, frames: whites.frames } } : {}),
    };
    // The pixels read for the whites go no further than this page.
    whites = { right: [], left: [], skin: [], grey: [0, 0, 0], frames: 0 };
    await send(input);
  }
  async function send(input: unknown) {
    say("Working it out…"); progress(1); actions.replaceChildren();
    try {
      const check = await postCheck<BodyCheck>(input);
      if (closed) return;
      go("done"); say(""); progress(0);
      result.hidden = false; result.replaceChildren(el("p", check.words, "check-words"));
      button("Done", close, true); button("Take it again", () => void begin());
    } catch {
      if (closed) return;
      say("That could not be sent. Check the connection and try again.");
      button("Send again", () => void send(input), true); button("Cancel", close);
    }
  }
  return { close };
}
