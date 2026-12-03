// A shop drawing set is always made for a sound model (December 2026). A bot asked for the drawings of a big piece and
// the tool failed again and again with nothing said: screws of one size, each named for the joint it holds, were one
// part drawn once, and its title (all their names) was wider than the sheet, so no scale could fit it ("part N won't
// fit"). Now such a title runs onto more lines; a part too big to go on a sheet of its own is drawn in the general
// arrangement only and the parts schedule says so; bought fixings (bolts, screws) are in the schedule with no part
// view; and a set that truly won't go on A3 is refused in one plain sentence. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { AREA, NOT_DRAWN, type SetInput, makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, summary } from "../../src/shared/drawing/checks.js";
import { LayoutError } from "../../src/shared/drawing/blocks.js";
import { TH, type Text, textWidth } from "../../src/shared/drawing/prims.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { showModel } from "../../src/brain/modelTools.js";
import { makeShopDrawing, shopTools } from "../../src/brain/shopTools.js";
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";

const input = (model: ModelPayload): SetInput => ({ model, title: "Sample piece", number: "SAM-SD-001", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "04.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample job", client: "Sample client", drawn: "AB", date: "04.12.26" });
const passes = (s: ReturnType<typeof makeSet>, what: string) => {
  const cs = checkSet(s).filter((c) => c.id !== "A16");
  assert.ok(cs.every((c) => c.ok), `${what}:\n${summary(cs)}`);
};

// 1. the cause: four blocks of one size on a board, each named for where it goes. One part number each (their names
//    differ), drawn once: the view's title names all four, too wide for the sheet on one line. Before, no part view
//    could be made at any scale and the set failed; now the title runs onto more lines, each within the sheet.
const block = (id: string, name: string, x: number, y: number): ModelPart => ({ id, name, material: "pine", stock: { type: "box", size: [150, 30, 20] }, at: [x, y, 18] });
const blocks: ModelPayload = {
  parts: [
    { id: "base", name: "Base board", material: "ply", stock: { type: "box", size: [1200, 600, 18] } },
    block("b1", "Packing block, kitchen bench to wall", 50, 50),
    block("b2", "Spacer block, oven tower to carcass", 400, 50),
    block("b3", "Filler block, pantry door hinge side", 50, 400),
    block("b4", "Glue block, sink cabinet under bench", 400, 400),
  ],
};
{
  const s = makeSet(input(blocks));
  passes(s, "four blocks under long names");
  const v = s.sheets.flatMap((sh) => sh.meta.views).find((x) => x.kind === "part" && x.marks?.length === 4);
  assert.ok(v, "the four blocks are one part view");
  assert.match(v.title, /^PACKING BLOCK .*SPACER BLOCK .*FILLER BLOCK .*GLUE BLOCK .*, 4 REQ'D$/);
  assert.ok(textWidth(v.title, TH.head, true) > AREA[2] - AREA[0], "its title is wider than the sheet on one line");
  const lines = s.sheets
    .flatMap((sh) => sh.prims)
    .filter((p): p is Text => p.t === "text" && p.view === v.id && p.role === "title" && !!p.bold && p.layer !== "SYMBOLS")
    .sort((a, b) => b.at[1] - a.at[1]);
  assert.ok(lines.length >= 2, "the title runs onto more than one line");
  assert.equal(lines.map((t) => t.s).join(" "), v.title, "the lines read as the whole title, top down");
  for (const t of lines) assert.ok(textWidth(t.s, t.h, true) < (AREA[2] - AREA[0]) * 0.75, `"${t.s}" fits easily across the sheet`);
  assert.deepEqual(s.notDrawn, [], "every part has its view");
}

// 2. a part that can't go on a sheet of its own at any scale (a 25 m beam with a tenon at one end and bolt holes along
//    its whole length: too long even at 1:100 with its end view, and nowhere plain to break it) doesn't stop the set:
//    the arrangement draws it (at 1:100, the scale for what won't go at 1:50), and the schedule says so
const L = 25000;
const beam: ModelPayload = {
  parts: [
    {
      id: "beam",
      name: "Ridge beam",
      material: "hardwood",
      stock: { type: "box", size: [L, 90, 190] },
      cuts: [
        { type: "box", size: [60, 30, 190], at: [L - 60, 0, 0] },
        { type: "box", size: [60, 30, 190], at: [L - 60, 60, 0] },
        ...Array.from({ length: 24 }, (_, i) => ({ type: "cyl" as const, r: 6, h: 92, axis: "y" as const, at: [500 + i * 1000, -1, 95] as [number, number, number] })),
      ],
    },
    { id: "post", name: "Post", material: "hardwood", stock: { type: "box", size: [90, 90, 2400] }, at: [0, 0, -2400] },
  ],
};
{
  const s = makeSet(input(beam));
  passes(s, "a 25 m beam");
  const mark = s.marks.find((m) => m.label === "RIDGE BEAM")!.mark;
  assert.deepEqual(s.notDrawn, [{ mark, note: NOT_DRAWN.big }]);
  assert.ok(!s.sheets.some((sh) => sh.meta.views.some((v) => v.kind === "part" && v.mark === mark)), "no part view of the beam");
  const row = s.sheets.flatMap((sh) => sh.meta.schedule ?? []).find((r) => r.mark === mark);
  assert.equal(row?.note, NOT_DRAWN.big, "its schedule row says it's drawn in the arrangement only");
  assert.ok(s.sheets.some((sh) => sh.meta.views.some((v) => v.kind === "ga" && v.scale === 100)), "the arrangement at 1:100");
  assert.ok(s.sheets.some((sh) => sh.meta.views.some((v) => v.kind === "part" && v.title === "POST, 1 REQ'D")), "the post still has its view");
}

// 3. bought fixings: two screws holding a rail to a post are in the schedule with their size, and get no part view
{
  // (their heads stand 10 proud of the rail, so the joint's pulled-apart view shows them)
  const screw = (id: string, z: number): ModelPart => ({ id, name: "Screw", material: "steel", stock: { type: "cyl", r: 2.5, h: 90, axis: "y", at: [0, 0, 0] }, at: [45, -45, z] });
  const s = makeSet(input({ parts: [{ id: "post", name: "Post", material: "pine", stock: { type: "box", size: [90, 90, 900] } }, { id: "rail", name: "Rail", material: "pine", stock: { type: "box", size: [600, 35, 90] }, at: [0, -35, 600] }, screw("s1", 620), screw("s2", 670)] }));
  passes(s, "a rail screwed to a post");
  const mk = s.marks.find((m) => m.label === "SCREW")!;
  assert.equal(mk.qty, 2);
  assert.deepEqual(s.notDrawn, [{ mark: mk.mark, note: NOT_DRAWN.fixing }]);
  assert.ok(!s.sheets.some((sh) => sh.meta.views.some((v) => v.kind === "part" && (v.marks ?? [v.mark]).includes(mk.mark))), "no part view of the screws");
  assert.ok(s.sheets.some((sh) => sh.meta.views.some((v) => v.kind === "part" && v.title === "RAIL, 1 REQ'D")), "the rail still has its view");
}

// 4. never failing blind: a piece too big for A3 even at 1:100 is refused in one plain sentence that says what and why,
//    from the set and from the tool (an answer, not a fault the toolbox can only call "could not finish")
const huge: ModelPayload = { parts: [{ id: "beam", name: "Ridge beam", material: "hardwood", stock: { type: "box", size: [40000, 90, 190] } }] };
const SENTENCE = "The shop drawings can't be made: the whole piece is 40000 x 90 x 190 mm, too big for its general arrangement to fit on an A3 sheet even at 1:100.";
assert.throws(() => makeSet(input(huge)), (e: unknown) => e instanceof LayoutError && e.message === SENTENCE);
{
  const turn = newTurn();
  const shown = showModel(turn, { title: "Long beam", payload: huge });
  assert.ok("item" in shown);
  const args = { model: shown.item.id, project: "Sample job", client: "Sample client", materials: { all: "Spotted gum" }, finish: "Oil", asked: true };
  const r = await makeShopDrawing(turn, args);
  assert.equal(r.error, SENTENCE);
  // through the tool, as a bot calls it: the same sentence comes back as its answer
  const tool = shopTools({ ...newTurnCtx(), turn }).find((t) => t.name === "make_shop_drawing")!;
  const res = (await tool.handler(args, {})) as { content: { text: string }[]; isError?: boolean };
  assert.equal(JSON.parse(res.content[0].text).error, SENTENCE);
}
console.log("shop part fit: a long shared title wraps, a part too big alone is in the arrangement only, bought fixings in the schedule only, a refusal is one plain sentence");
