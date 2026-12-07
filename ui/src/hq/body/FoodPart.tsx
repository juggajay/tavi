// Food: the food log's full side. Sections down the left (Day, Week, My foods, Targets, About the data), the chosen one
// beside it, like Training. Every figure is worked out on the PC; this part shows and changes what he chose.
import { Suspense, lazy, useState, type ComponentType, type LazyExoticComponent } from "react";
import "./food/food.css";

type Section = { key: string; label: string; Section: LazyExoticComponent<ComponentType> };
const section = (key: string, label: string, load: () => Promise<{ default: ComponentType }>): Section => ({ key, label, Section: lazy(load) });
const SECTIONS: Section[] = [
  section("day", "Day", () => import("./food/Day")),
  section("week", "Week", () => import("./food/Week")),
  section("mine", "My foods", () => import("./food/Mine")),
  section("targets", "Targets", () => import("./food/Targets")),
  section("data", "About the data", () => import("./food/Sources")),
];

export default function FoodPart() {
  const [key, choose] = useState(SECTIONS[0].key);
  const current = SECTIONS.find(s => s.key === key) ?? SECTIONS[0];
  return <div className="hs-training hs-food">
    <nav className="hs-sections" aria-label="Food">
      {SECTIONS.map(s => <button key={s.key} aria-current={s.key === current.key ? "page" : undefined} onClick={() => choose(s.key)}>{s.label}</button>)}
    </nav>
    <div className="hs-section-body"><Suspense fallback={<p className="hs-loading" role="status">Loading</p>}><current.Section key={current.key} /></Suspense></div>
  </div>;
}
