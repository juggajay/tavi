// Lattice and slatted panels (the lattice maker): every slat its own part at its real length with its ends cut to the
// frame, for an opening, so a bot never lays out a lattice by hand and the cut list gives every slat's length. Every
// size comes from the input; nothing is guessed. Pure; millimetres.
//
// Geometry: the opening is the clear hole in the frame, seen from the front: x runs right from its left side (0) to its
// right side (width), z up from its bottom (0) to its top (height), y back through the panel (layer 1 at the front, y 0
// to the slat thickness; layer 2 behind it). Each slat runs past the opening into the frame's rebate by run_in at both
// ends, so the slats' outline is the opening grown by run_in all round, and each slat's ends are cut to that outline.
// Spacing is measured square to the slats (centres, or the clear gap between them). Layer 1 rises to the right at its
// angle; layer 2, when there is one, is its mirror image and rises to the left. Ids stay the same when the lattice is
// made again: "L1-1-p0" is layer 1's set-out slat, "L1-1-p3" the third above it, "L1-1-n2" the second below it.
import { z } from "zod";
import type { Dim3, ModelMaterial, ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { LATTICE_RECIPE, MAX_LATTICE_PARTS } from "../store/model.js";

const MATERIALS = ["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"] as const;
const SET_OUTS = ["corner_to_corner", "centred", "from_point"] as const;
const num = (lo: number, hi: number, unit = " mm") => z.number({ error: "must be a number" }).refine(Number.isFinite, "must be a number").refine((v) => v >= lo && v <= hi, `must be from ${lo} to ${hi.toLocaleString("en-AU")}${unit}`);
export const LATTICE = z.object({
  tag: z.string({ error: "must be a short name such as L1" }).trim().min(1, "must be a short name such as L1").max(12, "is 12 characters at most").regex(/^[\w.-]+$/, "uses letters, numbers, dots and dashes only"),
  title: z.string().max(120).optional(),
  opening: z.object({ width: num(100, 12000), height: num(100, 6000) }, { error: "must be { width, height }: the clear hole in the frame" }),
  run_in: num(0, 200),
  slat: z.object({ width: num(5, 300), thickness: num(3, 100) }, { error: "must be { width, thickness }" }),
  centres: num(10, 2000).optional(),
  gap: num(1, 2000).optional(),
  angle: num(1, 89, "°").optional(),
  set_out: z.enum(SET_OUTS, { error: 'set_out is "corner_to_corner", "centred" or "from_point"' }),
  point: z.tuple([num(0, 12000), num(0, 6000)], { error: "must be [x, z] in mm from the opening's bottom left corner" }).optional(),
  layers: z.number({ error: "must be 1 or 2" }).int("must be 1 or 2").min(1, "must be 1 or 2").max(2, "must be 1 or 2"),
  material: z.enum(MATERIALS, { error: `material is one of ${MATERIALS.join(", ")}` }).optional(),
  at: z.tuple([num(-50000, 50000), num(-50000, 50000), num(-50000, 50000)], { error: "must be [x, y, z]: where the opening's bottom left front corner goes" }).optional(),
  from: z.string().max(80).optional(),
});
export type LatticeInput = z.infer<typeof LATTICE>;
const KEYS = Object.keys(LATTICE.shape);

/** A lattice that can't be made, in one sentence saying why. */
export class LatticeError extends Error {}
const refuse = (why: string): never => {
  throw new LatticeError(why);
};
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const deg = (rad: number) => (rad * 180) / Math.PI;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
type P2 = [number, number];

/** Read a lattice the bot gave: a plain sentence for the first thing wrong. */
export function parseLattice(raw: unknown): LatticeInput {
  const o = (raw ?? {}) as Record<string, unknown>;
  const who = typeof o.tag === "string" && o.tag.trim() ? `Lattice ${o.tag.trim()}` : "The lattice";
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) refuse(`${who}: give it as a group of named values.`);
  const extra = Object.keys(o).filter((k) => !KEYS.includes(k));
  if (extra.length) refuse(`${who}: "${extra[0]}" isn't something a lattice takes. It takes ${words(KEYS)}.`);
  const r = LATTICE.safeParse(raw);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  return refuse(`${who}${i.path.length ? ` (${i.path.map(String).join(" ")})` : ""}: ${i.message}.`);
}

export type SlatEnd = { meets: string; mitre: number };
export type LatticeFacts = {
  lattice: string;
  geometry: string;
  opening_mm: { width: number; height: number };
  outline_mm: { width: number; height: number; run_in: number };
  slat: string;
  angle: string;
  set_out: string;
  spacing: { centres: number; gap: number; along_the_bottom: number; up_the_sides: number };
  layers: { layer: number; rises: string; slats: number; first_slat: string }[];
  /** Each length to cut (tip to tip), how many, and its two ends: what each meets and its saw angle off square. */
  lengths: { length: number; count: number; ends: string }[];
  total_m: number;
  left_out?: string;
  short_pieces?: string;
  assumed?: string[];
  parts: number;
};
export type LatticeMade = { payload: ModelPayload; facts: LatticeFacts; input: LatticeInput };

/** The strip of a slat (square to n, between o0 and o1) inside the outline: its corners, counter-clockwise. */
function stripIn(rect: [number, number, number, number], n: P2, o0: number, o1: number): P2[] {
  let poly: P2[] = [
    [rect[0], rect[1]],
    [rect[2], rect[1]],
    [rect[2], rect[3]],
    [rect[0], rect[3]],
  ];
  // keep p·n >= o0, then p·n <= o1
  for (const [s, o] of [
    [1, o0],
    [-1, -o1],
  ] as const) {
    const out: P2[] = [];
    const f = (p: P2) => s * (p[0] * n[0] + p[1] * n[1]) - o;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i],
        b = poly[(i + 1) % poly.length];
      const fa = f(a),
        fb = f(b);
      if (fa >= -1e-9) out.push(a);
      if ((fa >= -1e-9) !== (fb >= -1e-9)) {
        const t = fa / (fa - fb);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
    }
    poly = out;
  }
  // (points that came out the same, from a corner on a cut line)
  return poly.filter((p, i) => Math.hypot(p[0] - poly[(i + 1) % poly.length][0], p[1] - poly[(i + 1) % poly.length][1]) > 1e-6);
}

/** Build the lattice. Refusals are one sentence. */
export function buildLattice(L: LatticeInput): LatticeMade {
  const who = `Lattice ${L.tag}`;
  const W = L.opening.width,
    H = L.opening.height,
    r = L.run_in,
    w = L.slat.width,
    t = L.slat.thickness;
  // the spacing: centres, or the clear gap; both only when they agree
  if (L.centres === undefined && L.gap === undefined) refuse(`${who}: give the spacing, as centres or as the clear gap between slats (both measured square to the slats).`);
  if (L.centres !== undefined && L.gap !== undefined && Math.abs(L.centres - L.gap - w) > 0.05) refuse(`${who}: ${r1(L.centres)} centres with ${r1(w)} slats leaves a ${r1(L.centres - w)} gap, not the ${r1(L.gap)} given; give one or the other.`);
  const c = L.centres ?? L.gap! + w;
  if (c <= w + 0.5) refuse(`${who}: slats ${r1(w)} wide at ${r1(c)} centres would touch or overlap; the centres need to be more than ${r1(w + 0.5)}.`);
  // the angle: given, or what corner to corner makes it (and the two must agree)
  const diag = deg(Math.atan2(H, W));
  let theta: number;
  if (L.set_out === "corner_to_corner") {
    if (L.angle !== undefined && Math.abs(L.angle - diag) > 0.05) refuse(`${who}: corner to corner in a ${r1(W)} wide by ${r1(H)} high opening runs at ${r1(diag)}°, not ${r1(L.angle)}° (only a square opening gives 45°). Say which you want: corner to corner at ${r1(diag)}°, or ${r1(L.angle)}° set out centred or from a point.`);
    theta = diag;
  } else {
    if (L.angle === undefined) refuse(`${who}: give the angle (degrees up from level) for a ${L.set_out === "centred" ? "centred" : "from a point"} set-out; only corner to corner works it out from the opening.`);
    theta = L.angle!;
  }
  if (L.point && L.set_out !== "from_point") refuse(`${who}: a point is only for set_out from_point; leave it out or set out from the point.`);
  if (L.set_out === "from_point") {
    if (!L.point) refuse(`${who}: from_point needs the point, [x, z] from the opening's bottom left corner, that a slat's centre line passes through.`);
    if (L.point![0] > W || L.point![1] > H) refuse(`${who}: the point [${L.point!.map(r1).join(", ")}] is outside the ${r1(W)} by ${r1(H)} opening.`);
  }
  const material: ModelMaterial = L.material ?? "pine";
  const assumed = L.material ? [] : ["the slats are shown as pine"];
  const rect: [number, number, number, number] = [-r, -r, W + r, H + r];
  const at = L.at ?? [0, 0, 0];
  const parts: ModelPart[] = [];
  type Slat = { id: string; layer: number; len: number; ends: [SlatEnd, SlatEnd]; key: string };
  const slats: Slat[] = [];
  const layers: LatticeFacts["layers"] = [];
  const shortOnes: string[] = [];
  let hidden = 0;
  for (let li = 0; li < L.layers; li++) {
    // layer 1 rises to the right; layer 2 is its mirror image
    const phi = ((li === 0 ? 1 : -1) * theta * Math.PI) / 180;
    const d: P2 = [Math.cos(phi), Math.sin(phi)];
    const n: P2 = [-d[1], d[0]];
    const ref: P2 = L.set_out === "corner_to_corner" ? (li === 0 ? [0, 0] : [W, 0]) : L.set_out === "centred" ? [W / 2, H / 2] : li === 0 ? L.point! : [W - L.point![0], L.point![1]];
    const o0 = ref[0] * n[0] + ref[1] * n[1];
    const corners: P2[] = [
      [rect[0], rect[1]],
      [rect[2], rect[1]],
      [rect[2], rect[3]],
      [rect[0], rect[3]],
    ];
    const ns = corners.map((p) => p[0] * n[0] + p[1] * n[1]);
    const kLo = Math.ceil((Math.min(...ns) - w / 2 - o0) / c - 1e-9),
      kHi = Math.floor((Math.max(...ns) + w / 2 - o0) / c + 1e-9);
    let count = 0;
    for (let k = kLo; k <= kHi; k++) {
      const o = o0 + k * c;
      const poly = stripIn(rect, n, o - w / 2, o + w / 2);
      if (poly.length < 3) continue;
      // (a piece that would sit wholly in the rebate, never seen in the opening, isn't cut: left out, and counted)
      if (stripIn([0, 0, W, H], n, o - w / 2, o + w / 2).length < 3) {
        hidden++;
        continue;
      }
      // in the slat's own frame: u along it from its tip, v across it from its lower edge
      const uv = poly.map((p): P2 => [p[0] * d[0] + p[1] * d[1], p[0] * n[0] + p[1] * n[1] - (o - w / 2)]);
      const umin = Math.min(...uv.map((p) => p[0])),
        umax = Math.max(...uv.map((p) => p[0]));
      const len = umax - umin;
      // (a sliver at a corner, narrower than a millimetre or shorter than its own width: left out, and said)
      const vspan = Math.max(...uv.map((p) => p[1])) - Math.min(...uv.map((p) => p[1]));
      if (vspan < 1 || len < 1) continue;
      const id = `${L.tag}-${li + 1}-${k < 0 ? `n${-k}` : `p${k}`}`;
      if (len < w) shortOnes.push(`${id} (${r1(len)} long)`);
      const rounded = uv.map((p): [number, number] => [r3(p[0] - umin), r3(p[1])]);
      // Rounding can collapse a near-corner edge, including the edge back to the first point.
      const pts = rounded.filter((p, i) => {
        const next = rounded[(i + 1) % rounded.length];
        return p[0] !== next[0] || p[1] !== next[1];
      });
      const org: P2 = [umin * d[0] + (o - w / 2) * n[0], umin * d[1] + (o - w / 2) * n[1]];
      parts.push({
        id,
        name: `Slat ${r1(w)} x ${r1(t)}`.slice(0, 40),
        material,
        grain: "x",
        stock: { type: "prism", points: pts, plane: "xz", depth: t },
        at: [r3(at[0] + org[0]), r3(at[1] + li * t), r3(at[2] + org[1])] as Vec3,
        rot: [0, r3(-deg(phi)), 0],
        apart: [0, (li === 0 ? -1 : 1) * (4 * t + 40), 0],
      });
      // its two ends: the outline's sides each end lies on, and the saw angle off square there
      // (every edge of the slat lies on one of its two long sides or on a side of the outline; those on the outline are
      // its end cuts, at the end nearer them)
      const sideOf = (a: P2, b: P2) => (Math.abs(a[0] - rect[0]) < 1e-6 && Math.abs(b[0] - rect[0]) < 1e-6 ? "left side" : Math.abs(a[0] - rect[2]) < 1e-6 && Math.abs(b[0] - rect[2]) < 1e-6 ? "right side" : Math.abs(a[1] - rect[1]) < 1e-6 && Math.abs(b[1] - rect[1]) < 1e-6 ? "bottom" : Math.abs(a[1] - rect[3]) < 1e-6 && Math.abs(b[1] - rect[3]) < 1e-6 ? "top" : null);
      const umid = (umin + umax) / 2;
      const endAt = (lo: boolean): SlatEnd => {
        const sides = new Set<string>();
        poly.forEach((a, i) => {
          const b = poly[(i + 1) % poly.length];
          const s = sideOf(a, b);
          const um = (uv[i][0] + uv[(i + 1) % poly.length][0]) / 2;
          if (s && (um < umid) === lo) sides.add(s);
        });
        const list = [...sides];
        const onSide = list.some((s) => s.endsWith("side"));
        const mitre = r1(onSide && list.length === 1 ? Math.abs(theta) : !onSide ? 90 - Math.abs(theta) : 0);
        return list.length === 1 ? { meets: list[0], mitre } : { meets: `corner (${list.join(" and ")})`, mitre: 0 };
      };
      const ends: [SlatEnd, SlatEnd] = [endAt(true), endAt(false)];
      const endText = (e: SlatEnd) => (e.meets.startsWith("corner") ? "corner, two cuts" : `${e.mitre}° off square`);
      slats.push({ id, layer: li + 1, len: r1(len), ends, key: `${r1(len)}|${ends.map(endText).sort().join("|")}` });
      count++;
    }
    const sign = li === 0 ? "to the right" : "to the left";
    layers.push({ layer: li + 1, rises: `${r1(theta)}° up from level, rising ${sign}`, slats: count, first_slat: L.set_out === "corner_to_corner" ? `${L.tag}-${li + 1}-p0 runs corner to corner, from the ${li === 0 ? "bottom left" : "bottom right"} corner of the opening to the ${li === 0 ? "top right" : "top left"}` : `${L.tag}-${li + 1}-p0's centre line passes through [${ref.map(r1).join(", ")}] from the opening's bottom left corner` });
  }
  if (parts.length > MAX_LATTICE_PARTS) refuse(`${who} would have ${parts.length} slats; a lattice takes ${MAX_LATTICE_PARTS} at most. Make it as two panels, or wider spacing.`);
  if (!parts.length) refuse(`${who}: no slat fits the opening.`);
  // each length to cut once, with its count and ends (a layer's mirror image cuts the same)
  const byKey = new Map<string, { length: number; count: number; ends: string }>();
  const endWords = (e: SlatEnd) => (e.meets.startsWith("corner") ? `${e.meets}, two cuts` : `${e.meets}, ${e.mitre}° off square`);
  for (const s of slats) {
    const was = byKey.get(s.key);
    if (was) was.count++;
    else byKey.set(s.key, { length: s.len, count: 1, ends: `${endWords(s.ends[0])}; ${endWords(s.ends[1])}` });
  }
  const lengths = [...byKey.values()].sort((a, b) => b.length - a.length);
  const total = slats.reduce((s, x) => s + x.len, 0) / 1000;
  const along = c / Math.sin((theta * Math.PI) / 180),
    up = c / Math.cos((theta * Math.PI) / 180);
  const dims: Dim3[] = [
    { a: [at[0] - r, at[1] - 60, at[2] - r - 120], b: [at[0] + W + r, at[1] - 60, at[2] - r - 120], show: "together" },
    { a: [at[0] - r - 120, at[1] - 60, at[2] - r], b: [at[0] - r - 120, at[1] - 60, at[2] + H + r], show: "together" },
  ];
  const facts: LatticeFacts = {
    lattice: L.tag,
    geometry: "x runs right across the opening from its left side, z up from its bottom, y back through the panel (layer 1 at the front); the opening's bottom left corner is at the lattice's at.",
    opening_mm: { width: r1(W), height: r1(H) },
    outline_mm: { width: r1(W + 2 * r), height: r1(H + 2 * r), run_in: r1(r) },
    slat: `${r1(w)} x ${r1(t)}, ${material}`,
    angle: `${r1(theta)}° up from level${L.set_out === "corner_to_corner" ? ` (what corner to corner gives in a ${r1(W)} by ${r1(H)} opening${Math.abs(theta - 45) > 0.05 ? "; not 45°, as the opening isn't square" : ""})` : ""}`,
    set_out: L.set_out === "corner_to_corner" ? "the first slat corner to corner, the rest stepped off it at the spacing" : L.set_out === "centred" ? "a slat centred on the opening, the rest stepped off it" : "a slat through the point given, the rest stepped off it",
    spacing: { centres: r1(c), gap: r1(c - w), along_the_bottom: r1(along), up_the_sides: r1(up) },
    layers,
    lengths,
    total_m: Math.round(total * 100) / 100,
    ...(hidden ? { left_out: `${hidden} ${hidden === 1 ? "piece" : "pieces"} that would sit wholly in the rebate at a corner, never seen: not cut` } : {}),
    ...(shortOnes.length ? { short_pieces: `${shortOnes.length} short corner ${shortOnes.length === 1 ? "piece" : "pieces"}, shorter than a slat is wide: ${words(shortOnes.slice(0, 6))}${shortOnes.length > 6 ? " and more" : ""}` } : {}),
    ...(assumed.length ? { assumed } : {}),
    parts: parts.length,
  };
  const params = JSON.parse(JSON.stringify(L)) as Record<string, RecipeValue>;
  const payload: ModelPayload = {
    parts,
    dims,
    note: `${L.tag}: lattice ${r1(w)} x ${r1(t)} at ${r1(c)} crs, ${r1(theta)} deg, ${L.layers === 2 ? "two layers" : "one layer"}, for a ${r1(W)} x ${r1(H)} opening, ${r1(r)} into the rebate`.slice(0, 200),
    made_by: { recipe: LATTICE_RECIPE, params },
  };
  return { payload, facts, input: L };
}

/** A lattice from its description: the model and its facts, or a sentence saying why not. */
export function makeLattice(raw: unknown): LatticeMade | { error: string } {
  try {
    return buildLattice(parseLattice(raw));
  } catch (e) {
    if (e instanceof LatticeError) return { error: e.message };
    throw e;
  }
}
