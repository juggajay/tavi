// Words a maker and a bot must be able to find on a shop drawing set (4 December 2026, from a real lattice set): the
// parts schedule's slat row names the slat schedule's sheet, the cover's index and the sheet's title say a slat schedule
// is there, the tools' answers say what each sheet holds (views and tables), the typical slat says it is the typical one
// and where the others are, a revision's description is never cut mid-word (two lines, then a whole word and "...",
// on frame sheets too), and a bought steel fixing isn't renamed by an "all" material. Made-up frame, lattice and job.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { type Revision, type SetInput, COL_X, FRAME, column, makeSet, materialOf, wholeWords } from "../../src/shared/drawing/sheets.js";
import { checkSet, summary } from "../../src/shared/drawing/checks.js";
import { TH, type Text, textWidth } from "../../src/shared/drawing/prims.js";
import { makeFrameSet, type FrameWall } from "../../src/shared/drawing/frames.js";
import { checkFrameSet } from "../../src/shared/drawing/frame-checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { makeLattice } from "../../src/workshop/lattice.js";
import { makeLatticeModel } from "../../src/workshop/lattice-tools.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { frameWallsOf, makeShopDrawing, previewShopDrawing, shopTools, showShopDrawing } from "../../src/brain/shopTools.js";
import { SHOP_RULES } from "../../src/brain/rules.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { createItem, getItem } from "../../src/store/items.js";
import { stopRenderWorkers } from "../../src/drawings/engine.js";
import type { Item, ModelPart, ModelPayload } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const texts = (s: { prims: { t: string }[] }) => s.prims.filter((p): p is Text => p.t === "text");
const all = (s: ReturnType<typeof makeSet>) => s.sheets.flatMap((sh) => texts(sh).map((t) => t.s));
const passes = (s: ReturnType<typeof makeSet>, what: string) => {
  const cs = checkSet(s).filter((c) => c.id !== "A16");
  assert.ok(cs.every((c) => c.ok), `${what}:\n${summary(cs)}`);
};

// five revisions, four of them too long for one line of the title block's description column
const revisions: Revision[] = [
  { rev: "P1", date: "01.12.26", text: "Preliminary issue", by: "AB" },
  { rev: "P2", date: "02.12.26", text: "Lattice nailed and glued to the rebates all round", by: "AB" },
  { rev: "P3", date: "03.12.26", text: "Rods and screws: material named as steel", by: "AB" },
  { rev: "P4", date: "03.12.26", text: "Slat schedule moved to its own sheet and the typical slat renamed", by: "AB" },
  { rev: "P5", date: "04.12.26", text: "Frame members dressed all round", by: "AB" },
];
const DESC_W = COL_X + 30 + 1.5; // where the description column's words start
const DESC_ROOM = FRAME[2] - 11 - (COL_X + 30) - 2.5;
/** The description lines drawn on a sheet, top down (the column's own heading left out). */
const descLines = (sh: { prims: { t: string }[] }) =>
  texts(sh).filter((t) => t.layer === "TITLE" && Math.abs(t.at[0] - DESC_W) < 1e-6 && t.s !== "DESCRIPTION").sort((a, b) => b.at[1] - a.at[1]).map((t) => t.s);
/** Each revision's lines as the title block sets them (most: 2, or 1 when the notes need the room). */
const expected = (most: number) => revisions.flatMap((r) => wholeWords(r.text.toUpperCase(), TH.note, DESC_ROOM, most));

// 1. whole words: on at most two lines, never cut mid-word; a longer one ends at a whole word with "..."
for (const r of revisions) {
  const s = r.text.toUpperCase(), words = s.split(" ");
  for (const most of [1, 2]) {
    const lines = wholeWords(s, TH.note, DESC_ROOM, most);
    assert.ok(lines.length <= most && lines.every((l) => textWidth(l, TH.note) <= DESC_ROOM), `${s}: ${lines.join(" / ")}`);
    const said = lines.join(" ").replace(/\.\.\.$/, "").split(" ");
    assert.deepEqual(said, words.slice(0, said.length), `whole words, in order: ${lines.join(" / ")}`);
    assert.equal(lines.at(-1)!.endsWith("..."), said.length < words.length, "an ellipsis only where words were left off");
  }
}
assert.deepEqual(wholeWords("LATTICE NAILED AND GLUED", TH.note, DESC_ROOM, 2), ["LATTICE NAILED AND", "GLUED"], "the morning's cut-off description, whole");

// 2. the lattice set: a frame of two halves with a two-layer lattice of separate slats
const O = { w: 1500, h: 1200 }, M = 70, T = 30, R = { w: 30, d: 12 };
function half(tag: string, y0: number, back: boolean): ModelPart[] {
  const W = O.w + 2 * M, H = O.h + 2 * M, ry = back ? 0 : T - R.d;
  const rail = (id: string, name: string, z: number, top: boolean): ModelPart => ({ id, name, material: "pine", grain: "x", stock: { type: "box", size: [W, T, M] }, cuts: [{ type: "box", size: [O.w + 2 * R.w, R.d, R.w], at: [M - R.w, ry, top ? 0 : M - R.w] }], at: [0, y0, z] });
  const stile = (id: string, x: number, left: boolean): ModelPart => ({ id, name: "Side half", material: "pine", grain: "z", stock: { type: "box", size: [M, T, O.h] }, cuts: [{ type: "box", size: [R.w, R.d, O.h], at: [left ? M - R.w : 0, ry, 0] }], at: [x, y0, M] });
  return [rail(`${tag}rb`, "Lower rail half", 0, false), rail(`${tag}rt`, "Upper rail half", H - M, true), stile(`${tag}sl`, 0, true), stile(`${tag}sr`, W - M, false)];
}
const lat = makeLattice({ tag: "L", opening: { width: O.w, height: O.h }, run_in: 28, slat: { width: 25, thickness: 12 }, centres: 50, set_out: "corner_to_corner", layers: 2, at: [M, T - R.d, M] });
if ("error" in lat) assert.fail(lat.error);
const model: ModelPayload = { parts: [...half("F", 0, false), ...half("B", T, true), ...lat.payload.parts] };
const input = (extra: Partial<SetInput> = {}): SetInput => ({ model, title: "Sample lattice screen", number: "SAM-SD-007", revision: "P5", status: "PRELIMINARY", revisions, project: "Sample job", client: "Sample client", drawn: "AB", date: "04.12.26", materials: { all: "Western red cedar" }, ...extra });
const s = makeSet(input());
passes(s, "the lattice set with five long revisions");
const words = all(s);
assert.ok(!words.some((w) => w.includes("\uE000")), "every sheet number is filled in");
// (the slat schedule's sheet, from what each sheet says it holds)
const slatSheets = s.sheets.filter((sh) => sh.meta.tables?.some((t) => t.startsWith("SLAT SCHEDULE")));
assert.equal(slatSheets.length, 1);
const N = slatSheets[0].meta.sheet;
assert.ok(texts(slatSheets[0]).some((t) => t.s === `SLAT SCHEDULE, ${lat.facts.parts} SLATS`), "the slat schedule is on the sheet that says so");
assert.match(slatSheets[0].meta.title, /SLAT SCHEDULE$/, "and the sheet's title names it");
assert.match(slatSheets[0].meta.tables![0], new RegExp(`^SLAT SCHEDULE \\(SLAT 25 X 12: ${lat.facts.parts} SLATS, EACH LENGTH WITH ITS COUNT AND END CUTS\\)$`));
// the parts schedule's slat row: its notes, read down the cell, end with the sheet; "SHEET" and its number on one line
const sched = s.sheets.find((sh) => sh.meta.schedule)!;
assert.ok(sched.meta.tables!.includes("PARTS SCHEDULE"));
const cell = texts(sched).filter((t) => t.layer === "TABLES" && /LENGTHS|CUTS|SCHEDULE|SHEET/.test(t.s) && t.role === "table");
assert.ok(cell.some((t) => t.s.endsWith(`SHEET ${N}`)), cell.map((t) => t.s).join(" / "));
assert.match(cell.map((t) => t.s).join(" "), new RegExp(`LENGTHS AND END CUTS IN THE SLAT SCHEDULE, SHEET ${N}$`));
// the cover sheet's drawing index lists it
assert.ok(s.sheets[0].meta.cover, "seven sheets: a cover sheet");
assert.deepEqual(s.sheets[0].meta.tables, ["DRAWING INDEX"]);
assert.ok(texts(s.sheets[0]).some((t) => t.layer === "TABLES" && t.s === slatSheets[0].meta.title.replace(/^.* – /, "")), "the index row names the slat schedule");
// the typical slat: says so, which one it is, and where the others are; its words clear of everything (A6 above)
const typ = s.sheets.flatMap((sh) => sh.meta.views).find((v) => v.kind === "part" && v.title.startsWith("TYPICAL SLAT 25 X 12 (NO. "))!;
assert.ok(typ, "the typical slat's view");
assert.match(typ.title, /^TYPICAL SLAT 25 X 12 \(NO\. \d+ SHOWN, \d+ REQ'D\)$/);
const under = s.sheets.flatMap((sh) => texts(sh)).filter((t) => t.view === typ.id && t.role === "title").map((t) => t.s);
assert.ok(under.some((t) => /^ENDS CUT [\d.]+° AND [\d.]+° OFF SQUARE$/.test(t)), under.join(" / "));
assert.ok(under.includes(`OTHERS AS SLAT SCHEDULE, SHEET ${N}`), under.join(" / "));
// the revisions on every sheet: whole words, two lines where they need them (the column's notes have room here)
for (const sh of s.sheets) assert.deepEqual(descLines(sh), expected(2), `sheet ${sh.meta.sheet}`);
assert.ok(expected(2).some((l) => l === "LATTICE NAILED AND") && !words.some((w) => /\bGLUE$|\bMATE$/.test(w)), "nothing cut mid-word");

// 3. no room for two-line descriptions under a long list of notes: one line each, still whole words, and the notes
//    clear of the revisions; kept at two lines when the sheet can move its materials key out instead (shorten false)
const note = "ALL EXPOSED EDGES TO BE EASED TO A 2 MM RADIUS UNLESS SHOWN OTHERWISE ON THE PART VIEWS.";
const col = (n: number, shorten: boolean) => column({ notes: Array(n).fill(note), legend: [], abbrev: [], materials: [], grain: false }, input(), 2, 7, "PARTS", "1:5", shorten);
const n = Array.from({ length: 40 }, (_, i) => i + 1).find((k) => !col(k, false).fits && col(k, true).fits);
assert.ok(n, "a list of notes that only fits beside one-line revisions");
const short = col(n, true);
assert.deepEqual(descLines(short), expected(1));
// (a note's lines start 9 in from the column's edge; the revisions' top rule is 3.1 above their heading's top)
const lowest = Math.min(...texts(short).filter((t) => Math.abs(t.at[0] - (COL_X + 9)) < 1e-6).map((t) => t.at[1] - t.h));
const heading = texts(short).find((t) => t.s === "REVISIONS")!;
assert.ok(lowest > heading.at[1] + 3.1, `the notes (down to ${lowest.toFixed(1)}) stay above the revisions (${(heading.at[1] + 3.1).toFixed(1)})`);
assert.deepEqual(descLines(col(n, false)), expected(2), "two lines kept when shortening isn't allowed");

// 4. a frame sheet shares the title block: the same whole-word descriptions, and its checks pass
const turn = newTurn();
const tools = workshopTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
await call("save_wall_style", { name: "Sample", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] });
const made = await call("make_wall_frame", { tag: "W1", title: "Sample wall", length: 3600, height: 2400, style: "Sample", outside: "right", start: { meets: "free" }, end: { meets: "free" }, openings: [{ tag: "WIN01", offset: 900, width: 1200, height: 1200, sill: 900 }] });
assert.equal(made.error, undefined, made.error);
const wall = getItem(made.item) as Model, fw = frameWallsOf(wall) as { walls: FrameWall[] };
const frames = makeFrameSet({ ...input({ model: wall.payload, title: "Sample wall", materials: { all: "MGP10 pine" } }), frames: fw.walls });
const fchecks = checkFrameSet(frames, { pdf: setPdf(frames.sheets, { title: "T", subject: "T" }), dxf: readDxf(setDxf(frames)) });
assert.ok(fchecks.every((c) => c.ok), summary(fchecks));
for (const sh of frames.sheets) assert.deepEqual(descLines(sh), expected(2), `frame sheet ${sh.meta.sheet}`);

// 5. an "all" material is the timber: a steel part keeps steel unless an entry names it, its kind, or the all is a metal
const rod = { label: "ROD", name: "Rod", material: "steel" as const }, board = { label: "FRONT BOARD", name: "Front board", material: "pine" as const };
assert.equal(materialOf({ all: "Western red cedar" }, rod), "STEEL");
assert.equal(materialOf({ all: "Western red cedar" }, board), "WESTERN RED CEDAR");
assert.equal(materialOf({ all: "Western red cedar", rod: "M12 galvanised rod" }, rod), "M12 GALVANISED ROD");
assert.equal(materialOf({ all: "Western red cedar", steel: "Hot dip galvanised" }, rod), "HOT DIP GALVANISED");
assert.equal(materialOf({ all: "316 stainless steel" }, rod), "316 STAINLESS STEEL");
assert.equal(materialOf(undefined, rod), "TBC");
const hole = { type: "cyl" as const, r: 6, h: 35, axis: "y" as const, at: [150, 0, 45] as [number, number, number] };
const rodded = makeSet({ ...input(), revisions: revisions.slice(0, 1), revision: "P1", model: { parts: [
  { id: "a", name: "Front board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 0, 0] },
  { id: "b", name: "Back board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 35, 0] },
  { id: "r", name: "Rod", material: "steel", stock: { type: "cyl", r: 6, h: 70, axis: "y", at: [0, 0, 0] }, at: [150, 0, 45] },
] } });
const rows = rodded.sheets.find((sh) => sh.meta.schedule)!.meta.schedule!;
assert.deepEqual(rows.map((r) => r.material).sort(), ["STEEL", "WESTERN RED CEDAR"], "the boards are cedar, the rod steel");

// 6. the tools' answers say what each sheet holds; the rules say to check them before calling something missing
assert.match(SHOP_RULES, /Before you say something isn't in a set .*on_each_sheet: its views and tables\) or look at that sheet/s);
const reader = existsSync(path.join(process.cwd(), ".venv", "Scripts", "python.exe"));
try {
  // (the lattice put into a model of its frame by the maker, as a bot does it: the same parts as the set above)
  const frameItem = createItem(turn, { kind: "model", title: "Sample lattice screen", payload: { parts: [...half("F", 0, false), ...half("B", T, true)] } });
  const into = makeLatticeModel(turn, { tag: "L", opening: { width: O.w, height: O.h }, run_in: 28, slat: { width: 25, thickness: 12 }, centres: 50, set_out: "corner_to_corner", layers: 2, at: [M, T - R.d, M], into: frameItem.id });
  assert.equal((getItem(into.item) as Model).payload.parts.length, model.parts.length);
  const r = await makeShopDrawing(turn, { model: into.item, project: "Sample job", client: "Sample client", materials: { all: "Western red cedar" }, finish: "Oiled", asked: true });
  assert.ok(!(r as { error?: string }).error, JSON.stringify(r));
  const answer = r as { number: string; sheets: string[]; on_each_sheet: string[]; drew: string };
  assert.equal(answer.on_each_sheet.length, answer.sheets.length, "the sheets' titles stay, with what each holds beside them");
  const at = answer.on_each_sheet.find((x) => /Tables: .*slat schedule \(slat 25 x 12/.test(x))!;
  assert.ok(at, answer.on_each_sheet.join("\n"));
  const sheetNo = Number(at.split(":")[0]);
  assert.match(at, /Views: .*s1 slat 25 x 12, two layers/i);
  assert.ok(answer.on_each_sheet.some((x) => /Tables: .*parts schedule/.test(x)) && answer.on_each_sheet.some((x) => /Tables: .*joint schedule/.test(x)));
  assert.ok(answer.on_each_sheet.some((x) => /typical slat 25 x 12 \(no\. \d+ shown/.test(x)), "the typical slat's view by its title");
  assert.match(answer.drew, new RegExp(`the slat schedule with every slat's length and end cuts \\(sheet ${sheetNo}\\)`));
  const shown = showShopDrawing(turn, { query: answer.number }) as { on_each_sheet: string[] };
  assert.deepEqual(shown.on_each_sheet, answer.on_each_sheet, "show_shop_drawing says the same from what was kept");
  const preview = await previewShopDrawing(turn, { drawing: answer.number, sheets: [] });
  assert.ok(!("error" in preview));
  if (!("error" in preview)) assert.ok(preview.tables.some((t) => t.startsWith(`sheet ${sheetNo}: slat schedule`)), preview.tables.join("; "));
  if (!reader) console.log("(no Python here: look_at_drawing's pictures and words weren't tried)");
  else {
    const ctx = { ...newTurnCtx(), turn };
    const look = (await shopTools(ctx).find((t) => t.name === "look_at_drawing")!.handler({ drawing: answer.number, sheets: [sheetNo] }, {})) as { content: { type: string; text?: string }[] };
    assert.match(look.content[0].text!, /Tables: SLAT SCHEDULE \(SLAT 25 X 12/);
  }
  console.log(`sheet words: slat schedule on sheet ${N} named in the parts schedule, the index, the typical slat and the answers; revisions whole-worded on piece and frame sheets (one line each under ${n} notes); steel kept steel`);
} finally {
  stopRenderWorkers();
}
