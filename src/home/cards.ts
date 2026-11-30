import type { TurnCtx } from "../brain/turn.js";
import { createItem, publishItem } from "../store/items.js";
import type { HomePayload } from "./shape.js";

export function showHome(ctx: TurnCtx, payload: HomePayload) {
  if (ctx.test) ctx.turn.persist = false;
  const title = payload.view === "pantry" ? "Food in the house" : payload.view === "review" ? "Review your grocery order" : payload.view === "trolley" ? "Your trolley" : "Grocery settings";
  const item = createItem(ctx.turn, { kind: "home", title, source: "Your home record", payload: { ...payload, practice: ctx.test } });
  publishItem(item, ctx.turn); return item;
}
