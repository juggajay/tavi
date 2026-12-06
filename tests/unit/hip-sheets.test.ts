// Hip and hip-and-valley roof drawings (hip-sheets.ts, through roof-sheets.ts and frames.ts, checked by frame-checks.ts):
// a rectangular hip roof, a square one with no ridge, an L with valleys (and the same L with a gable wing end), a T, and
// the stepped outline the maker's tests use as their busiest. The sheets and their titles; every check passing with the
// PDF and DXF read back; each plane's rafter centres on the plan (as running sizes, or in the inner planes' table) equal
// to the centres of the model's members on that plane, worked out here from the members' own places; the section's run,
// rise and birdsmouth, the laid-flat views' lengths and the cutting list and schedule equal to what the model's parts
// measure; a roof check failing when its sheet is wrong; nothing claiming a size is adequate. Then what the person building it
// needs besides: each ridge laid flat with where its rafters land, the ridge's level and the rise on section A, each hip's
// and valley's backing bevel on a section through it, and each different cheek cut seen from above; each compared
// with the maker's own facts or the built solids, and check F17 failing on a set broken each way. Made-up names and sizes.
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
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F6", "F7", "F8", "F17"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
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
  // (set out from the ridge ends: no common stands beside a hip's top to be cut to it, so the cheek cuts fit one sheet)
  assert.deepEqual(titles(set), ["ROOF H1 PLAN", "ROOF H1 SECTION", "ROOF H1 RAFTERS 1 OF 2", "ROOF H1 RAFTERS 2 OF 2", "ROOF H1 HIP AND CHEEK CUTS", "ROOF H1 CUTTING LIST", "ROOF H1 SCHEDULE"]);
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
  near(Math.max(...sec.filter((d) => d.view === "H1S" && Math.abs(d.line[0][0] - d.line[1][0]) < 1e-6).map((d) => d.value)), (3000 - 45 / 2) * T + cr.birdsmouth!.height_above_plate_mm!, "the rise to the rafter's top at the ridge", 0.2);
  // laid flat: each view's overall is its part's length in the model, and its top edge the maker's
  for (const sh of set.sheets.filter((s) => s.meta.frame?.kind === "roof-rafters")) for (const v of sh.meta.views.filter((x) => x.kind === "part")) {
    const mark = set.marks.find((mk) => mk.mark === v.mark)!, overall = sh.meta.dims.find((d) => d.view === v.id && d.overall && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6)!;
    near(overall.value, mark.first.L, `${v.title}'s length`);
    assert.ok(Math.abs(set.built.parts[mark.parts[0]].size[0] - overall.value) < 0.06, `${v.title}: its solid's own length`);
  }
  const flat = set.sheets.filter((s) => s.meta.frame?.kind === "roof-rafters").flatMap((s) => s.meta.views.filter((v) => v.kind === "part").map((v) => v.title));
  // (the commons are all one length now: the two at each end of the ridge stand square to it, cut only against it)
  assert.deepEqual(flat, ["RIDGE, 1 OFF, MARK 2", "HIP, 4 OFF, MARK 1", "COMMON RAFTER, 12 OFF, MARK 4", "CROWN END RAFTER, 2 OFF, MARK 3", "HIP CREEPER, 8 OFF, MARK 5 (THE LONGEST OF 4)"]);
  // the cutting list: a row for every different rafter and creeper, each length the model part's, each angle the maker's
  const list = set.sheets.find((s) => s.meta.title.endsWith("CUTTING LIST"))!.prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES");
  const rowOf = (mark: number) => { const y = list.find((p) => p.bold && p.s === String(mark) && p.anchor === "middle")!.at[1]; return list.filter((p) => Math.abs(p.at[1] - y) < 0.01).sort((a, b) => a.at[0] - b.at[0]).map((p) => p.s); };
  const hip = m.facts.cutting!.find((c) => c.kind === "hip")!, creeper = m.facts.cutting!.find((c) => c.id === "P1-r2400")!;
  assert.deepEqual(rowOf(1), ["1", "HIP", "–", "4", mm(set.marks[0].first.L), mm(hip.top_edge_mm), "18.2°", "71.8°", `${mm(hip.birdsmouth!.seat_mm)} / ${mm(hip.birdsmouth!.plumb_mm)}`, mm(hip.drop_mm), "–", "46.5° HIGH, 46.5° LOW"]);
  assert.deepEqual(rowOf(5), ["5", "HIP CREEPER A", "P1 P2 P3 P4", "8", mm(set.marks[4].first.L), mm(creeper.top_edge_mm), "25°", "65°", "90 / 42", "–", mm(creeper.neighbour_difference_mm!), "47.8° HIGH"]);
  for (const mk of set.marks.filter((x) => x.label !== "RIDGE")) assert.ok(list.some((p) => p.bold && p.s === String(mk.mark)), `mark ${mk.mark} has a row`);
  // the schedule counts every member at its model length
  const sched = set.sheets.at(-1)!.meta.schedule!;
  assert.equal(sched.reduce((n, r) => n + r.qty, 0), m.payload.parts.length);
  for (const r of sched) near(r.L, set.marks.find((mk) => mk.mark === r.mark)!.first.L, `mark ${r.mark}`);
  const said = texts(set).join(" | ");
  for (const s of ["P1 25° PITCH", "25° PITCH, 466 IN 1000", "TOP OF PLATES 2700 ABOVE FLOOR", "ALONG COMMON RAFTER P3-r6000, MARK 4", "SEAT CUT 25°", "PLUMB CUT 65°", "TAIL CUT PLUMB", "DROPPED 7.4 (MEASURED PLUMB), ITS TOP SQUARE", "HIGH END: CHEEK CUT 46.5° OFF SQUARE AGAINST P2-CROWN-3000"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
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

// ================= what the person building it needs besides: ridges, the ridge's level, backing bevels, cheek cuts =================
const running = (set: DrawingSet, chain: string) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value)).sort((a, b) => a - b);
const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
const close = (a: number[], b: number[], what: string, tol = 0.06) => {
  assert.equal(a.length, b.length, `${what}: ${a.length} on the sheet (${a.map(mm).join(", ")}), ${b.length} in the model (${b.map(mm).join(", ")})`);
  a.forEach((v, i) => near(v, b[i], what, tol));
};
const hor = (d: { line: [number[], number[]] }) => Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6;
const viewsOf = (set: DrawingSet, re: RegExp) => set.sheets.flatMap((s) => s.meta.views.filter((v) => re.test(v.title)).map((v) => ({ sh: s, v })));
const dimsOf = (set: DrawingSet, view: string, across: boolean) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.view === view && !d.chain?.includes("~running") && hor(d) === across).map((d) => d.value)).sort((a, b) => a - b);
const said = (set: DrawingSet, view: string) => set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text" && p.view === view).map((p) => p.s));
/**
 * Where rafters land along a ridge, from the maker's own record and the built solids (not the drawing code): each
 * member the maker says meets that ridge and that stands square to it (no wider along the ridge than its thickness),
 * by the middle of its solid along the ridge from the ridge's own end.
 */
function landsOn(m: RoofMade, ridge: string): { stations: number[]; L: number } {
  const built = buildModel(m.payload), ri = m.geom.members.findIndex((x) => x.id === ridge), rb = built.parts[ri].bbox;
  const axis = rb.max[0] - rb.min[0] >= rb.max[1] - rb.min[1] ? 0 : 1, out: number[] = [];
  m.geom.members.forEach((x, i) => {
    if (i === ri || !x.cutting?.meets.includes(ridge)) return;
    const b = built.parts[i].bbox;
    if (b.max[axis] - b.min[axis] <= x.size[1] + 1) out.push((b.min[axis] + b.max[axis]) / 2 - rb.min[axis]);
  });
  return { stations: uniq(out), L: rb.max[axis] - rb.min[axis] };
}

// ---- a rectangular hip roof: its ridge laid flat, the ridge's level, its hips' backing bevel, its cheek cuts ----
{
  const m = made({ ...common, kind: "hip", outline: { length: 9000, width: 6000 } }), set = drawn(m), built = buildModel(m.payload);
  const boxOf = (id: string) => built.parts[m.geom.members.findIndex((x) => x.id === id)].bbox;
  // the ridge: running sizes from its end to the centre of each rafter that lands on its side, then its length
  const lands = landsOn(m, "ridge-P1-P3");
  assert.equal(lands.stations.length, 6);
  close(running(set, "H1R1.lands"), [...lands.stations, lands.L], "rafters along the ridge");
  assert.deepEqual(running(set, "H1R1.lands").map((v) => Math.round(v * 10) / 10), [22.5, 622.5, 1222.5, 1822.5, 2422.5, 3022.5, 3045]);
  const ridgeSaid = said(set, "H1R1").join(" ");
  for (const s of ["190 x 45, 3045 LONG, LEVEL, ITS ENDS CUT SQUARE", "12 RAFTERS AT 6 PLACES, ONE EACH SIDE (PLANES P1 AND P3) AT EVERY PLACE", "LEFT END: CROWN END RAFTER MARK 3; HIP MARK 1", "RIGHT END: CROWN END RAFTER MARK 3; HIP MARK 1"]) assert.ok(ridgeSaid.includes(s), `ridge: "${s}"`);
  // section A: the ridge cut across, its underside and its top above the top of the plates, its top above the floor
  const ridge = boxOf("ridge-P1-P3");
  close(running(set, "H1S.levels"), [ridge.min[2] - 2700, ridge.max[2] - 2700], "the ridge's levels above the plates");
  const secSaid = texts(set, "roof-section").join(" | ");
  for (const s of ["RIDGE 190 x 45, MARK 2", `ITS TOP ${mm(ridge.max[2])} ABOVE FLOOR`, "TOP OF RAFTER, TOP OF RIDGE", "UNDERSIDE OF RIDGE", "TOP OF PLATES"]) assert.ok(secSaid.includes(s), `section: "${s}"`);
  assert.equal(mm(ridge.max[2]), "4200.9");
  // the backing bevel: for two planes at one pitch meeting square on plan its tangent is the sine of the hip's own
  // pitch; and what it takes off down each face, measured plumb, is the drop the maker gave the hip instead
  const hip = m.facts.cutting!.find((c) => c.kind === "hip")!, theta = (hip.pitch_deg * Math.PI) / 180, backing = (Math.atan(Math.sin(theta)) * 180) / Math.PI;
  const top = viewsOf(set, /^SECTION THROUGH HIP, MARK 1$/);
  assert.equal(top.length, 1, "one section for the four hips alike");
  const angles = said(set, top[0].v.id).filter((s) => / TO ITS TOP$/.test(s));
  assert.deepEqual(angles, [`${Math.round(backing * 10) / 10}° TO ITS TOP`, `${Math.round(backing * 10) / 10}° TO ITS TOP`]);
  assert.equal(Math.round(backing * 10) / 10, 17.4);
  const down = dimsOf(set, top[0].v.id, false);
  close(down, [(45 / 2) * Math.tan((backing * Math.PI) / 180)], "the bevel down each face");
  near(down[0] / Math.cos(theta), hip.drop_mm, "the bevel's depth measured plumb is the hip's drop", 0.01);
  close(dimsOf(set, top[0].v.id, true), [45], "the hip's thickness");
  const topSaid = said(set, top[0].v.id).join(" ");
  for (const s of ["BACKING BEVEL 17.4° EACH SIDE", "7 DOWN EACH FACE (DASHED)", "DROPPED 7.4 (MEASURED PLUMB) INSTEAD", "PLANE P1", "PLANE P2"]) assert.ok(topSaid.includes(s), `backing: "${s}"`);
  // each cheek cut seen from above: the long point past the short point is the maker's own, the angle its own
  const cheeks = set.frames!.roofs[0].drawn!.cheeks;
  assert.deepEqual(viewsOf(set, / (LOW|HIGH) END$/).map((q) => q.v.title), ["HIP MARK 1, LOW END", "HIP MARK 1, HIGH END", "HIP CREEPER MARK 5, HIGH END"]);
  for (const [view, { index, end }] of Object.entries(cheeks)) {
    const c = m.facts.cutting![index], offsets = uniq(c.edge_cuts.filter((e) => e.end === end).map((e) => c.to_each_cut_mm[`${end} ${e.against} long point`] - c.to_each_cut_mm[`${end} ${e.against} short point`]).filter((v) => v > 0.05));
    close(uniq(dimsOf(set, view, true)), offsets, `${c.id} ${end}: long point past short point`);
    near(dimsOf(set, view, false).reduce((a, b) => a + b, 0), 45, `${c.id} ${end}: across its thickness`);
    const written = said(set, view).flatMap((s) => [...s.matchAll(/^(\d+(?:\.\d+)?)° OFF SQUARE/g)].map((x) => Number(x[1])));
    assert.deepEqual([...new Set(written)], [...new Set(c.edge_cuts.filter((e) => e.end === end).map((e) => Math.round(e.off_square_deg * 10) / 10))], `${c.id} ${end}: its angle`);
  }
  // the hip's point at its low end: 22.5 each side of its centre, and at its high end the same, cut into the corner
  // between the crown and the rafter at the ridge's end (each cheek 22.5 * tan(46.5°) = 23.7 long point past short)
  close(dimsOf(set, "H1K1", false), [22.5, 22.5], "the hip's tail point");
  close(dimsOf(set, "H1K2", false), [22.5, 22.5], "the hip's point at its top");
  close(dimsOf(set, "H1K2", true), [22.5 * Math.tan((m.facts.cutting!.find((c) => c.kind === "hip")!.edge_cuts.find((e) => e.end === "high")!.off_square_deg * Math.PI) / 180)], "each cheek at its top");
  // set out from each plane's corner as before, the common at 3000 stands beside the hip's top and is cut to it:
  // square for 13.2, then the cheek
  const old = made({ ...common, kind: "hip", outline: { length: 9000, width: 6000 }, rafters: { size: [140, 45], spacing: 600, set_out: "corner" } }), oldSet = drawn(old);
  passes(oldSet, "rectangle set out from each plane's corner");
  const k = viewsOf(oldSet, /^COMMON RAFTER MARK \d+, HIGH END$/)[0].v.id, common5 = old.facts.cutting!.find((c) => c.id === "P1-r3000")!.edge_cuts[0];
  close(dimsOf(oldSet, k, false), [45 - 35.109 / Math.tan((common5.off_square_deg * Math.PI) / 180), 35.109 / Math.tan((common5.off_square_deg * Math.PI) / 180)].sort((a, b) => a - b), "the common rafter's square part and its cheek", 0.1);
  // F17 fails on a sheet that is wrong, each way: a rafter dropped from the ridge, a cheek sized or angled wrong, a
  // backing bevel that is not the model's, a ridge level that is no ridge's
  const breakIt = (how: (wrong: DrawingSet) => void, re: RegExp) => {
    const wrong = drawn(m);
    how(wrong);
    const f17 = checkFrameSet(wrong).find((c) => c.id === "F17")!;
    assert.ok(!f17.ok && f17.why.some((w) => re.test(w)), `${re}: ${f17.why.join("; ")}`);
    assert.match(plainFailures([f17]), /a hip roof's ridge set-out, cheek cut, backing bevel or ridge level on its sheets isn't the model's/);
  };
  const dimIn = (wrong: DrawingSet, pick: (d: DrawingSet["sheets"][number]["meta"]["dims"][number]) => boolean) => { for (const s of wrong.sheets) { const d = s.meta.dims.find(pick); if (d) return { s, d }; } throw new Error("no such size"); };
  breakIt((w) => { const { s, d } = dimIn(w, (x) => x.chain === "H1R1.lands~running"); s.meta.dims.splice(s.meta.dims.indexOf(d), 1); }, /ridge mark 2's running sizes .* aren't where its rafters land in the model/);
  breakIt((w) => { dimIn(w, (x) => x.view === "H1K2" && hor(x)).d.value += 5; }, /mark 1's cheek cut at its high end is sized 28.7 along its edge, the model measures 23.7/);
  breakIt((w) => { for (const s of w.sheets) for (const p of s.prims) if (p.t === "text" && p.view === "H1K2" && p.s.startsWith("46.5° OFF SQUARE")) p.s = p.s.replace("46.5°", "45°"); }, /mark 1's cheek cut at its high end is written 45° off square, the model measures 46.5°/);
  breakIt((w) => { for (const s of w.sheets) for (const p of s.prims) if (p.t === "text" && p.view === "H1B1" && p.s === "17.4° TO ITS TOP") p.s = "20° TO ITS TOP"; }, /mark 1's planes are written 20°, 20° to its top, the model measures 17.4°, 17.4°/);
  breakIt((w) => { dimIn(w, (x) => x.view === "H1B1" && !hor(x)).d.value = 9; }, /mark 1's bevel is sized 9 down its face, the model measures 7, 7/);
  breakIt((w) => { for (const s of w.sheets) for (const p of s.prims) if (p.t === "text" && p.s === "ITS TOP 4200.9 ABOVE FLOOR") p.s = "ITS TOP 4300 ABOVE FLOOR"; }, /the ridge's top is written as 4300 above the floor, the model has it at 4200.9/);
  breakIt((w) => { dimIn(w, (x) => x.chain === "H1S.levels~running").d.value += 40; }, /level \d+(\.\d+)? on section A isn't the top or the underside of a ridge/);
}

// ---- other roofs: no ridge at all; valleys; a steep roof and a low one in other sizes ----
{
  // a square roof has no ridge: section A keeps its one height, nothing is laid flat as a ridge
  const sq = drawn(made({ ...common, kind: "hip", outline: { length: 6000, width: 6000 }, ridge: undefined, valley: undefined }));
  assert.equal(running(sq, "H1S.levels").length, 0);
  assert.equal(viewsOf(sq, /^RIDGE/).length, 0);
  assert.ok(texts(sq, "roof-section").join(" ").includes("THE MEMBER IT MEETS AT THE TOP IS NOT SHOWN"));
  assert.equal(viewsOf(sq, /^SECTION THROUGH HIP/).length, 1);
  // an L: two ridges, hips and a valley; on the wing the two sides' rafters line up, set out between the ridge's ends
  // from the same end, and only at the valley's end does one side have a rafter the other has not
  const mL = made(poly(narrowL)), L = drawn(mL), drawnL = L.frames!.roofs[0].drawn!;
  assert.equal(Object.keys(drawnL.ridges).length, 2);
  for (const [view, index] of Object.entries(drawnL.ridges)) {
    const id = mL.geom.members[index].id, want = landsOn(mL, id);
    // (the main ridge's rafters land at 11 places, the wing's at 8: 4000 between its ends, its two sides lined up)
    assert.ok(want.stations.length >= 8, id);
    // (drawn from either end: the same places, or the same counted from the other end)
    const got = running(L, `${view}.lands`), other = uniq([...want.stations.map((s) => want.L - s), want.L]);
    const fits = (xs: number[]) => xs.length === got.length && xs.every((v, i) => Math.abs(v - got[i]) < 0.06);
    assert.ok(fits([...want.stations, want.L]) || fits(other), `${id}: ${got.map(mm).join(", ")} on the sheet, ${want.stations.map(mm).join(", ")} in the model`);
  }
  const wing = said(L, Object.keys(drawnL.ridges)[1]).join(" ");
  assert.match(wing, /15 RAFTERS AT 8 PLACES: PLANE P6'S SIDE ONLY AT 22.5; ONE EACH SIDE AT THE REST/);
  assert.match(wing, /LEFT END: VALLEY MARK \d+; HIP MARK \d+/);
  const valley = viewsOf(L, /^SECTION THROUGH VALLEY, MARK \d+$/);
  assert.equal(valley.length, 1);
  const vSaid = said(L, valley[0].v.id).join(" ");
  for (const s of ["THE ROOF PLANES RISE 17.4° EACH SIDE FROM ITS TOP", "ITS TOP EDGES ARE 7 BELOW THEM, SQUARE TO ITS TOP", "17.4° TO ITS TOP"]) assert.ok(vSaid.includes(s), `valley: "${s}"`);
  assert.ok(viewsOf(L, /^(VALLEY|HIP|CRIPPLE) CREEPER MARK \d+, (LOW|HIGH) END$/).length >= 4 && viewsOf(L, /^VALLEY MARK \d+, (LOW|HIGH) END$/).length === 2, "the L's cheek cuts");
  // every cheek view on every roof: the long point past the short point is the maker's own for that member and end
  // (and an L whose outline is turned 30 degrees on the plan and moved: the planes are in the roof's own frame, the parts in the model's)
  const turned = narrowL.map(([x, y]) => [1500 + x * Math.cos(Math.PI / 6) - y * Math.sin(Math.PI / 6), 800 + x * Math.sin(Math.PI / 6) + y * Math.cos(Math.PI / 6)]);
  for (const spec of [poly(narrowL), poly(tee), poly(turned, { tag: "H5" }), { ...common, tag: "H2", pitch: 37.5, kind: "hip", outline: { length: 7300, width: 5100 }, rafters: { size: [190, 35], spacing: 450 }, ridge: { size: [240, 35] }, hip: { size: [240, 42] }, eave_overhang: 300 }, { ...common, tag: "H3", pitch: 12, kind: "hip", outline: { length: 10400, width: 4200 }, rafters: { size: [120, 45], spacing: 900 }, ridge: { size: [140, 45] }, hip: { size: [170, 45] }, eave_overhang: 600 }]) {
    const m = made(spec), set = drawn(m), R = set.frames!.roofs[0], name = `${m.facts.roof} at ${m.geom.r.pitch}`;
    passes(set, name);
    assert.ok(Object.keys(R.drawn!.cheeks).length >= 3, name);
    for (const [view, { index, end }] of Object.entries(R.drawn!.cheeks)) {
      const c = m.facts.cutting![R.members.findIndex((x) => x.index === index)];
      const offsets = uniq(c.edge_cuts.filter((e) => e.end === end).map((e) => c.to_each_cut_mm[`${end} ${e.against} long point`] - c.to_each_cut_mm[`${end} ${e.against} short point`]).filter((v) => v > 0.05));
      close(uniq(dimsOf(set, view, true)), offsets, `${name} ${c.id} ${end}: long point past short point`);
      const written = said(set, view).flatMap((s) => [...s.matchAll(/^(\d+(?:\.\d+)?)° OFF SQUARE/g)].map((x) => Number(x[1])));
      assert.ok(written.length > 0 && written.every((a) => c.edge_cuts.some((e) => e.end === end && Math.abs(Math.round(e.off_square_deg * 10) / 10 - a) < 0.051)), `${name} ${c.id} ${end}: ${written.join(", ")} off square`);
    }
    // each hip's backing bevel by the sine of its own pitch, and its depth plumb the hip's drop, at any pitch and thickness
    for (const [view, index] of Object.entries(R.drawn!.tops)) {
      const c = m.facts.cutting![R.members.findIndex((x) => x.index === index)], theta = (c.pitch_deg * Math.PI) / 180, backing = Math.atan(Math.sin(theta));
      close(dimsOf(set, view, false), [(R.members.find((x) => x.index === index)!.m.size[1] / 2) * Math.tan(backing)], `${name} ${c.id}: bevel down each face`);
      if (c.kind === "hip") near(dimsOf(set, view, false)[0] / Math.cos(theta), c.drop_mm, `${name} ${c.id}: plumb, the hip's drop`, 0.01);
      assert.ok(said(set, view).includes(`${Math.round(((backing * 180) / Math.PI) * 10) / 10}° TO ITS TOP`), `${name} ${c.id}: its angle`);
    }
    // the ridge's top on section A is the ridge solid's
    const built = buildModel(m.payload), tops = m.geom.members.flatMap((x, i) => (x.kind === "ridge" ? [built.parts[i].bbox.max[2]] : []));
    assert.ok(running(set, `${m.facts.roof}S.levels`).some((v) => tops.some((t) => Math.abs(t - m.geom.r.front.z - v) < 0.06)), `${name}: the ridge's top above the plates`);
  }
}

/* ---- a hip roof with no eaves: each tail cut plumb at its heel, so no underside before the birdsmouth ---- */
{
  // (section A used to stand such a rafter on its high end, with the wall under the ridge: A6 and F17 failed)
  const m = made({ ...common, tag: "H7", kind: "hip", outline: { length: 5400, width: 3600 }, pitch: 20, eave_overhang: 0 }), set = drawn(m);
  passes(set, "no eaves");
  const built = buildModel(m.payload), ridge = m.geom.members.findIndex((x) => x.kind === "ridge"), top = built.parts[ridge].bbox.max[2], under = built.parts[ridge].bbox.min[2];
  // its levels are the ridge's own, above plates the section stands on at the rafter's low end
  const levels = running(set, "H7S.levels");
  assert.ok(levels.some((v) => Math.abs(top - 2700 - v) < 0.06) && levels.some((v) => Math.abs(under - 2700 - v) < 0.06), `no eaves: the ridge's top and underside above the plates, ${levels}`);
  near(top - 2700, (1800 - 22.5) * Math.tan((20 * Math.PI) / 180) + 140 / Math.cos((20 * Math.PI) / 180) - 90 * Math.tan((20 * Math.PI) / 180), "no eaves: the ridge's top by hand", 0.01);
  assert.ok(texts(set).some((s) => s.includes(`ITS TOP ${mm(top)} ABOVE FLOOR`)), "no eaves: the ridge's top above the floor is written");
}

/* ---- a big house in three stepped blocks: more inner planes and marks than one sheet holds ---- */
{
  // (its plan goes at 1:200 but not with the table of its inner planes' centres, and its schedule is longer than a
  // sheet: both used to be refused as not fitting on an A3 sheet)
  const big = [[0, 0], [9300, 0], [9300, 4100], [17200, 4100], [17200, 9050], [26500, 9050], [26500, 19400], [14150, 19400], [14150, 14300], [6250, 14300], [6250, 9050], [0, 9050]];
  const m = made(poly(big, { tag: "H9", rafters: { size: [140, 45], spacing: 900 } })), set = drawn(m);
  const names = titles(set);
  assert.deepEqual(names.slice(0, 3), ["ROOF H9 PLAN", "ROOF H9 PLAN SET-OUT", "ROOF H9 SECTION"]);
  assert.deepEqual(names.slice(-2), ["ROOF H9 SCHEDULE 1 OF 2", "ROOF H9 SCHEDULE 2 OF 2"]);
  passes(set, "big stepped house");
  // the plan says where the table is, and the table on the next sheet has every inner plane's centres, the model's own
  const [plan, setOut] = set.sheets;
  assert.equal(plan.meta.scaleText, "1:200");
  assert.equal(setOut.meta.views.length, 0);
  assert.ok(texts(set, "roof-plan").join(" ").includes("AN INNER PLANE'S ARE IN THE TABLE ON THE NEXT SHEET"));
  const cells = setOut.prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES").flatMap((p) => p.s.match(/\d+(?:\.\d+)?/g) ?? []);
  assert.ok(plan.meta.frame!.setOut!.length >= 6, "inner planes in the table");
  for (const q of plan.meta.frame!.setOut!) {
    assert.deepEqual(shownCentres(set, q.plane), centresOf(m, q.plane), `plane ${q.plane}'s centres`);
    for (const c of q.centres) assert.ok(cells.includes(mm(c)), `plane ${q.plane}'s ${c} is written in the table`);
  }
  // the schedule over two sheets: every mark once, each row on its own sheet, the whole roof counted
  const sheds = set.sheets.filter((s) => s.meta.frame?.kind === "roof-schedule"), rows = sheds.flatMap((s) => s.meta.frame!.table!);
  assert.equal(sheds.length, 2);
  assert.equal(new Set(rows.map((r) => r.mark)).size, rows.length);
  assert.equal(rows.length, set.marks.length);
  assert.equal(rows.reduce((n, r) => n + r.qty, 0), m.payload.parts.length);
  assert.equal(sheds[0].meta.schedule!.reduce((n, r) => n + r.qty, 0), m.payload.parts.length);
  assert.ok(texts(set, "roof-schedule").includes("H9 METRES BY SECTION"));
  // each check still fails when its sheet is wrong: a centre gone from the table's sheet, a mark gone from the second schedule sheet
  const wrong = drawn(m), one = mm(wrong.sheets[0].meta.frame!.setOut![0].centres.at(-1)!);
  for (const p of wrong.sheets[1].prims) if (p.t === "text" && p.layer === "TABLES") p.s = p.s.replace(new RegExp(`\\b${one}\\b`, "g"), "–");
  wrong.sheets.at(-1)!.meta.frame!.table!.pop();
  assert.deepEqual(checkFrameSet(wrong).filter((c) => !c.ok && /^F[67]$/.test(c.id)).map((c) => c.id), ["F6", "F7"]);
}
console.log("hip sheets ok");
