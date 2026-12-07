// The phone's Progress row in the Health home: this week's sessions and sets, and a tap opens a compact view under it
// with his lifts (pinned first) as small lines with the PC's own sentence for each. Kept small; the full Progress is on
// the PC. Every figure comes from the PC (src/training/stats.ts).
import "./progress-row.css";
import { addHealthRow, rowStatus } from "../items/health";
import { body, Offline } from "./api";

type Lift = { id: string; name: string; unit: "kg" | "reps"; pinned: boolean; points: { day: string; value: number }[]; trend: { word: string } | null; words: string };
type Screen = { week: { sessions: number; sets: number; words: string }; lifts: Lift[]; empty: boolean };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const SVG = "http://www.w3.org/2000/svg";
let open = false; // stays open while the home redraws (a set saved elsewhere redraws it)

function spark(points: Lift["points"], label: string) {
  const w = 96, h = 30, svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${w} ${h}`); svg.setAttribute("class", "hpr-spark"); svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label);
  if (!points.length) return svg;
  const t = (d: string) => Date.parse(`${d}T12:00:00Z`), t0 = t(points[0].day), t1 = t(points.at(-1)!.day);
  let lo = Math.min(...points.map(p => p.value)), hi = Math.max(...points.map(p => p.value));
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const xy = (p: Lift["points"][number]) => [3 + (t1 === t0 ? 0.5 : (t(p.day) - t0) / (t1 - t0)) * (w - 6), 3 + (1 - (p.value - lo) / (hi - lo)) * (h - 6)];
  if (points.length > 1) { const line = document.createElementNS(SVG, "polyline"); line.setAttribute("points", points.map(p => xy(p).map(n => n.toFixed(1)).join(",")).join(" ")); svg.append(line); }
  const [cx, cy] = xy(points.at(-1)!), dot = document.createElementNS(SVG, "circle");
  dot.setAttribute("cx", String(cx)); dot.setAttribute("cy", String(cy)); dot.setAttribute("r", "2.6"); svg.append(dot);
  return svg;
}

// Last on the Health home, after the Watch's row (35): what he does first, then how it is going.
addHealthRow({ key: "progress", order: 40, draw(host) {
  const button = el("button", "", "health-row hpr-row"); button.type = "button";
  const small = el("small", "Your lifts, sets and sessions.");
  button.append(el("b", "Progress"), small);
  button.setAttribute("aria-expanded", String(open));
  const panel = el("div", "", "hpr-panel"); panel.id = "hpr-panel"; panel.hidden = !open;
  button.setAttribute("aria-controls", panel.id);
  host.append(button, panel);
  let loaded = false;
  const load = async () => {
    loaded = true;
    try {
      const s = await body<Screen>("/training/progress?range=12w");
      small.textContent = s.week.words;
      rowStatus(button, s.week.sessions ? `${s.week.sessions} this week` : null);
      panel.replaceChildren();
      if (s.empty) { panel.append(el("p", "Nothing logged yet.", "hpr-quiet")); return; }
      const list = el("ul", "", "hpr-lifts");
      for (const l of s.lifts.slice(0, 6)) {
        const li = el("li"), head = el("div", "", "hpr-head");
        head.append(el("b", l.name), spark(l.points, `${l.name}: ${l.unit === "reps" ? "most reps" : "estimated max"}, the last 12 weeks`));
        li.append(head, el("p", l.words, `hpr-words hpr-${l.trend?.word ?? "none"}`));
        list.append(li);
      }
      panel.append(list, el("p", "The full view is on the PC: Health, Progress.", "hpr-quiet"));
    } catch (e) { panel.replaceChildren(el("p", e instanceof Offline ? "Can't reach the PC just now." : (e as Error).message, "body-error")); }
  };
  button.onclick = () => { open = !open; panel.hidden = !open; button.setAttribute("aria-expanded", String(open)); if (open && !loaded) void load(); };
  void load(); // the row's line (this week) shows straight away
} });
