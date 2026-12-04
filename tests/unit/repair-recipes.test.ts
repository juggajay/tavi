import "../isolate.js";
import assert from "node:assert/strict";
import { runRecipe, REPAIR_NAMES, REPAIR_DETAILS } from "../../src/shared/model3d/recipes/index.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel, contains } from "../../src/shared/model3d/check.js";
import { solidPolys } from "../../src/shared/model3d/solids.js";
import { apply, invert } from "../../src/shared/model3d/math.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { intersect, volumeOf } from "../../src/shared/model3d/csg.js";
import { modelProblem } from "../../src/store/model.js";
import { rulesFor } from "../../src/shared/model3d/designRules.js";
import { endJob, patchJob, repairCases, slipJob } from "../fixtures/repair-joints.js";
import type { ModelPayload } from "../../src/shared/protocol.js";

export function made(name: string, params: Record<string, unknown>) {
  const r = runRecipe(name, { members: [[120, 80]], params });
  assert.ok(!("error" in r), `${name}: ${"error" in r ? r.error : ""}`);
  return r;
}
const near = (a: number, b: number, why = "hand sum") => assert.ok(Math.abs(a - b) < 0.02, `${why}: ${a} versus ${b}`);
function fit(m: ModelPayload) {
  assert.equal(modelProblem(m), null);
  const c = checkModel(m);
  assert.deepEqual(c.clashes, []); assert.deepEqual(c.floating, []); assert.deepEqual(c.cuts, []); assert.deepEqual(c.errors, []);
  const built = buildModel(m);
  for (let i = 0; i < built.parts.length; i++) for (let j = i + 1; j < built.parts.length; j++) near(volumeOf(intersect(built.parts[i].polys, built.parts[j].polys)), 0, "exact solid intersection");
  const apart = { ...m, parts: m.parts.map((p) => ({ ...p, at: [0, 1, 2].map((k) => (p.at?.[k] ?? 0) + (p.apart?.[k] ?? 0)) as [number, number, number] })) };
  assert.deepEqual(checkModel(apart).clashes, []);
  return built.parts.reduce((s, p) => s + p.volume, 0);
}
assert.equal(REPAIR_NAMES.length, 8);
assert.match(rulesFor("repair_tabled")[0].checked, /supplied repair research; original source not opened/);
assert.deepEqual(REPAIR_DETAILS.map((r) => r.name), REPAIR_NAMES);
for (const d of REPAIR_DETAILS) assert.ok(d.what && d.source && d.needs.length);

for (const c of repairCases) {
  const params = { ...endJob, ...c.params };
  const r = made(c.name, params), f = r.facts!;
  near(fit(r.payload), c.volume, `${c.name} total finished timber`);
  near(f.joint_length_mm, c.L); near(f.new_timber_length_mm, c.N);
  const corners = f.cuts.filter((v) => v.part === "existing" && v.what.startsWith("joint profile")).map((v) => [v.from_datum_mm, v.depth_mm]);
  corners.forEach((p, i) => p.forEach((v, j) => near(v, c.corners[i][j])));
  assert.equal(corners.length, c.corners.length);
  assert.match(f.datum, /original start end/); assert.ok(f.cuts.every((v) => v.measured_to));
  assert.ok(f.angles.every((v) => Number.isFinite(v.degrees) && /in/.test(v.ratio) && v.measured_from));
  assert.deepEqual(r.payload, made(c.name, params).payload, "ids and all geometry stable on repeat");
  assert.equal(r.assumed.existing_show, 120); assert.equal(r.assumed.fit_gap, 0);
  if (!c.params.joint_length) assert.ok(r.basis.length > 0 && r.rules.length > 0, "source and assumed proportion carried");
  if (c.name !== "repair_post_foot") {
    const reversed = made(c.name, { ...params, end: "end" });
    near(fit(reversed.payload), c.volume, "opposite datum end");
  }
}
// Ramp: 360 run / 80 rise = 1 in 4.5, angle atan(80/360) = 12.5288077 degrees.
const ramp = made("repair_stop_splayed", { ...endJob, nib: 20 });
near(ramp.facts!.angles[1].degrees, 12.528807709);
assert.equal(ramp.facts!.angles[1].ratio, "1 in 4.5");
// Positive point membership either side of the scarf face at x=380, z=60.
const pair = buildModel(ramp.payload).parts;
assert.equal(contains(pair[0].polys, [380, 40, 61]), false);
assert.equal(contains(pair[1].polys, [380, 40, 61]), true);
assert.equal(contains(pair[0].polys, [380, 40, 59]), true);

for (const face of ["face", "edge"]) for (const ends of ["square", "dovetailed"]) {
  const p = { ...patchJob, face, ends, ...(ends === "dovetailed" ? { end_ratio: 4 } : {}) };
  const r = made("repair_piecing_in", p);
  // Display stock: 120 sound at either end plus 160 patch = 400; union is uncut original volume.
  near(fit(r.payload), 3840000);
  // A tapered plan has long edge 160, short edge 140: mean 150 * width 40 * depth 20 = 120,000.
  near(buildModel(r.payload).parts[1].volume, ends === "square" ? 128000 : 120000);
  assert.equal(r.facts!.new_timber_length_mm, 160);
  assert.deepEqual(r.facts!.cuts.filter((v) => v.part === "existing").map((v) => [v.from_datum_mm, v.depth_mm, v.across_mm]), ends === "square" ? [[200, 20, 10], [360, 20, 10], [360, 20, 50], [200, 20, 50]] : [[200, 20, 10], [360, 20, 10], [350, 20, 50], [210, 20, 50]]);
  assert.deepEqual(r.payload, made("repair_piecing_in", p).payload);
}
// A patch blank is measured between its own ends, on either face and from either datum end.
for (const face of ["face", "edge"]) for (const end of ["start", "end"]) for (const ends of ["square", "dovetailed"]) {
  const r = made("repair_piecing_in", { ...patchJob, face, end, ends, ...(ends === "dovetailed" ? { end_ratio: 4 } : {}) });
  const part = buildModel(r.payload).parts[1], inverse = invert(part.frame);
  const dims = r.payload.dims!.filter((d) => d.part === "new_piece").map((d) => ({ a: apply(inverse, d.a), b: apply(inverse, d.b) }));
  // Hand sum: x=200..360 gives 360-200=160; y=10..50 gives 40;
  // z=H-20..H gives 20. Dovetailed far edge is 160-2*(40/4)=140.
  const H = face === "face" ? 120 : 80;
  const lengths = dims.map((d) => Math.hypot(...d.b.map((v, i) => v - d.a[i]))).sort((a, b) => a - b);
  const expected = ends === "square" ? [20, 40, 160] : [20, 40, 140, 160];
  assert.equal(lengths.length, expected.length);
  lengths.forEach((length, i) => near(length, expected[i], "patch blank dimension"));
  for (const d of dims) for (const point of [d.a, d.b]) {
    assert.ok(point[0] >= 200 - 1e-8 && point[0] <= 360 + 1e-8);
    assert.ok(point[1] >= 10 - 1e-8 && point[1] <= 50 + 1e-8);
    assert.ok(point[2] >= H - 20 - 1e-8 && point[2] <= H + 1e-8);
  }
}
// A short wide blank keeps its grain length even when the cut-list drawing uses another axis as length.
for (const end of ["start", "end"]) for (const edge of [false, true]) {
  for (const [name, members, params, size, grainLength] of [
    ["repair_piecing_in", edge ? [[400, 80]] : [[80, 400]],
      { member: "sill", end, offset: 200, sound_length: 400, patch_length: 120, patch_width: 350, patch_depth: 20, across: 10, face: edge ? "edge" : "face" }, [350, 120, 20], 120],
    ["repair_slip_tenon", [[200, 80]],
      { member: "rail", end, cut_out: 40, sound_length: 400, embed: 30, projection: 20, tenon_width: 150, tenon_thickness: 24 }, [150, 50, 24], 50],
  ] as const) {
    const r = runRecipe(name, { members, params }); assert.ok(!("error" in r), JSON.stringify(r));
    const row = makeCutList(r.payload, "Sample wide blanks").rows.find((v) => v.parts.includes(1))!;
    // Hand sums: patch=120*350*20=840,000; tongue=(30+20)*150*24=180,000.
    [row.length, row.width, row.thickness].forEach((v, i) => near(v, size[i]));
    assert.equal(row.grain, "grain across the width");
    near(row.width, grainLength); near(r.facts!.new_timber_length_mm, grainLength);
    near(row.volume, name === "repair_piecing_in" ? 840000 : 180000);
  }
}
{
  const r = made("repair_slip_tenon", slipJob);
  // Retained display stock: (80+120)*120*80 = 1,920,000; external tongue adds 40*40*24 = 38,400.
  near(fit(r.payload), 1958400);
  near(buildModel(r.payload).parts[1].volume, 115200);
  assert.equal(r.facts!.new_timber_length_mm, 120);
  assert.deepEqual(r.facts!.cuts.filter((v) => v.part === "existing").map((v) => [v.from_datum_mm, v.depth_mm, v.across_mm]), [[60, 40, 28], [140, 40, 28]]);
  assert.equal(r.facts!.sizes.tip_from_datum_mm, 20);
  assert.equal(r.facts!.sizes.high_cheek_mm, 80);
  assert.deepEqual(r.payload, made("repair_slip_tenon", slipJob).payload);
}
// Only specified fixings appear. Peg volume replaces its exact drilled hole; bought fixings have no cuts.
for (const fixing of ["peg", "bolt", "rod"]) {
  const r = made("repair_halved", { ...endJob, halving: "edge", fixing, fixing_diameter: 12, fixing_at: 300, fixing_across: 40, fixing_length: 120, fixing_count: 2, fixing_spacing: 140 });
  near(fit(r.payload), 6528000);
  assert.equal(r.payload.parts.length, 4);
  assert.ok(r.payload.parts.slice(2).every((p) => p.material === (fixing === "peg" ? "pine" : "steel") && !p.cuts));
}
assert.equal(ramp.payload.parts.length, 2);
{
  const r = made("repair_stop_splayed", { ...endJob, nib: 20, key: "key", key_at: 370, key_length: 20, key_depth: 30, key_level: 45, fixing: "peg", fixing_diameter: 12, fixing_at: 300, fixing_across: 40, fixing_length: 120 });
  near(fit(r.payload), 6528000, "key and peg in separate positions");
}
assert.equal(ramp.assumed.joint_length, 360);
assert.ok(!made("repair_halved", { ...endJob, halving: "edge", squint_ratio: 2 }).rules.includes("repair_squint"), "an unused squint value must not label a square butt as undercut");
assert.equal(ramp.payload.made_by.params.cut_out, 200);
const byLength = made("repair_stop_splayed", { member: "beam", end: "start", new_length: 560, sound_length: 1000, nib: 20 });
assert.equal(byLength.facts!.sound_boundary_mm, 200);

const refusal = (name: string, params: Record<string, unknown>, re: RegExp) => {
  const r = runRecipe(name, { members: [[120, 80]], params });
  assert.ok("error" in r); assert.match(r.error, re); assert.ok(!r.error.includes("\n"));
};
for (const c of repairCases) refusal(c.name, { ...endJob, ...c.params, sound_length: 10 }, /sound timber/);
for (const c of repairCases) {
  const size = c.name === "repair_tabled" ? "table_depth" : c.name === "repair_halved" ? "lap_depth" : c.name === "repair_bladed" ? "blade_length" : c.name === "repair_tenoned_end" ? "tenon_width" : "nib";
  refusal(c.name, { ...endJob, ...c.params, [size]: 0 }, /at least/);
}
for (const weather_face of ["left", "right"]) {
  const r = made("repair_post_foot", { ...endJob, member: "post", joint_length: 360, nib: 20, weather_face, weather_angle: Math.atan(0.25) * 180 / Math.PI });
  near(fit(r.payload), 6528000);
  assert.equal(r.facts!.sizes.section_width_mm, 120);
}
refusal("repair_piecing_in", { ...patchJob, patch_depth: 0 }, /at least/);
refusal("repair_stop_splayed", { ...endJob }, /nib needs/);
refusal("repair_stop_splayed", { ...endJob, nib: 0 }, /nib needs to be at least/);
refusal("repair_stop_splayed", { ...endJob, nib: 60 }, /no splay/);
refusal("repair_stop_splayed", { ...endJob, nib: 20, under_squinted: true }, /squint_ratio needs/);
// The old half-depth ceiling had no source. Refuse actual section breakout: 60 + 61 = 121 > 120.
refusal("repair_tabled", { ...endJob, table_level: 60, table_depth: 61, table_length: 50, table_at: 300 }, /leave timber above/);
refusal("repair_halved", { ...endJob, halving: "face" }, /joint_length needs/);
refusal("repair_halved", { ...endJob, halving: "edge", ends: "bridled" }, /blade_length needs/);
refusal("repair_bladed", { ...endJob, blade_length: 40, blade_thickness: 90 }, /narrower than/);
refusal("repair_post_foot", { ...endJob }, /member post/);
refusal("repair_piecing_in", { ...patchJob, patch_depth: 121 }, /deeper than/);
refusal("repair_piecing_in", { ...patchJob, ends: "dovetailed" }, /end_ratio needs/);
refusal("repair_tenoned_end", { ...endJob, joint_length: 150, lap_depth: 60, tenon_width: 130, tenon_thickness: 20, tenon_length: 40 }, /wider or thicker/);
refusal("repair_slip_tenon", { ...slipJob, embed: 500 }, /sound timber/);
refusal("repair_slip_tenon", { ...slipJob, tenon_width: 0 }, /at least/);
const missingSection = runRecipe("repair_stop_splayed", { params: { ...endJob, nib: 20 } });
assert.ok("error" in missingSection && /surveyed old member section/.test(missingSection.error));

// A drilled disk must fit within a tongue wherever any of it reaches beyond a blade shoulder.
for (const name of ["repair_bladed", "repair_halved"]) {
  const L = name === "repair_bladed" ? 480 : 360;
  const base = { ...endJob, halving: "edge", ends: "bridled", blade_length: 40, blade_thickness: 8 };
  if (name === "repair_bladed") { delete (base as Record<string, unknown>).halving; delete (base as Record<string, unknown>).ends; }
  const peg = { fixing: "peg", fixing_diameter: 12, fixing_across: 40, fixing_length: 120 };
  for (const fixing_at of [220, 200 + L - 20, 240, 200 + L - 40, 244, 200 + L - 44]) {
    // Cheeks (80-8)/2 = 36..44; a centred diameter 12 spans 34..46.
    // At 4 mm inside a shoulder the disk still reaches sqrt(6^2-4^2) = sqrt(20) > 4 across it.
    refusal(name, { ...base, ...peg, fixing_at }, /whole fixing hole.*blade cheeks/);
  }
  for (const fixing_at of [246, 200 + L - 46]) {
    // At 6 mm inside either shoulder a radius 6 disk has no area in the tongue region.
    near(fit(made(name, { ...base, ...peg, fixing_at }).payload), (200 + L + 120) * 120 * 80);
  }
  // A partial disk at dx=4 fits a 10 mm tongue: sqrt(20) < 5, although its full radius is 6.
  near(fit(made(name, { ...base, ...peg, blade_thickness: 10, fixing_at: 244 }).payload), (200 + L + 120) * 120 * 80);
  // Multiple holes: centre 440 is safe; the second at 540 lies in the far tongue of the bridled lap.
  if (name === "repair_halved") refusal(name, { ...base, ...peg, fixing_at: 440, fixing_count: 2, fixing_spacing: 100 }, /blade cheeks/);
  // At the shoulder itself the old strict centre-only comparison skipped the width check entirely.
  refusal(name, { ...base, ...peg, blade_thickness: 24, fixing_at: 240, fixing_across: 20 }, /blade cheeks/);
}

// Verify the whole geometric extraction path, in both datum directions and both split orientations.
for (const name of ["repair_bladed", "repair_halved"]) for (const end of ["start", "end"]) {
  for (const halving of name === "repair_halved" ? ["edge", "face"] : ["edge"]) {
    const H = halving === "face" ? 80 : 120;
    const r = made(name, { ...endJob, end, blade_length: 40, blade_thickness: 24,
      ...(name === "repair_halved" ? { halving, joint_length: 360, ends: "bridled" } : {}) });
    const direction = r.payload.parts[1].apart!;
    const expected = halving === "face" ? [0, end === "end" ? H + 60 : -(H + 60), 0] : [0, 0, H + 60];
    assert.ok(direction.every((v, i) => v === expected[i]), "extraction follows the positive local split axis");
    for (const step of [1, 10, H / 2, H, H + 60]) {
      const moved = buildModel({ ...r.payload, parts: r.payload.parts.map((p) => p.id === "new_piece" ? {
        ...p, at: direction.map((v) => v * step / (H + 60)) as [number, number, number],
      } : p) });
      near(volumeOf(intersect(moved.parts[0].polys, moved.parts[1].polys)), 0, "intermediate extraction has zero interference");
    }
    // The display gap uses the same path; 10 mm along it must also have zero overlap.
    const { existing: _existing, material: _material, ...params } = r.payload.made_by.params;
    const opened = buildModel(made(name, { ...params, fit_gap: 10 }).payload);
    near(volumeOf(intersect(opened.parts[0].polys, opened.parts[1].polys)), 0);
  }
}
{
  const r = made("repair_bladed", { ...endJob, blade_length: 40, blade_thickness: 24 });
  const wrong = buildModel({ ...r.payload, parts: r.payload.parts.map((p) => p.id === "new_piece" ? { ...p, at: [0, 0, -10] } : p) });
  // Wrong-way interference = ((480-2*40)*80 + 2*40*24)*10 = 339,200 mm3.
  near(volumeOf(intersect(wrong.parts[0].polys, wrong.parts[1].polys)), 339200);
}

// Multiple profile branches at one x do not all have to cross a pocket.
for (const key of ["key", "wedges"]) for (const end of ["start", "end"]) for (const far of [false, true]) {
  const base = { ...endJob, end, nib: 40, under_squinted: true, squint_ratio: 1 };
  const x = far ? 530 : 210, z = far ? 55 : 35;
  const plain = buildModel(made("repair_stop_splayed", base).payload);
  const pocket = solidPolys({ type: "box", at: [x, 0, z], size: [20, 80, 30] });
  // Hand sum at the near end: splay=40+(x-200)/9=41.111..43.333;
  // shoulder=240-x=30..10, below 35..65. Integral below the splay is
  // 20*80*((41.111..+43.333..)/2-35)=104000/9; above is 328000/9.
  // The far pocket is the reflection x -> 760-x, z -> 120-z, swapping halves.
  if (end === "start") plain.parts.forEach((p, i) => near(volumeOf(intersect(p.polys, pocket)), (i === (far ? 1 : 0) ? 104000 : 328000) / 9));
  const r = made("repair_stop_splayed", { ...base, key, key_at: x, key_length: 20, key_level: z, key_depth: 30,
    ...(key === "wedges" ? { wedge_ratio: 8 } : {}) });
  // Whole fitted union: (200+360+120)*120*80=6,528,000; accessories replace 20*80*30=48,000.
  near(fit(r.payload), 6528000);
  near(buildModel(r.payload).parts.slice(2).reduce((sum, p) => sum + p.volume, 0), 48000);
}

for (const key of ["key", "wedges"]) {
  const base = { ...endJob, table_depth: 30, table_level: 45, table_at: 310, table_length: 60 };
  const pocket = { key, key_at: 300, key_length: 90, key_depth: 30, key_level: 30, ...(key === "wedges" ? { wedge_ratio: 8 } : {}) };
  // End lands 45 lie in 30..60; the hidden middle is 45+30=75, entirely above that pocket.
  // The middle pocket takes 60*80*30=144,000 mm3 from one half and zero from the other.
  const unkeyed = buildModel(made("repair_tabled", base).payload);
  const middle = solidPolys({ type: "box", at: [310, 0, 30], size: [60, 80, 30] });
  near(volumeOf(intersect(unkeyed.parts[0].polys, middle)), 144000);
  near(volumeOf(intersect(unkeyed.parts[1].polys, middle)), 0);
  refusal("repair_tabled", { ...base, ...pocket }, /both joint halves along its full length/);
  // A vertical step exactly at a pocket edge uses the interior land: top 75 lies strictly inside 60..90.
  near(fit(made("repair_tabled", { ...base, ...pocket, key_at: 310, key_length: 60, key_level: 60 }).payload), 5952000);
  // Pocket 30..90 encloses both 45 and 75 at every internal step, restoring both-half engagement.
  near(fit(made("repair_tabled", { ...base, ...pocket, key_depth: 60 }).payload), 5952000);
  // Exact contact with the internal top is not engagement: 30+45=75.
  refusal("repair_tabled", { ...base, ...pocket, key_depth: 45 }, /both joint halves/);
  // A short pocket must also test its exact slope endpoints, without a 0.001 mm inset.
  // At x=370 the stop splay is 20+(370-200)*80/360; 0.001 mm inward rises above it.
  const level = 20 + 170 * 80 / 360;
  refusal("repair_stop_splayed", { ...endJob, nib: 20, key, key_at: 370, key_length: 20, key_level: level, key_depth: 30,
    ...(key === "wedges" ? { wedge_ratio: 8 } : {}) }, /both joint halves/);
}
{
  const r = made("repair_tabled", { ...endJob, table_depth: 70, table_length: 60, table_at: 310, table_level: 20 });
  // 20+70=90 leaves 30 above; new timber = (200*120+300*100-60*70)*80 = 3,984,000 mm3.
  near(buildModel(r.payload).parts[1].volume, 3984000);
  near(fit(r.payload), 5952000);
}
// Published illustrated minima are not universal limits. A smaller separate detail needs an explicit basis.
for (const [name, L, detail] of [
  ["repair_tabled", 300, { table_depth: 30, table_length: 60, table_at: 310, table_level: 45 }],
  ["repair_halved", 360, { halving: "edge" }],
] as const) {
  // Section 120: 2.5*120=300 table; 3*120=360 edge lap. One mm below must ask, never silently choose policy.
  made(name, { ...endJob, ...detail, joint_length: L });
  refusal(name, { ...endJob, ...detail, joint_length: L - 1 }, /give length_basis independent_detail/);
  const r = made(name, { ...endJob, ...detail, joint_length: L - 1, length_basis: "independent_detail" });
  near(fit(r.payload), (200 + L - 1 + 120) * 120 * 80);
  assert.ok(!r.rules.includes(name === "repair_tabled" ? "repair_tabled_length" : "repair_edge_length"));
}
console.log("repair recipes: hand dimensions, volumes, exact fit, refusals and stable ids passed");

// Persistent independent audit from the review: seeded-solids.
{
let seed = 0x241204;
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const integer = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a-b) < 0.05, `${what}: code=${a}, independent=${b}`);
const names = ['repair_stop_splayed', 'repair_tabled', 'repair_halved', 'repair_bladed', 'repair_post_foot', 'repair_tenoned_end', 'repair_piecing_in', 'repair_slip_tenon'];
let checks = 0, widened = 0;
let pocketSeed = 0x2deca126;
const pocketRandom = () => ((pocketSeed = (Math.imul(pocketSeed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
for (let iteration = 0; iteration < 64; iteration++) for (const name of names) {
  const [D,W] = iteration === 0 ? [30,400] : iteration === 1 ? [400,30] : iteration === 2 ? [120,120] : [integer(30,450), integer(25,320)];
  const a = integer(90,600), sound = 6000, show = integer(20,300), end = rand() < 0.5 ? 'start' : 'end';
  let p: Record<string, any> = { member: 'beam', end, cut_out: a, sound_length: sound, existing_show: show };
  let H=D, B=W, L=3*D, N=0, total=0, newVolume=0;
  let corners: number[][] = [];
  if (name === 'repair_stop_splayed' || name === 'repair_post_foot') {
    if (name === 'repair_post_foot') {
      const face = ['front','back','left','right'][iteration % 4];
      if (face === 'left' || face === 'right') [H,B]=[W,D];
      L=integer(2*H,5*H); p={...p, member:'post', joint_length:L, weather_face:face, weather_angle:integer(5,35)};
    }
    const n=H/5; p.nib=n;
    let q=0;
    if (name === 'repair_post_foot') q=n*Math.tan(p.weather_angle*Math.PI/180);
    else if (iteration%2) { p.under_squinted=true; p.squint_ratio=integer(2,8); q=n/p.squint_ratio; }
    const forward = name === 'repair_post_foot' && ['front','left'].includes(p.weather_face);
    corners=forward?[[a,0],[a+q,n],[a+L-q,H-n],[a+L,H]]:[[a+q,0],[a,n],[a+L,H-n],[a+L-q,H]];
    newVolume=(a+L/2)*H*B;
  } else if (name === 'repair_tabled') {
    // Alternate the original shallow table with a specified deep step: 0.1H+0.65H=0.75H leaves 0.25H above.
    L=2.5*D; const level=H*(iteration%2 ? 0.1 : 0.25), step=H*(iteration%2 ? 0.65 : 0.25), t=L/5, x=a+L/3;
    p={...p, table_level:level, table_depth:step, table_length:t, table_at:x};
    corners=[[a,0],[a,level],[x,level],[x,level+step],[x+t,level+step],[x+t,level],[a+L,level],[a+L,H]];
    newVolume=(a*H+L*(H-level)-t*step)*B;
  } else if (name === 'repair_halved' || name === 'repair_bladed' || name === 'repair_tenoned_end') {
    if (name === 'repair_halved') {
      p.halving=iteration%2?'edge':'face';
      if (p.halving==='face') { [H,B]=[W,D]; L=3*H; p.joint_length=L; }
    }
    if (name === 'repair_bladed') L=4*D;
    if (name === 'repair_tenoned_end') { L=2*H; p={...p, joint_length:L, tenon_length:a/3, tenon_width:H/3, tenon_thickness:B/3}; }
    const lap=H*(0.25+rand()/2); p.lap_depth=lap;
    let q=0,q2=0;
    if (name === 'repair_halved' && iteration%3===1) { p.ends='under_squinted'; p.squint_ratio=integer(2,8); q=lap/p.squint_ratio; q2=(H-lap)/p.squint_ratio; }
    newVolume=(a*H+L*(H-lap)+(q*lap-q2*(H-lap))/2)*B;
    corners=[[a+q,0],[a,lap],[a+L,lap],[a+L-q2,H]];
    if (name === 'repair_bladed' || (name === 'repair_halved' && iteration%3===2)) {
      const blade=L/10, thick=B/3;
      if(name === 'repair_halved') p.ends='bridled';
      p.blade_length=blade; p.blade_thickness=thick;
      corners=[[a+blade,0],[a+blade,lap],[a+L-blade,lap],[a+L-blade,H]];
      newVolume=(a*H+L*(H-lap))*B+blade*(2*lap-H)*(B-thick);
    }
    if(name === 'repair_tenoned_end') newVolume-=p.tenon_length*(H*B-p.tenon_width*p.tenon_thickness);
  } else if (name === 'repair_piecing_in') {
    const face=iteration%2?'face':'edge'; if(face==='edge') [H,B]=[W,D];
    L=integer(100,600); const w=B/2,d=H/3, offset=integer(30,500), taper=iteration%3 ? 0 : w/4;
    if(2*taper>=L) L=2*taper+100;
    p={member:'stile',end,face,offset,sound_length:sound,patch_length:L,patch_width:w,patch_depth:d,across:B/4,ends:taper?'dovetailed':'square',...(taper?{end_ratio:4}:{})};
    N=L; newVolume=(L-taper)*w*d; total=(L+D+Math.min(offset,D))*H*B;
  } else {
    const embed=integer(40,200), projection=a/2, w=H/3,t=B/3;
    p={...p, member:'rail',embed,projection,tenon_width:w,tenon_thickness:t};
    L=embed; N=embed+projection; newVolume=N*w*t; total=(embed+show)*H*B+projection*w*t;
  }
  if (!N) N=a+L;
  if (!total) total=(N+show)*H*B-(name==='repair_tenoned_end'?p.tenon_length*(H*B-p.tenon_width*p.tenon_thickness):0);
  const r=runRecipe(name,{members:[[D,W]],params:p});
  assert.ok(!('error' in r), `${name}: ${JSON.stringify(r)}`);
  assert.equal(modelProblem(r.payload),null);
  const b=buildModel(r.payload), f=r.facts!;
  near(b.parts[1].volume/(H*B),newVolume/(H*B),`${name} new volume / section area`);
  near(b.parts.reduce((s,v)=>s+v.volume,0)/(H*B),total/(H*B),`${name} total volume / section area`);
  near(b.parts[1].size[0],N,`${name} actual grain length`);
  near(f.new_timber_length_mm,N,`${name} reported blank length`);
  near(f.joint_length_mm,L,`${name} reported overlap`);
  near(volumeOf(intersect(b.parts[0].polys,b.parts[1].polys))/(H*B),0,`${name} overlap / section area`);
  const check=checkModel(r.payload,b);
  assert.deepEqual(check.errors,[]); assert.deepEqual(check.floating,[]); assert.deepEqual(check.clashes,[]);
  if(corners.length) {
    const actual=f.cuts.filter(v=>v.part==='existing' && v.what.startsWith('joint profile'));
    assert.equal(actual.length,corners.length);
    actual.forEach((v,i)=>{near(v.from_datum_mm,corners[i][0],`${name} corner x`);near(v.depth_mm,corners[i][1],`${name} corner depth`);});
    const angles=f.angles.filter(v=>v.what.startsWith('joint profile face'));
    for(let i=1;i<corners.length;i++) near(angles[i-1].degrees,Math.atan2(Math.abs(corners[i][1]-corners[i-1][1]),Math.abs(corners[i][0]-corners[i-1][0]))*180/Math.PI,`${name} face angle`);
  }
  const again=runRecipe(name,{members:[[D,W]],params:p}); assert.ok(!('error' in again)); assert.deepEqual(again.payload,r.payload);
  if (name === 'repair_stop_splayed') {
    const nib=H*(0.1+0.35*pocketRandom());
    // Keep even the shortest generated pocket within the declared wedge-ratio range (<=1000).
    const ratio=Math.min(1+Math.floor(8*pocketRandom()),Math.max(1,Math.floor(nib*250/B))), q=nib/ratio;
    const rise=(H-2*nib)/L;
    // For x-a=q/4..3q/4: shoulder drops 3n/4..n/4, while splay rises
    // n+rise*q/4..n+3*rise*q/4. These independently calculated bands separate the branches.
    const bands=[
      { offset:q/4, length:q/2, bottom:0.9*nib, top:1.1*nib+rise*q }, // Only the splay is inside.
      { offset:q/4, length:q/2, bottom:0.2*nib, top:0.8*nib }, // Only the undercut shoulder is inside.
      { offset:3*q/4, length:q/2, bottom:0.9*nib, top:1.1*nib+2*rise*q }, // Cross x=a+q, where a branch ends.
    ];
    for (const key of ['key','wedges']) for (const far of [false,true]) for (const band of bands) {
      const at=far?a+L-band.offset-band.length:a+band.offset;
      const bottom=far?H-band.top:band.bottom, depth=band.top-band.bottom;
      const keyed=runRecipe(name,{members:[[D,W]],params:{...p,nib,under_squinted:true,squint_ratio:ratio,
        key,key_at:at,key_length:band.length,key_level:bottom,key_depth:depth,
        ...(key==='wedges'?{wedge_ratio:2*B/band.length}:{})}});
      assert.ok(!('error' in keyed),JSON.stringify(keyed));
      const built=buildModel(keyed.payload), checked=checkModel(keyed.payload,built);
      // Accessories replace exactly k*B*d: total union remains (a+L+show)*H*B.
      near(built.parts.reduce((sum,part)=>sum+part.volume,0)/(H*B),total/(H*B),'undercut pocket union / section area');
      near(built.parts.slice(2).reduce((sum,part)=>sum+part.volume,0)/(band.length*B),depth,'key volume / pocket area');
      near(volumeOf(intersect(built.parts[0].polys,built.parts[1].polys))/(H*B),0,'keyed timber interference');
      assert.deepEqual(checked.errors,[]); assert.deepEqual(checked.clashes,[]); assert.deepEqual(checked.floating,[]);
      widened++;
    }
  }
  if (name === 'repair_piecing_in' || name === 'repair_slip_tenon') {
    const expected = name === 'repair_piecing_in' ? [N,p.patch_width,p.patch_depth] : [N,p.tenon_thickness,p.tenon_width];
    const dimensions=r.payload.dims!.filter(d=>d.part==='new_piece').map(d=>Math.hypot(...d.b.map((v,i)=>v-d.a[i])));
    // Hand sum: blank length is L for a patch, embed+projection for a tongue; its other two edges are specified.
    for (const length of expected) assert.ok(dimensions.some(d=>Math.abs(d-length)<0.05),'direct blank edge dimension');
    const row=makeCutList(r.payload,'Sample seeded blank').rows.find(row=>row.parts.includes(1))!;
    const actual=[row.length,row.width,row.thickness].sort((a,b)=>a-b);
    expected.sort((a,b)=>a-b).forEach((v,i)=>near(actual[i],v,'cut-list blank envelope'));
    widened++;
  }
  if (name === 'repair_tabled') {
    const level=p.table_level, step=p.table_depth, at=p.table_at, len=p.table_length;
    // A spanning pocket's endpoints cross the low land, but its ceiling level+step/2 misses the internal top.
    const pocket={key:'key',key_at:at-1,key_length:len+2,key_level:level/2,key_depth:(level+step)/2};
    const bad=runRecipe(name,{members:[[D,W]],params:{...p,...pocket}});
    assert.ok('error' in bad && /both joint halves/.test(bad.error));
    const upper=level+step+(H-level-step)/2;
    for (const placement of [
      {key_at:at-1,key_length:len+2}, // Both internal steps lie strictly inside this pocket.
      {key_at:at,key_length:len}, // Both pocket edges coincide exactly with the vertical table steps.
    ]) {
      const keyed=runRecipe(name,{members:[[D,W]],params:{...p,...pocket,...placement,key_depth:upper-level/2}});
      assert.ok(!('error' in keyed),JSON.stringify(keyed));
      const built=buildModel(keyed.payload);
      // The key replaces its pocket exactly: union remains (a+L+show)*H*B for every section.
      near(built.parts.reduce((s,v)=>s+v.volume,0)/(H*B),total/(H*B),'keyed table union / section area');
      assert.deepEqual(checkModel(keyed.payload,built).errors,[]);
    }
    widened += 3;
  }
  if (p.blade_length !== undefined) {
    // Exercise a narrow tongue, and circles centred on or straddling each shoulder in both orientations.
    const radius=Math.min(B/10,p.blade_length/4), shoulder=a+p.blade_length;
    const narrow={...p,blade_thickness:radius,fixing:'peg',fixing_diameter:2*radius,fixing_across:B/2,fixing_length:H};
    for (const fixing_at of [shoulder,shoulder+radius/2,a+L-p.blade_length-radius/2]) {
      const bad=runRecipe(name,{members:[[D,W]],params:{...narrow,fixing_at}});
      assert.ok('error' in bad && /blade cheeks/.test(bad.error));
    }
    const valid=runRecipe(name,{members:[[D,W]],params:{...narrow,fixing_at:shoulder+radius}});
    assert.ok(!('error' in valid),JSON.stringify(valid));
    const v=buildModel(valid.payload);
    near(v.parts.reduce((s,v)=>s+v.volume,0)/(H*B),total/(H*B),'boundary peg union / section area');
    // The vector is transformed with the member. Every intermediate displacement must have zero interference.
    for (const fraction of [0.01,0.1,0.5]) {
      const moving=buildModel({...r.payload,parts:r.payload.parts.map(part=>part.id==='new_piece'?{
        ...part,at:part.apart!.map(v=>v*fraction) as [number,number,number],
      }:part)});
      near(volumeOf(intersect(moving.parts[0].polys,moving.parts[1].polys))/(H*B),0,'extraction interference / section area');
    }
    widened += 7;
  }
  checks++;
}
console.log(`PASS seeds=0x241204,0x2deca126: ${checks} base repairs plus ${widened} pocket, blank-dimension, blade and extraction cases; all 8 families, undercut branches at both ends, keys/wedges, deep tables, internal steps, exact boundaries and intermediate extraction; independent volumes, lengths, cuts, angles, contact, cut-list envelopes and stable rebuilds.`);

}

// Persistent independent audit from the review: options-boundaries.
{
let seed=0xfeed1204, count=0;
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const n=(a:number,b:number)=>a+Math.floor(rand()*(b-a+1));
const near=(a:number,b:number)=>assert.ok(Math.abs(a-b)<0.05,`${a} versus ${b}`);
function make(name:string,D:number,W:number,p:Record<string,unknown>) {
  const r=runRecipe(name,{members:[[D,W]],params:p}); assert.ok(!('error' in r),JSON.stringify(r));
  assert.equal(modelProblem(r.payload),null);
  const b=buildModel(r.payload),f=checkModel(r.payload,b);
  assert.deepEqual(f.errors,[]); assert.deepEqual(f.floating,[]); assert.deepEqual(f.clashes,[]);
  for(let i=0;i<b.parts.length;i++) for(let j=i+1;j<b.parts.length;j++) near(volumeOf(intersect(b.parts[i].polys,b.parts[j].polys))/(D*W),0);
  count++; return {r,b};
}
for(let i=0;i<24;i++) {
  const D=n(50,400),W=n(35,300),a=n(120,500),L=3*D;
  const base={member:'beam',end:i%2?'end':'start',cut_out:a,sound_length:6000};
  for(const key of ['none','key','wedges']) {
    const k=Math.min(L/12,W),d=D*0.4;
    const p={...base,nib:D/5,key,...(key!=='none'?{key_at:a+L/2-k/2,key_length:k,key_depth:d,key_level:D*0.3,...(key==='wedges'?{wedge_ratio:2*W/k}:{})}:{})};
    const {r,b}=make('repair_stop_splayed',D,W,p);
    near(b.parts.reduce((s,v)=>s+v.volume,0)/(D*W),a+L+D);
    if(key!=='none') {
      near(b.parts.slice(2).reduce((s,v)=>s+v.volume,0)/(k*W),d);
      if(key==='wedges') for(const v of b.parts.slice(2)) near(v.volume/(k*W),d/2);
    }
    assert.equal(r.payload.parts.length,key==='none'?2:key==='key'?3:4);
  }
  for(const fixing of ['peg','bolt','rod']) {
    const diameter=Math.min(W/8,L/40),radius=diameter/2;
    const p={...base,halving:'edge',fixing,fixing_count:8,fixing_diameter:diameter,fixing_at:a+L/10,fixing_spacing:L/10,fixing_across:W/2,fixing_length:D};
    const {r,b}=make('repair_halved',D,W,p);
    assert.equal(b.parts.length,10); near(b.parts.reduce((s,v)=>s+v.volume,0)/(D*W),a+L+D);
    // Cylinder mesh is a regular32-gon: A=32*r^2*sin(2*pi/32)/2.
    const holeArea=16*radius*radius*Math.sin(2*Math.PI/32);
    for(const peg of b.parts.slice(2)) near(peg.volume/holeArea,D);
    const centres=r.facts!.cuts.filter(c=>c.what.includes('hole centre'));
    assert.equal(centres.length,8); centres.forEach((c,j)=>near(c.from_datum_mm,a+(j+1)*L/10));
    const list=makeCutList(r.payload,'Invented quantity check'); assert.equal(list.pieces,10);
    near(list.totals.reduce((s,t)=>s+t.total,0),list.rows.reduce((s,row)=>s+row.quantity*row.length/1000,0));
    assert.ok(r.payload.parts.slice(2).every(p=>p.material===(fixing==='peg'?'pine':'steel')));
  }
  // Short wide inserts: exercise the cut-list axis swap with varied sections and both datum ends.
  const face=i%2?'edge':'face', H=face==='face'?D:W, B=face==='face'?W:D;
  const length=B/8, width=0.7*B, depth=Math.min(H/4,B/20), taper=i%3?0:width/32;
  const patch=make('repair_piecing_in',D,W,{member:'stile',end:base.end,offset:a,sound_length:6000,
    patch_length:length,patch_width:width,patch_depth:depth,across:B/10,face,
    ends:taper?'dovetailed':'square',...(taper?{end_ratio:32}:{})});
  const tongueWidth=0.7*D,thickness=Math.min(W/4,D/20),embed=D/12,projection=D/12;
  const slip=make('repair_slip_tenon',D,W,{...base,member:'rail',embed,projection,tenon_width:tongueWidth,tenon_thickness:thickness});
  for(const [model,L,w,d,volume] of [
    // Hand sums: patch area=(L+(L-2*taper))/2*w=(L-taper)*w;
    // tongue blank length=embed+projection=D/6; volume=(embed+projection)*width*thickness.
    [patch,length,width,depth,(length-taper)*width*depth],
    [slip,embed+projection,tongueWidth,thickness,(embed+projection)*tongueWidth*thickness],
  ] as const) {
    const row=makeCutList(model.r.payload,'Sample seeded short blank').rows.find(row=>row.parts.includes(1))!;
    near(model.r.facts!.new_timber_length_mm,L); near(model.b.parts[1].volume,volume);
    near(row.length,w); near(row.width,L); near(row.thickness,d);
    assert.equal(row.grain,'grain across the width');
    assert.ok(model.r.payload.dims!.filter(dim=>dim.part==='new_piece').some(dim=>Math.abs(Math.hypot(...dim.b.map((v,i)=>v-dim.a[i]))-L)<0.05));
  }
}
const base={member:'beam',end:'start',cut_out:200,sound_length:360};
const accepted=make('repair_halved',120,80,{...base,halving:'edge'}); near(accepted.r.facts!.existing_shown_mm,360);
const refuse=(name:string,params:Record<string,unknown>,members:unknown=[[120,80]])=>assert.ok('error' in runRecipe(name,{members,params}),JSON.stringify(params));
refuse('repair_halved',{...base,halving:'edge',sound_length:359.9});
refuse('repair_halved',{...base,halving:'edge',lap_depth:120});
refuse('repair_halved',{...base,halving:'edge',cut_out:undefined,new_length:360});
refuse('repair_halved',{...base,halving:'edge',cut_out:NaN});
refuse('repair_halved',{...base,halving:'edge',cut_out:-1});
refuse('repair_halved',{...base,halving:'edge',fixing:'peg',fixing_count:9});
refuse('repair_stop_splayed',{...base,nib:60});
assert.ok('error' in runRecipe('repair_stop_splayed',{params:{...base,nib:20}}));
refuse('repair_stop_splayed',{...base,nib:20,unknown_size:1});
refuse('repair_stop_splayed',{...base,nib:20,under_squinted:'maybe'});
refuse('repair_stop_splayed',{...base,nib:20,key:'key',key_at:370,key_length:20,key_depth:30,key_level:45,fit_gap:2});
make('repair_piecing_in',120,80,{member:'stile',end:'end',offset:200,sound_length:400,patch_length:160,patch_width:80,patch_depth:20,across:0,face:'face'});
refuse('repair_piecing_in',{member:'stile',end:'start',offset:200,sound_length:400,patch_length:160,patch_width:80.1,patch_depth:20,across:0,face:'face'});
make('repair_slip_tenon',120,80,{member:'rail',end:'start',cut_out:60,sound_length:80,embed:80,projection:60,tenon_width:40,tenon_thickness:24});
refuse('repair_slip_tenon',{member:'rail',end:'start',cut_out:60,sound_length:80,embed:80.1,projection:60,tenon_width:40,tenon_thickness:24});
refuse('repair_slip_tenon',{member:'rail',end:'start',cut_out:60,sound_length:80,embed:80,projection:60.1,tenon_width:40,tenon_thickness:24});
for(const face of ['front','back','left','right']) {
  const {r,b}=make('repair_post_foot',120,80,{member:'post',end:'start',cut_out:200,sound_length:1000,joint_length:360,nib:20,weather_face:face,weather_angle:20});
  const H=['left','right'].includes(face)?80:120;
  // x along the post becomes world height. The exterior shoulder must be lower
  // than its point20 mm inward, by 20*tan(20deg).
  const q=20*Math.tan(20*Math.PI/180),low=['front','left'].includes(face);
  const localExterior:[number,number,number]=low?[200,40,0]:[560-q,40,H];
  const localInner:[number,number,number]=low?[200+q,40,20]:[560,40,H-20];
  const outside=apply(b.parts[1].frame,localExterior),inside=apply(b.parts[1].frame,localInner);
  near(inside[2]-outside[2],q);
  const vertex=b.parts[1].polys.flatMap(p=>p.v).find(v=>Math.abs(v[2]-outside[2])<0.001 && Math.abs(v[['left','right'].includes(face)?1:0]-outside[['left','right'].includes(face)?1:0])<0.001);
  assert.ok(vertex,`${face} exterior shoulder exists on built solid`);
  assert.match(r.facts!.caution,/engineer/);
}
console.log(`PASS seed=0xfeed1204: ${count} models; fitted keys/wedges, 8-peg/bolt/rod counts, regular-polygon hole volumes, position sums and buying totals; 48 short wide patch/slip blanks with direct dimensions and cut-list grain mapping; exact sound/patch/slip boundaries, undersized sound and nonsense refusals; all four post weather faces fall outward.`);

}
