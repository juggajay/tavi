import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { newTurnCtx } from "../../src/brain/turn.js";
import { updateSettings } from "../../src/store/settings.js";
import { db } from "../../src/store/db.js";
import { searchX, xAllowance, withX, type XDeps } from "../../src/x/service.js";
import { xAccountPosts } from "../../src/x/read.js";

globalThis.fetch = async () => { throw new Error("Real network forbidden"); };
updateSettings({ "time.zone": "Australia/Sydney", "x.daily_posts": 50 }, "local");
const page = (n: number) => ({ data: Array.from({ length: n }, (_, i) => ({ id: String(100 + i), text: "Made-up ferry news" })) });
const base: XDeps = { key: () => "made-up-key", open: () => true, known: () => ({ names: [], texts: [] }) };
const clearUsage = () => db.prepare("DELETE FROM settings WHERE key = 'x:used'").run();

await test("an account lookup crossing midnight cannot reopen the next day's allowance", async () => {
  let now = new Date("2026-12-03T12:59:59Z"), timelines = 0;
  const deps: XDeps = { ...base, now: () => now, fetch: async input => {
    if (String(input).includes("/users/by/username/")) {
      now = new Date("2026-12-03T13:00:01Z");
      await searchX(newTurnCtx(), { query: "ferry news", count: 50 }, { ...deps, fetch: async () => Response.json(page(50)) });
      assert.equal(xAllowance(now).read_today, 50);
      return Response.json({ data: { id: "42", username: "fern_example", name: "Made-up Fern" } });
    }
    timelines++;
    return Response.json(page(10));
  } };
  await assert.rejects(xAccountPosts(newTurnCtx(), { handle: "fern_example" }, deps), /allowance is used up/);
  assert.equal(timelines, 0);
  assert.equal(xAllowance(now).read_today, 50);
});

await test("an older clock cannot overwrite saved newer-day usage", async () => {
  const newer = new Date("2026-12-05T01:00:00Z"), older = new Date("2026-12-04T01:00:00Z");
  clearUsage();
  await searchX(newTurnCtx(), { query: "ferry news", count: 50 }, { ...base, now: () => newer, fetch: async () => Response.json(page(50)) });
  let sent = 0;
  await assert.rejects(withX(newTurnCtx(), { ...base, now: () => older, fetch: async () => { sent++; return Response.json(page(10)); } }, undefined, "x.test", async x => x.get(() => "https://api.x.com/2/tweets/search/recent", 10)), /allowance|clock|day/);
  assert.equal(sent, 0);
  assert.equal(xAllowance(newer).read_today, 50);
});

await test("error-only X replies refuse plainly while empty and partial results stay usable", async () => {
  clearUsage();
  const deps = (body: unknown): XDeps => ({ ...base, now: () => new Date("2026-12-06T02:00:00Z"), fetch: async () => Response.json(body) });
  const errors = [{ title: "Resource Unavailable", detail: "Made-up failed search" }];
  for (const body of [{ errors }, { errors, data: [] }]) {
    await assert.rejects(searchX(newTurnCtx(), { query: "ferry news" }, deps(body)), /X could not do this search/);
    assert.equal(xAllowance(deps(body).now!()).read_today, 0);
  }
  const empty = await searchX(newTurnCtx(), { query: "ferry news" }, deps({ meta: { result_count: 0 } }));
  assert.ok("posts" in empty && empty.posts.length === 0 && "note" in empty && empty.note?.includes("No posts matched"));
  const partial = await searchX(newTurnCtx(), { query: "ferry news" }, deps({ ...page(1), errors }));
  assert.ok("posts" in partial && partial.posts.length === 1 && partial.read === 1);
});
