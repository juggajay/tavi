// Checking a nutrition panel in code before it is kept: a bot reads the panel from his photo with its own eyes and
// passes the figures; nothing is saved until they add up. Energy should be within 15% of 17 x protein + 17 x
// carbohydrate + 37 x fat + 8 x fibre + 29 x alcohol (kJ a gram; within 20 kJ for nearly-nothing foods such as a diet
// drink), each per-serve figure should be the per-100 figure x serve / 100 within the panel's rounding, sugars no more
// than carbohydrate and saturated fat no more than fat. A panel that fails comes back with what does not add up.
import { KJ_PER_G, NUTRIENTS, LABELS, UNITS, empty, round, type Figures, type Nutrient } from "./figures.js";

export type PanelFigures = Partial<Record<Nutrient, number>> & { kcal?: number };
export type Panel = { per_100: PanelFigures; per_serve?: PanelFigures; serve_g?: number | null; basis?: "g" | "ml" };
export type Check = { ok: boolean; problems: string[]; per100: Figures; computed_kj: number | null; notes: string[] };

const unitTol: Record<string, number> = { kJ: 3, g: 0.15, mg: 3 };
const show = (k: Nutrient, v: number) => `${k === "kj" || k === "sodium_mg" ? Math.round(v).toLocaleString("en-AU") : round(v, 1)} ${UNITS[k]}`;

/** Per-100 figures from a panel: kJ from Calories when only those are given. */
export function per100Of(p: PanelFigures): { figures: Figures; notes: string[] } {
  const figures = empty(), notes: string[] = [];
  for (const k of NUTRIENTS) { const v = p[k]; figures[k] = typeof v === "number" && Number.isFinite(v) ? v : null; }
  if (figures.kj === null && typeof p.kcal === "number") { figures.kj = Math.round(p.kcal * 4.184); notes.push("Energy given in Calories only: kJ worked out as Cal x 4.184."); }
  return { figures, notes };
}

export function checkPanel(panel: Panel): Check {
  const problems: string[] = [];
  const { figures, notes } = per100Of(panel.per_100);
  const per = panel.basis === "ml" ? "100 mL" : "100 g";
  for (const k of NUTRIENTS) if (figures[k] !== null && figures[k]! < 0) problems.push(`${LABELS[k]} can't be below nothing.`);
  if (figures.kj === null) problems.push(`The energy per ${per} is missing: read it from the panel (in kJ).`);
  for (const k of ["protein_g", "fat_g", "carb_g"] as const) if (figures[k] === null) problems.push(`${LABELS[k]} per ${per} is missing: read it from the panel.`);
  const g = (k: Nutrient) => figures[k] ?? 0;
  let computed: number | null = null;
  if (figures.kj !== null && figures.protein_g !== null && figures.fat_g !== null && figures.carb_g !== null) {
    computed = Math.round(KJ_PER_G.protein_g * g("protein_g") + KJ_PER_G.carb_g * g("carb_g") + KJ_PER_G.fat_g * g("fat_g") + KJ_PER_G.fibre_g * g("fibre_g") + KJ_PER_G.alcohol_g * g("alcohol_g"));
    const gap = Math.abs(figures.kj - computed);
    if (gap > Math.max(0.15 * computed, 20)) {
      problems.push(`Energy ${show("kj", figures.kj)} per ${per} doesn't fit the rest: its protein, fat, carbohydrate, fibre and alcohol give about ${show("kj", computed)} (more than 15% apart). Read the energy and those figures again; a figure from the per-serve column, or Calories read as kJ, would do this.`);
    }
  }
  if (figures.sugars_g !== null && figures.carb_g !== null && figures.sugars_g > figures.carb_g + 0.1) problems.push(`Sugars (${show("sugars_g", figures.sugars_g)}) can't be more than carbohydrate (${show("carb_g", figures.carb_g)}).`);
  if (figures.sat_fat_g !== null && figures.fat_g !== null && figures.sat_fat_g > figures.fat_g + 0.1) problems.push(`Saturated fat (${show("sat_fat_g", figures.sat_fat_g)}) can't be more than fat (${show("fat_g", figures.fat_g)}).`);
  if (panel.basis !== "ml") {
    const solids = g("protein_g") + g("fat_g") + g("carb_g") + g("fibre_g") + g("alcohol_g");
    if (solids > 105) problems.push(`Protein, fat, carbohydrate, fibre and alcohol add up to ${round(solids, 1)} g in 100 g: more than the food itself.`);
  }
  const serve = panel.serve_g;
  if (serve !== undefined && serve !== null && (!(serve > 0) || serve > 5000)) problems.push("The serve size should be between 1 and 5,000 g (or mL).");
  if (panel.per_serve) {
    if (!serve) problems.push("A per-serve column needs the serve size: read it from the panel (\"Serving size: 30 g\").");
    else {
      const s = per100Of(panel.per_serve).figures;
      for (const k of NUTRIENTS) {
        const a = figures[k], b = s[k];
        if (a === null || b === null) continue;
        const want = a * serve / 100, tol = Math.max(unitTol[UNITS[k]] ?? 0.15, 0.03 * want);
        if (Math.abs(b - want) > tol) problems.push(`Per serve ${LABELS[k].toLowerCase()} ${show(k, b)} doesn't match per ${per} (${show(k, a)}) for a ${round(serve, 1)} ${panel.basis === "ml" ? "mL" : "g"} serve, which gives ${show(k, want)}. Check the serve size and both columns.`);
      }
    }
  }
  return { ok: problems.length === 0, problems, per100: figures, computed_kj: computed, notes };
}
