// The phone's Scan page: the back camera, a barcode read (readBarcode, barcode.ts), the product looked up on the PC
// (his foods, the answers kept there, then Open Food Facts), its panel with a serve stepper, the meal, Save. A barcode
// not found: "Not found. Photograph the nutrition panel." and the photo goes to his bot with a fixed instruction to read
// it with save_food_label. A phone that can't read barcodes in the app: type the numbers, or send a photo of the
// barcode to the bot. The camera is asked for only here, and stopped on a read, on Back and when the page is put away.
import "./food.css";
import { body, Offline } from "../training/api";
import { readBarcode, canRead } from "./barcode";
import { chooser } from "./add";
import { energy, type Entry, type FoodScreen, type Lookup, type Meal } from "./types";

export type ScanOptions = { practice?: boolean; onClose?: () => void };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text: string, cls = "", label?: string) => { const b = el("button", text, cls); b.type = "button"; if (label) b.setAttribute("aria-label", label); return b; };
/** The fixed words that go to the bot with a photo. */
export const PANEL_WORDS = (code: string) => `This is the nutrition panel of a packet whose barcode ${code} wasn't found. Read the panel and save it with save_food_label (the figures per 100 g, or per 100 mL for a drink, as printed, the serve size and this barcode), then ask me how much I had and log it.`;
export const BARCODE_WORDS = "This is a photo of a packet's barcode. Read its digits and look it up with find_food, then ask me how much I had and log it.";

/** A photo for the bot: upright, long side at most 2,000 px (enough to read a panel), sent, then handed to the phone's
 * conversation with the words (the phone app sends it as one message, as a typed message with photos goes). */
async function sendPhoto(file: Blob, text: string) {
  const url = URL.createObjectURL(file);
  let blob: Blob = file;
  try {
    const img = new Image(); img.src = url; await img.decode();
    const k = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    blob = await new Promise<Blob>((ok, no) => c.toBlob(b => b ? ok(b) : no(new Error("no photo")), "image/jpeg", 0.9));
  } catch { /* send it as taken */ } finally { URL.revokeObjectURL(url); }
  const { postPicture } = await import("../../phone/photos");
  const sent = await postPicture(blob, "photo", () => undefined);
  dispatchEvent(new CustomEvent("tavi:ask-bot", { detail: { text, files: [sent.file] } }));
}

export function openScan(o: ScanOptions = {}) {
  if (document.querySelector(".fd")) return () => undefined;
  const root = el("div", "", "fd fd-scan");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Scan");
  const top = el("header", "", "fd-top"), back = button("Back", "fd-back");
  top.append(back, el("h1", "Scan"));
  const error = el("p", "", "fd-error"); error.setAttribute("role", "alert");
  const list = el("main", "", "fd-list");
  root.append(top, error, list);
  document.body.append(root);
  let closed = false, stream: MediaStream | null = null, timer = 0, busy = false, meal: Meal = "snack";
  const fail = (e: unknown) => { error.textContent = e instanceof Offline ? "Can't reach the PC. Check the connection and try again." : (e as Error).message; };
  const stop = () => { clearInterval(timer); stream?.getTracks().forEach(t => t.stop()); stream = null; };
  const close = () => { if (closed) return; closed = true; stop(); document.removeEventListener("visibilitychange", onHide); removeEventListener("pagehide", stop); document.removeEventListener("keydown", onKey); root.remove(); o.onClose?.(); };
  const onHide = () => { if (document.hidden) { stop(); if (root.dataset.step === "camera") root.dataset.step = "paused"; } else if (root.dataset.step === "paused") void camera(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
  document.addEventListener("visibilitychange", onHide); addEventListener("pagehide", stop); document.addEventListener("keydown", onKey);
  back.onclick = close;

  /** Type the numbers, or photograph the barcode for the bot. */
  function typed(why: string) {
    const box = el("section", "", "fd-sheet"); box.setAttribute("aria-label", "Type the barcode");
    box.append(el("p", why, "fd-status"));
    const form = el("form", "", "fd-type"), input = el("input"); input.inputMode = "numeric"; input.autocomplete = "off"; input.setAttribute("aria-label", "Barcode numbers"); input.placeholder = "Numbers under the barcode";
    const go = button("Look up", "fd-main"); go.type = "submit";
    form.append(input, go);
    form.onsubmit = e => { e.preventDefault(); const code = input.value.replace(/\D/g, ""); if (!/^\d{8,14}$/.test(code)) { error.textContent = "Type the 8 to 14 numbers under the barcode."; return; } void lookup(code); };
    box.append(form, photoButton("Photograph the barcode for your bot", BARCODE_WORDS));
    return box;
  }
  function photoButton(label: string, words: string) {
    const pick = el("input"); pick.type = "file"; pick.accept = "image/*"; pick.setAttribute("capture", "environment"); pick.hidden = true;
    const b = button(label, ""); b.disabled = !!o.practice;
    b.onclick = () => pick.click();
    pick.onchange = async () => {
      const f = pick.files?.[0]; pick.value = "";
      if (!f) return;
      b.disabled = true; b.textContent = "Sending…";
      try { await sendPhoto(f, words); list.replaceChildren(el("p", "Sent to your bot. It will read it and ask how much you had.", "fd-status sent")); }
      catch { b.disabled = false; b.textContent = label; error.textContent = "Couldn't send the photo. Try again."; }
    };
    const wrap = el("div", "", "fd-actions"); wrap.append(pick, b);
    return wrap;
  }
  async function camera() {
    root.dataset.step = "camera"; error.textContent = "";
    const view = el("div", "", "fd-video"), video = el("video"); video.muted = true; video.playsInline = true; video.setAttribute("aria-label", "Camera");
    view.append(video, el("div", "", "fd-guide"));
    const status = el("p", "Point the camera at the barcode.", "fd-status"); status.setAttribute("role", "status");
    list.replaceChildren(view, status, typed("Or type the numbers under it:"));
    try {
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: "environment" }, width: { ideal: 1280 } }, audio: false }); }
      catch { stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false }); }
    } catch { status.textContent = "The camera couldn't start. Allow the camera, or type the numbers under the barcode."; root.dataset.step = "typed"; return; }
    if (closed) { stop(); return; }
    video.srcObject = stream; await video.play().catch(() => undefined);
    const canvas = document.createElement("canvas"), pen = canvas.getContext("2d", { willReadFrequently: true })!;
    clearInterval(timer);
    timer = window.setInterval(async () => {
      if (busy || closed || !video.videoWidth) return;
      busy = true;
      try {
        canvas.width = video.videoWidth; canvas.height = video.videoHeight; pen.drawImage(video, 0, 0);
        const r = await readBarcode(canvas);
        if (r === "not available") { stop(); list.replaceChildren(typed("This phone can't read barcodes in the app. Type the numbers under the barcode, or send a photo of it to your bot.")); root.dataset.step = "typed"; return; }
        if (r) { stop(); await lookup(r); }
      } finally { busy = false; }
    }, 300);
  }
  async function lookup(code: string) {
    root.dataset.step = "lookup"; root.dataset.code = code;
    list.replaceChildren(el("p", `Looking up ${code}…`, "fd-status"));
    let r: Lookup;
    try { r = await body<Lookup>(`/food/barcode/${code}`); } catch (e) { fail(e); list.replaceChildren(typed("Try again, or type the numbers.")); return; }
    if (closed) return;
    if (!r.found) {
      root.dataset.step = "missing";
      const box = el("section", "", "fd-sheet"); box.setAttribute("aria-label", "Not found");
      box.append(el("p", r.words, "fd-status"));
      if (r.reason === "not_found" || r.reason === "incomplete") box.append(photoButton("Photograph the nutrition panel", PANEL_WORDS(code)));
      const again = button("Scan another"); again.onclick = () => void camera(); box.append(again);
      list.replaceChildren(box);
      return;
    }
    root.dataset.step = "product";
    list.replaceChildren(chooser(r.choose, { meal, practice: o.practice, credit: r.credit,
      cancel: () => void camera(),
      save: async (amount, portion, m) => {
        try {
          const s = await body<{ saved: Entry[]; screen: FoodScreen }>("/food/entries", "POST", { ...(r.choose.ref ? { ref: r.choose.ref } : { barcode: code }), amount, portion, meal: m, how: "scanned" });
          root.dataset.step = "saved";
          const done = el("section", "", "fd-sheet"); done.setAttribute("aria-label", "Saved");
          const words = el("p", `Saved ${s.saved[0].words || s.saved[0].name}: ${energy(s.saved[0].kj)}. ${s.screen.words}`, "fd-status"); words.setAttribute("role", "status");
          const another = button("Scan another"), ok = button("Done", "fd-main");
          another.onclick = () => void camera(); ok.onclick = close;
          const row = el("div", "", "fd-actions"); row.append(another, ok);
          done.append(words, row); list.replaceChildren(done); ok.focus();
        } catch (e) { fail(e); }
      } }));
  }
  void (async () => {
    try { meal = (await body<FoodScreen>("/food")).meal_now; } catch { /* the meal can be chosen */ }
    if (o.practice) { list.replaceChildren(el("p", "This came from a test turn. Nothing can be saved from it.", "fd-small")); return; }
    if (!navigator.mediaDevices?.getUserMedia || !(await canRead())) { root.dataset.step = "typed"; list.replaceChildren(typed("This phone can't read barcodes in the app. Type the numbers under the barcode, or send a photo of it to your bot.")); return; }
    await camera();
  })();
  return close;
}
