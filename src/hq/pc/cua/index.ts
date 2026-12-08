// The hands a bot is given while access to his PC is open: Tavi's own screen tools (pc_), and Cua Driver's (pcx_) as well
// once the driver is set up (pc.cua.path). He opens all of it, so both are on (pc.hands "both", which nothing on screen
// changes). The setting stays, read at each call so a change needs no restart: what is listed depends only on the
// driver's place, and a set switched off in settings refuses at the moment of the call, in plain words.
import type { PcTools } from "../contract.js";
import { pcAccess } from "../contract.js";
import { pcHandsTools } from "../hands/index.js";
import { handsChoice } from "./choice.js";
import { pcCuaTools } from "./tools.js";
import { TAVI_OFF } from "./words.js";

export { handsChoice } from "./choice.js";
export { stopAllCua } from "./session.js";

const refuse = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

export const pcHands: PcTools = (ctx) => {
  // Tavi's own: always listed; the switch first, as each of them asks, then whether they are the chosen hands now.
  const tavi = [...pcHandsTools(ctx)].map((t) => ({ ...t, handler: (async (args, extra) => {
    if (handsChoice().tavi) return t.handler(args, extra);
    const gate = pcAccess().gate(ctx, 3);
    return refuse(gate.ok ? TAVI_OFF : gate.why);
  }) as typeof t.handler }));
  // Not spread in, on purpose: the public tool list (scripts/public/tools.mjs) shows what a bot is given as Tavi comes,
  // and these are off until the driver's place is set.
  const cua = handsChoice().path ? pcCuaTools(ctx) : [];
  return [...tavi, ...cua];
};
