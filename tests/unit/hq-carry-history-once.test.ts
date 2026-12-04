import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { db, MIGRATIONS } from "../../src/store/db.js";
import { prepareCopy } from "../../src/hq/carryOver.js";

const previous = path.join(TEST_DIR, "example-previous"), source = path.join(TEST_DIR, "example-source");
mkdirSync(previous); mkdirSync(source);
const old = new DatabaseSync(path.join(previous, "harness.db"));
for (const sql of MIGRATIONS) old.exec(sql);
const at = "2026-01-01T00:00:00.000Z", later = "2026-01-02T00:00:00.000Z";
const own = "Example saved message";
old.prepare(`INSERT INTO bots(id,name,role,soul,look,engine,"primary",fallbacks,servers,computer,voice,box,lead,created_at)
  VALUES('example','Example','Help','','{}','hermes',?,'[]','"all"',0,'ash','{}',1,?)`).run(JSON.stringify({ provider: "anthropic", model: "example-model" }), at);
old.prepare("INSERT INTO bot_rows VALUES(?,?,?,?,?,?,?)").run("example", 0, 1, 1, at, "message", JSON.stringify({ kind: "message", from: "owner", text: own, via: "typed" }));
old.prepare("INSERT INTO conversation_log(ts,role,channel,text,job_id) VALUES(?,'user','typed',?,'lh-example-00000000-0000-0000-0000-000000000000')").run(at, own);
old.close();
db.prepare("INSERT INTO conversation_log(ts,role,channel,text) VALUES(?,'user','typed',?)").run(at, own);
db.prepare("INSERT INTO conversation_log(ts,role,channel,text) VALUES(?,'user','typed',?)").run(later, own);
db.prepare("INSERT INTO conversation_log(ts,role,channel,text) VALUES(?,'user','typed','Example earlier history')").run(at);
await prepareCopy({ folder: TEST_DIR, previous, source, destination: path.join(TEST_DIR, "example-destination"), result: path.join(TEST_DIR, "example-result.json"), sourceStamp: "example-stamp" });
const prepared = new DatabaseSync(path.join(TEST_DIR, "harness.db"), { readOnly: true });
try {
  const messages = (prepared.prepare("SELECT body_json FROM bot_rows WHERE bot='example' ORDER BY seq").all() as { body_json: string }[]).map(row => JSON.parse(row.body_json).text);
  assert.equal(messages.filter(text => text === own).length, 2, "one retained row plus the distinct later source message");
  assert.equal(messages.filter(text => text === "Example earlier history").length, 1);
  assert.equal(messages.at(-1), own, "retained conversation stays after the imported source history");
} finally { prepared.close(); }
