// The skin spot diary's own full-screen page on the phone, in steps, each with one short line: the spot, what goes
// beside it, the photo, the coin, the spot, three questions, then the result beside the last photo of that spot at the
// same scale. The back camera is asked for only on the photo step and is stopped as soon as the photo is taken, on
// Cancel, on leaving that step and when the page is hidden. All the measuring happens here on the photo's own pixels
// (skin-measure.ts); the photo goes only to his PC, which checks the arithmetic and keeps it. Nothing judges a spot.
import "./checks.css";
import "./skin.css";
import {
  COIN_EDGE, COINS, PHOTO_PX, PHOTO_STEPS, QUESTIONS, SCALE_KINDS, SKIN_NAME, SPOT_EDGE, STEP_COIN, STEP_COIN_FIX, STEP_DRAW, STEP_QUESTIONS,
  STEP_SCALE, STEP_SPOT, STEP_SPOT_TAP, THUMB_PX, TILTED, placeWords, thumbField, type Answers, type Scale, type ScaleKind,
} from "../../../../src/body/skin";
import type { BodyCheck } from "../../../../src/body/shape";
import type { SkinScreen, SpotPage, SpotSummary } from "../../../../src/body/skin-shape";
import { el, platform } from "./common";
import { api, pairView, spotForm } from "./skin-history";
import { coinHandle, coinTo, drawnOutline, findCoin, prepareSpot, pxPerMm, spotFigures, spotOutline, type Ellipse, type Pt, type SpotPatch } from "./skin-measure";

type Step = "spot" | "scale" | "photo" | "coin" | "mark" | "questions" | "saving" | "result";
type View = { scale: number; tx: number; ty: number };
type Overlay = (g: CanvasRenderingContext2D, toScreen: (p: Pt) => Pt, scale: number) => void;

const mm = (n: number) => `${n.toFixed(1)} mm`;
const toBlob = (c: HTMLCanvasElement, quality: number) => new Promise<Blob>((resolve, reject) => c.toBlob(b => b ? resolve(b) : reject(new Error("no picture")), "image/jpeg", quality));
const base64 = (blob: Blob) => new Promise<string>((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result).split(",")[1] ?? ""); r.onerror = () => reject(r.error); r.readAsDataURL(blob); });
/** A picture into a canvas, upright, the longest side at most 2000 px. */
function drawn(source: CanvasImageSource, w: number, h: number) {
  const k = Math.min(1, PHOTO_PX / Math.max(w, h)), c = el("canvas");
  c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext("2d", { willReadFrequently: true })!; g.imageSmoothingQuality = "high"; g.drawImage(source, 0, 0, c.width, c.height);
  return c;
}

/**
 * The still photo on a canvas he can pinch to zoom and drag to pan. A short tap is a tap on the photo; a drag that
 * starts on a handle moves it; in draw mode a drag traces a line. The view is on the canvas's own element too, for the
 * browser tests.
 */
function photoView(host: HTMLElement, source: HTMLCanvasElement, hooks: {
  tap(p: Pt): void; overlay: Overlay; handles(): { id: string; at: Pt }[]; drag(id: string, p: Pt): void; dragged?(): void;
  drawing(): boolean; path(points: Pt[], done: boolean): void;
}) {
  const canvas = el("canvas", "", "skin-view"), g = canvas.getContext("2d")!;
  canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", "The photo: tap to mark, pinch to zoom, drag to move");
  host.append(canvas);
  let view: View = { scale: 1, tx: 0, ty: 0 }, fitScale = 1, dpr = 1, w = 0, h = 0;
  const toScreen = (p: Pt): Pt => [p[0] * view.scale + view.tx, p[1] * view.scale + view.ty];
  const toPhoto = (x: number, y: number): Pt => [(x - view.tx) / view.scale, (y - view.ty) / view.scale];
  function draw() {
    g.setTransform(1, 0, 0, 1, 0, 0); g.fillStyle = "#0b0c10"; g.fillRect(0, 0, canvas.width, canvas.height);
    g.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.tx, dpr * view.ty);
    g.imageSmoothingQuality = "high"; g.drawImage(source, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    hooks.overlay(g, toScreen, view.scale);
    canvas.dataset.view = JSON.stringify(view);
  }
  function fit() {
    const r = canvas.getBoundingClientRect(); dpr = Math.min(3, devicePixelRatio || 1); w = r.width; h = r.height;
    canvas.width = Math.max(1, Math.round(w * dpr)); canvas.height = Math.max(1, Math.round(h * dpr));
    fitScale = Math.min(w / source.width, h / source.height);
    view = { scale: fitScale, tx: (w - source.width * fitScale) / 2, ty: (h - source.height * fitScale) / 2 };
    draw();
  }
  const local = (e: PointerEvent | WheelEvent): Pt => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const zoomAt = (at: Pt, scale: number, from: View) => {
    const s = Math.max(fitScale, Math.min(fitScale * 16, scale)), p = [(at[0] - from.tx) / from.scale, (at[1] - from.ty) / from.scale];
    view = { scale: s, tx: at[0] - p[0] * s, ty: at[1] - p[1] * s };
  };
  const down = new Map<number, Pt>();
  let gesture: { kind: "tap" | "pan"; start: Pt; from: View } | { kind: "pinch"; gap: number; mid: Pt; from: View } | { kind: "handle"; id: string } | { kind: "draw"; points: Pt[] } | null = null;
  canvas.addEventListener("pointerdown", e => {
    e.preventDefault(); canvas.setPointerCapture?.(e.pointerId);
    const p = local(e); down.set(e.pointerId, p);
    if (down.size === 2) { const [a, b] = [...down.values()]; gesture = { kind: "pinch", gap: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], from: { ...view } }; return; }
    if (down.size > 2) return;
    const handle = hooks.handles().find(hd => { const s = toScreen(hd.at); return Math.hypot(s[0] - p[0], s[1] - p[1]) < 26; });
    gesture = handle ? { kind: "handle", id: handle.id } : hooks.drawing() ? { kind: "draw", points: [toPhoto(...p)] } : { kind: "tap", start: p, from: { ...view } };
  });
  canvas.addEventListener("pointermove", e => {
    if (!down.has(e.pointerId) || !gesture) return;
    const p = local(e); down.set(e.pointerId, p);
    if (gesture.kind === "pinch" && down.size >= 2) {
      const [a, b] = [...down.values()], mid: Pt = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      zoomAt(gesture.mid, gesture.from.scale * Math.hypot(a[0] - b[0], a[1] - b[1]) / gesture.gap, gesture.from);
      view.tx += mid[0] - gesture.mid[0]; view.ty += mid[1] - gesture.mid[1]; draw();
    } else if (gesture.kind === "handle") { hooks.drag(gesture.id, toPhoto(...p)); draw(); }
    else if (gesture.kind === "draw") { gesture.points.push(toPhoto(...p)); hooks.path(gesture.points, false); draw(); }
    else if (gesture.kind === "tap" || gesture.kind === "pan") {
      if (gesture.kind === "tap" && Math.hypot(p[0] - gesture.start[0], p[1] - gesture.start[1]) > 8) gesture = { ...gesture, kind: "pan" };
      if (gesture.kind === "pan") { view = { ...gesture.from, tx: gesture.from.tx + p[0] - gesture.start[0], ty: gesture.from.ty + p[1] - gesture.start[1] }; draw(); }
    }
  });
  const up = (e: PointerEvent) => {
    if (!down.has(e.pointerId)) return;
    const p = local(e); down.delete(e.pointerId);
    const was = gesture;
    if (down.size === 1 && was?.kind === "pinch") { const [rest] = [...down.values()]; gesture = { kind: "pan", start: rest, from: { ...view } }; return; }
    if (down.size) return;
    gesture = null;
    if (e.type === "pointercancel") return;
    if (was?.kind === "tap") hooks.tap(toPhoto(...p));
    else if (was?.kind === "handle") hooks.dragged?.();
    else if (was?.kind === "draw") { was.points.push(toPhoto(...p)); hooks.path(was.points, true); }
    draw();
  };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", e => { e.preventDefault(); zoomAt(local(e), view.scale * Math.exp(-e.deltaY * 0.002), { ...view }); draw(); }, { passive: false });
  const resized = new ResizeObserver(() => fit());
  resized.observe(canvas);
  requestAnimationFrame(fit);
  /** Brings a part of the photo up close: `span` photo px across fills most of the frame, centred on `at`. */
  const closeUp = (at: Pt, span: number) => {
    const s = Math.max(fitScale, Math.min(fitScale * 16, 0.9 * Math.min(w, h) / Math.max(1, span)));
    view = { scale: s, tx: w / 2 - at[0] * s, ty: h / 2 - at[1] * s }; draw();
  };
  return { draw, closeUp, destroy() { resized.disconnect(); canvas.remove(); } };
}

/** Opens the skin spot photos over everything; `spot` goes straight to that spot. onClose is told the spot last shown. */
export function openSkinDiary(onClose: (spot?: string) => void, o: { spot?: string } = {}) {
  const root = el("div", "", "check-screen check-skin");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", SKIN_NAME);
  root.innerHTML = `<header class="check-top"><h2></h2><button type="button" class="check-cancel">Cancel</button></header>
    <p class="check-steps"></p>
    <div class="skin-stage"></div>
    <p class="check-status" role="status" aria-live="polite"></p>
    <p class="check-hint"></p>
    <div class="check-actions"></div>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  $("h2").textContent = SKIN_NAME;
  const steps = $<HTMLElement>(".check-steps"), stage = $<HTMLElement>(".skin-stage"), status = $<HTMLElement>(".check-status"), hint = $<HTMLElement>(".check-hint"), actions = $<HTMLElement>(".check-actions");
  let closed = false, step: Step = "spot", screen: SkinScreen | null = null, spot: SpotSummary | null = null, scale: Scale = { kind: "10c", mm: COINS["10c"].mm };
  let stream: MediaStream | null = null, photo: HTMLCanvasElement | null = null, pixels: ImageData | null = null, viewer: ReturnType<typeof photoView> | null = null;
  let coin: Ellipse | null = null, coinMade: "auto" | "adjusted" = "auto", patch: SpotPatch | null = null, level = 0, outline: Pt[] | null = null, made: "auto" | "adjusted" | "drawn" = "auto", drawing = false, trace: Pt[] | null = null;
  let answers: Answers = {}, lastSpot: string | undefined = o.spot;

  const to = (next: Step, words: string) => { step = next; root.dataset.step = next; steps.textContent = words; status.textContent = ""; hint.textContent = ""; actions.replaceChildren(); };
  const button = (label: string, fn: () => void, main = false, aria?: string) => { const b = el("button", label, main ? "check-main" : "check-second"); b.type = "button"; b.onclick = fn; if (aria) b.setAttribute("aria-label", aria); actions.append(b); return b; };
  const say = (words: string) => { status.textContent = words; };
  function stopCamera() {
    stream?.getTracks().forEach(t => t.stop()); stream = null;
    const video = stage.querySelector("video"); if (video) video.srcObject = null;
  }
  function close() {
    if (closed) return; closed = true; stopCamera(); viewer?.destroy();
    removeEventListener("visibilitychange", hidden); removeEventListener("pagehide", hidden); root.remove(); onClose(lastSpot);
  }
  function hidden(e: Event) {
    if (!stream || !(e.type === "pagehide" || document.visibilityState === "hidden")) return;
    stopCamera(); putAway();
  }
  function putAway() {
    if (step !== "photo") return;
    say("The camera stopped when the app was put away."); actions.replaceChildren(); button("Start the camera", () => void camera(), true); choose();
  }
  addEventListener("visibilitychange", hidden); addEventListener("pagehide", hidden);
  $<HTMLButtonElement>(".check-cancel").onclick = close;

  /* ---------- 1. the spot ---------- */
  async function load() {
    try { screen = await api<SkinScreen>("/skin"); } catch (e) { say((e as Error).message); button("Try again", () => void load(), true); return; }
    if (closed) return;
    scale = screen.scale;
    const chosen = o.spot ? screen.spots.find(s => s.id === o.spot) : undefined;
    if (chosen) { spot = chosen; showScale(); } else chooseSpot();
  }
  function chooseSpot() {
    stopCamera(); viewer?.destroy(); viewer = null;
    to("spot", STEP_SPOT);
    const list = el("div", "", "skin-choices");
    for (const s of screen?.spots ?? []) {
      const b = el("button", "", "skin-choice"); b.type = "button";
      b.append(el("b", s.name), el("span", [placeWords(s.area, s.side), s.last ? `${mm(s.last.width_mm)} last time` : "No photo yet"].join(" · ")));
      b.onclick = () => { spot = s; lastSpot = s.id; showScale(); };
      list.append(b);
    }
    const add = el("button", "Add a new spot", "skin-choice skin-add"); add.type = "button";
    add.onclick = () => {
      add.replaceWith(spotForm(null, async v => {
        const made = await api<SpotSummary>("/skin/spots", "POST", v);
        if (closed) return;
        screen?.spots.push(made); spot = made; lastSpot = made.id; showScale();
      }, () => chooseSpot()));
    };
    list.append(add);
    stage.replaceChildren(list);
    if (!screen?.spots.length) add.click();
  }

  /* ---------- 2. what goes beside it ---------- */
  function showScale() {
    to("scale", STEP_SCALE);
    const form = el("div", "", "skin-scale"), other = el("input");
    other.type = "number"; other.inputMode = "decimal"; other.min = "3"; other.max = "100"; other.step = "0.1"; other.placeholder = "mm across";
    other.setAttribute("aria-label", "Its width in mm"); other.value = scale.kind === "other" ? String(scale.mm) : "";
    const pick = (kind: ScaleKind) => { scale = kind === "other" ? { kind, mm: Number(other.value) || 0 } : { kind, mm: COINS[kind].mm }; for (const b of form.querySelectorAll<HTMLButtonElement>(".skin-coin")) b.setAttribute("aria-pressed", String(b.dataset.kind === kind)); other.hidden = kind !== "other"; next.disabled = !(scale.mm >= 3 && scale.mm <= 100); };
    for (const kind of SCALE_KINDS) {
      const b = el("button", "", "skin-coin"); b.type = "button"; b.dataset.kind = kind;
      b.append(el("b", kind === "other" ? "Something else" : COINS[kind].name), el("span", kind === "other" ? "type its width" : `${COINS[kind].mm} mm`));
      b.onclick = () => pick(kind); form.append(b);
    }
    other.oninput = () => pick("other");
    form.append(other);
    stage.replaceChildren(form);
    button("Back", chooseSpot);
    const next = button("Next", () => void showPhoto(), true);
    pick(scale.kind);
  }

  /* ---------- 3. the photo ---------- */
  function choose() {
    const label = el("label", "Choose a photo", "check-second skin-file"), input = el("input");
    input.type = "file"; input.accept = "image/*"; input.className = "skin-file-input";
    input.onchange = () => { const file = input.files?.[0]; if (file) void fromFile(file); };
    label.append(input); actions.append(label);
  }
  async function showPhoto() {
    to("photo", PHOTO_STEPS);
    const video = el("video", "", "skin-video"); video.playsInline = true; video.muted = true; video.autoplay = true;
    stage.replaceChildren(video);
    await camera();
  }
  async function camera() {
    actions.replaceChildren();
    const video = stage.querySelector("video");
    say("Starting the camera…");
    const take = button("Take photo", () => void capture(), true); take.disabled = true;
    choose(); button("Back", () => { stopCamera(); showScale(); });
    try {
      const want = { width: { ideal: 4096 }, height: { ideal: 4096 } };
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: "environment" }, ...want }, audio: false }); }
      catch (error) {
        if ((error as Error).name === "NotAllowedError" || (error as Error).name === "SecurityError") throw error;
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", ...want }, audio: false });
      }
      if (closed || step !== "photo" || !video) { stopCamera(); return; }
      // Put away while the camera was starting: it does not stay on behind his back.
      if (document.visibilityState === "hidden") { stopCamera(); putAway(); return; }
      video.srcObject = stream; await video.play().catch(() => undefined);
      say(""); take.disabled = false;
    } catch (error) {
      stopCamera();
      say((error as Error).name === "NotAllowedError" ? "The camera wasn't allowed. Allow it for this app, or choose a photo." : "The camera could not start. Choose a photo instead.");
    }
  }
  async function capture() {
    const video = stage.querySelector("video");
    if (!video || !video.videoWidth) return;
    const still = drawn(video, video.videoWidth, video.videoHeight);
    stopCamera();
    await usePhoto(still);
  }
  async function fromFile(file: File) {
    stopCamera();
    const url = URL.createObjectURL(file);
    try { const img = new Image(); img.src = url; await img.decode(); await usePhoto(drawn(img, img.naturalWidth, img.naturalHeight)); }
    catch { say("That photo could not be opened. Choose another, or take one."); }
    finally { URL.revokeObjectURL(url); }
  }
  async function usePhoto(still: HTMLCanvasElement) {
    if (still.width < 64 || still.height < 64) { say("That photo is too small. Take another."); return; }
    photo = still; pixels = still.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, still.width, still.height);
    coin = null; coinMade = "auto"; patch = null; outline = null; level = 0; made = "auto"; drawing = false; trace = null; answers = {};
    showCoin();
  }

  /* ---------- 4. the coin, 5. the spot: on the still photo ---------- */
  function mountViewer() {
    viewer?.destroy();
    const frame = el("div", "", "skin-frame");
    stage.replaceChildren(frame);
    viewer = photoView(frame, photo!, {
      tap: p => step === "coin" ? tapCoin(p) : step === "mark" && !drawing ? tapSpot(p) : undefined,
      overlay,
      handles: () => step === "coin" && coin ? [{ id: "middle", at: [coin.cx, coin.cy] as Pt }, { id: "edge", at: coinHandle(coin) }] : [],
      drag: (id, p) => { if (!coin) return; coin = id === "middle" ? { ...coin, cx: p[0], cy: p[1] } : coinTo(coin, p); coinMade = "adjusted"; },
      dragged: () => coinReady(),
      drawing: () => step === "mark" && drawing,
      path: (points, done) => { trace = points; if (done) { const kept = drawnOutline(points); trace = null; if (kept) { outline = kept; made = "drawn"; markReady(); } else say("Trace all the way round the spot's edge."); } },
    });
  }
  function overlay(g: CanvasRenderingContext2D, at: (p: Pt) => Pt, scale: number) {
    const line = (pts: Pt[], colour: string, width: number, closed: boolean, dash: number[] = []) => {
      if (pts.length < 2) return;
      g.beginPath(); pts.forEach((p, i) => { const s = at(p); if (i) g.lineTo(s[0], s[1]); else g.moveTo(s[0], s[1]); }); if (closed) g.closePath();
      g.setLineDash(dash); g.lineWidth = width; g.strokeStyle = colour; g.lineJoin = "round"; g.stroke(); g.setLineDash([]);
    };
    if (coin) {
      const c = at([coin.cx, coin.cy]);
      g.beginPath(); g.ellipse(c[0], c[1], coin.a * scale, coin.b * scale, coin.angle, 0, 2 * Math.PI);
      g.lineWidth = step === "coin" ? 3 : 2; g.strokeStyle = step === "coin" ? "#ffb15a" : "rgba(255,177,90,.6)"; g.stroke();
      if (step === "coin") for (const p of [[coin.cx, coin.cy] as Pt, coinHandle(coin)]) { const s = at(p); g.beginPath(); g.arc(s[0], s[1], 11, 0, 2 * Math.PI); g.fillStyle = "rgba(255,177,90,.9)"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#121318"; g.stroke(); }
    }
    if (trace) line(trace, "#83d3a2", 2.5, false);
    if (step === "mark" && outline && coin) {
      line(outline, "#83d3a2", 2.5, true);
      const f = spotFigures(outline, coin, scale_.mm);
      for (const [pts, value] of [[f.long, f.width_mm], [f.short, f.across_mm]] as [[Pt, Pt], number][]) {
        line(pts, "#ffffff", 2, false, pts === f.short ? [5, 4] : []);
        // Its value just past the line's far end, out along the line, so the two never sit on the spot or each other.
        const a = at(pts[0]), b = at(pts[1]), n = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, d = [(b[0] - a[0]) / n, (b[1] - a[1]) / n], text = mm(value);
        g.font = "600 13px system-ui, sans-serif";
        const tw = g.measureText(text).width + 12, th = 22, cx = b[0] + d[0] * (10 + tw / 2), cy = b[1] + d[1] * (10 + th / 2);
        g.fillStyle = "rgba(18,19,24,.88)"; g.fillRect(cx - tw / 2, cy - th / 2, tw, th); g.fillStyle = "#fff"; g.fillText(text, cx - tw / 2 + 6, cy + 5);
      }
    }
  }
  /** The scale in use for the figures (the PC takes a coin's size from the same table). */
  const scale_ = { get mm() { return scale.kind === "other" ? scale.mm : COINS[scale.kind].mm; } };
  function showCoin() {
    to("coin", STEP_COIN);
    mountViewer();
    button("Retake", () => void showPhoto());
  }
  function tapCoin(p: Pt) {
    const found = findCoin(pixels!, p);
    if (found.ok) { coin = found.coin; coinMade = "auto"; }
    else { const r = 0.1 * Math.min(photo!.width, photo!.height); coin = { cx: p[0], cy: p[1], a: r, b: r, angle: 0 }; coinMade = "adjusted"; }
    coinReady(found.ok ? "" : COIN_EDGE);
  }
  function coinReady(words = "") {
    if (!coin) return;
    steps.textContent = STEP_COIN_FIX; say(words);
    hint.textContent = coin.b / coin.a < 0.85 ? TILTED : "";
    root.dataset.coin = JSON.stringify({ a: Math.round(coin.a * 10) / 10, flat: Math.round(coin.b / coin.a * 1000) / 1000, made: coinMade });
    actions.replaceChildren();
    button("Retake", () => void showPhoto());
    button(coin.b / coin.a < 0.85 ? "Carry on" : "Next", showMark, true);
    viewer?.draw();
  }
  function showMark() {
    to("mark", STEP_SPOT_TAP);
    const tools = el("div", "", "skin-tools"), slider = el("input"), label = el("label", "", "skin-slider");
    slider.type = "range"; slider.min = "-1"; slider.max = "1"; slider.step = "0.05"; slider.value = String(level); slider.disabled = !patch;
    slider.setAttribute("aria-label", "Smaller or larger outline");
    label.append(el("span", "Smaller"), slider, el("span", "Larger"));
    let pending = 0;
    slider.oninput = () => { cancelAnimationFrame(pending); pending = requestAnimationFrame(() => { level = Number(slider.value); regrow(); }); };
    const mode = el("button", drawing ? "Find it for me" : "Draw it myself", "check-second skin-mode"); mode.type = "button";
    mode.onclick = () => { drawing = !drawing; mode.textContent = drawing ? "Find it for me" : "Draw it myself"; steps.textContent = drawing ? STEP_DRAW : STEP_SPOT_TAP; slider.disabled = drawing || !patch; };
    tools.append(label, mode);
    stage.append(tools);
    viewer?.draw();
    button("Back", () => { stage.querySelector(".skin-tools")?.remove(); showCoinAgain(); });
    const next = button("Next", showQuestions, true); next.disabled = !outline; next.classList.add("skin-next");
  }
  function showCoinAgain() { to("coin", STEP_COIN_FIX); coinReady(); }
  function tapSpot(p: Pt) {
    const found = prepareSpot(pixels!, p, { ppmm: pxPerMm(coin!, scale_.mm), coin: coin! });
    patch = found.ok ? found : null; level = 0;
    const slider = stage.querySelector<HTMLInputElement>(".skin-slider input"); if (slider) { slider.value = "0"; slider.disabled = !patch; }
    if (!patch) { outline = null; say(SPOT_EDGE); markReady(); return; }
    regrow();
    // Found: up close, so the outline and its two widths can be seen and checked.
    if (outline) { const xs = outline.map(q => q[0]), ys = outline.map(q => q[1]); viewer?.closeUp([(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2], 3.2 * Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))); }
  }
  function regrow() {
    if (!patch) return;
    const found = spotOutline(patch, level);
    outline = found.ok ? found.outline : null; made = level === 0 ? "auto" : "adjusted";
    say(found.ok ? "" : SPOT_EDGE);
    markReady();
  }
  function markReady() {
    const next = actions.querySelector<HTMLButtonElement>(".skin-next"); if (next) next.disabled = !outline;
    if (outline && coin) {
      const f = spotFigures(outline, coin, scale_.mm);
      say(`${mm(f.width_mm)} across, ${mm(f.across_mm)} the other way.`);
      root.dataset.figures = JSON.stringify({ width_mm: f.width_mm, across_mm: f.across_mm, area_mm2: f.area_mm2, made });
    }
    viewer?.draw();
  }

  /* ---------- 6. three questions, then save ---------- */
  function showQuestions() {
    viewer?.destroy(); viewer = null;
    to("questions", STEP_QUESTIONS);
    const list = el("div", "", "skin-questions");
    for (const q of QUESTIONS) {
      const row = el("div", "", "skin-question-row"), yes = el("button", "Yes"), no = el("button", "No");
      row.setAttribute("role", "group"); row.setAttribute("aria-label", q.text);
      yes.type = no.type = "button";
      const set = (v: boolean | undefined) => { if (v === undefined) delete answers[q.key]; else answers[q.key] = v; yes.setAttribute("aria-pressed", String(v === true)); no.setAttribute("aria-pressed", String(v === false)); };
      yes.onclick = () => set(answers[q.key] === true ? undefined : true); no.onclick = () => set(answers[q.key] === false ? undefined : false);
      set(answers[q.key]);
      const pair = el("div", "", "skin-yes-no"); pair.append(yes, no);
      row.append(el("p", q.text), pair); list.append(row);
    }
    stage.replaceChildren(list);
    button("Back", () => { showCoinAgainForMark(); });
    button("Save", () => void save(), true);
  }
  function showCoinAgainForMark() { mountViewer(); showMark(); markReady(); }
  async function save() {
    if (!photo || !coin || !outline || !spot) return;
    to("saving", "Saving…");
    stage.replaceChildren();
    try {
      const f = spotFigures(outline, coin, scale_.mm), centre = f.centre, side = Math.round(thumbField(f.width_mm) * f.px_per_mm);
      const thumb = el("canvas"); thumb.width = thumb.height = THUMB_PX;
      const g = thumb.getContext("2d")!, k = THUMB_PX / side, x = centre[0] - side / 2, y = centre[1] - side / 2;
      g.fillStyle = "#000"; g.fillRect(0, 0, THUMB_PX, THUMB_PX); g.setTransform(k, 0, 0, k, -x * k, -y * k); g.imageSmoothingQuality = "high"; g.drawImage(photo, 0, 0);
      const [full, small] = await Promise.all([toBlob(photo, 0.92), toBlob(thumb, 0.85)]);
      const check = await api<BodyCheck>("/skin/sessions", "POST", {
        kind: "skin", spot: spot.id, scale, coin: { ...coin, made: coinMade }, outline, made, answers,
        figures: { px_per_mm: f.px_per_mm, width_mm: f.width_mm, across_mm: f.across_mm, area_mm2: f.area_mm2 },
        photo: { w: photo.width, h: photo.height, jpeg: await base64(full) },
        thumb: { x, y, side, px: THUMB_PX, jpeg: await base64(small) }, device: platform(),
      });
      if (closed) return;
      await result(check);
    } catch (e) {
      if (closed) return;
      to("questions", STEP_QUESTIONS); stage.replaceChildren();
      const why = (e as Error).message;
      say(e instanceof TypeError || !why ? "That could not be saved. Check the connection and try again." : why);
      button("Save again", () => void save(), true); button("Cancel", close);
    }
  }

  /* ---------- 7. the result ---------- */
  async function result(check: BodyCheck) {
    to("result", "Saved.");
    let page: SpotPage | null = null;
    try { page = await api<SpotPage>(`/skin/spots/${encodeURIComponent(spot!.id)}`); } catch { /* the words alone */ }
    if (closed) return;
    const words = el("p", check.words, "check-words skin-result-words");
    stage.replaceChildren(...(page ? [pairView(page.sessions, { zone: page.zone, box: Math.min(160, Math.floor((innerWidth - 64) / 2)) })] : []), words);
    button("Done", close, true);
    button("Another spot", () => { spot = null; o.spot = undefined; void load(); });
  }

  to("spot", STEP_SPOT);
  void load();
  return { close };
}
