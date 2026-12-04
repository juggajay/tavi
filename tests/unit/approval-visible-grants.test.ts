import "../isolate.js";
import assert from "node:assert/strict";
import { decide, onBrokerEvent, pendingApprovals, requestConnectorApproval, requestEmailApproval, reviseEmailApproval, saveDraft } from "../../src/broker/broker.js";
import { db } from "../../src/store/db.js";

const connector = requestConnectorApproval({ connector: "Made-up notes", tool: "mcp__made_up_notes__delete_note", input: { note_id: "made-up-note" }, summary: "Update the made-up note" });
assert.deepEqual(connector.rows?.slice(0, 2), [
  { label: "Connector", value: "Made-up notes" },
  { label: "Operation", value: "mcp__made_up_notes__delete_note" },
]);
assert.ok(connector.rows?.some(row => row.value === "made-up-note"));
assert.deepEqual(pendingApprovals().find(view => view.id === connector.id), connector);

const mail = { account: "Made-up account", to: ["to@example.test"], cc: ["cc@example.test"], bcc: ["bcc@example.test"], subject: "Made-up order", body: "Original words" };
const original = requestEmailApproval(saveDraft(mail));
for (const view of [original, pendingApprovals().find(view => view.id === original.id)!]) {
  assert.equal(view.account, mail.account);
  assert.deepEqual(view.to, mail.to);
  assert.deepEqual(view.cc, mail.cc);
  assert.deepEqual(view.bcc, mail.bcc);
}
const events: unknown[] = [];
const off = onBrokerEvent(event => { if (event.type === "approval") events.push(event); });
const change = { subject: mail.subject, body: "Buy 10 made-up panels", request_id: "made-up-screen-request" };
const revised = reviseEmailApproval(original.id, original.nonce, change);
off();
assert.deepEqual(revised.revision, { original_id: original.id, request_id: change.request_id });
assert.deepEqual(events, [{ type: "approval", approval: revised, replaces: original.id }]);
assert.throws(() => reviseEmailApproval(original.id, original.nonce, { body: "Buy 2 made-up panels" }), /already been handled/);
assert.equal((await decide(original.id, original.nonce, "approve")).status, "refused");
assert.deepEqual(revised.bcc, mail.bcc);
assert.equal((await decide(revised.id, revised.nonce, "approve")).status, "verified");
const sent = db.prepare("SELECT account,to_json,cc_json,bcc_json,subject,body FROM demo_outbox").get();
assert.deepEqual({ ...sent }, { account: mail.account, to_json: JSON.stringify(mail.to), cc_json: JSON.stringify(mail.cc), bcc_json: JSON.stringify(mail.bcc), subject: mail.subject, body: change.body });
console.log("Approval details expose the frozen connector operation and every email recipient; revisions identify their request and retain recipients.");
