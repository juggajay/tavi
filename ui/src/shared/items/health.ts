// The phone's Health home: big rows for the common things (start or continue a workout, log weight, the checks), each
// with a tiny status at its right ("Push today", "1,240 Cal", "7 h 05", "due"), and one line of today at the top (the
// first joined-up line, or the plain day line). Later updates add their own rows (Add food, Scan) with addHealthRow, from their
// own files, without changing this one. A bot's open_health or log_sets lands here too, with the workout page over it.
import "./body.css";
import "./health.css";
import type { BodyPayload } from "../../../../src/body/shape";
import { body, Offline } from "../training/api";
import type { Overview, TodaySummary, WeightScreen } from "../training/types";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text: string, cls = "") => { const b = el("button", text, cls); b.type = "button"; return b; };

/** A row a later part of Health adds to the home (order: where it goes; lower first; the built-in rows are 10, 20, 30). */
/** open: the page a bot asked for a moment ago (open_health's section: "scans" or "measure"), for that row to open. */
export type HealthRow = { key: string; order: number; draw: (host: HTMLElement, ctx: { refresh: () => void; today: TodaySummary; open?: string }) => void };
const extra: HealthRow[] = [];
export function addHealthRow(row: HealthRow) { if (!extra.some(r => r.key === row.key)) extra.push(row); }
/** A row's tiny status at its right (nothing when there is nothing to say). */
export function rowStatus(row: HTMLElement, text: string | null | undefined) {
  row.querySelector(".health-status")?.remove();
  row.classList.toggle("has-status", !!text);
  if (!text) return;
  const tag = el("span", text, "health-status"); tag.setAttribute("aria-hidden", "true"); row.append(tag);
  row.setAttribute("aria-description", text);
}
/** Today's energy as the Food row's status: "1,240 Cal". */
export const energyStatus = (t: TodaySummary) => { const e = t.parts.food?.figures.find(f => f.label === "Energy"); return e ? `${e.value.toLocaleString("en-AU")} Cal` : null; };

export function healthView(host: HTMLElement, payload: BodyPayload, created?: string) {
  const root = el("section", "", "body-card health"); host.append(root);
  let closed = false, opened = false;
  const error = el("p", "", "body-error"); error.setAttribute("role", "alert");
  const say = (e: unknown) => { if (!closed) error.textContent = e instanceof Offline ? "Can't reach the PC just now. Connect and try again." : (e as Error).message; };
  const workout = (start: boolean) => {
    if (payload.practice) return;
    void import("../training/workout").then(m => m.openWorkout({ start, onClose: () => { if (!closed) void render(); } })).catch(() => say(new Offline()));
  };
  async function render() {
    let today: TodaySummary, training: Overview, weight: WeightScreen;
    try { [today, training, weight] = await Promise.all([body<TodaySummary>("/today"), body<Overview>("/training"), body<WeightScreen>("/weight?days=28")]); }
    catch (e) { say(e); return; }
    if (closed) return;
    error.textContent = "";
    root.replaceChildren(el("span", "HEALTH", "body-eyebrow"), el("h1", "Health"), el("p", today.line, "health-today"), error);
    if (payload.practice) root.append(el("p", "This came from a test turn. Nothing can be saved from it.", "body-note"));
    const rows = el("div", "", "health-rows"); root.append(rows);
    const parts: { order: number; node: () => HTMLElement | void }[] = [
      { order: 10, node: () => {
        const open = training.open, b = button("", "health-row health-main");
        const plan = training.plan?.routine && training.plan.state !== "none" && training.plan.state !== "empty" ? training.plan.words : null; // today's day from his routine
        b.append(el("b", open ? "Continue workout" : "Start workout"), el("small", open ? open.words : plan ?? training.today ?? "Add exercises as you go, or tell your bot."));
        b.onclick = () => workout(!open); b.disabled = !!payload.practice;
        const p = training.plan;
        rowStatus(b, open ? "Going" : p?.state === "ready" && p.day ? `${p.day.name} today` : p?.state === "done" ? "Done" : p?.state === "rest" ? "Rest day" : null);
        return b;
      } },
      { order: 20, node: () => {
        const box = el("form", "", "health-row health-weight"); box.setAttribute("aria-label", "Log weight");
        const label = el("label", "", "health-weight-label"); label.append(el("b", "Log weight"));
        const input = el("input"); input.inputMode = "decimal"; input.placeholder = weight.last ? String(weight.last.kg) : ""; input.setAttribute("aria-label", "Weight in kilograms"); // (its unit is written beside it)
        label.append(input, el("span", "kg", "health-unit"));
        const save = button("Save", "health-save"); save.type = "submit"; save.disabled = !!payload.practice;
        const words = el("small", weight.words, "health-words"); words.setAttribute("role", "status");
        box.append(label, save, words);
        box.onsubmit = async e => {
          e.preventDefault();
          const kg = Number(input.value.replace(",", "."));
          if (!input.value.trim() || !Number.isFinite(kg)) { words.textContent = "Type your weight in kilograms, like 82.4."; return; }
          save.disabled = true;
          try { const r = await body<{ saved: { kg: number }; screen: WeightScreen }>("/weight", "POST", { kg }); input.value = ""; words.textContent = `Saved ${r.saved.kg} kg. ${r.screen.words}`; }
          catch (err) { say(err); } finally { save.disabled = false; }
        };
        return box;
      } },
      { order: 30, node: () => {
        const b = button("", "health-row"); b.append(el("b", "Checks"), el("small", "Morning check, alertness test, eye check, face check, vision test and skin spot photos."));
        b.onclick = () => void checks();
        rowStatus(b, today.due?.length ? "due" : null);
        return b;
      } },
      ...extra.map(r => ({ order: r.order, node: () => { const h = el("div", "", "health-extra"); r.draw(h, { refresh: () => void render(), today, ...(openPage ? { open: openPage } : {}) }); return h; } })),
    ];
    // a bot's open_health for the body scan or the measurements a moment ago: that row opens its page (once)
    const openPage = !opened && !payload.practice && created && Date.now() - Date.parse(created) < 10 * 60_000 && (payload.view === "scans" || payload.view === "measure") ? payload.view : undefined;
    if (openPage) opened = true;
    for (const p of parts.sort((a, b) => a.order - b.order)) { const n = p.node(); if (n) rows.append(n); }
    // Opened by a bot a moment ago for the workout: the page comes straight up.
    const fresh = created ? Date.now() - Date.parse(created) < 10 * 60_000 : false;
    if (payload.view === "workout" && fresh && !opened && !payload.practice) {
      opened = true;
      void import("../training/workout").then(m => m.openWorkout({ session: payload.session, added: payload.added, onClose: () => { if (!closed) void render(); } }));
    }
    // Opened by a bot a moment ago for food: the Add food page comes straight up.
    if (payload.view === "food" && fresh && !opened && !payload.practice) {
      opened = true;
      void import("../eating/add").then(m => m.openAddFood({ onClose: () => { if (!closed) void render(); } }));
    }
  }
  /** The Checks page in place of the home, with the way back. */
  async function checks() {
    const back = button("Back to Health", "health-back");
    root.replaceChildren(back);
    const holder = el("div"); root.append(holder);
    const { checksView } = await import("./body");
    const destroy = checksView(holder, { practice: payload.practice }, { phone: true });
    back.onclick = () => { destroy(); void render(); };
    back.focus();
  }
  const onChanged = () => { if (!document.querySelector(".wk")) void render(); };
  addEventListener("tavi:body", onChanged);
  root.append(el("h1", "Health"), el("p", "Opening Health…"), error);
  void render();
  return () => { closed = true; removeEventListener("tavi:body", onChanged); root.remove(); };
}
