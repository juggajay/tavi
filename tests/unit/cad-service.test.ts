// The CAD engine as a service on the PC: nothing starts until the first model that needs it; results are kept by a
// hash of the parts, so the same model again is instant; one job at a time; a job that takes too long, or a worker
// that dies, comes back as a plain sentence and the next job still works (a fresh worker); a missing or broken
// engine says plainly that it isn't installed and that npm install in Tavi's folder fixes it. Made-up models.
import { TEST_DIR } from "../isolate.js"; // first
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, cadKey, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { readCadInfo } from "../../src/shared/model3d/cadWire.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, CASES, DOOR } from "./cad-fixtures.js";

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
assert.equal(cadEngineState().started, false, "nothing starts on import");

// Refused before any engine starts: the input checks' own plain sentence.
const bad = await cadModel({ parts: [{ ...clone(DOOR.parts[2]), joints: [{ kind: "tenon", mate: "nobody" }] }] });
assert.equal(bad.ok, false);
if (!bad.ok) {
  assert.equal(bad.why, "refused");
  assert.match(bad.error, /^Part 1 \(Top rail\), joint 1 \(mate\): there's no part "nobody"/);
}
assert.equal(cadEngineState().started, false, "a model refused at the door starts nothing");

// The first job starts the engine; the same parts again come from the cache, the very same bytes.
const first = await cadModel(DOOR);
assert.ok(first.ok, "the door builds");
assert.equal(first.cached, false);
assert.equal(cadEngineState().started, true);
assert.ok((cadEngineState().lastJob?.load_ms ?? 0) > 0, "the first job loaded the engine");
assert.equal(cadKey(clone(DOOR)), cadKey(DOOR), "the same parts, the same key");
const again = await cadModel(clone(DOOR));
assert.ok(again.ok && again.cached);
if (again.ok) assert.equal(again.bytes, first.bytes);
// a note, sizes shown on the model or who chose the joints don't change the solids: still the cache
const noted = await cadModel({ ...clone(DOOR), note: "A changed note", dims: [{ a: [0, 0, 0], b: [500, 0, 0] }] });
assert.ok(noted.ok && noted.cached);
// a changed size does
const longer = clone(DOOR);
longer.parts[2].joints = [{ kind: "tenon", mate: "stile_l", length: 30 }, { kind: "tenon", mate: "stile_r" }];
const changed = await cadModel(longer);
assert.ok(changed.ok && !changed.cached);
if (changed.ok) assert.deepEqual(readCadInfo(changed.bytes).parts.find((p) => p.id === "rail_t")!.size, [450, 22, 70]);
assert.equal(cadEngineState().cached, 2);

// One at a time: two at once both finish, in order.
const [x, y] = await Promise.all([cadModel(CASES.housing), cadModel(CASES.rebate)]);
assert.ok(x.ok && y.ok);
assert.equal(cadEngineState().jobs, 4);

// Too long: a plain sentence, the worker is stopped, and the next job works in a fresh one.
const slow = await cadModel(BOOKCASE, { timeoutMs: 5 });
assert.equal(slow.ok, false);
if (!slow.ok) {
  assert.equal(slow.why, "too-long");
  assert.equal(slow.error, "Working out that model took too long (over 5 ms), so it was stopped. Try fewer holes or simpler edges, or show it as smaller models.");
}
assert.equal(cadEngineState().started, false);
const after = await cadModel(CASES.tenon_blind);
assert.ok(after.ok, "the next job works");
assert.equal(cadEngineState().restarts, 1);

// A worker that dies part-way: a plain sentence, and the next job works.
const dying = cadModel(BOOKCASE);
setTimeout(() => cadForTests.killWorker(), 30);
const died = await dying;
assert.equal(died.ok, false);
if (!died.ok) {
  assert.equal(died.why, "stopped");
  assert.equal(died.error, "The CAD engine stopped while working out that model. It starts afresh for the next one: try again.");
}
const next = await cadModel(CASES.tenon_through);
assert.ok(next.ok, "the next job works after a crash");

// Not installed: the package missing, or its WebAssembly broken. Plain words, and nothing else is touched.
await stopCadEngine();
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
const missing = await cadModel(CASES.half_lap);
assert.equal(missing.ok, false);
if (!missing.ok) {
  assert.equal(missing.why, "not-installed");
  assert.equal(missing.error, CAD_NOT_INSTALLED);
}
assert.match(CAD_NOT_INSTALLED, /^The CAD engine isn't installed on this PC.*Running npm install in Tavi's folder fixes it\.$/);
const junk = path.join(TEST_DIR, "broken.wasm");
writeFileSync(junk, "not WebAssembly at all");
cadForTests.setPackages({ wasm: junk });
const broken = await cadModel(CASES.half_lap);
assert.ok(!broken.ok && broken.why === "not-installed" && broken.error === CAD_NOT_INSTALLED);
cadForTests.setPackages();
const back = await cadModel(CASES.half_lap);
assert.ok(back.ok, "once installed it works, with no restart of Tavi");

// Idle: the worker is let go after a while, and starts again on demand.
cadForTests.setIdle(50);
await cadModel(CASES.dovetail);
await new Promise((r) => setTimeout(r, 400));
assert.equal(cadEngineState().started, false, "an idle engine gives its memory back");
assert.ok((await cadModel(CASES.fillet_top)).ok);
await stopCadEngine();
console.log("CAD service: lazy, cached by the parts, one at a time, too-long and a dead worker answered plainly and recovered, missing engine said plainly, idle engine let go.");
