// What waits for his tap, from every bot, in one list (18 December 2026): "I couldn't see the card", and on a call it went
// away when he spoke. Both apps show the list as one small layer over everything (src/shared/needs.ts has the words), and
// say back which cards they have up ("shown"), so a bot is told the truth about where its card is, and a card no app has
// up goes to his phone as one push.
//
// The parts that make the cards add a source here (engine cards: engines/approvals.ts; Tavi's own approvals:
// turns/index.ts; the PC ask and "You have the mouse and keyboard": pc/access.ts) and say when it changed. Answers never
// come through here: each card is answered by its own route, as before. This file imports nothing of theirs.
import { EventEmitter } from "node:events";
import { PUSH_BODY, cardWords, pushTitle, type Need, type Where } from "../shared/needs.js";
import { deliverDue, queueNotification } from "../proactive/notify.js";
import { audit } from "../store/log.js";

export type { Need, Where } from "../shared/needs.js";

/** How long a new card has to be reported shown before it goes to his phone as a push (and before a call says where it
 *  is); also the longest a bot's tool waits to hear where its card is. Tests move these. */
export const needTimes = { shownWaitMs: 3_000, toolWaitMs: 2_500 };

type Events = { changed: []; pulse: []; due: [need: Need, where: Where[]] };
/** changed: the list changed (both apps are sent it). pulse: he spoke on a call while a card waited, and it stays: the
 *  layer pulses. due: a card has waited shownWaitMs and an app has it up (where): a call says where it is. */
export const needEvents = new EventEmitter<Events>();

const sources = new Map<string, () => Need[]>();
/** A part's waiting cards. Returns the way to take the source away. */
export function needSource(name: string, list: () => Need[]): () => void {
  sources.set(name, list);
  needsChanged();
  return () => { if (sources.get(name) === list) { sources.delete(name); needsChanged(); } };
}

/** Every card waiting now, oldest first. A source that fails leaves the others. */
export function waitingNeeds(): Need[] {
  const all: Need[] = [];
  for (const list of sources.values()) { try { all.push(...list()); } catch { /* the other cards still show */ } }
  return all.sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
}

/* ---------- which app has which card up ---------- */

type Client = { kind: Where; ids: Set<string> };
const clients = new Map<string, Client>();
/** Ever reported shown, by any app: the push is for a card nobody has seen. */
const everShown = new Set<string>();
const waiters = new Set<() => void>();

/** An app with the team's updates is connected (its hello). */
export function needsClient(id: string, kind: Where) { if (!clients.has(id)) clients.set(id, { kind, ids: new Set() }); }
/** That app has these cards up now (all its layer lists, while the app is in front of him); [] when none or hidden. */
export function reportShown(id: string, kind: Where, ids: string[]) {
  const live = new Set(waitingNeeds().map((n) => n.id));
  const shown = new Set(ids.filter((x) => typeof x === "string" && live.has(x)).slice(0, 50));
  clients.set(id, { kind, ids: shown });
  for (const x of shown) everShown.add(x);
  for (const wake of [...waiters]) wake();
}
/** The app went away: what it had up is no longer in front of him. */
export function clientGone(id: string) { clients.delete(id); for (const wake of [...waiters]) wake(); }

/** Has any app of his had this card up since it appeared? */
export const wasShown = (id: string) => everShown.has(id);
/** Which of his apps have this card up now. */
export function whereShown(id: string): Where[] {
  const where = new Set<Where>();
  for (const c of clients.values()) if (c.ids.has(id)) where.add(c.kind);
  return [...where].sort((a, b) => (a === "phone" ? -1 : 1) - (b === "phone" ? -1 : 1));
}
/**
 * Where the card is, for a bot's tool result: waits up to waitMs for an app to report it shown (a new card reaches the
 * apps and is drawn in well under a second), at once when no app of his is connected. Words from cardWords.
 */
export function whereNow(id: string, waitMs = needTimes.toolWaitMs): Promise<{ where: Where[]; words: string }> {
  const answer = () => { const where = whereShown(id); return { where, words: cardWords(where) }; };
  if (whereShown(id).length || !clients.size || waitMs <= 0) return Promise.resolve(answer());
  return new Promise((resolve) => {
    const done = () => { waiters.delete(wake); clearTimeout(timer); resolve(answer()); };
    const wake = () => { if (whereShown(id).length || !clients.size) done(); };
    const timer = setTimeout(done, waitMs); timer.unref?.();
    waiters.add(wake);
  });
}
/** { card: words } for a tool result about a card just made. */
export async function cardNote(id: string): Promise<{ card: string }> { return { card: (await whereNow(id)).words }; }

/* ---------- a new card: the push when nobody has it up, and the call told where it is ---------- */

const known = new Map<string, ReturnType<typeof setTimeout>>();
const pushed = new Set<string>();
let queued = false;
/** A source's cards changed. Cheap to call often: the apps hear once per turn of the event loop. */
export function needsChanged() {
  if (queued) return;
  queued = true;
  queueMicrotask(() => { queued = false; settle(); needEvents.emit("changed"); });
}
function settle() {
  const now = waitingNeeds(), ids = new Set(now.map((n) => n.id));
  for (const need of now) if (!known.has(need.id)) {
    const timer = setTimeout(() => due(need.id), needTimes.shownWaitMs); timer.unref?.();
    known.set(need.id, timer);
  }
  for (const [id, timer] of known) if (!ids.has(id)) { clearTimeout(timer); known.delete(id); everShown.delete(id); }
  // a client's report about a card that has gone no longer counts
  for (const c of clients.values()) for (const id of c.ids) if (!ids.has(id)) c.ids.delete(id);
}
function due(id: string) {
  const need = waitingNeeds().find((n) => n.id === id);
  if (!need) return;
  const where = whereShown(id);
  if (where.length) { needEvents.emit("due", need, where); return; }
  // (seen already, and since put away: he knows it is there)
  if (everShown.has(id)) return;
  // "You have the mouse and keyboard" is his own doing at the PC: never a push.
  if (need.kind === "hands" || pushed.has(id)) return;
  pushed.add(id);
  try {
    // No private detail: the bot's name and "needs your OK". Said on a call too (gateway/server.ts, the command: source).
    queueNotification({ title: pushTitle(need.botName), spoken: `${pushTitle(need.botName)}. ${PUSH_BODY}`, priority: "urgent", source: `command:${id}` });
    void deliverDue(new Date()).catch(() => undefined);
    audit("system", "needs.push", id, { bot: need.bot, kind: need.kind });
  } catch { /* the card still waits on both apps */ }
}
/* ---------- his own words while a card waits ---------- */

type Handlers = { movedOn?: (bot: string) => void; spokeOver?: (bot: string) => string[] };
const handlers = new Map<string, Handlers>();
/** What a part does when he moves on or answers on a call (the PC ask: pc/access.ts). Returns the way to stop. */
export function needHandlers(name: string, h: Handlers): () => void { handlers.set(name, h); return () => { if (handlers.get(name) === h) handlers.delete(name); }; }
/** He sent this bot a new message of his own (typed, a call's or Siri's) while its turn waited (turns/index.ts enqueue). */
export function ownerMovedOnNeeds(bot: string) { for (const h of handlers.values()) { try { h.movedOn?.(bot); } catch { /* the others are still told */ } } }
/** On a call the voice passed on his words while this bot's turn waited on a card: a no, or something else. Returns the
 *  plain line of each card that closed. */
export function ownerSpokeOverNeeds(bot: string): string[] {
  const closed: string[] = [];
  for (const h of handlers.values()) { try { closed.push(...(h.spokeOver?.(bot) ?? [])); } catch { /* as above */ } }
  return closed;
}

/** He spoke on a call while a card waited, and it stays: the layer pulses so he can find it. */
export function pulseNeeds() { needEvents.emit("pulse"); }

/** Tests only: forget everything. */
export function resetNeeds() {
  for (const timer of known.values()) clearTimeout(timer);
  known.clear(); pushed.clear(); everShown.clear(); clients.clear(); waiters.clear();
}
