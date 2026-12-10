// Each part's DXF for a model that uses the CAD fields (src/drawings/shop.ts with src/shared/drawing/dxf.ts partDxf):
// the part as the CAD engine made it, seen face on as its drawing sees it. The bookcase side's 48 shelf-pin holes are
// true circles, 5 across, where the model put them; the rebate is a line on its face, not its outline; the arched
// apron's bottom is one true arc and its tenons are in its outline; millimetres. A model without the fields writes the
// same files as before and never starts the engine; with the engine not to be had, the plain outline. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { makeRevision } from "../../src/drawings/shop.js";
import { cadEngineState, cadForTests, stopCadEngine } from "../../src/cad/service.js";
import { partDxf, readDxf } from "../../src/shared/drawing/dxf.js";
import type { DxfFile } from "../../src/shared/drawing/prims.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { BOOKCASE, TABLE } from "./cad-fixtures.js";

const make = (model: ModelPayload, title: string) => makeRevision({ model, modelItem: null, title, project: "Sample job", client: "Sample client", persist: false });
/** Each part number's DXF, read back, by its label. */
async function partFiles(model: ModelPayload, title: string) {
  const made = await make(model, title);
  const files = made.set.marks.map((mk, i) => ({ mk, text: readFileSync(made.files.parts[i], "utf8") }));
  return { made, files, by: (label: string) => readDxf(files.find((f) => f.mk.label === label)!.text) };
}
const kinds = (d: DxfFile) => {
  const out: Record<string, number> = {};
  for (const e of d.entities) out[`${e.type} ${e.layer}`] = (out[`${e.type} ${e.layer}`] ?? 0) + 1;
  return out;
};
const extent = (d: DxfFile, layer: string) => {
  const xs = d.entities.filter((e) => e.layer === layer && e.type === "LINE").flatMap((e) => e.pts.map((p) => p[0]));
  const ys = d.entities.filter((e) => e.layer === layer && e.type === "LINE").flatMap((e) => e.pts.map((p) => p[1]));
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)].map((v) => Math.round(v * 1000) / 1000);
};
const sorted = (xs: number[]) => [...new Set(xs.map((x) => Math.round(x * 1000) / 1000))].sort((a, b) => a - b);

// A model without the CAD fields: the same files as before, and no engine.
const plain: ModelPayload = { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] };
const p = await partFiles(plain, "Two boards");
for (const f of p.files) assert.equal(f.text, partDxf(p.made.set, f.mk.mark), "the plain outline, as always");
assert.equal(cadEngineState().started, false, "a plain model's drawings never start the engine");

// The bookcase: the side's holes as true circles where the model put them, the rebate on a face.
const book = await partFiles(BOOKCASE, "Bookcase");
const side = book.by("SIDE");
assert.equal(side.units, 4, "millimetres");
assert.equal(side.version, "AC1009");
const holes = side.entities.filter((e) => e.type === "CIRCLE");
assert.equal(holes.length, 48, JSON.stringify(kinds(side)));
assert.ok(holes.every((h) => h.r === 2.5), "5 across");
// the side is drawn with its length across: each hole's distance along it, from one end, and in from an edge
const along = sorted(holes.map((h) => h.pts[0][0])), across = sorted(holes.map((h) => h.pts[0][1]));
const runs = [...Array.from({ length: 11 }, (_, i) => 224 + 32 * i), ...Array.from({ length: 13 }, (_, i) => 704 + 32 * i)];
assert.ok(JSON.stringify(along) === JSON.stringify(runs) || JSON.stringify(along) === JSON.stringify(sorted(runs.map((z) => 1200 - z))), `along the side: ${along}`);
assert.ok(JSON.stringify(across) === JSON.stringify([37, 194]) || JSON.stringify(across) === JSON.stringify([56, 213]), `in from the edge: ${across}`);
// the holes stop inside (10 deep in 18): on a face, not through; the rebate's line is on a face too
assert.ok(holes.every((h) => h.layer === "FACE" || h.layer === "HIDDEN"), "not through, so not on HOLES");
assert.deepEqual(extent(side, "OUTLINE"), [1200, 250]);
assert.ok(side.layers.includes("FACE"));
assert.ok(side.entities.some((e) => e.type === "TEXT" && /^SIDE \(PART \d+\), 2 REQ'D, 18 THICK$/.test(e.text ?? "")));
// the top: what goes into the housings (6 deep in each side) is in its outline, its finished length as the cut list's
const top = book.by("TOP");
assert.deepEqual(extent(top, "OUTLINE")[0], 764 + 2 * 6, "the top with what goes into the housings");

// The table: the arched apron's bottom is one true arc; its tenons are in its outline.
const table = await partFiles(TABLE, "Oak table");
const apron = table.by("ARCHED APRON");
const arcs = apron.entities.filter((e) => e.type === "ARC");
assert.equal(arcs.length, 1, JSON.stringify(kinds(apron)));
assert.equal(arcs[0].layer, "OUTLINE");
assert.equal(arcs[0].r, 3618.75, "a 30 rise over 930");
const [a0, a1] = [arcs[0].a0!, arcs[0].a1!];
assert.ok(Math.abs(((a1 - a0 + 360) % 360) - 2 * (90 - (Math.acos(465 / 3618.75) * 180) / Math.PI)) < 0.001, `its sweep ${a0} to ${a1}`);
assert.deepEqual(extent(apron, "OUTLINE"), [1004, 100], "930 between the shoulders, a 37 tenon each end");
assert.ok(!apron.entities.some((e) => e.type === "POLYLINE"), "lines and an arc, nothing approximated");

// The engine not to be had: the plain outline, as before.
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
const without = await partFiles(BOOKCASE, "Bookcase");
for (const f of without.files) assert.equal(f.text, partDxf(without.made.set, f.mk.mark));
cadForTests.setPackages();
cadForTests.clearCache();

await stopCadEngine();
console.log(`cad-dxf: ok. Side: ${JSON.stringify(kinds(side))}. Arched apron: ${JSON.stringify(kinds(apron))}.`);
