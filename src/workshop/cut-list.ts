import type { ModelPayload, ModelMaterial } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { analyseParts } from "../shared/drawing/parts.js";
import { materialSaid } from "../shared/drawing/sheets.js";
import { second, requireSecond } from "../shared/calc/second.js";

/**
 * A cut list row. material: what it's made of in words: the owner's, as the newest issued shop drawing of the model
 * names it (TBC where the drawing says TBC), or with no drawing the model's own material; kind: the model's own
 * material (its colour in the viewer), which still says whether it's sheet stock.
 */
export type CutRow = {
  mark: string; quantity: number; name: string; thickness: number; width: number; length: number;
  material: string; kind: ModelMaterial; grain: string; note: string; parts: number[]; volume: number;
  grains: ("length" | "width" | "thickness" | "none")[];
};
export type CutList = ReturnType<typeof makeCutList>;
export const CUT_COLUMNS = ["Mark", "Qty", "Name", "Thickness mm", "Width mm", "Length mm", "Material", "Grain", "Note"];
export const cutCells = (r: CutRow) => [r.mark, String(r.quantity), r.name, String(r.thickness), String(r.width), String(r.length), r.material, r.grain, r.note];
export const sheetMaterial = (m: string) => m === "ply" || m === "mdf";
/** materials: the materials a shop drawing of this model was issued with, to name each part as it does. */
export function makeCutList(model: ModelPayload, title: string, materials?: Record<string, string> | null) {
  const namedMaterial = (p: { label: string; name: string; material: ModelMaterial }) => materials === undefined ? p.material : materialSaid(materials ?? undefined, p) ?? "TBC";
  const built = buildModel(model), analysed = analyseParts(model, built, namedMaterial);
  const rows: CutRow[] = analysed.marks.map(mark => {
    const p = mark.first;
    const grains = [...new Set(mark.parts.map(i => analysed.parts[i].grain))];
    return {
      mark: String(mark.mark), quantity: mark.qty, name: mark.label,
      thickness: p.T, width: p.W, length: p.L,
      material: namedMaterial(p), kind: p.material,
      grain: grains.length > 1 ? "grain varies, see the drawing" : p.grain === 0 ? "grain along the length" : p.grain === 2 ? "grain across the width" : p.grain === 1 ? "grain through the thickness" : "no grain",
      grains: mark.parts.map(i => analysed.parts[i].grain === 0 ? "length" : analysed.parts[i].grain === 2 ? "width" : analysed.parts[i].grain === 1 ? "thickness" : "none"),
      note: mark.parts.some(i => model.parts[i].stock.type !== "box" || !!model.parts[i].cuts?.length) ? "shaped, see the drawing" : "",
      parts: mark.parts, volume: mark.parts.reduce((v, i) => {
        // Signed tetrahedra from the drawing faces, independent of the model's stored volume.
        let sum = 0;
        for (const face of analysed.parts[i].polys) for (let n = 1; n + 1 < face.v.length; n++) {
          const [a, b, c] = [face.v[0], face.v[n], face.v[n + 1]];
          sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
        }
        return v + Math.abs(sum);
      }, 0),
    };
  });
  const pieces = rows.reduce((n, r) => n + r.quantity, 0);
  const volume = rows.reduce((n, r) => n + r.volume, 0);
  // an arrangement's base is left out (analyseParts gives it no mark): every other part is counted
  const base = model.arrangement?.base?.part, counted = built.parts.filter((p) => p.id !== base);
  const checks = [second("Cut list pieces", pieces, counted.length, "count"), second("Cut list volume", volume, counted.reduce((n, p) => n + p.volume, 0), "number")];
  requireSecond(checks);
  const totals = new Map<string, { material: string; section: string; unit: "m" | "m²"; total: number }>();
  for (const r of rows) {
    const sheet = sheetMaterial(r.kind), section = sheet ? `${r.thickness} mm` : `${r.thickness} × ${r.width} mm`;
    const unit = sheet ? "m²" : "m";
    const key = `${r.material.toLowerCase()}:${section}:${unit}`;
    const old = totals.get(key) ?? { material: r.material, section, unit, total: 0 };
    old.total += sheet ? r.quantity * r.width * r.length / 1e6 : r.quantity * r.length / 1000;
    totals.set(key, old);
  }
  return { title, pieces, volume, rows, totals: [...totals.values()], checks };
}
