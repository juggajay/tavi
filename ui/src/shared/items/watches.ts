import type { WatchesPayload, WatchesScreen, Watch } from "../../../../src/watches/shape";
import "./watches.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => {
  const node = document.createElement(tag); node.textContent = text; node.className = cls; return node;
};
async function request<T>(tail = "", action?: string): Promise<T> {
  const response = await fetch(`/api/hq/watches${tail}`, { method: action ? "POST" : "GET", cache: "no-store", redirect: "error",
    headers: { "Content-Type": "application/json" }, ...(action ? { body: JSON.stringify({ action }) } : {}) });
  if (!response.ok) throw new Error("That could not finish. Check the safety switch and try again.");
  return response.json();
}
const pickWords = (w: Watch) => w.pick.kind === "page" ? "The whole readable page" : w.pick.kind === "number" ? `First number after “${w.pick.phrase}”` : `${w.pick.characters} characters after “${w.pick.phrase}”`;
const newsWords = (w: Watch) => w.news.kind === "change" ? "Any change" : w.news.kind === "contains" ? `Now contains “${w.news.words}”` : w.news.kind === "missing" ? `No longer contains “${w.news.words}”` : `Number ${w.news.kind} ${w.news.figure}`;
const interval = (n: number) => n % 1440 === 0 ? `Every ${n / 1440} ${n === 1440 ? "day" : "days"}` : n % 60 === 0 ? `Every ${n / 60} ${n === 60 ? "hour" : "hours"}` : `Every ${n} minutes`;

export function watchesView(host: HTMLElement, payload: WatchesPayload) {
  const root = el("section", "", "watches-card"); host.append(root);
  const feedback = new Map<string, string>();
  let closed = false, busy = false;
  const error = el("p", "", "watches-error"); error.role = "alert";
  const run = async (fn: () => Promise<void>) => {
    if (busy || closed) return; busy = true; error.textContent = "";
    root.querySelectorAll<HTMLButtonElement>("button").forEach(b => b.disabled = true);
    try { await fn(); } catch { if (!closed) error.textContent = "That could not finish. Check the safety switch and try again."; }
    finally { busy = false; if (!closed) root.querySelectorAll<HTMLButtonElement>("button").forEach(b => b.disabled = !!payload.practice); }
  };
  const render = async () => {
    const screen = await request<WatchesScreen>(); if (closed) return;
    const when = (at: string | null) => at ? new Date(at).toLocaleString(undefined, { timeZone: screen.zone, dateStyle: "medium", timeStyle: "short" }) : "Not yet";
    root.replaceChildren(el("span", "QUIET UNTIL THERE IS NEWS", "watches-eyebrow"), el("h1", "Watches"),
      el("p", "Public pages, checked by code. Your bots speak only when there is news.", "watches-intro"), error);
    if (payload.notice) { const notice = el("aside", "", "watches-news"); notice.append(el("h2", "Watch update"), el("p", payload.notice)); root.append(notice); }
    const active = screen.watches.filter(w => w.status === "active" || w.status === "paused");
    root.append(el("p", `${active.length} running or paused · Times in ${screen.zone}`, "watches-summary"));
    if (payload.practice) root.append(el("p", "This card came from a test turn. Its controls cannot change watches.", "watches-summary"));
    if (!screen.watches.length) root.append(el("div", "No watches yet. Ask a bot to watch a public page, such as “Tell me when the basket is back in stock.”", "watches-empty"));
    for (const w of screen.watches) {
      const row = el("article", "", "watches-row"), top = el("div", "", "watches-heading");
      const ended = w.status === "ended" || w.status === "stopped";
      const badge = el("span", w.status === "active" ? "Watching" : w.status === "paused" ? "Paused" : w.status === "stopped" ? "Stopped" : "Ended", `watches-badge ${w.status}`);
      top.append(el("h2", w.name), badge); row.append(top, el("p", `With ${w.bot_name}`, "watches-bot"));
      const details = el("dl");
      const detail = (label: string, value: string) => { const group = el("div"); group.append(el("dt", label), el("dd", value)); details.append(group); };
      detail("Looks at", pickWords(w)); detail("News means", newsWords(w));
      detail("How often", `${interval(w.minutes)}${w.ignore_quiet ? " · Including quiet hours" : " · Outside quiet hours"}`);
      detail("Last looked", when(w.last_at)); detail("Last saw", w.phrase_gone ? "The phrase is missing from the page." : w.value.text);
      detail("Last news", when(w.last_news_at)); detail(ended ? "Ended" : "Ends", when(w.ended_at ?? w.ends_at));
      detail("Address", w.url);
      if (w.instruction) detail("Bot's judgement", w.instruction);
      row.append(details);
      if (w.failures) row.append(el("p", w.failures >= 3 ? "Not getting through. Still trying at its usual pace." : "The last read did not get through. It will try again.", "watches-warning"));
      const result = el("p", feedback.get(w.id) ?? "", "watches-result"); result.role = "status";
      const controls = el("div", "", "watches-controls");
      const button = (label: string, action: string) => {
        const b = el("button", label); b.type = "button"; b.disabled = !!payload.practice;
        b.onclick = () => { void run(async () => {
          const reply = await request<{ message?: string }>(`/${encodeURIComponent(w.id)}`, action);
          feedback.set(w.id, reply.message ?? (action === "restart" ? "Started again with a fresh first read." : action === "pause" ? "Paused." : action === "resume" ? "Resumed." : "Stopped."));
          await render();
        }); }; controls.append(b); return b;
      };
      if (ended) button("Start again", "restart");
      else {
        button(w.status === "paused" ? "Resume" : "Pause", w.status === "paused" ? "resume" : "pause"); button("Look now", "look");
        const stop = el("button", "Stop"); stop.type = "button"; stop.disabled = !!payload.practice; controls.append(stop);
        stop.onclick = () => {
          if (row.querySelector(".watches-question")) return;
          const question = el("div", "", "watches-question"), cancel = el("button", "Cancel"), yes = el("button", "Stop watch");
          cancel.type = yes.type = "button";
          question.append(el("p", `Stop “${w.name}”? It will no longer check the page.`), cancel, yes); row.append(question); cancel.focus();
          cancel.onclick = () => question.remove();
          yes.onclick = () => { void run(async () => { await request(`/${encodeURIComponent(w.id)}`, "stop"); feedback.set(w.id, "Stopped."); await render(); }); };
        };
      }
      row.append(controls, result); root.append(row);
    }
  };
  root.append(el("h1", "Watches"), el("p", "Opening watches..."), error);
  void run(render);
  return () => { closed = true; root.remove(); };
}
export function phoneView(host: HTMLElement, payload: WatchesPayload) {
  if (!host.isConnected) return;
  const destroy = watchesView(host, payload);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
