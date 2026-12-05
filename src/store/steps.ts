// A model's steps (the desktop's project space): every time a saved model is made again in an older one's place, that
// is a step: which version it replaced, when, who did it and what changed in plain words. Models are never trimmed from
// the items store, so every earlier version is still there; this keeps what links them, which the apps used to hold
// only in memory. Going back to an earlier step is the owner's own action from his app: the earlier version is saved
// again as the newest, as one more step, so nothing is ever lost and going back can itself be undone.
// Kept beside the settings (one small row per step, by the new version's id), so no table was added.
import { db, nowIso } from "./db.js";
import { createItem, findItems, getItem, publishItem } from "./items.js";
import { newTurn, type TurnInfo } from "../brain/turn.js";
import type { Item, ModelStep, Origin } from "../shared/protocol.js";
import { stepWords } from "../shared/model3d/diff.js";
import { itemBot, makerName } from "../hq/ownership.js";

type Model = Extract<Item, { kind: "model" }>;
type Kept = { replaces: string; at: string; bot: string | null; by: "bot" | "owner"; words: string };
/** How many steps the list shows, newest first. Every step is kept; older ones are not listed. */
export const STEPS_SHOWN = 30;
const KEY = "model_step:";
const WORDS_MAX = 160;

const read = (item: string): Kept | null => {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(KEY + item) as { value: string } | undefined;
  if (!row) return null;
  try { const k = JSON.parse(row.value) as Kept; return typeof k.replaces === "string" ? k : null; } catch { return null; }
};
const sourceOf = (id: string) => { const it = getItem(id); return it?.kind === "model" ? it.payload : undefined; };
const short = (s: string) => (s.length > WORDS_MAX ? `${s.slice(0, WORDS_MAX - 1).replace(/\s+\S*$/, "")}…` : s);

/** A model took another's place: keep the step. The first record for a version stands (going back writes its own). */
export function recordStep(item: Item, replaces: string, turn: TurnInfo | null, own?: { words: string }) {
  if (item.kind !== "model" || turn?.persist === false || read(item.id)) return;
  const old = getItem(replaces);
  if (old?.kind !== "model") return;
  const kept: Kept = { replaces, at: nowIso(), bot: turn?.bot ?? itemBot(item), by: own ? "owner" : "bot", words: short(own?.words ?? stepWords(old.payload, item.payload, sourceOf)) };
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING").run(KEY + item.id, JSON.stringify(kept));
}

/** The version that took this one's place, if any. */
export function replacedBy(item: string): string | null {
  const row = db.prepare("SELECT key FROM settings WHERE key LIKE ? AND value LIKE ? LIMIT 1").get(`${KEY}%`, `%"replaces":"${item.replace(/[%"\\]/g, "")}"%`) as { key: string } | undefined;
  return row ? row.key.slice(KEY.length) : null;
}

/** Whether the owner himself made this version by going back to an earlier one. */
export const wentBack = (item: string) => read(item)?.by === "owner";

/**
 * A model's steps, newest first: this version, the one it replaced, and so on back to the first, at most STEPS_SHOWN.
 * more: there are older steps than the list shows.
 */
export function stepsOf(item: string): { steps: ModelStep[]; more: boolean } {
  const steps: ModelStep[] = [];
  let id: string | null = item;
  for (let n = 0; id && n < STEPS_SHOWN; n++) {
    const it = getItem(id), k = read(id);
    if (it?.kind !== "model") break;
    steps.push({ item: id, words: k ? k.words : "First made", at: k?.at ?? it.created_at, by: k?.by === "owner" ? "You" : makerName(k ? k.bot : itemBot(it)).replace(/^the earlier assistant$/, "Tavi"), now: n === 0 });
    id = k?.replaces ?? null;
  }
  return { steps, more: !!id && !!getItem(id) };
}

const ancestor = (of: string, id: string) => {
  for (let cur = read(of)?.replaces, n = 0; cur && n < 2000; cur = read(cur)?.replaces, n++) if (cur === id) return true;
  return false;
};

/**
 * Go back to an earlier step: that version saved again as the newest, in the current one's place, as a new step. Only
 * the owner's app calls this (src/hq/space-route.ts); no tool does. An arrangement's pieces come from other saved
 * models, and a later refresh brings in the newest model with a piece's title: so each piece whose own model has moved
 * on since is saved again too, as it was then, and the arrangement points at that copy. What he sees is then also what
 * a refresh or a change to that piece carries on from.
 */
export function goBack(a: { current: string; to: string; origin: Origin | null }): Model {
  const current = getItem(a.current), to = getItem(a.to);
  if (current?.kind !== "model" || to?.kind !== "model") throw new Error("That step is no longer kept.");
  if (replacedBy(current.id)) throw new Error("This model has changed since. Look at the newest one, then go back from there.");
  if (!ancestor(current.id, to.id)) throw new Error("That is not an earlier step of this model.");
  const was = stepsOf(current.id).steps.find((s) => s.item === to.id);
  const turn = newTurn({ bot: itemBot(current) ?? undefined, origin: a.origin, job_id: null });
  const payload = structuredClone(to.payload);
  for (const pc of payload.arrangement?.pieces ?? []) {
    const then = getItem(pc.item);
    if (then?.kind !== "model" || then.payload.arrangement) continue;
    const newest = findItems(pc.title, 500).find((i): i is Model => i.kind === "model" && !i.payload.arrangement && i.title.toLowerCase() === pc.title.toLowerCase());
    if (!newest || newest.id === then.id) continue;
    const pieceTurn = newTurn({ bot: itemBot(then) ?? undefined, origin: null, job_id: null });
    const copy = createItem(pieceTurn, { kind: "model", title: then.title, source: then.source, payload: then.payload });
    recordStep(copy, newest.id, pieceTurn, { words: `Went back with ${current.title}` });
    publishItem(copy, pieceTurn, false, false, newest.id);
    pc.item = copy.id;
  }
  const item = createItem(turn, { kind: "model", title: current.title, source: to.source, payload }) as Model;
  recordStep(item, current.id, turn, { words: `Went back to: ${was && was.words !== "First made" ? was.words : "how it was first made"}` });
  publishItem(item, turn, true, false, current.id);
  return item;
}
