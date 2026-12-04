import "../isolate.js";
import assert from "node:assert/strict";
import { handleV2 } from "../../src/gateway/api-v2.js";
import { createRoutine, getRoutine } from "../../src/store/proactive.js";
import { db } from "../../src/store/db.js";

const edit = async (id: string, body: unknown) => {
  let status = 0;
  await handleV2({ method: "POST" } as never, {} as never, new URL(`http://example.invalid/api/v2/routines/${id}`), {
    sameOrigin: () => true, readBody: async () => JSON.stringify(body), send: (_res, code) => { status = code; },
  });
  return status;
};
const daily = createRoutine({ title: "Fixture plant check", instructions: "Check the pretend plant", schedule: { kind: "daily", time: "09:00" } }).id;
const original = getRoutine(daily)!;
assert.equal(await edit(daily, { enabled: false, time: "not-a-time" }), 400);
assert.deepEqual(getRoutine(daily), original, "a rejected edit changes no reminder fields");
const once = createRoutine({ title: "Fixture visit", instructions: "A made-up visit", schedule: { kind: "once", at: "2098-06-04T09:00:00.000Z" } }).id;
const oneOff = getRoutine(once)!;
assert.equal(await edit(once, { enabled: false, time: "10:00" }), 400);
assert.deepEqual(getRoutine(once), oneOff, "a one-off edit cannot partly pause the reminder");
assert.equal(await edit(daily, { enabled: false, time: "11:15" }), 200);
assert.equal(getRoutine(daily)!.status, "paused");
assert.equal(JSON.parse(getRoutine(daily)!.schedule_json).time, "11:15");
assert.equal(await edit(daily, { enabled: true, time: "12:30" }), 200);
assert.equal(getRoutine(daily)!.status, "active");
assert.equal(JSON.parse(getRoutine(daily)!.schedule_json).time, "12:30");
const beforeFailure = getRoutine(daily)!;
db.exec("CREATE TRIGGER fixture_status_failure BEFORE UPDATE OF status ON routines BEGIN SELECT RAISE(ABORT, 'Fixture write refused'); END");
try {
  assert.equal(await edit(daily, { enabled: false, time: "13:00" }), 400);
  assert.deepEqual(getRoutine(daily), beforeFailure, "both writes roll back when persistence fails");
} finally { db.exec("DROP TRIGGER fixture_status_failure"); }
console.log("Reminder edits are all-or-nothing, including validation and persistence failures");
