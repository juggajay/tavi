// Roof frame drawings (roof-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): a gable on its own with every
// member he could state, the made-up Set A's four walls with that gable on them, and a skillion. The sheets and their
// titles; every check passing (the shop drawing checks, F1 to F3 on the roof's views, and the roof's own F6 to F8);
// the plan's rafter centres, the schedule's counts and lengths and the angles written, each against the model; the
// frame plan leaving the roof to its own sheets; a changed roof refused until it's brought in; each roof check failing
// when its sheet is wrong; the set issued through make_shop_drawing; and, where the drawings' Python reader is set up,
// every sheet drawn to a picture with no black blobs. Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { makeRoofFrame } from "../../src/workshop/roof-frame.js";
import { frameWallsOf, makeShopDrawing } from "../../src/brain/shopTools.js";
import { FrameError, makeFrameSet, type FrameWall } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { Item } from "../../src/shared/protocol.js";
import { keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";
import { plainOf, roofFor, roofKeyOf } from "../fixtures/wall-drawings/roof-keys.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const input = (model: Model, frames: FrameWall[]) => ({ model: model.payload, frames, title: model.title, number: "SAM-SD-004", revision: "P1", status: "PRELIMINARY" as const, revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample roof job", client: "Sample client", drawn: "AB", date: "04.12.26", materials: { all: "MGP10 pine" } });
const saved = (payload: Model["payload"], title: string) => createItem(turn, { kind: "model", title, payload }) as Model;
const roofModel = (args: Record<string, unknown>, title: string) => {
  const r = makeRoofFrame(args);
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return saved((r as { payload: Model["payload"] }).payload, title);
};
const drawn = (model: Model) => {
  const fw = frameWallsOf(model);
  assert.ok(!("error" in fw), "error" in fw ? fw.error : "");
  return makeFrameSet(input(model, (fw as { walls: FrameWall[] }).walls));
};
/** The page's text, as a PDF reader finds it. */
function pdfText(pdf: Uint8Array): string[][] {
  const s = Buffer.from(pdf).toString("latin1"), pages: string[][] = [];
  for (const m of s.matchAll(/<< \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g)) {
    const at = m.index! + m[0].length, body = inflateSync(Buffer.from(s.slice(at, at + Number(m[1])), "latin1")).toString("latin1");
    pages.push([...body.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((t) => t[1].replace(/\\([()\\])/g, "$1").replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))));
  }
  return pages;
}
function filesOf(set: DrawingSet, what: string) {
  const pdf = setPdf(set.sheets, { title: "test" }), dxf = setDxf(set);
  const checks = checkFrameSet(set, { pdf, dxf: readDxf(dxf) });
  assert.ok(checks.every((c) => c.ok), `${what}: ${summary(checks)}`);
  for (const id of ["F1", "F2", "F3", "F6", "F7", "F8", "A6", "A8", "A9", "A13"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  // every size, label and mark is real text in the PDF
  const pages = pdfText(pdf);
  assert.equal(pages.length, set.sheets.length);
  set.sheets.forEach((sh, i) => {
    const words = new Set(pages[i]);
    for (const p of sh.prims) if (p.t === "text" && (p.role === "dim" || p.role === "label" || p.role === "balloon")) assert.ok(words.has(p.s), `${what} sheet ${i + 1}: "${p.s}" isn't text in the PDF`);
  });
  return { pdf, dxf };
}
const textsOf = (set: DrawingSet, kind: string) => set.sheets.filter((s) => s.meta.frame?.kind === kind).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));

// ---- a gable on its own, every member stated, battens too ----
const rk = roofKeyOf("a");
const gable = roofModel({ ...roofFor(rk), ...plainOf(rk), collar_ties: { size: [90, 45], height: 600, every: 2 }, fascia: { size: [185, 25] }, battens: { size: [70, 35], spacing: 330 } }, "Sample gable roof");
const gs = drawn(gable);
assert.deepEqual(gs.sheets.map((s) => s.meta.title.replace(/^.* – /, "")), ["ROOF R1 PLAN", "ROOF R1 SECTION", "ROOF R1 RAFTERS", "ROOF R1 SCHEDULE"]);
assert.deepEqual([0, 1, 3].map((i) => gs.sheets[i].meta.views.map((v) => v.title)), [["R1 ROOF PLAN"], ["SECTION A", "EAVE DETAIL"], []]);
assert.ok(gs.sheets[2].meta.views.every((v) => /^(END|COMMON|FLY) RAFTER, \d+ OFF, MARK \d+$/.test(v.title)), "each kind of rafter laid flat");
assert.equal(gs.sheets[0].meta.views[0].scale, 50);
assert.deepEqual([...new Set(gs.sheets[1].meta.views.map((v) => v.scale))].sort((a, b) => a - b), [10, 20]);
filesOf(gs, "the gable");
const info = gs.frames!.roofs[0];
// the plan: the rafter centres from the set-out end, as running sizes; the overhangs and the overall along the top
const plan = gs.sheets[0], pv = plan.meta.views[0];
const running = plan.meta.dims.filter((d) => d.chain?.includes("~running")).map((d) => d.value).sort((a, b) => a - b);
assert.deepEqual(running, Array.from({ length: 9 }, (_, i) => 600 * (i + 1)));
const along = plan.meta.dims.filter((d) => d.view === pv.id && !d.chain?.includes("~running") && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6).map((d) => Math.round(d.value * 10) / 10).sort((a, b) => a - b);
assert.deepEqual(along, [300, 300, 6000, 6600]);
const across = plan.meta.dims.filter((d) => d.view === pv.id && Math.abs(d.line[0][0] - d.line[1][0]) < 1e-6).map((d) => Math.round(d.value * 10) / 10).sort((a, b) => a - b);
assert.deepEqual(across, [45, 2452.5, 2452.5, 4950], "tail to the ridge's faces, the ridge, and the overall over the fascias");
const planTexts = textsOf(gs, "roof-plan");
for (const w of ["P1 25° PITCH", "P2 25° PITCH", "SET-OUT END", "FRONT", "R1 ROOF PLAN", "A"]) assert.ok(planTexts.includes(w), `"${w}" on the plan`);
// the section: the run to the ridge's centre each side, the eaves and the frames, the rise, the heights in words
const sec = gs.sheets[1];
const secDims = (view: string) => sec.meta.dims.filter((d) => d.view === view).map((d) => Math.round(d.value * 10) / 10).sort((a, b) => a - b);
assert.deepEqual(secDims(sec.meta.views[0].id), [450, 450, 600, 1034.6, 2000, 2000, 4000, 4950], "the eaves, the frames, the collar ties' height, the rise to the ridge's top, the run each side");
assert.deepEqual(secDims(sec.meta.views[1].id), [42, 90, 112.5], "the birdsmouth's plumb cut, its seat, and the rafter over the plate");
const secTexts = textsOf(gs, "roof-section").join(" | ");
for (const w of ["TOP OF RIDGE 3734.6 ABOVE FLOOR", "TOP OF PLATES 2700 ABOVE FLOOR", "P1 25° PITCH, 466 IN 1000", "SEAT CUT 25°", "PLUMB CUT 65°"]) assert.ok(secTexts.includes(w), `"${w}" on the section`);
// each rafter: its length long point to long point and each cut's place along it, as the maker said them
const raft = gs.sheets[2];
const common = raft.meta.views.find((v) => /^COMMON/.test(v.title))!;
const rDims = raft.meta.dims.filter((d) => d.view === common.id).map((d) => Math.round(d.value * 10) / 10);
const facts = makeRoofFrame(gable.payload.made_by!.params) as { facts: { rafters: { kind: string; overall_mm: number; to_each_cut_mm: Record<string, number> }[] } };
const cf = facts.facts.rafters.find((x) => x.kind === "Common rafter")!;
assert.ok(rDims.includes(cf.overall_mm), `the overall ${cf.overall_mm} on the rafter`);
assert.ok(rDims.includes(cf.to_each_cut_mm["birdsmouth heel"]), "tail to the heel");
assert.ok(rDims.includes(Math.round(90 * Math.cos((25 * Math.PI) / 180) * 10) / 10), "the 90 seat along the rafter");
assert.ok(rDims.includes(140), "its depth");
const raftTexts = textsOf(gs, "roof-rafters").join(" | ");
for (const w of ["65° TO THE EDGE", "(25° OFF SQUARE, 466 IN 1000)", "SEAT CUT 25° TO THE EDGE", "PLUMB CUT 42 DEEP", "2743.7 LONG POINT TO LONG POINT", "OUTRIGGER HOUSINGS"]) assert.ok(raftTexts.includes(w), `"${w}" on the rafters sheet`);
// the schedule: every mark once with the model's count and length (the cut list's), and the metres
const sched = gs.sheets[3];
const cut = makeCutList(gable.payload, gable.title);
assert.deepEqual(sched.meta.frame!.table, cut.rows.map((r) => ({ mark: Number(r.mark), qty: r.quantity })).sort((a, b) => a.mark - b.mark));
assert.deepEqual(sched.meta.schedule!.map((r) => [r.mark, r.qty, r.L]), cut.rows.map((r) => [Number(r.mark), r.quantity, r.length]).sort((a, b) => a[0] - b[0]));
const schedTexts = textsOf(gs, "roof-schedule");
for (const w of ["R1 ROOF MEMBERS", "R1 RAFTER CUTS", "R1 METRES BY SECTION", "COMMON RAFTER", "BATTEN", "COLLAR TIE", "2743.7", "466", "SEAT 90, PLUMB 42"]) assert.ok(schedTexts.includes(w), `"${w}" in the schedule`);
assert.equal(info.centres.length, 9);

// ---- the made-up Set A's four walls with the gable on them: the walls' sheets, then the roof's ----
const k = keyOf("a");
await call("save_wall_style", styleFor(k, "Set A"));
const items: Record<string, string> = {};
for (const { line: _l, ...w } of wallsFor(k, "Set A", "Set A")) items[w.tag] = (await call("make_wall_frame", w)).item;
const arr = await call("arrange_models", { title: "Set A on its slab", base: { length: 6000, width: 4000 }, pieces: wallsFor(k, "Set A", "Set A").map((w) => ({ item: items[w.tag], name: w.tag, line: w.line })) });
const on = await call("make_roof_frame", { ...roofFor(rk), on: arr.item, walls: { eaves: rk.bears_on } });
assert.equal(on.error, undefined, on.error);
const withRoof = getItem(on.on_the_walls.item) as Model;
const as = drawn(withRoof);
const titles = as.sheets.map((s) => s.meta.title.replace(/^.* – /, ""));
assert.deepEqual(titles, ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "WALL W2 FRAME", "WALL W3 FRAME", "WALL W4 FRAME", "MEMBER SCHEDULE", "ROOF R1 PLAN", "ROOF R1 SECTION", "ROOF R1 RAFTERS", "ROOF R1 SCHEDULE"]);
filesOf(as, "Set A with its roof");
const list = as.sheets[0].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES").map((p) => p.s);
for (const t of titles.slice(1)) assert.ok(list.includes(t), `${t} in the sheet list`);
assert.equal(as.frames!.others.length, 0, "the roof isn't an outline on the frame plan");
assert.match(as.sheets[0].meta.notes.join(" "), /THE ROOF \(R1\) IS NOT DRAWN ON THIS PLAN: SEE ITS OWN SHEETS\./);
// the walls' member schedule is the walls' own; the roof's schedule counts the roof, by the arrangement's numbers
const wallMarks = new Set(as.frames!.walls.flatMap((w) => w.members.map((m) => m.mark)));
assert.ok(as.sheets[5].meta.frame!.table!.every((r) => wallMarks.has(r.mark)));
assert.ok(as.frames!.roofs[0].members.every((m) => !wallMarks.has(m.mark)), "roof and wall members have their own marks");

// ---- a skillion ----
const ck = roofKeyOf("c");
const sk = roofModel({ ...roofFor(ck), ...plainOf(ck) }, "Sample store roof");
const ss = drawn(sk);
filesOf(ss, "the skillion");
const skSec = textsOf(ss, "roof-section").join(" | ");
for (const w of ["TOP OF HIGH PLATE 2913 ABOVE FLOOR", "TOP OF LOW PLATE 2400 ABOVE FLOOR", "P1 10° PITCH, 176 IN 1000", "END FRAMING IS NOT SHOWN"]) assert.ok(skSec.includes(w) || ss.sheets[1].meta.notes.join(" ").includes(w), `"${w}" on the skillion's section`);
assert.ok(!ss.sheets[0].meta.notes.join(" ").includes("CEILING JOISTS"), "the plan names only the members it has");

// ---- each roof check fails when its sheet is wrong ----
const failing = (set: DrawingSet, id: string) => checkFrameSet(set).find((c) => c.id === id)!;
const copy = (set: DrawingSet): DrawingSet => ({ ...set, sheets: set.sheets.map((s) => ({ prims: s.prims.map((p) => ({ ...p })), meta: { ...s.meta, dims: [...s.meta.dims], frame: s.meta.frame ? { ...s.meta.frame, table: s.meta.frame.table?.map((r) => ({ ...r })) } : undefined } })) });
const t1 = copy(gs);
t1.sheets[3].meta.frame!.table![0].qty += 1;
assert.match(failing(t1, "F6").why[0], /^R1: its schedule doesn't count what the roof has$/);
const t2 = copy(gs);
t2.sheets[0].meta.dims = t2.sheets[0].meta.dims.filter((d) => !(d.chain?.includes("~running") && Math.abs(d.value - 3000) < 0.01));
assert.match(failing(t2, "F7").why[0], /^R1: the plan's rafter centres/);
const t3 = copy(gs);
const pitchText = t3.sheets[1].prims.findIndex((p) => p.t === "text" && p.s.startsWith("P1 25° PITCH"));
t3.sheets[1].prims[pitchText] = { ...(t3.sheets[1].prims[pitchText] as Text), s: "P1 26° PITCH, 488 IN 1000" };
assert.match(failing(t3, "F8").why.join(" "), /says 26°, but R1's angles are 25°, 65°, 90°/);
assert.match(failing(t3, "F8").why.join(" "), /says 488 in 1000, but R1's is 466/);
assert.equal(plainFailures([failing(t1, "F6"), failing(t2, "F7"), failing(t3, "F8")]).split("; ").map((x) => x.replace(/ \(.*$/, "")).join("; "), "a roof's schedule doesn't count or measure what its model has; a roof's rafter centres on its plan aren't the model's; an angle on a roof's sheets isn't the model's");

// ---- a roof changed but not brought into the arrangement is refused, in a sentence ----
const fw = frameWallsOf(withRoof) as { walls: FrameWall[] };
const stale = fw.walls.map((f) => (f.kind === "roof" ? { ...f, params: { ...f.params, pitch: 30 } } : f));
assert.throws(() => makeFrameSet(input(withRoof, stale)), (e: unknown) => e instanceof FrameError && e.message === "R1 in the arrangement isn't the roof its values make now. Bring it in with change_arrangement refresh, then draw again.");
const changed = await call("change_roof_frame", { item: on.item, changes: [{ action: "set", roof: { pitch: 30 } }] });
assert.equal(changed.error, undefined, changed.error);
assert.equal((frameWallsOf(withRoof) as { error: string }).error, "R1 has been changed since it was put in the arrangement. Bring the change in first (change_arrangement with refresh on R1), then make the drawings again, so they agree with the model.");

// ---- through the tools: issued, its files written; the answer says what was drawn ----
const fresh = await call("change_arrangement", { item: withRoof.id, changes: [{ action: "refresh", piece: "R1" }] });
const issued = await makeShopDrawing(turn, { model: fresh.item, client: "Sample client", project: "Sample roof job", materials: { all: "MGP10 pine" } });
assert.equal(issued.error, undefined, String(issued.error));
assert.match(String(issued.drew), /^10 sheets: the frame plan at 1:50 with the sheet list, 4 walls seen from outside .*; and roof R1's plan with its rafter centres, its section with an eave detail, each kind of rafter laid flat with every cut and angle, and its member schedule$/);
assert.match(String((issued as { checks?: string }).checks), /the roof's schedule counts and lengths, rafter centres and angles are the model's/);
const alone = await makeShopDrawing(turn, { model: on.item, client: "Sample client", project: "Sample roof job", asked: true });
assert.equal(alone.error, undefined, String(alone.error));
assert.deepEqual(alone.sheets, ["ROOF R1 PLAN", "ROOF R1 SECTION", "ROOF R1 RAFTERS", "ROOF R1 SCHEDULE"]);

// ---- pictures, where the drawings' Python reader is set up: every sheet drawn, none a black blob ----
const py = path.join(process.cwd(), ".venv", "Scripts", "python.exe");
if (existsSync(py)) {
  const dir = path.join(process.cwd(), "tests", ".tmp", "roof-sheets");
  mkdirSync(dir, { recursive: true });
  const script = path.join(dir, "draw.py");
  writeFileSync(script, ["import sys, fitz", "d = fitz.open(sys.argv[1])", "for i, p in enumerate(d):", "    pm = p.get_pixmap(dpi=100); pm.save(f'{sys.argv[2]}-{i + 1}.png')", "    s = pm.samples; n = pm.n; step = n * 5", "    dark = sum(1 for j in range(0, len(s), step) if s[j] < 60) / (len(s) / step)", "    print(f'{dark:.4f}')"].join("\n"));
  for (const [name, set] of [["gable", gs], ["set-a-with-roof", as], ["skillion", ss]] as const) {
    const file = path.join(dir, `${name}.pdf`);
    writeFileSync(file, setPdf(set.sheets, { title: name }));
    const dark = execFileSync(py, ["-I", script, file, path.join(dir, name)]).toString().trim().split(/\s+/).map(Number);
    assert.equal(dark.length, set.sheets.length);
    dark.forEach((d, i) => assert.ok(d < 0.08, `${name} sheet ${i + 1} is ${Math.round(d * 100)}% dark: a black blob?`));
    console.log(`${name}: ${set.sheets.length} sheets drawn to ${path.join("tests", ".tmp", "roof-sheets")}, ${dark.map((d) => `${(d * 100).toFixed(1)}%`).join(", ")} dark`);
  }
} else console.log("(no Python here: the roof sheets weren't drawn to pictures)");
console.log(`roof sheets: the gable ${gs.sheets.length} sheets in ${Math.round(gs.ms)} ms, Set A with its roof ${as.sheets.length} in ${Math.round(as.ms)} ms, the skillion ${ss.sheets.length}; every check passed`);
