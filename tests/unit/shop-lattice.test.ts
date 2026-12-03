// Shop drawings for a lattice wall (December 2026), with made-up models of the same build: a frame of two mirror halves,
// each member rebated on its inside edge, holding a lattice of two crossing layers. Drawn by hand as a bot does it (each
// layer one board turned 45° and cut into strips), the set had wrong sizes: a joint detail measured the turned layer in
// its own frame, not as it sits (check A23), detail G's views were called G1 and G2 like the general
// arrangement's and its pulled-apart view got the arrangement's sizes (A24), and joint markers sat on the overall size's
// line (A6); the joints around the lattice were "JOINT" five times over, each "GLUED" from a note about something else.
// Made with the lattice maker, every slat is its own part: one panel view, a typical slat with its end cuts, a slat
// schedule with every length; the panel held in the rebates is one joint with one section through both halves; a joint
// with no fixing said is "to be confirmed" once. Also: a corner half lap and a plain rod are called what they are, a
// joint record names a joint everywhere, and a long legend never runs into the revisions.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { type SetInput, COL_X, makeSet } from "../../src/shared/drawing/sheets.js";
import { ChecksFailed, ISSUE_CHECKS, checkSet, summary } from "../../src/shared/drawing/checks.js";
import { gluedByNote } from "../../src/shared/drawing/joints.js";
import { plainRefusal } from "../../src/brain/shopTools.js";
import { makeLattice } from "../../src/workshop/lattice.js";
import type { ModelDesign, ModelPart, ModelPayload } from "../../src/shared/protocol.js";

const input = (model: ModelPayload, extra: Partial<SetInput> = {}): SetInput => ({ model, title: "Sample lattice", number: "SAM-SD-003", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample job", client: "Sample client", drawn: "AB", date: "04.12.26", ...extra });
const passes = (s: ReturnType<typeof makeSet>, what: string, skip: string[] = []) => {
  const cs = checkSet(s).filter((c) => c.id !== "A16" && !skip.includes(c.id));
  assert.ok(cs.every((c) => c.ok), `${what}:\n${summary(cs)}`);
};
const texts = (s: ReturnType<typeof makeSet>) => s.sheets.flatMap((sh) => sh.prims.flatMap((p) => (p.t === "text" ? [p.s] : [])));

// --- the frame: opening 400 x 300, members 60 wide, halves 30 thick, rebates 25 wide x 10 deep on the inside edge ---
const O = { w: 400, h: 300 },
  M = 60,
  T = 30,
  R = { w: 25, d: 10 },
  RUN_IN = 23;
function half(tag: string, y0: number, back: boolean): ModelPart[] {
  const W = O.w + 2 * M,
    H = O.h + 2 * M;
  const ry = back ? 0 : T - R.d;
  const rail = (id: string, name: string, z: number, top: boolean): ModelPart => ({ id, name, material: "pine", grain: "x", stock: { type: "box", size: [W, T, M] }, cuts: [{ type: "box", size: [O.w + 2 * R.w, R.d, R.w], at: [M - R.w, ry, top ? 0 : M - R.w] }], at: [0, y0, z] });
  const stile = (id: string, x: number, left: boolean): ModelPart => ({ id, name: "Side half", material: "pine", grain: "z", stock: { type: "box", size: [M, T, O.h] }, cuts: [{ type: "box", size: [R.w, R.d, O.h], at: [left ? M - R.w : 0, ry, 0] }], at: [x, y0, M] });
  return [rail(`${tag}rb`, "Lower rail half", 0, false), rail(`${tag}rt`, "Upper rail half", H - M, true), stile(`${tag}sl`, 0, true), stile(`${tag}sr`, W - M, false)];
}
const frame = (): ModelPart[] => [...half("F", 0, false), ...half("B", T, true)];
// a layer as one board turned 45°, cut into strips by slots square to its own sides
function cutLayer(id: string, y: number, sign: 1 | -1): ModelPart {
  const hx = O.w / 2 + RUN_IN,
    hz = O.h / 2 + RUN_IN;
  const own = (mx: number, mz: number): [number, number] => [Math.round(((mx - sign * mz) / Math.SQRT2) * 1000) / 1000, Math.round(((sign * mx + mz) / Math.SQRT2) * 1000) / 1000];
  const reach = Math.ceil(Math.hypot(hx, hz)) + 10;
  const cuts: ModelPart["cuts"] = [];
  for (let c = -270; c <= 270; c += 60) cuts.push({ type: "box", size: [30, 12, 2 * reach], at: [c - 15, -1, -reach] });
  return { id, name: "Lattice board 30 x 10 at 60 crs", material: "pine", grain: "z", stock: { type: "prism", points: [own(hx, hz), own(hx, -hz), own(-hx, -hz), own(-hx, hz)], plane: "xz", depth: 10 }, cuts, at: [M + O.w / 2, y, M + O.h / 2], rot: [0, sign * 45, 0] };
}
const cutModel = (design?: ModelDesign): ModelPayload => ({ parts: [...frame(), cutLayer("PNA", T - R.d, 1), cutLayer("PNB", T, -1)], ...(design ? { design } : {}) });

// 1. drawn by hand: every check passes now (A23, A24 and A6 failed here before)
{
  const s = makeSet(input(cutModel()));
  passes(s, "the cut lattice");
  // (its name keeps the numbers that say what it is, and it's sized as it sits: 446 x 346, not its turned board's frame)
  const layer = s.marks.find((m) => m.label.startsWith("LATTICE"))!;
  assert.equal(layer.label, "LATTICE BOARD 30 X 10 AT 60 CRS");
  assert.equal(layer.qty, 2);
  assert.deepEqual([Math.round(layer.first.L), Math.round(layer.first.W), Math.round(layer.first.T)], [446, 346, 10]);
  const all = texts(s);
  // (long words run onto more lines: read as one)
  const joined = all.join(" ");
  assert.match(joined, /SLATS 30 WIDE AT 60 CRS, 45° TO ITS LENGTH; ONE PART IN THE MODEL, SO SLAT LENGTHS AREN'T LISTED/, "its schedule row says what it is");
  // its view large enough that its slats don't fill in: 60 apart, at least a millimetre on the sheet
  const v = s.sheets.flatMap((sh) => sh.meta.views).find((x) => x.id === `p${layer.mark}`);
  assert.ok(v && 60 / v.scale >= 1, `drawn at 1:${v?.scale}`);
  // the joints: one panel held in the rebates (8 places: each layer's four members) and the butts between the halves;
  // never "JOINT", never a letter G
  const names = s.joints.types.map((t) => t.name);
  assert.equal(names[0], "PANEL HELD IN REBATES");
  assert.equal(s.joints.types[0].insts.length, 8);
  assert.ok(!names.includes("JOINT"), names.join(", "));
  assert.ok(s.joints.types.every((t) => t.letter !== "G"));
  // its detail: one section, through both halves and both layers
  const jd = s.details.find((d) => d.type.panel);
  assert.ok(jd);
  const drawn = [...jd.drawn].map((i) => s.model.parts[i].id);
  for (const id of ["PNA", "PNB"]) assert.ok(drawn.includes(id), `${id} in the section`);
  assert.ok(drawn.some((id) => id.startsWith("F")) && drawn.some((id) => id.startsWith("B")), `both halves in the section: ${drawn.join(", ")}`);
  const views = s.sheets.flatMap((sh) => sh.meta.views).filter((x) => x.group === jd.letter);
  assert.deepEqual(views.map((x) => x.title), ["SECTION THROUGH JOINT", "PULLED APART, NOT DIMENSIONED"]);
  // nothing says how it's fixed: "to be confirmed", said once under the joint schedule, never a guessed glue
  assert.equal(joined.split("FIXING TO BE CONFIRMED: NOTHING IN THE MODEL OR FROM THE OWNER SAYS HOW IT IS FIXED, SO NONE IS SHOWN.").length, 2);
  assert.ok(!all.some((t) => /GLUED|FIXING TBC/.test(t)), "no fixing shown that nobody said");
}

// 2. the owner's record of the lattice joint is its record (pinned, his); a record naming only two of its members (a
//    corner's) isn't, and a bare "glued" in the model's note is only for the joints it names
{
  const s = makeSet(input(cutModel({ by: "mixed", joints: [{ parts: ["Fsl", "Frb"], kind: "butt", fixing: "screwed", by: "assistant" }, { parts: ["PNA", "Frb"], kind: "lattice held in its rebate", fixing: "pinned", by: "owner" }] })));
  passes(s, "the cut lattice with records");
  const p = s.joints.types.find((t) => t.panel)!;
  assert.equal(p.fixNote, "PINNED");
  assert.equal(p.by, "owner");
  // (a note glues the kinds it names; a bare "glued" the kinds named elsewhere in the note; a rebate never by a note)
  const note = "Tenons at the corners, glued. The lattice is held in its rebates.";
  assert.equal(gluedByNote(note, "mortise and tenon"), true);
  assert.equal(gluedByNote(note, "rebate"), false);
  assert.equal(gluedByNote("Half laps. Glued.", "halving"), true);
  assert.equal(gluedByNote("Half laps. Glued.", "mortise and tenon"), false);
}

// 3. made with the lattice maker: each slat its own part, one panel view, a typical slat, every length in the schedule
{
  const lat = makeLattice({ tag: "L", opening: { width: O.w, height: O.h }, run_in: RUN_IN, slat: { width: 30, thickness: 10 }, centres: 60, set_out: "corner_to_corner", layers: 2, at: [M, T - R.d, M] });
  if ("error" in lat) assert.fail(lat.error);
  const s = makeSet(input({ parts: [...frame(), ...lat.payload.parts] }));
  passes(s, "the maker's lattice");
  const all = texts(s);
  const slats = s.marks.filter((m) => m.label.startsWith("SLAT 30 X 10"));
  assert.equal(slats.reduce((t, m) => t + m.qty, 0), lat.facts.parts);
  const run = `${slats[0].mark}-${slats.at(-1)!.mark}`;
  // the parts schedule: the slats one row, their lengths in the slat schedule
  const joined = all.join(" ");
  assert.ok(all.includes(run) && all.includes("VARIES") && joined.includes("LENGTHS AND END CUTS IN THE SLAT SCHEDULE"));
  assert.ok(all.includes(`SLAT SCHEDULE, ${lat.facts.parts} SLATS`));
  for (const l of lat.facts.lengths) assert.ok(all.includes(String(l.length)), `${l.length} in the slat schedule`);
  // the panel seen whole, with its spacing and angle; the typical slat with its end cuts and its length
  assert.ok(all.some((t) => t === "SLAT 30 X 10, TWO LAYERS"));
  const n = lat.facts.layers.map((l) => l.slats).join(" \\+ ");
  assert.ok(all.some((t) => new RegExp(`^30 x 10 SLATS AT 60 CRS \\(30 CLEAR\\), 36\\.9° AND 143\\.1°, ${n} SLATS$`).test(t)), "the panel's words");
  // (the typical slat says it's the typical one, and where the others are: fix of 4 December)
  const slatSheet = s.sheets.find((sh) => sh.meta.tables?.some((t) => t.startsWith("SLAT SCHEDULE")))!.meta.sheet;
  assert.ok(all.some((t) => /^ENDS CUT 53\.1° AND 36\.9° OFF SQUARE$/.test(t)));
  assert.ok(all.includes(`OTHERS AS SLAT SCHEDULE, SHEET ${slatSheet}`));
  const typ = s.sheets.flatMap((sh) => sh.meta.views.map((v) => ({ v, dims: sh.meta.dims }))).find((x) => x.v.kind === "part" && x.v.title?.startsWith("TYPICAL SLAT 30 X 10 (NO. "));
  assert.ok(typ, "the typical slat has a view");
  assert.equal(slats.filter((m) => s.sheets.some((sh) => sh.meta.views.some((v) => v.id === `p${m.mark}`))).length, 1, "one slat drawn, the typical one");
  const L = s.marks.find((m) => typ.v.id === `p${m.mark}`)!.first.L;
  assert.ok(typ.dims.some((d) => d.view === typ.v.id && Math.abs(d.value - L) < 0.1), `its length, ${L}, is dimensioned`);
  // the joint: the slats (named once, no letters) in the rebates, the run of their numbers in the schedule
  const p = s.joints.types.find((t) => t.panel)!;
  assert.equal(p.name, "PANEL HELD IN REBATES");
  assert.match(p.title, /^SLAT 30 X 10 IN /);
  assert.ok(joined.includes(`${run} SLAT 30 X 10`), "the schedule names the run of slats once");
  // the pulled-apart view: one balloon for all the slats
  const iso = s.sheets.flatMap((sh) => sh.meta.balloons).filter((b) => slats.some((m) => m.mark === b.mark) && b.view === "G4");
  assert.equal(new Set(iso.map((b) => `${b.at[0]},${b.at[1]}`)).size, 1);
}

// 4. a corner half lap is a halving called that (not tenons); a plain round rod through two boards is a rod, not a bolt;
//    a joint the record names is called that everywhere, its words beside the name
{
  const lapped = (id: string, name: string, size: [number, number, number], cuts: [number, number, number][], at: [number, number, number]): ModelPart => ({ id, name, material: "pine", stock: { type: "box", size }, cuts: cuts.map((c) => ({ type: "box" as const, size: [70, 15, 70] as [number, number, number], at: c })), at });
  const laps = [
    lapped("rb", "Bottom rail", [600, 30, 70], [[0, 15, 0], [530, 15, 0]], [0, 0, 0]),
    lapped("rt", "Top rail", [600, 30, 70], [[0, 15, 0], [530, 15, 0]], [0, 0, 330]),
    lapped("sl", "Stile", [70, 30, 400], [[0, 0, 0], [0, 0, 330]], [0, 0, 0]),
    lapped("sr", "Stile", [70, 30, 400], [[0, 0, 0], [0, 0, 330]], [530, 0, 0]),
  ];
  const s = makeSet(input({ parts: laps }));
  passes(s, "corner half laps");
  assert.deepEqual(s.joints.types.map((t) => [t.name, t.kind, t.insts.length, t.fixNote]), [["CORNER HALF LAP", "halving", 4, "FIXING TBC"]]);
  const said = makeSet(input({ parts: laps, design: { by: "owner", joints: [{ parts: ["Stile", "Bottom rail"], kind: "each half 15 deep", name: "corner halving", fixing: "glued", by: "owner" }] } }));
  passes(said, "corner half laps as he calls them");
  const t = said.joints.types[0];
  assert.deepEqual([t.name, t.words, t.fixNote, t.by], ["CORNER HALVING", "EACH HALF 15 DEEP", "GLUED", "owner"]);
  assert.ok(texts(said).some((x) => x.startsWith("CORNER HALVING (EACH HALF 15 DEEP)")), "the detail's title names it");

  const hole = { type: "cyl" as const, r: 6, h: 35, axis: "y" as const, at: [150, 0, 45] as [number, number, number] };
  const rodded = makeSet(input({ parts: [
    { id: "a", name: "Front board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 0, 0] },
    { id: "b", name: "Back board", material: "pine", stock: { type: "box", size: [300, 35, 90] }, cuts: [hole], at: [0, 35, 0] },
    { id: "r", name: "Rod", material: "steel", stock: { type: "cyl", r: 6, h: 70, axis: "y", at: [0, 0, 0] }, at: [150, 0, 45] },
  ] }));
  // (one small joint: its detail alone on a sheet, as before)
  passes(rodded, "a rod", ["A17"]);
  assert.equal(rodded.joints.types[0].name, "HELD WITH RODS");
  assert.equal(rodded.joints.types[0].fixNote, "1 / M12 x 70 ROD");
  assert.ok(!texts(rodded).some((x) => /BOLT/.test(x)));
}

// 5. a long materials list and legend: never into the revisions (A6 caught it here before); when the column has no room,
//    the materials key goes in the sheet's free drawing space
{
  const names = ["Leg", "Rail", "Stretcher", "Top", "Shelf", "Back", "Drawer front", "Kicker", "Bracket"];
  const kinds = ["Tasmanian oak", "Spotted gum", "Blackbutt", "Victorian ash", "Jarrah", "Hoop pine ply", "American oak", "Merbau", "Galvanised mild steel"];
  const parts: ModelPart[] = names.map((n, i) => ({ id: `p${i}`, name: n, material: i === 5 ? "ply" : i === 8 ? "steel" : "hardwood", stock: { type: "box", size: [400 + 40 * i, 60, 30] }, at: [0, i * 80, 0] }));
  const s = makeSet(input({ parts }, { materials: Object.fromEntries(names.map((x, i) => [x, `${kinds[i]}, dressed all round, select grade`])), notes: ["All exposed edges to be eased to a 2 mm radius unless shown otherwise on the part views.", "Moisture content of all timber to be between 10 and 12 percent at the time of making.", "Sand all faces to 180 grit before finishing; no sanding marks across the grain on show faces."] }));
  passes(s, "a long legend");
  const key = s.sheets.filter((sh) => sh.prims.some((p) => p.t === "text" && p.s === "MATERIALS" && p.at[0] < COL_X));
  assert.ok(key.length >= 1, "a materials key in the drawing space");
  for (const sh of key) assert.ok(!sh.prims.some((p) => p.t === "text" && p.at[0] > COL_X && /^M\d$/.test(p.s)), "and not in that sheet's column too");
}

// 6. the checks a set must pass to be issued (its sizes against the model), and how a refusal is said
{
  assert.deepEqual(ISSUE_CHECKS, ["A8", "A9", "A13", "A23"]);
  assert.equal(plainRefusal(new ChecksFailed("The shop drawings weren't issued.")), "The shop drawings weren't issued.");
}
console.log("lattice shop drawings: sizes, panel, slats, joints, legend");
