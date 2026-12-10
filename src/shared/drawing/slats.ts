// Slatted panels on a shop drawing (a lattice, slats in a frame): many alike slats drawn so they read. A family of slats
// that are separate parts (as the lattice maker makes them) gets one view of the whole panel, its slats in thin lines at
// a scale where they don't fill in (else as centre lines, said in a note), with their section, spacing, angle and count
// noted; one typical slat as its own part view; and a slat schedule (each length, its end cuts, how many). A panel
// that's one part with its slats cut out of it (a layer modelled as a cut-up board) is named and noted: its slats aren't
// separate parts, so their lengths can't be listed. Everything comes from the model's own shapes.
import type { BuiltModel } from "../model3d/build.js";
import { type V3, apply, dot, invert } from "../model3d/math.js";
import { type ViewDir, VIEWS, drawView, prepare } from "./hlr.js";
import { type Mark, type PartInfo, labelOf } from "./parts.js";
import { axisOf, drawAxis, panelLike, panelUnits } from "./joints.js";
import { type Block, type ViewBuild, addPrims, emptyBlock, key, placeLeaders, placeView, titleUnder } from "./blocks.js";
import { Occupied } from "./dims.js";
import { type P2, type Prim, TH, W, DASH, textWidth, wrap } from "./prims.js";
import { text, toPage } from "./render.js";

const r1 = (v: number) => Math.round(v * 10) / 10;
const fmt = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : r1(v).toFixed(1));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : 0;
};

/** The view looking along a model axis (the panel's thickness): front (y), from above (z), from the right (x). */
export const viewAlong = (t: number): ViewDir => (t === 1 ? VIEWS.front : t === 2 ? VIEWS.top : VIEWS.right);
/** A direction's angle on the paper of a view, 0 to 180 degrees from the paper's x. */
const angleIn = (d: V3, v: ViewDir) => {
  const a = (Math.atan2(dot(d, v.up), dot(d, v.right)) * 180) / Math.PI;
  return r1(((a % 180) + 180) % 180);
};

export type SlatLayer = { parts: number[]; angle: number; count: number; spacing: number };
/** A family of alike slats, each its own part: its layers, section and part numbers; typical: the longest's mark. */
export type SlatFamily = { id: number; parts: number[]; marks: number[]; typical: number; T: number; W: number; material: string; t: number; layers: SlatLayer[]; label: string };

/** The families of alike slats among a set's parts (six or more, separate parts, one section, in one or more layers).
 *  pieceOf: in an arrangement, the piece a part is in; alike parts of different pieces (a run's cabinets' rails) are
 *  not one family. */
export function slatFamilies(parts: PartInfo[], marks: Mark[], built: BuiltModel, fixing: (i: number) => boolean, pieceOf?: (i: number) => number): SlatFamily[] {
  const live = parts.filter((p) => built.parts[p.index].polys.length && !fixing(p.index) && !p.round);
  const units = panelUnits(live, built);
  const byKey = new Map<string, [number, number[]]>();
  for (const [i, u] of units) {
    const k = `${u}:${pieceOf?.(i) ?? 0}`;
    byKey.set(k, [u, [...(byKey.get(k)?.[1] ?? []), i]]);
  }
  const byUnit = [...byKey.values()];
  const out: SlatFamily[] = [];
  for (const [u, ps] of byUnit) {
    if (ps.length < 6 || ps.some((i) => panelLike(parts[i]))) continue;
    const p0 = parts[ps[0]];
    const t = axisOf(drawAxis(p0, 1));
    if (t < 0) continue;
    const v = viewAlong(t);
    // layers: by the plane each slat lies in
    const planes = new Map<number, number[]>();
    for (const i of ps) {
      const k = r1(built.parts[i].bbox.min[t]);
      planes.set(k, [...(planes.get(k) ?? []), i]);
    }
    const layers: SlatLayer[] = [...planes.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, ls]) => {
        const d = drawAxis(parts[ls[0]], 0);
        // each slat's centre line, across the slats on the paper
        const across: P2 = [-dot(d, v.up), dot(d, v.right)];
        const offs = ls
          .map((i) => {
            const p = parts[i];
            const c = apply(invert(p.modelToDraw), [p.L / 2, p.T / 2, p.W / 2]);
            return dot(c, v.right) * across[0] + dot(c, v.up) * across[1];
          })
          .sort((a, b) => a - b);
        const gaps = offs.slice(1).map((x, k) => x - offs[k]).filter((g) => g > 0.5);
        return { parts: ls, angle: angleIn(d, v), count: ls.length, spacing: r1(median(gaps)) };
      });
    const ms = [...new Set(ps.map((i) => parts[i].mark))].sort((a, b) => a - b);
    // the typical slat: the longest with one cut at each end (not a corner piece), else the longest
    const single = ms.filter((m) => endCuts(marks[m - 1].first).every((e) => !e.startsWith("CORNER")));
    const pool = single.length ? single : ms;
    const typical = pool.reduce((best, m) => (marks[m - 1].first.L > marks[best - 1].first.L ? m : best), pool[0]);
    // (their name without the letter each length may have: "SLAT 30 X 10")
    out.push({ id: u, parts: ps, marks: ms, typical, T: p0.T, W: p0.W, material: p0.material, t, layers, label: labelOf(p0.name) });
  }
  return out;
}

/** A slatted family in words: "30 x 10 SLATS AT 60 CRS (30 CLEAR), 36.9° AND 143.1°, 11 + 11 SLATS". */
export function familyWords(f: SlatFamily) {
  const sp = f.layers.map((l) => l.spacing).filter((x) => x > 0);
  const c = sp.length ? median(sp) : 0;
  return `${fmt(f.W)} x ${fmt(f.T)} SLATS${c ? ` AT ${fmt(c)} CRS (${fmt(c - f.W)} CLEAR)` : ""}, ${f.layers.map((l) => `${fmt(l.angle)}°`).join(" AND ")}, ${f.layers.map((l) => l.count).join(" + ")} SLATS`;
}

/** A slat's two end cuts, from its outline in its own drawing frame: the saw angle off square, or a corner (two cuts). */
export function endCuts(p: PartInfo): [string, string] {
  // its face (normal along the drawing frame's thickness, y): the outline in x (length) and z (width)
  const face = p.polys.filter((q) => Math.abs(q.p.n[1]) > 0.99).sort((a, b) => b.v.length - a.v.length)[0];
  if (!face) return ["SQUARE", "SQUARE"];
  const pts = face.v.map((q): P2 => [q[0], q[2]]);
  const ends: [P2, P2][][] = [[], []];
  pts.forEach((a, i) => {
    const b = pts[(i + 1) % pts.length];
    if (Math.abs(b[1] - a[1]) < 1e-6) return; // along the slat
    ends[(a[0] + b[0]) / 2 < p.L / 2 ? 0 : 1].push([a, b]);
  });
  const say = (es: [P2, P2][]) => {
    if (es.length !== 1) return es.length ? "CORNER, 2 CUTS" : "SQUARE";
    const [a, b] = es[0];
    const off = r1((Math.atan2(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) * 180) / Math.PI);
    return off < 0.05 ? "SQUARE" : `${fmt(off)}°`;
  };
  return [say(ends[0]), say(ends[1])];
}

/** The strips a single panel part is cut into (a lattice layer modelled as one board with its gaps cut out), or null. */
export function stripsOf(p: PartInfo): { count: number; width: number; spacing: number; angle: number } | null {
  if (!panelLike(p) || p.polys.length < 24) return null;
  // the pieces of the part that don't touch each other: shared corners join faces into one piece
  const key = (q: V3) => `${Math.round(q[0] * 100)},${Math.round(q[1] * 100)},${Math.round(q[2] * 100)}`;
  const parent: number[] = p.polys.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const at = new Map<string, number>();
  p.polys.forEach((q, i) =>
    q.v.forEach((v) => {
      const k = key(v);
      const j = at.get(k);
      if (j === undefined) at.set(k, i);
      else parent[find(i)] = find(j);
    }),
  );
  const comps = new Map<number, number[]>();
  p.polys.forEach((_, i) => comps.set(find(i), [...(comps.get(find(i)) ?? []), i]));
  if (comps.size < 6) return null;
  // each piece: its longest edge's way across the panel's face (x, z), its width across that way, its centre line
  const pieces = [...comps.values()].map((ids) => {
    const vs = ids.flatMap((i) => p.polys[i].v);
    let best: [number, number] = [1, 0],
      len = 0;
    for (const i of ids)
      p.polys[i].v.forEach((a, k, arr) => {
        const b = arr[(k + 1) % arr.length];
        const l = Math.hypot(b[0] - a[0], b[2] - a[2]);
        if (l > len) ((len = l), (best = [(b[0] - a[0]) / l, (b[2] - a[2]) / l]));
      });
    // (one way round for all of them: an edge walked the other way would put its centre line on the other side)
    if (best[0] < -1e-9 || (Math.abs(best[0]) <= 1e-9 && best[1] < 0)) best = [-best[0], -best[1]];
    const n: [number, number] = [-best[1], best[0]];
    const across = vs.map((v) => v[0] * n[0] + v[2] * n[1]);
    return { dir: best, width: Math.max(...across) - Math.min(...across), mid: (Math.max(...across) + Math.min(...across)) / 2, len };
  });
  const main = pieces.filter((x) => x.len > 4 * x.width);
  if (main.length < 6) return null;
  const d0 = main[0].dir;
  if (main.some((x) => Math.abs(x.dir[0] * d0[0] + x.dir[1] * d0[1]) < 0.999)) return null;
  const mids = main.map((x) => x.mid).sort((a, b) => a - b);
  const spacing = median(mids.slice(1).map((m, k) => m - mids[k]));
  const ang = ((Math.atan2(d0[1], d0[0]) * 180) / Math.PI + 180) % 180;
  // (the count: every piece it's cut into, the short ones at its corners too)
  return { count: pieces.length, width: r1(median(main.map((x) => x.width))), spacing: r1(spacing), angle: r1(ang) };
}

/**
 * The whole slatted panel as one view (seen along its thickness): its slats' outlines in thin lines at the largest
 * standard scale where a gap between slats is 1 mm or more on paper and it fits in w x h; else, at the largest that
 * fits, each slat as a centre line and its outline, said under the title. Its overall sizes; null if it can't fit.
 */
export function panelView(built: BuiltModel, parts: PartInfo[], f: SlatFamily, id: string, title: string, maxW: number, maxH: number, scales: number[]): Block | null {
  const v = viewAlong(f.t);
  const sub: BuiltModel = { ...built, parts: built.parts.map((p, i) => (f.parts.includes(i) ? p : { ...p, polys: [] })) };
  const lines = drawView(prepare(sub), v, { hidden: false });
  const sp = f.layers.map((l) => l.spacing).filter((x) => x > 0);
  const gap = (sp.length ? median(sp) : 2 * f.W) - f.W;
  const width = (lines.max[0] - lines.min[0]) / 1,
    height = lines.max[1] - lines.min[1];
  for (const pass of ["lines", "centres"] as const)
    for (const s of scales) {
      if (pass === "lines" && gap / s < 1 - 1e-9) continue;
      if (width / s + 40 > maxW || height / s + 40 > maxH) continue;
      const fid = `panel${f.id}`;
      const view: ViewBuild = {
        id,
        lines: pass === "lines" ? lines : { ...lines, chains: [], arcs: [] },
        min: lines.min,
        max: lines.max,
        scale: s,
        kind: "part",
        title,
        mark: f.marks[0],
        marks: f.marks,
        dims: [
          { side: "below", stations: [lines.min[0], lines.max[0]], keys: [key(fid, "x", lines.min[0], lines.max[0])], overall: true, total: width, tier: 0 },
          { side: "left", stations: [lines.min[1], lines.max[1]], keys: [key(fid, "y", lines.min[1], lines.max[1])], overall: true, total: height, tier: 0 },
        ],
        // as centre lines: the outline, and each slat's centre line
        ...(pass === "centres"
          ? {
              draw: (pl) => {
                const out: Prim[] = [];
                const P = (q: V3) => toPage(pl, [dot(q, v.right), dot(q, v.up)]);
                for (const i of f.parts) {
                  const p = parts[i];
                  const inv = invert(p.modelToDraw);
                  out.push({ t: "line", a: P(apply(inv, [0, p.T / 2, p.W / 2])), b: P(apply(inv, [p.L, p.T / 2, p.W / 2])), w: W.thin, dash: DASH.centre, layer: "CENTRE", view: id });
                }
                return out;
              },
            }
          : {}),
      };
      // (the outline is what its sizes start from when it's drawn as centre lines)
      if (pass === "centres") view.lines = { ...lines, chains: [{ kind: "visible", part: f.parts[0], closed: true, pts: [lines.min, [lines.max[0], lines.min[1]], lines.max, [lines.min[0], lines.max[1]]] }], arcs: [] };
      const occ = new Occupied();
      const b = placeView(view, 0, 0, occ);
      placeLeaders(b, occ);
      titleUnder(b, b.views[0], `${f.marks[0]}-${f.marks[f.marks.length - 1]}`, title, s, pass === "centres" ? "SLATS SHOWN AS CENTRE LINES" : undefined, familyWords(f));
      return b;
    }
  return null;
}

/** The slat schedule: each slat's part number, how many, its length tip to tip and its end cuts. */
export function slatSchedule(parts: PartInfo[], marks: Mark[], f: SlatFamily, maxW: number): Block {
  const b = emptyBlock();
  const head = ["NO.", "QTY", "LENGTH", "END CUTS (OFF SQUARE)"];
  const rows = f.marks
    .map((m) => marks[m - 1])
    .sort((a, c) => c.first.L - a.first.L)
    .map((mk) => {
      const e = endCuts(mk.first);
      return [String(mk.mark), String(f.parts.filter((i) => parts[i].mark === mk.mark).length), fmt(mk.first.L), e[0] === e[1] ? `${e[0]}, BOTH ENDS` : `${e[0]} / ${e[1]}`];
    });
  const h = TH.note;
  const widths = head.map((hd, i) => Math.max(textWidth(hd, h, true), ...rows.map((r) => textWidth(r[i], h, i === 0))) + 4);
  const total = widths.reduce((a, c) => a + c, 0);
  const rowH = 4.6,
    titleH = 7;
  // (a long list in two columns side by side when it's taller than the room: one table, read across then down)
  const per = rows.length > 24 ? Math.ceil(rows.length / 2) : rows.length;
  const cols = rows.length > per && 2 * total + 6 <= maxW ? 2 : 1;
  const perCol = Math.ceil(rows.length / cols);
  const H = titleH + rowH * (perCol + 1);
  const prims: Prim[] = [];
  prims.push(text([0, -titleH + 2.2], `SLAT SCHEDULE, ${f.parts.length} SLATS`, TH.head, { bold: true, layer: "TABLES", role: "title" }));
  for (let c = 0; c < cols; c++) {
    const x0 = c * (total + 6);
    const xs = [x0];
    for (const w of widths) xs.push(xs[xs.length - 1] + w);
    prims.push({ t: "poly", pts: [[x0, -titleH], [x0 + total, -titleH], [x0 + total, -H], [x0, -H]], closed: true, w: W.visible, layer: "TABLES" });
    let y = -titleH;
    head.forEach((hd, i) => prims.push(text([xs[i] + 1.5, y - rowH / 2], hd, h, { base: "middle", bold: true, layer: "TABLES", role: "table" })));
    y -= rowH;
    prims.push({ t: "line", a: [x0, y], b: [x0 + total, y], w: W.visible, layer: "TABLES" });
    const mine = rows.slice(c * perCol, (c + 1) * perCol);
    mine.forEach((r, ri) => {
      r.forEach((cell, i) => prims.push(text([xs[i] + 1.5, y - rowH / 2], cell, h, { base: "middle", bold: i === 0, layer: "TABLES", role: "table" })));
      y -= rowH;
      if (ri + 1 < mine.length) prims.push({ t: "line", a: [x0, y], b: [x0 + total, y], w: W.thin, layer: "TABLES" });
    });
    for (let i = 1; i < xs.length - 1; i++) prims.push({ t: "line", a: [xs[i], -titleH], b: [xs[i], -H], w: W.thin, layer: "TABLES" });
  }
  // what the lengths are: tip to tip, with each end cut to the frame
  for (const [i, l] of wrap("LENGTHS TIP TO TIP. END CUTS ARE THE SAW ANGLE OFF SQUARE; A CORNER IS TWO CUTS.", h, Math.max(80, cols * (total + 6) - 6)).entries()) prims.push(text([0, -H - 2.5 - i * 3.6], l, h, { base: "top", layer: "NOTES", role: "note" }));
  addPrims(b, prims);
  return b;
}
