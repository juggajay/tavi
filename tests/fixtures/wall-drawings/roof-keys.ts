// The made-up roofs' answer keys (set-a-roof-answers.json: a gable on Set A's four walls; set-c-roof-answers.json: a
// skillion store described by numbers), made with their test drawings (make_roof_drawings.py), and turned into what
// make_roof_frame takes. Used by the roof tests and the pictures script.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type Sec = [number, number];
export type RoofKey = {
  set: string;
  file: string;
  project: string;
  sheet: { number: string; title: string };
  revision: string;
  tag: string;
  kind: "gable" | "skillion";
  bears_on?: [string, string];
  gable_end_walls?: [string, string];
  outline: { length: number; width: number };
  plate_height?: number;
  low_plate_height?: number;
  high_plate_height?: number;
  plate_width: number;
  pitch_deg: number;
  rafters: { size: Sec; spacing: number; set_out_from: "start" | "end"; set_out_words: string };
  ridge?: Sec;
  eave_overhang: number;
  high_overhang?: number;
  tail_cut: "plumb" | "square";
  verge_overhang: number;
  fly_rafter?: Sec;
  outriggers?: { size: Sec; spacing: number };
  ceiling_joists?: { size: Sec; beside_rafters: boolean };
  collar_ties?: { size: Sec; height: number; every: number };
  gable_studs?: { size: Sec; spacing: number };
  fascia?: Sec;
  member_notes: [string, string][];
  drawn: Record<string, number | number[]>;
};
const here = path.dirname(fileURLToPath(import.meta.url));
export const roofKeyOf = (set: "a" | "c"): RoofKey => {
  const j = JSON.parse(readFileSync(path.join(here, `set-${set}-roof-answers.json`), "utf8"));
  return { set: j.set, file: j.file, project: j.project, sheet: j.sheet, revision: j.revision, ...j.roof, drawn: j.drawn };
};
export const roofPdfOf = (set: "a" | "c") => path.join(here, `set-${set}-roof.pdf`);

/** The roof as make_roof_frame takes it from its key, without what it sits on (walls, or the outline as numbers). */
export function roofFor(k: RoofKey) {
  return {
    tag: k.tag,
    title: `${k.project.replace(/^TEST BUILDING (\w) - /, "Set $1 ")} roof ${k.tag}`.slice(0, 120),
    kind: k.kind,
    pitch: k.pitch_deg,
    rafters: { size: k.rafters.size, spacing: k.rafters.spacing, set_out_from: k.rafters.set_out_from },
    ...(k.ridge ? { ridge: { size: k.ridge } } : {}),
    eave_overhang: k.eave_overhang,
    ...(k.high_overhang !== undefined ? { high_overhang: k.high_overhang } : {}),
    tail_cut: k.tail_cut,
    verge: { overhang: k.verge_overhang, ...(k.fly_rafter ? { fly_rafter: { size: k.fly_rafter } } : {}), ...(k.outriggers ? { outriggers: k.outriggers } : {}) },
    ...(k.ceiling_joists ? { ceiling_joists: k.ceiling_joists } : {}),
    ...(k.collar_ties ? { collar_ties: k.collar_ties } : {}),
    ...(k.gable_studs ? { gable_studs: k.gable_studs } : {}),
    ...(k.fascia ? { fascia: { size: k.fascia } } : {}),
    from: `${k.project.replace(/^TEST BUILDING (\w) - .*$/, "Set $1")} roof sheet ${k.sheet.number}`,
  };
}
/** Plain numbers for a roof not on walls: its outline and plates from the key. */
export function plainOf(k: RoofKey) {
  return { outline: { length: k.outline.length, width: k.outline.width }, plate_width: k.plate_width, ...(k.kind === "gable" ? { plate_height: k.plate_height } : { low_plate_height: k.low_plate_height, high_plate_height: k.high_plate_height }) };
}
