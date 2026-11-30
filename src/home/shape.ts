import { z } from "zod";

export const words = z.string().trim().min(1).max(300);
export const place = z.enum(["fridge", "freezer", "cupboard", "other"]);
export const change = z.object({
  name: words, action: z.enum(["add", "use", "set", "low", "gone", "staple"]),
  place: place.optional(), amount: words.optional(), low: z.boolean().optional(),
  clearComing: z.boolean().optional().describe("True only when the owner says an expected delivery is not coming. Set the actual amount left as well if it was already counted."),
  keep: z.string().trim().max(300).optional(), source: z.enum(["said", "photo", "order"]).default("said"),
}).strict();
export type PantryChange = z.infer<typeof change>;
export type Food = { name: string; place: z.infer<typeof place>; amount: string; low: boolean; keep: string; source: string; changed: string; coming: { amount: string; day: string; order: string }[] };
const money = z.number().finite().min(0).max(1000000).refine(n => Math.abs(n * 100 - Math.round(n * 100)) < 0.00001, "Use dollars and cents.");
const cartLine = z.object({ name: words, amount: words, price: money, place: place.optional(),
    picture: z.string().max(1000).refine(s => { try { return new URL(s).protocol === "https:"; } catch { return false; } }, "Use the picture's secure web address.").optional()
      .describe("The product photo's own web address, read from the shop's page for this thing. It is shown beside the line in the review. Leave out when the page has none."),
}).strict();
const addsUp = (c: { lines: { price: number }[]; fees: number; savings: number; total: number }) => Math.round((c.lines.reduce((n, l) => n + l.price, 0) + c.fees - c.savings) * 100) === Math.round(c.total * 100);
export const cartShape = z.object({
  shop: z.string().url().max(300),
  lines: z.array(cartLine).min(1).max(200),
  changes: z.array(words).max(100), time: words,
  expected: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s, "Use a real day."),
  fees: money, savings: money.default(0).describe("Discounts, vouchers and credits the shop takes off the whole order. Leave out when there are none."), total: money,
}).strict().refine(c => Math.round((c.lines.reduce((n, l) => n + l.price, 0) + c.fees - c.savings) * 100) === Math.round(c.total * 100), "The lines and fees, less any savings, must add up to the total.");
export type Cart = z.infer<typeof cartShape>;
/** A cart as a bot reports it: savings may be left out. */
export type CartIn = z.input<typeof cartShape>;
/** What is in the shop's trolley now, to look at. It is not an order review: no time is needed and nothing is asked. */
export const trolleyShape = z.object({
  shop: z.string().url().max(300),
  lines: z.array(cartLine).min(1).max(200),
  notes: z.array(words).max(20).default([]).describe("Short things the owner should know: a swap, something the shop did not have, no delivery time chosen yet."),
  fees: money.default(0), savings: money.default(0), total: money,
}).strict().refine(addsUp, "The lines and fees, less any savings, must add up to the total.");
export type Trolley = z.infer<typeof trolleyShape>;
export const HOME_PAYLOAD = z.object({ view: z.enum(["pantry", "review", "settings", "trolley"]), review: z.string().optional(), trolley: trolleyShape.optional(), checked: z.number().optional(), practice: z.boolean().optional() }).strict();
export type HomePayload = z.infer<typeof HOME_PAYLOAD>;
