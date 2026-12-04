// Frame drawings (frames.ts, frame-checks.ts): one wall with a door and two windows, one seen the other way, one with
// the owner's own stud changes and staggered noggings, and the two made-up test buildings
// (tests/fixtures/wall-drawings) built from their answer keys, put on their slabs and drawn. The sheets and their titles;
// every size on them against the model and against the sizes the test drawings themselves give (their plans' chains);
// every chain adding up; the plan and each elevation agreeing; every mark matching its member table and the 3D viewer's
// part numbers (the cut list's); the PDF (every size and tag as real text) and the DXF; a wall changed after it was
// placed refused; and the plain words for a failed check. Made-up names and sizes throughout.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem } from "../../src/store/items.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { frameWallsOf } from "../../src/brain/shopTools.js";
import { FrameError, makeFrameSet, type FrameWall } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { DimMeta, Text, ViewMeta } from "../../src/shared/drawing/prims.js";
import type { Item, ModelPayload } from "../../src/shared/protocol.js";
import { keyOf, styleFor, wallsFor } from "../fixtures/wall-drawings/keys.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
const input = (model: Model, frames: FrameWall[]) => ({ model: model.payload, frames, title: model.title, number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY" as const, revisions: [{ rev: "P1", date: "03.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample framing job", client: "Sample client", drawn: "AB", date: "03.12.26", materials: { all: "MGP10 pine" } });

/** The page's text, as a PDF reader finds it: every string shown on each page. */
function pdfText(pdf: Uint8Array): string[][] {
  const s = Buffer.from(pdf).toString("latin1"), pages: string[][] = [];
  for (const m of s.matchAll(/<< \/Filter \/FlateDecode \/Length (\d+) >>\nstream\n/g)) {
    const at = m.index! + m[0].length, body = inflateSync(Buffer.from(s.slice(at, at + Number(m[1])), "latin1")).toString("latin1");
    pages.push([...body.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)].map((t) => t[1].replace(/\\([()\\])/g, "$1").replace(/\\(\d{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))));
  }
  return pages;
}
/** A view's sizes: the value written, its two ends in the view's own model units across the page (u) or up it (v). */
function sizes(set: DrawingSet, view: string) {
  const sh = set.sheets.find((s) => s.meta.views.some((v) => v.id === view))!, v = sh.meta.views.find((x) => x.id === view)!;
  const toM = (vm: ViewMeta, p: [number, number]) => [(p[0] - vm.ox) / vm.k, (p[1] - vm.oy) / vm.k];
  return sh.meta.dims.filter((d) => d.view === view).map((d: DimMeta) => {
    const hor = Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6, i = hor ? 0 : 1;
    const [a, b] = [toM(v, d.line[0])[i], toM(v, d.line[1])[i]].map((x) => Math.round(x * 10) / 10);
    return { hor, a: Math.min(a, b), b: Math.max(a, b), value: Math.round(d.value * 10) / 10, chain: d.chain ?? "", across: Math.round(toM(v, d.line[0])[1 - i] * 10) / 10 };
  });
}
/** The chains of a view along one way, each as its values in order. */
const chains = (set: DrawingSet, view: string, hor: boolean) => {
  const by = new Map<string, { a: number; value: number }[]>();
  for (const d of sizes(set, view).filter((x) => x.hor === hor && !x.chain.includes("~running"))) by.set(d.chain, [...(by.get(d.chain) ?? []), d]);
  return [...by.values()].map((ds) => ds.sort((p, q) => p.a - q.a).map((d) => d.value));
};
function filesOf(set: DrawingSet) {
  const pdf = setPdf(set.sheets, { title: "test" }), dxf = setDxf(set);
  const checks = checkFrameSet(set, { pdf, dxf: readDxf(dxf) });
  assert.ok(checks.every((c) => c.ok), summary(checks));
  return { pdf, dxf };
}
/** Every size and tag on each sheet is real text on its page of the PDF. */
function textInPdf(set: DrawingSet, pdf: Uint8Array) {
  const pages = pdfText(pdf);
  assert.equal(pages.length, set.sheets.length);
  set.sheets.forEach((sh, i) => {
    const words = new Set(pages[i]);
    for (const p of sh.prims) if (p.t === "text" && (p.role === "dim" || p.role === "label" || p.role === "balloon")) assert.ok(words.has(p.s), `sheet ${i + 1}: "${p.s}" isn't text in the PDF`);
    for (const t of sh.meta.frame?.tags ?? []) assert.ok(words.has(t), `sheet ${i + 1}: tag ${t} isn't in the PDF`);
  });
}

// ---- one wall: a door and two windows ----
const style = { name: "Sample", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 1200, size: [140, 45], pieces: 2, on: "edge" }, { up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] };
assert.equal((await call("save_wall_style", style)).saved, "Sample");
const one = await call("make_wall_frame", { tag: "W1", title: "Sample wall", length: 6000, height: 2700, style: "Sample", outside: "right", start: { meets: "through" }, end: { meets: "through" }, openings: [{ tag: "WIN01", offset: 600, width: 1500, height: 1200, sill: 900 }, { tag: "D01", offset: 2700, width: 920, height: 2100, sill: 0 }, { tag: "WIN02", offset: 4300, width: 1100, height: 1200, sill: 900 }] });
assert.equal(one.error, undefined, one.error);
const wall = getItem(one.item) as Model;
const fw = frameWallsOf(wall);
assert.ok(!("error" in fw) && fw.walls.length === 1 && fw.walls[0].piece === null);
let set = makeFrameSet(input(wall, (fw as { walls: FrameWall[] }).walls));
// one sheet: the wall seen from outside, its member table and its openings
assert.deepEqual(set.sheets.map((s) => s.meta.title), ["Sample wall – WALL W1 FRAME"]);
const ev = set.sheets[0].meta.views[0];
assert.equal(ev.title, "W1 SEEN FROM OUTSIDE, START ON THE LEFT");
assert.ok([20, 25, 50].includes(ev.scale), `scale 1:${ev.scale}`);
assert.equal(set.sheets[0].meta.fields.scale, `1:${ev.scale}`);
// along the top: each opening from the start and its clear width, the gaps between, to the end; the overall
assert.deepEqual(chains(set, ev.id, true).sort((a, b) => b.length - a.length), [[600, 1500, 600, 920, 680, 1100, 600], [6000]]);
// up the left: the plates and the full studs between them, and the height
assert.deepEqual(chains(set, ev.id, false).sort((a, b) => b.length - a.length), [[45, 2565, 90], [2700]]);
// the levels from the floor, and the stud set-out from its end, as running sizes: each the model's own
const run = sizes(set, ev.id).filter((d) => d.chain.includes("~running"));
assert.deepEqual(run.filter((d) => !d.hor).map((d) => d.value).sort((a, b) => a - b), [900, 1350, 2100]);
// (the studs on the set-out: the common studs and the short ones over and under the openings, by their names)
const centres = wall.payload.parts.filter((p) => p.name === "Stud" || p.name === "Short stud").map((p) => p.at![0] + (p.stock as { size: number[] }).size[0] / 2);
assert.deepEqual(run.filter((d) => d.hor).map((d) => d.value).sort((a, b) => a - b), [...new Set(centres)].sort((a, b) => a - b));
assert.ok(run.filter((d) => d.hor).every((d) => d.a === 0), "every set-out size runs from the start (the set-out end)");
const texts = set.sheets[0].prims.filter((p): p is Text => p.t === "text").map((p) => p.s);
for (const w of ["SET-OUT END", "FLOOR", "900", "SILL WIN01, WIN02", "1350", "NOGGING ROW CENTRE", "2100", "HEAD WIN01, D01, WIN02", "WIN01", "D01", "WIN02", "W1 MEMBERS", "W1 OPENINGS"]) assert.ok(texts.includes(w), `"${w}" on the sheet`);
// the notes: studs and the set-out end, plates, noggings, how each end is made, what width means, the lintels
const notes = set.sheets[0].meta.notes.join(" ");
for (const w of [/STUDS 90 x 45 AT 450 CENTRES, SET OUT FROM THE START \(LEFT ON THIS VIEW\)/, /BOTTOM PLATE 90 x 45, TOP PLATE 2\/90 x 45/, /NOGGINGS 90 x 45, ONE ROW CENTRED AT 1350/, /START \(LEFT\): RUNS THROUGH, 2 STUDS/, /CLEAR HOLE BETWEEN THE JACK STUDS/, /LINTELS: WIN01 2\/190 x 45 ON EDGE, 1590 LONG; D01 2\/140 x 45 ON EDGE, 1010 LONG; WIN02 2\/140 x 45 ON EDGE, 1190 LONG/, /NOT A STRUCTURAL DESIGN OR CERTIFICATION/]) assert.match(notes, w);
// the member table: the wall's marks and counts, each named and sized as the cut list (the viewer's part numbers) has it
const cut = makeCutList(wall.payload, wall.title);
assert.deepEqual(set.sheets[0].meta.frame!.table, cut.rows.map((r) => ({ mark: Number(r.mark), qty: r.quantity })));
for (const r of cut.rows) for (const s of [r.mark, r.name, `${r.width} x ${r.thickness}`, String(r.length), String(r.quantity)]) assert.ok(texts.includes(s), `table cell "${s}" for mark ${r.mark}`);
let files = filesOf(set);
textInPdf(set, files.pdf);
const d1 = readDxf(files.dxf);
assert.ok(d1.layers.includes("DIMS") && d1.entities.filter((e) => e.layer === "OUTLINE").length > 40, "the DXF has the members");
assert.ok(d1.entities.some((e) => e.layer === "DIMS" && e.text === "1500"), "and the sizes as text");
const studIndex = wall.payload.parts.findIndex((p) => p.name === "Stud");
const stud = set.marks.find((m) => m.parts.includes(studIndex))!;
const out = readDxf(partDxf(set, stud.mark)).entities.filter((e) => e.layer === "OUTLINE");
const xs = out.flatMap((e) => e.pts.map((p) => p[0])), ys = out.flatMap((e) => e.pts.map((p) => p[1]));
assert.deepEqual([Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map(Math.round), [2565, 90], "a stud's own DXF is its size");

// a wall with its outside on its left is seen with its start on the right; its set-out from the end runs from there
const mirrored = await call("make_wall_frame", { tag: "W9", title: "Sample wall seen the other way", length: 3600, height: 2400, style: "Sample", set_out_from: "end", outside: "left", top_plates: { count: 1, thickness: 45 }, start: { meets: "free" }, end: { meets: "free" }, openings: [{ tag: "WIN09", offset: 500, width: 900, height: 900, sill: 1000 }] });
assert.equal(mirrored.error, undefined, mirrored.error);
const m9 = getItem(mirrored.item) as Model;
set = makeFrameSet(input(m9, [{ piece: null, params: m9.payload.made_by!.params as Record<string, unknown> }]));
assert.equal(set.sheets[0].meta.views[0].title, "W9 SEEN FROM OUTSIDE, START ON THE RIGHT");
// seen that way the opening is 500 from the right-hand end: its chain reads 2200, 900, 500 from the left
assert.ok(chains(set, set.sheets[0].meta.views[0].id, true).some((c) => c.join() === "2200,900,500"));
const run9 = sizes(set, set.sheets[0].meta.views[0].id).filter((d) => d.chain.includes("~running") && d.hor);
assert.ok(run9.every((d) => d.a === 0), "set out from the end, which is on the left of this view");
assert.match(set.sheets[0].meta.notes.join(" "), /SET OUT FROM THE END \(LEFT ON THIS VIEW\)/);
filesOf(set);

// his own changes: a stud moved 60 toward the end (set out from the end, so 840 from it), one doubled (not on the set-out),
// one added 500 from the end; two staggered nogging rows, double jamb and jack studs, a junction
const own = await call("make_wall_frame", { tag: "W3", title: "Sample wall with changes", length: 5200, height: 2400, style: "Sample", set_out_from: "end", outside: "left", noggings: { heights: [900, 1800], size: [90, 45], staggered: true }, start: { meets: "free" }, end: { meets: "free" }, junctions: [{ at: 3000, wall: "W9" }], openings: [{ tag: "WIN07", offset: 600, width: 1500, height: 1000, sill: 1000, jamb_studs: 2, jack_studs: 2, lintel: { size: [240, 45], pieces: 2, on: "edge" } }], overrides: [{ do: "move", member: "s900", by: 60 }, { do: "double", member: "s1350", side: "start" }, { do: "add", at: 4700 }] });
assert.equal(own.error, undefined, own.error);
const ow = getItem(own.item) as Model;
set = makeFrameSet(input(ow, [{ piece: null, params: ow.payload.made_by!.params as Record<string, unknown> }]));
const ownRun = sizes(set, set.sheets[0].meta.views[0].id).filter((d) => d.chain.includes("~running") && d.hor).map((d) => d.value);
assert.ok(ownRun.includes(840) && ownRun.includes(500) && !ownRun.includes(900) && ownRun.filter((x) => x === 1350).length === 1, `set-out ${ownRun.join(", ")}`);
filesOf(set);

// ---- the two test buildings, from their answer keys, on their slabs ----
const made: Record<string, { set: DrawingSet; model: Model; ms: number; files: ReturnType<typeof filesOf>; fileMs: number }> = {};
for (const s of ["a", "b"] as const) {
  const k = keyOf(s), tag = `Set ${s.toUpperCase()}`;
  await call("save_wall_style", styleFor(k, tag));
  const items: Record<string, string> = {};
  const walls = wallsFor(k, tag, tag);
  for (const w of walls) {
    const { line: _l, ...wi } = w;
    // (Set B's drawings leave D01's lintel out: a made-up size stands in for the owner's answer)
    const r = await call("make_wall_frame", { ...wi, openings: wi.openings.map((o) => (o.lintel ? o : { ...o, lintel: { size: [240, 45], pieces: 2, on: "edge" } })) });
    assert.equal(r.error, undefined, r.error);
    items[w.tag] = r.item;
  }
  const arr = await call("arrange_models", { title: `${tag} on its slab`, base: { length: k.slab.overall_x, width: k.slab.overall_y }, pieces: walls.map((w) => ({ item: items[w.tag], name: w.tag, line: w.line })) });
  assert.equal(arr.error, undefined, arr.error);
  const model = getItem(arr.item) as Model;
  const got = frameWallsOf(model);
  assert.ok(!("error" in got));
  const t0 = performance.now();
  const set = makeFrameSet(input(model, (got as { walls: FrameWall[] }).walls));
  const t1 = performance.now();
  const files = filesOf(set);
  made[s] = { set, model, ms: t1 - t0, files, fileMs: performance.now() - t1 };
  // the plan first (with the sheet list), each wall in the arrangement's order, the member schedule last
  assert.deepEqual(set.sheets.map((x) => x.meta.title.replace(/^.* – /, "")), ["FRAME PLAN AND SHEET LIST", ...k.walls.map((w) => `WALL ${w.tag} FRAME`), "MEMBER SCHEDULE"]);
  const list = set.sheets[0].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES").map((p) => p.s);
  for (const x of set.sheets) assert.ok(list.includes(x.meta.title.replace(/^.* – /, "")) && list.includes(`${x.meta.sheet}/${set.sheets.length}`), `sheet ${x.meta.sheet} in the sheet list`);
  const plan = set.sheets[0].meta.views[0];
  assert.equal(plan.scale, 50, "the plan at 1:50");
  assert.equal(set.sheets[0].meta.fields.scale, "1:50");
  // every wall elevation sees its wall from outside, the start on the side the wall's outside puts it
  for (const w of k.walls) {
    const sh = set.sheets.find((x) => x.meta.frame?.wall === w.tag && x.meta.frame.kind === "elevation")!;
    const v = sh.meta.views[0];
    assert.match(v.title, w.outside_side ? new RegExp(`^${w.tag} SEEN FROM OUTSIDE, START ON THE (LEFT|RIGHT)$`) : new RegExp(`^${w.tag} FRAME, START ON THE (LEFT|RIGHT)$`));
    // its length and height, and each opening from the start and its width, as the key gives them
    const info = set.frames!.walls.find((x) => x.tag === w.tag)!;
    const along = (u: number) => (info.mirror ? w.length - u : u);
    const ops = k.openings.filter((o) => o.wall === w.tag).sort((p, q) => p.offset_from_wall_start - q.offset_from_wall_start);
    const want = [0, w.length, ...ops.flatMap((o) => [o.offset_from_wall_start, o.offset_from_wall_start + o.width])].sort((p, q) => p - q);
    const top = sizes(set, v.id).filter((d) => d.hor && !d.chain.includes("~running") && d.across > w.height);
    const stations = [...new Set(top.flatMap((d) => [along(d.a), along(d.b)]))].sort((p, q) => p - q);
    assert.deepEqual(stations, want, `${tag} ${w.tag}: openings along the top`);
    assert.ok(top.some((d) => d.a === 0 && d.b === w.length && d.value === w.length), `${tag} ${w.tag}: its length`);
    assert.ok(sizes(set, v.id).some((d) => !d.hor && d.value === w.height && d.a === 0), `${tag} ${w.tag}: its height`);
    const levels = sizes(set, v.id).filter((d) => !d.hor && d.chain.includes("~running")).map((d) => d.value);
    for (const o of ops) assert.ok(levels.includes(o.head_height) && (o.sill_height === 0 || levels.includes(o.sill_height)), `${tag} ${o.tag}: its sill and head`);
    assert.ok(levels.includes(k.framing.nogging.centre_height_above_ffl), `${tag} ${w.tag}: the nogging row`);
    // the set-out along the bottom: with none of his own changes, every stud is a whole number of spacings from its end
    const setOut = sizes(set, v.id).filter((d) => d.hor && d.chain.includes("~running")).map((d) => d.value);
    assert.ok(setOut.length && setOut.every((x) => x % w.stud_spacing === 0), `${tag} ${w.tag}: set-out ${setOut.join(", ")}`);
  }
  // the member table on each elevation counts what its wall has, by the arrangement's own part numbers (the viewer's)
  const cut = makeCutList(model.payload, model.title);
  for (const pc of model.payload.arrangement!.pieces) {
    const sh = set.sheets.find((x) => x.meta.frame?.wall === pc.name)!;
    const count = new Map<string, number>();
    for (const id of pc.parts) {
      const i = model.payload.parts.findIndex((p) => p.id === id), r = cut.rows.find((x) => x.parts.includes(i))!;
      count.set(r.mark, (count.get(r.mark) ?? 0) + 1);
    }
    assert.deepEqual(sh.meta.frame!.table, [...count].map(([mark, qty]) => ({ mark: Number(mark), qty })).sort((p, q) => p.mark - q.mark), `${tag} ${pc.name}'s member table`);
  }
  // the schedule: every mark of the walls once, with the cut list's count, name and length
  const sched = set.sheets.at(-1)!;
  assert.deepEqual(sched.meta.schedule!.map((r) => [r.mark, r.qty, r.L]), cut.rows.map((r) => [Number(r.mark), r.quantity, r.length]));
  textInPdf(set, files.pdf);
  const dxf = readDxf(files.dxf);
  assert.ok(files.pdf.length > 25_000 && dxf.entities.length > 1000, `${tag}: the PDF and DXF have the drawing`);
  for (const t of [...k.walls.map((w) => w.tag), ...k.openings.map((o) => o.tag)]) assert.ok(dxf.entities.some((e) => e.type === "TEXT" && e.text === t), `${tag}: ${t} in the DXF`);
}
// The plans' chains (left to right, bottom to top), as the test drawings' own floor plans give them, to the outside
// face of the frame; and Set B's inside wall W7 along its side (2550, 870, 300 from W1) and 4110 from W6's inside face
const planChains = (s: "a" | "b") => {
  const { set } = made[s], v = set.sheets[0].meta.views[0].id;
  return [...chains(set, v, true), ...chains(set, v, false)].map((c) => c.join(" ")).sort();
};
assert.deepEqual(planChains("a"), [[800, 1810, 1190, 920, 1280], [6000], [2095, 1810, 2095], [1395, 1210, 1395], [4000]].map((chain) => chain.join(" ")).sort());
assert.deepEqual(planChains("b"), [[400, 1210, 3790, 2400, 1200], [9000], [2400, 920, 880, 1495, 1810, 1495], [1045, 1810, 1045, 2600], [6500], [1200, 1810, 1890, 1210, 390], [2550, 870, 300], [4110]].map((chain) => chain.join(" ")).sort());
// the plan's tags: every wall and opening of both buildings
for (const s of ["a", "b"] as const) {
  const k = keyOf(s), plan = made[s].set.sheets[0].prims.filter((p): p is Text => p.t === "text").map((p) => p.s);
  for (const t of [...k.walls.map((w) => w.tag), ...k.openings.map((o) => o.tag), "FRONT", "FRAME PLAN"]) assert.ok(plan.includes(t), `Set ${s.toUpperCase()} plan: ${t}`);
}

// A wall changed in its own values but not in the arrangement is refused, in a sentence
const b = made.b.model;
const changed = (got: ReturnType<typeof frameWallsOf>) => (got as { walls: FrameWall[] }).walls.map((f) => (f.piece === "W2" ? { ...f, params: { ...f.params, spacing: 600 } } : f));
assert.throws(() => makeFrameSet(input(b, changed(frameWallsOf(b)))), (e: unknown) => e instanceof FrameError && e.message === "W2 on the base isn't the wall its values make now. Bring it in with change_arrangement refresh, then draw again.");
// and a failed check reads in plain words
assert.equal(plainFailures([{ id: "A6", ok: false, why: ['sheet 3: "450" on "900"'] }, { id: "F4", ok: true, why: [] }, { id: "F1", ok: false, why: [] }]), 'some writing overlaps other writing or a line (sheet 3: "450" on "900"); a size doesn\'t measure what the model has');

const p = (x: ModelPayload) => x.parts.length;
console.log(`frame sheets: one wall ${p(wall.payload)} parts; Set A ${p(made.a.model.payload)} parts, ${made.a.set.sheets.length} sheets in ${Math.round(made.a.ms)} ms, PDF, DXF and checks ${Math.round(made.a.fileMs)} ms; Set B ${p(made.b.model.payload)} parts, ${made.b.set.sheets.length} sheets in ${Math.round(made.b.ms)} ms, PDF, DXF and checks ${Math.round(made.b.fileMs)} ms`);
