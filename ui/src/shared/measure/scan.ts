// The phone's Health home gains a Body scan row: the last scan's headline figures, opening a page with the newest
// scan's sentences and the noise line, "Scan with the Tavi app" (a one-time ticket, then the app's link; if nothing
// opens, the page says the app isn't on this phone) and "Bring in a recording" (a Record3D file from Files, sent in
// pieces). Figures and words come from the PC.
import { addHealthRow, rowStatus } from "../items/health";
import { body } from "../training/api";
import { bringIn } from "./upload";
import "./measure.css";

type Screen = { scans: { id: string; local_day: string; state: string; why: string; progress?: number }[]; latest: { scan: { local_day: string }; lines: { key: string; cm: number; words: string }[] } | null; no_repeat: string | null; setup: { group: string | null; measured: number; needed: number }; steps: { record3d: string[] }; limits: string; no_fat: string };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text: string, cls = "measure-button") => { const b = el("button", text, cls); b.type = "button"; return b; };

export function scanPage(root: HTMLElement, back: () => void) {
  const page = el("div", "", "measure-page"), said = el("p", "", "measure-said"); said.setAttribute("role", "status");
  const lines = el("div", "", "measure-lines"), note = el("p", "", "measure-note"), state = el("p", "", "measure-note");
  const viaApp = button("Scan with the Tavi app", "measure-button is-main"), pick = button("Bring in a recording");
  const input = el("input"); input.type = "file"; input.accept = ".r3d"; input.hidden = true; input.setAttribute("aria-label", "A Record3D recording");
  const bar = el("div", "", "measure-progress"), fill = el("span"); bar.append(fill); bar.hidden = true;
  let screen: Screen | null = null;
  const draw = (s: Screen) => {
    screen = s; lines.replaceChildren();
    if (s.latest) { lines.append(el("p", `Newest scan, ${new Date(`${s.latest.scan.local_day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" })}`, "measure-note")); for (const l of s.latest.lines) lines.append(el("p", l.words, "measure-line")); }
    else lines.append(el("p", "No scans yet.", "measure-line"));
    const busy = s.scans.find(x => x.state === "measuring"), last = s.scans[0];
    state.textContent = busy ? `Measuring the newest${busy.progress !== undefined ? ` (${Math.round(busy.progress * 100)}%)` : ""}…` : last && last.state !== "measured" ? last.why : "";
    note.textContent = [s.no_repeat, s.setup.group ? `Set-up test: ${s.setup.measured} of ${s.setup.needed} scans.` : "", s.limits, s.no_fat].filter(Boolean).join(" ");
  };
  viaApp.onclick = async () => {
    said.textContent = "";
    try {
      const t = await body<{ app_url: string }>("/scans/ticket", "POST", screen?.setup.group ? { set_up: screen.setup.group } : {});
      let left = false;
      const gone = () => { left = true; };
      addEventListener("pagehide", gone, { once: true }); document.addEventListener("visibilitychange", gone, { once: true });
      location.href = t.app_url;
      setTimeout(() => { if (!left && document.visibilityState === "visible") said.textContent = "The Tavi app didn't open: it isn't on this phone yet. Use Record3D and Bring in a recording meanwhile."; }, 2500);
    } catch (err) { said.textContent = (err as Error).message; }
  };
  pick.onclick = () => input.click();
  input.onchange = async () => {
    const f = input.files?.[0]; if (!f) return;
    pick.disabled = viaApp.disabled = true; bar.hidden = false; said.textContent = "";
    try {
      await bringIn(f, { setUp: screen?.setup.group ?? null, onProgress: p => { fill.style.width = `${100 * p.sent / p.total}%`; said.textContent = `Sending ${(p.sent / 1048576).toFixed(0)} of ${(p.total / 1048576).toFixed(0)} MB`; } });
      said.textContent = "Brought in. Measuring it now.";
      void body<Screen>("/scans").then(draw);
    } catch (err) { said.textContent = (err as Error).message; }
    finally { pick.disabled = viaApp.disabled = false; bar.hidden = true; input.value = ""; }
  };
  const steps = el("details", "", "measure-more"); steps.append(el("summary", "Record3D: how to bring a recording in"));
  const backButton = button("Back to Health", "health-back"); backButton.onclick = () => { clearInterval(timer); back(); };
  root.replaceChildren(backButton);
  page.append(el("h1", "Body scan"), lines, state, viaApp, pick, input, bar, said, steps, note);
  root.append(page); backButton.focus();
  const load = () => body<Screen>("/scans").then(s => { draw(s); if (!steps.querySelector("ol")) { const ol = el("ol"); for (const t of s.steps.record3d) ol.append(el("li", t)); steps.append(ol); } }).catch(err => { said.textContent = (err as Error).message; });
  void load();
  const timer = setInterval(() => { if (!root.isConnected) clearInterval(timer); else if (screen?.scans.some(x => x.state === "measuring")) void load(); }, 3000);
}

// After Measurements (22), before Checks (30).
addHealthRow({ key: "body-scan", order: 23, draw: (host, ctx) => {
  const b = el("button", "", "health-row"); b.type = "button";
  const sub = el("small", "Turn on the spot in front of your phone; Tavi measures it.");
  b.append(el("b", "Body scan"), sub);
  b.onclick = () => scanPage(host.closest<HTMLElement>(".body-card.health") ?? host, ctx.refresh);
  host.append(b);
  if (ctx.open === "scans") b.click();
  void body<Screen>("/scans").then(s => {
    if (!host.isConnected || !s.latest) return;
    const pick = (k: string) => s.latest!.lines.find(l => l.key === k);
    const w = pick("waist"), c = pick("chest");
    sub.textContent = [w && `Waist ${w.cm} cm`, c && `chest ${c.cm} cm`].filter(Boolean).join(", ") || sub.textContent;
    rowStatus(b, new Date(`${s.latest.scan.local_day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" }));
  }).catch(() => undefined);
} });
