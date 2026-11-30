import { z } from "zod";
import { changePantry, lookPantry } from "./store.js";
import { words } from "./shape.js";
import { audit } from "../store/log.js";
import { proposeHomeSettings, reviewForScreen } from "./orders.js";
import { getSettings } from "../store/settings.js";
import { pendingApprovals } from "../broker/broker.js";

const edit = z.object({ name: words, amount: words.optional(), gone: z.literal(true).optional() }).strict().refine(a => !!a.amount !== !!a.gone);
export function editPantry(value: unknown) {
  const checked = edit.safeParse(value);
  if (!checked.success) throw new Error("Choose one food and either an amount or a gone tick.");
  const a = checked.data;
  changePantry([{ name: a.name, action: a.gone ? "gone" : "set", amount: a.amount, low: a.gone ? true : false, source: "said" }]);
  audit("user", "home.card_changed", a.name, a); return lookPantry();
}
export function homeScreen(route: string) {
  if (route === "settings") {
    const s = getSettings(); return { shop: s["home.shop"], limit: s["home.limit"], word: s["home.word"], approvals: pendingApprovals().filter(a => a.operation === "home.settings") };
  }
  return reviewForScreen(route);
}
export function changeHomeSettings(value: unknown) {
  try { return proposeHomeSettings(value); }
  catch (error) {
    if (error instanceof z.ZodError) throw new Error("Check the shop site, dollar limit and ordering switch. Use one secure site address without a path or sign-in details.");
    throw error;
  }
}
