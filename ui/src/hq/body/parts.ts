// The Health space's parts, across the top in this order. Each part is its own file with a default export, loaded the
// first time it is opened; a later update fills a part (Food, Progress) by changing that part's own file, or adds one
// line here for a new part.
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

export type PartDef = { key: string; label: string; Part: LazyExoticComponent<ComponentType> };
const part = (key: string, label: string, load: () => Promise<{ default: ComponentType }>): PartDef => ({ key, label, Part: lazy(load) });

export const PARTS: PartDef[] = [
  part("today", "Today", () => import("./TodayPart")),
  part("training", "Training", () => import("./TrainingPart")),
  part("food", "Food", () => import("./FoodPart")),
  part("body", "Body", () => import("./BodyPart")),
  part("progress", "Progress", () => import("./ProgressPart")),
];
