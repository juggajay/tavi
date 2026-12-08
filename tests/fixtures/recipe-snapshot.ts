// The joint recipes' outputs for a fixed set of inputs (Stage 20.2), so a test can show they don't change when their
// defaults come from the design rules table. Run by hand to write the snapshot, before a change:
//   npx tsx tests/fixtures/recipe-snapshot.ts > tests/fixtures/recipe-snapshot.json
import { JOINT_NAMES, runRecipe } from "../../src/shared/model3d/recipes/index.js";

/** Each recipe at its defaults, with other members, and with a few sizes given. */
export const SNAPSHOT_INPUTS: { name: string; input: Record<string, unknown> }[] = [
  ...JOINT_NAMES.map((name) => ({ name, input: {} })),
  { name: "mortise_tenon", input: { members: [[70, 70], [70, 70]] } },
  { name: "mortise_tenon", input: { members: [[140, 45], [90, 90]], params: { type: "through", peg: true } } },
  { name: "mortise_tenon", input: { members: [[120, 35], [90, 90]] } },
  { name: "bridle", input: { members: [[90, 45], [90, 45]], params: { layout: "tee" } } },
  { name: "bridle", input: { members: [[70, 42], [70, 42]] } },
  { name: "half_lap", input: { members: [[90, 35], [90, 35]], params: { layout: "cross" } } },
  { name: "half_lap", input: { members: [[140, 45], [90, 45]], params: { layout: "tee" } } },
  { name: "dovetail", input: { members: [[180, 22], [180, 22]], params: { tails: 4 } } },
  { name: "dovetail", input: { members: [[140, 19], [140, 19]], params: { slope: 6 } } },
  { name: "housing", input: { members: [[290, 32], [280, 32]], params: { stop: 20 } } },
  { name: "tongue_groove", input: { members: [[85, 21], [85, 21]] } },
  { name: "dowel", input: { members: [[70, 35], [70, 35]], params: { count: 3 } } },
  { name: "box_joint", input: { members: [[120, 12], [120, 12]] } },
  { name: "scarf", input: { members: [[140, 45], [140, 45]] } },
  // the scarf's kinds, bolts and plates (Stage 19.8), added at the merge with Stage 20, as they were before the scarf's
  // defaults were tied to the design rules
  { name: "scarf", input: { params: { kind: "stop_splayed" } } },
  { name: "scarf", input: { members: [[90, 90], [90, 90]], params: { kind: "stop_splayed", bolts: 3 } } },
  { name: "scarf", input: { members: [[90, 90], [90, 90]], params: { kind: "stop_splayed", length: 450, nib: 20, bolts: 2, bolt_diameter: 16 } } },
  { name: "scarf", input: { params: { kind: "tabled" } } },
  { name: "scarf", input: { members: [[140, 45], [140, 45]], params: { kind: "tabled", key: "wedges" } } },
  { name: "scarf", input: { params: { kind: "tabled", key: "none" } } },
  { name: "scarf", input: { members: [[140, 90], [140, 90]], params: { kind: "tabled", bolts: 2 } } },
  { name: "scarf", input: { params: { kind: "halved" } } },
  { name: "scarf", input: { members: [[90, 90], [90, 90]], params: { kind: "halved", plates: "steel" } } },
  { name: "scarf", input: { members: [[140, 45], [140, 45]], params: { kind: "halved", plates: "timber", bolts: 3 } } },
  { name: "scarf", input: { params: { kind: "plain", slope: 12 } } },
  { name: "mitre", input: { members: [[70, 19], [70, 19]], params: { angle: 30 } } },
  { name: "butt", input: { members: [[90, 45], [90, 45]], params: { layout: "tee" } } },
  { name: "birdsmouth", input: { members: [[190, 45], [90, 35]], params: { pitch: 30 } } },
];

/** What's compared: the model and what was assumed (the words a recipe says about its sizes may be added to, not this). */
export const snapshotOf = () => SNAPSHOT_INPUTS.map(({ name, input }) => ({ name, input, out: (() => { const r = runRecipe(name, input as never); return "error" in r ? { error: r.error } : { payload: r.payload, assumed: r.assumed }; })() }));

if (process.argv[1]?.endsWith("recipe-snapshot.ts")) process.stdout.write(JSON.stringify(snapshotOf(), null, 1) + "\n");
