// Opening one post on X, and reading one account's own posts, through X's own service with the owner's key. The key,
// the allowance, the safety switch and the plain-word refusals are shared with the search (src/x/service.ts).
import { z } from "zod";
import type { TurnCtx } from "../brain/turn.js";
import { localDay, zone } from "../time.js";
import { xPost } from "./address.js";
import {
  API, AUTHORS, HOUR, LONG_FIELDS, SMALLEST, USER_READ, UNREADABLE, XRefused, allowanceNow, dayWindow, handle, hasXKey, parseInput, postAddress, postsIn,
  readPosts, readUser, refusePrivate, shapePost, shapePosts, timeParam, when, withX, xAllowance, xDay, type XCall, type XDeps, type XPost, type XUser,
} from "./service.js";

export const X_READ = z.object({
  address: z.string().trim().min(1).max(300).describe("The post's address on X (x.com/…/status/… or twitter.com/…/status/…), or its number alone."),
  with_thread: z.boolean().optional().describe("Also read up to ten earlier posts the same account made in the same thread. Only for posts from the last seven days. Default false."),
}).strict();
export const X_ACCOUNT = z.object({
  handle: handle.describe("The account's handle, such as @lantern_brief."),
  count: z.number().int().min(5).max(50).optional().describe("Most posts to read, 5 to 50. Default 10. Each one read costs the owner money."),
  include_replies: z.boolean().optional().describe("Also include its replies to other posts. Left out unless asked."),
  include_reposts: z.boolean().optional().describe("Also include its reposts of other accounts' posts. Left out unless asked."),
  since: xDay.optional().describe("Only posts from this day on, YYYY-MM-DD in the owner's time zone."),
  until: xDay.optional().describe("Only posts up to the end of this day, YYYY-MM-DD."),
}).strict();

const NOT_POST = "That is not an X post address. Give an address like https://x.com/<handle>/status/<number>, or the post's number alone.";
const GONE = "X says that post is not there: it was deleted, its account is protected or suspended, or the address is wrong.";
const RELATION: Record<string, string> = { replied_to: "the post it replies to", quoted: "the post it quotes", retweeted: "the post it reposts" };
const MAIN = 8000, OTHER = 2000; // letters of text: the post asked for in full, the others for context

/** X answers a post or an account it cannot show with a list of errors in place of data, even with status 200. */
function missing(body: unknown, what: "post" | "account", name = "") {
  const b = body as { data?: unknown; errors?: unknown };
  if (b.data) return;
  const errors = Array.isArray(b.errors) ? b.errors as Record<string, unknown>[] : [];
  if (!errors.length) throw new XRefused(UNREADABLE, "unreadable");
  const said = errors.map((e) => `${e?.type ?? ""} ${e?.title ?? ""} ${e?.detail ?? ""}`).join(" ");
  const protectedWords = /not-authorized|authori[sz]ation|protected/i.test(said), suspended = /suspend/i.test(said);
  if (what === "post") throw new XRefused(protectedWords ? "That post is from a protected account: only people the account approves can see it, so it cannot be read."
    : suspended ? "That post's account is suspended, so X will not show it." : "X says that post is not there: it was deleted, or the address is wrong.", "not shown");
  throw new XRefused(suspended ? `X says @${name} is suspended, so its posts cannot be read.` : `X has no account @${name}. Check the spelling; it may also have been renamed or deactivated.`, "not shown");
}

/* ---------------- one post ---------------- */

const lookupUrl = (id: string, related: boolean) => `${API}/tweets/${id}?tweet.fields=${LONG_FIELDS},conversation_id`
  + `&expansions=author_id${related ? ",referenced_tweets.id,referenced_tweets.id.author_id" : ""}&${AUTHORS}`;
const threadUrl = (conversation: string, name: string, before: string) => `${API}/tweets/search/recent?query=${encodeURIComponent(`conversation_id:${conversation} from:${name}`)}`
  + `&max_results=${SMALLEST}&sort_order=recency&until_id=${before}&tweet.fields=${LONG_FIELDS}&expansions=author_id&${AUTHORS}`;

/** The earlier posts the same account made in this post's thread, oldest first. X finds a thread by its conversation
 *  number, and only within its seven-day search, so older threads are said plainly rather than guessed at. */
type Thread = { earlier_in_thread?: ReturnType<typeof shapePost>[]; thread_starts_at?: string; thread_note?: string };
async function earlier(x: XCall, post: XPost, who: XUser | undefined, have: Set<string>, deps: XDeps): Promise<{ out: Thread; read: number }> {
  const cid = post.conversation_id, say = (thread_note: string, out: Thread = {}) => ({ out: { ...out, thread_note }, read: 0 });
  if (!cid) return say("X did not say which thread this post belongs to.");
  if (cid === post.id) return say("This post starts its thread, so there are no earlier posts in it.");
  const first = have.has(cid) ? {} : { thread_starts_at: postAddress(cid) };
  if (!who) return say("X did not say who wrote this post, so its thread could not be searched.", first);
  const at = Date.parse(post.created_at ?? "");
  if (!(at > x.now.getTime() - 168 * HOUR + 5 * 60_000)) return say("Earlier posts in a thread can be found only for posts from the last seven days. Open the post it replies to with read_x_post to go back one post at a time.", first);
  if (xAllowance(x.now).left_today < SMALLEST) return say(`The thread was not read: fewer than ${SMALLEST} posts are left in today's allowance.`, first);
  try { refusePrivate(who.username, deps); } catch (error) { return say(`The thread was not read. ${(error as Error).message}`, first); }
  const got = await x.get(() => threadUrl(cid, who.username, post.id), SMALLEST);
  const { main, users } = readPosts(got.body);
  const found = main.filter((p) => !have.has(p.id)).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1));
  // X's thread search may or may not include the thread's first post; when it does not, its address is given instead.
  const starts = main.some((p) => p.id === cid) ? {} : first;
  return { out: { earlier_in_thread: found.map((p) => shapePost(p, users, OTHER)), ...starts }, read: got.read };
}

export async function readXPost(ctx: TurnCtx, input: unknown, deps: XDeps = {}, parent?: AbortSignal) {
  const r = parseInput(X_READ, input), post = xPost(r.address);
  if (!post) throw new Error(NOT_POST);
  // Only the post's number is sent to X, but an address that names a private person's account is refused all the same.
  if (post.handle) refusePrivate(post.handle, deps);
  if (ctx.test) {
    const a = xAllowance((deps.now ?? (() => new Date()))());
    return { sample: "Test run: this post is made up. X was not asked, nothing was counted and nothing was charged.", set_up: hasXKey(), read: 0, allowance_left_today: a.left_today, daily_allowance: a.allowance, times_in: zone(),
      post: { text: "A made-up post that quotes another.", author: "Fern Example", handle: "@fern_example", when: "Thu 3 Dec, 9:00 am", address: postAddress(post.id, { id: "1", username: post.handle ?? "fern_example" }) },
      related: [{ relation: "the post it quotes", text: "The made-up post it quotes.", author: "Moss News", handle: "@moss_news", address: "https://x.com/moss_news/status/1000000000000000002" }] };
  }
  return withX(ctx, deps, parent, "x.read", async (x) => {
    // The post with its author, and in the same request the post it replies to, quotes or reposts with that post's
    // author. With fewer than three posts left in the allowance, only the post itself is asked for.
    const got = await x.get((took) => lookupUrl(post.id, took >= 3), 3, 1, { notFound: GONE, why: "this needs at least one" });
    missing(got.body, "post");
    const { main: [found], related, users } = readPosts(got.body);
    if (!found) throw new XRefused(UNREADABLE, "unreadable");
    const who = found.author_id ? users.get(found.author_id) : undefined;
    const how = new Map((found.referenced_tweets ?? []).flatMap((t) => t.id ? [[t.id, RELATION[t.type] ?? "related"] as const] : []));
    const thread = r.with_thread ? await earlier(x, found, who, new Set([found.id, ...related.map((p) => p.id)]), deps) : { out: {}, read: 0 };
    return { post: shapePost(found, users, MAIN), related: related.map((p) => ({ relation: how.get(p.id) ?? "related", ...shapePost(p, users, OTHER) })),
      ...thread.out, read: got.read + thread.read, ...allowanceNow(x), times_in: zone(),
      ...(got.took < 3 ? { trimmed: "Only the post itself was read: today's allowance has fewer than three posts left, so the post it quotes or replies to was left out." } : {}) };
  });
}

/* ---------------- one account's posts ---------------- */

// An account's number, kept for the owner's day so asking again does not look it up (and pay for it) again.
const accounts = new Map<string, { day: string; user: XUser }>();
const userUrl = (name: string) => `${API}/users/by/username/${name}?user.fields=name,username,verified,protected`;
const timelineUrl = (id: string, max: number, exclude: string[], start?: Date, end?: Date) => `${API}/users/${id}/tweets?max_results=${max}`
  + `${exclude.length ? `&exclude=${exclude.join(",")}` : ""}${timeParam("start_time", start)}${timeParam("end_time", end)}&tweet.fields=${LONG_FIELDS}`;

export async function xAccountPosts(ctx: TurnCtx, input: unknown, deps: XDeps = {}, parent?: AbortSignal) {
  const r = parseInput(X_ACCOUNT, input), name = r.handle.replace(/^@/, ""), now = (deps.now ?? (() => new Date()))();
  if (r.until && !r.since) throw new Error("Give since as well as until: the first and last days to read.");
  // X's account timeline accepts times from 6 November 2010 on.
  const w = r.since ? dayWindow(r.since, r.until, now, "2010-11-06") : { start: undefined, end: undefined };
  refusePrivate(name, deps);
  const count = r.count ?? 10, exclude = [...(r.include_replies ? [] : ["replies"]), ...(r.include_reposts ? [] : ["retweets"])];
  const window = { ...(w.start ? { since: when(w.start) } : {}), ...(w.end ? { until: when(w.end) } : {}) };
  if (ctx.test) {
    const a = xAllowance(now);
    return { sample: "Test run: these posts are made up. X was not asked, nothing was counted and nothing was charged.", set_up: hasXKey(), account: { name: "Fern Example", handle: `@${name}`, address: `https://x.com/${name}` },
      read: 0, allowance_left_today: a.left_today, daily_allowance: a.allowance, times_in: zone(),
      posts: [{ text: "A made-up post from this account.", when: "Thu 3 Dec, 9:00 am", likes: 4, address: `https://x.com/${name}/status/1000000000000000003` }] };
  }
  return withX(ctx, deps, parent, "x.account", async (x) => {
    const kept = accounts.get(name.toLowerCase());
    let user = kept?.day === localDay(x.now) ? kept.user : undefined;
    if (!user) {
      // Looking an account up is charged as a user read, twice a post, so it counts as two. It is refused unless the
      // posts can follow: two for the account and X's five at the least.
      const got = await x.get(() => userUrl(name), USER_READ, USER_READ + 5, { counted: (b) => postsIn(b) ? USER_READ : 0, why: `reading an account needs at least ${USER_READ + 5}: ${USER_READ} for the account and 5 posts` });
      missing(got.body, "account", name);
      user = readUser((got.body as { data?: unknown }).data);
      if (!user) throw new XRefused(UNREADABLE, "unreadable");
      accounts.set(name.toLowerCase(), { day: localDay(x.now), user });
    }
    const account = { name: user.name, handle: `@${user.username}`, ...(user.verified ? { verified: true } : {}), address: `https://x.com/${user.username}` };
    if (user.protected) throw new XRefused(`@${user.username} keeps its posts protected: only people it approves can see them, so they cannot be read.`, "protected");
    const got = await x.get((took) => timelineUrl(user.id, took, exclude, w.start, w.end), count, 5, { why: "X's smallest page of an account's posts is 5" });
    const shaped = shapePosts(got.body, user, OTHER);
    return { account, ...window, posts: shaped.posts, read: got.read, ...allowanceNow(x), times_in: zone(),
      ...(got.trimmed ? { trimmed: `Asked for ${count}; only ${got.took} were left in today's allowance.` } : {}),
      ...(got.read ? {} : { note: "No posts in that time. X keeps an account's 3,200 most recent posts here; for older ones use search_x with from: and since." }) };
  });
}
