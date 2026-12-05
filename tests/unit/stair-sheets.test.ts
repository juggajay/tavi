// Stair drawings (stair-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): a straight stair with cut strings, a
// quarter-turn and a dog-leg with a framed landing, a housed stair, and an open one whose top tread is level with the
// floor above. The sheets and their titles; every check passing with the PDF and DXF read back; the levels, the goings,
// the strings' marks, the housings and the schedule each equal to what the model's own parts measure, worked out here
// from the parts' places and cuts (not by the drawing code); a model that no longer matches its values refused; a stair
// check failing when its sheet is wrong; nothing on a sheet claiming a size is adequate. Then what the person building it needs
// besides: where each string sits across its flight (on the plan), a framed landing's own frame plan and levels, a
// guard's set-out, heights and baluster lengths, and a stair drawn as a piece of an arrangement; each compared with
// what the built solids measure, and check F16 failing on a set broken each way. Made-up names and sizes.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { makeStair, type StairMade } from "../../src/workshop/stair.js";
import { FrameError, makeFrameSet } from "../../src/shared/drawing/frames.js";
import { checkFrameSet, plainFailures } from "../../src/shared/drawing/frame-checks.js";
import { summary } from "../../src/shared/drawing/checks.js";
import { setPdf } from "../../src/drawings/pdf.js";
import { readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import { ownFrames } from "../../src/shared/model3d/drawing-support.js";
import type { DrawingSet } from "../../src/shared/drawing/sheets.js";
import { mm, type Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { assemble, pieceParts, type Piece } from "../../src/workshop/arrange.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { workshopTools } from "../../src/workshop/tools.js";
import { showModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing } from "../../src/brain/shopTools.js";
import { quarterInput, stairInput } from "./maker-fixtures.js";

const made = (raw: unknown): StairMade => {
  const r = makeStair(JSON.parse(JSON.stringify(raw)));
  assert.ok(!("error" in r), "error" in r ? r.error : "");
  return r as StairMade;
};
const drawn = (payload: ModelPayload, title = "Sample stair") => makeFrameSet({ model: payload, frames: ownFrames(payload), title, number: "SAM-SD-007", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample stair job", client: "Sample client", drawn: "AB", date: "04.12.26", materials: { all: "Sample hardwood" } });
const titles = (set: DrawingSet) => set.sheets.map((s) => s.meta.title.replace(/^.* – /, ""));
const texts = (set: DrawingSet, sheet?: number) => set.sheets.filter((s) => sheet === undefined || s.meta.sheet === sheet).flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
const running = (set: DrawingSet, chain: string) => set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.chain === `${chain}~running`).map((d) => d.value)).sort((a, b) => a - b);
const close = (a: number[], b: number[], what: string) => {
  assert.equal(a.length, b.length, `${what}: ${a.length} on the sheet, ${b.length} in the model`);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 0.06, `${what}: ${v} on the sheet, ${b[i]} in the model`));
};
function passes(set: DrawingSet, what: string) {
  const checks = checkFrameSet(set, { pdf: setPdf(set.sheets, { title: "test" }), dxf: readDxf(setDxf(set)) });
  assert.ok(checks.every((c) => c.ok), `${what}: ${summary(checks.filter((c) => !c.ok))}`);
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F9", "F10", "F16"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
  assert.ok(!checks.some((c) => ["F4", "F6", "F7"].includes(c.id) && !c.ok));
  // nothing says or implies a size is adequate; the standing note says whose that is
  const all = texts(set).join(" ");
  assert.equal(/\b(ADEQUATE|COMPLIES|COMPLIANT|CERTIFIED|SUITABLE|SAFE|STRONG ENOUGH)\b/.exec(all)?.[0], undefined, what);
  assert.ok(set.sheets.every((s) => /NOT A STRUCTURAL DESIGN OR CERTIFICATION/.test(texts(set, s.meta.sheet).join(" "))), what);
  return checks;
}
/** A box part's low corner and size, as the model has them. */
const boxOf = (m: ModelPayload, id: string) => {
  const p = m.parts.find((q) => q.id === id)!;
  assert.equal(p.stock.type, "box", id);
  return { at: p.at ?? [0, 0, 0], size: (p.stock as { size: number[] }).size };
};
const idsOf = (m: ModelPayload, re: RegExp) => m.parts.filter((p) => re.test(p.id)).map((p) => p.id);

// ---- a straight stair with cut strings ----
{
  const t0 = Date.now(), st = made(stairInput()), m = st.payload, set = drawn(m);
  assert.ok(Date.now() - t0 < 30000);
  assert.deepEqual(titles(set), ["STAIR S1 PLAN AND STEP DETAIL", "STAIR S1 FLIGHT F1", "STAIR S1 STRINGS", "STAIR S1 SCHEDULE"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.views.map((v) => v.title)), [["S1 STAIR PLAN", "STEP DETAIL, FLIGHT F1"], ["FLIGHT F1 SEEN FROM ITS RIGHT-HAND SIDE"], ["CUT STRING, FLIGHT F1, 2 OFF, MARK 1", "FOOT OF STRING, MARK 1", "TOP OF STRING, MARK 1"], []]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["stair-plan", "stair-flight", "stair-strings", "stair-schedule"]);
  assert.equal(set.sheets[1].meta.views[0].scale, 20, "the flight at 1:20");
  passes(set, "straight");
  // every tread's level is its top in the model (its low corner's height and its thickness), and the floor above as given
  const tops = idsOf(m, /^F1-T\d+$/).map((id) => boxOf(m, id).at[2] + boxOf(m, id).size[2]).sort((a, b) => a - b);
  assert.equal(tops.length, 14);
  close(running(set, "S1F1.levels"), [...tops, 2700], "levels");
  // the running sizes along the floor are from riser 1's face to each riser's face
  const faces = idsOf(m, /^F1-R\d+$/).map((id) => boxOf(m, id).at[0]).sort((a, b) => a - b);
  assert.equal(faces.length, 15);
  close(running(set, "S1F1.goings"), faces.slice(1).map((f) => f - faces[0]), "goings");
  assert.equal(running(set, "S1F1.goings").at(-1), 3640);
  // the string's marks are where its step cuts meet its top edge (the first point of each cut, along its own length),
  // then its long point: the maker's facts say the same
  const string = m.parts.find((p) => p.id === "F1-S1")!, fact = st.facts.stringers[0];
  const tips = (string.cuts ?? []).map((c) => (c as { points: number[][] }).points[0][0]).sort((a, b) => a - b);
  close(running(set, "S1T1.marks"), [...tips, fact.overall_mm], "string marks");
  close(tips, fact.marks.map((x) => x.rise_line_mm), "the maker's marks");
  const said = texts(set).join(" | ");
  for (const s of ["15 RISES OF 180 = 2700, 14 GOINGS OF 260 = 3640", "PITCH 34.7°", "STRING 300 x 45, MARK 1", "300 x 45, 4404.4 LONG POINT TO LONG POINT", "14 STEPS, 316.2 APART ALONG THE TOP EDGE", "FOOT: PLUMB CUT 55.3° TO THE EDGE", "FOOT: LEVEL CUT 34.7° TO THE EDGE", "TOP: PLUMB CUT 55.3° TO THE EDGE", "LEVEL CUT 34.7° TO THE EDGE,", "260 LONG", "180 LONG", `${mm(fact.throat_mm!)} LEFT UNDER THE HEEL,`, "F1 UP", "FLOOR ABOVE (AS GIVEN)", "TREAD 2: 303 x 40", "RISER 18 THICK,", "ITS FACE 25 BEHIND THE NOSING"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
  // the step detail's rise, going and tread thickness, between two treads of the model
  const t2 = boxOf(m, "F1-T2"), t3 = boxOf(m, "F1-T3");
  const step = set.sheets[0].meta.dims.filter((d) => d.view === "S1F1D").map((d) => d.value).sort((a, b) => a - b);
  close(step, [t2.size[2], t3.at[2] - t2.at[2], t3.at[0] - t2.at[0]].sort((a, b) => a - b), "step detail");
  // the schedule: every mark, its count and its length as the model's parts have them
  const sched = set.sheets[3].meta.schedule!;
  assert.deepEqual(sched.map((r) => [r.mark, r.qty]), set.marks.map((mk) => [mk.mark, mk.parts.length]));
  assert.equal(sched.reduce((n, r) => n + r.qty, 0), m.parts.length);
  for (const r of sched) for (const i of set.marks.find((mk) => mk.mark === r.mark)!.parts) assert.ok(Math.abs(st.facts.schedule[i].length_mm - r.L) < 0.06, `${m.parts[i].id} is ${st.facts.schedule[i].length_mm} long, the schedule says ${r.L}`);
  // a model that isn't the one its values make is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(m)) as ModelPayload;
  moved.parts[3].at = [moved.parts[3].at![0] + 5, moved.parts[3].at![1], moved.parts[3].at![2]];
  assert.throws(() => drawn(moved), (e) => e instanceof FrameError && /S1's model doesn't match its own values/.test(e.message));
  // each stair check fails when its sheet is wrong: a level dropped from the flight, a count changed in the schedule
  const wrong = drawn(m);
  const lv = wrong.sheets[1].meta.dims.findIndex((d) => d.chain === "S1F1.levels~running");
  wrong.sheets[1].meta.dims.splice(lv, 1);
  wrong.sheets[3].meta.frame!.table![0].qty += 1;
  const failed = checkFrameSet(wrong).filter((c) => !c.ok && c.id.startsWith("F"));
  assert.deepEqual(failed.map((c) => c.id), ["F9", "F10"]);
  assert.match(plainFailures(failed), /a stair's schedule doesn't count or measure what its model has .*a stair's levels, goings, string marks or angles/);
}

// ---- a quarter turn and a dog-leg, each with a framed landing ----
for (const [name, input, tag] of [["quarter", quarterInput(), "S2"], ["dog-leg", { ...quarterInput(), tag: "S5", layout: "half", landing: { ...quarterInput().landing, gap_mm: 100 } }, "S5"]] as const) {
  const st = made(input), m = st.payload, set = drawn(m);
  assert.deepEqual(titles(set), [`STAIR ${tag} PLAN AND STEP DETAIL`, `STAIR ${tag} FLIGHT F1`, `STAIR ${tag} FLIGHT F2`, `STAIR ${tag} LANDING`, `STAIR ${tag} STRINGS 1 OF 2`, `STAIR ${tag} STRINGS 2 OF 2`, `STAIR ${tag} SCHEDULE`], name);
  passes(set, name);
  const deck = m.parts.find((p) => p.id === "L-deck")!, deckTop = (deck.at ?? [0, 0, 0])[2] + (deck.stock.type === "box" ? deck.stock.size[2] : (deck.stock as { depth: number }).depth);
  assert.equal(deckTop, 1440);
  for (const F of ["F1", "F2"]) {
    const tops = idsOf(m, new RegExp(`^${F}-T\\d+$`)).map((id) => boxOf(m, id).at[2] + boxOf(m, id).size[2]).sort((a, b) => a - b);
    close(running(set, `${tag}${F}.levels`), F === "F1" ? [...tops, deckTop] : [deckTop, ...tops, 2700], `${name} ${F} levels`);
    // a riser's face along its flight: the second flight is turned, so its face is the low or high end of its box that way
    const turn = st.facts.flights.find((f) => f.id === F)!.turn_deg;
    const face = (id: string) => { const b = boxOf(m, id); return turn === 0 ? b.at[0] : turn === 90 ? b.at[1] : -(b.at[0] + b.size[0]); };
    const faces = idsOf(m, new RegExp(`^${F}-R\\d+$`)).map(face).sort((a, b) => a - b);
    close(running(set, `${tag}${F}.goings`), faces.slice(1).map((f) => f - faces[0]), `${name} ${F} goings`);
  }
  const said = texts(set).join(" | ");
  for (const s of ["F1 UP", "F2 UP", "LANDING", "8 RISES OF 180 = 1440, 7 GOINGS OF 260 = 1820", "7 RISES OF 180 = 1260, 6 GOINGS OF 260 = 1560", "LANDING JOIST", "LANDING TRIMMER", "LANDING POST", "FOOT OF STRING:", "1440 ABOVE THE LOWER FLOOR"]) assert.ok(said.includes(s), `${name}: "${s}" is on the sheets`);
  assert.ok(/CUT STRING, FLIGHT F1, 2 OFF, MARK \d+ .*CUT STRING, FLIGHT F2, 2 OFF, MARK \d+/.test(said), name);
  // both strings laid flat, each with its own marks; the plan's overall sizes are the model's footprint
  for (const [view, id] of [[`${tag}T1`, "F1-S1"], [`${tag}T2`, "F2-S1"]]) {
    const fact = st.facts.stringers.find((q) => q.id === id)!;
    close(running(set, `${view}.marks`), [...fact.marks.map((x) => x.rise_line_mm), fact.overall_mm], `${name} ${id} marks`);
  }
  const overall = set.sheets[0].meta.dims.filter((d) => d.view === `${tag}P` && d.overall).map((d) => d.value).sort((a, b) => a - b);
  close(overall, [...st.facts.footprint_mm].sort((a, b) => a - b), `${name} plan overall`);
}

// ---- housed strings: the housings on the face shown, each in the table at its place along the edge ----
{
  const st = made({ ...stairInput(), tag: "S3", strings: { kind: "housed", size: [290, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 40 } }), m = st.payload, set = drawn(m);
  assert.deepEqual(titles(set), ["STAIR S3 PLAN AND STEP DETAIL", "STAIR S3 FLIGHT F1", "STAIR S3 STRINGS 1 OF 2", "STAIR S3 STRINGS 2 OF 2", "STAIR S3 SCHEDULE"]);
  passes(set, "housed");
  const said = texts(set).join(" | ");
  for (const s of ["HOUSED STRING, FLIGHT F1, 2 OFF, MARK 1", "28 HOUSINGS 12 DEEP IN THE FACE SHOWN: F1-S2 AS DRAWN, THE OTHER OPPOSITE HAND", "S3 HOUSINGS, MARK 1", "STEP DETAIL, FLIGHT F1, NEAR STRING NOT SHOWN"]) assert.ok(said.includes(s), `housed: "${s}" is on the sheets`);
  // the table's rows: one a housing; the first tread housing's top front corner is the last point of the string's first
  // cut, along its own length and in from its top edge
  const table = set.sheets[3].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES");
  assert.equal(table.filter((p) => p.s === "TREAD").length, 14);
  assert.equal(table.filter((p) => p.s === "RISER").length, 14);
  const cut = (m.parts.find((p) => p.id === "F1-S2")!.cuts![0] as { points: number[][] }).points;
  const rowY = table.find((p) => p.s === "TREAD")!.at[1], row = table.filter((p) => Math.abs(p.at[1] - rowY) < 0.01).sort((a, b) => a.at[0] - b.at[0]).map((p) => p.s);
  assert.deepEqual(row, ["1", mm(cut[3][0]), mm(290 - cut[3][1]), "260", "40", "12", "TREAD"]);
  // the running sizes along its edge are to the tread housings' corners and its long point
  const corners = st.facts.stringers[1].housings.filter((h) => h.kind === "tread").length;
  assert.ok(running(set, "S3T1.marks").length >= corners - 1 && Math.abs(running(set, "S3T1.marks").at(-1)! - st.facts.stringers[1].overall_mm) < 0.06);
}

// ---- open risers, three strings, the top tread level with the floor above: goings to the nosings ----
{
  const st = made({ ...stairInput(), tag: "S4", open_risers: true, riser_mm: undefined, top_tread: "level", upper_floor_receiving_mm: undefined, total_rise_mm: 1800, risers: 10, tread: { thickness_mm: 60, nosing_mm: 25 }, strings: { kind: "cut", size: [300, 45], count: 3 } }), m = st.payload, set = drawn(m);
  passes(set, "open");
  assert.ok(!m.parts.some((p) => p.name === "Riser"));
  const treads = idsOf(m, /^F1-T\d+$/).map((id) => boxOf(m, id));
  close(running(set, "S4F1.levels"), treads.map((b) => b.at[2] + b.size[2]).sort((a, b) => a - b), "open levels");
  const fronts = treads.map((b) => b.at[0]).sort((a, b) => a - b);
  close(running(set, "S4F1.goings"), fronts.slice(1).map((f) => f - fronts[0]), "open goings");
  const said = texts(set).join(" | ");
  assert.ok(said.includes("NOSING OF TREAD 1") && said.includes("CUT STRING, FLIGHT F1, 3 OFF, MARK 1") && !said.includes("FLOOR ABOVE"), "open: its words");
}

// ================= what the person building it needs besides: strings across the flight, the landing, the guard =================
/** Each part's box as the model builds it (not through the drawing code). */
const boxes = (m: ModelPayload) => { const b = buildModel(m).parts.map((p) => p.bbox); return (id: string) => { const i = m.parts.findIndex((p) => p.id === id); assert.ok(i >= 0, id); return b[i]; }; };
const uniq = (xs: number[]) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.05);
const gaps = (xs: number[]) => { const u = uniq(xs); return u.slice(1).map((v, i) => v - u[i]); };
const sorted = (xs: number[]) => [...xs].sort((a, b) => a - b);
/** The sizes across one flight on the plan: its strings' chain. */
const across = (set: DrawingSet, tag: string, flight: string) => sorted(set.sheets.flatMap((s) => s.meta.dims.filter((d) => d.key.startsWith(`${tag}-plan-strings-${flight}:`)).map((d) => d.value)));
/** The plan sizes each string's two faces across its flight: compared with the faces of the built strings and carriages. */
function stringsOnPlan(set: DrawingSet, m: ModelPayload, tag: string, what: string) {
  const box = boxes(m);
  for (const F of [...new Set(m.parts.flatMap((p) => /^(F\d+)-S\d+$/.exec(p.id)?.[1] ?? []))]) {
    const mine = m.parts.filter((p) => p.id.startsWith(`${F}-`) && (p.name === "Stringer" || p.name === "Carriage"));
    // (a flight that runs along x has its strings side by side along y, and the other way about)
    const axis = Math.abs(Math.round(Math.cos((((mine[0].rot ?? [0, 0, 0])[2]) * Math.PI) / 180))) === 1 ? 1 : 0;
    const want = gaps(mine.flatMap((p) => [box(p.id).min[axis], box(p.id).max[axis]]));
    close(across(set, tag, F), sorted(want), `${what} ${F}: strings across the flight`);
    assert.ok(want.length >= 3, `${what} ${F}: at least two strings`);
  }
}
// two cut strings, three, a carriage between two, housed strings outside the treads, and both flights of a turning stair
{
  const s1 = made(stairInput());
  stringsOnPlan(drawn(s1.payload), s1.payload, "S1", "straight");
  assert.deepEqual(across(drawn(s1.payload), "S1", "F1"), [45, 45, 810]);
  const s4 = made({ ...stairInput(), tag: "S4", open_risers: true, riser_mm: undefined, top_tread: "level", upper_floor_receiving_mm: undefined, total_rise_mm: 1800, risers: 10, tread: { thickness_mm: 60, nosing_mm: 25 }, strings: { kind: "cut", size: [300, 45], count: 3 } });
  stringsOnPlan(drawn(s4.payload), s4.payload, "S4", "three strings");
  assert.deepEqual(across(drawn(s4.payload), "S4", "F1"), [45, 45, 45, 382.5, 382.5]);
  const s12 = made({ ...stairInput(), tag: "S12", width_mm: 1200, carriage: [240, 45] }), set12 = drawn(s12.payload);
  passes(set12, "carriage");
  stringsOnPlan(set12, s12.payload, "S12", "carriage");
  assert.deepEqual(across(set12, "S12", "F1"), [45, 45, 45, 532.5, 532.5]);
  assert.ok(texts(set12, 1).join(" ").includes("TO THE FACES OF ITS STRINGS AND CARRIAGE"));
  const s3 = made({ ...stairInput(), tag: "S3", strings: { kind: "housed", size: [290, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 40 } });
  stringsOnPlan(drawn(s3.payload), s3.payload, "S3", "housed");
  assert.deepEqual(across(drawn(s3.payload), "S3", "F1"), [45, 45, 900], "housed: 900 clear between the strings' inside faces");
  const s2 = made(quarterInput()), set2 = drawn(s2.payload);
  stringsOnPlan(set2, s2.payload, "S2", "quarter");
  // a string's face taken off the plan: F16 says so
  const wrong = drawn(s2.payload);
  wrong.sheets[0].meta.dims = wrong.sheets[0].meta.dims.filter((d) => !d.key.startsWith("S2-plan-strings-F2:"));
  const f16 = checkFrameSet(wrong).find((c) => c.id === "F16")!;
  assert.ok(!f16.ok && f16.why.some((w) => /S2 F2: a string's face .* across the flight isn't sized on the plan/.test(w)), f16.why.join("; "));
  assert.match(plainFailures([f16]), /a stair's string positions, landing or guard on its sheets aren't the model's/);
}

// ---- a framed landing: its own frame plan with running sizes from its corner, its levels, its members ----
for (const [name, input, tag, posts] of [["quarter", quarterInput(), "S2", 4], ["dog-leg on walls", { ...quarterInput(), tag: "S5", layout: "half", landing: { ...quarterInput().landing, gap_mm: 100, support: "walls", post: undefined } }, "S5", 0]] as const) {
  const st = made(input), m = st.payload, set = drawn(m), box = boxes(m);
  const sheet = set.sheets.find((s) => s.meta.frame?.kind === "stair-landing")!;
  assert.deepEqual(sheet.meta.views.map((v) => v.title), [`${tag} LANDING FRAME PLAN`, "LANDING SEEN FROM THE RIGHT-HAND SIDE OF FLIGHT F1"], name);
  if (posts === 0) passes(set, name);
  const trims = idsOf(m, /^L-trim\d+$/).map(box), joists = idsOf(m, /^L-J\d+$/).map(box), ps = idsOf(m, /^L-P\d+$/).map(box), deck = box("L-deck");
  assert.equal(ps.length, posts, name);
  // the frame is over its trimmers and joists; the running sizes start at its low corner and end at its far face
  const x0 = Math.min(...trims.map((b) => b.min[0])), x1 = Math.max(...trims.map((b) => b.max[0])), y0 = Math.min(...joists.map((b) => b.min[1])), y1 = Math.max(...joists.map((b) => b.max[1]));
  close(running(set, `${tag}LP.trimmers`), [...sorted(trims.map((b) => (b.min[0] + b.max[0]) / 2 - x0)), x1 - x0], `${name}: trimmer centres`);
  close(running(set, `${tag}LP.joists`), [...sorted(joists.map((b) => (b.min[1] + b.max[1]) / 2 - y0)), y1 - y0], `${name}: joist centres`);
  assert.equal(running(set, `${tag}LP.trimmers`).at(-1), 1000, `${name}: the landing is 1000 long`);
  // along the top: the deck's nose past the frame, the trimmers' and the posts' faces
  const top = sorted(sheet.meta.dims.filter((d) => d.view === `${tag}LP` && !d.chain?.includes("~running") && Math.abs(d.line[0][1] - d.line[1][1]) < 1e-6).map((d) => d.value));
  close(top, sorted(gaps([deck.min[0], deck.max[0], ...trims.flatMap((b) => [b.min[0], b.max[0]]), ...ps.flatMap((b) => [b.min[0], b.max[0]])])), `${name}: faces along the top`);
  assert.equal(top[0], 43, `${name}: the deck's nose is the riser and the nosing past the frame`);
  // its levels above the lower floor: tops and undersides of its own members
  const levels = uniq([...(ps.length ? [Math.max(...ps.map((b) => b.max[2]))] : []), Math.min(...trims.map((b) => b.min[2])), Math.min(...joists.map((b) => b.min[2])), Math.max(...trims.map((b) => b.max[2])), deck.max[2]]);
  close(running(set, `${tag}LS.levels`), levels, `${name}: levels`);
  assert.deepEqual(levels, [1210, 1260, 1400, 1440], name);
  const said = texts(set, sheet.meta.sheet).join(" | ");
  for (const s of ["TOP OF DECK 1440 ABOVE THE LOWER FLOOR. DECK 40 THICK, MARK 1: THE THIN CHAIN LINE", `2 TRIMMERS 190 x 90, ${joists.length} JOISTS 140 x 45 BETWEEN THEM`, posts ? "4 POSTS 90 x 90 UNDER THE TRIMMERS (DASHED)" : "NO POSTS: THE TRIMMERS BEAR ON WALLS AT THEIR ENDS (THE WALLS ARE NOT DRAWN)", "FLIGHT F1 ARRIVES", "FLIGHT F2 LEAVES", "TOP OF DECK (LANDING)", posts ? "TOP OF POSTS, UNDERSIDE OF TRIMMERS" : "UNDERSIDE OF TRIMMERS", "UNDERSIDE OF JOISTS", "TOP OF TRIMMERS AND JOISTS"]) assert.ok(said.includes(s), `${name}: "${s}" is on the landing sheet`);
  assert.ok(posts > 0 || said.includes("ON WALLS (NOT DRAWN)"), name);
  // every landing member is in the schedule, said to be the landing's
  const rows = set.sheets.at(-1)!.meta.schedule!, marks = new Set(set.marks.filter((mk) => mk.parts.some((i) => /^L-/.test(m.parts[i].id))).map((mk) => mk.mark));
  assert.ok(marks.size >= (posts ? 4 : 3) && [...marks].every((mk) => rows.some((r) => r.mark === mk)), name);
  assert.ok(texts(set, set.sheets.length).filter((s) => s === "LANDING").length >= marks.size, `${name}: each landing row says LANDING`);
  // F16 fails on a landing sheet that is wrong: a joist's centre dropped, a level that is no member's
  const wrong = drawn(m), ws = wrong.sheets.find((s) => s.meta.frame?.kind === "stair-landing")!;
  ws.meta.dims.splice(ws.meta.dims.findIndex((d) => d.chain === `${tag}LP.joists~running`), 1);
  ws.meta.dims.find((d) => d.chain === `${tag}LS.levels~running`)!.value += 7;
  const f16 = checkFrameSet(wrong).find((c) => c.id === "F16")!;
  assert.ok(!f16.ok && f16.why.some((w) => /the landing's joists on its plan .* aren't the model's/.test(w)) && f16.why.some((w) => /landing level \d+ isn't the top or the underside of any of its members/.test(w)), f16.why.join("; "));
}

// ---- a guard: seen from outside, its balusters set out from the newel, its heights, its rail and balusters laid flat ----
const guardOf = (side: string, more: Record<string, unknown> = {}) => ({ flight: 1, side, newel: [90, 90], newel_height_mm: 1200, rail: [65, 42], height_mm: 900, baluster: [32, 32], spacing_mm: 130, first_gap_mm: 90, ...more });
{
  const st = made({ ...stairInput(), tag: "S6", guards: [guardOf("left")] }), m = st.payload, set = drawn(m), box = boxes(m);
  // (the guard the maker calls left stands on the low side across the flight, which is on the right of someone going up
  // with the flight running along x and z up: the sheets name the side its solids are on)
  assert.deepEqual(titles(set), ["STAIR S6 PLAN AND STEP DETAIL", "STAIR S6 FLIGHT F1", "STAIR S6 GUARD, FLIGHT F1, LEFT", "STAIR S6 GUARD, FLIGHT F1, LEFT, MEMBERS", "STAIR S6 STRINGS", "STAIR S6 SCHEDULE"]);
  assert.deepEqual(set.sheets.map((s) => s.meta.frame?.kind), ["stair-plan", "stair-flight", "stair-guard", "stair-guard", "stair-strings", "stair-schedule"]);
  assert.deepEqual(set.sheets.slice(2, 4).map((s) => s.meta.views.map((v) => v.title.replace(/MARK \d+/, "MARK n"))), [["GUARD, FLIGHT F1, LEFT-HAND SIDE GOING UP"], ["RAIL, 1 OFF, MARK n", "BALUSTER, 13 OFF, MARK n"]]);
  passes(set, "guard");
  const n1 = box("F1-GL-N1"), n2 = box("F1-GL-N2"), rail = box("F1-GL-H"), bals = idsOf(m, /^F1-GL-B\d+$/).map(box).sort((a, b) => a.min[0] - b.min[0]);
  assert.ok(n1.min[1] >= box("F1-T1").max[1] - 1e-6, "a left guard stands on the left going up: the high side across the flight");
  assert.equal(bals.length, 26);
  // running sizes from the lower newel's inside face to each baluster's near face, then the upper newel's inside face
  close(running(set, "S6G1.balusters"), [...bals.map((b) => b.min[0] - n1.max[0]), n2.min[0] - n1.max[0]], "balusters from the newel");
  assert.deepEqual(running(set, "S6G1.balusters").slice(0, 3), [90, 220, 350]);
  // the clear gaps said are the maker's own
  const clear = st.facts.guards[0].clear_gaps_mm!;
  // (a note in the column is on several lines: read as one run of words)
  const said = texts(set).join(" "), sheet3 = texts(set, 3).join(" ");
  for (const s of [`26 BALUSTERS 32 x 32 AT 130 CENTRES: FIRST GAP ${mm(clear[0])}, THEN ${mm(clear[1])} CLEAR, LAST GAP ${mm(clear.at(-1)!)}`, "ITS TOP 900 PLUMB", "ABOVE THE NOSING LINE", "NOSING LINE", "INSIDE FACE OF NEWEL", "LOWER FLOOR", "PITCH 34.7°", "NAMED F1-GL- IN THE MODEL", "BOTH ENDS PLUMB CUT 55.3° TO THE EDGE", "ENDS: CUT TO THE SLOPE, 55.3° TO THE EDGE AND SQUARE", "FIXINGS, ANY GUARD NOT MODELLED AND STRUCTURAL ADEQUACY BY OTHERS.", "A GUARD'S HEIGHTS AND GAPS ARE DRAWN AS MODELLED AND ARE NOT JUDGED HERE."]) assert.ok(said.includes(s), `guard: "${s}" is on the sheets`);
  assert.equal(clear[0], 90);
  // the rail's top is 900 plumb above the nosings: its top edge over the front of a tread, less that tread's top
  const t5 = box("F1-T5"), slope = (rail.max[2] - rail.min[2] - 65 / Math.cos((st.facts.flights[0].pitch_deg * Math.PI) / 180)) / (rail.max[0] - rail.min[0]);
  assert.ok(Math.abs(rail.max[2] - (rail.max[0] - t5.min[0]) * slope - t5.max[2] - 900) < 0.01, "the model's rail is 900 above the nosings");
  // each newel's height beside it, and where the lower one starts along the flight
  close(sorted(set.sheets[2].meta.dims.filter((d) => d.key.startsWith("S6-F1-GL-N")).map((d) => d.value)), [n1.max[2] - n1.min[2], n2.max[2] - n2.min[2]], "newel heights");
  assert.ok(sheet3.includes(`THE LOWER ONE STARTS ${mm(n1.min[0] - box("F1-R1").min[0])} PAST THE FACE OF RISER 1`) && n1.min[0] - box("F1-R1").min[0] === 18);
  // the rail laid flat: long point to long point as the schedule has it, and its top edge
  const railFact = st.facts.schedule.find((q) => q.id === "F1-GL-H")!, railDims = sorted(set.sheets[3].meta.dims.filter((d) => d.view === "S6G1R").map((d) => d.value));
  close(railDims, sorted([65, railFact.length_mm, Math.hypot(rail.max[0] - rail.min[0], (rail.max[0] - rail.min[0]) * slope)]), "rail laid flat");
  assert.ok(said.includes(`65 x 42, ${mm(railFact.length_mm)} LONG POINT TO LONG POINT, ${mm(railDims[1])} ALONG ITS TOP EDGE`));
  // every baluster's long and short sides are in the table: its own outline's two heights (a prism cut to the slope)
  const sides = m.parts.filter((p) => /^F1-GL-B\d+$/.test(p.id)).map((p) => { const pts = (p.stock as { points: number[][] }).points; return [pts[2][1], pts[3][1]]; });
  const table = set.sheets[3].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES").map((p) => p.s);
  for (const [long, short] of sides) assert.ok(table.includes(mm(long)) && table.includes(mm(short)) && long > short, `a baluster ${long} and ${short} long is in the table`);
  assert.equal(new Set(sides.map((x) => mm(x[0]))).size, 2, "two different balusters");
  assert.deepEqual(table.filter((s) => /^\d+(, \d+)+$/.test(s)), ["1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25", "2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26"]);
  // the longest baluster laid flat: its long and short sides and its width
  close(sorted(set.sheets[3].meta.dims.filter((d) => d.view === "S6G1B").map((d) => d.value)), sorted([32, Math.max(...sides.map((x) => x[0])), Math.max(...sides.map((x) => x[1]))]), "baluster laid flat");
  // F16 fails on a guard sheet that is wrong: a baluster's size dropped, a newel's height changed, a wrong count
  const wrong = drawn(m), ws = wrong.sheets[2];
  ws.meta.dims.splice(ws.meta.dims.findIndex((d) => d.chain === "S6G1.balusters~running"), 1);
  ws.meta.dims.find((d) => d.key.startsWith("S6-F1-GL-N1:"))!.value = 1100;
  for (const p of ws.prims) if (p.t === "text" && p.s.startsWith("26 BALUSTERS ")) p.s = p.s.replace("26 BALUSTERS", "25 BALUSTERS");
  const f16 = checkFrameSet(wrong).find((c) => c.id === "F16")!;
  for (const re of [/guard F1-GL's running sizes .* aren't its balusters' faces in the model/, /guard F1-GL's newel 1 is 1200 high in the model, 1100 on its sheet/, /guard F1-GL is said to have 25 balusters, the model has 26/]) assert.ok(!f16.ok && f16.why.some((w) => re.test(w)), `${re}: ${f16.why.join("; ")}`);
  // the rail's height written wrong, a table without a baluster's length
  const wrong2 = drawn(m);
  for (const p of wrong2.sheets[2].prims) if (p.t === "text" && p.s === "ITS TOP 900 PLUMB") p.s = "ITS TOP 950 PLUMB";
  wrong2.sheets[3].prims = wrong2.sheets[3].prims.filter((p) => !(p.t === "text" && p.layer === "TABLES" && p.s === mm(sides[1][0])));
  const again = checkFrameSet(wrong2).find((c) => c.id === "F16")!;
  for (const re of [/guard F1-GL's top is written as 950 above the nosing line, the model measures 900/, /guard F1-GL has a baluster with a side .* long, which its table doesn't give/]) assert.ok(!again.ok && again.why.some((w) => re.test(w)), `${re}: ${again.why.join("; ")}`);
}
// a guard each side made alike is drawn once, for both; different ones each have their sheets; a rail on its own
{
  const both = made({ ...stairInput(), tag: "S8", guards: [guardOf("left"), guardOf("right")] }), set = drawn(both.payload);
  assert.deepEqual(titles(set).slice(2, 4), ["STAIR S8 GUARD, FLIGHT F1", "STAIR S8 GUARD, FLIGHT F1, MEMBERS"]);
  passes(set, "guards both sides");
  const said = texts(set).join(" ");
  for (const s of ["GUARD, FLIGHT F1, BOTH SIDES", "NAMED F1-GL- AND F1-GR- IN THE MODEL: THE OTHER SIDE THE SAME, OPPOSITE HAND", "S8 BALUSTERS, FLIGHT F1, BOTH SIDES"]) assert.ok(said.includes(s), `both sides: "${s}"`);
  assert.ok(set.sheets[3].meta.views.some((v) => /^RAIL, 2 OFF, MARK \d+$/.test(v.title)) && set.sheets[3].meta.views.some((v) => /^BALUSTER, 26 OFF, MARK \d+$/.test(v.title)));
  // different guards: centres that give many different balusters on one side, no newels on the other
  const odd = made({ ...stairInput(), tag: "S9", guards: [guardOf("right", { spacing_mm: 110, first_gap_mm: 60 }), guardOf("left", { newel: undefined, newel_height_mm: undefined })] }), oddSet = drawn(odd.payload);
  passes(oddSet, "two different guards");
  assert.equal(titles(oddSet).filter((t) => / GUARD, /.test(t)).length, 5, titles(oddSet).join(" "));
  const oddSaid = texts(oddSet).join(" ");
  for (const s of ["GUARD, FLIGHT F1, RIGHT-HAND SIDE GOING UP", "GUARD, FLIGHT F1, LEFT-HAND SIDE GOING UP", "LOW END OF RAIL", "INSIDE FACE OF NEWEL"]) assert.ok(oddSaid.includes(s), `different guards: "${s}"`);
  // (a rail or baluster the same as one already laid flat is not drawn twice: no size is given twice)
  assert.equal(oddSet.sheets.flatMap((s) => s.meta.views).filter((v) => /^RAIL, /.test(v.title)).length, 2);
  const railOnly = made({ ...stairInput(), tag: "S13", guards: [{ flight: 1, side: "right", rail: [65, 42], height_mm: 900 }] }), railSet = drawn(railOnly.payload);
  passes(railSet, "a rail on its own");
  assert.ok(texts(railSet).join(" ").includes("ITS TOP 900 PLUMB") && !texts(railSet).join(" ").includes("BALUSTERS"));
  // on a turning stair: a guard on each flight, the second flight's standing on the landing
  const turning = made({ ...quarterInput(), tag: "S10", guards: [guardOf("right"), { ...guardOf("left"), flight: 2 }] }), turnSet = drawn(turning.payload);
  passes(turnSet, "guards on a turning stair");
  const tb = boxes(turning.payload), n1 = tb("F2-GL-N1"), bs = idsOf(turning.payload, /^F2-GL-B\d+$/).map(tb).sort((a, b) => a.min[1] - b.min[1]);
  // (the second flight runs along y: its balusters' near faces from the newel's inside face)
  const view = Object.entries(turnSet.frames!.stairs[0].guarded).find(([, g]) => g.ids.includes("F2-GL"))![0];
  close(running(turnSet, `${view}.balusters`), [...bs.map((b) => b.min[1] - n1.max[1]), tb("F2-GL-N2").min[1] - n1.max[1]], "second flight's balusters");
  assert.ok(texts(turnSet).includes("LANDING") && n1.min[2] === 1440, "the second flight's guard stands on the landing");
}

// ---- a stair as a piece of an arrangement: its own sheets, drawn the way it was made, numbered as the arrangement is ----
{
  const st = made({ ...quarterInput(), guards: [guardOf("right")] });
  const wall = makeWallFrame({ tag: "W1", length: 4800, height: 2700, studs: [90, 45], spacing: 450, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { heights: [1350], size: [90, 45] }, start: { studs: 1 }, end: { studs: 1 } }) as { payload: ModelPayload };
  assert.ok(wall.payload, JSON.stringify(wall));
  const piece = (name: string, payload: ModelPayload, at: [number, number, number], turn: number): Piece => { const pp = pieceParts(payload, name)!; return { name, item: `itm_${name}`, title: name, at, turn, size: pp.size, parts: pp.parts }; };
  const arr = assemble([piece("W1", wall.payload, [0, 0, 0], 0), piece("Steps", st.payload, [600, 400, 0], 90)], [6000, 5000, 100]).payload;
  const input = (model: ModelPayload) => ({ model, frames: [{ piece: "W1", params: wall.payload.made_by!.params as Record<string, unknown> }, { piece: "Steps", params: st.payload.made_by!.params as Record<string, unknown>, kind: "stair" as const }], title: "Sample wall and steps", number: "SAM-SD-008", revision: "P1", status: "PRELIMINARY" as const, revisions: [{ rev: "P1", date: "05.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample stair job", client: "Sample client", drawn: "AB", date: "05.12.26", materials: { all: "Sample hardwood" } });
  const set = makeFrameSet(input(arr));
  assert.deepEqual(titles(set), ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "MEMBER SCHEDULE", "STAIR S2 PLAN", "STAIR S2 FLIGHT F1", "STAIR S2 FLIGHT F2", "STAIR S2 STEP DETAILS", "STAIR S2 LANDING", "STAIR S2 GUARD, FLIGHT F1, RIGHT", "STAIR S2 GUARD, FLIGHT F1, RIGHT, MEMBERS", "STAIR S2 STRINGS 1 OF 2", "STAIR S2 STRINGS 2 OF 2", "STAIR S2 SCHEDULE"]);
  const checks = checkFrameSet(set, { pdf: setPdf(set.sheets, { title: "test" }), dxf: readDxf(setDxf(set)) });
  assert.ok(checks.every((c) => c.ok), summary(checks.filter((c) => !c.ok)));
  for (const id of ["F1", "F4", "F5", "F9", "F10", "F16"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${id} ran`);
  // the stair's sizes are its own (the arrangement turns it a quarter and moves it: its sheets don't change)
  const alone = drawn(st.payload);
  for (const chain of ["S2F1.goings", "S2F1.levels", "S2F2.goings", "S2LP.trimmers", "S2LP.joists", "S2LS.levels", "S2T1.marks"]) close(running(set, chain), running(alone, chain), `in the arrangement: ${chain}`);
  assert.ok(running(set, "S2F1.goings").length === 7);
  // its schedule counts the stair's own parts, by the arrangement's part numbers
  const stairIds = new Set(arr.arrangement!.pieces.find((p) => p.name === "Steps")!.parts), want = set.marks.map((mk) => [mk.mark, mk.parts.filter((i) => stairIds.has(arr.parts[i].id)).length]).filter(([, n]) => n > 0);
  assert.deepEqual(set.sheets.at(-1)!.meta.schedule!.map((r) => [r.mark, r.qty]), want);
  const said = texts(set).join(" ");
  for (const s of ["STEPS (STAIR S2) IS AN OUTLINE ON THIS PLAN: SEE ITS OWN SHEETS.", "THIS STAIR IS THE PIECE STEPS OF THE ARRANGEMENT, DRAWN THE WAY IT WAS MADE: WHERE IT STANDS AND HOW IT IS TURNED ARE AS THE 3D MODEL HAS IT.", "PART MARKS ARE THE 3D MODEL'S PART NUMBERS IN SAMPLE WALL AND STEPS. FIXINGS ARE NOT DRAWN."]) assert.ok(said.includes(s), `in the arrangement: "${s}"`);
  // a piece that isn't the stair its values make now is refused, in a sentence
  const moved = JSON.parse(JSON.stringify(arr)) as ModelPayload, k = moved.parts.findIndex((p) => p.id === "Steps/F1-T3");
  moved.parts[k].at = [moved.parts[k].at![0] + 5, moved.parts[k].at![1], moved.parts[k].at![2]];
  assert.throws(() => makeFrameSet(input(moved)), (e) => e instanceof FrameError && e.message === "Steps in the arrangement isn't the stair its values make now. Bring it in with change_arrangement refresh, then draw again.");
  // through the tools: an arrangement with a stair in it is issued with the stair's sheets, and nothing said to be left out
  const turn = newTurn(), tools = workshopTools({ ...newTurnCtx(), turn });
  const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find((t) => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
  const w = showModel(turn, { title: "Sample wall W1", payload: wall.payload }), s = showModel(turn, { title: "Sample steps", payload: made(quarterInput()).payload });
  assert.ok("item" in w && "item" in s);
  const placed = await call("arrange_models", { title: "Sample wall and steps", base: { length: 6000, width: 5000 }, pieces: [{ item: w.item.id, name: "W1", at: [0, 0] }, { item: s.item.id, name: "Steps", at: [600, 400], turn: 90 }] });
  assert.equal(placed.error, undefined, String(placed.error));
  const out = await makeShopDrawing(turn, { model: placed.item, client: "Sample client", project: "Sample stair job", materials: { all: "Sample hardwood" }, asked: true });
  assert.equal(out.error, undefined, String(out.error));
  assert.deepEqual(out.sheets, ["FRAME PLAN AND SHEET LIST", "WALL W1 FRAME", "MEMBER SCHEDULE", "STAIR S2 PLAN AND STEP DETAIL", "STAIR S2 FLIGHT F1", "STAIR S2 FLIGHT F2", "STAIR S2 LANDING", "STAIR S2 STRINGS 1 OF 2", "STAIR S2 STRINGS 2 OF 2", "STAIR S2 SCHEDULE"]);
  assert.equal((out as { not_drawn?: string }).not_drawn, undefined);
}
console.log("stair sheets ok");
