// Food's part of the day summary: "1,850 Cal (7,740 kJ), protein 120 g. About a third of today is rough estimates." with
// the quick counters, a neutral line against his own targets when he has set any, and a line for each meal.
import { registerDayPart } from "../body/day.js";
import { localDay } from "../time.js";
import { MEALS, cal, round } from "./figures.js";
import { dayTotals, dayWords, entriesFor, shown } from "./log.js";

const MEAL_NAMES = { breakfast: "Breakfast", lunch: "Lunch", dinner: "Dinner", snack: "Snacks" } as const;
registerDayPart("food", day => {
  const list = entriesFor(day);
  if (!list.length) return null;
  const t = dayTotals(list);
  return {
    title: "Food",
    figures: [
      { label: "Energy", value: t.cal, unit: "Cal" }, { label: "Kilojoules", value: t.kj, unit: "kJ" }, { label: "Protein", value: round(t.protein_g, 0), unit: "g" },
      ...(t.rough_share > 0 ? [{ label: "Rough estimates", value: Math.round(t.rough_share * 100), unit: "%" }] : []),
      ...(t.water_ml > 0 ? [{ label: "Water", value: t.water_ml, unit: "mL" }] : []),
      ...(t.std_drinks > 0 ? [{ label: "Standard drinks", value: t.std_drinks, unit: "" }] : []),
    ],
    words: dayWords(t, day === localDay()),
    lines: MEALS.map(m => {
      const es = list.filter(e => e.meal === m);
      return es.length ? `${MEAL_NAMES[m]}: ${es.map(e => `${shown(e)}${e.confidence === "rough" ? " (rough)" : ""}`).join(", ")}. ${cal(es.reduce((n, e) => n + e.kj, 0)).toLocaleString("en-AU")} Cal.` : "";
    }).filter(Boolean),
  };
});
