// The X part of File and travel settings. Only the PC itself may change it (src/hq/api.ts), the same as the routing key.
import { z } from "zod";
import { putSecret, deleteSecret } from "../store/secrets.js";
import { updateSettings } from "../store/settings.js";
import { X_PRICE, X_SECRET, forgetOlderRefusal, hasXKey, xAllowance } from "./service.js";

export { checkXKey } from "./service.js";
/** What the card, and a bot, may see. Never the key itself: only whether one is kept. */
export const xSetupState = (now = new Date()) => ({ has_key: hasXKey(), ...xAllowance(now), price_each: X_PRICE });

const change = z.object({ key: z.string().max(700).optional(), remove_key: z.boolean().optional(), allowance: z.number().int().min(50).max(2000).optional() }).strict();
export function saveXSetup(raw: unknown) {
  const parsed = change.safeParse(raw);
  if (!parsed.success) throw new Error("Choose an allowance from 50 to 2,000 posts a day, and type the key with no spaces.");
  const a = parsed.data;
  // A key copied with its "Bearer " label is still the key.
  const key = (a.key ?? "").trim().replace(/^Bearer\s+/i, "");
  if (key && !a.remove_key && !/^[\x21-\x7e]{20,600}$/.test(key)) throw new Error("That does not look like an X key. Copy the app's bearer key from X's developer console and type it again.");
  if (a.allowance !== undefined) updateSettings({ "x.daily_posts": a.allowance }, "local");
  if (a.remove_key) deleteSecret(X_SECRET);
  else if (key) { try { putSecret(X_SECRET, key); } catch { throw new Error("The key could not be kept in the protected secrets store. Check Windows access and try again."); } }
  // A new key may belong to an X account that can search further back, so today's refusal of that is forgotten.
  if (a.remove_key || key) forgetOlderRefusal();
  return xSetupState();
}
