// Files between Tavi and a bot's own computer, and a picture of its screen (11 December 2026):
//   - send_drawing_to_computer: a loaded drawing's original, fetched once into ~/work through the take-out address;
//   - send_file_to_owner: a file the bot made, sent once through the bring-in address, kept in Made, shown as a card;
//   - send_screenshot: a picture of the bot's own screen, shown as a zoomable picture.
// A made-up bot client calls the real toolbox listener on a random port. Nothing here needs the PDF reader.
import "../isolate.js";
import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { fakeAccountProtection } from "../fake-hermes.js";
import { db } from "../../src/store/db.js";
import { bus } from "../../src/events.js";
import { createBot, getBot, toolboxToken } from "../../src/hq/bots.js";
import { beginBotTurn, endBotTurn, startToolbox, type SafetyLevel } from "../../src/hq/toolbox/index.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { conversationLane, twinName, workLane } from "../../src/hq/toolbox/lanes.js";
import { createJob, finishJob, startJob } from "../../src/store/jobs.js";
import { installBringIn } from "../../src/drawings/bringIn.js";
import { DRAWINGS_DIR } from "../../src/drawings/library.js";
import { getDoc } from "../../src/files/library.js";
import { fileDownload } from "../../src/files/routes.js";
import { TAKE_OUT_LIFETIME, TAKE_OUT_LIMIT, freeTakeOuts, takeOutClock } from "../../src/hq/pc/files/takeOut.js";
import { homePath, ownScreen, SENT_DIR } from "../../src/hq/toolbox/ownComputer.js";
import { PICTURE_SRC, pictureFolder } from "../../src/hq/pc/pictures.js";
import type { Item } from "../../src/shared/protocol.js";

fakeAccountProtection();
let level: SafetyLevel = "open";
// The drafter's second conversation (its "work" twin, used while a job has its computer) has its own address and token.
const twinToken = "made-up-twin-token";
const toolbox = await startToolbox({ host: "127.0.0.1", port: 0, level: () => level,
  tokenFor: (id) => (id === twinName("drafter") ? twinToken : getBot(id) ? toolboxToken(id) : null),
  resolveAddress: (id) => (id === twinName("drafter") ? { bot: "drafter", lane: "work" } : getBot(id) ? { bot: id, lane: "chat" } : null) });
const records: { bot: string; text: string }[] = [];
const uninstall = installBringIn({ post: (bot, text) => records.push({ bot, text }), level: () => level });
createBot({ id: "drafter", name: "Drafter", computer: true });
createBot({ id: "talker", name: "Talker" });
const items: Item[] = [];
const onItem = (e: { item: Item }) => items.push(e.item);
bus.on("item", onItem);

type Answer = { error: boolean; text: string; data: Record<string, unknown> & { error?: string; run_once?: string; how?: string; status?: string } };
let rpc = 1;
async function call(bot: string, group: string, name: string, args: Record<string, unknown>, at = bot, token = toolboxToken(bot)): Promise<Answer> {
  const response = await fetch(`${toolbox.baseUrl}/mcp/${at}/${group}`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name, arguments: args } }),
  });
  const result = (await response.json()).result as { isError?: boolean; content: { text: string }[] };
  const text = result.content.map((c) => c.text).join("\n");
  let data: Answer["data"];
  try { data = JSON.parse(text); } catch { data = {}; }
  return { error: result.isError === true, text, data };
}
/** His own request (owner) or another's (a routine, another bot), or a practice turn, on the bot's main lane. */
function turn(bot: string, o: { owner?: boolean; test?: boolean } = {}) {
  endBotTurn(bot, "chat");
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, o.owner ?? true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: !!o.test, background: false });
}
function send(url: string, o: { body?: Buffer; method?: string; length?: string } = {}) {
  return new Promise<{ status: number; text: string; body: Buffer }>((resolve, reject) => {
    const req = request(url, { method: o.method ?? "POST", headers: o.length ? { "Content-Length": o.length } : {} }, (res) => {
      const parts: Buffer[] = [];
      res.on("data", (d) => parts.push(d));
      res.on("end", () => { const body = Buffer.concat(parts); resolve({ status: res.statusCode ?? 0, text: body.toString("utf8"), body }); });
    });
    req.on("error", reject);
    if (o.length) req.write(Buffer.alloc(10));
    else req.end(o.body);
  });
}
const fetches = (line: string) => [...line.matchAll(/curl --fail-with-body --silent --show-error --max-time 600 -o "\$HOME\/work\/([^"]+)" "(http:\/\/127\.0\.0\.1:\d+\/take-out\/[a-z0-9-]+\/[A-Za-z0-9_-]{43})"/g)].map((m) => ({ name: m[1], url: m[2] }));
const refusedWith = (a: Answer, words: RegExp) => { assert.equal(a.error, true, a.text); assert.match(a.data.error ?? "", words); };

try {
  /* ---------------- send_drawing_to_computer ---------------- */
  // A made-up set: two current files, one whose name needs cleaning for the shell line, one replaced by a newer revision.
  const setDir = path.join(DRAWINGS_DIR, "Harbour House");
  mkdirSync(setDir, { recursive: true });
  const put = (name: string, words: string, extra: { project?: string; dir?: string; folder?: string; pages?: number } = {}) => {
    const file = path.join(extra.dir ?? setDir, name);
    writeFileSync(file, `%PDF-1.7\n${words}\n`);
    const hash = randomUUID().replace(/-/g, "").padEnd(64, "0");
    db.prepare("INSERT INTO drawing_files (hash, path, name, project, page_count, status, added_at, folder_id, size) VALUES (?, ?, ?, ?, ?, 'ready', ?, ?, ?)")
      .run(hash, file, name, extra.project ?? "Harbour House", extra.pages ?? 3, new Date().toISOString(), extra.folder ?? null, readFileSync(file).length);
    return { file, hash };
  };
  const a101 = put("A-101 Ground floor plan.pdf", "ground floor", { pages: 4 });
  const a102 = put("A-102 Roof plan 'final' $v2.pdf", "roof plan");
  const old = put("A-101 Ground floor plan rev A.pdf", "older revision");
  db.prepare("INSERT INTO sheets (id, file_hash, page, project, sheet_no, status, data_dir, created_at) VALUES (?, ?, 1, 'Harbour House', 'A-101', 'superseded', '', ?)").run("sht_old", old.hash, new Date().toISOString());
  db.prepare("INSERT INTO sheets (id, file_hash, page, project, sheet_no, status, data_dir, created_at) VALUES (?, ?, 1, 'Harbour House', 'A-101', 'current', '', ?)").run("sht_new", a101.hash, new Date().toISOString());

  let ctx = turn("drafter");
  const sent = await call("drafter", "drawings", "send_drawing_to_computer", { project: "harbour" });
  assert.equal(sent.error, false, sent.text);
  assert.equal(sent.data.status, "ready_to_fetch"); assert.equal(sent.data.drawing_set, "Harbour House");
  assert.deepEqual(sent.data.files, [
    { file: "A-101 Ground floor plan.pdf", lands_at: "~/work/A-101 Ground floor plan.pdf", size: "1 KB", pages: 4 },
    { file: "A-102 Roof plan 'final' $v2.pdf", lands_at: "~/work/A-102 Roof plan final v2.pdf", size: "1 KB", pages: 3 },
  ], "its current files (not the replaced revision), names made safe for the shell line");
  assert.match(String(sent.data.run_once), /^mkdir -p "\$HOME\/work" && curl /, "the same line as pc_send_to_computer's");
  assert.match(String(sent.data.how), /replaces the copy there/);
  const got = fetches(String(sent.data.run_once));
  assert.equal(got.length, 2);
  const first = await send(got[0].url, { method: "GET" });
  assert.equal(first.status, 200); assert.ok(first.body.equals(readFileSync(a101.file)), "the original's bytes");
  assert.equal((await send(got[0].url, { method: "GET" })).status, 404, "an address works once");
  assert.deepEqual(records.at(-1), { bot: "drafter", text: `Copied Harbour House's PDF "A-101 Ground floor plan.pdf" to Drafter's computer.` });
  // the request has ended: the other address sends nothing
  endBotTurn("drafter", "chat");
  const ended = await send(got[1].url, { method: "GET" });
  assert.equal(ended.status, 409); assert.match(ended.text, /request that asked for this address has ended/);
  const audits = db.prepare("SELECT event, detail FROM audit_log WHERE event LIKE 'drawings.to_computer%'").all() as { event: string; detail: string }[];
  assert.ok(audits.some((a) => a.event === "drawings.to_computer") && audits.some((a) => a.event === "drawings.to_computer_sent" && a.detail.includes('"ok":true')));

  // two files of the same name in one call: the second gets a number, and the result says where each lands
  ctx = turn("drafter");
  put("A-101 Ground floor plan.pdf", "the same name, kept one folder up", { dir: DRAWINGS_DIR });
  const same = await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" });
  assert.equal(same.error, false, same.text);
  assert.deepEqual((same.data.files as { lands_at: string }[]).map((f) => f.lands_at), ["~/work/A-101 Ground floor plan.pdf", "~/work/A-101 Ground floor plan (2).pdf", "~/work/A-102 Roof plan final v2.pdf"]);
  // one file by its sheet number, one by its name without the ending
  const bySheet = await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House", files: ["a-101", "A-102 Roof plan 'final' $v2"] });
  assert.equal(bySheet.error, false, bySheet.text);
  assert.deepEqual((bySheet.data.files as { file: string }[]).map((f) => f.file), ["A-101 Ground floor plan.pdf", "A-102 Roof plan 'final' $v2.pdf"]);

  // refusals, each saying why and what works
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Lot 99" }), /no drawing set called "Lot 99".*The sets are: Harbour House/);
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House", files: ["Z-900"] }), /"Z-900" is not a file or sheet number in the Harbour House set\. Its files are: /);
  // too many at once: five addresses at most waiting for a bot
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" }), /^That is 3 files; you have five addresses waiting already, so use those first\. Name the files you need with files\. Nothing was copied\.$/);
  endBotTurn("drafter", "chat");
  // (the waiting addresses close after ten minutes)
  takeOutClock.now = () => Date.now() + TAKE_OUT_LIFETIME + 1000; assert.equal(freeTakeOuts("drafter"), 5); takeOutClock.now = () => Date.now();
  // a file kept anywhere else (not Tavi's drawings, not one of his folders) is not copied
  const elsewhere = path.join(TEST_DIR, "elsewhere"); mkdirSync(elsewhere, { recursive: true });
  put("Old copy.pdf", "elsewhere", { project: "Stray set", dir: elsewhere });
  ctx = turn("drafter");
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Stray set" }), /not kept in Tavi's drawings or in a folder he gave Tavi/);
  // over 200 MB
  const big = put("Huge scan.pdf", "big", { project: "Big set" });
  truncateSync(big.file, TAKE_OUT_LIMIT + 1);
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Big set" }), /Huge scan\.pdf is 200\.0 MB; files up to 200 MB are copied/);
  // not his own request (a routine, another bot), a practice turn, a bot with no computer
  turn("drafter", { owner: false });
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" }), /only in his own request or work he asked for.*Nothing was copied/);
  turn("drafter", { test: true });
  refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" }), /practice turn, so nothing was copied/);
  endBotTurn("drafter", "chat");
  turn("talker");
  refusedWith(await call("talker", "drawings", "send_drawing_to_computer", { project: "Harbour House" }), /no computer of your own/);
  endBotTurn("talker", "chat");
  void ctx;

  /* ---------------- send_file_to_owner ---------------- */
  // where the file may come from
  assert.deepEqual(homePath("~/work/poster.pdf", "bot-drafter"), { rel: "work/poster.pdf", ext: "pdf" });
  assert.deepEqual(homePath("/home/bot-drafter/work/Plan.PNG", "bot-drafter"), { rel: "work/Plan.PNG", ext: "png" });
  assert.deepEqual(homePath("$HOME/out/list.csv", null), { rel: "out/list.csv", ext: "csv" });
  for (const [asked, words] of [["/etc/passwd.txt", /outside your own home/], ["/home/bot-other/work/a.pdf", /outside your own home/], ["~/../bot-other/a.pdf", /not a file in your own home/],
    ["~/.ssh/notes.txt", /hidden/], ["~/work/run.sh", /Only a PDF, PNG/], ['~/work/a"b.pdf', /characters the sending line cannot hold/], ["~/work/$(id).pdf", /characters/], ["~/work/`id`.pdf", /characters/]] as const)
    assert.match(String(homePath(asked, "bot-drafter")), words, asked);

  turn("drafter");
  const offer = await call("drafter", "show", "send_file_to_owner", { path: "~/work/open-day.pdf", title: "Open day poster" });
  assert.equal(offer.error, false, offer.text);
  const line = /^curl --fail-with-body --silent --show-error --max-time 300 --data-binary @"\$HOME\/work\/open-day\.pdf" "(http:\/\/127\.0\.0\.1:\d+\/bring-in\/drafter\/[A-Za-z0-9_-]{43})"$/.exec(String(offer.data.run_once));
  assert.ok(line, String(offer.data.run_once));
  const pdf = Buffer.from("%PDF-1.7\nA made-up poster\n");
  const before = items.length;
  const received = await send(line[1], { body: pdf });
  assert.equal(received.status, 200, received.text); assert.match(received.text, /^Received "Open day poster\.pdf" \(1 KB\)\. It is on his screen now and kept in Made/);
  const card = items.slice(before).find((i) => i.kind === "doc")!;
  assert.ok(card, "a card like a made Word file's");
  assert.equal(card.title, "Open day poster"); assert.equal(card.source, "Drafter's computer");
  const payload = (card as Extract<Item, { kind: "doc" }>).payload;
  assert.equal(payload.name, "Open day poster.pdf"); assert.equal(payload.part_label, "PDF");
  const doc = getDoc(payload.file_id)!;
  assert.equal(doc.type, "made"); assert.equal(path.dirname(doc.path), SENT_DIR); assert.ok(readFileSync(doc.path).equals(pdf));
  assert.equal(JSON.parse(doc.meta_json!).item, card.id, "kept with its card, like other made files");
  const told = db.prepare("SELECT title, priority FROM notifications WHERE source = ?").get(`file:${card.id}`) as { title: string; priority: string };
  assert.deepEqual({ ...told }, { title: "Drafter sent you a file", priority: "normal" }, "a push when he is not looking");
  assert.equal((await send(line[1], { body: pdf })).status, 404, "an address works once");
  // served as a download of the right kind, never sniffed
  const files = createServer((req, res) => void fileDownload(req, res, req.url ?? ""));
  await new Promise<void>((resolve) => files.listen(0, "127.0.0.1", resolve));
  const download = await fetch(`http://127.0.0.1:${(files.address() as AddressInfo).port}/api/files/${doc.id}/download`);
  assert.equal(download.headers.get("content-type"), "application/pdf"); assert.match(download.headers.get("content-disposition")!, /^attachment; filename\*=UTF-8''Open%20day%20poster\.pdf$/);
  assert.equal(download.headers.get("x-content-type-options"), "nosniff"); await download.arrayBuffer();
  files.close();
  // the same title again never replaces the first: it gets a number
  const again = await call("drafter", "show", "send_file_to_owner", { path: "~/work/open-day.pdf", title: "Open day poster" });
  const againAt = /"(http:[^"]+)"$/.exec(String(again.data.run_once))![1];
  assert.match((await send(againAt, { body: pdf })).text, /^Received "Open day poster 2\.pdf"/);
  assert.ok(existsSync(path.join(SENT_DIR, "Open day poster.pdf")) && existsSync(path.join(SENT_DIR, "Open day poster 2.pdf")));
  // a title with odd characters makes a plain name
  const odd = await call("drafter", "show", "send_file_to_owner", { path: "~/work/list.csv", title: 'Parts: "final"/v2 <ok>' });
  assert.match((await send(/"(http:[^"]+)"$/.exec(String(odd.data.run_once))![1], { body: Buffer.from("item,qty\nhinge,4\n") })).text, /^Received "Parts final v2 ok\.csv"/);
  // what arrives must be what its ending says, and not too big
  for (const [file, body, words] of [["~/work/a.pdf", Buffer.from("<!doctype html>"), /not a real PDF inside/], ["~/work/a.png", Buffer.from("%PDF-1.7"), /not a real Picture \(PNG\) inside/],
    ["~/work/a.txt", Buffer.from("text\u0000with a zero"), /not a real Text inside/], ["~/work/a.docx", Buffer.from("MZ program"), /not a real Word file inside/], ["~/work/a.pdf", Buffer.alloc(0), /the file was empty/]] as const) {
    const a = await call("drafter", "show", "send_file_to_owner", { path: file, title: "A check" });
    assert.equal(a.error, false, a.text);
    const r = await send(/"(http:[^"]+)"$/.exec(String(a.data.run_once))![1], { body });
    assert.ok(r.status >= 400, file); assert.match(r.text, words);
  }
  const tooBig = await call("drafter", "show", "send_file_to_owner", { path: "~/work/huge.zip", title: "Everything" });
  const tooBigAnswer = await send(/"(http:[^"]+)"$/.exec(String(tooBig.data.run_once))![1], { length: String(100 * 1024 * 1024 + 1) });
  assert.equal(tooBigAnswer.status, 413); assert.match(tooBigAnswer.text, /over 100 MB/);
  // refusals at the tool: outside its home, a routine's turn, a practice turn, a bot with no computer
  refusedWith(await call("drafter", "show", "send_file_to_owner", { path: "/etc/hosts.txt", title: "Hosts" }), /outside your own home folder.*Nothing was sent/);
  turn("drafter", { owner: false });
  refusedWith(await call("drafter", "show", "send_file_to_owner", { path: "~/work/a.pdf", title: "A" }), /only in his own request or work he asked for/);
  turn("drafter", { test: true });
  refusedWith(await call("drafter", "show", "send_file_to_owner", { path: "~/work/a.pdf", title: "A" }), /practice turn, so nothing was sent/);
  endBotTurn("drafter", "chat");
  turn("talker");
  refusedWith(await call("talker", "show", "send_file_to_owner", { path: "~/work/a.pdf", title: "A" }), /no computer of your own/);
  endBotTurn("talker", "chat");

  /* ---------------- send_screenshot ---------------- */
  turn("drafter");
  // its screen is not up (no screen relay here)
  refusedWith(await call("drafter", "show", "send_screenshot", { caption: "Your poster so far" }), /screen is not up just now/);
  // a one-pixel picture stands in for the screen
  ownScreen.take = async () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
  const shot = items.length;
  const picture = await call("drafter", "show", "send_screenshot", { caption: "Your poster so far" });
  assert.equal(picture.error, false, picture.text); assert.equal(picture.data.status, "shown");
  assert.ok(!picture.text.includes("pcp_"), "the bot gets words back, not the picture");
  const image = items.slice(shot).find((i) => i.kind === "image") as Extract<Item, { kind: "image" }>;
  assert.equal(image.title, "Your poster so far"); assert.match(image.source ?? "", /^Drafter's computer, \d/);
  assert.match(image.payload.src, PICTURE_SRC); assert.equal(image.payload.w, 1);
  assert.ok(existsSync(path.join(pictureFolder(), image.payload.src.split("/").at(-1)!)), "kept with his PC's pictures, under the same rules");
  turn("drafter", { owner: false });
  refusedWith(await call("drafter", "show", "send_screenshot", { caption: "A" }), /only in his own request or work he asked for/);
  turn("drafter", { test: true });
  refusedWith(await call("drafter", "show", "send_screenshot", { caption: "A" }), /practice turn, so no picture was sent/);
  endBotTurn("drafter", "chat");
  turn("talker");
  refusedWith(await call("talker", "show", "send_screenshot", { caption: "A" }), /no computer of your own/);
  endBotTurn("talker", "chat");
  // the safety switch: nothing at all
  level = "paused";
  turn("drafter");
  const paused = await call("drafter", "show", "send_screenshot", { caption: "A" });
  assert.equal(paused.error, true);
  level = "open";
  endBotTurn("drafter", "chat");

  /* ---------------- in a piece of work he asked for (start_work), begun exactly as hq.work begins it ---------------- */
  {
    const drafter = getBot("drafter")!;
    // hq.work: withBot(bot, ..., { job_id: spec.id, origin, test, background: true, given_items, note }, workLane(bot)).
    // A bot with a computer does its work where its computer is, its main lane; his conversation moves to its twin.
    assert.equal(workLane(drafter), "chat"); assert.equal(conversationLane(drafter, true), "work");
    const task = createJob("task", "Make the open day pack", "Make the open day pack"); startJob(task, { current: false });
    db.prepare("UPDATE jobs SET summary = ? WHERE id = ?").run(JSON.stringify({ bot: "drafter", owner_asked: true }), task);
    endBotTurn("drafter", "chat"); endBotTurn("drafter", "work");
    takeOutClock.now = () => Date.now() + TAKE_OUT_LIFETIME + 1000; freeTakeOuts("drafter"); takeOutClock.now = () => Date.now();
    beginBotTurn("drafter", { job_id: task, origin: null, test: false, background: true, note: () => undefined }, workLane(drafter));
    // the drawing's original, fetched by the job's own line
    const inJob = await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House", files: ["a-101"] });
    assert.equal(inJob.error, false, inJob.text);
    const more = async () => fetches(String((await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House", files: ["a-101"] })).data.run_once))[0];
    const [jobFetch, spare, spareAfter] = [fetches(String(inJob.data.run_once))[0], await more(), await more()];
    const copied = await send(jobFetch.url, { method: "GET" });
    assert.equal(copied.status, 200, copied.text); assert.ok(copied.body.equals(readFileSync(a101.file)));
    // a file it made, sent by the job's own line: kept, and its card belongs to the job (shown in its result), with no
    // notice of its own (the job's finished notice covers it)
    const offerInJob = await call("drafter", "show", "send_file_to_owner", { path: "~/work/pack.pdf", title: "Open day pack" });
    assert.equal(offerInJob.error, false, offerInJob.text);
    const jobAddress = /"(http:[^"]+)"$/.exec(String(offerInJob.data.run_once))![1];
    const fromJob = items.length;
    const keptInJob = await send(jobAddress, { body: Buffer.from("%PDF-1.7\nThe pack\n") });
    assert.equal(keptInJob.status, 200, keptInJob.text); assert.match(keptInJob.text, /^Received "Open day pack\.pdf"/);
    const jobCard = items.slice(fromJob).find((i) => i.kind === "doc")!;
    assert.equal(jobCard.job_id, task, "the job's own card");
    assert.equal(db.prepare("SELECT COUNT(*) n FROM notifications WHERE source = ?").get(`file:${jobCard.id}`)!.n, 0);
    // a picture of its screen
    const shotInJob = items.length;
    assert.equal((await call("drafter", "show", "send_screenshot", { caption: "The pack so far" })).error, false);
    assert.equal(items.slice(shotInJob).find((i) => i.kind === "image")!.job_id, task);

    // his conversation meanwhile, on the twin (no computer there): no transfer to or from the computer the job is using,
    // and the job's addresses cannot be used from it; a picture of its screen still works
    const talk = `lh-drafter-${randomUUID()}`; noteRequester(talk, true);
    beginBotTurn("drafter", { job_id: talk, origin: null, test: false, background: false }, conversationLane(drafter, true));
    const twin = twinName("drafter");
    refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" }, twin, twinToken), /busy with a running job.*Copy it in that job/);
    refusedWith(await call("drafter", "show", "send_file_to_owner", { path: "~/work/a.pdf", title: "A" }, twin, twinToken), /busy with a running job.*Send it from that job/);
    assert.equal((await send(spare.url.replace("/drafter/", `/${twin}/`), { method: "GET" })).status, 404, "a job's address is not open from the twin's path");
    // (a key is spent by any try, so each check has its own address)
    const fileAddress = async () => /"(http:[^"]+)"$/.exec(String((await call("drafter", "show", "send_file_to_owner", { path: "~/work/b.pdf", title: "B" })).data.run_once))![1];
    const [jobAddress2, jobAddressAfter] = [await fileAddress(), await fileAddress()];
    assert.equal((await send(jobAddress2.replace("/drafter/", `/${twin}/`), { body: Buffer.from("%PDF-1.7\n") })).status, 404);
    assert.equal((await call("drafter", "show", "send_screenshot", { caption: "Your screen" }, twin, twinToken)).error, false);
    endBotTurn("drafter", "work");
    // the job has ended: what it was given closes with it
    finishJob(task, { spoken: "Done." }); endBotTurn("drafter", "chat");
    const late = await send(spareAfter.url, { method: "GET" });
    assert.equal(late.status, 409); assert.match(late.text, /request that asked for this address has ended/);
    const lateFile = await send(jobAddressAfter, { body: Buffer.from("%PDF-1.7\n") });
    assert.equal(lateFile.status, 409); assert.match(lateFile.text, /request that asked for this address has ended/);
    // work he did not ask for himself (a routine or another bot's) gets nothing, though it runs the same way
    const notHis = createJob("task", "A routine's tidy", "A routine's tidy"); startJob(notHis, { current: false });
    db.prepare("UPDATE jobs SET summary = ? WHERE id = ?").run(JSON.stringify({ bot: "drafter", owner_asked: false }), notHis);
    beginBotTurn("drafter", { job_id: notHis, origin: null, test: false, background: true }, workLane(drafter));
    refusedWith(await call("drafter", "drawings", "send_drawing_to_computer", { project: "Harbour House" }), /only in his own request or work he asked for/);
    refusedWith(await call("drafter", "show", "send_file_to_owner", { path: "~/work/a.pdf", title: "A" }), /only in his own request or work he asked for/);
    refusedWith(await call("drafter", "show", "send_screenshot", { caption: "A" }), /only in his own request or work he asked for/);
    endBotTurn("drafter", "chat");
  }

  console.log("Computer files: drawings to its computer, files to him, its screenshot, with every refusal, in his conversation and in work he asked for, pass.");
} finally {
  bus.off("item", onItem);
  uninstall();
  await toolbox.close();
}
