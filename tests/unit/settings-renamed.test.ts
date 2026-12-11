// A setting given a new name keeps his choice (11 December 2026): voice.quick_thinking became conversation.quick_thinking
// when quicker thinking came to cover his typed lines too. The stored value moves across once, the old row goes, and a
// value already under the new name is kept.
import "../isolate.js";
import assert from "node:assert/strict";
const { db } = await import("../../src/store/db.js");
db.prepare("INSERT INTO settings (key, value) VALUES ('voice.quick_thinking', 'true')").run();
const { getSettings, updateSettings, RENAMED } = await import("../../src/store/settings.js");
assert.equal(RENAMED["conversation.quick_thinking"], "voice.quick_thinking");
assert.equal(getSettings()["conversation.quick_thinking"], true, "his choice is kept under the new name");
assert.equal(db.prepare("SELECT 1 FROM settings WHERE key = 'voice.quick_thinking'").get(), undefined, "the old row is gone");
assert.equal((db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE event = 'settings.renamed'").get() as { n: number }).n, 1);
assert.throws(() => updateSettings({ "voice.quick_thinking": false }, "brain"), /Unknown setting/);
updateSettings({ "conversation.quick_thinking": false }, "brain");
assert.equal(getSettings()["conversation.quick_thinking"], false);
console.log("settings-renamed: the old name's value moves to the new one once");
