// pc_copy_to_tavi (into Tavi's own files, under "From your PC") and pc_send_to_computer (a one-time address on the
// toolbox listener, fetched by the bot's own computer). The listener runs on a random local port; a made-up bot
// client fetches from it. The files are made-up ones in this test's own folder, read through the fenced file system.
import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fakeAccountProtection } from "../fake-hermes.js";
import { call, end, fakeAccess, HOME, junction, put, turn, useFakes } from "./pc-files-kit.js";
import { createBot, getBot } from "../../src/hq/bots.js";
import { startToolbox, type SafetyLevel } from "../../src/hq/toolbox/index.js";
import { pcFileTools } from "../../src/hq/pc/files/index.js";
import { PC_DIR, PC_LABEL } from "../../src/hq/pc/files/tavi.js";
import { TAKE_OUT_LIFETIME, takeOutClock } from "../../src/hq/pc/files/takeOut.js";
import { stopRenderWorkers } from "../../src/drawings/engine.js";
import { db } from "../../src/store/db.js";

fakeAccountProtection();
let level: SafetyLevel = "open";
const toolbox = await startToolbox({ host: "127.0.0.1", port: 0, level: () => level, tokenFor: () => null, resolveAddress: (id) => (getBot(id) ? { bot: id, lane: "chat" } : null) });
createBot({ id: "pebble", name: "Pebble", computer: true });
createBot({ id: "talker", name: "Talker" });
const access = fakeAccess("pebble", 1);
const restore = useFakes({ access: access.access });
let ctx = turn("pebble");
const tools = () => pcFileTools(ctx);
put("Documents/Quote v2.txt", "The quote: 1,234.00 in all.");
put("Documents/Site notes.txt", "Site meeting notes.");
put("Documents/Window sizes.csv", "Window,Width\nW01,1810\n");
put(".ssh/id_made_up", "not a key");

const lineOf = (text: string) => /^mkdir -p "\$HOME\/work" && curl --fail-with-body --silent --show-error --max-time 600 -o "\$HOME\/work\/([^"]+)" "(http:\/\/127\.0\.0\.1:\d+)\/take-out\/([a-z0-9-]+)\/([A-Za-z0-9_-]{43})"$/.exec(text);
const urlOf = (r: { data: Record<string, unknown> }) => { const m = lineOf(String(r.data.run_once)); assert.ok(m, String(r.data.run_once)); return `${m[2]}/take-out/${m[3]}/${m[4]}`; };
const fetchIt = async (url: string, method = "GET") => { const res = await fetch(url, { method }); return { status: res.status, body: Buffer.from(await res.arrayBuffer()) }; };
const address = async (p = "Documents/Quote v2.txt") => { const r = await call(tools(), "pc_send_to_computer", { path: p }); assert.equal(r.error, false, r.text); return urlOf(r); };

try {
  // ---- pc_send_to_computer: the line, the bytes, once ----
  const first = await call(tools(), "pc_send_to_computer", { path: "Documents/Quote v2.txt" });
  assert.equal(first.error, false, first.text);
  assert.equal(first.data.status, "ready_to_fetch");
  const m = lineOf(String(first.data.run_once));
  assert.ok(m, String(first.data.run_once));
  assert.equal(m[1], "Quote v2.txt");
  assert.equal(m[2], toolbox.baseUrl, "the address is on the toolbox listener");
  assert.equal(m[3], "pebble");
  assert.equal(Buffer.from(m[4], "base64url").length, 32, "the key is 256 random bits");
  assert.match(String(first.data.how), /once, for 10 minutes/);
  assert.deepEqual(access.lines.at(-1), { tool: "pc_send_to_computer", kind: "look", words: "Gave Pebble a one-time address for Quote v2.txt (Documents)", state: "done", after: undefined });
  const url = urlOf(first);
  assert.equal((await fetchIt(url, "POST")).status, 405);
  const got = await fetchIt(url);
  assert.equal(got.status, 200);
  assert.equal(got.body.toString(), "The quote: 1,234.00 in all.");
  for (let i = 0; i < 50 && access.lines.at(-1)!.state === "noted"; i++) await new Promise((r) => setTimeout(r, 20)); // the line is finished as the last byte leaves
  assert.deepEqual(access.lines.at(-1), { tool: "pc_send_to_computer", kind: "look", words: "Sent Quote v2.txt (Documents) to Pebble's computer", state: "done", after: "1 KB" });
  const again = await fetchIt(url);
  assert.equal(again.status, 404);
  assert.match(again.body.toString(), /That address is not open/);
  const key = m[4];
  assert.ok(!JSON.stringify(access.lines).includes(key) && !JSON.stringify(db.prepare("SELECT * FROM audit_log").all()).includes(key), "the key is never written down");

  // ---- only for that bot, that request, that opening of access, with the safety switch open ----
  const other = await address();
  assert.equal((await fetchIt(other.replace("/pebble/", "/talker/"))).status, 404, "another bot's path");
  assert.equal((await fetchIt(other)).status, 404, "and the key was spent by that try");
  const ended = await address();
  end("pebble");
  assert.equal((await fetchIt(ended)).status, 409);
  ctx = turn("pebble");
  const closed = await address();
  access.close();
  access.open(1);
  const afterClose = await fetchIt(closed);
  assert.equal(afterClose.status, 403);
  assert.match(afterClose.body.toString(), /Access to his PC has closed since this address was given/);
  const switched = await address();
  level = "paused";
  assert.equal((await fetchIt(switched)).status, 503);
  level = "open";
  const late = await address();
  takeOutClock.now = () => Date.now() + TAKE_OUT_LIFETIME + 1000;
  assert.equal((await fetchIt(late)).status, 404, "an address lasts ten minutes");
  takeOutClock.now = () => Date.now();

  // ---- the file is checked again when it is fetched ----
  const changed = await address();
  rmSync(path.join(HOME, "Documents", "Quote v2.txt"));
  writeFileSync(path.join(HOME, "Documents", "Quote v2.txt"), "A different file under the same name.");
  const changedAnswer = await fetchIt(changed);
  assert.equal(changedAnswer.status, 409);
  assert.match(changedAnswer.body.toString(), /changed after this address was given/);
  put("Documents/Swap/plain.txt", "plain");
  const swapped = await address("Documents/Swap/plain.txt");
  rmSync(path.join(HOME, "Documents", "Swap"), { recursive: true });
  junction(path.join(HOME, ".ssh"), path.join(HOME, "Documents", "Swap"));
  writeFileSync(path.join(HOME, ".ssh", "plain.txt"), "behind the junction");
  assert.equal((await fetchIt(swapped)).status, 409, "a folder swapped for a junction: no longer where it was");

  // ---- who may ask, and for what ----
  const refused = async (args: Record<string, unknown>, words: RegExp, t = tools()) => {
    const r = await call(t, "pc_send_to_computer", args);
    assert.equal(r.error, true, r.text);
    assert.match(r.text, words);
  };
  await refused({ path: "Documents" }, /is a folder\. Name one file in it/);
  await refused({ path: ".ssh/id_made_up" }, /^\.ssh holds keys/);
  await refused({ path: "\\\\server\\share\\x.txt" }, /not a plain path/);
  end("pebble");
  const talker = fakeAccess("talker", 1);
  const restoreTalker = useFakes({ access: talker.access });
  const talkerTurn = turn("talker");
  await refused({ path: "Documents/Site notes.txt" }, /no computer of your own/, pcFileTools(talkerTurn));
  end("talker");
  restoreTalker();
  useFakes({ access: access.access });
  const work = turn("pebble", "work");
  await refused({ path: "Documents/Site notes.txt" }, /computer is busy with a running job/, pcFileTools(work));
  end("pebble", "work");
  ctx = turn("pebble");

  // ---- pc_copy_to_tavi: into Tavi's files under "From your PC", the same contents not copied twice ----
  const copy = await call(tools(), "pc_copy_to_tavi", { paths: ["Documents/Site notes.txt", "Documents/Window sizes.csv"] });
  assert.equal(copy.error, false, copy.text);
  assert.deepEqual((copy.data.copied as { name: string; from: string }[]).map((c) => [c.name, c.from]), [["Site notes.txt", "Documents\\Site notes.txt"], ["Window sizes.csv", "Documents\\Window sizes.csv"]]);
  assert.match(String(copy.data.where), /under "From your PC"/);
  assert.equal(readFileSync(path.join(PC_DIR, "Site notes.txt"), "utf8"), "Site meeting notes.");
  const folder = db.prepare("SELECT * FROM folders WHERE path = ?").get(path.resolve(PC_DIR)) as { label: string; kind: string; enabled: number };
  assert.deepEqual([folder.label, folder.kind, folder.enabled], [PC_LABEL, "linked", 1]);
  const doc = db.prepare("SELECT meta_json FROM docs WHERE path = ?").get(path.join(PC_DIR, "Site notes.txt")) as { meta_json: string } | undefined;
  assert.ok(doc, "it is in Tavi's files");
  assert.deepEqual(JSON.parse(doc.meta_json).from, { pc: "Documents\\Site notes.txt" });
  // In Files (desktop viewer, and the phone's list from show_files): their own group, "From your PC", in no job.
  const { listEverything } = await import("../../src/files/everything.js");
  const listed = listEverything({ group: "pc" });
  assert.deepEqual(listed.groups.find((g) => g.id === "pc"), { id: "pc", label: "From your PC", count: 2 });
  assert.deepEqual(listed.entries.map((e) => [e.name, e.group, e.job]).sort(), [["Site notes.txt", "pc", ""], ["Window sizes.csv", "pc", ""]]);
  assert.ok(!listEverything({ group: "documents" }).entries.some((e) => e.name === "Site notes.txt"), "not mixed in with his documents as if from a job");
  assert.deepEqual(access.lines.slice(-2).map((l) => [l.words, l.state]), [["Copied Site notes.txt (Documents) into Tavi's files", "done"], ["Copied Window sizes.csv (Documents) into Tavi's files", "done"]]);
  const twice = await call(tools(), "pc_copy_to_tavi", { paths: ["Documents/Site notes.txt"] });
  assert.equal((twice.data.copied as { already_there?: boolean }[])[0].already_there, true);
  writeFileSync(path.join(HOME, "Documents", "Site notes.txt"), "Newer site meeting notes.");
  const newer = await call(tools(), "pc_copy_to_tavi", { paths: ["Documents/Site notes.txt"] });
  assert.equal((newer.data.copied as { name: string }[])[0].name, "Site notes (2).txt");
  assert.deepEqual(readdirSync(PC_DIR).sort(), ["Site notes (2).txt", "Site notes.txt", "Window sizes.csv"], "nothing half-arrived is left");
  for (const [paths, words] of [[["Documents"], /is a folder\. Name the files in it/], [[".ssh/id_made_up"], /^\.ssh holds keys/], [["Documents/Site notes.txt", "Documents/Nope.txt"], /Nothing is at Documents\\Nope\.txt/]] as const) {
    const r = await call(tools(), "pc_copy_to_tavi", { paths });
    assert.equal(r.error, true, r.text);
    assert.match(r.text, words);
  }
  assert.ok(!existsSync(path.join(PC_DIR, "Site notes (3).txt")), "a refused list copies nothing");
  await assert.rejects(call(tools(), "pc_copy_to_tavi", { paths: Array.from({ length: 21 }, () => "Documents/Site notes.txt") }), "no more than 20 at once");

  // ---- when the listener closes, its addresses close with it ----
  const open = await address("Documents/Window sizes.csv");
  await toolbox.close();
  await assert.rejects(fetch(open));
  await refused({ path: "Documents/Window sizes.csv" }, /toolbox is not ready/);
  console.log("pc-files-send: send to its computer (once, bound, checked again), copy into Tavi's files: ok");
} finally {
  end("pebble");
  end("pebble", "work");
  end("talker");
  restore();
  await toolbox.close().catch(() => {});
  stopRenderWorkers();
}
