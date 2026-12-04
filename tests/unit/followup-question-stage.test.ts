import "../isolate.js";
import assert from "node:assert/strict";
import { addCommitment, getCommitment } from "../../src/store/proactive.js";
import { answerFollowUp, askFollowUp, nextWindow, type FollowUp } from "../../src/proactive/followups.js";
import { db } from "../../src/store/db.js";

const now = new Date("2026-12-07T01:00:00.000Z");
const event = new Date("2026-12-09T01:00:00.000Z");
for (const answer of ["done", "already_done"] as const) {
  const id = addCommitment({ title: "Violet frame inspection", owner: "user", kind: "inspect", event_at: event.toISOString(), due_at: event.toISOString(), ask_before: "Is the violet inspection still booked?", ask_after: "Did the violet inspection pass?" });
  const get = () => getCommitment(id) as FollowUp;
  askFollowUp(get(), now);
  assert.equal(get().stage, "after", "asking has already advanced the schedule");
  const reply = answerFollowUp(id, answer, {}, now);
  assert.equal(reply.status, "open", "confirming the booking keeps its later outcome question");
  assert.equal(reply.next_check_at, nextWindow(event).toISOString());
  assert.equal((db.prepare("SELECT answer FROM proactive_log WHERE item_id = ?").get(id) as { answer: string }).answer, answer);
  askFollowUp(get(), nextWindow(event));
  assert.equal(get().stage, null, "the final question has no next stage");
  const done = answerFollowUp(id, "done", {}, nextWindow(event));
  assert.equal(done.status, "done", "answering the outcome question finishes the item");
  assert.equal(done.next_check_at, null);
}
console.log("Follow-up answers use the question that was asked: passed");
