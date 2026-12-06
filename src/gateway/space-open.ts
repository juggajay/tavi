// A bot opening a saved model in the owner's project space on his PC, when he asks it to in his own turn
// (open_project_space). It is only a view: the app does what its own Open project space button does. Nothing here
// saves, applies, answers or goes back, and a change drawn there for his answer (gateway/preview.ts) is never switched
// away from: his Apply, Not this and Go back to this stay his own, from his app.
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import { bus } from "../events.js";
import { itemAccess, mayLookItem } from "../hq/ownership.js";
import { ownerRequested } from "../hq/turns/requester.js";
import type { Item } from "../shared/protocol.js";
import { findItems, getItem } from "../store/items.js";
import { clients, type ClientInfo } from "./clients.js";
import { waitingFor } from "./preview.js";

export type SpaceOpened = { opened: string } | { already_open: string } | { not_opened: string } | { error: string };

/** The item by its id, else by its exact title (the newest model with it that this bot may look at first). */
function named(turn: TurnInfo, ref: string): Item | null {
  const direct = getItem(ref);
  if (direct) return direct;
  const same = findItems(ref, 500).filter((i) => i.title.toLowerCase() === ref.toLowerCase());
  return same.find((i) => i.kind === "model" && mayLookItem(turn, i)) ?? same.find((i) => i.kind === "model") ?? same[0] ?? null;
}

/** His connected desktop apps, one each (an app can have more than one connection open; the one reporting a screen counts). */
function desktops(): Map<string, ClientInfo> {
  const found = new Map<string, ClientInfo>();
  for (const c of clients.values()) if (c.v === 2 && c.kind === "desktop" && (!found.has(c.id) || (!found.get(c.id)!.screen && c.screen))) found.set(c.id, c);
  return found;
}

export function openProjectSpace(ctx: Pick<TurnCtx, "background" | "turn">, item: string): SpaceOpened {
  const turn = ctx.turn;
  if (ctx.background || turn.background || ownerRequested(turn.job_id) !== true) return { error: "Only when he asks: the project space is opened only in a turn he started himself, typed or spoken. Nothing was opened." };
  const ref = item.trim();
  const it = ref ? named(turn, ref) : null;
  if (!it) return { error: `There is no saved model "${ref}". Give its item id or its exact title.` };
  const refusal = itemAccess(turn, it, true);
  if (refusal) return { error: refusal };
  if (it.kind !== "model") return { error: `"${it.title}" is not a 3D model, so it can't open in the project space: only a model or a set of models can.` };

  // the desktop the turn came from, else his one connected desktop
  const asked = turn.origin && "client" in turn.origin ? turn.origin.id : null;
  const pcs = desktops();
  const desk = (asked ? pcs.get(asked) : undefined) ?? (pcs.size === 1 ? [...pcs.values()][0] : undefined);
  if (!desk) {
    if (pcs.size > 1) return { not_opened: `He has more than one PC app open and this request did not come from one of them, so nothing was opened. He can open "${it.title}" in the project space with the Open project space button on the PC he is at.` };
    // the phone (or no app): the model goes on the screen he asked from, the usual way
    const phone = asked ? [...clients.values()].find((c) => c.v === 2 && c.id === asked) : undefined;
    if (!phone) return { not_opened: `The project space is only in the desktop app, and his PC app is not open, so nothing was opened. He can open "${it.title}" in the project space on the PC with the Open project space button.` };
    if (phone.screen?.item_id !== it.id) bus.emit("surface", { client_id: phone.id, cmd: { cmd: "open", item_id: it.id } });
    return { not_opened: `The project space is only in the desktop app, and his PC app is not open. "${it.title}" is on his screen as usual; he can open the project space on the PC with the Open project space button.` };
  }
  const screen = desk.screen, inSpace = screen?.space === true && !!screen.item_id;
  if (inSpace && screen!.item_id === it.id) return { already_open: `"${it.title}" is already open in the project space on his PC.` };
  // a change drawn there on another model, waiting for his answer: left where it is
  const drawn = waitingFor(desk.id);
  if (inSpace && drawn?.state === "waiting" && drawn.shown === screen!.item_id) return { error: "A change is drawn in his project space on another model, waiting for his answer there, so it was not switched away. Tell him it is waiting for his answer; once he has answered it (Apply or Not this), it can be opened." };
  bus.emit("surface", { client_id: desk.id, cmd: { cmd: "space", item_id: it.id } });
  return { opened: `Opened "${it.title}" in the project space on his PC.` };
}
