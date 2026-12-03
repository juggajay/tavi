// Search of X through X's own recent-search service (X API v2), paid for with the owner's own key.
// The key is typed by the owner on the PC (src/x/setup.ts) and kept in the protected secrets store. It goes only into the
// request header to api.x.com: never into a reply, an error, the log or anything a bot can read. X charges for each post
// read, so a daily allowance of posts, counted in the owner's local day, keeps the bill bounded.
import { z } from "zod";
import { db } from "../store/db.js";
import { getSettings } from "../store/settings.js";
import { getSecret } from "../store/secrets.js";
import { audit } from "../store/log.js";
import { noteOutsideRead, type TurnCtx } from "../brain/turn.js";
import { privateWords, privacyReason, type PrivateWords } from "../web/privacy.js";
import { formatLocal, localDay, zone } from "../time.js";

export const X_SECRET = "x.search";
/** US dollars for each post read, from X's price list (docs.x.com/x-api/getting-started/pricing), read December 2026. */
export const X_PRICE = 0.005;
const ENDPOINT = "https://api.x.com/2/tweets/search/recent";
const USED = "x:used";
const SMALLEST = 10; // X never returns a smaller page than this
const HOUR = 3_600_000;
export const NO_X = "X search is not set up. The owner can add an X key himself in File and travel settings on the PC: open it with x_search_settings. Never ask for the key in the conversation.";

// The running app says whether the safety switch is open. Until it has, nothing is sent.
let policy = () => false;
export function installXPolicy(open: () => boolean) { const old = policy; policy = open; return () => { policy = old; }; }
export type XDeps = { fetch?: typeof fetch; key?: () => string | undefined; open?: () => boolean; known?: () => PrivateWords; now?: () => Date; timeoutMs?: number };

const handle = z.string().trim().regex(/^@?\w{1,15}$/, "an X handle: up to 15 letters, numbers or _");
export const X_SEARCH = z.object({
  query: z.string().trim().min(2).max(400).describe('Public words and X search operators: "exact phrase", OR in capitals, -word, from:handle, lang:en, has:links, #tag.'),
  recent: z.string().trim().regex(/^\d{1,3}\s*(?:h|hrs?|hours?|d|days?)$/i, 'how far back, such as "6 hours" or "2 days"').optional().describe('How far back to look, from "1 hour" to "7 days". Default "24 hours".'),
  count: z.number().int().min(10).max(50).optional().describe("Most posts to read, 10 to 50. Default 20. Each one read costs the owner money."),
  kind: z.enum(["top", "latest"]).optional().describe('"top" for the most relevant posts (the default) or "latest" for the newest first.'),
  from: z.array(handle).max(10).optional().describe("Only posts by these accounts: up to 10 handles."),
  include_reposts: z.boolean().optional().describe("Also include reposts. Left out unless asked."),
  include_replies: z.boolean().optional().describe("Also include replies. Left out unless asked."),
}).strict();
export type XSearch = z.infer<typeof X_SEARCH>;

export function windowHours(recent = "24 hours") {
  const m = /^(\d{1,3})\s*([hd])/i.exec(recent.trim());
  const hours = m ? Number(m[1]) * (m[2].toLowerCase() === "d" ? 24 : 1) : NaN;
  if (!(hours >= 1 && hours <= 168)) throw new Error('Choose a window from "1 hour" to "7 days": X search covers only the last seven days.');
  return hours;
}
/** The query X is sent: the bot's words, the chosen accounts, and reposts and replies left out unless asked for. */
export function xQuery(r: XSearch) {
  const handles = (r.from ?? []).map((h) => h.replace(/^@/, ""));
  const extra = [
    ...(handles.length === 1 ? [`from:${handles[0]}`] : handles.length ? [`(${handles.map((h) => `from:${h}`).join(" OR ")})`] : []),
    ...(!r.include_reposts && !/(^|[\s(])-?is:retweet\b/i.test(r.query) ? ["-is:retweet"] : []),
    ...(!r.include_replies && !/(^|[\s(])-?is:reply\b/i.test(r.query) ? ["-is:reply"] : []),
  ];
  // X reads AND before OR, so words with an OR are bracketed before anything is added to them.
  const query = [extra.length && /\bOR\b/.test(r.query) ? `(${r.query})` : r.query, ...extra].join(" ");
  if (query.length > 512) throw new Error("That search is too long for X: at most 512 letters with the accounts and filters added. Use fewer words or accounts.");
  return query;
}
export function searchUrl(query: string, max: number, order: "top" | "latest", since?: Date) {
  const start = since ? `&start_time=${encodeURIComponent(since.toISOString().replace(/\.\d{3}Z$/, "Z"))}` : "";
  return `${ENDPOINT}?query=${encodeURIComponent(query)}&max_results=${max}&sort_order=${order === "latest" ? "recency" : "relevancy"}${start}`
    + "&tweet.fields=created_at,public_metrics,author_id,lang,referenced_tweets&expansions=author_id&user.fields=username,name,verified";
}

/* ---------------- the daily allowance ---------------- */

type Used = { day: string; posts: number };
type Hold = { day: string; took: number; trimmed: boolean };
function usedOn(now: Date): Used {
  const day = localDay(now);
  try {
    const saved = JSON.parse((db.prepare("SELECT value FROM settings WHERE key = ?").get(USED) as { value: string } | undefined)?.value ?? "null") as Used | null;
    if (saved?.day === day && Number.isInteger(saved.posts) && saved.posts >= 0) return saved;
  } catch { /* only this file writes it; an unreadable count is a new day's */ }
  return { day, posts: 0 };
}
const saveUsed = (u: Used) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(USED, JSON.stringify(u));
export function xAllowance(now = new Date()) {
  const allowance = getSettings()["x.daily_posts"], read = usedOn(now).posts;
  return { allowance, read_today: read, left_today: Math.max(0, allowance - read) };
}
export const hasXKey = () => !!db.prepare("SELECT 1 FROM secrets WHERE name = ?").get(X_SECRET);
/** Hold back the posts before asking X, so two searches at once cannot pass the allowance between them. */
function reserve(want: number, now: Date): Hold {
  const a = xAllowance(now);
  if (a.left_today < SMALLEST) throw new Error(`Today's X allowance is used up: ${a.read_today} of ${a.allowance} posts read${a.left_today ? `, and X's smallest search is ${SMALLEST} posts` : ""}. It starts again at midnight, ${zone()} time. The owner can change the allowance in File and travel settings on the PC.`);
  const took = Math.min(want, a.left_today), day = localDay(now);
  saveUsed({ day, posts: a.read_today + took });
  return { day, took, trimmed: took < want };
}
/** Count what X actually returned in place of what was held back. A hold from a day that has ended is left alone. */
function settle(hold: Hold, read: number, now: Date) {
  const u = usedOn(now);
  if (u.day === hold.day) saveUsed({ day: u.day, posts: Math.max(0, u.posts - hold.took + read) });
}

/* ---------------- asking X, and its answers in plain words ---------------- */

class XRefused extends Error { constructor(message: string, readonly why: string) { super(message); } }
const STOPPED = "The X search took too long or was stopped. Try again later.";
const UNREADABLE = "X's reply could not be read. Try again later.";
const scrub = (text: string, key: string) => key ? text.split(key).join("[hidden]") : text;
const plain = (text: string) => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[\x00-\x09\x0b-\x1f\x7f]+/g, " ").trim();
const whenLocal = (at: Date, now: Date) => formatLocal(at, localDay(at) === localDay(now) ? { hour: "numeric", minute: "2-digit" } : { weekday: "long", hour: "numeric", minute: "2-digit" });

/** X's own words are never passed on whole: only which part it refused and its short reason, cleaned and cut. */
export function refusal(status: number, headers: Headers, body: unknown, key = "", now = new Date()): string {
  if (status === 401) return "X did not accept the key. Check it and type it again in File and travel settings on the PC.";
  if (status === 403) return "X would not let this key search. Check that it is the bearer key of an X app that may use recent search, and that the X developer account is in good standing.";
  if (status === 402) return "X says the account has no credit left. Credit is added in X's developer console.";
  const b = (body && typeof body === "object" ? body : {}) as { type?: unknown; title?: unknown; detail?: unknown; errors?: unknown };
  if (status === 429) {
    const reset = Number(headers.get("x-rate-limit-reset")) * 1000;
    const after = reset > now.getTime() && reset < now.getTime() + 31 * 24 * HOUR ? ` Try again after ${whenLocal(new Date(reset), now)}.` : " Try again later.";
    if (/usage-cap|credit/i.test(`${b.type ?? ""} ${b.title ?? ""}`)) return `X says the account's usage cap or credit has run out.${after} It can be checked in X's developer console.`;
    if (headers.get("x-rate-limit-remaining") === "0") return `X is limiting how often it can be searched just now.${after}`;
    return `X says the search limit or the account's credit has run out.${after} The credit can be checked in X's developer console.`;
  }
  if (status === 400) {
    const errors = Array.isArray(b.errors) ? b.errors as { parameters?: unknown; message?: unknown }[] : [];
    const named = new Set(errors.flatMap((e) => e?.parameters && typeof e.parameters === "object" ? Object.keys(e.parameters) : []));
    const part = named.has("query") ? "the search words" : named.has("start_time") ? "the time window" : named.has("max_results") ? "the number of posts" : named.has("sort_order") ? "the order" : "this search";
    const said = [...errors.map((e) => e?.message), b.detail].find((s): s is string => typeof s === "string" && !!s.trim());
    const reason = said ? scrub(plain(said), key).replace(/\s+/g, " ").slice(0, 200) : "";
    return `X did not accept ${part}${reason ? ` (X said: "${reason}")` : ""}. Check the quotes, brackets, OR and operators, then try once more with simpler words.`;
  }
  return status >= 500 ? "X is not answering properly just now. Try again later." : "X could not do this search just now. Try again later.";
}

async function ask(url: string, key: string, signal: AbortSignal, f: typeof fetch, now: Date): Promise<unknown> {
  let res: Response, text: string;
  try {
    res = await f(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": "Tavi personal assistant" }, redirect: "error", signal });
    text = await res.text();
  } catch { throw new XRefused(signal.aborted ? STOPPED : "X is not answering just now. Try again later.", signal.aborted ? "stopped" : "unreachable"); }
  let body: unknown = null;
  try { if (text.length <= 4_000_000) body = JSON.parse(text); } catch { /* answered below in plain words */ }
  if (!res.ok) throw new XRefused(refusal(res.status, res.headers, body, key, now), `status ${res.status}`);
  if (!body || typeof body !== "object") throw new XRefused(UNREADABLE, "unreadable");
  return body;
}

const Post = z.object({ id: z.string().regex(/^\d{1,19}$/), text: z.string(), author_id: z.string().optional(), created_at: z.string().optional(), lang: z.string().max(20).optional(),
  public_metrics: z.record(z.string(), z.number()).optional(), referenced_tweets: z.array(z.object({ type: z.string() })).optional() });
const User = z.object({ id: z.string(), username: z.string().regex(/^\w{1,15}$/), name: z.string().optional(), verified: z.boolean().optional() });
const Reply = z.object({ data: z.array(z.unknown()).optional(), includes: z.object({ users: z.array(z.unknown()).optional() }).optional() });
const KINDS: Record<string, string> = { replied_to: "reply", quoted: "quote", retweeted: "repost" };
/** The posts as a bot reads them: compact, times in the owner's zone, and each with its address on X. */
export function shapePosts(body: unknown) {
  const reply = Reply.safeParse(body);
  if (!reply.success) throw new XRefused(UNREADABLE, "unreadable");
  const users = new Map((reply.data.includes?.users ?? []).flatMap((u) => { const p = User.safeParse(u); return p.success ? [[p.data.id, p.data] as const] : []; }));
  const raw = reply.data.data ?? [];
  const posts = raw.flatMap((p) => { const r = Post.safeParse(p); return r.success ? [r.data] : []; }).map((p) => {
    const who = p.author_id ? users.get(p.author_id) : undefined, m = p.public_metrics ?? {}, kind = KINDS[p.referenced_tweets?.[0]?.type ?? ""];
    return {
      text: plain(p.text).slice(0, 1200), author: who?.name ? plain(who.name).slice(0, 100) : undefined, handle: who ? `@${who.username}` : undefined,
      ...(who?.verified ? { verified: true } : {}),
      when: p.created_at && !Number.isNaN(Date.parse(p.created_at)) ? formatLocal(p.created_at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : undefined,
      likes: m.like_count, reposts: m.retweet_count, replies: m.reply_count, views: m.impression_count, ...(kind ? { kind } : {}), lang: p.lang,
      address: who ? `https://x.com/${who.username}/status/${p.id}` : `https://x.com/i/web/status/${p.id}`,
    };
  });
  // X charges for what it sent, so every post it sent is counted, readable or not.
  return { posts, read: raw.length };
}

/* ---------------- the search, and the key check ---------------- */

const busy = new WeakSet<TurnCtx>();
const fault = (error: unknown, aborted: boolean) => error instanceof XRefused ? error : new XRefused(aborted ? STOPPED : "The X search could not finish. Try again later.", "failed");
export async function searchX(ctx: TurnCtx, input: unknown, deps: XDeps = {}, parent?: AbortSignal) {
  const parsed = X_SEARCH.safeParse(input);
  if (!parsed.success) throw new Error(`Please fix this and try again. ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ")}`);
  const r = parsed.data, clock = deps.now ?? (() => new Date()), now = clock();
  const hours = windowHours(r.recent), query = xQuery(r), count = r.count ?? 20, order = r.kind ?? "top";
  // "@name" is how X names an account. An email address still has letters before its @ and is refused as usual.
  const reason = privacyReason(`${r.query} ${(r.from ?? []).join(" ")}`.replace(/(^|[\s("'-])@(?=\w)/g, "$1"), (deps.known ?? privateWords)());
  if (reason) throw new Error(reason);
  const since = new Date(Math.max(now.getTime() - hours * HOUR, now.getTime() - 168 * HOUR + 5 * 60_000));
  const window = { searched: query, since: formatLocal(since, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }), order, times_in: zone() };
  if (ctx.test) {
    const a = xAllowance(now);
    return { sample: "Test run: these posts are made up. X was not asked, nothing was counted and nothing was charged.", set_up: hasXKey(), ...window, read: 0, allowance_left_today: a.left_today, daily_allowance: a.allowance,
      posts: [{ text: `A made-up post about ${r.query.slice(0, 80)}.`, author: "Fern Example", handle: "@fern_example", when: window.since, likes: 12, reposts: 3, replies: 2, views: 900, address: "https://x.com/fern_example/status/1000000000000000001" }] };
  }
  let key: string | undefined;
  try { key = deps.key ? deps.key() : getSecret<string>(X_SECRET); }
  catch { throw new Error("The X key could not be opened in the protected secrets store. Check Windows account access."); }
  if (!key) return { message: NO_X };
  const open = deps.open ?? (() => policy());
  if (!open()) throw new Error("The safety switch has stopped X searches.");
  if (busy.has(ctx)) throw new Error("Wait for the current X search to finish before starting another.");
  const hold = reserve(count, now);
  busy.add(ctx);
  const controller = new AbortController(), stop = () => controller.abort();
  parent?.addEventListener("abort", stop, { once: true }); if (parent?.aborted) stop();
  const timer = setTimeout(stop, deps.timeoutMs ?? 30_000), safety = setInterval(() => { if (!open()) stop(); }, 100);
  let read = 0, settled = false;
  const done = () => { if (!settled) { settled = true; settle(hold, read, clock()); } };
  try {
    const shaped = shapePosts(await ask(searchUrl(query, hold.took, order, since), key, controller.signal, deps.fetch ?? fetch, now));
    read = shaped.read; done();
    if (!open() || controller.signal.aborted) throw new XRefused("The safety switch or the time limit stopped this X search.", "stopped");
    noteOutsideRead(ctx, "WebSearch");
    audit("brain", "x.search", ctx.turn.job_id, { posts: read, asked: hold.took });
    const a = xAllowance(clock());
    return { ...window, posts: shaped.posts, read, allowance_left_today: a.left_today, daily_allowance: a.allowance,
      ...(hold.trimmed ? { trimmed: `Asked for ${count}; only ${hold.took} were left in today's allowance.` } : {}),
      ...(read ? {} : { note: "No posts matched. Try broader words or a longer window." }) };
  } catch (error) {
    const own = fault(error, controller.signal.aborted);
    try { audit("system", "x.failed", null, { why: own.why }); } catch { /* the log must never break a refusal */ }
    throw new Error(own.message);
  } finally { done(); busy.delete(ctx); clearTimeout(timer); clearInterval(safety); parent?.removeEventListener("abort", stop); }
}

/** One small search with a harmless public word, to say whether the saved key works. Its posts count like any others. */
export async function checkXKey(deps: XDeps = {}): Promise<{ ok: boolean; message: string }> {
  const clock = deps.now ?? (() => new Date());
  let key: string | undefined;
  try { key = deps.key ? deps.key() : getSecret<string>(X_SECRET); }
  catch { return { ok: false, message: "The X key could not be opened in the protected secrets store. Check Windows account access." }; }
  if (!key) return { ok: false, message: "No X key is saved yet. Type it in and save first." };
  if (!(deps.open ?? (() => policy()))()) return { ok: false, message: "The safety switch is on, so the key was not checked. Open it and try again." };
  let hold: Hold;
  try { hold = reserve(SMALLEST, clock()); } catch (error) { return { ok: false, message: (error as Error).message }; }
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 30_000);
  let read = 0;
  try {
    read = shapePosts(await ask(searchUrl("news", SMALLEST, "latest"), key, controller.signal, deps.fetch ?? fetch, clock())).read;
    return { ok: true, message: `The key works. X answered with ${read} posts, which count towards today's allowance.` };
  } catch (error) {
    const own = fault(error, controller.signal.aborted);
    try { audit("system", "x.failed", null, { why: own.why, check: true }); } catch { /* as above */ }
    return { ok: false, message: own.message };
  } finally { settle(hold, read, clock()); clearTimeout(timer); }
}
