// Stair drawings (stair-sheets.ts, drawn by frames.ts, checked by frame-checks.ts): a straight stair with cut strings, a
// quarter-turn and a dog-leg with a framed landing, a housed stair, and an open one whose top tread is level with the
// floor above. The sheets and their titles; every check passing with the PDF and DXF read back; the levels, the goings,
// the strings' marks, the housings and the schedule each equal to what the model's own parts measure, worked out here
// from the parts' places and cuts (not by the drawing code); a model that no longer matches its values refused; a stair
// check failing when its sheet is wrong; nothing on a sheet claiming a size is adequate. Made-up names and sizes.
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
  for (const id of ["A1", "A4", "A6", "A8", "A9", "A13", "A14", "A16", "F1", "F2", "F3", "F9", "F10"]) assert.ok(checks.some((c) => c.id === id && c.ok), `${what}: ${id} ran`);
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
  for (const s of ["15 RISES OF 180 = 2700, 14 GOINGS OF 260 = 3640", "PITCH 34.7°", "STRING 300 x 45, MARK 1", "300 x 45, 4404.4 LONG POINT TO LONG POINT", "14 STEPS, 316.2 APART ALONG THE TOP EDGE", "FOOT: PLUMB CUT 55.3° TO THE EDGE", "FOOT: LEVEL CUT 34.7° TO THE EDGE", "TOP: PLUMB CUT 55.3° TO THE EDGE", "LEVEL CUT 34.7° TO THE EDGE,", "260 LONG", "180 LONG", `${mm(fact.throat_mm!)} LEFT UNDER THE HEEL,`, "F1 UP", "FLOOR ABOVE (AS GIVEN)", "TREAD 2: 285 x 40", "RISER 18 THICK,", "ITS FACE 25 BEHIND THE NOSING"]) assert.ok(said.includes(s), `"${s}" is on the sheets`);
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
  assert.deepEqual(titles(set), [`STAIR ${tag} PLAN AND STEP DETAIL`, `STAIR ${tag} FLIGHT F1`, `STAIR ${tag} FLIGHT F2`, `STAIR ${tag} STRINGS 1 OF 2`, `STAIR ${tag} STRINGS 2 OF 2`, `STAIR ${tag} SCHEDULE`], name);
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
  assert.deepEqual(row, ["1", mm(cut[3][0]), mm(290 - cut[3][1]), "242", "40", "12", "TREAD"]);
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
console.log("stair sheets ok");
