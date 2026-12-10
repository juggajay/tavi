// The CAD engine's sizes for what is made from a model (src/cad, its file: cadWire.ts): each part's finished size, with
// what its joints added (a rail 380 long with two 40 tenons is cut 460), and the parts the joints added (dowels, splines), alike
// ones together and counted. The one place the cut list, the labels and the cutting layouts take them from
// (src/workshop/cut-list.ts, through analyseParts), so they cannot disagree. Pure, with no imports beyond types and the
// maths, so the app may use it too.
import type { ModelMaterial, ModelPayload } from "../protocol.js";
import { type CadFeat, type CadMade, type CadModelInfo, type CadPartInfo, MADE_ID } from "./cadWire.js";
import type { V3 } from "./math.js";

/** A payload part as the engine finished it: its size in its own frame (x, y, z), its volume, and in words what its
 *  joints added and what else the engine did to it (edges, holes, an outline); from engine rev 3, where its box starts
 *  (min) and what was made on it (feats), both in its own frame, for the shop drawings. */
export type CadFinishedPart = { size: V3; volume: number; added: string[]; notes: string[]; min?: V3; feats?: CadFeat[] };
/** Parts the joints added, alike ones together: "Dowel 8 x 40" or "Spline 5 x 16 x 40", how many, thinnest side first (across, across, long),
 *  each one's volume, and the payload parts (their places in the list) whose joints they are in. */
export type CadMadeGroup = { name: string; material: ModelMaterial; made: CadMade; count: number; size: V3; volume: number; joins: number[] };
export type CadFinished = {
  /** By the payload part's place in the list; undefined where the engine has nothing for it. */
  parts: (CadFinishedPart | undefined)[];
  made: CadMadeGroup[];
  /** Every finished volume the engine gave (mm³), parts and dowels: the cut list's second way of adding up. */
  volume: number;
};

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The two payload parts a made part's id names: "<part>~<mate>~dowelN" or "~splineN" (the longest ids that fit, should
 *  one hold "~"). */
function joinedBy(id: string, ids: Map<string, number>): number[] {
  const m = MADE_ID.exec(id);
  if (!m) return [];
  let best: number[] = [];
  for (const [pid, n] of ids) {
    if (!m[1].startsWith(`${pid}~`)) continue;
    const mate = ids.get(m[1].slice(pid.length + 1));
    if (mate !== undefined && (!best.length || pid.length > (best[2] ?? 0))) best = [n, mate, pid.length];
  }
  return best.slice(0, 2);
}

/** The engine's finished sizes for a model's parts, and its dowels and splines grouped and counted. */
export function cadFinished(payload: ModelPayload, info: CadModelInfo): CadFinished {
  const ids = new Map(payload.parts.map((p, n) => [p.id, n]));
  const parts: (CadFinishedPart | undefined)[] = payload.parts.map(() => undefined);
  const groups = new Map<string, CadMadeGroup>();
  let volume = 0;
  for (const p of info.parts as CadPartInfo[]) {
    volume += p.volume;
    if (!p.made) {
      const n = ids.get(p.id);
      if (n !== undefined) parts[n] = { size: [p.size[0], p.size[1], p.size[2]], volume: p.volume, added: p.added.map((a) => a.what), notes: p.notes, ...(p.min ? { min: [p.min[0], p.min[1], p.min[2]] as V3 } : {}), ...(p.feats ? { feats: p.feats } : {}) };
      continue;
    }
    const size = [...p.size].sort((a, b) => a - b).map(r3) as V3;
    const key = `${p.name}|${p.material}|${size.join("x")}|${Math.round(p.volume)}`;
    const g = groups.get(key) ?? { name: p.name, material: p.material, made: p.made, count: 0, size, volume: p.volume, joins: [] };
    g.count++;
    for (const n of joinedBy(p.id, ids)) if (!g.joins.includes(n)) g.joins.push(n);
    groups.set(key, g);
  }
  return { parts, made: [...groups.values()], volume };
}

/** "2 x blind tenon 7 x 44 x 40": the same words counted once each, in the order first said. */
export function countedWords(words: string[]): string[] {
  const n = new Map<string, number>();
  for (const w of words) n.set(w, (n.get(w) ?? 0) + 1);
  return [...n].map(([w, k]) => (k > 1 ? `${k} x ${w}` : w));
}
