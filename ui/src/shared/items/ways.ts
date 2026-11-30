import type { WaysPayload, WaysScreen } from "../../../../src/ways/shape";
import "./ways.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
async function request<T>(tail = "", method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/hq/ways${tail}`, { method, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error("That could not finish. Check the safety switch and try again.");
  return response.json();
}
const title = (name: string) => { const words = name.replaceAll("-", " "); return words.charAt(0).toUpperCase() + words.slice(1); };
const when = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : "Not yet";
export function waysView(host: HTMLElement, payload: WaysPayload) {
  const root = el("section", "", "ways-card"); host.append(root);
  const error = el("p", "", "ways-error"); error.role = "alert";
  let stopped = false;
  const opened = new Map<string, string>();
  const showSteps = (host: HTMLElement, text: string) => {
    host.replaceChildren();
    for (const line of text.split("\n")) host.append(el(/^#{1,6} /.test(line) ? "h4" : "div", line));
    host.hidden = false;
  };
  const run = async (fn: () => Promise<void>) => { error.textContent = ""; try { await fn(); } catch { if (!stopped) error.textContent = "That could not finish. Check the safety switch and try again."; } };
  const confirm = (host: HTMLElement, message: string, label: string, action: () => Promise<void>) => {
    if (host.querySelector(".ways-question")) return;
    const box = el("div", "", "ways-question"), yes = el("button", label), no = el("button", "Cancel");
    box.append(el("p", message), no, yes); host.append(box); no.focus();
    no.onclick = () => box.remove(); yes.onclick = () => { yes.disabled = true; void run(async () => { try { await action(); } finally { yes.disabled = false; } }); };
  };
  const render = async () => {
    const screen = await request<WaysScreen>(); if (stopped) return;
    root.replaceChildren(el("span", "YOUR BOTS", "ways-eyebrow"), el("h1", "Ways of working"), el("p", "See what each bot has learned, and choose what stays.", "ways-intro"), error);
    for (const bot of screen.bots) {
      const group = el("section", "", "ways-bot"); group.append(el("h2", bot.name));
      if (bot.error) group.append(el("p", bot.error, "ways-error"));
      if (bot.lessons.length) {
        group.append(el("h3", "Your standing corrections"));
        for (const lesson of bot.lessons) {
          const row = el("article", "", "ways-lesson"), remove = el("button", "Remove"); remove.disabled = !!payload.practice;
          row.append(el("p", lesson.rule), el("small", `You said: ${lesson.prompted ?? ""}`), el("small", `Kept ${when(lesson.kept_at)}`), remove);
          remove.onclick = () => confirm(row, "Remove this lesson? It will leave the bot's next turn.", "Remove lesson", async () => { await request(`/lessons/${bot.id}/${lesson.id}`, "DELETE"); await render(); });
          group.append(row);
        }
      }
      if (!bot.ways.length && !bot.lessons.length && !bot.error) group.append(el("p", "This bot has no saved ways or lessons yet.", "ways-empty"));
      for (const state of ["active", "archived"] as const) {
        const ways = bot.ways.filter(w => w.state === state); if (!ways.length) continue;
        group.append(el("h3", state === "active" ? "Saved ways" : "Put away"));
        for (const way of ways) {
          const row = el("article", "", "ways-row"), open = el("button", title(way.name), "ways-title");
          const key = `${bot.id}/${way.name}`;
          open.setAttribute("aria-expanded", String(opened.has(key)));
          const steps = el("div", "", "ways-steps"); steps.hidden = true;
          if (opened.has(key)) showSteps(steps, opened.get(key)!);
          open.onclick = () => { void run(async () => {
            if (!steps.hidden) { steps.hidden = true; opened.delete(key); open.setAttribute("aria-expanded", "false"); return; }
            const result = await request<{ text: string }>(`/${bot.id}/${way.name}`); if (stopped) return;
            opened.set(key, result.text); showSteps(steps, result.text); open.setAttribute("aria-expanded", "true");
          }); };
          row.append(open, el("p", way.description), el("small", `Used ${way.use_count} times · Last used ${when(way.last_used_at)} · Last changed ${when(way.last_patched_at ?? way.created_at)}`));
          const controls = el("div", "", "ways-controls");
          if (state === "active") {
            const lock = el("input"); lock.type = "checkbox"; lock.checked = way.locked; lock.disabled = !!payload.practice; lock.setAttribute("role", "switch");
            const label = el("label", "Keep exactly as is"); label.prepend(lock);
            lock.onchange = () => { lock.disabled = true; void run(async () => { try { await request(`/${bot.id}/${way.name}`, "POST", { action: lock.checked ? "lock" : "unlock" }); await render(); } catch (e) { lock.checked = way.locked; throw e; } finally { lock.disabled = !!payload.practice; } }); };
            controls.append(label, el("p", "The bot can still use these steps, but cannot change them."));
          }
          const move = el("button", state === "active" ? "Put away" : "Bring back"); move.disabled = !!payload.practice;
          const change = async () => { await request(`/${bot.id}/${way.name}`, "POST", { action: state === "active" ? "archive" : "restore" }); await render(); };
          move.onclick = () => state === "active" ? confirm(row, "The bot will stop using these steps. You can bring them back.", "Put away steps", change) : void run(async () => { move.disabled = true; try { await change(); } finally { move.disabled = !!payload.practice; } });
          controls.append(move); row.append(controls, steps); group.append(row);
        }
      }
      root.append(group);
    }
  };
  root.append(el("h1", "Ways of working"), el("p", "Opening saved ways..."), error);
  void run(render);
  return () => { stopped = true; root.remove(); };
}
export function phoneView(host: HTMLElement, payload: WaysPayload) {
  if (!host.isConnected) return;
  const destroy = waysView(host, payload);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
