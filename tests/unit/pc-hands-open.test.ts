// What pc_open may open: a file or folder by its full path (its real path asked of the protected places first), a
// program by name, or a web address. Tavi's own pages, network and device paths, hidden parts of files, environment
// variables and password managers stay closed. The real-path finder is replaced: nothing outside this test is looked at.
import assert from "node:assert/strict";
import { setPcProtect } from "../../src/hq/pc/contract.js";
import { openDeps, openTarget, placeWords } from "../../src/hq/pc/hands/open.js";

const asked: { real: string; write: boolean }[] = [];
setPcProtect((real, write) => {
  asked.push({ real, write });
  return /\\\.ssh(\\|$)/i.test(real) ? "Your .ssh folder (sign-in keys) stays closed, even with access open." : null;
});
// Made-up paths only: a short name and a junction resolve to their long, real places; anything else does not exist.
const made: Record<string, string> = {
  "C:\\Users\\you\\Documents\\Quote.docx": "C:\\Users\\you\\Documents\\Quote.docx",
  "C:\\Users\\you\\DOCUME~1\\Quote.docx": "C:\\Users\\you\\Documents\\Quote.docx",
  "C:\\Users\\you\\Desktop\\keys": "C:\\Users\\you\\.ssh",
  "C:\\Users\\you\\Desktop\\share": "\\\\server\\share",
  "C:\\Windows\\notepad.exe": "C:\\Windows\\notepad.exe",
};
const realBefore = openDeps.real;
openDeps.real = (p) => { const r = made[p]; if (!r) throw Object.assign(new Error("no such file"), { code: "ENOENT" }); return r; };
const home = process.env.USERPROFILE;
process.env.USERPROFILE = "C:\\Users\\you";

const target = (raw: string) => { const t = openTarget(raw); assert.ok(typeof t !== "string", `${raw}: ${t}`); return t; };
const refused = (raw: string, words: RegExp) => { const t = openTarget(raw); assert.equal(typeof t, "string", `refused: ${raw}`); assert.match(t as string, words, raw); };

/* ---------------- files and folders: the real path, asked of the protected places ---------------- */
let t = target("C:\\Users\\you\\Documents\\Quote.docx");
assert.deepEqual(t, { kind: "file", target: "C:\\Users\\you\\Documents\\Quote.docx", shown: "C:\\Users\\you\\Documents\\Quote.docx", record: "Quote.docx (Documents)" });
assert.deepEqual(asked.at(-1), { real: "C:\\Users\\you\\Documents\\Quote.docx", write: false }, "asked of the protected places, as a look (opening changes nothing)");
t = target("C:/Users/you/DOCUME~1/Quote.docx");
assert.equal(t.target, "C:\\Users\\you\\Documents\\Quote.docx", "a short name opens the real file, and that is what is asked about");
assert.equal(asked.at(-1)?.real, "C:\\Users\\you\\Documents\\Quote.docx");
refused("C:\\Users\\you\\Desktop\\keys", /^Your \.ssh folder \(sign-in keys\) stays closed, even with access open\.$/);
assert.equal(asked.at(-1)?.real, "C:\\Users\\you\\.ssh", "a junction is followed to where it really leads before asking");
refused("C:\\Users\\you\\Desktop\\share", /network or device path, which stays closed/);
refused("C:\\Users\\you\\nothing-here.txt", /^There is no C:\\Users\\you\\nothing-here\.txt on his PC\. Check the path, or find it with pc_find\./);
refused("C:\\Users\\you\\Documents\\Quote.docx:hidden", /hidden part of a file, which stays closed/);
refused("C:\\Users\\you\\%USERNAME%\\Documents", /characters a path or name cannot have/);
refused("C:\\Users\\you\\*\\Documents", /characters a path or name cannot have/);
refused("\\\\server\\share\\x.txt", /^Network and device paths stay closed/);
refused("\\\\?\\C:\\Windows", /^Network and device paths stay closed/);
refused("\\\\.\\PhysicalDrive0", /^Network and device paths stay closed/);
refused("Documents\\Quote.docx", /^Give the full path, starting with the drive/);
target("file:///C:/Windows/notepad.exe");
assert.equal(asked.at(-1)?.real, "C:\\Windows\\notepad.exe", "a file address is a path like any other");
refused("file://fileserver/share/x.txt", /^Network and device paths stay closed/);
assert.equal(placeWords("C:\\Users\\you\\Documents\\Quotes\\Quote v2.docx"), "Quote v2.docx (Documents\\Quotes)");
assert.equal(placeWords("C:\\Users\\you\\notes.txt"), "notes.txt (his home folder)");
assert.equal(placeWords("D:\\Jobs\\plan.pdf"), "plan.pdf (D:\\Jobs)");

/* ---------------- programs by name ---------------- */
assert.deepEqual(target("notepad"), { kind: "program", target: "notepad", shown: "notepad", record: "notepad" });
assert.equal(target("excel.exe").kind, "program");
assert.equal(target("Microsoft Edge").kind, "program");
refused("Tavi", /^Tavi is already open; the hands keep off its window/);
refused("tavi.exe", /^Tavi is already open/);
refused("KeePassXC", /^Password managers stay closed, even with access open/);
refused("bitwarden", /^Password managers stay closed/);
refused("1Password.exe", /^Password managers stay closed/);
refused("notepad & calc", /^I can open a file or folder by its full path/);

/* ---------------- web addresses, email, settings ---------------- */
t = target("https://example.com/quotes?id=42&token=made-up-secret");
assert.equal(t.kind, "web");
assert.equal(t.target, "https://example.com/quotes?id=42&token=made-up-secret", "opened as given");
assert.equal(t.record, "https://example.com/quotes", "the record keeps no question part (it can hold a sign-in token)");
for (const own of ["http://localhost:3100/", "http://127.0.0.1:3100/approve", "http://[::1]:3091/", "https://100.64.0.0:3100/", "http://tavi.example.com:3090/", "http://0.0.0.0/", "http://app.localhost/"])
  refused(own, /^Tavi's own pages stay closed to the hands, even with access open\. Nothing was opened\.$/);
assert.equal(target("mailto:someone@example.com?subject=Quote").record, "a new email", "the record keeps no address or words");
assert.equal(target("ms-settings:display").shown, "Windows settings (display)");
refused("javascript:alert(1)", /not javascript: addresses/);
refused("ms-msdt:/id", /not ms-msdt: addresses/);
refused("search-ms:query=x", /not search-ms: addresses/);
refused("https://", /web address is not complete/);
refused("", /^I can open a file or folder/);
refused("notepad\u0000", /^I can open a file or folder/);
for (const raw of ["C:\\Users\\you\\nothing-here.txt", "ms-msdt:/id", "Tavi", "KeePassXC", "\\\\server\\share"])
  assert.match(openTarget(raw) as string, /Nothing was opened\.$/, `${raw}: says nothing was done`);

openDeps.real = realBefore;
process.env.USERPROFILE = home;
setPcProtect(null);
console.log("pc-hands-open: ok");
