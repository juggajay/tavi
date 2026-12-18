import { createHash } from "node:crypto";
import { z } from "zod";
import { db, newId, nowIso } from "../store/db.js";
import { audit } from "../store/log.js";
import { getSettings, updateSettings } from "../store/settings.js";
import { registerOperation, requestOperationApproval, pendingApprovals } from "../broker/broker.js";
import { getBot } from "../hq/bots.js";
import { rowsOf } from "../hq/rows.js";
import type { Row } from "../hq/contract.js";
import { ownerRequested } from "../hq/turns/requester.js";
import type { TurnCtx } from "../brain/turn.js";
import { cartShape, type Cart, type CartIn } from "./shape.js";
import { comingOrder, homeTransaction } from "./store.js";
import type { Origin } from "../shared/protocol.js";
import { getItem } from "../store/items.js";
import { webPicture } from "../pages/pictures.js";
import { openOrderPass } from "../hq/holds/passes.js";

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
/** The newest review for a shop. */
function latest(shop: string) {
  const row = (db.prepare("SELECT id,cart FROM home_reviews ORDER BY rowid DESC").all() as { id: string; cart: string }[]).find(row => (JSON.parse(row.cart) as Cart).shop === shop);
  return row && load(row.id);
}
function newest(r: Review) { return latest((JSON.parse(r.cart) as Cart).shop)?.id === r.id; }
const expired = (r: Review) => Date.now() - r.created > 15 * 60000 || r.created > Date.now();
function valid(r: Review) { return newest(r) && !expired(r) && !r.used && !r.placed; }
const declined = (r: Review) => (db.prepare("SELECT status FROM approvals WHERE id=?").get(r.approval) as { status: string } | undefined)?.status === "rejected";
function caller(ctx: TurnCtx) {
  if (ctx.test || ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) throw new No("not-asked", "Only a live request from the owner can place groceries. Scheduled or unasked work cannot order.");
  const bot = getBot(ctx.turn.bot ?? ctx.bot ?? "");
  if (!bot) throw new No("no-bot", "Choose a bot on the team first.");
  return bot;
}
/** A point in the conversation from which the review's question may be put to him again: where it was made, and each later point. */
type Ask = { boundary: number; revision: number };
function asks(r: Review): Ask[] {
  const later = (db.prepare("SELECT detail FROM audit_log WHERE event='home.ask' AND ref=? ORDER BY id").all(r.id) as { detail: string }[]).map(row => JSON.parse(row.detail) as Ask);
  return [{ boundary: r.boundary, revision: r.revision }, ...later];
}
/**
 * The app has the bot put the same review's question to him again (after a refusal while the review is still good, or
 * when the bot reviews an unchanged cart): his answer to that question counts from here, as it did from the review.
 */
function askAgain(r: Review, why: string, job: string | null) {
  const rows = rowsOf(r.bot, r.generation);
  audit("brain", "home.ask", r.id, { boundary: rows.at(-1)?.seq ?? 0, revision: rows.reduce((n, row) => Math.max(n, row.rev), 0), why, job });
}
const money = (n: number) => `$${n.toFixed(2)}`;
const squash = (text: string) => text.replace(/\s+/g, " ").trim();
/** Words as speech or typing gives them, made plain: small letters, no punctuation or double quotes. An apostrophe inside a word is kept. */
const plain = (text: string) => squash(text.toLowerCase().replace(/[’‘]/g, "'").replace(/["“”]/g, " ").replace(/[,.!?;:…—–-]+/g, " ")).replace(/^'+|'+$/g, "");
const PLAIN_YES = "(?:yes|yeah|yep|yup)";
const YES_WORD = "(?:yes|yeah|yep|yup|ok|okay|sure|alright|right|righto|great|perfect|lovely|cool|sweet|sweet as|nice|good|fine|awesome|excellent|brilliant|sounds good|looks good|all good|(?:that's|thats|that is) (?:fine|good|great|perfect|right))";
const POLITE = "(?:please|thanks|thank you|thankyou|cheers|ta|mate)";
const THING = "(?:it|that|this|them|the groceries|(?:the|that|this|my) (?:grocery )?order)";
const PLACE = `(?:order(?: (?:it|that|this|them|the groceries))?|place ${THING}|go ahead(?: and (?:order(?: ${THING})?|place ${THING}))?|go for it|go on(?: then)?|do it|put ${THING} (?:through|in)|send ${THING}(?: (?:through|off|in))?)`;
const ASKING = "(?:(?:can|could|would) you (?:please )?|you (?:can|could|may) )";
/** Yes-words (and "mate") before the ordering words: "yeah mate, go for it", "sweet, place it", "that's fine, order it". */
const LEAD = `(?:(?:${YES_WORD}|mate) )*`;
/**
 * The owner's words that clearly say "place it", and nothing else. Two kinds, each the whole of what he said:
 * - a plain yes to the order question: "yes", "yeah", "yep", "yup", with polite words after ("yes please", "yeah
 *   mate") or acknowledging words before ("okay, yes"). A bare "ok", "okay", "sure" or "alright" is not one: that is
 *   how people acknowledge, not approve;
 * - an ordering phrase, with optional yes-words before and polite words after: "order it", "place the order", "go
 *   ahead", "go for it", "do it", "put the order through", "send it", "can you place the order", "could you place it
 *   now", "you can place the order", "yes you can order it", "yep, do it".
 * A question, a condition ("yes but…", "order it tomorrow") or anything added ("…and add rice") is not one. Speech
 * arrives with its own punctuation and capitals, so those are ignored; an apostrophe is kept, so "don't order it" can
 * never match. Words said as a question ("Yes?", "Order it?", "Go ahead?") are asking, not approving: with a "?" only the
 * asking-to-order kind counts ("can you place the order?", "could you place it now?").
 */
const YES = new RegExp(`^(?:(?:um|uh|erm) )?(?:${LEAD}(?:please )?${ASKING}?(?:${PLACE} )?${PLACE}(?: (?:now|for me|${POLITE}))*|${LEAD}${PLAIN_YES}(?: ${POLITE})*)$`);
const ASKED_YES = new RegExp(`^(?:(?:um|uh|erm) )?${LEAD}(?:please )?${ASKING}(?:${PLACE} )?${PLACE}(?: (?:now|for me|${POLITE}))*$`);
export const clearYes = (text: string) => (/[?？]/.test(text) ? ASKED_YES : YES).test(plain(text));
/** The words that may come in an earlier piece of his answer, besides a clear yes: yes-words, fillers and "I know". */
const FILLER_WORDS = new Set(["yes", "yeah", "yep", "yup", "ok", "okay", "sure", "alright", "right", "righto", "great", "perfect", "lovely", "cool", "sweet", "nice", "good", "fine",
  "um", "uh", "erm", "so", "look", "well", "mate", "thanks", "please", "cheers", "ta"]);
const FILLER_PHRASES = /(?<= )(?:thank you|sounds good|looks good|all good|i know|you (?:just )?told me(?: that)?)(?= )/g;
/**
 * Whether an earlier piece of his answer holds nothing but yes: itself a clear yes, or only yes-words, fillers (um, okay,
 * so, right, look, well, mate, thanks, please), the bot's name and "I know" / "you told me (that)". Anything else ("Ditch
 * the coffee", "Light milk please", "And a dozen eggs") may be a change he asked for, and holds the order back.
 */
export function onlyYes(text: string, name = "") {
  if (clearYes(text)) return true;
  if (/[?？]/.test(text)) return false;
  const named = new Set(plain(name).split(" ").filter(Boolean));
  return ` ${plain(text)} `.replace(FILLER_PHRASES, " ").split(" ").filter(Boolean).every(word => FILLER_WORDS.has(word) || named.has(word));
}
// A yes-word may come first ("yeah okay", "yep sweet"), and "sweet as" is "sweet".
const AGREE = /^(?:(?:yes|yeah|yep|yup) )*(?:sure|ok|okay|sweet as|sweet|righto|alright|all right|sounds good)(?: (.+))?$/;
/**
 * Plain agreement as his whole answer (every piece together): sure, ok, okay, sweet, righto, alright, all right or
 * sounds good, alone or followed by a clear yes ("ok yep", "sure, go for it"), with nothing else besides um, uh, erm,
 * thanks, cheers, ta, mate, please and the bot's name. Counted only in answer to a question that asked only whether to
 * place the order (`heard` checks that first). Not with a "?", and not with anything after it ("ok but", "okay so", "ok
 * and the milk"). "All good", "no worries", "fine" and "whatever" are not agreement here: they can mean "leave it".
 */
export function agrees(pieces: string[], name = "") {
  if (pieces.some(piece => /[?？]/.test(piece))) return false;
  const dropped = new Set(["um", "uh", "erm", "thanks", "cheers", "ta", "mate", "please", ...plain(name).split(" ").filter(Boolean)]);
  const words = ` ${plain(pieces.join(" "))} `.replace(/(?<= )thank you(?= )/g, " ").split(" ").filter(word => word && !dropped.has(word)).join(" ");
  const found = AGREE.exec(words);
  return !!found && (!found[1] || clearYes(found[1]));
}
/** A word that can mean no, stop, wait, a condition, a change, a time other than now or a doubt. When in doubt, it holds the order back. */
const HOLDS = /\b(?:no|nah|nope|not|don't|dont|didn't|doesn't|isn't|can't|cant|cannot|won't|wont|wouldn't|shouldn't|never|stop|wait|hold|hang|pause|cancel|but|except|unless|if|instead|rather|change|changed|add|remove|take|swap|replace|without|only|more|less|extra|another|other|different|too|also|plus|tomorrow|tonight|later|next|after|afterwards|before|first|then|until|till|soon|yesterday|maybe|perhaps|probably|might|think|guess|suppose|actually|hm+|check|forgot|forget|missing|wrong|want|need|get|make|minute|moment|sec|second)\b/;
const ASKS = /^(?:what|what's|whats|how|how's|hows|why|when|where|which|who|whose|is|isn't|are|aren't|was|were|do|does|did|can|could|would|will|should|shall|have|has|may|am)\b/;
/**
 * What in one piece of his speech holds the order back, or null: a word from HOLDS, a number, or a question that is
 * not the ordering request itself ("can you place the order?" is the request; "how much is delivery?" is a question).
 * Each part of the piece between punctuation is looked at; a part that is itself a clear yes holds nothing back, and so
 * does a piece that is a clear yes as a whole ("Go on, then.").
 */
export function heldBack(text: string): string | null {
  if (clearYes(text)) return null;
  for (const part of text.toLowerCase().replace(/[’‘]/g, "'").split(/(?<=[.!?;,:\n…—–])/)) {
    const words = plain(part);
    if (!words || clearYes(part)) continue;
    if (part.includes("?") || ASKS.test(words)) return "a question";
    const held = HOLDS.exec(words)?.[0] ?? /\d+/.exec(words)?.[0];
    if (held) return held;
  }
  return null;
}
/** Every amount written in a text, in cents: "$129.66", "129.66", "$129.66.", "$1,234.50", "$7". Digits inside a longer number are not an amount. */
export function amountsIn(text: string) {
  const found: number[] = [];
  for (const m of text.matchAll(/(?<![\d.,])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?!\d|[.,]\d)/g)) {
    const cents = m[2] ?? "";
    if (/[^0]/.test(cents.slice(2))) continue; // a fraction of a cent is no amount of money
    found.push(Number(m[1].replace(/,/g, "")) * 100 + Number(cents.slice(0, 2).padEnd(2, "0")));
  }
  return found;
}
// An amount named as a part of the total, not a figure to pay: "fees $7", "less your $20 voucher", "$7 delivery", "$3 off".
const PART_BEFORE = /\b(?:fees?|delivery|service|bags?|savings?|saved|discount|voucher|credit|coupon|less|minus)(?:\s+(?:fee|fees|charge|of|is|are|was|your|a|the))*\s*:?\s*$/i;
const PART_AFTER = /^\s*(?:(?:in|of|for|as)\s+)?(?:(?:a|the|your)\s+)?(?:fees?|delivery|service|bags?|savings?|discount|voucher|credit|coupon|off)\b/i;
/**
 * The amounts of money a text names, in cents and in order: after "$" or "A$", or right after the word "total" ("total
 * 129.66"). A count ("14 things") is not money. `part` marks an amount named as fees, delivery, savings, a voucher or
 * the like, which is a part of the total rather than what he will pay.
 */
export function moneyIn(text: string) {
  const found: { cents: number; part: boolean }[] = [];
  for (const m of text.matchAll(/(?:(?<total>\btotal(?:\s+is)?[\s:]*)(?:A?\$)?\s?|(?<![\p{L}\p{N}])A?\$\s?)(?<whole>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<cents>\d+))?(?!\d|[.,]\d)/giu)) {
    const cents = m.groups!.cents ?? "";
    if (/[^0]/.test(cents.slice(2))) continue; // a fraction of a cent is no amount of money
    const part = !m.groups!.total && (PART_BEFORE.test(text.slice(0, m.index)) || PART_AFTER.test(text.slice(m.index! + m[0].length)));
    found.push({ cents: Number(m.groups!.whole.replace(/,/g, "")) * 100 + Number(cents.slice(0, 2).padEnd(2, "0")), part });
  }
  return found;
}
/**
 * Whether the text states this total exactly, to the cent, as the figure he will pay: the last amount of money in it
 * (leaving out fees, savings and the like) is the total. "Groceries $142.16, less your $20 voucher, so $122.16" does not
 * state $142.16, and "14 things" does not state $14.00.
 */
export const statesTotal = (text: string, total: number) => moneyIn(text).filter(amount => !amount.part).at(-1)?.cents === Math.round(total * 100);
/** The question the review ends with, in the app's own words. */
const ORDER_QUESTION = "Shall I place this grocery order?";
/** A sentence as it is compared: plain words, with each amount of money as "amount" and markdown left out. */
const askForm = (sentence: string) => plain(sentence.replace(/(?:A?\$\s?)\d[\d,]*(?:\.\d+)?/gi, " amount ").replace(/[*_`#>]+/g, " "));
/** A question that asks only whether to place the order: "Shall I place the order?", "Want me to put the order through?", "Order it now?" */
const PLEASE_ORDER = /^(?:(?:so|ok|okay|right|alright|all right|great|now|and) )*(?:(?:shall|should|can|may) (?:i|we) |(?:do you want|would you like|want) me to |(?:are you )?(?:ok|okay|happy|good|right|alright|all right|ready) (?:for me )?to |(?:is it|is that) (?:ok|okay|alright|all right|fine) (?:for me )?to )?(?:go ahead and )?(?:place|order|send|submit|put|go ahead)\b/;
/** Words that make the question about something besides placing this order now: a choice, a change, a wait or a doubt. */
const OTHER_THAN_ORDER = /\b(?:or|anything|else|before|change|changes|swap|swaps|hold|wait|instead|not|first|add|remove|more|another|also|too|later|tomorrow|without|except|but|if|cancel|don't|dont|rather)\b/;
/**
 * Whether the text ends by asking only whether to place the order, so a yes answers that and nothing else: it ends with a
 * question, and that last sentence is one of the app's own ("Shall I place this grocery order?", the say-or-tap and
 * tap-only sentences) or asks to place the order in plain form ("shall I / do you want me to / happy for me to … place,
 * order, send, submit or go ahead … order?"). A question that offers a choice or asks about anything else is not one:
 * "Anything else before I place the order?", "Do you want to hold off on the order?", "Shall I place the order, or swap
 * the buns first?".
 */
export function asksToOrder(text: string) {
  const t = text.trim().replace(/[\s*_"'“”‘’)\]»]+$/u, "");
  if (!t.endsWith("?")) return false;
  const words = askForm(t.split(/(?<=[.!?])\s+|\n+/).at(-1) ?? "");
  if ([ORDER_QUESTION, sayOrTap(0), tapOnly(0, null), tapOnly(0, 0)].map(askForm).includes(words)) return true;
  return /\border/.test(words) && PLEASE_ORDER.test(words) && !OTHER_THAN_ORDER.test(words);
}
/** The shop's everyday name from its site address ("https://www.example-basket.test" is "Example Basket"), or the host name. */
export function shopName(site: string) {
  let host = "";
  try { host = new URL(site).hostname; } catch { return site; }
  const labels = host.split(".");
  while (labels.length > 2 && ["www", "www2", "shop", "shopping", "online", "store", "m"].includes(labels[0])) labels.shift();
  if (labels.length < 2 || !/^[a-z][a-z0-9-]*$/i.test(labels[0])) return host;
  return labels[0].split(/-+/).filter(Boolean).map(word => word[0].toUpperCase() + word.slice(1)).join(" ");
}
/** The review as the app says it: short enough that a bot has no reason to reword it. The list of changes stays on the card. */
function reviewWords(cart: Cart) {
  const end = (text: string) => text.trim().replace(/[\s.;,]+$/, ""), n = cart.lines.length, c = cart.changes.length;
  const changes = !c ? "No swaps or missing things." : c <= 2 && cart.changes.every(text => end(text).length <= 60)
    ? `${c === 1 ? "Change" : "Changes"}: ${cart.changes.map(end).join("; ")}.` : `${c} ${c === 1 ? "change" : "changes"}, shown on the card.`;
  return `${n} ${n === 1 ? "thing" : "things"} from ${shopName(cart.shop)}. ${changes} ${end(cart.time)}. Fees ${money(cart.fees)}${cart.savings ? `, savings ${money(cart.savings)}` : ""}; total ${money(cart.total)}. ${ORDER_QUESTION}`;
}
/** The one sentence a bot says after a refusal while the review is still good. It states the total and asks about the order, so his answer to it counts. */
export const sayOrTap = (total: number) => `To place this ${money(total)} order, can you say "yes, place the order", or tap Approve on the grocery review on your screen?`;
/**
 * The one sentence when only his tap can approve, saying plainly why his word will not do: ordering on his word is
 * switched off (`limit` null), or this order is over his limit for it. The total is its last amount, as in every question.
 */
export const tapOnly = (total: number, limit: number | null) => `${limit === null ? "Ordering on your word is switched off in Grocery settings" : `This order is over your ${money(limit)} limit for ordering on your word`}, so to place this ${money(total)} order, can you tap Approve on the grocery review on your screen?`;
/** The one sentence to ask him with, as his settings stand now: say yes or tap, or only the tap. */
export function orderSentence(total: number) {
  const settings = getSettings();
  return !settings["home.word"] ? tapOnly(total, null) : total > settings["home.limit"] ? tapOnly(total, settings["home.limit"]) : sayOrTap(total);
}
/** A refusal: a short code the bot cannot misread, what to do, and the one sentence to say when there is one. */
class No extends Error {
  constructor(readonly code: string, words: string, readonly ask?: string) { super(ask ? `${words} Say only this one sentence, then wait for his answer: ${ask}` : words); }
}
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
  // On 8 December a bot reviewed the same cart three times while the owner kept saying yes. A cart unchanged since a
  // review in this conversation that is still good gets that same review back: no new review, no new card.
  const open = latest(cart.shop);
  if (open && open.bot === bot.id && open.generation === bot.generation && valid(open) && !declined(open) && hash(JSON.parse(open.cart)) === hash(cart)) {
    askAgain(open, "same cart", ctx.turn.job_id);
    return { id: open.id, say: open.say, total: cart.total, same: true, tapped: !!open.tapped };
  }
  const id = newId("groceries"), say = reviewWords(cart);
  const rows = rowsOf(bot.id, bot.generation), boundary = rows.at(-1)?.seq ?? 0, revision = rows.reduce((n, row) => Math.max(n, row.rev), 0);
  db.prepare("INSERT INTO home_reviews(id,bot,generation,boundary,revision,created,cart,say,origin) VALUES (?,?,?,?,?,?,?,?,?)").run(id, bot.id, bot.generation, boundary, revision, Date.now(), JSON.stringify(cart), say, ctx.turn.origin ? JSON.stringify(ctx.turn.origin) : null);
  audit("brain", "home.review", id, { cart });
  // Start fetching the photos now, so the review opens with them in place.
  cart.lines.slice(0, 60).forEach((line, n) => { if (line.picture) void reviewPicture(id, n); });
  return { id, say, total: cart.total, same: false, tapped: false };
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
const OWN = ["typed", "voice", "siri"];
const said = (row: Row) => row.body.kind === "message" && row.body.from === "owner";
const reviewCard = (row: Row, review: string) => {
  if (row.body.kind !== "card" || row.body.card !== "item") return false;
  const item = getItem(row.body.ref);
  return item?.kind === "home" && item.payload.view === "review" && item.payload.review === review;
};
/**
 * His answer to this review, read only from the conversation the app recorded. The review is anchored by what the app
 * made (the review, its card, and each point where the app had the bot ask again), never by the bot's wording:
 * - the review's card is in the conversation after the review was made;
 * - the bot's last message before his answer was finished after that point, states the review's total exactly and ends
 *   by asking about the order;
 * - his answer is every piece of his own speech or typing after that message (voice breaks one answer into pieces), up
 *   to and ending with the words that started this turn, each said after the question was finished;
 * - from that point to his answer there is nothing but the bot's working steps, the review's card, the "Stopped." a
 *   voice interruption leaves, and bot messages that also state the total.
 * The answer approves when its last piece is a clear yes and no piece holds the order back.
 */
function heard(r: Review, job: string | null, total: number) {
  const rows = rowsOf(r.bot, r.generation), last = rows.filter(said).at(-1);
  const current = db.prepare("SELECT text FROM conversation_log WHERE job_id=? AND role='user' AND channel IN ('typed','voice','siri') ORDER BY id DESC LIMIT 1").get(job) as { text: string } | undefined;
  const again = (code: string, words: string) => { askAgain(r, code, job); return new No(code, `${words} The review is still good: do not review again.`, sayOrTap(total)); };
  if (!last || last.body.kind !== "message" || !current || !OWN.includes(last.body.via ?? "")) throw again("not-his-words", "Not placed: the words that started this turn are not the owner's own.");
  if (current.text !== last.body.text) throw new No("newer-words", "Not placed: he has said more since the words that started this turn. Do not order in this turn and ask him nothing: his newer words come to you next.");
  const question = rows.filter(row => row.seq < last.seq && row.body.kind === "message" && row.body.from === "bot").at(-1);
  const pieces = question ? rows.filter(row => said(row) && row.seq > question.seq && row.seq <= last.seq) : [];
  const allowed = (row: Row) => row.body.kind === "step" || reviewCard(row, r.id) || (row.body.kind === "notice" && row.body.tone === "info" && row.body.text === "Stopped.")
    || (row.body.kind === "message" && row.body.from === "bot" && !row.body.streaming && statesTotal(row.body.text, total));
  // His words must come after the question's words were written. A rewrite that only marked the message finished (the
  // turn's last one) leaves its words as they were, so a yes he typed while the turn finished still comes after them.
  const written = question?.body.kind === "message" ? question.body.textRev ?? question.rev : 0;
  const answers = (a: Ask) => question?.body.kind === "message" && !question.body.streaming && question.rev > a.revision && statesTotal(question.body.text, total) && asksToOrder(question.body.text)
    && pieces.every(piece => piece.seq > a.boundary && piece.rev > written && piece.body.kind === "message" && OWN.includes(piece.body.via ?? ""))
    && rows.every(row => row.seq <= a.boundary || row.seq > last.seq || row === question || pieces.includes(row) || allowed(row));
  if (!rows.some(row => row.seq > r.boundary && reviewCard(row, r.id)) || !asks(r).some(answers)) {
    const unclear = question?.body.kind === "message" && !question.body.streaming && statesTotal(question.body.text, total) && !asksToOrder(question.body.text);
    throw again("not-this-review", unclear
      ? "Not placed: your last question did not ask only whether to place this order (a question that offers a choice or asks about anything else cannot be answered with a yes)."
      : "Not placed: his words did not answer this review's question. The question must state the total exactly and end by asking whether to place the order, and nothing else may come between it and his answer.");
  }
  // The bot's name said to it ("Pebble, yes") is no part of his answer.
  const name = getBot(r.bot)?.name ?? "", spelled = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const called = spelled ? new RegExp(`^\\s*${spelled}(?![\\p{L}\\p{N}])[\\s,.!]*|[\\s,]+${spelled}[\\s.!]*$`, "giu") : null;
  const words = pieces.map(piece => piece.body.kind === "message" ? (called ? piece.body.text.replace(called, "") : piece.body.text) : "");
  const held = words.map(heldBack).find(Boolean);
  if (held) throw again("not-yes", `Not placed: his words hold "${held}", which can mean no, wait, a change or a question. Do not order. If he asked for a change, make it and review the changed cart.`);
  // Plain agreement ("okay", "sure", "sweet") counts as his whole answer, all pieces together.
  const agreed = agrees(words, name);
  if (!agreed && !clearYes(words.at(-1)!)) throw again("not-a-yes", `Not placed: "${squash(words.at(-1)!)}" is not a clear yes to ordering.`);
  const extra = agreed ? undefined : words.slice(0, -1).find(text => !onlyYes(text, name));
  if (extra !== undefined) throw again("not-a-yes", `Not placed: with his yes he also said "${squash(extra)}", which may be a change he wants. Do not order. If he asked for a change, make it and review the changed cart.`);
}
export function orderYes(ctx: TurnCtx, input: { review: string; cart: CartIn }) {
  let refused: No, method = "";
  try {
    const r = load(input.review), bot = caller(ctx), settings = getSettings();
    if (!r || r.bot !== bot.id || r.generation !== bot.generation) throw new No("other-conversation", "Not placed: this review is not from this conversation. Use the review id review_groceries gave you here.");
    if (!newest(r)) throw new No("newer-review", "Not placed: a newer review for this shop has replaced this one. Use the newest review if you made it in this conversation; if not, review the cart again.");
    if (expired(r)) throw new No("expired", "Not placed: the review is older than 15 minutes, so it has closed. Review the cart again as it stands now.");
    if (r.used || r.placed) throw new No("used", "Not placed: this review's permission was already used. Do not press the button again. Check the shop for the order; review again only if he wants another order.");
    const checked = cartShape.safeParse(input.cart);
    if (!checked.success) throw new No("cart-incomplete", "Check the complete cart: each line, its amount and price, delivery day, fees, savings and total. The prices and fees, less any savings, must add up to the total.");
    const cart = checked.data;
    if (declined(r)) throw new No("declined", "Not placed: he declined this order on his screen. Do not order. Review again only if he asks for the order again.");
    if (hash(cart) !== hash(JSON.parse(r.cart))) throw new No("cart-changed", `Not placed: the cart does not match the review. ${cartDifference(JSON.parse(r.cart) as Cart, cart)} If the shop's cart really changed, review the whole cart again. If you copied it wrongly, call this again with the cart exactly as it stands.`);
    if (!settings["home.shop"] || cart.shop !== settings["home.shop"]) throw new No("other-shop", "Not placed: this is not his chosen shop in Grocery settings. Tell him so in one short sentence.");
    if (r.tapped) method = "tap";
    else {
      if (!settings["home.word"]) throw new No("tap-only", "Not placed: ordering on his word is switched off in Grocery settings, so only his tap can approve. The review is still good: do not review again.", tapOnly(cart.total, null));
      if (cart.total > settings["home.limit"]) throw new No("over-limit", `Not placed: this order is over his ${money(settings["home.limit"])} limit for ordering on his word, so only his tap can approve it. The review is still good: do not review again.`, tapOnly(cart.total, settings["home.limit"]));
      heard(r, ctx.turn.job_id, cart.total);
      method = "word";
    }
    const changed = db.prepare("UPDATE home_reviews SET used=? WHERE id=? AND used=0 AND placed=0").run(Date.now(), r.id);
    if (Number(changed.changes) !== 1) throw new No("used", "Not placed: this permission was already used. Do not press the button again.");
    audit("brain", "home.yes", input.review, { yes: true, method, job: ctx.turn.job_id, cartHash: hash(cart) });
    // The page hold lets one press of the shop's order button through on the bot's browser, on his chosen shop only, for
    // a few minutes (hq/holds/passes.ts). His yes is this; no other card.
    openOrderPass(bot.id, cart.shop, "grocery", input.review);
    return { yes: true, message: "Place this exact order now, once: press the shop's final order button once. Any cart change needs another review.", method };
  } catch (error) { refused = error instanceof No ? error : new No("error", (error as Error).message); }
  audit("brain", "home.yes", input.review, { yes: false, code: refused.code, reason: refused.message, job: ctx.turn.job_id });
  return { yes: false, code: refused.code, message: refused.message, ...(refused.ask ? { ask: refused.ask } : {}) };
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
