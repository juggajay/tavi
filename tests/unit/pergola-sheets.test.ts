// Pergola drawings (pergola-sheets.ts and platform-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): the
// typical pergola (level, its beams housed in its posts); one fixed to a wall by a ledger, rising 5 degrees, with knee
// braces and battens; one whose beams sit on its posts and run past them, with braces at every post and battens; one
// that falls, its rafters' ends square; one on a wall that runs at an angle on the model's plan; a big one with three
// rows of posts set out from the far end; and one in awkward sizes. The sheets and their titles; every check passing
// with the PDF and DXF read back; the running sizes, the levels, the joints' sizes, the cuts along each member laid
// flat, the schedule and the cutting list each equal to what the model's own solids measure, worked out here from the
// built solids' corners and the maker's facts (not by the drawing code); a model that no longer matches its values
// refused; each check failing when its sheet is wrong; a pergola in an arrangement drawn in outline. Made-up names.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makePergola, type PergolaMade } from "../../src/workshop/pergola.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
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
import { pergolaInput } from "./maker-fixtures.js";

const made = (raw: unknown): PergolaMade => {
  const r = makePergola(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as PergolaMade;
};
const drawn = (payload: ModelPayload, title = "Sample pergola") => makeFrameSet({ model: payload, frames: ownFrames(payload), title, number: "SAM-SD-012", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "05.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample pergola job", client: "Sample client", drawn: "AB", date: "05.12.26", materials: { all: "Sample pine" } });
const titles = (set: DrawingSet) => set.sheets.map((s) => s.meta.title.replace(/^.* – /, ""));
const texts = (set: DrawingSet, sheet?: number) => set.sheets.filter((s) => sheet === undefined || s.meta.sheet === sheet).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const running = (set: DrawingSet, chain: string) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value)).sort((a, b) => a - b);
const sizes = (set: DrawingSet, view: string, hor: boolean) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.view === view && !d.chain?.includes("~running") && (Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6) === hor).map((d) => d.value)).sort((a, b) => a - b);
const viewOf = (set: DrawingSet, title: RegExp) => { const v = set.sheets.flatMap((s) => s.meta.views).find((x) => title.test(x.title)); assert.ok(v, `a view titled ${title}`); return v!.id; };
const close = (a: number[], b: number[], what: string, tol = 0.06) => {
  assert.equal(a.length, b.length, `${what}: ${a.length} on the sheet (${a.join(", ")}), ${b.length} in the model (${b.join(", ")})`);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < tol, `${what}: ${v} on the sheet, ${b[i]} in the model`));
};
const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
function passes(set: DrawingSet, what: string) {
  const checks = checkFrameSet(set, { pdf: setPdf(set.sheets, { title: "test" }), dxf: readDxf(setDxf(set)) });
  assert.ok(checks.every((c) => c.ok), `${what}: ${summary(checks.filter((c) => !c.ok))}`);
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F11", "F12", "F13", "F14", "F15"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  // nothing says or implies a size is adequate; the standing note says whose that is
  const all = texts(set).join(" ");
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(all)?.[0], undefined, what);
  assert.ok(set.sheets.every((s) => /PERGOLA SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY\. NOT A STRUCTURAL DESIGN OR CERTIFICATION/.test(texts(set, s.meta.sheet).join(" "))), what);
  // every sheet belongs to the pergola, every size on a sheet is in millimetres only
  assert.ok(set.sheets.every((s) => s.meta.frame?.pergola), what);
  assert.equal(/\b\d+(\.\d+)? ?(MM|M|CM|IN|FT)\b/.exec(texts(set).filter((s) => !/MM AT 1:|MILLIMETRES/.test(s)).join(" | "))?.[0], undefined, what);
  return checks;
}
/**
 * Each member as its built solid measures, on the pergola's own plan: along the wall it is fixed to and square off it
 * (else as the model has it). x and y: its corners' least and most there; z: its lowest and highest points.
 */
function solids(g: PergolaMade) {
  const d = g.input.ledger?.datum, a = d ? Math.atan2(d.to[1] - d.from[1], d.to[0] - d.from[0]) : 0, o = d ? d.from : [0, 0];
  return buildModel(g.payload).parts.map((p, i) => {
    const vs = p.polys.flatMap((q) => q.v), xs = vs.map((v) => (v[0] - o[0]) * Math.cos(a) + (v[1] - o[1]) * Math.sin(a)), ys = vs.map((v) => -(v[0] - o[0]) * Math.sin(a) + (v[1] - o[1]) * Math.cos(a)), zs = vs.map((v) => v[2]);
    return { id: g.payload.parts[i].id, name: p.name, x: [Math.min(...xs), Math.max(...xs)], y: [Math.min(...ys), Math.max(...ys)], z: [Math.min(...zs), Math.max(...zs)] };
  });
}
const middle = (r: number[]) => (r[0] + r[1]) / 2;
/** The frame over its supports, measured: the posts' and rafters' faces one way, the posts' and beams' the other. */
function frameOf(S: ReturnType<typeof solids>) {
  const of = (names: string[], k: "x" | "y") => S.filter((s) => names.includes(s.name)).flatMap((s) => s[k]);
  const xs = of(["Post", "Rafter"], "x"), ys = of(["Post", "Beam", "Ledger"], "y");
  return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
}
/** The cutting list as the maker's facts have every member: one section and one length are one row. */
const cutRows = (g: PergolaMade) => {
  const rows = new Map<string, number>();
  for (const q of g.facts.members) {
    const k = [...q.section].sort((a, b) => b - a).concat(q.length_mm).map((v) => Math.round(v * 10) / 10).join("|");
    rows.set(k, (rows.get(k) ?? 0) + 1);
  }
  return [...rows].map(([k, n]) => `${k}:${n}`).sort();
};
const listed = (set: DrawingSet) => set.sheets.flatMap((s) => s.meta.frame?.cuts ?? []).map((r) => `${[...[r.W, r.T].sort((a, b) => b - a), r.L].map((v) => Math.round(v * 10) / 10).join("|")}:${r.qty}`).sort();
const failed = (wrong: DrawingSet) => checkFrameSet(wrong).filter((c) => !c.ok && /^F1[1-5]$/.test(c.id));
/** A sheet's writing changed, as a wrong sheet would have it. */
const rewrite = (set: DrawingSet, from: RegExp, to: string) => { let n = 0; for (const sh of set.sheets) for (const p of sh.prims) if (p.t === "text" && from.test(p.s)) ((p.s = p.s.replace(from, to)), n++); assert.ok(n > 0, `nothing on the sheets matches ${from}`); };

// ---- the typical pergola: four posts, two beams housed in them, seven level rafters ----
{
  const t0 = Date.now(), g = made({ ...pergolaInput(), material: "pine" }), m = g.payload, set = drawn(m), S = solids(g), F = frameOf(S);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(ownFrames(m).map((f) => f.kind), ["pergola"], "a pergola on its own goes on its own sheets");
  assert.deepEqual(titles(set), ["PERGOLA P1 POSTS AND BEAMS PLAN", "PERGOLA P1 RAFTER PLAN", "PERGOLA P1 ELEVATION A", "PERGOLA P1 ELEVATION B", "PERGOLA P1 JOINTS", "PERGOLA P1 MEMBERS LAID FLAT", "PERGOLA P1 CUTTING LIST AND SCHEDULE"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.views.map((v) => v.title)), [["P1 POSTS AND BEAMS PLAN"], ["P1 RAFTER PLAN"], ["ELEVATION A"], ["ELEVATION B"], ["RAFTER OVER BEAM, ROW 1", "RAFTER OVER BEAM, ROW 2"], ["POST, 4 OFF, MARK 2", "BEAM, 2 OFF, MARK 1", "RAFTER, 7 OFF, MARK 3"], []]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["pergola-plan", "pergola-plan", "pergola-elevation", "pergola-elevation", "pergola-joints", "pergola-members", "pergola-list"]);
  assert.deepEqual(set.sheets.slice(0, 5).map((s) => s.meta.views[0].scale), [20, 20, 20, 20, 10], "plans and elevations at 1:20, joints at 1:10");
  passes(set, "typical");
  // the frame over its supports: the end rafters' outside faces one way, the posts' and beams' outside faces the other
  assert.deepEqual([F.x0, F.x1, F.y0, F.y1], [0, 3600, 30, 2925]);
  const posts = S.filter((s) => s.name === "Post"), beams = S.filter((s) => s.name === "Beam"), rafters = S.filter((s) => s.name === "Rafter");
  assert.deepEqual([posts.length, beams.length, rafters.length], [4, 2, 7]);
  // the post grid and the beam lines, from the set-out corner, each ending at the frame's far face
  close(running(set, "P1P1.cols"), [...uniq(posts.map((s) => middle(s.x) - F.x0)), F.x1 - F.x0], "lines of posts");
  close(running(set, "P1P1.rows"), [...uniq([...posts, ...beams].map((s) => middle(s.y) - F.y0)), F.y1 - F.y0], "rows of posts and beam lines");
  assert.deepEqual(running(set, "P1P1.rows"), [70, 150, 2770, 2850, 2895]);
  // the rafters' centres; the frame's sizes and how far the rafters run past it
  close(running(set, "P1P2.rafters"), [...uniq(rafters.map((s) => middle(s.x) - F.x0)), F.x1 - F.x0], "rafter centres");
  assert.deepEqual(Object.values(g.facts.rafter_centres_mm), running(set, "P1P2.rafters").slice(0, -1), "as the maker's facts have them");
  assert.deepEqual(sizes(set, "P1P2", true), [3600]);
  close(sizes(set, "P1P2", false), [F.y0 - rafters[0].y[0], rafters[0].y[1] - F.y1, F.y1 - F.y0, rafters[0].y[1] - rafters[0].y[0]].sort((a, b) => a - b), "rafters past the frame");
  // the levels on each elevation: the beam's underside (the housing's seat), the posts' and the beam's top, the rafters'
  const levels = uniq([beams[0].z[0], beams[0].z[1], posts[0].z[1], rafters[0].z[1]]);
  close(running(set, "P1EA.levels"), levels, "elevation A levels");
  close(running(set, "P1EB.levels"), levels, "elevation B levels");
  assert.deepEqual(levels, [2210, 2400, 2540]);
  assert.ok(g.facts.beam_undersides_mm.every((q) => q.height === 2210));
  // along the bottom: A between post centres from end to end of a beam, B between the rows from end to end of a rafter
  close(sizes(set, "P1EA", true), [100, 100, 3400], "elevation A spans");
  close(sizes(set, "P1EB", true), [100, 200, 2700], "elevation B spans");
  // the joint at row 1: the rafter's end to the post's face, the post's face to the housing's shoulder, the housing's
  // depth, the beam past the post; the beam's and the rafter's depths
  const post = posts.find((s) => s.y[0] === 30)!, beam = beams.find((s) => s.y[0] < 1000)!;
  close(sizes(set, "P1J1", true), [post.y[0] - rafters[0].y[0], beam.y[0] - post.y[0], post.y[1] - beam.y[0], beam.y[1] - post.y[1]].sort((a, b) => a - b), "joint sizes");
  close(sizes(set, "P1J1", false), [140, 190], "joint depths");
  assert.deepEqual(g.facts.housings[0].size_mm, [140, 35, 190], "the housing as the maker cut it");
  // laid flat: a post's housing from its foot and across it; where a beam's posts are; where a rafter's beams are
  close(sizes(set, "P1T1", true), [190, 2210, 2400], "the housing along a post");
  close(sizes(set, "P1T1", false), [35, 105, 140], "the housing across a post");
  assert.deepEqual(g.facts.housings[0].at_from_post_base_mm, [0, 105, 2210]);
  close(running(set, "P1T2.bears"), [100, 3500, 3600], "a beam's posts");
  close(running(set, "P1T3.bears"), [...uniq(beams.map((s) => middle(s.y) - rafters[0].y[0])), 3000], "a rafter's beams");
  // the schedule and the cutting list, against the maker's facts
  const sched = set.sheets[6].meta.schedule!;
  assert.deepEqual(sched.map((r) => [r.mark, r.qty]), set.marks.map((mk) => [mk.mark, mk.parts.length]));
  assert.equal(sched.reduce((n, r) => n + r.qty, 0), m.parts.length);
  for (const r of sched) for (const i of set.marks.find((mk) => mk.mark === r.mark)!.parts) assert.ok(Math.abs(g.facts.members.find((q) => q.id === m.parts[i].id)!.length_mm - r.L) < 0.06, `${m.parts[i].id}'s length`);
  assert.deepEqual(listed(set), cutRows(g));
  assert.deepEqual(set.sheets[6].meta.frame!.cuts!.map((r) => [r.W, r.T, r.L, r.qty, r.marks]), [[140, 140, 2400, 4, [2]], [190, 90, 3600, 2, [1]], [140, 45, 3000, 7, [3]]]);
  const said = texts(set).join(" | ");
  for (const s of ["2 x 2 GRID, 4 POSTS; THE RAFTERS ARE NOT DRAWN", "7 RAFTERS; WHAT IS UNDER THEM IS DASHED", "GROUND", "UNDERSIDE OF BEAM", "TOP OF POSTS AND BEAM", "TOP OF RAFTERS", "HOUSED 35 DEEP x 190 HIGH FOR THE BEAM", "RAFTER 140 x 45, MARK 3", "BEAM 190 x 90, MARK 1", "POST 140 x 140, MARK 2", "SEEN AS ELEVATION B HAS IT", "HOUSING 190 ALONG THE UNDER EDGE AND 35 DEEP", "THE HOUSING IS AT ITS TOP END", "BELOW: TO THE CENTRE OF EACH POST UNDER IT", "BELOW: TO THE CENTRE LINE OF EACH BEAM IT SITS ON", "SET-OUT END", "P1 CUTTING LIST", "HOUSED AT ITS TOP", "P1 MEMBER SCHEDULE", "POSTS AND BEAMS PLAN", "RAFTER PLAN", "P1 METRES BY SECTION"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  const flat = said.replace(/ \| /g, " ");
  assert.ok(/THE SET-OUT CORNER IS THE BOTTOM LEFT CORNER OF THE FRAME ON THE PLANS/.test(flat) && /THE RAFTERS ARE LEVEL/.test(flat) && /FIXINGS, FOOTINGS AND ANY ROOF COVERING ARE NOT DRAWN/.test(flat));
  // a model that isn't the one its values make is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(m)) as ModelPayload;
  moved.parts[3].at = [moved.parts[3].at![0] + 5, moved.parts[3].at![1], moved.parts[3].at![2]];
  assert.throws(() => drawn(moved), (e) => e instanceof FrameError && /P1's model doesn't match its own values\. Make it again with change_pergola/.test(e.message));
  // each check fails when its sheet is wrong, one at a time:
  // F11: a count changed in the schedule; a mark left out of the cutting list
  let wrong = drawn(m);
  wrong.sheets[6].meta.frame!.table![0].qty += 1;
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  assert.match(plainFailures(failed(wrong)), /a pergola's schedule or cutting list doesn't count or measure what its model has \(P1: its schedule doesn't count what the model has\)/);
  wrong = drawn(m);
  wrong.sheets[6].meta.frame!.cuts![2].marks = [];
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F11"]);
  // F12: the rafters' mark taken off their plan
  wrong = drawn(m);
  wrong.sheets[1].prims = wrong.sheets[1].prims.filter((p) => !(p.t === "text" && p.layer === "BALLOONS" && p.s === "3"));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F12"]);
  assert.match(plainFailures(failed(wrong)), /a member of a pergola isn't marked on its plans \(P1: mark 3 \(RAFTER\) isn't marked on any of its plans\)/);
  // F13: a rafter's running size dropped; and the post lines' running sizes stopping short of the frame's size
  wrong = drawn(m);
  wrong.sheets[1].meta.dims.splice(wrong.sheets[1].meta.dims.findIndex((d) => d.chain === "P1P2.rafters~running" && d.value === 1800), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  wrong = drawn(m);
  wrong.sheets[0].meta.dims.splice(wrong.sheets[0].meta.dims.findIndex((d) => d.chain === "P1P1.cols~running" && d.value === 3600), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F13"]);
  assert.ok(failed(wrong)[0].why.some((w) => /the running sizes for its lines of posts end at 3500, but the frame is 3600 that way/.test(w)), failed(wrong)[0].why.join("; "));
  assert.match(plainFailures(failed(wrong)), /a pergola's running sizes aren't the model's or don't end at its overall size/);
  // F14: a level dropped from an elevation; one that is the top of nothing put on the other
  wrong = drawn(m);
  wrong.sheets[2].meta.dims.splice(wrong.sheets[2].meta.dims.findIndex((d) => d.chain === "P1EA.levels~running" && d.value === 2400), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F14"]);
  assert.match(plainFailures(failed(wrong)), /a level on a pergola's sheets isn't the model's \(P1: the top of its beam \(2400\) isn't among elevation A's levels\)/);
  wrong = drawn(m);
  wrong.sheets[3].meta.dims.find((d) => d.chain === "P1EB.levels~running" && d.value === 2540)!.value = 2500;
  assert.ok(failed(wrong).some((c) => c.id === "F14" && c.why.some((w) => /level 2500 on elevation B isn't the top of anything in the model, or a beam's underside/.test(w))));
  // F15: a housing written that no post has; the housing's place no longer sized along the post laid flat
  wrong = drawn(m);
  rewrite(wrong, /HOUSED 35 DEEP x 190 HIGH/, "HOUSED 45 DEEP x 190 HIGH");
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.match(plainFailures(failed(wrong)), /a cut or a join on a pergola's sheets isn't where the model has it \(P1: a housing 45 deep and 190 high is written, but no beam is let in to a post by that much\)/);
  wrong = drawn(m);
  wrong.sheets[5].meta.dims = wrong.sheets[5].meta.dims.filter((d) => !/^P1-2:(under|top):/.test(d.key));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => /post mark 2 is housed 2210 above its foot, which its laid-flat view doesn't size/.test(w)), failed(wrong)[0].why.join("; "));
}

const p0 = pergolaInput();
const slope = { ...p0, tag: "P3", material: "pine", posts: { ...p0.posts, y: [2800] }, pitch: 5, rafters: { ...p0.rafters, overhang: [300, 300], seat: 90 }, ledger: { size: [190, 90], datum: { from: [0, 0], to: [3600, 0], height: 2400, wall: "Sample wall" } }, braces: { size: [90, 45], length: 600, places: [{ post: "post-100-2800", toward: "end" }, { post: "post-3500-2800", toward: "start" }] }, battens: { size: [45, 35], spacing: 300, first: 0, overhang: [0, 0] } };

// ---- fixed to a wall by a ledger, rising 5 degrees, two knee braces, battens ----
{
  const g = made(slope), m = g.payload, set = drawn(m), S = solids(g), F = frameOf(S);
  assert.deepEqual(titles(set), ["PERGOLA P3 POSTS AND BEAMS PLAN", "PERGOLA P3 RAFTER PLAN", "PERGOLA P3 ELEVATION A", "PERGOLA P3 ELEVATION B", "PERGOLA P3 JOINTS 1 OF 2", "PERGOLA P3 JOINTS 2 OF 2", "PERGOLA P3 MEMBERS LAID FLAT 1 OF 2", "PERGOLA P3 MEMBERS LAID FLAT 2 OF 2", "PERGOLA P3 CUTTING LIST AND SCHEDULE"]);
  passes(set, "attached, rising");
  // row 1 is the ledger against the wall (the frame starts at the wall's face), row 2 the posts and their beam
  const posts = S.filter((s) => s.name === "Post"), beam = S.find((s) => s.name === "Beam")!, ledger = S.find((s) => s.name === "Ledger")!, rafters = S.filter((s) => s.name === "Rafter"), battens = S.filter((s) => s.name === "Batten"), braces = S.filter((s) => s.name === "Knee brace");
  assert.deepEqual([F.x0, F.y0, ledger.y[0]], [0, 0, 0]);
  close(running(set, "P3P1.rows"), [...uniq([...posts, beam, ledger].map((s) => middle(s.y))), F.y1], "the ledger, the posts and the beam");
  close(running(set, "P3P2.rafters"), [...uniq(rafters.map((s) => middle(s.x))), 3600], "rafter centres");
  // elevation A gives row 1's levels (the ledger's), elevation B row 2's with the rafters' and battens' highest points,
  // and row 1's heights up its left
  const top = Math.max(...rafters.map((s) => s.z[1])), over = Math.max(...battens.map((s) => s.z[1]));
  const levelsB = running(set, "P3EB.levels");
  close(levelsB.slice(0, 2), [beam.z[0], beam.z[1]], "elevation B: row 2's beam");
  assert.ok(Math.abs(posts[0].z[1] - beam.z[1]) < 0.06 && levelsB.slice(2).every((v) => [top, over].some((z) => Math.abs(z - v) < 0.06)), `elevation B's other levels are the highest points: ${levelsB}`);
  close(running(set, "P3EA.levels").slice(0, 2), [ledger.z[0], ledger.z[1]], "elevation A: the ledger");
  close(sizes(set, "P3EB", false), [ledger.z[1] - ledger.z[0], ledger.z[0]].sort((a, b) => a - b), "row 1's heights up the left of elevation B");
  close(sizes(set, "P3EB", true), [middle(ledger.y) - rafters[0].y[0], posts[0].y[0] + 70 - middle(ledger.y), rafters[0].y[1] - (posts[0].y[0] + 70)].sort((a, b) => a - b), "elevation B spans");
  near(g.facts.beam_undersides_mm.find((q) => q.y === 2835)!.height, beam.z[0]);
  // the joints: the seat's level width and the heel's height as the maker cut them (seat 90 at 5 degrees)
  const said = texts(set).join(" | ");
  const heel = 90 * Math.tan((5 * Math.PI) / 180);
  near(g.facts.rafters.cuts[0].seat_mm, 90, 1e-6);
  for (const s of [`SEAT 90 LEVEL ON THE LEDGER, HEEL ${Math.round(heel * 10) / 10} PLUMB`, `SEAT 90 LEVEL ON THE BEAM, HEEL ${Math.round(heel * 10) / 10} PLUMB`, "(SEAT CUT 5° TO THE RAFTER'S EDGE)", "RISING 5° TO THE RIGHT", "RAFTER OVER LEDGER, ROW 1", "RAFTER OVER BEAM, ROW 2", "LEDGER 190 x 90, MARK 2", "BATTEN 45 x 35, MARK 5", "KNEE BRACE, MARK 6, 2 PLACES", "45° TO THE BEAM, 45° TO THE POST", "P3 LEVELS ABOVE THE GROUND", "2400 (LEDGER)", "PLUMB CUT 85°", "2 BIRDSMOUTHS, EACH 90.3 ALONG THE UNDER EDGE AND 7.8 DEEP", "SEAT CUTS 5° TO THE EDGE, HEEL CUTS 85°", "ROW 1 END", "7 RAFTERS, 12 BATTENS OVER THEM; WHAT IS UNDER THEM IS DASHED", "2 x 1 GRID, 2 POSTS, 2 KNEE BRACES UNDER THE BEAMS (DASHED); THE RAFTERS ARE NOT DRAWN"]) assert.ok(said.includes(s), `attached: "${s}" is on the sheets`);
  const flat = said.replace(/ \| /g, " ");
  assert.ok(/THE RAFTERS RISE 5° FROM ROW 1 TO ROW 2/.test(flat) && /ROW 1 IS THE LINE OF SUPPORTS AT THE BOTTOM OF THE PLANS \(THE LEDGER\)/.test(flat) && /THE WALL THE LEDGER IS FIXED TO \(SAMPLE WALL\) IS ALONG THE BOTTOM OF THE PLANS/.test(flat) && /THE CHAIN LINE AT THE LEDGER IS THE FACE OF THE WALL/.test(flat));
  near(g.facts.rafters.cuts[0].depth_square_mm, 7.8, 0.06);
  near(g.facts.rafters.end_cut_to_edge_deg, 85, 1e-6);
  // a knee brace's reach along its beam and down its post, as its solid's corners have it (600 long at 45 degrees)
  close(sizes(set, viewOf(set, /^KNEE BRACE, MARK 6/), true), [braces[0].x[1] - braces[0].x[0]], "a brace's reach along the beam");
  close(sizes(set, viewOf(set, /^KNEE BRACE, MARK 6/), false), [braces[0].z[1] - braces[0].z[0]], "a brace's reach down the post");
  near(braces[0].x[1] - braces[0].x[0], 600 / Math.SQRT2, 0.01);
  // a rafter laid flat: its length long point to long point as the maker's facts have it; its two birdsmouths; the
  // battens along its top edge, 300 apart from 22.5 (the first batten's middle), one for every batten
  const rv = viewOf(set, /^RAFTER, 7 OFF/), along = sizes(set, rv, true);
  near(Math.max(...along), g.facts.rafters.length_mm, 0.06);
  assert.equal(along.filter((v) => Math.abs(v - 90.3) < 0.06).length, 2, `two birdsmouths 90.3 along the under edge: ${along}`);
  close(running(set, `${rv}.battens`), battens.map((_, k) => 22.5 + 300 * k), "battens along a rafter");
  assert.equal(battens.length, g.facts.counts.Batten);
  assert.deepEqual(listed(set), cutRows(g));
  // every angle on its sheets is the pitch's, a plumb cut's or a brace's
  for (const s of texts(set)) for (const x of s.matchAll(/(\d+(?:\.\d+)?)°/g)) assert.ok([5, 85, 45, 90].includes(Number(x[1])), `"${s}"`);
  // F15, one at a time: a birdsmouth no longer sized along the rafter; a batten's size dropped; a seat, an angle and a
  // brace's reach written wrongly
  const members = set.sheets.findIndex((s) => s.meta.views.some((v) => v.id === rv)), mark = set.sheets[members].meta.views.find((v) => v.id === rv)!.mark!;
  let wrong = drawn(m);
  wrong.sheets[members].meta.dims = wrong.sheets[members].meta.dims.filter((d) => !d.key.startsWith(`P3-${mark}:under:`));
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => new RegExp(`rafter mark ${mark} has a birdsmouth from 301\\.1 to 391\\.\\d along it, which its laid-flat view doesn't size`).test(w)), failed(wrong)[0].why.join("; "));
  wrong = drawn(m);
  wrong.sheets[members].meta.dims.splice(wrong.sheets[members].meta.dims.findIndex((d) => d.chain === `${rv}.battens~running` && Math.abs(d.value - 922.5) < 0.06), 1);
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => /the battens set out along rafter mark \d+ \(11, .* apart\) aren't the model's \(12, 300, 300, 300\.\.\. apart\)/.test(w)), failed(wrong)[0].why.join("; "));
  wrong = drawn(m);
  rewrite(wrong, /SEAT 90 LEVEL ON THE LEDGER/, "SEAT 75 LEVEL ON THE LEDGER");
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => /a seat 75 wide is written, but no rafter has a level cut that wide/.test(w)));
  wrong = drawn(m);
  rewrite(wrong, /45° TO THE BEAM/, "40° TO THE BEAM");
  assert.deepEqual(failed(wrong).map((c) => c.id), ["F15"]);
  assert.ok(failed(wrong)[0].why.some((w) => /says 40°, but P3's angles are 5°, 85°, 90°, 45°/.test(w)), failed(wrong)[0].why.join("; "));
  wrong = drawn(m);
  wrong.sheets.flatMap((s) => s.meta.dims).find((d) => d.key.startsWith("P3-K6:h:"))!.value = 400;
  assert.ok(failed(wrong).some((c) => c.id === "F15" && c.why.some((w) => /knee brace mark 6 is sized 400 along its beam, which isn't its reach in the model/.test(w))));
}

// ---- the same pergola on a wall that runs at 30 degrees on the model's plan: drawn square with the wall along the bottom ----
{
  const g = made({ ...slope, tag: "P9", battens: false, ledger: { size: [190, 90], datum: { from: [1500, 900], to: [1500 + 3600 * Math.cos(Math.PI / 6), 900 + 3600 * Math.sin(Math.PI / 6)], height: 2400, wall: "Sample wall" } } }), set = drawn(g.payload), S = solids(g), F = frameOf(S);
  passes(set, "on a wall at an angle");
  assert.ok(g.payload.parts.every((p) => Math.abs((p.rot?.[2] ?? 0) % 90) > 1), "every part is turned with the wall");
  close([F.x0, F.x1, F.y0], [0, 3600, 0], "the frame on its own plan", 0.01);
  close(running(set, "P9P1.cols"), [100, 3500, 3600], "post lines along the wall");
  close(running(set, "P9P1.rows"), [...uniq(S.filter((s) => ["Post", "Beam", "Ledger"].includes(s.name)).map((s) => middle(s.y))), F.y1], "rows square off the wall");
  close(running(set, "P9P2.rafters"), [22.5, 600, 1200, 1800, 2400, 3000, 3577.5, 3600], "rafter centres along the wall");
}

// ---- beams on top of the posts and running past them, a brace each side of every post, battens on level rafters ----
{
  const g = made({ ...p0, tag: "P5", material: "hardwood", beams: { size: [190, 90], bearing: "on_top", overhang: [300, 300] }, rafters: { ...p0.rafters, overhang: [250, 250], ends: "square" }, braces: { size: [90, 45], length: 700, places: [{ post: "post-100-100", toward: "end" }, { post: "post-3500-100", toward: "start" }, { post: "post-100-2800", toward: "end" }, { post: "post-3500-2800", toward: "start" }] }, battens: { size: [45, 35], spacing: 450, first: 100, overhang: [100, 100] } }), set = drawn(g.payload), S = solids(g), F = frameOf(S);
  passes(set, "beams on top");
  const posts = S.filter((s) => s.name === "Post"), beams = S.filter((s) => s.name === "Beam"), rafters = S.filter((s) => s.name === "Rafter"), battens = S.filter((s) => s.name === "Batten");
  // the beams run 300 past the frame each end (sized along the top of the posts and beams plan); rafters and battens past it too
  close(sizes(set, "P5P1", true), [300, 300, 3600, 4200], "the beams past the frame");
  close(sizes(set, "P5P2", true), [100, 100, 3600, 3800], "the battens past the frame");
  close(sizes(set, "P5P2", false), [F.y0 - rafters[0].y[0], rafters[0].y[1] - F.y1, F.y1 - F.y0, rafters[0].y[1] - rafters[0].y[0]].sort((a, b) => a - b), "the rafters past the frame");
  close(running(set, "P5EA.levels"), uniq([posts[0].z[1], beams[0].z[1], rafters[0].z[1], battens[0].z[1]]), "levels: posts, beam, rafters, battens");
  assert.deepEqual(running(set, "P5EA.levels"), [2400, 2590, 2730, 2765]);
  // both rows' joints are alike, so drawn once; the beam sits on the post's top, 25 in from each of its faces
  const jv = viewOf(set, /^RAFTER OVER BEAM, ROWS 1 AND 2$/);
  close(sizes(set, jv, true), [25, 25, 90], "a beam on its post");
  // level rafters: where their beams are, and the battens along them from the end at row 1
  const rv = viewOf(set, /^RAFTER, 7 OFF/);
  close(running(set, `${rv}.battens`), uniq(battens.map((s) => middle(s.y) - rafters[0].y[0])), "battens along a level rafter");
  const by = beams.map((s) => middle(s.y)).sort((a, b) => a - b), r0 = rafters[0];
  close(sizes(set, rv, true), [by[0] - r0.y[0], by[1] - by[0], r0.y[1] - by[1], r0.y[1] - r0.y[0]].sort((a, b) => a - b), "a level rafter's beams along it");
  const said = texts(set).join(" | ");
  for (const s of ["THE BEAM SITS ON ITS TOP", "BELOW: FROM END TO END, TO THE CENTRE LINE OF EACH BEAM IT SITS", "KNEE BRACE, MARK 5, 4 PLACES", "TOP OF BATTENS", "BOTH ENDS 45° TO THE EDGE"]) assert.ok(said.includes(s), `on top: "${s}" is on the sheets`);
  assert.deepEqual(listed(set), cutRows(g));
}

// ---- falling 5 degrees away from the wall, the rafters' ends cut square ----
{
  const g = made({ ...slope, tag: "P4", battens: false, pitch: -5, rafters: { ...slope.rafters, ends: "square" } }), set = drawn(g.payload), S = solids(g);
  passes(set, "falling");
  const beam = S.find((s) => s.name === "Beam")!, ledger = S.find((s) => s.name === "Ledger")!;
  assert.ok(beam.z[1] < ledger.z[1], "the beam is lower than the ledger");
  close(running(set, "P4EB.levels").slice(0, 2), [beam.z[0], beam.z[1]], "row 2's beam, lower");
  const flat = texts(set).join(" ");
  assert.ok(/THE RAFTERS FALL 5° FROM ROW 1 TO ROW 2/.test(flat) && /FALLING 5° TO THE RIGHT/.test(flat) && !/PLUMB CUT 85°/.test(flat), "falls, square ends");
  near(Math.max(...sizes(set, viewOf(set, /^RAFTER, 7 OFF/), true)), g.facts.rafters.length_mm, 0.06);
}

// ---- three rows of posts, set out from the far end: the corner is at the right, both elevations on one sheet ----
{
  const g = made({ ...p0, tag: "P7", material: "pine", outline: { length: 9000, width: 5400 }, posts: { size: [140, 140], height: 2700, x: [150, 3050, 5950, 8850], y: [150, 2700, 5250] }, beams: { size: [240, 90], bearing: "on_top", overhang: [200, 200] }, rafters: { size: [190, 45], spacing: 450, set_out_from: "end", overhang: [300, 300], ends: "square" } }), set = drawn(g.payload), S = solids(g), F = frameOf(S);
  passes(set, "big");
  assert.deepEqual(titles(set), ["PERGOLA P7 POSTS AND BEAMS PLAN", "PERGOLA P7 RAFTER PLAN", "PERGOLA P7 ELEVATIONS", "PERGOLA P7 JOINTS", "PERGOLA P7 MEMBERS LAID FLAT", "PERGOLA P7 CUTTING LIST AND SCHEDULE"]);
  assert.deepEqual(set.sheets.slice(0, 3).map((s) => s.meta.views[0].scale), [50, 50, 50]);
  close(running(set, "P7P1.cols"), [...uniq(S.filter((s) => s.name === "Post").map((s) => F.x1 - middle(s.x))), F.x1 - F.x0], "post lines from the right");
  close(running(set, "P7P2.rafters"), [...uniq(S.filter((s) => s.name === "Rafter").map((s) => F.x1 - middle(s.x))), F.x1 - F.x0], "rafter centres from the right");
  const said = texts(set).join(" | ");
  for (const s of ["4 x 3 GRID, 12 POSTS; THE RAFTERS ARE NOT DRAWN", "P7 LEVELS ABOVE THE GROUND", "RAFTER OVER BEAM, ROWS 1, 2 AND 3"]) assert.ok(said.includes(s), `big: "${s}" is on the sheets`);
  assert.ok(/THE SET-OUT CORNER IS THE BOTTOM RIGHT CORNER OF THE FRAME/.test(said.replace(/ \| /g, " ")));
}

// ---- awkward sizes: halves of a millimetre and a 7.5 degree pitch are written to one place and still measure the model ----
{
  const g = made({ ...p0, tag: "P8", material: "pine", outline: { length: 3412.5, width: 2687.5 }, posts: { size: [112.5, 112.5], height: 2337.5, x: [87.5, 3325], y: [112.5, 2512.5] }, beams: { size: [187.5, 62.5], bearing: "housed", housing_depth: 27.5, overhang: [112.5, 87.5] }, rafters: { size: [137.5, 42.5], spacing: 512.5, set_out_from: "end", overhang: [162.5, 212.5], seat: 47.5, ends: "plumb" }, pitch: 7.5 }), set = drawn(g.payload), S = solids(g), F = frameOf(S);
  passes(set, "awkward sizes");
  close(running(set, "P8P2.rafters"), [...uniq(S.filter((s) => s.name === "Rafter").map((s) => F.x1 - middle(s.x))), F.x1 - F.x0], "awkward rafter centres");
  const said = texts(set);
  assert.ok(said.includes("3412.5") && said.some((s) => /HOUSED 27\.5 DEEP x 187\.5 HIGH/.test(s)) && said.some((s) => /SEAT 47\.5 LEVEL ON THE BEAM/.test(s)) && said.some((s) => /RISING 7\.5° TO THE RIGHT/.test(s)));
  for (const s of said) for (const x of s.matchAll(/(\d+(?:\.\d+)?)°/g)) assert.ok([7.5, 82.5, 90].includes(Number(x[1])), `"${s}"`);
  assert.deepEqual(listed(set), cutRows(g));
}

// ---- in an arrangement a pergola is an outline on the frame plan, as any piece that is not a wall or a roof ----
{
  const turn = newTurn(), tools = workshopTools({ ...newTurnCtx(), turn });
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
  const style = { name: "Test", studs: [90, 45], spacing: 450, set_out_from: "start", bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, corners: { through: 2, between: 1, free: 1, junction: 2 }, jamb_studs: 1, jack_studs: 1, sill_trimmer: { size: [90, 45], on: "flat" }, lintels: [{ up_to: 2400, size: [190, 45], pieces: 2, on: "edge" }] };
  const wall = makeWallFrame({ tag: "W1", length: 6000, height: 2700, style, start: { meets: "free" }, end: { meets: "free" } });
  assert.ok(!("error" in wall), "error" in wall ? wall.error : "");
  const w = showModel(turn, { title: "Sample wall W1", payload: (wall as { payload: ModelPayload }).payload }), pergola = showModel(turn, { title: "Sample pergola", payload: made({ ...p0, material: "pine" }).payload });
  assert.ok("item" in w && "item" in pergola);
  const arr = await call("arrange_models", { title: "Sample wall and pergola", base: { length: 8000, width: 6000 }, pieces: [{ item: w.item.id, name: "W1", at: [0, 0] }, { item: pergola.item.id, name: "Pergola", at: [500, 500] }] });
  assert.equal(arr.error, undefined, String(arr.error));
  const out = await makeShopDrawing(turn, { model: arr.item, client: "Sample client", project: "Sample pergola job", materials: { all: "Sample pine" }, asked: true });
  assert.equal(out.error, undefined, String(out.error));
  assert.deepEqual(out.sheets, ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "MEMBER SCHEDULE"]);
  assert.equal((out as { not_drawn?: string }).not_drawn, "Pergola is on the plan as an outline only: not a wall frame, so no elevation");
}
function near(a: number, b: number, tol = 0.06) { assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`); }
console.log("pergola sheets ok");
