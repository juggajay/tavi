import "../isolate.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DESIGN_RULES, JOINT_RULE_IDS as fromRules } from "../../src/shared/model3d/designRules.js";
import { JOINT_RULE_IDS } from "../../src/shared/model3d/jointRuleIds.js";

// The short list is exactly the rules that have a few words for the drawing, in the same order.
assert.deepEqual(JOINT_RULE_IDS, DESIGN_RULES.filter((r) => r.short).map((r) => r.id));
assert.equal(fromRules, JOINT_RULE_IDS, "designRules hands on the same list");
// Code the screens load reaches the ids without the rules' wording and sources.
for (const file of ["src/shared/drawing/joints.ts", "src/shared/model3d/meet.ts", "src/shared/model3d/check.ts"])
  assert.ok(!/from "[^"]*designRules(\.js)?"/.test(readFileSync(file, "utf8")), `${file} must not import designRules`);
console.log("Joint rule ids: the short list matches the rules, and screen code does not load the rules' wording.");
