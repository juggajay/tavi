// Shop drawings from the CAD engine's exact shapes (step 6), the gateway's half: for a model that uses the CAD fields,
// its finished parts from the engine (the same file the cut list reads, so the part numbers and sizes agree), then the
// set made once to learn which views it draws, those views worked out by the engine's own hidden-line removal
// (src/cad/service.ts cadViews), and the set made again with them. The sheets themselves are the same code as for any
// model (src/shared/drawing/sheets.ts makeSet). A model without the CAD fields is drawn exactly as before and never
// starts the engine; one whose shapes can't be had is drawn as plain boards, and the set says why in one sentence
// (exactNote), for the bot to pass on.
import type { CadOutline, CadView } from "../shared/model3d/cadWire.js";
import { buildModel } from "../shared/model3d/build.js";
import { compose } from "../shared/model3d/math.js";
import type { ModelPayload } from "../shared/protocol.js";
import { cadFinished } from "../shared/model3d/cadSizes.js";
import { usesCad } from "../shared/model3d/cadFields.js";
import { type CadSetInput, type DrawingSet, type SetInput, makeSet } from "../shared/drawing/sheets.js";
import { cadModel, cadOutlines, cadViews } from "../cad/service.js";

const PLAIN = "So the shop drawings show each part as a plain board, without what the joints, edges and holes make.";
/** How many times the set is made again for views it asked for that it didn't have (one is usual). */
const PASSES = 3;

/**
 * A model's shop drawing set: from the CAD engine's exact shapes when the model uses its fields, else as always.
 * timings: how long the engine's parts and views took and how many views it worked out, for the notes.
 */
export async function shopSet(inp: SetInput): Promise<DrawingSet> {
  if (!usesCad(inp.model)) return makeSet(inp);
  const plain = (why: string) => {
    const set = makeSet(inp);
    set.exactNote = why;
    return set;
  };
  const built = await cadModel(inp.model);
  if (!built.ok) return plain(`${built.error} ${PLAIN}`);
  const views = new Map<string, CadView>();
  const input = (): CadSetInput => ({ finished: cadFinished(inp.model, built.info), joints: built.info.joints, views, asks: new Map() });
  let cad = input();
  let set = makeSet({ ...inp, cad });
  for (let pass = 0; pass < PASSES && cad.asks.size; pass++) {
    const r = await cadViews(inp.model, [...cad.asks.values()]);
    if (!r.ok) return plain(`${r.error} ${PLAIN}`);
    for (const v of r.views) views.set(v.key, v);
    cad = input();
    set = makeSet({ ...inp, cad });
  }
  return set;
}

/**
 * For a model that uses the CAD fields, each part number's first part as the CAD engine made it, seen as its part
 * drawing sees it (its own frame turned into the drawing's): for its DXF. Null for a model without them (the engine is
 * never started) or when the engine can't be had (the plain outlines, as before; the drawings themselves stay plain).
 */
export async function exactOutlines(model: ModelPayload, set: DrawingSet): Promise<CadOutline[] | null> {
  if (!usesCad(model)) return null;
  const built = buildModel(model);
  const ask = set.marks.map((mk) => ({ id: model.parts[mk.first.index].id, r: compose(mk.first.modelToDraw, built.parts[mk.first.index].frame).r }));
  const r = await cadOutlines(model, ask);
  return r.ok ? r.outlines : null;
}
