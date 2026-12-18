// bring_in_drawing all the way into the drawings: a made-up bot client sends real PDFs to the real toolbox listener, the
// owner's tap is made through the broker, and the project's own PDF reader checks and reads the files. Without that
// reader (.venv) this file says so and stops; bring-in-tool.test.ts covers everything that needs no reader.
import "../isolate.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { TEST_DIR } from "../isolate.js";
import { fakeAccountProtection } from "../fake-hermes.js";
import { db } from "../../src/store/db.js";
import { createBot, getBot, toolboxToken } from "../../src/hq/bots.js";
import { beginBotTurn, endBotTurn, startToolbox } from "../../src/hq/toolbox/index.js";
import { noteRequester } from "../../src/hq/turns/requester.js";
import { HOLD_DIR, installBringIn } from "../../src/drawings/bringIn.js";
import { DRAWINGS_DIR } from "../../src/drawings/library.js";
import { decide, expireDue, pendingApprovals, type ApprovalView } from "../../src/broker/broker.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { createJob, finishJob, startJob } from "../../src/store/jobs.js";
import { JOBS_DIR } from "../../src/browser/worker.js";
import { createTurns } from "../../src/hq/turns/index.js";
import { rowsOf } from "../../src/hq/rows.js";
import type { Engine } from "../../src/hq/contract.js";

const PY = path.join(process.cwd(), ".venv", "Scripts", "python.exe");
if (!existsSync(PY)) {
  console.log("(no Python here: bringing a drawing into the library wasn't tried)");
  process.exit(0);
}
process.env.LH_NO_VISION = "1"; // titles and revisions come from each made-up sheet's own words, never a model
fakeAccountProtection();
const toolbox = await startToolbox({ host: "127.0.0.1", port: 0, level: () => "open", tokenFor: (id) => (getBot(id) ? toolboxToken(id) : null) });
const posts: { bot: string; text: string }[] = [];
const uninstall = installBringIn({ post: (bot, text) => { posts.push({ bot, text }); }, level: () => "open" });
createBot({ id: "drafter", name: "Drafter", computer: true });
createBot({ id: "talker", name: "Talker" });

/** One A3 sheet with a text layer and a title block the reader can read: its number, title and revision. */
const words = (x: number, y: number, s: string, h = 2.5) => ({ t: "text", at: [x, y], s, h, anchor: "start", base: "baseline", layer: "TITLE" });
function sheet(no: string, rev: string, note: string) {
  const prims = [
    ...Array.from({ length: 8 }, (_, i) => words(20, 270 - i * 8, `${note} general note ${i + 1}: a made-up line of words so the page has a text layer to read.`, 3)),
    words(330, 80, "PROJECT"), words(350, 80, "Made-up house"), words(330, 70, "TITLE"), words(330, 64, "GROUND FLOOR PLAN", 3.5),
    words(330, 50, "SCALE"), words(350, 50, "1:100"), words(330, 40, "DATE"), words(350, 40, "01.12.26"),
    words(330, 30, "DRAWING"), words(350, 30, "NO."), words(330, 22, no, 4), words(330, 12, "REV"), words(345, 12, rev, 4),
  ];
  return Buffer.from(setPdf([{ prims, meta: {} }] as never, { title: note }));
}
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const kb = (b: Buffer) => `${Math.max(1, Math.round(b.length / 1024))} KB`;

let rpc = 1;
async function call(bot: string, args: Record<string, unknown>) {
  const response = await fetch(`${toolbox.baseUrl}/mcp/${bot}/drawings`, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${toolboxToken(bot)}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpc++, method: "tools/call", params: { name: "bring_in_drawing", arguments: args } }),
  });
  const result = (await response.json()).result as { isError?: boolean; content: { text: string }[] };
  const text = result.content.map((c) => c.text).join("\n");
  return { error: result.isError === true, text, data: JSON.parse(text) as Record<string, string> };
}
function ownerTurn(bot: string) {
  const job = `lh-${bot}-${randomUUID()}`;
  noteRequester(job, true);
  return beginBotTurn(bot, { job_id: job, origin: null, test: false, background: false });
}
const ask = { drawing_set: "Lot 12", page: "https://plans.example.com/jobs/12/sheets?token=made-up-secret", site: "Example Plans" };
const addressOf = (run: string) => /"(http:[^"]+)"$/.exec(run)?.[1] ?? "";
async function upload(bot: string, args: Record<string, unknown>, body: Buffer) {
  const a = await call(bot, { ...ask, ...args });
  assert.equal(a.error, false, a.text);
  const r = await fetch(addressOf(a.data.run_once), { method: "POST", body: new Uint8Array(body) });
  return { status: r.status, text: await r.text() };
}
const waiting = (name: string) => pendingApprovals().find((v) => v.operation === "drawing.bring_in" && v.subject.includes(`"${name}"`));
const row = (v: ApprovalView, label: string) => v.rows?.find((r) => r.label === label)?.value;
const held = () => (existsSync(HOLD_DIR) ? readdirSync(HOLD_DIR) : []);
async function until(ok: () => boolean, ms = 10_000) {
  const end = Date.now() + ms;
  while (!ok()) { assert.ok(Date.now() < end, "the expected result arrived in time"); await new Promise((r) => setTimeout(r, 20)); }
}
const fileRow = (hash: string) => {
  const r = db.prepare("SELECT project, name, status FROM drawing_files WHERE hash = ?").get(hash) as { project: string; name: string; status: string } | undefined;
  return r && { ...r };
};
const sheetStatus = (hash: string) => (db.prepare("SELECT status FROM sheets WHERE file_hash = ?").get(hash) as { status: string } | undefined)?.status;
function filesUnder(dir: string, out = new Map<string, string>()) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, out);
    else { const s = statSync(p); out.set(p, `${s.size}:${s.mtimeMs}`); }
  }
  return out;
}

// A website job of the talker's, finished, with what it downloaded in its own folder (Tavi's own browser on this PC).
function websiteJob(bot: string, status: "done" | "running") {
  const job = createJob("browser", "browser", "Fetch the site's plans");
  db.prepare("UPDATE jobs SET summary = ? WHERE id = ?").run(JSON.stringify({ bot }), job);
  if (status === "done") finishJob(job, { status: "done", spoken: "Done." }); else startJob(job, { current: false });
  mkdirSync(path.join(JOBS_DIR, job, "profile"), { recursive: true });
  writeFileSync(path.join(JOBS_DIR, job, "playwright.json"), "{}");
  return job;
}
const done = websiteJob("talker", "done");
const older = sheet("A-105", "A", "older download"), newest = sheet("A-106", "A", "newest download"), profileCopy = sheet("A-107", "A", "inside the profile");
writeFileSync(path.join(JOBS_DIR, done, "older.pdf"), older);
utimesSync(path.join(JOBS_DIR, done, "older.pdf"), new Date(Date.now() - 600_000), new Date(Date.now() - 600_000));
writeFileSync(path.join(JOBS_DIR, done, "plans.pdf"), newest);
writeFileSync(path.join(JOBS_DIR, done, "profile", "cached.pdf"), profileCopy);
utimesSync(path.join(JOBS_DIR, done, "profile", "cached.pdf"), new Date(Date.now() + 600_000), new Date(Date.now() + 600_000));
const running = websiteJob("talker", "running");
const others = websiteJob("drafter", "done");
writeFileSync(path.join(JOBS_DIR, others, "plans.pdf"), sheet("A-108", "A", "another bot's download"));
const empty = websiteJob("talker", "done");

const before = filesUnder(TEST_DIR);
try {
  // ---- a good PDF: held, and the owner asked in plain words ----
  ownerTurn("drafter");
  const revB = sheet("A-101", "B", "first issue");
  const sent = await upload("drafter", { name: "A-101.pdf", sheet: "A-101", revision: "B" }, revB);
  assert.equal(sent.status, 200, sent.text);
  assert.equal(sent.text, `Received "A-101.pdf" (${kb(revB)}, 1 page). It waits for his OK; nothing is added until he approves. No app of his has the card up yet, so it is not in front of him: it will appear when he opens Tavi. Say that, and never say it is on his screen. Then wait: you will be told the result.\n`);
  const first = waiting("A-101.pdf")!;
  assert.equal(first.subject, `Add "A-101.pdf" (${kb(revB)}, 1 page) to the drawings for "Lot 12", brought in by Drafter from Example Plans (plans.example.com).`);
  assert.deepEqual(first.rows?.map((r) => r.label), ["Drawing set", "The site says", "Page", "Copy"]);
  assert.equal(row(first, "Drawing set"), '"Lot 12" is a new set.');
  assert.equal(row(first, "The site says"), "sheet A-101, revision B");
  assert.equal(row(first, "Page"), "https://plans.example.com/jobs/12/sheets", "never the address's private part");
  assert.match(row(first, "Copy")!, /^As the site had it on \d{1,2} \w+ \d{4}\.$/);
  assert.ok(!JSON.stringify(db.prepare("SELECT * FROM approvals").all()).includes("made-up-secret"));
  const wait = Date.parse(first.expires_at) - Date.now();
  assert.ok(wait > 29 * 60_000 && wait <= 30 * 60_000, "the owner has 30 minutes");
  assert.equal(held().length, 1);
  assert.ok(!existsSync(path.join(DRAWINGS_DIR, "Lot 12")), "nothing is in the library before his tap");
  assert.equal(fileRow(sha(revB)), undefined);

  // ---- his tap: into the set's folder, read at once, and the result for the bot ----
  const added = await decide(first.id, first.nonce, "approve");
  assert.equal(added.status, "verified", added.message);
  assert.equal(added.message, 'Added "A-101.pdf" to the drawings for "Lot 12". It is read and ready: A-101 Rev B. Show it with show_drawing, project "Lot 12".');
  assert.deepEqual(readFileSync(path.join(DRAWINGS_DIR, "Lot 12", "A-101.pdf")), revB);
  assert.deepEqual(fileRow(sha(revB)), { project: "Lot 12", name: "A-101.pdf", status: "ready" });
  assert.equal(sheetStatus(sha(revB)), "current");
  assert.deepEqual(held(), [], "the held copy is gone once it is in");
  // The request had no card in a conversation (no turn queue here), so the result is posted as a line there.
  assert.deepEqual(posts, [{ bot: "drafter", text: added.message }]);
  endBotTurn("drafter");

  // ---- the same name again: kept beside it, the older sheet superseded, nothing deleted ----
  ownerTurn("drafter");
  const revC = sheet("A-101", "C", "second issue");
  assert.equal((await upload("drafter", { name: "a-101.PDF", drawing_set: "lot 12" }, revC)).status, 200);
  const second = waiting("a-101.pdf")!;
  assert.match(second.subject, /to the drawings for "Lot 12"/, "an existing set, whatever its capitals");
  assert.equal(row(second, "Drawing set"), undefined);
  assert.equal(row(second, "Already there"), 'A file called "a-101.pdf" is already in this set. It is kept, not deleted, and its sheets show as superseded where this copy is a newer revision.');
  const replaced = await decide(second.id, second.nonce, "approve");
  const day = /"Brought in (\d{4}-\d{2}-\d{2})"/.exec(replaced.message)?.[1];
  assert.ok(day, replaced.message);
  assert.equal(replaced.message, `Added "a-101.pdf" to the drawings for "Lot 12" (in its "Brought in ${day}" folder, beside the older copy). It is read and ready: A-101 Rev C. Show it with show_drawing, project "Lot 12".`);
  assert.deepEqual(readFileSync(path.join(DRAWINGS_DIR, "Lot 12", "A-101.pdf")), revB, "the older copy is untouched");
  assert.deepEqual(readFileSync(path.join(DRAWINGS_DIR, "Lot 12", `Brought in ${day}`, "a-101.pdf")), revC);
  assert.equal(sheetStatus(sha(revB)), "superseded");
  assert.equal(sheetStatus(sha(revC)), "current");
  endBotTurn("drafter");

  // ---- what the reader refuses, and a file the library already has: nothing is kept ----
  ownerTurn("drafter");
  const locked = path.join(TEST_DIR, "locked.pdf");
  execFileSync(PY, ["-I", "-c", "import pymupdf, sys\nd = pymupdf.open()\nd.new_page()\nd.save(sys.argv[1], encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw='made-up', owner_pw='made-up-too')", locked], { windowsHide: true });
  const refused: [string, Buffer, number, RegExp][] = [
    ["a PDF header with rubbish after it", Buffer.concat([Buffer.from("%PDF-1.7\n%made-up\n"), randomBytes(6000)]), 415, /^That file starts like a PDF but does not open as one/],
    ["a locked PDF", readFileSync(locked), 415, /^That PDF is locked with a password/],
    ["a file the library has", revB, 409, /^This exact file is already in the drawings for "Lot 12" as "A-101.pdf"\. Nothing new was taken; show that one\./],
  ];
  for (const [what, body, status, answer] of refused) {
    const r = await upload("drafter", { name: `${what}.pdf` }, body);
    assert.equal(r.status, status, `${what}: ${r.text}`);
    assert.match(r.text, answer, what);
    assert.deepEqual(held(), [], `nothing is kept from ${what}`);
  }

  // ---- three waiting at most; no, and no answer, both throw the held copy away ----
  for (const [i, no] of ["A-102", "A-103", "A-104"].entries()) assert.equal((await upload("drafter", { name: `${no}.pdf`, drawing_set: "Lot 14" }, sheet(no, "A", `held ${i}`))).status, 200);
  assert.equal(held().length, 3);
  const fourth = await call("drafter", { ...ask, name: "A-109.pdf" });
  assert.match(fourth.text, /already have 3 drawings waiting/);
  const no = waiting("A-102.pdf")!;
  const declined = await decide(no.id, no.nonce, "reject");
  assert.deepEqual([declined.status, declined.message], ["rejected", "Nothing was added. The copy that was waiting has been removed."]);
  await until(() => held().length === 2);
  const late = waiting("A-103.pdf")!;
  db.prepare("UPDATE approvals SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", late.id);
  assert.deepEqual(expireDue(), [late.id]);
  await until(() => held().length === 1);
  assert.deepEqual(Object.values(await decide(late.id, late.nonce, "approve")).slice(1), ["refused", "That one has already been handled."], "a tap after the time is up does nothing");
  const last = waiting("A-104.pdf")!;
  await decide(last.id, last.nonce, "reject");
  await until(() => held().length === 0);
  assert.ok(!existsSync(path.join(DRAWINGS_DIR, "Lot 14")), "nothing declined or unanswered reached the library");
  endBotTurn("drafter");

  // ---- the result goes to the request that asked: shown as a card there, then told to the bot ----
  const told: string[] = [];
  let answered = 0;
  const engine: Engine = {
    kind: "hermes", ready: async () => ({ ok: true }),
    async run(bot, input, on) {
      told.push(input.text);
      if (told.length === 1) answered = (await upload("drafter", { name: "A-110.pdf" }, sheet("A-110", "A", "through the conversation"))).status;
      on({ type: "done", text: told.length === 1 ? "It is on your screen for your OK." : "Here it is.", engine: bot.primary });
    },
  };
  const turns = createTurns({
    engineFor: () => engine, chatOnlyEngine: () => engine, getBot: (id) => getBot(id) ?? null, level: () => "open",
    beginBotTurn: (id, t) => { beginBotTurn(id, t); }, endBotTurn: (id) => { endBotTurn(id); }, noteBuiltinTool: () => undefined,
  });
  try {
    const postsBefore = posts.length;
    turns.ask("drafter", { text: "Show me the ground floor plan from the plans site", via: "typed", origin: null });
    await until(() => answered !== 0 && !!waiting("A-110.pdf"));
    assert.equal(answered, 200);
    const card = waiting("A-110.pdf")!;
    assert.ok(rowsOf("drafter", getBot("drafter")!.generation).some((r) => r.body.kind === "card" && r.body.card === "approval" && r.body.ref === card.id), "the card is in the bot's conversation");
    const result = await decide(card.id, card.nonce, "approve");
    await until(() => told.length === 2);
    assert.equal(told[1], `The owner approved: ${card.subject}. Result: ${result.message.replace(/[.!]+$/, "")}.`);
    assert.match(told[1], /Result: Added "A-110\.pdf" to the drawings for "Lot 12"\. It is read and ready: A-110 Rev A\. Show it with show_drawing, project "Lot 12"\.$/);
    assert.equal(posts.length, postsBefore, "told to the bot, so no extra line is posted");
    await until(() => turns.live("drafter").state === "idle");
  } finally { await turns.close(); }

  // ---- a website job's newest download, from its own folder only, for the bot that started it ----
  ownerTurn("talker");
  const job = await call("talker", { ...ask, name: "A-106.pdf", browser_job: done });
  assert.equal(job.error, false, job.text);
  assert.equal(job.data.status, "waiting_for_owner");
  const fromJob = waiting("A-106.pdf")!;
  const grant = JSON.parse((db.prepare("SELECT grant_json FROM approvals WHERE id = ?").get(fromJob.id) as { grant_json: string }).grant_json);
  assert.equal(grant.sha256, sha(newest), "the newest PDF at the top of the job's folder, not an older one or one inside its profile");
  assert.equal(grant.from_job, done);
  assert.match(fromJob.subject, /brought in by Talker from Example Plans/);
  assert.deepEqual(readFileSync(path.join(JOBS_DIR, done, "plans.pdf")), newest, "the job's own copy stays where it is");
  await decide(fromJob.id, fromJob.nonce, "reject");
  await until(() => held().length === 0);
  for (const [id, words] of [[running, /still running/], [others, /not one you started/], [empty, /saved no PDF/], ["job_0000000000000000", /No website job has that id/], ["../../harness", /not a website job's id/]] as const) {
    const r = await call("talker", { ...ask, name: "A-111.pdf", browser_job: id });
    assert.equal(r.error, true, r.text);
    assert.match(r.text, words);
  }
  endBotTurn("talker");

  // ---- nothing was written outside the holding folder, the set's folder and the library's own index ----
  const after = filesUnder(TEST_DIR);
  const allowed = [HOLD_DIR, path.join(DRAWINGS_DIR, "Lot 12"), path.join(DRAWINGS_DIR, ".index")].map((p) => p + path.sep);
  const changed = [...after].filter(([p, s]) => before.get(p) !== s).map(([p]) => p);
  const gone = [...before.keys()].filter((p) => !after.has(p));
  const outside = changed.filter((p) => !allowed.some((a) => p.startsWith(a)) && !/^harness\.db(-wal|-shm)?$/.test(path.relative(TEST_DIR, p)) && p !== locked);
  assert.deepEqual(outside, [], "nothing else on disk changed");
  assert.deepEqual(gone, [], "nothing that was there before was removed");
  assert.deepEqual(held(), []);
  console.log("bring-in library: held, approved into the set, read, told; declined and unanswered copies removed: ok");
} finally {
  endBotTurn("drafter");
  endBotTurn("talker");
  uninstall();
  await toolbox.close();
}
