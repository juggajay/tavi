// What a bot is told about a model the CAD engine worked out (show_model): each part's finished size with what its
// joints added, each joint's sizes in a line, the parts the joints added (dowels), and anything that came out other
// than expected. Short, in plain words, millimetres.
import type { CadJointFacts, CadModelInfo } from "../shared/model3d/cadWire.js";

/** The 3D view draws the engine's exact shapes (on the phone and the PC); what is made from the model elsewhere doesn't
 *  yet (the later steps): the room file, 3D files, shop drawings, the cut list and pictures made without the app. */
export const PLAIN_ELSEWHERE = "The 3D view draws these exact shapes; the room file, 3D files, shop drawings, cut list, polished pictures and line drawings made without the app still show each part's plain outside shape.";

const v = (x: unknown) => (Array.isArray(x) ? x.join(" and ") : String(x));

export function jointLine(j: CadJointFacts): string {
  const s = j.sizes;
  const head = j.kind.replace("_", " ") + ", " + j.part + (j.kind === "half_lap" ? " and " : " into ") + j.mate + ": ";
  if (j.kind === "tenon") return head + s.type + ", " + s.thick + " thick, " + s.width + " wide, " + s.length + " long, shoulders " + v(s.shoulders);
  if (j.kind === "housing") return head + s.depth + " deep" + (s.stopped ? ", stopped " + s.stopped + " from the front" : "");
  if (j.kind === "dowels") return head + s.count + " of " + s.d + " x " + s.length + " at " + s.step;
  if (j.kind === "half_lap") return head + "each halved " + s.lap + " deep";
  return head + s.tails + " tails at " + s.slope + ", " + s.tail_wide + " wide at the end and " + s.tail_narrow + " at the base, pins " + s.pin_narrow + " at their narrow end, " + s.depth + " deep";
}

export function joineryFacts(info: CadModelInfo) {
  const parts = info.parts
    .filter((p) => !p.made && (p.added.length || p.notes.length))
    .map((p) => ({ part: p.name, finished_mm: p.size, ...(p.added.length ? { added: p.added.map((a) => a.what) } : {}), ...(p.notes.length ? { notes: p.notes } : {}) }));
  const made = new Map<string, number>();
  for (const p of info.parts) if (p.made) made.set(p.name, (made.get(p.name) ?? 0) + 1);
  return {
    parts,
    joints: info.joints.map(jointLine),
    ...(made.size ? { added_parts: [...made].map(([name, n]) => n + " " + (n === 1 ? name.toLowerCase() : name.toLowerCase().replace(/^(\w+)/, "$1s"))) } : {}),
    ...(info.warnings.length ? { warnings: info.warnings } : {}),
    drawn: PLAIN_ELSEWHERE,
  };
}
