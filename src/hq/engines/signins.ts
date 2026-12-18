// A subscription whose sign-in has expired for good (18 December 2026).
//
// At 10:07 that morning the engine's Claude sign-in expired: its refresh token was refused for good. The engine's own
// "signed in" flag (/api/model/options, authenticated) said yes all day, the engine quietly answered with its fallback on
// sessions that had a model already, and every turn on a fresh session failed in about 300 ms with words Tavi did not
// read. The owner was told "something went wrong" four times, and the Subscriptions page said "Signed in" throughout.
//
// So Tavi remembers what a real turn found, and never the flag alone:
// - marked when a turn on a subscription fails as not signed in while the engine still says it is signed in (a
//   subscription the engine says is not signed in is plainly that, and is shown so already);
// - kept as a setting, with the time, so a restart keeps it;
// - cleared when a turn on that subscription next finishes, and when a sign-in for it ends (api.ts). After a sign-in
//   the next real turn marks it again if it is still broken;
// - while marked, the subscription shows as "Sign-in expired", a bot that has another choice answers with that one
//   first (hermes.ts), and the owner is told once for each expiry: whoever marks it tells, so not once per message, and
//   not once per bot when several bots use the same subscription.
// - and once in every half hour a turn tries it first again (retryExpired), so a sign-in mended another way is found.
//
// A turn that finishes is not proof, though. For four and a half hours that morning the engine answered sessions that
// already had a model with its own fallback and the turns "finished on Claude". So a mark cleared by a finished turn is
// remembered for a while as cleared (not as told): the quiet check (signin-check.ts) looks again soon after, and if it,
// or a turn, finds the sign-in still broken, the mark comes back without telling him again. Only the end of a sign-in, or
// a check that finds the sign-in good, makes the next expiry a new one.
import { db } from "../../store/db.js";
import type { Provider } from "../contract.js";

/** The two subscriptions he signs in to (Subscriptions page). Other services use keys, never marked here. */
export type SignInProvider = "anthropic" | "openai-codex";
export const isSubscription = (provider: string): provider is SignInProvider => provider === "anthropic" || provider === "openai-codex";
export const serviceName = (provider: Provider | string) => provider === "anthropic" ? "Claude" : provider === "openrouter" ? "OpenRouter" : "OpenAI";

const key = (provider: SignInProvider) => `subscription:expired:${provider}`;
/** The mark: when it was found, and when a turn last tried it first again (retryExpired). */
type Mark = { at: string; tried?: string };
function mark(provider: SignInProvider): Mark | null {
  try {
    const value = (db.prepare("SELECT value FROM settings WHERE key = ?").get(key(provider)) as { value: string } | undefined)?.value;
    const kept = value ? JSON.parse(value) as { at?: unknown; tried?: unknown } : undefined;
    if (typeof kept?.at !== "string" || !Number.isFinite(Date.parse(kept.at))) return null;
    return { at: kept.at, ...(typeof kept.tried === "string" && Number.isFinite(Date.parse(kept.tried)) ? { tried: kept.tried } : {}) };
  } catch { return null; }
}
const read = (provider: SignInProvider) => mark(provider)?.at ?? null;
const write = (provider: SignInProvider, value: Mark) => db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key(provider), JSON.stringify(value));

/** When this subscription's sign-in was found expired; null when it is not remembered as expired. */
export function expiredSince(provider: Provider | string): string | null { return isSubscription(provider) ? read(provider) : null; }
export const isExpired = (provider: Provider | string) => expiredSince(provider) !== null;

export type Found = { bot: string; botName: string; provider: SignInProvider; at: string;
  /** The subscription answering instead in the turn that found it; null when none could. */
  answering: Provider | null;
  /** Found by the quiet check, not by one of his turns (no turn of his says so: HQ's notice does). */
  by?: "check" };
const listeners = new Set<(found: Found) => void>();
/** Called once for each expiry, by the turn that found it (HQ: one notice in that bot's conversation, one push). */
export function onExpired(listener: (found: Found) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** How a mark was forgotten: a turn on it finished, a sign-in for it ended, or he signed out of it. */
export type Cleared = "turn" | "sign-in" | "sign-out";
export type ExpiryChange = { provider: SignInProvider; marked: boolean; how?: Cleared };
const changes = new Set<(change: ExpiryChange) => void>();
/** Called whenever a mark is made or forgotten (HQ: the apps' Subscriptions and engine lines change at once, and a
 *  mark forgotten by a finished turn or a sign-in's end has the quiet check look again soon). */
export function onExpiryChange(listener: (change: ExpiryChange) => void): () => void {
  changes.add(listener);
  return () => { changes.delete(listener); };
}
function changed(change: ExpiryChange) { for (const listener of changes) { try { listener(change); } catch { /* one listener never stops the others */ } } }

/** A mark a finished turn forgot, kept this long as "cleared, not proven" (above). */
export const CLEARED_KEPT_MS = 12 * 3600_000;
const clearedKey = (provider: SignInProvider) => `subscription:expired-cleared:${provider}`;
function clearedMark(provider: SignInProvider, now: number): Mark | null {
  try {
    const value = (db.prepare("SELECT value FROM settings WHERE key = ?").get(clearedKey(provider)) as { value: string } | undefined)?.value;
    const kept = value ? JSON.parse(value) as { at?: unknown; cleared?: unknown } : undefined;
    if (typeof kept?.at !== "string" || typeof kept.cleared !== "string" || !Number.isFinite(Date.parse(kept.at))) return null;
    return now - Date.parse(kept.cleared) < CLEARED_KEPT_MS ? { at: kept.at } : null;
  } catch { return null; }
}
const forgetCleared = (provider: SignInProvider) => { try { db.prepare("DELETE FROM settings WHERE key = ?").run(clearedKey(provider)); } catch { /* nothing kept */ } };

/**
 * Remember that this subscription's sign-in has expired. True only for the call that told the owner (the listeners
 * above): the one that made a new mark. Marking one already marked changes nothing, its time included. One a finished
 * turn forgot a short while ago is the same expiry: marked again with its first time, and nobody is told again.
 */
export function markExpired(found: Omit<Found, "at" | "provider"> & { provider: Provider }, now = Date.now()): boolean {
  if (!isSubscription(found.provider) || read(found.provider)) return false;
  const same = clearedMark(found.provider, now);
  const at = same?.at ?? new Date(now).toISOString();
  try { write(found.provider, same ? { at, tried: new Date(now).toISOString() } : { at }); }
  catch { return false; }
  forgetCleared(found.provider);
  if (!same) for (const listener of listeners) { try { listener({ ...found, provider: found.provider, at }); } catch { /* one listener never stops the others */ } }
  changed({ provider: found.provider, marked: true });
  return !same;
}

/** How often an expired subscription is put first again (retryExpired). */
export const EXPIRED_RETRY_MS = 30 * 60_000;
/**
 * Whether a turn should try this expired subscription first again now: once in every half hour since it was found or
 * last tried, whichever bot asks (the first to ask takes the try, kept with the mark). So a sign-in mended some other
 * way, on the engine's own computer for instance, is found by a real turn and forgotten; a still-broken one costs one
 * quick, quiet hand-over in the half hour.
 */
export function retryExpired(provider: Provider | string, now = Date.now()): boolean {
  if (!isSubscription(provider)) return false;
  const kept = mark(provider);
  if (!kept || now - Math.max(Date.parse(kept.at), kept.tried ? Date.parse(kept.tried) : 0) < EXPIRED_RETRY_MS) return false;
  try { write(provider, { ...kept, tried: new Date(now).toISOString() }); return true; } catch { return false; }
}

/**
 * Forget the mark: a turn on it finished, a sign-in for it ended, or he signed out of it. True when there was one. A
 * finished turn's word is kept as "cleared, not proven" (above); a sign-in's end or a sign out starts afresh.
 */
export function clearExpired(provider: Provider | string, how: Cleared = "sign-in", now = Date.now()): boolean {
  if (!isSubscription(provider)) return false;
  const kept = mark(provider);
  let gone = false;
  try { gone = Number(db.prepare("DELETE FROM settings WHERE key = ?").run(key(provider)).changes) > 0; } catch { return false; }
  if (how === "turn" && gone && kept) {
    try { db.prepare("INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(clearedKey(provider), JSON.stringify({ at: kept.at, cleared: new Date(now).toISOString() })); }
    catch { /* then a later finding is told as a new expiry */ }
  }
  if (how !== "turn") forgetCleared(provider);
  if (gone) changed({ provider, marked: false, how });
  return gone;
}

const signInListeners = new Set<(provider: SignInProvider) => void>();
/** Called when a sign-in started from the app ends (done, given up or closed) and when he signs out, whatever was
 *  remembered about it (the coding helper's settings follow his OpenAI sign-in: helper.ts). */
export function onSignInChange(listener: (provider: SignInProvider) => void): () => void {
  signInListeners.add(listener);
  return () => { signInListeners.delete(listener); };
}
export function signInChanged(provider: string) {
  if (!isSubscription(provider)) return;
  for (const listener of signInListeners) { try { listener(provider); } catch { /* one listener never stops the others */ } }
}

/** The quiet check found this subscription's sign-in working: a mark a finished turn forgot is proven forgotten, and
 *  the next expiry is a new one, told. */
export function signInConfirmed(provider: Provider | string) { if (isSubscription(provider)) forgetCleared(provider); }

/**
 * The engine's flags with the remembered expiries applied: an expired subscription is not signed in, whatever the
 * engine's flag says, and `expired` names it (only when the engine still says it is signed in).
 */
export function withExpiry(signed: Record<string, boolean>): { signedIn: Record<string, boolean>; expired: SignInProvider[] } {
  const expired = (["anthropic", "openai-codex"] as const).filter((p) => signed[p] === true && isExpired(p));
  return { signedIn: { ...signed, ...Object.fromEntries(expired.map((p) => [p, false])) }, expired };
}

/** The one sentence for a turn or a piece of work that could not run for want of a sign-in: said the same by voice, on
 *  the phone and on the PC. */
export function signInSentence(bot: string, provider: Provider | string): string {
  const name = serviceName(provider);
  if (!isSubscription(provider)) return `${bot} can't reach ${name}. Check its engine on the PC.`;
  return isExpired(provider) ? `${bot} can't reach ${name}: the sign-in has expired. Sign in again on the PC: More, Subscriptions, ${name}, Sign in again.`
    : `${bot} isn't signed in to ${name}. Sign in on the PC: More, Subscriptions, ${name}, Sign in.`;
}

/** The one notice for an expiry found while a fallback answered. */
export function expiredNotice(bot: string, provider: Provider | string, answering: Provider | string): string {
  return `${serviceName(provider)}'s sign-in has expired, so ${bot} is answering with ${serviceName(answering)} for now. Sign in again on the PC: More, Subscriptions.`;
}
