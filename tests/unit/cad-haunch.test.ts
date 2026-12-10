// A haunched tenon through the CAD engine's real worker: a door's top rail into a plain stile at its top end. The
// tenon's outer third is cut back to a short square haunch (10 long, or as deep as the stile's groove), the stile gets a
// mortise and a matching haunch slot out of its end; volumes worked out by hand to within 0.001 mm³, the rail's
// finished length, the defaults, each mistake in a plain sentence, the cut list, no false clash, the STEP file read
// back, and the shop drawings with the slot's and the haunch's sizes passing every drawing check. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { jointLine } from "../../src/cad/facts.js";
import { cadChecked } from "../../src/brain/modelTools.js";
import { modelProblem } from "../../src/store/model.js";
import { checkModel } from "../../src/shared/model3d/check.js";
import type { CadBox, CadFeat, CadModelInfo, CadPartInfo } from "../../src/shared/model3d/cadWire.js";
import { exactOutlines, shopSet } from "../../src/drawings/exact.js";
import { type DrawingSet, type SetInput } from "../../src/shared/drawing/sheets.js";
import { checkSet } from "../../src/shared/drawing/checks.js";
import { partDxf, readDxf, setDxf } from "../../src/shared/drawing/dxf.js";
import type { Text } from "../../src/shared/drawing/prims.js";
import { makeCutList } from "../../src/workshop/cut-list.js";
import type { ModelPart, ModelPayload } from "../../src/shared/protocol.js";
import { HAUNCH, PANEL_DOOR } from "./cad-joints-fixtures.js";

const EXACT = 0.001; // mm³
const near = (got: number, want: number, what: string) => assert.ok(Math.abs(got - want) < EXACT, `${what}: got ${got}, want ${want}`);
const build = async (m: ModelPayload) => {
  const r = await cadModel(m);
  if (!r.ok) assert.fail(r.error);
  return r.info;
};
const part = (info: CadModelInfo, id: string) => info.parts.find((p) => p.id === id)!;
const lost = (p: CadPartInfo) => p.stock_volume - p.volume;
const allChecksPass = (info: CadModelInfo, what: string) => {
  for (const c of info.checks) assert.ok(c.ok, `${what}: ${c.check} got ${JSON.stringify(c.got)} want ${c.want}`);
  assert.deepEqual(info.warnings, [], `${what} warnings`);
};
const refused = async (m: ModelPayload, re: RegExp) => {
  const r = await cadModel(m);
  assert.equal(r.ok, false, `refused: ${re}`);
  if (!r.ok) assert.match(r.error, re);
};
const rail = (j: Record<string, unknown>, change: Partial<ModelPart> = {}): ModelPayload => ({ parts: [HAUNCH.parts[0], { ...HAUNCH.parts[1], ...change, joints: [{ kind: "tenon", mate: "stile", ...j } as never] }] });
const feats = (p: CadPartInfo) => p.feats ?? [];

// The rail is 70 wide and 22 thick, at the stile's top end. The tenon: a third of the thickness (7), two thirds of the
// stile's 50 long (33); its inner shoulder 8 (the usual), none on the outer side, where the outer third of the 62 left
// (21) is cut back to a haunch 10 long. The stile loses the mortise 7 x 41 x 33 and a slot 7 x 21 x 10 out of its end;
// the rail gains them.
{
  const info = await build(HAUNCH);
  const tenon = 7 * 41 * 33,
    haunch = 7 * 21 * 10;
  near(lost(part(info, "stile")), tenon + haunch, "the stile loses the mortise and the haunch slot");
  near(-lost(part(info, "rail")), tenon + haunch, "the rail gains the tenon and the haunch");
  assert.deepEqual(part(info, "rail").size, [383, 22, 70], "the rail's finished length: 350 and the 33 tenon");
  assert.deepEqual(part(info, "rail").added.map((a) => a.what), ["haunched blind tenon 7 x 41 x 33, haunch 21 x 10"]);
  assert.deepEqual(info.joints[0].sizes, { type: "blind", thick: 7, width: 41, length: 33, shoulders: [8, 0], haunch: [21, 10] });
  assert.equal(jointLine(info.joints[0]), "tenon, Top rail into Stile: blind, 7 thick, 41 wide, 33 long, shoulders 8 and 0, with a haunch 21 wide and 10 long on the side at the mate's end");
  // the stile's mortise and its haunch slot, out of its top end (700), 10 deep from its inside face (50)
  type Slot = CadFeat & { box: CadBox };
  const [mortise, slot] = (["mortise", "haunch"] as const).map((k) => feats(part(info, "stile")).find((f): f is Slot => f.k === k)!);
  assert.deepEqual(mortise.box, { min: [17, 7.5, 638], max: [50, 14.5, 679] });
  assert.deepEqual(slot.box, { min: [40, 7.5, 679], max: [50, 14.5, 700] });
  const t = feats(part(info, "rail")).find((f) => f.k === "tenon")!;
  assert.ok(t.k === "tenon" && t.haunch);
  assert.deepEqual(t.haunch, { box: { min: [-10, 7.5, 49], max: [0, 14.5, 70] }, width: 21, length: 10 });
  allChecksPass(info, "haunch");
  // the cut list: the rail at its finished length, the haunched tenon said
  const cut = makeCutList(HAUNCH, "Door corner", undefined, info);
  assert.deepEqual(cut.rows.map((r) => [r.name, r.length, r.note]), [
    ["STILE", 700, ""],
    ["TOP RAIL", 383, "incl. haunched blind tenon 7 x 41 x 33, haunch 21 x 10"],
  ]);
  // no false clash once the engine has made it
  const checked = checkModel(HAUNCH, undefined, cadChecked({ ok: true, info, arrays: [] } as never));
  assert.deepEqual([checked.clashes, checked.errors], [[], []]);
}

// A haunch of a given length; a given tenon length.
{
  const info = await build(rail({ haunch: 15 }));
  near(lost(part(info, "stile")), 7 * 41 * 33 + 7 * 21 * 15, "a 15 haunch");
  const longer = await build(rail({ haunch: true, length: 40 }));
  near(lost(part(longer, "stile")), 7 * 41 * 40 + 7 * 21 * 10, "a 40 tenon with the usual haunch");
  assert.deepEqual(part(longer, "rail").size, [390, 22, 70]);
}
// In a grooved frame the haunch is as long as the stile's groove is deep, and fills the groove where it runs out of the
// stile's end (the panel door: grooves 10 deep; the same door with grooves 8 deep gives 8 long haunches).
{
  const info = await build(PANEL_DOOR);
  assert.deepEqual(info.joints.filter((j) => j.kind === "tenon").map((j) => j.sizes.haunch), [[20, 10], [20, 10], [27, 10], [27, 10]]);
  const shallow: ModelPayload = { parts: PANEL_DOOR.parts.map((p) => (p.id === "panel" ? { ...p, joints: p.joints!.map((j) => ({ ...j, depth: 8 })) } : p)) };
  const s = await build(shallow);
  assert.deepEqual(s.joints.filter((j) => j.kind === "tenon").map((j) => (j.sizes.haunch as number[])[1]), [8, 8, 8, 8]);
  allChecksPass(s, "shallow grooves");
}

// Mistakes, each one plain sentence.
const said = (m: ModelPayload) => modelProblem(m) ?? "";
assert.match(said(rail({ haunch: 0 })), /^Part 2 \(Top rail\), joint 1 \(haunch\): must be above zero\.$/);
assert.match(said(rail({ haunch: "yes" })), /^Part 2 \(Top rail\), joint 1 \(haunch\): haunch must be true \(the usual size\) or its length in mm, how far it stands out from the shoulder\.$/);
assert.match(said(rail({ haunch: 40, length: 33 })), /^Part 2 \(Top rail\), joint 1 \(haunch\): the haunch \(40\) must be shorter than the tenon \(33\); it is the stub beside it\.$/);
await refused(rail({ haunch: 40 }), /^Top rail's haunch \(40\) must be shorter than its tenon \(33\); give a shorter haunch, or a longer tenon\.$/);
await refused(rail({ haunch: true }, { at: [50, 0, 300] }), /^A haunch is for a rail at the end of its mate \(a door's top or bottom rail\); Top rail isn't at Stile's end, so leave haunch out\.$/);
await refused(rail({ haunch: true, shoulders: [58, 0] }), /^The haunch and shoulders leave less than 10 mm of tenon on Top rail; give smaller shoulders\.$/);

// The STEP file: a solid for each part, each volume the engine's.
{
  const { R } = await loadReplicad();
  const quiet = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  console.log = console.warn = console.error = console.info = () => {};
  const r = await cadStep(HAUNCH);
  Object.assign(console, quiet);
  assert.ok(r.ok, r.ok ? "" : r.error);
  const shape = await R.importSTEP(new Blob([new Uint8Array(r.bytes)]));
  const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
  const got = solids.map((s) => R.measureVolume(s as never)).sort((a, b) => a - b);
  const want = (await build(HAUNCH)).parts.map((p) => p.volume).sort((a, b) => a - b);
  assert.equal(got.length, want.length);
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `solid ${i}: ${v} against ${want[i]}`));
  shape.delete();
}

// The shop drawings: the stile's mortise and haunch slot each noted with their sizes, the rail's haunched tenon said
// under its title and its haunch dimensioned; every drawing check passing.
{
  const input: SetInput = { model: HAUNCH, title: "HAUNCH", number: "TST-SD-001", revision: "A", status: "PRELIMINARY", revisions: [{ rev: "A", date: "10.12.26", text: "Preliminary issue", by: "–" }], project: "Made up job", client: "Made up client", drawn: "–", date: "10.12.26" };
  const set: DrawingSet = await shopSet(input);
  assert.ok(set.cad);
  assert.deepEqual(set.cad!.plain, []);
  const outlines = await exactOutlines(HAUNCH, set);
  assert.ok(outlines);
  const failed = checkSet(set, { dxf: readDxf(setDxf(set)), partDxf: set.marks.map((mk) => ({ mark: mk.mark, dxf: readDxf(partDxf(set, mk.mark, outlines![mk.mark - 1])) })) }).filter((c) => !c.ok);
  assert.deepEqual(failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`), []);
  const texts = set.sheets.flatMap((s) => s.prims.filter((p): p is Text => p.t === "text").map((p) => p.s));
  for (const s of ["MORTISE 7 x 41, 33 DEEP", "HAUNCH SLOT 7 x 21, 10 DEEP", "HAUNCHED TENON 7 x 41, 33 LONG, HAUNCH 21 WIDE, 10 LONG"]) assert.ok(texts.includes(s), `${s}: ${texts.join(" | ")}`);
  const mk = set.marks.find((m) => m.label === "TOP RAIL")!.mark;
  const sh = set.sheets.find((s) => s.meta.views.some((v) => v.kind === "part" && v.mark === mk))!;
  const ids = new Set(sh.meta.views.filter((v) => v.kind === "part" && v.mark === mk).map((v) => v.id));
  const railTexts = sh.prims.filter((p): p is Text => p.t === "text" && !!p.view && ids.has(p.view)).map((p) => p.s);
  for (const n of ["383", "21", "41", "10"]) assert.ok(railTexts.includes(n), `the rail's ${n}: ${railTexts.join(" | ")}`);
}

await stopCadEngine();
console.log("cad haunch tests passed");
