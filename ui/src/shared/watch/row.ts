// The phone's Health home gains one row from the Watch: "Last night: 6 h 40, resting 54", opening a small page with
// the same figures as the PC's Watch section (last night's stages, the day's words, his usuals, how regular his sleep
// times are, when the last packet came). Nothing shows until a packet or the history has brought something.
import { addHealthRow, rowStatus } from "../items/health";
import { body } from "../training/api";
import { hm, stageParts, type WatchScreen } from "./types";
import "./watch.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const today = () => new Date().toLocaleDateString("en-CA");
const dayName = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

/** "Last night: 6 h 40, resting 54"; by the Shortcut the resting pulse is yesterday's, and says so:
 * "Last night: 6 h 40, yesterday's resting pulse 54". The night's day instead when it wasn't last night. */
export function rowWords(s: WatchScreen): string | null {
  const n = s.night;
  if (n && n.asleep_min !== null) {
    const at = s.series.findIndex(p => p.day === n.day), own = s.series[at]?.resting_pulse, before = at > 0 ? s.series[at - 1].resting_pulse : null;
    const resting = own ? `, resting ${own}` : before && n.day === today() ? `, yesterday's resting pulse ${before}` : "";
    return `${n.day === today() ? "Last night" : dayName(n.day)}: ${hm(n.asleep_min)}${resting}`;
  }
  const last = [...s.series].reverse().find(p => p.resting_pulse !== null);
  return last ? `Resting pulse ${last.resting_pulse}, ${last.day === today() ? "today" : dayName(last.day)}` : s.latest ? "Watch" : null;
}

function stages(host: HTMLElement, s: WatchScreen) {
  const n = s.night!, parts = stageParts(n);
  host.append(el("h2", n.day === today() ? "Last night" : `The night to ${dayName(n.day)}`, "watch-h2"));
  if (s.latest?.day !== n.day || !s.latest.part) host.append(el("p", n.words, "watch-words")); // else the day's words say it
  if (!parts.length) return;
  const bar = el("div", "", "watch-stages");
  bar.setAttribute("role", "img"); bar.setAttribute("aria-label", `Sleep stages: ${parts.map(p => `${p.label} ${hm(p.minutes)}`).join(", ")}.`);
  for (const p of parts) { const seg = el("span", "", `watch-stage watch-stage--${p.key}`); seg.style.flexGrow = String(p.share); bar.append(seg); }
  const key = el("p", "", "watch-key");
  for (const p of parts) key.append(el("span", `${p.label} ${hm(p.minutes)}`, `watch-key-item watch-key-item--${p.key}`));
  host.append(bar, key);
}

/** The small page: the same figures as the PC shows. */
export function watchPage(host: HTMLElement, s: WatchScreen) {
  const page = el("div", "", "watch-page");
  page.append(el("h1", "Watch"));
  if (s.night) stages(page, s);
  if (s.latest?.part) page.append(el("p", s.latest.part.words, "watch-words"));
  const u = s.usual;
  const rows = [u.sleep_min !== null && ["Usual sleep", hm(Math.round(u.sleep_min / 5) * 5)], u.resting_pulse !== null && ["Usual resting pulse", String(Math.round(u.resting_pulse))],
    u.recovery_measure_ms !== null && ["Usual recovery measure", `${u.recovery_measure_ms} ms`], u.steps !== null && ["Usual steps", u.steps.toLocaleString("en-AU")]].filter(Boolean) as [string, string][];
  if (rows.length) {
    const dl = el("dl", "", "watch-usual");
    for (const [label, value] of rows) { const d = el("div"); d.append(el("dt", label), el("dd", value)); dl.append(d); }
    page.append(dl);
  } else if (s.latest) page.append(el("p", `Building your normal: ${Math.max(u.days.sleep, u.days.resting_pulse, u.days.recovery_measure, u.days.steps)} of ${u.needed} days.`, "watch-quiet"));
  if (s.latest) page.append(el("p", s.regularity.words, "watch-quiet"));
  page.append(el("p", s.packet.words, "watch-quiet"));
  if (s.packet.stale && s.packet.stale_words) page.append(el("p", s.packet.stale_words, "watch-words"));
  host.append(page);
}

// After Checks: Start workout, Add food, Scan, Log weight and Checks are what he does; last night's figures sit below.
addHealthRow({ key: "watch", order: 35, draw: (host, ctx) => {
  void body<WatchScreen>("/watch").then(s => {
    const words = rowWords(s);
    if (!words || !host.isConnected) return;
    const b = el("button", "", "health-row watch-row"); b.type = "button";
    // "Last night" with the night's sleep as the row's status at the right, the resting pulse under it.
    const sleep = s.night?.asleep_min ?? null, [title, rest] = words.split(/: (.*)/s);
    const after = sleep !== null && rest ? rest.replace(/^[^,]*,?\s*/, "") : rest ?? "";
    b.append(el("b", sleep !== null && rest !== undefined ? title : words), el("small", [sleep !== null && after ? `${after[0].toUpperCase()}${after.slice(1)}.` : "", s.packet.words].filter(Boolean).join(" ")));
    b.setAttribute("aria-label", `${words}. ${s.packet.words}`);
    if (sleep !== null && rest !== undefined) rowStatus(b, hm(sleep));
    b.onclick = () => {
      const root = host.closest<HTMLElement>(".body-card.health") ?? host;
      const back = el("button", "Back to Health", "health-back"); back.type = "button";
      root.replaceChildren(back);
      watchPage(root, s);
      back.onclick = () => ctx.refresh();
      back.focus();
    };
    host.append(b);
  }).catch(() => undefined); // the home still works without the Watch's row
} });
