// The day's card in the conversation ("how am I going today?"): read_day with show puts a body item with view today.
// Compact: the joined-up lines first, then one short line a part (last night, training, food, weight, checks), and what
// is coming due. Every word comes from the PC (src/body/day-parts.ts); nothing here works a figure out.
import "./health.css";
import type { BodyPayload } from "../../../../src/body/shape";
import { body, Offline } from "../training/api";
import type { DaySummary } from "../training/types";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const ORDER: [string, string][] = [["watch", "Last night"], ["training", "Training"], ["food", "Food"], ["weight", "Weight"], ["checks", "Checks"]];
const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });

/** open: what "Open Health" does here (the phone's Health home, or the desktop's space at Today); none: no button. */
export function todayCard(host: HTMLElement, payload: BodyPayload, o: { open?: () => void } = {}) {
  const root = el("section", "", "body-card health today-card"); host.append(root);
  let closed = false;
  root.append(el("p", "Reading the day…", "health-today"));
  const draw = (s: DaySummary) => {
    if (closed) return;
    const isToday = !payload.day;
    root.replaceChildren(el("span", "HEALTH", "body-eyebrow"), el("h1", isToday ? "Today" : dayName(s.day)));
    if (s.joined?.length) {
      const list = el("ul", "", "today-joined"); list.setAttribute("aria-label", "How the day joins up");
      for (const l of s.joined) list.append(el("li", l.words));
      root.append(list);
    }
    const rows = el("dl", "", "today-rows");
    for (const [key, title] of ORDER) {
      const part = s.parts[key];
      if (!part?.words) continue;
      const row = el("div"); row.dataset.part = key;
      row.append(el("dt", title), el("dd", part.words));
      rows.append(row);
    }
    if (s.due?.length) { const row = el("div"); row.dataset.part = "due"; row.append(el("dt", "Coming due"), el("dd", s.due.join(" "))); rows.append(row); }
    if (rows.childElementCount) root.append(rows);
    else if (!s.joined?.length) root.append(el("p", isToday ? "Nothing logged yet today." : "Nothing logged that day.", "health-today"));
    if (payload.practice) root.append(el("p", "This came from a test turn.", "body-note"));
    if (o.open) { const b = el("button", "Open Health", "health-back today-open"); b.type = "button"; b.onclick = () => o.open!(); root.append(b); }
  };
  const load = () => body<DaySummary>(payload.day ? `/day?day=${payload.day}` : "/today").then(draw, e => { if (!closed) root.replaceChildren(el("p", e instanceof Offline ? "Can't reach the PC just now." : (e as Error).message, "body-error")); });
  void load();
  const changed = () => void load();
  addEventListener("tavi:body", changed);
  return () => { closed = true; removeEventListener("tavi:body", changed); root.remove(); };
}
