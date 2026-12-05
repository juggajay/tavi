// Floor frame drawings (floor-sheets.ts and platform-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): the
// typical floor, one with joined bearers and sheet flooring, one with an opening, an L-shaped one, one whose bearers run
// the other way with marked stumps and board flooring set out from the far end, and one in awkward sizes. The sheets and
// their titles; every check passing with the PDF and DXF read back; the running sizes, the levels, the spans, the
// schedule and the cutting list each equal to what the model's own parts measure, worked out here from the parts'
// places and sizes (not by the drawing code); a model that no longer matches its values refused; each floor check
// failing when its sheet is wrong; nothing on a sheet claiming a size is adequate. Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeFloorFrame, type FloorMade } from "../../src/workshop/floor-frame.js";
import { FrameError, makeFrameSet } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { ownFrames } from "../../src/shared/model3d/drawing-support.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { floorInput } from "./maker-fixtures.js";

const made = (raw: unknown): FloorMade => {
  const r = makeFloorFrame(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as FloorMade;
};
const drawn = (payload: ModelPayload, title = "Sample floor") => makeFrameSet({ model: payload, frames: ownFrames(payload), title, number: "SAM-SD-009", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "05.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample floor job", client: "Sample client", drawn: "AB", date: "05.12.26", materials: { all: "Sample pine" } });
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
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F11", "F12", "F13", "F14"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  // nothing says or implies a size is adequate; the standing note says whose that is
  const all = texts(set).join(" ");
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(all)?.[0], undefined, what);
  assert.ok(set.sheets.every((s) => /FLOOR FRAME SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY\. NOT A STRUCTURAL DESIGN OR CERTIFICATION/.test(texts(set, s.meta.sheet).join(" "))), what);
  // every sheet belongs to the floor, every size on a sheet is in millimetres only
  assert.ok(set.sheets.every((s) => s.meta.frame?.floor), what);
  assert.equal(/\b\d+(\.\d+)? ?(MM|M|CM|IN|FT)\b/.exec(texts(set).filter((s) => !/MM AT 1:|MILLIMETRES/.test(s)).join(" | "))?.[0], undefined, what);
  return checks;
}
/** A part's low corner and size, as the model has them (every member of a floor frame is a square-cut box). */
const boxOf = (m: ModelPayload, id: string) => {
  const p = m.parts.find((q) => q.id === id)!;
  assert.equal(p.stock.type, "box", id);
  return { at: p.at ?? [0, 0, 0], size: (p.stock as { size: number[] }).size };
};
const named = (m: ModelPayload, ...names: string[]) => m.parts.filter((p) => names.includes(p.name)).map((p) => boxOf(m, p.id));
const mid = (b: { at: number[]; size: number[] }, i: number) => b.at[i] + b.size[i] / 2;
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

// ---- the typical floor: three bearers on nine stumps, joists at 450, a rim and end joists ----
{
  const t0 = Date.now(), fl = made(floorInput()), m = fl.payload, set = drawn(m);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(ownFrames(m).map((f) => f.kind), ["floor"], "a floor frame on its own goes on its own sheets");
  assert.deepEqual(titles(set), ["FLOOR FRAME F1 STUMPS AND BEARERS PLAN", "FLOOR FRAME F1 JOIST PLAN", "FLOOR FRAME F1 SECTIONS", "FLOOR FRAME F1 MEMBERS LAID FLAT", "FLOOR FRAME F1 CUTTING LIST AND SCHEDULE"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.views.map((v) => v.title)), [["F1 STUMPS AND BEARERS PLAN"], ["F1 JOIST PLAN"], ["SECTION A", "SECTION B", "DETAIL AT SECTION A", "DETAIL AT SECTION B"], ["BEARER, 3 OFF, MARK 1", "END JOIST AND JOIST, 15 OFF, MARKS 3 AND 4"], []]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["floor-plan", "floor-plan", "floor-section", "floor-members", "floor-list"]);
  assert.deepEqual(set.sheets.slice(0, 2).map((s) => s.meta.views[0].scale), [25, 25], "both plans at 1:25");
  passes(set, "typical");
  // the stump grid: a running size to each line of stumps along the bearers, then to the frame's far face; and to each
  // bearer's centre line across them: each stump's and bearer's middle as its box has it
  const stumps = named(m, "stump"), bearers = named(m, "bearer"), joists = named(m, "joist", "end joist");
  assert.equal(stumps.length, 9);
  close(running(set, "F1P1.cols"), [...uniq(stumps.map((b) => mid(b, 0))), 6000], "stump lines");
  close(running(set, "F1P1.rows"), [...uniq(bearers.map((b) => mid(b, 1))), 4000], "bearer lines");
  assert.deepEqual(running(set, "F1P1.cols"), [100, 3000, 5900, 6000]);
  // the joists: a running size to each joist's centre, then the far face: the last one is the overall size written
  assert.equal(joists.length, 15);
  close(running(set, "F1P2.joists"), [...uniq(joists.map((b) => mid(b, 0))), 6000], "joist centres");
  assert.deepEqual(sizes(set, "F1P2", true), [6000]);
  assert.deepEqual(sizes(set, "F1P2", false), [4000]);
  // section A's levels are the tops of the stumps, the bearers and the joists; its sizes are between stump centres
  const top = (b: { at: number[]; size: number[] }) => b.at[2] + b.size[2];
  close(running(set, "F1SA.levels"), uniq([...stumps, ...bearers, ...joists].map(top)), "levels");
  assert.deepEqual(running(set, "F1SA.levels"), [670, 860, 1000]);
  const row = stumps.filter((b) => Math.abs(mid(b, 1) - 100) < 0.05).map((b) => mid(b, 0)).sort((a, b) => a - b);
  close(sizes(set, "F1SA", true), [row[0], ...row.slice(1).map((x, i) => x - row[i]), 6000 - row.at(-1)!].sort((a, b) => a - b), "section A spans");
  // section B runs along the first full joist: from its end to each bearer's centre line, to its other end
  const j = boxOf(m, "j450"), lines = uniq(bearers.map((b) => mid(b, 1)));
  close(sizes(set, "F1SB", true), [lines[0] - j.at[1], ...lines.slice(1).map((y, i) => y - lines[i]), j.at[1] + j.size[1] - lines.at(-1)!].sort((a, b) => a - b), "section B spans");
  // the close-ups: the bearer's and the joist's depth; the rim, the gap to the bearer and the bearer's width
  close(sizes(set, "F1DA", false), [140, 190], "detail A depths");
  close(sizes(set, "F1DB", true), [10, 45, 90], "detail B bearing");
  // laid flat: where a bearer sits on its stumps and a joist on its bearers, from its end at the set-out corner
  close(running(set, "F1T1.bears"), [100, 3000, 5900, 6000], "bearer bearings");
  close(running(set, "F1T2.bears"), [...lines.map((y) => y - j.at[1]), j.size[1]], "joist bearings");
  // the schedule: every mark, its count and its length as the maker's facts have each member
  const sched = set.sheets[4].meta.schedule!;
  assert.deepEqual(sched.map((r) => [r.mark, r.qty]), set.marks.map((mk) => [mk.mark, mk.parts.length]));
  assert.equal(sched.reduce((n, r) => n + r.qty, 0), m.parts.length);
  for (const r of sched) for (const i of set.marks.find((mk) => mk.mark === r.mark)!.parts) assert.ok(Math.abs(fl.facts.members.find((q) => q.id === m.parts[i].id)!.length_mm - r.L) < 0.06, `${m.parts[i].id}'s length`);
  // the cutting list: alike pieces together whatever they are called (the 13 joists and 2 end joists are one row)
  assert.deepEqual(listed(set), cutRows(m));
  assert.deepEqual(set.sheets[4].meta.frame!.cuts!.map((r) => [r.W, r.T, r.L, r.qty, r.marks]), [[190, 90, 6000, 3, [1]], [100, 100, 670, 9, [5]], [140, 45, 6000, 2, [2]], [140, 45, 3910, 15, [3, 4]]]);
  const said = texts(set).join(" | ");
  for (const s of ["3 x 3 GRID, 9 STUMPS", "GROUND", "TOP OF STUMPS", "TOP OF BEARERS", "TOP OF JOISTS", "ALONG THE BEARER LINE 100 FROM THE SET-OUT CORNER:", "ALONG THE JOIST 450 FROM THE SET-OUT CORNER (MARK 4):", "BEARER 190 x 90", "STUMP 100 x 100", "RIM 140 x 45", "190 x 90, 6000 LONG, CUT SQUARE AT BOTH ENDS", "BELOW: TO THE CENTRE OF EACH OF THE STUMPS IT SITS ON", "SET-OUT END", "F1 CUTTING LIST", "END JOIST (2), JOIST (13)", "F1 MEMBER SCHEDULE", "F1 METRES BY SECTION", "70.65"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  assert.ok(/THE SET-OUT CORNER IS THE BOTTOM LEFT CORNER OF THE FRAME/.test(said.replace(/ \| /g, " ")), "the set-out corner is said");
  // a model that isn't the one its values make is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(m)) as ModelPayload;
  moved.parts[3].at = [moved.parts[3].at![0] + 5, moved.parts[3].at![1], moved.parts[3].at![2]];
  assert.throws(() => drawn(moved), (e) => e instanceof FrameError && /F1's model doesn't match its own values\. Make it again with change_floor_frame/.test(e.message));
  // each floor check fails when its sheet is wrong, one at a time:
  const failed = (wrong: DrawingSet) => checkFrameSet(wrong).filter((c) => !c.ok && /^F1[1-4]$/.test(c.id));
  // F11: a count changed in the schedule; a mark left out of the cutting list
  let wrong = drawn(m);
  wrong.sheets[4].meta.frame!.table![0].qty += 1;
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  assert.match(plainFailures(failed(wrong)), /schedule or cutting list doesn't count or measure what its model has \(F1: its schedule doesn't count what the model has\)/);
  wrong = drawn(m);
  wrong.sheets[4].meta.frame!.cuts![3].marks = [4];
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  assert.ok(failed(wrong)[0].why.some((w) => /mark 3 isn't in its cutting list/.test(w)), failed(wrong)[0].why.join("; "));
  // F12: a member's mark taken off the plan
  wrong = drawn(m);
  wrong.sheets[1].prims = wrong.sheets[1].prims.filter((p) => !(p.t === "text" && p.layer === "BALLOONS" && p.s === "4"));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F12"]);
  assert.match(plainFailures(failed(wrong)), /a member of a floor frame or deck isn't marked on its plans \(F1: mark 4 \(JOIST\) isn't marked on any of its plans\)/);
  // F13: a joist's running size dropped; and a set of running sizes that stops short of the overall size
  wrong = drawn(m);
  wrong.sheets[1].meta.dims.splice(wrong.sheets[1].meta.dims.findIndex((d) => d.chain === "F1P2.joists~running" && d.value === 2250), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  wrong = drawn(m);
  wrong.sheets[0].meta.dims.splice(wrong.sheets[0].meta.dims.findIndex((d) => d.chain === "F1P1.cols~running" && d.value === 6000), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  assert.ok(failed(wrong)[0].why.some((w) => /the running sizes for its lines of stumps end at 5900, but the frame is 6000 that way/.test(w)), failed(wrong)[0].why.join("; "));
  // F14: a level dropped from section A
  wrong = drawn(m);
  wrong.sheets[2].meta.dims.splice(wrong.sheets[2].meta.dims.findIndex((d) => d.chain === "F1SA.levels~running" && d.value === 860), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F14"]);
  assert.match(plainFailures(failed(wrong)), /a level on a floor frame's or deck's section isn't the model's \(F1: the top of its bearers \(860\) isn't among section A's levels\)/);
}

const base = { tag: "F2", outline: { length: 6000, width: 4000 }, floor_height: 1000, bearer_direction: "x", supports: { grid: { lines: [100, 3000, 5900] }, size: [100, 100], height: 670 }, bearers: { size: [190, 90], grid: { lines: [100, 2000, 3900] }, ends: "outline", stock_length: 6000 }, joists: { size: [140, 45], spacing: 450, set_out_from: "start", ends: "outline" }, end_joists: { size: [140, 45] }, rim: { size: [140, 45] }, blocking: { size: [140, 45], rows: [1000] }, material: "pine" };

// ---- bearers joined over the middle stumps, a row of blocking, sheet flooring ----
{
  const fl = made({ ...base, bearers: { ...base.bearers, stock_length: 3600, joins: [100, 2000, 3900].map((line) => ({ line, at: [3000] })) }, floor_height: 1018, joists: { ...base.joists, spacing: 600 }, flooring: { kind: "sheets", size: [2400, 1200], thickness: 18, joints: [2400, 4800], edge: "tongue_groove" } }), m = fl.payload, set = drawn(m);
  assert.deepEqual(titles(set).slice(0, 4), ["FLOOR FRAME F2 STUMPS AND BEARERS PLAN", "FLOOR FRAME F2 JOIST PLAN", "FLOOR FRAME F2 FLOORING PLAN", "FLOOR FRAME F2 SECTIONS"]);
  passes(set, "joined");
  // the blocking row's centre, then the far face, up the side of the joist plan
  close(running(set, "F2P2.blocking"), [...uniq(named(m, "blocking").map((b) => mid(b, 1))), 4000], "blocking rows");
  // the flooring: where sheets meet end to end (on a joist's centre), where each row of sheets starts
  close(running(set, "F2P3.joints"), [2400, 4800, 6000], "flooring joints");
  close(running(set, "F2P3.courses"), [1200, 2400, 3600, 4000], "flooring rows");
  for (const x of [2400, 4800]) assert.ok(named(m, "joist").some((b) => Math.abs(mid(b, 0) - x) < 0.05), `a joist under the joint at ${x}`);
  // the finished floor is the joists' top and the flooring's thickness (the flooring is counted, never a part)
  close(running(set, "F2SA.levels"), [670, 860, 1000, 1018], "levels with flooring");
  const said = texts(set).join(" | ");
  for (const s of ["JOIN", "4 ROWS OF 1200 WIDE SHEETS", "ROW 4: 400 WIDE", "THE SHEETS ARE COUNTED, NOT PARTS OF THE 3D MODEL", "2400 x 1200", "2400 + 2400 + 1200", "FINISHED FLOOR (18 FLOORING, NOT IN THE MODEL)", "F2 FLOORING, 18 THICK (COUNTED, NOT IN THE 3D MODEL)"]) assert.ok(said.includes(s), `joined: "${s}" is on the sheets`);
  assert.equal(texts(set, 1).filter((s) => s === "JOIN").length, 3, "each join is said on the plan");
  // each joined length is a mark of its own, and the flooring is in no part list
  assert.deepEqual(listed(set), cutRows(m));
  assert.ok(!set.sheets.flatMap((s) => s.meta.schedule ?? []).some((r) => r.T === 18));
}

// ---- an opening: its clear hole sized both ways, its trimmers and trimming joists marked and set out ----
{
  const fl = made({ ...base, tag: "F3", outline: { length: 4000, width: 3000 }, supports: { ...base.supports, grid: { lines: [100, 2000, 3900] } }, bearers: { ...base.bearers, grid: { lines: [100, 1500, 2900] } }, joists: { ...base.joists, spacing: 400 }, blocking: false, openings: [{ tag: "H1", at: [1000, 400], length: 800, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 2 }] }), m = fl.payload, set = drawn(m);
  passes(set, "opening");
  assert.deepEqual(sizes(set, "F3P2", true), [800, 1000, 2200, 4000], "the opening's place and size along the bearers");
  assert.deepEqual(sizes(set, "F3P2", false), [400, 600, 2000, 3000], "and across them");
  const clear = fl.facts.openings[0].clear;
  assert.deepEqual([clear[2] - clear[0], clear[3] - clear[1]], [800, 600]);
  // every joist's centre, the trimming joists' among them
  close(running(set, "F3P2.joists"), [...uniq(named(m, "joist", "end joist", "trimming joist").map((b) => mid(b, 0))), 4000], "joist centres round an opening");
  assert.ok(texts(set, 2).includes("H1"), "the opening is tagged");
  assert.deepEqual(listed(set), cutRows(m));
}

// ---- a joist left out beside an opening's trimming joist, the next one moved: drawn where they are ----
// The 900 joist's face (922.5) stands 32.5 clear of H2's trimming joist (955..1000), under one joist (45): left out.
// From that trimming joist (977.5) to 450 is 527.5, 77.5 over 450; beyond 450 is the end joist, so only 450 moves,
// by half (39): 489, and the spaces are 488.5 and 466.5.
{
  const fl = made({ ...base, tag: "F7", blocking: false, openings: [{ tag: "H2", at: [1000, 400], length: 600, width: 600, trimmer: [140, 45], trimmer_pieces: 1, trimming_joist: [140, 45], trimming_pieces: 1 }] }), m = fl.payload, set = drawn(m);
  passes(set, "a joist left out");
  assert.equal(fl.facts.omitted.length, 1);
  assert.match(fl.facts.omitted[0], /^j900: left out, 32\.5 mm clear of trimming joist H2-side0-0 \(less than one joist, 45 mm\); the space from H2-side0-0 to j450 would be 527\.5 mm centre to centre, 77\.5 over the stated 450, so j450 moved 39 mm toward H2-side0-0, sharing it over two spaces because end joist end_joists-\d-0 beyond it is fixed: the spaces there are now 488\.5 and 466\.5 mm$/);
  const centres = uniq(named(m, "joist", "end joist", "trimming joist").map((b) => mid(b, 0)));
  close(centres.slice(0, 4), [22.5, 489, 977.5, 1350], "the joists where they are");
  close(running(set, "F7P2.joists"), [...centres, 6000], "joist centres with one left out and one moved");
  assert.deepEqual(listed(set), cutRows(m));
}

// ---- an L-shaped floor: the running sizes still start on the frame, the steps of the outline are sized ----
{
  const fl = made({ ...base, tag: "F4", end_joists: { size: [140, 45], connections: "rim" }, outline: { points: [[0, 0], [6000, 0], [6000, 2000], [3000, 2000], [3000, 4000], [0, 4000]] }, supports: { ...base.supports, grid: { lines: [100, 1500, 2900, 4500, 5900] } }, bearers: { ...base.bearers, grid: { lines: [100, 1900, 3900] } }, blocking: { ...base.blocking, rows: [1000, 3000] } }), m = fl.payload, set = drawn(m);
  passes(set, "L-shaped");
  assert.deepEqual(sizes(set, "F4P2", true), [3000, 3000, 6000]);
  assert.deepEqual(sizes(set, "F4P2", false), [2000, 2000, 4000]);
  close(running(set, "F4P1.cols"), [100, 1500, 2900, 4500, 5900, 6000], "L stump lines");
  close(running(set, "F4P2.blocking"), [1000, 3000, 4000], "L blocking rows");
  assert.ok(texts(set, 1).includes("13 STUMPS"));
}

// ---- bearers the other way, set out from the far end, at a place of its own; marked stumps; board flooring ----
{
  const fl = made({ ...base, tag: "F5", bearer_direction: "y", at: [1200, 800], outline: { length: 4000, width: 6000 }, joists: { ...base.joists, set_out_from: "end" }, supports: { grid: { lines: [100, 3000, 5900] } }, floor_height: 1019, flooring: { kind: "boards", width: 90, thickness: 19, stock_length: 6000, joints: [] } }), m = fl.payload, set = drawn(m);
  passes(set, "turned");
  // the joists lie across the page, set out down from the top: each one's centre below the frame's top face
  const joists = named(m, "joist", "end joist"), top = 800 + 6000;
  close(running(set, "F5P2.joists"), [...uniq(joists.map((b) => top - mid(b, 1))), 6000], "turned joist centres");
  close(running(set, "F5P1.rows"), [...uniq(named(m, "bearer").map((b) => mid(b, 0) - 1200)), 4000], "turned bearer lines");
  close(running(set, "F5P1.cols"), [100, 3000, 5900, 6000], "marked stump lines");
  assert.ok(!m.parts.some((p) => p.name === "stump"), "the stumps are marked points, not parts");
  close(running(set, "F5SA.levels"), [670, 860, 1000, 1019], "levels over marked stumps");
  const said = texts(set).join(" | ");
  for (const s of ["3 x 3 GRID, 9 STUMPS (MARKED POINTS)", "TOP OF STUMPS (UNDERSIDE OF BEARERS)", "45 ROWS OF 90 WIDE BOARDS", "ROW 45: 40 WIDE", "ROW 1", "FINISHED FLOOR (19 FLOORING, NOT IN THE MODEL)"]) assert.ok(said.includes(s), `turned: "${s}" is on the sheets`);
  assert.ok(/THE SET-OUT CORNER IS THE TOP LEFT CORNER OF THE FRAME/.test(texts(set, 1).join(" ")));
}

// ---- awkward sizes: halves and quarters of a millimetre are written to one place and still measure the model ----
{
  const fl = made({ ...base, tag: "F6", outline: { length: 5437.5, width: 3312.5 }, floor_height: 873.5, supports: { grid: { lines: [112.5, 2718.75, 5325] }, size: [100, 100], height: 543.5 }, bearers: { size: [190, 90], grid: { lines: [87.5, 1656.25, 3225] }, ends: "outline", stock_length: 6000 }, joists: { size: [140, 45], spacing: 412.5, set_out_from: "end", ends: "outline" }, blocking: { size: [140, 45], rows: [1656.25] } }), m = fl.payload, set = drawn(m);
  passes(set, "awkward sizes");
  close(running(set, "F6P2.joists"), [...uniq(named(m, "joist", "end joist").map((b) => 5437.5 - mid(b, 0))), 5437.5], "awkward joist centres");
  close(running(set, "F6SA.levels"), [543.5, 733.5, 873.5], "awkward levels");
  assert.ok(texts(set).includes("5437.5") && texts(set).includes("2718.8") && texts(set).includes("873.5"));
}
console.log("floor sheets ok");
