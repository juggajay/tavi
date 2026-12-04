import "../isolate.js";
import assert from "node:assert/strict";
import test from "node:test";
import { makePergola, type PergolaMade } from "../../src/workshop/pergola.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { audit, pergolaInput, downstream, near, random } from "./outdoor-proof.js";
const made = (input: unknown): PergolaMade => { const m = makePergola(input); assert.ok(!("error" in m), "error" in m ? m.error : ""); return m as PergolaMade; };
const refuse = (input: unknown, pattern: RegExp) => { const m = makePergola(input); assert.ok("error" in m); assert.match(m.error, pattern); };
const input = pergolaInput();
await test("added rafters retain their actual centres and separate cutting profiles", () => {
  // Added stock spans2925-135=2790, centre800+45/2=822.5;
  // total7*3000+2790=23790. A second60-wide box has centre1000+60/2=1030.
  const x = { ...input, overrides: [{ do: "add", part: { id: "sample-infill", name: "Rafter", size: [45,2790,140], at: [800,135,2400], grain: "y" } }] };
  const m = made(x); assert.equal(m.facts.overrides[0].result, "done");
  near(m.facts.rafter_centres_mm["sample-infill"], 822.5);
  assert.equal(m.facts.rafters.count, 7); assert.ok(!m.facts.rafters.ids.includes("sample-infill"));
  const extra = m.facts.rafter_groups.find(q => q.ids.includes("sample-infill"))!;
  near(extra.length_mm, 2790); assert.deepEqual(extra.section_mm, [45,140]); assert.deepEqual(extra.cuts, []);
  near(m.facts.rafter_groups.reduce((sum, q) => sum + q.count * q.length_mm, 0), 23790);
  audit(m); downstream(m);
  for (const end of ["start", "end"]) {
    const mixed = made({ ...input, rafters: { ...input.rafters, set_out_from: end }, overrides: [x.overrides[0], { do: "add", part: { id: "sample-wide", name: "Rafter", size: [60,2790,140], at: [1000,135,2400], grain: "y" } }, { do: "double", member: "sample-infill", by: [700,0,0] }] });
    near(mixed.facts.rafter_centres_mm["sample-wide"], end === "end" ? 3600 - 1030 : 1030);
    assert.equal(mixed.facts.rafter_groups.length, 3);
    assert.equal(mixed.facts.rafter_groups.find(q => q.ids.includes("sample-infill"))!.count, 2);
    audit(mixed); downstream(mixed);
  }
});
// Hand sum: four posts 2400; two beams 3600; seven rafters 3000 at
// flush end centres and five internal set-out centres. Housing on each post =140*35*190.
// Beam top2400, underside2210. Total=4*2400+2*3600+7*3000=37800.
const p = made(input); audit(p); downstream(p);
assert.deepEqual(p.facts.counts, { Beam: 2, Post: 4, Rafter: 7 }); assert.equal(p.facts.housings.length, 4); near(p.facts.rafters.length_mm, 3000);
near(p.facts.members.reduce((s, m) => s + m.length_mm, 0), 37800); assert.ok(p.facts.beam_undersides_mm.every(q => q.height === 2210));
assert.deepEqual(Object.values(p.facts.rafter_centres_mm), [22.5, 600, 1200, 1800, 2400, 3000, 3577.5]);
assert.ok(p.facts.housings.every(q => q.at_from_post_base_mm.join() === [0, 105, 2210].join()));

// Attached at y0, ledger top2400; far beam heel y2835, rise=2835*tan5=248.03036.
// Post top2648.03036, beam underside2458.03036. Rafter LP-LP:
// 3600/cos5 + 140*tan5 =3625.99983, with 300 level overhang each end.
// Seat90: heel plumb7.87398, square depth7.84402; brace LP-LP600 at45.
const slopeInput = { ...input, posts: { ...input.posts, y: [2800] }, pitch: 5, rafters: { ...input.rafters, overhang: [300, 300], seat: 90 }, ledger: { size: [190, 90], datum: { from: [0, 0], to: [3600, 0], height: 2400, wall: "Sample wall" } }, braces: { size: [90, 45], length: 600, places: [{ post: "post-100-2800", toward: "end" }, { post: "post-3500-2800", toward: "start" }] } };
const slope = made(slopeInput); audit(slope); downstream(slope);
near(slope.facts.rafters.length_mm, 3600 / Math.cos(5 * Math.PI / 180) + 140 * Math.tan(5 * Math.PI / 180));
near(slope.facts.beam_undersides_mm.find(q => q.y === 2835)!.height, 2210 + 2835 * Math.tan(5 * Math.PI / 180));
assert.equal(slope.facts.counts["Knee brace"], 2); slope.facts.members.filter(q => q.kind === "Knee brace").forEach(q => near(q.length_mm, 600));
near(slope.facts.rafters.end_cut_off_square_deg, 5); near(slope.facts.rafters.end_cut_to_edge_deg, 85);
assert.equal(slope.facts.housings.length, 2); near(slope.facts.rafters.cuts[0].depth_square_mm, 90 * Math.sin(5 * Math.PI / 180));
const square = made({ ...slopeInput, rafters: { ...slopeInput.rafters, ends: "square" } }); audit(square); near(square.facts.rafters.length_mm, 3600 / Math.cos(5 * Math.PI / 180) - 140 * Math.tan(5 * Math.PI / 180));
const bat = made({ ...slopeInput, battens: { size: [45, 35], spacing: 300, first: 0, overhang: [0, 0] } }); audit(bat); downstream(bat); assert.ok(bat.facts.counts.Batten > 10);
const falling = made({ ...slopeInput, pitch: -5 }); audit(falling); downstream(falling); near(falling.facts.beam_undersides_mm.find(q => q.y === 2835)!.height, 2210 - 2835 * Math.tan(5 * Math.PI / 180)); near(falling.facts.rafters.length_mm, slope.facts.rafters.length_mm);
const fallingBattens = made({ ...slopeInput, pitch: -5, battens: { size: [45, 35], spacing: 300, first: 0, overhang: [0, 0] } }); audit(fallingBattens);
const fallRatio = made({ ...slopeInput, pitch: undefined, fall: { rise: 1000 * Math.tan(5 * Math.PI / 180), run: 1000 } }); audit(fallRatio); near(fallRatio.facts.pitch_deg, -5);
const fromLedger = made({ ...slopeInput, posts: { ...slopeInput.posts, height: undefined }, pitch: -5 }); audit(fromLedger); near(fromLedger.facts.members.find(q => q.kind === "Post")!.length_mm, 2400 - 2835 * Math.tan(5 * Math.PI / 180));
const top = made({ ...input, beams: { size: [190, 90], bearing: "on_top", overhang: [100, 100] } }); audit(top); near(top.facts.beam_undersides_mm[0].height, 2400); assert.equal(top.facts.housings.length, 0);
const limit = made({ ...input, outline: { length: 29300, width: 3000 }, posts: { ...input.posts, x: [100, 29200] }, rafters: { ...input.rafters, spacing: 100 } }); audit(limit); assert.equal(limit.facts.parts, 300);
refuse({ ...input, outline: { length: 29400, width: 3000 }, posts: { ...input.posts, x: [100, 29300] }, rafters: { ...input.rafters, spacing: 100 } }, /smaller pergolas/);
audit(made({ ...input, outline: { length: 300, width: 300 }, posts: { size: [10, 10], height: 300, x: [20, 280], y: [20, 280] }, beams: { size: [10, 10], bearing: "housed", housing_depth: 1, overhang: [0, 0] }, rafters: { ...input.rafters, size: [10, 10], spacing: 100 } }));
refuse({ ...input, beams: { ...input.beams, housing_depth: 140 } }, /housing/); refuse({ ...input, pitch: 45 }, /35/); refuse({ ...input, roof: "hip" }, /roof/);
refuse({ ...input, posts: { ...input.posts, x: [100, 100] } }, /grid/);
const missing = makePergola({ tag: "P2", beams: { bearing: "housed" }, braces: {} }); assert.ok("missing" in missing && missing.missing!.includes("beams housing_depth") && missing.missing!.includes("braces length"));
const larger = made({ ...input, outline: { length: 6000, width: 4500 }, posts: { ...input.posts, x: [100, 3000, 5900], y: [100, 4300] }, rafters: { ...input.rafters, spacing: 450, overhang: [200, 200] }, battens: { size: [45, 35], spacing: 300, first: 0, overhang: [0, 0] } }); audit(larger);
await test("brace contact requires an explicit offset when centring misses the post", () => {
  // Post y2730..2870; beam y2850..2940; centred45 brace y2872.5..2917.5
  // misses by2.5. Explicit offset0 gives2850..2895, with20 of contact at the post.
  const x = { ...input, beams: { ...input.beams, housing_depth: 20 }, braces: { size: [90, 45], length: 600, places: [{ post: "post-100-2800", toward: "end" }] } };
  refuse(x, /offset_from_beam/);
  for (const toward of ["start", "end"]) {
    const post = toward === "end" ? "post-100-2800" : "post-3500-2800";
    const m = made({ ...x, braces: { ...x.braces, places: [{ post, toward, offset_from_beam: 0 }] } }); audit(m);
    const built = buildModel(m.payload), brace = built.parts.find(q => q.name === "Knee brace")!, support = built.parts.find(q => q.id === post)!;
    near(brace.bbox.min[1], 2850); near(Math.min(brace.bbox.max[1], support.bbox.max[1]) - Math.max(brace.bbox.min[1], support.bbox.min[1]), 20);
    const moved = made({ ...m.input, overrides: [{ do: "move", member: post, by: [toward === "end" ? -20 : 20, 0, 0] }] });
    assert.match(moved.facts.overrides[0].result, /loses contact/);
  }
});
await test("beam and rafter spans retain distinctions after support edits", () => {
  // Centre100 moves100 to200:3500-200-140=3160; the other beam stays3260.
  const m = made({ ...input, overrides: [{ do: "move", member: "post-100-100", by: [100, 0, 0] }] });
  assert.deepEqual([...m.facts.spans_mm.beam_between_posts].sort((a, b) => a - b), [3160, 3260]);
  assert.deepEqual(m.facts.spans_mm.by_beam.map(q => q.clear_mm), [[3160], [3260]]);
  // Remove a support: that beam has no between-post interval, while the other still does.
  const removed = made({ ...input, overrides: [{ do: "remove", member: "post-100-100" }] });
  assert.deepEqual(removed.facts.spans_mm.by_beam.map(q => q.clear_mm), [[], [3260]]);
  // On-top beam y55..145 moves50 to105..195:2755-195=2560 between beams.
  const moved = made({ ...input, beams: { ...input.beams, bearing: "on_top" }, overrides: [{ do: "move", member: "beam-100", by: [0, 50, 0] }] });
  assert.equal(moved.facts.overrides[0].result, "done"); assert.deepEqual(moved.facts.spans_mm.rafter_between_beams, [2560]); audit(moved);
});
await test("each override candidate is coped before validation in either pitch direction", () => {
  // Moved rafter0..45 becomes20..65; post30..170 needs a65-30=35 relief.
  // Moving the post instead to10..150 also changes the overlap from15 to35.
  for (const pitch of [5, -5]) for (const o of [
    { do: "move", member: "rafter-22.5", by: [20, 0, 0] },
    { do: "move", member: "post-100-100", by: [-20, 0, 0] },
    { do: "double", member: "rafter-22.5", by: [45, 0, 0] },
  ]) {
    const m = made({ ...input, pitch, rafters: { ...input.rafters, seat: 90, overhang: [200, 200] }, overrides: [o] });
    assert.equal(m.facts.overrides[0].result, "done"); audit(m);
    const relief = m.facts.post_top_reliefs.find(q => q.post === "post-100-100" && q.rafter === (o.do === "double" ? "rafter-22.5-d1" : "rafter-22.5"))!;
    // With falling pitch the rafter rises back above the post before its outer-face seat;
    // these same edits therefore need no relief at all (the solid audit checks contact).
    if (pitch > 0) near(relief.width_mm, o.do === "double" ? 45 : 35);
    else assert.equal(m.facts.post_top_reliefs.length, 0);
    // A refused candidate must leave the previously validated reliefs and solids intact.
    const rejected = made({ ...m.input, overrides: [o, { do: "move", member: "rafter-22.5", by: [-1000, 0, 0] }] });
    assert.match(rejected.facts.overrides[1].result, /not applied/); assert.deepEqual(rejected.payload.parts, m.payload.parts); assert.deepEqual(rejected.facts.post_top_reliefs, m.facts.post_top_reliefs);
  }
});
await test("all brace copies retain their original support contacts", () => {
  // A90 by45 by400 box has no stated post or beam association; placement is required.
  const unassociated = made({ ...input, overrides: [{ do: "add", part: { id: "sample-brace", name: "Knee brace", size: [90, 45, 400], at: [500, 500, 500], grain: "z" } }] });
  assert.match(unassociated.facts.overrides[0].result, /associated post and beam/);
  for (const toward of ["start", "end"]) {
    const post = toward === "end" ? "post-100-2800" : "post-3500-2800", member = `brace-${post}-${toward}`;
    const x = { ...input, beams: { ...input.beams, housing_depth: 20 }, braces: { size: [90, 45], length: 600, places: [{ post, toward, offset_from_beam: 0 }] } };
    // Post ends2800+70=2870; beam starts2850; copy starts2850+45=2895:25 clear.
    const missed = made({ ...x, overrides: [{ do: "double", member, by: [0, 45, 0] }] });
    assert.match(missed.facts.overrides[0].result, /loses contact/); assert.equal(missed.facts.counts["Knee brace"], 1);
    // With90 housing the brace starts2780; copies2825 and2870: the second loses contact.
    const deep = made({ ...x, beams: { ...x.beams, housing_depth: 90 }, overrides: [{ do: "double", member, by: [0, 45, 0] }, { do: "double", member: `${member}-d1`, by: [0, 45, 0] }] });
    assert.equal(deep.facts.overrides[0].result, "done"); assert.match(deep.facts.overrides[1].result, /loses contact/);
    audit(deep);
    const removed = made({ ...deep.input, overrides: [{ do: "double", member, by: [0, 45, 0] }, { do: "remove", member }, { do: "remove", member: post }] });
    assert.equal(removed.facts.overrides[1].result, "done"); assert.match(removed.facts.overrides[2].result, /loses contact/);
  }
});
await test("falling rows and initial members cannot cross ground", () => {
  // Far top=2000-2700*tan35=109.439647; housing bottom=top-190=-80.560353.
  refuse({ ...input, posts: { ...input.posts, height: 2000 }, pitch: -35, rafters: { ...input.rafters, seat: 45 } }, /below ground/);
  // On-top far post=300-2700*tan35<0, so even without a housing it cannot be built.
  refuse({ ...input, posts: { ...input.posts, height: 300 }, beams: { ...input.beams, bearing: "on_top" }, pitch: -35, rafters: { ...input.rafters, seat: 45 } }, /below ground/);
});
await test("housing facts follow final posts including repeated copies and removals", () => {
  const member = "post-100-100";
  const m = made({ ...input, overrides: [{ do: "double", member, by: [140, 0, 0] }, { do: "double", member: `${member}-d1`, by: [140, 0, 0] }, { do: "remove", member }] });
  // Four+two copies-one removal=five; every cut=140*35*190=931000 at[0,105,2210].
  assert.equal(m.facts.housings.length, 5); assert.equal(m.facts.counts.Post, 5);
  assert.ok(m.facts.housings.some(q => q.post === `${member}-d1-d2`));
  for (const h of m.facts.housings) { assert.deepEqual(h.at_from_post_base_mm, [0, 105, 2210]); near(h.size_mm.reduce((s, n) => s * n, 1), 931000); }
  audit(m);
});
await test("pitched batten envelopes allow unrelated edits and reject real escapes", () => {
  for (const pitch of [-15, 15]) for (const ends of ["square", "plumb"]) {
    const x = { ...input, pitch, rafters: { ...input.rafters, seat: 45, ends, overhang: [100, 200] }, battens: { size: [70, 35], spacing: 400, first: 0, overhang: [0, 0] } };
    // Thickness projection=35*sin15=9.058667; internal centre600+10=610.
    const m = made({ ...x, overrides: [{ do: "move", member: "rafter-600", by: [10, 0, 0] }] });
    assert.equal(m.facts.overrides[0].result, "done"); near(m.facts.rafter_centres_mm["rafter-600"], 610); audit(m);
    const outside = made({ ...x, overrides: [{ do: "move", member: "batten-0", by: [0, pitch > 0 ? -20 : 20, 0] }] });
    assert.match(outside.facts.overrides[0].result, /not applied/);
  }
});
await test("pitched clear spans explicitly measure horizontal support faces", () => {
  // Housed beams start135 and2835, each90 wide:2835-(135+90)=2610 in plan.
  // Its along-slope projection would be2610/cos15=2702.070830, a different quantity.
  const m = made({ ...input, pitch: 15, rafters: { ...input.rafters, seat: 45 } });
  assert.deepEqual(m.facts.spans_mm.rafter_between_beams, [2610]);
  assert.match(m.facts.measured, /clear spans are horizontal plan distances/);
  assert.ok(Math.abs(2610 / Math.cos(Math.PI / 12) - 2610) > 90);
});
const rng = random(9917); let accepted = 0;
const faultRng = random(0x2dec2026);
for (let i = 0; i < 24; i++) {
  const pitch = 5 + Math.floor(faultRng() * 30), threshold = 190 + 2700 * Math.tan(pitch * Math.PI / 180);
  // Far housing bottom=(threshold-1)-2700*tan(pitch)-190=-1.
  refuse({ ...input, pitch: -pitch, posts: { ...input.posts, height: threshold - 1 }, rafters: { ...input.rafters, seat: 45 } }, /below ground/);
  const thickness = 10 + Math.floor(faultRng() * 10), housing = 2 * thickness + 10 + i % 20, toward = i % 2 ? "start" : "end", post = i % 2 ? "post-3500-2800" : "post-100-2800", member = `brace-${post}-${toward}`;
  // Both adjacent thicknesses fit within housing>=2*thickness; shifting the copy
  // by housing then puts its near face at2870+thickness, clear of its original post.
  const m = made({ ...input, beams: { ...input.beams, housing_depth: housing }, braces: { size: [90, thickness], length: 600, places: [{ post, toward, offset_from_beam: 0 }] }, overrides: [{ do: "double", member, by: [0, thickness, 0] }, { do: "move", member: `${member}-d1`, by: [0, housing, 0] }] });
  assert.equal(m.facts.overrides[0].result, "done"); assert.match(m.facts.overrides[1].result, /loses contact/); audit(m);
}
console.log(JSON.stringify({ batten_edit_audit_inputs: 120, copied_housing_audit_inputs: 120, brace_copy_audit_inputs: 24, ground_audit_inputs: 24 }));
for (let i = 0; i < 120; i++) {
  const L = 2400 + Math.floor(rng() * 10) * 300 + i % 17, B = 2100 + Math.floor(rng() * 10) * 150 - i % 19, H = 2100 + Math.floor(rng() * 7) * 100, pitch = Math.floor(rng() * 16) * (rng() < .5 ? 1 : -1);
  const x = { ...pergolaInput(), outline: { length: L, width: B }, posts: { ...input.posts, height: H, x: [100, L - 100], y: [100, B - 200] }, rafters: { ...input.rafters, spacing: rng() < .5 ? 450 : 600, overhang: [200, 200], seat: 90, ends: rng() < .5 ? "square" : "plumb" }, pitch };
  const m = made(x); audit(m); accepted++;
  // Vary pitch sign, square/plumb ends and unequal plan overhangs with battens.
  const battenInput = { ...x, rafters: { ...x.rafters, overhang: [100 + i % 37, 200 + i % 53] }, battens: { size: [55, 35], spacing: 350, first: 0, overhang: [10, 40] } };
  const battenEdit = made({ ...battenInput, overrides: [{ do: "move", member: `rafter-${x.rafters.spacing}`, by: [10, 0, 0] }] });
  assert.equal(battenEdit.facts.overrides[0].result, "done"); audit(battenEdit);
  const copiedPost = made({ ...x, overrides: [{ do: "double", member: "post-100-100", by: [140, 0, 0] }] });
  assert.equal(copiedPost.facts.overrides[0].result, "done"); assert.equal(copiedPost.facts.housings.length, 5); audit(copiedPost);
  for (const p of buildModel(m.payload).parts) { assert.ok(p.bbox.min[0] >= -.1 && p.bbox.max[0] <= L + .1); assert.ok(p.bbox.min[1] >= -200.1 && p.bbox.max[1] <= B + 200.1); assert.ok(p.bbox.min[2] >= -.1); }
  assert.deepEqual(m.payload, made(x).payload);
  const changed = made({ ...x, posts: { ...x.posts, height: H + 100 } }), back = made({ ...changed.input, posts: { ...changed.input.posts, height: H } }); assert.deepEqual(back.payload, m.payload);
  const id = `rafter-${x.rafters.spacing}`, o = { do: "move", member: id, by: [10, 0, 0] };
  const edited = made({ ...x, overrides: [o] }); audit(edited); assert.equal(edited.facts.overrides[0].result, "done");
  assert.equal(made({ ...edited.input, posts: { ...x.posts, height: H + 100 } }).facts.overrides[0].result, "done");
  const opposite = made({ ...x, overrides: [o, { ...o, by: [-10, 0, 0] }] }); assert.deepEqual(opposite.payload.parts, m.payload.parts);
  refuse({ ...x, beams: { ...x.beams, housing_depth: 140 } }, /housing/);
  // First post centre100 moves37..53; clear span=L-200-140-move.
  const move = 37 + i % 17, shifted = made({ ...x, beams: { ...x.beams, housing_depth: 10 + i % 36 }, overrides: [{ do: "move", member: "post-100-100", by: [move, 0, 0] }] });
  assert.equal(shifted.facts.overrides[0].result, "done");
  near(shifted.facts.spans_mm.by_beam[0].clear_mm[0], L - 340 - move); near(shifted.facts.spans_mm.by_beam[1].clear_mm[0], L - 340); audit(shifted);
  // End rafter0..45 moves20, giving35 across the post beginning30, for both pitch signs.
  if (pitch) {
    const end = made({ ...x, overrides: [{ do: "move", member: "rafter-22.5", by: [20, 0, 0] }] });
    assert.equal(end.facts.overrides[0].result, "done"); audit(end);
    if (pitch > 0) near(end.facts.post_top_reliefs.find(q => q.post === "post-100-100" && q.rafter === "rafter-22.5")!.width_mm, 35);
    else assert.equal(end.facts.post_top_reliefs.length, 0);
  }
}
console.log(JSON.stringify({ maker: "pergola", audit_inputs: accepted, hand_parts: [p.facts.parts, slope.facts.parts], larger_parts: larger.facts.parts, sloping_length: slope.facts.rafters.length_mm, far_beam_underside: slope.facts.beam_undersides_mm.find(q => q.y === 2835)!.height, falling_beam_underside: falling.facts.beam_undersides_mm.find(q => q.y === 2835)!.height }));
const thirdRng = random(0x3dec2026);
for (let i = 0; i < 24; i++) {
  const trim = Math.floor(thirdRng() * 30), width = 25 + Math.floor(thirdRng() * 40), length = 2790 - 2 * trim, end = i % 2 ? "end" : "start";
  // Both ends stay on their90-wide beams. Length=(2925-trim)-(135+trim).
  // Centre=800+width/2; total7*3000+2*length after copying the added box.
  const m = made({ ...input, rafters: { ...input.rafters, set_out_from: end }, overrides: [{ do: "add", part: { id: "sample-varied", name: "Rafter", size: [width,length,140], at: [800,135+trim,2400], grain: "y" } }, { do: "double", member: "sample-varied", by: [700,0,0] }] });
  assert.ok(m.facts.overrides.every(q => q.result === "done"));
  near(m.facts.rafter_centres_mm["sample-varied"], end === "end" ? 3600 - 800 - width / 2 : 800 + width / 2);
  assert.equal(m.facts.rafters.count, 7);
  const added = m.facts.rafter_groups.find(g => g.ids.includes("sample-varied"))!;
  near(added.length_mm, length); assert.equal(added.count, 2); assert.deepEqual(added.cuts, []);
  near(m.facts.rafter_groups.reduce((sum,g) => sum + g.count * g.length_mm, 0), 7*3000+2*length);
  audit(m);
}
console.log(JSON.stringify({ mixed_rafter_group_audit_inputs: 24 }));
