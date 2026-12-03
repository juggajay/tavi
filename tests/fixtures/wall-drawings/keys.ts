// The two made-up test buildings' answer keys (set-a-answers.json, set-b-answers.json, made with the test drawings)
// turned into what the wall tools take: a framing style from the framing notes, and each wall with its ends, the
// junctions in its side, its openings, and its line on the plan. Used by the end-to-end test and the pictures script.
// The notes don't say which end the studs are set out from (a bot asks); this chooses the start. Three studs at a
// corner: two in the wall that runs through, one in the wall that fits between, as the coordinator's reading has it.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type P2 = [number, number];
export type Key = {
  slab: { outline: P2[]; overall_x: number; overall_y: number };
  walls: { tag: string; outside_side: string | null; start: P2; end: P2; length: number; height: number; thickness: number; stud_spacing: number; top_plate: string; bottom_plate: string; junction: string; frame_footprint: { xmin: number; ymin: number; xmax: number; ymax: number } }[];
  openings: { tag: string; wall: string; offset_from_wall_start: number; width: number; height: number; sill_height: number; head_height: number; near_edge_point: P2; far_edge_point: P2; lintel: string }[];
  framing: { jambs: string; nogging: { rows: number; size: string; centre_height_above_ffl: number } };
  sheets: { number: string; title: string }[];
  revision: string;
};
const here = path.dirname(fileURLToPath(import.meta.url));
export const keyOf = (set: "a" | "b") => JSON.parse(readFileSync(path.join(here, `set-${set}-answers.json`), "utf8")) as Key;
export const pdfOf = (set: "a" | "b") => path.join(here, set === "a" ? "set-a-simple.pdf" : "set-b-harder.pdf");

/** "2/190 x 45 MGP10 on edge" or "90 x 45 head trimmer on flat" as the maker takes a member; nothing when not stated. */
export const memberOf = (s: string) => {
  const m = /^(?:(\d+)\/)?(\d+) x (\d+)\b.*\bon (edge|flat)\b/.exec(s);
  return m ? { size: [Number(m[2]), Number(m[3])], pieces: Number(m[1] ?? 1), on: m[4] } : undefined;
};
const plates = (s: string) => ({ count: /^double/i.test(s) ? 2 : 1, thickness: Number(/x (\d+)/.exec(s)![1]) });

export function styleFor(k: Key, name: string) {
  return {
    name, from: `${name} schedules and framing notes`, studs: [90, 45], set_out_from: "start",
    bottom_plates: plates(k.walls[0].bottom_plate), top_plates: plates(k.walls[0].top_plate),
    noggings: { heights: [k.framing.nogging.centre_height_above_ffl], size: [90, 45] },
    corners: { through: 2, between: 1, junction: 2 },
    jamb_studs: 1, jack_studs: /over 1900 wide get two/.test(k.framing.jambs) ? [{ up_to: 1900, count: 1 }, { up_to: 12000, count: 2 }] : 1,
    sill_trimmer: { size: [90, 45], on: "flat" },
  };
}

/**
 * Each wall as make_wall_frame takes it (style by name), with line: its plan line for arrange_models. A junction goes
 * wherever another wall's footprint meets its side away from its own end studs.
 */
export function wallsFor(k: Key, styleName: string, titlePrefix: string) {
  return k.walls.map((w) => {
    const d: P2 = [w.end[0] - w.start[0], w.end[1] - w.start[1]], len = Math.hypot(...d), u: P2 = [d[0] / len, d[1] / len], left: P2 = [-u[1], u[0]];
    const f = w.frame_footprint, mid: P2 = [(f.xmin + f.xmax) / 2, (f.ymin + f.ymax) / 2];
    const side = (mid[0] - w.start[0]) * left[0] + (mid[1] - w.start[1]) * left[1] > 0 ? "left" : "right";
    const out = ({ north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] } as Record<string, P2>)[w.outside_side ?? ""];
    const meets = /^runs through/i.test(w.junction) ? "through" : "between";
    const along = (p: P2) => (p[0] - w.start[0]) * u[0] + (p[1] - w.start[1]) * u[1];
    const junctions = k.walls.flatMap((o) => {
      const g = o.frame_footprint;
      const touch = o !== w && (u[0] ? (g.ymin === f.ymax || g.ymax === f.ymin) && g.xmin >= f.xmin && g.xmax <= f.xmax : (g.xmin === f.xmax || g.xmax === f.xmin) && g.ymin >= f.ymin && g.ymax <= f.ymax);
      if (!touch) return [];
      const a = Math.min(along([g.xmin, g.ymin]), along([g.xmax, g.ymax])), b = Math.max(along([g.xmin, g.ymin]), along([g.xmax, g.ymax]));
      const ends = meets === "through" ? 2 * 45 : 45;
      return a < ends - 0.5 || b > w.length - ends + 0.5 ? [] : [{ at: a, width: b - a, wall: o.tag }];
    });
    return {
      tag: w.tag, title: `${titlePrefix} ${w.tag}`, length: w.length, height: w.height, style: styleName, from: `${titlePrefix} plan and wall schedule`,
      spacing: w.stud_spacing, top_plates: plates(w.top_plate), start: { meets }, end: { meets },
      ...(out ? { outside: out[0] * left[0] + out[1] * left[1] > 0 ? "left" : "right" } : {}),
      ...(junctions.length ? { junctions } : {}),
      openings: k.openings.filter((o) => o.wall === w.tag).map((o) => ({ tag: o.tag, offset: o.offset_from_wall_start, width: o.width, height: o.height, sill: o.sill_height, ...(memberOf(o.lintel) ? { lintel: memberOf(o.lintel) } : {}) })),
      line: { from: w.start, to: w.end, side, thickness: w.thickness },
    };
  });
}
