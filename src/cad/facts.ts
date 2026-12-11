// What a bot is told about a model the CAD engine worked out (show_model): each part's finished size with what its
// joints added, each joint's sizes in a line, the parts the joints added (dowels, splines), and anything that came out other
// than expected. Short, in plain words, millimetres.
import type { CadJointFacts, CadModelInfo } from "../shared/model3d/cadWire.js";

/** Where the engine's exact shapes are used: the 3D view (on the phone and the PC), the sizes of what is made from the
 *  model, its files and pictures (steps 5 and 7), and its shop drawing sheets (step 6). Kept true as each step lands. */
export const PLAIN_ELSEWHERE = "The 3D view draws these exact shapes, and the cut list, part labels, cutting layouts and the model checks use their finished sizes (dowels and splines listed on their own); the 3D files (GLB, STL), the room file, polished pictures, line drawings made without the app and each part's DXF are made from them too, and save_model as 'step' gives them as a STEP file. The shop drawings are drawn from them too: each part as it is cut, with its joint, hole and edge sizes on its own sheet, and the dowels and splines in the parts schedule; an arrangement's pieces too, each worked out on its own and placed.";

const v = (x: unknown) => (Array.isArray(x) ? x.join(" and ") : String(x));

/** An angle off square in words: "45°", or "36.9° off square". */
const angle = (a: unknown) => (Number(a) === 45 ? "45°" : a + "° off square");

export function jointLine(j: CadJointFacts): string {
  const s = j.sizes;
  const head = j.kind.replace("_", " ") + ", " + j.part + (j.kind === "half_lap" || j.kind === "mitre" ? " and " : " into ") + j.mate + ": ";
  if (j.kind === "tenon") {
    const h = Array.isArray(s.haunch) ? ", with a haunch " + s.haunch[0] + " wide and " + s.haunch[1] + " long on the side at the mate's end" : "";
    return head + s.type + ", " + s.thick + " thick, " + s.width + " wide, " + s.length + " long, shoulders " + v(s.shoulders) + h;
  }
  if (j.kind === "housing") return head + s.depth + " deep" + (s.stopped ? ", stopped " + s.stopped + " from the front" : "");
  if (j.kind === "dowels") return head + s.count + " of " + s.d + " x " + s.length + " at " + s.step;
  if (j.kind === "half_lap") return head + "each halved " + s.lap + " deep";
  if (j.kind === "mitre") {
    const what = s.how === "box" ? "a box corner, cut through the thickness" : "a frame corner, cut across the width";
    const extra = s.spline ? "; a loose spline " + s.spline + " across it" : s.count ? "; " + s.count + " dowel" + (s.count === 1 ? "" : "s") + " " + s.d + " x " + s.length + " across it, square to the mitre" : "";
    return head + what + ", " + j.part + " at " + angle(s.angle) + " and " + j.mate + " at " + angle(s.mate_angle) + ", the mitre " + s.mitre + " long; each listed at its long point" + extra;
  }
  if (j.kind === "groove") {
    // (stopped: how far short of the mate's low and high end, named by the sides they are at)
    const st = Array.isArray(s.stopped) ? s.stopped : null;
    const stops = st ? (st[0] === st[1] ? "stopped " + st[0] + " short of each end of " + j.mate : [0, 1].filter((e) => st[e] > 0).map((e) => "stopped " + st[e] + " short of " + j.mate + "'s " + (e ? s.high_end : s.low_end) + " end").join(" and ")) : "";
    return head + "a groove " + s.width + " wide and " + s.depth + " deep" + (st ? ", " + s.length + " long, " + stops : " the whole " + s.length + " of " + j.mate) + "; " + j.part + " goes " + s.into + " into it, " + s.clearance + " clear";
  }
  return head + (s.lap ? "half-blind, lap " + s.lap + ", " : "") + s.tails + " tails at " + s.slope + ", " + s.tail_wide + " wide at the end and " + s.tail_narrow + " at the base, pins " + s.pin_narrow + " at their narrow end, " + s.depth + " deep";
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
