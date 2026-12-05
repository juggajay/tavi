import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { makeDeck, type DeckMade } from "../../src/workshop/deck.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { area2 } from "../../src/shared/model3d/solids.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { audit, deckInput, downstream, near, random } from "./outdoor-proof.js";
const made = (input: unknown): DeckMade => { const m = makeDeck(input); assert.ok(!("error" in m), "error" in m ? m.error : ""); return m as DeckMade; };
const refuse = (input: unknown, pattern: RegExp) => { const m = makeDeck(input); assert.ok("error" in m); assert.match(m.error, pattern); assert.ok(!m.error.includes("\n")); };

// Hand sum: 4800 by 3000, top 900, boards 22, joists 140, bearers 190.
// Post = 900 - 22 - 140 - 190 = 548. Three x grid lines times two y = six posts.
// End centres 22.5 and 4777.5 plus 450..4500 = twelve joists, each 3000.
// 3000 = 20 * (140 + 5) + 100: 21 rows, the last ripped to 100.
const input = deckInput(), d = made(input); audit(d); downstream(d);
await test("rim and joist share the entire stock-joint end", () => {
  // First row:45 rim+95 joist=140; last row:55 joist+45 rim=100.
  // Alternate3150+1650 and2700+2100, with450 between adjacent joints.
  const m = made({ ...input, rim: { size: [140, 45] }, boards: { ...input.boards, stock_length: 3300 } });
  assert.equal(m.facts.boards.length, 42);
  assert.deepEqual(m.facts.boards.filter(q => q.row === 0).map(q => q.length_mm), [3150, 1650]);
  assert.deepEqual(m.facts.boards.filter(q => q.row === 1).map(q => q.length_mm), [2700, 2100]);
  supportedJoints(m); audit(m);
  // Last row:3000-2980=20, entirely over the45 rim; its joint still uses a joist station.
  // (A 20 strip is under half a board: stated from_start keeps it, as this case is about that strip's joint.)
  const thin = made({ ...m.input, boards: { ...m.input.boards, width: 140, gap: 9, fit: "from_start" } });
  near(thin.facts.last_row_width_mm, 20); supportedJoints(thin); audit(thin);
  // Removing a joist also removes its joint station.
  const removed = makeDeck({ ...m.input, overrides: [{ do: "remove", member: "joist-3150-0" }] });
  assert.ok(!("error" in removed));
  if (!("error" in removed)) assert.ok(removed.facts.boards.every(q => !q.joints_x_mm.includes(3150)));
});
await test("flush border supports include every polygon boundary", () => {
  // seam22.5 +/-45/2 gives0..45, exactly flush on all four sides.
  for (const end of ["start", "end"]) for (const clockwise of [false, true]) {
    const outline = clockwise ? [[0, 0], [0, 3000], [4800, 3000], [4800, 0]] : input.outline;
    const x = { ...input, outline, joists: { ...input.joists, set_out_from: end }, boards: { ...input.boards, picture_frame: { width: 22.5, gap: 0 } } };
    const m = made(x); assert.equal(m.facts.parts, 67); audit(m);
    refuse({ ...x, boards: { ...x.boards, picture_frame: { width: 22.4, gap: 0 } } }, /border support falls outside/);
    refuse({ ...x, boards: { ...x.boards, picture_frame: { width: 22.499999, gap: 0 } } }, /border support falls outside/);
  }
});
await test("diagonal stock layout revisits choices before refusing staggering", () => {
  // Grain length of the return's full140 strip=1800*sqrt(2)+140=2685.584412>2200.
  // Short joist3150-1125=2025 ends at1800; usable joints include2250 and2700.
  // Row15 can use2250; row16 can use2025. Their joint sets are disjoint.
  const x = { ...input, outline: [[0,0],[4800,0],[4800,1800],[2400,1800],[2400,3000],[0,3000]], posts: { ...input.posts, x: [100,2300,4700], y: [100,1700,2900] }, boards: { ...input.boards, angle: 45, stock_length: 2200, joint_gap: 4 }, overrides: [{ do: "move", member: "joist-3150-0", by: [-1125,0,0] }] };
  const m = made(x); assert.equal(m.facts.overrides[0].result, "done");
  assert.ok(m.facts.boards.every(q => q.length_mm <= 2200));
  supportedJoints(m); audit(m);
  for (let row = 1; row < m.facts.board_rows; row++) {
    const before = m.facts.boards.filter(q => q.row === row - 1).flatMap(q => q.joints_x_mm);
    assert.ok(m.facts.boards.filter(q => q.row === row).flatMap(q => q.joints_x_mm).every(x => before.every(y => Math.abs(x - y) >= 0.1)));
  }
});
await test("a post centred on a return boundary cannot disappear", () => {
  // At the return x2400, a90-wide post occupies2355..2445;
  // the outer45 lies beyond that edge and must be reported, not omitted.
  refuse({ ...input, outline: [[0,0],[4800,0],[4800,1800],[2400,1800],[2400,3000],[0,3000]], posts: { ...input.posts, x: [100,2400], y: [100,2900] } }, /post crosses the outline/);
});
await test("seeded U and comb refusals have complete supported schedules", () => {
  // U rows:ceil2253/123=19, ceil3016/143=22, ceil2570/93=28.
  // With two pieces per row these yield38,44,56.
  // Case301: first joint2964, gap2 ->2963+399=3364-2; next2564 ->2563+799.
  // Comb: five full-width rows plus sixteen rows of five fingers:5*2+16*5=90.
  // (Three of these leave a last row under half a board; their fit is stated as from_start to keep these schedules.)
  const cases = [
    { L:4338, B:2253, h:949, height:1545, width:120, stock:3338, gap:9, rim:52, count:38 },
    { L:4221, B:3016, h:1152, height:1073, width:140, stock:3764, gap:9, rim:37, count:44 },
    { L:3364, B:2570, h:1505, height:866, width:90, stock:3145, gap:2, rim:64, count:56 },
    { L:5911, B:3949, h:932, height:829, width:190, stock:3787, gap:9, rim:59, count:90 },
  ];
  for (const c of cases) {
    const outline = c.count === 90 ? [[0,0],[5911,0],[5911,3949],[5254,3949],[5254,932],[4597,932],[4597,3949],[3941,3949],[3941,932],[3284,932],[3284,3949],[2627,3949],[2627,932],[1970,932],[1970,3949],[1314,3949],[1314,932],[657,932],[657,3949],[0,3949]] : [[0,0],[c.L,0],[c.L,c.B],[c.L-650,c.B],[c.L-650,c.h],[650,c.h],[650,c.B],[0,c.B]];
    const m = made({ ...input, outline, height:c.height, posts:{size:[90,90],x:[200,c.L-200],y:[200,c.B-200]}, joists:{size:[140,45],spacing:400,set_out_from:"end"}, boards:{...input.boards,width:c.width,gap:3,stock_length:c.stock,joint_gap:c.gap,picture_frame:false,fit:"from_start"}, rim:{size:[140,c.rim]},fascia:{size:[140,19]},fixings:{board_per_crossing:2,post_per_bearer:2} });
    assert.equal(m.facts.boards.length, c.count); assert.ok(m.facts.boards.every(q => q.length_mm <= c.stock));
    supportedJoints(m); audit(m);
    if (c.L === 3364) {
      assert.deepEqual(m.facts.boards.filter(q => q.row === 0).map(q => q.length_mm), [2963,399]);
      assert.deepEqual(m.facts.boards.filter(q => q.row === 1).map(q => q.length_mm), [2563,799]);
    }
  }
});
assert.equal(d.facts.counts.Post, 6); assert.equal(d.facts.counts.Bearer, 2); assert.equal(d.facts.counts.Joist, 12); assert.equal(d.facts.counts["Decking board"], 21);
assert.ok(d.facts.members.filter(q => q.kind === "Post").every(q => q.length_mm === 548));
assert.ok(d.facts.boards.every(q => q.length_mm === 4800));
assert.equal(d.facts.board_rows, 21); near(d.facts.last_row_width_mm, 100); near(d.facts.even_gap_suggestion_mm!, 3); near(d.facts.area_mm2, 4800 * 3000);
near(d.facts.members.reduce((s, q) => s + q.length_mm, 0), 6 * 548 + 2 * 4800 + 12 * 3000 + 21 * 4800);
assert.deepEqual(Object.values(d.facts.joist_centres_mm), [22.5, 450, 900, 1350, 1800, 2250, 2700, 3150, 3600, 4050, 4500, 4777.5]);
const fixings = made({ ...input, fixings: { board_per_crossing: 2, post_per_bearer: 2 } }); assert.deepEqual(fixings.facts.fixings, { board_fixings: 21 * 12 * 2, post_fixings: 6 * 2 });

// Same deck, a ledger at y 0, top 738 under the joists; one remote post row.
// Three posts 548, one bearer 4800, ledger 4800, the same twelve joists and 21 boards.
const attachedInput = { ...input, posts: { ...input.posts, y: [2900] }, ledger: { size: [190, 45], sides: [0], bearing: "on_top", datum: { from: [0, 0], to: [4800, 0], height: 738, wall: "Sample wall" } } };
const attached = made(attachedInput); audit(attached); downstream(attached);
const twoLedgers = made({ ...attachedInput, ledger: { ...attachedInput.ledger, sides: [0, 3] }, fascia: { size: [140, 19] } }); audit(twoLedgers); assert.equal(twoLedgers.facts.counts.Ledger, 2); near(twoLedgers.facts.members.find(q => q.kind === "Bearer")!.length_mm, 4755);
assert.equal(attached.facts.counts.Post, 3); assert.equal(attached.facts.counts.Bearer, 1); assert.equal(attached.facts.counts.Ledger, 1); assert.equal(attached.facts.counts.Joist, 12); assert.equal(attached.facts.boards.length, 21);
assert.equal(attached.facts.fixings, undefined); assert.match(attached.facts.datum, /ledger top is z 738/);
// An on-top ledger sits below the rims with nothing beside it: square ends at the outline's corners. Two on meeting walls share a mitre.
const ledgerEnds = (m: typeof attached, id: string) => (m.payload.parts.find(p => p.id === id)!.stock as { points: number[][] }).points;
assert.deepEqual(ledgerEnds(attached, "ledger-0"), [[0, 0], [4800, 0], [4800, 45], [0, 45]]);
assert.deepEqual(ledgerEnds(twoLedgers, "ledger-0"), [[0, 0], [4800, 0], [4800, 45], [45, 45]]);
near(attached.facts.members.find(q => q.kind === "Ledger")!.length_mm, 4800);
const hang = made({ ...attachedInput, ledger: { ...attachedInput.ledger, bearing: "hangers", datum: { ...attachedInput.ledger.datum, height: 878 } } }); audit(hang);
assert.equal(hang.facts.fixings!.bought_joist_hangers, 12); assert.ok(hang.facts.members.filter(q => q.kind === "Joist").every(q => q.length_mm === 2955));

// L = 4800*1800 + 2400*1200 = 11,520,000 square mm.
// 12 rows fit below y1800: 12*4800; return row at y1740 is cut at x2400,
// nine rows above y1800 have length 2400, with the crossing row shaped at the return.
const lInput = { ...input, outline: [[0, 0], [4800, 0], [4800, 1800], [2400, 1800], [2400, 3000], [0, 3000]], posts: { ...input.posts, x: [100, 2300, 4700], y: [100, 1700, 2900] } };
const l = made(lInput); audit(l); downstream(l); near(l.facts.area_mm2, 11520000); assert.equal(l.facts.counts.Post, 8);
audit(made({ ...lInput, boards: { ...input.boards, angle: 45, stock_length: 12000 } }));
assert.equal(l.facts.boards.filter(q => q.length_mm === 4800).length, 13); assert.equal(l.facts.boards.filter(q => q.length_mm === 2400).length, 8);

// At 45 degrees the row width across the rectangle is (4800+3000)/sqrt(2).
// Rows = ceil((5515.4329+5)/145) = 39; the longest clipped board = 3000*sqrt(2)+140.
const diagonal = made({ ...input, boards: { ...input.boards, angle: 45 } }); audit(diagonal); downstream(diagonal);
assert.equal(diagonal.facts.board_rows, 39); near(diagonal.facts.last_row_width_mm, 5515.432893 - 38 * 145); near(Math.max(...diagonal.facts.boards.map(q => q.length_mm)), 3000 * Math.SQRT2 + 140);

// Stock joints: first row goes to x3150 (then 1650); next goes to2700 (then2100).
const joints = made({ ...input, boards: { ...input.boards, stock_length: 3300 } }); audit(joints); downstream(joints);
assert.deepEqual(joints.facts.boards.filter(q => q.row === 0).map(q => q.length_mm), [3150, 1650]);
assert.deepEqual(joints.facts.boards.filter(q => q.row === 1).map(q => q.length_mm), [2700, 2100]);
for (const b of joints.facts.boards) for (const x of b.joints_x_mm) assert.ok(Object.values(joints.facts.joist_centres_mm).some(v => Math.abs(v - x) < 0.1));
const trimmed = made({ ...input, rim: { size: [140, 45] }, fascia: { size: [140, 19] }, boards: { ...input.boards, overhang: 25, picture_frame: { width: 140, gap: 5 } } }); audit(trimmed); downstream(trimmed); assert.equal(trimmed.facts.counts["Rim joist"], 4); assert.equal(trimmed.facts.counts.Fascia, 4); assert.equal(trimmed.facts.counts["Decking border"], 4);
const boardEdit = made({ ...input, overrides: [{ do: "remove", member: "board-0-0-0" }, { do: "move", member: "board-1-0-0", by: [0, -145, 0] }] }); audit(boardEdit); assert.ok(boardEdit.facts.overrides.every(q => q.result === "done")); assert.equal(boardEdit.facts.boards.length, 20);
const outsideEdit = made({ ...input, overrides: [{ do: "move", member: "joist-450-0", by: [-500, 0, 0] }] }); assert.match(outsideEdit.facts.overrides[0].result, /outside/); assert.deepEqual(outsideEdit.payload.parts, d.payload.parts);
const rimHanger = made({ ...attachedInput, rim: { size: [140, 45] }, ledger: { ...attachedInput.ledger, bearing: "hangers", datum: { ...attachedInput.ledger.datum, height: 878 } } }); audit(rimHanger);

// Exact division and end centres: one flush end member, never two at the same end.
const exact = made({ ...input, outline: { length: 4500, width: 2895 }, posts: { ...input.posts, x: [100, 4400], y: [100, 2795] } }); audit(exact); assert.equal(exact.facts.board_rows, 20); near(exact.facts.last_row_width_mm, 140); assert.equal(new Set(Object.values(exact.facts.joist_centres_mm)).size, exact.facts.counts.Joist);
const edgeGap = made({ ...input, outline: { length: 4800, width: 2897 }, posts: { ...input.posts, y: [100, 2795] } }); audit(edgeGap); assert.equal(edgeGap.facts.board_rows, 20); near(edgeGap.facts.last_row_width_mm, 140); near(edgeGap.facts.last_edge_gap_mm, 2); near(edgeGap.facts.even_gap_suggestion_mm!, 97 / 19);
const family = made({ ...input, outline: { length: 4800, width: 12000 }, posts: { ...input.posts, y: [100, 5900, 11900] }, boards: { ...input.boards, width: 20, gap: 0 } }); audit(family); assert.equal(family.facts.board_family!.count, 600); assert.equal(family.facts.parts, 24); assert.ok(family.facts.boards.every(q => !q.modelled));
const atLimit = made({ ...input, outline: { length: 4800, width: 7600 }, posts: { ...input.posts, y: [100, 7500] }, boards: { ...input.boards, width: 20, gap: 0 } }); audit(atLimit); assert.equal(atLimit.facts.parts, 400); assert.equal(atLimit.facts.board_family, undefined);
const overLimit = made({ ...input, outline: { length: 4800, width: 7620 }, posts: { ...input.posts, y: [100, 7520] }, boards: { ...input.boards, width: 20, gap: 0 } }); assert.equal(overLimit.facts.parts, 20); assert.equal(overLimit.facts.board_family!.count, 381);
refuse({ ...input, outline: { length: 30000, width: 3000 }, posts: { ...input.posts, x: Array.from({ length: 100 }, (_, i) => 100 + i * 300) }, joists: { ...input.joists, spacing: 100 }, boards: { ...input.boards, stock_length: 30000 } }, /smaller decks/);
audit(made({ ...input, outline: { length: 200, width: 200 }, height: 100, posts: { size: [10, 10], x: [20, 180], y: [20, 180] }, bearers: { size: [10, 10] }, joists: { size: [10, 10], spacing: 100, set_out_from: "start" }, boards: { width: 20, thickness: 10, gap: 0, angle: 0, overhang: 0, stock_length: 200, joint_gap: 0 } }));
const maximumInput = { ...input, outline: { length: 30000, width: 30000 }, height: 6000, posts: { size: [600, 600], x: [400, 29600], y: [400, 29600] }, bearers: { size: [600, 600] }, joists: { size: [600, 600], spacing: 2400, set_out_from: "end" }, boards: { width: 400, thickness: 80, gap: 30, angle: 0, overhang: 300, stock_length: 30000, joint_gap: 0 } };
// 30000 + 2*300 = 30600 exceeds stock; outer rows at y=-300 have no joist under a joint.
refuse(maximumInput, /cannot reach a joist/);
audit(made({ ...maximumInput, boards: { ...maximumInput.boards, overhang: 0 } }));
refuse({ ...input, stairs: true }, /stairs/); refuse({ ...input, balustrade: {} }, /balustrade/); refuse({ ...input, outline: [[0, 0], [4800, 0], [4700, 3000], [0, 3000]] }, /right-angled/);
refuse({ ...input, boards: { ...input.boards, stock_length: 200 } }, /cannot reach a joist/);
const missing = makeDeck({ tag: "D2" }); assert.ok("missing" in missing && missing.missing!.length >= 15);
const larger = made({ ...input, outline: { length: 12000, width: 6000 }, posts: { ...input.posts, x: [100, 3000, 6000, 9000, 11900], y: [100, 3000, 5900] } }); audit(larger);

function supportedJoints(m: DeckMade) {
  const built = buildModel(m.payload);
  for (const b of m.facts.boards) for (const x of b.joints_x_mm) {
    const ends = b.outline_mm.filter(p => Math.abs(p[0] - x) <= m.input.boards!.joint_gap! / 2 + 0.001);
    assert.ok(ends.length >= 2);
    const lo = Math.min(...ends.map(p => p[1])), hi = Math.max(...ends.map(p => p[1]));
    assert.ok(built.parts.some(q => q.name === "Joist" && q.bbox.min[0] <= x && q.bbox.max[0] >= x), `${b.id}: joist at joint ${x}`);
    // Check both real ends independently: union contact must cover a whole 0.001 slice.
    // This includes the rim's share and detects a missing patch between end vertices.
    for (const edge of [x - m.input.boards!.joint_gap! / 2, x + m.input.boards!.joint_gap! / 2]) {
      const onEnd = ends.filter(p => Math.abs(p[0] - edge) < 1e-6);
      if (onEnd.length < 2) continue;
      const lower = Math.min(...onEnd.map(p => p[1])), upper = Math.max(...onEnd.map(p => p[1]));
      const slice = buildModel({ parts: [{ id: "joint-test", name: "Contact", material: "plain", stock: { type: "box", size: [0.001, upper - lower, 1] }, at: [edge - 0.0005, lower, m.geometry.board_z - 1] }] }).parts[0];
      const covered = built.parts.filter(q => !q.name.startsWith("Decking") && Math.abs(q.bbox.max[2] - m.geometry.board_z) < 1e-6).reduce((sum, q) => sum + volumeOf(intersect(slice.polys, q.polys)), 0);
      near(covered, slice.volume, `${b.id}: joint ${x} over ${lo}..${hi}`, 1e-5);
    }
  }
}
await test("joint contact follows the moved joist at each row", () => {
  // 3150-1000=2150, but this short joist ends at1800; row14 is2030..2170.
  // Choose a full-height support: the accepted row is1350+1050=2400.
  const m = made({ ...lInput, boards: { ...input.boards, stock_length: 2200 }, overrides: [{ do: "move", member: "joist-3150-0", by: [-1000, 0, 0] }] });
  assert.equal(m.facts.overrides[0].result, "done"); supportedJoints(m); audit(m);
  assert.deepEqual(m.facts.boards.filter(q => q.row === 14).map(q => q.length_mm), [1350, 1050]);
  // After removing its neighbour, moving the3150 joint40 left gives3110;
  // its joist starts3150-22.5=3127.5, so the board edit must be refused.
  const edit = made({ ...input, boards: { ...input.boards, stock_length: 3300 }, overrides: [{ do: "remove", member: "board-0-0-0" }, { do: "move", member: "board-0-0-1", by: [-40, 0, 0] }] });
  assert.equal(edit.facts.overrides[0].result, "done"); assert.match(edit.facts.overrides[1].result, /without joist contact/);
  // Gap10 at3150 gives3145+1645=4800-10; gap4 gives3148+1648=4800-4.
  // At45 degrees a full140-wide strip has140*sqrt(2) across its vertical end.
  for (const gap of [4, 10]) for (const angle of [0, 45]) {
    const gapped = made({ ...input, boards: { ...input.boards, angle, stock_length: 3300, joint_gap: gap } });
    supportedJoints(gapped); audit(gapped);
    if (!angle) assert.deepEqual(gapped.facts.boards.filter(q => q.row === 0).map(q => q.length_mm), [3150 - gap / 2, 1650 - gap / 2]);
  }
  // A20-high notch inside a140-wide end can miss the joist between supported vertices.
  // Moving the notched member2200-100=2100 cannot support row0 at y100..120.
  // The intact1760 member instead gives1760+1240=3000.
  const notched = made({ ...input, outline: [[0, 0], [3000, 0], [3000, 100], [2200, 100], [2200, 120], [3000, 120], [3000, 3000], [0, 3000]], posts: { ...input.posts, x: [100, 2100, 2900], y: [50, 2900] }, joists: { ...input.joists, spacing: 440 }, boards: { ...input.boards, stock_length: 2200 }, overrides: [{ do: "move", member: "joist-2200-0", by: [-100, 0, 0] }] });
  assert.equal(notched.facts.overrides[0].result, "done");
  assert.deepEqual(notched.facts.boards.filter(q => q.row === 0).map(q => q.length_mm), [1760, 1240]); audit(notched);
});
await test("ledger and rim retain their own sections and actual end contacts", () => {
  // 3000-45-70=2885; 10 internal joists touch the45 ledger. Reversing sections:
  // 3000-70-45=2885. Removing that ledger leaves0 bought hangers.
  for (const [rim, ledger] of [[70, 45], [45, 70]]) {
    const x = { ...attachedInput, rim: { size: [140, rim] }, ledger: { ...attachedInput.ledger, size: [190, ledger], bearing: "hangers", datum: { ...attachedInput.ledger.datum, height: 878 } } };
    const m = made(x), built = buildModel(m.payload); audit(m);
    near(built.parts.find(q => q.id === "ledger-0")!.size[1], ledger);
    assert.ok(m.facts.members.filter(q => q.kind === "Joist").every(q => Math.abs(q.length_mm - 2885) < 1e-6));
    assert.equal(m.facts.fixings!.bought_joist_hangers, 10);
    assert.equal(made({ ...x, overrides: [{ do: "remove", member: "ledger-0" }] }).facts.fixings!.bought_joist_hangers, 0);
  }
});
await test("clipping keeps rectangular framing whole and exact boundary rows", () => {
  // 2 ends+10 internal=12; each45*140*2999=18893700 in volume, length2999.
  const m = made({ ...input, outline: { length: 4800, width: 2999 }, posts: { ...input.posts, y: [100, 2899] } });
  const joists = buildModel(m.payload).parts.filter(q => q.name === "Joist");
  assert.equal(joists.length, 12);
  for (const q of joists) { near(q.size[0], 2999); near(q.volume, 45 * 140 * 2999); }
  // Width2895=20*140+19*5: exactly20 complete rows; no sliver at either boundary.
  assert.equal(exact.facts.boards.length, 20); near(exact.facts.boards.reduce((s, q) => s + area2(q.outline_mm), 0), 20 * 140 * 4500);
});
await test("counted boards receive the same collision checks as saved boards", () => {
  // 20 frame+1 extra+7600/20=401 triggers counting; overlap100*20*22=44000.
  const extra = { do: "add", part: { id: "sample-crossing", name: "Extra frame", size: [100, 20, 22], at: [100, 0, 878], grain: "x" } };
  for (const B of [7400, 7600, 7620]) refuse({ ...input, outline: { length: 4800, width: B }, posts: { ...input.posts, y: [100, B - 100] }, boards: { ...input.boards, width: 20, gap: 0 }, overrides: [extra] }, /board-0-0-0 overlaps sample-crossing/);
});
await test("edge gaps and support spans use the final polygons and members", () => {
  // 20*140+19*5=2895; removing the last row leaves3000-2895=105.
  const m = made({ ...input, overrides: [{ do: "remove", member: "board-20-0-0" }] });
  near(m.facts.last_edge_gap_mm, 105); assert.equal(m.facts.board_rows, 20); audit(m);
  // Last row moved5 inward now ends2995, leaving5. Its width remains100.
  near(made({ ...input, overrides: [{ do: "move", member: "board-20-0-0", by: [0, -5, 0] }] }).facts.last_edge_gap_mm, 5);
  // First bearer moves100: clear distance=(2900-45)-(200+45)=2610.
  const moved = made({ ...input, overrides: [{ do: "move", member: "bearer-100-0", by: [0, 100, 0] }] });
  assert.equal(moved.facts.overrides[0].result, "done"); assert.deepEqual(moved.facts.joist_spans_mm, [2610]);
  // Removing one bearer leaves3 actual post contacts, so3*2=6 fixings, not6*2=12.
  const fewer = made({ ...input, fixings: { post_per_bearer: 2 }, overrides: [{ do: "remove", member: "bearer-100-0" }] });
  assert.equal(fewer.facts.fixings!.post_fixings, 6);
});
await test("return case67 has a feasible supported schedule", () => {
  // Independent two rectangles:5033*1600+2434*(3081-1600)=11657554.
  const m = made({ ...input, outline: [[0, 0], [5033, 0], [5033, 1600], [2434, 1600], [2434, 3081], [0, 3081]], posts: { ...input.posts, x: [100, 2334, 4933], y: [100, 1500, 2981] }, boards: { ...input.boards, stock_length: 3123 } });
  near(m.facts.area_mm2, 5033 * 1600 + 2434 * 1481); supportedJoints(m); audit(m);
  assert.ok(m.facts.boards.every(q => q.length_mm <= 3123));
});

await test("initial fascia and ledger members stay above ground", () => {
  // Fascia bottom=450-22-600=-172; ledger bottom=(450-22-140)-600=-312.
  refuse({ ...input, height: 450, fascia: { size: [600, 19] } }, /outside its outline or height/);
  refuse({ ...attachedInput, height: 450, ledger: { ...attachedInput.ledger, size: [600, 45], datum: { ...attachedInput.ledger.datum, height: 288 } } }, /outside its outline or height/);
});
await test("edited concave outlines retain their boundary in solids and counted families", () => {
  for (const counted of [false, true]) {
    const B = counted ? 12000 : 3000, h = counted ? 1783 : 1780, width = counted ? 20 : 140, gap = counted ? 0 : 5;
    const x = { ...input, outline: [[0, 0], [4800, 0], [4800, h], [1200, h], [1200, B], [0, B]], posts: { ...input.posts, x: [100, 1100, 4700], y: [100, 1680, B - 100] }, boards: { ...input.boards, width, gap } };
    const base = made(x), row = counted ? 89 : 12, id = `board-${row}-0-0`;
    // Row12:1200*140+3600*(1780-1740)=312000.
    // Row89:1200*20+3600*(1783-1780)=34800, with599 boards after removal.
    const edited = made({ ...x, overrides: [{ do: "remove", member: "board-0-0-0" }] });
    const fact = edited.facts.boards.find(q => q.id === id)!;
    near(area2(fact.outline_mm), counted ? 34800 : 312000);
    assert.deepEqual(fact.outline_mm, base.facts.boards.find(q => q.id === id)!.outline_mm);
    if (counted) assert.equal(edited.facts.board_family!.count, 599);
    else {
      const translated = made({ ...x, overrides: [{ do: "move", member: id, by: [0, -5, 0] }] });
      // Gap5 permits a5 move towards the previous row; every boundary y decreases by5.
      assert.equal(translated.facts.overrides[0].result, "done");
      assert.deepEqual(translated.facts.boards.find(q => q.id === id)!.outline_mm, fact.outline_mm.map(([x, y]) => [x, y - 5]));
      const moved = made({ ...x, overrides: [{ do: "move", member: id, by: [0, 0, -22] }] });
      // This vertical move crosses the frame, so it must be refused without changing the outline.
      assert.match(moved.facts.overrides[0].result, /not applied/);
      const copied = made({ ...x, overrides: [{ do: "double", member: id, by: [0, 0, -300] }] });
      // A disjoint copy below the joists has the same312000 plan area and ordered boundary.
      assert.equal(copied.facts.overrides[0].result, "done");
      near(area2(copied.facts.boards.find(q => q.id === `${id}-d1`)!.outline_mm), 312000);
    }
  }
});
await test("board fits: stated, chosen and refused", () => {
  const bands = (m: DeckMade) => [...new Set(m.facts.boards.filter(q => q.row >= 0).map(q => q.row))].sort((a, c) => a - c).map(row => {
    const ys = m.facts.boards.filter(q => q.row === row).flatMap(q => q.outline_mm.map(p => p[1]));
    return [Math.min(...ys), Math.max(...ys)];
  });
  // 3000 across at 145: from the start edge 20 full rows then 3000-20*145=100.
  // from_start: as before; 100 is over half a board, so unstated it is chosen and nothing changes.
  const plain = made({ ...input, boards: { ...input.boards, fit: "from_start" } });
  assert.deepEqual(plain.payload.parts, d.payload.parts);
  assert.deepEqual([plain.facts.board_fit.how, d.facts.board_fit.fit, d.facts.board_fit.how], ["stated", "from_start", "chosen"]);
  assert.match(d.facts.board_fit.why!, /last row is 100 mm, at least half a board/);
  // even_gap: whole boards only; 20 rows need (3000-2800)/19=10.5, 21 rows (3000-2940)/20=3, nearer 5: 21 at 3.
  const even = made({ ...input, boards: { ...input.boards, fit: "even_gap" } }); audit(even);
  assert.deepEqual([even.facts.board_fit.fit, even.facts.board_rows, even.facts.board_fit.gap_mm, even.facts.last_row_width_mm, even.facts.last_edge_gap_mm], ["even_gap", 21, 3, 140, 0]);
  assert.ok(even.facts.boards.every(q => Math.abs(q.width_mm - 140) < 1e-6));
  bands(even).forEach(([lo, hi], i) => { near(lo, i * 143); near(hi, i * 143 + 140); });
  // balanced: the stated 5 gap, first and last (140+100)/2=120, 19 full rows between: 120+19*140+20*5+120=3000.
  const balanced = made({ ...input, boards: { ...input.boards, fit: "balanced" } }); audit(balanced);
  assert.deepEqual([balanced.facts.board_rows, balanced.facts.board_fit.first_row_width_mm, balanced.facts.board_fit.last_row_width_mm, balanced.facts.board_fit.gap_mm], [21, 120, 120, 5]);
  const b = bands(balanced);
  near(b[0][1] - b[0][0], 120); near(b[20][1] - b[20][0], 120); near(b[1][0], 125); near(b[20][0], 2880); near(b[20][1], 3000);
  assert.ok(balanced.facts.boards.filter(q => q.row > 0 && q.row < 20).every(q => Math.abs(q.width_mm - 140) < 1e-6));
  near(balanced.facts.last_row_width_mm, 120); assert.equal(balanced.facts.last_edge_gap_mm, 0);
  // Unstated, a thin last row: 2915 leaves 2915-20*145=15; 20 whole boards at (2915-2800)/19=6.05, within 1.5 of 5.
  const evenChosen = made({ ...input, outline: { length: 4800, width: 2915 }, posts: { ...input.posts, y: [100, 2815] } }); audit(evenChosen);
  assert.deepEqual([evenChosen.facts.board_fit.fit, evenChosen.facts.board_fit.how, evenChosen.facts.board_rows, evenChosen.facts.board_fit.gap_mm], ["even_gap", "chosen", 20, 6.1]);
  assert.match(evenChosen.facts.board_fit.why!, /15 mm strip, under half a board, so the gap is 6\.1 mm instead of 5/);
  // 2950 leaves 50; whole boards would need 7.9 or 0.5, neither within 1.5 of 5: balanced, (140+50)/2=95 each.
  const balancedChosen = made({ ...input, outline: { length: 4800, width: 2950 }, posts: { ...input.posts, y: [100, 2850] } }); audit(balancedChosen);
  assert.deepEqual([balancedChosen.facts.board_fit.fit, balancedChosen.facts.board_fit.how, balancedChosen.facts.board_fit.first_row_width_mm, balancedChosen.facts.board_fit.last_row_width_mm], ["balanced", "chosen", 95, 95]);
  assert.match(balancedChosen.facts.board_fit.others, /from_start would rip the last row to 50 mm; even_gap would keep every board whole at a 7\.9 mm gap \(20 rows\)/);
  // The same deck at 45 degrees keeps the plain set-out when the fit is not stated.
  const diagonalThin = made({ ...input, outline: { length: 4800, width: 2950 }, posts: { ...input.posts, y: [100, 2850] }, boards: { ...input.boards, angle: 45 } }); audit(diagonalThin);
  assert.equal(diagonalThin.facts.board_fit.fit, "from_start");
  assert.deepEqual(diagonalThin.payload.parts, made({ ...diagonalThin.input, boards: { ...diagonalThin.input.boards, fit: "from_start" } }).payload.parts);
  // A border's inner field: 4850-290=4560 by 3050-290=2760; from the start edge the last row would be 5, so 19
  // whole boards at (2760-2660)/18=5.6 fill the field from edge to edge.
  const framed = made({ ...input, rim: { size: [140, 45] }, boards: { ...input.boards, overhang: 25, picture_frame: { width: 140, gap: 5 } } }); audit(framed);
  assert.deepEqual([framed.facts.board_fit.fit, framed.facts.board_rows], ["even_gap", 19]);
  const fb = bands(framed), field = framed.geometry.board_outline.map(p => p[1]);
  near(fb[0][0], Math.min(...field)); near(fb[18][1], Math.max(...field)); near(fb[1][0] - fb[0][1], 100 / 18);
  // Owner board edits replay on the rows as laid: board-0-0-0 is the 95 first row of the balanced deck.
  const edited = made({ ...balancedChosen.input, overrides: [{ do: "remove", member: "board-0-0-0" }, { do: "move", member: "board-1-0-0", by: [0, -5, 0] }] }); audit(edited);
  assert.ok(edited.facts.overrides.every(q => q.result === "done"));
  assert.equal(edited.facts.boards.length, 20); assert.equal(edited.facts.board_rows, 20);
  near(Math.min(...edited.facts.boards.find(q => q.id === "board-1-0-0")!.outline_mm.map(p => p[1])), 95);
  // Stated even_gap with no whole-board gap from 0 to 30: 200 across holds one 140 board and no second.
  refuse({ ...input, outline: { length: 4800, width: 200 }, posts: { ...input.posts, y: [100] }, boards: { ...input.boards, fit: "even_gap" } }, /No whole number of 140 mm boards fills the 200 mm across the rows with a gap from 0 to 30 mm/);
  // The fit is allowed in a saved deck style too.
  const { boards: _own, ...unboarded } = input;
  assert.equal(made({ ...unboarded, style: { name: "Sample", deck: { boards: { ...input.boards, fit: "balanced" } } } }).facts.board_fit.fit, "balanced");
});

await test("a common joist almost touching an end joist is left out and the space shared", () => {
  const long = { ...input, outline: { length: 4590, width: 3000 }, posts: { ...input.posts, x: [100, 2400, 4490] } };
  // 4590 long: end joist 4545..4590; the 4500 joist's face 4522.5 is 22.5 clear, under one joist (45): left out.
  // From the end joist (4567.5) to 4050 is 517.5, 67.5 over 450: 4050 moves 2/3*67.5=45, 3600 moves 22.5 -> 23.
  const m = made({ ...long, boards: { ...input.boards, stock_length: 3300 } }); audit(m); downstream(m); supportedJoints(m);
  assert.deepEqual(Object.values(m.facts.joist_centres_mm), [22.5, 450, 900, 1350, 1800, 2250, 2700, 3150, 3623, 4095, 4567.5]);
  assert.ok(!("joist-4500-0" in m.facts.joist_centres_mm) && m.facts.joist_centres_mm["joist-4050-0"] === 4095);
  assert.deepEqual(m.facts.omitted, ["joist-4500-0: left out, 22.5 mm clear of end joist joist-4567.5-0 (less than one joist, 45 mm); the space from joist-4567.5-0 to joist-4050-0 would be 517.5 mm centre to centre, 67.5 over the stated 450, so joist-4050-0 moved 45 mm and joist-3600-0 moved 23 mm toward joist-4567.5-0: the spaces there are now 472.5, 472 and 473 mm"]);
  // board joints land on the joists where they now are
  const centres = Object.values(m.facts.joist_centres_mm);
  for (const x of m.facts.boards.flatMap(q => q.joints_x_mm)) assert.ok(centres.some(c => Math.abs(c - x) < 0.1), `joint ${x} on a final joist`);
  // 4567.5 long: the 4500 joist touches the end joist (0 clear): left out; 4545-4050=495 is one joist over: nothing moves.
  const touching = made({ ...long, outline: { length: 4567.5, width: 3000 }, posts: { ...input.posts, x: [100, 2400, 4467.5] } }); audit(touching);
  assert.deepEqual(Object.values(touching.facts.joist_centres_mm), [22.5, 450, 900, 1350, 1800, 2250, 2700, 3150, 3600, 4050, 4545]);
  assert.match(touching.facts.omitted[0], /joist-4500-0: left out, 0 mm clear .* is 495 mm centre to centre, no more than one joist over the stated 450, so it stays$/);
  // 990 long: 900 stands 945-922.5=22.5 clear; beyond 450 is the start's end joist, so only 450 moves, by 67.5/2 -> 34.
  const short = made({ ...input, outline: { length: 990, width: 3000 }, posts: { ...input.posts, x: [100, 890] } }); audit(short);
  assert.deepEqual(Object.values(short.facts.joist_centres_mm), [22.5, 484, 967.5]);
  assert.match(short.facts.omitted[0], /joist-450-0 moved 34 mm toward joist-967\.5-0, sharing it over two spaces because end joist joist-22\.5-0 beyond it is fixed: the spaces there are now 483\.5 and 461\.5 mm$/);
  // His own edits win. Moving 3600 himself makes it fixed: only 4050 can move, by half (34).
  const own = made({ ...long, overrides: [{ do: "move", member: "joist-3600-0", by: [10, 0, 0] }] }); audit(own);
  assert.equal(own.facts.overrides[0].result, "done");
  assert.deepEqual([own.facts.joist_centres_mm["joist-3600-0"], own.facts.joist_centres_mm["joist-4050-0"]], [3610, 4084]);
  // Moving 4050 himself: the next member beyond is his, so nothing can move and the bigger space stays.
  const none = made({ ...long, overrides: [{ do: "move", member: "joist-4050-0", by: [10, 0, 0] }] }); audit(none);
  assert.deepEqual([none.facts.joist_centres_mm["joist-3600-0"], none.facts.joist_centres_mm["joist-4050-0"]], [3600, 4060]);
  assert.match(none.facts.omitted[0], /would be 507\.5 mm centre to centre, 57\.5 over the stated 450, and it stays: your joist joist-4050-0 is fixed, so no joist is free to move$/);
  // A joist he moved is never left out, even within a joist of the end joist.
  const kept = made({ ...long, overrides: [{ do: "move", member: "joist-4500-0", by: [-10, 0, 0] }] }); audit(kept);
  assert.equal(kept.facts.joist_centres_mm["joist-4500-0"], 4490); assert.deepEqual(kept.facts.omitted, []);
  // A rim beside the end: the rim (45) is fixed too; 4500 is 22.5 clear of it, as of the end joist above.
  const rimmed = made({ ...long, rim: { size: [140, 45] } }); audit(rimmed);
  assert.match(rimmed.facts.omitted[0], /^joist-4500-0: left out, 22\.5 mm clear of rim joist rim-1/);
});

const rng = random(7123); let accepted = 0;
for (let i = 0; i < 120; i++) {
  const L = 2400 + Math.floor(rng() * 13) * 300 + i % 17, B = 1800 + Math.floor(rng() * 9) * 150 - i % 19, H = 600 + Math.floor(rng() * 12) * 100;
  const x = { ...deckInput(), outline: { length: L, width: B }, height: H, posts: { size: [90, 90], x: [100, L - 100], y: [100, B - 100] }, joists: { size: [140, 45], spacing: rng() < .5 ? 450 : 600, set_out_from: rng() < .5 ? "start" : "end" }, boards: { ...input.boards, width: rng() < .5 ? 90 : 140, angle: rng() < .4 ? 45 : 0, stock_length: 12000 } };
  const m = made(x); audit(m); accepted++;
  assert.deepEqual(m.payload, made(x).payload, "stable ids and shapes");
  const changed = made({ ...x, height: H + 100 }); const back = made({ ...changed.input, height: H }); assert.deepEqual(back.payload, m.payload);
  const id = Object.entries(m.facts.joist_centres_mm).find(([, v]) => v > 100 && v < L - 100)![0];
  const o = { do: "move", member: id, by: [10, 0, 0] };
  const edited = made({ ...x, overrides: [o] }); audit(edited); assert.equal(edited.facts.overrides[0].result, "done");
  if (i % 10 === 0) {
    const rim = 45 + i % 3 * 10, ledger = 35 + i % 4 * 10;
    // Independent end subtraction: B-ledger-rim, with each edge retaining its section.
    const mixed = made({ ...x, posts: { ...x.posts, y: [B - 100] }, rim: { size: [140, rim] }, ledger: { size: [190, ledger], sides: [0], bearing: "hangers", datum: { from: [0, 0], to: [L, 0], height: H - 22, wall: "Sample wall" } } });
    audit(mixed); assert.ok(mixed.facts.members.filter(q => q.kind === "Joist").every(q => Math.abs(q.length_mm - (B - ledger - rim)) < 1e-6));
  }
  const rebuilt = made({ ...edited.input, height: H + 100 }); assert.equal(rebuilt.facts.overrides[0].result, "done");
  const opposite = made({ ...x, overrides: [o, { ...o, by: [-10, 0, 0] }] }); assert.deepEqual(opposite.payload.parts, m.payload.parts);
  refuse({ ...x, joists: { ...x.joists, spacing: 20 } }, /cannot fit/);
  // Independent frame/board bounds, including all diagonal corner cuts.
  const built = buildModel(m.payload); for (const p of built.parts) { assert.ok(p.bbox.min[0] >= -.1 && p.bbox.max[0] <= L + .1); assert.ok(p.bbox.min[1] >= -.1 && p.bbox.max[1] <= B + .1); assert.ok(p.bbox.min[2] >= -.1 && p.bbox.max[2] <= H + .1); }
}
const returnRng = random(0x1A57); let returnBoards = 0;
for (let i = 0; i < 48; i++) {
  const L = 4000 + Math.floor(returnRng() * 1600), B = 2600 + Math.floor(returnRng() * 900), a = Math.floor(L / 2), h = Math.floor(B * .57), right = i % 2 === 0, angle = i % 3 === 0 ? 45 : 0;
  const outline = right ? [[0, 0], [L, 0], [L, B], [a, B], [a, h], [0, h]] : [[0, 0], [L, 0], [L, h], [a, h], [a, B], [0, B]];
  const m = made({ ...input, outline, posts: { ...input.posts, x: [100, a - 100, L - 100], y: [100, h - 100, B - 100] }, boards: { ...input.boards, angle, stock_length: angle ? 12000 : 3200 } });
  audit(m); supportedJoints(m);
  const boardRemoved = made({ ...m.input, overrides: [{ do: "remove", member: "board-0-0-0" }] });
  const editedSolids = buildModel(boardRemoved.payload).parts;
  for (const fact of boardRemoved.facts.boards) {
    // Extruded plan area=finished volume/22, including concave and45 degree cuts.
    near(area2(fact.outline_mm), editedSolids.find(q => q.id === fact.id)!.volume / 22, "edited return area");
  }
  if (!angle) {
    const joists = buildModel(m.payload).parts.filter(q => q.name === "Joist"), short = joists.find(q => q.bbox.max[1] < B - 1)!;
    const full = joists.filter(q => q.bbox.max[1] > B - 1).sort((a, b) => a.bbox.min[0] - b.bbox.min[0]), k = Math.max(0, Math.floor(full.length / 2) - 1);
    const target = (full[k].bbox.min[0] + full[k].bbox.max[0] + full[k + 1].bbox.min[0] + full[k + 1].bbox.max[0]) / 4, centre = (short.bbox.min[0] + short.bbox.max[0]) / 2;
    // Short joist ends at h; moving it between full-height centres cannot support upper-row joints.
    const edited = made({ ...m.input, boards: { ...m.input.boards, stock_length: 2200 }, overrides: [{ do: "move", member: short.id, by: [target - centre, 0, 0] }] });
    assert.equal(edited.facts.overrides[0].result, "done"); supportedJoints(edited); audit(edited);
  }
  // Two disjoint rectangles: L*h + half-return*(B-h); joints have zero gap.
  // Independently integrate each row by horizontal slabs, including45 degree rows.
  const n = angle ? [-Math.SQRT1_2, Math.SQRT1_2] : [0, 1];
  const clip = (poly: number[][], at: number, keepAbove: boolean): number[][] => {
    const out: number[][] = [];
    poly.forEach((p, k) => { const q = poly[(k + 1) % poly.length], f = p[0] * n[0] + p[1] * n[1] - at, g = q[0] * n[0] + q[1] * n[1] - at, pin = keepAbove ? f >= 0 : f <= 0, qin = keepAbove ? g >= 0 : g <= 0;
      if (pin) out.push(p); if (pin !== qin) out.push([p[0] + (q[0] - p[0]) * f / (f - g), p[1] + (q[1] - p[1]) * f / (f - g)]);
    }); return out;
  };
  const rects = [[[0, 0], [L, 0], [L, h], [0, h]], right ? [[a, h], [L, h], [L, B], [a, B]] : [[0, h], [a, h], [a, B], [0, B]]];
  const start = Math.min(...outline.map(p => p[0] * n[0] + p[1] * n[1])), end = Math.max(...outline.map(p => p[0] * n[0] + p[1] * n[1]));
  // Each row's band by the fit the maker reports, worked out here from the stated 140 boards and 5 gap:
  // from_start at 145 pitch; even_gap whole boards at (width-rows*140)/(rows-1); balanced first and last at (140+left)/2.
  const fit = m.facts.board_fit.fit, across = end - start, count = m.facts.board_rows;
  if (angle) assert.equal(fit, "from_start", "45 degree boards keep the plain set-out");
  else assert.equal(fit, across - (Math.ceil(across / 145) - 1) * 145 < 70 ? (Math.abs((across - Math.ceil(across / 145) * 140) / (Math.ceil(across / 145) - 1) - 5) <= 1.5 || Math.abs((across - (Math.ceil(across / 145) - 1) * 140) / (Math.ceil(across / 145) - 2) - 5) <= 1.5 ? "even_gap" : "balanced") : "from_start");
  const bandOf = (row: number): [number, number] => {
    if (fit === "even_gap") { const g = (across - count * 140) / (count - 1); return [start + row * (140 + g), start + row * (140 + g) + 140]; }
    if (fit === "balanced") { const f = (140 + across - (count - 1) * 145) / 2; return row === 0 ? [start, start + f] : row === count - 1 ? [end - f, end] : [start + f + 5 + (row - 1) * 145, start + f + 5 + (row - 1) * 145 + 140]; }
    return [start + row * 145, Math.min(end, start + row * 145 + 140)];
  };
  for (let row = 0; row < m.facts.board_rows; row++) {
    const [lo, hi] = bandOf(row);
    const expected = rects.reduce((s, p) => s + Math.abs(area2(clip(clip(p, lo, true), hi, false) as [number, number][])), 0);
    const boards = m.facts.boards.filter(q => q.row === row);
    near(boards.reduce((s, q) => s + area2(q.outline_mm), 0), expected, "independent return coverage");
    if (row) assert.ok(boards.flatMap(q => q.joints_x_mm).every(x => m.facts.boards.filter(q => q.row === row - 1).flatMap(q => q.joints_x_mm).every(y => Math.abs(x - y) >= .1)));
  }
  returnBoards += m.facts.boards.length;
}
// Counted families: generated solids must remain disjoint;20*22*4800 per complete board.
for (let i = 0; i < 6; i++) {
  const B = 7620 + i * 20, m = made({ ...input, outline: { length: 4800, width: B }, posts: { ...input.posts, y: [100, B - 100] }, boards: { ...input.boards, width: 20, gap: 0 } });
  const frame = buildModel(m.payload).parts;
  assert.equal(m.facts.board_family!.count, B / 20);
  for (const fact of m.facts.boards) {
    const board = buildModel({ parts: [{ id: fact.id, name: "Sample board", material: "plain", stock: { type: "prism", plane: "xy", points: fact.outline_mm, depth: 22 }, at: [0, 0, 878] }] }).parts[0];
    near(board.volume, 4800 * 20 * 22);
    for (const q of frame.filter(q => q.bbox.max[2] > 878)) assert.ok(volumeOf(intersect(board.polys, q.polys)) <= 1);
  }
}
console.log(JSON.stringify({ return_audit_inputs: 48, return_boards: returnBoards, counted_family_audit_inputs: 6 }));
const faultRng = random(0x2dec2026);
for (let i = 0; i < 24; i++) {
  const h = 1701 + Math.floor(faultRng() * 99), B = 12000 + i * 20;
  const x = { ...input, outline: [[0, 0], [4800, 0], [4800, h], [1200, h], [1200, B], [0, B]], posts: { ...input.posts, x: [100, 1100, 4700], y: [100, h - 100, B - 100] }, boards: { ...input.boards, width: 20, gap: 0 }, overrides: [{ do: "remove", member: "board-0-0-0" }] };
  const m = made(x), row = Math.floor(h / 20), fact = m.facts.boards.find(q => q.row === row)!;
  // Return strip area=1200*20+3600*(h-row*20); a row on the return is a rectangle.
  near(area2(fact.outline_mm), 1200 * 20 + 3600 * (h - row * 20), "counted return boundary");
  assert.equal(m.facts.board_family!.count, B / 20 - 1);
  const height = 400 + Math.floor(faultRng() * 100);
  // Bottom=height-22-(height-21)=-1, without changing any geometry tolerance.
  refuse({ ...input, height, fascia: { size: [height - 21, 19] } }, /outside its outline or height/);
}
console.log(JSON.stringify({ edited_return_audit_inputs: 48, counted_concave_audit_inputs: 24, ground_audit_inputs: 24 }));
const thirdRng = random(0x3dec2026);
for (let i = 0; i < 24; i++) {
  const rimWidth = 30 + Math.floor(thirdRng() * 50), boardWidth = 90 + Math.floor(thirdRng() * 100), gap = Math.floor(thirdRng() * 10), end = i % 2 ? "end" : "start";
  // Across the first row: rimWidth+(boardWidth-rimWidth)=boardWidth.
  // Stock3300 admits3150 and2700, independent of board width or joint gap.
  const x = { ...input, rim: { size: [140,rimWidth] }, joists: { ...input.joists, set_out_from: end }, boards: { ...input.boards, width: boardWidth, gap, stock_length: 3300, joint_gap: i % 10 } };
  const m = made(x); supportedJoints(m); audit(m);
  assert.ok(m.facts.boards.every(q => q.length_mm <= 3300));
  const section = 42 + Math.floor(thirdRng() * 38), seam = section / 2;
  // seam-section/2=0 and seam+section/2=section, at all boundary edges.
  const border = { ...input, joists: { ...input.joists, size: [140,section], set_out_from: end }, boards: { ...input.boards, picture_frame: { width: seam, gap: 0 } } };
  audit(made(border));
  refuse({ ...border, boards: { ...border.boards, picture_frame: { width: seam - 0.1, gap: 0 } } }, /border support falls outside/);
  // Move the short member by1125 or1575; both L orientations admit2200 stock.
  const right = i % 2 === 0, h = 1780 + Math.floor(thirdRng() * 40);
  const outline = right ? [[0,0],[4800,0],[4800,3000],[2400,3000],[2400,h],[0,h]] : [[0,0],[4800,0],[4800,h],[2400,h],[2400,3000],[0,3000]];
  const diagonal = made({ ...input, outline, posts: { ...input.posts, x: [100,2300,4700], y: [100,h-100,2900] }, boards: { ...input.boards, angle: 45, stock_length: 2200, joint_gap: 4 }, overrides: [{ do: "move", member: right ? "joist-1350-0" : "joist-3150-0", by: [right ? 1575 : -1125,0,0] }] });
  supportedJoints(diagonal); audit(diagonal);
}
console.log(JSON.stringify({ rim_joint_audit_inputs: 24, flush_border_audit_inputs: 24, outside_border_audit_inputs: 24, short_diagonal_audit_inputs: 24 }));
console.log(JSON.stringify({ maker: "deck", audit_inputs: accepted, hand_parts: [d.facts.parts, attached.facts.parts, l.facts.parts, diagonal.facts.parts], larger_parts: larger.facts.parts, picture_frame_parts: trimmed.facts.parts, family_parts: family.facts.parts }));
