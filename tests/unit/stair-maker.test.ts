import "../isolate.js";
import assert from "node:assert/strict";
import { makeStair, parseStair, resolveStair, type StairMade } from "../../src/workshop/stair.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { boxesOverlap } from "../../src/shared/model3d/math.js";
import { modelProblem, MAKERS, STAIR_RECIPE } from "../../src/store/model.js";
import { stairCalc } from "../../src/shared/calc/stairs.js";
import { NCC_HEADROOM, NCC_STAIRS } from "../../src/shared/calc/ncc.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { provedLayouts } from "../../src/workshop/layout.js";
import { checkLayout } from "../../src/shared/cutting/checker.js";
import type { CuttingInput } from "../../src/shared/cutting/types.js";
import type { Vec3 } from "../../src/shared/protocol.js";

const near = (a: number, b: number, why = "measurement", tol = 0.1) => assert.ok(Math.abs(a - b) <= tol, `${why}: ${a} != ${b}`);
export const baseStair = { tag: "S1", layout: "straight", total_rise_mm: 2700, width_mm: 900, going_mm: 260, risers: 15, open_risers: false, top_tread: "below", strings: { kind: "cut", size: [300, 45], count: 2 }, tread: { thickness_mm: 40, nosing_mm: 25 }, riser_mm: 18, upper_floor_receiving_mm: 40 };
export const landingStair = { ...baseStair, layout: "quarter", landing: { lower_risers: 8, length_mm: 1000, deck_mm: 40, trimmer: [190, 90], joist: [140, 45], spacing_mm: 285, support: "posts", post: [90, 90] } };
const made = (input: Record<string, unknown>) => { const r = makeStair(input); assert.ok(!("error" in r), "error" in r ? r.error : ""); return r as StairMade; };
const refuse = (input: Record<string, unknown>, match: RegExp) => { const r = makeStair(input); assert.ok("error" in r); assert.match(r.error, match); return r; };

// Review regressions use independent hand sums and measured solids. Collect all failures on the old build.
const regressionFailures: string[] = [];
const regression = (name: string, check: () => void) => { try { check(); } catch (e) { regressionFailures.push(`${name}: ${e instanceof Error ? e.message : e}`); } };
regression("guard dimensions", () => {
  // 300 centres - 25 width = 275 clear; 865 - 300 = 565 height shortfall.
  refuse({ ...baseStair, guards: [{ flight: 1, side: "left", rail: [65, 45], height_mm: 300 }] }, /height|865/i);
});
regression("guard clear bays", () => {
  // 300 - 25 = 275 > 125, including when the first bay itself is only 100.
  refuse({ ...baseStair, guards: [{ flight: 1, side: "left", baluster: [25, 25], height_mm: 900, spacing_mm: 300, first_gap_mm: 100 }] }, /gap|baluster/i);
});
regression("signed low headroom", () => {
  // Crossing = (2100 - 25*180/260 - 2000 - 180)*260/180 = -140.555556.
  // Opening = ceil(3640 - (-140.555556)) = 3781, extending before the first nose.
  near(made({ ...baseStair, ceiling_mm: 2100 }).facts.flights[0].headroom!.opening_from_top_riser_mm, 3781);
});
regression("zero high headroom", () => {
  // 6000 - 2700 = 3300 > 2000, so no opening is required: 0.
  near(made({ ...baseStair, ceiling_mm: 6000 }).facts.flights[0].headroom!.opening_from_top_riser_mm, 0);
});
regression("landing final going", () => {
  // Last nose 6*260-18-25=1517; deck nose 7*260-18-25=1777; difference 260.
  for (const layout of ["quarter", "half"]) for (const kind of ["cut", "housed"]) {
    const breadth = (layout === "half" ? 2 : 1) * (kind === "housed" ? 990 : 900) + (layout === "half" ? 100 : 0);
    const m = made({ ...landingStair, layout, strings: { ...baseStair.strings, kind, ...(kind === "housed" ? { housing_depth_mm: 12, top_margin_mm: 30 } : {}) }, landing: { ...landingStair.landing, gap_mm: 100, spacing_mm: (breadth - 45) / Math.ceil(breadth / 400) } });
    const b = buildModel(m.payload), deck = b.parts.find(p => p.id === "L-deck")!, last = b.parts.find(p => p.id === "F1-T7")!;
    near(deck.bbox.min[0] - last.bbox.min[0], 260, `${layout}/${kind} final going`);
  }
});
regression("housed nosing margin", () => {
  // Required intercept 180+(18+25)*180/260+30=239.769231; actual margin must be 30.
  const m = made({ ...baseStair, strings: { kind: "housed", size: [300, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 30 } });
  const b = buildModel(m.payload), string = b.parts.find(p => p.id === "F1-S1")!, tread = b.parts.find(p => p.id === "F1-T5")!;
  const plane = string.polys.find(p => p.p.n[2] > .5 && p.p.n[0] < -.1)!.p;
  near((plane.w - plane.n[0] * tread.bbox.min[0] - plane.n[1] * string.bbox.min[1]) / plane.n[2] - tread.bbox.max[2], 30);
});
regression("terminal landing riser", () => {
  // 8*180-20 - 7*180 = 160 high, meeting the underside at 1420.
  const m = made({ ...landingStair, landing: { ...landingStair.landing, deck_mm: 20 } });
  const b = buildModel(m.payload), riser = b.parts.find(p => p.id === "F1-R8")!, deck = b.parts.find(p => p.id === "L-deck")!;
  near(riser.size[2], 160); near(riser.bbox.max[2], deck.bbox.min[2]);
});
regression("absent override flight", () => {
  // One retained instruction requires one outcome, even with zero matching flights.
  for (const override of [{ do: "add", flight: 2, at: 450 }, { do: "move", member: "F2-S1", by: 20 }]) {
    const m = made({ ...baseStair, overrides: [override] });
    assert.equal(m.facts.overrides.length, 1); assert.match(m.facts.overrides[0].result, /absent/);
  }
});
assert.deepEqual(regressionFailures, [], regressionFailures.join("\n"));

// 180-20=160 at the receiving floor, independently of a 40 thick tread; 180-40=140 internally.
for (const kind of ["cut", "housed"]) for (const layout of ["straight", "quarter", "half"]) for (const top_tread of ["below", "level"]) {
  const breadth = (layout === "half" ? 2 : 1) * (kind === "housed" ? 990 : 900) + (layout === "half" ? 100 : 0);
  const m = made({ ...baseStair, layout, top_tread, upper_floor_receiving_mm: 20, strings: { ...baseStair.strings, kind, ...(kind === "housed" ? { housing_depth_mm: 12, top_margin_mm: 30 } : {}) }, ...(layout === "straight" ? {} : { landing: { ...landingStair.landing, deck_mm: 20, gap_mm: 100, spacing_mm: (breadth - 45) / Math.ceil(breadth / 400) } }) });
  const b = buildModel(m.payload);
  for (const f of m.facts.flights) {
    const height = f.id === m.facts.flights.at(-1)!.id && top_tread === "level" ? 140 : 160;
    const r = b.parts.find(p => p.id === `${f.id}-R${f.risers}`)!;
    near(r.size[2], height, "receiving surface controls terminal riser");
    near(m.facts.riser_sizes.find(p => p.id === r.id)!.size_mm[2], height);
    for (const s of m.facts.stringers.filter(s => s.flight === f.id && s.kind === "housed")) {
      near(s.housings.find(h => h.kind === "riser" && h.step === f.risers)!.size_mm[2], height, "matching terminal pocket");
      if (f.id === "F1" && layout !== "straight") {
        const slot = s.housings.find(h => h.kind === "landing")!;
        near(slot.position_mm[0], 1777); near(slot.size_mm[0], 43); near(slot.size_mm[2], 20);
      }
    }
  }
}
// The external construction is absent: do not substitute tread thickness for its receiving underside.
const absentFloor = refuse({ ...baseStair, upper_floor_receiving_mm: undefined }, /receiving underside/);
assert.ok(absentFloor.missing!.some(s => s.includes("upper_floor_receiving_mm")));
refuse({ ...baseStair, upper_floor_receiving_mm: 180 }, /no positive height/); // 180-180=0.
refuse({ ...landingStair, total_rise_mm: 1725, going_mm: 320, landing: { ...landingStair.landing, deck_mm: 150 } }, /no positive height/); // 1725/15-150=-35.
// Ordinary 180-60=120 passes, but terminal 180-55=125 must be refused; 180-56=124 passes.
const openBoundary = { ...landingStair, open_risers: true, tread: { thickness_mm: 60, nosing_mm: 25 }, upper_floor_receiving_mm: 60 };
refuse({ ...openBoundary, landing: { ...landingStair.landing, deck_mm: 55 } }, /open gap.*125/);
made({ ...openBoundary, landing: { ...landingStair.landing, deck_mm: 56 } });
refuse({ ...baseStair, open_risers: true, tread: { thickness_mm: 60, nosing_mm: 25 }, upper_floor_receiving_mm: 55 }, /open gap.*125/);

// Clear run is 3640-2*90=3460. At 149 centres and 25 width, internal gaps are 124.
// First gap 32 gives 3460-(32+22*149+25)=125 at the far end: refuse; 33 leaves 124.
const bayGuard = { flight: 1, side: "left", newel: [90, 90], newel_height_mm: 1200, rail: [65, 45], height_mm: 865, baluster: [25, 25], spacing_mm: 149, first_gap_mm: 33 };
const tightBays = made({ ...baseStair, guards: [bayGuard] });
assert.ok(tightBays.facts.guards[0].clear_gaps_mm!.every(g => g < 125));
near(tightBays.facts.guards[0].clear_gaps_mm!.at(-1)!, 124);
assert.ok(tightBays.facts.guards[0].checks.every(c => c.ok));
refuse({ ...baseStair, guards: [{ ...bayGuard, first_gap_mm: 32 }] }, /clear baluster gap.*125/);
refuse({ ...baseStair, guards: [{ ...bayGuard, first_gap_mm: 125, spacing_mm: 130 }] }, /clear baluster gap.*125/);
made({ ...baseStair, guards: [{ ...bayGuard, first_gap_mm: 0, spacing_mm: 130 }] }); // exactly meets the lower post.
refuse({ ...baseStair, guards: [{ ...bayGuard, first_gap_mm: undefined }] }, /first baluster clear gap/);
refuse({ ...baseStair, guards: [{ ...bayGuard, rail: undefined, newel: undefined, height_mm: 864 }] }, /height.*864/); // 865-864=1.
// With no posts, the whole 3640 run is bounded: 149 centres, 25 width, first gap 64 gives last gap 124.
made({ ...baseStair, guards: [{ ...bayGuard, newel: undefined, first_gap_mm: 64 }] });
refuse({ ...baseStair, guards: [{ ...bayGuard, newel: undefined, first_gap_mm: 63 }] }, /clear baluster gap.*125/);

// Open-riser housed margin uses 0 riser thickness: intercept 180+100*180/260+30=279.230769.
const openMargin = made({ ...baseStair, open_risers: true, upper_floor_receiving_mm: 60, tread: { thickness_mm: 60, nosing_mm: 100 }, strings: { kind: "housed", size: [400, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 30 } });
const openMarginBuilt = buildModel(openMargin.payload), marginString = openMarginBuilt.parts.find(p => p.id === "F1-S1")!, marginTread = openMarginBuilt.parts.find(p => p.id === "F1-T5")!;
const marginPlane = marginString.polys.find(p => p.p.n[2] > .5 && p.p.n[0] < -.1)!.p;
near((marginPlane.w - marginPlane.n[0] * marginTread.bbox.min[0] - marginPlane.n[1] * marginString.bbox.min[1]) / marginPlane.n[2] - marginTread.bbox.max[2], 30);
// Headroom threshold at top nose: 2700+2000+25*180/260 gives 0; 1 mm lower needs ceil(260/180)=2.
const topThreshold = 4700 + 25 * 180 / 260;
near(made({ ...baseStair, ceiling_mm: topThreshold }).facts.flights[0].headroom!.opening_from_top_riser_mm, 0);
near(made({ ...baseStair, ceiling_mm: topThreshold - 1 }).facts.flights[0].headroom!.opening_from_top_riser_mm, 2);

// Written hand case: 2700 / 15 = 180 rise; 14 * 260 = 3640 run; 2 * 180 + 260 = 620.
// One pitch triangle has sides 180, 260, sqrt(100000) = 316.227766; pitch = 34.695154 degrees.
// Cut blank top starts 140 above floor. Its high long point projects to 3640*cos + 2660*sin.
// Cutting the last notch takes 180*sin from that projection. Throat = 300 - 260*sin = 152.005.
const straight = made(baseStair);
near(straight.facts.flights[0].rise_mm, 180); near(straight.facts.total_going_mm, 3640);
near(straight.facts.flights[0].two_r_plus_g_mm, 620); near(straight.facts.flights[0].pitch_deg, 34.695154, "pitch");
assert.deepEqual(straight.facts.members, { Tread: 14, Riser: 15, Stringer: 2 });
const C = 260 / Math.sqrt(100000), S = 180 / Math.sqrt(100000);
near(straight.facts.stringers[0].blank_length_mm, 3640 * C + 2660 * S, "blank");
near(straight.facts.stringers[0].overall_mm, 3640 * C + 2480 * S, "finished");
near(straight.facts.stringers[0].throat_mm!, 300 - 260 * S, "throat");
for (const [i, mark] of straight.facts.stringers[0].marks.entries()) {
  near(mark.rise_line_mm, 140 * S + i * Math.sqrt(100000), "square rise line");
  near(mark.going_line_mm, mark.rise_line_mm, "square going line");
}
// Same hand case, housed: clear width 900, overall 990; 12 deep each side makes 924 long treads.
// Band top is 180+(18+25)*180/260+30=239.769231 at the bottom rear face.
// Blank projects to 3640*C + (2730+43*180/260)*S; 28 actual pockets per side.
const housed = made({ ...baseStair, strings: { kind: "housed", size: [300, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 30 } });
near(housed.facts.stringers[0].overall_mm, 3640 * C + (2730 + 43 * 180 / 260) * S, "housed length");
near(housed.facts.footprint_mm[1], 990); near(housed.facts.tread_sizes[0].size_mm[1], 924);
assert.equal(housed.facts.stringers[0].housings.length, 28);
assert.ok(housed.payload.parts.filter(p => p.name === "Stringer").every(p => p.cuts!.length === 15));
// Quarter turn: eight rises to 1440; lower run 7*260=1820, upper 6*260=1560; 13 goings=3380.
// Deck (1000+18+25)=1043 by 900; framing stays at its datum. Footprint 2863 by 2460.
const quarter = made(landingStair);
near(quarter.facts.landing!.height_mm, 1440); near(quarter.facts.total_going_mm, 3380);
assert.equal(quarter.facts.members["Landing joist"], 4); assert.equal(quarter.facts.members["Landing post"], 4);
near(quarter.facts.footprint_mm[0], 2863); near(quarter.facts.footprint_mm[1], 2460);
// Dog-leg: same steps, landing width 2*900+100=1900; joists at 0,285,...1710,1855: eight.
const half = made({ ...landingStair, layout: "half", landing: { ...landingStair.landing, gap_mm: 100 } });
near(half.facts.landing!.size_mm[1], 1900); near(half.facts.footprint_mm[0], 2863); near(half.facts.footprint_mm[1], 1900);
assert.equal(half.facts.members["Landing joist"], 8);

/** Measure only built polygon vertices, with per-flight directions recovered from tread faces. */
function audit(m: StairMade, clashes = true) {
  assert.equal(modelProblem(m.payload), null);
  const b = buildModel(m.payload), f = m.facts, w = resolveStair(parseStair(m.payload.made_by!.params)).input;
  assert.equal(b.parts.length, f.parts); assert.equal(f.schedule.length, f.parts);
  for (const k of [0, 1, 2]) near(b.bbox.min[k], 0, "lowest corner");
  near(b.bbox.max[0], f.footprint_mm[0]); near(b.bbox.max[1], f.footprint_mm[1]);
  assert.deepEqual(Object.fromEntries([...new Set(b.parts.map(p => p.name))].map(n => [n, b.parts.filter(p => p.name === n).length])), f.members);
  let lengthSum = 0;
  for (const row of f.schedule) {
    const p = b.parts.find(p => p.id === row.id)!;
    const source = m.payload.parts.find(p => p.id === row.id)!;
    const ax = source.grain === "x" ? 0 : source.grain === "y" ? 1 : 2;
    near(p.size[ax], row.length_mm, row.id + " along grain"); lengthSum += p.size[ax];
    const crossSizes = [0, 1, 2].filter(k => k !== ax).map(k => p.size[k]).sort((a, b) => a - b);
    [...row.section_mm].sort((a, b) => a - b).forEach((v, i) => near(v, crossSizes[i], row.id + " measured section"));
    assert.ok(p.volume > 0, row.id);
    assert.ok(!p.cutEffects.some(c => c.problem === "removes the whole part"), row.id);
  }
  near(lengthSum, f.total_length_mm, "all lengths total");
  for (const sz of [...f.tread_sizes, ...f.riser_sizes]) {
    const bp = b.parts.find(p => p.id === sz.id)!;
    for (const k of [0, 1, 2]) near(bp.size[k], sz.size_mm[k], sz.id + " section");
  }
  let riseTotal = 0, runTotal = 0;
  for (const fl of f.flights) {
    const ts = b.parts.filter(p => p.id.startsWith(fl.id + "-T"));
    const tops = ts.map(p => p.bbox.max[2]).sort((a, b) => a - b);
    const rise = tops[0] - fl.origin_mm[2]; near(rise, fl.rise_mm);
    tops.slice(1).forEach((z, i) => near(z - tops[i], rise, "tread rise"));
    const direction = fl.turn_deg === 0 ? [1, 0] : fl.turn_deg === 90 ? [0, 1] : [-1, 0];
    const strings = b.parts.filter(p => f.stringers.some(s => s.id === p.id && s.flight === fl.id));
    const startX = fl.origin_mm[0] * direction[0] + fl.origin_mm[1] * direction[1];
    const builtRun = Math.max(...strings.flatMap(p => p.polys.flatMap(poly => poly.v)).map(v => v[0] * direction[0] + v[1] * direction[1])) - startX;
    near(builtRun, (fl.goings + Number(fl.top_tread.startsWith("level"))) * fl.going_mm, "measured string stop including one-tread flights");
    // goings are nosing to nosing: a tread under a riser is longer at its back than a level top tread with none above
    const along = (bp: typeof ts[number]) => bp.polys.flatMap(poly => poly.v).map(v => v[0] * direction[0] + v[1] * direction[1]);
    const front = (bp: typeof ts[number]) => Math.min(...along(bp)), rear = (bp: typeof ts[number]) => Math.max(...along(bp));
    const noses = ts.map(front).sort((a, b) => a - b);
    const going = noses[1] === undefined ? fl.going_mm : noses[1] - noses[0]; near(going, fl.going_mm);
    noses.slice(1).forEach((x, i) => near(x - noses[i], going, "tread going"));
    near(Math.atan2(rise, going) * 180 / Math.PI, fl.pitch_deg, "measured pitch", 0.01);
    near(2 * rise + going, fl.two_r_plus_g_mm); near(fl.risers * rise, fl.total_rise_mm); near(fl.goings * going, fl.total_going_mm);
    assert.equal(ts.length, fl.goings + Number(fl.top_tread.startsWith("level")));
    const rs = b.parts.filter(p => p.id.startsWith(fl.id + "-R"));
    assert.equal(rs.length, m.payload.made_by!.params.open_risers ? 0 : fl.risers);
    for (const [i, tp] of ts.entries()) {
      if (rs[i]) near(front(rs[i]) - front(tp), fl.nosing_mm, "actual nosing beyond riser front");
      // built riser, tread, riser: the riser above stands on the back of this tread, flush with its back edge
      if (rs[i + 1]) { near(rear(tp), rear(rs[i + 1]), "the tread runs back under the riser above"); near(rs[i + 1].bbox.min[2], tp.bbox.max[2], "the riser above stands on the tread"); }
    }
    if (fl.id === "F1" && f.landing) {
      const deck = b.parts.find(p => p.id === "L-deck")!;
      near(front(deck) - front(ts.at(-1)!), fl.going_mm, "actual final going to landing");
      near(deck.bbox.max[2] - ts.at(-1)!.bbox.max[2], rise, "actual final rise to landing");
    }
    const receiving = fl.id === "F1" && f.landing ? w.landing!.deck_mm! : w.top_tread === "level" ? w.tread!.thickness_mm! : w.upper_floor_receiving_mm!;
    if (rs.length) {
      near(rs.at(-1)!.size[2], rise - receiving, "terminal receiving height");
      near(rs.at(-1)!.bbox.max[2], fl.origin_mm[2] + fl.total_rise_mm - receiving, "terminal receiving elevation");
    } else assert.ok(rise - receiving >= 0 && rise - receiving < 125, "terminal open gap too");
    assert.ok(fl.checks.every(c => c.ok));
    if (fl.headroom) {
      const soffit = w.ceiling_mm ?? w.total_rise_mm! - w.upper_floor_depth_mm!;
      assert.ok(fl.headroom.opening_from_top_riser_mm >= 0);
      const edge = startX + fl.headroom.opening_start_x_mm;
      const clearance = soffit - tops[0] - (edge - front(ts[0])) * rise / going;
      assert.ok(clearance >= 2000, "opening clears measured nose line");
      if (fl.headroom.opening_from_top_riser_mm) assert.ok(clearance < 2000 + rise / going, "smallest whole mm opening");
    }
    riseTotal += fl.risers * rise; runTotal += fl.goings * going;
  }
  near(riseTotal, f.total_rise_mm); near(runTotal, f.total_going_mm);
  for (const string of f.stringers) {
    const p = b.parts.find(p => p.id === string.id)!, fl = f.flights.find(v => v.id === string.flight)!;
    near(p.size[0], string.overall_mm, "string length");
    const dir: Vec3 = fl.turn_deg === 0 ? [1, 0, 0] : fl.turn_deg === 90 ? [0, 1, 0] : [-1, 0, 0];
    const local = (v: Vec3) => { const d = v.map((x, i) => x - fl.origin_mm[i]); return [d[0] * dir[0] + d[1] * dir[1], -d[0] * dir[1] + d[1] * dir[0], d[2]] as Vec3; };
    const verts = p.polys.flatMap(q => q.v).map(local);
    const source = m.payload.parts.find(v => v.id === string.id)!;
    const blank = buildModel({ parts: [{ ...source, cuts: undefined }] }).parts[0];
    const blankVerts = blank.polys.flatMap(q => q.v);
    const grain = [p.frame.r[0], p.frame.r[3], p.frame.r[6]];
    const project = (v: Vec3) => grain.reduce((n, x, i) => n + x * v[i], 0);
    const blankMin = Math.min(...blankVerts.map(project));
    near(Math.max(...blankVerts.map(project)) - blankMin, string.blank_length_mm, "measured blank length");
    near(project(string.top_long_point_mm) - project(string.bottom_long_point_mm), string.overall_mm, "reported long points");
    for (const at of [string.bottom_long_point_mm, string.top_long_point_mm]) assert.ok(p.polys.flatMap(q => q.v).some(v => Math.hypot(...v.map((x, i) => x - at[i])) < 0.1), "long point on finished solid");
    const slopeFace = p.polys.find(q => Math.abs(q.p.n[2]) > 0.05 && Math.abs(q.p.n[2]) < 0.99 && Math.hypot(q.p.n[0], q.p.n[1]) > 0.1)!;
    const pitch = Math.acos(Math.abs(slopeFace.p.n[2])) * 180 / Math.PI;
    near(pitch, string.level_cut_deg, "slope face level angle", 0.01); near(90 - pitch, string.plumb_cut_deg, "plumb angle", 0.01);
    const plumb = p.polys.find(poly => Math.abs(poly.p.n[0] * dir[0] + poly.p.n[1] * dir[1] - 1) < 1e-6)!;
    const floor = p.polys.find(poly => poly.p.n[2] < -0.999999)!;
    assert.ok(plumb && floor, "actual top plumb and bottom level faces");
    const planeAngle = (n: Vec3) => Math.asin(Math.min(1, Math.abs(n.reduce((a, x, i) => a + x * grain[i], 0)))) * 180 / Math.PI;
    near(planeAngle(plumb.p.n), string.plumb_cut_deg, "top face cut angle", 0.01);
    near(planeAngle(floor.p.n), string.level_cut_deg, "bottom face cut angle", 0.01);
    if (string.kind === "cut") {
      const seats = p.polys.filter(poly => Math.abs(poly.p.n[2] - 1) < 1e-6).map(poly => poly.v.map(local));
      assert.equal(seats.length, string.marks.length);
      for (const mark of string.marks) {
        const seat = seats.find(vs => Math.abs(vs[0][2] - mark.seat_start_mm[1]) < 0.1)!;
        assert.ok(seat); near(Math.min(...seat.map(v => v[0])), mark.seat_start_mm[0]); near(Math.max(...seat.map(v => v[0])), mark.seat_end_mm[0]);
        const baseFace = slopeFace.v.map(local), normal = slopeFace.p.n;
        const distance = Math.abs(normal[0] * dir[0] * (seat[0][0] - baseFace[0][0]) + normal[1] * dir[1] * (seat[0][0] - baseFace[0][0]) + normal[2] * (seat[0][2] - baseFace[0][2]));
        const tailSeat = seat.reduce((a, v) => a[0] > v[0] ? a : v);
        const dd = Math.abs((normal[0] * dir[0] + normal[1] * dir[1]) * (tailSeat[0] - baseFace[0][0]) + normal[2] * (tailSeat[2] - baseFace[0][2]));
        assert.ok(distance >= 0); near(dd, string.throat_mm!, "throat from underside plane");
        const topFace = blank.polys.find(poly => poly.p.n[2] > 0.05 && poly.p.n[2] < 0.99)!;
        const tn = topFace.p.n, anchor = topFace.v[0], lv = local(anchor), nx = tn[0] * dir[0] + tn[1] * dir[1];
        // Intersect a measured vertical seat edge and a measured horizontal seat with the blank's top plane.
        const riseX = Math.min(...seat.map(v => v[0])), seatZ = seat[0][2];
        const atZ = lv[2] - nx * (riseX - lv[0]) / tn[2];
        const atX = lv[0] - tn[2] * (seatZ - lv[2]) / nx;
        const toWorld = (x: number, z: number): Vec3 => [fl.origin_mm[0] + dir[0] * x - dir[1] * lv[1], fl.origin_mm[1] + dir[1] * x + dir[0] * lv[1], fl.origin_mm[2] + z];
        near(project(toWorld(riseX, atZ)) - blankMin, mark.rise_line_mm, "rise line from measured top plane");
        near(project(toWorld(atX, seatZ)) - blankMin, mark.going_line_mm, "going line from measured top plane");
      }
    } else {
      const top = blank.polys.find(poly => poly.p.n[2] > .1 && poly.p.n[2] < .99)!.p;
      const first = b.parts.find(p => p.id === fl.id + "-T1")!;
      const nose = first.polys.flatMap(p => p.v).map(local).sort((a, b) => a[0] - b[0])[0];
      const noseWorld: Vec3 = [fl.origin_mm[0] + dir[0] * nose[0], fl.origin_mm[1] + dir[1] * nose[0], first.bbox.max[2]];
      // Plane height above an actual nose: margin is plumb, including open risers and varying projections.
      near((top.w - top.n[0] * noseWorld[0] - top.n[1] * noseWorld[1]) / top.n[2] - first.bbox.max[2], w.strings!.top_margin_mm!, "requested housed top margin");
      for (const h of string.housings) {
        // Each stated pocket corner exists on the recess's depth plane; mouths may share an L seam.
        const [x, y, z] = h.position_mm, [dx, dy, dz] = h.size_mm;
        const ys = [y, y + dy];
        for (const xx of [x, x + dx]) for (const zz of [z, z + dz]) assert.ok(verts.some(v => Math.abs(v[0] - xx) < 0.1 && Math.abs(v[2] - zz) < 0.1 && ys.some(yy => Math.abs(v[1] - yy) < 0.1)), `${string.id} pocket corner ${h.step} ${h.kind}`);
        near(dy, h.depth_mm);
        // A riser stands on the tread below, so its housing opens into that tread's: no skin of timber between them.
        if (h.kind === "riser") assert.ok(!p.polys.some(poly => Math.abs(Math.abs(poly.p.n[2]) - 1) < 1e-6 && poly.v.map(local).every(v => Math.abs(v[2] - z) < 0.01 && v[0] > x - 0.01 && v[0] < x + dx + 0.01)), `${string.id} riser ${h.step} housing opens into the tread housing below`);
      }
      // The housings take out exactly their own rectangles: none cut twice, none missed.
      near(blank.volume - p.volume, string.housings.reduce((sum, h) => sum + h.size_mm[0] * h.size_mm[1] * h.size_mm[2], 0), `${string.id} timber taken out by its housings`, 1);
    }
  }
  if (f.landing) {
    const deck = b.parts.find(p => p.id === "L-deck")!; near(deck.bbox.max[2], f.landing.height_mm);
    assert.deepEqual(f.landing.members, b.parts.filter(p => p.id.startsWith("L-")).map(p => p.id));
    for (const k of [0, 1, 2]) near(deck.size[k], f.landing.size_mm[k], "landing deck size");
  }
  for (const g of f.guards) {
    const fl = f.flights[g.flight - 1], dir = fl.turn_deg === 0 ? [1, 0] : fl.turn_deg === 90 ? [0, 1] : [-1, 0];
    const xOf = (v: Vec3) => (v[0] - fl.origin_mm[0]) * dir[0] + (v[1] - fl.origin_mm[1]) * dir[1];
    const members = b.parts.filter(p => g.members.includes(p.id));
    members.filter(p => p.name === "Newel").forEach(p => near(p.size[2], g.newel_height_mm!, "newel stated height"));
    const rail = members.find(p => p.name === "Handrail");
    if (rail) {
      const top = rail.polys.find(p => p.p.n[2] > 0.1 && p.p.n[2] < 0.99)!;
      const first = b.parts.find(p => p.id === fl.id + "-T1")!, noseX = Math.min(...first.polys.flatMap(p => p.v).map(xOf)), noseZ = first.bbox.max[2];
      for (const v of top.v) near(v[2] - noseZ - (xOf(v) - noseX) * fl.rise_mm / fl.going_mm, g.height_mm!, "rail height from actual nosing line");
    }
    const balusters = members.filter(p => p.name === "Baluster").map(p => Math.min(...p.polys.flatMap(poly => poly.v).map(xOf))).sort((a, b) => a - b);
    balusters.slice(1).forEach((x, i) => near(x - balusters[i], g.spacing_mm!, "baluster stated centres"));
    if (g.clear_gaps_mm) {
      const posts = members.filter(p => p.name === "Newel"), pd = posts.length ? Math.max(...posts[0].polys.flatMap(p => p.v).map(xOf)) : 0;
      const bs = members.filter(p => p.name === "Baluster").sort((a, b) => Math.min(...a.polys.flatMap(p => p.v).map(xOf)) - Math.min(...b.polys.flatMap(p => p.v).map(xOf)));
      let end = pd;
      const gaps = bs.map(p => { const xs = p.polys.flatMap(p => p.v).map(xOf), gap = Math.min(...xs) - end; end = Math.max(...xs); return gap; });
      gaps.push(fl.total_going_mm - pd - end);
      assert.equal(gaps.length, g.clear_gaps_mm.length);
      gaps.forEach((gap, i) => { near(gap, g.clear_gaps_mm![i], "measured guard opening including ends"); assert.ok(gap < 125); });
    }
    assert.ok(g.checks.every(c => c.ok));
  }
  if (clashes) for (let i = 0; i < b.parts.length; i++) for (let j = i + 1; j < b.parts.length; j++) {
    const a = b.parts[i], q = b.parts[j];
    if (!boxesOverlap(a.bbox, q.bbox, 0.1)) continue;
    const both = intersect(a.polys, q.polys), vol = volumeOf(both);
    assert.ok(vol < 1, `${a.id} overlaps ${q.id} by ${vol}`);
  }
}
for (const m of [straight, housed, quarter, half]) audit(m);
console.log("hand cases and independent geometry passed");

// Shared sums are also used with no count, constrained room and headroom, without local limit copies.
const automatic = made({ ...baseStair, risers: undefined, going_mm: undefined, run_available_mm: 4000 });
assert.equal(automatic.facts.risers, stairCalc({ total_rise_mm: 2700, run_available_mm: 4000 }).answer.risers);
const head = made({ ...baseStair, upper_floor_depth_mm: 300 });
assert.equal(head.facts.flights[0].headroom!.opening_from_top_riser_mm, stairCalc({ total_rise_mm: 2700, risers: 15, going_mm: 260, ceiling_mm: 2400 - 25 * 180 / 260 }).answer.opening_from_top_riser_mm);
const headBuilt = buildModel(head.payload), firstNose = headBuilt.parts.find(p => p.id === "F1-T1")!, secondNose = headBuilt.parts.find(p => p.id === "F1-T2")!, topRiser = headBuilt.parts.find(p => p.id === "F1-R15")!;
const measuredSlope = (secondNose.bbox.max[2] - firstNose.bbox.max[2]) / (secondNose.bbox.min[0] - firstNose.bbox.min[0]);
const openingEdge = topRiser.bbox.min[0] - head.facts.flights[0].headroom!.opening_from_top_riser_mm;
const clearance = 2400 - firstNose.bbox.max[2] - (openingEdge - firstNose.bbox.min[0]) * measuredSlope;
assert.ok(clearance >= NCC_HEADROOM.mm && clearance < NCC_HEADROOM.mm + measuredSlope, "headroom proven against actual built noses, including integer rounding");
assert.equal(straight.facts.flights[0].headroom, undefined);
refuse({ ...baseStair, going_mm: 100 }, /Going|2R/);
refuse({ ...baseStair, open_risers: true }, /Open riser gap/);
refuse({ ...baseStair, layout: "spiral" }, /not built yet/);
refuse({ ...baseStair, winders: 3 }, /not built yet/);
refuse({ ...baseStair, strings: { kind: "cut", size: [100, 45], count: 2 } }, /pass through/);
const missing = refuse({ tag: "S2" }, /Give/); assert.ok(missing.missing!.length >= 10);

// Boundaries: exact joist endpoint; exactly abutting strings; minimum and maximum declared member sizes.
audit(made({ ...landingStair, landing: { ...landingStair.landing, spacing_mm: 285 } }));
audit(made({ ...baseStair, width_mm: 600, strings: { kind: "cut", size: [600, 300], count: 2 }, tread: { thickness_mm: 150, nosing_mm: 100 }, riser_mm: 100 }));
audit(made({ ...baseStair, total_rise_mm: 360, risers: 2, strings: { kind: "cut", size: [170, 10], count: 2 }, tread: { thickness_mm: 10, nosing_mm: 5 }, riser_mm: 5 }));
const level = made({ ...baseStair, top_tread: "level" }); audit(level); assert.equal(level.facts.members.Tread, 15);
const carriage = made({ ...baseStair, carriage: [300, 45] }); audit(carriage);
const open = made({ ...baseStair, open_risers: true, tread: { thickness_mm: 60, nosing_mm: 0 }, riser_mm: undefined, upper_floor_receiving_mm: 60 }); audit(open); assert.equal(open.facts.members.Riser, undefined);
const fourStrings = made({ ...baseStair, strings: { kind: "cut", size: [300, 45], count: 4 } }); audit(fourStrings);
refuse({ ...baseStair, strings: { kind: "cut", size: [300, 45], count: 3 }, carriage: [300, 45] }, /overlaps/);
const edited = made({ ...baseStair, strings: { kind: "cut", size: [300, 45], count: 3 }, overrides: [{ do: "move", member: "F1-S2", by: 50 }, { do: "double", member: "F1-S2", side: "right" }, { do: "remove", member: "F1-S1" }, { do: "add", at: 100 }] });
assert.ok(edited.facts.overrides.every(o => o.result === "done")); audit(edited);
assert.deepEqual(made(edited.payload.made_by!.params).payload, edited.payload);
const inverse = made({ ...baseStair, strings: { kind: "cut", size: [300, 45], count: 3 }, overrides: [{ do: "move", member: "F1-S2", by: 50 }, { do: "move", member: "F1-S2", by: -50 }] });
assert.deepEqual(inverse.payload.parts, made({ ...baseStair, strings: { kind: "cut", size: [300, 45], count: 3 } }).payload.parts);
const guard = { flight: 1, side: "left", newel: [90, 90], newel_height_mm: 1200, rail: [65, 45], height_mm: 900, baluster: [25, 25], spacing_mm: 130, first_gap_mm: 100 };
const guarded = made({ ...baseStair, guards: [guard] }); audit(guarded);
const railOnly = made({ ...baseStair, guards: [{ flight: 1, side: "right", rail: [65, 45], height_mm: 900 }] }); audit(railOnly);
// Going up the flight (along x) the left-hand side is the high-y side, the hand the quarter turn takes: a left guard
// stands beyond the treads' far edge and a right one before their near edge.
for (const [m, left] of [[guarded, true], [railOnly, false]] as const) {
  const built = buildModel(m.payload).parts, treads = built.filter(p => /^F1-T\d+$/.test(p.id)), guards = built.filter(p => /^F1-G[LR]-/.test(p.id));
  assert.ok(guards.length > 0 && treads.length > 0, "the guard and treads are built");
  if (left) assert.ok(guards.every(g => g.bbox.min[1] >= Math.max(...treads.map(q => q.bbox.max[1])) - 0.01), "a left guard is on the left going up");
  else assert.ok(guards.every(g => g.bbox.max[1] <= Math.min(...treads.map(q => q.bbox.min[1])) + 0.01), "a right guard is on the right going up");
}
assert.equal(railOnly.facts.members.Newel, undefined); assert.equal(railOnly.facts.members.Baluster, undefined);
const postsOnly = made({ ...baseStair, guards: [{ flight: 1, side: "right", newel: [90, 90], newel_height_mm: 1200 }] }); audit(postsOnly);
assert.equal(postsOnly.facts.members.Handrail, undefined); assert.equal(postsOnly.facts.members.Baluster, undefined);
const full = made({ ...baseStair, guards: [{ ...guard, baluster: [10, 10], spacing_mm: 3450 / 166, first_gap_mm: 3450 / 166 }] });
assert.equal(full.facts.parts, 200); audit(full);
refuse({ ...baseStair, guards: [{ ...guard, baluster: [10, 10], spacing_mm: 3450 / 167, first_gap_mm: 3450 / 167 }] }, /exceeds 200/);
refuse({ ...baseStair, top_tread: "level", guards: [guard] }, /not built yet/);
refuse({ ...baseStair, room_mm: [3600, 900] }, /room/);
refuse({ ...baseStair, total_rise_mm: 100, risers: undefined }, /different rise/);

// The short-landing suspicion needs a path, rather than a bounding-box comparison.
// 24*175=4200; quarter arc 500*pi/2=785.398 > 750; half path 500*pi+120=1690.796.
// Each sampled point must lie on the built deck top, clear of its edges; no minimum box is inferred.
for (const layout of ["quarter", "half"]) {
  const turnInput = { ...baseStair, layout, total_rise_mm: 4200, risers: 24, width_mm: 600, going_mm: 265, strings: { kind: "cut", size: [320, 45], count: 2 }, tread: { thickness_mm: 42, nosing_mm: 22 }, riser_mm: 19, upper_floor_receiving_mm: 32,
    landing: { lower_risers: 12, length_mm: 600, deck_mm: 34, trimmer: [170, 65], joist: [140, 40], spacing_mm: layout === "quarter" ? 140 : 160, gap_mm: 120, support: "walls" } };
  const m = made(turnInput), deck = buildModel(m.payload).parts.find(p => p.id === "L-deck")!;
  const top = deck.polys.filter(p => p.v.every(v => Math.abs(v[2] - 2100) < 1e-7));
  const contains = (x: number, y: number) => top.some(poly => {
    const signs = poly.v.map((a, i) => { const b = poly.v[(i + 1) % poly.v.length]; return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]); });
    return signs.every(v => v >= -1e-7) || signs.every(v => v <= 1e-7);
  });
  const r = NCC_STAIRS.landing.turnMeasuredFromInside, startX = 11 * 265 + m.facts.shift_mm[0];
  for (let k = 0; k <= 90; k++) {
    const a = k * Math.PI / 180;
    assert.ok(contains(startX + r * Math.sin(a), 600 - r * Math.cos(a)), `${layout} first path quarter on actual deck`);
    if (layout === "half") assert.ok(contains(startX + r * Math.cos(a), 720 + r * Math.sin(a)), "second path quarter on actual deck");
  }
  if (layout === "half") for (let y = 600; y <= 720; y++) assert.ok(contains(startX + r, y), "path beside the supplied 120 gap");
  const pathLength = layout === "quarter" ? r * Math.PI / 2 : r * Math.PI + 120;
  assert.ok(pathLength > NCC_STAIRS.landing.length);
  audit(m);
}

// Seed 0x53a71: retain all 420 earlier cases, then add 120 with free/railed prisms and exact end bays.
let seed = 0x53a71;
const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
let accepted = 0, rejected = 0, guardChanges = 0;
for (let i = 0; i < 540; i++) {
  const n = 12 + Math.floor(random() * 6), rise = 165 + random() * 20, G = 250 + Math.floor(random() * 25), width = 800 + Math.floor(random() * 500), housedKind = i % 2 === 0, turning = i % 3 !== 0;
  const input: Record<string, unknown> = { ...baseStair, total_rise_mm: n * rise, width_mm: width, going_mm: G, risers: n, top_tread: i % 4 === 0 ? "level" : "below", strings: { kind: housedKind ? "housed" : "cut", size: [280 + random() * 80, 40 + random() * 20], count: 2, ...(housedKind ? { housing_depth_mm: 10, top_margin_mm: 35 } : {}) }, ...(turning ? { layout: i % 3 === 1 ? "quarter" : "half", landing: { ...landingStair.landing, lower_risers: Math.floor(n / 2), length_mm: 1500, gap_mm: 100, support: "walls", spacing_mm: width - 45 } } : {}) };
  // Use an exact two-end-joist set-out for arbitrary landing widths.
  if (turning) {
    const thick = ((input.strings as { size: number[] }).size)[1], outside = width + (housedKind ? 2 * thick : 0), breadth = i % 3 === 1 ? outside : 2 * outside + 100;
    (input.landing as Record<string, unknown>).spacing_mm = (breadth - 45) / Math.ceil(breadth / 450);
  }
  if (i >= 210) {
    const openRisers = i % 5 === 0, treadThickness = openRisers ? 65 + random() * 15 : 20 + random() * 40;
    input.open_risers = openRisers;
    input.tread = { thickness_mm: treadThickness, nosing_mm: [0, 25, 100][i % 3] };
    input.riser_mm = openRisers ? undefined : [5, 18, 40][i % 3];
    input.upper_floor_receiving_mm = openRisers ? treadThickness : [10, 20, 60, 100][i % 4];
    input.strings = { ...(input.strings as object), size: [400 + random() * 50, ((input.strings as { size: number[] }).size)[1]], ...(housedKind ? { top_margin_mm: i % 4 === 0 ? 0 : 80 } : {}) };
    if (turning) {
      (input.landing as Record<string, unknown>).deck_mm = openRisers ? treadThickness : [10, 20, 40, 80, 150][i % 5];
      (input.landing as Record<string, unknown>).length_mm = 1700; // Includes the later 100 width-change case.
    }
    if (i % 3 === 0) input.ceiling_mm = 2100;
    else if (i % 3 === 1) input.ceiling_mm = 8000;
    else input.upper_floor_depth_mm = 300;
    if (input.top_tread === "below" && i % 7 === 0) input.guards = [{ flight: 1, side: i % 2 ? "right" : "left", newel: [90, 90], newel_height_mm: 1500, rail: [65, 45], height_mm: 900, baluster: [25, 25], spacing_mm: 100, first_gap_mm: [0, 40, 100][i % 3] }];
    if (!turning) input.overrides = [{ do: "add", flight: 2, at: width / 2 }];
  }
  if (i >= 420) {
    input.top_tread = "below";
    const flight = turning && i % 2 ? 2 : 1, lower = Math.floor(n / 2), count = turning ? (flight === 1 ? lower : n - lower) : n;
    const bd = 20 + Math.floor(random() * 20), bw = 20 + Math.floor(random() * 15), first = [0, 40, 100][i % 3], run = (count - 1) * G;
    const bays = Math.ceil((run - first - bd) / 110);
    // first + bays*centres + bd = run exactly; widening by 10 removes just that final member.
    input.guards = [{ flight, side: i % 2 ? "left" : "right", baluster: [bd, bw], height_mm: 880 + random() * 150, spacing_mm: (run - first - bd) / bays, first_gap_mm: first, ...(i % 4 < 2 ? { rail: [60 + random() * 15, 45] } : {}) }];
  }
  const r = makeStair(input);
  if ("error" in r) { rejected++; assert.match(r.error, /last landing joist overlaps/); continue; }
  audit(r); accepted++;
  assert.equal(r.facts.overrides.length, (input.overrides as unknown[] | undefined)?.length ?? 0, "every retained override has an outcome");
  assert.deepEqual(made(input).payload, r.payload, "stable ids and solids");
  if (i >= 420) {
    const guards = structuredClone(input.guards) as { baluster: number[] }[];
    guards[0].baluster[0] += 10;
    const changedGuard = made({ ...input, guards }); audit(changedGuard);
    const oldMembers = buildModel(r.payload).parts.filter(p => p.name === "Baluster"), newMembers = buildModel(changedGuard.payload).parts.filter(p => p.name === "Baluster");
    assert.equal(oldMembers.length - newMembers.length, 1, "the exact endpoint member no longer fits after widening");
    for (const b of newMembers) {
      const a = oldMembers.find(p => p.id === b.id)!;
      near(b.size[0] - a.size[0], 10, "baluster width change", 1e-7);
      near(b.size[2] - a.size[2], 10 * (input.total_rise_mm as number) / n / G, "long edge grows by width change times rise/going", 1e-7);
    }
    assert.deepEqual(made({ ...changedGuard.payload.made_by!.params, guards: input.guards }).payload, r.payload, "guard resizing reverses exactly");
    guardChanges++;
  }
  const wider = made({ ...input, width_mm: width + 100 });
  assert.deepEqual(made({ ...wider.payload.made_by!.params, width_mm: width }).payload, r.payload, "change and reverse");
  if (!housedKind) {
    const withOverride = made({ ...input, overrides: [{ do: "add", at: width / 2, flight: 1 }] });
    assert.equal(withOverride.facts.overrides[0].result, "done");
    assert.ok(made(withOverride.payload.made_by!.params).payload.parts.some(p => p.id === "F1-A1"));
  }
  refuse({ ...input, going_mm: 50 }, /Going|2R/);
}
assert.ok(accepted >= 530, `${accepted} accepted, ${rejected} refused`);
assert.equal(guardChanges, 120);

// The existing downstream tools consume the model unchanged, including the housed cuts.
for (const m of [straight, housed, quarter, half]) {
  const list = makeCutList(m.payload, "Sample stair"); assert.equal(list.pieces, m.facts.parts);
  assert.equal(labelPages(list, "large", "2026-12-04").flatMap(p => p.labels).length, list.pieces);
  const pieces = list.rows.flatMap(row => Array.from({ length: row.quantity }, (_, k) => ({ id: `${row.mark}:${k}`, mark: row.mark, length: row.length, width: row.width, thickness: row.thickness, material: row.material, grain: "length" as const })));
  const buy = list.rows.map(row => ({ id: `stock-${row.mark}`, length: Math.ceil(row.length + 100), width: row.width, thickness: row.thickness, material: row.material, count: 500, offcut: false, grain: "length" as const }));
  const input: CuttingInput = { mode: "lengths", pieces, buy, onHand: [], blade: 3, trim: 10, allowTurning: false };
  const layouts = provedLayouts(input); assert.ok(layouts.every(l => checkLayout(input, l).ok));
  for (const l of layouts) assert.equal(l.boards.reduce((n, b) => n + b.pieces.length, 0), list.pieces);
}
assert.equal(MAKERS[STAIR_RECIPE].most, 200);
console.log(`stair maker: straight ${straight.facts.parts}, housed ${housed.facts.parts}, quarter ${quarter.facts.parts}, half ${half.facts.parts}; seeded accepted ${accepted}, refused ${rejected}; guard resize/reverse ${guardChanges}; downstream checks passed`);
