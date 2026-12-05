// Deck drawings (deck-sheets.ts and platform-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): the typical
// deck, one fixed to a wall by a ledger under its joists, one hung off a ledger on a wall that runs at an angle on the
// model's plan, one with rim joists, a fascia and a mitred border, an L-shaped one with boards at 45 degrees, a long
// one whose boards are joined, and one so big its boards are counted, not parts. The sheets and their titles; every
// check passing with the PDF and DXF read back; the running sizes, the levels, the spans, the rows of boards, the
// schedule and the cutting list each equal to what the model's own solids measure, worked out here from the built
// solids' corners (not by the drawing code); a model that no longer matches its values refused; a deck check failing
// when its sheet is wrong; nothing on a sheet claiming a size is adequate. Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeDeck, type DeckMade } from "../../src/workshop/deck.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { FrameError, makeFrameSet } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { ownFrames } from "../../src/shared/model3d/drawing-support.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { deckInput } from "./maker-fixtures.js";

const made = (raw: unknown): DeckMade => {
  const r = makeDeck(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as DeckMade;
};
const drawn = (payload: ModelPayload, title = "Sample deck") => makeFrameSet({ model: payload, frames: ownFrames(payload), title, number: "SAM-SD-010", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "05.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample deck job", client: "Sample client", drawn: "AB", date: "05.12.26", materials: { all: "Sample pine" } });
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
  const all = texts(set).join(" ");
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(all)?.[0], undefined, what);
  assert.ok(set.sheets.every((s) => /DECK SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY\. NOT A STRUCTURAL DESIGN OR CERTIFICATION/.test(texts(set, s.meta.sheet).join(" "))), what);
  assert.ok(set.sheets.every((s) => s.meta.frame?.deck), what);
  return checks;
}
/**
 * Each solid as it measures in the deck's own plan (along the wall it is fixed to and square off it, else as the model
 * has it): its corners' extents there and its heights, from the built solid's own corners.
 */
function solids(dk: DeckMade) {
  const d = dk.input.ledger?.datum, a = d ? Math.atan2(d.to[1] - d.from[1], d.to[0] - d.from[0]) : 0, co = Math.cos(a), si = Math.sin(a), fx = d?.from[0] ?? 0, fy = d?.from[1] ?? 0;
  return buildModel(dk.payload).parts.map((p) => {
    const pts = p.polys.flatMap((q) => q.v).map((v) => [(v[0] - fx) * co + (v[1] - fy) * si, -(v[0] - fx) * si + (v[1] - fy) * co, v[2]]);
    const ext = (i: number) => [Math.min(...pts.map((q) => q[i])), Math.max(...pts.map((q) => q[i]))];
    return { id: p.id, name: p.name, x: ext(0), y: ext(1), z: ext(2), size: [...p.size].sort((s, t) => t - s).map((v) => Math.round(v * 10) / 10) };
  });
}
const mid = (e: number[]) => (e[0] + e[1]) / 2;
const cutRows = (dk: DeckMade) => {
  const rows = new Map<string, number>();
  for (const s of solids(dk)) rows.set(s.size.join("|"), (rows.get(s.size.join("|")) ?? 0) + 1);
  return [...rows].map(([k, n]) => `${k}:${n}`).sort();
};
const listed = (set: DrawingSet) => {
  const rows = new Map<string, number>();
  for (const r of set.sheets.flatMap((s) => s.meta.frame?.cuts ?? [])) {
    const k = [r.L, r.W, r.T].sort((a, b) => b - a).map((v) => Math.round(v * 10) / 10).join("|");
    rows.set(k, (rows.get(k) ?? 0) + r.qty);
  }
  return [...rows].map(([k, n]) => `${k}:${n}`).sort();
};
const d = () => ({ ...deckInput(), material: "pine" });

// ---- the typical deck: six posts, two bearers, joists at 450, boards along the bearers ----
{
  const t0 = Date.now(), dk = made(d()), m = dk.payload, set = drawn(m);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(ownFrames(m).map((f) => f.kind), ["deck"], "a deck on its own goes on its own sheets");
  assert.deepEqual(titles(set), ["DECK D1 POSTS AND BEARERS PLAN", "DECK D1 JOIST PLAN", "DECK D1 DECKING PLAN", "DECK D1 SECTIONS", "DECK D1 SECTION DETAILS", "DECK D1 MEMBERS LAID FLAT", "DECK D1 CUTTING LIST AND SCHEDULE"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["deck-plan", "deck-plan", "deck-cover", "deck-section", "deck-section", "deck-members", "deck-list"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.views.map((v) => v.title)), [["D1 POSTS AND BEARERS PLAN"], ["D1 JOIST PLAN"], ["D1 DECKING PLAN"], ["SECTION A", "SECTION B"], ["DETAIL AT SECTION A", "DETAIL AT SECTION B"], ["BEARER, 2 OFF, MARK 1", "JOIST, 12 OFF, MARK 2"], []]);
  assert.deepEqual(set.sheets.slice(0, 3).map((s) => s.meta.views[0].scale), [20, 20, 20], "the three plans at 1:20");
  passes(set, "typical");
  const S = solids(dk), of = (name: string) => S.filter((s) => s.name === name);
  const posts = of("Post"), bearers = of("Bearer"), joists = of("Joist"), boards = of("Decking board");
  assert.deepEqual([posts.length, bearers.length, joists.length, boards.length], [6, 2, 12, 21]);
  // the post grid and the joist centres, each from the set-out corner to the frame's far face
  close(running(set, "D1P1.cols"), [...uniq(posts.map((s) => mid(s.x))), 4800], "post lines");
  close(running(set, "D1P1.rows"), [...uniq(posts.map((s) => mid(s.y))), 3000], "bearer lines");
  close(running(set, "D1P2.joists"), [...uniq(joists.map((s) => mid(s.x))), 4800], "joist centres");
  close(running(set, "D1P2.joists"), [...Object.values(dk.facts.joist_centres_mm).sort((a, b) => a - b), 4800], "the maker's joist centres");
  assert.deepEqual([sizes(set, "D1P2", true), sizes(set, "D1P2", false)], [[4800], [3000]]);
  // every level above the ground: the top of the posts, the bearers, the joists and the decking
  close(running(set, "D1SA.levels"), uniq([...posts, ...bearers, ...joists, ...boards].map((s) => s.z[1])), "levels");
  assert.deepEqual(running(set, "D1SA.levels"), [548, 738, 878, 900]);
  const row = uniq(posts.filter((s) => Math.abs(mid(s.y) - 100) < 0.05).map((s) => mid(s.x)));
  close(sizes(set, "D1SA", true), [row[0], ...row.slice(1).map((x, i) => x - row[i]), 4800 - row.at(-1)!].sort((a, b) => a - b), "section A spans");
  close(sizes(set, "D1SB", true), [100, 100, 2800], "section B spans");
  // the close-ups: the layers' depths; the first bearer from the joist's end; the first boards and the gap between them
  close(sizes(set, "D1DA", false), [22, 140, 190], "detail A depths");
  close(sizes(set, "D1DB", true), [5, 55, 90, 140, 140], "detail B: the bearing below, the boards above");
  // the decking: its rows as the solids have them, no board joined end to end here
  const rowsOf = uniq(boards.map((s) => s.y[0]));
  assert.equal(rowsOf.length, dk.facts.board_rows);
  close(running(set, "D1P3.joints"), [4800], "no joints, only the far face");
  const said = texts(set).join(" | ");
  for (const s of ["3 x 2 GRID, 6 POSTS", "21 ROWS OF 140 WIDE BOARDS, A 5 GAP BETWEEN ROWS", "ROW 21: 100 WIDE", "ROW 1", "ROW 21", "D1 DECKING ROWS", "1-20", "GROUND", "TOP OF POSTS", "TOP OF BEARERS", "TOP OF JOISTS", "TOP OF DECKING", "DECKING BOARD A 140 x 22", "POST 90 x 90", "BELOW: TO THE CENTRE OF EACH OF THE POSTS IT SITS ON", "D1 CUTTING LIST", "D1 MEMBER SCHEDULE", "D1 METRES BY SECTION"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  assert.ok(Math.abs(Math.max(...boards.map((s) => s.y[1] - s.y[0])) - 140) < 0.001);
  assert.equal(dk.facts.last_row_width_mm, 100);
  // the schedule and the cutting list count and measure the model's solids
  const sched = set.sheets[6].meta.schedule!;
  assert.deepEqual(sched.map((r) => [r.mark, r.qty]), set.marks.map((mk) => [mk.mark, mk.parts.length]));
  for (const r of sched) for (const i of set.marks.find((mk) => mk.mark === r.mark)!.parts) assert.ok(Math.abs(dk.facts.members.find((q) => q.id === m.parts[i].id)!.length_mm - r.L) < 0.06, `${m.parts[i].id}'s length`);
  assert.deepEqual(listed(set), cutRows(dk));
  // a model that isn't the one its values make is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(m)) as ModelPayload;
  moved.parts[2].at = [moved.parts[2].at![0], moved.parts[2].at![1] + 5, moved.parts[2].at![2]];
  assert.throws(() => drawn(moved), (e) => e instanceof FrameError && /D1's model doesn't match its own values\. Make it again with change_deck/.test(e.message));
  // the deck checks fail when a sheet is wrong: a board's mark taken off its plan and out of its rows table; a post
  // line's running size dropped; the decking's level dropped; a length changed in the cutting list
  const failed = (wrong: DrawingSet) => checkFrameSet(wrong).filter((c) => !c.ok && /^F1[1-4]$/.test(c.id));
  let wrong = drawn(m);
  wrong.sheets[2].prims = wrong.sheets[2].prims.filter((p) => !(p.t === "text" && (p.layer === "BALLOONS" || p.layer === "TABLES") && p.s === "3"));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F12"]);
  assert.match(plainFailures(failed(wrong)), /D1: mark 3 \(DECKING BOARD A\) isn't marked on any of its plans/);
  wrong = drawn(m);
  wrong.sheets[0].meta.dims.splice(wrong.sheets[0].meta.dims.findIndex((x) => x.chain === "D1P1.cols~running" && x.value === 2400), 1);
  wrong.sheets[3].meta.dims.splice(wrong.sheets[3].meta.dims.findIndex((x) => x.chain === "D1SA.levels~running" && x.value === 900), 1);
  wrong.sheets[6].meta.frame!.cuts![0].L += 10;
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11", "F13", "F14"]);
  assert.match(plainFailures(failed(wrong)), /mark 1 is 190 x 90, 4800 long in the model, but in a cutting list row of 190 x 90, 4810 long.*lines of posts on its plan.*the top of its decking \(900\) isn't among section A's levels/);
}

const ledger = { size: [190, 45], sides: [0], bearing: "on_top", datum: { from: [0, 0], to: [4800, 0], height: 738, wall: "Sample wall" } };

// ---- fixed to a wall: a ledger under the joists, one row of posts ----
{
  const dk = made({ ...d(), tag: "D2", posts: { ...d().posts, y: [2900] }, ledger }), set = drawn(dk.payload);
  passes(set, "attached");
  const S = solids(dk);
  close(running(set, "D2P1.rows"), [2900, 3000], "one bearer line");
  // section B: from the joist's end to the ledger's centre, to the bearer's, to its other end
  const lg = S.find((s) => s.name === "Ledger")!, br = S.find((s) => s.name === "Bearer")!;
  close(sizes(set, "D2SB", true), [mid(lg.y), mid(br.y) - mid(lg.y), 3000 - mid(br.y)].sort((a, b) => a - b), "attached section B");
  const said = texts(set).join(" ");
  assert.ok(said.includes("THE WALL THE LEDGER IS FIXED TO (SAMPLE WALL) IS ALONG THE BOTTOM OF THE PLANS"), "the wall is said");
  // an on-top ledger's ends are square at the outline's corners: a plain length in the cutting list, with no view of its own
  assert.deepEqual((dk.payload.parts.find((p) => p.name === "Ledger")!.stock as { points: number[][] }).points, [[0, 0], [4800, 0], [4800, 45], [0, 45]], "the ledger's ends are square");
  assert.ok(!texts(set).some((s) => /^LEDGER, 1 OFF/.test(s)), "a square ledger fixed to the wall has no laid-flat view");
  assert.deepEqual(listed(set), cutRows(dk));
}

// ---- hung off a ledger on a wall running at 30 degrees on the model's plan: drawn square, the wall along the bottom ----
{
  const at = [1500, 900], to = [1500 + 4800 * Math.cos(Math.PI / 6), 900 + 4800 * Math.sin(Math.PI / 6)];
  const dk = made({ ...d(), tag: "D3", posts: { ...d().posts, y: [2900] }, ledger: { ...ledger, bearing: "hangers", datum: { from: at, to, height: 878, wall: "Sample wall" } } }), set = drawn(dk.payload);
  passes(set, "hung at an angle");
  const S = solids(dk), joists = S.filter((s) => s.name === "Joist"), posts = S.filter((s) => s.name === "Post");
  close(running(set, "D3P2.joists"), [...uniq(joists.map((s) => mid(s.x))), 4800], "joist centres along the wall");
  close(running(set, "D3P1.cols"), [...uniq(posts.map((s) => mid(s.x))), 4800], "post lines along the wall");
  close(running(set, "D3P1.rows"), [2900, 3000], "the bearer line off the wall");
  // the joists stop at the ledger's face: section B runs from there
  close(sizes(set, "D3SB", true), [100, 2855], "hung section B");
  assert.ok(Math.abs(joists[0].y[0] - 45) < 0.05);
}

// ---- rim joists, a fascia and a border round the boards: mitres drawn larger, the frame's and the decking's sizes ----
{
  const dk = made({ ...d(), tag: "D4", material: "hardwood", rim: { size: [140, 45] }, fascia: { size: [140, 19] }, boards: { ...d().boards, overhang: 25, picture_frame: { width: 140, gap: 5 } } }), set = drawn(dk.payload);
  passes(set, "trimmed");
  assert.deepEqual(sizes(set, "D4P2", true), [19, 19, 4800, 4838], "the fascia past the frame each end");
  assert.deepEqual(sizes(set, "D4P3", true), [25, 25, 4800, 4850], "the boards past the frame each end");
  const said = texts(set).join(" | ");
  for (const s of ["BOTH 45° TO THE", "ITS PLAIN MIDDLE IS BROKEN OUT OF THE VIEW", "THE BORDER", "4850, 3050, 4850, 3050"]) assert.ok(said.includes(s), `trimmed: "${s}" is on the sheets`);
  // a rim joist laid flat: long point to long point, and along its shorter edge (both of its own solid)
  const rim = solids(dk).find((s) => s.id === "rim-0")!, view = set.sheets.flatMap((s) => s.meta.views).find((v) => /^RIM JOIST A, 2 OFF/.test(v.title))!;
  assert.equal(view.scale, 5);
  close(sizes(set, view.id, true), [4710, rim.x[1] - rim.x[0]], "rim joist: short edge and long point to long point");
  assert.deepEqual(listed(set), cutRows(dk));
}

// ---- an L with boards at 45 degrees: every row its own length, so the marks are in the rows table ----
{
  const dk = made({ ...d(), tag: "D5", outline: [[0, 0], [4800, 0], [4800, 1800], [2400, 1800], [2400, 3000], [0, 3000]], posts: { ...d().posts, x: [100, 2300, 4700], y: [100, 1700, 2900] }, boards: { ...d().boards, angle: 45, stock_length: 2200, joint_gap: 4 } }), set = drawn(dk.payload);
  passes(set, "diagonal");
  assert.ok(titles(set).includes("DECK D5 DECKING ROWS"));
  assert.deepEqual(sizes(set, "D5P2", true), [2400, 2400, 4800]);
  // where boards meet end to end: the maker's joints, each on a joist's centre
  const joints = uniq(dk.facts.boards.flatMap((q) => q.joints_x_mm));
  close(running(set, "D5P3.joints"), uniq([...joints, 4800]), "diagonal joints");
  const centres = Object.values(dk.facts.joist_centres_mm);
  for (const x of joints) assert.ok(centres.some((c) => Math.abs(c - x) < 0.06), `the joint at ${x} is on a joist`);
  const said = texts(set).join(" | ");
  for (const s of ["39 ROWS OF 140 WIDE BOARDS AT 45° TO THE BEARERS", "ROW 39", "CUT TO A SHAPE: SEE THE PLAN"]) assert.ok(said.includes(s), `diagonal: "${s}" is on the sheets`);
  assert.match(said, /THE LONGEST OF \d+ DIFFERENT/, "diagonal: only the longest of the boards cut alike is laid flat");
  // no board is ballooned on the decking plan, yet every board's mark is found (F12 passed): they are in the table
  const plan = set.sheets.find((s) => s.meta.frame?.view === "D5P3")!;
  assert.equal(plan.prims.filter((p) => p.t === "text" && p.layer === "BALLOONS").length, 0);
  assert.deepEqual(listed(set), cutRows(dk));
}

// ---- a long deck set out from the far end: boards joined over joists, the joints staggered row to row ----
// (3640 across: the last of 39 rows is 3640-38*94=68, over half a board, so the rows run full from the start edge)
{
  const dk = made({ ...d(), tag: "D6", outline: { length: 9000, width: 3640 }, height: 1800, posts: { size: [90, 90], x: [100, 3000, 6000, 8900], y: [100, 1800, 3500] }, joists: { size: [140, 45], spacing: 450, set_out_from: "end" }, boards: { ...d().boards, width: 90, gap: 4, stock_length: 5400, joint_gap: 3 } }), set = drawn(dk.payload);
  passes(set, "long");
  const joints = uniq(dk.facts.boards.flatMap((q) => q.joints_x_mm).map((x) => 9000 - x));
  assert.equal(joints.length, 2);
  close(running(set, "D6P3.joints"), [...joints, 9000], "staggered joints from the set-out end");
  const S = solids(dk);
  close(running(set, "D6P2.joists"), [...uniq(S.filter((s) => s.name === "Joist").map((s) => 9000 - mid(s.x))), 9000], "joists from the far end");
  close(running(set, "D6SA.levels"), uniq(S.map((s) => s.z[1])), "tall deck levels");
  const said = texts(set).join(" | ");
  for (const s of ["39 ROWS OF 90 WIDE BOARDS, A 4 GAP BETWEEN ROWS", "EVERY 2ND ROW,", "1 TO 37", "2 TO 38", "3598.5 + 5398.5"]) assert.ok(said.includes(s), `long: "${s}" is on the sheets`);
  assert.ok(/THE SET-OUT CORNER IS THE BOTTOM RIGHT CORNER OF THE FRAME/.test(texts(set, 1).join(" ")));
}

// ---- rows balanced (first and last ripped alike) and a joist left out beside the end joist, two moved ----
// 2950 across at 145: the last row would be 2950-20*145=50, under half a board; whole boards would need a gap
// of 7.9 (20 rows) or 0.5 (21), neither within 1.5 of 5, so the first and last rows are both (140+50)/2=95.
// 4590 long: the 4500 joist stands 4545-4522.5=22.5 clear of the end joist (4567.5), under one joist: left out.
// From the end joist to 4050 is 517.5, 67.5 over 450: 4050 moves 45 and 3600 moves 23 toward it.
{
  const dk = made({ ...d(), tag: "D8", outline: { length: 4590, width: 2950 }, posts: { size: [90, 90], x: [100, 2400, 4490], y: [100, 2850] } }), set = drawn(dk.payload);
  passes(set, "balanced rows, a joist left out");
  assert.deepEqual([dk.facts.board_fit.fit, dk.facts.board_fit.how, dk.facts.board_fit.first_row_width_mm, dk.facts.board_fit.last_row_width_mm, dk.facts.board_rows], ["balanced", "chosen", 95, 95, 21]);
  assert.deepEqual(dk.facts.omitted, ["joist-4500-0: left out, 22.5 mm clear of end joist joist-4567.5-0 (less than one joist, 45 mm); the space from joist-4567.5-0 to joist-4050-0 would be 517.5 mm centre to centre, 67.5 over the stated 450, so joist-4050-0 moved 45 mm and joist-3600-0 moved 23 mm toward joist-4567.5-0: the spaces there are now 472.5, 472 and 473 mm"]);
  const S = solids(dk), joists = S.filter((s) => s.name === "Joist"), boards = S.filter((s) => s.name === "Decking board");
  close(running(set, "D8P2.joists"), [...uniq(joists.map((s) => mid(s.x))), 4590], "joist centres, one left out and two moved");
  close(uniq(joists.map((s) => mid(s.x))), [22.5, 450, 900, 1350, 1800, 2250, 2700, 3150, 3623, 4095, 4567.5], "the joists where they are");
  // the first and last rows measure 95 across, the rest 140, 5 apart
  const rows = [...boards].sort((p, q) => p.y[0] - q.y[0]);
  close([rows[0].y[1] - rows[0].y[0], rows.at(-1)!.y[1] - rows.at(-1)!.y[0], rows[1].y[0] - rows[0].y[1]], [95, 95, 5], "ripped first and last rows");
  const said = texts(set).join(" | ");
  for (const s of ["21 ROWS OF 140 WIDE BOARDS, A 5 GAP BETWEEN ROWS", "ROW 1: 95 WIDE, ROW 21: 95 WIDE", "1, 21", "2-20"]) assert.ok(said.includes(s), `balanced: "${s}" is on the sheets`);
  assert.deepEqual(listed(set), cutRows(dk));
}

// ---- whole boards at an even gap, rows filling a border's inner field ----
{
  // The D4 border's field is 4560 by 3050-2*145=2760 across: from the start edge the last row would be 2760-19*145=5,
  // so 19 whole boards at (2760-19*140)/18=5.6 (within 1.5 of 5) fill it.
  const dk = made({ ...d(), tag: "D9", rim: { size: [140, 45] }, fascia: { size: [140, 19] }, boards: { ...d().boards, overhang: 25, picture_frame: { width: 140, gap: 5 } } }), set = drawn(dk.payload);
  passes(set, "even gap in a border");
  assert.deepEqual([dk.facts.board_fit.fit, dk.facts.board_rows, dk.facts.board_fit.gap_mm], ["even_gap", 19, 5.6]);
  const rows = solids(dk).filter((s) => s.name === "Decking board").sort((p, q) => p.y[0] - q.y[0]);
  close(rows.slice(1).map((r, i) => r.y[0] - rows[i].y[1]), Array.from({ length: 18 }, () => 100 / 18), "the even gap between rows");
  assert.ok(texts(set).join(" | ").includes("19 ROWS OF 140 WIDE BOARDS, A 5.6 GAP BETWEEN ROWS"));
}

// ---- so big its boards are counted by the maker, not parts: drawn and listed from that count ----
{
  const dk = made({ ...d(), tag: "D7", outline: { length: 12000, width: 9000 }, posts: { size: [90, 90], x: [100, 3000, 6000, 9000, 11900], y: [100, 3000, 6000, 8900] }, boards: { ...d().boards, width: 90, gap: 5, stock_length: 3600 } }), m = dk.payload, set = drawn(m);
  assert.ok(dk.facts.board_family && !m.parts.some((p) => p.name.startsWith("Decking")), "the boards are counted, not parts");
  passes(set, "counted boards");
  const said = texts(set).join(" | ");
  for (const s of ["THE BOARDS ARE COUNTED, NOT PARTS OF THE 3D MODEL", "TOP OF DECKING (COUNTED, NOT IN THE MODEL)", "D7 DECKING, 22 THICK (COUNTED, NOT IN THE 3D MODEL)"]) assert.ok(said.includes(s), `counted: "${s}" is on the sheets`);
  // the counted table's quantities add up to the maker's count, and no board is in a part list
  const table = set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES"));
  const rows = table.filter((p) => /^\d+(\.\d+)? x \d+(\.\d+)?$/.test(p.s) && table.some((q) => q !== p && Math.abs(q.at[1] - p.at[1]) < 0.01 && /^\d+$/.test(q.s) && q.at[0] > p.at[0]));
  const lengths = new Set(dk.facts.board_family!.lengths.map((x) => Math.round(x.length_mm * 10) / 10));
  const qty = rows.filter((p) => lengths.has(Number(p.s.split(" x ")[0]))).map((p) => Number(table.find((q) => q !== p && Math.abs(q.at[1] - p.at[1]) < 0.01 && /^\d+$/.test(q.s) && q.at[0] > p.at[0])!.s));
  assert.equal(qty.reduce((a, c) => a + c, 0), dk.facts.board_family!.count, "every counted board is listed");
  close(running(set, "D7SA.levels"), [548, 738, 878, 900], "the decking's top from the maker's count");
  assert.deepEqual(listed(set), cutRows(dk));
}
console.log("deck sheets ok");
