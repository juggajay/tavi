// The lattice maker (December 2026): a lattice or slatted panel for an opening, every slat its own part at its real
// length with its ends cut to the frame, from what the bot was told and nothing guessed. Counts and lengths are checked
// against sums done by hand; corner to corner in an opening that isn't square gives its own angle, said, and refuses one
// that disagrees; ids stay the same when it's made again; the tool changes a lattice from what it kept, and puts one into
// a model of its frame in place of a panel cut into slats, keeping the frame when it's changed. Made-up sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { test } from "node:test";
import { makeLattice } from "../../src/workshop/lattice.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { modelTools, showModel } from "../../src/brain/modelTools.js";
import { makeLatticeModel } from "../../src/workshop/lattice-tools.js";
import { getItem } from "../../src/store/items.js";
import { modelProblem } from "../../src/store/model.js";
import type { Item, ModelPart } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const r1 = (v: number) => Math.round(v * 10) / 10;
const made = (a: Record<string, unknown>) => {
  const m = makeLattice(a);
  if ("error" in m) assert.fail(m.error);
  return m;
};
const base = { tag: "L1", run_in: 20, slat: { width: 30, thickness: 10 }, centres: 60, layers: 1 };

// 1. a square opening, corner to corner: 45°. Outline 1040 square (1000 + 20 each side). The corner to corner slat runs
//    tip to tip across the outline's diagonal, 1040√2; the k-th either side is shorter by 2 x 60 each step and longer by
//    the slat's width (its ends cut at 45°): 1040√2 - 120k + 30. Every slat whose strip reaches the opening: |k| <= 12.
{
  const m = made({ ...base, opening: { width: 1000, height: 1000 }, set_out: "corner_to_corner" });
  const f = m.facts;
  assert.match(f.angle, /^45° up from level/);
  assert.doesNotMatch(f.angle, /not 45/);
  assert.equal(f.layers.length, 1);
  assert.equal(f.layers[0].slats, 25);
  assert.equal(f.parts, 25);
  assert.equal(f.lengths[0].length, r1(1040 * Math.SQRT2));
  assert.equal(f.lengths[0].count, 1);
  assert.match(f.lengths[0].ends, /^corner \(.+\), two cuts; corner \(.+\), two cuts$/);
  for (let k = 1; k <= 12; k++) {
    const want = r1(1040 * Math.SQRT2 - 120 * k + 30);
    const row = f.lengths.find((l) => Math.abs(l.length - want) < 0.11);
    assert.ok(row, `the slat ${k} off the diagonal is ${want} long`);
    assert.equal(row.count, 2, `two slats ${want} long, one each side`);
    assert.match(row.ends, /45° off square; .+45° off square$/);
  }
  // the total: every slat's length added up
  const total = f.lengths.reduce((t, l) => t + l.length * l.count, 0) / 1000;
  assert.ok(Math.abs(f.total_m - total) < 0.02, `${f.total_m} m`);
  assert.deepEqual(f.spacing, { centres: 60, gap: 30, along_the_bottom: r1(60 / Math.sin(Math.PI / 4)), up_the_sides: r1(60 / Math.cos(Math.PI / 4)) });
  // every slat is its own part, named for its section, with its own outline cut to the frame
  assert.equal(m.payload.parts.length, 25);
  assert.ok(m.payload.parts.every((p) => p.name === "Slat 30 x 10" && p.stock.type === "prism" && p.stock.depth === 10));
  assert.equal(m.payload.made_by?.recipe, "lattice");
  // two layers: the second is the first's mirror image, so every length is cut twice as often
  const two = made({ ...base, opening: { width: 1000, height: 1000 }, set_out: "corner_to_corner", layers: 2 });
  assert.equal(two.facts.parts, 50);
  assert.deepEqual(two.facts.lengths.map((l) => [l.length, l.count]), f.lengths.map((l) => [l.length, l.count * 2]));
  assert.ok(two.payload.parts.some((p) => p.id === "L1-2-p0"));
}

// 2. an opening that isn't square: corner to corner runs at its own angle (here atan(800/3000), 14.9°), said; a slat
//    that crosses from the left side to the right is (3060 / cos θ) + 30 tan θ tip to tip (30 into the rebate each side),
//    its ends θ off square
{
  const m = made({ ...base, run_in: 30, opening: { width: 3000, height: 800 }, set_out: "corner_to_corner" });
  const th = Math.atan2(800, 3000);
  assert.match(m.facts.angle, new RegExp(`^${r1((th * 180) / Math.PI)}° up from level .*not 45°, as the opening isn't square`));
  const across = m.facts.lengths.find((l) => /^left side.*right side|^right side.*left side/.test(l.ends));
  assert.ok(across, "a slat runs from side to side");
  assert.equal(across.length, r1(3060 / Math.cos(th) + 30 * Math.tan(th)));
  assert.match(across.ends, new RegExp(`${r1((th * 180) / Math.PI)}° off square.*${r1((th * 180) / Math.PI)}° off square`));
  // an angle that disagrees with corner to corner is refused, saying the angle it gives and asking which
  const no = makeLattice({ ...base, opening: { width: 1000, height: 800 }, set_out: "corner_to_corner", angle: 45 });
  assert.ok("error" in no);
  assert.match(no.error, /runs at 38\.7°, not 45°.*only a square opening gives 45°.*Say which you want/);
}

// 3. nothing guessed: each missing or conflicting value is refused in one sentence naming it
{
  const sq = { ...base, opening: { width: 1000, height: 1000 }, set_out: "centred", angle: 45 };
  const refused = (a: Record<string, unknown>, re: RegExp) => {
    const r = makeLattice(a);
    assert.ok("error" in r, JSON.stringify(a));
    assert.match(r.error, re);
  };
  refused({ ...sq, centres: undefined }, /give the spacing, as centres or as the clear gap/);
  refused({ ...sq, gap: 25 }, /60 centres with 30 slats leaves a 30 gap, not the 25 given/);
  refused({ ...sq, centres: 30 }, /would touch or overlap/);
  refused({ ...sq, angle: undefined }, /give the angle .* for a centred set-out/);
  refused({ ...sq, set_out: "from_point" }, /from_point needs the point/);
  refused({ ...sq, set_out: "from_point", point: [1200, 10] }, /outside the 1000 by 1000 opening/);
  refused({ ...sq, point: [10, 10] }, /a point is only for set_out from_point/);
  refused({ ...sq, layers: 3 }, /layers.*must be 1 or 2/);
  refused({ ...sq, spacing: 50 }, /"spacing" isn't something a lattice takes/);
  refused({ ...sq, opening: { width: 1000 } }, /opening/);
  refused({ ...sq, centres: 11, slat: { width: 10, thickness: 6 }, opening: { width: 12000, height: 6000 } }, /takes 400 at most/);
}

// 4. made again, the same slats have the same ids; a changed spacing keeps the set-out slat's
{
  const a = made({ ...base, opening: { width: 900, height: 700 }, set_out: "centred", angle: 60 });
  const b = made({ ...base, opening: { width: 900, height: 700 }, set_out: "centred", angle: 60 });
  assert.deepEqual(a.payload.parts, b.payload.parts);
  const ids = a.payload.parts.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes("L1-1-p0") && ids.some((i) => /^L1-1-n\d+$/.test(i)));
  const c = made({ ...base, opening: { width: 900, height: 700 }, set_out: "centred", angle: 60, centres: 80 });
  assert.ok(c.payload.parts.some((p) => p.id === "L1-1-p0"));
  assert.ok(c.facts.parts < a.facts.parts);
}

// 5. the tool: made, then changed from what it kept (only the value given changes); put into a model of its frame in
//    place of a panel cut into slats, and changed there with the frame kept
{
  const turn = newTurn();
  const tools = modelTools({ ...newTurnCtx(), turn });
  assert.ok(tools.some((t) => t.name === "make_lattice"), "make_lattice is in the model tools");
  const first = makeLatticeModel(turn, { ...base, tag: "L2", opening: { width: 600, height: 400 }, set_out: "corner_to_corner" });
  assert.match(first.angle, /^33\.7°/);
  const again = makeLatticeModel(turn, { item: first.item, centres: 90 });
  const m = getItem(again.item) as Model;
  assert.equal(m.payload.made_by?.params.centres, 90);
  assert.deepEqual(m.payload.made_by?.params.opening, { width: 600, height: 400 });
  assert.ok(again.parts < first.parts);

  // a frame 600 x 400 inside, 50 members 40 thick, with a board in the opening standing for a panel cut into slats
  const member = (id: string, name: string, size: [number, number, number], at: [number, number, number]): ModelPart => ({ id, name, material: "pine", stock: { type: "box", size }, at });
  const frame = showModel(turn, {
    title: "Sample screen",
    payload: {
      parts: [
        member("rb", "Bottom rail", [700, 40, 50], [0, 0, 0]),
        member("rt", "Top rail", [700, 40, 50], [0, 0, 450]),
        member("sl", "Stile", [50, 40, 400], [0, 0, 50]),
        member("sr", "Stile", [50, 40, 400], [650, 0, 50]),
        member("panel", "Lattice panel", [600, 12, 400], [50, 14, 50]),
      ],
    },
  });
  assert.ok("item" in frame);
  assert.throws(() => makeLatticeModel(turn, { into: frame.item.id, replace: ["nothing"], ...base, opening: { width: 600, height: 400 }, run_in: 0, set_out: "corner_to_corner" }), /has no part "nothing" to replace/);
  const into = makeLatticeModel(turn, { into: frame.item.id, replace: ["panel"], ...base, tag: "L3", opening: { width: 600, height: 400 }, run_in: 0, set_out: "corner_to_corner", at: [50, 14, 50] });
  assert.equal(into.shown, "Sample screen", "it keeps the frame's title");
  assert.ok(!into.clashes, "the slats sit in the opening without clashing");
  const inFrame = getItem(into.item) as Model;
  const ids = inFrame.payload.parts.map((p) => p.id);
  assert.deepEqual(ids.filter((i) => !i.startsWith("L3-")), ["rb", "rt", "sl", "sr"]);
  assert.equal(ids.filter((i) => i.startsWith("L3-")).length, into.parts);
  const changed = makeLatticeModel(turn, { item: into.item, centres: 85 });
  const after = getItem(changed.item) as Model;
  assert.deepEqual(after.payload.parts.map((p) => p.id).filter((i) => !i.startsWith("L3-")), ["rb", "rt", "sl", "sr"], "the frame stays when the lattice changes");
  assert.ok(changed.parts < into.parts);
  assert.throws(() => makeLatticeModel(turn, { item: frame.item.id, centres: 60 }), /wasn't made by make_lattice/);
}
console.log("lattice maker: counts and lengths by hand, refusals, ids, the tool");

test("renaming and moving replaces old slats, on their own and inside a saved frame", () => {
  const turn = newTurn();
  const first = makeLatticeModel(turn, { tag: "Screen.1", opening: { width: 720, height: 480 }, run_in: 0, slat: { width: 36, thickness: 12 }, centres: 72, set_out: "corner_to_corner", layers: 1 });
  const changed = makeLatticeModel(turn, { item: first.item, tag: "Screen.2", at: [1300, 0, 0] });
  const saved = (getItem(changed.item) as Model).payload;
  const expected = 2 * Math.floor((720 * 480 / Math.hypot(720, 480) + 18) / 72) + 1;
  assert.equal(saved.parts.length, expected);
  assert.equal(changed.parts, expected);
  assert.ok(saved.parts.every((p) => p.id.startsWith("Screen.2-")));
  const renamedAgain = makeLatticeModel(turn, { item: changed.item, tag: "Screen.3" });
  assert.equal((getItem(renamedAgain.item) as Model).payload.parts.length, expected);

  const hostPart: ModelPart = { id: "host", name: "Base rail", material: "pine", stock: { type: "box", size: [720, 36, 50] }, at: [0, 0, -50] };
  const host = showModel(turn, { title: "Sample frame rail", payload: { parts: [hostPart] } });
  assert.ok("item" in host);
  const into = makeLatticeModel(turn, { into: host.item.id, tag: "Panel.1", opening: { width: 720, height: 480 }, run_in: 0, slat: { width: 36, thickness: 12 }, centres: 72, set_out: "corner_to_corner", layers: 1 });
  const moved = makeLatticeModel(turn, { item: into.item, tag: "Panel.2", at: [0, 1, 0] });
  const combined = (getItem(moved.item) as Model).payload;
  assert.deepEqual(combined.parts.filter((p) => !p.id.startsWith("Panel.2-")), [hostPart]);
  assert.equal(combined.parts.length, expected + 1);
});

test("a shallow-angle outline remains valid after neighbouring points round together", () => {
  const m = made({ tag: "Shallow", opening: { width: 2999, height: 1715 }, run_in: 28, slat: { width: 12, thickness: 12 }, centres: 151, angle: 5, set_out: "centred", layers: 2 });
  assert.equal(modelProblem(m.payload), null);
  assert.equal(m.facts.parts, 26, "keep every real slat");
  for (const p of m.payload.parts) {
    assert.equal(p.stock.type, "prism");
    if (p.stock.type !== "prism") assert.fail();
    const pts = p.stock.points;
    for (let i = 0; i < pts.length; i++) assert.notDeepEqual(pts[i], pts[(i + 1) % pts.length], `${p.id}: no collapsed edge, including the closing edge`);
  }
});
