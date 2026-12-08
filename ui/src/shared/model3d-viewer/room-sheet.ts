// See it in the room, on an iPhone or iPad: the model's one button opens this small sheet of choices over the lower part
// of the viewer, and its last control is the link into Apple's own viewer (AR Quick Look). iOS opens that viewer only
// from a real tap on an <a rel="ar"> holding an <img>, so the file is made before he taps: made again whenever a choice
// changes, the link saying "Preparing…" meanwhile. The choices: the size (true size to 1:50, the last one remembered on
// the phone), whether fingers can resize it (never at true size), how far back it stands from the spot he taps, which
// way it faces (as he is looking at it in the 3D view when the sheet opens, then turned in 15° or 90° steps, with a
// small view from above drawn to scale), and the trial's buttons in the room. The file itself is room.ts's.
// Loaded with the viewer, never in the phone's first load.
import "./room-sheet.css";
import type { ModelPayload } from "../../../../src/shared/protocol";
import type { BuiltModel } from "../../../../src/shared/model3d/build";
import { ROOM_BACKS, ROOM_SIZES, facing, lookingTurn, normTurn, roomLink, roomPlan, sizeWords, type RoomOpts } from "./room";

export type RoomHost = {
  payload: ModelPayload;
  built: BuiltModel;
  /** Where the 3D view's camera is, from the point it looks at: x and y in the model's own frame (z up, front -y). */
  looking(): [number, number];
  /** A small picture of the view, for the link. */
  picture(): Promise<Blob>;
  /** The room file for these choices. */
  file(o: RoomOpts): Promise<Blob>;
  /** The first time the sheet opens: the true-size file saved on the PC as before. Rejects with a plain sentence. */
  save(): Promise<void>;
};
export type RoomChoice = { scale: number; turn: number; back: number; pinch: boolean; buttons: boolean };

const KEPT = "tavi-room-size";
const sizeName = (n: number) => (n === 1 ? "Full size" : `1:${n}`);
const icon = (d: string) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const TURN_ICON = { left: icon('<path d="M6.2 6.6A6 6 0 1 1 4.5 12"/><path d="M6.6 2.8v4H2.6"/>'), right: icon('<path d="M13.8 6.6A6 6 0 1 0 15.5 12"/><path d="M13.4 2.8v4h4"/>') };
const CLOSE_ICON = icon('<path d="M5 5l10 10M15 5 5 15"/>');
let count = 0;

/** The sheet, inside the viewer's root. close: take it away (and every file it made); it calls done when closed. */
export function openRoomSheet(layer: HTMLElement, host: RoomHost, done: () => void): { el: HTMLElement; close(): void } {
  const id = `rs-${++count}`;
  let kept = 1;
  try { kept = Number(localStorage.getItem(KEPT)) || 1; } catch { /* a private window */ }
  const looked = lookingTurn(host.looking());
  const c: RoomChoice = { scale: (ROOM_SIZES as readonly number[]).includes(kept) ? kept : 1, turn: looked, back: 0, pinch: true, buttons: false };
  let lookedNow = looked;

  const el = document.createElement("section");
  el.className = "rs";
  el.id = id;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-labelledby", `${id}-t`);
  el.tabIndex = -1;
  const chips = (what: string, values: readonly number[], name: (v: number) => string) => `<div class="rs-chips" role="group" aria-labelledby="${id}-${what}">${values.map((v) => `<button type="button" class="rs-chip" data-${what}="${v}" aria-pressed="false">${name(v)}</button>`).join("")}</div>`;
  const toggle = (what: string, label: string) => `<div class="rs-line"><span class="rs-label" id="${id}-${what}">${label}</span><button type="button" class="rs-switch" role="switch" data-switch="${what}" aria-checked="false" aria-labelledby="${id}-${what}"><span></span></button></div>`;
  el.innerHTML =
    `<header class="rs-head"><h2 class="rs-title" id="${id}-t">See it in the room</h2><button type="button" class="rs-close" aria-label="Close">${CLOSE_ICON}</button></header>` +
    `<div class="rs-body">` +
    `<div class="rs-part"><span class="rs-label" id="${id}-size">Size</span>${chips("size", ROOM_SIZES, sizeName)}<p class="rs-note rs-size" aria-live="polite"></p></div>` +
    `<div class="rs-part">${toggle("pinch", "Resize with fingers")}<p class="rs-note rs-pinch-note"></p></div>` +
    `<div class="rs-part"><span class="rs-label" id="${id}-back">Stand back</span>${chips("back", ROOM_BACKS, (v) => (v ? `${v} m` : "None"))}<p class="rs-note rs-back-note"></p></div>` +
    `<div class="rs-part"><span class="rs-label" id="${id}-face">Which way it faces</span><div class="rs-face">` +
    `<figure class="rs-plan"><svg viewBox="0 0 200 140" role="img" aria-label="From above"></svg><figcaption class="rs-note rs-facing" aria-live="polite"></figcaption></figure>` +
    `<div class="rs-turns" role="group" aria-labelledby="${id}-face"><button type="button" class="rs-look" data-look aria-pressed="true">As I'm looking at it now</button>` +
    `<button type="button" class="rs-turn" data-turn="15" aria-label="Turn 15° anticlockwise">${TURN_ICON.left}15°</button><button type="button" class="rs-turn" data-turn="-15" aria-label="Turn 15° clockwise">${TURN_ICON.right}15°</button>` +
    `<button type="button" class="rs-turn" data-turn="90" aria-label="Turn 90° anticlockwise">${TURN_ICON.left}90°</button><button type="button" class="rs-turn" data-turn="-90" aria-label="Turn 90° clockwise">${TURN_ICON.right}90°</button></div></div></div>` +
    `<div class="rs-part">${toggle("buttons", "Buttons in the room (trial)")}<p class="rs-note">Discs by the model turn it, move it and change its size when you tap them. Untried: they may do nothing yet.</p></div>` +
    `<p class="rs-note rs-saved" role="status"></p>` +
    `</div>` +
    `<footer class="rs-foot"><a class="rs-go" rel="ar" aria-disabled="true" data-ready="0"><img alt="" width="34" height="34"><span class="rs-go-words">Preparing…</span></a></footer>`;
  layer.append(el);
  layer.classList.add("is-room-open");

  const $ = <T extends Element>(s: string) => el.querySelector(s) as T;
  const link = $<HTMLAnchorElement>(".rs-go"), img = link.querySelector("img")!, words = $<HTMLElement>(".rs-go-words");
  const urls: string[] = [];
  let fileUrl = "", gen = 0, timer: ReturnType<typeof setTimeout> | undefined, dead = false;
  void host.picture().then((b) => { if (dead) return; const u = URL.createObjectURL(b); urls.push(u); img.src = u; }).catch(() => undefined);
  void host.save().catch((e) => { if (!dead) $<HTMLElement>(".rs-saved").textContent = e instanceof Error ? e.message : "The room file could not be saved on the PC."; });

  /** Everything on the sheet as the choices are now; the link made again if the file would differ. */
  function show(remake = true) {
    for (const b of el.querySelectorAll<HTMLElement>("[data-size]")) b.setAttribute("aria-pressed", String(Number(b.dataset.size) === c.scale));
    for (const b of el.querySelectorAll<HTMLElement>("[data-back]")) b.setAttribute("aria-pressed", String(Number(b.dataset.back) === c.back));
    const full = c.scale === 1, pinch = $<HTMLButtonElement>('[data-switch="pinch"]');
    pinch.setAttribute("aria-checked", String(!full && c.pinch));
    pinch.disabled = full;
    pinch.closest(".rs-part")!.classList.toggle("is-full", full);
    $<HTMLElement>('[data-switch="buttons"]').setAttribute("aria-checked", String(c.buttons));
    $<HTMLElement>("[data-look]").setAttribute("aria-pressed", String(c.turn === lookedNow));
    $<HTMLElement>(".rs-pinch-note").textContent = full ? "Full size stays true size, so it lines up with a real floor."
      : c.pinch ? "Pinch it bigger or smaller once it's down." : `It stays at ${sizeName(c.scale)}.`;
    $<HTMLElement>(".rs-back-note").textContent = c.back
      ? "It sits that far past the spot you tap, marked with a blue ring. Twisting swings it round the ring."
      : "It goes down where you tap.";
    const plan = roomPlan(host.payload, c, host.built);
    $<HTMLElement>(".rs-size").textContent = sizeWords(plan.size);
    $<HTMLElement>(".rs-facing").textContent = facing(c.turn);
    drawPlan($<SVGSVGElement>(".rs-plan svg"), plan);
    // the choices as they are now, for the tests
    Object.assign(el.dataset, { nowSize: String(c.scale), nowTurn: String(c.turn), nowBack: String(c.back), nowPinch: String(!full && c.pinch), nowButtons: String(c.buttons) });
    if (remake) make();
  }
  /** The link: not tappable while its file is being made, then pointing at the new one. */
  function make() {
    const mine = ++gen, opts: RoomOpts = { scale: c.scale, turn: c.turn, back: c.back, buttons: c.buttons }, pinch = c.pinch;
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
    link.dataset.ready = "0";
    link.classList.remove("is-failed");
    words.textContent = "Preparing…";
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const blob = await host.file(opts);
        if (dead || mine !== gen) return;
        if (fileUrl) URL.revokeObjectURL(fileUrl);
        fileUrl = URL.createObjectURL(blob);
        link.href = roomLink(fileUrl, opts.scale!, pinch);
        link.removeAttribute("aria-disabled");
        link.dataset.ready = "1";
        link.dataset.made = JSON.stringify(opts);
        words.textContent = "See it in the room";
      } catch {
        if (dead || mine !== gen) return;
        link.classList.add("is-failed");
        words.textContent = "Couldn't make it. Tap to try again.";
      }
    }, 120);
  }
  link.addEventListener("click", (e) => {
    if (link.dataset.ready === "1") return; // Apple's viewer takes it from here
    e.preventDefault();
    if (link.classList.contains("is-failed")) make();
  });
  el.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("button");
    if (!b || !el.contains(b)) return;
    if (b.classList.contains("rs-close")) return close();
    if (b.dataset.size) {
      c.scale = Number(b.dataset.size);
      try { localStorage.setItem(KEPT, String(c.scale)); } catch { /* a private window */ }
    } else if (b.dataset.back) c.back = Number(b.dataset.back);
    else if (b.dataset.turn) c.turn = normTurn(c.turn + Number(b.dataset.turn));
    else if (b.dataset.look !== undefined) c.turn = lookedNow = lookingTurn(host.looking());
    else if (b.dataset.switch === "pinch") c.pinch = !c.pinch;
    else if (b.dataset.switch === "buttons") c.buttons = !c.buttons;
    else return;
    show();
  });
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  addEventListener("keydown", onKey, true);
  function close() {
    if (dead) return;
    dead = true;
    clearTimeout(timer);
    removeEventListener("keydown", onKey, true);
    for (const u of [...urls, fileUrl]) if (u) URL.revokeObjectURL(u);
    el.remove();
    layer.classList.remove("is-room-open");
    done();
  }
  show();
  el.focus({ preventScroll: true });
  return { el, close };
}

/** From above, to scale: each part's outline, the spot he taps (a ring, when it stands back) with the distance to its
 *  near side, and an arrow where he stands. Him at the bottom, looking up the picture. */
function drawPlan(svg: SVGSVGElement, plan: ReturnType<typeof roomPlan>) {
  const W = 200, top = 10, bottom = 100, left = 12, right = W - 12;
  const pts = [...plan.hulls.flat(), ...(plan.ground ?? [])];
  if (plan.back > 0) pts.push([0, 0]);
  if (!pts.length) return void (svg.innerHTML = "");
  const xs = pts.map((p) => p[0]), zs = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const s = Math.min((right - left) / Math.max(x1 - x0, 1e-6), (bottom - top) / Math.max(z1 - z0, 1e-6));
  const X = (x: number) => W / 2 + (x - (x0 + x1) / 2) * s, Y = (z: number) => bottom - (z1 - z) * s;
  const f = (n: number) => n.toFixed(1);
  const poly = (h: [number, number][], cls: string) => `<polygon class="${cls}" points="${h.map(([x, z]) => `${f(X(x))},${f(Y(z))}`).join(" ")}"/>`;
  let shapes = (plan.ground ? poly(plan.ground, "rs-ground") : "") + plan.hulls.map((h) => poly(h, "rs-part-shape")).join("");
  if (plan.back > 0) {
    // the model is a dot when it is small and far: at least something to see
    const hx = plan.hulls.flat().map((p) => p[0]), hz = plan.hulls.flat().map((p) => p[1]);
    const w = (Math.max(...hx) - Math.min(...hx)) * s, d = (Math.max(...hz) - Math.min(...hz)) * s;
    if (w < 3 && d < 3) shapes += `<circle class="rs-part-dot" cx="${f(X((Math.max(...hx) + Math.min(...hx)) / 2))}" cy="${f(Y((Math.max(...hz) + Math.min(...hz)) / 2))}" r="2"/>`;
    const ny = Y(plan.near), ty = Y(0), tx = X(0);
    shapes += `<line class="rs-gap" x1="${f(tx)}" y1="${f(ty - 6)}" x2="${f(tx)}" y2="${f(ny + 1)}"/><text class="rs-gap-words" x="${f(tx + 6)}" y="${f((ty + ny) / 2 + 3)}">${plan.back} m</text>`;
    shapes += `<circle class="rs-tap" cx="${f(tx)}" cy="${f(ty)}" r="5"/>` + you(tx, ty + 9);
  } else shapes += you(X((x0 + x1) / 2), bottom + 9); // in front of it, where he will stand to look
  svg.innerHTML = shapes;
}
const you = (x: number, y: number) => `<path class="rs-you" d="M${x.toFixed(1)} ${y.toFixed(1)}l6 9h-12z"/><text class="rs-you-words" x="${x.toFixed(1)}" y="${(y + 21).toFixed(1)}">You</text>`;
