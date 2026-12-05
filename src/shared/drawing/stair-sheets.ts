// Stair drawings: the sheets for a stair made by the stair maker (src/workshop/stair.ts), drawn by frames.ts with the
// frame drawings' title block, notes and checks, from the model's own parts, measured:
//   - the plan: the whole stair seen from above, each flight's way up, the landing, the overall sizes;
//   - each flight seen from its right-hand side going up: the goings as running sizes from the face of the first riser,
//     every tread's level above the lower floor, where its strings start and stop, its pitch, and a step at a larger
//     scale with its rise, going and thicknesses;
//   - each different string laid flat: every mark along its top edge as a running size from the foot's long point, its
//     end cuts and their angles (a cut string's level and plumb cuts; a housed string's housings, each in a table);
//   - the member schedule, the steps of each flight, and the strings' cuts.
// Every number is measured from the model's solids or is a cut the model records. Checks: frame-checks.ts (F9, F10).
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import { type V3, apply } from "../model3d/math.js";
import { type ViewDir, type ViewLines, VIEWS, drawView, partEdges, prepare } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, FIRST, GAP, Occupied, PAST, TICK, leaderNote } from "./dims.js";
import { type Box, DASH, type DimMeta, type P2, type Prim, TH, W, mm, textBox, textWidth } from "./prims.js";
import { type Placement, arrow, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, key, placeView, titleUnder } from "./blocks.js";
import { AREA_W, type FrameSheet, type FrameWall, FrameError, type Page, centre, firstFit, fitsArea, join, levelsRight, placeMark, runningBelow, tableBlock } from "./frames.js";
import type { RoofCtx, RoofView } from "./roof-sheets.js";
import { type StairMade, makeStair } from "../../workshop/stair.js";

export const STAIR_SCALES = [10, 20, 25, 50, 100] as const;
export const STAIR_DETAIL_SCALES = [5, 10] as const;

type Tread = { index: number; front: number; back: number; bottom: number; top: number };
type Riser = { index: number; face: number; back: number; z0: number; z1: number };
/** A flight as its parts measure, along its own way up (u) and above the lower floor (z). */
export type StairFlight = {
  id: string;
  /** degrees: its heading on the plan, and its strings' slope (both the strings' own turn in the model) */
  turn: number;
  pitch: number;
  /** the parts its view shows: its own, and the landing's */
  idx: number[];
  own: number[];
  treads: Tread[];
  risers: Riser[];
  strings: number[];
  /** where its goings are measured from and to: riser faces (closed risers), else the nosings */
  faces: number[];
  closed: boolean;
  /** every level a foot lands on, from where it starts to where it arrives */
  levels: number[];
  /** the level it arrives at: the landing's top, or the floor above as given (not a part of the model) */
  arrives: { z: number; what: string } | null;
  /** its strings' ends along it, and the height of their feet */
  s0: number;
  s1: number;
  toe: number;
  lines?: ViewLines;
  inside?: ViewLines;
};
/** A string laid flat, as its part measures: the marks along its top edge and its end cuts. */
export type StringDrawn = {
  mark: number;
  index: number;
  count: number;
  ids: string[];
  flight: string;
  housed: boolean;
  /** the pair is one as drawn and one opposite hand (housings on facing sides) */
  handed: boolean;
  lines: ViewLines;
  L: number;
  D: number;
  T: number;
  pitch: number;
  /** the foot's end: 0 (drawn on the left) or L */
  origin: number;
  /** points on the top edge to mark, each [along, across] in the view */
  tips: P2[];
  heels: P2[];
  toe: P2;
  top: P2;
  under: [number, number];
  edge: [number, number];
  /** a housed string's housings: the top front corner of each, and its size */
  housings: { step: number; kind: string; at: P2; length: number; height: number; depth: number }[];
};
export type StairInfo = {
  tag: string;
  made: StairMade;
  built: BuiltModel;
  parts: PartInfo[];
  /** each part of the model with its part number there */
  members: { index: number; mark: number; id: string; name: string }[];
  flights: StairFlight[];
  strings: StringDrawn[];
  landing: number[];
  views: Record<string, RoofView>;
  /** what each flight's view says, for check F10: the levels and the goings' running sizes */
  said: Record<string, { flight: string; levels: number[]; run: number[] }>;
  /** what each string's view says: the running sizes along its top edge */
  marked: Record<string, { mark: number; run: number[] }>;
  plan?: ViewLines;
  sheets: number[];
};

const RAD = Math.PI / 180;
const r1 = (v: number) => Math.round(v * 10) / 10;
const deg = (v: number) => `${r1(v)}°`;
const same = (xs: number[], tol = 0.05) => xs.every((v) => Math.abs(v - xs[0]) <= tol);
const diffs = (xs: number[]) => xs.slice(1).map((v, i) => v - xs[i]);
const uniq = (xs: number[], tol = 0.5) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > tol);
const dirOf = (turn: number): { U: V3; A: V3; dir: ViewDir } => {
  const ca = Math.round(Math.cos(turn * RAD)), sa = Math.round(Math.sin(turn * RAD));
  return { U: [ca, sa, 0], A: [-sa, ca, 0], dir: { f: [-sa, ca, 0], right: [ca, sa, 0], up: [0, 0, 1] } };
};

/* ---------------- the stair, from the values it was made from, measured from its parts ---------------- */

/** Each stair made again from its values and matched part by part to the model drawn; a mismatch is refused. */
export function frameStairs(m: ModelPayload, frames: FrameWall[], parts: PartInfo[], built: BuiltModel): StairInfo[] {
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The stair");
    if (f.piece !== null) throw new FrameError(`${f.piece}: a stair is drawn from its own model, not as a piece of an arrangement.`);
    const made = makeStair(f.params);
    if ("error" in made) throw new FrameError(`${tag}: its values can't be made into a stair now (${made.error}).`);
    const stale = () => new FrameError(`${tag}'s model doesn't match its own values. Make it again with change_stair, then draw again.`);
    // (compared whatever order a saved model keeps a solid's values in)
    const sorted = (_k: string, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
    const shape = (p: ModelPayload["parts"][number]) => JSON.stringify([p.id, p.stock, p.at ?? [0, 0, 0], p.rot ?? [0, 0, 0], p.cuts ?? []], sorted);
    if (m.parts.length !== made.payload.parts.length || made.payload.parts.some((p, i) => shape(p) !== shape(m.parts[i]))) throw stale();
    const ext = (i: number, d: V3): [number, number] => {
      let lo = Infinity, hi = -Infinity;
      for (const poly of built.parts[i].polys) for (const v of poly.v) {
        const t = v[0] * d[0] + v[1] * d[1] + v[2] * d[2];
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
      return [lo, hi];
    };
    const Z: V3 = [0, 0, 1];
    const landing = m.parts.flatMap((p, i) => (/^L-/.test(p.id) ? [i] : []));
    const deck = m.parts.findIndex((p) => p.id === "L-deck");
    const ids = [...new Set(m.parts.flatMap((p) => /^(F\d+)-/.exec(p.id)?.[1] ?? []))];
    const flights = ids.map((id, fi): StairFlight => {
      const own = m.parts.flatMap((p, i) => (p.id.startsWith(`${id}-`) ? [i] : []));
      const strings = own.filter((i) => m.parts[i].name === "Stringer" || m.parts[i].name === "Carriage");
      if (!strings.length) throw stale();
      const rot = m.parts[strings[0]].rot ?? [0, 0, 0], turn = rot[2], pitch = -rot[1], { U } = dirOf(turn);
      const treads = own.filter((i) => m.parts[i].name === "Tread").map((i) => ({ index: i, front: ext(i, U)[0], back: ext(i, U)[1], bottom: ext(i, Z)[0], top: ext(i, Z)[1] })).sort((a, b) => a.front - b.front);
      const risers = own.filter((i) => m.parts[i].name === "Riser").map((i) => ({ index: i, face: ext(i, U)[0], back: ext(i, U)[1], z0: ext(i, Z)[0], z1: ext(i, Z)[1] })).sort((a, b) => a.face - b.face);
      const last = fi === ids.length - 1, deckTop = deck >= 0 ? ext(deck, Z)[1] : 0;
      const base = fi === 0 ? 0 : deckTop;
      const arrives = !last ? { z: deckTop, what: "LANDING" } : { z: made.facts.total_rise_mm, what: "FLOOR ABOVE (AS GIVEN)" };
      const tops = treads.map((t) => t.top);
      const levels = uniq([base, ...tops, arrives.z], 0.05);
      const closed = risers.length > 0;
      const faces = closed ? risers.map((r) => r.face) : [...treads.map((t) => t.front), ...(!last && deck >= 0 ? [ext(deck, U)[0]] : [])];
      return {
        id, turn, pitch, own, idx: [...own, ...landing], treads, risers, strings, faces, closed, levels,
        arrives: tops.some((t) => Math.abs(t - arrives.z) < 0.05) ? null : arrives,
        s0: Math.min(...strings.map((i) => ext(i, U)[0])), s1: Math.max(...strings.map((i) => ext(i, U)[1])), toe: Math.min(...strings.map((i) => ext(i, Z)[0])),
      };
    });
    const S: StairInfo = { tag, made, built, parts, members: m.parts.map((p, i) => ({ index: i, mark: parts[i].mark, id: p.id, name: p.name })), flights, strings: [], landing, views: {}, said: {}, marked: {}, sheets: [] };
    const marks = [...new Set(flights.flatMap((F) => F.strings.map((i) => parts[i].mark)))];
    S.strings = marks.map((mk) => stringDrawn(S, m, mk));
    return S;
  });
}

/**
 * A long member as it lies flat on the page, seen square on to its side: its true outline from its solid, its top edge
 * up and its low end on the left where a true view has it so (from the front or the back, as it lies or turned end for
 * end on the page), and nothing hidden where one of the alike members can be seen that way (a handed pair's housings).
 * hiddenWeight: how much a view with hidden lines counts against it (a string's housings must be seen, so it outweighs
 * which end is on the left; a rafter's cheek cut may show dashed, so there it only settles a tie).
 * from "either": seen square on to its edge instead (across its thickness) when only that view shows a cut at an angle
 * (a mitre across the thickness of a member that lies on its edge); face says which view it is.
 * from "notch": seen from whichever of the two shows a cut as a step in its outline (a housing in one face of a post).
 */
export function layFlat(parts: PartInfo[], idx: number[], hiddenWeight = 4, from: "side" | "either" | "notch" = "side"): { index: number; lines: ViewLines; L: number; D: number; seen: (d: V3) => P2; face: "side" | "edge" } {
  type Seen = { index: number; flip: boolean; turn: boolean; hl: ViewLines; score: number; face: "side" | "edge" };
  let pick: Seen | null = null;
  const stepped = (hl: ViewLines) => hl.chains.some((c) => c.kind === "visible" && c.pts.some((p) => p[0] > hl.min[0] + 0.05 && p[0] < hl.max[0] - 0.05 && p[1] > hl.min[1] + 0.05 && p[1] < hl.max[1] - 0.05));
  const angled = (hl: ViewLines) => hl.chains.some((c) => c.pts.some((p, i) => i > 0 && Math.abs(p[0] - c.pts[i - 1][0]) > 0.05 && Math.abs(p[1] - c.pts[i - 1][1]) > 0.05));
  for (const index of idx) {
    const q = parts[index], o = apply(q.toDraw, [0, 0, 0]), along = apply(q.toDraw, [1000, 0, 0])[0] - o[0], across = apply(q.toDraw, [0, 0, 1000])[2] - o[2];
    for (const face of from !== "side" ? (["side", "edge"] as const) : (["side"] as const))
      for (const flip of [false, true]) {
        const hl = drawView([partEdges(q.polys, index)], face === "side" ? (flip ? VIEWS.back : VIEWS.front) : flip ? VIEWS.bottom : VIEWS.top);
        const hidden = hl.chains.some((c) => c.kind === "hidden");
        for (const turn of [false, true]) {
          const footLeft = face === "side" ? along > 0 !== flip !== turn : along > 0 !== turn, topUp = face === "side" ? across > 0 !== turn : true;
          const score = (hidden ? hiddenWeight : 0) + (topUp ? 0 : 2) + (footLeft ? 0 : 1) + (from === "either" && !angled(hl) ? 8 : 0) + (from === "notch" && !stepped(hl) ? 8 : 0);
          if (!pick || score < pick.score) pick = { index, flip, turn, hl, score, face };
        }
      }
  }
  const { index, flip, turn, hl, face } = pick as Seen;
  const sg = turn ? -1 : 1, u0 = turn ? -hl.max[0] : hl.min[0], v0 = turn ? -hl.max[1] : hl.min[1];
  const L = hl.max[0] - hl.min[0], D = hl.max[1] - hl.min[1];
  const lines: ViewLines = { ...hl, chains: hl.chains.map((c) => ({ ...c, pts: c.pts.map((p) => [sg * p[0] - u0, sg * p[1] - v0] as P2) })), min: [0, 0], max: [L, D] };
  return { index, lines, L, D, face, seen: (d) => (face === "side" ? [sg * (flip ? -d[0] : d[0]) - u0, sg * d[2] - v0] : [sg * d[0] - u0, sg * (flip ? -d[1] : d[1]) - v0]) };
}

/** One string as it lies flat with its stepped (or housed) face up: its outline, and what to mark on it. */
function stringDrawn(S: StairInfo, m: ModelPayload, mark: number): StringDrawn {
  const inst = S.members.filter((x) => x.mark === mark);
  // (seen from the side its housings are cut in; of a handed pair, the one that lies foot left with its housings up)
  const { index, lines, L, D, seen } = layFlat(S.parts, inst.map((x) => x.index));
  const pi = S.parts[index], part = m.parts[index];
  /** A point of the model, as this view has it. */
  const fromModel = (p: V3): P2 => seen(apply(pi.modelToDraw, p));
  const fromOwn = (a: number, b: number): P2 => seen(apply(pi.toDraw, [a, 0, b]));
  const F = S.flights.find((x) => x.strings.includes(index))!;
  const pts = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const one = (ps: P2[]) => ps.filter((p, i) => ps.findIndex((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05) === i);
  // the foot is the end the flight starts from: the low end of the string's own length
  const origin = fromOwn(0, 0)[0] < L / 2 ? 0 : L;
  const from = (p: P2) => Math.abs(p[0] - origin);
  const onTop = one(pts.filter((p) => Math.abs(p[1] - D) < 0.05)).sort((a, b) => from(a) - from(b));
  const onUnder = pts.filter((p) => Math.abs(p[1]) < 0.05).map((p) => p[0]);
  const ends = one(pts).sort((a, b) => from(a) - from(b));
  const housed = (part.cuts ?? []).some((c) => c.type === "prism" && c.depth < (part.stock.type === "prism" ? part.stock.depth : Infinity));
  // a cut string: each step's cut meets the top edge at a point, and its level and plumb cuts meet at a heel
  const heels = housed ? [] : (part.cuts ?? []).flatMap((c) => (c.type === "prism" ? [c.points.map(([a, b]) => fromOwn(a, b)).sort((p, q) => p[1] - q[1])[0]] : [])).sort((a, b) => from(a) - from(b));
  const fl = S.made.facts.flights.find((x) => x.id === F.id)!, { U, A } = dirOf(F.turn);
  const world = (x: number, y: number, z: number): V3 => [fl.origin_mm[0] + U[0] * x + A[0] * y, fl.origin_mm[1] + U[1] * x + A[1] * y, fl.origin_mm[2] + z];
  const sf = S.made.facts.stringers.find((q) => q.id === part.id);
  const housings = (sf?.housings ?? []).map((h) => ({ step: h.step, kind: h.kind, at: fromModel(world(h.position_mm[0], h.position_mm[1], h.position_mm[2] + h.size_mm[2])), length: h.size_mm[0], height: h.size_mm[2], depth: h.depth_mm }));
  // one of a pair with its housings on the other face is the opposite hand
  const near = (i: number) => (m.parts[i].cuts ?? []).some((c) => c.type === "prism" && (c.at?.[1] ?? 0) < 0);
  return {
    mark, index, count: inst.length, ids: inst.map((x) => x.id), flight: F.id, housed, handed: housed && new Set(inst.map((x) => near(x.index))).size > 1,
    lines, L, D, T: pi.T, pitch: F.pitch, origin, tips: housed ? [] : onTop, heels, toe: ends[0], top: ends.at(-1)!,
    under: [Math.min(...onUnder), Math.max(...onUnder)], edge: [Math.min(...onTop.map((p) => p[0])), Math.max(...onTop.map((p) => p[0]))], housings,
  };
}

/* ---------------- small pieces ---------------- */

/** A view's edges and extra stations, kept for check F1. */
function stations(lines: ViewLines, extra: { across?: number[]; up?: number[] } = {}): RoofView {
  const pts = lines.chains.flatMap((c) => c.pts);
  return { across: [...pts.map((p) => p[0]), ...(extra.across ?? [])], up: [...pts.map((p) => p[1]), ...(extra.up ?? [])] };
}
function note(b: Block, occ: Occupied, tip: P2, s: string, view: string, prefer: P2[] = []) {
  const n = leaderNote(tip, s, occ, view, prefer);
  if (n) addPrims(b, n.prims);
  return !!n;
}
/** Places for a note's shelf end, nearest its tip first, where its words would lie inside an area of the page. */
function spots(tip: P2, s: string, area: Box, step = 4): P2[] {
  const ls = s.split("\n"), tw = Math.max(...ls.map((l) => textWidth(l, TH.note))), drop = (ls.length - 1) * (TH.note + 1.4) + 2;
  const out: P2[] = [];
  for (let y = area[1] + drop; y <= area[3] - 2; y += step)
    for (let x = area[0]; x <= area[2]; x += step) {
      const x0 = x >= tip[0] ? x + 3.8 : x - 3.8 - tw;
      if (x0 < area[0] || x0 + tw > area[2] || Math.hypot(x - tip[0], y - tip[1]) < 7) continue;
      out.push([x, y]);
    }
  const far = (p: P2) => Math.hypot(p[0] - tip[0], p[1] - tip[1]);
  return out.sort((p, q) => far(p) - far(q)).slice(0, 500);
}

/** A part's box on the page, as a view along dir has it. */
function pageBox(S: StairInfo, i: number, dir: ViewDir, pl: Placement): Box {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const poly of S.built.parts[i].polys) for (const v of poly.v) {
    const p = toPage(pl, [v[0] * dir.right[0] + v[1] * dir.right[1] + v[2] * dir.right[2], v[0] * dir.up[0] + v[1] * dir.up[1] + v[2] * dir.up[2]]);
    x0 = Math.min(x0, p[0]);
    y0 = Math.min(y0, p[1]);
    x1 = Math.max(x1, p[0]);
    y1 = Math.max(y1, p[1]);
  }
  return [x0, y0, x1, y1];
}
/** A mark on each kind of member a view shows, beside one of them: the fewest first. */
function markAll(S: StairInfo, b: Block, occ: Occupied, view: string, idx: number[], dir: ViewDir, pl: Placement, near: P2, body?: (i: number) => P2 | null): number[] {
  const rects = new Map<number, Box[]>();
  for (const i of idx) {
    const mk = S.parts[i].mark, q = pageBox(S, i, dir, pl);
    // a sloping member's mark goes to its middle, where its box's middle is on it
    const at = body?.(i);
    rects.set(mk, [...(rects.get(mk) ?? []), at ? [at[0] - 0.2, at[1] - 0.1, at[0] + 0.2, at[1] + 0.1] : q]);
  }
  const missing: number[] = [];
  for (const [mark, rs] of [...rects].sort((a, c) => a[1].length - c[1].length || a[0] - c[0])) {
    const got = placeMark(occ, rs, mark, view, near);
    if (!got) {
      missing.push(mark);
      continue;
    }
    addPrims(b, got.prims);
    b.balloons.push({ mark, at: got.at, view });
  }
  return missing;
}

/** Running sizes along the top of a view, from an origin: a value at each station, reading up, its line from the foot. */
export function runningAbove(b: Block, occ: Occupied, pl: Placement, top: number, origin: P2, stations: P2[], label: string, keyOf: (a: number, b: number) => string, chain: string): DimMeta[] {
  const view = pl.view, y = top + FIRST, o = toPage(pl, origin);
  const st = stations.filter((s) => Math.abs(s[0] - origin[0]) > 0.5).sort((a, c) => Math.abs(a[0] - origin[0]) - Math.abs(c[0] - origin[0]));
  if (!st.length) return [];
  const far = toPage(pl, st[st.length - 1])[0];
  const prims: Prim[] = [{ t: "line", a: [Math.min(o[0], far), y], b: [Math.max(o[0], far), y], w: W.thin, layer: "DIMS", view }, { t: "circle", c: [o[0], y], r: 1.1, w: W.thin, layer: "DIMS", view }, { t: "line", a: [o[0], o[1] + GAP], b: [o[0], y + PAST], w: W.thin, layer: "DIMS", view }];
  for (const s of st) {
    const p = toPage(pl, s);
    prims.push({ t: "line", a: [p[0], p[1] + GAP], b: [p[0], y + PAST], w: W.thin, layer: "DIMS", view }, { t: "line", a: [p[0] - TICK, y - TICK], b: [p[0] + TICK, y + TICK], w: W.visible, layer: "DIMS", view });
  }
  addPrims(b, prims);
  occ.addPrims(prims);
  const metas: DimMeta[] = [];
  let last: Box | null = null;
  for (const s of st) {
    const p = toPage(pl, s), val = Math.abs(s[0] - origin[0]);
    const make = (dx: number) => text([p[0] + dx, y + PAST + 0.7], mm(val), TH.note, { anchor: "start", base: "middle", rot: 90, layer: "DIMS", role: "dim", view });
    let t = make(0);
    for (const dx of [0, 1, -1, 2, -2, 3, -3].map((n) => n * (TH.note + 1))) {
      const c = make(dx);
      if (!occ.free(textBox(c)) || (last && Math.min(textBox(c)[2], last[2]) - Math.max(textBox(c)[0], last[0]) > -0.2)) continue;
      t = c;
      if (dx) addPrims(b, [{ t: "line", a: [p[0], y + PAST], b: [p[0] + dx, y + PAST + 0.6], w: W.thin, layer: "DIMS", view }]);
      break;
    }
    addPrims(b, [t]);
    occ.texts.push((last = textBox(t)));
    metas.push({ view, line: [[o[0], y], [p[0], y]], text: textBox(t), value: val, key: keyOf(origin[0], s[0]), chain: `${chain}~running`, feet: [o, p] });
  }
  const left = o[0] <= far;
  const t = text([o[0] + (left ? -2.2 : 2.2), y], label, TH.note, { anchor: left ? "end" : "start", base: "middle", layer: "DIMS", role: "note", view });
  if (occ.free(textBox(t))) (addPrims(b, [t]), occ.texts.push(textBox(t)));
  return metas;
}

/* ---------------- the plan ---------------- */

export function stairPlan(S: StairInfo, scale: number, view: string): { b: Block; missing: number[] } {
  const k = 1 / scale;
  const lines = (S.plan ??= drawView(prepare(S.built), VIEWS.top));
  const bb = S.built.bbox, x0 = bb.min[0], x1 = bb.max[0], y0 = bb.min[1], y1 = bb.max[1];
  const box = (idx: number[]) => {
    const bs = idx.map((i) => S.built.parts[i].bbox);
    return [Math.min(...bs.map((q) => q.min[0])), Math.min(...bs.map((q) => q.min[1])), Math.max(...bs.map((q) => q.max[0])), Math.max(...bs.map((q) => q.max[1]))];
  };
  // along each side: the whole stair, each flight's width, and the landing's deck
  const wide = S.flights.map((F) => ({ g: box(F.treads.map((t) => t.index)), alongX: Math.abs(dirOf(F.turn).U[0]) > 0.5 }));
  const deck = S.landing.length ? box(S.landing.filter((i) => S.members[i].name === "Landing deck")) : null;
  const xs = uniq([x0, x1, ...wide.filter((q) => !q.alongX).flatMap((q) => [q.g[0], q.g[2]]), ...(deck ? [deck[0], deck[2]] : [])]);
  const ys = uniq([y0, y1, ...wide.filter((q) => q.alongX).flatMap((q) => [q.g[1], q.g[3]]), ...(deck ? [deck[1], deck[3]] : [])]);
  const kx = (a: number, c: number) => key(`${S.tag}-plan`, "x", a, c), ky = (a: number, c: number) => key(`${S.tag}-plan`, "y", a, c);
  const dims: DimSpec[] = [];
  if (xs.length > 2) dims.push({ side: "below", stations: xs, keys: [], keyFn: kx, total: x1 - x0, tier: 0 });
  dims.push({ side: "below", stations: [x0, x1], keys: [kx(x0, x1)], overall: true, total: x1 - x0, tier: xs.length > 2 ? 1 : 0 });
  if (ys.length > 2) dims.push({ side: "left", stations: ys, keys: [], keyFn: ky, total: y1 - y0, tier: 0 });
  dims.push({ side: "left", stations: [y0, y1], keys: [ky(y0, y1)], overall: true, total: y1 - y0, tier: ys.length > 2 ? 1 : 0 });
  const title = `${S.tag} STAIR PLAN`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // the way up each flight: a line along its middle from the first nosing, an arrow at the top, the flight's name
  for (const F of S.flights) {
    const { U, A } = dirOf(F.turn);
    const across = F.treads.flatMap((t) => { const q = S.built.parts[t.index].bbox; return [q.min[0] * A[0] + q.min[1] * A[1], q.max[0] * A[0] + q.max[1] * A[1]]; });
    const w = (Math.min(...across) + Math.max(...across)) / 2;
    const at = (u: number): P2 => toPage(pl, [u * U[0] + w * A[0], u * U[1] + w * A[1]]);
    const a = at(F.treads[0].front), e = at(F.treads.at(-1)!.back);
    const d: P2 = [U[0], U[1]];
    const ps: Prim[] = [{ t: "line", a, b: [e[0] - d[0] * 2, e[1] - d[1] * 2], w: W.thin, layer: "NOTES", view }, arrow(e, d, "NOTES"), { t: "circle", c: a, r: 0.6, fill: true, w: 0, layer: "NOTES", view }];
    addPrims(b, ps);
    occ.addPrims(ps.slice(0, 1));
    // its name on its first tread beside the line, else before its first nosing, else beside the stair with a leader
    const s = `${F.id} UP`, m1 = at((F.treads[0].front + F.treads[0].back) / 2);
    const tries = [
      d[1] ? text([m1[0] + 1.6, m1[1]], s, TH.note, { anchor: "start", base: "middle", bold: true, layer: "NOTES", role: "label", view }) : text([m1[0] + d[0] * 0.5, m1[1] + 1.3], s, TH.note, { anchor: "middle", base: "baseline", bold: true, layer: "NOTES", role: "label", view }),
      text([a[0] - d[0] * 2.2, a[1] - d[1] * 2.2 - (d[1] > 0 ? TH.note : 0)], s, TH.note, { anchor: d[0] > 0 ? "end" : d[0] < 0 ? "start" : "middle", base: d[1] ? "baseline" : "middle", bold: true, layer: "NOTES", role: "label", view }),
    ];
    const t = tries.find((x) => occ.free(textBox(x)));
    if (t) (addPrims(b, [t]), occ.texts.push(textBox(t)));
    else note(b, occ, m1, s, view);
  }
  if (S.landing.length) {
    const g = box(S.landing), c = toPage(pl, [(g[0] + g[2]) / 2, (g[1] + g[3]) / 2]);
    const t = text(c, "LANDING", TH.note, { anchor: "middle", base: "middle", layer: "NOTES", role: "label", view });
    if (occ.free(textBox(t))) (addPrims(b, [t]), occ.texts.push(textBox(t)));
    else note(b, occ, c, "LANDING", view);
  }
  // a mark on each kind of member seen from above
  const seen = S.members.filter((x) => /^(Tread|Landing deck|Newel|Handrail|Baluster)$/.test(x.name) || S.strings.some((q) => q.housed && q.mark === x.mark)).map((x) => x.index);
  const missing = markAll(S, b, occ, view, seen, VIEWS.top, pl, [(vm.box[0] + vm.box[2]) / 2, (vm.box[1] + vm.box[3]) / 2]);
  titleUnder(b, vm, "P", title, scale);
  S.views[view] = stations(lines);
  return { b, missing };
}

/* ---------------- a flight seen from its side, and a step at a larger scale ---------------- */

/** The flight's linework: its parts and the landing's as they are seen, and the lower floor's line under them. */
function flightLines(S: StairInfo, F: StairFlight): ViewLines {
  if (F.lines) return F.lines;
  const hl = drawView(F.idx.map((i) => partEdges(S.built.parts[i].polys, i)), dirOf(F.turn).dir);
  const top = Math.max(hl.max[1], F.arrives?.z ?? 0);
  return (F.lines = { ...hl, chains: [...hl.chains, { pts: [[hl.min[0], 0], [hl.max[0], 0]], kind: "visible", part: F.idx[0] }], min: [hl.min[0], 0], max: [hl.max[0], top] });
}
/** A point in the body of a flight's strings, a fraction of the way up the underside and a little in from it, as its view has it. */
function bodyOf(S: StairInfo, F: StairFlight, t: number): P2 {
  const { U } = dirOf(F.turn), p = F.pitch * RAD;
  const vs = S.built.parts[F.strings[0]].polys.flatMap((q) => q.v.map((x) => [x[0] * U[0] + x[1] * U[1], x[2]] as P2));
  // the underside runs down from the lowest point of the string's top end
  const hi = Math.max(...vs.map((x) => x[0])), top = vs.filter((x) => hi - x[0] < 0.05).sort((a, c) => a[1] - c[1])[0];
  const Q = S.strings.find((q) => q.flight === F.id), inset = Q ? (Q.heels.length ? Math.min(...Q.heels.map((h) => h[1])) : Q.D) / 2 : 40;
  const d = (F.s1 - F.s0) / Math.cos(p) * (1 - t);
  return [top[0] - d * Math.cos(p) - inset * Math.sin(p), top[1] - d * Math.sin(p) + inset * Math.cos(p)];
}
/** What a flight's steps come to, in words: "15 RISES OF 180 = 2700, 14 GOINGS OF 260 = 3640". */
export function stepsOf(F: StairFlight) {
  const rises = diffs(F.levels), goings = diffs(F.faces);
  const part = (xs: number[], one: string, many: string) => (!xs.length ? "" : same(xs) ? `${xs.length} ${xs.length === 1 ? one : many} OF ${mm(xs[0])} = ${mm(xs.reduce((a, c) => a + c, 0))}` : `${xs.length} ${many} (NOT ALL ALIKE) = ${mm(xs.reduce((a, c) => a + c, 0))}`);
  return { rises, goings, words: [part(rises, "RISE", "RISES"), part(goings, "GOING", "GOINGS")].filter(Boolean).join(", ") };
}

export function flightView(S: StairInfo, F: StairFlight, scale: number, view: string, bubble: string): { b: Block; missing: number[] } {
  const k = 1 / scale, lines = flightLines(S, F), u0 = lines.min[0], u1 = lines.max[0], { dir } = dirOf(F.turn);
  const frame = `${S.tag}-${F.id}`;
  const ku = (a: number, c: number) => key(frame, "u", a, c);
  // along the top: where the flight's parts start, where its strings start and stop, where its parts end
  const st = uniq([u0, F.s0, F.s1, u1]);
  const dims: DimSpec[] = [];
  if (st.length > 2) dims.push({ side: "above", stations: st, keys: [], keyFn: ku, total: u1 - u0, tier: 0 });
  dims.push({ side: "above", stations: [u0, u1], keys: [ku(u0, u1)], overall: true, total: u1 - u0, tier: st.length > 2 ? 1 : 0 });
  const above = F.arrives && F.arrives.what !== "LANDING" ? F.arrives.z : null;
  // a plumb line up the high end, for the levels to be read off (a storey rod's line); the floor above, where it's given
  const draw = (pl: Placement): Prim[] => [
    { t: "line", a: toPage(pl, [u1, 0]), b: toPage(pl, [u1, lines.max[1]]), w: W.thin, dash: DASH.centre, layer: "CENTRE", view },
    ...(above !== null ? [{ t: "line" as const, a: toPage(pl, [Math.max(u0, F.s1 - 400), above]), b: toPage(pl, [u1, above]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view }] : []),
  ];
  const title = `FLIGHT ${F.id} SEEN FROM ITS RIGHT-HAND SIDE`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title, draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (u: number, z: number) => toPage(pl, [u, z]);
  // the goings: running sizes along the floor from the face of the first riser
  const origin = F.faces[0];
  b.dims.push(...runningBelow(b, occ, pl, vm.box[1], origin, F.faces, F.closed ? "FACE OF RISER 1" : "NOSING OF TREAD 1", (a, c) => key(frame, "run", Math.abs(a - origin), Math.abs(c - origin)), `${view}.goings`));
  // the levels: every tread's top above the lower floor, and where the flight arrives
  const lv = [...(F.levels[0] > 0.5 ? [{ v: F.levels[0], what: "LANDING" }] : []), ...F.treads.map((t, i) => ({ v: t.top, what: `TREAD ${i + 1}` })), ...(F.arrives ? [{ v: F.arrives.z, what: F.arrives.what }] : [])];
  b.dims.push(...levelsRight(b, occ, pl, vm.box[2], lv, (a, c) => key(frame, "lvl", a, c), `${view}.levels`));
  // the strings: their size and slope, and their two ends
  const s = S.parts[F.strings[0]];
  const mid = P(...bodyOf(S, F, 0.3));
  const words = `STRING ${mm(s.W)} x ${mm(s.T)}, MARK ${s.mark}\nPITCH ${deg(F.pitch)}`;
  note(b, occ, mid, words, view, spots(mid, words, vm.box));
  const foot = P(F.s0, F.toe);
  const footWords = `FOOT OF STRING:\n${F.toe < 0.05 ? "ON THE LOWER FLOOR" : `${mm(F.toe)} ABOVE THE LOWER FLOOR`}`;
  note(b, occ, foot, footWords, view, spots(foot, footWords, vm.box));
  // (a string's mark goes to a point in its body, well along it; its box's middle is on its steps)
  const missing = markAll(S, b, occ, view, F.id === S.flights[0].id ? F.idx : F.own, dir, pl, [(vm.box[0] + vm.box[2]) / 2, (vm.box[1] + vm.box[3]) / 2], (i) => (F.strings.includes(i) ? P(...bodyOf(S, F, 0.62)) : null));
  titleUnder(b, vm, bubble, title, scale, undefined, stepsOf(F).words);
  S.views[view] = stations(lines, { across: [...F.faces], up: [0, ...lv.map((l) => l.v)] });
  S.said[view] = { flight: F.id, levels: lv.map((l) => l.v), run: F.faces.slice(1).map((f) => Math.abs(f - origin)) };
  return { b, missing };
}

/** Two treads at a larger scale: the rise and going between them, the tread's thickness, the riser behind the nosing. */
export function stepDetail(S: StairInfo, F: StairFlight, scale: number, view: string, bubble: string): Block | null {
  if (F.treads.length < 2) return null;
  // (housed strings hide the steps from the side: the nearest string is left out of the detail, and its title says so)
  const housed = S.strings.some((q) => q.flight === F.id && q.housed), { A } = dirOf(F.turn);
  const nearest = [...F.strings].sort((p, q) => S.built.parts[p].bbox.min[0] * A[0] + S.built.parts[p].bbox.min[1] * A[1] - (S.built.parts[q].bbox.min[0] * A[0] + S.built.parts[q].bbox.min[1] * A[1]))[0];
  const inside = () => (F.inside ??= drawView(F.idx.filter((i) => i !== nearest).map((i) => partEdges(S.built.parts[i].polys, i)), dirOf(F.turn).dir));
  const j = Math.min(1, F.treads.length - 2), a = F.treads[j], c = F.treads[j + 1], k = 1 / scale, lines = housed ? inside() : flightLines(S, F);
  const clip: [number, number, number, number] = [a.front - 70, a.bottom - 0.8 * (c.top - a.top), c.back + 50, c.top + 60];
  const frame = `${S.tag}-${F.id}-step`;
  const dims: DimSpec[] = [
    { side: "above", stations: [a.front, c.front], feet: [a.top, c.top], keys: [], keyFn: (p, q) => key(frame, "u", p, q), partial: true, tier: 0 },
    { side: "left", stations: [a.bottom, a.top, c.top], feet: [a.front, a.front, c.front], keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 },
  ];
  const title = `STEP DETAIL, FLIGHT ${F.id}${housed ? ", NEAR STRING NOT SHOWN" : ""}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (u: number, z: number) => toPage(pl, [u, z]);
  const tt = P((a.front + a.back) / 2, (a.top + a.bottom) / 2);
  const area: Box = [vm.box[0], vm.box[1] - 4, vm.box[2] + 64, vm.box[3]];
  const treadWords = `TREAD ${j + 1}: ${mm(a.back - a.front)} x ${mm(a.top - a.bottom)}`;
  note(b, occ, tt, treadWords, view, spots(tt, treadWords, area));
  const r = F.risers.find((q) => Math.abs(q.z1 - c.bottom) < 0.05 && q.face > a.front);
  if (r) {
    const rt = P((r.face + r.back) / 2, (r.z0 + r.z1) / 2);
    const riserWords = `RISER ${mm(r.back - r.face)} THICK,\nITS FACE ${mm(r.face - c.front)} BEHIND THE NOSING`;
    note(b, occ, rt, riserWords, view, spots(rt, riserWords, area));
  }
  titleUnder(b, vm, bubble, title, scale);
  S.views[view] = stations(lines, { across: [a.front, c.front], up: [a.bottom, a.top, c.top] });
  return b;
}

/* ---------------- each string, laid flat ---------------- */

/** The angle a cut makes with the string's long edge, in degrees (0 to 90). */
const slope = (p: P2, q: P2) => Math.atan2(Math.abs(q[1] - p[1]), Math.abs(q[0] - p[0])) / RAD;
/** What a cut at this angle is, on a string at this pitch: level, plumb, or square across. */
const cutName = (a: number, pitch: number) => (Math.abs(a - pitch) < 0.05 ? "LEVEL CUT" : Math.abs(a - (90 - pitch)) < 0.05 ? "PLUMB CUT" : Math.abs(a - 90) < 0.05 ? "SQUARE CUT" : "CUT");
const cutWords = (p: P2, q: P2, pitch: number) => `${cutName(slope(p, q), pitch)} ${deg(slope(p, q))} TO THE EDGE`;
/** The string's two foot cuts and its top cut, each between two points of its outline. */
function endCuts(Q: StringDrawn) {
  const foot = Q.origin === 0;
  const topStart: P2 = Q.tips.length ? Q.tips[0] : [foot ? Q.edge[0] : Q.edge[1], Q.D], underStart: P2 = [foot ? Q.under[0] : Q.under[1], 0], underEnd: P2 = [foot ? Q.under[1] : Q.under[0], 0];
  const far = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5;
  return { foot: [...(far(topStart, Q.toe) ? [[topStart, Q.toe] as [P2, P2]] : []), ...(far(Q.toe, underStart) ? [[Q.toe, underStart] as [P2, P2]] : [])], top: far(underEnd, Q.top) ? ([underEnd, Q.top] as [P2, P2]) : null, underStart, underEnd, topStart };
}

const stringTitle = (Q: StringDrawn) => `${Q.housed ? "HOUSED" : "CUT"} STRING, FLIGHT ${Q.flight}, ${Q.count} OFF, MARK ${Q.mark}`;

export function stringView(S: StairInfo, Q: StringDrawn, scale: number, view: string, bubble: string): Block {
  const k = 1 / scale, { lines, L, D } = Q, frame = `${S.tag}-${Q.mark}`;
  const E = endCuts(Q);
  const under = uniq([0, L, ...Q.under]);
  const footOf = (u: number) => (Math.abs(u - Q.toe[0]) < 0.5 ? Q.toe[1] : Math.abs(u - Q.top[0]) < 0.5 ? Q.top[1] : 0);
  const dims: DimSpec[] = [
    { side: "below", stations: under, feet: under.map(footOf), keys: [], keyFn: (a, c) => key(frame, "under", a, c), total: L, tier: 0 },
    { side: Q.origin === 0 ? "left" : "right", stations: [0, D], feet: [E.underStart[0], E.topStart[0]], keys: [key(frame, "b", 0, D)], overall: true, total: D, tier: 0 },
  ];
  const title = stringTitle(Q);
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], scale, dims, kind: "part", title, mark: Q.mark };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // along the top edge from the foot's long point: every step's mark (a cut string), every tread housing's corner (housed)
  const marks: P2[] = Q.housed ? Q.housings.filter((h) => h.kind === "tread" && h.at[0] >= Q.edge[0] - 0.05 && h.at[0] <= Q.edge[1] + 0.05).map((h) => [h.at[0], D] as P2) : Q.tips;
  const ends: P2[] = Math.abs(Q.top[1] - D) < 0.05 || !Q.housed ? [Q.top] : [];
  const run = [...marks, ...ends.filter((e) => !marks.some((p) => Math.abs(p[0] - e[0]) < 0.5))];
  const origin: P2 = [Q.origin, Q.toe[1]];
  b.dims.push(...runningAbove(b, occ, pl, vm.box[3], origin, run, "FOOT", (a, c) => key(frame, "run", Math.abs(a - Q.origin), Math.abs(c - Q.origin)), `${view}.marks`));
  const stepLen = Q.tips.length > 1 ? diffs(Q.tips.map((p) => Math.abs(p[0] - Q.origin))) : [];
  const sub = [`${mm(D)} x ${mm(Q.T)}, ${mm(L)} LONG POINT TO LONG POINT`, ...(stepLen.length && same(stepLen) ? [`${Q.tips.length} STEPS, ${mm(stepLen[0])} APART ALONG THE TOP EDGE`] : []), ...(Q.housed ? [`${Q.housings.length} HOUSINGS ${mm(Q.housings[0]?.depth ?? 0)} DEEP IN THE FACE SHOWN${Q.handed ? `: ${S.members[Q.index].id} AS DRAWN, THE OTHER OPPOSITE HAND` : ""}`] : [])].join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  S.views[view] = stations(lines, { across: [0, L, ...run.map((p) => p[0])], up: [0, D] });
  S.marked[view] = { mark: Q.mark, run: run.map((p) => Math.abs(p[0] - Q.origin)).sort((a, c) => a - c) };
  return b;
}

/** One end of a string at a larger scale: its cuts and their angles, and (a cut string) the first step's two cuts. */
export function stringEnd(S: StairInfo, Q: StringDrawn, end: "foot" | "top", scale: number, view: string, bubble: string): Block {
  const k = 1 / scale, { lines, L, D } = Q, E = endCuts(Q), atFoot = end === "foot";
  const left = atFoot === (Q.origin === 0);
  // (the foot with its first step; the top with its last)
  const n0 = Q.tips.length, step = n0 > 1 ? Math.abs(Q.tips[1][0] - Q.tips[0][0]) : 0;
  const span = Math.min(L / 2, atFoot ? (n0 > 1 ? Math.abs(Q.tips[1][0] - Q.origin) + 30 : D * 1.9) : n0 > 1 ? Math.abs(Q.tips[n0 - 1][0] - Q.top[0]) + step * 0.45 : D * 1.6);
  const clip: [number, number, number, number] = left ? [-20, -20, span, D + 20] : [L - span, -20, L + 20, D + 20];
  const frame = `${S.tag}-${Q.mark}-${end}`;
  const dims: DimSpec[] = [];
  // across the foot: where its two cuts meet, up from the underside
  if (atFoot && Q.toe[1] > 0.5 && Q.toe[1] < D - 0.5) dims.push({ side: left ? "left" : "right", stations: [0, Q.toe[1], D], feet: [E.underStart[0], Q.toe[0], E.topStart[0]], keys: [], keyFn: (a, c) => key(frame, "b", a, c), partial: true, tier: 0 });
  const title = `${atFoot ? "FOOT" : "TOP"} OF STRING, MARK ${Q.mark}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], clip, scale, dims, kind: "detail", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (p: P2) => toPage(pl, p);
  const mid = (p: P2, q: P2): P2 => P([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
  // (each note in a row above or below the frame, beside its own tip, so no two leaders cross)
  // (the one whose tip is furthest along gets the row nearest the frame, its words running on past every other tip)
  const notes: { tip: P2; s: string; side: "above" | "below" }[] = [];
  const say = (tip: P2, s: string, side: "above" | "below") => void notes.push({ tip, s, side });
  const placeNotes = () => {
    const way = left ? 1 : -1;
    for (const side of ["above", "below"] as const) {
      let y = side === "above" ? vm.box[3] + 4.5 : vm.box[1] - 4.5;
      for (const nt of notes.filter((x) => x.side === side).sort((p, q) => (q.tip[0] - p.tip[0]) * way)) {
        const n = nt.s.split("\n").length - 1;
        note(b, occ, nt.tip, nt.s, view, [[nt.tip[0] + 5 * way, side === "above" ? y + n * 3.9 : y]]);
        y += (side === "above" ? 1 : -1) * ((n + 1) * 3.9 + 1.4);
      }
    }
  };
  if (atFoot) {
    E.foot.forEach(([p, q], i) => {
      const tip = mid(p, q);
      say(tip, `FOOT: ${cutWords(p, q, Q.pitch)}`, i || E.foot.length === 1 ? "below" : "above");
    });
  } else if (E.top) {
    const tip = mid(E.top[0], E.top[1]);
    say(tip, `TOP: ${cutWords(E.top[0], E.top[1], Q.pitch)}`, "below");
  }
  // a cut string's step nearest this end: its level cut from the mark, its plumb cut back up to the edge
  const n = Q.tips.length;
  if (n && Q.heels.length === n) {
    const i = atFoot ? 0 : n - 1, tipA = Q.tips[i], heel = Q.heels[i], next = atFoot ? Q.tips[1] : null;
    const t1 = mid(tipA, heel);
    say(t1, `${cutWords(tipA, heel, Q.pitch)},\n${mm(Math.hypot(heel[0] - tipA[0], heel[1] - tipA[1]))} LONG`, "above");
    if (next) {
      const t2 = mid(heel, next);
      say(t2, `${cutWords(heel, next, Q.pitch)},\n${mm(Math.hypot(next[0] - heel[0], next[1] - heel[1]))} LONG`, "above");
      const th = P(heel);
      say(th, `${mm(heel[1])} LEFT UNDER THE HEEL,\nSQUARE TO THE UNDERSIDE`, "below");
    }
  }
  placeNotes();
  titleUnder(b, vm, bubble, title, scale);
  S.views[view] = stations(lines, { up: [0, D, Q.toe[1]] });
  return b;
}

/* ---------------- the pages ---------------- */

const sectionOf = (p: PartInfo) => `${mm(p.W)} x ${mm(p.T)}`;

/** A stair's pages: its plan, each flight with a step detail, its strings laid flat, and its schedule. */
export function stairPages(S: StairInfo, ctx: RoofCtx): Page[] {
  const pages: Page[] = [];
  const sheet = (kind: FrameSheet["kind"], extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind, stair: S.tag, ...extra });
  const v = (s: string) => `${S.tag}${s}`;
  const pitches = S.flights.map((F) => `${F.id}: ${stepsOf(F).words}, PITCH ${deg(F.pitch)}`);
  const common = [
    `STAIR ${S.tag}, ${S.flights.length === 1 ? "ONE STRAIGHT FLIGHT" : `${S.flights.length} FLIGHTS AND A LANDING`}. ${pitches.join(". ")}.`,
    `RISES ARE MEASURED PLUMB FROM TREAD TOP TO TREAD TOP; GOINGS LEVEL FROM ${S.flights.every((F) => F.closed) ? "RISER FACE TO RISER FACE" : "NOSING TO NOSING"}. LEVELS ARE ABOVE THE LOWER FLOOR.`,
    "PART MARKS ARE THE 3D MODEL'S PART NUMBERS. FIXINGS ARE NOT DRAWN.",
  ];
  // ---- each flight at the largest scale it goes at, with a step at a larger scale when both go on the sheet ----
  const letters = "ABCDEFGHJKLMNQRTUVWXYZ";
  let li = 0;
  const flightPages: Page[] = [], waiting: { F: StairFlight; bubble: string }[] = [];
  for (const F of S.flights) {
    const own = [...common, `FLIGHT ${F.id} IS SEEN FROM ITS RIGHT-HAND SIDE GOING UP${S.flights.length > 1 ? ", WITH THE LANDING; THE OTHER FLIGHT IS NOT SHOWN" : ""}. THE SIZES ALONG THE BOTTOM ARE RUNNING SIZES FROM THE ${F.closed ? "FACE OF RISER 1 TO EACH RISER'S FACE" : "NOSING OF TREAD 1 TO EACH NOSING"}; THE LEVELS ON THE RIGHT ARE EACH TREAD'S TOP ABOVE THE LOWER FLOOR.`, ...(F.arrives && F.arrives.what !== "LANDING" ? ["THE FLOOR ABOVE IS NOT PART OF THE MODEL: ITS LEVEL IS THE FLOOR-TO-FLOOR RISE AS GIVEN."] : [])];
    const A = letters[li++], B = letters[li++];
    let page: Page | null = null;
    for (const sc of STAIR_SCALES) {
      const fv = flightView(S, F, sc, v(F.id), A);
      if (!fitsArea(fv.b) || fv.missing.length) continue;
      const { notes, block } = ctx.split(own, [], `${S.tag} FLIGHT ${F.id} NOTES`);
      let got: Block | null = null, withStep = false;
      for (const dsc of STAIR_DETAIL_SCALES) {
        const dv = stepDetail(S, F, dsc, v(`${F.id}D`), B);
        if (!dv) break;
        got = firstFit([join([fv.b, join([dv, ...block], false)], true), join([fv.b, join([dv, ...block], true)], false)]);
        if (got) {
          withStep = true;
          break;
        }
      }
      got ??= firstFit(block.length ? [join([fv.b, ...block], true), join([fv.b, ...block], false)] : [fv.b]);
      if (!got) continue;
      if (!withStep && F.treads.length > 1) waiting.push({ F, bubble: B });
      page = { blocks: [centre(got)], subtitle: `STAIR ${S.tag} FLIGHT ${F.id}`, notes, legend: [], scale: sc, frame: sheet("stair-flight", { view: v(F.id) }) };
      break;
    }
    if (!page) throw new FrameError(`${S.tag}'s flight ${F.id} doesn't fit on an A3 sheet even at 1:100.`);
    flightPages.push(page);
  }
  // ---- the plan, with the step details that had no room beside their flights (else they get a sheet of their own) ----
  const planOwn = [...common, `PLAN SEEN FROM ABOVE: WHAT IS UNDER THE TREADS${S.landing.length ? " AND THE LANDING'S DECK" : ""} IS DASHED. EACH FLIGHT'S ARROW POINTS UP IT FROM ITS FIRST NOSING.`];
  const stepViews = (dsc: number) => waiting.map((x) => stepDetail(S, x.F, dsc, v(`${x.F.id}D`), x.bubble)!);
  let planPage: Page | null = null, stepsPage: Page | null = null;
  for (const sc of STAIR_SCALES) {
    const pv = stairPlan(S, sc, v("P"));
    if (!fitsArea(pv.b) || pv.missing.length) continue;
    const { notes, block } = ctx.split(planOwn, [], `${S.tag} PLAN NOTES`);
    let got: Block | null = null;
    if (waiting.length && sc === STAIR_SCALES.find((x) => fitsArea(stairPlan(S, x, v("P")).b))) {
      for (const dsc of STAIR_DETAIL_SCALES) {
        const ds = stepViews(dsc);
        got = firstFit([join([pv.b, join([...ds, ...block], true, 14)], false, 12), join([pv.b, join([...ds, ...block], false, 12)], true, 14)]);
        if (got) break;
      }
      // (the plan was measured again for that: its stations are the same at any scale)
      stairPlan(S, sc, v("P"));
    }
    const alone = got ? null : firstFit([join([pv.b, ...block], true), join([pv.b, ...block], false)]);
    if (!got && !alone) continue;
    if (!got && waiting.length) {
      const ds = STAIR_DETAIL_SCALES.map((dsc) => firstFit([join(stepViews(dsc), true, 14), join(stepViews(dsc), false, 12)])).find((x) => x);
      if (ds) stepsPage = { blocks: [centre(ds)], subtitle: `STAIR ${S.tag} STEP DETAILS`, notes: [...ctx.standing, ...common], legend: [], scale: STAIR_DETAIL_SCALES[0], frame: sheet("stair-flight") };
    }
    planPage = { blocks: [centre((got ?? alone)!)], subtitle: `STAIR ${S.tag} PLAN${got ? ` AND STEP DETAIL${waiting.length > 1 ? "S" : ""}` : ""}`, notes, legend: [], scale: sc, frame: sheet("stair-plan", { view: v("P") }) };
    break;
  }
  if (!planPage) throw new FrameError(`${S.tag}'s plan doesn't fit on an A3 sheet even at 1:100, or its marks have nowhere to go.`);
  pages.push(planPage, ...flightPages, ...(stepsPage ? [stepsPage] : []));
  // ---- each different string laid flat, its two ends larger, a housed string's housings in a table ----
  const stringsOwn = [...common, "EACH STRING IS DRAWN LAID FLAT, ITS FOOT ON THE LEFT. THE SIZES ALONG THE TOP ARE RUNNING SIZES ALONG ITS TOP EDGE FROM THE FOOT'S LONG POINT; THOSE BELOW ARE ALONG ITS UNDERSIDE. ANGLES ARE TO THE STRING'S LONG EDGE.", ...(S.strings.some((Q) => !Q.housed) ? ["A CUT STRING: FROM EACH MARK ON THE TOP EDGE THE LEVEL CUT RUNS IN TO THE HEEL AND THE PLUMB CUT RUNS BACK UP TO THE NEXT MARK, SQUARE TO EACH OTHER."] : []), ...(S.strings.some((Q) => Q.housed) ? ["A HOUSED STRING: EACH HOUSING IS LOCATED BY ITS TOP FRONT CORNER, ALONG THE TOP EDGE FROM THE FOOT'S LONG POINT, THEN SQUARE IN FROM THE EDGE. A TREAD'S HOUSING RUNS LEVEL AND A RISER'S PLUMB."] : [])];
  const laid: { b: Block; sc: number }[] = [];
  S.strings.forEach((Q, qi) => {
    const A = letters[li++], B = letters[li++], C = letters[li++], id = v(`T${qi + 1}`);
    const table = Q.housed ? housingTable(S, Q) : null;
    const sc = STAIR_SCALES.find((s) => fitsArea(stringView(S, Q, s, id, A)));
    if (!sc) throw new FrameError(`${S.tag}'s string (mark ${Q.mark}) doesn't fit on an A3 sheet even at 1:100.`);
    const main = () => stringView(S, Q, sc, id, A);
    const ends = (dsc: number) => firstFit([join([stringEnd(S, Q, "foot", dsc, `${id}A`, B), stringEnd(S, Q, "top", dsc, `${id}B`, C)], true, 10)]) ?? join([stringEnd(S, Q, "foot", dsc, `${id}A`, B), stringEnd(S, Q, "top", dsc, `${id}B`, C)], false, 10);
    // the string with its ends (and its table) on one sheet; else the string with its ends, the table after; else each alone
    const all = STAIR_DETAIL_SCALES.slice(0, 1).map((dsc) => firstFit(table ? [join([main(), join([ends(dsc), table], true, 14)], false, 12)] : [join([main(), ends(dsc)], false, 12)])).find((x) => x);
    if (all) return void laid.push({ b: all, sc });
    const two = table ? STAIR_DETAIL_SCALES.slice(0, 1).map((dsc) => firstFit([join([main(), ends(dsc)], false, 12)])).find((x) => x) : null;
    if (two) return void laid.push({ b: two, sc }, { b: table!, sc });
    const rest = STAIR_DETAIL_SCALES.map((dsc) => firstFit(table ? [join([ends(dsc), table], true, 14), join([ends(dsc), table], false, 12)] : [ends(dsc)])).find((x) => x);
    laid.push({ b: main(), sc }, ...(rest ? [{ b: rest, sc }] : table ? [{ b: table, sc }] : []));
  });
  const stringPages: { b: Block; sc: number }[] = [];
  for (let i = 0; i < laid.length; ) {
    const two = i + 1 < laid.length ? firstFit([join([laid[i].b, laid[i + 1].b], false, 12)]) : null;
    stringPages.push({ b: two ?? laid[i].b, sc: laid[i].sc });
    i += two ? 2 : 1;
  }
  stringPages.forEach((sp, i) => {
    const { notes, block } = ctx.split(stringsOwn, [], `${S.tag} STRING NOTES`);
    const got = block.length ? (firstFit([join([sp.b, ...block], false), join([sp.b, ...block], true)]) ?? sp.b) : sp.b;
    pages.push({ blocks: [centre(got)], subtitle: `STAIR ${S.tag} STRINGS${stringPages.length > 1 ? ` ${i + 1} OF ${stringPages.length}` : ""}`, notes: block.length && got === sp.b ? [...ctx.standing, ...stringsOwn] : notes, legend: [], scale: sp.sc, frame: sheet("stair-strings") });
  });
  // ---- the member schedule, each flight's steps, the strings' cuts ----
  const counts = new Map<number, number>();
  for (const x of S.members) counts.set(x.mark, (counts.get(x.mark) ?? 0) + 1);
  const marks = [...counts].sort((a, c) => a[0] - c[0]);
  const noteOf = (mk: number) => {
    const Q = S.strings.find((q) => q.mark === mk), x = S.members.find((q) => q.mark === mk)!;
    return Q ? `FLIGHT ${Q.flight}, LAID FLAT ON THE STRINGS SHEET` : /^F\d+-/.test(x.id) && S.flights.length > 1 ? `FLIGHT${new Set(S.members.filter((q) => q.mark === mk).map((q) => q.id.slice(0, 2))).size > 1 ? "S" : ""} ${[...new Set(S.members.filter((q) => q.mark === mk).map((q) => q.id.slice(0, 2)))].join(", ")}` : "";
  };
  const rows = marks.map(([mk, qty]) => {
    const pi = ctx.firstOf.get(mk)!;
    return [String(mk), pi.label, sectionOf(pi), mm(pi.L), String(qty), noteOf(mk)];
  });
  const sched = tableBlock(`${S.tag} STAIR MEMBERS`, ["MARK", "MEMBER", "SECTION", "LENGTH", "QTY", "NOTE"], rows, [false, true, false, false, false, true]);
  const val = (xs: number[]) => (!xs.length ? "–" : same(xs) ? mm(xs[0]) : "NOT ALL ALIKE");
  const steps = tableBlock(`${S.tag} STEPS`, ["FLIGHT", "RISES", "RISE", "GOINGS", "GOING", "PITCH", "TOTAL RISE", "TOTAL GOING", "TREADS"], S.flights.map((F) => {
    const st = stepsOf(F);
    return [F.id, String(st.rises.length), val(st.rises), String(st.goings.length), val(st.goings), deg(F.pitch), mm(st.rises.reduce((a, c) => a + c, 0)), mm(st.goings.reduce((a, c) => a + c, 0)), String(F.treads.length)];
  }), [false, false, false, false, false, false, false, false, false]);
  const cuts = tableBlock(`${S.tag} STRING CUTS`, ["MARK", "STRING", "QTY", "SECTION", "LENGTH", "LEVEL CUT", "PLUMB CUT", "SET-OUT"], S.strings.map((Q) => {
    const stepLen = diffs(Q.tips.map((p) => Math.abs(p[0] - Q.origin)));
    const lv = Q.heels.length ? Math.hypot(Q.heels[0][0] - Q.tips[0][0], Q.heels[0][1] - Q.tips[0][1]) : 0, pb = Q.heels.length && Q.tips.length > 1 ? Math.hypot(Q.tips[1][0] - Q.heels[0][0], Q.tips[1][1] - Q.heels[0][1]) : 0;
    const setOut = Q.housed ? `${Q.housings.length} HOUSINGS ${mm(Q.housings[0]?.depth ?? 0)} DEEP, EACH IN ITS TABLE` : `${Q.tips.length} STEPS${stepLen.length && same(stepLen) ? ` ${mm(stepLen[0])} APART ALONG THE EDGE` : ""}, LEVEL CUT ${mm(lv)}${pb ? `, PLUMB CUT ${mm(pb)}` : ""}, ${mm(Math.min(...Q.heels.map((h) => h[1])))} LEFT UNDER EACH HEEL`;
    return [String(Q.mark), `${Q.housed ? "HOUSED" : "CUT"}, FLIGHT ${Q.flight}`, String(Q.count), `${mm(Q.D)} x ${mm(Q.T)}`, mm(Q.L), `${deg(Q.pitch)} TO EDGE`, `${deg(90 - Q.pitch)} TO EDGE`, setOut];
  }), [false, true, false, false, false, true, true, true], AREA_W - 4);
  const schedOwn = [...common, "QTY IS FOR THIS STAIR. SECTIONS ARE WIDTH x THICKNESS; LENGTHS ARE FINISHED LENGTHS, A STRING'S LONG POINT TO LONG POINT."];
  const { notes, block } = ctx.split(schedOwn, [], `${S.tag} SCHEDULE NOTES`);
  const got = firstFit([join([sched, steps, cuts, ...block], false), join([join([sched, join([steps, ...block], false)], true), cuts], false), join([sched, join([steps, cuts, ...block], false)], true)]);
  if (!got) throw new FrameError(`${S.tag}'s member schedule doesn't fit on an A3 sheet.`);
  pages.push({
    blocks: [centre(got)], subtitle: `STAIR ${S.tag} SCHEDULE`, notes, legend: [], scale: 1,
    frame: sheet("stair-schedule", { table: marks.map(([mark, qty]) => ({ mark, qty })), lengths: marks.map(([mark]) => ({ mark, L: ctx.firstOf.get(mark)!.L })) }),
    schedule: marks.map(([mark, qty]) => { const pi = ctx.firstOf.get(mark)!; return { mark, qty, T: pi.T, W: pi.W, L: pi.L, material: ctx.spec(pi) }; }),
  });
  return pages;
}

/** A housed string's housings, a row each: where its top front corner is, and its size. */
function housingTable(S: StairInfo, Q: StringDrawn): Block {
  const head = ["STEP", "ALONG EDGE", "IN FROM EDGE", "LEVEL", "PLUMB", "DEEP", "HOUSING"], words = [false, false, false, false, false, false, true];
  const rows = Q.housings.map((h) => [String(h.step), mm(Math.abs(h.at[0] - Q.origin)), mm(Q.D - h.at[1]), mm(h.length), mm(h.height), mm(h.depth), h.kind.toUpperCase()]);
  const half = Math.ceil(rows.length / 2), name = `${S.tag} HOUSINGS, MARK ${Q.mark}`;
  return rows.length > 44 ? join([tableBlock(name, head, rows.slice(0, half), words), tableBlock(`${name}, CONTINUED`, head, rows.slice(half), words)], true) : tableBlock(name, head, rows, words);
}
