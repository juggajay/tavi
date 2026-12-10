// A tall cabinet's side at 1:20 (CAD follow-up 3): 2400 high, 900 wide, 3 fixed and 8 adjustable shelves. Its five
// holes across each end are 117.5 apart, under 6 mm on the paper, too close for "117.5" to stand in each space: they are
// one size from the first to the last, "4 @ 117.5" (with "= 470" where that fits), and every drawing check passes, none
// of them eased. Where the spaces have room (the same holes at 1:10) each is its own size, as before.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { stopCadEngine } from "../../src/cad/service.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { DimMeta, Text } from "../../src/shared/drawing/prims.js";
import { makeCabinet } from "../../src/workshop/cabinet.js";

const input = (model: Parameters<typeof shopSet>[0]["model"]) => ({ model, title: "TALL CABINET", number: "TST-SD-001", revision: "A", status: "PRELIMINARY" as const, revisions: [{ rev: "A", date: "11.12.26", text: "Preliminary issue", by: "–" }], project: "Made up project", client: "Made up client", drawn: "–", date: "11.12.26" });
const drawn = async (values: Record<string, unknown>) => {
  const made = makeCabinet(values);
  assert.ok(!("error" in made), "error" in made ? made.error : "");
  const set = await shopSet(input(made.payload));
  assert.ok(set.cad && !set.exactNote, set.exactNote ?? "");
  const outlines = await exactOutlines(made.payload, set);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines?.[mk.mark - 1])) })) }).filter((c) => !c.ok);
  return { set, failed: failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`) };
};
// the side's own view: its texts and sizes
const sideOf = (set: Awaited<ReturnType<typeof shopSet>>) => {
  const mark = set.marks.find((m) => m.label === "SIDE")!.mark;
  const sh = set.sheets.find((s) => s.meta.views.some((v) => v.kind === "part" && v.mark === mark))!;
  const ids = new Set(sh.meta.views.filter((v) => v.kind === "part" && v.mark === mark).map((v) => v.id));
  return { scale: sh.meta.views.find((v) => v.kind === "part" && v.mark === mark)!.scale, texts: sh.prims.filter((p): p is Text => p.t === "text" && !!p.view && ids.has(p.view)).map((p) => p.s), dims: sh.meta.dims.filter((d: DimMeta) => ids.has(d.view)) };
};

{
  const { set, failed } = await drawn({ kind: "tall", width_mm: 900, height_mm: 2400, shelves: { fixed: 3, adjustable: 8 } });
  assert.deepEqual(failed, []);
  const side = sideOf(set);
  assert.equal(side.scale, 20);
  // by hand: the holes at 37, 154.5, 272, 389.5 and 507 across the 560: 37, then four spaces of 117.5 (470), then 53
  assert.ok(side.texts.includes("4 @ 117.5"), side.texts.join(" | "));
  assert.ok(!side.texts.includes("117.5"), "no space of 117.5 sized on its own at 1:20");
  const run = side.dims.filter((d) => Math.abs(d.value - 470) < 0.01);
  assert.ok(run.length >= 1, "the four spaces are one size of 470");
  for (const v of [37, 53]) assert.ok(side.dims.some((d) => Math.abs(d.value - v) < 0.01), `${v} sized`);
}
// the base cabinet's side at 1:10: the spaces have room, each its own size as before
{
  const { set, failed } = await drawn({ kind: "base", width_mm: 600 });
  assert.deepEqual(failed, []);
  const side = sideOf(set);
  assert.equal(side.scale, 10);
  assert.ok(side.texts.filter((t) => t === "117.5").length >= 2, side.texts.join(" | "));
  assert.ok(!side.texts.some((t) => t.includes("@ 117.5")));
}

await stopCadEngine();
console.log("A tall cabinet's side at 1:20: evenly spaced holes too close for their sizes are one size, every check passing; at 1:10 each space is its own size.");
