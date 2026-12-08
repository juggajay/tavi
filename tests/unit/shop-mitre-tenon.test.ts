// A lattice screen frame with mitred corners, each held by one slip tenon (reported December 2026 from another copy of
// the app; made-up model, tests/unit/mitre-tenon-fixture.ts). make_shop_drawing refused the set on its own check A23
// ("the depth of the cut (84.9) isn't dimensioned; what goes in (90) isn't dimensioned"), the four corners were scheduled
// twice (a "HALVING, 4 PLACES" between the rails and stiles and a slip tenon "housing", 8 places), the parts schedule
// said "2 LAPS", and the bot couldn't put it right. The corner is built each way a bot might build it: the mitre as a cut
// or as the stock's outline, the slip tenon upright (its diagonal on the mitre), turned 45 degrees square to the mitre,
// or drawn as a prism with that turned outline.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeSet } from "../../src/shared/drawing/sheets.js";
import { ISSUE_CHECKS, checkSet, summary } from "../../src/shared/drawing/checks.js";
import { makeRevision } from "../../src/drawings/shop.js";
import { type CornerWay, screenModel } from "./mitre-tenon-fixture.js";
import { newTurn } from "../../src/brain/turn.js";
import { recordJoint } from "../../src/brain/shopTools.js";
import { createItem, getItem } from "../../src/store/items.js";
import type { ModelPayload } from "../../src/shared/protocol.js";

const input = (model: ModelPayload) => ({ model, title: "Sample screen", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY" as const, revisions: [{ rev: "P1", date: "08.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample job", client: "Sample client", drawn: "AB", date: "08.12.26" });
const texts = (s: ReturnType<typeof makeSet>) => s.sheets.flatMap((sh) => sh.prims.flatMap((p) => (p.t === "text" ? [p.s] : [])));
const WAYS: CornerWay[] = [
  { mitre: "cut", tenon: "square" },
  { mitre: "stock", tenon: "turned" },
  { mitre: "stock", tenon: "diamond" },
  { mitre: "cut", tenon: "turned" },
];

// every symptom found, so a failing run lists them all rather than the first
const wrong: string[] = [];
const expect = (ok: boolean, what: string) => {
  if (!ok) wrong.push(what);
};

for (const way of WAYS) {
  const tag = `mitre ${way.mitre}, tenon ${way.tenon}`;
  const model = screenModel(way, { lattice: false });
  const s = makeSet(input(model));
  const tenonMark = s.parts.find((p) => p.name.startsWith("Slip tenon"))!.mark;
  const corner = s.joints.types.filter((t) => t.insts.some((j) => j.parts.some((i) => s.parts[i].mark === tenonMark)));
  // (a) one joint at each corner: a mitre, its slip tenon with it; no halving, no lap; 4 places
  expect(corner.length === 1, `${tag}: the corners are scheduled as ${corner.length} joints (${corner.map((t) => `${t.letter} ${t.name} ${t.insts.length} places`).join("; ")})`);
  expect(!s.joints.types.some((t) => t.kind === "halving"), `${tag}: a halving is scheduled (${s.joints.types.filter((t) => t.kind === "halving").map((t) => `${t.letter} ${t.title}`).join("; ")})`);
  const c = corner[0];
  if (c) {
    expect(c.kind === "mitre", `${tag}: the corner is a ${c.kind}`);
    expect(c.insts.length === 4, `${tag}: the corner is ${c.insts.length} places`);
    expect(c.fixMarks.includes(tenonMark) && c.insts.every((j) => j.fixings.some((f) => s.parts[f.part].mark === tenonMark)), `${tag}: the slip tenon isn't with its mitre`);
  }
  // (b) the set passes the checks an issue must pass: every size the detail needs is on it
  const failed = checkSet(s, {}, ISSUE_CHECKS).filter((x) => !x.ok);
  expect(!failed.length, `${tag}: refused at issue:\n${summary(failed)}`);
  const all = checkSet(s).filter((x) => !x.ok && x.id !== "A16");
  expect(!all.length, `${tag}: checks:\n${summary(all)}`);
  // (f) the parts schedule's words: mitres, housings, the rebate, mortises; no laps
  const words = texts(s).join(" ");
  expect(!/\bLAPS?\b/.test(words), `${tag}: the set says LAP`);
  expect(/MITRE BOTH ENDS/.test(words), `${tag}: the parts schedule doesn't say the members are mitred`);
  if (c) {
    // (c) the title's slip tenon size is the part's; (e) 4 places
    const jd = s.details.find((d) => d.letter === c.letter)!;
    const mark = s.marks[tenonMark - 1].first;
    const size = [mark.T, mark.W, mark.L].map((v) => String(Math.round(v * 10) / 10)).join(" x ");
    const under = texts(s).filter((t) => t.includes("PLACES") || t.includes("SLIP TENON"));
    expect(under.some((t) => t.includes(`${size} SLIP TENON`)), `${tag}: the slip tenon's size (${size}) isn't said: ${under.join(" | ")}`);
    expect(!words.includes("50 X 70"), `${tag}: the record's stale size 50 X 70 is still said`);
    expect(texts(s).some((t) => /\b4 PLACES\b/.test(t)), `${tag}: no "4 PLACES"`);
    // (b) set out as made: the turned tenon 42.4 from the outside corner along the mitre and 84.9 long, housed 42.4 each
    // side square to the mitre face, 20 from the front face, 20 thick, 80 to the back; its angle and the face written
    const r1 = (v: number) => Math.round(v * 10) / 10;
    const said = Object.fromEntries(Object.entries(c.insts[0].sizes).map(([k, v]) => [k, r1(v)]));
    if (way.tenon === "turned") expect(JSON.stringify(said) === JSON.stringify({ mitre: 45, a0: 42.4, a1: 84.9, x0: 42.4, x1: 42.4, t0: 20, t1: 20, t2: 80 }), `${tag}: set out as ${JSON.stringify(said)}`);
    if (way.tenon === "square") expect(JSON.stringify(said) === JSON.stringify({ mitre: 45, a0: 2.6, a1: 84.9, a2: 2.6, x0: 2.6, x1: 84.9, x2: 2.6, t0: 20, t1: 20, t2: 80 }), `${tag}: set out as ${JSON.stringify(said)}`);
    // (a tenon drawn as a turned square is its square, 60 a side, in the schedule and on the detail alike)
    if (way.tenon === "diamond") expect(r1(mark.L) === 60 && r1(mark.W) === 60 && said.a1 === 60 && said.x0 === 30, `${tag}: the diamond tenon is ${mark.T} x ${mark.W} x ${mark.L}, set out ${JSON.stringify(said)}`);
    const dims = s.sheets.flatMap((sh) => sh.meta.dims.filter((d) => d.view.startsWith(jd.letter))).map((d) => r1(d.value));
    for (const v of Object.values(said).filter((v) => v !== 45)) expect(dims.includes(v), `${tag}: ${v} isn't dimensioned on detail ${jd.letter} (${dims.join(", ")})`);
    expect(texts(s).includes("45° MITRE") && texts(s).includes("FRONT FACE"), `${tag}: the angle or the face isn't written`);
    // (d) the scale under the detail is the scale its sections are drawn at
    const views = s.sheets.flatMap((sh) => sh.meta.views).filter((v) => v.group === jd.letter && v.role !== "apart");
    const scales = s.sheets.flatMap((sh) => sh.prims.flatMap((p) => (p.t === "text" && p.view === jd.letter && /^SCALE /.test(p.s) ? [p.s] : [])));
    expect(views.every((v) => scales.includes(`SCALE 1:${v.scale}`)), `${tag}: detail ${jd.letter} says ${scales.join(", ")}, its sections are at ${views.map((v) => `1:${v.scale}`).join(", ")}`);
  }
}

// the whole screen with its lattice, issued as make_shop_drawing issues it
{
  const model = screenModel({ mitre: "stock", tenon: "turned" });
  try {
    const made = await makeRevision({ model, modelItem: null, title: "Sample screen", project: "Sample job", client: "Sample client", persist: false });
    const s = made.set;
    // (A17 aside: with 118 slats the lattice's detail sits alone on a sheet at 38%, too big to share at a readable scale
    // and too small to fill 40%; a layout limit of its own, not this fault's, and A17 doesn't stop an issue)
    const cs = checkSet(s).filter((x) => !x.ok && x.id !== "A16" && x.id !== "A17");
    // the corner's detail is at a scale its sizes read at, not shrunk to share the long joint schedule's sheet
    const corner = s.details.find((d) => d.inst.kind === "mitre")!;
    const cornerAt = s.sheets.flatMap((sh) => sh.meta.views).filter((v) => v.group === corner.letter && v.role !== "apart").map((v) => v.scale);
    expect(cornerAt.every((x) => x <= 2), `the whole screen: the corner's sections are at ${cornerAt.map((x) => `1:${x}`).join(", ")}`);
    expect(!cs.length, `the whole screen: checks:\n${summary(cs)}`);
    // (i) two lengths of mid rail don't share a name told apart by a letter
    const mids = s.marks.filter((m) => /MID RAIL/.test(m.label));
    expect(new Set(mids.map((m) => m.label)).size === mids.length && !mids.some((m) => / [A-Z]$/.test(m.label)), `the mid rails are named ${mids.map((m) => `${m.label} (${m.first.L})`).join(", ")}`);
  } catch (e) {
    expect(false, `the whole screen was refused: ${(e as Error).message}`);
  }
}

// (g) record_joint on the model with no set issued (it was refused): by its letter as the preview gives it, or by the two
// parts at the corner, now one joint
{
  const turn = newTurn({ persist: false });
  const item = createItem(turn, { kind: "model", title: "Sample screen", payload: screenModel({ mitre: "stock", tenon: "diamond" }, { lattice: false }) });
  const byLetter = recordJoint(turn, { model: item.id, detail: "A", name: "corner mitre", kind: "mitre with one slip tenon", fixing: "glued", by: "owner" });
  expect(!("error" in byLetter) || !byLetter.error, `record_joint by letter with no drawing: ${JSON.stringify(byLetter)}`);
  const byParts = recordJoint(turn, { model: item.id, parts: ["bottom rail", "left stile"], name: "corner mitre", by: "owner" });
  expect(!("error" in byParts) || !byParts.error, `record_joint by the corner's parts: ${JSON.stringify(byParts)}`);
  const t = makeSet(input((getItem(item.id) as Extract<ReturnType<typeof getItem>, { kind: "model" }>).payload)).joints.types.find((x) => x.kind === "mitre");
  expect(t?.name === "CORNER MITRE" && t.insts.length === 4 && t.fixNote.includes("SLIP TENON"), `after record_joint the corner is ${t?.name}, ${t?.insts.length} places, ${t?.fixNote}`);
}

// (i) two lengths named "mid rail half" by the bot: told apart by length, never "HALF A" and "HALF B" (the halves of one
// part); the same name and length but cut differently (handed) keeps its letters
{
  const rail = (id: string, len: number, x: number, hole = false): ModelPayload["parts"][number] => ({ id, name: "Mid rail half", material: "hardwood", stock: { type: "box", size: [len, 60, 90] }, cuts: hole ? [{ type: "box", size: [20, 20, 20], at: [100, 20, 35] }] : [], at: [x, 0, 0] });
  const named = (parts: ModelPayload["parts"]) => makeSet(input({ parts })).marks.map((m) => m.label).sort();
  const two = named([rail("a", 650, 0), rail("b", 1230, 700)]);
  expect(JSON.stringify(two) === JSON.stringify(["MID RAIL HALF 1230 LONG", "MID RAIL HALF 650 LONG"]), `different lengths of "mid rail half" are named ${two.join(", ")}`);
  const handed = named([rail("a", 650, 0), rail("b", 650, 700, true)]);
  expect(JSON.stringify(handed) === JSON.stringify(["MID RAIL HALF A", "MID RAIL HALF B"]), `alike lengths cut differently are named ${handed.join(", ")}`);
}

assert.deepEqual(wrong, [], `\n${wrong.join("\n")}`);
console.log("mitred corners with slip tenons: ok");
