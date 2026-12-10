// The parts schedule's NOTES column on a set drawn from the CAD engine's exact shapes: each part's work said from what
// it really has (the engine's joints, holes and edges as it records them, then the model's own plain cuts by their
// shape), never guessed from the outline. A cabinet side's toe-kick notch is a NOTCH, not "TENON ONE END"; a shelf let
// into housings is HOUSED, not "TENON BOTH ENDS"; a half lap a HALF LAP; dowel holes are said to be. A tenon is only a
// tenon joint's. A plain model (no CAD fields) keeps the words it always had. Made-up models, through the real worker.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { stopCadEngine } from "../../src/cad/service.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { type DrawingSet, type SetInput, makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, CASES, DOOR } from "./cad-fixtures.js";

const input = (model: ModelPayload, title: string): SetInput => ({ model, title, number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "11.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "11.12.26" });
const cabinet = (v: Record<string, unknown>) => {
  const made = makeCabinet(v);
  if ("error" in made) throw new Error(made.error);
  return made.payload;
};

/** Each schedule row's part name and its NOTES, read back off the sheet (a wrapped note's lines joined). */
function notesOf(set: DrawingSet): Map<string, string> {
  const sheet = set.sheets.find((s) => s.meta.schedule)!;
  const cells = sheet.prims.filter((p): p is Text => p.t === "text" && p.role === "table");
  const head = (s: string) => cells.find((c) => c.s === s && c.bold)!;
  const [partX, notesX, noX] = [head("PART").at[0], head("NOTES").at[0], head("NO.").at[0]];
  const lines = new Map<number, Text[]>();
  for (const c of cells) {
    if (c.bold && ["NO.", "PART", "NOTES"].includes(c.s)) continue;
    const y = Math.round(c.at[1] * 100) / 100;
    lines.set(y, [...(lines.get(y) ?? []), c]);
  }
  const out = new Map<string, string>();
  let name = "";
  for (const [, cs] of [...lines].sort((a, b) => b[0] - a[0])) {
    const part = cs.find((c) => Math.abs(c.at[0] - partX) < 0.01);
    const note = cs.find((c) => Math.abs(c.at[0] - notesX) < 0.01)?.s ?? "";
    // (a row of its own has its number in the first column; a line of a wrapped note has only the note)
    if (part && cs.some((c) => Math.abs(c.at[0] - noX) < 3 && /^\d+$/.test(c.s))) {
      name = part.s;
      out.set(name, note);
    } else if (name) out.set(name, `${out.get(name)} ${note}`.trim());
  }
  return out;
}
const said = (set: DrawingSet, part: string, want: string) => assert.equal(notesOf(set).get(part), want, `${part}: ${[...notesOf(set)].map(([k, v]) => `${k} = ${v}`).join(" | ")}`);
async function passes(set: DrawingSet, model: ModelPayload, what: string) {
  assert.ok(set.cad && !set.exactNote, `${what} drawn from the exact shapes`);
  const outlines = await exactOutlines(model, set);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), [], `${what}: every drawing check`);
}

// The bookcase: its sides have three housings (top, bottom and the stopped one for the fixed shelf), a rebate and the
// pin holes; the top and bottom are housed at both ends, the fixed shelf too with its front corners notched for the
// stopped housings (6 into each side, stopped 10 short of the front). Nothing on it is a tenon.
{
  const set = await shopSet(input(BOOKCASE, "BOOKCASE"));
  await passes(set, BOOKCASE, "the bookcase");
  said(set, "SIDE", "3 HOUSINGS, REBATE, 48 HOLES Ø5");
  said(set, "TOP", "HOUSED BOTH ENDS");
  said(set, "BOTTOM", "HOUSED BOTH ENDS");
  said(set, "FIXED SHELF", "HOUSED BOTH ENDS, 2 NOTCHES 6 x 10 AT THE FRONT CORNERS");
  said(set, "LOOSE SHELF", "–");
  assert.ok(![...notesOf(set).values()].some((n) => /TENON|MORTISE|POCKET/.test(n)), "no tenon, mortise or pocket guessed from an outline");
}

// The door: its rails really are tenoned, so they still say so; the stiles have the mortises and the rounded edges.
{
  const set = await shopSet(input(DOOR, "DOOR"));
  said(set, "TOP RAIL", "TENON BOTH ENDS");
  said(set, "BOTTOM RAIL", "TENON BOTH ENDS");
  said(set, "STILE", "2 MORTISES, ROUNDED 2 FRONT LEFT EDGES");
}

// One joint each: a half lap is a half lap (it read as a housing), dowel holes are dowel holes, a stopped housing's
// shelf is housed with its front corner notched (15 back, 6 deep) and the side has a housing (it read as a notch).
{
  said(await shopSet(input(CASES.half_lap, "LAP")), "CROSS RAIL", "HALF LAP");
  const dowelled = await shopSet(input(CASES.dowels, "DOWELS"));
  said(dowelled, "STILE", "2 DOWEL HOLES Ø8");
  said(dowelled, "RAIL", "2 DOWEL HOLES Ø8");
  const stopped = await shopSet(input(CASES.housing_stopped, "STOPPED"));
  said(stopped, "SIDE", "HOUSING");
  said(stopped, "SHELF", "HOUSED ONE END, NOTCH 6 x 15 AT THE FRONT CORNER");
  const through = await shopSet(input(CASES.tenon_through, "THROUGH"));
  said(through, "RAIL", "TENON ONE END");
  said(through, "POST", "MORTISE");
}

// The cabinets. A base cabinet's side: the back's groove, the toe kick's notch (the model's own cut, 50 back and 150
// up, at the side's lower front corner: it used to read "TENON ONE END"), the 36 shelf-pin holes and 9 dowel holes. A
// tall one's fixed shelf is housed at both ends with its front corners notched; its side has that housing. A housed
// carcass: four housings in each side (bottom, toe board, two rails) and every part let into them housed.
{
  const base = cabinet({ kind: "base" });
  const set = await shopSet(input(base, "BASE"));
  await passes(set, base, "the base cabinet");
  said(set, "SIDE", "GROOVE, NOTCH, 36 HOLES Ø5, 9 DOWEL HOLES Ø8");
  said(set, "BOTTOM", "15 DOWEL HOLES Ø8");
  said(set, "TOE BOARD", "5 DOWEL HOLES Ø8");
  said(set, "RAIL", "4 DOWEL HOLES Ø8");
  said(set, "DOOR", "2 HOLES Ø35");
  said(set, "SHELF", "–");

  const tall = cabinet({ kind: "tall", shelves: { fixed: 1 } });
  const tset = await shopSet(input(tall, "TALL"));
  said(tset, "SIDE", "HOUSING, GROOVE, NOTCH, 104 HOLES Ø5, 10 DOWEL HOLES Ø8");
  said(tset, "FIXED SHELF", "HOUSED BOTH ENDS, 2 NOTCHES 6 x 10 AT THE FRONT CORNERS");

  const housed = cabinet({ kind: "base", construction: "housings" });
  const hset = await shopSet(input(housed, "HOUSED"));
  await passes(hset, housed, "the housed base cabinet");
  said(hset, "SIDE", "4 HOUSINGS, GROOVE, NOTCH, 36 HOLES Ø5");
  said(hset, "BOTTOM", "HOUSED BOTH ENDS, 2 NOTCHES 6 x 10 AT THE FRONT CORNERS");
  said(hset, "TOE BOARD", "HOUSED BOTH ENDS");
  assert.ok(![...notesOf(hset).values()].some((n) => /TENON|MORTISE/.test(n)), "no tenon or mortise on a housed cabinet");
}

// The model's own plain cuts on a part the engine made, by their shape: a box out of the middle of a face, across it
// (a housing by its shape), a round hole right through, and a corner taken off an end (a notch, never a tenon).
{
  const m: ModelPayload = {
    parts: [
      {
        id: "board",
        name: "Board",
        material: "ply",
        stock: { type: "box", size: [600, 18, 300] },
        cuts: [
          { type: "box", size: [18, 6, 300], at: [300, 12, 0] },
          { type: "cyl", r: 10, h: 18, axis: "y", at: [100, 0, 150] },
          { type: "box", size: [50, 18, 40], at: [550, 0, 0] },
        ],
        edges: [{ kind: "chamfer", edge: "top", size: 2 }],
      },
    ],
  };
  const set = await shopSet(input(m, "BOARD"));
  said(set, "BOARD", "HOUSING, NOTCH, HOLE Ø20, CHAMFERED 2 TOP EDGES");
}

// A plain model keeps the words it always had, the shape reader's (the same code as before: the hash of every plain set
// against the starting commit is in docs/v3/NOTES.md): its side's toe notch and housings still read by their outlines.
{
  const plain = cabinet({ kind: "base" });
  const stripped: ModelPayload = { ...plain, parts: plain.parts.map(({ joints: _j, edges: _e, holes: _h, profile: _p, ...p }) => p) };
  const set = makeSet(input(stripped, "PLAIN"));
  assert.ok(!set.cad);
  said(set, "SIDE", "TENON ONE END");
}

await stopCadEngine();
console.log("Schedule words from what each part has: the bookcase housed (no tenons), the door's tenons kept, a half lap, dowel holes, a stopped housing's notch, cabinets' notches and housings, plain cuts by shape; a plain model's words unchanged.");
