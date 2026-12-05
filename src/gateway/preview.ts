// A checked change, drawn before it is saved (the desktop's project space). One path for every maker: when a tool has
// worked out what a change to a saved model would make and the owner has that model open in the project space (or an
// arrangement with it as a piece), the would-be model goes to his app as a preview. He answers it there with Apply or
// Not this; nothing here saves anything.
//
// What protects the model is unchanged and still on this side: a bot makes the change with its change tool, after his
// yes, as before. While a preview waits, this adds refusals at the one place every change lands (landing, called from
// showModel and the arrangement's present): a change to that model that is not the one drawn for him; the drawn one in
// the same turn it was checked in, or in a turn nobody started; after his Not this, that same change again; and, while
// a change to one piece is drawn over a set, any change to the set itself until that piece's own model has been made.
// His tap on Apply is sent to the bot as his own message, with words written here naming exactly what he tapped.
import { createHash } from "node:crypto";
import type { TurnInfo } from "../brain/turn.js";
import { bus } from "../events.js";
import { clientById, clients, type ClientInfo } from "./clients.js";
import type { Item, ModelPayload, SpacePreview } from "../shared/protocol.js";
import { countWords, diffModels, nothingChanged, shapeOf, stepWords } from "../shared/model3d/diff.js";
import { getItem } from "../store/items.js";
import { remadeIn } from "../workshop/arrange.js";

type Model = Extract<Item, { kind: "model" }>;
/** A preview waits this long for his answer, then goes. */
export const PREVIEW_MINUTES = 15;
/** After the drawn change is made to a piece's own model, how long its preview waits for the set to be refreshed. */
const APPLYING_MS = 90_000;
export type Gone = "applied" | "refused" | "replaced" | "changed" | "expired";
/** how: the words for making it after his yes, such as "change_deck with the same item and changes, check_item itm_… and confirmed true". */
export type Offer = { old: Model; payload: ModelPayload; tool: string; how: string };
export type Waiting = {
  id: string; client: string; bot: string | null; job: string | null; target: string; title: string; shown: string; shownTitle: string;
  digest: string; words: string; counts: string; tool: string; how: string; state: "waiting" | "applying"; at: number; view: SpacePreview; timer?: ReturnType<typeof setTimeout>;
};

/** What a model's parts come to (each by id, shape, place and material), so the change made later can be told from any other. */
export const digestOf = (payload: Pick<ModelPayload, "parts">) => createHash("sha256").update(JSON.stringify(payload.parts.map((p) => [p.id, shapeOf(p)]))).digest("hex");

/**
 * Whether a change may land on a model that has a preview waiting (pure). Only the change drawn for him, and only in a
 * later turn that somebody started: his answer comes after he has seen it.
 */
export function mayLand(p: Pick<Waiting, "digest" | "job" | "words">, change: { digest: string; job: string | null; background: boolean }): string | null {
  if (change.digest !== p.digest) return `A different change to this model is drawn in his project space, waiting for his answer (${p.words}). Check this change first so he sees it instead, or ask him.`;
  if (change.background) return "He has not answered the change drawn in his project space, and nobody is here to answer it now. Leave it for him.";
  if (p.job !== null && change.job === p.job) return "He has not answered yet: this change was only just drawn in his project space. Tell him in a sentence what would change and wait for his yes (his tap on Apply, or his word).";
  return null;
}

const waiting = new Map<string, Waiting>(); // by the model the change is to
const refusals = new Map<string, { digest: string; at: number }>(); // his Not this, by model
const KEEP_MS = PREVIEW_MINUTES * 60_000;
let seq = 0;

function tell(p: Waiting, gone?: Gone) {
  bus.emit("preview", { client_id: p.client, item: p.shown, preview: gone ? null : { ...p.view, state: p.state }, ...(gone ? { gone } : {}) });
}
function drop(p: Waiting, why: Gone) {
  if (waiting.get(p.target) !== p) return;
  waiting.delete(p.target);
  clearTimeout(p.timer);
  tell(p, why);
}
function arm(p: Waiting, ms: number, why: Gone) {
  clearTimeout(p.timer);
  p.timer = setTimeout(() => drop(p, why), ms);
  p.timer.unref?.();
}

const inSpace = (c: ClientInfo | undefined): c is ClientInfo => !!c && c.v === 2 && c.kind === "desktop" && c.screen?.space === true && !!c.screen.item_id;
const holds = (shown: Model, old: Model) => shown.id === old.id || !!shown.payload.arrangement?.pieces.some((pc) => pc.item === old.id || pc.title.toLowerCase() === old.title.toLowerCase());
/** The owner's app that has this model (or an arrangement with it as a piece) open in the project space, and that item. */
function spaceFor(turn: TurnInfo, old: Model): { client: ClientInfo; shown: Model } | null {
  if (turn.persist === false || turn.background) return null;
  const asked = turn.origin && "client" in turn.origin ? clientById(turn.origin.id) : undefined;
  for (const c of [asked, ...clients.values()]) {
    if (!inSpace(c)) continue;
    const shown = getItem(c.screen!.item_id!);
    if (shown?.kind === "model" && holds(shown, old)) return { client: c, shown };
  }
  return null;
}
/** Whether a check of a change to this model will be drawn in his project space (its table then stays out of the way). */
export const previewing = (turn: TurnInfo, old?: Model) => !!old && !!spaceFor(turn, old);

/**
 * A checked change to a saved model: drawn in his project space if he has it open there. Returns what was offered, or
 * null when he is not in the project space on it (nothing is sent; the conversation carries it as before).
 */
export function offerPreview(turn: TurnInfo, o: Offer): Waiting | null {
  const at = spaceFor(turn, o.old);
  if (!at) return null;
  let payload = o.payload;
  if (at.shown.id !== o.old.id) {
    // (one piece of the arrangement he has open: the set as it would be with that piece made again in its place)
    try { payload = remadeIn(turn, at.shown, o.old, o.payload); } catch { return null; }
  }
  const diff = diffModels(at.shown.payload, payload);
  if (nothingChanged(diff)) return null;
  const made = diffModels(o.old.payload, o.payload);
  const words = stepWords(o.old.payload, o.payload, (id) => { const it = getItem(id); return it?.kind === "model" ? it.payload : undefined; });
  // one at a time: an earlier one from this bot or on this screen gives way to this
  for (const p of [...waiting.values()]) if (p.target === o.old.id || p.client === at.client.id || (turn.bot && p.bot === turn.bot)) {
    waiting.delete(p.target);
    clearTimeout(p.timer);
    if (p.shown !== at.shown.id || p.client !== at.client.id) tell(p, "replaced");
  }
  refusals.delete(o.old.id);
  const id = `prv_${Date.now().toString(36)}${(++seq).toString(36)}`, now = Date.now();
  const p: Waiting = {
    id, client: at.client.id, bot: turn.bot ?? null, job: turn.job_id, target: o.old.id, title: o.old.title, shown: at.shown.id, shownTitle: at.shown.title,
    digest: digestOf(o.payload), words, counts: countWords(made), tool: o.tool, how: o.how, state: "waiting", at: now,
    view: { id, item: at.shown.id, title: at.shown.id === o.old.id ? "" : o.old.title, words, counts: { added: diff.added.length, changed: diff.changed.length, removed: diff.removed.length }, payload, state: "waiting", until: new Date(now + KEEP_MS).toISOString() },
  };
  waiting.set(p.target, p);
  arm(p, KEEP_MS, "expired");
  tell(p);
  return p;
}

/**
 * For a tool asked only to check a change (check true): nothing is saved, the change is offered to his project space,
 * and this is what the bot reads back.
 */
export function checkedOnly(turn: TurnInfo, o: Offer, extra: Record<string, unknown> = {}) {
  const drawn = offerPreview(turn, o), diff = diffModels(o.old.payload, o.payload);
  return {
    checked: o.old.title, nothing_saved: true, would_change: stepWords(o.old.payload, o.payload), parts: countWords(diff), ...extra,
    preview: drawn ? "It is drawn in his project space, new, changed and removed parts each in their own colour, with Apply and Not this." : "He does not have it open in the project space, so say in words what would change.",
    next: `Tell him in a sentence what would change and wait for his yes${drawn ? " (his tap on Apply is his yes; Not this is his no)" : ""}. Then call ${o.how}. If he changes his mind, check again.`,
  };
}

/** Called where a change to a saved model is about to be saved: a refusal in plain words, or null to carry on. */
export function landing(turn: TurnInfo, replaces: string, payload: Pick<ModelPayload, "parts">): string | null {
  const digest = digestOf(payload), p = waiting.get(replaces);
  if (!p) {
    // the set he is looking at, with a change to one of its pieces drawn over it: it stays as it is until he has
    // answered and that piece's own model has been made (then the set is made again with it, as the makers do)
    const over = [...waiting.values()].find((x) => x.shown === replaces);
    if (over && over.state !== "applying") return `A change is drawn over this model in his project space, waiting for his answer (${over.words}). Leave the model as it is until he answers, or check this change so he sees it instead.`;
    const no = refusals.get(replaces);
    if (no && Date.now() - no.at > KEEP_MS) refusals.delete(replaces);
    else if (no && no.digest === digest) return "He said no to that change in his project space (Not this). It must not be made. If he now asks for it, check it again so he sees it.";
    return null;
  }
  const refusal = mayLand(p, { digest, job: turn.job_id, background: turn.background });
  if (refusal) return refusal;
  // (a piece's own model first, then the set he is looking at: the preview stays up until the set is made again)
  if (p.shown !== p.target) { p.state = "applying"; tell(p); arm(p, APPLYING_MS, "applied"); }
  return null;
}

bus.on("item", ({ item, replaces }) => {
  if (item.kind !== "model" || !replaces) return;
  for (const p of [...waiting.values()]) {
    // the model he is looking at was made again: the drawn change (applied), or something else under it (changed)
    if (replaces === p.shown) drop(p, p.state === "applying" || (p.shown === p.target && digestOf(item.payload) === p.digest) ? "applied" : "changed");
    else if (replaces === p.target && p.state !== "applying") drop(p, "changed");
  }
});

/** The preview waiting on this client's screen, if any (for an app that has just opened the project space). */
export function previewFor(clientId: string, item: string): SpacePreview | null {
  const p = [...waiting.values()].find((x) => x.client === clientId && x.shown === item);
  return p ? { ...p.view, state: p.state } : null;
}
export const waitingFor = (clientId: string) => [...waiting.values()].find((x) => x.client === clientId) ?? null;

/**
 * His answer from his own app: Apply or Not this. Returns the bot to tell, the words that go in the conversation as
 * his, and what the bot is told about them. Throws in plain words when that preview is no longer the one waiting.
 */
export function answerPreview(a: { id: string; client: string; answer: "apply" | "no" }): { bot: string | null; text: string; note: string } {
  const p = [...waiting.values()].find((x) => x.id === a.id);
  const c = clientById(a.client);
  if (!p || p.client !== a.client || !inSpace(c) || c.screen!.item_id !== p.shown) throw new Error("That change is no longer waiting. Ask for it again.");
  if (p.state !== "waiting") throw new Error("That change is already being made.");
  const about = `the change you checked to "${p.title}" [item ${p.target}]: ${p.words} (${p.counts})`;
  if (a.answer === "no") {
    refusals.set(p.target, { digest: p.digest, at: Date.now() });
    drop(p, "refused");
    return { bot: p.bot, text: "Not this.", note: ` He tapped Not this in the project space on ${about} That is his no: nothing was changed, and that change must not be made. Say so in a few words; ask what he would like instead only if it is not clear.` };
  }
  return {
    bot: p.bot, text: "Yes, apply it.",
    note: ` He tapped Apply in the project space on ${about} That tap is his yes to exactly that change and to nothing else. Make it now: ${p.how}.${p.shown !== p.target ? ` Then bring it into "${p.shownTitle}" with change_arrangement refresh on that piece.` : ""} Any other change needs its own check first.`,
  };
}

/** For the bot's screen line: that he is in the project space, and a change of its own still waiting there. */
export function describeSpace(clientId: string): string {
  const c = clientById(clientId);
  if (!inSpace(c)) return "";
  const p = [...waiting.values()].find((x) => x.client === clientId && x.state === "waiting");
  return ` He has it open in the project space: check a change before making it (the check tools; or check true on change_wall_frame, change_roof_frame and change_arrangement), so it is drawn there for him to Apply or refuse.${p ? ` Drawn there now and not yet answered: ${p.words}.` : ""}`;
}

/** A new conversation with a bot: what it had drawn for him goes. */
export function dropPreviewsOf(bot: string) {
  for (const p of [...waiting.values()]) if (p.bot === bot) drop(p, "expired");
}
/** For the checks: nothing waiting, nothing refused. */
export function clearPreviews() {
  for (const p of waiting.values()) clearTimeout(p.timer);
  waiting.clear();
  refusals.clear();
}
