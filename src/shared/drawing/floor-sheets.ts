// Floor frame drawings: a floor made by the floor maker (src/workshop/floor-frame.ts), made again from its values and
// matched part by part to the model drawn, then handed to the sheets a floor frame and a deck share
// (platform-sheets.ts): the stumps and bearers plan, the joist plan, the flooring plan when the floor has flooring, two
// sections, the members laid flat, the cutting list and the member schedule.
// The maker's own record gives only what the model has no solid for: stumps that are marked points, where bearers are
// joined, each opening's clear hole, and the flooring (a counted layout, never parts). Everything else is measured from
// the parts.
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import type { PartInfo } from "./parts.js";
import type { Box, P2 } from "./prims.js";
import { type FrameWall, FrameError } from "./frames.js";
import { type CoverPiece, type PlatformInfo, platformOf, sameParts } from "./platform-sheets.js";
import { makeFloorFrame } from "../../workshop/floor-frame.js";

/** Each floor frame made again from its values and matched part by part to the model drawn; a mismatch is refused. */
export function frameFloors(m: ModelPayload, frames: FrameWall[], parts: PartInfo[], built: BuiltModel): PlatformInfo[] {
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The floor");
    if (f.piece !== null) throw new FrameError(`${f.piece}: a floor frame is drawn from its own model, not as a piece of an arrangement.`);
    const made = makeFloorFrame(f.params);
    if ("error" in made) throw new FrameError(`${tag}: its values can't be made into a floor frame now (${made.error}).`);
    if (!sameParts(m, made.payload)) throw new FrameError(`${tag}'s model doesn't match its own values. Make it again with change_floor_frame, then draw again.`);
    // the maker's own two ways (along the bearers, across them) to the plan as the model has it
    const w = made.input, x = w.bearer_direction === "x", at = w.at ?? [0, 0];
    const plan = (u: number, v: number): P2 => (x ? [at[0] + u, at[1] + v] : [at[0] + v, at[1] + u]);
    const box = (r: [number, number, number, number]): Box => { const a = plan(r[0], r[1]), c = plan(r[2], r[3]); return [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])]; };
    const h = made.facts.heights_mm, fl = made.geom.flooring;
    const pieces = (fl?.pieces ?? []).map((p): CoverPiece => {
      const q = box(p.rect);
      return { id: p.id, row: p.row, box: q, edges: [[[q[0], q[1]], [q[2], q[1]]], [[q[2], q[1]], [q[2], q[3]]], [[q[2], q[3]], [q[0], q[3]]], [[q[0], q[3]], [q[0], q[1]]]], length: p.length_mm, width: p.width_mm };
    });
    const stump = (id: string) => made.geom.stumps.find((s) => s.id === id);
    return platformOf({
      kind: "floor", tag, model: m, built, parts, right: [1, 0, 0], up: [0, 1, 0], zero: [0, 0, 0], bearerWay: x ? 0 : 1,
      outline: made.geom.outline.map(([u, v]) => plan(u, v)), setOut: made.facts.set_out,
      points: made.facts.stump_grid.marked_only ? made.geom.stumps.map((s) => plan(s.u, s.v)) : [],
      joins: made.facts.joins.flatMap((j) => { const s = stump(j.support); return s ? [plan(s.u, s.v)] : []; }),
      openings: made.facts.openings.map((o) => ({ tag: o.tag, box: box(o.clear) })),
      cover: fl ? { what: "FLOORING", piece: fl.kind === "sheets" ? "SHEET" : "BOARD", modelled: false, thick: fl.thickness_mm, top: h.floor_top, pieces, angle: 0 } : null,
      words: { NAME: "FLOOR FRAME", post: "STUMP", posts: "STUMPS" }, said: made.facts.overrides.filter((o) => o.result !== "done").map((o) => `own change ${o.number} ${o.result}`), joistZ: h.bearer_top, coverZ: h.joist_top,
    });
  });
}
