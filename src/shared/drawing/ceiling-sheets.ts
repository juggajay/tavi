// Ceiling frame drawings: a flat ceiling made by the ceiling maker (src/workshop/ceiling-frame.ts), made again from its
// values and matched part by part to the model drawn, then drawn by frames.ts with the frame drawings' title block,
// notes and checks, on the sheets a floor frame's joist layer has (platform-sheets.ts) and its own:
//   - the joist plan: the joists, trimmers and beams over the supporting walls in outline, the joists' and beams'
//     centres as running sizes from the set-out corner, each opening sized, where joists are joined over a wall, every
//     different member marked, where sections A and B are cut;
//   - the batten plan, when the ceiling has battens: every batten, the joists over them as chain lines, each row's
//     centre as a running size (and in a table), battens the model counts but has no parts for drawn from that count;
//   - section A along a joist (the walls under it cut across) with the levels above the top of the wall plates, section B
//     across the joists (along a hanging beam, through an opening, or over the wall the joists' ends sit on), and a
//     close-up of each with the bearing on the wall;
//   - each different joist and beam laid flat with where it crosses each wall, beam and trimmer;
//   - the cutting list, the member schedule and the metres of each section.
// The walls are not parts of the model: their lines are the maker's record of them, drawn in outline. Everything else
// is measured from the parts. Checks: frame-checks.ts (F11 to F15).
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import type { V3 } from "../model3d/math.js";
import { type ViewLines, drawSection } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, Occupied, footAt } from "./dims.js";
import { type Box, DASH, type P2, type Prim, TH, W, mm, wrap } from "./prims.js";
import { type Placement, toPage } from "./render.js";
import { type Block, type ViewBuild, clipLines, key, placeView, titleUnder } from "./blocks.js";
import { type FrameSheet, type FrameWall, FrameError, type Page, centre, firstFit, fitsArea, join, joinSegments, levelsRight, rectSegs, tableBlock } from "./frames.js";
import type { RoofCtx } from "./roof-sheets.js";
import { type CoverPiece, type Cut, type PMember, type PlanSpec, type PlatformInfo, type Running, PLATFORM_DETAIL_SCALES, PLATFORM_PLAN_SCALES, PLATFORM_SCALES, cornerWords, crowded, edgeAt, farOf, flatPages, flatWithLists, hatchOf, isJoist, listPages, markAll, note, planEdges, planView, platformOf, sameParts, stations } from "./platform-sheets.js";
import { makeCeilingFrame } from "../../workshop/ceiling-frame.js";

/** A wall the ceiling sits on, as the maker records it: its plate's box on the plan and the way it runs. */
export type CeilingWall = { tag: string; box: Box; inner: boolean; way: 0 | 1 };
export type CeilingOwn = {
  /** the joists' underside above the floor: the top of the wall plates they sit on */
  under: number;
  walls: CeilingWall[];
  /** joists that lie against each other's sides (lapped over a wall, or doubled): each lot is one line of the set-out */
  runs: PMember[][];
  /** where joists are joined over a wall: lapped or butted, how far two pieces lie beside each other, how many runs */
  joins: { wall: string; kind: "lap" | "butt"; lap: number; at: P2; runs: number }[];
  /** rooms' joists run both ways */
  mixed: boolean;
  /** each row of battens: the way it runs and its centre across that */
  rows: { way: 0 | 1; at: number }[];
  placed: string | null;
};
export type CeilingInfo = PlatformInfo & { ceiling: CeilingOwn };

const WALL_DROP = 250;
const r1 = (v: number) => Math.round(v * 10) / 10;
const uniq = (xs: number[], tol = 0.05) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > tol);
const ring = (pts: P2[]): [P2, P2][] => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]);
const boxOf = (pts: P2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const mid = (b: Box, i: number) => (b[i] + b[i + 2]) / 2;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : (xs[0] ?? ""));
const isBeam = (name: string) => /beam$/i.test(name);
const isBatten = (name: string) => /batten$/i.test(name);

/** Each ceiling made again from its values and matched part by part to the model drawn; a mismatch is refused. */
export function frameCeilings(m: ModelPayload, frames: FrameWall[], parts: PartInfo[], built: BuiltModel): CeilingInfo[] {
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The ceiling");
    if (f.piece !== null) throw new FrameError(`${f.piece}: a ceiling frame is drawn from its own model, not as a piece of an arrangement.`);
    const made = makeCeilingFrame(f.params);
    if ("error" in made) throw new FrameError(`${tag}: its values can't be made into a ceiling frame now (${made.error}).`);
    if (!sameParts(m, made.payload)) throw new FrameError(`${tag}'s model doesn't match its own values. Make it again with change_ceiling_frame, then draw again.`);
    const r = made.geom.r, site = r.input.site, phi = ((site?.turn ?? 0) * Math.PI) / 180, at = site?.origin ?? [0, 0];
    // the plan's two ways are the maker's own (a ceiling placed on walls is made square, then turned onto them)
    const right: V3 = [Math.cos(phi), Math.sin(phi), 0], up: V3 = [-Math.sin(phi), Math.cos(phi), 0], zero: V3 = [at[0], at[1], 0];
    const runsWay = (ax: "x" | "y") => made.geom.members.filter((q) => isJoist(q.name) && q.axis === ax).length;
    const depth = r.joists.size![0];
    const P = platformOf({
      kind: "ceiling", tag, model: m, built, parts, right, up, zero, bearerWay: runsWay("y") >= runsWay("x") ? 0 : 1, outline: r.poly.map((p): P2 => [p[0], p[1]]), setOut: r.joists.set_out_from ?? "start",
      points: [], joins: [], openings: (r.input.openings ?? []).map((o) => ({ tag: o.tag, box: [o.at[0], o.at[1], o.at[0] + o.length, o.at[1] + o.width] as Box })), cover: null,
      words: { NAME: "CEILING FRAME", post: "WALL", posts: "WALLS" }, said: made.facts.overrides.filter((o) => o.result !== "done").map((o) => `own change ${o.n} ${o.result}`), joistZ: r.height, coverZ: r.height + depth,
      // (battens hang under the joists and are listed like a cover; beams lie over them and are laid flat like bearers)
      layerOf: (name) => (isBatten(name) ? "cover" : isBeam(name) ? "lower" : "upper"),
    }) as CeilingInfo;
    const way = (a: P2, c: P2): 0 | 1 => (Math.abs(a[1] - c[1]) < 1e-6 ? 0 : 1);
    const wallOf = (w: { tag: string; from: [number, number]; to: [number, number]; width: number }, inner: boolean): CeilingWall => {
      const wy = way(w.from, w.to), h = w.width / 2;
      return { tag: w.tag, inner, way: wy, box: wy === 0 ? [Math.min(w.from[0], w.to[0]), w.from[1] - h, Math.max(w.from[0], w.to[0]), w.from[1] + h] : [w.from[0] - h, Math.min(w.from[1], w.to[1]), w.from[0] + h, Math.max(w.from[1], w.to[1])] };
    };
    const walls = [...r.walls.map((w) => wallOf(w, false)), ...r.internal.map((w) => wallOf(w, true))];
    const joists = P.members.filter((x) => x.layer === "upper" && isJoist(x.name) && (x.way === 0 || x.way === 1));
    // pieces that lie against each other's sides are one line of the set-out: its first piece along its length
    const lot = new Map<PMember, PMember[]>();
    for (const x of joists) lot.set(x, [x]);
    for (let i = 0; i < joists.length; i++) for (let j = i + 1; j < joists.length; j++) {
      const p = joists[i], q = joists[j];
      if (p.way !== q.way || lot.get(p) === lot.get(q)) continue;
      const w = p.way as 0 | 1, o = 1 - w;
      const beside = Math.abs(p.box[o + 2] - q.box[o]) < 0.05 || Math.abs(q.box[o + 2] - p.box[o]) < 0.05;
      if (!beside || Math.min(p.box[w + 2], q.box[w + 2]) - Math.max(p.box[w], q.box[w]) < 0.05) continue;
      const both = [...lot.get(p)!, ...lot.get(q)!];
      for (const y of both) lot.set(y, both);
    }
    const runs = [...new Set(lot.values())].map((ms) => [...ms].sort((p, q) => { const w = p.way as 0 | 1, d = p.box[w] - q.box[w]; return Math.abs(d) > 0.05 ? d : mid(p.box, 1 - w) - mid(q.box, 1 - w); }));
    // joins over a wall, each wall once: how far the two pieces lie beside each other there, measured from their boxes
    const byId = new Map(P.members.map((x) => [x.id, x]));
    const joins: CeilingOwn["joins"] = [];
    for (const j of made.geom.joins) {
      const p = byId.get(j.members[0]), q = byId.get(j.members[1]);
      if (!p || !q) continue;
      const w = p.way as 0 | 1, lo = Math.max(p.box[w], q.box[w]), hi = Math.min(p.box[w + 2], q.box[w + 2]), lap = Math.max(0, hi - lo);
      const seen = joins.find((x) => x.wall === j.wall && x.kind === j.kind && Math.abs(x.lap - lap) < 0.05);
      if (seen) seen.runs++;
      else joins.push({ wall: j.wall, kind: j.kind, lap, runs: 1, at: w === 0 ? [(lo + hi) / 2, mid(p.box, 1)] : [mid(p.box, 0), (lo + hi) / 2] });
    }
    // the battens: parts of the model, or (a ceiling too big for them to be parts) the maker's count of them
    const drawn = P.members.filter((x) => x.layer === "cover"), counted = made.geom.batten_family;
    const rows: CeilingOwn["rows"] = [];
    const rowOf = (wy: 0 | 1, c: number) => { const i = rows.findIndex((q) => q.way === wy && Math.abs(q.at - c) < 0.05); return i >= 0 ? i : rows.push({ way: wy, at: c }) - 1; };
    const pieces: CoverPiece[] = drawn.length
      ? drawn.map((x) => ({ id: x.id, row: rowOf(x.way as 0 | 1, mid(x.box, 1 - (x.way as 0 | 1))), box: x.box, edges: planEdges(P, x.index), length: parts[x.index].L, width: Math.min(x.box[2] - x.box[0], x.box[3] - x.box[1]), index: x.index }))
      : counted.map((q): CoverPiece => {
        const box: Box = [q.x0, q.y0, q.x1, q.y1], wy = q.axis === "x" ? 0 : 1;
        return { id: q.id, row: rowOf(wy, mid(box, 1 - wy)), box, edges: rectSegs(box[0], box[1], box[2], box[3]), length: q.length_mm, width: q.section_mm[1] };
      });
    const thick = drawn.length ? drawn[0].z1 - drawn[0].z0 : (counted[0]?.section_mm[0] ?? 0);
    P.cover = pieces.length ? { what: "BATTENS", piece: "BATTEN", modelled: drawn.length > 0, thick, top: r.height, pieces, angle: 0 } : null;
    const mixed = new Set(joists.map((x) => x.way)).size > 1;
    // (rooms' joists running both ways: both ways are set out from the one corner, the far one when set out from the end)
    if (mixed) P.corner = P.setOut === "start" ? [P.frame[0], P.frame[1]] : [P.frame[2], P.frame[3]];
    P.ceiling = { under: Math.min(...joists.map((x) => x.z0)), walls, runs, joins, mixed, rows: [...rows].sort((p, q) => p.way - q.way || p.at - q.at), placed: site ? site.arrangement : null };
    // where a joist or a beam crosses what carries it: the walls' and beams' centre lines as the maker records them for
    // it, and the trimmers that meet its side, from its end nearest the set-out corner
    const facts = new Map(made.geom.members.map((q) => [q.id, q]));
    P.own = {
      bearings: (x) => {
        if (x.way !== 0 && x.way !== 1) return [];
        const w = x.way, o = (1 - w) as 0 | 1;
        const meets = P.members.filter((s) => s !== x && s.layer === x.layer && s.way === o && (Math.abs(s.box[o] - x.box[o + 2]) < 0.05 || Math.abs(s.box[o + 2] - x.box[o]) < 0.05) && s.box[w] > x.box[w] - 0.05 && s.box[w + 2] < x.box[w + 2] + 0.05).map((s) => mid(s.box, w));
        const given = (facts.get(x.id)?.supports ?? []).map((s) => Math.min(Math.max(s.at_mm, x.box[w]), x.box[w + 2]));
        const e0 = Math.abs(x.box[w] - P.corner[w]) <= Math.abs(x.box[w + 2] - P.corner[w]) ? x.box[w] : x.box[w + 2];
        return uniq([...given, ...meets].map((v) => Math.abs(v - e0)));
      },
      below: () => "BELOW: TO THE CENTRE LINE OF EACH WALL, BEAM OR TRIMMER IT CROSSES OR MEETS",
      differs: () => "WHERE IT CROSSES THE WALLS DIFFERS FROM ONE TO THE NEXT: SEE THE JOIST PLAN",
      markedOn: (x) => (x.layer === "cover" ? "BATTEN PLAN" : "JOIST PLAN"),
    };
    return P;
  });
}

/** Lines parted where they pass under boxes on the plan: what stays seen from above, and what is under one. */
function partUnder(segs: [P2, P2][], boxes: Box[]): { seen: [P2, P2][]; under: [P2, P2][] } {
  const seen: [P2, P2][] = [], under: [P2, P2][] = [];
  for (const [p, q] of segs) {
    const d: P2 = [q[0] - p[0], q[1] - p[1]], spans: [number, number][] = [];
    for (const b of boxes) {
      let t0 = 0, t1 = 1, ok = true;
      for (const i of [0, 1]) {
        if (Math.abs(d[i]) < 1e-9) ok &&= p[i] > b[i] + 0.05 && p[i] < b[i + 2] - 0.05;
        else {
          const ta = (b[i] - p[i]) / d[i], tb = (b[i + 2] - p[i]) / d[i];
          t0 = Math.max(t0, Math.min(ta, tb));
          t1 = Math.min(t1, Math.max(ta, tb));
        }
      }
      if (ok && t1 - t0 > 1e-6) spans.push([t0, t1]);
    }
    spans.sort((a, c) => a[0] - c[0]);
    const at = (t: number): P2 => [p[0] + d[0] * t, p[1] + d[1] * t];
    let from = 0;
    for (const [a, c] of spans) {
      if (c <= from) continue;
      if (a > from + 1e-6) seen.push([at(from), at(a)]);
      under.push([at(Math.max(a, from)), at(c)]);
      from = c;
    }
    if (from < 1 - 1e-6) seen.push([at(from), at(1)]);
  }
  return { seen, under };
}
/** Whether a line lies along the frame's outline (a wall's outside face, drawn as the outline's chain line). */
const onOutline = (P: PlatformInfo, [p, q]: [P2, P2]) => ring(P.outline).some(([a, c]) => {
  const L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1, off = (x: P2) => Math.abs((c[0] - a[0]) * (x[1] - a[1]) - (c[1] - a[1]) * (x[0] - a[0])) / L;
  return off(p) < 0.05 && off(q) < 0.05;
});

/** The centre of each line of the set-out one way: each joist run's first piece, and each beam, that runs that way. */
export function ceilingLines(P: CeilingInfo, way: 0 | 1): number[] {
  const firsts = P.ceiling.runs.filter((ms) => ms[0].way === way).map((ms) => ms[0]);
  const beams = P.members.filter((x) => x.layer === "lower" && x.way === way);
  return uniq([...firsts, ...beams].map((x) => mid(x.box, 1 - way)));
}

/** Along the top and up the left of a plan: the outline's steps and the openings, then the overall size. */
function outlineChains(P: CeilingInfo, frame: string): DimSpec[] {
  const f = P.frame, out: DimSpec[] = [];
  for (const i of [0, 1] as const) {
    const side = i === 0 ? ("above" as const) : ("left" as const), lo = f[i], hi = f[i + 2];
    const own = uniq([lo, hi, ...P.outline.map((p) => p[i]), ...P.openings.flatMap((o) => [o.box[i], o.box[i + 2]])], 0.5);
    const foot = (v: number) => {
      const o = P.openings.find((q) => Math.abs(q.box[i] - v) < 0.5 || Math.abs(q.box[i + 2] - v) < 0.5);
      return o ? (side === "above" ? o.box[3] : o.box[0]) : edgeAt(P.outline, v, side);
    };
    const keyFn = (p: number, q: number) => key(frame, i === 0 ? "x" : "y", p, q);
    if (own.length > 2) out.push({ side, stations: own, feet: own.map(foot), keys: [], keyFn, total: hi - lo, tier: 0 });
    out.push({ side, stations: [lo, hi], feet: [foot(lo), foot(hi)], keys: [keyFn(lo, hi)], overall: true, total: hi - lo, tier: own.length > 2 ? 1 : 0 });
  }
  return out;
}
const sideOf = (axis: number): "below" | "right" => (axis === 0 ? "below" : "right");
/** The running sizes of a plan: along the bottom to what runs up the page, up the right-hand side to what runs across. */
function runningOf(P: CeilingInfo, across: number[], upward: number[], what = ""): Running[] {
  const out: Running[] = [];
  if (across.length) out.push({ side: sideOf(0), from: P.corner[0], to: [...across, farOf(P, 0)], id: `${what}across` });
  if (upward.length) out.push({ side: sideOf(1), from: P.corner[1], to: [...upward, farOf(P, 1)], id: `${what}up` });
  return out;
}

/** The joist plan: the joists' layer and the beams over it, the walls under in outline, the set-out as running sizes. */
export function ceilingPlan(P: CeilingInfo, scale: number, view: string, bubble: string) {
  const C = P.ceiling, upper = P.members.filter((x) => x.layer === "upper"), beams = P.members.filter((x) => x.layer === "lower");
  const { seen, under } = partUnder(upper.flatMap((x) => planEdges(P, x.index)), beams.map((x) => x.box));
  const wallLines = C.walls.flatMap((w) => rectSegs(w.box[0], w.box[1], w.box[2], w.box[3])).filter((s) => !onOutline(P, s));
  const markers: PlanSpec["markers"] = [];
  const bb = P.frame;
  for (const which of ["A", "B"] as const) {
    const cut = ceilingCut(P, which);
    if (!cut) continue;
    const off = 5 * scale, i = cut.axis;
    const p = (h: number): P2 => (i === 0 ? [h, cut.at] : [cut.at, h]);
    markers.push({ letter: which, a: p(bb[i] - off), b: p(bb[i + 2] + off), dir: i === 0 ? [0, 1] : [-1, 0] });
  }
  // each inside wall's name in a clear spot beside it (the joins over it are said under the title)
  const pad = 16 * scale, inner = C.walls.filter((w) => w.inner);
  const wallNames = inner.map((w) => ({ box: (w.way === 0 ? [w.box[0], w.box[3] + 2 * scale, w.box[2], w.box[3] + pad] : [w.box[2] + 2 * scale, w.box[1], w.box[2] + pad, w.box[3]]) as Box, s: w.tag.toUpperCase(), must: true }));
  const n = upper.filter((x) => isJoist(x.name)).length, names = [...new Set(inner.map((w) => w.tag.toUpperCase()))];
  const sub = [
    `${n} JOISTS${beams.length ? ` AND ${beams.length} ${beams.length === 1 ? "BEAM" : "BEAMS"} OVER THEM` : ""}, THE WALLS UNDER THEM DASHED${names.length ? ` (${words(names)}: ${names.length === 1 ? "AN INSIDE WALL" : "INSIDE WALLS"})` : ""}`,
    ...C.joins.map((j) => (j.kind === "lap" ? `${j.runs} ${j.runs === 1 ? "RUN" : "RUNS"} LAPPED ${mm(j.lap)} OVER WALL ${j.wall.toUpperCase()}` : `${j.runs} ${j.runs === 1 ? "RUN" : "RUNS"} BUTTED OVER WALL ${j.wall.toUpperCase()}`)),
  ].join("\n");
  return planView(P, scale, {
    view, bubble, title: `${P.tag} CEILING JOIST PLAN`, sub, solid: [...seen, ...beams.flatMap((x) => planEdges(P, x.index))], under: [...under, ...wallLines], centres: ring(P.outline),
    dims: outlineChains(P, `${P.tag}-joists`), running: runningOf(P, ceilingLines(P, 1), ceilingLines(P, 0)), marks: [...upper, ...beams], markers,
    labels: [...P.openings.map((o) => ({ box: o.box, s: o.tag, bold: true, must: true })), ...wallNames],
  });
}

/** The batten plan: every batten seen from above, the joists over them as chain lines, each row's centre a running size. */
export function battenPlan(P: CeilingInfo, scale: number, view: string, bubble: string, sized: boolean) {
  const C = P.cover!, rows = P.ceiling.rows;
  const joists = P.members.filter((x) => x.layer === "upper" && isJoist(x.name) && (x.way === 0 || x.way === 1));
  const lines = joists.map((x): [P2, P2] => (x.way === 0 ? [[x.box[0], mid(x.box, 1)], [x.box[2], mid(x.box, 1)]] : [[mid(x.box, 0), x.box[1]], [mid(x.box, 0), x.box[3]]]));
  const partsOf = C.pieces.flatMap((p) => (p.index === undefined ? [] : [P.members[p.index]]));
  const marks = new Set(partsOf.map((x) => x.mark)).size <= 8 ? partsOf : [];
  const at = (way: 0 | 1) => uniq(rows.filter((q) => q.way === way).map((q) => q.at));
  const widths = uniq(C.pieces.map((p) => p.width));
  // rows too close to draw each at this scale (under a millimetre and a half apart on the sheet): each lot of rows
  // that follow one another at their usual centres is one outlined area, its rows counted in it
  const gaps = ([0, 1] as const).flatMap((w) => at(w).slice(1).map((v, i) => v - at(w)[i])), usual = gaps.length ? Math.min(...gaps) : Infinity;
  const dense = !sized && usual / scale < 1.5;
  const areas: { box: Box; n: number; way: 0 | 1 }[] = [];
  if (dense) for (const w of [0, 1] as const) {
    const rs = at(w);
    for (let i = 0; i < rs.length; ) {
      let j = i;
      while (j + 1 < rs.length && rs[j + 1] - rs[j] < usual * 1.5) j++;
      const ps = C.pieces.filter((p) => (p.box[2] - p.box[0] >= p.box[3] - p.box[1] ? 0 : 1) === w && mid(p.box, 1 - w) > rs[i] - 0.05 && mid(p.box, 1 - w) < rs[j] + 0.05);
      areas.push({ box: boxOf(ps.flatMap((p) => [[p.box[0], p.box[1]], [p.box[2], p.box[3]]] as P2[])), n: j - i + 1, way: w });
      i = j + 1;
    }
  }
  const sub = [
    `${rows.length} ROWS OF ${widths.map(mm).join(" AND ")} WIDE BATTENS UNDER THE JOISTS, ${C.pieces.length} PIECES`,
    ...(C.modelled ? [] : ["THE BATTENS ARE COUNTED, NOT PARTS OF THE 3D MODEL"]),
    ...(dense ? ["THE ROWS ARE TOO CLOSE TO DRAW EACH AT THIS SCALE: EACH AREA OF THEM IS OUTLINED (THE JOISTS' LINES LEFT OFF), THEIR CENTRES ARE IN THE TABLE"] : sized ? [] : ["THE ROWS ARE TOO CLOSE TO WRITE A SIZE AT EACH: THEIR CENTRES ARE IN THE TABLE"]),
  ].flatMap((x) => wrap(x, TH.note, 150)).join("\n");
  return planView(P, scale, {
    view, bubble, title: `${P.tag} BATTEN PLAN`, sub, solid: dense ? areas.flatMap((q) => rectSegs(q.box[0], q.box[1], q.box[2], q.box[3])) : C.pieces.flatMap((p) => p.edges), under: [], centres: [...ring(P.outline), ...(dense ? [] : lines), ...P.openings.flatMap((o) => rectSegs(o.box[0], o.box[1], o.box[2], o.box[3]))],
    dims: outlineChains({ ...P, openings: [] }, `${P.tag}-battens`), running: sized ? runningOf(P, at(1), at(0), "rows-") : [], marks: dense ? [] : marks,
    labels: [...P.openings.map((o) => ({ box: o.box, s: o.tag, bold: true })), ...areas.map((q) => ({ box: q.box, s: `${q.n} ROWS OF BATTENS RUNNING ${q.way === 0 ? "ACROSS" : "UP"} THE SHEET`, must: true }))],
  });
}

/** Numbers in order as words: runs at even centres said as such ("35, 450 TO 3600 AT 450 CENTRES (8), 3965"). */
export function evenRuns(xs: number[]): string {
  const s = uniq(xs), out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i + 1;
    if (j < s.length) {
      const d = s[j] - s[i];
      while (j + 1 < s.length && Math.abs(s[j + 1] - s[j] - d) < 0.06) j++;
      if (j - i >= 2) {
        out.push(`${mm(s[i])} TO ${mm(s[j])} AT ${mm(d)} CENTRES (${j - i + 1})`);
        i = j + 1;
        continue;
      }
    }
    out.push(mm(s[i]));
    i++;
  }
  return out.join(", ");
}

/* ---------------- sections ---------------- */

/** A wall's plate where a section meets it: its top line and its two faces, a little way down. */
function wallSegs(C: CeilingOwn, axis: 0 | 1, at: number, h0: number, h1: number): [P2, P2][] {
  const o = 1 - axis, z = C.under, out: [P2, P2][] = [];
  for (const w of C.walls) {
    if (w.box[o] > at + 0.05 || w.box[o + 2] < at - 0.05) continue;
    const a = Math.max(w.box[axis], h0), c = Math.min(w.box[axis + 2], h1);
    if (c - a < 0.05) continue;
    out.push([[a, z], [c, z]]);
    if (a === w.box[axis]) out.push([[a, z - WALL_DROP], [a, z]]);
    if (c === w.box[axis + 2]) out.push([[c, z - WALL_DROP], [c, z]]);
  }
  return out;
}

/**
 * Section A is cut along a joist (a run with a join where there is one, nearest the set-out corner, not one against a
 * wall): the walls under it are cut across, and a piece lapped beside it is seen behind. Section B is cut across the
 * joists: along the first beam that lies over them, else through the first opening, else over the wall the joists'
 * ends sit on at the set-out corner. Only what the cut passes through is drawn.
 */
export function ceilingCut(P: CeilingInfo, which: "A" | "B"): Cut | null {
  P.cuts ??= {};
  if (which in P.cuts) return P.cuts[which] ?? null;
  const C = P.ceiling, a = P.bearerWay, c = (1 - a) as 0 | 1, f = P.frame;
  let axis: 0 | 1, at: number, main: PMember[], extra: PMember[] = [];
  if (which === "A") {
    const runs = C.runs.filter((ms) => ms[0].way === c && ms.some((x) => /^ceiling joist$/i.test(x.name)));
    if (!runs.length) return (P.cuts.A = null);
    const len = (ms: PMember[]) => Math.max(...ms.map((x) => x.box[c + 2])) - Math.min(...ms.map((x) => x.box[c]));
    const edge = (ms: PMember[]) => C.walls.some((w) => w.way === c && ms[0].box[a] < w.box[a + 2] - 0.05 && ms[0].box[a + 2] > w.box[a] + 0.05);
    const far = (ms: PMember[]) => Math.abs(mid(ms[0].box, a) - P.corner[a]);
    const pick = [...runs].sort((p, q) => Number(edge(p)) - Number(edge(q)) || Number(q.length > 1) - Number(p.length > 1) || len(q) - len(p) || far(p) - far(q))[0];
    // (seen looking up the page, or back to the left: the piece cut is the one nearest the viewer, the rest are behind it)
    const order = [...pick].sort((p, q) => (a === 1 ? mid(p.box, a) - mid(q.box, a) : mid(q.box, a) - mid(p.box, a)));
    at = mid(order[0].box, a);
    axis = c;
    main = pick;
    extra = pick;
  } else {
    const beam = P.members.filter((x) => x.layer === "lower" && x.way === a).sort((p, q) => Math.abs(mid(p.box, c) - P.corner[c]) - Math.abs(mid(q.box, c) - P.corner[c]))[0];
    const hole = P.openings[0];
    // (a wall the joists' ends sit on: one that at least two of them run over the centre line of)
    const over = (w: CeilingWall) => P.members.filter((x) => x.layer === "upper" && x.way === c && x.box[c] < mid(w.box, c) - 0.05 && x.box[c + 2] > mid(w.box, c) + 0.05 && x.box[a + 2] > w.box[a] && x.box[a] < w.box[a + 2]).length;
    const wall = C.walls.filter((w) => w.way === a && over(w) > 1).sort((p, q) => Number(p.inner) - Number(q.inner) || Math.abs(mid(p.box, c) - P.corner[c]) - Math.abs(mid(q.box, c) - P.corner[c]))[0];
    at = beam ? mid(beam.box, c) : hole ? mid(hole.box, c) : wall ? mid(wall.box, c) : mid(f, c);
    axis = a;
    main = beam ? [beam] : [];
    // (through an opening: its trimmer beyond the cut is seen between the trimming joists)
    if (!beam && hole) extra = P.members.filter((x) => x.layer === "upper" && x.way === a && x.box[a] > hole.box[a] - 0.05 && x.box[a + 2] < hole.box[a + 2] + 0.05 && (c === 1 ? Math.abs(x.box[c] - hole.box[c + 2]) < 0.05 : Math.abs(x.box[c + 2] - hole.box[c]) < 0.05));
  }
  const o = 1 - axis;
  const through = P.members.filter((x) => x.box[o] < at - 0.05 && x.box[o + 2] > at + 0.05);
  const shown = [...new Set([...through, ...extra])];
  if (!shown.length) return (P.cuts[which] = null);
  if (!main.length) main = through.filter((x) => x.layer === "upper" && x.way !== axis);
  // (section A: pieces butted end to end on the joist's line are cut with it, and sized with it)
  if (which === "A") main = [...main, ...through.filter((x) => x.layer === "upper" && x.way === axis && isJoist(x.name) && !main.includes(x))];
  const keep = new Set(shown.map((x) => x.index));
  const sub: BuiltModel = { ...P.built, parts: P.built.parts.map((p, i) => (keep.has(i) ? p : { ...p, polys: [] })) };
  const dotz = (d: V3) => d[0] * P.zero[0] + d[1] * P.zero[1];
  const n: V3 = o === 1 ? [-P.up[0], -P.up[1], 0] : [P.right[0], P.right[1], 0];
  const raw = drawSection(sub, { n, w: o === 1 ? -(at + dotz(P.up)) : at + dotz(P.right) }, [0, 0, 1]);
  const off = o === 1 ? dotz(P.right) : dotz(P.up);
  const sh = (p: P2): P2 => [p[0] - off, p[1]];
  const pts = raw.chains.flatMap((ch) => ch.pts.map(sh));
  if (!pts.length) return (P.cuts[which] = null);
  const h0 = Math.min(...pts.map((p) => p[0])), h1 = Math.max(...pts.map((p) => p[0])), top = Math.max(...pts.map((p) => p[1]));
  const walls = wallSegs(C, axis, at, h0, h1);
  const low = Math.min(...pts.map((p) => p[1]), ...(walls.length ? [C.under - WALL_DROP] : []));
  // (a piece lapped behind the one cut: its end, hidden behind that one, is dashed, so the lap can be seen)
  const cutOnes = extra.filter((x) => through.includes(x)), ends2 = which === "A" ? extra.filter((x) => !through.includes(x)).flatMap((x) => [x.box[axis], x.box[axis + 2]].filter((e) => cutOnes.some((q) => e > q.box[axis] + 0.05 && e < q.box[axis + 2] - 0.05)).map((e) => ({ pts: [[e, x.z0], [e, x.z1]] as P2[], kind: "hidden" as const, part: x.index }))) : [];
  const lines: ViewLines = { chains: [...raw.chains.map((ch) => ({ ...ch, pts: ch.pts.map(sh) })), ...joinSegments(walls, shown[0].index), ...ends2], arcs: [], hatches: raw.hatches.map((hh) => ({ ...hh, loops: hh.loops.map((l) => l.map(sh)) })), min: [h0, low], max: [h1, top], ms: raw.ms };
  const ends: [number, number] = main.length ? [Math.min(...main.map((x) => x.box[axis])), Math.max(...main.map((x) => x.box[axis + 2]))] : [h0, h1];
  // the centre line of each wall the cut crosses, under the member it runs along
  const centres = uniq(C.walls.filter((w) => w.way !== axis && w.box[o] < at + 0.05 && w.box[o + 2] > at - 0.05).map((w) => mid(w.box, axis))).filter((x) => x > ends[0] - 0.05 && x < ends[1] + 0.05);
  return (P.cuts[which] = { which, axis, at, lines, shown, main, ends, centres, top });
}

/** The levels section A gives, above the top of the wall plates: the top of the joists and of each beam over them. */
export function ceilingLevels(P: CeilingInfo): { v: number; what: string }[] {
  const out: { v: number; what: string }[] = [];
  const joists = P.members.filter((x) => x.layer === "upper" && isJoist(x.name));
  for (const z of uniq(joists.map((x) => x.z1))) out.push({ v: z, what: "TOP OF JOISTS" });
  const by = new Map<number, string[]>();
  for (const x of P.members.filter((q) => q.layer === "lower")) by.set(r1(x.z1), [...new Set([...(by.get(r1(x.z1)) ?? []), `${x.name.toUpperCase()}S`])]);
  for (const [z, names] of [...by].sort((p, q) => p[0] - q[0])) out.push({ v: z, what: `TOP OF ${words(names)}` });
  return out.filter((l, i, all) => all.findIndex((q) => Math.abs(q.v - l.v) < 0.05) === i);
}

const sectionBox = (x: PMember, cut: Cut): Box => [x.box[cut.axis], x.z0, x.box[cut.axis + 2], x.z1];

export function ceilingSection(P: CeilingInfo, which: "A" | "B", scale: number, view: string): { b: Block; missing: number[] } | null {
  const cut = ceilingCut(P, which);
  if (!cut) return null;
  const C = P.ceiling, k = 1 / scale, { lines, ends, centres } = cut, frame = `${P.tag}-${which}`;
  const st = uniq([ends[0], ...centres, ends[1]]);
  const low = lines.min[1];
  const dims: DimSpec[] = [{ side: "below", stations: st, feet: st.map((h) => footAt(lines, "below", h) ?? low), keys: [], keyFn: (p, q) => key(frame, "h", p, q), total: ends[1] - ends[0], tier: 0 }];
  const lv = which === "A" ? ceilingLevels(P).filter((l) => footAt(lines, "right", l.v) !== null) : [];
  const draw = (pl: Placement): Prim[] => centres.map((x) => ({ t: "line" as const, a: toPage(pl, [x, low]), b: toPage(pl, [x, cut.top + 2.5 * scale]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view }));
  const title = `SECTION ${which}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "section", title, hatch: hatchOf(P, cut, scale), draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  if (which === "A") b.dims.push(...levelsRight(b, occ, pl, vm.box[2], lv, (p, q) => key(frame, "lvl", p, q), `${view}.levels`, { from: C.under, name: `TOP OF WALL PLATES ${mm(C.under)} ABOVE THE FLOOR`, footOf: (z) => toPage(pl, [footAt(lines, "right", z) ?? lines.max[0], z])[0] }));
  const pageBox = (q: Box): Box => { const p0 = toPage(pl, [q[0], q[1]]), p1 = toPage(pl, [q[2], q[3]]); return [p0[0], p0[1], p1[0], p1[1]]; };
  const missing = markAll(b, occ, view, cut.shown.map((x) => ({ mark: x.mark, rect: pageBox(sectionBox(x, cut)) })), [mid(vm.box, 0), mid(vm.box, 1)], 1);
  // where two pieces of the joist cut lie beside each other over a wall: how far, said over the lap
  if (which === "A") {
    const ax = cut.axis, o = 1 - ax;
    for (let i = 0; i < cut.main.length; i++) for (let j = i + 1; j < cut.main.length; j++) {
      const p = cut.main[i], q = cut.main[j], lo = Math.max(p.box[ax], q.box[ax]), hi = Math.min(p.box[ax + 2], q.box[ax + 2]);
      // (not two that meet end to end, nor one doubled along the whole of another)
      if (hi - lo < 0.05 || Math.abs(mid(p.box, o) - mid(q.box, o)) < 0.05 || hi - lo > Math.min(p.box[ax + 2] - p.box[ax], q.box[ax + 2] - q.box[ax]) - 0.05) continue;
      const wall = C.walls.find((w) => w.way !== ax && mid(w.box, ax) > lo - 0.05 && mid(w.box, ax) < hi + 0.05 && w.box[o] < cut.at + 0.05 && w.box[o + 2] > cut.at - 0.05);
      const tip = toPage(pl, [(lo + hi) / 2, (p.z0 + p.z1) / 2]), s = `LAPPED ${mm(hi - lo)}${wall && !/^edge\d+$/.test(wall.tag) ? ` OVER ${wall.tag.toUpperCase()}` : ""}`;
      note(b, occ, tip, s, view, [0, 1, 2, 3].flatMap((n) => [[tip[0] + 6, vm.box[3] + 5 + n * 4], [tip[0] - 6, vm.box[3] + 5 + n * 4]] as P2[]));
    }
  }
  const from = Math.abs((which === "A" ? mid(cut.main[0].box, 1 - cut.axis) : cut.at) - P.corner[1 - cut.axis]);
  const beam = cut.main.length === 1 && cut.main[0].layer === "lower" ? cut.main[0] : null;
  const battens = P.cover ? ` THE BATTENS' UNDERSIDE IS ${mm(C.under - P.cover.thick)} ABOVE THE FLOOR.` : "";
  const sub = which === "A"
    ? `ALONG THE JOIST ${mm(from)} FROM THE SET-OUT CORNER (MARK${new Set(cut.main.map((x) => x.mark)).size > 1 ? "S" : ""} ${words([...new Set(cut.main.map((x) => String(x.mark)))])}): THE WALLS UNDER IT ARE CUT ACROSS${cut.main.some((x) => !(x.box[1 - cut.axis] < cut.at - 0.05 && x.box[3 - cut.axis] > cut.at + 0.05)) ? ", A PIECE BEHIND THE ONE CUT ENDS AT THE DASHED LINE" : ""}.${battens}`
    : beam ? `ALONG ${beam.name.toUpperCase()} ${beam.id.toUpperCase()} (MARK ${beam.mark}), ${mm(from)} FROM THE SET-OUT CORNER: THE JOISTS UNDER IT ARE CUT ACROSS`
    : `ACROSS THE JOISTS ${mm(from)} FROM THE SET-OUT CORNER${P.openings.length ? `, THROUGH OPENING ${P.openings[0].tag.toUpperCase()}` : ", OVER THE WALL THEIR ENDS SIT ON"}`;
  titleUnder(b, vm, which, title, scale, undefined, wrap(sub, TH.note, Math.min(150, Math.max(110, vm.box[2] - vm.box[0] - 20))).join("\n"));
  P.views[view] = stations(lines, { across: st, up: [C.under, ...lv.map((l) => l.v)] });
  return { b, missing };
}

/** The set-out end of a section at a larger scale: each member named with its size, the bearing on the wall, the depths. */
export function ceilingDetail(P: CeilingInfo, which: "A" | "B", scale: number, view: string, bubble: string): Block | null {
  const cut = ceilingCut(P, which);
  if (!cut) return null;
  const C = P.ceiling, k = 1 / scale, { lines, ends, axis } = cut, o = 1 - axis, frame = `${P.tag}-${which}-detail`;
  const left = Math.abs(ends[0] - P.corner[axis]) <= Math.abs(ends[1] - P.corner[axis]);
  // the end, nearest the set-out corner, of the member a section along a joist runs along (else of the section): as far
  // as the wall it sits on there and a little past it (or the first two members cut across)
  const e = which === "A" ? (left ? ends[0] : ends[1]) : left ? lines.min[0] : lines.max[0];
  const wallsHere = C.walls.filter((w) => w.way !== axis && w.box[o] < cut.at + 0.05 && w.box[o + 2] > cut.at - 0.05 && Math.abs(mid(w.box, axis) - e) < 600).sort((p, q) => Math.abs(mid(p.box, axis) - e) - Math.abs(mid(q.box, axis) - e));
  const cross = cut.shown.filter((x) => x.way !== axis && x.way !== 2 && x.layer === "upper").sort((p, q) => (left ? p.box[axis] - q.box[axis] : q.box[axis + 2] - p.box[axis + 2]));
  const first: Box | undefined = wallsHere[0]?.box ?? cross[1]?.box ?? cross[0]?.box;
  const reach = 420, most = 1100;
  const far = first ? (left ? first[axis + 2] + reach : first[axis] - reach) : left ? e + 600 : e - 600;
  const out = left ? Math.min(e, wallsHere[0]?.box[axis] ?? e) - 40 : Math.max(e, wallsHere[0]?.box[axis + 2] ?? e) + 40;
  // (section B through an opening: the close-up is of the opening, from its side nearest the set-out corner)
  const hole = which === "B" && !cut.main.some((x) => x.layer === "lower") && P.openings.length ? P.openings[0].box : null;
  // (its window stops short of a member it would only show a sliver of)
  const clear = (h: number, sgn: number) => cross.reduce((v, x) => (x.box[axis] < v - 0.05 && x.box[axis + 2] > v + 0.05 ? (sgn > 0 ? x.box[axis] - 15 : x.box[axis + 2] + 15) : v), h);
  const h0 = hole ? clear(left ? hole[axis] - 200 : Math.max(hole[axis] - 200, hole[axis + 2] - 780), -1) : left ? out : Math.max(e - most, far);
  const h1 = hole ? clear(left ? Math.min(hole[axis + 2] + 200, hole[axis] + 780) : hole[axis + 2] + 200, 1) : left ? Math.min(e + most, far) : out;
  const lowest = Math.min(...cut.shown.map((x) => x.z0), C.under);
  const clip: [number, number, number, number] = [h0, lowest - (hole ? 50 : 180), h1, cut.top + 50];
  const inside = cut.shown.filter((x) => x.box[axis + 2] > clip[0] + 1 && x.box[axis] < clip[2] - 1);
  const seenIn = clipLines(lines, clip), has = (side: "below" | "left" | "right" | "above", s: number) => footAt(seenIn, side, s) !== null;
  const dims: DimSpec[] = [];
  // up the side away from the rest of the section: the depth of each layer there
  const side = left ? "left" : "right";
  const zs = uniq(inside.flatMap((x) => [x.z0, x.z1])).filter((z) => has(side, z));
  if (zs.length > 1) dims.push({ side, stations: zs, keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 });
  // along the bottom: the wall's two faces and the end of what sits on it (the bearing), or the first members cut across
  // (at an opening: the faces of the two members its clear hole is between)
  const wall = hole ? undefined : wallsHere[0];
  const beside = hole ? cross.filter((x) => Math.abs(x.box[axis + 2] - hole[axis]) < 0.05 || Math.abs(x.box[axis] - hole[axis + 2]) < 0.05) : [];
  const hs = uniq([...(wall ? [wall.box[axis], wall.box[axis + 2]] : []), ...(hole ? beside.flatMap((x) => [x.box[axis], x.box[axis + 2]]) : which === "A" ? [left ? ends[0] : ends[1]] : cross.slice(0, 2).flatMap((x) => [x.box[axis], x.box[axis + 2]]))]).filter((h) => h > clip[0] + 1 && h < clip[2] - 1 && has("below", h));
  if (hs.length > 1) dims.push({ side: "below", stations: hs, keys: [], keyFn: (p, q) => key(frame, "h", p, q), partial: true, tier: 0 });
  const title = hole ? `DETAIL AT SECTION ${which}: OPENING ${P.openings[0].tag.toUpperCase()}` : `DETAIL AT SECTION ${which}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title, hatch: hatchOf(P, cut, scale) };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // each different member there named once with its size and its mark: those with nothing over them above the view,
  // the rest in a row down the side the section runs on to; then the wall plate
  const seen = new Set<number>(), named = [...inside].sort((p, q) => q.z1 - p.z1 || (left ? q.box[axis] - p.box[axis] : p.box[axis] - q.box[axis])).filter((x) => !seen.has(x.mark) && !!seen.add(x.mark));
  const covered = (x: PMember) => inside.some((q) => q !== x && q.z0 >= x.z1 - 0.05 && q.box[axis] < x.box[axis + 2] - 0.05 && q.box[axis + 2] > x.box[axis] + 0.05);
  const x0 = left ? vm.box[2] + 6 : vm.box[0] - 6;
  let y = vm.box[3] - 6, up = b.box[3] + 4;
  const say = (tip: P2, s: string, above: boolean) => {
    const beside: P2[] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => [x0, Math.min(y, tip[1] + 6) - n * 3.9] as P2);
    if (above) {
      const over: P2[] = [0, 1, 2, 3].map((n) => [tip[0] + (left ? 2 : -2), up + 4 + n * 4.2] as P2);
      if (note(b, occ, tip, s, view, [...over, ...beside])) up = Math.max(up, b.box[3]);
    } else if (note(b, occ, tip, s, view, beside)) y = Math.min(y, tip[1] + 6) - 9;
  };
  for (const x of named) {
    const pi = P.parts[x.index];
    const hm = Math.min(Math.max(mid(x.box, axis), clip[0] + 30), clip[2] - 30), zm = Math.min(Math.max((x.z0 + x.z1) / 2, clip[1] + 30), clip[3] - 30);
    const tip = toPage(pl, [Math.min(Math.max(hm, x.box[axis] + 2), x.box[axis + 2] - 2), Math.min(Math.max(zm, x.z0 + 2), x.z1 - 2)]);
    say(tip, `${pi.label} ${mm(pi.W)} x ${mm(pi.T)}\nMARK ${x.mark}`, !covered(x));
  }
  if (wall) say(toPage(pl, [Math.min(Math.max(mid(wall.box, axis), clip[0] + 10), clip[2] - 10), C.under - WALL_DROP * 0.6]), `WALL PLATE${/^edge\d+$/.test(wall.tag) ? "" : ` ${wall.tag.toUpperCase()}`}, ${mm(wall.box[axis + 2] - wall.box[axis])} WIDE\n(NOT A PART OF THE MODEL)`, false);
  titleUnder(b, vm, bubble, title, scale);
  P.views[view] = stations(lines, { across: [...inside.flatMap((x) => [x.box[axis], x.box[axis + 2]]), ...(wall ? [wall.box[axis], wall.box[axis + 2]] : [])], up: [C.under, ...inside.flatMap((x) => [x.z0, x.z1])] });
  return b;
}

/* ---------------- the pages ---------------- */

/** A ceiling frame's pages. */
export function ceilingPages(P: CeilingInfo, ctx: RoofCtx): Page[] {
  const pages: Page[] = [], C = P.ceiling, NAME = P.words.NAME;
  const sheet = (kind: string, extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind: `ceiling-${kind}` as FrameSheet["kind"], ceiling: P.tag, ...extra });
  const v = (s: string) => `${P.tag}${s}`;
  const common = [
    `${NAME} ${P.tag}${C.placed ? `, ON THE WALLS OF ${C.placed.toUpperCase()}` : ""}. THE SET-OUT CORNER IS THE ${cornerWords(P)} CORNER OF THE OUTLINE ON THE PLANS (THE SMALL CIRCLES MARKED 0): EVERY RUNNING SIZE STARTS THERE AND ITS LAST ONE IS THE CEILING'S OVERALL SIZE THAT WAY.`,
    "THE WALLS ARE NOT PARTS OF THE MODEL: THEIR PLATES ARE DRAWN IN OUTLINE WHERE THEY WERE GIVEN, THE OUTLINE (THIN CHAIN LINE) IS THEIR OUTSIDE FACE. PART MARKS ARE THE 3D MODEL'S PART NUMBERS. FIXINGS ARE NOT DRAWN. MEMBER SIZES AND SPANS ARE AS GIVEN.",
  ];
  const fail = (what: string): never => { throw new FrameError(`${P.tag}'s ${what} doesn't fit on an A3 sheet even at 1:100. Make it as two ceilings.`); };
  const place = (b: Block, own: string[], title: string): { got: Block; notes: string[] } | null => {
    const { notes, block } = ctx.split(own, [], title);
    const got = firstFit(block.length ? [join([b, ...block], true), join([b, ...block], false)] : [b]);
    return got ? { got, notes } : null;
  };
  // ---- the joist plan, at the largest scale it goes at ----
  const beams = P.members.filter((x) => x.layer === "lower");
  const planOwn = [
    ...common,
    `THE JOISTS${P.openings.length ? ", TRIMMERS" : ""}${beams.length ? " AND THE BEAMS OVER THEM" : ""} SEEN FROM ABOVE; THE WALL PLATES UNDER THEM ARE DASHED${beams.length ? ", AS IS A JOIST WHERE IT PASSES UNDER A BEAM" : ""}. RUNNING SIZES${ceilingLines(P, 1).length ? ` ALONG THE BOTTOM: TO THE CENTRE OF EACH JOIST${beams.some((x) => x.way === 1) ? " AND BEAM" : ""} THAT RUNS UP THE SHEET.` : ""}${ceilingLines(P, 0).length ? ` UP THE RIGHT-HAND SIDE: TO THE CENTRE OF EACH JOIST${beams.some((x) => x.way === 0) ? " AND BEAM" : ""} THAT RUNS ACROSS IT.` : ""} A MARK IS ON EVERY MEMBER WHERE FOUR OR FEWER ARE ALIKE, ELSE ON ONE OF THEM: THE REST OF THAT KIND ARE THE SAME.`,
    ...(C.runs.some((ms) => ms.length > 1) ? ["A JOIST THAT LIES AGAINST THE SIDE OF ANOTHER (LAPPED OVER A WALL, OR DOUBLED) HAS NO RUNNING SIZE OF ITS OWN: THE SIZE IS TO THE FIRST PIECE OF ITS RUN."] : []),
    ...(P.openings.length ? ["AN OPENING'S SIZES ARE TO THE INSIDE FACES OF ITS TRIMMERS AND TRIMMING JOISTS (THE CLEAR HOLE)."] : []),
  ];
  {
    let missing: number[] = [], tight = false, done = false;
    for (const sc of PLATFORM_PLAN_SCALES) {
      const p = ceilingPlan(P, sc, v("P1"), "1");
      if (!fitsArea(p.b)) continue;
      if (p.missing.length) { missing = p.missing; continue; }
      if (crowded(p.b)) { tight = true; continue; }
      const got = place(p.b, planOwn, `${P.tag} JOIST PLAN NOTES`);
      if (!got) continue;
      pages.push({ blocks: [centre(got.got)], subtitle: `${NAME} ${P.tag} JOIST PLAN`, notes: got.notes, legend: [], scale: sc, frame: sheet("plan", { view: v("P1") }) });
      done = true;
      break;
    }
    if (!done) {
      if (missing.length) throw new FrameError(`${P.tag}'s joist plan has no room for ${missing.length === 1 ? `mark ${missing[0]}` : `marks ${missing.join(", ")}`} at a scale that fits an A3 sheet. Make it as two ceilings.`);
      if (tight) throw new FrameError(`${P.tag}'s joist plan has no room to write a running size at each member at a scale that fits an A3 sheet: they are too close together for its length. Make it as two ceilings.`);
      fail("joist plan");
    }
  }
  // ---- the battens: their plan, each row's centre, their lengths ----
  if (P.cover) {
    const B = P.cover, rows = C.rows;
    const rowTable = tableBlock(`${P.tag} BATTEN ROWS`, ["ROWS RUN", "ROWS", "CENTRE OF EACH ROW, FROM THE SET-OUT CORNER"], ([0, 1] as const).filter((w) => rows.some((q) => q.way === w)).map((w) => {
      const at = rows.filter((q) => q.way === w).map((q) => Math.abs(q.at - P.corner[1 - w]));
      return [w === 0 ? "ACROSS THE SHEET" : "UP THE SHEET", String(at.length), evenRuns(at)];
    }), [true, false, true], 150);
    const by = new Map<string, { L: number; W: number; n: number; marks: number[] }>();
    for (const p of B.pieces) {
      const g = by.get(`${r1(p.length)}|${r1(p.width)}`) ?? { L: p.length, W: p.width, n: 0, marks: [] };
      g.n++;
      if (p.index !== undefined && !g.marks.includes(P.members[p.index].mark)) g.marks.push(P.members[p.index].mark);
      by.set(`${r1(p.length)}|${r1(p.width)}`, g);
    }
    const lengths = [...by.values()].sort((p, q) => q.L - p.L);
    // (battens the model only counts are listed with the cutting list, as a floor's counted flooring is)
    const lenTable = B.modelled ? tableBlock(`${P.tag} BATTENS, ${mm(B.thick)} THICK`, ["LENGTH", "WIDTH", "QTY", "MARKS"], lengths.map((g) => [mm(g.L), mm(g.W), String(g.n), g.marks.sort((p, q) => p - q).join(", ")]), [false, false, false, true], 110) : null;
    const own = [
      ...common,
      "THE BATTENS SEEN FROM ABOVE, AS IF THROUGH THE JOISTS: THE THIN CHAIN LINES ARE THE JOISTS' CENTRE LINES AND THE OUTLINE. BATTENS STOP AT THE FACES OF THE WALL PLATES AND AT AN OPENING'S CLEAR HOLE. THE RUNNING SIZES AND THE TABLE GIVE THE CENTRE OF EACH ROW FROM THE SET-OUT CORNER.",
      ...(B.modelled ? [] : ["THE BATTENS ARE COUNTED BY THE MODEL, NOT DRAWN AS PARTS OF IT: THEY HAVE NO PART MARKS AND ARE NOT IN THE CUTTING LIST OR THE SCHEDULE."]),
    ];
    let done = false, missing: number[] = [];
    // (with a size at each row where they can be read; else the rows' centres in the table only)
    for (const sized of [true, false]) {
      for (const sc of PLATFORM_PLAN_SCALES) {
        const p = battenPlan(P, sc, v("P2"), "2", sized);
        if (!fitsArea(p.b)) continue;
        if (p.missing.length) { missing = p.missing; continue; }
        if (sized && crowded(p.b)) continue;
        const { notes, block } = ctx.split(own, [], `${P.tag} BATTEN NOTES`);
        const side = join([rowTable, lenTable, ...block], false, 10);
        const got = firstFit([join([p.b, side], true, 12), join([p.b, join([rowTable, lenTable, ...block], true, 12)], false, 10)]);
        const frame = sheet("cover", { view: v("P2"), setOut: ([0, 1] as const).filter((w) => rows.some((q) => q.way === w)).map((w) => ({ plane: w === 0 ? "across" : "up", centres: rows.filter((q) => q.way === w).map((q) => Math.abs(q.at - P.corner[1 - w])) })) });
        if (got) pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} BATTEN PLAN`, notes, legend: [], scale: sc, frame });
        else {
          const alone = firstFit(block.length ? [join([p.b, ...block], true), join([p.b, ...block], false)] : [p.b]);
          const tables = firstFit([join([rowTable, lenTable], true, 12), join([rowTable, lenTable], false, 10)]);
          if (!alone || !tables) continue;
          pages.push({ blocks: [centre(alone)], subtitle: `${NAME} ${P.tag} BATTEN PLAN`, notes, legend: [], scale: sc, frame });
          pages.push({ blocks: [centre(tables)], subtitle: `${NAME} ${P.tag} BATTEN ROWS`, notes: [...ctx.standing, ...common], legend: [], scale: 1, frame: sheet("cover") });
        }
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) {
      if (missing.length) throw new FrameError(`${P.tag}'s batten plan has no room for ${missing.length === 1 ? `mark ${missing[0]}` : `marks ${missing.join(", ")}`} at a scale that fits an A3 sheet. Make it as two ceilings.`);
      fail("batten plan");
    }
  }
  // ---- the two sections, each with a close-up of its end at the set-out corner ----
  const secOwn = [
    ...common,
    "SECTION A IS CUT ALONG A JOIST AND SECTION B ACROSS THE JOISTS (SEE THE JOIST PLAN). ONLY WHAT EACH CUT PASSES THROUGH IS DRAWN, AND A PIECE LAPPED BESIDE THE JOIST CUT. WHAT IS CUT ACROSS ITS LENGTH IS HATCHED. EACH WALL PLATE IS DRAWN IN OUTLINE TO A LITTLE BELOW ITS TOP.",
    "LEVELS ARE ABOVE THE TOP OF THE WALL PLATES, WHICH IS THE JOISTS' UNDERSIDE: ITS HEIGHT ABOVE THE FLOOR IS WRITTEN BESIDE IT. THE SIZES ALONG THE BOTTOM OF A SECTION ARE BETWEEN THE CENTRE LINES OF THE WALLS UNDER THE MEMBER IT RUNS ALONG, FROM END TO END OF IT.",
  ];
  {
    const letters = ["C", "D"];
    let done = false;
    for (const sc of PLATFORM_SCALES) {
      const sa = ceilingSection(P, "A", sc, v("SA")), sb = ceilingSection(P, "B", sc, v("SB"));
      const main = [sa, sb].flatMap((x) => (x ? [x] : []));
      if (!main.length) { done = true; break; }
      if (main.some((x) => !fitsArea(x.b) || x.missing.length)) continue;
      const A = sa?.b ?? null, B = sb?.b ?? null;
      const det = (dsc: number) => (["A", "B"] as const).map((w, i) => (ceilingCut(P, w) ? ceilingDetail(P, w, dsc, v(`D${w}`), letters[i]) : null));
      const { notes, block } = ctx.split(secOwn, [], `${P.tag} SECTION NOTES`);
      const stack = (bs: (Block | null)[]) => join(bs, false, 10), row = (bs: (Block | null)[]) => join(bs, true, 14);
      let got: Block | null = null;
      for (const dsc of PLATFORM_DETAIL_SCALES) {
        const [da, db] = det(dsc);
        got = firstFit([stack([A, B, row([da, db, ...block])]), stack([row([A, da]), row([B, db]), ...block]), row([stack([A, B, ...block]), stack([da, db])]), stack([A, row([B, da, db]), ...block]), row([stack([A, B]), stack([da, db, ...block])])]);
        if (got) break;
      }
      if (got) pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} SECTIONS`, notes, legend: [], scale: sc, frame: sheet("section", { view: v("SA") }) });
      else {
        const alone = firstFit([stack([A, B, ...block]), row([stack([A, B]), ...block])]);
        if (!alone) continue;
        pages.push({ blocks: [centre(alone)], subtitle: `${NAME} ${P.tag} SECTIONS`, notes, legend: [], scale: sc, frame: sheet("section", { view: v("SA") }) });
        const ds = PLATFORM_DETAIL_SCALES.map((dsc) => firstFit([row(det(dsc)), stack(det(dsc))])).find((x) => x);
        if (ds) pages.push({ blocks: [centre(ds)], subtitle: `${NAME} ${P.tag} SECTION DETAILS`, notes: [...ctx.standing, ...common], legend: [], scale: PLATFORM_DETAIL_SCALES[0], frame: sheet("section") });
      }
      done = true;
      break;
    }
    if (!done) fail("sections");
  }
  // ---- each different joist and beam laid flat, then the lists (on one sheet when there is little of either) ----
  pages.push(...flatWithLists(flatPages(P, ctx, common), listPages(P, ctx, common), ctx, `${NAME} ${P.tag}`));
  return pages;
}
