// A made-up lattice screen frame, built the way a bot builds one with show_model and make_lattice: an outer frame 2650
// long by 1900 high of 90 x 120 members (90 on the face, 120 deep, front at y 0) with 45 degree mitred corners, each
// corner held by one separate slip tenon 20 thick, 84.9 x 84.9, housed in both members, 20 back from the front face; a
// rebate 27.5 x 60 (from the back) running round the opening; two front-half mullions 90 x 60 at 1800 with stub tenons
// (60 wide, 20 thick, 40 long, 15 shoulders); a centre mid rail 1230 and two side mid rails 650 the same way; and a
// lattice of 25 x 12 slats at 45 degrees in two crossing layers, ends running 25 into the rebate. No real job's names.
//
// The corner can be modelled in more than one way, since nothing tells a bot which:
//   mitre "cut":   each member a box with a triangle cut off each end (a prism cut), the mitre a cut;
//   mitre "stock": each member's stock its mitred outline (a prism), so the mitre is no cut at all;
//   tenon "square": the slip tenon an upright square box with its diagonal on the mitre (its housing in each member the
//                  same box as a cut: a triangle of it lies in each);
//   tenon "turned": the slip tenon a box turned 45 degrees, square to the mitre, half in each member (the way it is
//                  made: a mortise square into each mitre face), its housing in each member that turned box as a cut;
//   tenon "diamond": the same drawn as a prism, its outline the turned square's four corners (its box 84.9 square: the
//                  square itself 60 a side), centred on the mitre, its housing that prism as a cut.
import type { ModelDesign, ModelPart, ModelPayload } from "../../src/shared/protocol.js";
import { makeLattice } from "../../src/workshop/lattice.js";

export const SCREEN = { W: 2650, H: 1900, F: 90, D: 120, tenon: 60 * Math.SQRT2, tenonT: 20, tenonY: 20, rebate: { w: 27.5, d: 60 } };
export type CornerWay = { mitre: "cut" | "stock"; tenon: "square" | "turned" | "diamond" };

type P2 = [number, number];
const prismXZ = (points: P2[], y0: number, depth: number) => ({ type: "prism" as const, plane: "xz" as const, points, depth, at: [0, y0, 0] as [number, number, number] });
const box = (at: [number, number, number], size: [number, number, number], rot?: [number, number, number]) => ({ type: "box" as const, size, at, ...(rot ? { rot } : {}) });

/** The four frame members, their slip tenons, and what's cut for the mullions and mid rails. */
export function screenFrame(way: CornerWay): ModelPart[] {
  const { W, H, F, D } = SCREEN;
  const t = SCREEN.tenon,
    ty = SCREEN.tenonY,
    tt = SCREEN.tenonT;
  const rb = SCREEN.rebate;
  // each corner's slip tenon, in the model: where its box goes (and turned or not)
  // corners: bottom left, top left, bottom right, top right
  const corners: { at: [number, number, number]; rot?: [number, number, number] }[] =
    way.tenon === "square"
      ? [
          // its diagonal along the mitre, centred on it
          { at: [F / 2 - t / 2, ty, F / 2 - t / 2] },
          { at: [F / 2 - t / 2, ty, H - F / 2 - t / 2] },
          { at: [W - F / 2 - t / 2, ty, F / 2 - t / 2] },
          { at: [W - F / 2 - t / 2, ty, H - F / 2 - t / 2] },
        ]
      : [
          // turned 45 degrees: square to the mitre, its corners on the members' outer faces, running to the inner corner
          { at: [0, ty, 60], rot: [0, 45, 0] },
          { at: [0, ty, H - 60], rot: [0, 45, 0] },
          { at: [W - 120, ty, 60], rot: [0, 45, 0] },
          { at: [W - 120, ty, H - 60], rot: [0, 45, 0] },
        ];
  // (a diamond: a prism whose outline is a square 60 a side turned 45 degrees, centred on the mitre's middle)
  const mitreMids: P2[] = [[F / 2, F / 2], [F / 2, H - F / 2], [W - F / 2, F / 2], [W - F / 2, H - F / 2]];
  const diamond = (k: number, off: [number, number, number]): P2[] => {
    const [cx, cz] = mitreMids[k];
    const r = t / 2;
    return [[cx - r - off[0], cz - off[2]], [cx - off[0], cz - r - off[2]], [cx + r - off[0], cz - off[2]], [cx - off[0], cz + r - off[2]]];
  };
  const housing = (k: number, off: [number, number, number]) => (way.tenon === "diamond" ? prismXZ(diamond(k, off), ty, tt) : box([corners[k].at[0] - off[0], corners[k].at[1] - off[1], corners[k].at[2] - off[2]], [t, tt, t], corners[k].rot));
  // mullion and mid rail mortises: 60 x 20, 40 deep
  const mullX = [660, 1900];
  const midZ = 905;
  const member = (id: string, name: string, at: [number, number, number], size: [number, number, number], outline: P2[], ends: P2[][], cuts: ModelPart["cuts"]): ModelPart => ({
    id,
    name,
    material: "hardwood",
    grain: size[0] > size[2] ? "x" : "z",
    stock: way.mitre === "stock" ? prismXZ(outline, 0, D) : box([0, 0, 0], size),
    cuts: [...(way.mitre === "cut" ? ends.map((e) => prismXZ(e, -1, D + 2)) : []), ...(cuts ?? [])],
    at,
  });
  const bottom = member(
    "rb",
    "Bottom rail",
    [0, 0, 0],
    [W, D, F],
    [[0, 0], [W, 0], [W - F, F], [F, F]],
    [[[-5, -5], [95, 95], [-5, 95]], [[W + 5, -5], [W + 5, 95], [W - 95, 95]]],
    [box([-1, rb.d, F - rb.w], [W + 2, D - rb.d + 1, rb.w + 1]), housing(0, [0, 0, 0]), housing(2, [0, 0, 0]), ...mullX.map((x) => box([x + 15, 20, 50], [60, 20, 41]))],
  );
  const top = member(
    "rt",
    "Top rail",
    [0, 0, H - F],
    [W, D, F],
    [[F, 0], [W - F, 0], [W, F], [0, F]],
    [[[-5, 95], [95, -5], [-5, -5]], [[W - 95, -5], [W + 5, 95], [W + 5, -5]]],
    [box([-1, rb.d, -1], [W + 2, D - rb.d + 1, rb.w + 1]), housing(1, [0, 0, H - F]), housing(3, [0, 0, H - F]), ...mullX.map((x) => box([x + 15, 20, -1], [60, 20, 41]))],
  );
  const left = member(
    "sl",
    "Left stile",
    [0, 0, 0],
    [F, D, H],
    [[0, 0], [F, F], [F, H - F], [0, H]],
    [[[-5, -5], [95, 95], [95, -5]], [[-5, H + 5], [95, H - 95], [95, H + 5]]],
    [box([F - rb.w, rb.d, -1], [rb.w + 1, D - rb.d + 1, H + 2]), housing(0, [0, 0, 0]), housing(1, [0, 0, 0]), box([50, 20, midZ + 15], [41, 20, 60])],
  );
  const right = member(
    "sr",
    "Right stile",
    [W - F, 0, 0],
    [F, D, H],
    [[0, F], [F, 0], [F, H], [0, H - F]],
    [[[95, -5], [-5, 95], [-5, -5]], [[-5, H - 95], [95, H + 5], [-5, H + 5]]],
    [box([-1, rb.d, -1], [rb.w + 1, D - rb.d + 1, H + 2]), housing(2, [W - F, 0, 0]), housing(3, [W - F, 0, 0]), box([-1, 20, midZ + 15], [41, 20, 60])],
  );
  const tenons: ModelPart[] = corners.map((c, k) =>
    way.tenon === "diamond"
      ? { id: `st${k + 1}`, name: `Slip tenon ${k + 1}`, material: "hardwood", grain: "x", stock: prismXZ(diamond(k, [0, 0, 0]), ty, tt) }
      : { id: `st${k + 1}`, name: `Slip tenon ${k + 1}`, material: "hardwood", grain: "x", stock: box([0, 0, 0], [t, tt, t]), at: c.at, ...(c.rot ? { rot: c.rot } : {}) },
  );
  // a stub tenon at each end of a member running along `ax` (z for a mullion, x for a mid rail): 60 wide, 20 thick, 40 long
  const stubCuts = (len: number, along: "x" | "z"): ModelPart["cuts"] => {
    const out: ModelPart["cuts"] = [];
    for (const z0 of [0, len - 40]) {
      // across the 90 face: off 0..15 and 75..90; through the 60 depth: off 0..20 and 40..60
      const pieces: [number, number, number, number][] = [
        [-1, 15, -1, 61],
        [75, 91, -1, 61],
        [15, 75, -1, 20],
        [15, 75, 40, 61],
      ];
      for (const [a0, a1, y0, y1] of pieces)
        out.push(along === "z" ? box([a0, y0, z0 - (z0 ? 0 : 1)], [a1 - a0, y1 - y0, 41]) : box([z0 - (z0 ? 0 : 1), y0, a0], [41, y1 - y0, a1 - a0]));
    }
    return out;
  };
  // (a mullion starts at z 50: its mid rail mortises, one from each side, are at the mid rails' height in its own frame)
  const mullions: ModelPart[] = mullX.map((x, k) => ({ id: `mu${k + 1}`, name: `Mullion ${k + 1}`, material: "hardwood", grain: "z", stock: box([0, 0, 0], [90, 60, 1800]), cuts: [...(stubCuts(1800, "z") ?? []), box([-1, 20, midZ + 15 - 50], [41, 20, 60]), box([50, 20, midZ + 15 - 50], [41, 20, 60])], at: [x, 0, 50] }));
  const mid = (id: string, name: string, x0: number, len: number): ModelPart => ({ id, name, material: "hardwood", grain: "x", stock: box([0, 0, 0], [len, 60, 90]), cuts: stubCuts(len, "x"), at: [x0, 0, midZ] });
  const mids = [mid("mr1", "Left mid rail", 50, 650), mid("mr2", "Centre mid rail", 710, 1230), mid("mr3", "Right mid rail", 1950, 650)];
  return [bottom, top, left, right, ...tenons, ...mullions, ...mids];
}

/**
 * One mitred corner on its own, two members 90 x 120 and 400 long, as a bot would build it: the mitre as a cut or as
 * the stock's outline, and across it a slip tenon (turned square to the mitre, or upright with its diagonal on it), a
 * spline (a thin strip along the mitre, 15 into each member), a biscuit, or nothing.
 */
export function cornerPair(piece: "tenon-turned" | "tenon-square" | "spline" | "biscuit" | "none", mitre: "cut" | "stock" = "stock"): ModelPayload {
  const F = 90,
    D = 120,
    L = 400;
  const t = SCREEN.tenon;
  // the piece in the model: its box, where it goes and how it's turned (about y, 45 degrees: square to the mitre)
  const turned = (len: number, thick: number, wide: number, y: number, centre: number): { at: [number, number, number]; size: [number, number, number]; rot: [number, number, number] } => {
    // a box len along the mitre, wide across it, centred on the mitre at `centre` from the outside corner
    const c = centre / Math.SQRT2;
    const u = [1 / Math.SQRT2, 1 / Math.SQRT2],
      v = [1 / Math.SQRT2, -1 / Math.SQRT2];
    // its own x runs along the mitre once turned by -45 about y; own z across it
    const x0 = c - (len / 2) * u[0] - (wide / 2) * -v[0],
      z0 = c - (len / 2) * u[1] - (wide / 2) * -v[1];
    return { at: [x0, y, z0], size: [len, thick, wide], rot: [0, -45, 0] };
  };
  const pieces: Record<string, { name: string; at: [number, number, number]; size: [number, number, number]; rot?: [number, number, number] } | null> = {
    "tenon-turned": { name: "Slip tenon", ...turned(t, 20, t, 20, 60 * Math.SQRT2 + 0) },
    "tenon-square": { name: "Slip tenon", at: [F / 2 - t / 2, 20, F / 2 - t / 2], size: [t, 20, t] },
    spline: { name: "Spline", ...turned(110, 8, 30, 40, (F * Math.SQRT2) / 2) },
    biscuit: { name: "Biscuit", ...turned(50, 4, 20, 50, (F * Math.SQRT2) / 2) },
    none: null,
  };
  const p = pieces[piece];
  const cut = p ? [box(p.at, p.size, p.rot)] : [];
  const rail: ModelPart = { id: "rb", name: "Bottom rail", material: "hardwood", grain: "x", stock: mitre === "stock" ? prismXZ([[0, 0], [L, 0], [L, F], [F, F]], 0, D) : box([0, 0, 0], [L, D, F]), cuts: [...(mitre === "cut" ? [prismXZ([[-5, -5], [95, 95], [-5, 95]], -1, D + 2)] : []), ...cut], at: [0, 0, 0] };
  const stile: ModelPart = { id: "sl", name: "Left stile", material: "hardwood", grain: "z", stock: mitre === "stock" ? prismXZ([[0, 0], [F, F], [F, L], [0, L]], 0, D) : box([0, 0, 0], [F, D, L]), cuts: [...(mitre === "cut" ? [prismXZ([[-5, -5], [95, 95], [95, -5]], -1, D + 2)] : []), ...cut], at: [0, 0, 0] };
  return { parts: [rail, stile, ...(p ? [{ id: "pc", name: p.name, material: "hardwood" as const, grain: "x" as const, stock: box([0, 0, 0], p.size), at: p.at, ...(p.rot ? { rot: p.rot } : {}) }] : [])] };
}

/** What the bot recorded about the joints (its own words, an earlier slip tenon size among them, as in the report). */
export const SCREEN_DESIGN: ModelDesign = {
  by: "mixed",
  joints: [
    { parts: ["Bottom rail", "Left stile", "Slip tenon"], kind: "mitre, 20 slip tenon 50 x 70", name: "Corner mitre", by: "owner" },
    { parts: ["Mullion", "Bottom rail"], kind: "stub mortise and tenon", by: "assistant" },
  ],
};

/** The whole screen: the frame and its lattice (118 slats at 51 centres), as make_lattice puts it into the frame. */
export function screenModel(way: CornerWay, o: { lattice?: boolean; design?: boolean } = {}): ModelPayload {
  const parts = screenFrame(way);
  if (o.lattice !== false) {
    const { W, H, F } = SCREEN;
    const lat = makeLattice({ tag: "L", opening: { width: W - 2 * F, height: H - 2 * F }, run_in: 25, slat: { width: 25, thickness: 12 }, centres: 51, set_out: "centred", angle: 45, layers: 2, at: [F, SCREEN.rebate.d, F] });
    if ("error" in lat) throw new Error(lat.error);
    parts.push(...lat.payload.parts);
  }
  return { parts, ...(o.design !== false ? { design: SCREEN_DESIGN } : {}) };
}
