// Hip and hip-and-valley roof drawings (hip-sheets.ts, through roof-sheets.ts and frames.ts, checked by frame-checks.ts):
// a rectangular hip roof, a square one with no ridge, an L with valleys (and the same L with a gable wing end), a T, and
// the stepped outline the maker's tests use as their busiest. The sheets and their titles; every check passing with the
// PDF and DXF read back; each plane's rafter centres on the plan (as running sizes, or in the inner planes' table) equal
// to the centres of the model's members on that plane, worked out here from the members' own places; the section's run,
// rise and birdsmouth, the laid-flat views' lengths and the cutting list and schedule equal to what the model's parts
// measure; a roof check failing when its sheet is wrong; nothing claiming a size is adequate. Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeRoofFrame, type RoofMade } from "../../src/workshop/roof-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { makeFrameSet } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import { mm, type Text } from "../../src/shared/drawing/prims.js";

const common = { tag: "H1", pitch: 25, plate_height: 2700, plate_width: 90, rafters: { size: [140, 45], spacing: 600 }, ridge: { size: [190, 45] }, hip: { size: [190, 45] }, valley: { size: [190, 45] }, eave_overhang: 450, tail_cut: "plumb" };
const poly = (points: number[][], more: Record<string, unknown> = {}) => ({ ...common, kind: "hip-and-valley", outline: { points, edges: points.map(() => "eave") }, ...more });
const narrowL = [[0, 0], [12000, 0], [12000, 6000], [4000, 6000], [4000, 10000], [0, 10000]];
const tee = [[0, 0], [12000, 0], [12000, 6000], [8000, 6000], [8000, 10000], [4000, 10000], [4000, 6000], [0, 6000]];
const stepped = [[0, 0], [2000, 0], [2000, 2000], [4000, 2000], [4000, 4000], [6000, 4000], [6000, 6000], [8000, 6000], [8000, 8000], [10000, 8000], [10000, 10000], [0, 10000]];
const made = (raw: unknown): RoofMade => {
  const r = makeRoofFrame(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as RoofMade;
};
const drawn = (m: RoofMade) => makeFrameSet({ model: m.payload, frames: [{ piece: null, params: m.payload.made_by!.params as Record<string, unknown>, kind: "roof" }], title: "Sample hip roof", number: "SAM-SD-008", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample roof job", client: "Sample client", drawn: "AB", date: "04.12.26", materials: { all: "MGP10 pine" } });
const titles = (set: DrawingSet) => set.sheets.map((s) => s.meta.title.replace(/^.* – /, ""));
const texts = (set: DrawingSet, kind?: string) => set.sheets.filter((s) => !kind || s.meta.frame?.kind === kind).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const near = (a: number, b: number, what: string, tol = 0.06) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} on the sheet, ${b} in the model`);
function passes(set: DrawingSet, what: string) {
  const checks = checkFrameSet(set, { pdf: setPdf(set.sheets, { title: "test" }), dxf: readDxf(setDxf(set)) });
  assert.ok(checks.every((c) => c.ok), `${what}: ${summary(checks.filter((c) => !c.ok))}`);
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F6", "F7", "F8"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(texts(set).join(" "))?.[0], undefined, what);
}
/**
 * A plane's rafter centres as the model's own members have them: each member on the plane that is set out along its
 * eave, by where the middle of its solid's footprint is along the eave from the plane's set-out corner.
 */
function centresOf(m: RoofMade, plane: string): number[] {
  const built = buildModel(m.payload), P = m.geom.planes.find((q) => q.id === plane)!;
  const out: number[] = [];
  m.geom.members.forEach((x, i) => {
    if (x.plane !== plane || x.centre === undefined) return;
    // (across its thickness the solid is 45 wide whatever its end cuts: the middle of its extent along the eave)
    const along = built.parts[i].polys.flatMap((q) => q.v).map((v) => (v[0] - P.a[0]) * P.dir[0] + (v[1] - P.a[1]) * P.dir[1]);
    out.push((Math.min(...along) + Math.max(...along)) / 2);
  });
  return [...new Set(out.map((c) => Math.round(Math.abs(c) * 10) / 10))].filter((c) => c > 0.5).sort((a, b) => a - b);
}
/** The same centres as a sheet gives them: running sizes along the plane's eave, or its row in the inner planes' table. */
function shownCentres(set: DrawingSet, plane: string): number[] {
  const sh = set.sheets.find((s) => s.meta.frame?.kind === "roof-plan")!;
  const listed = sh.meta.frame!.setOut?.find((q) => q.plane === plane);
  const got = listed ? listed.centres : sh.meta.dims.filter((d) => d.chain === `H1P.setout-${plane}~running`).map((d) => d.value);
  return [...new Set(got.map((c) => Math.round(c * 10) / 10))].sort((a, b) => a - b);
}

// ---- a rectangular hip roof ----
{
  const t0 = Date.now(), m = made({ ...common, kind: "hip", outline: { length: 9000, width: 6000 } }), set = drawn(m);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(titles(set), ["ROOF H1 PLAN", "ROOF H1 SECTION", "ROOF H1 RAFTERS 1 OF 2", "ROOF H1 RAFTERS 2 OF 2", "ROOF H1 CUTTING LIST", "ROOF H1 SCHEDULE"]);
  assert.deepEqual(set.sheets.slice(0, 2).map((s) => s.meta.views.map((v) => v.title)), [["H1 ROOF PLAN"], ["SECTION A", "EAVE DETAIL"]]);
  assert.equal(set.sheets[0].meta.views[0].scale, 50);
  passes(set, "rectangle");
  // every plane's centres on the plan are its members' own, every one and no other, on all four sides
  for (const P of m.geom.planes) {
    const want = centresOf(m, P.id), got = shownCentres(set, P.id);
    assert.ok(want.length >= 9, `${P.id} has rafters`);
    assert.deepEqual(got, want, `plane ${P.id}'s centres`);
  }
  assert.equal(set.sheets[0].meta.frame!.setOut, undefined, "a rectangle has no inner planes");
  // the overhang and the plates' sizes along the top and the side
  const plan = set.sheets[0].meta.dims.filter((d) => d.view === "H1P" && !d.chain?.includes("~running")).map((d) => Math.round(d.value * 10) / 10).sort((a, b) => a - b);
  assert.deepEqual(plan, [450, 450, 450, 450, 6000, 6900, 9000, 9900]);
  // section A: the tail's run is the overhang, the seat the plate's width; run, rise and plumb cut are the rafter's own
  const sec = set.sheets[1].meta.dims;
  const cr = m.facts.cutting!.find((c) => c.id === "P1-r3600")!, T = Math.tan((25 * Math.PI) / 180);
  const runs = sec.filter((d) => d.view === "H1S" && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6).map((d) => d.value).sort((a, b) => a - b);
  near(runs[0], 450, "the tail's run");
  near(runs[1], 3000 - 45 / 2, "the run from the plate's outside to the ridge's face");
  const eave = sec.filter((d) => d.view === "H1D").map((d) => d.value).sort((a, b) => a - b);
  near(eave[0], cr.birdsmouth!.plumb_mm, "the birdsmouth's plumb cut");
  near(eave[1], cr.birdsmouth!.seat_mm, "the seat");
  near(eave[2], cr.birdsmouth!.height_above_plate_mm!, "the rafter's height over the plate");
  near(sec.find((d) => d.view === "H1S" && Math.abs(d.line[0][0] - d.line[1][0]) < 1e-6)!.value, (3000 - 45 / 2) * T + cr.birdsmouth!.height_above_plate_mm!, "the rise to the rafter's top at the ridge", 0.2);
  // laid flat: each view's overall is its part's length in the model, and its top edge the maker's
  for (const sh of set.sheets.filter((s) => s.meta.frame?.kind === "roof-rafters")) for (const v of sh.meta.views) {
    const mark = set.marks.find((mk) => mk.mark === v.mark)!, overall = sh.meta.dims.find((d) => d.view === v.id && d.overall && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6)!;
    near(overall.value, mark.first.L, `${v.title}'s length`);
    assert.ok(Math.abs(set.built.parts[mark.parts[0]].size[0] - overall.value) < 0.06, `${v.title}: its solid's own length`);
  }
  const flat = set.sheets.filter((s) => s.meta.frame?.kind === "roof-rafters").flatMap((s) => s.meta.views.map((v) => v.title));
  assert.deepEqual(flat, ["HIP, 4 OFF, MARK 1", "COMMON RAFTER, 8 OFF, MARK 3 (THE LONGEST OF 2)", "CROWN END RAFTER, 2 OFF, MARK 4", "HIP CREEPER, 8 OFF, MARK 6 (THE LONGEST OF 4)"]);
  // the cutting list: a row for every different rafter and creeper, each length the model part's, each angle the maker's
  const list = set.sheets.find((s) => s.meta.title.endsWith("CUTTING LIST"))!.prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES");
  const rowOf = (mark: number) => { const y = list.find((p) => p.bold && p.s === String(mark) && p.anchor === "middle")!.at[1]; return list.filter((p) => Math.abs(p.at[1] - y) < 0.01).sort((a, b) => a.at[0] - b.at[0]).map((p) => p.s); };
  const hip = m.facts.cutting!.find((c) => c.kind === "hip")!, creeper = m.facts.cutting!.find((c) => c.id === "P1-r2400")!;
  assert.deepEqual(rowOf(1), ["1", "HIP", "–", "4", mm(set.marks[0].first.L), mm(hip.top_edge_mm), "18.2°", "71.8°", `${mm(hip.birdsmouth!.seat_mm)} / ${mm(hip.birdsmouth!.plumb_mm)}`, mm(hip.drop_mm), "–", "46.5° HIGH, 46.5° LOW"]);
  assert.deepEqual(rowOf(6), ["6", "HIP CREEPER A", "P1 P2 P3 P4", "8", mm(set.marks[5].first.L), mm(creeper.top_edge_mm), "25°", "65°", "90 / 42", "–", mm(creeper.neighbour_difference_mm!), "47.8° HIGH"]);
  for (const mk of set.marks.filter((x) => x.label !== "RIDGE")) assert.ok(list.some((p) => p.bold && p.s === String(mk.mark)), `mark ${mk.mark} has a row`);
  // the schedule counts every member at its model length
  const sched = set.sheets.at(-1)!.meta.schedule!;
  assert.equal(sched.reduce((n, r) => n + r.qty, 0), m.payload.parts.length);
  for (const r of sched) near(r.L, set.marks.find((mk) => mk.mark === r.mark)!.first.L, `mark ${r.mark}`);
  const said = texts(set).join(" | ");
  for (const s of ["P1 25° PITCH", "25° PITCH, 466 IN 1000", "TOP OF PLATES 2700 ABOVE FLOOR", "ALONG COMMON RAFTER P1-r3600, MARK 3", "SEAT CUT 25°", "PLUMB CUT 65°", "TAIL CUT PLUMB", "DROPPED 7.4 (MEASURED PLUMB), ITS TOP SQUARE", "HIGH END: CHEEK CUT 46.5° OFF SQUARE AGAINST RIDGE-P1-P3"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  // each roof check fails when its sheet is wrong: a centre dropped from a plane, an angle that isn't the roof's
  const wrong = drawn(m);
  const at = wrong.sheets[0].meta.dims.findIndex((d) => d.chain === "H1P.setout-P2~running");
  wrong.sheets[0].meta.dims.splice(at, 1);
  (wrong.sheets[2].prims.find((p) => p.t === "text" && p.s.includes("71.8°")) as Text).s = "ITS OWN PITCH 18.2°: PLUMB CUTS 70° TO THE EDGE";
  const failed = checkFrameSet(wrong).filter((c) => !c.ok && /^F[678]$/.test(c.id));
  assert.deepEqual(failed.map((c) => c.id), ["F7", "F8"]);
  assert.match(plainFailures(failed), /rafter centres on its plan aren't the model's.*an angle on a roof's sheets isn't the model's/);
}

// ---- a square hip roof (no ridge), an L with valleys, the L with a gable wing end, a T, and the stepped outline ----
for (const [name, spec, inner] of [
  ["square", { ...common, kind: "hip", outline: { length: 6000, width: 6000 }, ridge: undefined, valley: undefined }, 0],
  ["L", poly(narrowL), 2],
  ["L with a gable wing", poly(narrowL, { outline: { points: narrowL, edges: ["eave", "eave", "eave", "eave", "gable", "eave"] } }), 1],
  ["T", poly(tee), 4],
  ["stepped", poly(stepped, { rafters: { size: [190, 45], spacing: 600 }, ridge: { size: [240, 45] }, hip: { size: [240, 45] }, valley: { size: [240, 45] } }), 10],
] as const) {
  const t0 = Date.now(), m = made(spec), set = drawn(m);
  assert.ok(Date.now() - t0 < 30000, `${name} in ${Date.now() - t0} ms`);
  passes(set, name);
  assert.deepEqual(titles(set).slice(0, 2), ["ROOF H1 PLAN", "ROOF H1 SECTION"], name);
  assert.equal(titles(set).at(-1), "ROOF H1 SCHEDULE", name);
  // each plane's centres, as running sizes on the outside or in the inner planes' table, are its members' own
  const table = set.sheets[0].meta.frame!.setOut ?? [];
  assert.equal(table.length > 0, inner > 0, `${name}: a recess has inner planes, set out in the table`);
  let planes = 0;
  for (const P of m.geom.planes) {
    const want = centresOf(m, P.id);
    if (!want.length) continue;
    planes++;
    assert.deepEqual(shownCentres(set, P.id), want, `${name}: plane ${P.id}'s centres`);
  }
  assert.ok(planes >= 3, name);
  // every hip and valley is laid flat, each at its part's length; the schedule counts every member
  const flat = set.sheets.filter((s) => s.meta.frame?.kind === "roof-rafters").flatMap((s) => s.meta.views.map((v) => ({ sh: s, v })));
  const diagonals = set.marks.filter((mk) => /^(HIP|VALLEY)( [A-Z]{1,2})?$/.test(mk.label));
  for (const mk of diagonals) {
    const f = flat.find((q) => q.v.mark === mk.mark);
    assert.ok(f, `${name}: ${mk.label} (mark ${mk.mark}) is laid flat`);
    near(f!.sh.meta.dims.find((d) => d.view === f!.v.id && d.overall && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6)!.value, mk.first.L, `${name}: ${mk.label}'s length`);
  }
  assert.equal(set.sheets.at(-1)!.meta.schedule!.reduce((n, r) => n + r.qty, 0), m.payload.parts.length, name);
  if (name !== "square") assert.ok(texts(set).some((s) => /^VALLEY/.test(s)), `${name}: its valleys are named`);
}
console.log("hip sheets ok");
