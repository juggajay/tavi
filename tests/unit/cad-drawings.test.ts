// Shop drawings from the CAD engine's exact shapes (step 6: src/drawings/exact.ts, src/shared/drawing/exact.ts). The
// door, bookcase, table and round top each make a full set that passes every drawing check, from the engine's own views;
// each part is numbered as the cut list numbers it; a tenoned rail's view shows its tenons and its cut-list length, the
// stile's mortises are dashed where they're hidden; the bookcase side's pin holes are true circles where the model put
// them, set out as rows; the arched apron's arch is a true arc of the engine's radius; the round top's plan is a circle.
// The arrangement keeps only a part's hidden outline (holes and dowels stay on the part's own views). A model without
// the CAD fields is drawn exactly as before and never starts the engine; with the engine not to be had, plain boards
// and one plain sentence. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { shopSet, exactOutlines } from "../../src/drawings/exact.js";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, cadModel, cadViews, stopCadEngine } from "../../src/cad/service.js";
import { type DrawingSet, type SetInput, makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { sheetSvg } from "../../src/shared/drawing/svg.js";
import { VIEWS } from "../../src/shared/drawing/hlr.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, CASES, DOOR, TABLE } from "./cad-fixtures.js";
import { cabinet } from "./cut-fixtures.js";

const input = (model: ModelPayload, title: string): SetInput => ({ model, title, number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" });
const svgs = (set: DrawingSet) => set.sheets.map((s) => sheetSvg(s));
const texts = (set: DrawingSet, sheet?: number) => set.sheets.filter((s) => sheet === undefined || s.meta.sheet === sheet).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const mark = (set: DrawingSet, label: string) => set.marks.find((m) => m.label === label)!;
const sheetOf = (set: DrawingSet, mk: number) => set.sheets.find((s) => s.meta.views.some((v) => v.kind === "part" && (v.mark === mk || v.marks?.includes(mk))))!;
const viewOf = (set: DrawingSet, id: string) => set.sheets.flatMap((s) => s.meta.views).find((v) => v.id === id)!;
const strip = (m: ModelPayload): ModelPayload => ({ ...m, parts: m.parts.map(({ joints: _j, edges: _e, holes: _h, profile: _p, ...p }) => p) });

// A model without the CAD fields: the same sheets and DXF as the plain drawing code makes (byte for byte), and the
// engine never starts.
for (const [name, model] of [["cabinet", cabinet], ["plain door", strip(DOOR)], ["plain bookcase", strip(BOOKCASE)]] as const) {
  const before = makeSet(input(model, name));
  const after = await shopSet(input(model, name));
  assert.deepEqual(svgs(after), svgs(before), `${name}: the same sheets`);
  assert.equal(setDxf(after), setDxf(before), `${name}: the same DXF`);
  assert.equal(after.cad, undefined);
  assert.equal(after.exactNote, undefined);
}
assert.equal(cadEngineState().started, false, "a plain model's drawings never start the engine");

// The four examples: a full set from the engine's views, every check passing (the set's DXF and each part's DXF read
// back too), no view drawn plain.
const sets: Record<string, DrawingSet> = {};
const timing: string[] = [];
for (const [name, model] of [["door", DOOR], ["bookcase", BOOKCASE], ["table", TABLE], ["round top", CASES.round_top]] as const) {
  const t0 = performance.now();
  const set = await shopSet(input(model, name.toUpperCase()));
  timing.push(`${name} ${Math.round(performance.now() - t0)} ms`);
  assert.ok(set.cad, `${name}: drawn from the exact shapes`);
  assert.equal(set.exactNote, undefined);
  assert.deepEqual(set.cad!.plain, [], `${name}: every view from the engine`);
  assert.ok(set.cad!.views > 0);
  const outlines = await exactOutlines(model, set);
  assert.ok(outlines, `${name}: each part's exact outline`);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), [], `${name}: every drawing check passes`);
  sets[name] = set;
}

// One numbering: the parts schedule is the cut list, row for row (number, name, count, sizes), dowels included; every
// number on a sheet is in it.
for (const [name, model] of [["door", DOOR], ["bookcase", BOOKCASE], ["table", TABLE], ["dowels", CASES.dowels]] as const) {
  const set = sets[name] ?? (await shopSet(input(model, name.toUpperCase())));
  const built = await cadModel(model);
  assert.ok(built.ok);
  const cut = makeCutList(model, name, undefined, built.info).rows.map((r) => `${r.mark} ${r.name} ${r.quantity} ${[r.thickness, r.width, r.length].sort((a, b) => a - b).join("x")}`);
  const rows = set.sheets.find((s) => s.meta.schedule)!.meta.schedule!;
  const labels = new Map([...set.marks.map((m) => [m.mark, m.label] as const), ...set.cad!.made.map((g) => [g.mark, g.name] as const)]);
  const sched = rows.map((r) => `${r.mark} ${labels.get(r.mark)} ${r.qty} ${[r.T, r.W, r.L].sort((a, b) => a - b).join("x")}`);
  assert.deepEqual(sched, cut, `${name}: the schedule numbers and sizes are the cut list's`);
  const onSheets = new Set(set.sheets.flatMap((s) => [...s.meta.balloons.map((b) => b.mark), ...s.meta.views.flatMap((v) => [v.mark, ...(v.marks ?? [])])]).filter((m): m is number => m !== undefined));
  for (const m of onSheets) assert.ok(rows.some((r) => r.mark === m), `${name}: part ${m} on a sheet is in the schedule`);
  if (name === "dowels") {
    const made = rows.filter((r) => r.made);
    assert.equal(made.length, 1, "the dowels the joints added: a row of their own");
    assert.equal(made[0].qty, 2);
    assert.deepEqual([made[0].T, made[0].L], [8, 40]);
    // their holes, set out from the end they're in
    const rail = mark(set, "RAIL");
    assert.ok(texts(set, sheetOf(set, rail.mark).meta.sheet).includes("2 DOWEL HOLES Ø8, 20 DEEP"));
    assert.ok(sheetOf(set, rail.mark).meta.dims.some((d) => d.view === `p${rail.mark}` && /-l:z:/.test(d.key) && d.value === 32), "the dowel holes' spacing across the rail's end");
  }
}

// The door: the rail's view shows its tenons, overall the cut-list length (460, not the 380 of its board); the stile's
// mortises are dashed where hidden; joint sizes on the right sheets.
{
  const set = sets.door;
  const rail = mark(set, "BOTTOM RAIL");
  assert.equal(rail.first.L, 460);
  const sh = sheetOf(set, rail.mark);
  const dims = sh.meta.dims.filter((d) => d.view === `p${rail.mark}` || d.view === `p${rail.mark}e`);
  assert.ok(dims.some((d) => d.overall && d.value === 460), "the rail's overall length is 460");
  for (const v of [40, 380, 7, 57]) assert.ok(dims.some((d) => Math.abs(d.value - v) < 1e-6), `the rail's ${v} (tenon length, shoulders, thickness, width)`);
  const railLines = viewOf(set, `p${rail.mark}`).geometry!.lines;
  assert.ok(railLines.chains.some((c) => c.kind === "visible" && c.pts.some((p) => p[0] < 1e-6)), "the tenon reaches the rail's end");
  const stile = mark(set, "STILE");
  const face = viewOf(set, `p${stile.mark}`).geometry!.lines;
  const hidden = face.chains.filter((c) => c.kind === "hidden");
  assert.ok(hidden.length >= 2, "the stile's mortises hidden in its face view");
  const prims = sheetOf(set, stile.mark).prims.filter((p) => p.view === `p${stile.mark}` && p.layer === "HIDDEN");
  assert.ok(prims.length && prims.every((p) => p.t !== "text" && "dash" in p && p.dash), "drawn dashed");
  const st = texts(set, sheetOf(set, stile.mark).meta.sheet);
  assert.ok(st.includes("MORTISE 7 x 44, 40 DEEP") && st.includes("MORTISE 7 x 57, 40 DEEP"), "each mortise's sizes on the stile's sheet");
  assert.ok(texts(set).includes("ROUNDED 2 FRONT LEFT EDGES"), "the rounded edges as a note");
}

// The bookcase: the side's 48 pin holes are true circles where the model put them, set out as two rows; the housings
// and rebate sized in notes; the arrangement's front keeps only outlines hidden, far fewer than the engine sees.
{
  const set = sets.bookcase;
  const side = mark(set, "SIDE");
  const lines = viewOf(set, `p${side.mark}`).geometry!.lines;
  const circles = lines.arcs.filter((a) => a.exact && a.a1 - a.a0 >= 2 * Math.PI - 1e-6 && Math.abs(a.r - 2.5) < 1e-6);
  const holes = circles.filter((a) => a.kind === "visible");
  assert.equal(holes.length, 48, "48 true circles, 5 across");
  assert.equal(circles.filter((a) => a.kind === "hidden").length, 48, "each with its bottom, 10 in, hidden");
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  const along = [...new Set(holes.map((a) => r3(a.c[0])))].sort((a, b) => a - b);
  const across = [...new Set(holes.map((a) => r3(a.c[1])))].sort((a, b) => a - b);
  const want = [...Array.from({ length: 11 }, (_, i) => 224 + 32 * i), ...Array.from({ length: 13 }, (_, i) => 704 + 32 * i)];
  const sortN = (xs: number[]) => [...xs].sort((a, b) => a - b);
  assert.ok(JSON.stringify(along) === JSON.stringify(sortN(want)) || JSON.stringify(along) === JSON.stringify(sortN(want.map((z) => 1200 - z))), `the holes along the side where the model put them: ${along.join(", ")}`);
  assert.ok(JSON.stringify(across) === JSON.stringify([37, 194]) || JSON.stringify(across) === JSON.stringify([56, 213]), `and across it: ${across.join(", ")}`);
  const sh = sheetOf(set, side.mark);
  const t = texts(set, sh.meta.sheet);
  assert.ok(t.includes("48 HOLES Ø5, 10 DEEP, 32 APART"), "the holes' note: how many, how big, how deep, how far apart");
  assert.ok(t.includes("12 @ 32 = 384") && t.includes("10 @ 32 = 320"), "each row set out by its first and last");
  assert.ok(t.includes("REBATE 9 x 9") && t.includes("HOUSING 18 WIDE, 6 DEEP, STOPPED 10 SHORT OF THE FRONT") && t.includes("2 HOUSINGS 18 WIDE, 6 DEEP"), "the rebate and housings sized");
  assert.ok(sh.meta.dims.some((d) => d.view === `p${side.mark}` && d.value === 10 && /:z:/.test(d.key)), "where the stopped housing stops");
  // the arrangement's front: hidden lines only a part's outline where none of it is seen
  const front = set.sheets.flatMap((s) => s.meta.views).find((v) => v.kind === "ga" && v.geometry?.dir?.f.join() === VIEWS.front.f.join())!;
  const hiddenGa = front.geometry!.lines.chains.filter((c) => c.kind === "hidden").length + front.geometry!.lines.arcs.filter((a) => a.kind === "hidden").length;
  const raw = await cadViews(BOOKCASE, [{ key: "raw", f: [...VIEWS.front.f], right: [...VIEWS.front.right], up: [...VIEWS.front.up], parts: BOOKCASE.parts.map((p) => ({ id: p.id })), hidden: true }]);
  assert.ok(raw.ok);
  const rawHidden = raw.views[0].items.filter((it) => it.hidden).length;
  assert.ok(hiddenGa * 10 < rawHidden, `the front's hidden lines: ${hiddenGa}, of ${rawHidden} the engine sees`);
  assert.ok(!front.geometry!.lines.arcs.some((a) => a.kind === "hidden"), "no hidden holes on the arrangement");
}

// The table: the apron's arch a true arc of the engine's radius (on the arrangement and in the set's DXF), its radius
// on the apron's sheet; the legs' mortises sized.
{
  const set = sets.table;
  const arch = set.cad!.finished.parts.flatMap((p) => p?.feats ?? []).find((f) => f.k === "arch");
  assert.ok(arch && arch.k === "arch");
  const front = set.sheets.flatMap((s) => s.meta.views).find((v) => v.kind === "ga" && v.geometry?.dir?.f.join() === VIEWS.front.f.join())!;
  assert.ok(front.geometry!.lines.arcs.some((a) => a.exact && Math.abs(a.r - arch.radius) < 0.01), "the arch is an arc of the engine's radius");
  const dxf = readDxf(setDxf(set));
  assert.ok(dxf.entities.some((e) => e.type === "ARC" && Math.abs((e.r ?? 0) - arch.radius) < 0.05), "a real ARC in the drawing's DXF, full size");
  const apron = mark(set, "ARCHED APRON");
  assert.equal(apron.first.L, 1004, "the apron's cut-list length, tenons and all");
  const at = texts(set, sheetOf(set, apron.mark).meta.sheet);
  assert.ok(at.includes("R 3618.8") && at.some((s) => s.includes("RISE 30")), "the arch's radius and rise on its sheet");
  const leg = texts(set, sheetOf(set, mark(set, "LEG").mark).meta.sheet);
  assert.ok(leg.includes("MORTISE 7 x 64, 37 DEEP") && leg.includes("MORTISE 7 x 64, 32 DEEP"));
}

// The round top: its plan a circle, 1000 across both ways.
{
  const set = sets["round top"];
  const plan = set.sheets.flatMap((s) => s.meta.views).find((v) => v.kind === "ga" && v.geometry?.dir?.f.join() === VIEWS.top.f.join())!;
  assert.ok(plan.geometry!.lines.arcs.some((a) => a.a1 - a.a0 >= 2 * Math.PI - 1e-6 && Math.abs(a.r - 500) < 1e-6), "the plan is a circle");
  assert.equal(set.sheets[0].meta.dims.filter((d) => d.view === plan.id && d.value === 1000).length, 2, "1000 across, both ways");
}

// A29 holds the joint sizes to their sheet: a set with the stile's notes taken off fails it.
{
  const set = sets.door;
  const stile = mark(set, "STILE");
  const sh = sheetOf(set, stile.mark);
  const bare: DrawingSet = { ...set, sheets: set.sheets.map((s) => (s === sh ? { ...s, prims: s.prims.filter((p) => !(p.t === "text" && /MORTISE/.test(p.s))) } : s)) };
  const a29 = checkSet(bare, {}, ["A29"])[0];
  assert.equal(a29.ok, false, "a part's joint sizes missing from its sheet are found");
  assert.ok(a29.why.some((w) => /mortise size/.test(w)));
}
await stopCadEngine();

// The engine not to be had: plain boards, and one plain sentence saying so.
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
{
  const set = await shopSet(input(DOOR, "DOOR"));
  assert.equal(set.cad, undefined);
  assert.ok(set.exactNote?.startsWith(CAD_NOT_INSTALLED), set.exactNote ?? "no note");
  assert.match(set.exactNote!, /plain board/);
  assert.deepEqual(svgs(set), svgs(makeSet(input(DOOR, "DOOR"))), "the plain boards, as drawn before");
}
cadForTests.setPackages();
cadForTests.clearCache();
await stopCadEngine();
// (an arrangement is drawn from the exact shapes too, cad-arranged.test.ts; one that isn't right is refused at the door,
// drawn as plain boards with the sentence why, without starting the engine)
{
  const arranged: ModelPayload = { ...DOOR, arrangement: { pieces: [] } } as unknown as ModelPayload;
  const set = await shopSet(input(arranged, "DOORS"));
  assert.match(set.exactNote ?? "", /^arrangement\.pieces: an arrangement needs one piece at least.* So the shop drawings show each part as a plain board/);
  assert.equal(cadEngineState().started, false);
}

console.log(`Shop drawings from the exact shapes: plain models byte for byte as before, four full sets passing every check (${timing.join(", ")}), one numbering with the cut list, tenons, mortises, pin holes, housings, rebate, dowels and the arch sized on their sheets, the arrangement's hidden lines kept to outlines, a missing engine said plainly.`);
