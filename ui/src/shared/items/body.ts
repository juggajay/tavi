// Checks: the body checks taken on the phone, with each one's last result and a short history. On the phone each has
// a Start button that opens its own full-screen screen; on the desktop the page only shows the history, since the
// checks use the phone's camera and screen. The words come from the server, worked out there in code.
import type { BodyCheck, BodyPayload, ChecksScreen, Kind, PulseValues, AlertValues, EyesValues, SightValues } from "../../../../src/body/shape";
import { EYES_NOTHING_KEPT, NOT_MEDICAL, ON_THE_PHONE, SAME_TIME, SIGHT_LIMITS } from "../../../../src/body/words";
import { FACE_WHAT, faceKept, faceLimits } from "../../../../src/body/face-words";
import type { FaceValues } from "../../../../src/body/face-shape";
import "./body.css";
import { skinRow } from "../checks/skin-history";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; if (cls) node.className = cls; return node;
};
async function request<T>(tail = "", method = "GET"): Promise<T> {
  const response = await fetch(`/api/hq/body${tail}`, { method, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" } });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error ?? "That could not finish. Try again in a moment.");
  return value as T;
}
const CHECKS: { kind: Exclude<Kind, "skin">; name: string; what: string }[] = [
  { kind: "pulse", name: "Morning check", what: "Pulse and recovery measure from a fingertip over the back camera. About a minute." },
  { kind: "alert", name: "Alertness test", what: "Tap the moment a counter starts. 3 minutes." },
  { kind: "eyes", name: "Eye check", what: "Blinks and the whites of your eyes, from the front camera. 25 seconds." },
  { kind: "face", name: "Face check", what: FACE_WHAT },
  { kind: "sight", name: "Vision test", what: "A turning E, one eye at a time, at 40 cm. Once a month is plenty." },
];
/** Under each check's name, where it has one: a fixed line about it. */
const UNDER: Partial<Record<Kind, string>> = { pulse: SAME_TIME, eyes: EYES_NOTHING_KEPT, sight: SIGHT_LIMITS };
const two = (n: number) => n.toFixed(2);
/** A row's short figure: never a number from a reading that could not be read. */
function short(c: BodyCheck) {
  if (c.quality === "poor") return c.kind === "pulse" || c.kind === "eyes" || c.kind === "face" ? "Couldn't read" : c.kind === "sight" ? "Didn't finish" : "Didn't count";
  if (c.kind === "face") { const v = c.values as FaceValues; return v.pulse === undefined ? "Taken" : `Face pulse ${v.pulse}`; }
  if (c.kind === "pulse") { const v = c.values as PulseValues; return v.rmssd === undefined ? `Pulse ${v.pulse}` : `Pulse ${v.pulse} · Recovery ${Math.round(v.rmssd)}`; }
  if (c.kind === "eyes") { const v = c.values as EyesValues; return `${Math.round(v.blinks_per_min!)} a minute${v.median_ms === undefined ? "" : ` · ${v.median_ms} ms`}`; }
  if (c.kind === "sight") { const v = c.values as SightValues; return `Right ${two(v.right!.score)} · Left ${two(v.left!.score)}`; }
  const v = c.values as AlertValues;
  return `${v.median_ms} ms · ${v.lapses} ${v.lapses === 1 ? "lapse" : "lapses"}`;
}
/** What each check's small line follows: the pulse, and blinks a minute. */
const SPARK: Partial<Record<Kind, { value: (c: BodyCheck) => number | undefined; label: string; pad: number }>> = {
  pulse: { value: c => (c.values as PulseValues).pulse, label: "Pulse over the last", pad: 2 },
  eyes: { value: c => (c.values as EyesValues).blinks_per_min, label: "Blinks a minute over the last", pad: 1 },
};
/** A small line through the last readings, oldest at the left, when there are three or more. */
function sparkline(kind: Kind, history: BodyCheck[]) {
  const spark = SPARK[kind];
  if (!spark) return null;
  const points = history.filter(c => c.quality !== "poor" && c.kind === kind).map(spark.value).filter((v): v is number => typeof v === "number").map(v => Math.round(v)).reverse();
  if (points.length < 3) return null;
  const lo = Math.min(...points) - spark.pad, hi = Math.max(...points) + spark.pad, w = 160, h = 36;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("class", "body-spark"); svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `${spark.label} ${points.length} readings, from ${points[0]} to ${points[points.length - 1]}`);
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("points", points.map((p, i) => `${(i / (points.length - 1) * (w - 8) + 4).toFixed(1)},${(h - 4 - (p - lo) / (hi - lo) * (h - 8)).toFixed(1)}`).join(" "));
  svg.append(line);
  return svg;
}

/** Each check's own screen, loaded when it opens. One import apiece: chained in one expression, the build gave them
 * all the last one's styles to load, so the eye check opened without its own. */
const OPEN: Record<Kind, (done: (shown?: string) => void, spot?: string) => Promise<unknown>> = {
  pulse: done => import("../checks/pulse").then(m => m.openPulseCheck(done)),
  alert: done => import("../checks/alert").then(m => m.openAlertTest(done)),
  eyes: done => import("../checks/eyes").then(m => m.openEyeCheck(done)),
  sight: done => import("../checks/sight").then(m => m.openVisionTest(done)),
  face: done => import("../checks/face-check").then(m => m.openFaceCheck(done)),
  skin: (done, spot) => import("../checks/skin").then(m => m.openSkinDiary(done, { spot })),
};

export type ChecksOptions = { phone: boolean; created?: string };
export function checksView(host: HTMLElement, payload: BodyPayload, o: ChecksOptions) {
  const root = el("section", "", "body-card"); host.append(root);
  let closed = false, busy = false, opened = false, openSpot: string | undefined;
  const error = el("p", "", "body-error"); error.setAttribute("role", "alert");
  const when = (c: BodyCheck, zone: string) => new Date(c.taken_at).toLocaleString(undefined, { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  /** A check's own screen; skin may name a spot, and its page is open here again afterwards. */
  const start = (kind: Kind, spot?: string) => {
    if (busy || payload.practice) return;
    busy = true;
    const done = (shown?: string) => { busy = false; openSpot = shown; if (!closed) void render(); };
    void OPEN[kind](done, spot).catch(() => { busy = false; error.textContent = "The check could not open. Connect and try again."; });
  };
  const render = async () => {
    let screen: ChecksScreen;
    try { screen = await request<ChecksScreen>(); } catch (e) { if (!closed) error.textContent = (e as Error).message; return; }
    if (closed) return;
    root.replaceChildren(el("span", "YOUR CHECKS", "body-eyebrow"), el("h1", "Checks"), el("p", NOT_MEDICAL, "body-intro"), error);
    if (payload.practice) root.append(el("p", "This came from a test turn. Nothing can be taken from it.", "body-note"));
    if (!o.phone) root.append(el("p", ON_THE_PHONE, "body-note"));
    for (const check of CHECKS) {
      const part = screen[check.kind], card = el("article", "", "body-check");
      card.dataset.kind = check.kind;
      const top = el("div", "", "body-check-top");
      const title = el("div"); title.append(el("h2", check.name), el("p", check.what, "body-what"));
      top.append(title);
      if (o.phone) {
        const go = el("button", "Start", "body-start"); go.type = "button"; go.disabled = !!payload.practice;
        go.setAttribute("aria-label", `Start the ${check.name.toLowerCase()}`);
        go.onclick = () => start(check.kind); top.append(go);
      }
      card.append(top);
      // The face check's line follows its photo reading setting, so it is always true.
      const under = "look" in part ? `${faceKept(part.look)} ${faceLimits(part.look)}` : UNDER[check.kind];
      if (under) card.append(el("p", under, "body-small"));
      // The face diary: two dates side by side or flipped between, once a check has kept a photo.
      if (check.kind === "face" && part.history.some(c => c.quality === "good" && (c.values as FaceValues).still)) {
        const diary = el("button", "Face diary", "body-diary"); diary.type = "button";
        diary.setAttribute("aria-label", "Open the face diary to compare two dates");
        diary.onclick = () => void import("../checks/face-diary").then(m => m.openFaceDiary({ phone: o.phone })).catch(() => { error.textContent = "The face diary could not open. Connect and try again."; });
        card.append(diary);
      }
      const last = el("div", "", "body-last");
      if (part.last) last.append(el("p", part.last.words, "body-words"), el("p", when(part.last, screen.zone), "body-when"));
      else last.append(el("p", "Not taken yet.", "body-words"));
      card.append(last, el("p", "normal_words" in part ? part.normal_words : part.usual_words, "body-normal"));
      if (part.history.length) {
        const spark = sparkline(check.kind, part.history);
        if (spark) card.append(spark);
        const list = el("ol", "", "body-history"); list.setAttribute("aria-label", `${check.name}: the last ${part.history.length}`);
        for (const c of part.history) {
          const row = el("li");
          row.append(el("span", when(c, screen.zone), "body-row-when"), el("span", short(c), c.quality === "poor" ? "body-row-figure body-row-poor" : "body-row-figure"));
          const remove = el("button", "Delete", "body-delete"); remove.type = "button"; remove.disabled = !!payload.practice;
          remove.setAttribute("aria-label", `Delete the ${check.name.toLowerCase()} from ${when(c, screen.zone)}`);
          remove.onclick = () => {
            if (row.querySelector(".body-question")) return;
            const question = el("div", "", "body-question"), no = el("button", "Keep it"), yes = el("button", "Delete it");
            no.type = yes.type = "button";
            question.append(el("span", "Delete this result for good?"), no, yes); row.append(question); no.focus();
            no.onclick = () => question.remove();
            yes.onclick = () => { yes.disabled = no.disabled = true; void request(`/checks/${encodeURIComponent(c.id)}`, "DELETE").then(() => render(), e => { error.textContent = (e as Error).message; question.remove(); }); };
          };
          row.append(remove); list.append(row);
        }
        card.append(list);
      }
      root.append(card);
    }
    // The skin spot photos: his spots, each spot's page, and photographing one (its history is its own component).
    root.append(skinRow(screen.skin, { phone: o.phone, practice: payload.practice, zone: screen.zone, start: spot => start("skin", spot), openSpot }));
    openSpot = undefined;
    // Opened by a bot a moment ago: that check's own screen comes straight up, waiting for Start.
    const fresh = o.created ? Date.now() - Date.parse(o.created) < 10 * 60_000 : false;
    if (o.phone && payload.open && fresh && !opened && !payload.practice) { opened = true; start(payload.open); }
  };
  root.append(el("h1", "Checks"), el("p", "Opening your checks…"), error);
  void render();
  return () => { closed = true; root.remove(); };
}
/** On the phone: the page lives while it is on the screen. */
export function phoneView(host: HTMLElement, payload: BodyPayload, created?: string) {
  if (!host.isConnected) return;
  // A bot's read_day with show: the day's compact card; Open Health puts the Health home in its place.
  if (payload.view === "today") {
    let destroy: (() => void) | undefined;
    void import("./today").then(m => {
      destroy = m.todayCard(host, payload, { open: payload.practice ? undefined : () => { destroy?.(); host.replaceChildren(); phoneView(host, { view: "home" }, created); } });
    }).catch(() => { host.textContent = "Connect to open Health."; });
    const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy?.(); } });
    observer.observe(document.body, { childList: true, subtree: true });
    return;
  }
  // Health (the menu's Health, a bot's open_health or log_sets): the Health home, and the workout page over it.
  if (payload.view === "home" || payload.view === "workout" || payload.view === "food" || payload.view === "scans" || payload.view === "measure") {
    let destroy: (() => void) | undefined, gone = false;
    // Other parts of Health add their rows from their own files first (food's Add food and Scan: shared/eating/rows.ts;
    // the Watch's: shared/watch/row.ts; the gym's Progress: shared/training/progress-row.ts; Measurements and the body
    // scan: shared/measure/row.ts).
    void Promise.all([import("./health"), import("../eating/rows"), import("../watch/row").catch(() => null), import("../training/progress-row"), import("../measure/row").catch(() => null), import("../measure/scan").catch(() => null)]).then(([m]) => { if (!gone) destroy = m.healthView(host, payload, created); }).catch(() => { host.textContent = "Connect to open Health."; });
    const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); gone = true; destroy?.(); } });
    observer.observe(document.body, { childList: true, subtree: true });
    return;
  }
  const destroy = checksView(host, payload, { phone: true, created });
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
