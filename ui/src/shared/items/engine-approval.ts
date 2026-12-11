import type { EngineApproval } from "../../../../src/hq/engines/approval-shape";
import "./engine-approval.css";

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => {
  const node = document.createElement(tag); node.textContent = text; return node;
};
// A job he asked for (start_work) offers a third answer: every command of that one job, until it ends; a card in his own
// conversation the same for that one request, until the bot answers it (engines/approvals.ts).
const JOB_CHOICES = [["Allow for this job", "job"], ["Just this once", "once"], ["No", "deny"]] as const;
const REQUEST_CHOICES = [["Allow for this request", "request"], ["Just this once", "once"], ["No", "deny"]] as const;
// (a card made before the third answer: it closes with its turn)
const TURN_CHOICES = [["Allow once", "once"], ["No", "deny"]] as const;
export function engineApprovalView(host: HTMLElement, initial: EngineApproval, id: string) {
  const root = el("section"); root.className = "engine-permission"; host.append(root);
  // One plain sentence first (11 December 2026: "I don't even know what that command is"); the command and the engine's
  // reason only behind Details, closed until he opens it. A card from before has no sentence: the old heading.
  const heading = el("h2", initial.plain ?? `${initial.botName} wants to run this on its own computer`);
  const job = initial.job !== undefined ? el("p", `For the job “${initial.job}”`) : null;
  if (job) job.className = "engine-permission-job";
  const details = el("details"), summary = el("summary", "Details"); details.className = "engine-permission-details"; details.append(summary);
  const label = el("p", "Command · quoted outside text"), command = el("blockquote"); command.append(el("pre", initial.command));
  const reasonLabel = el("p", "Engine's reason · quoted outside text"), reason = el("blockquote", initial.description);
  details.append(label, command, reasonLabel, reason);
  const message = el("p"), actions = el("div"); message.role = "status"; actions.className = "engine-permission-actions";
  const covers = el("p", initial.job !== undefined ? `Covers every command in this one job, on ${initial.botName}'s own computer. Ends when the job ends.`
    : `Covers every command while ${initial.botName} works on this one request, on its own computer. Ends when it answers.`);
  covers.className = "engine-permission-note";
  root.append(heading, ...(job ? [job] : []), message, actions, details);
  let state = initial, busy = false, closed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  const base = `/api/hq/engine-approvals/${encodeURIComponent(id)}`;
  const render = () => {
    message.textContent = state.message; actions.replaceChildren(); covers.remove();
    if (state.state !== "open") { clearInterval(timer); timer = undefined; return; }
    const forJob = state.job !== undefined, forRequest = !forJob && state.request === true, three = forJob || forRequest;
    actions.classList.toggle("is-job", three);
    for (const [text, choice] of forJob ? JOB_CHOICES : forRequest ? REQUEST_CHOICES : TURN_CHOICES) {
      const button = el("button", text); button.type = "button"; button.disabled = busy;
      button.onclick = async () => {
        if (busy) return; busy = true; render();
        try {
          const response = await fetch(base, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ choice }) });
          if (!response.ok) throw new Error(); state = await response.json();
        } catch { state = { ...state, state: "done", message: "The reply did not arrive. Check the turn before trying again." }; }
        finally { busy = false; if (!closed) render(); }
      };
      actions.append(button);
    }
    if (three) actions.after(covers);
  };
  const refresh = async () => {
    if (closed || busy || checking || document.hidden || state.state !== "open") return;
    checking = true;
    try { const response = await fetch(base, { cache: "no-store", credentials: "same-origin" }); if (!response.ok) throw new Error(); const next = await response.json(); if (!closed && !busy && state.state === "open") { state = next; render(); } }
    catch { if (!closed && !busy && state.state === "open") { state = { ...state, state: "done", message: "Connect to check whether the engine is still waiting." }; render(); } }
    finally { checking = false; }
  };
  const visibility = () => {
    clearInterval(timer); timer = undefined;
    if (!document.hidden && !closed && state.state === "open") { void refresh(); timer = setInterval(() => { void refresh(); }, 1000); }
  };
  render(); visibility();
  document.addEventListener("visibilitychange", visibility);
  return () => { closed = true; clearInterval(timer); document.removeEventListener("visibilitychange", visibility); root.remove(); };
}
export function phoneView(host: HTMLElement, payload: EngineApproval, id: string) {
  if (!host.isConnected) return;
  const destroy = engineApprovalView(host, payload, id);
  const observer = new MutationObserver(() => { if (!host.isConnected) { observer.disconnect(); destroy(); } });
  observer.observe(document.body, { childList: true, subtree: true });
}
