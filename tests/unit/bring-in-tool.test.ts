// bring_in_drawing, the tool and its one-time addresses on the toolbox listener. A made-up bot client posts to the real
// listener on a random port. Nothing here needs the PDF reader: every file sent is refused before it is read.
import "../isolate.js";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { fakeAccountProtection } from "../fake-hermes.js";
import { db } from "../../src/store/db.js";
import { createBot, getBot, toolboxToken } from "../../src/hq/bots.js";
import { beginBotTurn, endBotTurn, startToolbox, type SafetyLevel } from "../../src/hq/toolbox/index.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { twinName } from "../../src/hq/toolbox/lanes.js";
import { bringInClock, SLOT_LIFETIME } from "../../src/hq/toolbox/bringIn.js";
import { BRING_IN_LIMIT, cleanFileName, findSet, HOLD_DIR, installBringIn } from "../../src/drawings/bringIn.js";
import { DRAWINGS_DIR } from "../../src/drawings/library.js";
import { KEEP_OUT } from "../../src/brain/keepOut.js";

fakeAccountProtection();
let level: SafetyLevel = "open";
// The drafter's second conversation (its "work" twin, used while its computer is busy) has its own address and token.
const twinToken = "made-up-twin-token";
const toolbox = await startToolbox({ host: "127.0.0.1", port: 0, level: () => level,
  tokenFor: (id) => (id === twinName("drafter") ? twinToken : getBot(id) ? toolboxToken(id) : null),
  resolveAddress: (id) => (id === twinName("drafter") ? { bot: "drafter", lane: "work" } : getBot(id) ? { bot: id, lane: "chat" } : null) });
const uninstall = installBringIn({ post: () => undefined, level: () => level });
createBot({ id: "drafter", name: "Drafter", computer: true });
createBot({ id: "talker", name: "Talker" });

type Answer = { error: boolean; text: string; data: Record<string, unknown> & { error?: string; run_once?: string; how?: string; status?: string } };
let rpc = 1;
async function call(bot: string, args: Record<string, unknown>, at = bot, token = toolboxToken(bot)): Promise<Answer> {
  const response = await fetch(`${toolbox.baseUrl}/mcp/${at}/drawings`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name: "bring_in_drawing", arguments: args } }),
  });
  const result = (await response.json()).result as { isError?: boolean; content: { text: string }[] };
  const text = result.content.map((c) => c.text).join("\n");
  let data: Answer["data"];
  try { data = JSON.parse(text); } catch { data = {}; }
  return { error: result.isError === true, text, data };
}
function ownerTurn(bot: string, owner = true, test = false) {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, owner);
  return beginBotTurn(bot, { job_id: job, origin: null, test, background: false });
}
const ask = { name: "A-101 Ground floor plan.pdf", drawing_set: "Lot 12", page: "https://plans.example.com/jobs/12/sheets?token=made-up-secret", site: "Example Plans" };
const addressOf = (a: Answer) => /"(http:[^"]+)"$/.exec(a.data.run_once ?? "")?.[1] ?? "";
/** One POST with a body, or a body sent in pieces with no length, or headers only. Reads whatever answer comes back. */
function send(url: string, o: { body?: Buffer; pieces?: { size: number; count: number }; length?: string; method?: string } = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    let status = 0, text = "";
    const req = request(url, { method: o.method ?? "POST", headers: o.length ? { "Content-Length": o.length } : {} }, (res) => {
      status = res.statusCode ?? 0;
      res.setEncoding("utf8");
      res.on("data", (d) => { text += d; });
      res.on("end", () => resolve({ status, text }));
      res.on("error", () => resolve({ status, text }));
    });
    req.on("error", (err) => (status ? resolve({ status, text }) : reject(err)));
    if (o.pieces) {
      const piece = Buffer.alloc(o.pieces.size, 7);
      let sent = 0;
      const more = () => {
        while (sent < o.pieces!.count && !status) {
          sent++;
          if (!req.write(piece)) { req.once("drain", more); return; }
        }
        req.end();
      };
      more();
    } else if (o.length) req.write(Buffer.alloc(10));
    else req.end(o.body);
  });
}
const held = () => (existsSync(HOLD_DIR) ? readdirSync(HOLD_DIR) : []);
const pdfLike = (words: string) => Buffer.from(`%PDF-1.7\n${words}\n`);

try {
  // ---- the tool's answer: a one-time address on the toolbox listener and the exact line to run ----
  const turn = ownerTurn("drafter");
  const first = await call("drafter", ask);
  assert.equal(first.error, false, first.text);
  assert.equal(first.data.status, "ready_to_send");
  assert.deepEqual(first.data.will_be_added_as, { name: "A-101 Ground floor plan.pdf", drawing_set: "Lot 12", new_set: true });
  const line = /^curl --fail-with-body --silent --show-error --max-time 300 --data-binary @"\$HOME\/Downloads\/FILE\.pdf" "(http:\/\/127\.0\.0\.1:\d+)\/bring-in\/drafter\/([A-Za-z0-9_-]{43})"$/.exec(first.data.run_once ?? "");
  assert.ok(line, first.data.run_once ?? first.text);
  assert.equal(line[1], toolbox.baseUrl, "the address is on the toolbox listener");
  assert.equal(Buffer.from(line[2], "base64url").length, 32, "the key is 256 random bits");
  for (const words of [/once/, /10 minutes/, /Approve/, /\$HOME\/Downloads/]) assert.match(first.data.how ?? "", words);
  const second = await call("drafter", { ...ask, name: "A-102.pdf" });
  assert.notEqual(addressOf(second), addressOf(first), "every address is new");
  const audit = JSON.stringify(db.prepare("SELECT * FROM audit_log").all());
  assert.ok(!audit.includes(line[2]) && !audit.includes(addressOf(second).split("/").at(-1)!), "no key is ever written to the log");

  // ---- the limit of three waiting ----
  const third = await call("drafter", { ...ask, name: "A-103.pdf" });
  assert.equal(third.error, false);
  const fourth = await call("drafter", { ...ask, name: "A-104.pdf" });
  assert.equal(fourth.error, true);
  assert.match(fourth.data.error ?? "", /already have 3 drawings waiting/);

  // ---- the route: only POST, only a real key, only once, only for that bot ----
  assert.equal((await send(addressOf(first), { method: "GET" })).status, 405);
  const unknown = await send(`${toolbox.baseUrl}/bring-in/drafter/${randomBytes(32).toString("base64url")}`, { body: pdfLike("one") });
  assert.equal(unknown.status, 404);
  assert.match(unknown.text, /That address is not open/);
  assert.equal((await send(`${toolbox.baseUrl}/bring-in/drafter/short`, { body: pdfLike("one") })).status, 404);
  const key = addressOf(first).split("/").at(-1)!;
  assert.equal((await send(`${toolbox.baseUrl}/bring-in/talker/${key}`, { body: pdfLike("one") })).status, 404, "another bot's path is refused");
  assert.equal((await send(addressOf(first), { body: pdfLike("one") })).status, 404, "and the key is spent by that try");
  const once = await send(addressOf(second), { body: Buffer.from("A plain note, not a drawing.") });
  assert.equal(once.status, 415);
  assert.match(once.text, /^That is not a PDF, so it was not taken/);
  assert.equal((await send(addressOf(second), { body: pdfLike("two") })).status, 404, "an address works once");
  const viaTwin = await call("drafter", { ...ask, name: "A-106.pdf" });
  assert.equal((await send(addressOf(viaTwin).replace("/drafter/", `/${twinName("drafter")}/`), { body: pdfLike("twin") })).status, 404, "nor from the bot's other conversation");
  assert.equal((await send(addressOf(viaTwin), { body: pdfLike("twin") })).status, 404);
  bringInClock.now = () => Date.now() + SLOT_LIFETIME - 5000;
  assert.equal((await send(addressOf(third), { body: Buffer.from("three") })).status, 415, "an address is open for nearly ten minutes");
  // a fresh address once the clock passes ten minutes
  bringInClock.now = () => Date.now();
  const late = await call("drafter", { ...ask, name: "A-105.pdf" });
  bringInClock.now = () => Date.now() + SLOT_LIFETIME + 1000;
  assert.equal((await send(addressOf(late), { body: Buffer.from("late") })).status, 404, "an address lasts ten minutes");
  bringInClock.now = () => Date.now();

  // ---- wrong content, all refused, nothing kept ----
  const refusals: [string, Parameters<typeof send>[1], number, RegExp][] = [
    ["an empty body", { body: Buffer.alloc(0) }, 400, /the file was empty/],
    ["a program renamed .pdf", { body: Buffer.concat([Buffer.from("MZ\x90\x00"), randomBytes(4000)]) }, 415, /not a PDF/],
    ["a web page", { body: Buffer.from("<!doctype html><title>Sign in</title>") }, 415, /not a PDF/],
    ["a length over the limit", { length: String(BRING_IN_LIMIT + 1) }, 413, /over 150 MB/],
    ["a body over the limit, sent in pieces", { pieces: { size: 1024 * 1024, count: 151 } }, 413, /over 150 MB/],
  ];
  for (const [what, body, status, words] of refusals) {
    const a = await call("drafter", { ...ask, name: `${what}.pdf` });
    assert.equal(a.error, false, a.text);
    const r = await send(addressOf(a), body);
    assert.equal(r.status, status, what);
    assert.match(r.text, words, what);
    assert.deepEqual(held(), [], `nothing is left from ${what}`);
  }

  // ---- the request ended, or the safety switch is on ----
  const ended = await call("drafter", { ...ask, name: "ended.pdf" });
  endBotTurn("drafter");
  const afterEnd = await send(addressOf(ended), { body: pdfLike("ended") });
  assert.equal(afterEnd.status, 409);
  assert.match(afterEnd.text, /has ended, so nothing was taken/);
  const again = ownerTurn("drafter");
  assert.notEqual(again, turn);
  const switched = await call("drafter", { ...ask, name: "switched.pdf" });
  level = "walled";
  assert.equal((await send(addressOf(switched), { body: pdfLike("switched") })).status, 503);
  assert.match((await call("drafter", ask)).text, /safety switch is on/);
  level = "open";

  // ---- who may ask, and for what ----
  const refused = async (bot: string, args: Record<string, unknown>, words: RegExp) => {
    const a = await call(bot, args);
    assert.equal(a.error, true, a.text);
    assert.match(a.text, words);
  };
  const keptOut = KEEP_OUT[0].host.source.replace("(^|\\.)", "").replace(/\\\./g, ".").replace(/\$$/, "");
  assert.ok(KEEP_OUT[0].host.test(keptOut));
  await refused("drafter", { ...ask, page: `https://${keptOut}/drawings/one.pdf` }, /asks robots and AI tools not to fetch from it .*so nothing from it is brought in/);
  for (const page of ["not an address", "ftp://plans.example.com/a.pdf", "https://someone:secret@plans.example.com/a.pdf", "file:///home/bot/a.pdf"]) await refused("drafter", { ...ask, page }, /full web address/);
  for (const set of ["models", "Photos", "the brain", "..", " / "]) await refused("drafter", { ...ask, drawing_set: set }, /keeps for itself|Give the drawing set a name/);
  endBotTurn("drafter");
  await refused("drafter", ask, /No request is in progress/);
  ownerTurn("drafter", false);
  await refused("drafter", ask, /only when the owner has asked for it/);
  endBotTurn("drafter");
  ownerTurn("drafter", true, true);
  const dry = await call("drafter", ask);
  assert.match(dry.text, /^\(test run: nothing was saved\)/, "a test turn gets no address");
  assert.ok(!/bring-in\//.test(dry.text));
  endBotTurn("drafter");
  ownerTurn("talker");
  await refused("talker", ask, /no computer of your own/);
  endBotTurn("talker");
  // Its work twin has no computer: talking there while a job holds the computer, nothing can be sent.
  const twin = beginBotTurn("drafter", { job_id: `lh-drafter-${randomUUID()}`, origin: null, test: false, background: false }, "work");
  noteRequester(twin.turn.job_id!, true);
  const fromTwin = await call("drafter", ask, twinName("drafter"), twinToken);
  assert.equal(fromTwin.error, true, fromTwin.text);
  assert.match(fromTwin.text, /computer is busy with a running job/);
  endBotTurn("drafter", "work");

  // ---- a file still arriving counts as waiting too ----
  ownerTurn("drafter");
  const slow = await call("drafter", { ...ask, name: "slow.pdf" });
  for (const spare of ["spare-1.pdf", "spare-2.pdf"]) assert.equal((await call("drafter", { ...ask, name: spare })).error, false);
  const arriving = request(addressOf(slow), { method: "POST" });
  const slowAnswer = new Promise<number>((resolve) => arriving.on("response", (res) => { res.resume(); resolve(res.statusCode ?? 0); }));
  arriving.write(Buffer.from("still on its way, "));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.match((await call("drafter", { ...ask, name: "one-more.pdf" })).text, /already have 3 drawings waiting/, "two open and one arriving");
  arriving.end(Buffer.from("and not a drawing."));
  assert.equal(await slowAnswer, 415);
  assert.equal((await call("drafter", { ...ask, name: "one-more.pdf" })).error, false, "once it has been answered, there is room again");
  endBotTurn("drafter");

  // ---- names: only the last part of a path, plain characters, no device names, not too long ----
  const names: [string, string][] = [
    ["../../etc/passwd", "passwd.pdf"],
    ["C:\\Windows\\System32\\plan.pdf", "plan.pdf"],
    ["A<1>:2|3?4*5\"6.pdf", "A 1 2 3 4 5 6.pdf"],
    ["plan\u202Efdp.exe", "plan fdp.exe.pdf"],
    ["CON.pdf", "Drawing CON.pdf"], ["nul", "Drawing nul.pdf"], ["com1.txt", "Drawing com1.txt.pdf"], ["LPT9 ", "Drawing LPT9.pdf"],
    ["plan. . .", "plan.pdf"], ["...hidden.pdf", "hidden.pdf"], ["sheet.PDF.pdf", "sheet.pdf"], ["///", "Drawing.pdf"], ["  ", "Drawing.pdf"],
  ];
  for (const [given, clean] of names) {
    assert.equal(cleanFileName(given), clean, given);
    assert.equal(cleanFileName(clean), clean, `${given} stays the same when cleaned again`);
  }
  const long = cleanFileName("x".repeat(500) + ".pdf");
  assert.equal(long.length, 104);
  assert.ok(!/[<>:"/\\|?*\u0000-\u001f\u202e]/.test(names.map(([g]) => cleanFileName(g)).join("")));
  assert.deepEqual(findSet("../../Lot 12/Stage 2"), { name: "Lot 12 Stage 2", folder: "Lot 12 Stage 2", isNew: true });
  assert.deepEqual(findSet("inbox"), { name: "Unsorted", folder: "inbox", isNew: true });
  assert.deepEqual(findSet(".hidden"), { name: "hidden", folder: "hidden", isNew: true }, "a set's folder is never hidden");
  assert.deepEqual(findSet("CON"), { name: "Drawing CON", folder: "Drawing CON", isNew: true });
  assert.equal(findSet("A".repeat(300)).name.length, 60);
  assert.throws(() => findSet("Models"), /keeps for itself/);

  // ---- nothing was written anywhere ----
  assert.deepEqual(held(), [], "the holding folder is empty");
  assert.ok(!existsSync(path.join(DRAWINGS_DIR, "Lot 12")), "no set folder was made");
  console.log("bring-in tool: one-time addresses, refusals and clean names: ok");
} finally {
  endBotTurn("drafter");
  endBotTurn("talker");
  uninstall();
  await toolbox.close();
}
