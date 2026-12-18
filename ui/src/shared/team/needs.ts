// "Needs you" on the phone (18 December 2026: "I couldn't see the card"): one small layer over everything (the call, the
// conversation, a page, a model, Health, a bot's computer, full screen) while anything waits for his tap, from any bot. A
// command card, one of Tavi's own approvals, a bot's ask to open his PC, and Hand back when he has the mouse and keyboard;
// oldest first, "1 of 2" when there are more. It answers only by the routes the cards themselves use, and stays until the
// card is answered, runs out, or is no longer wanted. It tells the PC which cards it has up, so a bot never says a card is
// in front of him when it is not.
import "./needs.css";
import type { Need } from "../../../../src/shared/needs";
import { needCount, needHeading } from "../../../../src/shared/needs";
import { esc } from "../items/describe";

type Hooks = {
  /** The bot's face, as its conversation shows it ("" when it is not on the team). */
  face(bot: string): string;
  /** A message to the PC over the app's own link (decide, needs_shown). */
  send(message: Record<string, unknown>): void;
  /** The team's own request: throws the PC's own words when refused. */
  request(url: string, data?: unknown, method?: string): Promise<unknown>;
  /** Open the card's whole page (an engine card's item, or an approval's draft). */
  openCard(ref: string, kind: "item" | "approval"): void;
  /** Open access from a bot's ask: the PIN sheet, filled in from the ask. */
  openAsk(): void;
  decline(): Promise<void>;
  /** The PC answered about access (Hand back). */
  access(value: unknown): void;
  /** An approval was answered here: the conversation's row shows it as sent. */
  decided(id: string): void;
  /** The PIN sheet is open for an ask: the layer steps aside while he types. */
  sheetOpen(): boolean;
  error(text: string): void;
};

export function createNeedsLayer(app: HTMLElement, h: Hooks) {
  const layer = document.createElement("section");
  layer.className = "needs"; layer.hidden = true; layer.setAttribute("aria-label", "Waiting for you");
  app.append(layer);
  let list: Need[] = [], at = 0, reported = "", pulseTimer: ReturnType<typeof setTimeout> | undefined;
  const busy = new Set<string>();

  function paint() {
    const hide = !list.length || h.sheetOpen();
    layer.hidden = hide;
    app.classList.toggle("needs-on", !hide);
    if (hide) { layer.replaceChildren(); app.style.removeProperty("--needs-h"); report(); return; }
    at = Math.min(at, list.length - 1);
    const n = list[at], count = needCount(at, list.length), off = busy.has(n.id) ? " disabled" : "";
    const acts = n.kind === "command" ? (n.choices ?? []).map(([label, choice]) => `<button type="button" data-choice="${choice}"${choice === "deny" ? ' class="needs-no"' : ""}${off}>${esc(label)}</button>`).join("")
      : n.kind === "approval" ? `<button type="button" data-decide="approve"${off}>Approve</button>${n.approval?.task ? `<button type="button" data-decide="approve" data-scope="task"${off}>Allow for this task</button>` : ""}<button type="button" class="needs-no" data-decide="reject"${off}>Don't</button>`
      : n.kind === "pc-ask" ? `<button type="button" data-open${off}>Open</button><button type="button" class="needs-no" data-no${off}>No</button>`
      : `<button type="button" data-back${off}>Hand back</button>`;
    const page = n.kind === "command" || n.kind === "approval";
    layer.dataset.kind = n.kind;
    layer.innerHTML = `<div class="needs-card" role="group" aria-label="${esc(needHeading(n))}"><div class="needs-top"><span class="needs-face" aria-hidden="true">${h.face(n.bot)}</span><small>${esc(needHeading(n))}</small>${count ? `<span class="needs-count">${esc(count)}</span><button type="button" class="needs-next" aria-label="Next waiting">›</button>` : ""}</div><p class="needs-line">${esc(n.line)}</p><div class="needs-acts">${acts}${page ? `<button type="button" class="needs-page" data-page>See it</button>` : ""}</div></div>`;
    layer.querySelector<HTMLButtonElement>(".needs-next")?.addEventListener("click", () => { at = (at + 1) % list.length; paint(); });
    layer.querySelectorAll<HTMLButtonElement>("[data-choice]").forEach(b => b.onclick = () => void answer(n, () => h.request(`/api/hq/engine-approvals/${encodeURIComponent(n.id)}`, { choice: b.dataset.choice })));
    layer.querySelectorAll<HTMLButtonElement>("[data-decide]").forEach(b => b.onclick = () => void answer(n, async () => {
      h.send({ type: "decide", id: n.id, nonce: n.approval!.nonce, decision: b.dataset.decide, ...(b.dataset.scope === "task" && n.approval?.task ? { scope: "task" } : {}) });
      h.decided(n.id);
    }));
    layer.querySelector<HTMLButtonElement>("[data-open]")?.addEventListener("click", () => { h.openAsk(); paint(); });
    layer.querySelector<HTMLButtonElement>("[data-no]")?.addEventListener("click", () => void answer(n, () => h.decline()));
    layer.querySelector<HTMLButtonElement>("[data-back]")?.addEventListener("click", () => void answer(n, async () => h.access(await h.request("/api/hq/pc-access/hand-back", {}, "POST"))));
    layer.querySelector<HTMLButtonElement>("[data-page]")?.addEventListener("click", () => h.openCard(n.kind === "command" ? n.item ?? n.id : n.id, n.kind === "command" ? "item" : "approval"));
    // (how far a page or model shown moves down, so the layer covers none of it: needs.css)
    app.style.setProperty("--needs-h", `${layer.offsetHeight + 8}px`);
    report();
  }
  /** One answer at a time per card: its buttons stay off until the PC's own list no longer has it (or it failed). */
  async function answer(n: Need, go: () => Promise<unknown>) {
    if (busy.has(n.id)) return;
    busy.add(n.id); paint();
    try { await go(); }
    catch (e) { busy.delete(n.id); h.error((e as Error).message || "That didn't go through. Try again."); paint(); }
  }
  /** The cards it has up now, while the app is in front of him: the PC tells a bot the truth about where its card is. */
  function report(force = false) {
    const ids = !layer.hidden && !document.hidden ? list.map(n => n.id) : [];
    const key = ids.join(",");
    if (key === reported && !force) return;
    reported = key;
    h.send({ type: "needs_shown", ids });
  }
  document.addEventListener("visibilitychange", () => report());
  return {
    /** The PC's list (hq_needs, or the state when the app starts or rejoins). */
    accept(value: unknown) {
      if (!Array.isArray(value)) return;
      const before = list[at]?.id;
      list = (value as Need[]).filter(n => n && typeof n.id === "string" && typeof n.line === "string");
      for (const id of busy) if (!list.some(n => n.id === id)) busy.delete(id);
      // (the card he was looking at stays in front, wherever it now is in the list)
      const still = list.findIndex(n => n.id === before);
      at = still >= 0 ? still : 0;
      paint();
    },
    /** He spoke on a call and the card stays: a short pulse so he can find it. */
    pulse() {
      if (layer.hidden) return;
      layer.classList.remove("needs-pulse"); void layer.offsetWidth; layer.classList.add("needs-pulse");
      clearTimeout(pulseTimer); pulseTimer = setTimeout(() => layer.classList.remove("needs-pulse"), 1800);
    },
    /** The link came back (a new hello): say again what is up, and draw again (a sheet may have closed). */
    again() { paint(); report(true); },
    /** Answered from its row in the conversation: its buttons here stay off too. */
    sent(id: string) { busy.add(id); if (list.length) paint(); },
    /** A sheet opened or closed. */
    redraw() { if (list.length) paint(); },
    get waiting() { return list.length; },
  };
}
export type NeedsLayer = ReturnType<typeof createNeedsLayer>;
