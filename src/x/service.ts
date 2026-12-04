// X through X's own service (X API v2), paid for with the owner's own key: the search is here, and src/x/read.ts opens
// one post and reads one account's posts with the same key, allowance and checks.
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
import { addDays, atLocal, formatLocal, localDay, zone } from "../time.js";

export const X_SECRET = "x.search";
/** US dollars for each post read, from X's price list (docs.x.com/x-api/getting-started/pricing), read December 2026. */
export const X_PRICE = 0.005;
/** An account looked up on its own counts as two posts: the same price list charges "User: Read" at $0.010 a resource,
 *  twice a post. The authors that come with posts are not counted: X does not say whether it charges for them. */
export const USER_READ = 2;
export const API = "https://api.x.com/2";
const USED = "x:used";
const NO_OLDER_DAY = "x:no_archive"; // the local day X refused this key its full-archive search
export const SMALLEST = 10; // X never returns a smaller search page than this
export const HOUR = 3_600_000;
export const FIELDS = "created_at,public_metrics,author_id,lang,referenced_tweets";
/** The same, with the whole text of a long post: X sends only its first part as text unless note_tweet is asked for. */
export const LONG_FIELDS = `${FIELDS},note_tweet`;
export const AUTHORS = "user.fields=username,name,verified";
export const NO_X = "X search is not set up. The owner can add an X key himself in File and travel settings on the PC: open it with x_search_settings. Never ask for the key in the conversation.";
export const NO_OLDER = "This X account cannot search further back than seven days: X refused its full-archive search today. Search within the last seven days instead, or say plainly that older posts cannot be searched with this key.";

// The running app says whether the safety switch is open. Until it has, nothing is sent.
let policy = () => false;
export function installXPolicy(open: () => boolean) { const old = policy; policy = open; return () => { policy = old; }; }
export type XDeps = { fetch?: typeof fetch; key?: () => string | undefined; open?: () => boolean; known?: () => PrivateWords; now?: () => Date; timeoutMs?: number; gapMs?: number };

export const handle = z.string().trim().regex(/^@?\w{1,15}$/, "an X handle: up to 15 letters, numbers or _");
const real = (s: string) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s); };
export const xDay = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "a date as YYYY-MM-DD").refine(real, "a real date as YYYY-MM-DD");
export const X_SEARCH = z.object({
  query: z.string().trim().min(2).max(400).describe('Public words and X search operators: "exact phrase", OR in capitals, -word, from:handle, lang:en, has:links, #tag.'),
  recent: z.string().trim().regex(/^\d{1,3}\s*(?:h|hrs?|hours?|d|days?)$/i, 'how far back, such as "6 hours" or "2 days"').optional().describe('How far back to look, from "1 hour" to "7 days". Default "24 hours". Leave it out when giving since.'),
  since: xDay.optional().describe("First day to search, YYYY-MM-DD in the owner's time zone. Use since (with until if needed) instead of recent to look further back than seven days."),
  until: xDay.optional().describe("Last day to search, YYYY-MM-DD. Needs since. Left out, the search runs up to now."),
  count: z.number().int().min(10).max(50).optional().describe("Most posts to read, 10 to 50. Default 20. Each one read costs the owner money."),
  kind: z.enum(["top", "latest"]).optional().describe('"top" for the most relevant posts (the default) or "latest" for the newest first.'),
  from: z.array(handle).max(10).optional().describe("Only posts by these accounts: up to 10 handles."),
  include_reposts: z.boolean().optional().describe("Also include reposts. Left out unless asked."),
  include_replies: z.boolean().optional().describe("Also include replies. Left out unless asked."),
}).strict();
export type XSearch = z.infer<typeof X_SEARCH>;

export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error(`Please fix this and try again. ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ")}`);
  return parsed.data;
}
/** Words a request sends to X, checked as the web search checks its words. "@name" is how X names an account, so the
 *  @ is taken off and the name is checked; an email address still has letters before its @ and is refused as usual. */
export function refusePrivate(words: string, deps: XDeps) {
  const reason = privacyReason(words.replace(/(^|[\s("'-])@(?=\w)/g, "$1"), (deps.known ?? privateWords)());
  if (reason) throw new Error(reason);
}

export function windowHours(recent = "24 hours") {
  const m = /^(\d{1,3})\s*([hd])/i.exec(recent.trim());
  const hours = m ? Number(m[1]) * (m[2].toLowerCase() === "d" ? 24 : 1) : NaN;
  if (!(hours >= 1 && hours <= 168)) throw new Error('Choose recent from "1 hour" to "7 days". To look further back than seven days, use since and until instead.');
  return hours;
}
/** Whole local days, since to until, as the times X is sent. An end that is not yet past is left out: X searches up to
 *  now by default, and refuses an end time too close to the moment of asking. */
export function dayWindow(since: string, until: string | undefined, now: Date, earliest: string) {
  if (until && until < since) throw new Error("until is before since. Put the earlier day in since.");
  if (since < earliest) throw new Error(`X goes back only to ${earliest} here. Choose a later since.`);
  const start = atLocal(since, 0, 0), end = until ? atLocal(addDays(until, 1), 0, 0) : undefined;
  if (start.getTime() > now.getTime()) throw new Error("since is still to come. Choose a day up to today.");
  return { start, end: end && end.getTime() < now.getTime() - 60_000 ? end : undefined };
}
/** What the search covers: back from now with recent, or whole days with since and until. Further back than X's seven
 *  days (kept five minutes inside, as X wants a start within them) needs its full-archive search. */
export function searchWindow(r: Pick<XSearch, "recent" | "since" | "until">, now: Date) {
  const week = now.getTime() - 168 * HOUR + 5 * 60_000;
  if (r.recent && (r.since || r.until)) throw new Error("Use either recent, or since and until, not both.");
  if (!r.since) {
    if (r.until) throw new Error("Give since as well as until: the first and last days to search.");
    return { start: new Date(Math.max(now.getTime() - windowHours(r.recent) * HOUR, week)), end: undefined, archive: false };
  }
  const w = dayWindow(r.since, r.until, now, "2006-03-01");
  return { ...w, archive: w.start.getTime() < week };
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
export const stamp = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, "Z");
export const timeParam = (name: string, at?: Date) => at ? `&${name}=${encodeURIComponent(stamp(at))}` : "";
export function searchUrl(query: string, max: number, order: "top" | "latest", since?: Date, until?: Date, archive = false) {
  return `${API}/tweets/search/${archive ? "all" : "recent"}?query=${encodeURIComponent(query)}&max_results=${max}&sort_order=${order === "latest" ? "recency" : "relevancy"}`
    + `${timeParam("start_time", since)}${timeParam("end_time", until)}&tweet.fields=${FIELDS}&expansions=author_id&${AUTHORS}`;
}

/* ---------------- the daily allowance ---------------- */

type Used = { day: string; posts: number };
type Hold = { day: string; took: number; trimmed: boolean };
const setting = (key: string) => (db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as { value: string } | undefined)?.value;
const keep = (key: string, value: string) => db.prepare("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
function usedOn(now: Date, includeNewer = false): Used {
  const day = localDay(now);
  try {
    const saved = JSON.parse(setting(USED) ?? "null") as Used | null;
    if (saved && (saved.day === day || includeNewer && saved.day > day) && Number.isInteger(saved.posts) && saved.posts >= 0) return saved;
  } catch { /* only this file writes it; an unreadable count is a new day's */ }
  return { day, posts: 0 };
}
const saveUsed = (u: Used) => keep(USED, JSON.stringify(u));
export function xAllowance(now = new Date()) {
  const allowance = getSettings()["x.daily_posts"], read = usedOn(now).posts;
  return { allowance, read_today: read, left_today: Math.max(0, allowance - read) };
}
export const hasXKey = () => !!db.prepare("SELECT 1 FROM secrets WHERE name = ?").get(X_SECRET);
/** Hold back the posts before asking X, so two requests at once cannot pass the allowance between them. Fewer than
 *  `least` left is a refusal, with `why` saying what the least is for. */
function reserve(want: number, now: Date, least = SMALLEST, why = `X's smallest search is ${SMALLEST} posts`): Hold {
  if (usedOn(now, true).day > localDay(now)) throw new XRefused("The clock is behind the saved X usage day. Check the clock and try again.", "clock");
  const a = xAllowance(now);
  if (a.left_today < Math.max(1, least)) throw new XRefused(`Today's X allowance is used up: ${a.read_today} of ${a.allowance} posts read${a.left_today ? `, and ${why}` : ""}. It starts again at midnight, ${zone()} time. The owner can change the allowance in File and travel settings on the PC.`, "allowance");
  const took = Math.min(want, a.left_today), day = localDay(now);
  saveUsed({ day, posts: a.read_today + took });
  return { day, took, trimmed: took < want };
}
/** Count what X actually returned in place of what was held back. A hold from a day that has ended is left alone. */
function settle(hold: Hold, read: number, now: Date) {
  const u = usedOn(now, true);
  if (u.day === hold.day) saveUsed({ day: u.day, posts: Math.max(0, u.posts - hold.took + read) });
}

/* ---------------- full-archive search: allowed or not, remembered for the day ---------------- */

/** Whether X refused this key its full-archive search earlier today. Forgotten the next local day or when the key changes. */
export function olderRefused(now = new Date()) {
  try { return (JSON.parse(setting(NO_OLDER_DAY) ?? "null") as { day?: string } | null)?.day === localDay(now); } catch { return false; }
}
const refuseOlder = (now: Date) => keep(NO_OLDER_DAY, JSON.stringify({ day: localDay(now) }));
export const forgetOlderRefusal = () => { db.prepare("DELETE FROM settings WHERE key = ?").run(NO_OLDER_DAY); };
// X allows one full-archive search a second for each app, so such searches take turns a little over a second apart.
let archiveNext = 0;
async function archiveTurn(signal: AbortSignal, gapMs = 1100) {
  const at = Math.max(Date.now(), archiveNext);
  archiveNext = at + gapMs;
  if (at <= Date.now()) return;
  await new Promise<void>((done, fail) => {
    const timer = setTimeout(done, at - Date.now());
    signal.addEventListener("abort", () => { clearTimeout(timer); fail(new XRefused(STOPPED, "stopped")); }, { once: true });
  });
}

/* ---------------- asking X, and its answers in plain words ---------------- */

export class XRefused extends Error { constructor(message: string, readonly why: string, readonly status = 0) { super(message); } }
const STOPPED = "The X search took too long or was stopped. Try again later.";
export const UNREADABLE = "X's reply could not be read. Try again later.";
const scrub = (text: string, key: string) => key ? text.split(key).join("[hidden]") : text;
export const plain = (text: string) => text.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/[\x00-\x09\x0b-\x1f\x7f]+/g, " ").trim();
const whenLocal = (at: Date, now: Date) => formatLocal(at, localDay(at) === localDay(now) ? { hour: "numeric", minute: "2-digit" } : { weekday: "long", hour: "numeric", minute: "2-digit" });
const PARTS: [string, string][] = [["query", "the search words"], ["start_time", "the time window"], ["end_time", "the time window"], ["max_results", "the number of posts"], ["sort_order", "the order"],
  ["id", "the post number"], ["ids", "the post number"], ["username", "the account name"], ["until_id", "the thread search"], ["exclude", "the reply and repost choice"]];

/** X's own words are never passed on whole: only which part it refused and its short reason, cleaned and cut. */
export function refusal(status: number, headers: Headers, body: unknown, key = "", now = new Date(), notFound?: string): string {
  if (status === 401) return "X did not accept the key. Check it and type it again in File and travel settings on the PC.";
  if (status === 403) return "X would not let this key search. Check that it is the bearer key of an X app that may use recent search, and that the X developer account is in good standing.";
  if (status === 402) return "X says the account has no credit left. Credit is added in X's developer console.";
  if (status === 404 && notFound) return notFound;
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
    const part = PARTS.find(([name]) => named.has(name))?.[1] ?? "this search";
    const said = [...errors.map((e) => e?.message), b.detail].find((s): s is string => typeof s === "string" && !!s.trim());
    const reason = said ? scrub(plain(said), key).replace(/\s+/g, " ").slice(0, 200) : "";
    return `X did not accept ${part}${reason ? ` (X said: "${reason}")` : ""}. Check the quotes, brackets, OR and operators, then try once more with simpler words.`;
  }
  return status >= 500 ? "X is not answering properly just now. Try again later." : "X could not do this search just now. Try again later.";
}

async function ask(url: string, key: string, signal: AbortSignal, f: typeof fetch, now: Date, notFound?: string): Promise<unknown> {
  let res: Response, text: string;
  try {
    res = await f(url, { headers: { Authorization: `Bearer ${key}`, Accept: "application/json", "User-Agent": "Tavi personal assistant" }, redirect: "error", signal });
    text = await res.text();
  } catch { throw new XRefused(signal.aborted ? STOPPED : "X is not answering just now. Try again later.", signal.aborted ? "stopped" : "unreachable"); }
  let body: unknown = null;
  try { if (text.length <= 4_000_000) body = JSON.parse(text); } catch { /* answered below in plain words */ }
  if (!res.ok) throw new XRefused(refusal(res.status, res.headers, body, key, now, notFound), `status ${res.status}`, res.status);
  if (!body || typeof body !== "object") throw new XRefused(UNREADABLE, "unreadable");
  return body;
}

/** How many posts X sent: the answer's own and the related posts it included. X charges for each one. */
export function postsIn(body: unknown) {
  const b = (body && typeof body === "object" ? body : {}) as { data?: unknown; includes?: unknown };
  const inc = (b.includes && typeof b.includes === "object" ? b.includes : {}) as { tweets?: unknown; posts?: unknown };
  const many = (v: unknown) => Array.isArray(v) ? v.length : 0;
  return (Array.isArray(b.data) ? b.data.length : b.data && typeof b.data === "object" ? 1 : 0) + many(inc.tweets) + many(inc.posts);
}

const Post = z.object({ id: z.string().regex(/^\d{1,19}$/), text: z.string(), author_id: z.string().optional(), created_at: z.string().optional(), lang: z.string().max(20).optional(),
  public_metrics: z.record(z.string(), z.number()).optional(), referenced_tweets: z.array(z.object({ type: z.string(), id: z.string().optional() })).optional(),
  conversation_id: z.string().regex(/^\d{1,19}$/).optional(), note_tweet: z.object({ text: z.string() }).optional() });
const User = z.object({ id: z.string().regex(/^\d{1,19}$/), username: z.string().regex(/^\w{1,15}$/), name: z.string().optional(), verified: z.boolean().optional(), protected: z.boolean().optional() });
const Reply = z.object({ data: z.union([z.array(z.unknown()), z.record(z.string(), z.unknown())]).optional(), errors: z.array(z.unknown()).optional(),
  includes: z.object({ users: z.array(z.unknown()).optional(), tweets: z.array(z.unknown()).optional(), posts: z.array(z.unknown()).optional() }).optional() });
export type XPost = z.infer<typeof Post>;
export type XUser = z.infer<typeof User>;
export const readUser = (u: unknown) => { const p = User.safeParse(u); return p.success ? p.data : undefined; };
const KINDS: Record<string, string> = { replied_to: "reply", quoted: "quote", retweeted: "repost" };
export const postAddress = (id: string, who?: XUser) => who ? `https://x.com/${who.username}/status/${id}` : `https://x.com/i/web/status/${id}`;
const posts = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).flatMap((p) => { const r = Post.safeParse(p); return r.success ? [r.data] : []; });

/** The answer's posts, the related posts X included, and their authors. `author` stands in for posts X sent without one. */
export function readPosts(body: unknown, author?: XUser) {
  const reply = Reply.safeParse(body);
  if (!reply.success) throw new XRefused(UNREADABLE, "unreadable");
  const main = posts(reply.data.data);
  if (reply.data.errors?.length && !main.length) throw new XRefused("X could not do this search just now. Try again later.", "errors");
  const users = new Map((reply.data.includes?.users ?? []).flatMap((u) => { const p = readUser(u); return p ? [[p.id, p] as const] : []; }));
  if (author) users.set(author.id, author);
  const inc = reply.data.includes;
  return { main, related: posts([...(inc?.tweets ?? []), ...(inc?.posts ?? [])]), users };
}
/** One post as a bot reads it: compact, its time in the owner's zone, its address on X, and its whole text if X sent it. */
export function shapePost(p: XPost, users: Map<string, XUser>, limit = 1200, author?: XUser) {
  const who = (p.author_id ? users.get(p.author_id) : undefined) ?? author, m = p.public_metrics ?? {}, kind = KINDS[p.referenced_tweets?.[0]?.type ?? ""];
  const text = plain(p.note_tweet?.text ?? p.text);
  return {
    text: text.slice(0, limit), ...(text.length > limit ? { cut: true } : {}), author: who?.name ? plain(who.name).slice(0, 100) : undefined, handle: who ? `@${who.username}` : undefined,
    ...(who?.verified ? { verified: true } : {}),
    when: p.created_at && !Number.isNaN(Date.parse(p.created_at)) ? formatLocal(p.created_at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : undefined,
    likes: m.like_count, reposts: m.retweet_count, replies: m.reply_count, views: m.impression_count, ...(kind ? { kind } : {}), lang: p.lang,
    address: postAddress(p.id, who),
  };
}
/** A list of posts as a bot reads them. Every post X sent is counted, readable or not: X charged for it. */
export function shapePosts(body: unknown, author?: XUser, limit = 1200) {
  const { main, users } = readPosts(body, author);
  return { posts: main.map((p) => shapePost(p, users, limit, author)), read: postsIn(body) };
}

/* ---------------- one turn's use of X ---------------- */

export type XCall = {
  now: Date; clock: () => Date; signal: AbortSignal;
  /** Ask X once. `want` posts are held back first (fewer than `least` left is a refusal, `why` says why) and replaced by
   *  what X sent, as `counted` reckons it. `url` is told how many were held. */
  get: (url: (took: number) => string, want: number, least?: number, opts?: { counted?: (body: unknown) => number; notFound?: string; why?: string }) => Promise<{ body: unknown; read: number; took: number; trimmed: boolean }>;
};
const busy = new WeakSet<TurnCtx>();
const fault = (error: unknown, aborted: boolean) => error instanceof XRefused ? error : new XRefused(aborted ? STOPPED : "The X search could not finish. Try again later.", "failed");
/** Everything the X tools share: the key read straight from the secrets store, the safety switch, one X request at a
 *  time per turn, the turn's end and a time limit stopping it, the allowance, and every failure said plainly. */
export async function withX<T extends object>(ctx: TurnCtx, deps: XDeps, parent: AbortSignal | undefined, event: string, work: (x: XCall) => Promise<T>): Promise<T | { message: string }> {
  const clock = deps.now ?? (() => new Date()), now = clock();
  let key: string | undefined;
  try { key = deps.key ? deps.key() : getSecret<string>(X_SECRET); }
  catch { throw new Error("The X key could not be opened in the protected secrets store. Check Windows account access."); }
  if (!key) return { message: NO_X };
  const secret = key, open = deps.open ?? (() => policy());
  if (!open()) throw new Error("The safety switch has stopped X searches.");
  if (busy.has(ctx)) throw new Error("Wait for the current X search to finish before starting another.");
  busy.add(ctx);
  const controller = new AbortController(), stop = () => controller.abort();
  parent?.addEventListener("abort", stop, { once: true }); if (parent?.aborted) stop();
  const timer = setTimeout(stop, deps.timeoutMs ?? 30_000), safety = setInterval(() => { if (!open()) stop(); }, 100);
  let total = 0, calls = 0;
  const get: XCall["get"] = async (url, want, least = SMALLEST, opts = {}) => {
    const requestedAt = clock(), hold = reserve(want, requestedAt, least, opts.why);
    let read = 0;
    try {
      calls++;
      const body = await ask(url(hold.took), secret, controller.signal, deps.fetch ?? fetch, requestedAt, opts.notFound);
      read = (opts.counted ?? postsIn)(body); total += read;
      return { body, read, took: hold.took, trimmed: hold.trimmed };
    } finally { settle(hold, read, clock()); }
  };
  try {
    const result = await work({ now, clock, signal: controller.signal, get });
    if (!open() || controller.signal.aborted) throw new XRefused("The safety switch or the time limit stopped this X search.", "stopped");
    noteOutsideRead(ctx, "WebSearch");
    audit("brain", event, ctx.turn.job_id, { posts: total, calls });
    return result;
  } catch (error) {
    const own = fault(error, controller.signal.aborted);
    try { audit("system", "x.failed", null, { why: own.why }); } catch { /* the log must never break a refusal */ }
    throw new Error(own.message);
  } finally { busy.delete(ctx); clearTimeout(timer); clearInterval(safety); parent?.removeEventListener("abort", stop); }
}
export const allowanceNow = (x: XCall) => { const a = xAllowance(x.clock()); return { allowance_left_today: a.left_today, daily_allowance: a.allowance }; };
export const when = (at: Date) => formatLocal(at, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/* ---------------- the search ---------------- */

export async function searchX(ctx: TurnCtx, input: unknown, deps: XDeps = {}, parent?: AbortSignal) {
  const r = parseInput(X_SEARCH, input), now = (deps.now ?? (() => new Date()))();
  const w = searchWindow(r, now), query = xQuery(r), count = r.count ?? 20, order = r.kind ?? "top";
  refusePrivate(`${r.query} ${(r.from ?? []).join(" ")}`, deps);
  const window = { searched: query, since: when(w.start), ...(w.end ? { until: when(w.end) } : {}), ...(w.archive ? { older_than_a_week: true } : {}), order, times_in: zone() };
  if (ctx.test) {
    const a = xAllowance(now);
    return { sample: "Test run: these posts are made up. X was not asked, nothing was counted and nothing was charged.", set_up: hasXKey(), ...window, read: 0, allowance_left_today: a.left_today, daily_allowance: a.allowance,
      posts: [{ text: `A made-up post about ${r.query.slice(0, 80)}.`, author: "Fern Example", handle: "@fern_example", when: window.since, likes: 12, reposts: 3, replies: 2, views: 900, address: "https://x.com/fern_example/status/1000000000000000001" }] };
  }
  return withX(ctx, deps, parent, "x.search", async (x) => {
    if (w.archive && olderRefused(x.now)) throw new XRefused(NO_OLDER, "no archive");
    if (w.archive) await archiveTurn(x.signal, deps.gapMs);
    let got: Awaited<ReturnType<XCall["get"]>>;
    try { got = await x.get((took) => searchUrl(query, took, order, w.start, w.end, w.archive), count); }
    catch (error) {
      // X answers 403 when an app may not use full-archive search. It is remembered for the day, so no bot waits on it again.
      if (w.archive && error instanceof XRefused && error.status === 403) { refuseOlder(x.now); throw new XRefused(NO_OLDER, "no archive"); }
      throw error;
    }
    const shaped = shapePosts(got.body);
    return { ...window, posts: shaped.posts, read: got.read, ...allowanceNow(x),
      ...(got.trimmed ? { trimmed: `Asked for ${count}; only ${got.took} were left in today's allowance.` } : {}),
      ...(got.read ? {} : { note: "No posts matched. Try broader words or a longer window." }) };
  });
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
