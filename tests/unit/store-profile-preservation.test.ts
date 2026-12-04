import "../isolate.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { db } from "../../src/store/db.js";
import { decideHeld, editUser, readSoul, readUser, saveSoul, saveUserFile } from "../../src/profile/profile.js";

const said = { trust: "user" as const, source: "said" };
const originalText = "# About Nemi\nOwner-written introduction.\n\n## Basics\nName: Nemi Venn\n\n## Work\n- Made-up blue panel\n  Keep this for stage two.\n\n## Custom notes\nKeep the made-up receipt.\n";
saveUserFile(originalText, "you (PC)");
editUser({ op: "add", section: "Life", text: "Enjoys made-up walks" }, said);
assert.ok(readUser().startsWith(originalText), "an addition preserves all existing prose and formatting");
editUser({ op: "patch", match: "blue panel", text: "Made-up green panel" }, said);
assert.ok(readUser().includes("  Keep this for stage two."));
assert.ok(readUser().includes("Name: Nemi Venn"));
assert.ok(readUser().includes("## Custom notes\nKeep the made-up receipt."));
editUser({ op: "remove", match: "green panel" }, said);
assert.ok(!readUser().includes("green panel"));
assert.ok(readUser().includes("  Keep this for stage two."), "unparsed text is never silently removed");
const held = editUser({ op: "add", section: "People", text: "Made-up friend Ravo" }, { trust: "external", source: "made-up note" });
const beforeUser = readUser(), beforeSoul = readSoul();
const changes = () => db.prepare("SELECT COUNT(*) n FROM profile_changes").get()!.n;
const beforeChanges = changes();
const write = fs.writeFileSync, flush = fs.fsyncSync;
let injected = 0;
try {
  fs.writeFileSync = ((file, data, options) => {
    injected++;
    write(file, String(data).slice(0, 16), options);
    throw Object.assign(new Error("made-up disk full"), { code: "ENOSPC" });
  }) as typeof fs.writeFileSync;
  syncBuiltinESMExports();
  for (const save of [
    () => editUser({ op: "add", section: "Life", text: "Made-up new fact" }, said),
    () => saveUserFile("# Made-up replacement\n", "you (PC)"),
    () => saveSoul("# Made-up voice\n", "you (PC)"),
    () => decideHeld(held.id, true),
  ]) {
    assert.throws(save, /made-up disk full/);
    assert.equal(readUser(), beforeUser);
    assert.equal(readSoul(), beforeSoul);
    assert.equal(changes(), beforeChanges);
  }
  assert.equal(injected, 4);
  fs.writeFileSync = write;
  fs.fsyncSync = (() => { throw new Error("made-up flush failure"); }) as typeof fs.fsyncSync;
  syncBuiltinESMExports();
  assert.throws(() => saveUserFile("# Made-up replacement\n", "you (PC)"), /made-up flush failure/);
  assert.equal(readUser(), beforeUser);
} finally {
  fs.writeFileSync = write;
  fs.fsyncSync = flush;
  syncBuiltinESMExports();
}
assert.equal(db.prepare("SELECT status FROM profile_changes WHERE id=?").get(held.id)!.status, "held");
decideHeld(held.id, true);
assert.ok(readUser().includes("Made-up friend Ravo"));
saveSoul("# Made-up voice\n", "you (PC)");
assert.equal(readSoul(), "# Made-up voice\n");
console.log("profile: prose, continuation lines, short writes, flush failures and held retries pass");
