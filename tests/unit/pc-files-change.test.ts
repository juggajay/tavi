// Level 2, Look and change files: pc_write, pc_make_folder, pc_move, pc_copy, pc_delete against made-up files in this
// test's own folder, through the fenced real file system. Nothing is ever written over; deleting only goes to the
// Recycle Bin (a made-up one here) and what it can't take is refused and left; protected and look-only places are
// never changed; links are never moved or deleted in place of what they lead to; the record line comes first.
import "../isolate.js";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { call, end, events, fakeAccess, fakeRecycle, fs, HOME, junction, put, TMP, turn, useFakes } from "./pc-files-kit.js";
import { pcFileTools } from "../../src/hq/pc/files/index.js";
import { COPY } from "../../src/hq/pc/files/change.js";
import { realFs, type PcFs } from "../../src/hq/pc/files/drivers.js";

const at = (...p: string[]) => path.join(HOME, ...p);
const read = (...p: string[]) => readFileSync(at(...p), "utf8");
const access = fakeAccess("pebble", 2);
const bin = fakeRecycle((p) => (/unrecyclable/i.test(p) ? "It is on a drive with no Recycle Bin (a network, USB or card drive), so it was not deleted. He can delete it himself." : null));
const restore = useFakes({ access: access.access, recycle: bin.recycle });
let ctx = turn("pebble");
const tools = () => pcFileTools(ctx);
const ok = async (name: string, args: Record<string, unknown>) => {
  const r = await call(tools(), name, args);
  assert.equal(r.error, false, `${name} ${JSON.stringify(args)}: ${r.text}`);
  return r;
};
const refused = async (name: string, args: Record<string, unknown>, words: RegExp) => {
  const r = await call(tools(), name, args);
  assert.equal(r.error, true, `${name} ${JSON.stringify(args)}: ${r.text}`);
  assert.match(r.text, words, `${name} ${JSON.stringify(args)}`);
  return r;
};
for (const d of [path.join(TMP, "Windows"), path.join(TMP, "Program Files", "Example App"), path.join(TMP, "tavi", "src"), at("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup")]) mkdirSync(d, { recursive: true });
put(path.join(TMP, "Program Files", "Example App", "readme.txt"), "an app's own file");

try {
  // ---- no way to delete anything of his: the file system part has no delete, only the Recycle Bin ----
  assert.deepEqual(Object.keys(realFs).sort(), ["append", "createNew", "discard", "lstat", "makeFolder", "move", "names", "openRead", "realpath"]);
  access.open(1);
  await refused("pc_write", { path: "Documents/x.txt", text: "x", how: "new" }, /this needs level 2/);
  await refused("pc_delete", { paths: ["Documents"] }, /this needs level 2/);
  access.open(2);

  // ---- pc_write: new (never over anything), replace (old copy to the Recycle Bin), add_to_end; text only ----
  await refused("pc_write", { path: "Documents/Notes/list.txt", text: "x", how: "new" }, /The folder Documents\\Notes isn't there\. Make it first with pc_make_folder/);
  await ok("pc_make_folder", { path: "Documents/Notes" });
  const mark = events.length;
  const wrote = await ok("pc_write", { path: "Documents/Notes/list.txt", text: "Timber for Lot 12\n", how: "new" });
  assert.equal(wrote.data.wrote, "Documents\\Notes\\list.txt");
  assert.equal(read("Documents", "Notes", "list.txt"), "Timber for Lot 12\n");
  const order = events.slice(mark);
  assert.ok(order.indexOf("note:pc_write:change:Wrote list.txt (Documents\\Notes)") < order.findIndex((e) => e.startsWith("fs:createNew")), "recorded before it was written");
  await refused("pc_write", { path: "Documents/Notes/list.txt", text: "something else", how: "new" }, /Something is already at Documents\\Notes\\list\.txt, and nothing is ever written over/);
  assert.equal(read("Documents", "Notes", "list.txt"), "Timber for Lot 12\n", "unchanged");
  for (const name of ["run.bat", "run.cmd", "run.ps1", "a.vbs", "app.exe", "link.lnk", "Quote.docx", "noext"]) await refused("pc_write", { path: `Documents/Notes/${name}`, text: "x", how: "new" }, /Only text files can be written/);
  await ok("pc_write", { path: "Documents/Notes/list.txt", text: "More timber\n", how: "add_to_end" });
  assert.equal(read("Documents", "Notes", "list.txt"), "Timber for Lot 12\nMore timber\n");
  put("Documents/Notes/wide.txt", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("one;", "utf16le")]));
  await ok("pc_write", { path: "Documents/Notes/wide.txt", text: "two", how: "add_to_end" });
  assert.equal(readFileSync(at("Documents", "Notes", "wide.txt")).subarray(2).toString("utf16le"), "one;two", "a UTF-16 file gets UTF-16");
  put("Documents/Notes/plan.txt", "the old plan");
  const replaced = await ok("pc_write", { path: "Documents/Notes/plan.txt", text: "the new plan", how: "replace" });
  assert.equal(replaced.data.old_copy, "In the Recycle Bin.");
  assert.equal(read("Documents", "Notes", "plan.txt"), "the new plan");
  assert.ok(readdirSync(bin.bin).some((n) => n.endsWith("plan.txt") && readFileSync(path.join(bin.bin, n), "utf8") === "the old plan"), "the old copy is in the Recycle Bin");
  put("Documents/unrecyclable.txt", "keep me");
  await refused("pc_write", { path: "Documents/unrecyclable.txt", text: "x", how: "replace" }, /no Recycle Bin .* So unrecyclable\.txt was not changed/);
  assert.equal(read("Documents", "unrecyclable.txt"), "keep me");
  await refused("pc_write", { path: "Documents/Notes/missing.txt", text: "x", how: "add_to_end" }, /Nothing is at Documents\\Notes\\missing\.txt/);

  // ---- protected and look-only places are never changed ----
  for (const [p, words] of [
    [path.join(TMP, "Windows", "notes.txt"), /^Windows' own folder can be looked at but never changed/],
    [path.join(TMP, "Program Files", "Example App", "notes.txt"), /^Program Files can be looked at but never changed/],
    [path.join(TMP, "tavi", "src", "notes.txt"), /^Tavi's own program can be looked at but never changed/],
    [at("AppData", "Roaming", "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "run.txt"), /^The Startup folder can be looked at but never changed/],
    [at(".ssh", "config.txt"), /^\.ssh holds keys/],
    [at("Projects", ".env"), /^\.env holds keys/],
  ] as const) {
    mkdirSync(path.dirname(p), { recursive: true });
    await refused("pc_write", { path: p, text: "x", how: "new" }, words);
    assert.ok(!existsSync(p), `nothing was written at ${p}`);
    assert.equal(access.lines.at(-1)!.kind, "refused");
  }
  await refused("pc_write", { path: path.join(TMP, "Program Files", "Example App", "readme.txt"), text: "x", how: "add_to_end" }, /^Program Files can be looked at but never changed/);
  assert.equal(readFileSync(path.join(TMP, "Program Files", "Example App", "readme.txt"), "utf8"), "an app's own file");

  // ---- pc_make_folder: missing folders above it too; never over anything ----
  const made = await ok("pc_make_folder", { path: "Documents/Jobs/Lot 12/Photos" });
  assert.equal(made.data.made, "Documents\\Jobs\\Lot 12\\Photos");
  assert.ok(existsSync(at("Documents", "Jobs", "Lot 12", "Photos")));
  await refused("pc_make_folder", { path: "Documents/Jobs" }, /Something is already at Documents\\Jobs/);
  await refused("pc_make_folder", { path: "Documents/CON" }, /not a plain path/);
  await refused("pc_make_folder", { path: path.join(TMP, "Windows", "New") }, /^Windows' own folder/);

  // ---- pc_move: rename, into a folder; never over anything; not into itself; folders checked inside ----
  await ok("pc_move", { from: "Documents/Notes/list.txt", to: "Documents/Notes/timber list.txt" });
  assert.ok(!existsSync(at("Documents", "Notes", "list.txt")) && read("Documents", "Notes", "timber list.txt").startsWith("Timber"));
  const into = await ok("pc_move", { from: "Documents/Notes/timber list.txt", to: "Documents/Jobs" });
  assert.equal(into.data.to, "Documents\\Jobs\\timber list.txt");
  put("Documents/a.txt", "A");
  put("Documents/b.txt", "B");
  put("Documents/Jobs/a.txt", "another A");
  await refused("pc_move", { from: "Documents/a.txt", to: "Documents/b.txt" }, /Something is already at Documents\\b\.txt, and nothing is ever written over/);
  await refused("pc_move", { from: "Documents/a.txt", to: "Documents/Jobs" }, /Documents\\Jobs already has a a\.txt, and nothing is ever written over/);
  assert.deepEqual([read("Documents", "a.txt"), read("Documents", "b.txt"), read("Documents", "Jobs", "a.txt")], ["A", "B", "another A"], "nothing was written over");
  await refused("pc_move", { from: "Documents/Jobs", to: "Documents/Jobs/Lot 12" }, /can't go inside itself/);
  put("Documents/Old backup/.ssh/id_made_up", "made up");
  await refused("pc_move", { from: "Documents/Old backup", to: "Documents/Older backup" }, /Documents\\Old backup holds something protected: \.ssh holds keys/);
  mkdirSync(at("Documents", "Linked stuff"), { recursive: true });
  junction(at("Documents", "Jobs"), at("Documents", "Linked stuff", "to jobs"));
  await refused("pc_move", { from: "Documents/Linked stuff", to: "Documents/Moved stuff" }, /holds a link to another place/);
  junction(at("Documents", "Jobs"), at("Documents", "Shortcut to Jobs"));
  await refused("pc_move", { from: "Documents/Shortcut to Jobs", to: "Documents/Renamed shortcut" }, /is a link to another place\. Name the place it leads to \(Documents\\Jobs\) instead/);
  await refused("pc_move", { from: "Documents/a.txt", to: path.join(TMP, "Windows") }, /^Windows' own folder/);
  await refused("pc_move", { from: "Documents", to: "Papers" }, /^His Documents folder can't be changed as a whole/);
  await refused("pc_move", { from: path.join(TMP, "Program Files", "Example App", "readme.txt"), to: "Documents" }, /^Program Files can be looked at but never changed/);
  const moveMark = events.length;
  await ok("pc_move", { from: "Documents/a.txt", to: "Documents/a moved.txt" });
  const moves = events.slice(moveMark);
  assert.ok(moves.findIndex((e) => e.startsWith("note:pc_move:change:Moved a.txt (Documents) to Documents\\a moved.txt")) < moves.findIndex((e) => e.startsWith("fs:move")));

  // ---- pc_copy: a file, a folder (links and protected places left out), never over anything, limits ----
  const copied = await ok("pc_copy", { from: "Documents/b.txt", to: "Documents/Jobs" });
  assert.equal(copied.data.to, "Documents\\Jobs\\b.txt");
  assert.equal(read("Documents", "Jobs", "b.txt"), "B");
  await refused("pc_copy", { from: "Documents/b.txt", to: "Documents/Jobs" }, /already has a b\.txt/);
  put("Documents/Kit/one.txt", "one");
  put("Documents/Kit/sub/two.txt", "two");
  put("Documents/Kit/.env", "made up");
  junction(at("Documents", "Jobs"), at("Documents", "Kit", "jobs link"));
  const kit = await ok("pc_copy", { from: "Documents/Kit", to: "Documents/Kit copy" });
  assert.equal(kit.data.files, 2);
  assert.equal(kit.data.left_out_count, 2);
  assert.deepEqual(readdirSync(at("Documents", "Kit copy")).sort(), ["one.txt", "sub"]);
  assert.equal(read("Documents", "Kit copy", "sub", "two.txt"), "two");
  const savedCopy = { ...COPY };
  COPY.files = 1;
  await refused("pc_copy", { from: "Documents/Kit", to: "Documents/Kit copy 2" }, /too big to copy in one go .* 1 file was copied into Documents\\Kit copy 2 before it stopped/);
  Object.assign(COPY, savedCopy);
  await refused("pc_copy", { from: "Documents/Old backup/.ssh/id_made_up", to: "Documents" }, /^\.ssh holds keys/);
  await refused("pc_copy", { from: "Documents/b.txt", to: path.join(TMP, "Program Files") }, /^Program Files can be looked at/);

  // ---- pc_delete: to the Recycle Bin only; what it can't take, links, protected and whole places are left ----
  const delMark = events.length;
  const gone = await ok("pc_delete", { paths: ["Documents/b.txt", "Documents/Jobs/b.txt"] });
  assert.deepEqual(gone.data.recycled, ["Documents\\b.txt", "Documents\\Jobs\\b.txt"]);
  assert.ok(!existsSync(at("Documents", "b.txt")) && !existsSync(at("Documents", "Jobs", "b.txt")));
  assert.deepEqual(bin.asked.slice(-2).map((p) => p.toLowerCase()), [at("Documents", "b.txt"), at("Documents", "Jobs", "b.txt")].map((p) => p.toLowerCase()));
  assert.ok(events.slice(delMark).every((e) => !e.startsWith("fs:discard") && !e.startsWith("fs:move")), "only the Recycle Bin took them");
  assert.deepEqual(access.lines.slice(-2).map((l) => [l.words, l.state]), [["Moved b.txt (Documents) to the Recycle Bin", "done"], ["Moved b.txt (Documents\\Jobs) to the Recycle Bin", "done"]]);
  const kept = await call(tools(), "pc_delete", { paths: ["Documents/unrecyclable.txt"] });
  assert.equal(kept.error, true);
  assert.match(String((kept.data.not_deleted as { why: string }[])[0].why), /no Recycle Bin/);
  assert.equal(read("Documents", "unrecyclable.txt"), "keep me");
  assert.equal(access.lines.at(-1)!.state, "failed");
  const mixed = await call(tools(), "pc_delete", { paths: ["Documents/Shortcut to Jobs", "Documents/Old backup", "Documents", ".ssh", path.join(TMP, "Windows"), "Documents/a moved.txt"] });
  assert.equal(mixed.error, false, mixed.text);
  assert.deepEqual(mixed.data.recycled, ["Documents\\a moved.txt"]);
  const whys = (mixed.data.not_deleted as { path: string; why: string }[]).map((n) => n.why);
  for (const words of [/is a link to another place/, /holds something protected/, /^His Documents folder can't be changed as a whole/, /^\.ssh holds keys/, /^Windows' own folder/]) assert.ok(whys.some((w) => words.test(w)), `${words}: ${whys.join(" | ")}`);
  assert.ok(existsSync(at("Documents", "Jobs", "a.txt")), "what the link leads to is untouched");
  assert.ok(existsSync(at("Documents", "Old backup", ".ssh", "id_made_up")));
  await assert.rejects(call(tools(), "pc_delete", { paths: Array.from({ length: 21 }, (_, i) => `Documents/x${i}.txt`) }), "no more than 20 at once");

  // ---- stopping at once: access closes part-way through a folder copy ----
  for (let i = 0; i < 30; i++) put(`Documents/Big/file ${i}.txt`, `file ${i}`);
  const slow: PcFs = { ...fs, createNew: async (f) => { await new Promise((r) => setTimeout(r, 60)); return fs.createNew(f); } };
  const restoreSlow = useFakes({ access: access.access, recycle: bin.recycle, fsOverride: slow });
  const copying = call(tools(), "pc_copy", { from: "Documents/Big", to: "Documents/Big copy" });
  await new Promise((r) => setTimeout(r, 400));
  access.close();
  const stopped = await copying;
  assert.equal(stopped.error, true);
  assert.match(stopped.text, /^Access to his PC closed, so it stopped part-way\. \d+ files? (was|were) copied into Documents\\Big copy before it stopped\.$/);
  assert.ok(readdirSync(at("Documents", "Big copy")).length < 30, "it did not finish");
  restoreSlow();
  console.log("pc-files-change: write, make folder, move, copy, delete; never over anything; Recycle Bin only; protected places; links; record first; stopping: ok");
} finally {
  end("pebble");
  restore();
}
void ctx;
