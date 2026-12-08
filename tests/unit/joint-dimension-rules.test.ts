// Every joint the app can make has its sizes on its detail (December 2026). A set refused by its own drawing check
// because the drawing code didn't place a size it could have worked out is a fault in the drawing code, not the model:
// a mitre with a slip tenon was refused on every try ("the depth of the cut (84.9) isn't dimensioned") because the check
// asked for a size measured along the model's axes across a slanted cut, which no line of the section could give. Now
// what a detail must give is one list (jointMust), read by the detail that draws it and by check A23. This draws a
// made-up model of every joint recipe (each at its defaults and the snapshot's other inputs, every repair recipe with
// its survey) and of a mitred corner with each loose piece across it, and asks of each: every joint that isn't a plain
// butt has something it must give (a dimension rule), and the set passes the checks an issue must pass. A recipe added
// without a rule its detail can place fails here, by name.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { ISSUE_CHECKS, checkSet, summary } from "../../src/shared/drawing/checks.js";
import { jointMust } from "../../src/shared/drawing/joints.js";
import { JOINT_NAMES, runRecipe } from "../../src/shared/model3d/recipes/index.js";
import { SNAPSHOT_INPUTS } from "../fixtures/recipe-snapshot.js";
import { repairInput } from "../fixtures/repair-joints.js";
import { cornerPair } from "./mitre-tenon-fixture.js";
import type { ModelPayload } from "../../src/shared/protocol.js";

const input = (model: ModelPayload) => ({ model, title: "Sample joint", number: "SAM-SD-009", revision: "P1", status: "PRELIMINARY" as const, revisions: [{ rev: "P1", date: "09.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample job", client: "Sample client", drawn: "AB", date: "09.12.26" });

const cases: { what: string; model: ModelPayload }[] = [];
const seen = new Set<string>();
for (const c of [...SNAPSHOT_INPUTS, ...JOINT_NAMES.filter((n) => n.startsWith("repair_")).map((name) => ({ name, input: repairInput(name) }))]) {
  const input = c.name.startsWith("repair_") && !Object.keys(c.input).length ? repairInput(c.name) : c.input;
  const r = runRecipe(c.name, input);
  if ("error" in r) continue; // (a repair with no survey is refused, as it should be: its survey is the second entry)
  cases.push({ what: `${c.name} ${JSON.stringify(input)}`, model: r.payload });
  seen.add(c.name);
}
// (every recipe the app has is drawn at least once)
assert.deepEqual(JOINT_NAMES.filter((n) => !seen.has(n)), [], "recipes not drawn here");
for (const piece of ["tenon-turned", "tenon-square", "spline", "biscuit", "none"] as const)
  for (const mitre of ["cut", "stock"] as const) cases.push({ what: `mitred corner, ${mitre} mitre, ${piece}`, model: cornerPair(piece, mitre) });

const wrong: string[] = [];
for (const c of cases) {
  let s: ReturnType<typeof makeSet>;
  try {
    s = makeSet(input(c.model));
  } catch (e) {
    wrong.push(`${c.what}: not drawn: ${(e as Error).message}`);
    continue;
  }
  for (const t of s.joints.types) {
    if (t.butt || !t.letter) continue;
    const must = jointMust(t.insts[0], t.butt);
    if (!must.sizes.length && !must.words.length) wrong.push(`${c.what}: detail ${t.letter} (${t.kind}, ${t.name}) has no dimension rule: nothing it must give`);
  }
  const failed = checkSet(s, {}, ISSUE_CHECKS).filter((x) => !x.ok);
  if (failed.length) wrong.push(`${c.what}: refused at issue:\n${summary(failed)}`);
}

// the corners: one joint, a mitre with its loose piece, each piece's set-out on the detail
{
  const s = makeSet(input(cornerPair("spline")));
  assert.deepEqual(s.joints.types.map((t) => [t.kind, t.name, t.insts.length]), [["mitre", "MITRE, SPLINED", 1]]);
  const b = makeSet(input(cornerPair("biscuit", "cut")));
  assert.deepEqual(b.joints.types.map((t) => [t.kind, t.name]), [["mitre", "MITRE, BISCUITED"]]);
  const p = makeSet(input(cornerPair("none")));
  assert.deepEqual(p.joints.types.map((t) => [t.kind, t.name, t.sizesText]), [["mitre", "MITRE", "45° MITRE"]]);
}

assert.deepEqual(wrong, [], `\n${wrong.join("\n")}`);
console.log(`every joint's detail gives its sizes: ${cases.length} made-up joints drawn, ok`);
