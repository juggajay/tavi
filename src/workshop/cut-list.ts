import type { ModelPayload, ModelMaterial } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { analyseParts } from "../shared/drawing/parts.js";
import { materialSaid } from "../shared/drawing/sheets.js";
import { second, requireSecond } from "../shared/calc/second.js";
import type { CadMade, CadModelInfo } from "../shared/model3d/cadWire.js";
import { cadFinished, countedWords } from "../shared/model3d/cadSizes.js";

/**
 * A cut list row. material: what it's made of in words: the owner's, as the newest issued shop drawing of the model
 * names it (TBC where the drawing says TBC), or with no drawing the model's own material; kind: the model's own
 * material (its colour in the viewer), which still says whether it's sheet stock. made: a row of parts the CAD engine's
 * joints added (dowels, bought ready made; a mitre's loose splines, cut to fit from offcuts): no part of the model of
 * their own (parts is empty), so no labels, no cutting layout and no totals; joins: the parts whose joints they are in.
 */
export type CutRow = {
  mark: string; quantity: number; name: string; thickness: number; width: number; length: number;
  material: string; kind: ModelMaterial; grain: string; note: string; parts: number[]; volume: number;
  grains: ("length" | "width" | "thickness" | "none")[];
  made?: CadMade; joins?: number[];
};
export type CutList = ReturnType<typeof makeCutList>;
export const CUT_COLUMNS = ["Mark", "Qty", "Name", "Thickness mm", "Width mm", "Length mm", "Material", "Grain", "Note"];
export const cutCells = (r: CutRow) => [r.mark, String(r.quantity), r.name, String(r.thickness), String(r.width), String(r.length), r.material, r.grain, r.note];
export const sheetMaterial = (m: string) => m === "ply" || m === "mdf";
/**
 * materials: the materials a shop drawing of this model was issued with, to name each part as it does. cad: the CAD
 * engine's file header for a model that uses its fields (src/workshop/tools.ts cadSizes): each part is then listed at
 * its finished size, with what its joints added, and the dowels and splines its joints added are rows of their own. Without it,
 * exactly as before.
 */
export function makeCutList(model: ModelPayload, title: string, materials?: Record<string, string> | null, cad?: CadModelInfo) {
  const namedMaterial = (p: { label: string; name: string; material: ModelMaterial }) => materials === undefined ? p.material : materialSaid(materials ?? undefined, p) ?? "TBC";
  const finished = cad ? cadFinished(model, cad) : undefined;
  const built = buildModel(model), analysed = analyseParts(model, built, namedMaterial, finished?.parts);
  const rows: CutRow[] = analysed.marks.map(mark => {
    const p = mark.first;
    const grains = [...new Set(mark.parts.map(i => analysed.parts[i].grain))];
    // (what the engine did to it: its joints' additions, counted, then its edges, holes and outline, as it says them)
    const fin = finished?.parts[p.index];
    const cadNote = fin ? [fin.added.length ? `incl. ${countedWords(fin.added).join(", ")}` : "", ...countedWords(fin.notes)].filter(Boolean).join("; ") : "";
    const shaped = mark.parts.some(i => model.parts[i].stock.type !== "box" || !!model.parts[i].cuts?.length) ? "shaped, see the drawing" : "";
    return {
      mark: String(mark.mark), quantity: mark.qty, name: mark.label,
      thickness: p.T, width: p.W, length: p.L,
      material: namedMaterial(p), kind: p.material,
      grain: grains.length > 1 ? "grain varies, see the drawing" : p.grain === 0 ? "grain along the length" : p.grain === 2 ? "grain across the width" : p.grain === 1 ? "grain through the thickness" : "no grain",
      grains: mark.parts.map(i => analysed.parts[i].grain === 0 ? "length" : analysed.parts[i].grain === 2 ? "width" : analysed.parts[i].grain === 1 ? "thickness" : "none"),
      note: cadNote ? [shaped, cadNote].filter(Boolean).join("; ") : shaped,
      parts: mark.parts, volume: mark.parts.reduce((v, i) => {
        // the engine's finished volume; else signed tetrahedra from the drawing faces, independent of the model's stored volume
        const exact = finished?.parts[i];
        if (exact) return v + exact.volume;
        let sum = 0;
        for (const face of analysed.parts[i].polys) for (let n = 1; n + 1 < face.v.length; n++) {
          const [a, b, c] = [face.v[0], face.v[n], face.v[n + 1]];
          sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        }
        return v + Math.abs(sum);
      }, 0),
    };
  });
  // the dowels and splines the joints added: a row for each kind, counted, numbered on from the parts
  for (const g of finished?.made ?? []) {
    const joined = [...new Set(g.joins.map((i) => model.parts[i].name))];
    rows.push({
      mark: String(rows.length + 1), quantity: g.count, name: g.name.toUpperCase(),
      thickness: g.size[0], width: g.size[1], length: g.size[2],
      material: namedMaterial({ label: g.name.toUpperCase(), name: g.name, material: g.material }), kind: g.material,
      grain: g.made === "spline" ? "grain across the width" : "grain along the length", grains: [],
      note: `${g.made === "spline" ? "loose spline, cut to fit, grain across the joint" : "fluted, bought ready made"}${joined.length ? `; in the joints of ${joined.join(" and ")}` : ""}`,
      parts: [], volume: g.count * g.volume, made: g.made, joins: g.joins,
    });
  }
  const pieces = rows.reduce((n, r) => n + r.quantity, 0);
  const volume = rows.reduce((n, r) => n + r.volume, 0);
  // an arrangement's base is left out (analyseParts gives it no mark): every other part is counted
  const base = model.arrangement?.base?.part, counted = built.parts.filter((p) => p.id !== base);
  // (with the engine: its dowels and splines counted too, and its volumes added up straight from its file rather than through the
  // marks; the engine's own checks proved each joint's volumes)
  const made = (finished?.made ?? []).reduce((n, g) => n + g.count, 0);
  const baseVolume = finished && base !== undefined ? finished.parts[model.parts.findIndex((p) => p.id === base)]?.volume ?? 0 : 0;
  // (parts the engine wasn't given, an arrangement's pieces without the CAD fields: their plain volumes; none otherwise)
  const notMade = finished ? built.parts.reduce((n, p, i) => (p.id === base || finished.parts[i] ? n : n + p.volume), 0) : 0;
  const checks = [second("Cut list pieces", pieces, counted.length + made, "count"), second("Cut list volume", volume, finished ? finished.volume - baseVolume + notMade : counted.reduce((n, p) => n + p.volume, 0), "number")];
  requireSecond(checks);
  const totals = new Map<string, { material: string; section: string; unit: "m" | "m²"; total: number }>();
  for (const r of rows) {
    if (r.made) continue;
    const sheet = sheetMaterial(r.kind), section = sheet ? `${r.thickness} mm` : `${r.thickness} × ${r.width} mm`;
    const unit = sheet ? "m²" : "m";
    const key = `${r.material.toLowerCase()}:${section}:${unit}`;
    const old = totals.get(key) ?? { material: r.material, section, unit, total: 0 };
    old.total += sheet ? r.quantity * r.width * r.length / 1e6 : r.quantity * r.length / 1000;
    totals.set(key, old);
  }
  return { title, pieces, volume, rows, totals: [...totals.values()], checks };
}
