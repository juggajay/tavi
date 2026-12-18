// What the page hold lets through, bot by bot (18 December 2026). The page hold (page-hold.ts) holds a press of a shop's
// own order button and typing into password and card boxes in a bot's browser; these are the only ways past it:
// - an order pass: his yes to a grocery order (home/orders.ts orderYes) or his tap on an Approve card for any other order
//   (toolbox/shopOrders.ts). One press, on that shop's pages only, for a few minutes, then closed;
// - he has taken control of the bot's screen: nothing is held until he hands it back;
// - Tavi itself is typing the code he entered on a code card (screens/code-asks.ts): typing only, for that moment.
// Kept in memory only: a restart closes every pass. Nothing here talks to a browser; the page hold listens for changes.

export const ORDER_PASS_MS = 3 * 60_000;
export type OrderPass = { host: string; until: number; why: "grocery" | "card"; ref?: string };
export type PassState = { order: OrderPass | null; owner: boolean; typing: boolean };
type Held = { order?: OrderPass; owner: boolean; typing: number };

const passes = new Map<string, Held>();
const listeners = new Set<(bot: string) => Promise<void> | void>();
const held = (bot: string) => { let h = passes.get(bot); if (!h) passes.set(bot, (h = { owner: false, typing: 0 })); return h; };
let now = () => Date.now();
/** Tests only: a clock of their own. */
export function setPassClock(clock: (() => number) | null) { now = clock ?? (() => Date.now()); }

/** The shop's own name for its site: the host, without a leading www. Null for anything that is not a web address. */
export function shopHost(site: string): string | null {
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(site) ? site : `https://${site}`);
    if (!["https:", "http:"].includes(url.protocol) || !url.hostname.includes(".")) return null;
    return url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  } catch { return null; }
}
/** A page on the shop's own site: the shop's host itself, or a part of it (checkout.shop.example for shop.example). */
export const onShop = (pageHost: string, host: string) => { const page = pageHost.toLowerCase().replace(/\.$/, ""); return page === host || page.endsWith(`.${host}`); };

async function changed(bot: string) { await Promise.allSettled([...listeners].map(async (f) => f(bot))); }
/** The page hold hears every change (it pushes the new state to the bot's pages). Returns the way to stop listening. */
export function onPassChange(f: (bot: string) => Promise<void> | void) { listeners.add(f); return () => { listeners.delete(f); }; }

/** What the bot's pages are told now. */
export function passState(bot: string): PassState {
  const h = passes.get(bot);
  const order = h?.order && h.order.until > now() ? h.order : null;
  return { order, owner: !!h?.owner, typing: !!h && h.typing > 0 };
}
/** One press of the order button on this shop's pages, for a few minutes. Replaces any earlier pass of this bot. */
export function openOrderPass(bot: string, site: string, why: OrderPass["why"], ref?: string, ms = ORDER_PASS_MS): OrderPass | null {
  const host = shopHost(site);
  if (!host) return null;
  const pass = { host, until: now() + ms, why, ...(ref ? { ref } : {}) };
  held(bot).order = pass;
  void changed(bot);
  return pass;
}
/** The press was used (or the pass is no longer wanted): closed on every page. */
export function closeOrderPass(bot: string) {
  const h = passes.get(bot);
  if (!h?.order) return;
  delete h.order;
  void changed(bot);
}
/** He took control of the bot's screen (true) or handed it back (false). */
export function ownerControl(bot: string, on: boolean) {
  const h = held(bot);
  if (h.owner === on) return;
  h.owner = on;
  void changed(bot);
}
/** Tavi is about to type the code he entered: typing is let through until the returned close is called. Waits until the
 *  bot's pages have been told (when the page hold is linked to them). */
export async function openTyping(bot: string): Promise<() => Promise<void>> {
  held(bot).typing++;
  await changed(bot);
  let open = true;
  return async () => {
    if (!open) return;
    open = false;
    const h = held(bot);
    h.typing = Math.max(0, h.typing - 1);
    await changed(bot);
  };
}
/** The bot left the team or its computer went: nothing is kept for it. */
export function forgetPasses(bot: string) { if (passes.delete(bot)) void changed(bot); }
