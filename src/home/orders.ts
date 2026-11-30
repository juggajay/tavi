import { createHash } from "node:crypto";
import { z } from "zod";
import { db, newId, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { getSettings, updateSettings } from "../store/settings.js";
import { registerOperation, requestOperationApproval, pendingApprovals } from "../broker/broker.js";
import { getBot } from "../hq/bots.js";
import { rowsOf } from "../hq/rows.js";
import { ownerRequested } from "../hq/turns/requester.js";
import type { TurnCtx } from "../brain/turn.js";
import { cartShape, type Cart, type CartIn } from "./shape.js";
import { comingOrder, homeTransaction } from "./store.js";
import type { Origin } from "../shared/protocol.js";
import { getItem } from "../store/items.js";
import { webPicture } from "../pages/pictures.js";

let resume: ((bot: string, origin: Origin | null) => boolean) | undefined;
export function installHomeOrders(next: NonNullable<typeof resume>) {
  resume = next;
  return () => { if (resume === next) resume = undefined; };
}

export const shopSite = z.string().max(300).refine(s => {
  if (s === "") return true;
  try { const u = new URL(s); return u.protocol === "https:" && !u.username && !u.password && u.origin === s && !u.port; } catch { return false; }
}, "Use one secure shop address, with no path or sign-in details.");
export const homeSettingsShape = z.object({ "home.shop": shopSite.optional(), "home.limit": z.number().finite().min(0).max(1000000).optional(), "home.word": z.boolean().optional() }).strict();
// A product photo is for the owner's eyes. It is no part of what he agrees to buy, so a missing or different
// photo address never makes a cart "changed".
const hash = (cart: Cart) => createHash("sha256").update(JSON.stringify({ ...cart, lines: cart.lines.map(({ picture: _picture, ...line }) => line) })).digest("hex");
const shown = new Map<string, Promise<{ type: string; bytes: Buffer } | null>>();
/** Some shops' pages give a photo's address wrapped in their own resizer, which answers only a browser. Use the photo itself. */
export function photoAddress(address: string) {
  try {
    const url = new URL(address), inner = url.pathname.endsWith("/_next/image") ? url.searchParams.get("url") : null;
    return inner && new URL(inner).protocol === "https:" ? inner : address;
  } catch { return address; }
}
/** One line's product photo, fetched by the app (public addresses only, picture bytes only, 2 MB at most) and kept a while. */
export function reviewPicture(id: string, n: number, fetchPicture: typeof webPicture = webPicture) {
  return keptPicture(`${id}:${n}`, () => load(id) && (JSON.parse(load(id)!.cart) as Cart).lines[n]?.picture, fetchPicture);
}
/** The same for a line of a trolley card, which keeps its lines in the card itself. */
export function trolleyPicture(item: string, n: number, fetchPicture: typeof webPicture = webPicture) {
  return keptPicture(`${item}:${n}`, () => { const it = getItem(item); return it?.kind === "home" && it.payload.view === "trolley" ? it.payload.trolley?.lines[n]?.picture : undefined; }, fetchPicture);
}
function keptPicture(key: string, find: () => string | undefined, fetchPicture: typeof webPicture) {
  let kept = shown.get(key);
  if (!kept) {
    const address = find();
    kept = !address ? Promise.resolve(null) : fetchPicture(photoAddress(address), "").then(p => {
      const found = /^data:(image\/(?:png|jpeg|webp|gif));base64,(.+)$/.exec(p.data ?? "");
      return found ? { type: found[1], bytes: Buffer.from(found[2], "base64") } : null;
    }).catch(() => null);
    shown.set(key, kept);
    // A photo that could not be fetched may be tried again; the list of kept photos stays small.
    void kept.then(value => { if (!value) shown.delete(key); });
    while (shown.size > 400) shown.delete(shown.keys().next().value!);
  }
  return kept;
}
type Review = { id: string; bot: string; generation: number; boundary: number; revision: number; created: number; cart: string; origin: string | null; say: string; approval: string | null; tapped: number; used: number; placed: number };
function load(id: string) { return db.prepare("SELECT * FROM home_reviews WHERE id = ?").get(id) as Review | undefined; }
function newest(r: Review) {
  const shop = (JSON.parse(r.cart) as Cart).shop;
  const latest = (db.prepare("SELECT id,cart FROM home_reviews ORDER BY rowid DESC").all() as { id: string; cart: string }[]).find(row => (JSON.parse(row.cart) as Cart).shop === shop);
  return latest?.id === r.id;
}
function valid(r: Review) { return newest(r) && Date.now() - r.created <= 15 * 60000 && r.created <= Date.now() && !r.used && !r.placed; }
function caller(ctx: TurnCtx) {
  if (ctx.test || ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) throw new Error("Only a live request from the owner can place groceries. Scheduled or unasked work cannot order.");
  const bot = getBot(ctx.turn.bot ?? ctx.bot ?? "");
  if (!bot) throw new Error("Choose a bot on the team first.");
  return bot;
}
const money = (n: number) => `$${n.toFixed(2)}`;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
/**
 * The owner's words that clearly say "place it", and nothing else: "yes order", "yes, go ahead", "order it",
 * "place the order", "yep, order it please". A bare "yes", a question, a condition ("yes but…", "order it
 * tomorrow") or anything added ("…and add rice") is not one. Speech arrives with its own punctuation and
 * capitals, so those are ignored; an apostrophe is kept, so "don't order it" can never match.
 */
const YES = /^(?:(?:yes|yep|yeah|yup|ok|okay|sure|alright) )*(?:please )?(?:order(?: (?:it|that|them|now))?|go ahead(?: and (?:order(?: it)?|place (?:it|the order)))?|place (?:it|the order|that order|my order)|do it)(?: (?:now|please|thanks|thank you))*$/;
export const clearYes = (text: string) => YES.test(squash(text.toLowerCase().replace(/[,.!?;:]+/g, " ")));
/** Which part of the cart differs from the review, so a bot can tell a real change from its own slip in copying. */
function cartDifference(reviewed: Cart, now: Cart) {
  const line = (l: Cart["lines"][number]) => `${l.name} · ${l.amount} · ${money(l.price)}`;
  if (reviewed.lines.length !== now.lines.length) return `The review had ${reviewed.lines.length} lines; the cart now has ${now.lines.length}.`;
  const i = reviewed.lines.findIndex((l, n) => line(l) !== line(now.lines[n]));
  if (i >= 0) return `Line ${i + 1} was "${line(reviewed.lines[i])}" in the review and is "${line(now.lines[i])}" now.`;
  for (const key of ["shop", "time", "expected", "fees", "savings", "total"] as const) if (reviewed[key] !== now[key]) return `The ${key === "expected" ? "delivery day" : key} was ${reviewed[key]} in the review and is ${now[key]} now.`;
  return "The swaps or missing things differ from the review.";
}
export function reviewOrder(ctx: TurnCtx, input: CartIn) {
  const bot = caller(ctx), cart = cartShape.parse(input);
  if (!shopSite.safeParse(cart.shop).success) throw new Error("Use the shop's secure site address without a path.");
  const id = newId("groceries");
  const say = `${cart.lines.length} things from ${new URL(cart.shop).hostname}. ${cart.changes.length ? `Changes: ${cart.changes.join("; ")}.` : "No swaps or missing things."} ${cart.time}. Fees ${money(cart.fees)}${cart.savings ? `, savings ${money(cart.savings)}` : ""}; total ${money(cart.total)}. Shall I place this grocery order?`;
  const rows = rowsOf(bot.id, bot.generation), boundary = rows.at(-1)?.seq ?? 0, revision = Math.max(0, ...rows.map(row => row.rev));
  db.prepare("INSERT INTO home_reviews(id,bot,generation,boundary,revision,created,cart,say,origin) VALUES (?,?,?,?,?,?,?,?,?)").run(id, bot.id, bot.generation, boundary, revision, Date.now(), JSON.stringify(cart), say, ctx.turn.origin ? JSON.stringify(ctx.turn.origin) : null);
  audit("brain", "home.review", id, { cart });
  // Start fetching the photos now, so the review opens with them in place.
  cart.lines.slice(0, 60).forEach((line, n) => { if (line.picture) void reviewPicture(id, n); });
  return { id, say };
}
export function requestOrderTap(id: string) {
  const r = load(id);
  if (!r || !valid(r) || r.tapped || (JSON.parse(r.cart) as Cart).shop !== getSettings()["home.shop"]) throw new Error("This review is closed or for another shop. Ask for a new review.");
  const pending = pendingApprovals().find(a => a.id === r.approval);
  if (pending) return pending;
  const approval = requestOperationApproval("home.order", { review: r.id, cartHash: hash(JSON.parse(r.cart)) });
  db.prepare("UPDATE home_reviews SET approval=? WHERE id=?").run(approval.id, r.id);
  return approval;
}
registerOperation("home.order", {
  account: "Home", declined: "The grocery order was not approved.",
  view: g => {
    const r = load(String(g.review)), c = r && JSON.parse(r.cart) as Cart;
    return { subject: "Approve this grocery order", rows: c ? [{ label: "Shop", value: c.shop }, ...c.lines.map(l => ({ label: `${l.name} · ${l.amount}`, value: money(l.price) })), ...c.changes.map(value => ({ label: "Swap or missing", value })), { label: "When", value: c.time }, { label: "Fees", value: money(c.fees) }, ...(c.savings ? [{ label: "Savings", value: money(c.savings) }] : []), { label: "Total", value: money(c.total) }] : [] };
  },
  run: async g => {
    const r = load(String(g.review));
    if (!r || !valid(r) || hash(JSON.parse(r.cart)) !== g.cartHash || (JSON.parse(r.cart) as Cart).shop !== getSettings()["home.shop"]) return { status: "refused", message: "This review changed, expired or is for another shop. Review again." };
    db.prepare("UPDATE home_reviews SET tapped=1 WHERE id=?").run(r.id);
    const started = resume?.(r.bot, r.origin ? JSON.parse(r.origin) as Origin : null);
    return { status: "verified", message: started ? "Approved. The bot is checking this cart before ordering." : "Approved. Ask the bot to carry on when it is ready." };
  },
});
export function orderYes(ctx: TurnCtx, input: { review: string; cart: CartIn }) {
  let reason = "", method = "";
  try {
    const r = load(input.review), bot = caller(ctx), settings = getSettings();
    if (!r || r.bot !== bot.id || r.generation !== bot.generation) throw new Error("This review belongs to another conversation.");
    if (!newest(r)) throw new Error("A newer review exists for this shop.");
    if (Date.now() - r.created > 15 * 60000 || r.created > Date.now()) throw new Error("The review is older than 15 minutes. Review again.");
    if (r.used || r.placed) throw new Error("This permission was already used. Do not press the button again.");
    const checked = cartShape.safeParse(input.cart);
    if (!checked.success) throw new Error("Check the complete cart: each line, its amount and price, delivery day, fees, savings and total. The prices and fees, less any savings, must add up to the total.");
    const cart = checked.data;
    const approval = db.prepare("SELECT status FROM approvals WHERE id=?").get(r.approval) as { status: string } | undefined;
    if (approval?.status === "rejected") throw new Error("The review was declined or stopped. Review again.");
    if (hash(cart) !== hash(JSON.parse(r.cart))) throw new Error(`The cart does not match the review. ${cartDifference(JSON.parse(r.cart) as Cart, cart)} If the shop's cart really changed, review the whole cart again. If you copied it wrongly, call this again with the cart exactly as it stands.`);
    if (!settings["home.shop"] || cart.shop !== settings["home.shop"]) throw new Error("This is not your chosen shop.");
    if (r.tapped) method = "tap";
    else {
      if (!settings["home.word"]) throw new Error("Ordering on your word is switched off. Use Approve.");
      if (cart.total > settings["home.limit"]) throw new Error("This order is over your word limit. Use Approve.");
      const rows = rowsOf(bot.id, bot.generation), after = rows.filter(row => row.seq > r.boundary);
      const first = after.find(row => row.body.kind === "message" && row.body.from === "owner");
      const latestOwner = rows.filter(row => row.body.kind === "message" && row.body.from === "owner").at(-1);
      const current = db.prepare("SELECT text FROM conversation_log WHERE job_id=? AND role='user' AND channel IN ('typed','voice','siri') ORDER BY id DESC LIMIT 1").get(ctx.turn.job_id) as { text: string } | undefined;
      if (!first || first.seq !== latestOwner?.seq || first.body.kind !== "message" || !["typed", "voice", "siri"].includes(first.body.via ?? "") || !current || current.text !== first.body.text) throw new Error("The owner's own next words in this conversation must approve this order.");
      const before = rows.filter(row => row.seq < first.seq && row.body.kind === "message" && row.body.from === "bot").at(-1);
      const interrupted = after.filter(row => row.seq < first.seq).some(row => {
        // The bot's own working steps ask him nothing, so they never come between the review and his answer.
        if (row.body.kind === "step") return false;
        if (row.body.kind === "message") return row.body.from !== "bot" || row.body.streaming || !squash(row.body.text).includes(squash(r.say));
        if (row.body.kind === "card" && row.body.card === "item") {
          const item = getItem(row.body.ref);
          return item?.kind !== "home" || item.payload.view !== "review" || item.payload.review !== r.id;
        }
        return true;
      });
      if (before?.body.kind !== "message" || before.rev <= r.revision || before.body.streaming || !squash(before.body.text).includes(squash(r.say)) || interrupted) throw new Error("The last question was not this order review. Give the review again.");
      if (!clearYes(first.body.text)) throw new Error("Those words do not clearly approve ordering. Review again or use Approve.");
      method = "word";
    }
    const changed = db.prepare("UPDATE home_reviews SET used=? WHERE id=? AND used=0 AND placed=0").run(Date.now(), r.id);
    if (Number(changed.changes) !== 1) throw new Error("This permission was already used.");
    audit("brain", "home.yes", input.review, { yes: true, method, job: ctx.turn.job_id, cartHash: hash(cart) });
    return { yes: true, message: "Place this exact order now, once. Any cart change needs another review.", method };
  } catch (error) { reason = (error as Error).message; }
  audit("brain", "home.yes", input.review, { yes: false, reason, job: ctx.turn.job_id });
  return { yes: false, message: reason };
}
export function recordOrder(ctx: TurnCtx, input: { review: string; number: string; total: number; expected: string }) {
  const r = load(input.review), bot = caller(ctx);
  if (!r || r.bot !== bot.id || r.generation !== bot.generation || !r.used || r.placed) throw new Error("There is no unused order permission to record. Check the shop before doing anything else.");
  const grant = db.prepare("SELECT detail FROM audit_log WHERE event='home.yes' AND ref=? AND json_extract(detail,'$.yes')=1 ORDER BY id DESC LIMIT 1").get(r.id) as { detail: string } | undefined;
  const detail = grant && JSON.parse(grant.detail);
  if (!detail?.yes || detail.job !== ctx.turn.job_id) throw new Error("Record the order in the same turn that received permission.");
  const cart = JSON.parse(r.cart) as Cart;
  if (input.total !== cart.total || !input.number.trim() || input.number.length > 300) throw new Error("The confirmed total must match the review, with an order number.");
  if (!cartShape.safeParse({ ...cart, expected: input.expected }).success) throw new Error("Give a real expected delivery day in year-month-day form.");
  return homeTransaction(() => {
    db.prepare("UPDATE home_reviews SET placed=1 WHERE id=?").run(r.id);
    db.prepare("INSERT INTO home_orders(review,number,total,expected,recorded) VALUES (?,?,?,?,?)").run(r.id, input.number, input.total, input.expected, nowIso());
    comingOrder(input.number, cart.lines, input.expected);
    audit("brain", "home.placed", r.id, input);
    return { message: `Order ${input.number} recorded. Expected ${input.expected}.`, number: input.number, expected: input.expected };
  });
}
/**
 * Asked to "review the order and show it to me again", a bot twice brought back a review made half an hour earlier,
 * with no photos, instead of reading the cart again. An old review is a picture of a cart that may have changed, so a
 * bot may bring one back only while it is still the open review and has its photos, or as the record of a placed order.
 */
export function staleReview(id?: string): string | null {
  const r = id ? load(id) : undefined;
  if (r?.placed || (r && valid(r) && (JSON.parse(r.cart) as Cart).lines.some(line => line.picture))) return null;
  return "That grocery review is closed or has no product photos, so it is not shown again. Read the cart on the shop's site as it stands now, then call show_trolley to show it, or review_groceries when he wants to order.";
}
export function reviewForScreen(id: string) {
  const r = load(id); if (!r) throw new Error("That review is no longer here.");
  return { id: r.id, bot: r.bot, cart: JSON.parse(r.cart) as Cart, say: r.say, created: r.created, used: !!r.used, placed: !!r.placed, tapped: !!r.tapped, current: valid(r), order: db.prepare("SELECT number,total,expected,recorded FROM home_orders WHERE review=?").get(r.id), approval: pendingApprovals().find(a => a.id === r.approval) };
}
export function proposeHomeSettings(value: unknown) {
  const patch = homeSettingsShape.parse(value), before = getSettings();
  const loosens = (patch["home.word"] === true && !before["home.word"]) || (patch["home.shop"] !== undefined && patch["home.shop"] !== before["home.shop"] && patch["home.shop"] !== "") || (patch["home.limit"] !== undefined && patch["home.limit"] > before["home.limit"]);
  if (loosens) return { approval: requestOperationApproval("home.settings", { patch }), message: "These grocery settings need your tap." };
  updateSettings(patch, "brain"); return { message: "Grocery settings saved." };
}
registerOperation("home.settings", {
  account: "Home", declined: "Grocery settings kept as they were.",
  view: g => ({ subject: "Change grocery settings", rows: Object.entries(homeSettingsShape.parse(g.patch)).map(([key, value]) => ({ label: key === "home.shop" ? "Shop site" : key === "home.limit" ? "Limit on your word" : "Order on your word", value: String(value) })) }),
  run: async g => { updateSettings(homeSettingsShape.parse(g.patch), "local", true); return { status: "verified", message: "Grocery settings saved." }; },
});
