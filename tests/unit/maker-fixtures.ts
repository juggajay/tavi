// Typical made-up inputs shared by registration, drawings and menu checks.
import { makeFloorFrame } from "../../src/workshop/floor-frame.js";
import { makeStair } from "../../src/workshop/stair.js";
import { makeDeck } from "../../src/workshop/deck.js";
import { makePergola } from "../../src/workshop/pergola.js";
import { makeCeilingFrame } from "../../src/workshop/ceiling-frame.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
export const floorInput = () => ({ tag: "F1", title: "Sample floor", outline: { length: 6000, width: 4000 }, floor_height: 1000, bearer_direction: "x", bearers: { size: [190, 90], grid: { lines: [100, 2000, 3900] }, stock_length: 6000, ends: "outline" }, joists: { size: [140, 45], spacing: 450, set_out_from: "start", ends: "outline" }, supports: { grid: { lines: [100, 3000, 5900] }, size: [100, 100], height: 670 }, rim: { size: [140, 45] }, end_joists: { size: [140, 45] } });
export const stairInput = () => ({ tag: "S1", title: "Sample stair", layout: "straight", total_rise_mm: 2700, width_mm: 900, going_mm: 260, risers: 15, open_risers: false, top_tread: "below", strings: { kind: "cut", size: [300, 45], count: 2 }, tread: { thickness_mm: 40, nosing_mm: 25 }, riser_mm: 18, upper_floor_receiving_mm: 40 });
export const quarterInput = () => ({ ...stairInput(), tag: "S2", title: "Sample turning stair", layout: "quarter", landing: { lower_risers: 8, length_mm: 1000, deck_mm: 40, trimmer: [190, 90], joist: [140, 45], spacing_mm: 285, support: "posts", post: [90, 90] } });
export const deckInput = () => ({ tag: "D1", title: "Sample deck", outline: { length: 4800, width: 3000 }, height: 900, posts: { size: [90, 90], x: [100, 2400, 4700], y: [100, 2900] }, bearers: { size: [190, 90] }, joists: { size: [140, 45], spacing: 450, set_out_from: "start" }, boards: { width: 140, thickness: 22, gap: 5, angle: 0, overhang: 0, stock_length: 6000, joint_gap: 0 } });
export const pergolaInput = () => ({ tag: "P1", title: "Sample pergola", outline: { length: 3600, width: 3000 }, posts: { size: [140, 140], height: 2400, x: [100, 3500], y: [100, 2800] }, beams: { size: [190, 90], bearing: "housed", housing_depth: 35, overhang: [0, 0] }, rafters: { size: [140, 45], spacing: 600, set_out_from: "start", overhang: [0, 0], ends: "plumb" }, pitch: 0 });
export const ceilingInput = () => ({ tag: "C1", title: "Sample ceiling", outline: { length: 6000, width: 4000 }, plate_height: 2700, plate_width: 90, joists: { size: [140, 45], spacing: 450 } });

export function typicalModels(): { name: string; payload: ModelPayload }[] {
  return [
    ["floor", () => makeFloorFrame(floorInput())],
    ["straight stair", () => makeStair(stairInput())],
    ["quarter stair", () => makeStair(quarterInput())],
    ["deck", () => makeDeck({ ...deckInput(), material: "pine" })],
    ["pergola", () => makePergola({ ...pergolaInput(), material: "pine" })],
    ["ceiling", () => makeCeilingFrame(ceilingInput())],
  ].map(([name, build]) => {
    const result = (build as () => { payload: ModelPayload } | { error: string })();
    if ("error" in result) throw new Error(`${name}: ${result.error}`);
    return { name: name as string, payload: result.payload };
  });
}
