// Ceiling frame drawings (ceiling-sheets.ts and platform-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): the
// typical ceiling; one with a hanging beam, ties, an opening and battens; an L-shaped one whose joists lap over an
// inside wall; one whose rooms' joists run both ways, set out from the far end; one so big its battens are counted, not
// parts; one made on the walls of an arrangement, turned; and one in awkward sizes. The sheets and their titles; every
// check passing with the PDF and DXF read back; the running sizes, the levels, the spans, the batten rows, the schedule
// and the cutting list each equal to what the model's own parts measure, worked out here from the parts' places and
// sizes (not by the drawing code); a model that no longer matches its values refused; each check failing when its
// sheet is wrong; a ceiling in an arrangement drawn in outline; nothing claiming a size is adequate. Made-up names.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeCeilingFrame, type CeilingMade } from "../../src/workshop/ceiling-frame.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { FrameError, makeFrameSet } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { ownFrames } from "../../src/shared/model3d/drawing-support.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { showModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { ceilingInput } from "./maker-fixtures.js";

const made = (raw: unknown): CeilingMade => {
  const r = makeCeilingFrame(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as CeilingMade;
};
const drawn = (payload: ModelPayload, title = "Sample ceiling") => makeFrameSet({ model: payload, frames: ownFrames(payload), title, number: "SAM-SD-011", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "05.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample ceiling job", client: "Sample client", drawn: "AB", date: "05.12.26", materials: { all: "Sample pine" } });
const titles = (set: DrawingSet) => set.sheets.map((s) => s.meta.title.replace(/^.* – /, ""));
const texts = (set: DrawingSet, sheet?: number) => set.sheets.filter((s) => sheet === undefined || s.meta.sheet === sheet).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const running = (set: DrawingSet, chain: string) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value)).sort((a, b) => a - b);
const sizes = (set: DrawingSet, view: string, hor: boolean) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.view === view && !d.chain?.includes("~running") && (Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6) === hor).map((d) => d.value)).sort((a, b) => a - b);
const close = (a: number[], b: number[], what: string) => {
  assert.equal(a.length, b.length, `${what}: ${a.length} on the sheet (${a.join(", ")}), ${b.length} in the model (${b.join(", ")})`);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.06, `${what}: ${v} on the sheet, ${b[i]} in the model`));
};
const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
function passes(set: DrawingSet, what: string) {
  const checks = checkFrameSet(set, { pdf: setPdf(set.sheets, { title: "test" }), dxf: readDxf(setDxf(set)) });
  assert.ok(checks.every((c) => c.ok), `${what}: ${summary(checks.filter((c) => !c.ok))}`);
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F11", "F12", "F13", "F14", "F15"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  // nothing says or implies a size is adequate; the standing note says whose that is
  const all = texts(set).join(" ");
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(all)?.[0], undefined, what);
  assert.ok(set.sheets.every((s) => /CEILING FRAME SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY\. NOT A STRUCTURAL DESIGN OR CERTIFICATION/.test(texts(set, s.meta.sheet).join(" "))), what);
  // every sheet belongs to the ceiling, every size on a sheet is in millimetres only
  assert.ok(set.sheets.every((s) => s.meta.frame?.ceiling), what);
  assert.equal(/\b\d+(\.\d+)? ?(MM|M|CM|IN|FT)\b/.exec(texts(set).filter((s) => !/MM AT 1:|MILLIMETRES/.test(s)).join(" | "))?.[0], undefined, what);
  return checks;
}
/** A part's low corner and size on the ceiling's own plan (every member is a square-cut box; a ceiling placed on the
 *  walls of an arrangement is turned about its origin, so its parts are turned back here). */
const boxOf = (m: ModelPayload, id: string, site?: { origin: number[]; turn: number }) => {
  const p = m.parts.find((q) => q.id === id)!;
  assert.equal(p.stock.type, "box", id);
  const at = p.at ?? [0, 0, 0], size = (p.stock as { size: number[] }).size;
  if (!site) return { at, size };
  const t = (-site.turn * Math.PI) / 180, dx = at[0] - site.origin[0], dy = at[1] - site.origin[1];
  return { at: [dx * Math.cos(t) - dy * Math.sin(t), dx * Math.sin(t) + dy * Math.cos(t), at[2]], size };
};
const named = (m: ModelPayload, site: { origin: number[]; turn: number } | undefined, ...names: string[]) => m.parts.filter((p) => names.includes(p.name)).map((p) => ({ id: p.id, ...boxOf(m, p.id, site) }));
const mid = (b: { at: number[]; size: number[] }, i: number) => b.at[i] + b.size[i] / 2;
const runs = (b: { size: number[] }) => (b.size[0] >= b.size[1] ? 0 : 1);
/** The cutting list worked out here: the model's parts with one section and one length are one row. */
const cutRows = (m: ModelPayload) => {
  const rows = new Map<string, number>();
  for (const p of m.parts) {
    const s = [...(p.stock as { size: number[] }).size].sort((a, b) => b - a);
    rows.set(s.map((v) => Math.round(v * 10) / 10).join("|"), (rows.get(s.map((v) => Math.round(v * 10) / 10).join("|")) ?? 0) + 1);
  }
  return [...rows].map(([k, n]) => `${k}:${n}`).sort();
};
const listed = (set: DrawingSet) => set.sheets.flatMap((s) => s.meta.frame?.cuts ?? []).map((r) => `${[r.L, r.W, r.T].sort((a, b) => b - a).map((v) => Math.round(v * 10) / 10).join("|")}:${r.qty}`).sort();
const failed = (wrong: DrawingSet) => checkFrameSet(wrong).filter((c) => !c.ok && /^F1[1-5]$/.test(c.id));
/** A sheet's writing changed, as a wrong sheet would have it. */
const rewrite = (set: DrawingSet, from: RegExp, to: string) => { let n = 0; for (const sh of set.sheets) for (const p of sh.prims) if (p.t === "text" && from.test(p.s)) ((p.s = p.s.replace(from, to)), n++); assert.ok(n > 0, `nothing on the sheets matches ${from}`); };

// ---- the typical ceiling: fifteen joists at 450 across a room, on its four walls ----
{
  const t0 = Date.now(), c = made(ceilingInput()), m = c.payload, set = drawn(m);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(ownFrames(m).map((f) => f.kind), ["ceiling"], "a ceiling frame on its own goes on its own sheets");
  assert.deepEqual(titles(set), ["CEILING FRAME C1 JOIST PLAN", "CEILING FRAME C1 SECTIONS", "CEILING FRAME C1 MEMBERS AND CUTTING LIST"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.views.map((v) => v.title)), [["C1 CEILING JOIST PLAN"], ["SECTION A", "SECTION B", "DETAIL AT SECTION A", "DETAIL AT SECTION B"], ["CEILING JOIST, 15 OFF, MARK 1"]]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["ceiling-plan", "ceiling-section", "ceiling-list"]);
  assert.equal(set.sheets[0].meta.views[0].scale, 25, "the plan at 1:25");
  passes(set, "typical");
  // a running size to each joist's centre (each joist's middle as its box has it), then the far face: the last one is
  // the overall size written; nothing runs across the sheet, so nothing is set out up its side
  const joists = named(m, undefined, "Ceiling joist");
  assert.equal(joists.length, 15);
  close(running(set, "C1P1.across"), [...uniq(joists.map((b) => mid(b, 0))), 6000], "joist centres");
  assert.deepEqual(running(set, "C1P1.across").slice(0, 3), [22.5, 450, 900]);
  assert.deepEqual(running(set, "C1P1.up"), []);
  assert.deepEqual(sizes(set, "C1P1", true), [6000]);
  assert.deepEqual(sizes(set, "C1P1", false), [4000]);
  // section A's level is the joists' top above their underside, which is the top of the wall plates; its sizes are
  // from the joist's ends to the centre lines of the two walls it sits on (90 wide plates: 45 in from each end)
  const top = Math.max(...joists.map((b) => b.at[2] + b.size[2])), under = Math.min(...joists.map((b) => b.at[2]));
  close(running(set, "C1SA.levels"), [top - under], "levels");
  assert.deepEqual([under, top - under], [2700, 140]);
  close(sizes(set, "C1SA", true), [45, 45, 3910], "section A spans");
  // the close-ups: the plate's width under the joist's end, the joist's depth
  close(sizes(set, "C1DA", true), [90], "detail A bearing");
  close(sizes(set, "C1DA", false), [140], "detail A depth");
  // laid flat: where a joist crosses the two walls' centre lines, from its end at the set-out corner
  close(running(set, "C1T1.bears"), [45, 3955, 4000], "joist bearings");
  // the schedule and the cutting list: every mark, its count and its length as the maker's facts have them
  const sched = set.sheets[2].meta.schedule!;
  assert.deepEqual(sched.map((r) => [r.mark, r.qty, r.L]), [[1, 15, 4000]]);
  assert.deepEqual(c.facts.lengths.map((q) => [q.count, q.length_mm]), [[15, 4000]]);
  assert.deepEqual(listed(set), cutRows(m));
  assert.deepEqual(set.sheets[2].meta.frame!.cuts!.map((r) => [r.W, r.T, r.L, r.qty, r.marks]), [[140, 45, 4000, 15, [1]]]);
  const said = texts(set).join(" | ");
  for (const s of ["15 JOISTS, THE WALLS UNDER THEM DASHED", "TOP OF WALL PLATES 2700 ABOVE THE FLOOR", "TOP OF JOISTS", "ALONG THE JOIST 450 FROM THE SET-OUT CORNER (MARK 1): THE WALLS", "ACROSS THE JOISTS 45 FROM THE SET-OUT CORNER, OVER THE WALL THEIR", "CEILING JOIST 140 x 45", "WALL PLATE, 90 WIDE", "(NOT A PART OF THE MODEL)", "140 x 45, 4000 LONG, CUT SQUARE AT BOTH ENDS", "SET-OUT END", "C1 CUTTING LIST", "C1 MEMBER SCHEDULE", "C1 METRES BY SECTION", "60.00", "JOIST PLAN"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  assert.ok(/THE SET-OUT CORNER IS THE BOTTOM LEFT CORNER OF THE OUTLINE/.test(said.replace(/ \| /g, " ")), "the set-out corner is said");
  assert.ok(/THE WALLS ARE NOT PARTS OF THE MODEL/.test(said.replace(/ \| /g, " ")), "the walls are said not to be parts");
  // a model that isn't the one its values make is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(m)) as ModelPayload;
  moved.parts[3].at = [moved.parts[3].at![0] + 5, moved.parts[3].at![1], moved.parts[3].at![2]];
  assert.throws(() => drawn(moved), (e) => e instanceof FrameError && /C1's model doesn't match its own values\. Make it again with change_ceiling_frame/.test(e.message));
  // each check fails when its sheet is wrong, one at a time:
  // F11: a count changed in the schedule; a length changed in the cutting list
  let wrong = drawn(m);
  wrong.sheets[2].meta.frame!.table![0].qty += 1;
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  assert.match(plainFailures(failed(wrong)), /a ceiling frame's schedule or cutting list doesn't count or measure what its model has \(C1: its schedule doesn't count what the model has\)/);
  wrong = drawn(m);
  wrong.sheets[2].meta.frame!.cuts![0].L = 3990;
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  // F12: the joists' mark taken off the plan
  wrong = drawn(m);
  wrong.sheets[0].prims = wrong.sheets[0].prims.filter((p) => !(p.t === "text" && p.layer === "BALLOONS" && p.s === "1"));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F12"]);
  assert.match(plainFailures(failed(wrong)), /a member of a ceiling frame isn't marked on its plans \(C1: mark 1 \(CEILING JOIST\) isn't marked on any of its plans\)/);
  // F13: a joist's running size dropped; and a set of running sizes that stops short of the overall size
  wrong = drawn(m);
  wrong.sheets[0].meta.dims.splice(wrong.sheets[0].meta.dims.findIndex((d) => d.chain === "C1P1.across~running" && d.value === 2250), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  wrong = drawn(m);
  wrong.sheets[0].meta.dims.splice(wrong.sheets[0].meta.dims.findIndex((d) => d.chain === "C1P1.across~running" && d.value === 6000), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  assert.ok(failed(wrong)[0].why.some((w) => /the running sizes for its joists and beams that run up the sheet end at 5977\.5, but the frame is 6000 that way/.test(w)), failed(wrong)[0].why.join("; "));
  assert.match(plainFailures(failed(wrong)), /a ceiling frame's running sizes aren't the model's or don't end at its overall size/);
  // F14: the level dropped from section A; and the height of the plates written wrongly
  wrong = drawn(m);
  wrong.sheets[1].meta.dims.splice(wrong.sheets[1].meta.dims.findIndex((d) => d.chain === "C1SA.levels~running" && d.value === 140), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F14"]);
  assert.match(plainFailures(failed(wrong)), /a level on a ceiling frame's sheets isn't the model's \(C1: section A gives no levels\)/);
  wrong = drawn(m);
  rewrite(wrong, /TOP OF WALL PLATES 2700 ABOVE/, "TOP OF WALL PLATES 2710 ABOVE");
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F14"]);
  assert.ok(failed(wrong)[0].why.some((w) => /the joists' underside is written as 2710 above the floor, but the model has it at 2700/.test(w)), failed(wrong)[0].why.join("; "));
}

const c0 = ceilingInput();
const beam = { tag: "HB1", from: [0, 2000], to: [6000, 2000], size: [240, 90] };
const hole = { tag: "M1", at: [4000, 600], length: 600, width: 600, clear_height: 140, trimmer: { size: [140, 45] }, trimming_joist: { size: [140, 45] } };

// ---- a hanging beam with a tie at every joist, an opening, battens under the joists ----
{
  const c = made({ ...c0, tag: "C6", hanging_beams: [{ ...beam, fixing: { kind: "timber_tie", size: [35, 10], length: 200 } }], battens: { size: [70, 35], spacing: 600 }, openings: [hole] }), m = c.payload, set = drawn(m);
  assert.deepEqual(titles(set).slice(0, 3), ["CEILING FRAME C6 JOIST PLAN", "CEILING FRAME C6 BATTEN PLAN", "CEILING FRAME C6 SECTIONS"]);
  assert.deepEqual(set.sheets.slice(0, 3).map((s) => s.meta.frame?.kind), ["ceiling-plan", "ceiling-cover", "ceiling-section"]);
  passes(set, "beam, opening and battens");
  // every joist's centre, the trimming joists' and the tails' among them; the beam's centre up the side
  const joists = named(m, undefined, "Ceiling joist", "Trimming joist"), hb = named(m, undefined, "Hanging beam")[0];
  close(running(set, "C6P1.across"), [...uniq(joists.map((b) => mid(b, 0))), 6000], "joist centres round an opening");
  close(running(set, "C6P1.up"), [mid(hb, 1), 4000], "the beam's centre line");
  // the opening's clear hole, sized both ways from the outline
  assert.deepEqual(sizes(set, "C6P1", true), [600, 1400, 4000, 6000], "the opening's place and size along the sheet");
  assert.deepEqual(sizes(set, "C6P1", false), [600, 600, 2800, 4000], "and up it");
  assert.ok(texts(set, 1).includes("M1"), "the opening is tagged");
  // the battens: a running size to each row's centre, as each batten's box has it, and the same rows in the table
  const battens = named(m, undefined, "Ceiling batten"), rows = uniq(battens.map((b) => mid(b, 1)));
  assert.ok(battens.every((b) => runs(b) === 0) && rows.length === 6);
  close(running(set, "C6P2.rows-up"), [...rows, 4000], "batten rows");
  close(set.sheets[1].meta.frame!.setOut!.find((q) => q.plane === "across")!.centres, rows, "batten rows in the table");
  // the levels: the joists' top and the beam's, above the plates; the battens' underside in words
  const under = Math.min(...joists.map((b) => b.at[2]));
  close(running(set, "C6SA.levels"), [140, hb.at[2] + hb.size[2] - under], "levels with a beam");
  assert.equal(Math.min(...battens.map((b) => b.at[2])), 2665);
  const said = texts(set).join(" | ");
  // The 4050 tails would stand 4027.5-4000=27.5 clear of M1's near trimming joist, under one joist (45): left out.
  // From that trimming joist (3977.5) to the 4500 tails is 522.5, 72.5 over 450; beyond them is the far trimming
  // joist, so only they move, by half (36): spaces 486.5 and 158.5. 13 full commons and edges + 2 tails + 2 = 17.
  assert.deepEqual(c.facts.omitted, ["room1-J-s4050: left out, 27.5 mm clear of trimming joist M1-TJ-near (less than one joist, 45 mm); the space from M1-TJ-near to room1-J-s4500 would be 522.5 mm centre to centre, 72.5 over the stated 450, so room1-J-s4500 moved 36 mm toward M1-TJ-near, sharing it over two spaces because trimming joist M1-TJ-far beyond it is fixed: the spaces there are now 486.5 and 158.5 mm"]);
  assert.deepEqual(joists.filter((b) => /s4500-(near|far)$/.test(b.id)).map((b) => mid(b, 0)), [4464, 4464]);
  for (const s of ["17 JOISTS AND 1 BEAM OVER THEM, THE WALLS UNDER THEM DASHED", "TOP OF HANGING BEAMS", "6 ROWS OF 70 WIDE BATTENS UNDER THE JOISTS, 8 PIECES", "C6 BATTEN ROWS", "600 TO 3600 AT 600 CENTRES (6)", "C6 BATTENS, 35 THICK", "ALONG HANGING BEAM HB1 (MARK 1), 2000 FROM THE SET-OUT CORNER: THE", "HANGING BEAM 240 x 90", "TIMBER TIE"]) assert.ok(said.includes(s), `beam: "${s}" is on the sheets`);
  assert.ok(/THE BATTENS' UNDERSIDE IS 2665 ABOVE THE FLOOR/.test(said.replace(/ \| /g, " ")));
  // laid flat: the beam on the two walls it spans between, a joist under it
  assert.ok(set.sheets.some((s) => s.meta.views.some((v) => /^HANGING BEAM, 1 OFF, MARK 1$/.test(v.title))), "the beam is laid flat");
  assert.deepEqual(listed(set), cutRows(m));
  // F13: a batten row's running size dropped; a row left out of the table
  let wrong = drawn(m);
  wrong.sheets[1].meta.dims.splice(wrong.sheets[1].meta.dims.findIndex((d) => d.chain === "C6P2.rows-up~running" && d.value === 1200), 1);
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F13"]);
  wrong = drawn(m);
  wrong.sheets[1].meta.frame!.setOut![0].centres.pop();
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F13"]);
  // F14: the battens' underside written wrongly
  wrong = drawn(m);
  rewrite(wrong, /UNDERSIDE IS 2665 ABOVE/, "UNDERSIDE IS 2650 ABOVE");
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F14"]);
}

// ---- an L-shaped ceiling whose joists lap 600 over an inside wall ----
{
  const c = made({ ...c0, tag: "C4", outline: { points: [[0, 0], [6000, 0], [6000, 2000], [3000, 2000], [3000, 4000], [0, 4000]] }, internal_walls: [{ tag: "IW1", from: [0, 2000], to: [3000, 2000], width: 90 }], joists: { ...c0.joists, max_length: 2500, joins: { kind: "lap", lap_length: 600 } } }), m = c.payload, set = drawn(m);
  passes(set, "lapped");
  // a piece lapped beside another has no running size of its own: the sizes are to each run's first piece (the maker
  // names the pieces of a run p1, p2: the second lies against the first)
  const joists = named(m, undefined, "Ceiling joist"), first = joists.filter((b) => !/-p2$/.test(b.id));
  assert.ok(joists.length === 23 && first.length === 16);
  close(running(set, "C4P1.across"), [...uniq(first.map((b) => mid(b, 0))), 6000], "one size a run");
  assert.deepEqual(sizes(set, "C4P1", true), [3000, 3000, 6000]);
  assert.deepEqual(sizes(set, "C4P1", false), [2000, 2000, 4000]);
  // the lap as the two pieces' boxes have it: how far they lie beside each other
  const p1 = joists.find((b) => /J-s450-p1$/.test(b.id))!, p2 = joists.find((b) => /J-s450-p2$/.test(b.id))!;
  assert.equal(p1.at[1] + p1.size[1] - p2.at[1], 600);
  assert.deepEqual(c.facts.joins.map((j) => [j.wall, j.kind, j.length_mm]).slice(0, 1), [["IW1", "lap", 600]]);
  const said = texts(set).join(" | ");
  for (const s of ["23 JOISTS, THE WALLS UNDER THEM DASHED (IW1: AN INSIDE WALL)", "7 RUNS LAPPED 600 OVER WALL IW1", "LAPPED 600 OVER IW1", "IW1"]) assert.ok(said.includes(s), `lapped: "${s}" is on the sheets`);
  assert.ok(/A JOIST THAT LIES AGAINST THE SIDE OF ANOTHER \(LAPPED OVER A WALL, OR DOUBLED\) HAS NO RUNNING SIZE OF ITS OWN/.test(texts(set, 1).join(" ")));
  // section A runs over the inside wall: from the joist's end to each wall's centre line
  close(sizes(set, "C4SA", true), [45, 45, 1955, 1955], "section A over the inside wall");
  assert.deepEqual(listed(set), cutRows(m));
  // F15: a lap written that no two joists have; and the model's lap not said at all
  let wrong = drawn(m);
  rewrite(wrong, /LAPPED 600 OVER WALL IW1/, "LAPPED 650 OVER WALL IW1");
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F15"]);
  assert.match(plainFailures(failed(wrong)), /a cut or a join on a ceiling frame's sheets isn't where the model has it \(C4: a lap of 650 is written, but no two joists lie beside each other for that length\)/);
  wrong = drawn(m);
  rewrite(wrong, /LAPPED 600/, "JOINED");
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => /joists lap 600 in the model, which its joist plan doesn't say/.test(w)), failed(wrong)[0].why.join("; "));
  // F13: a lapped piece given a running size of its own
  wrong = drawn(m);
  const d0 = wrong.sheets[0].meta.dims.find((d) => d.chain === "C4P1.across~running" && d.value === 450)!;
  wrong.sheets[0].meta.dims.push({ ...d0, value: 495 });
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F13"]);
}

// ---- joists butted end to end over an inside wall: both pieces are cut by section A and sized with it ----
{
  const c = made({ ...c0, tag: "C5", outline: { length: 7200, width: 4000 }, internal_walls: [{ tag: "IW1", from: [3600, 0], to: [3600, 4000], width: 90 }], joists: { ...c0.joists, direction: "x", joins: { kind: "butt", walls: ["IW1"] } } }), m = c.payload, set = drawn(m);
  passes(set, "butted");
  const joists = named(m, undefined, "Ceiling joist");
  assert.ok(joists.every((b) => b.size[0] === 3600), "every piece is one stock length");
  assert.deepEqual(c.facts.joins.map((j) => [j.wall, j.kind]).slice(0, 1), [["IW1", "butt"]]);
  // from the first piece's end to each wall's centre line, the second piece's far wall too; nothing lies behind the cut
  close(sizes(set, "C5SA", true), [45, 45, 3555, 3555], "section A over the wall the joists butt over");
  const said = texts(set).join(" | ");
  assert.ok(/RUNS BUTTED OVER WALL IW1/.test(said), "the butt join is said under the plan");
  assert.ok(!/A PIECE BEHIND THE ONE CUT/.test(said), "no piece is behind a butted run");
  assert.deepEqual(listed(set), cutRows(m));
}

// ---- rooms whose joists run both ways, set out from the far end: both ways from the one corner ----
{
  const c = made({ ...c0, tag: "C7", internal_walls: [{ tag: "IW1", from: [3000, 0], to: [3000, 4000], width: 90 }, { tag: "IW2", from: [3000, 2000], to: [6000, 2000], width: 90 }], joists: { ...c0.joists, set_out_from: "end" } }), m = c.payload, set = drawn(m);
  passes(set, "rooms");
  const joists = named(m, undefined, "Ceiling joist");
  assert.ok(joists.some((b) => runs(b) === 0) && joists.some((b) => runs(b) === 1), "joists run both ways");
  close(running(set, "C7P1.across"), [...uniq(joists.filter((b) => runs(b) === 1).map((b) => 6000 - mid(b, 0))), 6000], "joists up the sheet, from the right");
  close(running(set, "C7P1.up"), [...uniq(joists.filter((b) => runs(b) === 0).map((b) => 4000 - mid(b, 1))), 4000], "joists across the sheet, from the top");
  assert.ok(/THE SET-OUT CORNER IS THE TOP RIGHT CORNER OF THE OUTLINE/.test(texts(set, 1).join(" ")));
  for (const s of ["IW1", "IW2"]) assert.ok(texts(set, 1).includes(s), `${s} is named on the plan`);
  assert.deepEqual(set.sheets[1].meta.views.map((v) => v.title).slice(0, 2), ["SECTION A", "SECTION B"], "both sections are drawn");
}

// ---- so big its battens are counted, not parts: outlined areas, their rows in the table, listed on their own ----
{
  const c = made({ ...c0, tag: "C11", outline: { length: 20000, width: 18000 }, internal_walls: [{ tag: "IW1", from: [0, 9000], to: [20000, 9000], width: 90 }], joists: { size: [240, 45], spacing: 400 }, battens: { size: [35, 19], spacing: 50 } }), m = c.payload, set = drawn(m);
  assert.ok(!m.parts.some((p) => p.name === "Ceiling batten") && c.geom.batten_family.length === 352, "the battens are counted, not parts");
  passes(set, "counted battens");
  assert.equal(set.sheets[0].meta.views[0].scale, 100);
  const rows = uniq(c.geom.batten_family.map((b) => (b.y0 + b.y1) / 2));
  close(set.sheets[1].meta.frame!.setOut!.find((q) => q.plane === "across")!.centres, rows, "counted batten rows");
  assert.deepEqual(running(set, "C11P2.rows-up"), [], "too close to write a size at each");
  const said = texts(set).join(" | ");
  for (const s of ["352 ROWS OF 35 WIDE BATTENS UNDER THE JOISTS, 352 PIECES", "THE BATTENS ARE COUNTED, NOT PARTS OF THE 3D MODEL", "176 ROWS OF BATTENS RUNNING ACROSS THE SHEET", "150 TO 8900 AT 50 CENTRES (176)", "9100 TO 17850 AT 50 CENTRES (176)", "C11 BATTENS, 19 THICK (COUNTED, NOT IN THE 3D MODEL)", "19820 x 35"]) assert.ok(said.includes(s), `counted: "${s}" is on the sheets`);
  assert.ok(!set.sheets.flatMap((s) => s.meta.schedule ?? []).some((r) => r.T === 19), "counted battens are in no part list");
  const wrong = drawn(m);
  wrong.sheets[1].meta.frame!.setOut![0].centres[5] += 10;
  assert.deepEqual(failed(wrong).map((x) => x.id), ["F13"]);
}

// ---- made on the walls of an arrangement and turned a quarter: drawn square, measured on its own plan ----
{
  const site = { item: "itm_sample", arrangement: "Sample house", origin: [1200, 800], turn: 90, outline: [[0, 0], [6000, 0], [6000, 4000], [0, 4000]], plate_height: 2400, walls: [{ tag: "W1", from: [0, 45], to: [6000, 45], width: 90 }, { tag: "W2", from: [5955, 0], to: [5955, 4000], width: 90 }, { tag: "W3", from: [0, 3955], to: [6000, 3955], width: 90 }, { tag: "W4", from: [45, 0], to: [45, 4000], width: 90 }], internal_walls: [{ tag: "W5", from: [3000, 0], to: [3000, 4000], width: 90 }] };
  const c = made({ tag: "C12", title: "Sample ceiling", site, joists: { ...c0.joists, direction: "x", joins: { kind: "lap", lap_length: 450, walls: ["W5"] } } }), m = c.payload, set = drawn(m);
  passes(set, "on walls, turned");
  const joists = named(m, site, "Ceiling joist");
  assert.ok(joists.length === 20 && m.parts.every((p) => p.rot?.[2] === 90), "every part is turned with the walls");
  close(running(set, "C12P1.up"), [...uniq(joists.filter((b) => /-p1$/.test(b.id)).map((b) => mid(b, 1))), 4000], "joist centres on its own plan");
  close(running(set, "C12SA.levels"), [140], "levels");
  const said = texts(set).join(" | ");
  for (const s of ["TOP OF WALL PLATES 2400 ABOVE THE FLOOR", "10 RUNS LAPPED 450 OVER WALL W5", "LAPPED 450 OVER W5", "W5"]) assert.ok(said.includes(s), `on walls: "${s}" is on the sheets`);
  assert.ok(/CEILING FRAME C12, ON THE WALLS OF SAMPLE HOUSE/.test(said.replace(/ \| /g, " ")));
}

// ---- awkward sizes: halves and quarters of a millimetre are written to one place and still measure the model ----
{
  const c = made({ ...c0, tag: "C8", outline: { length: 5437.5, width: 3312.5 }, plate_height: 2687.5, plate_width: 87.5, joists: { size: [137.5, 42.5], spacing: 412.5, set_out_from: "end" }, battens: { size: [67.5, 32.5], spacing: 437.5, first: 112.5 } }), m = c.payload, set = drawn(m);
  passes(set, "awkward sizes");
  close(running(set, "C8P1.across"), [...uniq(named(m, undefined, "Ceiling joist").map((b) => 5437.5 - mid(b, 0))), 5437.5], "awkward joist centres");
  close(running(set, "C8P2.rows-up"), [...uniq(named(m, undefined, "Ceiling batten").map((b) => mid(b, 1))), 3312.5], "awkward batten rows");
  close(running(set, "C8SA.levels"), [137.5], "awkward level");
  assert.ok(texts(set).includes("5437.5") && texts(set).includes("3312.5") && texts(set).some((s) => s.includes("TOP OF WALL PLATES 2687.5 ABOVE THE FLOOR")) && texts(set).some((s) => s.includes("UNDERSIDE IS 2655 ABOVE THE FLOOR")));
}

// ---- in an arrangement a ceiling frame is an outline on the frame plan, as any piece that is not a wall or a roof ----
{
  const turn = newTurn(), tools = workshopTools({ ...newTurnCtx(), turn });
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
  const style = { name: "Test", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] };
  const wall = makeWallFrame({ tag: "W1", length: 6000, height: 2700, style, start: { meets: "free" }, end: { meets: "free" } });
  assert.ok(!("error" in wall), "error" in wall ? wall.error : "");
  const w = showModel(turn, { title: "Sample wall W1", payload: (wall as { payload: ModelPayload }).payload }), ceiling = showModel(turn, { title: "Sample ceiling", payload: made(c0).payload });
  assert.ok("item" in w && "item" in ceiling);
  const arr = await call("arrange_models", { title: "Sample wall and ceiling", base: { length: 7000, width: 5000 }, pieces: [{ item: w.item.id, name: "W1", at: [0, 0] }, { item: ceiling.item.id, name: "Ceiling", at: [0, 200] }] });
  assert.equal(arr.error, undefined, String(arr.error));
  const out = await makeShopDrawing(turn, { model: arr.item, client: "Sample client", project: "Sample ceiling job", materials: { all: "Sample pine" }, asked: true });
  assert.equal(out.error, undefined, String(out.error));
  assert.deepEqual(out.sheets, ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "MEMBER SCHEDULE"]);
  assert.equal((out as { not_drawn?: string }).not_drawn, "Ceiling is on the plan as an outline only: not a wall frame, so no elevation");
}
console.log("ceiling sheets ok");
