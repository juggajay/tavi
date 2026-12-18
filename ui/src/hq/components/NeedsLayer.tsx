// "Needs you" on the PC app (18 December 2026: "I couldn't see the card"): one quiet band at the top of the window, above
// everything, while anything waits for his tap from any bot. The window's own parts move down below it, and a page, a
// model, Health, Subscriptions, settings or a bot's computer open over the window start below it, so it covers none of
// them; in the browser's full screen it is a card at the top of that. Oldest first, "1 of 2" when there are more. Each
// answer goes by the card's own route (the decide message, the engine card's POST, the PIN sheet, Hand back); it stays
// until the card is answered, runs out or is no longer wanted. It tells the PC which cards it has up, so a bot never says
// a card is in front of him when it is not.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./needs.css";
import { useStore, set, sendSocket, openItem } from "../store";
import { BotFace } from "../avatar/BotAvatar";
import { needCount, needHeading, type Need } from "../../../../src/shared/needs";
import type { HqAccess } from "../../../../src/shared/protocol";

async function post(path: string, body: unknown): Promise<unknown> {
  let response: Response;
  try { response = await fetch(`/api/hq${path}`, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }); }
  catch { throw new Error("Couldn't reach Tavi. Try again."); }
  const data = await response.json().catch(() => ({})) as { error?: unknown };
  if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "That didn't go through. Try again.");
  return data;
}

export function NeedsLayer() {
  const needs = useStore(s => s.needs), bots = useStore(s => s.bots), pulse = useStore(s => s.needsPulse), decided = useStore(s => s.decided);
  const approvals = useStore(s => s.approvals), connected = useStore(s => s.connected), sheet = useStore(s => s.accessSheet);
  const [front, setFront] = useState<string | null>(null), [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const [pulsing, setPulsing] = useState(false), [hidden, setHidden] = useState(document.hidden);
  const [full, setFull] = useState<Element | null>(document.fullscreenElement);
  const band = useRef<HTMLElement>(null);
  // the card he was looking at stays in front, wherever it now is in the list; else the oldest
  const index = Math.max(0, needs.findIndex(x => x.id === front));
  const n: Need | undefined = needs[index];
  // The PIN sheet open for this ask: the layer steps aside while he types.
  const away = !n || (n.kind === "pc-ask" && !!sheet);
  useEffect(() => { const seen = () => setHidden(document.hidden); document.addEventListener("visibilitychange", seen); return () => document.removeEventListener("visibilitychange", seen); }, []);
  useEffect(() => { const change = () => setFull(document.fullscreenElement); document.addEventListener("fullscreenchange", change); return () => document.removeEventListener("fullscreenchange", change); }, []);
  // Which cards this app has up now (all the layer lists while it is in front of him), and again after the link returns.
  const shown = away || hidden ? "" : needs.map(x => x.id).join(",");
  useEffect(() => { if (!connected) return; try { sendSocket({ type: "needs_shown", ids: shown ? shown.split(",") : [] }); } catch { /* said again when the link returns */ } }, [shown, connected]);
  useEffect(() => { if (!pulse) return; setPulsing(false); const start = requestAnimationFrame(() => setPulsing(true)); const stop = setTimeout(() => setPulsing(false), 1800); return () => { cancelAnimationFrame(start); clearTimeout(stop); }; }, [pulse]);
  useEffect(() => { if (busy && !needs.some(x => x.id === busy)) setBusy(null); }, [needs, busy]);
  // Where the band ends: what opens over the whole window starts below it (needs.css).
  useLayoutEffect(() => {
    const root = document.documentElement, el = band.current;
    if (!el || full) { root.style.removeProperty("--needs-bottom"); return; }
    const measure = () => root.style.setProperty("--needs-bottom", `${Math.round(el.getBoundingClientRect().bottom)}px`);
    measure();
    const watch = new ResizeObserver(measure); watch.observe(el);
    return () => { watch.disconnect(); root.style.removeProperty("--needs-bottom"); };
  });
  if (away || !n) return null;
  const bot = bots.find(b => b.id === n.bot);
  const off = busy === n.id || !!decided[n.id];
  const answer = async (go: () => Promise<unknown> | void) => {
    if (off) return;
    setBusy(n.id); setError(null);
    try { await go(); }
    catch (err) { setBusy(null); setError(err instanceof Error ? err.message : "That didn't go through. Try again."); }
  };
  const decide = (decision: "approve" | "reject", task = false) => answer(() => {
    sendSocket({ type: "decide", id: n.id, nonce: n.approval!.nonce, decision, ...(task && n.approval?.task ? { scope: "task" as const } : {}) });
    set(s => ({ decided: { ...s.decided, [n.id]: true } }));
  });
  const page = () => { const item = n.kind === "command" ? n.item ?? n.id : approvals[n.id]?.item_id; if (item) void openItem(item); else set({ error: "The card's page hasn't arrived yet. Try again in a moment." }); };
  const count = needCount(index, needs.length);
  const layer = <section ref={band} className={`needs-layer${full ? " is-floating" : ""}${pulsing ? " is-pulsing" : ""}${n.kind === "hands" ? " is-hands" : ""}`} aria-label="Waiting for you">
    {bot && <span className="needs-layer__face"><BotFace shape={bot.look.shape} colour={bot.look.colour} size={26} /></span>}
    <div className="needs-layer__words">
      <small>{needHeading(n)}</small>
      <p className="needs-layer__line">{n.line}</p>
      {error && <p className="error needs-layer__error" role="alert">{error}</p>}
    </div>
    <div className="needs-layer__acts">
      {n.kind === "command" && (n.choices ?? []).map(([label, choice]) => <button key={choice} className={`btn btn--sm ${choice === "deny" ? "btn--secondary" : "btn--primary"}`} disabled={off}
        onClick={() => void answer(() => post(`/engine-approvals/${encodeURIComponent(n.id)}`, { choice }))}>{label}</button>)}
      {n.kind === "approval" && <><button className="btn btn--primary btn--sm" disabled={off} onClick={() => void decide("approve")}>Approve</button>
        {n.approval?.task && <button className="btn btn--secondary btn--sm" disabled={off} onClick={() => void decide("approve", true)}>Allow for this task</button>}
        <button className="btn btn--secondary btn--sm" disabled={off} onClick={() => void decide("reject")}>Don't</button></>}
      {n.kind === "pc-ask" && <><button className="btn btn--primary btn--sm" disabled={off} onClick={() => set({ accessSheet: { bot: n.bot, minutes: n.minutes } })}>Open</button>
        <button className="btn btn--secondary btn--sm" disabled={off} onClick={() => void answer(async () => { const value = await post("/pc-access/decline", {}) as HqAccess; if (value && "grant" in value) set({ access: value }); })}>No</button></>}
      {n.kind === "hands" && <button className="btn btn--primary btn--sm" disabled={off} onClick={() => void answer(async () => { const value = await post("/pc-access/hand-back", {}) as HqAccess; if (value && "grant" in value) set({ access: value }); })}>Hand back</button>}
      {(n.kind === "command" || n.kind === "approval") && <button className="link-btn needs-layer__page" onClick={page}>See it</button>}
    </div>
    {count && <div className="needs-layer__nav"><span>{count}</span><button className="icon-btn" aria-label="Next waiting" onClick={() => setFront(needs[(index + 1) % needs.length].id)}>›</button></div>}
  </section>;
  return full ? createPortal(layer, full) : layer;
}
