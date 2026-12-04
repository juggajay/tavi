// The roof maker (src/workshop/roof-frame.ts, on roof-planes.ts): a gable and a skillion from plain numbers, their
// rafters' lengths, cut places and angles against sums worked by hand below, their counts, the ridge, the optional
// members only as stated, every member meeting the others without overlapping, ids that stay the same when it's made
// again, his own changes kept and said, a battens family when the model would be too big, and the plain one-sentence
// refusals (hips and valleys, what's missing listed at once, sizes that can't be cut). Made-up sizes throughout.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeRoofFrame, type RoofMade } from "../../src/workshop/roof-frame.js";
import { commonRafter } from "../../src/shared/calc/roof.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { MAX_ROOF_PARTS, modelProblem } from "../../src/store/model.js";

const RAD = Math.PI / 180;
const near = (a: number, b: number, what: string, tol = 0.11) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} is not ${b}`);
const made = (input: Record<string, unknown>): RoofMade => {
  const r = makeRoofFrame(input);
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as RoofMade;
};
const refused = (input: Record<string, unknown>) => {
  const r = makeRoofFrame(input);
  assert.ok("error" in r, "it should have been refused");
  return r as { error: string; missing?: string[] };
};
/** No two members really overlap (touching faces, a birdsmouth on a plate or an outrigger in its housing, aren't). */
const sound = (m: RoofMade, what: string) => {
  assert.equal(modelProblem(m.payload), null, what);
  const c = checkModel(m.payload);
  assert.deepEqual(c.errors, [], `${what}: ${c.errors.join("; ")}`);
  assert.deepEqual(c.clashes.filter((x) => x.overlap_mm3 > 50 && Math.min(...x.overlap_size_mm) > 0.5), [], what);
};

// ---- a gable from plain numbers: 6000 along the eaves, 4000 across, plates at 2700, 90 wide ----
const base = { tag: "R1", kind: "gable", outline: { length: 6000, width: 4000 }, plate_height: 2700, plate_width: 90 };
const gableIn = {
  ...base, pitch: 25, rafters: { size: [140, 45], spacing: 600, set_out_from: "start" }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb",
  verge: { overhang: 300, fly_rafter: { size: [140, 45] }, outriggers: { size: [70, 35], spacing: 600 } },
  ceiling_joists: { size: [90, 45], beside_rafters: true }, collar_ties: { size: [90, 45], height: 600, every: 2 }, gable_studs: { size: [90, 45], spacing: 600 }, fascia: { size: [185, 25] },
};
const g = made(gableIn);
sound(g, "the gable");
// the sums by hand: run 2000 to the ridge's centre, 25°, a 140 x 45 rafter on a 90 seat, a 45 ridge, a 450 plumb tail
const p = 25, c = Math.cos(p * RAD), s = Math.sin(p * RAD), t = Math.tan(p * RAD);
const run = 4000 / 2, D = 140, seat = 90, ridgeT = 45, eave = 450;
const overall = (run - ridgeT / 2 + eave) / c + D * t; // plumb cut to plumb cut along the slope, plus one plumb cut's run of the depth
const heel = eave / c + seat * t * s; // tail's long point (bottom corner) along the underside to under the heel, then up to the heel
const seatEnd = heel + seat * c;
const overPlate = D / c - seat * t; // the rafter left over the plate, measured plumb at the heel
const ridgeTop = 2700 + overPlate + (run - ridgeT / 2) * t;
near(overall, 2743.73, "hand sum for the common rafter", 0.01);
const commons = g.facts.rafters.find((x) => x.kind === "Common rafter")!;
near(commons.overall_mm, overall, "common rafter, long point to long point");
assert.equal(commons.measured, "long point to long point");
near(commons.to_each_cut_mm["birdsmouth heel"], heel, "tail to the heel");
near(commons.to_each_cut_mm["birdsmouth seat ends"], seatEnd, "tail to the seat's end");
near(commons.to_each_cut_mm["ridge plumb cut, long point (top edge)"], overall, "tail to the ridge cut");
assert.equal(commons.plumb_cut, `65° to the edge (bevel 25° off square): ${Math.round(t * 1000)} rise in 1000 run`);
assert.equal(commons.seat_cut, "25° to the edge (level): the same 466 in 1000");
assert.match(commons.birdsmouth, new RegExp(`^seat 90 wide \\(level\\), plumb cut ${Math.round(seat * t * 10) / 10} high, ${Math.round(seat * s * 10) / 10} deep square to the rafter \\(27% of its depth\\); ${Math.round(overPlate * 10) / 10} of rafter over the plate`));
assert.match(commons.tail, /^plumb, the eave 450 measured level from the wall frame/);
assert.match(g.facts.measured, /long point to long point/);
// counts: commons at 600, 1200 ... 5400 from the start (6000 would be on the end rafter): 9 a side; an end rafter each end
assert.equal(commons.count, 18);
assert.equal(commons.planes, "P1 (9) and P2 (9), mirror images");
assert.equal(g.facts.rafters.find((x) => x.kind === "End rafter")!.count, 4);
assert.equal(g.facts.rafters.find((x) => x.kind === "Fly rafter")!.count, 4);
assert.deepEqual(Object.values(g.facts.rafter_centres_mm), Array.from({ length: 9 }, (_, i) => 600 * (i + 1)));
// the same maths as roof_calc: the run, rise and set-out length come from the one shared piece
const shared = commonRafter(run, p, { depth: D, seat, ridge: ridgeT });
near(g.facts.planes[0].rise_mm, shared.rise, "rise to the ridge's centre");
assert.equal(g.facts.planes[0].rise_per_1000_run, 466);
near(g.facts.heights_mm["top of the ridge"], ridgeTop, "top of the ridge");
near(g.facts.heights_mm["set-out line at the ridge's centre"], 2700 + run * t, "set-out line at the ridge");
assert.match(g.facts.ridge!, /^190 x 45, 6600 long/); // run out to the fly rafters' outsides: 6000 + 2 x 300
// the members, each only as stated: 9 joists beside the commons, ties at every second pair (5), 10 gable studs, 2 fascias
assert.deepEqual(g.facts.members, { "End rafter": 4, "Common rafter": 18, "Fly rafter": 4, Ridge: 1, Outrigger: 12, "Ceiling joist": 9, "Collar tie": 5, "Gable stud": 10, Fascia: 2 });
const yIn = (600 - overPlate) / t; // where a tie's underside meets the rafters' backs, from each wall's outside
const tie = g.payload.parts.find((x) => x.id === "CT-r600")!;
near(Math.max(...(tie.stock as { points: number[][] }).points.map((q) => q[0])) - Math.min(...(tie.stock as { points: number[][] }).points.map((q) => q[0])), 4000 - 2 * yIn, "collar tie, long point to long point");
assert.ok(!g.payload.parts.some((x) => x.id === "CT-r1200"), "ties only at every second pair");
// metres by section: 26 rafters of 140 x 45 (commons, ends and fly rafters), all the same length
near(g.facts.metres_by_section.find((x) => x.section === "140 x 45")!.metres, Math.round(26 * overall / 10) / 100, "metres of 140 x 45", 0.011);
assert.ok(g.facts.left_out!.every((x) => /^GS-/.test(x)), "only gable studs too short to stand were left out");

// stable ids: made again it's the same model; at another pitch its members keep their ids
assert.deepEqual(made(gableIn).payload, g.payload);
const steeper = made({ ...gableIn, pitch: 30 });
assert.deepEqual(steeper.payload.parts.map((x) => x.id), g.payload.parts.map((x) => x.id));
assert.ok(steeper.facts.rafters[0].overall_mm > overall);

// only what he stated: a plain gable has rafters, end rafters and the ridge, nothing else
const plain = made({ ...base, pitch: 25, rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 } });
assert.deepEqual(plain.facts.members, { "End rafter": 4, "Common rafter": 18, Ridge: 1 });
assert.ok(plain.facts.assumed!.includes("the rafters are set out from the start"));
assert.ok(plain.facts.assumed!.some((x) => /seat is the full width of the plate/.test(x)));

// A centre stud's narrow shoulders fit beside the ridge; its convex hull fills the real notch.
const notched = made({ ...base, pitch: 25, rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 35] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 }, gable_studs: { size: [90, 45], spacing: 600 } });
const studs = notched.geom.members.filter(m => m.kind === "gable_stud");
assert.equal(notched.facts.members["Gable stud"], 10);
assert.deepEqual(studs.map(m => m.id), ["start", "end"].flatMap(end => [800, 1400, 2000, 2600, 3200].map(y => `GS-${end}-${y}`)));
const studLengths = [800, 1400, 2000, 2600, 3200].map(y => ((y === 2000 ? 1982.5 : Math.min(y + 22.5, 4000 - y + 22.5)) - 90) * t);
near(notched.facts.metres_by_section.find(x => x.section === "90 x 45")!.metres, 2 * studLengths.reduce((a, b) => a + b, 0) / 1000, "all ten stud lengths counted", 0.005);
const notchedSolids = buildModel(notched.payload).parts;
for (const end of ["start", "end"]) {
  const centre = notchedSolids.find(m => m.id === `GS-${end}-2000`)!;
  near(studs.find(m => m.id === centre.id)!.length, (1982.5 - 90) * t, "centre stud shoulder long point", 0.001);
  for (const other of notchedSolids.filter(m => m.id !== centre.id)) assert.ok(volumeOf(intersect(centre.polys, other.polys)) <= 0.5, `${centre.id} fits beside ${other.id}`);
}
assert.ok(!notched.facts.left_out!.some(x => /GS-(start|end)-2000/.test(x)));
sound(notched, "notched centre studs");

// With a flush tail there is no separate plumb cut; the timber removed at the seat still reduces the height.
for (const kind of ["gable", "skillion"]) for (const seatWidth of [60, 90]) {
  const flush = made({ ...base, kind, plate_height: kind === "gable" ? 2700 : undefined, low_plate_height: kind === "skillion" ? 2700 : undefined, pitch: 25, seat: seatWidth, rafters: { size: [140, 45], spacing: 600 }, ridge: kind === "gable" ? { size: [190, 45] } : undefined, eave_overhang: 0, high_overhang: kind === "skillion" ? 0 : undefined, verge: { overhang: 0 } });
  const expectedHeight = 140 / c - seatWidth * t;
  const rafter = flush.facts.rafters.find(m => m.kind === "Common rafter")!;
  const heights = [...rafter.birdsmouth.matchAll(/; ([\d.]+) of rafter over the plate/g)].map(m => Number(m[1]));
  assert.equal(heights.length, kind === "gable" ? 1 : 2);
  heights.forEach(h => near(h, expectedHeight, `${kind} seat ${seatWidth}: remaining plumb timber`, 0.05));
  const solid = buildModel(flush.payload).parts.find(m => m.id === "P1-r600")!;
  const top = Math.max(...solid.polys.flatMap(p => p.v).filter(v => Math.abs(v[1]) < 0.01).map(v => v[2]));
  near(top - 2700, expectedHeight, `${kind}: flush solid height`, 0.01);
}
sound(plain, "the plain gable");
// set out from the end: the same centres measured from the other end
const fromEnd = made({ ...base, pitch: 25, rafters: { size: [140, 45], spacing: 450, set_out_from: "end" }, ridge: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb", verge: { overhang: 0 } });
assert.ok(fromEnd.payload.parts.some((x) => x.id === "P1-r450") && Object.values(fromEnd.facts.rafter_centres_mm).every((v) => v % 450 === 0));

// ---- his own changes: kept in the input, done again each time, said when they no longer fit ----
const changed = made({ ...gableIn, overrides: [{ do: "move", member: "r1800", by: 100 }, { do: "double", member: "r600", side: "end" }, { do: "remove", member: "P2-r3000" }, { do: "add", at: 2700 }, { do: "move", member: "r2400", by: 600 }, { do: "remove", member: "start" }] });
const res = changed.facts.overrides!;
assert.deepEqual(res.map((x) => x.result), ["done", "done", "done", "done", "no longer fits: it would overlap r3000", "not done: P1-start is an end rafter, which stays flush with the end".replace("P1-start", "start")]);
const at = (id: string) => changed.payload.parts.find((x) => x.id === id);
assert.ok(at("P1-r600-dbl") && at("P2-r600-dbl") && at("P1-a2700") && at("P2-a2700") && at("P1-r3000") && !at("P2-r3000"));
assert.equal(changed.facts.rafter_centres_mm.r1800, 1900, "moved 100 toward the end, both planes");
assert.ok(changed.facts.rafter_centres_mm["P1-r3000"] === 3000 && !("r3000" in changed.facts.rafter_centres_mm), "taken out of P2 only");
// the ceiling joist beside a moved rafter moves with it, keeping its id; the pair with one rafter gone has none
const cj = (m: RoofMade, id: string) => m.payload.parts.find((x) => x.id === id)?.at?.[0];
near(cj(changed, "CJ-r1800")!, cj(g, "CJ-r1800")! + 100, "the joist moved with its rafter", 0.001);
assert.ok(!cj(changed, "CJ-r3000"));
sound(changed, "the gable with his changes");
assert.equal(made({ ...gableIn, overrides: [{ do: "move", member: "r1800", by: 100 }] }).payload.parts.find((x) => x.id === "P1-r1800")!.at![0], at("P1-r1800")!.at![0], "the same change gives the same rafter");

// ---- a skillion from plain numbers: 4800 x 3000, low plate 2400, 10°, its high plate worked out ----
const sk = made({ tag: "R2", kind: "skillion", outline: { length: 4800, width: 3000 }, low_plate_height: 2400, plate_width: 90, pitch: 10, rafters: { size: [190, 45], spacing: 600 }, eave_overhang: 450, high_overhang: 300, tail_cut: "plumb", verge: { overhang: 0 }, fascia: { size: [185, 25] } });
sound(sk, "the skillion");
{
  const p2 = 10, c2 = Math.cos(p2 * RAD), s2 = Math.sin(p2 * RAD), t2 = Math.tan(p2 * RAD), D2 = 190;
  const highHeel = 3000 - 90; // the high plate's inside face, from the low wall's outside
  const highPlate = 2400 + highHeel * t2; // the set-out line through both heels
  near(sk.facts.heights_mm["top of the high plate"], highPlate, "the high plate's height a 10° pitch needs");
  assert.ok(sk.facts.assumed!.some((x) => /high side's plate top is at 2913.1/.test(x)));
  const all = (450 + 3000 + 300) / c2 + D2 * t2; // plumb tail to plumb tail, plus one plumb cut's run of the depth
  const r = sk.facts.rafters.find((x) => x.kind === "Common rafter")!;
  near(r.overall_mm, all, "skillion rafter, long point to long point");
  near(r.to_each_cut_mm["birdsmouth heel (low plate)"], 450 / c2 + 90 * t2 * s2, "tail to the low heel");
  near(r.to_each_cut_mm["birdsmouth heel (high plate)"], 450 / c2 + 90 * t2 * s2 + highHeel / c2, "tail to the high heel (both on the set-out line)");
  assert.equal(r.count, 7); // 600 ... 4200; 4800 is the end
  assert.equal(r.plumb_cut, "80° to the edge (bevel 10° off square): 176 rise in 1000 run");
  assert.deepEqual(sk.facts.members, { "End rafter": 2, "Common rafter": 7, Fascia: 2 });
}
// the skillion's two plates given: the pitch from them; a high plate that's out for the pitch given is refused, saying
// the height it needs
const fromPlates = made({ tag: "R3", kind: "skillion", outline: { length: 3000, width: 2400 }, low_plate_height: 2400, high_plate_height: 2400 + 2310 * Math.tan(12 * RAD), plate_width: 90, rafters: { size: [140, 45], spacing: 600 }, eave_overhang: 300, high_overhang: 300, tail_cut: "square", verge: { overhang: 0 } });
near(fromPlates.facts.planes[0].pitch_deg, 12, "the pitch from the plates");
assert.match(fromPlates.facts.rafters[0].tail, /^square to the rafter/);
sound(fromPlates, "the skillion from its plates");
// a skillion on two beams, as stated, square tails both ends and fly rafters at the sides: square cut to square cut is
// the slope's length less one plumb cut's run of the depth (each long point is the corner further out)
const beams = made({ tag: "R4", kind: "skillion", outline: { length: 6000, width: 3600 }, low_plate_height: 2400, high_plate_height: 2400 + (3600 - 90) * Math.tan(5 * RAD), low_beam: { size: [290, 90] }, high_beam: { size: [290, 90] }, rafters: { size: [190, 45], spacing: 600 }, eave_overhang: 600, high_overhang: 300, tail_cut: "square", verge: { overhang: 300, fly_rafter: { size: [190, 45] } } });
assert.deepEqual(beams.facts.members, { "End rafter": 2, "Common rafter": 9, "Fly rafter": 2, Beam: 2 });
near(beams.facts.rafters.find((x) => x.kind === "Common rafter")!.overall_mm, (600 + 3600 + 300) / Math.cos(5 * RAD) - 190 * Math.tan(5 * RAD), "square tails both ends");
sound(beams, "the skillion on beams");
assert.match(refused({ tag: "R3", kind: "skillion", outline: { length: 3000, width: 2400 }, low_plate_height: 2400, high_plate_height: 3000, plate_width: 90, pitch: 10, rafters: { size: [140, 45], spacing: 600 }, eave_overhang: 300, high_overhang: 300, tail_cut: "plumb", verge: { overhang: 0 } }).error, /too high for the rafters to sit on; it needs to be at 2807\.3, or give the pitch its two plates make\.$/);

// ---- refusals, one sentence each ----
// Hip kinds are now built; their missing section is asked for. The gable/skillion sums above stay unchanged.
assert.deepEqual(refused({ ...gableIn, kind: "hip", verge: { overhang: 0 }, ceiling_joists: false, collar_ties: false, gable_studs: false, fascia: false }).missing, ["the hips' size"]);
assert.match(refused({ ...gableIn, kind: "dutch gable" }).error, /a roof is a gable, skillion, hip or hip-and-valley here/);
assert.match(refused({ ...gableIn, kind: "pitched" }).error, /^R1: a roof is a gable, skillion, hip or hip-and-valley here\.$/);
// everything missing, listed at once
const none = refused({ ...base });
assert.deepEqual(none.missing, ["the pitch", "the rafters' size", "the rafter spacing", "the ridge's size", "the eave overhang (level, from the wall frame to the end of the rafter; 0 for none)", "the overhang at the gable ends (level, from the end wall frame to the outside of the barge; 0 for none)"]);
assert.match(none.error, /^R1 needs the pitch, the rafters' size, .* and the overhang at the gable ends .*\. Give them on the roof or in its framing style, then try again\.$/);
// optional members stated without their sizes are asked for, never filled in
assert.deepEqual(refused({ ...gableIn, ceiling_joists: {}, battens: { spacing: 330 }, fascia: {} }).missing, ["the ceiling joists' size", "where the ceiling joists go: beside every rafter, or their spacing", "the battens' size", "the fascia's size"]);
assert.deepEqual(refused({ ...gableIn, verge: { overhang: 300 } }).missing, ["what carries the overhang at the ends: a fly rafter (its size), outriggers (their size and spacing), or both"]);
assert.match(refused({ ...gableIn, eave_overhang: 40, tail_cut: "square", fascia: false }).error, /^R1: a square-cut tail on a 140 rafter at 25° needs an overhang of 69\.2 at least/);
assert.match(refused({ ...gableIn, roof_pitch: 25 }).error, /^R1: "roof_pitch" isn't something a roof takes\./);
assert.match(refused({ ...gableIn, collar_ties: { size: [90, 45], height: 1100, every: 1 } }).error, /^R1: collar ties 1100 above the plate would run into the ridge; their top must be at \d+(\.\d)? above the plate or lower\.$/);
assert.match(refused({ ...gableIn, high_overhang: 300 }).error, /a gable has two eaves alike/);
assert.match(refused({ ...gableIn, seat: 120 }).error, /^R1: a 120 birdsmouth seat is wider than the 90 plate it sits on\.$/);
assert.match(refused({ ...gableIn, kind: "skillion", ridge: undefined, plate_height: undefined, low_plate_height: 2400, high_plate_height: 2400, pitch: undefined, ceiling_joists: false, collar_ties: false, gable_studs: false }).error, /would be flat/);

// ---- too many battens to model one by one: counted instead, and said ----
const big = made({ tag: "R9", kind: "gable", outline: { length: 24000, width: 16000 }, plate_height: 3000, plate_width: 140, pitch: 30, rafters: { size: [240, 45], spacing: 300 }, ridge: { size: [290, 45] }, eave_overhang: 600, tail_cut: "plumb", verge: { overhang: 0 }, ceiling_joists: { size: [140, 45], beside_rafters: true }, battens: { size: [70, 35], spacing: 100 } });
assert.ok(big.payload.parts.length <= MAX_ROOF_PARTS && !big.payload.parts.some((x) => x.name === "Batten"));
assert.match(big.facts.battens!, /^\d+ rows of 70 x 35 at 100 centres \(\d+ on P1 and \d+ on P2\), each 24000 long: counted, not modelled one by one/);
assert.ok(big.facts.metres_by_section.some((x) => x.section === "70 x 35 (batten)" && x.metres > 0));
console.log(`roof maker: gable ${g.payload.parts.length} members (common rafter ${commons.overall_mm} long point to long point), skillion ${sk.payload.parts.length}, the big gable ${big.payload.parts.length} with ${big.facts.battens!.split(" ")[0]} batten rows counted`);
