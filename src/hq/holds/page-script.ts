// The words the page hold puts in every page and frame of a bot's browser (18 December 2026), in a world of its own that
// the page's scripts cannot see. It listens before the page does, at the top of each event's path, and holds:
// - a press of a shop's own order or pay button (the pointer, mouse and click events of the press, and the form being
//   sent), unless an order pass for this shop is open: then one press goes through and the pass is used;
// - typing into a password box or a card box (key presses, typed or pasted text), unless he has the screen or Tavi is
//   typing the code he entered;
// - a card number typed or pasted into any other box: the box is put back as it was.
// Only what the browser marks as real input or the page's own clicks are judged: a page writing into its own boxes (as
// the login vault does) is not typing. It tells Tavi what it held through a binding only this world can call.
import { CARD_JS } from "./cards.js";

export const WORLD = "tavi-hold";
export const BINDING = "__taviHeld";
export const KEY = "__taviHold";

/** A shop's own order or pay buttons, wherever they appear. Matched against the button's own words (60 letters at most).
 *  Narrower than the old browser guard's list (src/browser/guard.ts): sending, booking, deleting and subscribing are not
 *  orders, and adding to a cart or going to the checkout is never held. */
export const ORDER_WORDS = [
  /\bplace (my |your |the |this )?order\b/i,
  /^(submit|complete|confirm|finali[sz]e)( my| your| the| this)? (order|purchase|payment)\b/i,
  /^(pay|pay now|pay securely|pay securely now|pay \$.*|pay [a-z]{1,3} ?\$.*|buy now|buy it now|purchase|purchase now|checkout now|order now|order and pay|place order and pay)$/i,
  /^(confirm|complete|agree|accept) (and|&) (pay|order|place order)\b/i,
  /^proceed to pay$/i,
];
/** One plain word that is the final button only on a payment step: a checkout address that shows how he pays. */
export const LAST_STEP_WORDS = /^(confirm|complete|finish|finali[sz]e|submit|authori[sz]e|buy|done)$/i;
export const CHECKOUT_ADDRESS = /(checkout|payment|\/pay\b|\/order)/i;
export const PAYMENT_STEP = /\b(card ending|payment method|pay(ing)? with|saved card|credit card|debit card|card number|paypal|afterpay|apple pay|google pay)\b/i;
/** Words naming a card box (its name, label, hint). Not "card number" alone: a loyalty card has one too. A card number
 *  typed into any box is still caught by its digits (cards.ts). */
export const CARD_FIELD_WORDS = /\b(cvv2?|cvc2?|csc)\b|\b(credit|debit|payment) ?card\b|\bcard ?(security|verification) ?(code|number|value)\b/i;

const regex = (r: RegExp) => `new RegExp(${JSON.stringify(r.source)}, ${JSON.stringify(r.flags)})`;

/** The script, the same for every page. The state it holds by is set from Tavi (page-hold.ts) after it starts. */
export function pageScript(): string {
  return String.raw`(() => {
  "use strict";
  const KEY = ${JSON.stringify(KEY)}, BINDING = ${JSON.stringify(BINDING)};
  if (globalThis[KEY]) return;
  ${CARD_JS}
  const ORDER = [${ORDER_WORDS.map(regex).join(", ")}];
  const LAST_STEP = ${regex(LAST_STEP_WORDS)}, CHECKOUT = ${regex(CHECKOUT_ADDRESS)}, PAYMENT = ${regex(PAYMENT_STEP)}, CARD_FIELD = ${regex(CARD_FIELD_WORDS)};
  const CONTROL = "button,a[href],input[type=submit],input[type=button],input[type=image],summary,[role=button],[role=link],[role=menuitem],[onclick]";
  // seen: when Tavi last spoke to this page. A script only starts while Tavi's link is up; when the link drops, Tavi stops
  // speaking (every ten seconds while linked) and after half a minute the script holds nothing, so a page never holds
  // anything that nobody can hear about or let through.
  let state = { order: null, owner: false, typing: false }, orderEnds = 0, usedPass = null, press = null, seen = performance.now();
  let orderSaid = -Infinity;
  const typingSaid = {};
  const now = () => performance.now();
  const off = () => state.owner || now() - seen > 30000;
  const tell = (what) => { try { const f = globalThis[BINDING]; if (typeof f === "function") f(JSON.stringify(what)); } catch (e) {} };
  globalThis[KEY] = { set(next) {
    state = { order: next && next.order ? { host: String(next.order.host), id: String(next.order.id) } : null, owner: !!(next && next.owner), typing: !!(next && next.typing) };
    orderEnds = state.order ? now() + Math.max(0, Number(next.order.left) || 0) : 0;
    seen = now();
  } };
  const topHost = () => {
    try { const a = location.ancestorOrigins; if (a && a.length) return new URL(a[a.length - 1]).hostname.toLowerCase(); } catch (e) {}
    return String(location.hostname || "").toLowerCase();
  };
  const onShop = (page, host) => { page = page.replace(/\.$/, ""); return page === host || page.endsWith("." + host); };
  const words = (el) => {
    let t = "";
    try { t = el.getAttribute("aria-label") || ""; } catch (e) {}
    if (!t && el.tagName === "INPUT") t = el.value || "";
    if (!t) t = el.innerText || el.textContent || "";
    if (!t) { try { t = el.getAttribute("title") || ""; } catch (e) {} }
    return String(t).replace(/\s+/g, " ").trim();
  };
  const elements = (event) => (event.composedPath ? event.composedPath() : [event.target]).filter((e) => e && e.nodeType === 1);
  const controlOf = (event) => {
    const path = elements(event);
    for (let i = 0; i < path.length && i < 8; i++) if (path[i].matches && path[i].matches(CONTROL)) return path[i];
    return path[0] || null;
  };
  const pageWords = () => { try { return String((document.body && document.body.innerText) || "").slice(0, 20000); } catch (e) { return ""; } };
  const commits = (el) => {
    if (!el) return null;
    const label = words(el);
    if (!label || label.length > 60) return null;
    if (ORDER.some((re) => re.test(label))) return label;
    if (LAST_STEP.test(label) && CHECKOUT.test(String(location.href)) && PAYMENT.test(pageWords())) return label;
    return null;
  };
  const summary = () => {
    const lines = pageWords().split(/\n+/).map((s) => s.replace(/\s+/g, " ").trim()).filter((s) => s && s.length <= 120 && !cardIn(s));
    return lines.filter((s) => /[$€£]|\b(total|subtotal|items?|qty|quantity|deliver(y|ed)?|shipping|order)\b/i.test(s)).slice(0, 14).join("\n").slice(0, 900);
  };
  const stop = (event) => { event.preventDefault(); event.stopImmediatePropagation(); };
  // One press is its pointer and mouse events, its click and the form it sends: all let through, then nothing more. The
  // press ends with its click or the form being sent (whatever that sets off in the same moment still belongs to it).
  const through = (event, el) => {
    if (event.type === "click" || event.type === "submit") setTimeout(() => { if (press && press.el === el) press = null; }, 0);
  };
  const holdPress = (event, el, label) => {
    if (off()) return;
    if (press && press.el === el && now() < press.until) { through(event, el); return; }
    const host = topHost(), pass = state.order;
    if (pass && now() < orderEnds && usedPass !== pass.id && onShop(host, pass.host)) {
      usedPass = pass.id; press = { el, until: now() + 2000 };
      through(event, el);
      tell({ kind: "used", host, label, pass: pass.id });
      return;
    }
    stop(event);
    if (now() - orderSaid > 1500) {
      orderSaid = now();
      tell({ kind: "order", host, label, title: String(document.title || "").slice(0, 120), summary: summary(), path: String(location.pathname || "").slice(0, 200) });
    }
  };
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "dblclick", "touchend"]) {
    addEventListener(type, (event) => {
      if (off()) return;
      const el = controlOf(event), label = commits(el);
      if (label) holdPress(event, el, label);
    }, true);
  }
  addEventListener("submit", (event) => {
    if (off()) return;
    const form = event.target;
    let el = event.submitter || null;
    if (!el && form && form.querySelector) el = form.querySelector("button:not([type]),button[type=submit],input[type=submit],input[type=image]");
    const label = commits(el);
    if (label) holdPress(event, el, label);
  }, true);

  const fieldOf = (event) => elements(event)[0] || null;
  const secretKind = (el) => {
    if (!el || el.nodeType !== 1) return null;
    const tag = el.tagName, box = tag === "INPUT" || tag === "TEXTAREA";
    if (!box && !el.isContentEditable) return null;
    const fill = String(el.getAttribute("autocomplete") || "").toLowerCase();
    if (/\bone-time-code\b/.test(fill)) return null;
    if (/\bcc-(number|csc)\b/.test(fill)) return "card";
    if (tag === "INPUT" && String(el.type).toLowerCase() === "password") return "password";
    if (/\b(current|new)-password\b/.test(fill)) return "password";
    let named = [el.getAttribute("name"), el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder")].join(" ");
    try { if (el.labels) for (const l of el.labels) named += " " + (l.innerText || l.textContent || ""); } catch (e) {}
    const by = el.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\s+/)) { const n = document.getElementById(id); if (n) named += " " + (n.textContent || ""); }
    named = named.replace(/[_-]+/g, " ");
    if (/\bgift\b/i.test(named)) return null;
    return CARD_FIELD.test(named) ? "card" : null;
  };
  const typingOpen = () => off() || state.typing;
  const holdTyping = (event, kind) => {
    stop(event);
    if (now() - (typingSaid[kind] ?? -Infinity) > 1500) { typingSaid[kind] = now(); tell({ kind, host: topHost() }); }
  };
  const said = (kind) => kind === "card" ? "card-box" : "password";
  const keys = (event) => {
    if (!event.isTrusted || typingOpen() || event.ctrlKey || event.metaKey) return;
    if (typeof event.key !== "string" || event.key.length !== 1) return;
    const kind = secretKind(fieldOf(event));
    if (kind) holdTyping(event, said(kind));
  };
  addEventListener("keydown", keys, true);
  addEventListener("keypress", keys, true);
  addEventListener("beforeinput", (event) => {
    if (!event.isTrusted || typingOpen() || !/^insert/.test(String(event.inputType || ""))) return;
    const kind = secretKind(fieldOf(event));
    if (kind) holdTyping(event, said(kind));
    else if (typeof event.data === "string" && cardIn(event.data)) holdTyping(event, "card-number");
  }, true);
  const dropped = (event, data) => {
    if (!event.isTrusted || typingOpen()) return;
    const kind = secretKind(fieldOf(event));
    let text = "";
    try { text = data ? data.getData("text") : ""; } catch (e) {}
    if (kind) holdTyping(event, said(kind));
    else if (cardIn(text)) holdTyping(event, "card-number");
  };
  addEventListener("paste", (event) => dropped(event, event.clipboardData), true);
  addEventListener("drop", (event) => dropped(event, event.dataTransfer), true);
  // What each box held before real typing began (or after the page itself last wrote it), to put it back.
  const before = new WeakMap();
  const valueOf = (el) => (el && typeof el.value === "string" ? el.value : null);
  const putBack = (el, value) => {
    try { const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value"); if (d && d.set) d.set.call(el, value); else el.value = value; } catch (e) {}
  };
  addEventListener("focusin", (event) => { const el = fieldOf(event), v = valueOf(el); if (v !== null) before.set(el, v); }, true);
  addEventListener("input", (event) => {
    const el = fieldOf(event), value = valueOf(el);
    if (value === null) return;
    if (!event.isTrusted || typingOpen()) { before.set(el, value); return; }
    // (deleting is never held: what is left is where a put-back returns to)
    if (!/^insert/.test(String(event.inputType || ""))) { before.set(el, value); return; }
    const kind = secretKind(el), had = before.has(el) ? before.get(el) : "";
    if (!kind && !cardIn(value)) return;
    if (value === had) return;
    putBack(el, cardIn(had) ? "" : had);
    holdTyping(event, kind ? said(kind) : "card-number");
  }, true);
})();`;
}
