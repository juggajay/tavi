// The face check's own full-screen page on the phone: 30 seconds of a still, relaxed face to the front camera, the same
// way each time. The face tracker (face.ts) is fetched from the app's own files when this page opens, so the phone
// app's first load does not carry it. Before recording, the face must sit in the outline, level and looking at the
// lens, and the light is checked (too dim or a bright light behind him holds the start until fixed; one side in shadow
// or coloured light is said plainly, then it goes ahead without reading colour). Each frame becomes numbers
// (face-frame.ts): the head's pose, a few distances in the face's own frame, a few of the tracker's expression scores
// and the skin patches' mean colour. Once, part way through, one frame is turned and scaled onto the diary template and
// sent as a JPEG for his face diary on the PC; the frames themselves are dropped as they are read. The PC works it all
// out in code (src/body/face.ts), saves it, then has Claude look at the photo when he has said OK to that (asked once,
// on Start, while the setting is "ask"); the page waits for that reading and shows it first, the measured part smaller
// below. When Claude can't be reached, the check is saved and "Look at it now" asks again.
import "./checks.css";
import "./face.css";
import { COLOUR_SKIPPED, FACE_GUIDE, FACE_LIGHT_WORDS, FACE_SECONDS, FACE_STEPS, FACE_STILL, faceKept, faceLimits } from "../../../../src/body/face-words";
import { LOOK_CHANGE, LOOK_NO, LOOK_NOW, LOOK_ON_CHECKS, LOOK_QUESTION, LOOK_SETTINGS, LOOK_YES, LOOKING, splitLead, type LookSetting } from "../../../../src/body/face-look-words";
import type { BodyCheck } from "../../../../src/body/shape";
import type { FaceInput, FaceValues } from "../../../../src/body/face-shape";
import { el, faceTracker, keepAwake, megabytes, notFetched, platform, testSettings } from "./common";
import type { FaceLook, FaceTracker } from "./face";
import { faceBox, lab, medianLab, type Pixels } from "./eye-frame";
import { around, boxPixels, facePatches, faceReading, lightProblem, lightReading, luma, meanColour, stillMatrix, type FaceReading } from "./face-frame";

const GETTING_READY = "Getting the face check ready (one time)…";
const NOT_READY = "The face check couldn't finish getting ready: the connection dropped. Try again when you have a signal.";
/** Guidance: the eye distance as a share of the picture's width, degrees, movement between frames (picture widths), the
 * mouth's jaw-open span over the last half second, a smile, and how long all must hold before recording. */
const GUIDE = { far: 0.085, near: 0.27, turn: 10, roll: 8, moved: 0.02, talk: 0.12, smile: 0.35, steady: 1000, advise: 5000 };
/** While recording: turned further than this is looking away (as the PC counts a used frame). */
const AWAY_DEG = 15;
const LOST_MS = 3000, PAUSES = 3, RESUME_MS = 500;
/** When the skin patches' colour is read: about five frames spread through the recording. */
const COLOUR_AT = [0.1, 0.3, 0.5, 0.7, 0.9];
/** The diary photo is taken from the first still, level frame after this share of the recording. */
const STILL_AT = 0.4;
const SMALL = 64;
const SCORES = {
  brow_down_r: "browDownRight", brow_down_l: "browDownLeft", brow_inner_up: "browInnerUp", brow_outer_up_r: "browOuterUpRight", brow_outer_up_l: "browOuterUpLeft",
  squint_r: "eyeSquintRight", squint_l: "eyeSquintLeft", blink_r: "eyeBlinkRight", blink_l: "eyeBlinkLeft", jaw_open: "jawOpen",
  press_r: "mouthPressRight", press_l: "mouthPressLeft", frown_r: "mouthFrownRight", frown_l: "mouthFrownLeft", smile_r: "mouthSmileRight", smile_l: "mouthSmileLeft",
} as const;
type ScoreKey = keyof typeof SCORES;
const SCORE_KEYS = Object.keys(SCORES) as ScoreKey[];
const FRAME_KEYS = ["face", "size", "x", "y", "yaw", "pitch", "roll", "light", "open_r", "open_l", "brow_r", "brow_l", "mouth_r", "mouth_l", "r", "g", "b"] as const;
type Columns = { t: number[] } & Record<(typeof FRAME_KEYS)[number], number[]>;
type Found = FaceReading & { found: true; scores: Record<ScoreKey, number>; light: ReturnType<typeof lightReading> };
type Reading = { found: false } | Found;
type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number) => void) => number };
type Rgb = [number, number, number];
const r = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Number.isFinite(n) ? n : 0));
function pixels(pen: CanvasRenderingContext2D, a: { left: number; top: number; width: number; height: number }, at = { left: a.left, top: a.top }): Pixels {
  if (!(a.width > 0 && a.height > 0)) return { data: [], width: 0, height: 0, left: at.left, top: at.top };
  const image = pen.getImageData(a.left, a.top, a.width, a.height);
  return { data: image.data, width: image.width, height: image.height, left: at.left, top: at.top };
}
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), h = s.length >> 1; return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : 0; };
const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error("no picture")), "image/jpeg", 0.9));
const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => { const f = new FileReader(); f.onload = () => resolve(String(f.result).split(",")[1] ?? ""); f.onerror = () => reject(f.error); f.readAsDataURL(blob); });

export function openFaceCheck(onClose: () => void) {
  const root = el("div", "", "check-screen check-face");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Face check");
  root.innerHTML = `<header class="check-top"><h2>Face check</h2><button type="button" class="check-cancel">Cancel</button></header>
    <p class="check-steps"></p>
    <div class="face-stage"><video class="face-preview" playsinline muted autoplay aria-label="Your face, for lining it up. One still goes to your face diary on your PC."></video>
      <svg class="face-outline" viewBox="0 0 300 400" aria-hidden="true"><ellipse cx="150" cy="205" rx="80" ry="120"/><line x1="96" y1="190" x2="204" y2="190"/></svg>
      <span class="face-count" aria-hidden="true"></span></div>
    <div class="face-bar" aria-hidden="true"><i></i></div>
    <p class="check-status" role="status" aria-live="polite"></p>
    <p class="check-hint" aria-live="polite"></p>
    <p class="face-light" aria-live="polite"></p>
    <div class="check-result" hidden></div>
    <div class="check-actions"></div>
    <p class="check-small"></p>
    <button type="button" class="face-change" hidden></button>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  // Photo reading: "ask" until he answers the one question (asked on Start), then "on" or "off".
  let setting: LookSetting = "ask";
  const keptLine = $<HTMLElement>("p.check-small"), change = $<HTMLButtonElement>(".face-change");
  change.textContent = LOOK_CHANGE; change.setAttribute("aria-label", "Change whether the photo is sent to Claude");
  const showSetting = () => {
    keptLine.textContent = faceKept(setting); change.hidden = setting === "ask" || phase !== "idle";
    if (phase === "idle" && !asking) say(faceLimits(setting));
  };
  $("p.check-steps").textContent = FACE_STEPS;
  const video = $<VideoWithFrames>("video"), status = $<HTMLElement>(".check-status"), hint = $<HTMLElement>(".check-hint"), light = $<HTMLElement>(".face-light");
  const bar = $<HTMLElement>(".face-bar i"), count = $<HTMLElement>(".face-count"), actions = $<HTMLElement>(".check-actions"), result = $<HTMLElement>(".check-result");
  const small = document.createElement("canvas"), smallPen = small.getContext("2d", { willReadFrequently: true })!;
  const patch = document.createElement("canvas"), patchPen = patch.getContext("2d", { willReadFrequently: true })!;
  const still = document.createElement("canvas"); still.width = FACE_STILL.w; still.height = FACE_STILL.h;
  const stillPen = still.getContext("2d")!;
  const RECORD = testSettings().recordMs ?? FACE_SECONDS * 1000;

  let tracker: FaceTracker | null = null, stream: MediaStream | null = null, awake: (() => void) | null = null;
  let phase: "loading" | "idle" | "guide" | "record" | "paused" | "sending" | "done" | "stopped" | "failed" = "loading", asking = false;
  let live = false, closed = false, t0 = 0, lastT = -Infinity, prevT = 0, recorded = 0, goodSince = 0, adviseSince = 0, lostSince = 0, pauses = 0;
  let cols = blank(), last: { x: number; y: number } | null = null, jaw: { t: number; v: number }[] = [];
  let lights: { luma: number[]; uneven: number[]; backlight: number[]; grey: Rgb; n: number } = { luma: [], uneven: [], backlight: [], grey: [0, 0, 0], n: 0 };
  let colour = { forehead: [] as Rgb[], cheek_r: [] as Rgb[], cheek_l: [] as Rgb[], frames: 0 }, stillTaken = false;
  const go = (next: typeof phase) => { phase = next; root.dataset.phase = next; change.hidden = setting === "ask" || next !== "idle"; };
  /** Changed only when the words change, so a screen reader isn't told the same line every frame. */
  const put = (node: HTMLElement, words: string) => { if (node.textContent !== words) node.textContent = words; };
  const say = (words: string) => put(status, words);
  const button = (label: string, fn: () => void, main = false) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; actions.append(b); return b; };
  const progress = (part: number) => {
    bar.style.transform = `scaleX(${Math.max(0, Math.min(1, part))})`;
    count.textContent = phase === "record" || phase === "paused" ? String(Math.max(0, Math.ceil((RECORD - recorded) / 1000))) : "";
  };
  function blank(): Columns { return Object.fromEntries([["t", []], ...FRAME_KEYS.map(k => [k, []])]) as unknown as Columns; }
  function blankScores() { return Object.fromEntries(SCORE_KEYS.map(k => [k, [] as number[]])) as Record<ScoreKey, number[]>; }
  let scores = blankScores();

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
    stopCamera(); go("stopped"); hint.textContent = ""; light.textContent = ""; progress(0); say(words);
    actions.replaceChildren(); button("Start again", () => void begin(), true);
  }
  function hidden(e: Event) { if (live && (e.type === "pagehide" || document.visibilityState === "hidden")) stopped("The check stopped when the app was put away. Start again when you're ready."); }
  addEventListener("visibilitychange", hidden); addEventListener("pagehide", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;
  showSetting();
  void fetch("/api/hq/body/face/look", { cache: "no-store", redirect: "error" }).then(r => r.ok ? r.json() : null).then((v: { look?: string } | null) => {
    if (!closed && v && (LOOK_SETTINGS as readonly unknown[]).includes(v.look)) { setting = v.look as LookSetting; showSetting(); }
  }).catch(() => undefined);
  /** The one question: send this photo to Claude each time, or keep it on the PC. Saved on the PC; then `then`. */
  function ask(then: () => void) {
    asking = true; actions.replaceChildren(); change.hidden = true; say(LOOK_QUESTION);
    const answer = (look: LookSetting) => async () => {
      actions.querySelectorAll("button").forEach(b => { b.disabled = true; });
      try {
        const response = await fetch("/api/hq/body/face/look", { method: "PUT", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ look }) });
        if (response.ok) setting = look;
      } catch { /* Not saved: this check stays on the PC, and the question comes again next time. */ }
      if (closed) return;
      asking = false; showSetting(); then();
    };
    button(LOOK_YES, answer("on"), true); button(LOOK_NO, answer("off"));
  }
  const idle = () => { actions.replaceChildren(); go("idle"); showSetting(); button("Start", start, true); };
  const start = () => { if (setting === "ask") ask(() => void begin()); else void begin(); };
  change.onclick = () => ask(idle);

  const load = () => {
    actions.replaceChildren();
    root.dataset.tracker = "loading"; go("loading"); say(GETTING_READY);
    faceTracker((done, total) => { if (!closed && phase === "loading") { say(`${GETTING_READY} ${megabytes(done, total)}`); if (total) progress(done / total); } }).then(t => {
      if (closed) { t.close(); return; }
      tracker = t; root.dataset.tracker = "ready"; root.dataset.delegate = t.delegate;
      progress(0); idle();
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
    actions.replaceChildren(); result.hidden = true; hint.textContent = ""; light.textContent = ""; root.dataset.ok = "";
    cols = blank(); scores = blankScores(); recorded = 0; pauses = 0; goodSince = 0; adviseSince = 0; lostSince = 0; prevT = 0; lastT = -Infinity; last = null; jaw = [];
    lights = { luma: [], uneven: [], backlight: [], grey: [0, 0, 0], n: 0 }; colour = { forehead: [], cheek_r: [], cheek_l: [], frames: 0 }; stillTaken = false;
    stillPen.setTransform(1, 0, 0, 1, 0, 0); stillPen.clearRect(0, 0, still.width, still.height);
    say("Starting the camera…"); progress(0);
    try {
      // 1280 wide, so the 720 x 900 diary photo has the detail to be read (the frames themselves are read small).
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 }, frameRate: { ideal: 30 } }, audio: false });
      video.srcObject = stream; await video.play();
      if (closed) { stopCamera(); return; }
      awake = await keepAwake();
      if (closed || !stream) { stopCamera(); return; }
      live = true; t0 = performance.now(); go("guide"); say("Line your face up with the outline.");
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
      const reading = read(look, w, h, pixels(smallPen, { left: 0, top: 0, width: small.width, height: small.height }));
      if (phase === "guide") guide(now, reading);
      else if (phase === "record") record(now, reading, look, w, h);
      else if (phase === "paused") paused(now, reading);
    } catch { stopped("The check stopped: the camera picture couldn't be read. Start again."); }
  }
  function read(look: FaceLook, w: number, h: number, picture: Pixels): Reading {
    if (!look) return { found: false };
    const box = faceBox(look.points, w, h), k = picture.width / w;
    const s = look.scores ?? {}, scored = Object.fromEntries(SCORE_KEYS.map(key => [key, clamp(s[SCORES[key]] ?? 0, 0, 1)])) as Record<ScoreKey, number>;
    return { found: true, ...faceReading(look.points, w, h), scores: scored, light: lightReading(picture, { x0: box.x0 * k, x1: box.x1 * k, y0: box.y0 * k, y1: box.y1 * k }) };
  }
  const grey = (mean: Rgb) => { const [, a, b] = lab(...mean); return { a, b }; };
  /** The mouth over the last half second: moving (talking) or smiling. */
  function restless(now: number, x: Found) {
    jaw.push({ t: now, v: x.scores.jaw_open }); jaw = jaw.filter(j => now - j.t <= 500);
    const values = jaw.map(j => j.v);
    return Math.max(...values) - Math.min(...values) > GUIDE.talk || (x.scores.smile_r + x.scores.smile_l) / 2 > GUIDE.smile;
  }
  /** What is wrong before recording, in a short line; empty when all is well. Light first when it holds the start. */
  function wrong(now: number, x: Reading): string {
    if (!x.found) return FACE_GUIDE.none;
    if (x.size < GUIDE.far) return FACE_GUIDE.far;
    if (x.size > GUIDE.near) return FACE_GUIDE.near;
    if (Math.abs(x.yaw) > GUIDE.turn || Math.abs(x.pitch) > GUIDE.turn) return FACE_GUIDE.turned;
    if (Math.abs(x.roll) > GUIDE.roll) return FACE_GUIDE.tilted;
    if (last && Math.hypot(x.x - last.x, x.y - last.y) > GUIDE.moved) return FACE_GUIDE.still;
    if (restless(now, x)) return FACE_GUIDE.relax;
    return "";
  }
  function guide(now: number, x: Reading) {
    const problem = wrong(now, x), lit = x.found ? lightProblem(x.light, grey(x.light.mean)) : null;
    last = x.found ? { x: x.x, y: x.y } : null;
    put(hint, problem);
    put(light, lit ? FACE_LIGHT_WORDS[lit] : "");
    const holds = !!problem || lit === "dim" || lit === "backlight";
    root.dataset.ok = holds || lit ? "" : "yes";
    say(holds ? "Line your face up with the outline." : "Hold still…");
    if (holds) { goodSince = 0; adviseSince = 0; return; }
    goodSince ||= now;
    // Uneven or coloured light: a few seconds to fix it, then go ahead without reading colour.
    if (lit) { adviseSince ||= now; if (now - adviseSince < GUIDE.advise) return; } else adviseSince = 0;
    if (now - goodSince >= GUIDE.steady) {
      go("record"); hint.textContent = ""; prevT = 0; lostSince = 0;
      say(lit ? COLOUR_SKIPPED : "Keep still and relaxed, looking at the lens."); light.textContent = ""; progress(0);
    }
  }
  function push(now: number, x: Reading, rgb: Rgb | null) {
    cols.t.push(r(now - t0, 1));
    if (!x.found || !rgb) { for (const k of FRAME_KEYS) cols[k].push(0); for (const k of SCORE_KEYS) scores[k].push(0); return; }
    cols.face.push(1); cols.size.push(r(clamp(x.size, 0, 2), 4)); cols.x.push(r(clamp(x.x, 0, 1), 4)); cols.y.push(r(clamp(x.y, 0, 3), 4));
    cols.yaw.push(r(clamp(x.yaw, -180, 180), 1)); cols.pitch.push(r(clamp(x.pitch, -180, 180), 1)); cols.roll.push(r(clamp(x.roll, -180, 180), 1));
    cols.light.push(Math.round(clamp(luma(rgb), 0, 255)));
    cols.open_r.push(r(clamp(x.open_r, 0, 1), 4)); cols.open_l.push(r(clamp(x.open_l, 0, 1), 4));
    cols.brow_r.push(r(clamp(x.brow_r, -2, 2), 4)); cols.brow_l.push(r(clamp(x.brow_l, -2, 2), 4));
    cols.mouth_r.push(r(clamp(x.mouth_r, -3, 3), 4)); cols.mouth_l.push(r(clamp(x.mouth_l, -3, 3), 4));
    cols.r.push(r(clamp(rgb[0], 0, 255), 3)); cols.g.push(r(clamp(rgb[1], 0, 255), 3)); cols.b.push(r(clamp(rgb[2], 0, 255), 3));
    for (const k of SCORE_KEYS) scores[k].push(r(x.scores[k], 3));
    lights.luma.push(x.light.luma); lights.uneven.push(x.light.uneven); lights.backlight.push(x.light.backlight);
    lights.grey = lights.grey.map((v, i) => v + x.light.mean[i]) as Rgb; lights.n++;
  }
  function record(now: number, x: Reading, look: FaceLook, w: number, h: number) {
    const away = !x.found || Math.abs(x.yaw) > AWAY_DEG || Math.abs(x.pitch) > AWAY_DEG;
    if (away) {
      lostSince ||= now;
      if (now - lostSince > LOST_MS) {
        pauses++;
        if (pauses >= PAUSES) { stopped("The check stopped: your face was out of view three times. Start again when you're ready."); return; }
        go("paused"); goodSince = 0; say("Paused. Look back at the lens."); progress(recorded / RECORD); return;
      }
    } else lostSince = 0;
    // The skin patches, read once from the part of the frame that holds them.
    let rgb: Rgb | null = null;
    if (x.found && look) {
      const boxes = facePatches(look.points, w, h), list = [boxes.forehead, boxes.cheek_r, boxes.cheek_l], area = around(list);
      patch.width = Math.max(1, area.width); patch.height = Math.max(1, area.height);
      patchPen.drawImage(video, area.left, area.top, area.width, area.height, 0, 0, area.width, area.height);
      const img = pixels(patchPen, { left: 0, top: 0, width: area.width, height: area.height }, { left: area.left, top: area.top });
      rgb = meanColour(img, list);
      if (!away) {
        const calm = (x.scores.blink_r + x.scores.blink_l) / 2 < 0.3 && (x.scores.smile_r + x.scores.smile_l) / 2 < 0.3;
        if (calm && colour.frames < COLOUR_AT.length && recorded >= COLOUR_AT[colour.frames] * RECORD) {
          colour.forehead.push(...boxPixels(img, boxes.forehead)); colour.cheek_r.push(...boxPixels(img, boxes.cheek_r)); colour.cheek_l.push(...boxPixels(img, boxes.cheek_l));
          colour.frames++;
        }
        // The diary photo: the first level, still, relaxed frame after 40% (any facing frame once 90% has passed).
        const level = Math.abs(x.yaw) <= 6 && Math.abs(x.pitch) <= 6 && Math.abs(x.roll) <= 6 && x.scores.jaw_open < 0.15;
        if (!stillTaken && recorded >= STILL_AT * RECORD && ((calm && level) || recorded >= 0.9 * RECORD)) {
          stillPen.setTransform(...stillMatrix(look.points, w, h)); stillPen.drawImage(video, 0, 0, w, h); stillPen.setTransform(1, 0, 0, 1, 0, 0);
          stillTaken = true;
        }
      }
    }
    push(now, x, rgb);
    if (prevT) recorded += Math.min(now - prevT, 250);
    prevT = now;
    progress(recorded / RECORD);
    put(hint, away ? FACE_GUIDE.back : "");
    if (recorded >= RECORD) void finish();
  }
  function paused(now: number, x: Reading) {
    const good = x.found && Math.abs(x.yaw) <= GUIDE.turn && Math.abs(x.pitch) <= GUIDE.turn;
    if (!good) { goodSince = 0; return; }
    goodSince ||= now;
    if (now - goodSince >= RESUME_MS) { go("record"); prevT = 0; lostSince = 0; say("Keep still and relaxed, looking at the lens."); }
  }
  async function finish() {
    if (phase !== "record") return;
    stopCamera(); go("sending"); hint.textContent = ""; count.textContent = "";
    const mean = lights.n ? lights.grey.map(v => v / lights.n) as Rgb : [0, 0, 0] as Rgb, g = lab(...mean);
    const labs = (list: Rgb[]) => medianLab(list.map(c => lab(...c)));
    let jpeg: string | null = null;
    if (stillTaken) { try { jpeg = await base64(await toBlob(still)); } catch { jpeg = null; } }
    const input: FaceInput = {
      kind: "face", frames: cols as FaceInput["frames"], scores, pauses, device: platform(),
      light: { luma: r(median(lights.luma), 1), uneven: r(clamp(median(lights.uneven), 0, 1), 3), backlight: r(clamp(median(lights.backlight), 0, 50), 2), grey: { L: r(g[0], 2), a: r(g[1], 2), b: r(g[2], 2) } },
      ...(colour.frames ? { colour: { forehead: labs(colour.forehead), cheek_r: labs(colour.cheek_r), cheek_l: labs(colour.cheek_l), frames: colour.frames } } : {}),
      ...(jpeg ? { still: { w: FACE_STILL.w, h: FACE_STILL.h, jpeg } } : {}),
    };
    // The frame drawn for the photo, and the pixels read for colour, go no further than this.
    stillPen.clearRect(0, 0, still.width, still.height); colour = { forehead: [], cheek_r: [], cheek_l: [], frames: 0 };
    await send(input);
  }
  async function send(input: FaceInput) {
    say("Working it out…"); progress(1); actions.replaceChildren();
    try {
      const response = await fetch("/api/hq/body/face/checks", { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      const check = await response.json().catch(() => ({})) as BodyCheck & { error?: string };
      if (!response.ok) throw new Error(check.error ?? "That could not be sent.");
      if (closed) return;
      go("done"); say(""); progress(0);
      show(check);
      if (check.quality === "good" && (check.values as FaceValues).look_why === "waiting") void look(check);
    } catch {
      if (closed) return;
      say("That could not be sent. Check the connection and try again.");
      button("Send again", () => void send(input), true); button("Cancel", close);
    }
  }
  /** The result: what the photo shows first, the measured part smaller below. */
  function show(check: BodyCheck, words = check.words) {
    const v = check.values as FaceValues, good = check.quality === "good", [first, then] = splitLead(words);
    // What stands out, large; the everyday reasons, notes and changes a size smaller; the measured part smaller again.
    const lead = el("div", "", "face-lead"); lead.setAttribute("aria-live", "polite");
    lead.append(el("p", first, "check-words"), ...(then ? [el("p", then, "face-why")] : []));
    result.hidden = false;
    result.replaceChildren(lead, ...(good && v.measured_words ? [el("p", v.measured_words, "face-measured")] : []), el("p", faceLimits(setting), "face-limits"));
    actions.replaceChildren();
    const later = good && (v.look_why === "later" || v.look_why === "limit" || words === LOOK_ON_CHECKS);
    if (later) button(LOOK_NOW, () => void look(check), true);
    button("Done", close, !later);
    if (good && v.still) button("Face diary", () => void import("./face-diary").then(m => m.openFaceDiary({ phone: true })));
    button("Take it again", () => void begin());
  }
  /** Wait for Claude's look at the photo (the PC reads it once; asking again gives the same). */
  async function look(check: BodyCheck) {
    show({ ...check, values: { ...check.values, look_why: "waiting" } } as BodyCheck, LOOKING);
    root.dataset.looking = "yes";
    try {
      const response = await fetch(`/api/hq/body/face/checks/${encodeURIComponent(check.id)}/look`, { method: "POST", cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, body: "{}" });
      const read = await response.json().catch(() => ({})) as BodyCheck;
      if (!response.ok || !read.id) throw new Error("not read");
      if (!closed && phase === "done") show(read);
    } catch {
      if (!closed && phase === "done") show(check, LOOK_ON_CHECKS);
    } finally { delete root.dataset.looking; }
  }
  return { close };
}
