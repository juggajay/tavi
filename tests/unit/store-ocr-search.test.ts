import "../isolate.js";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, statSync, renameSync } from "node:fs";
import path from "node:path";
import { DRAWINGS_DIR } from "../../src/drawings/library.js";
import { ensureManagedFolder } from "../../src/files/library.js";
import { db, nowIso } from "../../src/store/db.js";
import { listEverything } from "../../src/files/everything.js";

mkdirSync(DRAWINGS_DIR, { recursive: true });
const folder = ensureManagedFolder();
const file = path.join(DRAWINGS_DIR, "Made-up photo.png");
writeFileSync(file, "Made-up image bytes");
const id = "doc_0000000000000001", pdf = "a".repeat(64);
const at = nowIso(), stat = statSync(file), stamp = `${stat.size}:${stat.mtimeMs}`;
db.prepare("INSERT INTO docs(id,folder_id,project,path,name,type,mtime,size,parts,indexed_at) VALUES (?,?,'Made-up garden',?,'Made-up photo.png','image',?,?,0,?)").run(id, folder, file, Math.round(stat.mtimeMs), stat.size, at);
const pdfFile = path.join(DRAWINGS_DIR, "Made-up plan.pdf");
writeFileSync(pdfFile, "%PDF-1.4 Made-up");
db.prepare("INSERT INTO drawing_files(hash,path,name,project,status,added_at,folder_id) VALUES (?,?,'Made-up plan.pdf','Made-up garden','ready',?,?)").run(pdf, pdfFile, at, folder);
const pdfStat = statSync(pdfFile);
for (const [source, sourceStamp, page] of [[id, stamp, 1], [pdf, `${pdfStat.size}:${pdfStat.mtimeMs}`, 3]] as const) {
  db.prepare("INSERT INTO file_reads(id,stamp,state,total,done) VALUES (?,?,'ready',3,3)").run(source, sourceStamp);
  db.prepare("INSERT INTO file_read_fts VALUES (?,?, 'Moonflower made-up quote 420')").run(source, page);
}
let listing = listEverything({ q: "Moonflower" });
assert.equal(listing.total, 2, "OCR words find both photos and PDFs");
assert.equal(listing.entries.find(e => e.id === id)?.hit?.n, 0);
assert.equal(listing.entries.find(e => e.id === `dwg_${pdf}`)?.hit?.n, 2);
assert.match(listing.entries[0].hit!.where, /Moonflower/);
assert.equal(listEverything({ q: "Moonflower missingword" }).total, 0);
db.prepare("UPDATE file_reads SET stamp='stale' WHERE id=?").run(id);
assert.equal(listEverything({ q: "Moonflower" }).total, 1, "stale OCR is ignored");
db.prepare("UPDATE file_reads SET stamp=? WHERE id=?").run(stamp, id);
db.prepare("UPDATE folders SET enabled=0 WHERE id=?").run(folder);
assert.equal(listEverything({ q: "Moonflower" }).total, 0, "disabled sources are ignored");
db.prepare("UPDATE folders SET enabled=1 WHERE id=?").run(folder);
renameSync(file, path.join(DRAWINGS_DIR, "Made-up photo.retired"));
assert.equal(listEverything({ q: "Moonflower" }).total, 1, "missing sources are ignored");
console.log("Files OCR search: photo and PDF hits, page offsets, stale, disabled and missing sources pass");
