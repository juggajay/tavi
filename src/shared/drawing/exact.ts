// Shop drawings from the CAD engine's exact shapes (step 6), the shared half: what a drawing asks the engine for, and
// its answer turned into the linework the sheets already draw (hlr.ts ViewLines), so the sizes (dims.ts), the layout
// and the title block are the same code as for any model. The engine's own hidden-line removal works the views out
// (src/cad/engine.ts views); src/drawings/exact.ts asks for them and makes the set. Pure, so the app may use it too.
//
// The rule for hidden lines on the general arrangement: a part is drawn hidden only where none of it is seen from that
// side, and then only its outline (the lines along the edge of its box as seen from there). Holes, dowels, tenons,
// housings and the like are never drawn hidden on the arrangement; each part's own views show all of its hidden lines.
// Dowels the joints added are not on the arrangement at all (they are in the schedule).
import type { CadView, CadViewAsk, CadViewItem } from "../model3d/cadWire.js";
import type { V3 } from "../model3d/math.js";
import { type Arc2, type Chain, type ViewDir, type ViewLines, chainUp } from "./hlr.js";
import type { P2 } from "./prims.js";

/** What a view in the set is asked from the engine as: the drawing's cache key and the view. */
export type ViewAsk = CadViewAsk;
/** Which parts a general arrangement's hidden lines may come from, and where each part's box lies on the paper. */
export type GaHidden = { boxes: Map<number, [number, number, number, number]> };

const TWO_PI = Math.PI * 2;
const rad = (d: number) => (d * Math.PI) / 180;

/** A model box's corners seen in a view: its extent on the paper (right, up). */
export function paperBox(min: V3, max: V3, dir: ViewDir): [number, number, number, number] {
  const out: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const i of [0, 1])
    for (const j of [0, 1])
      for (const k of [0, 1]) {
        const p: V3 = [i ? max[0] : min[0], j ? max[1] : min[1], k ? max[2] : min[2]];
        const u = p[0] * dir.right[0] + p[1] * dir.right[1] + p[2] * dir.right[2],
          v = p[0] * dir.up[0] + p[1] * dir.up[1] + p[2] * dir.up[2];
        out[0] = Math.min(out[0], u);
        out[1] = Math.min(out[1], v);
        out[2] = Math.max(out[2], u);
        out[3] = Math.max(out[3], v);
      }
  return out;
}

/** A straight edge lying along a side of a box on the paper (within 0.01 mm). */
function onBoxSide(it: CadViewItem, b: [number, number, number, number]): boolean {
  if (it.t !== "line") return false;
  const e = 0.01;
  const [a, c] = [it.a, it.b];
  const vertical = Math.abs(a[0] - c[0]) < e,
    level = Math.abs(a[1] - c[1]) < e;
  if (vertical && (Math.abs(a[0] - b[0]) < e || Math.abs(a[0] - b[2]) < e)) return true;
  if (level && (Math.abs(a[1] - b[1]) < e || Math.abs(a[1] - b[3]) < e)) return true;
  return false;
}

/**
 * The engine's view as the sheets' linework: each part's straight edges joined into chains (per part, so a part's
 * number goes on its own lines), true circles and arcs as arcs. ga: a general arrangement's view, whose hidden lines are
 * kept by the rule at the top of this file. A hidden edge lying along a visible one is left out (it would only double it).
 */
export function cadViewLines(v: CadView, index: Map<string, number>, dir: ViewDir, ga?: GaHidden): ViewLines {
  const seen = new Set<number>();
  for (const it of v.items) if (!it.hidden && index.has(it.part)) seen.add(index.get(it.part)!);
  const items = v.items.filter((it) => {
    const part = index.get(it.part);
    if (part === undefined) return false;
    if (!it.hidden || !ga) return true;
    // the arrangement: only an outline of a part not seen at all from this side
    const b = ga.boxes.get(part);
    return !seen.has(part) && !!b && onBoxSide(it, b);
  });
  // (a hidden edge along a visible one: dropped)
  const vis = items.filter((it): it is CadViewItem & { t: "line" } => it.t === "line" && !it.hidden);
  const covered = (it: CadViewItem & { t: "line" }) =>
    vis.some((w) => {
      const dx = w.b[0] - w.a[0],
        dy = w.b[1] - w.a[1],
        L = Math.hypot(dx, dy);
      if (L < 1e-9) return false;
      const off = (p: P2) => Math.abs((p[0] - w.a[0]) * dy - (p[1] - w.a[1]) * dx) / L;
      const t = (p: P2) => ((p[0] - w.a[0]) * dx + (p[1] - w.a[1]) * dy) / (L * L);
      return off(it.a) < 0.01 && off(it.b) < 0.01 && Math.min(t(it.a), t(it.b)) > -1e-6 && Math.max(t(it.a), t(it.b)) < 1 + 1e-6;
    });
  const pieces = new Map<number, { a: P2; b: P2; kind: "visible" | "hidden"; part: number }[]>();
  const chains: Chain[] = [];
  const arcs: Arc2[] = [];
  for (const it of items) {
    const part = index.get(it.part)!;
    const kind = it.hidden ? ("hidden" as const) : ("visible" as const);
    if (it.t === "line") {
      if (it.hidden && covered(it)) continue;
      if (Math.hypot(it.b[0] - it.a[0], it.b[1] - it.a[1]) < 1e-6) continue;
      pieces.set(part, [...(pieces.get(part) ?? []), { a: it.a, b: it.b, kind, part }]);
    } else if (it.t === "poly") chains.push({ pts: it.pts.map((p) => [p[0], p[1]] as P2), kind, part });
    else if (it.t === "circle") arcs.push({ c: [it.c[0], it.c[1]], r: it.r, a0: 0, a1: TWO_PI, kind, part, exact: true });
    else {
      const a0 = rad(it.a0);
      let a1 = rad(it.a1);
      while (a1 <= a0) a1 += TWO_PI;
      arcs.push({ c: [it.c[0], it.c[1]], r: it.r, a0, a1, kind, part, exact: true });
    }
  }
  for (const ps of pieces.values()) chains.push(...chainUp(ps));
  joinArcs(arcs);
  const min: P2 = [Infinity, Infinity],
    max: P2 = [-Infinity, -Infinity];
  const grow = (p: P2) => {
    min[0] = Math.min(min[0], p[0]);
    min[1] = Math.min(min[1], p[1]);
    max[0] = Math.max(max[0], p[0]);
    max[1] = Math.max(max[1], p[1]);
  };
  for (const c of chains) for (const p of c.pts) grow(p);
  for (const a of arcs) {
    const at = (t: number) => grow([a.c[0] + a.r * Math.cos(t), a.c[1] + a.r * Math.sin(t)]);
    at(a.a0);
    at(a.a1);
    for (let q = 0; q < 8; q++) {
      const t = (q * Math.PI) / 2;
      for (const s of [t, t + TWO_PI]) if (s > a.a0 && s < a.a1) at(s);
    }
  }
  if (!Number.isFinite(min[0])) return { chains, arcs, hatches: [], min: [0, 0], max: [0, 0], ms: v.ms, dir };
  return { chains, arcs, hatches: [], min, max, ms: v.ms, dir };
}

/**
 * Arcs of one circle that meet end to end (the engine splits a round edge where its surface's seam is) joined into one,
 * and a whole circle made a circle: so a round top's plan is one circle, written as one in the DXF.
 */
function joinArcs(arcs: Arc2[]): void {
  const same = (a: Arc2, b: Arc2) => a.part === b.part && a.kind === b.kind && Math.abs(a.r - b.r) < 1e-4 && Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) < 1e-4;
  const meets = (x: number, y: number) => Math.abs(Math.atan2(Math.sin(x - y), Math.cos(x - y))) < 1e-4;
  for (let joined = true; joined; ) {
    joined = false;
    for (let i = 0; i < arcs.length && !joined; i++)
      for (let j = 0; j < arcs.length && !joined; j++) {
        const a = arcs[i],
          b = arcs[j];
        if (i === j || !same(a, b) || a.a1 - a.a0 >= TWO_PI - 1e-6 || b.a1 - b.a0 >= TWO_PI - 1e-6 || !meets(a.a1, b.a0)) continue;
        a.a1 = a.a1 + (b.a1 - b.a0);
        if (a.a1 - a.a0 >= TWO_PI - 1e-4) ((a.a0 = 0), (a.a1 = TWO_PI));
        arcs.splice(j, 1);
        joined = true;
      }
  }
}
