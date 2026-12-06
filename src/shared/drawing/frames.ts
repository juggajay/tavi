// Frame drawings: sheets for a wall frame from the wall maker, or for an arrangement of them on a base, drawn from the
// same wall values the 3D model is built from, so the drawings and the model always agree. Laid out on the shop drawing
// sheets (the frame, title block, notes, revisions, scale bar; PDF, SVG and DXF as any other set):
//   - a frame plan (an arrangement): seen from above, cut through the walls, every wall at its real thickness with its
//     tag, openings as gaps, chains along each side to the outside face of the frame, interior walls located from a
//     wall beside them, at 1:50 or 1:100, with the sheet list;
//   - one elevation per wall, seen from outside: every member drawn true (they don't overlap seen square on, so the
//     frame is its members' outlines), openings along the top, plates and height on the left, levels on the right as
//     running sizes from the floor, the stud set-out along the bottom as running sizes from the set-out end, a mark on
//     each kind of member, and its member table (and openings table);
//   - a member schedule for the whole arrangement.
// Every size comes from the model's members; checks on the finished sheets are in frame-checks.ts.
import type { ModelPayload } from "../protocol.js";
import { buildModel } from "../model3d/build.js";
import { rotation } from "../model3d/math.js";
import type { Chain, ViewLines } from "./hlr.js";
import { type PartInfo, analyseParts } from "./parts.js";
import { type DimSpec, type Extent, FIRST, GAP, Occupied, PAST, TICK, leaderNote, placeDim } from "./dims.js";
import { type Box, type DimMeta, type P2, type Prim, type Sheet, type SheetMeta, TH, type Text, W, boxesHit, mm, segHitsBox, textBox, textWidth, wrap } from "./prims.js";
import { type HatchStyle, type Placement, scaleBar, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, blockH, blockW, emptyBlock, gapHatch, key, merge, moveBlock, placeView, r1, titleUnder } from "./blocks.js";
import { AREA, COL_X, FRAME, type DrawingSet, type SetInput, column, materialOf, materialTag, tagSize } from "./sheets.js";
import { MEETS, type Resolved, buildWall, memberText, parseWall, resolveWall } from "../../workshop/wall-frame.js";
import { type RoofInfo, frameRoofs, roofPages } from "./roof-sheets.js";
import { type StairInfo, frameStairs, stairPages } from "./stair-sheets.js";
import { type PlatformInfo, platformPages } from "./platform-sheets.js";
import { frameFloors } from "./floor-sheets.js";
import { frameDecks } from "./deck-sheets.js";
import { type CeilingInfo, ceilingPages, frameCeilings } from "./ceiling-sheets.js";
import { type PergolaInfo, framePergolas, pergolaPages } from "./pergola-sheets.js";

/** A wall (or a roof, kind "roof"; or a stair, a floor frame, a deck, a ceiling frame or a pergola on its own, kinds
 *  "stair", "floor", "deck", "ceiling" and "pergola") to draw: its piece in an arrangement (null for one on its own)
 *  and the values it was made from. */
export type FrameWall = { piece: string | null; params: Record<string, unknown>; kind?: "wall" | "roof" | "stair" | "floor" | "deck" | "ceiling" | "pergola" };
export type FrameSetInput = SetInput & { frames: FrameWall[] };
/** A frame drawing that can't be made, in one plain sentence. */
export class FrameError extends Error {}

/** Elevation scales tried, largest first; a plan is drawn at 1:50 or 1:100 (1:200 only past that). */
export const ELEVATION_SCALES = [20, 25, 50, 100] as const;
export const PLAN_SCALES = [50, 100, 200] as const;

type Member = { index: number; id: string; name: string; mark: number; x0: number; x1: number; z0: number; z1: number };
type Hole = { tag: string; kind: "door" | "window"; a: number; b: number; sill: number; head: number; lintel: string; lintelLen: number };
export type FrameWallInfo = {
  tag: string;
  piece: string | null;
  L: number;
  H: number;
  D: number;
  /** Seen from outside, the wall's start is on the right (its outside face is its left one). */
  mirror: boolean;
  outsideGiven: boolean;
  r: Resolved;
  members: Member[];
  holes: Hole[];
  /** In an arrangement: wall x, y to the plan, as buildModel places it. */
  place?: { r: number[]; at: [number, number] };
  meets: { start: string[]; end: string[] };
  sheet?: number;
  view?: string;
};
export type FrameInfo = { walls: FrameWallInfo[]; roofs: RoofInfo[]; stairs: StairInfo[]; floors: PlatformInfo[]; decks: PlatformInfo[]; ceilings: CeilingInfo[]; pergolas: PergolaInfo[]; others: { name: string; corners: P2[] }[]; base?: [number, number]; plan?: { sheet: number; view: string; scale: number }; skewed: string[] };
/** What a frame sheet shows, for the checks (frame-checks.ts). A roof's sheets (roof-sheets.ts) say which roof, a
 *  stair's (stair-sheets.ts) which stair, a floor frame's or a deck's (platform-sheets.ts) which floor or deck, a
 *  ceiling frame's (ceiling-sheets.ts) which ceiling, a pergola's (pergola-sheets.ts) which pergola; cuts is their
 *  cutting list as written (alike pieces together). */
export type FrameSheet = {
  kind: "plan" | "elevation" | "schedule" | "roof-plan" | "roof-section" | "roof-rafters" | "roof-schedule" | "stair-plan" | "stair-flight" | "stair-landing" | "stair-guard" | "stair-strings" | "stair-schedule" | `${"floor" | "deck" | "ceiling" | "pergola"}-${"plan" | "cover" | "section" | "elevation" | "joints" | "members" | "list" | "schedule"}`;
  wall?: string; roof?: string; stair?: string; floor?: string; deck?: string; ceiling?: string; pergola?: string; setOut?: { plane: string; centres: number[] }[]; view?: string; table?: { mark: number; qty: number }[]; lengths?: { mark: number; L: number }[]; tags?: string[]; sized?: boolean;
  cuts?: { W: number; T: number; L: number; qty: number; marks: number[] }[];
  /** a hip roof's schedule: the battens it lists plane by plane (not by mark) */
  battens?: { plane: string; rows: number; pieces: number; metres: number }[];
};

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : (xs[0] ?? ""));

/* ---------------- the walls, from the values they were made from ---------------- */

/** Plan x, y of a wall's own x, y. */
export const toPlan = (w: FrameWallInfo, x: number, y: number): P2 => (w.place ? [w.place.at[0] + w.place.r[0] * x + w.place.r[1] * y, w.place.at[1] + w.place.r[3] * x + w.place.r[4] * y] : [x, y]);

/** Each wall made again from its values and matched member by member to the model drawn; a mismatch is refused. */
export function frameWalls(m: ModelPayload, frames: FrameWall[], parts: PartInfo[]): FrameWallInfo[] {
  const ids = new Map(m.parts.map((p, i) => [p.id, i]));
  return frames.map((f) => {
    const where = f.piece ?? String((f.params as { tag?: unknown }).tag ?? "The wall");
    let r: Resolved;
    try {
      const res = resolveWall(parseWall(f.params));
      if (res.missing.length || res.refused.length) throw new Error(res.refused[0] ?? `it needs ${res.missing.join(", ")}`);
      r = res.r;
    } catch (e) {
      throw new FrameError(`${where}: its values can't be made into a wall now (${e instanceof Error ? e.message : String(e)}).`);
    }
    const made = buildWall(r);
    const pc = f.piece === null ? null : m.arrangement?.pieces.find((p) => p.name === f.piece);
    if (f.piece !== null && !pc) throw new FrameError(`${f.piece} isn't in the arrangement any more.`);
    const idx = pc ? pc.parts.map((id) => ids.get(id) ?? -1) : m.parts.map((_, i) => i);
    const stale = () => new FrameError(pc ? `${pc.name} on the base isn't the wall its values make now. Bring it in with change_arrangement refresh, then draw again.` : `${r.w.tag}'s model doesn't match its own values. Make it again with change_wall_frame, then draw again.`);
    if (idx.length !== made.payload.parts.length || idx.some((i) => i < 0)) throw stale();
    const members: Member[] = made.payload.parts.map((p, i) => {
      const q = m.parts[idx[i]];
      const at = p.at ?? [0, 0, 0], qa = q.at ?? [0, 0, 0];
      if (p.stock.type !== "box" || q.stock.type !== "box" || p.stock.size.some((v, k) => Math.abs(v - (q.stock as { size: number[] }).size[k]) > 1e-3) || at.some((v, k) => Math.abs(v - qa[k]) > 1e-3)) throw stale();
      return { index: idx[i], id: p.id, name: p.name, mark: parts[idx[i]].mark, x0: at[0], x1: at[0] + p.stock.size[0], z0: at[2], z1: at[2] + p.stock.size[2] };
    });
    const pl = pc ? m.parts[idx[0]].place : undefined;
    const holes: Hole[] = [...r.openings].sort((a, b) => a.a - b.a).map((o) => ({ tag: o.tag, kind: o.kind, a: o.a, b: o.b, sill: o.sill, head: o.head, lintel: memberText(o.lintelM), lintelLen: o.b - o.a + 2 * o.jacks * r.t }));
    return {
      tag: r.w.tag, piece: f.piece, L: r.w.length, H: r.w.height, D: r.D, mirror: r.outside === "left", outsideGiven: r.w.outside !== undefined, r, members, holes,
      ...(pl ? { place: { r: rotation([0, 0, pl.turn]), at: [pl.at[0], pl.at[1]] as [number, number] } } : {}),
      meets: { start: [], end: [] },
    };
  });
}

/** A wall's footprint on the plan: its four corners. */
const footprint = (w: FrameWallInfo): P2[] => [toPlan(w, 0, 0), toPlan(w, w.L, 0), toPlan(w, w.L, w.D), toPlan(w, 0, w.D)];
const boxOf = (pts: P2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const square = (w: FrameWallInfo) => !w.place || [w.place.r[0], w.place.r[1]].every((v) => Math.abs(Math.abs(v) - Math.round(Math.abs(v))) < 1e-6);

/** Which walls each end of each wall meets on the plan: any whose footprint touches the end's own studs. */
function neighbours(walls: FrameWallInfo[]) {
  for (const w of walls) {
    if (!w.place) continue;
    for (const end of ["start", "end"] as const) {
      const n = w.r.ends[end] * w.r.t, x0 = end === "start" ? -1 : w.L - n - 1, x1 = end === "start" ? n + 1 : w.L + 1;
      const zone = boxOf([toPlan(w, x0, -1), toPlan(w, x1, -1), toPlan(w, x1, w.D + 1), toPlan(w, x0, w.D + 1)]);
      w.meets[end] = walls.filter((o) => o !== w && o.place && boxesHit(boxOf(footprint(o)), zone, -0.4)).map((o) => o.tag);
    }
  }
}

/* ---------------- linework ---------------- */

/** Straight segments as drawn lines: those on one line joined where they overlap or touch, each line once. */
export function joinSegments(segs: [P2, P2][], part = 0): Chain[] {
  const groups = new Map<string, { d: P2; o: number; spans: [number, number][] }>();
  for (const [a, b] of segs) {
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) continue;
    dx /= L;
    dy /= L;
    if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy < 0)) ((dx = -dx), (dy = -dy));
    const o = -dy * a[0] + dx * a[1];
    const k = `${Math.round(dx * 1e6)},${Math.round(dy * 1e6)},${Math.round(o * 1e3)}`;
    const g = groups.get(k) ?? { d: [dx, dy] as P2, o, spans: [] };
    const ta = a[0] * dx + a[1] * dy, tb = b[0] * dx + b[1] * dy;
    g.spans.push([Math.min(ta, tb), Math.max(ta, tb)]);
    groups.set(k, g);
  }
  const out: Chain[] = [];
  for (const g of groups.values()) {
    const s = g.spans.sort((p, q) => p[0] - q[0]);
    const P = (t: number): P2 => [r3(-g.d[1] * g.o + g.d[0] * t), r3(g.d[0] * g.o + g.d[1] * t)];
    let [lo, hi] = s[0];
    for (const [a, b] of [...s.slice(1), [Infinity, Infinity] as [number, number]]) {
      if (a <= hi + 1e-6) hi = Math.max(hi, b);
      else {
        out.push({ pts: [P(lo), P(hi)], kind: "visible", part });
        [lo, hi] = [a, b];
      }
    }
  }
  return out;
}
export const rectSegs = (u0: number, v0: number, u1: number, v1: number): [P2, P2][] => [[[u0, v0], [u1, v0]], [[u1, v0], [u1, v1]], [[u1, v1], [u0, v1]], [[u0, v1], [u0, v0]]];

/* ---------------- small drawing pieces ---------------- */

/** An opening's tag: bold, in a box with its corners cut. */
function holeTag(c: P2, s: string, view: string): Prim[] {
  const w = textWidth(s, TH.note, true) + 3, h = 4.8, x0 = c[0] - w / 2, x1 = c[0] + w / 2, y0 = c[1] - h / 2, y1 = c[1] + h / 2, k = 0.9;
  return [
    { t: "poly", pts: [[x0 + k, y0], [x1 - k, y0], [x1, y0 + k], [x1, y1 - k], [x1 - k, y1], [x0 + k, y1], [x0, y1 - k], [x0, y0 + k]], closed: true, w: W.thin, layer: "SYMBOLS", view },
    text(c, s, TH.note, { anchor: "middle", base: "middle", bold: true, layer: "SYMBOLS", role: "label", view }),
  ];
}
const holeTagSize = (s: string): P2 => [textWidth(s, TH.note, true) + 3, 4.8];

/** A part mark: its number in a small circle, a leader to the member and a dot on it. */
function markPrims(c: P2, r: number, tip: P2, mark: number, view: string): Prim[] {
  const d = Math.hypot(tip[0] - c[0], tip[1] - c[1]);
  const e: P2 = d > r ? [c[0] + ((tip[0] - c[0]) * r) / d, c[1] + ((tip[1] - c[1]) * r) / d] : c;
  return [
    { t: "circle", c, r, w: W.thin, layer: "BALLOONS", view },
    text(c, String(mark), TH.note, { anchor: "middle", base: "middle", bold: true, layer: "BALLOONS", role: "balloon", view }),
    ...(d > r + 0.3 ? [{ t: "line" as const, a: e, b: tip, w: W.thin, layer: "BALLOONS" as const, view }, { t: "circle" as const, c: tip, r: 0.4, fill: true, w: 0, layer: "BALLOONS" as const, view }] : []),
  ];
}

/** The first free spot for a mark beside one of its members (page boxes), nearest the given point first. */
export function placeMark(occ: Occupied, rects: Box[], mark: number, view: string, near: P2): { prims: Prim[]; at: P2; tip: P2 } | null {
  const r = Math.max(2.3, textWidth(String(mark), TH.note, true) / 2 + 0.8);
  const order = [...rects].sort((a, b) => Math.hypot((a[0] + a[2]) / 2 - near[0], (a[1] + a[3]) / 2 - near[1]) - Math.hypot((b[0] + b[2]) / 2 - near[0], (b[1] + b[3]) / 2 - near[1]));
  const tipOf = (R: Box, t: number): P2 => (R[2] - R[0] >= R[3] - R[1] ? [R[0] + t * (R[2] - R[0]), (R[1] + R[3]) / 2] : [(R[0] + R[2]) / 2, R[1] + t * (R[3] - R[1])]);
  const at = (c: P2, tip: P2) => {
    const box: Box = [c[0] - r - 0.3, c[1] - r - 0.3, c[0] + r + 0.3, c[1] + r + 0.3];
    if (!occ.free(box)) return null;
    const d = Math.hypot(tip[0] - c[0], tip[1] - c[1]);
    const edge: P2 = [c[0] + ((tip[0] - c[0]) * r) / d, c[1] + ((tip[1] - c[1]) * r) / d];
    if (occ.texts.some((b) => segHitsBox(edge, tip, b))) return null;
    occ.texts.push(box);
    occ.lines.push([edge, tip]);
    return { prims: markPrims(c, r, tip, mark, view), at: c, tip };
  };
  // beside a member, square off it, close in; then anywhere round one at a distance, the leader crossing what it must
  for (const R of order.slice(0, 12)) {
    const wide = R[2] - R[0] >= R[3] - R[1];
    for (const t of [0.5, 0.35, 0.65, 0.2, 0.8, 0.45, 0.55])
      for (const d of [0.9, 1.8, 3, 4.5, 6.5])
        for (const side of [1, -1]) {
          const tip = tipOf(R, t);
          const got = at(wide ? [tip[0], side > 0 ? R[3] + d + r : R[1] - d - r] : [side > 0 ? R[2] + d + r : R[0] - d - r, tip[1]], tip);
          if (got) return got;
        }
  }
  for (const R of order)
    for (const dist of [6, 8, 10, 13, 16, 20, 25])
      for (const deg of [90, -90, 60, 120, -60, -120, 30, 150, -30, -150, 0, 180]) {
        const tip = tipOf(R, 0.5), a = (deg * Math.PI) / 180;
        const got = at([tip[0] + dist * Math.cos(a), tip[1] + dist * Math.sin(a)], tip);
        if (got) return got;
      }
  return null;
}

/** A table: a title over it, a header row, a row each; numbers centred, words from the left; the last column wraps. */
export function tableBlock(title: string, head: string[], rows: string[][], words: boolean[], maxW = AREA[2] - AREA[0]): Block {
  const b = emptyBlock();
  const h = TH.note, rowH = 4.8, titleH = 7, last = head.length - 1;
  const widths = head.map((hd, i) => Math.max(textWidth(hd, h, true), ...rows.map((r) => Math.max(...r[i].split("\n").map((l) => textWidth(l, h, i === 0))))) + 3);
  const fixed = widths.slice(0, last).reduce((a, c) => a + c, 0);
  widths[last] = Math.max(Math.min(widths[last], maxW - fixed), textWidth(head[last], h, true) + 3, 24);
  // the last column wraps between the items of a list ("W1 (4), W2 (2)"), else between words
  const fold = (l: string) => {
    const out: string[] = [];
    for (const item of l.split(/(?<=,) /)) {
      const next = out.length ? `${out[out.length - 1]} ${item}` : item;
      if (out.length && textWidth(next, h) <= widths[last] - 3) out[out.length - 1] = next;
      else out.push(...(textWidth(item, h) <= widths[last] - 3 ? [item] : wrap(item, h, widths[last] - 3)));
    }
    return out;
  };
  const cells = rows.map((r) => r.map((c, i) => (i === last ? c.split("\n").flatMap(fold) : [c])));
  const heights = cells.map((r) => Math.max(rowH, 1.6 + Math.max(...r.map((c) => c.length)) * 3.6));
  const total = widths.reduce((a, c) => a + c, 0), H = titleH + rowH + heights.reduce((a, c) => a + c, 0);
  const cols = [0];
  for (const w of widths) cols.push(cols[cols.length - 1] + w);
  const T = (at: P2, s: string, o: Partial<Text> = {}) => text(at, s, h, { layer: "TABLES", role: "table", ...o });
  const prims: Prim[] = [text([0, -titleH + 2.2], title, TH.head, { bold: true, layer: "TABLES", role: "title" }), { t: "poly", pts: [[0, -titleH], [total, -titleH], [total, -H], [0, -H]], closed: true, w: W.visible, layer: "TABLES" }];
  let y = -titleH;
  head.forEach((hd, i) => prims.push(T([words[i] ? cols[i] + 1.5 : (cols[i] + cols[i + 1]) / 2, y - rowH / 2], hd, { anchor: words[i] ? "start" : "middle", base: "middle", bold: true })));
  y -= rowH;
  prims.push({ t: "line", a: [0, y], b: [total, y], w: W.visible, layer: "TABLES" });
  cells.forEach((r, ri) => {
    r.forEach((c, i) => c.forEach((l, li) => prims.push(T([words[i] ? cols[i] + 1.5 : (cols[i] + cols[i + 1]) / 2, y - 1.45 - h - li * 3.6], l, { anchor: words[i] ? "start" : "middle", bold: i === 0 }))));
    y -= heights[ri];
    if (ri + 1 < cells.length) prims.push({ t: "line", a: [0, y], b: [total, y], w: W.thin, layer: "TABLES" });
  });
  for (let i = 1; i < cols.length - 1; i++) prims.push({ t: "line", a: [cols[i], -titleH], b: [cols[i], -H], w: W.thin, layer: "TABLES" });
  addPrims(b, prims);
  return b;
}

/** A few lines of notes as a block (when the column has no room for them). */
export function notesBlock(title: string, notes: string[], width: number): Block {
  const b = emptyBlock();
  const prims: Prim[] = [text([0, -TH.head], title, TH.head, { bold: true, layer: "NOTES", role: "title" })];
  let y = -TH.head - 4.5;
  notes.forEach((n, i) => {
    wrap(n, TH.note, width - 6).forEach((l, k) => {
      if (!k) prims.push(text([0, y], `${i + 1}.`, TH.note, { base: "top", role: "note" }));
      prims.push(text([6, y], l, TH.note, { base: "top", role: "note" }));
      y -= 3.9;
    });
    y -= 0.9;
  });
  addPrims(b, prims);
  return b;
}

/* ---------------- running sizes ---------------- */

/** Running sizes along the bottom, from an origin (a small circle, labelled): a value at each station, reading up.
 *  footOf: where a station's line starts on the page, when the edge it starts on is stepped (else the bottom).
 *  inOrder: a value with no room under its own tick steps on the way the sizes run, never back over the one before. */
export function runningBelow(b: Block, occ: Occupied, pl: Placement, bottom: number, origin: number, stations: number[], label: string, keyOf: (a: number, b: number) => string, chain: string, footOf?: (s: number) => number, inOrder = false): DimMeta[] {
  const fy = (s: number) => footOf?.(s) ?? bottom;
  const X = (u: number) => pl.ox + u * pl.k, view = pl.view, y = bottom - FIRST, ox = X(origin);
  const st = [...new Set(stations.map(r3))].filter((s) => Math.abs(s - origin) > 0.5).sort((a, c) => Math.abs(a - origin) - Math.abs(c - origin));
  if (!st.length) return [];
  const far = X(st[st.length - 1]);
  const prims: Prim[] = [{ t: "line", a: [Math.min(ox, far), y], b: [Math.max(ox, far), y], w: W.thin, layer: "DIMS", view }, { t: "circle", c: [ox, y], r: 1.1, w: W.thin, layer: "DIMS", view }];
  for (const s of st) {
    const x = X(s);
    prims.push({ t: "line", a: [x, fy(s) - GAP], b: [x, y - PAST], w: W.thin, layer: "DIMS", view }, { t: "line", a: [x - TICK, y - TICK], b: [x + TICK, y + TICK], w: W.visible, layer: "DIMS", view });
  }
  prims.push({ t: "line", a: [ox, fy(origin) - GAP], b: [ox, y - PAST], w: W.thin, layer: "DIMS", view });
  addPrims(b, prims);
  occ.addPrims(prims);
  const metas: DimMeta[] = [];
  let last: Box | null = null;
  for (const s of st) {
    const x = X(s), v = mm(Math.abs(s - origin));
    let t: Text | null = null;
    for (const dx of (inOrder ? [0, 1, 2, 3, 4, 5].map((k) => (far < ox ? -k : k)) : [0, 1, -1, 2, -2, 3, -3]).map((k) => k * (TH.note + 1))) {
      const c = text([x + dx, y - PAST - 0.7], v, TH.note, { anchor: "end", base: "middle", rot: 90, layer: "DIMS", role: "dim", view });
      if (!occ.free(textBox(c)) || (last && boxesHit(textBox(c), last, 0.2))) continue;
      t = c;
      if (dx) addPrims(b, [{ t: "line", a: [x, y - PAST], b: [x + dx, y - PAST - 0.6], w: W.thin, layer: "DIMS", view }]);
      break;
    }
    t ??= text([x, y - PAST - 0.7], v, TH.note, { anchor: "end", base: "middle", rot: 90, layer: "DIMS", role: "dim", view });
    addPrims(b, [t]);
    occ.texts.push((last = textBox(t)));
    metas.push({ view, line: [[ox, y], [x, y]], text: textBox(t), value: Math.abs(s - origin), key: keyOf(origin, s), chain: `${chain}~running`, feet: [[ox, fy(origin)], [x, fy(s)]] });
  }
  // the origin's name, beyond the circle
  const left = ox <= far;
  for (const [dx, dy, anchor] of [[left ? -2.2 : 2.2, 0, left ? "end" : "start"], [0, -4.5, "middle"]] as const) {
    const t = text([ox + dx, y + dy], label, TH.note, { anchor, base: "middle", layer: "DIMS", role: "note", view });
    if (!occ.free(textBox(t))) continue;
    addPrims(b, [t]);
    occ.texts.push(textBox(t));
    break;
  }
  return metas;
}

/**
 * Levels up the right side, as running sizes from the floor: each height written across, with what is there.
 * o, for running sizes up the side of a plan: where they start and its name (from the top, they run down), and where
 * each one's line starts on the page when the edge it starts on is stepped (else the right-hand edge given).
 * o.clear: the least room between one line of words and the next (levels close together are spread by it).
 */
export function levelsRight(b: Block, occ: Occupied, pl: Placement, right: number, levels: { v: number; what: string }[], keyOf: (a: number, b: number) => string, chain: string, o: { from?: number; name?: string; footOf?: (v: number) => number; clear?: number } = {}): DimMeta[] {
  const v0 = o.from ?? 0, fx = (v: number) => o.footOf?.(v) ?? right;
  const Y = (v: number) => pl.oy + v * pl.k, view = pl.view, x = right + FIRST, y0 = Y(v0);
  const ls = [...levels].filter((l) => (o.from === undefined ? l.v > 0.5 : Math.abs(l.v - v0) > 0.5)).sort((a, c) => a.v - c.v);
  if (!ls.length) return [];
  const down = ls[0].v < v0, sgn = down ? -1 : 1;
  const prims: Prim[] = [{ t: "line", a: [x, y0], b: [x, Y(ls[down ? 0 : ls.length - 1].v)], w: W.thin, layer: "DIMS", view }, { t: "circle", c: [x, y0], r: 1.1, w: W.thin, layer: "DIMS", view }, { t: "line", a: [fx(v0) + GAP, y0], b: [x + PAST, y0], w: W.thin, layer: "DIMS", view }];
  for (const l of ls) prims.push({ t: "line", a: [fx(l.v) + GAP, Y(l.v)], b: [x + PAST, Y(l.v)], w: W.thin, layer: "DIMS", view }, { t: "line", a: [x - TICK, Y(l.v) - TICK], b: [x + TICK, Y(l.v) + TICK], w: W.visible, layer: "DIMS", view });
  addPrims(b, prims);
  occ.addPrims(prims);
  const metas: DimMeta[] = [];
  // each line of words at its level, moved on just enough to clear the one before (a short jog back to the level)
  let floor = y0 + sgn * (TH.note / 2 + 1.9);
  addPrims(b, [text([x + PAST + 0.8, y0], o.name ?? "FLOOR", TH.note, { base: "middle", layer: "DIMS", role: "note", view })]);
  occ.texts.push(textBox(text([x + PAST + 0.8, y0], o.name ?? "FLOOR", TH.note, { base: "middle" })));
  for (const l of down ? [...ls].reverse() : ls) {
    const y = Y(l.v), at = down ? Math.min(y, floor - TH.note / 2 - (o.clear ?? 0.6)) : Math.max(y, floor + TH.note / 2 + (o.clear ?? 0.6));
    floor = at + (sgn * TH.note) / 2;
    const moved = Math.abs(at - y) > 0.05, size = Math.abs(l.v - v0);
    const tx = x + PAST + 0.8 + (moved ? 1.2 : 0);
    if (moved) addPrims(b, [{ t: "line", a: [x + PAST, y], b: [tx - 0.3, at], w: W.thin, layer: "DIMS", view }]);
    const v = text([tx, at], mm(size), TH.note, { base: "middle", layer: "DIMS", role: "dim", view });
    const what = l.what === "" ? null : text([tx + textWidth(mm(size), TH.note) + 1.8, at], l.what, TH.note, { base: "middle", layer: "DIMS", role: "note", view });
    addPrims(b, what ? [v, what] : [v]);
    occ.texts.push(textBox(v), ...(what ? [textBox(what)] : []));
    metas.push({ view, line: [[x, y0], [x, y]], text: textBox(v), value: size, key: keyOf(v0, l.v), chain: `${chain}~running`, feet: [[fx(v0), y0], [fx(l.v), y]] });
  }
  return metas;
}

/* ---------------- a wall seen from outside ---------------- */

/** A stud on the set-out: a common, added or short stud (not one doubled beside another, an end, junction, jamb or jack). */
export const onSetOut = (m: { id: string; name: string }) => (m.name === "Stud" || m.name === "Short stud") && !/-dbl\d*$/.test(m.id);

type Made = { b: Block; missing: number[] };

/** The elevation of one wall at a scale: linework, sizes, levels, the set-out, a mark on each kind of member, its title. */
function elevation(w: FrameWallInfo, scale: number, view: string): Made {
  const { L, H, r } = w, k = 1 / scale;
  const u = (x: number) => (w.mirror ? L - x : x), wx = (s: number) => (w.mirror ? L - s : s);
  const zb = r.bottom.count * r.bottom.thickness, zt = H - r.top.count * r.top.thickness;
  const segs = w.members.flatMap((m) => rectSegs(Math.min(u(m.x0), u(m.x1)), m.z0, Math.max(u(m.x0), u(m.x1)), m.z1));
  const lines: ViewLines = { chains: joinSegments(segs), arcs: [], hatches: [], min: [0, 0], max: [L, H], ms: 0 };
  const xKey = (a: number, b: number) => key(w.tag, "x", wx(a), wx(b));
  const zKey = (a: number, b: number) => key(w.tag, "z", a, b);
  const dims: DimSpec[] = [];
  if (w.holes.length) dims.push({ side: "above", stations: [0, L, ...w.holes.flatMap((h) => [u(h.a), u(h.b)])], keys: [], keyFn: xKey, total: L, tier: 0 });
  dims.push({ side: "above", stations: [0, L], keys: [xKey(0, L)], overall: true, total: L, tier: w.holes.length ? 1 : 0 });
  dims.push({ side: "left", stations: [0, zb, zt, H], keys: [], keyFn: zKey, total: H, tier: 0 });
  dims.push({ side: "left", stations: [0, H], keys: [zKey(0, H)], overall: true, total: H, tier: 1 });
  const dir = w.mirror ? "RIGHT" : "LEFT";
  const title = w.outsideGiven ? `${w.tag} SEEN FROM OUTSIDE, START ON THE ${dir}` : `${w.tag} FRAME, START ON THE ${dir}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, H], scale, dims, kind: "ga", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (x: number, z: number) => toPage(pl, [u(x), z]);
  // each opening's tag in its hole (beside it, with a leader, when the hole is too small at this scale)
  for (const h of w.holes) {
    const lo = P(h.a, h.kind === "door" ? zb : h.sill), hi = P(h.b, h.head);
    const c: P2 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2], [tw, th] = holeTagSize(h.tag);
    const box: Box = [c[0] - tw / 2 - 0.3, c[1] - th / 2 - 0.3, c[0] + tw / 2 + 0.3, c[1] + th / 2 + 0.3];
    if (Math.abs(hi[0] - lo[0]) > tw + 1.5 && Math.abs(hi[1] - lo[1]) > th + 1.5 && occ.free(box)) {
      const ps = holeTag(c, h.tag, view);
      addPrims(b, ps);
      occ.texts.push(box);
    } else {
      const n = leaderNote(c, h.tag, occ, view);
      if (n) addPrims(b, n.prims);
    }
  }
  const metas: DimMeta[] = [];
  // the stud set-out along the bottom, from the set-out end, to each stud's centre
  const setOut = w.members.filter(onSetOut);
  const origin = r.setOut === "start" ? u(0) : u(L);
  metas.push(...runningBelow(b, occ, pl, vm.box[1], origin, setOut.map((m) => u((m.x0 + m.x1) / 2)), "SET-OUT END", (a, c) => key(w.tag, "run", Math.abs(a - origin), Math.abs(c - origin)), `${view}.setout`));
  // levels up the right: nogging rows, sills and heads, from the floor
  const lv = new Map<number, string[]>();
  const add = (z: number, s: string) => lv.set(r3(z), [...(lv.get(r3(z)) ?? []), s]);
  for (const h of r.nog.heights) add(h, "NOGGING ROW CENTRE");
  const by = (pick: (h: Hole) => number, what: string, hs: Hole[]) => {
    const g = new Map<number, string[]>();
    for (const h of hs) g.set(r3(pick(h)), [...(g.get(r3(pick(h))) ?? []), h.tag]);
    for (const [z, tags] of g) add(z, `${what} ${tags.join(", ")}`);
  };
  by((h) => h.sill, "SILL", w.holes.filter((h) => h.kind === "window"));
  by((h) => h.head, "HEAD", w.holes);
  metas.push(...levelsRight(b, occ, pl, vm.box[2], [...lv].map(([z, s]) => ({ v: z, what: s.join(", ") })), (a, c) => key(w.tag, "lvl", a, c), `${view}.levels`));
  b.dims.push(...metas);
  // a mark on each kind of member, beside one of them: the fewest first (they have the fewest places to go)
  const byMark = new Map<number, Box[]>();
  for (const m of w.members) {
    const a = P(m.x0, m.z0), c = P(m.x1, m.z1);
    byMark.set(m.mark, [...(byMark.get(m.mark) ?? []), [Math.min(a[0], c[0]), Math.min(a[1], c[1]), Math.max(a[0], c[0]), Math.max(a[1], c[1])]]);
  }
  const missing: number[] = [];
  const mid: P2 = [(vm.box[0] + vm.box[2]) / 2, (vm.box[1] + vm.box[3]) / 2];
  for (const [mark, rects] of [...byMark].sort((a, c) => a[1].length - c[1].length || a[0] - c[0])) {
    const got = placeMark(occ, rects, mark, view, mid);
    if (!got) {
      missing.push(mark);
      continue;
    }
    addPrims(b, got.prims);
    b.balloons.push({ mark, at: got.at, view });
  }
  titleUnder(b, b.views[0], w.tag, title, scale);
  return { b, missing };
}

/** The wall's facts for its notes: in his words, from the values it was made from. */
function wallNotes(w: FrameWallInfo, title: string, inArrangement: boolean): string[] {
  const { r } = w, zb = r.bottom.count * r.bottom.thickness, zt = w.H - r.top.count * r.top.thickness;
  const side = (end: "start" | "end") => ((end === "start") !== w.mirror ? "LEFT" : "RIGHT");
  const sec = `${mm(r.D)} x ${mm(r.t)}`;
  const plates = (p: { count: number; thickness: number }) => `${p.count > 1 ? `${p.count}/` : ""}${mm(r.D)} x ${mm(p.thickness)}`;
  const end = (e: "start" | "end") => {
    const m = r.w[e]?.meets;
    return `${e.toUpperCase()} (${side(e)}): ${m ? `${MEETS[m].toUpperCase()}, ` : ""}${r.ends[e]} ${r.ends[e] === 1 ? "STUD" : "STUDS"}${w.meets[e].length ? `, MEETS ${words(w.meets[e])}` : ""}.`;
  };
  const n = r.nog;
  return [
    `STUDS ${sec} AT ${mm(r.s)} CENTRES, SET OUT FROM THE ${r.setOut.toUpperCase()} (${side(r.setOut)} ON THIS VIEW), THE FIRST STUD CENTRE ${mm(r.s)} FROM THAT END. THE RUNNING SIZES ALONG THE BOTTOM ARE TO STUD CENTRES FROM THE SET-OUT END.`,
    `BOTTOM PLATE ${plates(r.bottom)}, TOP PLATE ${plates(r.top)}. FULL STUDS ${mm(zt - zb)} LONG.`,
    n.heights.length ? `NOGGINGS ${n.size ? `${mm(n.size[0])} x ${mm(n.size[1])}` : sec}, ${n.heights.length === 1 ? "ONE ROW" : `${n.heights.length} ROWS`} CENTRED AT ${words(n.heights.map(mm))} ABOVE THE FLOOR${n.staggered ? ", STAGGERED" : ""}.` : "NO NOGGINGS.",
    `${end("start")} ${end("end")}`,
    ...(r.junctions.length ? [`JUNCTIONS: ${r.junctions.map((j) => `${j.wall ?? "A WALL"} MEETS THIS ONE ${mm(j.at)} FROM ITS START (${j.studs} STUDS)`).join("; ")}.`] : []),
    ...(w.holes.length ? [
      "AN OPENING'S WIDTH IS THE CLEAR HOLE BETWEEN THE JACK STUDS UNDER THE LINTEL. SILL: FLOOR TO THE TOP OF THE SILL TRIMMER. HEAD: FLOOR TO THE UNDERSIDE OF THE LINTEL.",
      `LINTELS: ${w.holes.map((h) => `${h.tag} ${h.lintel.toUpperCase().replace(/ X /g, " x ")}, ${mm(h.lintelLen)} LONG`).join("; ")}.`,
    ] : []),
    ...(w.holes.some((h) => h.kind === "door") ? ["THE BOTTOM PLATE RUNS THROUGH DOOR OPENINGS: CUT IT OUT ON SITE."] : []),
    `PART MARKS ARE THE 3D MODEL'S PART NUMBERS${inArrangement ? ` IN ${title.toUpperCase()}` : ""}.`,
  ];
}

/* ---------------- the frame plan ---------------- */

type Face = { wall: FrameWallInfo; dir: "below" | "above" | "left" | "right"; c: number; p: number; q: number };
const DIRS: [number, number, Face["dir"]][] = [[0, -1, "below"], [0, 1, "above"], [-1, 0, "left"], [1, 0, "right"]];

/** The plan at a scale: walls cut, openings as gaps, tags, chains on each side, interior walls located, the base. */
function plan(info: FrameInfo, scale: number, view: string, sized = true): { b: Block; interior: string[] } {
  const walls = info.walls.filter((w) => w.place);
  const k = 1 / scale;
  const segs: [P2, P2][] = [], loops: P2[][] = [], glass: [P2, P2][] = [];
  const solid = (w: FrameWallInfo) => {
    const out: [number, number][] = [];
    let s = 0;
    for (const h of w.holes) (out.push([s, h.a]), (s = h.b));
    out.push([s, w.L]);
    return out.filter(([a, b]) => b - a > 1e-6);
  };
  for (const w of walls) {
    for (const [s0, s1] of solid(w)) {
      const c = [toPlan(w, s0, 0), toPlan(w, s1, 0), toPlan(w, s1, w.D), toPlan(w, s0, w.D)];
      segs.push([c[0], c[1]], [c[1], c[2]], [c[2], c[3]], [c[3], c[0]]);
      loops.push(c);
    }
    for (const h of w.holes.filter((x) => x.kind === "window")) for (const f of [0.35, 0.65]) glass.push([toPlan(w, h.a, w.D * f), toPlan(w, h.b, w.D * f)]);
  }
  const all: P2[] = [...walls.flatMap(footprint), ...info.others.flatMap((o) => o.corners), ...(info.base ? [[0, 0], info.base] as P2[] : [])];
  const bb = boxOf(all.length ? all : [[0, 0], [1, 1]]);
  const lines: ViewLines = { chains: joinSegments(segs), arcs: [], hatches: [{ part: 0, loops }], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  // which faces are seen from each side: a piece of a wall's face is, where no other wall stands in front of it
  const sq = walls.filter(square);
  const boxes = new Map(sq.map((w) => [w, boxOf(footprint(w))]));
  const faces: Face[] = [];
  for (const w of sq) {
    const n = (x: number, y: number): P2 => [w.place!.r[0] * x + w.place!.r[1] * y, w.place!.r[3] * x + w.place!.r[4] * y];
    const add = (nn: P2, a: P2, b: P2) => {
      const d = DIRS.find(([x, y]) => Math.abs(x - nn[0]) < 1e-6 && Math.abs(y - nn[1]) < 1e-6)![2];
      const hor = d === "below" || d === "above";
      faces.push({ wall: w, dir: d, c: hor ? a[1] : a[0], p: Math.min(hor ? a[0] : a[1], hor ? b[0] : b[1]), q: Math.max(hor ? a[0] : a[1], hor ? b[0] : b[1]) });
    };
    for (const [s0, s1] of sized ? solid(w) : [[0, w.L]]) (add(n(0, -1), toPlan(w, s0, 0), toPlan(w, s1, 0)), add(n(0, 1), toPlan(w, s0, w.D), toPlan(w, s1, w.D)));
    add(n(-1, 0), toPlan(w, 0, 0), toPlan(w, 0, w.D));
    add(n(1, 0), toPlan(w, w.L, 0), toPlan(w, w.L, w.D));
  }
  const seen = new Map<FrameWallInfo, boolean>();
  const chains = new Map<Face["dir"], number[]>();
  for (const [, , d] of DIRS) {
    const hor = d === "below" || d === "above", sgn = d === "below" || d === "left" ? -1 : 1;
    const pieces: [number, number, number][] = [];
    for (const f of faces.filter((x) => x.dir === d)) {
      const cuts = [f.p, f.q, ...[...boxes].filter(([o]) => o !== f.wall).flatMap(([, b]) => (hor ? [b[0], b[2]] : [b[1], b[3]])).filter((t) => t > f.p && t < f.q)].sort((a, b) => a - b);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const m = (cuts[i] + cuts[i + 1]) / 2;
        const front = [...boxes].some(([o, b]) => o !== f.wall && (hor ? b[0] < m && m < b[2] && (sgn < 0 ? b[1] < f.c - 0.5 : b[3] > f.c + 0.5) : b[1] < m && m < b[3] && (sgn < 0 ? b[0] < f.c - 0.5 : b[2] > f.c + 0.5)));
        if (front || cuts[i + 1] - cuts[i] < 1e-6) continue;
        pieces.push([f.c, cuts[i], cuts[i + 1]]);
        seen.set(f.wall, true);
      }
    }
    // pieces on one line that touch are one face; its ends and the frame's extent are the chain's stations
    const ends: number[] = [];
    const byLine = new Map<number, [number, number][]>();
    for (const [c, a, b] of pieces) byLine.set(r3(c), [...(byLine.get(r3(c)) ?? []), [a, b]]);
    for (const spans of byLine.values()) {
      spans.sort((a, b) => a[0] - b[0]);
      let [lo, hi] = spans[0];
      for (const [a, b] of [...spans.slice(1), [Infinity, Infinity]]) {
        if (a <= hi + 0.5) hi = Math.max(hi, b);
        else ((ends.push(lo, hi)), ([lo, hi] = [a, b]));
      }
    }
    if (ends.length) chains.set(d, ends);
  }
  const wb = boxOf(walls.flatMap(footprint));
  const dims: DimSpec[] = [];
  // (a size is keyed by the face it's taken along: the same length on two walls is two sizes)
  const pk = (axis: string, along = "plan") => (a: number, b: number) => key(along, axis, a, b);
  const sideStations = (d: Face["dir"]) => {
    const hor = d === "below" || d === "above", ext = hor ? [wb[0], wb[2]] : [wb[1], wb[3]];
    return [...new Set([...ext, ...(chains.get(d) ?? [])].map((v) => Math.round(v * 2) / 2))].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.6);
  };
  for (const [, , d] of DIRS) {
    const hor = d === "below" || d === "above";
    const ext = hor ? [wb[0], wb[2]] : [wb[1], wb[3]];
    const st = sideStations(d);
    // the far side's chain only where it says something the near side's doesn't (a wall on its own: both faces alike)
    if ((d === "above" || d === "right") && sideStations(d === "above" ? "below" : "left").join() === st.join()) continue;
    if (st.length > 2) dims.push({ side: d, stations: st, keys: [], keyFn: pk(hor ? "x" : "y", `plan-${d}`), total: ext[1] - ext[0], tier: 0 });
  }
  dims.push({ side: "below", stations: [wb[0], wb[2]], keys: [pk("x")(wb[0], wb[2])], overall: true, total: wb[2] - wb[0], tier: 1 });
  dims.push({ side: "left", stations: [wb[1], wb[3]], keys: [pk("y")(wb[1], wb[3])], overall: true, total: wb[3] - wb[1], tier: 1 });
  const hatch: HatchStyle = { angle: 45, gap: 0.7 };
  const draw = (pl: Placement): Prim[] => [
    ...(info.base ? [{ t: "poly" as const, pts: [[0, 0], [info.base[0], 0], info.base, [0, info.base[1]]].map((p) => toPage(pl, p as P2)), closed: true, w: W.thin, layer: "OUTLINE" as const, view }] : []),
    ...glass.map(([a, b]) => ({ t: "line" as const, a: toPage(pl, a), b: toPage(pl, b), w: W.thin, layer: "OUTLINE" as const, view })),
    ...info.others.map((o) => ({ t: "poly" as const, pts: o.corners.map((p) => toPage(pl, p)), closed: true, w: W.visible, layer: "OUTLINE" as const, view })),
  ];
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title: "FRAME PLAN", hatch: () => hatch, draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // tags: each wall's inside its middle, each opening's inside its gap; the free spot nearest
  const tagNear = (w: FrameWallInfo, x: number, size: P2, make: (c: P2) => Prim[]) => {
    const inward = w.r.outside === "left" ? -1 : 1;
    const base0 = toPage(pl, toPlan(w, x, inward > 0 ? w.D : 0)), base1 = toPage(pl, toPlan(w, x, inward > 0 ? 0 : w.D));
    const nn = toPage(pl, toPlan(w, x, inward > 0 ? w.D + 100 : -100)), base = base0;
    const d: P2 = [(nn[0] - base[0]) / Math.hypot(nn[0] - base[0], nn[1] - base[1]), (nn[1] - base[1]) / Math.hypot(nn[0] - base[0], nn[1] - base[1])];
    const t: P2 = [-d[1], d[0]];
    for (const side of [1, -1])
      for (const off of [2.5, 4.5, 7, 10, 14, 19])
        for (const sh of [0, 5, -5, 10, -10, 16, -16, 24, -24]) {
        const reach = Math.abs(d[0]) * size[0] / 2 + Math.abs(d[1]) * size[1] / 2, from = side > 0 ? base0 : base1;
        const c: P2 = [from[0] + side * d[0] * (off + reach) + t[0] * sh, from[1] + side * d[1] * (off + reach) + t[1] * sh];
        const box: Box = [c[0] - size[0] / 2 - 0.4, c[1] - size[1] / 2 - 0.4, c[0] + size[0] / 2 + 0.4, c[1] + size[1] / 2 + 0.4];
        if (!occ.free(box)) continue;
        const ps = make(c);
        addPrims(b, ps);
        occ.texts.push(box);
        return true;
      }
    return false;
  };
  for (const w of walls) {
    for (const h of w.holes) tagNear(w, (h.a + h.b) / 2, holeTagSize(h.tag), (c) => holeTag(c, h.tag, view));
    tagNear(w, w.L / 2, tagSize(w.tag), (c) => materialTag(c, w.tag, view).map((p) => ({ ...p, layer: "SYMBOLS" as const })));
  }
  for (const o of info.others) {
    const c = o.corners.reduce((s, p) => [s[0] + p[0] / o.corners.length, s[1] + p[1] / o.corners.length], [0, 0] as P2);
    const t = text(toPage(pl, c), o.name.toUpperCase(), TH.note, { anchor: "middle", base: "middle", layer: "NOTES", role: "label", view });
    if (occ.free(textBox(t))) (addPrims(b, [t]), occ.texts.push(textBox(t)));
  }
  // a size placed only where its writing is clear of everything already there (tried on a copy first)
  const located: [number, number, number][] = [];
  const tryDim = (spec: DimSpec, ext: Extent, id: string, total: number, square = false) => {
    const before = new Occupied(), trial = new Occupied();
    before.texts = [...occ.texts];
    before.lines = [...occ.lines];
    trial.texts = [...occ.texts];
    trial.lines = [...occ.lines];
    const got = placeDim(spec, lines, pl, ext, trial, id);
    if (!got || (square && got.tier) || got.prims.some((p) => (p.t === "text" && !before.free(textBox(p))) || (p.t === "line" && before.texts.some((x) => segHitsBox(p.a, p.b, x))))) return false;
    addPrims(b, got.prims);
    occ.texts = trial.texts;
    occ.lines = trial.lines;
    b.dims.push(...got.metas.map((m) => ({ ...m, chain: `${m.chain}=${r1(total)}` })));
    return true;
  };
  // interior walls (no face seen from outside): a chain along one side, and a size to the nearest wall on the other
  const interior = sq.filter((w) => !seen.get(w));
  for (const w of interior) {
    const bx = boxes.get(w)!, along = bx[2] - bx[0] >= bx[3] - bx[1] ? 0 : 1, across = 1 - along;
    const lo = across === 0 ? bx[0] : bx[1], hi = across === 0 ? bx[2] : bx[3];
    // the nearest wall each way across it, over the middle of its length
    const midA = along === 0 ? (bx[0] + bx[2]) / 2 : (bx[1] + bx[3]) / 2;
    const hit = (sgn: number) => {
      let best: { at: number; o: FrameWallInfo } | null = null;
      for (const [o, ob] of boxes) {
        if (o === w) continue;
        const [a0, a1, c0, c1] = along === 0 ? [ob[0], ob[2], ob[1], ob[3]] : [ob[1], ob[3], ob[0], ob[2]];
        if (!(a0 < midA && midA < a1)) continue;
        const at = sgn < 0 ? c1 : c0;
        if (sgn < 0 ? at <= lo + 0.5 && (!best || at > best.at) : at >= hi - 0.5 && (!best || at < best.at)) best = { at, o };
      }
      return best;
    };
    const near = [hit(-1), hit(1)];
    const gap = (i: number) => (near[i] ? Math.abs((i ? near[i]!.at : near[i]!.at) - (i ? hi : lo)) : Infinity);
    const locate = gap(0) <= gap(1) ? 0 : 1; // the size goes to the nearer wall; the chain along it on the other side
    const chainSide = 1 - locate;
    const holesAlong = w.holes.map((h) => [toPlan(w, h.a, 0)[along], toPlan(w, h.b, 0)[along]].sort((a, c) => a - c));
    const aLo = along === 0 ? bx[0] : bx[1], aHi = along === 0 ? bx[2] : bx[3];
    const st = [aLo, aHi, ...(sized ? holesAlong.flat() : [])];
    [chainSide, locate].some((cs) =>
      [0, 1, 2].some((tier) => {
        const sideName: Face["dir"] = across === 0 ? (cs ? "right" : "left") : cs ? "above" : "below";
        const face = cs ? hi : lo;
        const ext: Extent = { below: 0, above: 0, left: 0, right: 0 };
        ext[sideName] = across === 0 ? pl.ox + face * k : pl.oy + face * k;
        const spec: DimSpec = { side: sideName, stations: st, feet: st.map(() => face), keys: [], keyFn: pk(along === 0 ? "x" : "y", `plan-${w.tag}`), total: aHi - aLo, tier };
        return tryDim(spec, ext, `${view}.in-${w.tag}`, aHi - aLo);
      }),
    );
    const o = near[locate];
    if (!o) continue;
    // where along both walls they're solid, to measure square across between them
    const solidAt = (x: FrameWallInfo, t: number) => {
      const xb = boxes.get(x)!;
      const s0 = along === 0 ? xb[0] : xb[1], s1 = along === 0 ? xb[2] : xb[3];
      return t > s0 + 1 && t < s1 - 1 && !x.holes.some((h) => {
        const [p, q] = [toPlan(x, h.a, 0)[along], toPlan(x, h.b, 0)[along]].sort((a, c) => a - c);
        return t > p - 1 && t < q + 1;
      });
    };
    const from = locate ? hi : lo, to = o.at;
    if (located.some((x) => x[0] === across && Math.abs(Math.min(x[1], x[2]) - Math.min(from, to)) < 0.5 && Math.abs(Math.max(x[1], x[2]) - Math.max(from, to)) < 0.5)) continue;
    located.push([across, from, to]);
    for (const f of [0.25, 0.75, 0.4, 0.6, 0.15, 0.85]) {
      const t = aLo + (aHi - aLo) * f;
      if (!solidAt(w, t) || !solidAt(o.o, t)) continue;
      const sd: Face["dir"] = across === 0 ? "above" : "right";
      const e2: Extent = { below: 0, above: 0, left: 0, right: 0 };
      e2[sd] = (across === 0 ? pl.oy : pl.ox) + t * k - FIRST;
      const spec2: DimSpec = { side: sd, stations: [from, to], feet: [t, t], keys: [pk(across === 0 ? "x" : "y")(from, to)], overall: true, total: Math.abs(to - from), tier: 0 };
      if (tryDim(spec2, e2, `${view}.at-${w.tag}`, Math.abs(to - from), true)) break;
    }
  }
  // the hatching stops short of every size's lines that cross it (not one lying along a wall's own face)
  const wallLines = b.prims.flatMap((q) => (q.layer === "OUTLINE" && q.t === "poly" && q.view === view ? q.pts.slice(1).map((p, i) => [q.pts[i], p] as [P2, P2]) : []));
  const onFace = ([a, c]: [P2, P2]) => wallLines.some(([p, q]) => [a, c].every((x) => Math.abs((q[0] - p[0]) * (x[1] - p[1]) - (q[1] - p[1]) * (x[0] - p[0])) / (Math.hypot(q[0] - p[0], q[1] - p[1]) || 1) < 0.05));
  b.prims = gapHatch(b.prims, b.prims.flatMap((q) => (q.layer === "DIMS" && q.t === "line" && !onFace([q.a, q.b]) ? [[q.a, q.b] as [P2, P2]] : [])));
  // the front of the base, below everything else (there is no north point)
  const front = text([(vm.box[0] + vm.box[2]) / 2, b.box[1] - 4], "FRONT", TH.head, { anchor: "middle", base: "top", bold: true, layer: "NOTES", role: "note", view });
  addPrims(b, [front]);
  titleUnder(b, b.views[0], "P", "FRAME PLAN", scale);
  return { b, interior: interior.map((w) => w.tag) };
}

/** Writing on writing, or across a wall, anywhere in a block (the A6 rule, for choosing between layouts). */
function crowded(b: Block) {
  const ts = b.prims.filter((p): p is Text => p.t === "text").map((t) => { const x = textBox(t); return [x[0] + 0.4, x[1] + 0.4, x[2] - 0.4, x[3] - 0.4] as Box; });
  for (let i = 0; i < ts.length; i++) for (let j = i + 1; j < ts.length; j++) if (Math.min(ts[i][2], ts[j][2]) - Math.max(ts[i][0], ts[j][0]) > 0.25 && Math.min(ts[i][3], ts[j][3]) - Math.max(ts[i][1], ts[j][1]) > 0.25) return true;
  const walls = b.prims.flatMap((p) => (p.layer === "OUTLINE" && p.t === "poly" ? p.pts.slice(1).map((q, i) => [p.pts[i], q] as [P2, P2]) : []));
  return ts.some((t) => walls.some(([a, c]) => segHitsBox(a, c, t)));
}

/* ---------------- sheets ---------------- */

export type Page = { blocks: { b: Block; x: number; y: number }[]; subtitle: string; notes: string[]; legend: string[]; scale: number; frame: FrameSheet; schedule?: SheetMeta["schedule"] };

/** Blocks side by side with their tops level (across), or one above another each centred, as one block. */
export function join(bs: (Block | null)[], across: boolean, gap = 9): Block {
  const out = emptyBlock(), list = bs.filter((b): b is Block => !!b && Number.isFinite(b.box[0]));
  const width = Math.max(0, ...list.map(blockW));
  let at = 0;
  for (const b of list) {
    merge(out, across ? moveBlock(b, at - b.box[0], -b.box[3]) : moveBlock(b, (width - blockW(b)) / 2 - b.box[0], at - b.box[3]));
    at = across ? out.box[2] + gap : out.box[1] - gap;
  }
  return out;
}
export const AREA_W = AREA[2] - AREA[0], AREA_H = AREA[3] - AREA[1];
export const fitsArea = (b: Block) => blockW(b) <= AREA_W && blockH(b) <= AREA_H;
/** A block put in the middle of the drawing area. */
export const centre = (b: Block) => ({ b, x: (AREA[0] + AREA[2]) / 2 - (b.box[0] + b.box[2]) / 2, y: (AREA[1] + AREA[3]) / 2 - (b.box[1] + b.box[3]) / 2 });
/** The first arrangement that fits the drawing area. */
export const firstFit = (tries: Block[]) => tries.find(fitsArea) ?? null;

const memberRows = (marks: [number, number][], info: (mark: number) => PartInfo) => marks.map(([mark, qty]) => {
  const p = info(mark);
  return [String(mark), p.label, `${mm(p.W)} x ${mm(p.T)}`, mm(p.L), String(qty)];
});

/** A frame drawing set: the plan, each wall, the member schedule (an arrangement); or one wall and its table. */
export function makeFrameSet(inp: FrameSetInput): DrawingSet {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const m = inp.model, built = buildModel(m), { parts, marks } = analyseParts(m, built);
  const walls = frameWalls(m, inp.frames.filter((f) => (f.kind ?? "wall") === "wall"), parts);
  const roofs = frameRoofs(m, inp.frames.filter((f) => f.kind === "roof"), parts);
  const stairs = frameStairs(m, inp.frames.filter((f) => f.kind === "stair"), parts, built);
  const floors = frameFloors(m, inp.frames.filter((f) => f.kind === "floor"), parts, built);
  const decks = frameDecks(m, inp.frames.filter((f) => f.kind === "deck"), parts, built);
  const ceilings = frameCeilings(m, inp.frames.filter((f) => f.kind === "ceiling"), parts, built);
  const pergolas = framePergolas(m, inp.frames.filter((f) => f.kind === "pergola"), parts, built);
  if (!walls.length && !roofs.length && !stairs.length && !floors.length && !decks.length && !ceilings.length && !pergolas.length) throw new FrameError("There are no wall frames or roofs to draw.");
  neighbours(walls);
  const arr = m.arrangement;
  // (a roof gets sheets of its own, so it isn't an outline on the frame plan)
  const wallPieces = new Set([...walls.map((w) => w.piece), ...roofs.map((r) => r.piece)]);
  const others = (arr?.pieces ?? []).filter((pc) => !wallPieces.has(pc.name)).map((pc) => {
    const idx = pc.parts.map((id) => m.parts.findIndex((p) => p.id === id));
    const pts = idx.flatMap((i) => (built.parts[i]?.polys.length ? [built.parts[i].bbox.min, built.parts[i].bbox.max] : []));
    const bx = boxOf(pts.map((p) => [p[0], p[1]] as P2));
    return { name: pc.name, corners: [[bx[0], bx[1]], [bx[2], bx[1]], [bx[2], bx[3]], [bx[0], bx[3]]] as P2[] };
  });
  const info: FrameInfo = { walls, roofs, stairs, floors, decks, ceilings, pergolas, others, ...(arr?.base ? { base: [arr.base.size[0], arr.base.size[1]] as [number, number] } : {}), skewed: walls.filter((w) => !square(w)).map((w) => w.tag) };
  const firstOf = new Map<number, PartInfo>(marks.map((mk) => [mk.mark, mk.first]));
  const spec = (p: PartInfo) => materialOf(inp.materials, p);
  const timber = [...new Set([...walls.flatMap((w) => w.members.map((mb) => spec(parts[mb.index]))), ...roofs.flatMap((r) => r.members.map((mb) => spec(parts[mb.index]))), ...stairs.flatMap((r) => r.members.map((mb) => spec(r.parts[mb.index]))), ...[...floors, ...decks, ...ceilings, ...pergolas].flatMap((r) => r.members.map((mb) => spec(parts[mb.index])))])];
  const alone = !walls.length && !roofs.length;
  const standing = [
    "ALL DIMENSIONS IN MILLIMETRES. DO NOT SCALE FROM THIS DRAWING.",
    "VERIFY ALL DIMENSIONS ON SITE BEFORE FABRICATION.",
    "THIRD ANGLE PROJECTION.",
    `TIMBER: ${timber.length > 1 ? "AS SCHEDULED" : timber[0] === "TBC" ? "TO BE CONFIRMED" : timber[0]}.`,
    // (a stair with a guard in its model: the guard is drawn, so the note no longer says balustrades are by others)
    stairs.length && alone ? (stairs.some((s) => s.members.some((x) => /^(Newel|Handrail|Baluster)$/.test(x.name))) ? "STAIR SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. FIXINGS, ANY GUARD NOT MODELLED AND STRUCTURAL ADEQUACY BY OTHERS." : "STAIR SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. FIXINGS, BALUSTRADES NOT MODELLED AND STRUCTURAL ADEQUACY BY OTHERS.")
      : (floors.length || decks.length) && alone ? `${floors.length ? "FLOOR FRAME" : "DECK"} SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. FOOTINGS, FIXINGS, BRACING, SPANS AND STRUCTURAL ADEQUACY BY OTHERS.`
      : ceilings.length && alone ? "CEILING FRAME SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. FIXINGS, TIE-DOWNS, SPANS AND STRUCTURAL ADEQUACY BY OTHERS."
      : pergolas.length && alone ? "PERGOLA SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. FOOTINGS, FIXINGS, BRACING, SPANS AND STRUCTURAL ADEQUACY BY OTHERS."
      : "FRAMING SHOP DRAWING FOR FABRICATION AND SET-OUT ONLY. NOT A STRUCTURAL DESIGN OR CERTIFICATION. BRACING, TIE-DOWNS AND STRUCTURAL ADEQUACY BY OTHERS.",
    ...(inp.notes ?? []).map((n) => n.toUpperCase()),
  ];
  // does a list of notes go in the right-hand column without running into the revisions?
  // (as the column sets them out when it's tight: 3.4 a line, 0.5 between notes; its legend 6.5 a row; beside the
  // revisions at their full two lines, so notes that would shorten them go in a block on the sheet instead)
  const fits = (notes: string[], legend: string[]) => {
    const col = column({ notes, legend, abbrev: [], materials: [], grain: false }, inp, 1, 1, "WALL W1 FRAME", "1:50", false).prims;
    const rev = col.find((p): p is Text => p.t === "text" && p.s === "REVISIONS");
    if (!rev) return true;
    const room = FRAME[3] - 4 - (rev.at[1] + 1.6 + 3), width = FRAME[2] - COL_X - 6;
    const lines = notes.reduce((n, x) => n + wrap(x, TH.note, width - 6).length, 0);
    return 7.5 + lines * 3.4 + notes.length * 0.5 + (legend.length ? 11 + 6.5 * legend.length : 0) <= room - 1;
  };
  /** Notes for a sheet: the standing ones in the column, the rest too when they fit, else in a block on the sheet. */
  const split = (own: string[], legend: string[], title: string): { notes: string[]; block: Block[] } =>
    fits([...standing, ...own], legend) ? { notes: [...standing, ...own], block: [] } : { notes: standing, block: [notesBlock(title, own, 150)] };

  const pages: Page[] = [];
  // ---- each wall: its elevation at the largest scale that goes with its tables ----
  walls.forEach((w, wi) => {
    const view = `E${wi + 1}`;
    const counts = new Map<number, number>();
    for (const mb of w.members) counts.set(mb.mark, (counts.get(mb.mark) ?? 0) + 1);
    const table = [...counts].sort((a, b) => a[0] - b[0]);
    const memberHead = ["MARK", "NAME", "SECTION", "LENGTH", "QTY"], memberWords = [false, true, false, false, false];
    const rows = memberRows(table, (mk) => firstOf.get(mk)!);
    const half = Math.ceil(rows.length / 2);
    const M = tableBlock(`${w.tag} MEMBERS`, memberHead, rows, memberWords);
    const M2 = [tableBlock(`${w.tag} MEMBERS`, memberHead, rows.slice(0, half), memberWords), tableBlock(`${w.tag} MEMBERS, CONTINUED`, memberHead, rows.slice(half), memberWords)];
    const O = w.holes.length ? tableBlock(`${w.tag} OPENINGS`, ["TAG", "TYPE", "FROM START", "CLEAR WIDTH", "SILL", "HEAD", "LINTEL"], w.holes.map((h) => [h.tag, h.kind === "door" ? "DOOR" : "WINDOW", mm(h.a), mm(h.b - h.a), h.kind === "door" ? "0" : mm(h.sill), mm(h.head), h.lintel.toUpperCase().replace(/ X /g, " x ")]), [false, true, false, false, false, false, true]) : null;
    const { notes, block: extra } = split(wallNotes(w, inp.title, !!arr), [], `${w.tag} FRAMING NOTES`);
    const N = extra[0] ?? null;
    // the tables as a group: the member table beside the openings (and any notes), or split in two, or under them
    const S = O || N ? join([O, N], false) : null;
    const groups = [join([M, S], true), join([...M2, S], true), join([join(M2, true), S], false), join([M, join([O, N], true)], false)];
    const sched = arr ? undefined : table.map(([mark, qty]) => ({ mark, qty, T: firstOf.get(mark)!.T, W: firstOf.get(mark)!.W, L: firstOf.get(mark)!.L, material: spec(firstOf.get(mark)!) }));
    const frame: FrameSheet = { kind: "elevation", wall: w.tag, view, table: table.map(([mark, qty]) => ({ mark, qty })), tags: w.holes.map((h) => h.tag) };
    let page: Page | null = null;
    for (const sc of ELEVATION_SCALES) {
      const e = elevation(w, sc, view);
      if (!fitsArea(e.b)) continue;
      const got = firstFit(groups.flatMap((g) => [join([e.b, g], false), join([e.b, g], true)]));
      if (got) {
        page = { blocks: [centre(got)], subtitle: `WALL ${w.tag} FRAME`, notes, legend: [], scale: sc, frame, ...(sched ? { schedule: sched } : {}) };
        break;
      }
    }
    if (page) pages.push(page);
    else {
      // the elevation alone, at the largest scale it goes; its tables on a sheet of their own after it
      const sc = ELEVATION_SCALES.find((s) => fitsArea(elevation(w, s, view).b));
      if (!sc) throw new FrameError(`${w.tag} is too long to draw on an A3 sheet even at 1:100. Make it as two walls.`);
      const rest = firstFit(groups);
      if (!rest) throw new FrameError(`${w.tag}'s member table doesn't fit on a sheet.`);
      pages.push({ blocks: [centre(elevation(w, sc, view).b)], subtitle: `WALL ${w.tag} FRAME`, notes, legend: [], scale: sc, frame: { ...frame, table: [] } });
      pages.push({ blocks: [centre(rest)], subtitle: `WALL ${w.tag} MEMBERS`, notes, legend: [], scale: sc, frame: { kind: "schedule", wall: w.tag, table: frame.table }, ...(sched ? { schedule: sched } : {}) });
    }
    w.view = view;
  });
  // ---- the member schedule for the whole arrangement: a row a mark, the walls it's in ----
  if (arr && walls.length) {
    const used = new Map<number, Map<string, number>>();
    for (const w of walls) for (const mb of w.members) {
      const per = used.get(mb.mark) ?? new Map<string, number>();
      per.set(w.tag, (per.get(w.tag) ?? 0) + 1);
      used.set(mb.mark, per);
    }
    const all = [...used].sort((a, b) => a[0] - b[0]);
    const rows = all.map(([mark, per]) => [...memberRows([[mark, [...per.values()].reduce((a, c) => a + c, 0)]], (mk) => firstOf.get(mk)!)[0], per.size === walls.length && walls.length > 2 && new Set(per.values()).size === 1 ? `EVERY WALL (${[...per.values()][0]})` : [...per].map(([t, n]) => `${t} (${n})`).join(", ")]);
    const head = ["MARK", "NAME", "SECTION", "LENGTH", "QTY", "WALLS"], ww = [false, true, false, false, false, true];
    // as many rows a column as the sheet holds (a long walls list wraps), two columns a sheet, as many sheets as it takes
    const maxW = (AREA_W - 9) / 2 - 2;
    const chunks: string[][][] = [];
    for (let i = 0; i < rows.length; ) {
      let j = i + 1;
      while (j < rows.length && blockH(tableBlock("MEMBER SCHEDULE", head, rows.slice(i, j + 1), ww, maxW)) <= AREA_H - 2) j++;
      chunks.push(rows.slice(i, j));
      i = j;
    }
    for (let s = 0; s < chunks.length; s += 2) {
      const pair = chunks.slice(s, s + 2);
      const n = Math.ceil(chunks.length / 2), title = n > 1 ? `MEMBER SCHEDULE ${s / 2 + 1} OF ${n}` : "MEMBER SCHEDULE";
      const got = firstFit([join(pair.map((c, i) => tableBlock(i ? `${title}, CONTINUED` : title, head, c, ww, maxW)), true)]);
      if (!got) throw new FrameError("The member schedule doesn't fit on its sheets.");
      const marksHere = pair.flat().map((r) => Number(r[0]));
      pages.push({ blocks: [centre(got)], subtitle: n > 1 ? `MEMBER SCHEDULE ${s / 2 + 1} OF ${n}` : "MEMBER SCHEDULE", notes: [...standing, "QTY IS FOR THE WHOLE SET; WALLS SAYS HOW MANY GO IN EACH WALL. SECTIONS ARE DEPTH x THICKNESS, LENGTHS ARE CUT LENGTHS.", `PART MARKS ARE THE 3D MODEL'S PART NUMBERS IN ${inp.title.toUpperCase()}.`], legend: [], scale: 1, frame: { kind: "schedule", table: marksHere.map((mark) => ({ mark, qty: [...used.get(mark)!.values()].reduce((a, c) => a + c, 0) })) }, schedule: marksHere.map((mark) => ({ mark, qty: [...used.get(mark)!.values()].reduce((a, c) => a + c, 0), T: firstOf.get(mark)!.T, W: firstOf.get(mark)!.W, L: firstOf.get(mark)!.L, material: spec(firstOf.get(mark)!) })) });
    }
  }
  // ---- each roof: its plan, its section with the eave detail, its rafters, its schedule (roof-sheets.ts) ----
  for (const R of roofs) pages.push(...roofPages(R, { standing, split, firstOf, spec, title: inp.title, inArrangement: !!arr }));
  // ---- a stair: its plan, each flight, its strings laid flat, its schedule (stair-sheets.ts) ----
  for (const S of stairs) pages.push(...stairPages(S, { standing, split, firstOf, spec, title: inp.title, inArrangement: !!arr }));
  // ---- a floor frame or a deck: its plans, its sections, its members laid flat, its lists (platform-sheets.ts) ----
  for (const F of [...floors, ...decks]) pages.push(...platformPages(F, { standing, split, firstOf, spec, title: inp.title, inArrangement: !!arr }));
  // ---- a ceiling frame (ceiling-sheets.ts) or a pergola (pergola-sheets.ts): its plans, sections or elevations, members, lists ----
  for (const C of ceilings) pages.push(...ceilingPages(C, { standing, split, firstOf, spec, title: inp.title, inArrangement: !!arr }));
  for (const G of pergolas) pages.push(...pergolaPages(G, { standing, split, firstOf, spec, title: inp.title, inArrangement: !!arr }));
  if (arr && walls.length) {
    // ---- the plan first, with the sheet list ----
    const of = pages.length + 1;
    const list = [["1", inp.number, "FRAME PLAN AND SHEET LIST", inp.revision], ...pages.map((pg, i) => [String(i + 2), inp.number, pg.subtitle, inp.revision])];
    const index = tableBlock("SHEET LIST", ["SHEET", "DRAWING NO.", "TITLE", "REV"], list.map((r) => [`${r[0]}/${of}`, r[1], r[2], r[3]]), [false, true, true, false]);
    const plain = others.filter((o) => !stairs.some((s) => s.piece === o.name));
    const planOwn = [
      "PLAN SEEN FROM ABOVE, CUT THROUGH THE WALLS: OPENINGS SHOW AS GAPS (CLEAR HOLES BETWEEN JACK STUDS).",
      "OUTSIDE SIZES ARE TO THE OUTSIDE FACE OF THE FRAME. AN INSIDE WALL IS LOCATED FROM THE FACE OF THE WALL BESIDE IT.",
      "NO NORTH POINT IS GIVEN: THE FRONT OF THE BASE IS AT THE BOTTOM OF THE PLAN.",
      ...(info.base ? [`THE BASE (${mm(info.base[0])} x ${mm(info.base[1])}) IS THE THIN OUTLINE.`] : []),
      // (a stair that is a piece has sheets of its own: on the plan it is an outline, to show where it stands)
      ...(plain.length ? [`${words(plain.map((o) => o.name.toUpperCase()))} ${plain.length === 1 ? "IS" : "ARE"} NOT A WALL FRAME: OUTLINE ONLY, NO ELEVATION.`] : []),
      ...(stairs.some((s) => s.piece) ? [`${words(stairs.filter((s) => s.piece).map((s) => s.piece!.toUpperCase()))} (STAIR${stairs.filter((s) => s.piece).length > 1 ? "S" : ""} ${words(stairs.filter((s) => s.piece).map((s) => s.tag))}) ${stairs.filter((s) => s.piece).length === 1 ? "IS" : "ARE"} AN OUTLINE ON THIS PLAN: SEE ${stairs.filter((s) => s.piece).length === 1 ? "ITS" : "THEIR"} OWN SHEETS.`] : []),
      ...(info.skewed.length ? [`${words(info.skewed)} ${info.skewed.length === 1 ? "IS" : "ARE"} NOT SQUARE TO THE PLAN: SEE ${info.skewed.length === 1 ? "ITS ELEVATION" : "THEIR ELEVATIONS"} FOR SIZES.`] : []),
      ...(roofs.length ? [`THE ROOF${roofs.length > 1 ? "S" : ""} (${words(roofs.map((r) => r.tag))}) ${roofs.length > 1 ? "ARE" : "IS"} NOT DRAWN ON THIS PLAN: SEE ${roofs.length > 1 ? "THEIR" : "ITS"} OWN SHEETS.`] : []),
    ];
    // the largest scale it goes at with its openings sized and nothing crowded; else the walls' ends only (the openings
    // sized on the elevations); else the first that goes, for the checks to say what's wrong
    let planPage: Page | null = null;
    const tries = PLAN_SCALES.flatMap((sc) => [true, false].map((sized) => ({ sc, sized })));
    for (const pass of [true, false]) {
      for (const { sc, sized } of tries) {
        const p = plan(info, sc, "P", sized);
        if (!fitsArea(p.b) || (pass && crowded(p.b))) continue;
        const { notes, block } = split([...planOwn, ...(sized ? [] : ["AT THIS SCALE THE OPENINGS ARE SIZED ON EACH WALL'S ELEVATION; THE PLAN SIZES THE WALLS."])], ["frame"], "PLAN NOTES");
        const got = firstFit([join([p.b, join([index, ...block], false)], true), join([p.b, join([index, ...block], true)], false)]);
        if (!got) continue;
        planPage = { blocks: [centre(got)], subtitle: "FRAME PLAN AND SHEET LIST", notes, legend: ["frame"], scale: sc, frame: { kind: "plan", view: "P", tags: walls.flatMap((w) => [w.tag, ...w.holes.map((h) => h.tag)]), sized } };
        info.plan = { sheet: 1, view: "P", scale: sc };
        break;
      }
      if (planPage) break;
    }
    if (!planPage) throw new FrameError("The frame plan doesn't fit on an A3 sheet even at 1:200.");
    pages.unshift(planPage);
  }
  // ---- each sheet: its blocks, the frame, the scale bar, the column ----
  const of = pages.length;
  let logoAt: [number, number, number, number] = [0, 0, 0, 0];
  const sheets: Sheet[] = pages.map((pg, i) => {
    const prims: Prim[] = [];
    const meta: SheetMeta = { number: inp.number, revision: inp.revision, sheet: i + 1, of, title: `${inp.title} – ${pg.subtitle}`, scaleText: "", views: [], dims: [], markers: [], balloons: [], fields: {}, revisions: inp.revisions, notes: [], blocks: [], frame: pg.frame };
    for (const bl of pg.blocks) {
      const mb = moveBlock(bl.b, bl.x, bl.y);
      meta.blocks!.push(mb.box);
      prims.push(...mb.prims);
      meta.views.push(...mb.views);
      meta.dims.push(...mb.dims);
      meta.balloons.push(...mb.balloons);
    }
    const scales = [...new Set(meta.views.map((v) => v.scale))];
    meta.scaleText = scales.length === 1 ? `1:${scales[0]}` : scales.length ? "AS SHOWN" : "NOT TO SCALE";
    if (pg.schedule) meta.schedule = pg.schedule;
    prims.push({ t: "poly", pts: [[FRAME[0], FRAME[1]], [FRAME[2], FRAME[1]], [FRAME[2], FRAME[3]], [FRAME[0], FRAME[3]]], closed: true, w: W.border, layer: "BORDER" });
    if (scales.length) prims.push(...scaleBar([AREA[0], FRAME[1] + 4], scales[0]));
    const col = column({ notes: pg.notes, legend: pg.legend, abbrev: [], materials: [], grain: false }, inp, i + 1, of, pg.subtitle, meta.scaleText);
    logoAt = col.logoAt;
    prims.push(...col.prims);
    meta.notes = pg.notes;
    meta.fields = { company: inp.company ?? "", project: inp.project, client: inp.client, title: meta.title, number: inp.number, sheet: `${i + 1}/${of}`, scale: meta.scaleText, size: "A3", date: inp.date, drawn: inp.drawn, checked: inp.checked ?? "", revision: inp.revision, status: inp.status };
    return { prims, meta };
  });
  sheets.forEach((sh) => {
    const w = walls.find((x) => x.tag === sh.meta.frame?.wall && sh.meta.frame?.kind === "elevation");
    if (w) w.sheet = sh.meta.sheet;
    const r = roofs.find((x) => x.tag === sh.meta.frame?.roof);
    if (r) r.sheets.push(sh.meta.sheet);
    const st = stairs.find((x) => x.tag === sh.meta.frame?.stair);
    if (st) st.sheets.push(sh.meta.sheet);
    const fl = floors.find((x) => x.tag === sh.meta.frame?.floor) ?? decks.find((x) => x.tag === sh.meta.frame?.deck) ?? ceilings.find((x) => x.tag === sh.meta.frame?.ceiling) ?? pergolas.find((x) => x.tag === sh.meta.frame?.pergola);
    if (fl) fl.sheets.push(sh.meta.sheet);
  });
  const ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return { model: m, sheets, parts, marks, built, ms, logoAt, joints: { insts: [], types: [], buttsInScheduleOnly: false }, details: [], extras: [], frames: info };
}
