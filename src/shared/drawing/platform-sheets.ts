// Floor frame and deck drawings: what the two kinds share. A floor frame (floor-sheets.ts) and a deck (deck-sheets.ts)
// are both posts, bearers on them, joists across the bearers and a cover on top, so they are drawn the same way by
// frames.ts, with the frame drawings' title block, notes and checks, from the model's own parts, measured:
//   - the posts and bearers plan: the post (or stump) grid and the bearer lines as running sizes from the set-out
//     corner, each bearer marked, joins said;
//   - the joist plan: the joists' centres as running sizes from the same corner, blocking rows, openings sized, the
//     bearers under them dashed, every different member marked, where sections A and B are cut;
//   - the cover plan (decking boards, flooring sheets or boards): each piece, the joints over the joists as running
//     sizes, the rows in a table;
//   - section A along a bearer line (the joists cut across) with every level above the ground, section B along a joist
//     (the bearers cut across) with the spans between supports, and a close-up of each;
//   - each different member that sits on supports or has a cut at an angle, laid flat, with where it bears;
//   - the cutting list (alike pieces together: section, length, how many), the member schedule, metres by section.
// Every number is measured from the model's solids, or is a counted piece the maker records (a floor's flooring, a big
// deck's boards). Checks: frame-checks.ts (F11 to F14).
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import { type V3, applyDir } from "../model3d/math.js";
import { type ViewLines, drawSection, partEdges } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, FIRST, Occupied, footAt, leaderNote } from "./dims.js";
import { type Box, DASH, type P2, type Prim, TH, W, mm, textBox, wrap } from "./prims.js";
import { type HatchStyle, type Placement, sectionMarker, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, blockH, clipLines, key, placeView, titleUnder } from "./blocks.js";
import { AREA_H, AREA_W, type FrameSheet, FrameError, type Page, centre, firstFit, fitsArea, join, joinSegments, levelsRight, placeMark, runningBelow, tableBlock } from "./frames.js";
import type { RoofCtx, RoofView } from "./roof-sheets.js";
import { layFlat } from "./stair-sheets.js";

export const PLATFORM_SCALES = [10, 20, 25, 50, 100] as const;
export const PLATFORM_PLAN_SCALES = [20, 25, 50, 100] as const;
export const PLATFORM_DETAIL_SCALES = [5, 10] as const;

/** Where a member is in the frame: a post under the bearers, the bearers' layer, the joists' layer, the cover on top. */
export type PLayer = "post" | "lower" | "upper" | "cover";
/** A member as its part measures: its box on the plan, its heights, and the way its length runs there (0 across the
 *  page, 1 up it, 2 plumb, -1 at an angle). */
export type PMember = { index: number; mark: number; id: string; name: string; layer: PLayer; box: Box; z0: number; z1: number; way: 0 | 1 | 2 | -1 };
/** A piece of the cover on the plan: a decking board, a flooring sheet or board. index: its part, when it is one. */
export type CoverPiece = { id: string; row: number; box: Box; edges: [P2, P2][]; length: number; width: number; index?: number };
/**
 * What a kind built on these sheets says of itself where the floor's and the deck's own rules do not hold (a ceiling
 * frame's joists sit on walls that are not parts; a pergola's members are cut to shapes): ceiling-sheets.ts,
 * pergola-sheets.ts. A floor frame and a deck have none.
 */
export type PlatformOwn = {
  /** where a member crosses what carries it, from its end nearest the set-out corner */
  bearings?: (m: PMember) => number[];
  /** the line under a member laid flat that says what its running sizes are to; and the one said when they differ */
  below?: (m: PMember) => string;
  differs?: (m: PMember) => string;
  /** the plan a member's mark is on, for the schedule */
  markedOn?: (m: PMember) => string;
  /** a member's cuts in a few words, for the cutting list */
  ends?: (index: number) => string;
};
export type PlatformInfo = {
  kind: "floor" | "deck" | "ceiling" | "pergola";
  own?: PlatformOwn;
  tag: string;
  built: BuiltModel;
  parts: PartInfo[];
  members: PMember[];
  /** the plan's two ways in the model, and where the plan's zero is there */
  right: V3;
  up: V3;
  zero: V3;
  /** the way the bearers run on the plan; the joists run the other way */
  bearerWay: 0 | 1;
  /** the frame's outline on the plan, its box, and the corner every running size starts from */
  outline: P2[];
  frame: Box;
  corner: P2;
  setOut: "start" | "end";
  /** stumps that are marked points only (no solid in the model) */
  points: P2[];
  /** where bearers are joined over a support */
  joins: P2[];
  openings: { tag: string; box: Box }[];
  cover: { what: string; piece: string; modelled: boolean; thick: number; top: number; pieces: CoverPiece[]; angle: number } | null;
  words: { NAME: string; post: string; posts: string; wall?: string };
  /** what the maker could not do of the owner's own changes, for the drawing tool's answer */
  said: string[];
  /** where each view's sizes may start and end, for check F1 */
  views: Record<string, RoofView>;
  sheets: number[];
  /** worked out once and kept: each part's plan edges, the two sections, each part laid flat */
  segs?: Map<number, [P2, P2][]>;
  cuts?: Partial<Record<"A" | "B", Cut | null>>;
  ends?: Map<number, Ends>;
};

const RAD = Math.PI / 180;
const r1 = (v: number) => Math.round(v * 10) / 10;
const deg = (v: number) => `${r1(v)}°`;
const uniq = (xs: number[], tol = 0.05) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > tol);
const ring = (pts: P2[]): [P2, P2][] => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]);
const boxOf = (pts: P2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const mid = (b: Box, i: number) => (b[i] + b[i + 2]) / 2;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : (xs[0] ?? ""));
const plural = (s: string) => (/(ING|S)$/.test(s) ? s : `${s}S`);
/** A joist by its name (a common, end or trimming joist; not a rim joist, which runs along an edge). */
export const isJoist = (name: string) => /joist$/i.test(name) && !/^rim\b/i.test(name);
export const isBearer = (name: string) => /bearer$/i.test(name);

/** Whether a model's parts are, one for one, the parts its values make now (whatever order a saved solid's values are in). */
export function sameParts(m: ModelPayload, made: ModelPayload): boolean {
  const sorted = (_k: string, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
  const shape = (p: ModelPayload["parts"][number]) => JSON.stringify([p.id, p.stock, p.at ?? [0, 0, 0], p.rot ?? [0, 0, 0], p.cuts ?? []], sorted);
  return m.parts.length === made.parts.length && made.parts.every((p, i) => shape(p) === shape(m.parts[i]));
}

/** A point of the model on the plan. */
export const onPlan = (P: Pick<PlatformInfo, "right" | "up" | "zero">, v: V3): P2 => [(v[0] - P.zero[0]) * P.right[0] + (v[1] - P.zero[1]) * P.right[1], (v[0] - P.zero[0]) * P.up[0] + (v[1] - P.zero[1]) * P.up[1]];

/** The frame as its parts measure, on a plan whose two ways are given: each member's box, heights, layer and way. */
export function platformOf(a: Omit<PlatformInfo, "members" | "frame" | "corner" | "views" | "sheets" | "segs" | "cuts" | "ends" | "own"> & { model: ModelPayload; joistZ: number; coverZ: number; layerOf?: (name: string, way: PMember["way"]) => PLayer }): PlatformInfo {
  const { model, joistZ, coverZ, layerOf, ...rest } = a;
  const members = model.parts.map((p, i): PMember => {
    const bp = a.built.parts[i];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const poly of bp.polys) for (const v of poly.v) {
      const q = onPlan(a, v);
      x0 = Math.min(x0, q[0]);
      y0 = Math.min(y0, q[1]);
      x1 = Math.max(x1, q[0]);
      y1 = Math.max(y1, q[1]);
      z0 = Math.min(z0, v[2]);
      z1 = Math.max(z1, v[2]);
    }
    const g = applyDir(bp.frame, bp.grain === "x" ? [1, 0, 0] : bp.grain === "y" ? [0, 1, 0] : [0, 0, 1]);
    const along = (d: V3) => Math.abs(g[0] * d[0] + g[1] * d[1] + g[2] * d[2]) > 0.999;
    const way = along(a.right) ? 0 : along(a.up) ? 1 : along([0, 0, 1]) ? 2 : -1;
    // (a floor's and a deck's layers are told by height; a kind whose are not says each member's by what it is)
    const layer: PLayer = layerOf ? layerOf(p.name, way) : z0 >= coverZ - 0.05 ? "cover" : z1 > joistZ + 0.05 ? "upper" : way === 2 ? "post" : "lower";
    return { index: i, mark: a.parts[i].mark, id: p.id, name: p.name, layer, box: [x0, y0, x1, y1], z0, z1, way };
  });
  const frame = boxOf(a.outline);
  const corner: P2 = a.bearerWay === 0 ? [a.setOut === "start" ? frame[0] : frame[2], frame[1]] : [frame[0], a.setOut === "start" ? frame[1] : frame[3]];
  return { ...rest, members, frame, corner, views: {}, sheets: [] };
}

/** A part's edges on the plan (seen from above, every edge: its top and bottom lie on each other). */
export function planEdges(P: PlatformInfo, i: number): [P2, P2][] {
  P.segs ??= new Map();
  let got = P.segs.get(i);
  if (!got) {
    got = partEdges(P.built.parts[i].polys, i).edges.map((e) => [onPlan(P, e.a), onPlan(P, e.b)] as [P2, P2]).filter(([p, q]) => Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6);
    P.segs.set(i, got);
  }
  return got;
}
/** Where a size's line can start on an outline: its furthest point toward a side, at a place along the other way. */
export function edgeAt(poly: P2[], at: number, side: "below" | "above" | "left" | "right"): number {
  const i = side === "below" || side === "above" ? 0 : 1, j = 1 - i, vs: number[] = [];
  for (const [a, c] of ring(poly)) if (Math.min(a[i], c[i]) - 0.05 <= at && at <= Math.max(a[i], c[i]) + 0.05) vs.push(a[j], c[j]);
  if (!vs.length) return side === "below" || side === "left" ? Math.min(...poly.map((p) => p[j])) : Math.max(...poly.map((p) => p[j]));
  return side === "below" || side === "left" ? Math.min(...vs) : Math.max(...vs);
}
/** The far side of the frame from the set-out corner, one way: where a running size ends at the overall size. */
export const farOf = (P: PlatformInfo, i: number) => (Math.abs(P.corner[i] - P.frame[i]) < 0.05 ? P.frame[i + 2] : P.frame[i]);
export const cornerWords = (P: PlatformInfo) => `${Math.abs(P.corner[1] - P.frame[1]) < 0.05 ? "BOTTOM" : "TOP"} ${Math.abs(P.corner[0] - P.frame[0]) < 0.05 ? "LEFT" : "RIGHT"}`;

/** What the plans set out, each as places on the plan: post lines along the bearers, bearer lines across them, joist
 *  centres along the bearers, blocking rows across them. */
export function setOutOf(P: PlatformInfo) {
  const a = P.bearerWay, c = 1 - a;
  const posts = P.members.filter((m) => m.layer === "post");
  const bearers = P.members.filter((m) => m.layer === "lower" && m.way === a && isBearer(m.name));
  return {
    cols: uniq([...posts.map((m) => mid(m.box, a)), ...P.points.map((p) => p[a])]),
    rows: uniq([...bearers.map((m) => mid(m.box, c)), ...posts.map((m) => mid(m.box, c)), ...P.points.map((p) => p[c])]),
    joists: uniq(P.members.filter((m) => m.layer === "upper" && m.way === c && isJoist(m.name)).map((m) => mid(m.box, a))),
    blocking: uniq(P.members.filter((m) => m.layer === "upper" && m.way === a && /blocking/i.test(m.name)).map((m) => mid(m.box, c))),
  };
}

/* ---------------- small pieces ---------------- */

export function stations(lines: ViewLines, extra: { across?: number[]; up?: number[] } = {}): RoofView {
  const pts = lines.chains.flatMap((c) => c.pts);
  return { across: [...pts.map((p) => p[0]), ...(extra.across ?? [])], up: [...pts.map((p) => p[1]), ...(extra.up ?? [])] };
}
export function note(b: Block, occ: Occupied, tip: P2, s: string, view: string, prefer: P2[] = []) {
  const n = leaderNote(tip, s, occ, view, prefer);
  if (n) addPrims(b, n.prims);
  return !!n;
}
/** A mark on each different member of a view: on every one where there are four or fewer alike (or as few as "each"
 *  says), else on one of them. */
export function markAll(b: Block, occ: Occupied, view: string, ms: { mark: number; rect: Box; angled?: boolean }[], near: P2, each = 4): number[] {
  const by = new Map<number, Box[]>();
  // (a member lying at an angle: the mark goes to its middle, where its box's middle is on it)
  for (const m of ms) by.set(m.mark, [...(by.get(m.mark) ?? []), m.angled ? [mid(m.rect, 0) - 0.2, mid(m.rect, 1) - 0.1, mid(m.rect, 0) + 0.2, mid(m.rect, 1) + 0.1] : m.rect]);
  const missing: number[] = [];
  for (const [mark, rects] of [...by].sort((p, q) => p[1].length - q[1].length || p[0] - q[0])) {
    let placed = 0;
    for (const group of rects.length <= each ? rects.map((r) => [r]) : [rects]) {
      const got = placeMark(occ, group, mark, view, near);
      if (!got) continue;
      addPrims(b, got.prims);
      b.balloons.push({ mark, at: got.at, view });
      placed++;
    }
    if (!placed) missing.push(mark);
  }
  return missing;
}

/** Writing on writing anywhere in a block (running sizes too close together to be read). */
export function crowded(b: Block) {
  const ts = b.prims.flatMap((p) => (p.t === "text" ? [textBox(p)] : [])).map((x): Box => [x[0] + 0.4, x[1] + 0.4, x[2] - 0.4, x[3] - 0.4]);
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) if (Math.min(ts[i][2], ts[j][2]) - Math.max(ts[i][0], ts[j][0]) > 0.25 && Math.min(ts[i][3], ts[j][3]) - Math.max(ts[i][1], ts[j][1]) > 0.25) return true;
  return false;
}

/* ---------------- a plan ---------------- */

export type Running = { side: "below" | "right"; from: number; to: number[]; id: string };
export type PlanSpec = {
  view: string;
  bubble: string;
  title: string;
  sub?: string;
  /** drawn solid; drawn dashed (what lies under); thin chain lines (the frame's outline, grid lines, joists under a cover) */
  solid: [P2, P2][];
  under: [P2, P2][];
  centres: [P2, P2][];
  dims: DimSpec[];
  running: Running[];
  marks: PMember[];
  markers?: { letter: string; a: P2; b: P2; dir: P2 }[];
  /** words in the middle of a box on the plan when they fit there, else (must) beside it with a leader */
  labels?: { box: Box; s: string; bold?: boolean; must?: boolean }[];
  /** words with a leader to a point: beside the plan on the right or above it where that is free (out), else near it */
  notes?: { at: P2; s: string; out?: boolean }[];
};

export function planView(P: PlatformInfo, scale: number, s: PlanSpec): { b: Block; missing: number[] } {
  const k = 1 / scale, view = s.view;
  const bb = boxOf([...s.solid, ...s.under, ...s.centres].flat());
  const lines: ViewLines = { chains: [...joinSegments(s.solid), ...joinSegments(s.under).map((c) => ({ ...c, kind: "hidden" as const }))], arcs: [], hatches: [], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  const chain = joinSegments(s.centres);
  const draw = (pl: Placement): Prim[] => chain.map((c) => ({ t: "line" as const, a: toPage(pl, c.pts[0]), b: toPage(pl, c.pts[1]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view }));
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims: s.dims, kind: "ga", title: s.title, draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const across: number[] = [], up: number[] = [];
  // running sizes from the set-out corner (the small circle, marked 0): along the bottom, or up the right-hand side
  for (const r of s.running) {
    const keyOf = (p: number, q: number) => key(`${P.tag}-${r.id}`, "run", Math.abs(p - r.from), Math.abs(q - r.from));
    if (r.side === "below") {
      b.dims.push(...runningBelow(b, occ, pl, vm.box[1], r.from, r.to, "0", keyOf, `${view}.${r.id}`, (x) => toPage(pl, [x, edgeAt(P.outline, x, "below")])[1], true));
      across.push(r.from, ...r.to);
    } else {
      b.dims.push(...levelsRight(b, occ, pl, vm.box[2], r.to.map((y) => ({ v: y, what: "" })), keyOf, `${view}.${r.id}`, { from: r.from, name: "0", footOf: (y) => toPage(pl, [edgeAt(P.outline, y, "right"), y])[0] }));
      up.push(r.from, ...r.to);
    }
  }
  // where the sections are cut
  for (const mk of s.markers ?? []) {
    const ps = sectionMarker(toPage(pl, mk.a), toPage(pl, mk.b), mk.dir, mk.letter, view, (bx) => occ.free(bx));
    addPrims(b, ps);
    occ.addPrims(ps);
    b.markers.push({ letter: mk.letter, view });
  }
  const pageBox = (q: Box): Box => { const p0 = toPage(pl, [q[0], q[1]]), p1 = toPage(pl, [q[2], q[3]]); return [p0[0], p0[1], p1[0], p1[1]]; };
  for (const l of s.labels ?? []) {
    const q = pageBox(l.box), c: P2 = [mid(q, 0), mid(q, 1)];
    // (in its middle, else a little off it: a line under a sheet often runs through its middle)
    const tries = [0.5, 0.38, 0.62, 0.26, 0.74].flatMap((fy) => [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8].map((fx) => text([q[0] + (q[2] - q[0]) * fx, q[1] + (q[3] - q[1]) * fy], l.s, TH.note, { anchor: "middle", base: "middle", ...(l.bold ? { bold: true } : {}), layer: "NOTES", role: "label", view })));
    const t = tries.find((x) => { const tb = textBox(x); return tb[0] > q[0] + 0.3 && tb[2] < q[2] - 0.3 && tb[1] > q[1] + 0.3 && tb[3] < q[3] - 0.3 && occ.free(tb); });
    if (t) (addPrims(b, [t]), occ.texts.push(textBox(t)));
    else if (l.must) note(b, occ, c, l.s, view);
  }
  const near: P2 = [mid(vm.box, 0), mid(vm.box, 1)];
  const missing = markAll(b, occ, view, s.marks.map((m) => ({ mark: m.mark, rect: pageBox(m.box), angled: m.way === -1 })), near);
  for (const n of s.notes ?? []) {
    const tip = toPage(pl, n.at);
    note(b, occ, tip, n.s, view, n.out ? [[vm.box[2] + 5, tip[1]], [vm.box[2] + 5, tip[1] + 4], [vm.box[2] + 5, tip[1] - 4], [tip[0], vm.box[3] + 5], [tip[0] + 5, vm.box[3] + 5], [tip[0] - 5, vm.box[3] + 5]] : []);
  }
  titleUnder(b, vm, s.bubble, s.title, scale, undefined, s.sub);
  P.views[view] = stations(lines, { across: [...across, ...chain.flatMap((c) => c.pts.map((p) => p[0]))], up: [...up, ...chain.flatMap((c) => c.pts.map((p) => p[1]))] });
  return { b, missing };
}

const sideOf = (axis: number): "below" | "right" => (axis === 0 ? "below" : "right");
const segs = (P: PlatformInfo, ms: PMember[]) => ms.flatMap((m) => planEdges(P, m.index));

/** The posts and bearers plan: the grid as running sizes from the set-out corner. */
export function supportPlan(P: PlatformInfo, scale: number, view: string, bubble: string) {
  const a = P.bearerWay, c = 1 - a, so = setOutOf(P);
  const posts = P.members.filter((m) => m.layer === "post"), lower = P.members.filter((m) => m.layer === "lower");
  const at = (i: number, v: number, w: number): P2 => (i === 0 ? [v, w] : [w, v]);
  const grid: [P2, P2][] = [];
  // a line through each post line (as far as its posts go, and a little past), and along each bearer line
  const pad = 2.5 * scale;
  for (const x of so.cols) {
    const on = [...posts.filter((m) => Math.abs(mid(m.box, a) - x) < 0.05).map((m) => mid(m.box, c)), ...P.points.filter((p) => Math.abs(p[a] - x) < 0.05).map((p) => p[c])];
    if (on.length) grid.push([at(a, x, Math.max(P.frame[c], Math.min(...on) - pad)), at(a, x, Math.min(P.frame[c + 2], Math.max(...on) + pad))]);
  }
  for (const y of so.rows) {
    const on = lower.filter((m) => m.way === a && Math.abs(mid(m.box, c) - y) < 0.05);
    const ends = on.length ? [Math.min(...on.map((m) => m.box[a])), Math.max(...on.map((m) => m.box[a + 2]))] : [P.frame[a], P.frame[a + 2]];
    grid.push([at(c, y, ends[0]), at(c, y, ends[1])]);
  }
  const running: Running[] = [
    { side: sideOf(a), from: P.corner[a], to: [...so.cols, farOf(P, a)], id: "cols" },
    { side: sideOf(c), from: P.corner[c], to: [...so.rows, farOf(P, c)], id: "rows" },
  ];
  const n = posts.length + P.points.length;
  return planView(P, scale, {
    view, bubble, title: `${P.tag} ${P.words.posts} AND BEARERS PLAN`, solid: segs(P, lower), under: segs(P, posts), centres: [...ring(P.outline), ...grid], dims: [], running, marks: [...lower, ...posts],
    notes: P.joins.map((p) => ({ at: p, s: "JOIN" })),
    sub: `${so.cols.length * so.rows.length === n ? `${so.cols.length} x ${so.rows.length} GRID, ` : ""}${n} ${P.words.posts}${P.points.length ? " (MARKED POINTS)" : ""}`,
  });
}

/** The joist plan: joist centres as running sizes from the set-out corner, blocking rows, openings, the overall sizes. */
export function joistPlan(P: PlatformInfo, scale: number, view: string, bubble: string) {
  const a = P.bearerWay, c = 1 - a, so = setOutOf(P);
  const upper = P.members.filter((m) => m.layer === "upper"), under = P.members.filter((m) => m.layer === "lower" || m.layer === "post");
  const solid = segs(P, upper), bb = boxOf([...solid.flat(), ...P.outline]), f = P.frame;
  const kx = (p: number, q: number) => key(`${P.tag}-joists`, "x", p, q), ky = (p: number, q: number) => key(`${P.tag}-joists`, "y", p, q);
  // along the top and up the left: the frame's steps and its openings, then the overall size (a fascia's face past the frame)
  const chainOf = (i: 0 | 1, side: "above" | "left"): DimSpec[] => {
    const lo = bb[i], hi = bb[i + 2];
    const own = uniq([lo, hi, f[i], f[i + 2], ...P.outline.map((p) => p[i]), ...P.openings.flatMap((o) => [o.box[i], o.box[i + 2]])], 0.5);
    const foot = (v: number) => {
      const o = P.openings.find((q) => Math.abs(q.box[i] - v) < 0.5 || Math.abs(q.box[i + 2] - v) < 0.5);
      if (o) return side === "above" ? o.box[3] : o.box[0];
      return v < f[i] - 0.05 || v > f[i + 2] + 0.05 ? undefined : edgeAt(P.outline, v, side);
    };
    const keyFn = i === 0 ? kx : ky, out: DimSpec[] = [];
    if (own.length > 2) out.push({ side, stations: own, feet: own.map(foot), keys: [], keyFn, total: hi - lo, tier: 0 });
    out.push({ side, stations: [lo, hi], feet: [foot(lo), foot(hi)], keys: [keyFn(lo, hi)], overall: true, total: hi - lo, tier: own.length > 2 ? 1 : 0 });
    return out;
  };
  const running: Running[] = [{ side: sideOf(a), from: P.corner[a], to: [...so.joists, farOf(P, a)], id: "joists" }];
  if (so.blocking.length) running.push({ side: sideOf(c), from: P.corner[c], to: [...so.blocking, farOf(P, c)], id: "blocking" });
  // where the two sections are cut: A along a bearer line, B along a joist
  const markers: PlanSpec["markers"] = [];
  for (const which of ["A", "B"] as const) {
    const cut = cutOf(P, which);
    if (!cut) continue;
    const off = 5 * scale, i = cut.axis;
    const p = (h: number): P2 => (i === 0 ? [h, cut.at] : [cut.at, h]);
    markers.push({ letter: which, a: p(bb[i] - off), b: p(bb[i + 2] + off), dir: i === 0 ? [0, 1] : [-1, 0] });
  }
  return planView(P, scale, {
    view, bubble, title: `${P.tag} JOIST PLAN`, solid, under: segs(P, under), centres: ring(P.outline), dims: [...chainOf(0, "above"), ...chainOf(1, "left")], running, marks: upper, markers,
    labels: P.openings.map((o) => ({ box: o.box, s: o.tag, bold: true, must: true })),
  });
}

/** The rows of the cover, in the maker's order (row 1 first), each with its pieces in order from the set-out end. */
export function coverRows(P: PlatformInfo): { row: number; no: number; width: number; pieces: CoverPiece[] }[] {
  if (!P.cover) return [];
  const a = P.bearerWay, by = new Map<number, CoverPiece[]>();
  for (const p of P.cover.pieces) if (p.row >= 0) by.set(p.row, [...(by.get(p.row) ?? []), p]);
  const from = (p: CoverPiece) => Math.min(Math.abs(p.box[a] - P.corner[a]), Math.abs(p.box[a + 2] - P.corner[a]));
  return [...by].sort((p, q) => p[0] - q[0]).map(([row, ps], i) => ({ row, no: i + 1, width: Math.max(...ps.map((p) => p.width)), pieces: [...ps].sort((p, q) => from(p) - from(q)) }));
}
/** Where pieces of the cover meet end to end in a row: places along the bearers (on joists). */
export function coverJoints(P: PlatformInfo): number[] {
  const a = P.bearerWay, out: number[] = [];
  for (const r of coverRows(P)) {
    const ps = [...r.pieces].sort((p, q) => p.box[a] - q.box[a]);
    for (let i = 1; i < ps.length; i++) {
      const gap = ps[i].box[a] - ps[i - 1].box[a + 2];
      if (gap > -0.05 && gap < 10.5) out.push((ps[i].box[a] + ps[i - 1].box[a + 2]) / 2);
    }
  }
  return uniq(out);
}
/** A cover with more different pieces than this has their marks in its rows table, not on its plan. */
const COVER_MARKS = 8;

/** The cover plan: each board or sheet, the joists under them as centre lines, the joints as running sizes. */
export function coverPlan(P: PlatformInfo, scale: number, view: string, bubble: string) {
  const C = P.cover!, a = P.bearerWay, c = 1 - a, f = P.frame;
  const solid = C.pieces.flatMap((p) => p.edges), cb = boxOf(solid.flat());
  const joists = P.members.filter((m) => m.layer === "upper" && m.way === c && isJoist(m.name));
  const lines: [P2, P2][] = uniq(joists.map((m) => mid(m.box, a))).map((x) => {
    const on = joists.filter((m) => Math.abs(mid(m.box, a) - x) < 0.05), lo = Math.min(...on.map((m) => m.box[c])), hi = Math.max(...on.map((m) => m.box[c + 2]));
    return a === 0 ? [[x, lo], [x, hi]] : [[lo, x], [hi, x]];
  });
  const kx = (p: number, q: number) => key(`${P.tag}-cover`, "x", p, q), ky = (p: number, q: number) => key(`${P.tag}-cover`, "y", p, q);
  const chainOf = (i: 0 | 1, side: "above" | "left"): DimSpec[] => {
    const lo = Math.min(cb[i], f[i]), hi = Math.max(cb[i + 2], f[i + 2]);
    const own = uniq([lo, hi, f[i], f[i + 2]], 0.5);
    const foot = (v: number) => (Math.abs(v - f[i]) < 0.05 || Math.abs(v - f[i + 2]) < 0.05 ? edgeAt(P.outline, v, side) : undefined);
    const keyFn = i === 0 ? kx : ky, out: DimSpec[] = [];
    if (own.length > 2) out.push({ side, stations: own, feet: own.map(foot), keys: [], keyFn, total: hi - lo, tier: 0 });
    out.push({ side, stations: [lo, hi], feet: [foot(lo), foot(hi)], keys: [keyFn(lo, hi)], overall: true, total: hi - lo, tier: own.length > 2 ? 1 : 0 });
    return out;
  };
  const joints = coverJoints(P), rows = coverRows(P);
  const running: Running[] = [{ side: sideOf(a), from: P.corner[a], to: [...joints, farOf(P, a)], id: "joints" }];
  // a few wide rows (sheets): where each row starts, across the joists, as running sizes
  const courses = uniq(C.pieces.flatMap((p) => [p.box[c], p.box[c + 2]]), 0.5).filter((v) => v > f[c] + 0.5 && v < f[c + 2] - 0.5);
  if (!C.angle && rows.length <= 14 && Math.abs(cb[c] - f[c]) < 0.5 && Math.abs(cb[c + 2] - f[c + 2]) < 0.5) running.push({ side: sideOf(c), from: P.corner[c], to: [...courses, farOf(P, c)], id: "courses" });
  const parts = C.pieces.flatMap((p) => (p.index === undefined ? [] : [P.members[p.index]]));
  const marks = new Set(parts.map((m) => m.mark)).size <= COVER_MARKS ? parts : [];
  // a sheet's size written on it, where it has room
  const labels = C.pieces.filter((p) => p.width >= 300).map((p) => ({ box: p.box, s: `${mm(p.length)} x ${mm(p.width)}` }));
  // the first and last rows named, each from a point near the end of one of its pieces that is nearest the plan's edge
  const tipOf = (p: CoverPiece): P2 => (C.angle ? [mid(p.box, 0), mid(p.box, 1)] : a === 0 ? [p.box[2] - Math.min(80, (p.box[2] - p.box[0]) / 4), mid(p.box, 1)] : [mid(p.box, 0), p.box[3] - Math.min(80, (p.box[3] - p.box[1]) / 4)]);
  const endOf = (ps: CoverPiece[]) => [...ps].sort((p, q) => q.box[a + 2] - p.box[a + 2])[0];
  const notes = rows.length > 1 && !labels.length ? [{ at: tipOf(endOf(rows[0].pieces)), s: "ROW 1", out: true }, { at: tipOf(endOf(rows.at(-1)!.pieces)), s: `ROW ${rows.length}`, out: true }] : [];
  const widths = rows.map((r) => r.width), usual = [...widths].sort((p, q) => widths.filter((w) => Math.abs(w - q) < 0.05).length - widths.filter((w) => Math.abs(w - p) < 0.05).length)[0] ?? 0;
  const odd = rows.filter((r) => Math.abs(r.width - usual) > 0.05);
  const gaps = C.angle ? [] : uniq(rows.slice(1).map((r, i) => Math.min(...r.pieces.map((p) => p.box[c])) - Math.max(...rows[i].pieces.map((p) => p.box[c + 2]))).map((g) => Math.abs(g)).filter((g) => g < 60));
  const sub = [
    `${rows.length} ROWS OF ${mm(usual)} WIDE ${plural(C.piece)}${C.angle ? ` AT ${deg(C.angle)} TO THE BEARERS` : ""}${gaps.length === 1 && gaps[0] > 0.05 ? `, A ${mm(gaps[0])} GAP BETWEEN ROWS` : gaps.length > 1 ? `, GAPS BETWEEN ROWS FROM ${mm(gaps[0])} TO ${mm(gaps.at(-1)!)}` : ""}`,
    ...(odd.length ? [`${odd.length > 4 ? `${odd.length} ROWS ARE NOT ${mm(usual)} WIDE: SEE THE TABLE` : odd.map((r) => `ROW ${r.no}: ${mm(r.width)} WIDE`).join(", ")}`] : []),
    ...(C.modelled ? [] : [`THE ${plural(C.piece)} ARE COUNTED, NOT PARTS OF THE 3D MODEL`]),
  ].join("\n");
  return planView(P, scale, { view, bubble, title: `${P.tag} ${C.what} PLAN`, sub, solid, under: [], centres: [...ring(P.outline), ...lines], dims: [...chainOf(0, "above"), ...chainOf(1, "left")], running, marks, labels, notes });
}

/* ---------------- sections ---------------- */

/** Where a section is cut and what it shows: the plan way it runs along, the line it is cut on, its linework. */
export type Cut = { which: "A" | "B"; axis: 0 | 1; at: number; lines: ViewLines; shown: PMember[]; main: PMember[]; ends: [number, number]; centres: number[]; top: number };

/**
 * Section A is cut along a bearer line (the one with the most posts, nearest the set-out corner): the joists over it
 * are cut across. Section B is cut along a full-length joist's centre (the nearest the set-out corner with a row of
 * posts behind it): the bearers under it are cut across. Only what the cut passes through is drawn, and for B the
 * posts just behind it.
 */
export function cutOf(P: PlatformInfo, which: "A" | "B"): Cut | null {
  P.cuts ??= {};
  if (which in P.cuts) return P.cuts[which] ?? null;
  const a = P.bearerWay, c = 1 - a;
  const posts = P.members.filter((m) => m.layer === "post");
  let axis: 0 | 1, at: number, main: PMember[], centres: number[], extra: PMember[] = [];
  if (which === "A") {
    const bearers = P.members.filter((m) => m.layer === "lower" && m.way === a && isBearer(m.name));
    const rows = uniq(bearers.map((m) => mid(m.box, c)));
    if (!rows.length) return (P.cuts.A = null);
    const on = (y: number) => posts.filter((m) => m.box[c] < y - 0.05 && m.box[c + 2] > y + 0.05).length + P.points.filter((p) => Math.abs(p[c] - y) < 0.05).length;
    at = [...rows].sort((p, q) => on(q) - on(p) || Math.abs(p - P.corner[c]) - Math.abs(q - P.corner[c]))[0];
    axis = a as 0 | 1;
    main = bearers.filter((m) => Math.abs(mid(m.box, c) - at) < 0.05);
    centres = uniq([...posts.filter((m) => m.box[c] < at - 0.05 && m.box[c + 2] > at + 0.05).map((m) => mid(m.box, a)), ...P.points.filter((p) => Math.abs(p[c] - at) < 0.05).map((p) => p[a])]);
  } else {
    const joists = P.members.filter((m) => m.layer === "upper" && m.way === c && isJoist(m.name));
    if (!joists.length) return (P.cuts.B = null);
    const len = (m: PMember) => m.box[c + 2] - m.box[c], longest = Math.max(...joists.map(len));
    // (seen looking back along the plan's first way, or on up its second: a row of posts that side is behind the cut)
    const behind = (x: number) => posts.filter((m) => (a === 0 ? mid(m.box, a) <= x + 0.5 : mid(m.box, a) >= x - 0.5));
    const pick = joists.filter((m) => len(m) > longest - 0.5).sort((p, q) => Number(behind(mid(q.box, a)).length > 0) - Number(behind(mid(p.box, a)).length > 0) || Math.abs(mid(p.box, a) - P.corner[a]) - Math.abs(mid(q.box, a) - P.corner[a]))[0];
    at = mid(pick.box, a);
    axis = c as 0 | 1;
    main = [pick];
    const line = behind(at).map((m) => mid(m.box, a)).sort((p, q) => Math.abs(p - at) - Math.abs(q - at))[0];
    extra = line === undefined ? [] : posts.filter((m) => Math.abs(mid(m.box, a) - line) < 0.05 && m.box[c + 2] > pick.box[c] - 0.05 && m.box[c] < pick.box[c + 2] + 0.05);
    centres = [];
  }
  const o = 1 - axis; // the plan way the cut is square to
  const through = P.members.filter((m) => m.box[o] < at - 0.05 && m.box[o + 2] > at + 0.05);
  const shown = [...new Set([...through, ...extra])];
  if (which === "B") centres = uniq(through.filter((m) => m.layer === "lower" && m.way === a).map((m) => mid(m.box, axis)));
  const keep = new Set(shown.map((m) => m.index));
  const sub: BuiltModel = { ...P.built, parts: P.built.parts.map((p, i) => (keep.has(i) ? p : { ...p, polys: [] })) };
  const dotz = (d: V3) => d[0] * P.zero[0] + d[1] * P.zero[1];
  // (cut on a line across the page: seen looking up the page; on a line up the page: seen looking back to the left)
  const n: V3 = o === 1 ? [-P.up[0], -P.up[1], 0] : [P.right[0], P.right[1], 0];
  const raw = drawSection(sub, { n, w: o === 1 ? -(at + dotz(P.up)) : at + dotz(P.right) }, [0, 0, 1]);
  const off = o === 1 ? dotz(P.right) : dotz(P.up);
  const sh = (p: P2): P2 => [p[0] - off, p[1]];
  const pts = raw.chains.flatMap((ch) => ch.pts.map(sh));
  if (!pts.length) return (P.cuts[which] = null);
  const h0 = Math.min(...pts.map((p) => p[0])), h1 = Math.max(...pts.map((p) => p[0])), top = Math.max(...pts.map((p) => p[1]));
  // the ground's line under it
  const lines: ViewLines = { chains: [...raw.chains.map((ch) => ({ ...ch, pts: ch.pts.map(sh) })), { pts: [[h0, 0], [h1, 0]], kind: "visible", part: shown[0].index }], arcs: [], hatches: raw.hatches.map((hh) => ({ ...hh, loops: hh.loops.map((l) => l.map(sh)) })), min: [h0, 0], max: [h1, top], ms: raw.ms };
  const ends: [number, number] = [Math.min(...main.map((m) => m.box[axis])), Math.max(...main.map((m) => m.box[axis + 2]))];
  return (P.cuts[which] = { which, axis, at, lines, shown, main, ends, centres: centres.filter((x) => x > ends[0] - 0.05 && x < ends[1] + 0.05), top });
}

/** Every level of the frame above the ground: the top of each layer's members, lowest first. */
export function levelsOf(P: PlatformInfo): { v: number; what: string }[] {
  const ms = P.members, out: { v: number; what: string }[] = [];
  const add = (layer: PLayer, name: (ns: string[]) => string) => {
    const by = new Map<number, string[]>();
    for (const m of ms.filter((x) => x.layer === layer)) by.set(r1(m.z1), [...(by.get(r1(m.z1)) ?? []), m.name.toUpperCase()]);
    for (const [z, names] of [...by].sort((p, q) => p[0] - q[0])) out.push({ v: z, what: `TOP OF ${name(names)}` });
  };
  const most = (ns: string[]) => plural([...new Set(ns)].sort((p, q) => ns.filter((x) => x === q).length - ns.filter((x) => x === p).length)[0]);
  add("post", () => P.words.posts);
  if (P.points.length && !ms.some((m) => m.layer === "post")) {
    const under = Math.min(...ms.filter((m) => m.layer === "lower").map((m) => m.z0));
    if (Number.isFinite(under)) out.push({ v: under, what: `TOP OF ${P.words.posts} (UNDERSIDE OF BEARERS)` });
  }
  add("lower", (ns) => (ns.some((x) => isBearer(x)) ? "BEARERS" : most(ns)));
  add("upper", (ns) => (ns.some((x) => isJoist(x)) ? "JOISTS" : most(ns)));
  if (P.cover) out.push({ v: P.cover.top, what: P.kind === "floor" ? `FINISHED FLOOR (${mm(P.cover.thick)} ${P.cover.what}${P.cover.modelled ? "" : ", NOT IN THE MODEL"})` : `TOP OF ${P.cover.what}${P.cover.modelled ? "" : " (COUNTED, NOT IN THE MODEL)"}` });
  return out.filter((l, i, all) => all.findIndex((q) => Math.abs(q.v - l.v) < 0.05) === i);
}

const HATCH = (scale: number): HatchStyle => ({ angle: 45, gap: scale <= 10 ? 1.6 : 0.9 });
/** What is cut across its length is hatched; what is cut along it is left clear. */
export const hatchOf = (P: PlatformInfo, cut: Cut, scale: number) => (part: number) => {
  const m = P.members[part];
  return m && m.way !== cut.axis && m.way !== 2 ? HATCH(scale) : null;
};
const sectionBox = (m: PMember, cut: Cut): Box => [m.box[cut.axis], m.z0, m.box[cut.axis + 2], m.z1];

export function sectionView(P: PlatformInfo, which: "A" | "B", scale: number, view: string): { b: Block; missing: number[] } | null {
  const cut = cutOf(P, which);
  if (!cut) return null;
  const k = 1 / scale, { lines, ends, centres } = cut, frame = `${P.tag}-${which}`;
  // along the bottom: from end to end of the member the section runs along, to the centre of each support under it
  const st = uniq([ends[0], ...centres, ends[1]]);
  const dims: DimSpec[] = [{ side: "below", stations: st, feet: st.map(() => 0), keys: [], keyFn: (p, q) => key(frame, "h", p, q), total: ends[1] - ends[0], tier: 0 }];
  // (A carries the levels: each one starts on the linework there, or on the cover's line when the cut misses the cover)
  const all = which === "A" ? levelsOf(P) : [];
  const off = P.cover && footAt(lines, "right", P.cover.top) === null ? P.cover.top : null;
  const lv = all.filter((l) => footAt(lines, "right", l.v) !== null || (off !== null && Math.abs(l.v - off) < 0.05));
  const draw = (pl: Placement): Prim[] => [
    ...centres.map((x) => ({ t: "line" as const, a: toPage(pl, [x, 0]), b: toPage(pl, [x, cut.top + 2.5 * scale]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view })),
    ...(which === "A" && off !== null ? [{ t: "line" as const, a: toPage(pl, [lines.min[0], off]), b: toPage(pl, [lines.max[0], off]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view }] : []),
  ];
  const title = `SECTION ${which}`;
  const top = which === "A" && off !== null ? Math.max(lines.max[1], off) : lines.max[1];
  const v: ViewBuild = { id: view, lines, min: lines.min, max: [lines.max[0], top], scale, dims, kind: "section", title, hatch: hatchOf(P, cut, scale), draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  if (which === "A") {
    b.dims.push(...levelsRight(b, occ, pl, vm.box[2], lv, (p, q) => key(frame, "lvl", p, q), `${view}.levels`, { name: "GROUND", footOf: (z) => toPage(pl, [Math.abs(z) < 0.05 || (off !== null && Math.abs(z - off) < 0.05) ? lines.max[0] : (footAt(lines, "right", z) ?? lines.max[0]), z])[0] }));
  }
  const pageBox = (q: Box): Box => { const p0 = toPage(pl, [q[0], q[1]]), p1 = toPage(pl, [q[2], q[3]]); return [p0[0], p0[1], p1[0], p1[1]]; };
  const missing = markAll(b, occ, view, cut.shown.map((m) => ({ mark: m.mark, rect: pageBox(sectionBox(m, cut)) })), [mid(vm.box, 0), mid(vm.box, 1)]);
  const from = Math.abs(cut.at - P.corner[1 - cut.axis]);
  const sub = which === "A"
    ? `ALONG THE BEARER LINE ${mm(from)} FROM THE SET-OUT CORNER: THE JOISTS ARE CUT ACROSS`
    : `ALONG THE JOIST ${mm(from)} FROM THE SET-OUT CORNER (MARK ${cut.main[0].mark}): THE BEARERS ARE CUT ACROSS`;
  titleUnder(b, vm, which, title, scale, undefined, wrap(sub, TH.note, Math.max(110, vm.box[2] - vm.box[0] - 20)).join("\n"));
  P.views[view] = stations(lines, { across: st, up: [0, ...lv.map((l) => l.v)] });
  return { b, missing };
}

/** One end of a section at a larger scale: each member there named with its size, the depths (A) or the bearing (B). */
export function sectionDetail(P: PlatformInfo, which: "A" | "B", scale: number, view: string, bubble: string): Block | null {
  const cut = cutOf(P, which);
  if (!cut) return null;
  const k = 1 / scale, { lines, ends, axis } = cut, frame = `${P.tag}-${which}-detail`;
  // the end nearest the set-out corner, as far as the first support and a little past it
  const left = Math.abs(ends[0] - P.corner[axis]) <= Math.abs(ends[1] - P.corner[axis]);
  // (for B: whatever the joist sits on or butts into there, a bearer, a rim or a ledger)
  const sup = cut.shown.filter((m) => (which === "A" ? m.layer === "post" : (m.layer === "lower" || m.layer === "upper") && m.way !== axis) && m.box[axis + 2] > ends[0] - 0.05 && m.box[axis] < ends[1] + 0.05).sort((p, q) => (left ? p.box[axis] - q.box[axis] : q.box[axis + 2] - p.box[axis + 2]));
  const first = sup[0] ?? cut.main[0];
  const reach = which === "A" ? 520 : 380, most = 1100;
  const h0 = left ? lines.min[0] - 40 : Math.max(lines.max[0] - most, Math.min(lines.max[0] - 200, first.box[axis] - reach)), h1 = left ? Math.min(lines.min[0] + most, Math.max(lines.min[0] + 200, first.box[axis + 2] + reach)) : lines.max[0] + 40;
  const lowest = Math.min(...cut.shown.filter((m) => m.layer !== "post").map((m) => m.z0));
  const z0 = lowest > 340 ? lowest - 180 : -40, z1 = cut.top + 50;
  const clip: [number, number, number, number] = [Math.max(h0, lines.min[0] - 40), z0, Math.min(h1, lines.max[0] + 40), z1];
  const inside = cut.shown.filter((m) => m.box[axis + 2] > clip[0] + 1 && m.box[axis] < clip[2] - 1 && m.z1 > clip[1] + 1);
  const seenIn = clipLines(lines, clip), has = (side: "below" | "left" | "right" | "above", s: number) => footAt(seenIn, side, s) !== null;
  const dims: DimSpec[] = [];
  if (which === "A") {
    // the depth of each layer, up the side away from the rest of the section
    const side = left ? "left" : "right";
    const zs = uniq(inside.flatMap((m) => [m.z0, m.z1])).filter((z) => z > clip[1] + 1 && has(side, z));
    if (zs.length > 1) dims.push({ side, stations: zs, keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 });
  } else {
    // where the first support sits from the outside face, along the bottom
    const hs = uniq([...inside.filter((m) => m.layer !== "cover" && m.layer !== "post" && m.way !== axis).flatMap((m) => [m.box[axis], m.box[axis + 2]]), left ? ends[0] : ends[1]]).filter((h) => h > clip[0] + 1 && h < clip[2] - 1 && has("below", h));
    if (hs.length > 1) dims.push({ side: "below", stations: hs, keys: [], keyFn: (p, q) => key(frame, "h", p, q), partial: true, tier: 0 });
    // the cover's first pieces and the gaps between them, along the top
    const cs = uniq(inside.filter((m) => m.layer === "cover" && m.way !== axis).flatMap((m) => [m.box[axis], m.box[axis + 2]])).filter((h) => h > clip[0] + 1 && h < clip[2] - 1 && has("above", h));
    const few = left ? cs.slice(0, 4) : cs.slice(-4);
    if (few.length > 1) dims.push({ side: "above", stations: few, keys: [], keyFn: (p, q) => key(frame, "c", p, q), partial: true, tier: 0 });
  }
  const title = `DETAIL AT SECTION ${which}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title, hatch: hatchOf(P, cut, scale) };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // each different member there, named once with its size and its mark. Those with nothing over them: above the view,
  // each over its own member; the rest: in a row down the side the section runs on to. So no leader crosses a member.
  const seen = new Set<number>(), named = [...inside].sort((p, q) => q.z1 - p.z1 || (left ? q.box[axis] - p.box[axis] : p.box[axis] - q.box[axis])).filter((m) => !seen.has(m.mark) && !!seen.add(m.mark));
  const covered = (m: PMember) => inside.some((q) => q !== m && q.z0 >= m.z1 - 0.05 && q.box[axis] < m.box[axis + 2] - 0.05 && q.box[axis + 2] > m.box[axis] + 0.05);
  const x = left ? vm.box[2] + 6 : vm.box[0] - 6;
  let y = vm.box[3] - 6, up = b.box[3] + 4;
  for (const m of named) {
    const pi = P.parts[m.index];
    const hm = Math.min(Math.max(mid(m.box, axis), clip[0] + 30), clip[2] - 30), zm = Math.min(Math.max((m.z0 + m.z1) / 2, clip[1] + 30), clip[3] - 30);
    const tip = toPage(pl, [Math.min(Math.max(hm, m.box[axis] + 2), m.box[axis + 2] - 2), Math.min(Math.max(zm, m.z0 + 2), m.z1 - 2)]);
    const s = `${pi.label} ${mm(pi.W)} x ${mm(pi.T)}\nMARK ${m.mark}`;
    const side: P2[] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => [x, Math.min(y, tip[1] + 6) - n * 3.9] as P2);
    if (!covered(m)) {
      const over: P2[] = [0, 1, 2, 3].map((n) => [tip[0] + (left ? 2 : -2), up + 4 + n * 4.2] as P2);
      if (note(b, occ, tip, s, view, [...over, ...side])) up = Math.max(up, b.box[3]);
      continue;
    }
    if (note(b, occ, tip, s, view, side)) y = Math.min(y, tip[1] + 6) - 9;
  }
  titleUnder(b, vm, bubble, title, scale);
  P.views[view] = stations(lines, { across: inside.flatMap((m) => [m.box[axis], m.box[axis + 2]]), up: [0, ...inside.flatMap((m) => [m.z0, m.z1])] });
  return b;
}

/* ---------------- a member laid flat ---------------- */

/** What a member's two ends are cut to, from its own outline laid flat. */
export type Ends = { index: number; lines: ViewLines; L: number; D: number; face: "side" | "edge"; left: number; right: number; shaped: boolean; square: boolean; top: number[]; under: number[]; words: string };
export function endsOf(P: PlatformInfo, index: number): Ends {
  P.ends ??= new Map();
  const kept = P.ends.get(index);
  if (kept) return kept;
  const { lines, L, D, face } = layFlat(P.parts, [index], 0.5, "either");
  const pts = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const at = (v: number) => uniq(pts.filter((p) => Math.abs(p[1] - v) < 0.05).map((p) => p[0]));
  const top = at(D), under = at(0);
  const corners = pts.filter((p, i) => pts.findIndex((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05) === i);
  // (four corners, two on each long edge: a plain or a mitred length; anything else is a shape of its own)
  const shaped = corners.length !== 4 || top.length !== 2 || under.length !== 2;
  const ang = (a: number, c: number) => (Math.abs(a - c) < 0.05 ? 90 : Math.atan2(D, Math.abs(a - c)) / RAD);
  const left = shaped ? 0 : ang(top[0], under[0]), right = shaped ? 0 : ang(top[1], under[1]);
  const square = !shaped && left === 90 && right === 90;
  const one = (v: number) => (v === 90 ? "SQUARE" : `${deg(v)} TO THE EDGE`);
  const across = face === "edge" ? "ACROSS ITS THICKNESS" : "ACROSS ITS WIDTH";
  const said = shaped ? "CUT TO A SHAPE: SEE THE PLAN" : square ? "SQUARE" : Math.abs(left - right) < 0.05 ? `BOTH ${one(left)}, ${across}` : `${one(left)} AND ${one(right)}, ${across}`;
  const got: Ends = { index, lines, L, D, face, left, right, shaped, square, top, under, words: said };
  P.ends.set(index, got);
  return got;
}

/** Where a member sits on what carries it: the centre of each support under it, from its end nearest the set-out corner. */
export function bearingsOf(P: PlatformInfo, m: PMember): number[] {
  if (P.own?.bearings) return P.own.bearings(m);
  if (m.way !== 0 && m.way !== 1) return [];
  const w = m.way, o = 1 - w;
  const under = P.members.filter((s) => s !== m && Math.abs(s.z1 - m.z0) < 0.05 && s.way !== w && s.box[o] < m.box[o + 2] - 0.05 && s.box[o + 2] > m.box[o] + 0.05 && s.box[w] < m.box[w + 2] - 0.05 && s.box[w + 2] > m.box[w] + 0.05);
  const pts = m.layer === "lower" ? P.points.filter((p) => p[o] > m.box[o] - 0.05 && p[o] < m.box[o + 2] + 0.05 && p[w] > m.box[w] - 0.05 && p[w] < m.box[w + 2] + 0.05).map((p) => p[w]) : [];
  const e0 = Math.abs(m.box[w] - P.corner[w]) <= Math.abs(m.box[w + 2] - P.corner[w]) ? m.box[w] : m.box[w + 2];
  return uniq([...under.map((s) => Math.min(Math.max(mid(s.box, w), m.box[w]), m.box[w + 2])), ...pts].map((v) => Math.abs(v - e0)));
}
/** The bearings every member of a lot shares (none when they differ from one to the next). */
const sharedBearings = (P: PlatformInfo, ms: PMember[]) => {
  const all = ms.map((x) => bearingsOf(P, x));
  return { all, alike: all.every((b) => b.length === all[0].length && b.every((v, i) => Math.abs(v - all[0][i]) < 0.06)) };
};

/** One view for members cut alike (they may be more than one mark: the same piece under two names). A member with a
 *  cut at an angle is drawn at a larger scale, its two ends with the plain length between them broken out. */
export function flatView(P: PlatformInfo, ms: PMember[], scale: number, view: string, bubble: string, also: string): Block {
  const m = ms[0], E = endsOf(P, m.index), { lines, L, D } = E, k = 1 / scale, frame = `${P.tag}-${m.mark}`, pi = P.parts[m.index];
  const pts = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const end = Math.max(1.5 * D + 4 * scale, 12 * scale), all0 = lines.chains.flatMap((c) => c.pts);
  const brk = !E.square && L > 110 * scale && L > 2 * end + 30 * scale && all0.every((p) => p[0] <= end - 5 || p[0] >= L - end + 5) ? { u0: end, u1: L - end, gap: 6 } : undefined;
  const footOf = (u: number, low: boolean) => { const vs = pts.filter((p) => Math.abs(p[0] - u) < 0.05).map((p) => p[1]); return vs.length ? (low ? Math.min(...vs) : Math.max(...vs)) : low ? 0 : D; };
  // where it bears, when every one of them bears alike
  const { all, alike } = sharedBearings(P, ms);
  const bears = E.square && alike ? all[0].filter((v) => v > 0.5 && v < L - 0.5) : [];
  const plain = E.top.length === 2 && Math.abs(E.top[0]) < 0.05 && Math.abs(E.top[1] - L) < 0.05;
  const under = uniq([0, ...E.under, L]);
  const levels = uniq(pts.map((p) => p[1])).filter((y) => footAt(lines, "left", y) !== null);
  const dims: DimSpec[] = [
    ...(!plain && E.top.length > 1 ? [{ side: "above" as const, stations: E.top, feet: E.top.map(() => D), keys: [], keyFn: (a: number, c: number) => key(frame, "a", a, c), total: E.top.at(-1)! - E.top[0], tier: 0 }] : []),
    { side: "above", stations: [0, L], feet: [footOf(0, false), footOf(L, false)], keys: [key(frame, "a", 0, L)], overall: true, total: L, tier: !plain && E.top.length > 1 ? 1 : 0 },
    ...(!E.square && under.length > 2 ? [{ side: "below" as const, stations: under, feet: under.map((u) => footOf(u, true)), keys: [], keyFn: (a: number, c: number) => key(frame, "under", a, c), total: L, tier: 0 }] : []),
    // (cut to a shape: each step across it, up the side)
    ...(E.shaped && levels.length > 2 ? [{ side: "left" as const, stations: levels, keys: [], keyFn: (a: number, c: number) => key(frame, "b", a, c), total: D, tier: 0 }] : []),
    { side: "left", stations: [0, D], keys: [key(frame, "b", 0, D)], overall: true, total: D, tier: E.shaped && levels.length > 2 ? 1 : 0 },
  ];
  const marks = [...new Set(ms.map((x) => x.mark))].sort((p, q) => p - q), names = [...new Set(ms.map((x) => P.parts[x.index].label))];
  const title = `${words(names)}, ${ms.length} OFF, MARK${marks.length > 1 ? "S" : ""} ${words(marks.map(String))}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], scale, dims, kind: "part", title, mark: m.mark, ...(marks.length > 1 ? { marks } : {}), ...(brk ? { brk } : {}) };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  if (bears.length) b.dims.push(...runningBelow(b, occ, pl, vm.box[1], 0, [...bears, L], "SET-OUT END", (a, c) => key(frame, "bear", a, c), `${view}.bears`, undefined, true));
  // (a ceiling's or a pergola's member: the end's name goes under its small circle when there was no room beside it)
  if (bears.length && P.own && !b.prims.some((p) => p.t === "text" && p.s === "SET-OUT END")) {
    const t = text([vm.ox - 1.5, vm.box[1] - FIRST - 4.5], "SET-OUT END", TH.note, { anchor: "end", base: "middle", layer: "DIMS", role: "note", view });
    if (occ.free(textBox(t))) {
      addPrims(b, [t]);
      occ.texts.push(textBox(t));
    }
  }
  const carried = m.layer === "lower" ? P.words.posts : m.layer === "cover" ? "JOISTS" : "BEARERS";
  const sub = [
    `${mm(pi.W)} x ${mm(pi.T)}, ${mm(L)} ${E.square ? "LONG, CUT SQUARE AT BOTH ENDS" : E.shaped ? "LONG OVERALL" : "LONG POINT TO LONG POINT"}`,
    ...(also ? [also] : []),
    ...(E.square ? [] : [`SEEN ${E.face === "edge" ? "ON ITS EDGE" : "ON ITS FACE"}. ${E.shaped ? "CUT TO THE SHAPE DRAWN" : `ENDS: ${E.words}`}`]),
    ...(brk ? ["ITS PLAIN MIDDLE IS BROKEN OUT OF THE VIEW"] : []),
    ...(bears.length ? [P.own?.below?.(m) ?? `BELOW: TO THE CENTRE OF EACH OF THE ${carried} IT SITS ON`] : E.square && all.some((x) => x.length) && !alike ? [P.own?.differs?.(m) ?? `WHERE IT SITS ON THE ${carried} DIFFERS FROM ONE TO THE NEXT: SEE THE PLANS`] : []),
  ].flatMap((s) => wrap(s, TH.note, E.square ? 118 : 84)).join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  P.views[view] = stations(lines, { across: [0, L, ...bears], up: [0, D] });
  return b;
}

/* ---------------- tables ---------------- */

/** A table's rows in as many lots as it takes for each to go down a sheet as one table. */
function lots(title: string, head: string[], rows: string[][], cols: boolean[], maxW: number, room = AREA_H - 8): string[][][] {
  const out: string[][][] = [];
  for (let i = 0; i < rows.length; ) {
    let j = i + 1;
    while (j < rows.length && blockH(tableBlock(title, head, rows.slice(i, j + 1), cols, maxW)) <= room) j++;
    out.push(rows.slice(i, j));
    i = j;
  }
  return out.length ? out : [[]];
}
/** Those lots as tables, the later ones named "continued". */
const tables = (title: string, head: string[], rows: string[][], cols: boolean[], maxW: number, room = AREA_H - 8): Block[] => lots(title, head, rows, cols, maxW, room).map((r, i) => tableBlock(i ? `${title}, CONTINUED` : title, head, r, cols, maxW));
/** Numbers in a list as runs: "1-4, 7, 9-12". */
const runs = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b), out: string[] = [];
  for (let i = 0; i < s.length; ) {
    let j = i;
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j > i ? `${s[i]}-${s[j]}` : String(s[i]));
    i = j + 1;
  }
  return out.join(", ");
};
/** Row numbers in a list: runs as above, and every second (third...) one of a long stretch said so. */
const rowList = (ns: number[]) => {
  const s = [...ns].sort((a, b) => a - b), d = s.length > 4 ? s[1] - s[0] : 0;
  return d > 1 && s.every((v, i) => !i || v - s[i - 1] === d) ? `EVERY ${d === 2 ? "2ND" : d === 3 ? "3RD" : `${d}TH`} ROW, ${s[0]} TO ${s.at(-1)}` : runs(s);
};

export type CutGroup = { W: number; T: number; L: number; qty: number; marks: number[]; names: Map<string, number>; ends: string };
/** The cutting list's rows: alike pieces together whatever they are called (one section, one length, the same ends). */
export function cutGroups(P: PlatformInfo): CutGroup[] {
  const out = new Map<string, CutGroup>();
  for (const m of P.members) {
    const pi = P.parts[m.index], first = P.members.find((x) => x.mark === m.mark)!;
    const e = P.own?.ends?.(first.index) ?? endsOf(P, first.index).words, k = `${r1(pi.W)}|${r1(pi.T)}|${r1(pi.L)}|${e}`;
    const g = out.get(k) ?? { W: pi.W, T: pi.T, L: pi.L, qty: 0, marks: [], names: new Map<string, number>(), ends: e };
    g.qty++;
    if (!g.marks.includes(m.mark)) g.marks.push(m.mark);
    g.names.set(pi.label, (g.names.get(pi.label) ?? 0) + 1);
    out.set(k, g);
  }
  return [...out.values()].sort((p, q) => q.W * q.T - p.W * p.T || q.W - p.W || q.L - p.L);
}

/* ---------------- the pages ---------------- */

/** A floor frame's or a deck's pages. */
export function platformPages(P: PlatformInfo, ctx: RoofCtx): Page[] {
  const pages: Page[] = [], K = P.kind, NAME = P.words.NAME;
  const sheet = (kind: string, extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind: `${K}-${kind}` as FrameSheet["kind"], [K]: P.tag, ...extra });
  const v = (s: string) => `${P.tag}${s}`;
  const a = P.bearerWay, so = setOutOf(P);
  const common = [
    `${NAME} ${P.tag}. THE SET-OUT CORNER IS THE ${cornerWords(P)} CORNER OF THE FRAME ON THE PLANS (THE SMALL CIRCLES MARKED 0): EVERY RUNNING SIZE STARTS THERE AND ITS LAST ONE IS THE FRAME'S OVERALL SIZE THAT WAY.${P.words.wall ? ` THE ${P.words.wall} IS ALONG THE BOTTOM OF THE PLANS.` : ""}`,
    "PART MARKS ARE THE 3D MODEL'S PART NUMBERS. FIXINGS, FOOTINGS AND BRACING ARE NOT DRAWN. MEMBER SIZES AND SPANS ARE AS GIVEN.",
  ];
  const place = (b: Block, own: string[], title: string): { got: Block; notes: string[] } | null => {
    const { notes, block } = ctx.split(own, [], title);
    const got = firstFit(block.length ? [join([b, ...block], true), join([b, ...block], false)] : [b]);
    return got ? { got, notes } : null;
  };
  const two = K === "floor" ? "floors" : "decks";
  const fail = (what: string): never => { throw new FrameError(`${P.tag}'s ${what} doesn't fit on an A3 sheet even at 1:100. Make it as two ${two}.`); };
  const cramped = (what: string): never => { throw new FrameError(`${P.tag}'s ${what} has no room to write a running size at each member at a scale that fits an A3 sheet: they are too close together for its length. Make it as two ${two}.`); };
  const unplaced = (what: string, missing: number[]): never => { throw new FrameError(`${P.tag}'s ${what} has no room for ${missing.length === 1 ? `mark ${missing[0]}` : `marks ${missing.join(", ")}`} at a scale that fits an A3 sheet. Make it as two ${two}.`); };

  // ---- the two framing plans: each at the largest scale it goes at ----
  const along = a === 0 ? "ALONG THE BOTTOM" : "UP THE RIGHT-HAND SIDE", across = a === 0 ? "UP THE RIGHT-HAND SIDE" : "ALONG THE BOTTOM";
  const supportOwn = [...common, `${P.words.posts} AND BEARERS SEEN FROM ABOVE; THE ${P.words.posts} ARE UNDER THE BEARERS (DASHED). THE THIN CHAIN LINES ARE THE FRAME'S OUTLINE, THE LINES OF ${P.words.posts} AND THE BEARERS' CENTRE LINES. RUNNING SIZES ${along}: TO THE CENTRE OF EACH LINE OF ${P.words.posts}. ${across}: TO EACH BEARER'S CENTRE LINE.`, ...(P.points.length ? [`THE ${P.words.posts} ARE MARKED POINTS ONLY (WHERE THE CHAIN LINES CROSS): THEY ARE NOT PARTS OF THE MODEL, SO NOT IN THE LISTS.`] : []), ...(P.joins.length ? [`BEARERS ARE JOINED OVER ${P.words.posts} WHERE "JOIN" IS WRITTEN: EACH LENGTH HAS ITS OWN MARK.`] : [])];
  const joistOwn = [...common, `THE JOISTS' LAYER SEEN FROM ABOVE; BEARERS AND ${P.words.posts} UNDER IT ARE DASHED. RUNNING SIZES ${along}: TO THE CENTRE OF EACH JOIST.${so.blocking.length ? ` ${across}: TO THE CENTRE OF EACH ROW OF BLOCKING.` : ""} A MARK IS ON EVERY MEMBER WHERE FOUR OR FEWER ARE ALIKE, ELSE ON ONE OF THEM: THE REST OF THAT KIND ARE THE SAME.`, ...(P.openings.length ? ["AN OPENING'S SIZES ARE TO THE INSIDE FACES OF ITS TRIMMERS AND TRIMMING JOISTS (THE CLEAR HOLE)."] : [])];
  const planPage = (make: (sc: number) => { b: Block; missing: number[] }, own: string[], what: string, view: string) => {
    let missing: number[] = [], tight = false;
    for (const sc of PLATFORM_PLAN_SCALES) {
      const p = make(sc);
      if (!fitsArea(p.b)) continue;
      if (p.missing.length) { missing = p.missing; continue; }
      if (crowded(p.b)) { tight = true; continue; }
      const got = place(p.b, own, `${P.tag} ${what} NOTES`);
      if (!got) continue;
      return void pages.push({ blocks: [centre(got.got)], subtitle: `${NAME} ${P.tag} ${what}`, notes: got.notes, legend: [], scale: sc, frame: sheet("plan", { view }) });
    }
    return missing.length ? unplaced(what.toLowerCase(), missing) : tight ? cramped(what.toLowerCase()) : fail(what.toLowerCase());
  };
  planPage((sc) => supportPlan(P, sc, v("P1"), "1"), supportOwn, `${P.words.posts} AND BEARERS PLAN`, v("P1"));
  planPage((sc) => joistPlan(P, sc, v("P2"), "2"), joistOwn, "JOIST PLAN", v("P2"));

  // ---- the cover: its plan and its rows ----
  if (P.cover) {
    const C = P.cover, rows = coverRows(P), by = new Map<string, { width: number; pieces: CoverPiece[]; nos: number[] }>();
    for (const r of rows) {
      const k = `${r1(r.width)}|${r.pieces.map((p) => r1(p.length)).join("+")}`;
      const g = by.get(k) ?? { width: r.width, pieces: r.pieces, nos: [] };
      g.nos.push(r.no);
      by.set(k, g);
    }
    const markOf = (p: CoverPiece) => (p.index === undefined ? "–" : String(P.members[p.index].mark));
    const border = C.pieces.filter((p) => p.row < 0);
    const runRows = [
      ...[...by.values()].map((g, i) => [String(i + 1), mm(g.width), g.pieces.map((p) => mm(p.length)).join(" + "), ...(C.modelled ? [g.pieces.map(markOf).join(" + ")] : []), String(g.nos.length), rowList(g.nos)]),
      ...(border.length ? [["–", mm(Math.max(...border.map((p) => p.width))), border.map((p) => mm(p.length)).join(", "), ...(C.modelled ? [[...new Set(border.map(markOf))].join(", ")] : []), String(border.length), "THE BORDER"]] : []),
    ];
    const head = ["RUN", "WIDTH", `${plural(C.piece)} IN A ROW, FROM THE SET-OUT END`, ...(C.modelled ? ["MARKS"] : []), "ROWS", "WHICH ROWS"], cols = [false, false, true, ...(C.modelled ? [true] : []), false, true];
    const first = C.angle ? "ROW 1 IS THE SHORT ROW IN A CORNER (SEE THE PLAN), THE ROWS COUNT ON FROM IT" : "ROW 1 IS THE ROW AT THE SET-OUT CORNER";
    const coverOwn = [...common, `THE ${C.what} SEEN FROM ABOVE; THE THIN CHAIN LINES ARE THE JOISTS' CENTRE LINES AND THE FRAME'S OUTLINE. RUNNING SIZES ${along}: TO EACH LINE WHERE ${plural(C.piece)} MEET END TO END (ON A JOIST'S CENTRE), THEN THE FRAME'S FAR FACE. THE TABLE GIVES EVERY ROW: ITS ${plural(C.piece)}' LENGTHS IN ORDER FROM THE SET-OUT END. ${first}.`, ...(C.modelled ? [] : [`THE ${plural(C.piece)} ARE COUNTED BY THE MODEL, NOT DRAWN AS PARTS OF IT: THEY HAVE NO PART MARKS AND ARE LISTED ON THEIR OWN.`]), ...(border.length ? [`THE BORDER ROUND THE EDGE IS THE TABLE'S LAST LINE: ITS ${border.length} PIECES ARE NOT A ROW, AND EACH IS MITRED AT ITS CORNERS.`] : [])];
    let done = false, missing: number[] = [], tight = false;
    for (const sc of PLATFORM_PLAN_SCALES) {
      const p = coverPlan(P, sc, v("P3"), "3");
      if (!fitsArea(p.b)) continue;
      if (p.missing.length) { missing = p.missing; continue; }
      if (crowded(p.b)) { tight = true; continue; }
      const { notes, block } = ctx.split(coverOwn, [], `${P.tag} ${C.what} NOTES`);
      const name = `${P.tag} ${C.what} ROWS`, one = tableBlock(name, head, runRows, cols, 190);
      const got = firstFit([join([p.b, join([one, ...block], false)], true), join([p.b, join([one, ...block], true)], false), join([p.b, one, ...block], false)]);
      const frame = sheet("cover", { view: v("P3") });
      if (got) pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} ${C.what} PLAN`, notes, legend: [], scale: sc, frame });
      else {
        // the plan alone, its rows on the sheets after it (two tables a sheet)
        const alone = firstFit(block.length ? [join([p.b, ...block], true), join([p.b, ...block], false)] : [p.b]);
        if (!alone) continue;
        pages.push({ blocks: [centre(alone)], subtitle: `${NAME} ${P.tag} ${C.what} PLAN`, notes, legend: [], scale: sc, frame });
        const ts = tables(name, head, runRows, cols, (AREA_W - 12) / 2);
        for (let i = 0; i < ts.length; i += 2) pages.push({ blocks: [centre(join(ts.slice(i, i + 2), true, 10))], subtitle: `${NAME} ${P.tag} ${C.what} ROWS${ts.length > 2 ? ` ${i / 2 + 1} OF ${Math.ceil(ts.length / 2)}` : ""}`, notes: [...ctx.standing, ...common], legend: [], scale: 1, frame: sheet("cover") });
      }
      done = true;
      break;
    }
    if (!done) (missing.length ? unplaced(`${C.what.toLowerCase()} plan`, missing) : tight ? cramped(`${C.what.toLowerCase()} plan`) : fail(`${C.what.toLowerCase()} plan`));
  }

  // ---- the two sections, each with a close-up of its end at the set-out corner ----
  const secOwn = [...common, `SECTION A IS CUT ALONG A BEARER'S CENTRE LINE, SECTION B ALONG A JOIST'S (SEE THE JOIST PLAN). ONLY WHAT EACH CUT PASSES THROUGH IS DRAWN, AND FOR B THE ${P.words.posts} JUST BEHIND IT. WHAT IS CUT ACROSS ITS LENGTH IS HATCHED.${P.words.wall ? ` THE ${P.words.wall} IS NOT DRAWN: IN SECTION B IT IS ON THE LEFT.` : ""}`, "LEVELS ARE ABOVE THE GROUND (THE MODEL'S ZERO, TAKEN AS LEVEL). THE SIZES ALONG THE BOTTOM OF A SECTION ARE BETWEEN THE CENTRES OF THE SUPPORTS UNDER THE MEMBER IT RUNS ALONG, FROM END TO END OF IT."];
  {
    const letters = ["C", "D"];
    let done = false;
    for (const sc of PLATFORM_SCALES) {
      const sa = sectionView(P, "A", sc, v("SA")), sb = sectionView(P, "B", sc, v("SB"));
      const main = [sa, sb].flatMap((x) => (x ? [x] : []));
      if (!main.length) { done = true; break; }
      if (main.some((x) => !fitsArea(x.b) || x.missing.length)) continue;
      const A = sa?.b ?? null, B = sb?.b ?? null;
      const det = (dsc: number) => (["A", "B"] as const).map((w, i) => (cutOf(P, w) ? sectionDetail(P, w, dsc, v(`D${w}`), letters[i]) : null));
      const { notes, block } = ctx.split(secOwn, [], `${P.tag} SECTION NOTES`);
      const stack = (bs: (Block | null)[]) => join(bs, false, 10), row = (bs: (Block | null)[]) => join(bs, true, 14);
      let got: Block | null = null;
      for (const dsc of PLATFORM_DETAIL_SCALES) {
        const [da, db] = det(dsc);
        got = firstFit([stack([row([A, da]), row([B, db]), ...block]), row([stack([A, B, ...block]), stack([da, db])]), stack([A, B, row([da, db, ...block])]), stack([A, row([B, da, db]), ...block]), row([stack([A, B]), stack([da, db, ...block])])]);
        if (got) break;
      }
      if (got) pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} SECTIONS`, notes, legend: [], scale: sc, frame: sheet("section", { view: v("SA") }) });
      else {
        // the sections on their sheet, the close-ups on the next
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

  // ---- laid flat: each different member that sits on supports or has a cut at an angle; then the lists ----
  pages.push(...flatPages(P, ctx, common), ...listPages(P, ctx, common));
  return pages;
}

const TWO = { floor: "floors", deck: "decks", ceiling: "ceilings", pergola: "pergolas" } as const;
const sheetOf = (P: PlatformInfo) => (kind: string, extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind: `${P.kind}-${kind}` as FrameSheet["kind"], [P.kind]: P.tag, ...extra });

/** Views onto as few sheets as they go on, in order: down one column, or two, or three (the notes after the first lot). */
export function packViews(views: Block[], extra: Block[]): Block[] | null {
  const got: Block[] = [];
  for (let i = 0; i < views.length; ) {
    let placed = 0;
    for (let n = Math.min(views.length - i, 12); n >= 1 && !placed; n--) {
      const vs = views.slice(i, i + n), more = got.length ? [] : extra;
      const cols = (c: number) => join(Array.from({ length: c }, (_, j) => join([...vs.slice(Math.ceil((j * n) / c), Math.ceil(((j + 1) * n) / c)), ...(j === c - 1 ? more : [])], false, 10)), true, 12);
      const b = firstFit([1, 2, 3].filter((c) => c <= n).map(cols));
      if (b) ((placed = n), got.push(b));
    }
    if (!placed) return null;
    i += placed;
  }
  return got;
}

/** The members laid flat, on their sheets: each different member that sits on supports or has a cut at an angle (alike
 *  ones as one view). */
export function flatPages(P: PlatformInfo, ctx: RoofCtx, common: string[]): Page[] {
  const pages: Page[] = [], NAME = P.words.NAME, sheet = sheetOf(P);
  const v = (s: string) => `${P.tag}${s}`;
  const fail = (what: string): never => { throw new FrameError(`${P.tag}'s ${what} doesn't fit on an A3 sheet even at 1:100. Make it as two ${TWO[P.kind]}.`); };
  const byMark = new Map<number, PMember[]>();
  for (const m of P.members) byMark.set(m.mark, [...(byMark.get(m.mark) ?? []), m]);
  const drawn = [...byMark.values()].filter((ms) => ms[0].layer !== "post" && ms[0].way !== 2 && (!endsOf(P, ms[0].index).square || (ms[0].layer !== "cover" && bearingsOf(P, ms[0]).length > 0)));
  // (two marks that are the same piece cut and carried the same way, a joist and an end joist: one view)
  const alike = new Map<string, PMember[]>();
  for (const ms of drawn) {
    const pi = P.parts[ms[0].index], E = endsOf(P, ms[0].index), sb = sharedBearings(P, ms);
    const k = E.square ? `${ms[0].layer}|${r1(pi.W)}|${r1(pi.T)}|${r1(pi.L)}|${sb.alike ? sb.all[0].map(r1).join(",") : `own ${ms[0].mark}`}` : `mark ${ms[0].mark}`;
    alike.set(k, [...(alike.get(k) ?? []), ...ms]);
  }
  const byName = new Map<string, PMember[][]>();
  for (const ms of alike.values()) byName.set(`${ms[0].layer}|${ms[0].name}`, [...(byName.get(`${ms[0].layer}|${ms[0].name}`) ?? []), ms]);
  const shown: { ms: PMember[]; also: string }[] = [];
  for (const group of byName.values()) {
    const g = [...group].sort((p, q) => P.parts[q[0].index].L - P.parts[p[0].index].L || p[0].mark - q[0].mark);
    // (of more than three lengths cut alike, the longest; one cut to a shape of its own is drawn whatever, up to eight)
    const alike = g.filter((ms) => !endsOf(P, ms[0].index).shaped), odd = g.filter((ms) => endsOf(P, ms[0].index).shaped);
    if (alike.length <= 3) shown.push(...alike.map((ms) => ({ ms, also: "" })));
    else shown.push({ ms: alike[0], also: `THE LONGEST OF ${alike.length} DIFFERENT LENGTHS CUT ALIKE: THE OTHERS ARE IN THE CUTTING LIST` });
    shown.push(...odd.slice(0, 8).map((ms) => ({ ms, also: "" })));
  }
  const order = ["lower", "upper", "cover"];
  shown.sort((p, q) => Number(!endsOf(P, p.ms[0].index).square) - Number(!endsOf(P, q.ms[0].index).square) || order.indexOf(p.ms[0].layer) - order.indexOf(q.ms[0].layer) || P.parts[q.ms[0].index].L - P.parts[p.ms[0].index].L || p.ms[0].mark - q.ms[0].mark);
  if (shown.length) {
    const anyCut = shown.some((q) => !endsOf(P, q.ms[0].index).square), anyPlain = shown.some((q) => endsOf(P, q.ms[0].index).square);
    const flatOwn = [
      ...common,
      `EACH MEMBER DRAWN HERE IS LAID FLAT AS ITS OWN SOLID IS.${anyPlain ? ` "SET-OUT END" IS ITS END NEAREST THE SET-OUT CORNER: THE RUNNING SIZES BELOW IT ARE FROM THAT END TO THE CENTRE OF EACH SUPPORT IT SITS ON, THE LAST ONE ITS LENGTH.` : ""}${anyCut ? " ONE WITH AN END CUT AT AN ANGLE IS DRAWN LARGER, ITS PLAIN MIDDLE BROKEN OUT: ITS OVERALL SIZE IS LONG POINT TO LONG POINT, ITS OTHER SIZES ARE ALONG THE EDGE THEY ARE BESIDE." : ""}`,
      "A MEMBER NOT DRAWN HERE IS A PLAIN LENGTH CUT SQUARE AT BOTH ENDS, OR ONE OF SEVERAL LENGTHS CUT ALIKE WHOSE LONGEST IS DRAWN: THE CUTTING LIST HAS A ROW FOR EVERY ONE.",
    ];
    const letters = "EFGHJKLMNQRTUVWXYZ";
    let laid: Page[] | null = null;
    // a plain length goes whole, at one scale for them all; one cut at an angle goes larger, its middle broken out
    const cutAt = (ms: PMember[]) => !endsOf(P, ms[0].index).square;
    // (as large as its depth and its unbroken length let it go on the sheet)
    const larger = (q: { ms: PMember[]; also: string }) => [...PLATFORM_DETAIL_SCALES, ...PLATFORM_SCALES.filter((x) => x > 10)].find((dsc) => endsOf(P, q.ms[0].index).D / dsc <= 45 && fitsArea(flatView(P, q.ms, dsc, "fit", "X", q.also))) ?? 100;
    const scaleOf = new Map(shown.filter((q) => cutAt(q.ms)).map((q) => [q, larger(q)]));
    delete P.views.fit;
    const { notes, block } = ctx.split(flatOwn, [], `${P.tag} MEMBER NOTES`);
    const pack = packViews;
    const no = new Map(shown.map((q, i) => [q, i]));
    const draw = (q: { ms: PMember[]; also: string }, sc: number) => flatView(P, q.ms, sc, `${v("T")}${no.get(q)! + 1}`, letters[no.get(q)!] ?? String(no.get(q)! + 1), q.also);
    const plain = shown.filter((q) => !cutAt(q.ms)), cut = shown.filter((q) => cutAt(q.ms));
    // the plain lengths at the largest scale that keeps them to two sheets (else at 1:50 or 1:100, on what they take)
    let plainPages: { b: Block; sc: number }[] | null = plain.length ? null : [];
    for (const sc of PLATFORM_SCALES) {
      if (plainPages) break;
      const views = plain.map((q) => draw(q, sc));
      if (views.some((x) => !fitsArea(x))) continue;
      const got = pack(views, block);
      if (got && (got.length <= 2 || sc >= 50)) plainPages = got.map((b) => ({ b, sc }));
    }
    const cutPages = pack(cut.map((q) => draw(q, scaleOf.get(q)!)), plain.length ? [] : block)?.map((b) => ({ b, sc: Math.min(...cut.map((q) => scaleOf.get(q)!)) })) ?? null;
    if (plainPages && cutPages) {
      const all = [...plainPages, ...cutPages];
      laid = all.map((pg, n) => ({ blocks: [centre(pg.b)], subtitle: `${NAME} ${P.tag} MEMBERS LAID FLAT${all.length > 1 ? ` ${n + 1} OF ${all.length}` : ""}`, notes, legend: [], scale: pg.sc, frame: sheet("members") }));
    }
    if (!laid) fail("members laid flat");
    pages.push(...laid!);
  }
  return pages;
}

/**
 * The members laid flat and the lists as one sheet, when each is one sheet and both go on it with their notes in the
 * column (a small frame: a member or two, a short list); else as they are. Not used by a floor frame or a deck.
 */
export function flatWithLists(flat: Page[], lists: Page[], ctx: RoofCtx, name: string): Page[] {
  if (flat.length !== 1 || lists.length !== 1) return [...flat, ...lists];
  // (either sheet with its notes in a block on it, or both lots too long for the column: left as two sheets)
  if (flat[0].notes.length <= ctx.standing.length || lists[0].notes.length <= ctx.standing.length) return [...flat, ...lists];
  const own = [...new Set([...flat[0].notes, ...lists[0].notes])].filter((n) => !ctx.standing.includes(n));
  const { notes, block } = ctx.split(own, [], "NOTES");
  const both = join([flat[0].blocks[0].b, lists[0].blocks[0].b], false, 14), got = firstFit(block.length ? [join([both, ...block], false, 14), join([both, ...block], true, 14)] : [both]);
  return got ? [{ ...lists[0], blocks: [centre(got)], subtitle: `${name} MEMBERS AND CUTTING LIST`, notes, scale: flat[0].scale }] : [...flat, ...lists];
}

/** The cutting list (alike pieces together), the member schedule and the metres of each section, on their sheets. */
export function listPages(P: PlatformInfo, ctx: RoofCtx, common: string[]): Page[] {
  const pages: Page[] = [], NAME = P.words.NAME, sheet = sheetOf(P);
  const groups = cutGroups(P);
  const cutRows = groups.map((g) => [`${mm(g.W)} x ${mm(g.T)}`, mm(g.L), String(g.qty), runs(g.marks), g.ends, [...g.names].map(([n, q]) => (g.names.size > 1 ? `${n} (${q})` : n)).join(", ")]);
  const cutHead = ["SECTION", "LENGTH", "QTY", "MARKS", "ENDS", "MEMBERS"], cutCols = [false, false, false, false, true, true];
  const metres = new Map<string, { m: number; n: number }>();
  for (const g of groups) {
    const k = `${mm(g.W)} x ${mm(g.T)}`, t = metres.get(k) ?? { m: 0, n: 0 };
    t.m += (g.L * g.qty) / 1000;
    t.n += g.qty;
    metres.set(k, t);
  }
  const metreTable = tableBlock(`${P.tag} METRES BY SECTION`, ["SECTION", "METRES", "PIECES"], [...metres].map(([k, t]) => [k, (Math.round(t.m * 100) / 100).toFixed(2), String(t.n)]), [true, false, false]);
  // (a cover the model counts but has no parts for: its pieces, alike ones together)
  const counted = new Map<string, number>();
  if (P.cover && !P.cover.modelled) for (const p of P.cover.pieces) counted.set(`${mm(p.length)} x ${mm(p.width)}`, (counted.get(`${mm(p.length)} x ${mm(p.width)}`) ?? 0) + 1);
  const countedTables = counted.size ? tables(`${P.tag} ${P.cover!.what}, ${mm(P.cover!.thick)} THICK (COUNTED, NOT IN THE 3D MODEL)`, ["LENGTH x WIDTH", "QTY"], [...counted].map(([k, n]) => [k, String(n)]), [true, false], 120, AREA_H - 60) : [];
  const counts = new Map<number, number>();
  for (const m of P.members) counts.set(m.mark, (counts.get(m.mark) ?? 0) + 1);
  const marks = [...counts].sort((p, q) => p[0] - q[0]);
  const where = (mk: number) => { const m = P.members.find((x) => x.mark === mk)!; return P.own?.markedOn?.(m) ?? (m.layer === "cover" ? `${P.cover?.what ?? "COVER"} PLAN` : m.layer === "upper" ? "JOIST PLAN" : `${P.words.posts} AND BEARERS PLAN`); };
  const schedRows = marks.map(([mk, qty]) => { const pi = ctx.firstOf.get(mk)!; return [String(mk), pi.label, `${mm(pi.W)} x ${mm(pi.T)}`, mm(pi.L), String(qty), where(mk)]; });
  const schedHead = ["MARK", "MEMBER", "SECTION", "LENGTH", "QTY", "MARKED ON"], schedCols = [false, true, false, false, false, true];
  const listOwn = [...common, "THE CUTTING LIST: PIECES OF ONE SECTION, LENGTH AND END CUTS ARE ONE ROW, WHATEVER THEY ARE CALLED. LENGTHS ARE FINISHED LENGTHS, LONG POINT TO LONG POINT WHERE AN END IS CUT AT AN ANGLE. SECTIONS ARE WIDTH x THICKNESS. NO ALLOWANCE IS MADE FOR SAW CUTS OR WASTE."];
  const schedOwn = [...common, `THE MEMBER SCHEDULE: A ROW FOR EVERY PART MARK. QTY IS FOR THIS ${NAME}. SECTIONS ARE WIDTH x THICKNESS; LENGTHS ARE FINISHED LENGTHS.`];
  const cutMeta = groups.map((g) => ({ W: g.W, T: g.T, L: g.L, qty: g.qty, marks: g.marks }));
  const schedMeta = (ms: [number, number][]) => ({
    frame: { table: ms.map(([mark, qty]) => ({ mark, qty })), lengths: ms.map(([mark]) => ({ mark, L: ctx.firstOf.get(mark)!.L })) },
    schedule: ms.map(([mark, qty]) => { const pi = ctx.firstOf.get(mark)!; return { mark, qty, T: pi.T, W: pi.W, L: pi.L, material: ctx.spec(pi) }; }),
  });
  // everything on one sheet when it goes: the cutting list over the schedule, the metres (and a counted cover) beside it
  const bothOwn = [...listOwn, schedOwn.at(-1)!];
  const all = (() => {
    const cut = tableBlock(`${P.tag} CUTTING LIST`, cutHead, cutRows, cutCols, AREA_W - 4), sched = tableBlock(`${P.tag} MEMBER SCHEDULE`, schedHead, schedRows, schedCols, 170);
    const { notes, block } = ctx.split(bothOwn, [], `${P.tag} LIST NOTES`);
    const side = join([metreTable, ...countedTables.slice(0, countedTables.length === 1 ? 1 : 0)], false, 10);
    if (countedTables.length > 1) return null;
    const got = firstFit([join([cut, join([sched, side], true, 14), ...block], false, 12), join([join([cut, sched], false, 12), join([side, ...block], false, 12)], true, 14)]);
    return got ? { got, notes } : null;
  })();
  if (all) {
    const sm = schedMeta(marks);
    pages.push({ blocks: [centre(all.got)], subtitle: `${NAME} ${P.tag} CUTTING LIST AND SCHEDULE`, notes: all.notes, legend: [], scale: 1, frame: sheet("list", { cuts: cutMeta, ...sm.frame }), schedule: sm.schedule });
    return pages;
  }
  const cutTables = tables(`${P.tag} CUTTING LIST`, cutHead, cutRows, cutCols, AREA_W - 4, AREA_H - 60);
  const extra = [metreTable, ...countedTables];
  cutTables.forEach((table, n) => {
    const lastOne = n === cutTables.length - 1;
    const { notes, block } = ctx.split(listOwn, [], `${P.tag} CUTTING NOTES`);
    // (the metres go under the last of the list where there is room; else on a sheet after it with any counted cover)
    const withSide = lastOne ? firstFit([join([table, join([extra[0], ...block], true, 14)], false, 12)]) : null;
    if (withSide) extra.shift();
    const got = withSide ?? firstFit([join([table, ...block], false, 12), table]);
    if (!got) throw new FrameError(`${P.tag}'s cutting list doesn't fit on an A3 sheet.`);
    const inBlock = !block.length || got !== table;
    pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} CUTTING LIST${cutTables.length > 1 ? ` ${n + 1} OF ${cutTables.length}` : ""}`, notes: inBlock ? notes : [...ctx.standing, ...listOwn], legend: [], scale: 1, frame: sheet("list", n === 0 ? { cuts: cutMeta } : {}) });
  });
  for (let i = 0; i < extra.length; i += 2) pages.push({ blocks: [centre(join(extra.slice(i, i + 2), true, 14))], subtitle: `${NAME} ${P.tag} METRES AND COUNTED PIECES`, notes: [...ctx.standing, ...common], legend: [], scale: 1, frame: sheet("list") });
  const schedLots = lots(`${P.tag} MEMBER SCHEDULE`, schedHead, schedRows, schedCols, (AREA_W - 12) / 2, AREA_H - 40);
  for (let i = 0, row = 0; i < schedLots.length; i += 2) {
    const pairRows = schedLots.slice(i, i + 2), n = Math.ceil(schedLots.length / 2);
    const pair = pairRows.map((r, j) => tableBlock(i + j ? `${P.tag} MEMBER SCHEDULE, CONTINUED` : `${P.tag} MEMBER SCHEDULE`, schedHead, r, schedCols, (AREA_W - 12) / 2));
    const { notes, block } = ctx.split(schedOwn, [], `${P.tag} SCHEDULE NOTES`);
    // (the two side by side, the gap between closing up to 6 when a table came out a little wider than its half: a long
    // "MARKED ON" in the second ran the pair 0.8 past the sheet)
    const gap = Math.max(6, Math.min(12, AREA_W - pair.reduce((t, b) => t + (b.box[2] - b.box[0]), 0)));
    const tablesOnly = join(pair, true, gap), got = firstFit([join([tablesOnly, ...block], false, 12), tablesOnly]);
    if (!got) throw new FrameError(`${P.tag}'s member schedule doesn't fit on an A3 sheet.`);
    const here = marks.slice(row, row + pairRows.reduce((t, r) => t + r.length, 0));
    row += here.length;
    const sm = schedMeta(here);
    pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} SCHEDULE${n > 1 ? ` ${i / 2 + 1} OF ${n}` : ""}`, notes: !block.length || got !== tablesOnly ? notes : [...ctx.standing, ...schedOwn], legend: [], scale: 1, frame: sheet("schedule", sm.frame), schedule: sm.schedule });
  }
  return pages;
}
