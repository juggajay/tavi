// The morning Health line (src/body/morning.ts): off by default; on, it goes once a day at his time, or when the Watch's
// packet for the day arrives if that is later (until late morning), never in quiet hours; its words are made in code from
// last night's figures and the day's joined-up lines (no model); nothing to say, no message. The setting's route.
// Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { addDays, atLocal } from "../../src/time.js";
import { morningSetting, morningTick, morningWords, setMorning } from "../../src/body/morning.js";
import { takeDays } from "../../src/body/packet.js";
import { SHORT_TRAINING } from "../../src/body/joined.js";
import { startSession } from "../../src/training/service.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const queued = () => (db.prepare("SELECT title, spoken, priority, source FROM notifications ORDER BY created_at").all() as { title: string; spoken: string; priority: string; source: string }[]).map(r => ({ ...r }));
const D = "2026-12-08", at = (day: string, h: number, m = 0) => atLocal(day, h, m);

assert.deepEqual(morningSetting(), { on: false, time: "07:00" }, "off unless he switches it on");
assert.equal(morningTick(at(D, 9)), null); assert.equal(queued().length, 0);
assert.throws(() => setMorning({ time: "7am" }), /07:00/); assert.throws(() => setMorning({ on: "yes" }), /on or off/);
setMorning({ on: true, time: "06:30" });

// The Watch in use: a night for each of the days before, then today's packet arrives at 7:40.
const night = (day: string, asleep: number, now: Date) => takeDays([{ day, values: { resting_pulse: 54, hrv_ms: 48 }, sleep: { asleep_min: asleep, in_bed_min: asleep + 20 } }], { via: "packet", now });
for (let i = 20; i >= 1; i--) night(addDays(D, -i), 450, at(addDays(D, -i), 7));
setSetting("body.watch_packet", JSON.stringify({ at: at(addDays(D, -1), 7).toISOString(), via: "packet" }));
assert.equal(morningTick(at(D, 6, 20)), null, "before his time");
assert.equal(morningTick(at(D, 6, 40)), null, "his time, but today's packet hasn't come: it waits");
startSession({ name: "Push" }, at(D, 7)); // a workout going: a training day
night(D, 320, at(D, 7, 40));
setSetting("body.watch_packet", JSON.stringify({ at: at(D, 7, 40).toISOString(), via: "packet" }));
const sent = morningTick(at(D, 7, 41));
assert.equal(sent, `Slept 5 h 20 (usual 7 h 25). ${SHORT_TRAINING}`, "made in code: last night and the first joined-up line");
assert.deepEqual(queued(), [{ title: "Health this morning", spoken: sent, priority: "normal", source: "health:morning" }]);
assert.equal(morningTick(at(D, 8)), null, "once a day"); assert.equal(queued().length, 1);

// The next day no packet comes: it waits until late morning, then goes without it (nothing joined: last night only?).
const E = addDays(D, 1);
assert.equal(morningTick(at(E, 6, 31)), null);
assert.equal(morningTick(at(E, 11, 1)), morningWords(at(E, 11, 1)), "late morning: it goes without the Watch");

// Quiet hours: never then.
const F = addDays(D, 2);
setSetting("quiet_start", "21:00"); setSetting("quiet_end", "08:00"); setMorning({ time: "06:00" });
setSetting("body.watch_packet", JSON.stringify({ at: at(addDays(D, -10), 7).toISOString(), via: "packet" })); // no Watch lately
night(F, 430, at(F, 5)); // a night that came in by the history import, say
assert.equal(morningTick(at(F, 6, 30)), null, "inside quiet hours");
assert.match(morningTick(at(F, 8, 1)) ?? "", /^Slept 7 h 10/, "as quiet hours end");
// Switched off: nothing.
setMorning({ on: false });
assert.equal(morningTick(at(addDays(D, 3), 9)), null);

// The route the desktop's Today uses.
const r = await rig();
try {
  assert.deepEqual((await r.request("/body/morning")).data, { on: false, time: "06:00" });
  const put = await r.request("/body/morning", "PUT", { on: true, time: "07:15" }, true);
  assert.equal(put.status, 200, put.text); assert.deepEqual(put.data, { on: true, time: "07:15" });
  assert.equal((await r.request("/body/morning", "PUT", { on: true, extra: 1 }, true)).status, 400);
} finally { await r.close(); }
console.log("Morning Health line: off by default; at his time or with the Watch's packet; never in quiet hours; made in code, once a day.");
