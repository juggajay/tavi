// The skin spot diary's history, shared by the phone and the desktop (and by the desktop's Health space later): a
// spot's photos as crops cut around the spot and drawn at the SAME scale in mm per screen pixel so sizes compare truly,
// a small chart of its width over time, each photo's figures, his answers and the app's fixed words, and the Skin spots
// row of the Checks page. Every word comes from the PC or src/body/skin.ts; nothing here judges a spot.
import "./skin.css";
import { AREAS, DUE, NEVER_JUDGES, NO_PHOTO, PHOTOS_ON_THE_PHONE, QUESTIONS, SAME_SCALE, SIDES, SKIN_NAME, SKIN_WHAT, STAY_HERE, placeWords } from "../../../../src/body/skin";
import type { BodyCheck } from "../../../../src/body/shape";
import type { SkinScreen, SkinValues, SpotPage, SpotSummary } from "../../../../src/body/skin-shape";
import { el } from "./common";

export async function api<T>(tail: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/hq/body${tail}`, { method, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? "That could not finish. Try again in a moment.");
  return value as T;
}
export const photoUrl = (id: string, which: "photo" | "thumb") => `/api/hq/body/skin/sessions/${encodeURIComponent(id)}/${which}`;
const values = (s: BodyCheck) => s.values as SkinValues;
/** How much skin a session's thumbnail covers, in mm across. */
const fieldMm = (s: BodyCheck) => values(s).thumb.side / values(s).px_per_mm;
const day = (s: BodyCheck | { taken_at: string }, zone?: string, year = false) =>
  new Date(s.taken_at).toLocaleDateString(undefined, { timeZone: zone, day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}) });
const mm = (n: number) => `${n.toFixed(1)} mm`;
const button = (label: string, cls = "", aria?: string) => { const b = el("button", label, cls); b.type = "button"; if (aria) b.setAttribute("aria-label", aria); return b; };
/** "Delete this … for good?" asked once, in place, before anything is deleted. */
function askOnce(host: HTMLElement, question: string, yes: () => Promise<unknown>, onError: (e: Error) => void) {
  if (host.querySelector(":scope > .skin-question")) return;
  const box = el("div", "", "skin-question"), no = button("Keep it"), go = button("Delete it", "skin-danger");
  box.append(el("span", question), no, go); host.append(box); no.focus();
  no.onclick = () => box.remove();
  go.onclick = () => { go.disabled = no.disabled = true; void yes().catch(e => { box.remove(); onError(e as Error); }); };
}

/**
 * One photo's crop: `box` screen px square, `k` screen px to one mm on the skin, the spot in the middle (each thumbnail
 * is cut centred on its spot), and a 5 mm bar. Two crops drawn with the same k compare truly.
 */
export function crop(s: BodyCheck, box: number, k: number): HTMLCanvasElement {
  const v = values(s), c = el("canvas", "", "skin-crop"), dpr = Math.min(3, globalThis.devicePixelRatio || 1);
  c.width = c.height = Math.round(box * dpr); c.style.width = c.style.height = `${box}px`;
  c.dataset.id = s.id; c.dataset.pxPerMm = k.toFixed(4);
  c.setAttribute("role", "img"); c.setAttribute("aria-label", `The spot ${mm(v.width_mm)} across, at the same scale as the photo beside it`);
  const g = c.getContext("2d");
  const paint = (img?: HTMLImageElement) => {
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = "#1b1c21"; g.fillRect(0, 0, box, box);
    if (img) { const size = fieldMm(s) * k; g.imageSmoothingQuality = "high"; g.drawImage(img, (box - size) / 2, (box - size) / 2, size, size); }
    const bar = 5 * k;
    g.fillStyle = "rgba(10,10,12,.6)"; g.fillRect(6, box - 27, Math.max(bar, 28) + 12, 21);
    g.fillStyle = "#fff"; g.fillRect(12, box - 13, bar, 3); g.font = "600 10px system-ui, sans-serif"; g.fillText("5 mm", 12, box - 16);
  };
  paint();
  const img = new Image(); img.decoding = "async"; img.alt = ""; img.onload = () => paint(img); img.src = photoUrl(s.id, "thumb");
  return c;
}
function figure(s: BodyCheck, box: number, k: number, zone?: string, label?: string) {
  const f = el("figure", "", "skin-figure");
  f.style.width = `${box}px`;
  const caption = el("figcaption");
  caption.append(el("span", `${label ? `${label} · ` : ""}${day(s, zone, true)}`), el("b", mm(values(s).width_mm)));
  f.append(crop(s, box, k), caption);
  return f;
}

/** The newest photo on the right, an earlier one beside it at the same scale, arrows through the earlier ones. Sessions oldest first. */
export function pairView(sessions: BodyCheck[], o: { zone?: string; box?: number } = {}) {
  const root = el("div", "", "skin-pair"), box = o.box ?? 150;
  if (!sessions.length) return root;
  const newest = sessions[sessions.length - 1];
  let left = sessions.length - 2;
  const render = () => {
    const shown = left >= 0 ? [sessions[left], newest] : [newest];
    const k = box / Math.max(...shown.map(fieldMm));
    const row = el("div", "", "skin-pair-row");
    if (left >= 0) row.append(figure(sessions[left], box, k, o.zone, "Then"));
    row.append(figure(newest, box, k, o.zone, sessions.length > 1 ? "Now" : undefined));
    const parts: Node[] = [row];
    if (sessions.length > 2) {
      const nav = el("div", "", "skin-pair-nav"), back = button("‹", "skin-arrow", "An earlier photo"), next = button("›", "skin-arrow", "A later photo");
      back.disabled = left <= 0; next.disabled = left >= sessions.length - 2;
      back.onclick = () => { left = Math.max(0, left - 1); render(); root.querySelector<HTMLButtonElement>(".skin-arrow")?.focus(); };
      next.onclick = () => { left = Math.min(sessions.length - 2, left + 1); render(); root.querySelectorAll<HTMLButtonElement>(".skin-arrow")[1]?.focus(); };
      nav.append(back, el("span", `${left + 1} of ${sessions.length - 1} earlier`), next);
      parts.push(nav);
    }
    if (sessions.length > 1) parts.push(el("p", SAME_SCALE, "skin-small"));
    root.replaceChildren(...parts);
  };
  render();
  return root;
}
/** Every photo of a spot in a row, oldest at the left, all at one scale. */
export function stripView(sessions: BodyCheck[], o: { zone?: string; box?: number } = {}) {
  const root = el("div", "", "skin-strip"), box = o.box ?? 92;
  root.setAttribute("role", "list"); root.setAttribute("aria-label", "Every photo of this spot, at one scale");
  const k = box / Math.max(...sessions.map(fieldMm));
  for (const s of sessions) { const f = figure(s, box, k, o.zone); f.setAttribute("role", "listitem"); root.append(f); }
  return root;
}
/** The width over time, oldest at the left; null under two photos. */
export function widthChart(sessions: BodyCheck[], zone?: string): SVGSVGElement | null {
  if (sessions.length < 2) return null;
  const ns = "http://www.w3.org/2000/svg", w = 300, h = 96, pad = { l: 34, r: 10, t: 10, b: 20 };
  const t = sessions.map(s => Date.parse(s.taken_at)), y = sessions.map(s => values(s).width_mm);
  const t0 = Math.min(...t), t1 = Math.max(...t), lo = Math.max(0, Math.min(...y) - 0.5), hi = Math.max(...y) + 0.5;
  const px = (v: number) => pad.l + (t1 > t0 ? (v - t0) / (t1 - t0) : 0.5) * (w - pad.l - pad.r), py = (v: number) => h - pad.b - (v - lo) / (hi - lo) * (h - pad.t - pad.b);
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("class", "skin-chart"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Width over time: ${mm(y[0])} on ${day(sessions[0], zone, true)}, ${mm(y[y.length - 1])} on ${day(sessions[sessions.length - 1], zone, true)}`);
  const add = (tag: string, attrs: Record<string, string | number>, text?: string) => { const n = document.createElementNS(ns, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); if (text) n.textContent = text; svg.append(n); return n; };
  add("line", { x1: pad.l, x2: w - pad.r, y1: h - pad.b, y2: h - pad.b, class: "skin-chart-axis" });
  add("text", { x: pad.l - 6, y: py(hi - 0.5) + 4, "text-anchor": "end", class: "skin-chart-label" }, (hi - 0.5).toFixed(1));
  add("text", { x: pad.l - 6, y: py(lo + 0.5) + 4, "text-anchor": "end", class: "skin-chart-label" }, (lo + 0.5).toFixed(1));
  add("text", { x: pad.l, y: h - 5, class: "skin-chart-label" }, day(sessions[0], zone, true));
  add("text", { x: w - pad.r, y: h - 5, "text-anchor": "end", class: "skin-chart-label" }, day(sessions[sessions.length - 1], zone, true));
  add("polyline", { points: t.map((v, i) => `${px(v).toFixed(1)},${py(y[i]).toFixed(1)}`).join(" "), class: "skin-chart-line" });
  t.forEach((v, i) => add("circle", { cx: px(v).toFixed(1), cy: py(y[i]).toFixed(1), r: 3.2, class: "skin-chart-dot" }));
  return svg;
}

/** The full photo over everything, to show a doctor; tap it to see it at full size. */
export function showFullPhoto(s: BodyCheck, zone?: string) {
  const layer = el("div", "", "skin-full"), close = button("Close", "skin-full-close"), img = el("img");
  layer.setAttribute("role", "dialog"); layer.setAttribute("aria-modal", "true"); layer.setAttribute("aria-label", `Photo from ${day(s, zone, true)}`);
  img.src = photoUrl(s.id, "photo"); img.alt = `The photo from ${day(s, zone, true)}, ${mm(values(s).width_mm)} across`;
  img.onclick = () => layer.classList.toggle("actual");
  const done = () => { layer.remove(); removeEventListener("keydown", key); };
  const key = (e: KeyboardEvent) => { if (e.key === "Escape") done(); };
  close.onclick = done; addEventListener("keydown", key);
  layer.append(close, el("p", `${day(s, zone, true)} · ${mm(values(s).width_mm)} across · ${mm(values(s).across_mm)} the other way`, "skin-full-words"), img);
  document.body.append(layer); close.focus();
}

const answered = (s: BodyCheck) => QUESTIONS.filter(q => values(s).answers[q.key] !== undefined).map(q => `${q.text} ${values(s).answers[q.key] ? "Yes" : "No"}.`);
function placeLine(spot: SpotSummary) { return [placeWords(spot.area, spot.side), spot.notes].filter(Boolean).join(" · "); }
function spotForm(spot: SpotSummary | null, onSave: (v: { name: string; area: string; side: string; notes: string }) => Promise<void>, onCancel: () => void) {
  const form = el("form", "", "skin-form"), name = el("input"), area = el("select"), side = el("select"), notes = el("input"), error = el("p", "", "skin-error");
  name.value = spot?.name ?? ""; name.maxLength = 80; name.required = true; name.placeholder = "Left forearm, near the elbow";
  notes.value = spot?.notes ?? ""; notes.maxLength = 500; notes.placeholder = "Optional";
  for (const a of AREAS) { const opt = el("option", a.charAt(0).toUpperCase() + a.slice(1)); opt.value = a; area.append(opt); }
  for (const s of SIDES) { const opt = el("option", s ? s.charAt(0).toUpperCase() + s.slice(1) : "Not said"); opt.value = s; side.append(opt); }
  area.value = spot?.area ?? "forearm"; side.value = spot?.side ?? "";
  const field = (label: string, input: HTMLElement) => { const l = el("label", "", "skin-field"); l.append(el("span", label), input); return l; };
  const save = button("Save", "skin-main"), cancel = button("Cancel");
  save.type = "submit"; error.setAttribute("role", "alert");
  const row = el("div", "", "skin-row"); row.append(save, cancel);
  form.append(field("Name", name), field("Where", area), field("Side", side), field("Notes", notes), error, row);
  form.onsubmit = e => { e.preventDefault(); save.disabled = true; void onSave({ name: name.value.trim(), area: area.value, side: side.value, notes: notes.value.trim() }).catch(err => { error.textContent = (err as Error).message; save.disabled = false; }); };
  cancel.onclick = onCancel;
  queueMicrotask(() => name.focus());
  return form;
}
export { spotForm };

export type HistoryOptions = { phone: boolean; practice?: boolean; onPhotograph?: (spot: string) => void; onBack?: () => void; onChanged?: () => void };
/** A spot's own page: its photos side by side at one scale, a chart of its width, each photo's figures and words. */
export function spotHistory(host: HTMLElement, spotId: string, o: HistoryOptions) {
  const root = el("section", "", "skin-history"); host.append(root);
  let closed = false;
  const error = el("p", "", "skin-error"); error.setAttribute("role", "alert");
  const fail = (e: Error) => { if (!closed) error.textContent = e.message; };
  const render = async () => {
    let page: SpotPage;
    try { page = await api<SpotPage>(`/skin/spots/${encodeURIComponent(spotId)}`); } catch (e) { fail(e as Error); if (!root.childElementCount) root.append(error); return; }
    if (closed) return;
    const { spot, sessions, zone } = page, parts: Node[] = [];
    if (o.onBack) { const back = button("‹ All spots", "skin-back"); back.onclick = o.onBack; parts.push(back); }
    const head = el("div", "", "skin-spot-head"), title = el("div");
    title.append(el("h3", spot.name), el("p", placeLine(spot), "skin-place"));
    head.append(title);
    if (spot.due && !spot.archived_at) head.append(el("span", spot.last ? DUE : NO_PHOTO, "skin-due"));
    parts.push(head);
    const tools = el("div", "", "skin-row");
    if (o.phone && !spot.archived_at) { const go = button("Photograph it", "skin-main"); go.disabled = !!o.practice; go.onclick = () => o.onPhotograph?.(spot.id); tools.append(go); }
    const rename = button("Rename"), away = button(spot.archived_at ? "Bring back" : "Put away"), remove = button("Delete spot", "", `Delete ${spot.name} and all its photos`);
    rename.disabled = away.disabled = remove.disabled = !!o.practice;
    rename.onclick = () => { root.querySelector(".skin-form")?.remove(); tools.after(spotForm(spot, async v => { await api(`/skin/spots/${spot.id}`, "POST", v); o.onChanged?.(); await render(); }, () => root.querySelector(".skin-form")?.remove())); };
    away.onclick = () => void api(`/skin/spots/${spot.id}`, "POST", { archived: !spot.archived_at }).then(() => { o.onChanged?.(); return render(); }, fail);
    remove.onclick = () => askOnce(tools, `Delete ${spot.name} and its ${sessions.length === 1 ? "photo" : `${sessions.length} photos`} for good?`, async () => { await api(`/skin/spots/${spot.id}`, "DELETE"); o.onChanged?.(); o.onBack?.(); }, fail);
    tools.append(rename, away, remove);
    parts.push(tools, error);
    if (!o.phone) parts.push(el("p", PHOTOS_ON_THE_PHONE, "skin-note"));
    if (!sessions.length) parts.push(el("p", "No photos of this spot yet.", "skin-words"));
    else {
      // Two crops side by side across the page's width (on a phone about 150 px each).
      parts.push(pairView(sessions, { zone, box: Math.max(110, Math.min(o.phone ? 170 : 220, Math.floor(((root.clientWidth || 320) - 14) / 2))) }));
      if (sessions.length > 2) parts.push(stripView(sessions, { zone }));
      const chart = widthChart(sessions, zone); if (chart) parts.push(chart);
      const list = el("ol", "", "skin-sessions"); list.setAttribute("aria-label", `${spot.name}: every photo, newest first`);
      for (const s of [...sessions].reverse()) {
        const v = values(s), row = el("li"), top = el("div", "", "skin-session-top");
        top.append(el("span", day(s, zone, true), "skin-session-day"), el("span", `${mm(v.width_mm)} × ${mm(v.across_mm)} · ${v.area_mm2.toFixed(1)} sq mm`, "skin-session-figures"));
        row.append(top, el("p", s.words, "skin-words"));
        for (const line of answered(s)) row.append(el("p", line, "skin-answer"));
        if (v.flat < 0.85) row.append(el("p", "The phone was tilted for this one.", "skin-answer"));
        const acts = el("div", "", "skin-row"), full = button("Full photo", "", `The full photo from ${day(s, zone, true)}`), del = button("Delete", "", `Delete the photo from ${day(s, zone, true)}`);
        del.disabled = !!o.practice;
        full.onclick = () => showFullPhoto(s, zone);
        del.onclick = () => askOnce(acts, "Delete this photo for good?", async () => { await api(`/checks/${encodeURIComponent(s.id)}`, "DELETE"); o.onChanged?.(); await render(); }, fail);
        acts.append(full, del); row.append(acts); list.append(row);
      }
      parts.push(list);
    }
    parts.push(el("p", STAY_HERE, "skin-small"));
    root.replaceChildren(...parts);
  };
  root.append(el("p", "Opening the spot…", "skin-small"));
  void render();
  return { refresh: render, destroy: () => { closed = true; root.remove(); } };
}

/**
 * The Skin spots row of the Checks page: his spots with their last photo, width and date, "Photos due", and each spot's
 * page in its place (openSpot: open that one's page straight away, as after photographing it).
 */
export function skinRow(screen: SkinScreen, o: { phone: boolean; practice?: boolean; zone: string; start: (spot?: string) => void; openSpot?: string }) {
  const card = el("article", "", "body-check skin-card");
  card.dataset.kind = "skin";
  let page: ReturnType<typeof spotHistory> | null = null;
  const list = () => {
    page?.destroy(); page = null;
    const top = el("div", "", "body-check-top"), title = el("div");
    title.append(el("h2", SKIN_NAME), el("p", SKIN_WHAT, "body-what"));
    top.append(title);
    if (o.phone) { const go = el("button", "Photograph", "body-start"); go.type = "button"; go.disabled = !!o.practice; go.setAttribute("aria-label", "Photograph a skin spot"); go.onclick = () => o.start(); top.append(go); }
    const parts: Node[] = [top, el("p", NEVER_JUDGES, "body-small")];
    if (!o.phone) parts.push(el("p", PHOTOS_ON_THE_PHONE, "body-small"));
    const row = (s: SpotSummary) => {
      const li = el("li"), b = button("", "skin-spot-row", `${s.name}: open its photos`);
      const thumb = s.last ? el("img", "", "skin-thumb") : el("span", "", "skin-thumb skin-thumb-none");
      if (s.last && thumb instanceof HTMLImageElement) { thumb.src = photoUrl(s.last.id, "thumb"); thumb.alt = ""; thumb.loading = "lazy"; }
      const text = el("span", "", "skin-spot-text");
      text.append(el("b", s.name), el("span", placeLine(s), "skin-place"), el("span", s.last ? `${mm(s.last.width_mm)} · ${day(s.last, o.zone, true)}` : NO_PHOTO, "skin-last"));
      b.append(thumb, text);
      if (s.due && s.last) b.append(el("span", DUE, "skin-due"));
      b.onclick = () => open(s.id);
      li.append(b); return li;
    };
    if (screen.spots.length) { const ul = el("ul", "", "skin-spots"); ul.setAttribute("aria-label", "Your spots"); for (const s of screen.spots) ul.append(row(s)); parts.push(ul); }
    else parts.push(el("p", o.phone ? "No spots yet. Press Photograph to add the first." : "No spots yet.", "body-words skin-empty"));
    if (screen.archived.length) {
      const more = el("details", "", "skin-archived"), ul = el("ul", "", "skin-spots");
      more.append(el("summary", `Put away (${screen.archived.length})`)); for (const s of screen.archived) ul.append(row(s)); more.append(ul);
      parts.push(more);
    }
    card.replaceChildren(...parts);
  };
  // Back to the list: read again, as a photo, a name or a delete may have changed it.
  const back = () => { page?.destroy(); page = null; void api<SkinScreen>("/skin").then(next => { screen = next; list(); }, () => list()); };
  const open = (spot: string) => {
    card.replaceChildren();
    page = spotHistory(card, spot, { phone: o.phone, practice: o.practice, onPhotograph: id => o.start(id), onBack: back });
  };
  if (o.openSpot && [...screen.spots, ...screen.archived].some(s => s.id === o.openSpot)) open(o.openSpot); else list();
  return card;
}
