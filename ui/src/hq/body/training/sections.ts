// The Training part's sections, in this order down the left, one line each with its own file.
import { lazy, type ComponentType, type LazyExoticComponent } from "react";

export type SectionDef = { key: string; label: string; Section: LazyExoticComponent<ComponentType> };
const section = (key: string, label: string, load: () => Promise<{ default: ComponentType }>): SectionDef => ({ key, label, Section: lazy(load) });

export const SECTIONS: SectionDef[] = [
  section("sessions", "Sessions", () => import("./Sessions")),
  section("routines", "Routines", () => import("./Routines")),
  section("programmes", "Programmes", () => import("./Programmes")),
  section("exercises", "Exercises", () => import("./Exercises")),
  section("calculators", "Calculators", () => import("./Calculators")),
  section("transfer", "Import and export", () => import("./Transfer")),
  section("settings", "Settings", () => import("./Settings")),
];
