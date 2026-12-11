// pc_send_screenshot against the made-up screen helper and the small stand-in for the switch (pc-hands-fake.ts). Nothing
// real is captured: the helper answers with a few bytes shaped like a JPEG of the size asked. Checked here: closed
// access (and too little of it, and a request that is not his) refuses in the switch's own words before anything
// starts; the record line is written before the picture is taken and finished after ("Sent him a picture of ..."),
// with no picture in it; the tool takes nothing but what to picture and a caption (no picture, file or address), and
// the picture goes to him as an image item on the turn's own app and never back to the bot; a window by id or title,
// a screen, part of a screen; Tavi's own window refused as the look tools refuse it, a minimized one, several
// matches; nothing while he has the mouse, or while the PC is locked; the picture kept in the data folder and served
// to his own apps only (never a bot's own request, never another site's page); an image item takes this one route's
// addresses and no others; and the keeping limit (the newest 100, nothing older than 14 days).
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { z } from "zod";
import { bus } from "../../src/events.js";
import { createBot } from "../../src/hq/bots.js";
import { pcEvents, setPcAccess } from "../../src/hq/pc/contract.js";
import { setHandsLaunch } from "../../src/hq/pc/hands/helper.js";
import { pcHandsTools } from "../../src/hq/pc/hands/index.js";
import { handsSessionOf, handsTiming, stopAllHands } from "../../src/hq/pc/hands/session.js";
import * as W from "../../src/hq/pc/hands/words.js";
import { KEEP_DAYS, KEEP_PICTURES, keepPicture, pictureFolder, readPicture, tidyPictures } from "../../src/hq/pc/pictures.js";
import { GROUP_SUMMARY, runFinder } from "../../src/hq/toolbox/core.js";
import { beginBotTurn, endBotTurn } from "../../src/hq/toolbox/turns.js";
import { FIND_TOOLS } from "../../src/hq/toolbox/unwrap.js";
import { earlier } from "../../src/shared/earlier.js";
import type { Item } from "../../src/shared/protocol.js";
import { createItem } from "../../src/store/items.js";
import { callHands, CLOSED_WORDS, fakeAccess, FakeHelper } from "./pc-hands-fake.js";

/** A few bytes shaped like a JPEG of this size: the start, a JFIF header, a frame header, filler, the end. */
const jpeg = (w: number, h: number, fill = 7) => Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
  Buffer.alloc(200, fill), Buffer.from([0xff, 0xd9]),
]);

const log: string[] = [];
const sw = fakeAccess(log);
setPcAccess(sw.access);
const fake = new FakeHelper(log);
setHandsLaunch(fake.launch);
handsTiming.settleMs = 1;
createBot({ id: "pebble", name: "Pebble" });
let lastJpeg = Buffer.alloc(0);
fake.onRequest = (req) => {
  if (req.op !== "look") return null;
  const usual = fake.answer(req); // its own size checks: within the limits, never larger than the area
  if (!usual.ok) return usual;
  lastJpeg = jpeg(req.pw as number, req.ph as number);
  return { ...usual, jpeg: lastJpeg.toString("base64") };
};
const shown: { item: Item; open: boolean; turn: { origin: unknown } | null }[] = [];
bus.on("item", (e: { item: Item; open: boolean; turn: { origin: unknown } | null }) => shown.push(e));
const tick = () => new Promise((r) => setImmediate(r));
const until = async (f: () => boolean) => { for (let i = 0; i < 500 && !f(); i++) await tick(); assert.ok(f(), "waited for it"); };
const files = () => { try { return readdirSync(pictureFolder()); } catch { return []; } };
const SRC = /^\/api\/hq\/screenshots\/(pcp_[a-f0-9]{32}\.jpg)$/;

const origin = { client: "phone" as const, id: "phone-made-up-1" };
const turn = beginBotTurn("pebble", { job_id: "job-pictures", origin, test: false, background: false });

try {
  /* ---------------- what the bot may give: what to picture and a caption, nothing else ---------------- */
  const t = pcHandsTools(turn).find((x) => x.name === "pc_send_screenshot")!;
  assert.deepEqual(Object.keys(t.inputSchema as object).sort(), ["box", "caption", "screen", "window"], "no picture, file, path or address can be given");
  for (const w of ["screenshot", "send", "show him", "phone"]) assert.ok(t.description.toLowerCase().includes(w), `found by "${w}"`);
  assert.match(t.description, /to him only, not back to you/);
  assert.match(t.description, /One picture each call; don't send one at every step unless he asked for that\./);
  assert.equal(z.object(t.inputSchema as z.ZodRawShape).safeParse({}).success, false, "a caption is needed");
  // find_tools' word search puts it first for the words he and a bot would use (one word alone, like "phone", matches
  // too many tools to rank it).
  for (const words of ["screenshot", "send him a screenshot", "show him my screen", "show him a screenshot on his phone", "send a picture of my screen to my phone", "a screenshot of what you did"]) {
    const found = JSON.parse(((await runFinder("pebble", "chat", "all", FIND_TOOLS, { words }, () => "open")) as { content: { text: string }[] }).content[0].text).found;
    // (Since 11 December a bot can also send a screenshot of its own computer: show.send_screenshot. The two are the
    // first two found for these words, in either order.)
    assert.deepEqual(found.slice(0, 2).map((f: { tool: string }) => f.tool).sort(), ["pc.pc_send_screenshot", "show.send_screenshot"], words);
  }
  // Words that name his PC still find both first; words that name the bot own computer put that one first (its
  // description points to the PC one).
  for (const [words, first] of [["a screenshot of his PC", ""], ["send him a screenshot of his Windows PC", "pc.pc_send_screenshot"], ["a screenshot of my own computer", "show.send_screenshot"]] as const) {
    const found = JSON.parse(((await runFinder("pebble", "chat", "all", FIND_TOOLS, { words }, () => "open")) as { content: { text: string }[] }).content[0].text).found;
    if (first) assert.equal(found[0]?.tool, first, words);
    else assert.deepEqual(found.slice(0, 2).map((f: { tool: string }) => f.tool).sort(), ["pc.pc_send_screenshot", "show.send_screenshot"], words);
  }
  assert.ok(GROUP_SUMMARY.pc.endsWith("sending him a screenshot"), "and the pc group's one line says so");

  /* ---------------- the switch first: closed, too little, not his request ---------------- */
  sw.close();
  let r = await callHands(turn, "pc_send_screenshot", { caption: "Your screen" });
  assert.deepEqual([r.error, r.text], [true, CLOSED_WORDS], "closed access refuses in the switch's own words");
  sw.open(2, "grant-low");
  r = await callHands(turn, "pc_send_screenshot", { caption: "Your screen" });
  assert.ok(r.error && /this needs Full hands/.test(r.text), r.text);
  sw.open(3, "grant-1");
  const quiet = beginBotTurn("pebble", { job_id: "job-quiet", origin: null, test: true, background: false }, "finds");
  assert.match((await callHands(quiet, "pc_send_screenshot", { caption: "Your screen" })).text, /not his own request/);
  endBotTurn("pebble", "finds");
  assert.deepEqual([fake.launches, sw.lines.length, shown.length, files().length], [0, 0, 0, 0], "no helper, no record line, nothing shown, nothing kept");
  assert.ok(log.every((l) => l === "gate"), "only the switch was asked");

  /* ---------------- a screen: the record line around the picture, the picture to him, words to the bot ---------------- */
  log.length = 0;
  r = await callHands(turn, "pc_send_screenshot", { caption: "Your main screen now", path: "C:\\Example\\made-up.png", data: jpeg(9, 9).toString("base64"), src: "/api/files/x.jpg" });
  assert.equal(r.error, false, r.text);
  assert.deepEqual([r.parts, r.images.length], [1, 0], "words only: the picture never goes back to the bot");
  assert.equal(r.text, 'Shown to him: "Your main screen now", a 1456×819 picture of screen 1. The picture went to him only; use pc_look to see the screen yourself.');
  const look = fake.ops("look").at(-1)!;
  assert.deepEqual([look.left, look.top, look.width, look.height, look.pw, look.ph], [0, 0, 3840, 2160, 1456, 819], "the whole main screen, within the picture limits");
  assert.deepEqual(sw.lines.at(-1), { tool: "pc_send_screenshot", kind: "look", words: "Taking a picture of screen 1 to send him", done: { ok: true, words: "Sent him a picture of screen 1" } });
  assert.deepEqual(log.filter((l) => !l.startsWith("helper:sign")), ["gate", "helper:hello", "gate", "helper:screens", "note:pc_send_screenshot", "helper:look", "done:pc_send_screenshot"],
    "the switch first, the record line before the picture is taken, finished after");
  assert.equal(shown.length, 1);
  const first = shown[0];
  assert.equal(first.open, true, "opened, like the show tools' items");
  assert.deepEqual(first.turn?.origin, origin, "on the app the turn came from");
  assert.equal(first.item.kind, "image");
  assert.equal(first.item.title, "Your main screen now");
  assert.match(first.item.source, /^Your PC, \d{1,2}:\d{2}\s?[ap]m$/);
  const p = first.item.payload as { src: string; w: number; h: number; alt: string };
  assert.deepEqual([p.w, p.h, p.alt], [1456, 819, "A picture of screen 1 on your PC"]);
  const name = SRC.exec(p.src)?.[1];
  assert.ok(name, `a fresh, unguessable address on the one route: ${p.src}`);
  assert.deepEqual(files(), [name], "one picture kept");
  assert.ok(pictureFolder().startsWith(TEST_DIR), "kept in the data folder, not the code's");
  assert.deepEqual(readFileSync(path.join(pictureFolder(), name)), lastJpeg, "the helper's picture, not anything the bot sent");
  assert.ok(!JSON.stringify(sw.lines).includes(lastJpeg.toString("base64")), "the record keeps no picture");
  assert.equal(handsSessionOf("pebble")?.hasLooked(1), false, "sending him a picture is not the bot looking: a click still needs pc_look");

  /* ---------------- a window by its title, and by its id (not in front, on the second screen) ---------------- */
  r = await callHands(turn, "pc_send_screenshot", { window: "notepad", caption: "Your notes" });
  assert.equal(r.error, false, r.text);
  const win = fake.ops("look").at(-1)!;
  assert.deepEqual([win.left, win.top, win.width, win.height, win.pw, win.ph], [100, 100, 1600, 1000, 1381, 863], "the window's own place, sized within the limits");
  assert.equal(r.text, `Shown to him: "Your notes", a 1381×863 picture of 'Untitled - Notepad'. The picture went to him only; use pc_look to see the screen yourself.`);
  assert.deepEqual(sw.lines.at(-1), { tool: "pc_send_screenshot", kind: "look", words: "Taking a picture of 'Untitled - Notepad' to send him", done: { ok: true, words: "Sent him a picture of 'Untitled - Notepad'" } });
  r = await callHands(turn, "pc_send_screenshot", { window: "1002", caption: "Your mail" });
  assert.equal(r.error, false, r.text);
  const mail = fake.ops("look").at(-1)!;
  assert.deepEqual([mail.left, mail.top, mail.width, mail.height], [-1900, -280, 1800, 1000], "on the screen to the left, above the main one");
  assert.match(r.text, /It was not in front, so anything over it is in the picture too\./);

  /* ---------------- part of a screen ---------------- */
  r = await callHands(turn, "pc_send_screenshot", { screen: 1, box: [0, 0, 728, 410], caption: "The top corner" });
  assert.equal(r.error, false, r.text);
  const part = fake.ops("look").at(-1)!;
  assert.deepEqual([part.left, part.top, part.width, part.height], [0, 0, 1920, 1081]);
  assert.equal(sw.lines.at(-1)!.done?.words, "Sent him a picture of part of screen 1");
  assert.equal(shown.length, 4);
  assert.equal(new Set(shown.map((s) => (s.item.payload as { src: string }).src)).size, 4, "each picture its own address");

  /* ---------------- refusals: Tavi's own window, minimized, several, none, both, no such screen ---------------- */
  let looks = fake.ops("look").length;
  r = await callHands(turn, "pc_send_screenshot", { window: "1003", caption: "Tavi" });
  assert.deepEqual([r.error, r.text], [true, W.TAVI], "Tavi's own window, as pc_focus refuses it");
  assert.deepEqual(sw.lines.at(-1), { tool: "pc_send_screenshot", kind: "refused", words: "Refused: it was Tavi's own window", done: { ok: false, words: undefined } });
  r = await callHands(turn, "pc_send_screenshot", { window: "Tavi", caption: "Tavi" });
  assert.deepEqual([r.error, r.text], [true, W.TAVI], "by its title too");
  r = await callHands(turn, "pc_send_screenshot", { window: "Budget", caption: "The budget" });
  assert.equal(r.text, "'Budget.xlsx - Excel' is minimized, so there is nothing of it to see. Bring it forward with pc_focus first, or send a screen. Nothing was sent.");
  r = await callHands(turn, "pc_send_screenshot", { window: "a", caption: "x" });
  assert.match(r.text, /^Several windows match "a": .*Give the id from pc_windows\. Nothing was done\.$/);
  r = await callHands(turn, "pc_send_screenshot", { window: "Calculator", caption: "x" });
  assert.equal(r.text, 'No open window matches "Calculator". Use pc_windows to see them. Nothing was done.');
  r = await callHands(turn, "pc_send_screenshot", { window: "notepad", screen: 2, caption: "x" });
  assert.equal(r.text, "Give a window, or a screen (with a box for part of it), not both. Nothing was sent.");
  r = await callHands(turn, "pc_send_screenshot", { screen: 4, caption: "x" });
  assert.equal(r.text, W.noScreen(4, 3));
  r = await callHands(turn, "pc_send_screenshot", { screen: 1, box: [0, 0, 4, 4], caption: "x" });
  assert.match(r.text, /at least 8 wide and high\. Nothing was done\.$/);
  assert.equal(fake.ops("look").length, looks, "no picture was taken for any of them");
  assert.equal(shown.length, 4, "and nothing shown");

  /* ---------------- he has the mouse: nothing, as pc_look; then the PC locked ---------------- */
  fake.owner();
  await until(() => handsSessionOf("pebble")?.ownerHasControl === true);
  r = await callHands(turn, "pc_send_screenshot", { caption: "Your screen" });
  assert.deepEqual([r.error, r.text], [true, W.OWNER]);
  assert.equal(sw.lines.at(-1)!.words, "Refused: he had taken the mouse and keyboard");
  pcEvents.emit("hand-back", { bot: "pebble" });
  await until(() => handsSessionOf("pebble")?.ownerHasControl === false);
  fake.locked = true;
  r = await callHands(turn, "pc_send_screenshot", { caption: "Your screen" });
  assert.deepEqual([r.error, r.text], [true, W.LOCKED]);
  assert.deepEqual(sw.lines.at(-1), { tool: "pc_send_screenshot", kind: "look", words: "Taking a picture of screen 1 to send him", done: { ok: false, words: "Refused: the PC was locked" } });
  assert.equal(fake.ops("look").length, looks + 1, "the helper refused the picture");
  assert.equal(shown.length, 4, "nothing shown");
  fake.locked = false;
  looks = fake.ops("look").length;

  /* ---------------- the address: an image item takes this one route's names, and no other ---------------- */
  const item = (src: string) => () => createItem(null, { kind: "image", title: "x", payload: { src, w: 10, h: 10, alt: "x" } });
  assert.doesNotThrow(item(`/api/hq/screenshots/pcp_${"a".repeat(32)}.jpg`));
  assert.doesNotThrow(item(`/api/hq/screenshots/pcp_${"b".repeat(32)}.png`));
  for (const bad of [`/api/hq/screenshots/pcp_${"a".repeat(31)}.jpg`, `/api/hq/screenshots/../harness.db`, `/api/hq/screenshots/pcp_${"a".repeat(32)}.jpg?x=1`,
    "/api/hq/bots/tim/screen.png", `https://example.invalid/pcp_${"a".repeat(32)}.jpg`, `/api/hq/screenshots/pcp_${"A".repeat(32)}.jpg`])
    assert.throws(item(bad), /Bad image item/, bad);
  assert.throws(() => createItem(null, { kind: "draft", title: "x", payload: { approval_id: "a", operation: "o", account: "a", to: [], cc: [], subject: "", body: "", summary: "", details: [], editable: false, status: "pending", image: p.src } }),
    /Bad draft item/, "only an image item: a draft's picture keeps the old rule");

  /* ---------------- served to his own apps only ---------------- */
  const { handleHq } = await import("../../src/hq/api.js");
  const server = createServer((req, res) => {
    void handleHq(req, res, new URL(req.url ?? "/", "http://local"), undefined,
      { isLocal: (q) => !q.headers["x-forwarded-for"], sameOrigin: (q) => !q.headers.origin || q.headers.origin === `http://${q.headers.host}` })
      .then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const get = (route: string, headers: Record<string, string> = {}, method = "GET") => fetch(base + route, { method, headers });
  try {
    let res = await get(p.src, { Origin: base });
    assert.equal(res.status, 200);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), readFileSync(path.join(pictureFolder(), name)));
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.equal(res.headers.get("cache-control"), "private, no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(res.headers.get("content-security-policy"), "default-src 'none'");
    res = await get(p.src, { "x-forwarded-for": "203.0.113.5" });
    assert.equal(res.status, 200, "his phone too (an <img> sends no Origin)");
    await res.arrayBuffer();
    res = await get(p.src, {}, "HEAD");
    assert.equal(res.status, 200);
    for (const [why, headers] of [["a bot's own browser", { "x-tavi-agent": "1" }], ["a bot's own browser (the earlier name)", { [earlier.agentHeader]: "1" }], ["another site's page", { Origin: "https://elsewhere.invalid" }]] as const) {
      res = await get(p.src, headers);
      assert.equal(res.status, 403, why);
      assert.deepEqual(await res.json(), { error: "This page cannot use the bot team." }, why);
    }
    res = await get(`/api/hq/screenshots/pcp_${"c".repeat(32)}.jpg`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: "That picture of the PC is no longer kept." });
    for (const odd of ["/api/hq/screenshots/..%2F..%2Fharness.db", `/api/hq/screenshots/${name}.txt`, "/api/hq/screenshots/"]) {
      res = await get(odd);
      assert.notEqual(res.status, 200, odd);
      await res.arrayBuffer();
    }
    res = await get(p.src, { Origin: base }, "DELETE");
    assert.notEqual(res.status, 200, "nothing but reading it");
    await res.arrayBuffer();
    assert.ok(files().includes(name));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /* ---------------- keeping: the newest 100, nothing older than 14 days, tidied when one is kept ---------------- */
  const DAY = 24 * 60 * 60 * 1000;
  assert.deepEqual([KEEP_PICTURES, KEEP_DAYS], [100, 14]);
  const dir = pictureFolder();
  mkdirSync(dir, { recursive: true });
  const put = (n: number, ageMs: number) => {
    const file = `pcp_${n.toString(16).padStart(32, "0")}.jpg`;
    writeFileSync(path.join(dir, file), jpeg(10, 10));
    const at = new Date(Date.now() - ageMs);
    utimesSync(path.join(dir, file), at, at);
    return file;
  };
  const old = put(1, 15 * DAY);
  assert.equal(readPicture(old), null, "past 14 days it is not served, even before the tidy");
  const keptBefore = files().filter((f) => f !== old);
  const many = Array.from({ length: 110 }, (_, i) => put(1000 + i, (i + 1) * 60_000)); // a minute apart, the first newest
  writeFileSync(path.join(dir, "notes.txt"), "not a picture of the PC");
  const fresh = keepPicture(jpeg(20, 10));
  assert.ok(typeof fresh !== "string", String(fresh));
  const left = files().filter((f) => f !== "notes.txt");
  assert.equal(left.length, 100, "the newest 100");
  assert.ok(left.includes(fresh.name), "the one just kept");
  assert.ok(!left.includes(old), "nothing older than 14 days");
  assert.deepEqual(left.filter((f) => keptBefore.includes(f)).sort(), keptBefore.sort(), "the ones sent minutes ago stay");
  assert.ok(left.includes(many[0]) && !left.includes(many.at(-1)!), "the oldest go first");
  assert.ok(files().includes("notes.txt"), "only its own pictures are touched");
  assert.deepEqual([fresh.w, fresh.h, fresh.src], [20, 10, `/api/hq/screenshots/${fresh.name}`]);
  assert.equal(tidyPictures(), 0, "nothing more to tidy");
  assert.equal(tidyPictures(Date.now() + 15 * DAY), 100, "fourteen days on, every one has gone");
  assert.equal(typeof keepPicture(Buffer.from("not a picture")), "string", "only a picture is kept");
  assert.equal(readPicture("../harness.db"), null);

  console.log("pc_send_screenshot: switch first, record around the picture, only what to picture and a caption, shown to him on the turn's app and never to the bot, windows, screens and parts, Tavi's own window and the other refusals, his mouse and the lock, served to his own apps only, the one route's addresses, keeping limits");
} finally {
  endBotTurn("pebble");
  stopAllHands("test");
  setHandsLaunch(null);
}
