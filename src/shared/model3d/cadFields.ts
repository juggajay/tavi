// The CAD fields of a model part (joints, edges, holes, profile): which models use them, and the small rules both the
// input checks (src/store/model.ts) and the CAD engine (src/cad) read. Pure, with no imports beyond types, so the app
// may use it too; the engine itself never runs in the app.
import type { CadFace, ModelPart, ModelPayload, Vec3 } from "../protocol.js";

export const CAD_FIELDS = ["joints", "edges", "holes", "profile"] as const;
/** A panel groove's depth when none is given: 10, or half the grooved part's thickness when that is less. */
export const GROOVE_DEPTH = 10;
export const FACES: CadFace[] = ["left", "right", "front", "back", "bottom", "top"];
/** Each side: the axis it faces along (0 x, 1 y, 2 z) and which way (-1 or 1). */
export const FACE_AXIS: Record<CadFace, [number, -1 | 1]> = { left: [0, -1], right: [0, 1], front: [1, -1], back: [1, 1], bottom: [2, -1], top: [2, 1] };

/** Whether a part asks for any of it (an empty list asks for nothing). */
export const partUsesCad = (p: ModelPart) => !!(p.joints?.length || p.edges?.length || p.holes?.length || p.profile);
/** Whether a model needs the CAD engine. One that doesn't takes the existing path, untouched. */
export const usesCad = (m: ModelPayload) => (m.parts ?? []).some(partUsesCad);

/** Turned only by whole right angles (or not at all). */
export const squareTurn = (rot?: Vec3 | number[]) => !rot || rot.every((d) => Math.abs(d / 90 - Math.round(d / 90)) < 1e-9);

/** What's wrong with the words naming a round or chamfer's edges, as a plain sentence, or null. */
export function edgeWordsProblem(s: string): string | null {
  const words = s.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 1 && (words[0] === "all" || words[0] === "vertical")) return null;
  const bad = words.find((w) => !(FACES as string[]).includes(w));
  if (!words.length || bad) return `"${bad ?? s}" isn't a side: name top, bottom, front, back, left or right, two sides that meet ("top front"), vertical or all`;
  if (words.length > 2) return 'name one side or two sides that meet ("top front"); three sides share no edge';
  if (words.length === 2) {
    if (words[0] === words[1]) return `that names ${words[0]} twice; name one side or two sides that meet ("top front")`;
    if (FACE_AXIS[words[0] as CadFace][0] === FACE_AXIS[words[1] as CadFace][0]) return `${words[0]} and ${words[1]} are opposite sides, so they share no edge; name two sides that meet, such as "top front"`;
  }
  return null;
}

/** Pairs of parts (their indexes, "i|j" with i < j) joined by a half lap, a dovetail or a mitre: placed crossing on
 *  purpose (a mitre's two parts both run to the outside corner). */
export function lappedPairs(m: ModelPayload): Set<string> {
  const out = new Set<string>();
  const index = new Map((m.parts ?? []).map((p, i) => [p.id, i]));
  (m.parts ?? []).forEach((p, i) => {
    for (const j of p.joints ?? []) {
      if (j.kind !== "half_lap" && j.kind !== "dovetail" && j.kind !== "mitre") continue;
      const k = index.get(j.mate);
      if (k === undefined || k === i) continue;
      out.add(`${Math.min(i, k)}|${Math.max(i, k)}`);
    }
  });
  return out;
}
