// A parts schedule longer than a sheet goes on over the next (December 2026). A run of ten cabinets has some sixty
// different parts: its parts schedule was taller than an A3 sheet, and the set failed with a bare error deep in the
// layout. Now the schedule goes on, "PARTS SCHEDULE (CONTINUED)", the rows shared out evenly, the columns the same on
// each, every row once, and the whole set passes its checks. A schedule that fits a sheet is one table, as before.
// Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { AREA, type SetInput, makeSet } from "../../src/shared/drawing/sheets.js";
import { checkSet, summary } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";

const input = (model: ModelPayload): SetInput => ({ model, title: "Sample rack", number: "SAM-SD-002", revision: "P1", status: "PRELIMINARY", revisions: [{ rev: "P1", date: "11.12.26", text: "Preliminary issue", by: "AB" }], project: "Sample job", client: "Sample client", drawn: "AB", date: "11.12.26" });
const passes = (s: ReturnType<typeof makeSet>, what: string) => {
  const cs = checkSet(s, { dxf: readDxf(setDxf(s)), partDxf: s.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(s, mk.mark)) })) });
  assert.ok(cs.every((c) => c.ok), `${what}:\n${summary(cs)}`);
};
// ten small racks side by side, each two bearers and four slats, every board a different size: sixty rows, more than one
// sheet holds (a pulled-apart view of each rack, six numbers on each; the slats clear of the bearers, so no joint
// schedule: this is about the parts schedule)
type V3 = [number, number, number];
const rack = (n: number): ModelPayload => {
  const parts: ModelPayload["parts"] = [];
  const pieces: NonNullable<ModelPayload["arrangement"]>["pieces"] = [];
  for (let k = 0; k < n; k++) {
    const x = k * 1100, L = 600 + k * 20, W = 900 - k * 10;
    const ids: string[] = [];
    const add = (id: string, name: string, size: V3, at: V3) => (ids.push(id), parts.push({ id, name, material: "pine", stock: { type: "box", size }, at }));
    add(`r${k}b1`, "Bearer", [90, L, 45], [x, 0, 0]);
    add(`r${k}b2`, "Bearer", [90, L + 5, 45], [x + W - 90, 0, 0]);
    for (let j = 0; j < 4; j++) add(`r${k}s${j}`, "Slat", [W - j * 2, 70, 19], [x, 20 + j * 140, 50]);
    pieces.push({ name: `Rack ${k + 1}`, item: `itm_rack${k + 1}`, title: `Rack ${k + 1}`, at: [x, 0, 0], turn: 0, size: [W, L + 5, 69], parts: ids });
  }
  return { parts, arrangement: { pieces } };
};
const texts = (s: ReturnType<typeof makeSet>, i: number) => s.sheets[i].prims.filter((p): p is Text => p.t === "text").map((p) => p.s);

{
  const s = makeSet(input(rack(10)));
  passes(s, "a schedule of sixty rows");
  const first = s.sheets.findIndex((sh) => sh.meta.tables?.includes("PARTS SCHEDULE"));
  const more = s.sheets.findIndex((sh) => sh.meta.tables?.includes("PARTS SCHEDULE (CONTINUED)"));
  assert.ok(first > 0 && more >= first, `the schedule, and its continuation beside it or on a later sheet (${first}, ${more})`);
  assert.ok(texts(s, first).includes("PARTS SCHEDULE") && texts(s, more).includes("PARTS SCHEDULE (CONTINUED)"));
  const on = [...new Set([first, more])];
  assert.deepEqual(s.sheets.flatMap((sh, i) => (sh.meta.tables?.some((t) => t.startsWith("PARTS SCHEDULE")) ? [i] : [])), on, "nowhere else");
  // every row once, across the two tables (a row's number is its first, bold, cell)
  const nos = (i: number) => s.sheets[i].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES" && !!p.bold && /^\d+$/.test(p.s)).map((p) => Number(p.s));
  assert.deepEqual(on.flatMap(nos).sort((a, b) => a - b), s.marks.map((mk) => mk.mark), "each part's row once");
  // shared out evenly: the continuation (its rows in its NO. column, just right of its title's start) starts about half way
  const title = (i: number, t: string) => s.sheets[i].prims.find((p): p is Text => p.t === "text" && p.s === t)!;
  const tx = title(more, "PARTS SCHEDULE (CONTINUED)").at[0];
  const mine = s.sheets[more].prims.filter((p): p is Text => p.t === "text" && p.layer === "TABLES" && !!p.bold && /^\d+$/.test(p.s) && p.at[0] > tx && p.at[0] < tx + 12).map((p) => Number(p.s));
  assert.ok(first !== more || Math.abs(title(first, "PARTS SCHEDULE").at[0] - tx) > 12, "side by side, or on sheets of their own");
  assert.ok(Math.abs(Math.min(...mine) - (s.marks.length / 2 + 1)) <= 3, `the continuation starts at row ${Math.min(...mine)} of ${s.marks.length}`);
  // each table within the drawing area
  for (const i of on)
    for (const p of s.sheets[i].prims.filter((q): q is Text => q.t === "text" && q.layer === "TABLES")) assert.ok(p.at[0] > AREA[0] && p.at[0] < AREA[2] && p.at[1] > AREA[1] && p.at[1] < AREA[3], `sheet ${i + 1}: "${p.s}" off the drawing area`);
  // the checks read the schedule whole from either sheet
  for (const i of on) assert.equal(s.sheets[i].meta.schedule?.length, s.marks.length);
}
{
  // a schedule that fits a sheet: one table, no continuation
  const s = makeSet(input(rack(2)));
  passes(s, "a schedule of twelve rows");
  assert.ok(!s.sheets.some((sh) => sh.meta.tables?.includes("PARTS SCHEDULE (CONTINUED)")));
  assert.ok(!s.sheets.some((sh) => texts(s, s.sheets.indexOf(sh)).includes("PARTS SCHEDULE (CONTINUED)")));
}
console.log("A parts schedule longer than a sheet goes on over the next, each row once, every check passing; a short one is one table.");
