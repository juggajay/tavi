// The morning check's own full-screen page on the phone. The back camera's frames are read here, a small patch in
// the middle of each, into four numbers: the mean red, green and blue and the frame's time, and a count of its white
// (clipped) pixels in each colour, sent as one share for the whole recording. No picture is ever kept or sent. The
// numbers go to the PC, which works out the pulse and recovery measure in code (src/body/pulse.ts).
import "./checks.css";
import { PULSE_STEPS, SAME_TIME, TORCH_BY_HAND } from "../../../../src/body/words";
import type { BodyCheck } from "../../../../src/body/shape";
import { el, keepAwake, platform, postCheck, testSettings } from "./common";

type Segment = { t: number[]; r: number[]; g: number[]; b: number[] };
type FrameMeta = { mediaTime?: number; presentationTime?: number; captureTime?: number };
type VideoWithFrames = HTMLVideoElement & { requestVideoFrameCallback?: (cb: (now: number, meta: FrameMeta) => void) => number };
type Loose = Record<string, unknown>;
const RING = 2 * Math.PI * 88;
/** The patch is drawn at this many pixels a side: enough to count white (clipped) pixels, few enough to read every frame. */
const PATCH = 32;
/** A pixel at this level or above is clipped: white, with no pulse in it. */
const CLIP = 253;

export function openPulseCheck(onClose: () => void) {
  const s = testSettings();
  const COVER = s.coverMs ?? 2000, SETTLE = s.settleMs ?? 5000, RECORD = s.recordMs ?? 60000, OFF = 2000, TRIES = 3;
  const root = el("div", "", "check-screen check-pulse");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Morning check");
  root.innerHTML = `<header class="check-top"><h2>Morning check</h2><button type="button" class="check-cancel">Cancel</button></header>
    <p class="check-steps"></p>
    <div class="check-ring"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="check-ring-back" cx="100" cy="100" r="88"/><circle class="check-ring-done" cx="100" cy="100" r="88" stroke-dasharray="${RING.toFixed(1)}" stroke-dashoffset="${RING.toFixed(1)}"/></svg><div class="check-ring-text"><b></b><span></span></div></div>
    <canvas class="check-trace" width="600" height="120" aria-hidden="true"></canvas>
    <p class="check-status" role="status" aria-live="polite"></p>
    <p class="check-hint"></p>
    <div class="check-result" hidden></div>
    <div class="check-actions"></div>
    <p class="check-small"></p>
    <video class="check-video" playsinline muted autoplay></video>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  $("p.check-steps").textContent = PULSE_STEPS; $("p.check-small").textContent = SAME_TIME;
  const video = $<VideoWithFrames>("video"), status = $<HTMLElement>(".check-status"), hint = $<HTMLElement>(".check-hint");
  const big = $<HTMLElement>(".check-ring-text b"), small = $<HTMLElement>(".check-ring-text span"), ring = $<SVGCircleElement>(".check-ring-done");
  const actions = $<HTMLElement>(".check-actions"), result = $<HTMLElement>(".check-result"), trace = $<HTMLCanvasElement>(".check-trace");
  const patch = document.createElement("canvas"); patch.width = patch.height = PATCH;
  const pen = patch.getContext("2d", { willReadFrequently: true })!;

  let stream: MediaStream | null = null, track: MediaStreamTrack | null = null, torch = false, torchCame = false, awake: (() => void) | null = null;
  let phase: "idle" | "cover" | "settle" | "record" | "paused" | "sending" | "done" | "stopped" = "idle";
  let live = false, closed = false, steadied = false, coveredSince = 0, uncoveredSince = 0, offAt = -1, phaseStart = 0, recorded = 0, pauses = 0;
  /** The step is on the screen's own element too, for the browser tests. */
  const go = (next: typeof phase) => { phase = next; root.dataset.phase = next; };
  /** The share of clipped pixels in each colour, frame by frame in the current run, and added up over the kept runs. */
  let clipRun: [number, number, number][] = [], clipSum = [0, 0, 0], clipFrames = 0;
  let segments: Segment[] = [], seg: Segment | null = null, lastT = -Infinity, last = "", clock: "media" | "frame" | null = null, firstMedia: number | null = null;
  let shown: { t: number; v: number }[] = [];

  const button = (label: string, fn: () => void, main = false) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; actions.append(b); return b; };
  const say = (words: string) => { status.textContent = words; };
  const progress = (part: number, text: string, under = "") => { ring.style.strokeDashoffset = String(RING * (1 - Math.max(0, Math.min(1, part)))); big.textContent = text; small.textContent = under; };

  /** Camera, torch and wake lock off, at once: at the end of the recording, on Cancel, when the app is put away and on any error. */
  function stopCamera() {
    live = false;
    if (track && torch) void track.applyConstraints({ advanced: [{ torch: false } as Loose] } as MediaTrackConstraints).catch(() => undefined);
    stream?.getTracks().forEach(t => t.stop());
    stream = null; track = null; torch = false;
    video.srcObject = null;
    awake?.(); awake = null;
  }
  function close() { if (closed) return; closed = true; stopCamera(); removeEventListener("visibilitychange", hidden); removeEventListener("pagehide", hidden); root.remove(); onClose(); }
  function stopped(words: string) {
    stopCamera(); go("stopped"); segments = []; seg = null;
    say(words); progress(0, ""); actions.replaceChildren(); button("Start again", () => void begin(), true);
  }
  function hidden(e: Event) { if (live && (e.type === "pagehide" || document.visibilityState === "hidden")) stopped("The check stopped when the app was put away. Start again when you're ready."); }
  addEventListener("visibilitychange", hidden); addEventListener("pagehide", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;

  async function camera() {
    const want = { frameRate: { ideal: 60, min: 24 }, width: { ideal: 320 } };
    try { return await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: "environment" }, ...want }, audio: false }); }
    catch (error) {
      if ((error as Error).name === "NotAllowedError" || (error as Error).name === "SecurityError") throw error;
      return navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", frameRate: { ideal: 60 }, width: { ideal: 320 } }, audio: false });
    }
  }
  /** Each of these may not exist on a phone; any that cannot be set is left as it is. */
  async function steady() {
    const caps = (track?.getCapabilities?.() ?? {}) as Loose;
    for (const name of ["whiteBalanceMode", "exposureMode", "focusMode"]) {
      const modes = caps[name];
      if (!Array.isArray(modes)) continue;
      const mode = modes.includes("manual") ? "manual" : modes.includes("locked") ? "locked" : null;
      if (mode) await track?.applyConstraints({ advanced: [{ [name]: mode } as Loose] } as MediaTrackConstraints).catch(() => undefined);
    }
  }
  async function begin() {
    actions.replaceChildren(); result.hidden = true; hint.textContent = "";
    segments = []; seg = null; recorded = 0; pauses = 0; clipRun = []; clipSum = [0, 0, 0]; clipFrames = 0; coveredSince = 0; uncoveredSince = 0; steadied = false; shown = []; lastT = -Infinity; clock = null; firstMedia = null; last = "";
    torchCame = false;
    say("Starting the camera…"); progress(0, "");
    try {
      stream = await camera();
      track = stream.getVideoTracks()[0] ?? null;
      video.srcObject = stream; await video.play();
      if (closed) { stopCamera(); return; }
      const caps = (track?.getCapabilities?.() ?? {}) as Loose;
      if (caps.torch) { try { await track!.applyConstraints({ advanced: [{ torch: true } as Loose] } as MediaTrackConstraints); torch = torchCame = true; } catch { torch = false; } }
      if (!torch) hint.textContent = TORCH_BY_HAND;
      awake = await keepAwake();
      if (closed || !stream) { stopCamera(); return; }
      live = true; go("cover"); say("Cover the camera"); progress(0, "", "Cover the camera");
      next();
    } catch (error) {
      stopCamera();
      stopped((error as Error).name === "NotAllowedError" ? "The camera wasn't allowed. Allow the camera for this app, then start again." : "The camera could not start. Close other apps using it and start again.");
    }
  }
  function next() {
    if (!live) return;
    if (video.requestVideoFrameCallback) video.requestVideoFrameCallback(frame);
    else requestAnimationFrame(now => frame(now));
  }
  /**
   * The frame's own time where the browser gives one, else now. One kind of time for the whole check: the media
   * time when it moves on from frame to frame (the camera's own clock), else the frame's capture or presentation time.
   * The first frame only decides which (null: not used).
   */
  function stamp(now: number, meta?: FrameMeta): number | null {
    if (!meta) return now;
    if (clock === null) {
      if (firstMedia === null) { firstMedia = typeof meta.mediaTime === "number" ? meta.mediaTime : NaN; return null; }
      clock = typeof meta.mediaTime === "number" && meta.mediaTime > firstMedia ? "media" : "frame";
    }
    return clock === "media" ? meta.mediaTime! * 1000 : meta.captureTime ?? meta.presentationTime ?? now;
  }
  function frame(now: number, meta?: FrameMeta) {
    if (!live) return;
    next();
    if (video.readyState < 2 || !video.videoWidth) return;
    const t = stamp(now, meta);
    if (t === null || !(t > lastT)) return;
    const side = Math.max(4, Math.round(Math.min(video.videoWidth, video.videoHeight) * 0.3));
    pen.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, PATCH, PATCH);
    const px = pen.getImageData(0, 0, PATCH, PATCH).data;
    let r = 0, g = 0, b = 0, rr = 0, cr = 0, cg = 0, cb = 0;
    for (let i = 0; i < px.length; i += 4) {
      r += px[i]; g += px[i + 1]; b += px[i + 2]; rr += px[i] * px[i];
      if (px[i] >= CLIP) cr++; if (px[i + 1] >= CLIP) cg++; if (px[i + 2] >= CLIP) cb++;
    }
    const n = px.length / 4; r /= n; g /= n; b /= n;
    const spread = Math.sqrt(Math.max(0, rr / n - r * r));
    // Without the browser's frame times, the same camera frame can be drawn twice: a repeat is not a new sample.
    const key = `${r},${g},${b}`;
    if (!meta && key === last) return;
    last = key; lastT = t;
    const covered = r >= 60 && r > 1.3 * g && r > 1.3 * b && spread < 12 + 0.08 * r;
    step(t, { r, g, b }, covered, [cr / n, cg / n, cb / n]);
  }
  function startSegment() { seg = { t: [], r: [], g: [], b: [] }; clipRun = []; }
  function endSegment(upTo = seg ? seg.t.length : 0) {
    if (!seg) return;
    const keep = { t: seg.t.slice(0, upTo), r: seg.r.slice(0, upTo), g: seg.g.slice(0, upTo), b: seg.b.slice(0, upTo) };
    if (keep.t.length >= 2) {
      recorded += keep.t[keep.t.length - 1] - keep.t[0]; segments.push(keep);
      for (const c of clipRun.slice(0, upTo)) { clipSum = clipSum.map((v, i) => v + c[i]); clipFrames++; }
    }
    seg = null;
  }
  function step(t: number, c: { r: number; g: number; b: number }, covered: boolean, clipped: [number, number, number]) {
    if (phase === "cover" || phase === "paused") {
      if (!covered) { coveredSince = 0; say(phase === "paused" ? "Cover the camera again" : "Cover the camera"); progress(recorded / RECORD, phase === "paused" ? `${Math.ceil((RECORD - recorded) / 1000)}` : "", "Cover the camera"); return; }
      coveredSince ||= t;
      say("Hold still"); progress(recorded / RECORD, phase === "paused" ? `${Math.ceil((RECORD - recorded) / 1000)}` : "", "Hold still");
      if (t - coveredSince >= COVER) { go("settle"); phaseStart = t; }
      return;
    }
    if (phase === "settle") {
      if (!covered) { go(segments.length ? "paused" : "cover"); coveredSince = 0; return; }
      if (!steadied && t - phaseStart >= Math.min(1000, SETTLE / 2)) { steadied = true; void steady(); }
      draw(t, c);
      say("Getting ready. Keep still."); progress((t - phaseStart) / SETTLE, `${Math.ceil((SETTLE - (t - phaseStart)) / 1000)}`, "Getting ready");
      if (t - phaseStart >= SETTLE) { go("record"); uncoveredSince = 0; startSegment(); }
      return;
    }
    if (phase !== "record" || !seg) return;
    // The camera stopped for a moment (the phone was busy, or the camera was interrupted): the run so far is kept and
    // the check gets ready again, without counting it as the finger coming off.
    if (seg.t.length && t - seg.t[seg.t.length - 1] > 500) { endSegment(); go("paused"); coveredSince = 0; say("Hold still"); return; }
    seg.t.push(t); seg.r.push(c.r); seg.g.push(c.g); seg.b.push(c.b); clipRun.push(clipped);
    draw(t, c);
    if (!covered) {
      if (!uncoveredSince) { uncoveredSince = t; offAt = seg.t.length - 1; }
      if (t - uncoveredSince > OFF) {
        endSegment(offAt); pauses++;
        if (pauses >= TRIES) { stopped("The fingertip came off three times. Start again when you're ready."); return; }
        go("paused"); coveredSince = 0; say("Cover the camera again"); return;
      }
    } else uncoveredSince = 0;
    const done = recorded + (seg.t.length > 1 ? t - seg.t[0] : 0);
    progress(done / RECORD, `${Math.max(0, Math.ceil((RECORD - done) / 1000))}`, "seconds");
    say("Recording. Keep still.");
    if (done >= RECORD) void finish();
  }
  /** The last few seconds of the signal, so he can see his beats: brightness less its running average, dips upward. */
  function draw(t: number, c: { r: number; g: number; b: number }) {
    shown.push({ t, v: c.r >= 250 ? c.g : c.r });
    while (shown.length && t - shown[0].t > 4000) shown.shift();
    const ctx = trace.getContext("2d"); if (!ctx || shown.length < 3) return;
    // Less the average of the half second either side (a sliding window), turned over so a beat's dip points up.
    const smooth: number[] = [];
    let lo = 0, hi = 0, sum = 0;
    for (const p of shown) {
      while (hi < shown.length && shown[hi].t - p.t <= 500) sum += shown[hi++].v;
      while (p.t - shown[lo].t > 500) sum -= shown[lo++].v;
      smooth.push(sum / (hi - lo) - p.v);
    }
    const top = Math.max(0.5, ...smooth.map(Math.abs));
    ctx.clearRect(0, 0, trace.width, trace.height);
    ctx.beginPath();
    smooth.forEach((v, i) => { const x = (shown[i].t - (t - 4000)) / 4000 * trace.width, y = trace.height / 2 - v / top * trace.height * 0.42; if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.strokeStyle = getComputedStyle(trace).color; ctx.lineWidth = 3; ctx.lineJoin = "round"; ctx.stroke();
  }
  async function finish() {
    if (phase !== "record") return;
    endSegment(); stopCamera(); go("sending");
    const frames = segments.reduce((n, s) => n + s.t.length - 1, 0);
    const fps = recorded > 0 ? Math.round(frames / (recorded / 1000) * 10) / 10 : 0;
    const share = (i: number) => clipFrames ? Math.round(clipSum[i] / clipFrames * 1000) / 1000 : 0;
    const used = { kind: "pulse" as const, segments, fps, torch: torchCame, device: platform(), clipped: { r: share(0), g: share(1), b: share(2) } };
    await send(used);
  }
  async function send(input: unknown) {
    say("Working it out…"); progress(1, "", ""); actions.replaceChildren();
    try {
      const check = await postCheck<BodyCheck>(input);
      if (closed) return;
      go("done"); show(check);
    } catch {
      if (closed) return;
      say("That could not be sent. Check the connection and try again.");
      button("Send again", () => void send(input), true); button("Cancel", close);
    }
  }
  function show(check: BodyCheck) {
    trace.getContext("2d")?.clearRect(0, 0, trace.width, trace.height);
    progress(1, check.quality === "poor" ? "" : String((check.values as { pulse?: number }).pulse ?? ""), check.quality === "poor" ? "" : "pulse");
    say("");
    result.hidden = false; result.replaceChildren(el("p", check.words, "check-words"));
    actions.replaceChildren(); button("Done", close, true); button("Take it again", () => void begin());
  }
  say(""); progress(0, "", "");
  button("Start", () => void begin(), true);
  return { close };
}
