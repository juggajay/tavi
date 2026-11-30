import type { TurnCtx } from "../brain/turn.js";
import { createItem, publishItem } from "../store/items.js";
import type { LoginsPayload } from "./cardShape.js";

export function showLogins(ctx: TurnCtx, payload: LoginsPayload) {
  if (ctx.test) ctx.turn.persist = false;
  const item = createItem(ctx.turn, { kind: "logins", title: "Saved logins", source: "Your saved logins", payload: { ...payload, practice: ctx.test } });
  publishItem(item, ctx.turn); return item;
}
