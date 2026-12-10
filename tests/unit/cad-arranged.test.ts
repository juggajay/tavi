// An arrangement of models that use the CAD fields, through the engine's real worker a piece at a time (CAD follow-up 2):
// each piece in its own frame, then placed. Two made-up base cabinets side by side, 600 and 450 wide: every part as the
// engine makes that cabinet on its own, moved to where its piece stands (hand-worked: 18 back for the overlay doors, then
// the piece's place), two of the same cabinet worked out once, the pieces measured against each other on their finished
// shapes (none when they only meet; a 10 mm overlap of two plain-ended boards measured as 10 x 18 x 300), the cut list,
// labels and layout, the 3D file, the STEP file and a full set of exact shop drawings passing every check. A piece past
// one model's 60 parts is refused, naming the piece; a joint between two pieces sends the arrangement whole, as before.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadDrawnBuild, cadEngineState, cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { membersOf } from "../../src/cad/members.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadModelInfo } from "../../src/shared/model3d/cadWire.js";
import { modelFiles } from "../../src/shared/model3d/glb.js";
import { type SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import { labelPages } from "../../src/workshop/labels.js";
import { assemble, pieceParts } from "../../src/workshop/arrange.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";
import type { ModelPart, ModelPayload, Vec3 } from "../../src/shared/protocol.js";

const cabinet = (v: Record<string, unknown>) => {
  const made = makeCabinet(v);
  if ("error" in made) throw new Error(made.error);
  return made.payload;
};
const engine = async (m: ModelPayload): Promise<CadModelInfo> => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  return r.info;
};
/** Pieces side by side (each a saved model's parts, as arrange_models takes them), the first corner of each at `at`. */
const arranged = (pieces: { name: string; model: ModelPayload; at: Vec3 }[]): ModelPayload =>
  assemble(
    pieces.map((pc, n) => {
      const pp = pieceParts(pc.model, String(n + 1))!;
      return { name: pc.name, item: `itm_made_up_${n}`, title: pc.name, at: pc.at, turn: 0, size: pp.size, parts: pp.parts };
    }),
  ).payload;
const close = (a: number[], b: number[], what: string, tol = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < tol, `${what}: ${a.join(",")} against ${b.join(",")}`));
const input = (model: ModelPayload): SetInput => ({ model, title: "RUN", number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "11.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "11.12.26" });

const B600 = cabinet({ kind: "base", width_mm: 600 });
const B450 = cabinet({ kind: "base", width_mm: 450 });
const RUN = arranged([
  { name: "Left", model: B600, at: [0, 0, 0] },
  { name: "Right", model: B450, at: [600, 0, 0] },
]);

// ---- each piece as the engine makes it on its own, moved to where it stands
{
  const [one, two] = [await engine(B600), await engine(B450)];
  const before = cadEngineState().jobs;
  const info = await engine(RUN);
  // (each piece is a job of its own: two jobs, as its parts moved 18 back are new to the engine)
  assert.equal(cadEngineState().jobs - before, 2);
  assert.equal(info.parts.length, one.parts.length + two.parts.length);
  assert.equal(info.parts.length, 64);
  // the arrangement's front is the doors' face: each cabinet moves 18 back (its overlay doors at y -18), then to its place
  // (a dowel is made where it stands in its piece, with no frame of its own: its frame is the piece's place alone)
  for (const [single, prefix, move, place] of [[one, "1/", [0, 18, 0], [0, 0, 0]], [two, "2/", [600, 18, 0], [600, 0, 0]]] as const)
    for (const p of single.parts) {
      const q = info.parts.find((x) => x.id === prefix + p.id);
      assert.ok(q, `${prefix}${p.id} is in the arrangement's file`);
      assert.deepEqual(q.size, p.size, `${p.id}'s finished size`);
      assert.ok(Math.abs(q.volume - p.volume) < 0.001, `${p.id}'s volume`);
      close(q.frame.slice(0, 9), p.frame.slice(0, 9), `${p.id}'s turn`);
      if (p.made) close(q.frame.slice(9), [...place], `${p.id}'s place`, 1e-4);
      else close(q.frame.slice(9), [p.frame[9] + move[0], p.frame[10] + move[1], p.frame[11] + move[2]], `${p.id}'s place`, 1e-4);
    }
  // its pulled-apart moves are the arrangement's (each whole piece slides out)
  for (const p of info.parts) if (!p.made) assert.deepEqual(p.apart, RUN.parts.find((x) => x.id === p.id)!.apart);
  // the pieces only meet (the right's left side on the left's right side, at x 600): nothing between them
  assert.deepEqual(info.between, []);
  assert.deepEqual(info.checks.at(-1), { check: "no two pieces pass into each other", got: 0, want: 0, ok: true });
  const facts = checkModel(RUN, undefined, { info });
  assert.deepEqual([facts.clashes, facts.errors, facts.warnings], [[], [], []]);
  // the cut list at finished sizes, its own volume check passing (it throws when the two ways disagree): the two
  // cabinets' sides one row (4), each bottom its own, 45 dowels
  const cut = makeCutList(RUN, "Run", undefined, info);
  assert.deepEqual(
    cut.rows.map((r) => `${r.name} ${r.quantity} ${r.thickness}x${r.width}x${r.length}`),
    ["SIDE 4 18x560x870", "DOOR A 1 18x447x717", "BOTTOM A 1 18x544x564", "SHELF A 1 18x542x562", "BOTTOM B 1 18x414x544", "SHELF B 1 18x412x542", "DOOR B 2 18x297x717", "BACK A 1 6x580x720", "BACK B 1 6x430x720", "TOE BOARD A 1 18x150x564", "TOE BOARD B 1 18x150x414", "RAIL A 2 18x100x564", "RAIL B 2 18x100x414", "DOWEL 8 X 24 45 8x8x24"],
  );
  assert.ok(Math.abs(cut.volume - one.parts.concat(two.parts).reduce((t, p) => t + p.volume, 0)) < 0.01, "the cut list's volume is the engine's");
  // a label for each made part (not the bought dowels): 10 + 9
  assert.equal(labelPages(cut, "medium", "11/12/2026").flatMap((p) => p.labels).length, 19);
  // the 3D file: every part drawn from its exact shape, where it stands
  const shapes = await cadDrawnBuild(RUN, buildModel(RUN, { mesh: true, spread: true }));
  assert.ok(shapes.drawn && !shapes.said, shapes.said ?? "");
  assert.equal(shapes.drawn!.length, 19);
  const side = shapes.drawn!.find((d) => d.id === "2/side-l")!;
  close([side.bbox.min[0], side.bbox.max[0]], [600, 618], "the right cabinet's left side, x 600 to 618", 1e-3);
  assert.ok(modelFiles(RUN, "Made up", shapes.built).glb.byteLength > 0);
  // the STEP file: each finished part a solid where it stands, read back
  const step = await cadStep(RUN);
  assert.ok(step.ok, step.ok ? "" : step.error);
  if (step.ok) assert.deepEqual([step.check.solids, step.check.written], [64, 64]);
}

// ---- two of the same cabinet: one job, kept once
{
  const two = arranged([
    { name: "A", model: B600, at: [0, 0, 0] },
    { name: "B", model: B600, at: [600, 0, 0] },
  ]);
  const before = cadEngineState().jobs;
  const info = await engine(two);
  assert.equal(cadEngineState().jobs - before, 0, "the same piece as the left cabinet above: already worked out");
  assert.equal(info.parts.length, 2 * (10 + 23)); // ten parts and 23 dowels each (18 into the sides, 5 into the toe board)
  const again = await cadModel(two);
  assert.ok(again.ok && again.cached);
}

// ---- the pieces measured against each other on their finished shapes: two boards, two rows of holes well clear of their
// ends, the second starting 10 short of the first's end. They pass into each other 10 x 18 x 300 = 54000 mm³.
{
  const board: ModelPayload = { parts: [{ id: "board", name: "Board", material: "ply", stock: { type: "box", size: [600, 18, 300] }, holes: [{ face: "front", d: 5, depth: 10, inset: 37, from: 100, to: 164, step: 32 }] }] };
  const own = await engine(board);
  const holes = own.parts[0].feats!.filter((f) => f.k === "hole");
  assert.ok(holes.length === 6 && holes.every((f) => f.k === "hole" && f.box.max[0] < 500), "the holes are well clear of the end that overlaps");
  const over = arranged([
    { name: "First", model: board, at: [0, 0, 0] },
    { name: "Second", model: board, at: [590, 0, 0] },
  ]);
  const info = await engine(over);
  assert.equal(info.between!.length, 1);
  const c = info.between![0];
  assert.deepEqual([c.a, c.b, c.size], ["1/board", "2/board", [10, 18, 300]]);
  assert.ok(Math.abs(c.mm3 - 54000) <= 1, `${c.mm3} mm³`);
  assert.deepEqual(info.checks.at(-1), { check: "no two pieces pass into each other", got: 1, want: 0, ok: false });
  const facts = checkModel(over, undefined, { info });
  assert.deepEqual(facts.errors, ["The board in First and the board in Second overlap: about 10 mm into each other (10 x 18 x 300 mm)."]);
}

// ---- a piece keeps to one model's limits: 61 parts in one piece is refused, naming the piece
{
  const many: ModelPayload = { parts: Array.from({ length: 61 }, (_, i): ModelPart => ({ id: `slat${i}`, name: `Slat ${i + 1}`, material: "pine", stock: { type: "box", size: [600, 19, 42] }, at: [0, 0, i * 50], ...(i === 0 ? { edges: [{ kind: "round", edge: "top", size: 3 }] } : {}) })) };
  const r = await cadModel(arranged([
    { name: "Big", model: many, at: [0, 0, 0] },
    { name: "Board", model: B450, at: [700, 0, 0] },
  ]));
  assert.ok(!r.ok);
  if (!r.ok) assert.equal(r.error, "Big: That's 61 parts; a model takes 60 at most. Leave out the small bits that don't change how it goes together.");
}

// ---- a joint naming a part in another piece: the arrangement can't be split, so it goes to the engine whole
{
  const m = structuredClone(RUN);
  const side = m.parts.find((p) => p.id === "2/side-l")!;
  side.joints = [...(side.joints ?? []), { kind: "dowel", mate: "1/side-r" } as never];
  assert.equal(membersOf(m), null);
  assert.equal(membersOf(RUN)!.length, 2);
  assert.deepEqual(membersOf(RUN)!.map((mb) => [mb.name, mb.prefix, mb.payload.parts.length]), [["Left", "1/", 10], ["Right", "2/", 9]]);
}

// ---- the shop drawings from the exact shapes: the run's overall 1050 on its front and plan, each cabinet pulled
// apart on its own view, every part numbered once, every drawing check passing
{
  const set = await shopSet(input(RUN));
  assert.ok(set.cad && !set.exactNote, set.exactNote ?? "");
  assert.deepEqual(set.cad!.plain, []);
  const outlines = await exactOutlines(RUN, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), []);
  const texts = set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
  for (const s of ["1050", "EXPLODED VIEW, LEFT", "EXPLODED VIEW, RIGHT"]) assert.ok(texts.includes(s), s);
}

await stopCadEngine();
console.log("An arrangement through the engine a piece at a time: each part as its cabinet makes it, placed; two of the same worked out once; pieces measured against each other exactly; cut list, labels, 3D file, STEP and exact drawings; a piece kept to one model's 60 parts; a joint between pieces sent whole.");
