// The everyday look for 3D models (the "real look"): which picture each material is drawn with, how big one tile of it
// is in millimetres, and its finish. The pictures are made ahead of time from CC0 textures from Poly Haven by
// scripts/bake-model-look.mjs (it reads this file) into ui/public/model-look/<desktop|phone>/, served under
// /app/model-look/. Nothing here touches three.js or the page, so the unit tests read it as it is (and the bake does).
// Texture coordinates arrive in metres along and across the grain (build.ts), so a tile of T mm repeats 1000 / T times
// a metre. Grain runs along each board's length at true size; end grain goes on board ends; a ply part shows its face
// veneer on its two broad faces and its layers on every edge.
import type { ModelMaterial } from "../../../../src/shared/protocol.js";

export const PACK_DIR = "/app/model-look/";
/** Raised whenever the baked pictures change, so a phone that kept the old ones fetches the new. */
export const PACK_VERSION = 1;
export type PackSize = "desktop" | "phone";
export type MapKind = "color" | "normal" | "rough";

/** One of the Poly Haven textures as downloaded: its name, the resolution used, and how wide the whole picture is. */
export type Source = { asset: string; res: "1k" | "2k"; px: number; mm: number };
export const SOURCES = {
  wood_floor: { asset: "wood_floor", res: "1k", px: 1024, mm: 1700 },
  black_walnut_veneer_02: { asset: "black_walnut_veneer_02", res: "2k", px: 2048, mm: 1000 },
  coated_pine_02: { asset: "coated_pine_02", res: "2k", px: 2048, mm: 1050 },
  sapele_veneer_02: { asset: "sapele_veneer_02", res: "2k", px: 2048, mm: 1000 },
  plywood: { asset: "plywood", res: "2k", px: 2048, mm: 500 },
  concrete_floor_worn_001: { asset: "concrete_floor_worn_001", res: "1k", px: 1024, mm: 2000 },
} as const satisfies Record<string, Source>;
export type SourceName = keyof typeof SOURCES;
/** A source file's name, as Poly Haven names it (map: diff, nor_gl or rough). */
export const sourceFile = (s: Source, map: "diff" | "nor_gl" | "rough") => `${s.asset}_${map}_${s.res}.jpg`;
export const sourceUrl = (s: Source, map: "diff" | "nor_gl" | "rough") => `https://dl.polyhaven.org/file/ph-assets/Textures/jpg/${s.res}/${s.asset}/${sourceFile(s, map)}`;
export const sourcePage = (s: Source) => `https://polyhaven.com/a/${s.asset}`;

/**
 * A picture cut from a photo texture and recoloured, with its normal and roughness maps cut the same way.
 *   board: one board out of a floor whose grain runs down the picture (columns x0..x1, rows from y0 for len, wrapping),
 *          turned so the grain runs along, and mirrored along and across so it tiles with no end or edge joint.
 *   band:  rows y0..y1 of boards whose grain runs across, mirrored across (the source already repeats seamlessly along,
 *          so it isn't mirrored that way: a mirror there shows as a kaleidoscope figure every metre down a stud); stretch
 *          widens it across the grain so a 90 face sits within one board.
 * Recolouring keeps the photo's light and dark (its figure) and sets its colour: k strengthens the figure, hp divides out
 * blotches wider than hp px (stain, dirt) and flatten evens out light or dark streaks running the whole length.
 */
export type Photo = {
  id: string;
  source: SourceName;
  cut?: { board: [number, number, number, number] } | { band: [number, number]; stretch: number };
  color: string;
  k: number;
  hp?: number;
  flatten?: number;
  size: Record<PackSize, [number, number]>;
};
/** A picture painted with the app's own patterns (textures.ts), in a material's colour. */
export type Pattern =
  | { id: string; pattern: "end"; color: string; rings: number; rays: boolean; seed: number; size: Record<PackSize, [number, number]> }
  | { id: string; pattern: "ply-edge"; color: string; size: Record<PackSize, [number, number]> }
  | { id: string; pattern: "speckle"; color: string; seed: number; amount: number; size: Record<PackSize, [number, number]> };

const SQ = (d: number, p: number): Record<PackSize, [number, number]> => ({ desktop: [d, d], phone: [p, p] });
export const PHOTOS: Photo[] = [
  // oak: one board 167 mm wide cut from the CC0 oak floor, without its joints, mirrored to 3380 x 335 mm
  { id: "oak", source: "wood_floor", cut: { board: [802, 903, 991, 1018] }, color: "#B59A7C", k: 1.1, size: { desktop: [2048, 256], phone: [1024, 128] } },
  { id: "walnut", source: "black_walnut_veneer_02", color: "#5A3D2B", k: 1.2, size: SQ(2048, 1024) },
  // pine: the clean middle of one knot-free lining board (its pale mark and planer marks left out), mirrored across;
  // its long light and dark streaks evened out
  { id: "pine", source: "coated_pine_02", cut: { band: [1285, 1410], stretch: 1.7 }, color: "#E2C08C", k: 1.0, hp: 48, flatten: 0.6, size: { desktop: [2048, 256], phone: [1024, 128] } },
  { id: "hardwood", source: "sapele_veneer_02", color: "#6E4632", k: 2.0, size: SQ(2048, 1024) },
  // ply: the face veneer, a little cooler and greyer than pine, its figure kept strong enough to read
  { id: "ply", source: "plywood", color: "#C4B391", k: 1.3, hp: 64, size: SQ(1024, 768) },
  { id: "concrete", source: "concrete_floor_worn_001", color: "#8E8B85", k: 1.0, size: SQ(1024, 512) },
];
// end grain: the app's rings in each species' colour taken down a fifth (end grain drinks the light and reads darker)
export const PATTERNS: Pattern[] = [
  { id: "oak-end", pattern: "end", color: "#917B63", rings: 22, rays: true, seed: 37, size: SQ(512, 256) },
  { id: "walnut-end", pattern: "end", color: "#483122", rings: 24, rays: false, seed: 38, size: SQ(512, 256) },
  { id: "pine-end", pattern: "end", color: "#B59A70", rings: 14, rays: false, seed: 39, size: SQ(512, 256) },
  { id: "hardwood-end", pattern: "end", color: "#583828", rings: 24, rays: false, seed: 40, size: SQ(512, 256) },
  { id: "ply-edge", pattern: "ply-edge", color: "#C4B391", size: { desktop: [512, 256], phone: [256, 128] } },
  { id: "mdf", pattern: "speckle", color: "#B08E68", seed: 71, amount: 0.07, size: SQ(512, 256) },
];

/** How many millimetres one tile of a photo covers, along (u) and across (v), from its source's width and its cut. */
export function tileOf(p: Photo): [number, number] {
  const s = SOURCES[p.source], mmPx = s.mm / s.px;
  if (!p.cut) return [s.mm, s.mm];
  if ("board" in p.cut) {
    const [x0, x1, , len] = p.cut.board;
    return [len * 2 * mmPx, (x1 - x0) * 2 * mmPx];
  }
  const [y0, y1] = p.cut.band;
  return [s.mm, (y1 - y0) * mmPx * p.cut.stretch * 2];
}
const photo = (id: string) => PHOTOS.find((p) => p.id === id)!;

/** One side of a part's look: the pictures (by id), one tile's size, and the finish. across: v runs 0 to 1 across the
 *  thickness (a ply edge), so it doesn't repeat that way. flat: a plain colour, no picture. */
export type Face = {
  maps?: Partial<Record<MapKind, string>>;
  tileMm: [number, number];
  offset?: [number, number];
  across?: boolean;
  flat?: string;
  roughness: number;
  metalness?: number;
  normalScale?: number;
};
/** Each material's two looks: group 0 of a part's mesh (long grain, a ply face) and group 1 (end grain, a ply edge). */
export type Look = { side: Face; end: Face };

const END: Omit<Face, "maps"> = { tileMm: [600, 600], offset: [0.5, 0.5], roughness: 0.8 };
const timber = (id: string, roughness: number, normalScale: number): Look => ({
  side: { maps: { color: id, normal: id, rough: id }, tileMm: tileOf(photo(id)), roughness, normalScale },
  end: { maps: { color: `${id}-end` }, ...END },
});
export const LOOKS: Record<ModelMaterial, Look> = {
  oak: timber("oak", 0.8, 0.6),
  walnut: timber("walnut", 0.7, 0.5),
  pine: timber("pine", 1.0, 0.6),
  hardwood: timber("hardwood", 0.8, 0.5),
  ply: {
    side: { maps: { color: "ply", normal: "ply", rough: "ply" }, tileMm: tileOf(photo("ply")), roughness: 0.9, normalScale: 0.4 },
    end: { maps: { color: "ply-edge" }, tileMm: [300, 1], across: true, roughness: 0.85 },
  },
  mdf: { side: { maps: { color: "mdf" }, tileMm: [300, 300], roughness: 0.85 }, end: { maps: { color: "mdf" }, tileMm: [300, 300], roughness: 0.85 } },
  concrete: {
    side: { maps: { color: "concrete", normal: "concrete", rough: "concrete" }, tileMm: tileOf(photo("concrete")), roughness: 1, normalScale: 0.8 },
    end: { maps: { color: "concrete", normal: "concrete", rough: "concrete" }, tileMm: tileOf(photo("concrete")), roughness: 1, normalScale: 0.8 },
  },
  steel: { side: { flat: "#B4B8BC", tileMm: [1, 1], roughness: 0.32, metalness: 1 }, end: { flat: "#B4B8BC", tileMm: [1, 1], roughness: 0.32, metalness: 1 } },
  plain: { side: { flat: "#D9D5CD", tileMm: [1, 1], roughness: 0.78 }, end: { flat: "#D9D5CD", tileMm: [1, 1], roughness: 0.78 } },
};

/** The texture's repeat for a face: texture coordinates are metres, so one tile of T mm repeats 1000 / T per unit. */
export function repeatOf(face: Face): [number, number] {
  return [1000 / face.tileMm[0], face.across ? 1 : 1000 / face.tileMm[1]];
}
/** How many tiles a part's face spans, along and across, from its size in mm (what a part of that size shows). */
export function tilesOn(face: Face, alongMm: number, acrossMm: number): [number, number] {
  const r = repeatOf(face);
  return [(alongMm / 1000) * r[0], face.across ? 1 : (acrossMm / 1000) * r[1]];
}

/** A pack file's path under the app. */
export const packFile = (size: PackSize, id: string, kind: MapKind) => `${PACK_DIR}${size}/${id}-${kind}.webp?v=${PACK_VERSION}`;
/** Every picture the given materials need, each once: only these are fetched when a model opens. */
export function packFiles(materials: Iterable<ModelMaterial>, size: PackSize): string[] {
  const out = new Set<string>();
  for (const m of materials) for (const f of [LOOKS[m].side, LOOKS[m].end]) for (const [kind, id] of Object.entries(f.maps ?? {})) out.add(packFile(size, id!, kind as MapKind));
  return [...out];
}
/** Every file the bake writes for one size: [id, kind] pairs (photos have all three maps; patterns a colour only). */
export function packEntries(): [string, MapKind][] {
  return [...PHOTOS.flatMap((p) => (["color", "normal", "rough"] as const).map((k) => [p.id, k] as [string, MapKind])), ...PATTERNS.map((p) => [p.id, "color"] as [string, MapKind])];
}

/* ---------------- eased edges: a look, drawn by bending the shading normal, never a change to the shape ---------------- */

/** The distance given to a triangle edge that isn't eased: far enough that nothing near it bends. */
export const EASE_FAR = 1e4;
/** How wide the eased band is on each face, in mm (an arris taken off with a few strokes of a block plane); on screen it
 *  is never narrower than about a pixel and a half, so it doesn't flicker. */
export const EASE_MM = 0.8;
const COS30 = Math.cos(Math.PI / 6);

/**
 * For drawing eased edges on a part's triangles (non-indexed: three corners each, as build.ts makes them): for each
 * corner, its distance to each of its triangle's three edges as barycentric heights (d: component j is the distance to
 * the edge opposite corner j, read off once interpolated), and for each edge the way the shading bends at it (a, b, c:
 * the bisector of the two faces that meet there). Only convex edges sharper than 30° are eased: an inside corner, a
 * line across a flat face and a gentle facet of a round bar stay as they are. Positions are not touched.
 */
export function edgeEase(pos: Float32Array, nor: Float32Array) {
  const n = pos.length / 3, tris = Math.floor(n / 3);
  const d = new Float32Array(n * 3), bis = [new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n * 3)];
  const keys: string[] = new Array(n);
  for (let i = 0; i < n; i++) keys[i] = `${Math.round(pos[i * 3] * 1000)},${Math.round(pos[i * 3 + 1] * 1000)},${Math.round(pos[i * 3 + 2] * 1000)}`;
  const P = (i: number, k: number) => pos[i * 3 + k];
  // each triangle's own facing, from its corners (turned to agree with the normals it was given)
  const face = new Float32Array(tris * 3), area2 = new Float32Array(tris);
  for (let t = 0; t < tris; t++) {
    const a = t * 3, b = a + 1, c = a + 2;
    const ux = P(b, 0) - P(a, 0), uy = P(b, 1) - P(a, 1), uz = P(b, 2) - P(a, 2);
    const vx = P(c, 0) - P(a, 0), vy = P(c, 1) - P(a, 1), vz = P(c, 2) - P(a, 2);
    let x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z);
    area2[t] = l;
    if (l > 0) (x /= l), (y /= l), (z /= l);
    if (x * (nor[a * 3] + nor[b * 3] + nor[c * 3]) + y * (nor[a * 3 + 1] + nor[b * 3 + 1] + nor[c * 3 + 1]) + z * (nor[a * 3 + 2] + nor[b * 3 + 2] + nor[c * 3 + 2]) < 0) (x = -x), (y = -y), (z = -z);
    face.set([x, y, z], t * 3);
  }
  // the triangles meeting at each edge, as the corner opposite it (triangle * 3 + j)
  const edgeKey = (p: number, q: number) => (keys[p] < keys[q] ? `${keys[p]}|${keys[q]}` : `${keys[q]}|${keys[p]}`);
  const at = new Map<string, number[]>();
  for (let t = 0; t < tris; t++)
    for (let j = 0; j < 3; j++) {
      const k = edgeKey(t * 3 + ((j + 1) % 3), t * 3 + ((j + 2) % 3));
      const list = at.get(k);
      if (list) list.push(t * 3 + j);
      else at.set(k, [t * 3 + j]);
    }
  for (let t = 0; t < tris; t++) {
    const N = [face[t * 3], face[t * 3 + 1], face[t * 3 + 2]];
    for (let j = 0; j < 3; j++) {
      const p = t * 3 + ((j + 1) % 3), q = t * 3 + ((j + 2) % 3);
      let eased: number[] | null = null;
      for (const other of at.get(edgeKey(p, q)) ?? []) {
        const u = Math.floor(other / 3);
        if (u === t) continue;
        const M = [face[u * 3], face[u * 3 + 1], face[u * 3 + 2]];
        if (N[0] * M[0] + N[1] * M[1] + N[2] * M[2] >= COS30) continue; // the same face, or a gentle facet
        // convex: the other face falls away behind this one (its far corner is below this face's plane)
        const below = N[0] * (P(other, 0) - P(p, 0)) + N[1] * (P(other, 1) - P(p, 1)) + N[2] * (P(other, 2) - P(p, 2));
        if (below >= -1e-4) continue;
        const bx = N[0] + M[0], by = N[1] + M[1], bz = N[2] + M[2], bl = Math.hypot(bx, by, bz) || 1;
        eased = [bx / bl, by / bl, bz / bl];
        break;
      }
      const len = Math.hypot(P(q, 0) - P(p, 0), P(q, 1) - P(p, 1), P(q, 2) - P(p, 2));
      for (let corner = 0; corner < 3; corner++) {
        const v = t * 3 + corner;
        d[v * 3 + j] = !eased ? EASE_FAR : corner === j ? (len > 0 ? area2[t] / len : 0) : 0;
        bis[j].set(eased ?? N, v * 3);
      }
    }
  }
  return { d, a: bis[0], b: bis[1], c: bis[2] };
}
