// Roof frame drawings: the sheets for a roof made by the roof maker (src/workshop/roof-frame.ts), alone or in an
// arrangement with its walls (frames.ts draws them with the walls' sheets), drawn from the same values its 3D model was
// made from, member by member:
//   - the roof plan: every member seen from above (the walls below, ceiling joists, collar ties and gable studs dashed),
//     the rafter centres as running sizes from the set-out end, the overhangs and the ridge, a pitch arrow on each plane
//     pointing down its slope, a mark on each kind of member, and section A;
//   - section A across the roof at a common rafter pair, with its heights, run and rise, and an eave detail at a larger
//     scale with the birdsmouth's seat and cuts;
//   - each kind of rafter laid flat with every cut placed along it and its angles;
//   - the member schedule, the rafters' cuts, and the metres of each section.
// Checks on the finished sheets are in frame-checks.ts (F6 to F8). A hip or hip-and-valley roof's sheets are in hip-sheets.ts.
import type { ModelPayload } from "../protocol.js";
import type { Chain, ViewLines } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, Occupied, leaderNote } from "./dims.js";
import { type Box, DASH, type P2, type Prim, TH, W, mm, textBox } from "./prims.js";
import { type HatchStyle, type Placement, arrow, sectionMarker, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, key, placeView, titleUnder } from "./blocks.js";
import { type FrameSheet, type FrameWall, FrameError, type Page, centre, firstFit, fitsArea, join, joinSegments, placeMark, runningBelow, tableBlock } from "./frames.js";
import { type RoofMade, type RoofMember, makeRoofFrame } from "../../workshop/roof-frame.js";
import { hipPages } from "./hip-sheets.js";

/** A roof's detail views go larger than its plan and section. */
export const ROOF_DETAIL_SCALES = [5, 10] as const;
export const ROOF_PLAN_SCALES = [50, 100, 200] as const;
export const ROOF_SECTION_SCALES = [20, 25, 50, 100] as const;

/** Where a roof view's sizes may start and end (its edges and stations, in the view's own units), for check F1. */
export type RoofView = { across: number[]; up: number[] };
export type RoofInfo = {
  tag: string;
  piece: string | null;
  made: RoofMade;
  /** each member, with its part in the model drawn and its part number there */
  members: { index: number; mark: number; m: RoofMember }[];
  views: Record<string, RoofView>;
  pitch: number;
  /** the rafters' centres from the set-out end: the plan's running sizes */
  centres: number[];
  sheets: number[];
  /** the model's parts as the drawings have them: a hip roof's members are drawn laid flat from their own solids */
  parts?: PartInfo[];
  /** a hip roof's own views, for check F17: which member each ridge laid flat, each cheek cut seen from above and each
   *  section through a hip or a valley is drawn from (hip-sheets.ts) */
  drawn?: { ridges: Record<string, number>; cheeks: Record<string, { index: number; end: "low" | "high" }>; tops: Record<string, number> };
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const deg = (v: number) => `${r1(v)}°`;

/* ---------------- the roofs, from the values they were made from ---------------- */

/** Each roof made again from its values and matched member by member to the model drawn; a mismatch is refused. */
export function frameRoofs(m: ModelPayload, frames: FrameWall[], parts: PartInfo[]): RoofInfo[] {
  const ids = new Map(m.parts.map((p, i) => [p.id, i]));
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The roof");
    const where = f.piece ?? tag;
    const made = makeRoofFrame(f.params);
    if ("error" in made) throw new FrameError(`${where}: its values can't be made into a roof now (${made.error}).`);
    const pc = f.piece === null ? null : m.arrangement?.pieces.find((p) => p.name === f.piece);
    if (f.piece !== null && !pc) throw new FrameError(`${f.piece} isn't in the arrangement any more.`);
    const idx = pc ? pc.parts.map((id) => ids.get(id) ?? -1) : m.parts.map((_, i) => i);
    const stale = () => new FrameError(pc ? `${pc.name} in the arrangement isn't the roof its values make now. Bring it in with change_arrangement refresh, then draw again.` : `${tag}'s model doesn't match its own values. Make it again with change_roof_frame, then draw again.`);
    if (idx.length !== made.payload.parts.length || idx.some((i) => i < 0)) throw stale();
    // (in an arrangement every part is moved by the same amount: the roof's own box to its place)
    let shift: number[] | null = null;
    const members = made.payload.parts.map((p, i) => {
      const q = m.parts[idx[i]];
      const at = p.at ?? [0, 0, 0], qa = q.at ?? [0, 0, 0];
      const d = [qa[0] - at[0], qa[1] - at[1], qa[2] - at[2]];
      shift ??= d;
      // (compared whatever order a saved model keeps a solid's values in: a hip roof's members are cut solids)
      const sorted = (_k: string, v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v);
      const str = (v: unknown) => JSON.stringify(v, sorted);
      const same = str(p.stock) === str(q.stock) && str(p.rot ?? [0, 0, 0]) === str(q.rot ?? [0, 0, 0]) && str(p.cuts ?? []) === str(q.cuts ?? []);
      if (!same || d.some((v, k) => Math.abs(v - shift![k]) > 1e-3)) throw stale();
      return { index: idx[i], mark: parts[idx[i]].mark, m: made.geom.members[i] };
    });
    const g = made.geom, r = g.r;
    const centres = [...new Set(Object.values(g.centres).map((x) => r1(r.rafters.setOut === "start" ? x : r.L - x)))].sort((a, b) => a - b);
    return { tag, piece: f.piece, made, members, views: {}, pitch: r.pitch, centres, sheets: [], parts };
  });
}

/* ---------------- small pieces ---------------- */

const rectSegsOf = (pts: P2[]): [P2, P2][] => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]);
const boxOf = (pts: P2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const PLAN_SHOWN = ["rafter", "end_rafter", "fly_rafter", "ridge", "outrigger", "fascia", "beam"];
const label = (r: RoofMade) => (r.geom.r.kind === "gable" ? "GABLE" : "SKILLION");
const HATCH: HatchStyle = { angle: 45, gap: 0.8 };

/** A view's edges and extra stations, kept for check F1. */
function stations(lines: ViewLines, extra: { across?: number[]; up?: number[] } = {}): RoofView {
  const pts = lines.chains.flatMap((c) => c.pts);
  return { across: [...pts.map((p) => p[0]), ...(extra.across ?? [])], up: [...pts.map((p) => p[1]), ...(extra.up ?? [])] };
}

/** A note that may go beside the view: tried with a leader from the tip, else left off (said in the column's notes). */
function note(b: Block, occ: Occupied, tip: P2, s: string, view: string, prefer: P2[] = []) {
  const n = leaderNote(tip, s, occ, view, prefer);
  if (n) addPrims(b, n.prims);
  return !!n;
}

/** Marks on the members a view shows, beside one member of each kind: the fewest first. */
function markAll(b: Block, occ: Occupied, view: string, rects: Map<number, Box[]>, near: P2, missing: number[]) {
  for (const [mark, rs] of [...rects].sort((a, c) => a[1].length - c[1].length || a[0] - c[0])) {
    const got = placeMark(occ, rs, mark, view, near);
    if (!got) {
      missing.push(mark);
      continue;
    }
    addPrims(b, got.prims);
    b.balloons.push({ mark, at: got.at, view });
  }
}

/* ---------------- the roof plan ---------------- */

export function roofPlan(R: RoofInfo, scale: number, view: string): { b: Block; missing: number[] } {
  const g = R.made.geom, r = g.r, { L, B } = r, k = 1 / scale;
  const vis: [P2, P2][] = [];
  const hidden: Chain[] = [];
  for (const x of R.members) {
    if (x.m.kind === "batten") continue;
    if (PLAN_SHOWN.includes(x.m.kind)) vis.push(...rectSegsOf(x.m.plan));
    else for (const [a, c] of rectSegsOf(x.m.plan)) hidden.push({ pts: [a, c], kind: "hidden", part: 0 });
  }
  // the walls under it: the outline of their frames
  for (const [a, c] of rectSegsOf([[0, 0], [L, 0], [L, B], [0, B]])) hidden.push({ pts: [a, c], kind: "hidden", part: 0 });
  const all = R.members.filter((x) => x.m.kind !== "batten").flatMap((x) => x.m.plan);
  const bb = boxOf([...all, [0, 0], [L, B]]);
  const lines: ViewLines = { chains: [...joinSegments(vis), ...hidden], arcs: [], hatches: [], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  const kx = (a: number, c: number) => key(`${R.tag}-plan`, "x", a, c);
  const ky = (a: number, c: number) => key(`${R.tag}-plan`, "y", a, c);
  const xs = g.xs, dims: DimSpec[] = [];
  if (xs[0] < -0.5) dims.push({ side: "above", stations: [xs[0], 0, L, xs[1]], keys: [], keyFn: kx, total: xs[1] - xs[0], tier: 0 });
  dims.push({ side: "above", stations: [xs[0], xs[1]], keys: [kx(xs[0], xs[1])], overall: true, total: xs[1] - xs[0], tier: xs[0] < -0.5 ? 1 : 0 });
  const ys = r.kind === "gable" ? [bb[1], g.ridgeY! - r.ridge!.t / 2, g.ridgeY! + r.ridge!.t / 2, bb[3]] : [bb[1], bb[3]];
  if (ys.length > 2) dims.push({ side: "left", stations: ys, keys: [], keyFn: ky, total: bb[3] - bb[1], tier: 0 });
  dims.push({ side: "left", stations: [bb[1], bb[3]], keys: [ky(bb[1], bb[3])], overall: true, total: bb[3] - bb[1], tier: ys.length > 2 ? 1 : 0 });
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title: `${R.tag} ROOF PLAN` };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (x: number, y: number) => toPage(pl, [x, y]);
  // the rafter centres from the set-out end, as running sizes along the bottom
  const origin = r.rafters.setOut === "start" ? 0 : L;
  const xsC = R.centres.map((c) => (r.rafters.setOut === "start" ? c : L - c));
  b.dims.push(...runningBelow(b, occ, pl, vm.box[1], origin, xsC, "SET-OUT END", (a, c) => key(`${R.tag}-plan`, "run", Math.abs(a - origin), Math.abs(c - origin)), `${view}.setout`));
  // a pitch arrow on each plane, in a bay between two rafters, pointing down its slope, with the pitch beside it
  const planes = g.planes;
  const raft = R.members.filter((x) => x.m.kind === "rafter" || x.m.kind === "end_rafter");
  planes.forEach((plane, i) => {
    const mine = raft.filter((x) => x.m.plane === plane.id).sort((a, c) => a.m.x[0] - c.m.x[0]);
    const bays = mine.slice(1).map((x, j) => [mine[j].m.x[1], x.m.x[0]] as [number, number]).sort((a, c) => Math.abs((a[0] + a[1]) / 2 - L * (0.35 + 0.3 * i)) - Math.abs((c[0] + c[1]) / 2 - L * (0.35 + 0.3 * i)));
    const run = r.kind === "gable" ? g.ridgeY! : B;
    const ya = (f: number) => (plane.up[1] > 0 ? run * f : B - run * f);
    const s = `${plane.id} ${deg(R.pitch)} PITCH`;
    for (const [x0, x1] of bays) {
      const xm = (x0 + x1) / 2;
      const hi = P(xm, ya(0.62)), lo = P(xm, ya(0.06));
      const t = text(hi, s, TH.note, { anchor: "middle", base: "middle", rot: 90, layer: "NOTES", role: "note", view });
      const tb = textBox(t), gap = 1.2;
      // the arrow runs from beyond the words to the eave end, down the slope
      const down = plane.up[1] > 0 ? -1 : 1;
      const tail: P2 = [hi[0], down < 0 ? tb[1] - gap : tb[3] + gap], tip: P2 = [lo[0], lo[1]];
      if ((tip[1] - tail[1]) * down < 4) continue;
      if (!occ.free(tb)) continue;
      const ps: Prim[] = [t, { t: "line", a: tail, b: tip, w: W.thin, layer: "NOTES", view }, arrow(tip, [0, down], "NOTES")];
      addPrims(b, ps);
      occ.addPrims(ps);
      return;
    }
    // no bay wide enough at this scale: the pitch beside the plane, with a leader to it
    note(b, occ, P(L / 2, ya(0.5)), s, view);
  });
  // section A across the roof, in a bay near the middle, looking back toward the start
  const p1 = raft.filter((x) => x.m.plane === "P1").sort((a, c) => a.m.x[0] - c.m.x[0]);
  const bay = p1.slice(1).map((x, j) => (p1[j].m.x[1] + x.m.x[0]) / 2).sort((a, c) => Math.abs(a - L * 0.6) - Math.abs(c - L * 0.6))[0] ?? L / 2;
  const sa = P(bay, bb[1]), sb = P(bay, bb[3]);
  const mk = sectionMarker([sa[0], sa[1] - 5], [sb[0], sb[1] + 5], [-1, 0], "A", view, (bx) => occ.free(bx));
  addPrims(b, mk);
  occ.addPrims(mk);
  b.markers.push({ letter: "A", view });
  // a mark on each kind of member (battens are marked on the section)
  const rects = new Map<number, Box[]>();
  for (const x of R.members) {
    if (x.m.kind === "batten") continue;
    const q = boxOf(x.m.plan.map(([u, w]) => P(u, w)));
    rects.set(x.mark, [...(rects.get(x.mark) ?? []), q]);
  }
  const missing: number[] = [];
  markAll(b, occ, view, rects, [(vm.box[0] + vm.box[2]) / 2, (vm.box[1] + vm.box[3]) / 2], missing);
  const front = text([(vm.box[0] + vm.box[2]) / 2, b.box[1] - 4], "FRONT", TH.head, { anchor: "middle", base: "top", bold: true, layer: "NOTES", role: "note", view });
  if (occ.free(textBox(front))) addPrims(b, [front]);
  titleUnder(b, vm, R.tag, `${R.tag} ROOF PLAN`, scale);
  R.views[view] = stations(lines, { across: [...xsC, origin] });
  return { b, missing };
}

/* ---------------- section A and the eave detail ---------------- */

const WALL_DROP = 450;

/** The section's linework at a common rafter pair: the members there, the walls' tops cut, and what's cut hatched. */
function sectionLines(R: RoofInfo) {
  const g = R.made.geom, r = g.r, { B } = r;
  // (at a pair with a collar tie, when the roof has them, so the section shows every kind of member there is)
  const tied = (x: { m: RoofMember }) => R.members.some((q) => q.m.kind === "collar_tie" && (Math.abs(q.m.x[0] - x.m.x[1]) < 0.5 || Math.abs(q.m.x[1] - x.m.x[0]) < 0.5));
  const raft = R.members.filter((x) => x.m.kind === "rafter").sort((a, c) => Number(tied(c)) - Number(tied(a)) || Math.abs((a.m.centre ?? 0) - r.L * 0.6) - Math.abs((c.m.centre ?? 0) - r.L * 0.6));
  const xc = raft[0]?.m.centre ?? (R.members.find((x) => x.m.kind === "end_rafter")?.m.centre ?? 0);
  const at = (x: { m: RoofMember }) => x.m.centre !== undefined && Math.abs(x.m.centre - xc) < 0.5;
  const pair = R.members.filter((x) => (x.m.kind === "rafter" || x.m.kind === "end_rafter") && at(x));
  const beside = R.members.filter((x) => (x.m.kind === "ceiling_joist" || x.m.kind === "collar_tie") && pair.some((p) => Math.abs(x.m.x[0] - p.m.x[1]) < 0.5 || Math.abs(x.m.x[1] - p.m.x[0]) < 0.5));
  const cut = R.members.filter((x) => x.m.kind === "ridge" || x.m.kind === "batten" || x.m.kind === "fascia" || x.m.kind === "beam");
  const segs: [P2, P2][] = [];
  for (const x of [...pair, ...beside]) segs.push(...rectSegsOf(x.m.sec));
  const cuts: P2[][] = cut.map((x) => x.m.sec);
  // the walls' tops: the plates cut and hatched, the frame below them seen (open at the bottom: the wall goes on down)
  const walls: { name: string; y0: number; y1: number; z: number; plates?: { count: number; thickness: number } }[] = [{ name: r.front.wall ?? "WALL", y0: 0, y1: r.front.w, z: r.front.z, plates: r.front.plates }, { name: r.back.wall ?? "WALL", y0: B - r.back.w, y1: B, z: r.back.z, plates: r.back.plates }];
  if (r.beams.low || r.beams.high) walls.length = 0;
  for (const w of walls) {
    const n = w.plates?.count ?? 0, t = w.plates?.thickness ?? 0, zb = w.z - n * t;
    for (let i = 0; i < n; i++) cuts.push([[w.y0, w.z - (i + 1) * t], [w.y1, w.z - (i + 1) * t], [w.y1, w.z - i * t], [w.y0, w.z - i * t]]);
    segs.push([[w.y0, w.z - WALL_DROP], [w.y0, n ? zb : w.z]], [[w.y1, w.z - WALL_DROP], [w.y1, n ? zb : w.z]]);
    if (!n) segs.push([[w.y0, w.z], [w.y1, w.z]]);
  }
  const chains: Chain[] = [...joinSegments(segs, 0), ...cuts.map((pts) => ({ pts, kind: "cut" as const, part: 1, closed: true }))];
  const pts = chains.flatMap((c) => c.pts);
  const bb = boxOf(pts);
  const lines: ViewLines = { chains, arcs: [], hatches: [{ part: 1, loops: cuts }], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  return { lines, pair, beside, cut, walls, bb, xc };
}

export function roofSection(R: RoofInfo, scale: number, view: string): { b: Block; missing: number[] } {
  const g = R.made.geom, r = g.r, { B } = r, k = 1 / scale, p = r.pitch, T = Math.tan((p * Math.PI) / 180);
  const { lines, beside, cut, walls, bb } = sectionLines(R);
  const ky = (a: number, c: number) => key(`${R.tag}-sec`, "y", a, c), kz = (a: number, c: number) => key(`${R.tag}-sec`, "z", a, c);
  // the furthest point of each tail, and where a size can start under it
  const tailLow = r.eave > 0 ? -r.eave : 0, tailHigh = r.kind === "gable" ? B + r.eave : B + r.high;
  const zAtTail = (y: number) => Math.min(...lines.chains.filter((c) => c.kind !== "hidden").flatMap((c) => c.pts).filter((q) => Math.abs(q[0] - y) < 0.05).map((q) => q[1]));
  const wallFoot = (y: number) => (walls.length ? walls.find((w) => Math.abs(w.y0 - y) < 0.05 || Math.abs(w.y1 - y) < 0.05)!.z - WALL_DROP : zAtTail(y));
  const dims: DimSpec[] = [];
  const chainY = [tailLow, 0, B, tailHigh].filter((y, i, a) => !i || Math.abs(y - a[i - 1]) > 0.5);
  dims.push({ side: "below", stations: chainY, feet: chainY.map((y) => (Math.abs(y) < 0.05 || Math.abs(y - B) < 0.05 ? wallFoot(y) : zAtTail(y))), keys: [], keyFn: ky, total: chainY.at(-1)! - chainY[0], tier: 0 });
  if (bb[0] < chainY[0] - 0.5 || bb[2] > chainY.at(-1)! + 0.5) dims.push({ side: "below", stations: [bb[0], bb[2]], keys: [ky(bb[0], bb[2])], overall: true, total: bb[2] - bb[0], tier: 1 });
  const draw: ((pl: Placement) => Prim[]) | undefined = r.kind === "gable" ? (pl) => [{ t: "line", a: toPage(pl, [g.ridgeY!, g.ridgeTop! - r.ridge!.D - 250]), b: toPage(pl, [g.ridgeY!, g.ridgeTop! + 150]), w: W.thin, dash: DASH.centre, layer: "CENTRE", view }] : undefined;
  if (r.kind === "gable") {
    // (the collar ties' height off the plates, where there are ties)
    const tieAt = beside.find((x) => x.m.kind === "collar_tie");
    if (tieAt) dims.push({ side: "left", stations: [r.front.z, r.front.z + r.ties!.h], keys: [kz(r.front.z, r.front.z + r.ties!.h)], overall: true, total: r.ties!.h, tier: 0 });
    dims.push({ side: "above", stations: [0, g.ridgeY!, B], feet: [r.front.z, g.ridgeTop! + 150, r.back.z], keys: [], keyFn: ky, total: B, tier: 0 });
    dims.push({ side: "right", stations: [r.front.z, g.ridgeTop!], feet: [B, g.ridgeY! + r.ridge!.t / 2], keys: [kz(r.front.z, g.ridgeTop!)], overall: true, total: g.ridgeTop! - r.front.z, tier: 0 });
  } else {
    dims.push({ side: "above", stations: [0, B - r.back.w, B], feet: [r.front.z, r.back.z, r.back.z], keys: [], keyFn: ky, total: B, tier: 0 });
    dims.push({ side: "left", stations: [r.front.z, r.back.z], feet: [0, B - r.back.w], keys: [kz(r.front.z, r.back.z)], overall: true, total: r.back.z - r.front.z, tier: 0 });
  }
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "section", title: `SECTION A`, hatch: () => HATCH, ...(draw ? { draw } : {}) };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (y: number, z: number) => toPage(pl, [y, z]);
  // the pitch on each plane, the heights above the floor, the walls by name
  const top0 = g.top0;
  for (const plane of g.planes) {
    const u = (r.kind === "gable" ? g.ridgeY! : B) * 0.55, y = plane.up[1] > 0 ? u : B - u;
    note(b, occ, P(y, plane.z0 + top0 + u * T), `${plane.id} ${deg(p)} PITCH, ${Math.round(T * 1000)} IN 1000`, view);
  }
  const heights: [number, number, string][] = r.kind === "gable" ? [[B - r.back.w / 2, r.front.z, `TOP OF PLATES ${mm(r.front.z)} ABOVE FLOOR`], [g.ridgeY!, g.ridgeTop!, `TOP OF RIDGE ${mm(g.ridgeTop!)} ABOVE FLOOR`]] : [[r.front.w / 2, r.front.z, `TOP OF LOW PLATE ${mm(r.front.z)} ABOVE FLOOR`], [B - r.back.w / 2, r.back.z, `TOP OF HIGH PLATE ${mm(r.back.z)} ABOVE FLOOR`]];
  for (const [y, z, s] of heights) note(b, occ, P(y, z), s, view);
  // each wall's name by its foot: under it, else just inside it
  for (const w of walls) {
    const foot = P((w.y0 + w.y1) / 2, w.z - WALL_DROP), inner = w.y0 < B / 2 ? P(w.y1, w.z - WALL_DROP) : P(w.y0, w.z - WALL_DROP);
    const tries = [text([foot[0], foot[1] - 1.5], w.name.toUpperCase(), TH.note, { anchor: "middle", base: "top", layer: "NOTES", role: "label", view }), text([inner[0] + (w.y0 < B / 2 ? 1.5 : -1.5), inner[1] + 1], w.name.toUpperCase(), TH.note, { anchor: w.y0 < B / 2 ? "start" : "end", base: "baseline", layer: "NOTES", role: "label", view })];
    const t = tries.find((x) => occ.free(textBox(x)));
    if (t) (addPrims(b, [t]), occ.texts.push(textBox(t)));
  }
  // marks: what this view shows that the plan doesn't (battens), and the joist and tie beside the pair
  const rects = new Map<number, Box[]>();
  for (const x of [...beside, ...cut.filter((c) => c.m.kind === "batten")]) rects.set(x.mark, [...(rects.get(x.mark) ?? []), boxOf(x.m.sec.map(([y, z]) => P(y, z)))]);
  const missing: number[] = [];
  markAll(b, occ, view, rects, [(vm.box[0] + vm.box[2]) / 2, vm.box[3]], missing);
  titleUnder(b, vm, "A", "SECTION A", scale);
  R.views[view] = stations(lines, { across: [g.ridgeY ?? 0, 0, B], up: [g.ridgeTop ?? 0, g.ridgeTop !== undefined ? g.ridgeTop + 150 : 0] });
  return { b, missing };
}

/** The eave at a larger scale: the birdsmouth's seat, its plumb cut and the rafter over the plate. */
export function eaveDetail(R: RoofInfo, scale: number, view: string): Block {
  const g = R.made.geom, r = g.r, k = 1 / scale, p = r.pitch, T = Math.tan((p * Math.PI) / 180);
  const { lines } = sectionLines(R);
  const zf = r.front.z, w = r.front.w, s = r.seat, plumb = s * T, hap = g.top0;
  const fa = r.fascia ? r.fascia.t : 0;
  const y0 = -(r.eave + fa) - 60, y1 = w + 260;
  const zTop = zf + hap + y1 * T + (r.battens ? r.battens.t + 40 : 60);
  const clip: [number, number, number, number] = [y0, zf - 260, y1, zTop];
  const kd = (a: number, c: number) => key(`${R.tag}-eave`, "y", a, c), kz = (a: number, c: number) => key(`${R.tag}-eave`, "z", a, c);
  const dims: DimSpec[] = [
    { side: "below", stations: [0, s], feet: [zf, zf], keys: [], keyFn: kd, partial: true, tier: 0 },
    { side: "left", stations: [zf - plumb, zf, zf + hap], feet: [0, 0, 0], keys: [], keyFn: kz, partial: true, tier: 0 },
  ];
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title: "EAVE DETAIL", hatch: () => HATCH };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (y: number, z: number) => toPage(pl, [y, z]);
  const near = (tip: P2, dx: number, dy: number): P2[] => [12, 18, 26].map((d) => [tip[0] + dx * d, tip[1] + dy * d] as P2);
  const t1 = P(s * 0.5, zf), t2 = P(0, zf - plumb / 2);
  note(b, occ, t1, `SEAT CUT ${deg(p)}\nTO THE EDGE`, view, near(t1, 1, -1));
  note(b, occ, t2, `PLUMB CUT ${deg(90 - p)}\nTO THE EDGE`, view, [...near(t2, -1.4, -1), ...near(t2, -1, -1.6)]);
  if (r.eave > 0) {
    const t3 = P(-r.eave, zf + hap - r.eave * T - 20);
    note(b, occ, t3, `TAIL CUT ${r.tail === "plumb" ? "PLUMB" : "SQUARE"}`, view, near(t3, 1, 1));
  }
  titleUnder(b, vm, "B", "EAVE DETAIL", scale);
  R.views[view] = stations(lines, { up: [zf - plumb, zf, zf + hap], across: [0, s] });
  return b;
}

/* ---------------- each kind of rafter, laid flat ---------------- */

export function rafterView(R: RoofInfo, x: { mark: number; m: RoofMember }, count: number, scale: number, view: string, bubble: string): Block {
  const r = R.made.geom.r, pr = x.m.profile!, p = r.pitch, D = x.m.size[0], k = 1 / scale;
  const segs = rectSegsOf(pr.pts);
  // an end rafter's housings for the outriggers, drawn over its top edge
  const parts = R.made.payload.parts.find((q) => q.id === x.m.id);
  for (const c of parts?.cuts ?? []) if (c.type === "box" && c.at) segs.push(...rectSegsOf([[c.at[0], c.at[2]], [c.at[0] + c.size[0], c.at[2]], [c.at[0] + c.size[0], D], [c.at[0], D]]));
  const lines: ViewLines = { chains: joinSegments(segs, 0), arcs: [], hatches: [], min: [0, 0], max: [pr.length, D], ms: 0 };
  const ka = (a: number, c: number) => key(`${R.tag}-${x.mark}`, "a", a, c), kb = (a: number, c: number) => key(`${R.tag}-${x.mark}`, "b", a, c);
  // along the top edge: the tail's top corner, where each heel's plumb line meets it, the high end's top corner
  const topSt = [pr.low.top[0], ...pr.birds.map((bd) => bd.topAbove[0]), pr.high.top[0]];
  const botSt = [pr.low.bottom, ...pr.birds.flatMap((bd) => [bd.heel, bd.seatEnd]), pr.high.bottom];
  const dims: DimSpec[] = [
    { side: "above", stations: topSt, feet: topSt.map(() => D), keys: [], keyFn: ka, total: topSt.at(-1)! - topSt[0], tier: 0 },
    { side: "above", stations: [0, pr.length], feet: [Math.abs(pr.low.bottom[0]) < 0.05 ? pr.low.bottom[1] : pr.low.top[1], Math.abs(pr.high.top[0] - pr.length) < 0.05 ? pr.high.top[1] : pr.high.bottom[1]], keys: [ka(0, pr.length)], overall: true, total: pr.length, tier: 1 },
    { side: "below", stations: botSt.map((q) => q[0]), feet: botSt.map((q) => q[1]), keys: [], keyFn: (a, c) => key(`${R.tag}-${x.mark}`, "under", a, c), total: botSt.at(-1)![0] - botSt[0][0], tier: 0 },
    { side: "left", stations: [0, D], keys: [kb(0, D)], overall: true, total: D, tier: 0 },
  ];
  const title = `${x.m.name.toUpperCase()}, ${count} OFF, MARK ${x.mark}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [pr.length, D], scale, dims, kind: "part", title, mark: x.mark };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (a: number, c: number) => toPage(pl, [a, c]);
  const per = Math.round(Math.tan((p * Math.PI) / 180) * 1000);
  const highWord = r.kind === "gable" ? "AT THE RIDGE" : "HIGH TAIL";
  const hi = pr.high, lo = pr.low;
  // (each note kept over or under the rafter, inside its length, so the view stays as wide as the rafter)
  const toward = (tip: P2, dx: number, dy: number): P2[] => [12, 18, 26, 34].flatMap((d) => [[tip[0] + dx * d, tip[1] + dy * d], [tip[0] + dx * d * 1.6, tip[1] + dy * d]] as P2[]);
  const hiTip = P((hi.bottom[0] + hi.top[0]) / 2, D / 2), loTip = P((lo.bottom[0] + lo.top[0]) / 2, D / 2);
  const highSquare = r.kind === "skillion" && r.tail === "square" && r.high > 0;
  note(b, occ, hiTip, highSquare ? `${highWord}:\nSQUARE CUT, 90° TO THE EDGE` : `${highWord}: PLUMB CUT\n${deg(90 - p)} TO THE EDGE\n(${deg(p)} OFF SQUARE, ${per} IN 1000)`, view, [...toward(hiTip, -1, 1), ...toward(hiTip, -1, -1)]);
  note(b, occ, loTip, `TAIL: ${r.eave > 0 && r.tail === "square" ? "SQUARE CUT\n90° TO THE EDGE" : `PLUMB CUT\n${deg(90 - p)} TO THE EDGE`}`, view, [...toward(loTip, -1, -1), ...toward(loTip, -1, 1), ...toward(loTip, 1, 1)]);
  const housings = (parts?.cuts ?? []).filter((c) => c.type === "box");
  const out = r.verge.out;
  if (housings.length && out && housings[0].type === "box" && housings[0].at) {
    const h0 = housings[0];
    const tip = P(h0.at![0] + h0.size[0] / 2, D);
    note(b, occ, tip, `${housings.length} OUTRIGGER HOUSINGS, ${mm(out.t)} WIDE x ${mm(out.D)} DEEP,\nAT ${mm(out.S)} CENTRES ALONG THE TOP EDGE FROM THE HEEL LINE`, view, [...toward(tip, 1, 1), ...toward(tip, -1, 1)]);
  }
  for (const bd of pr.birds) {
    const tip = P((bd.heel[0] + bd.seatEnd[0]) / 2, (bd.heel[1] + bd.seatEnd[1]) / 2);
    note(b, occ, tip, bd.plumb ? `BIRDSMOUTH: SEAT ${mm(bd.seat)}\nSEAT CUT ${deg(p)} TO THE EDGE\nPLUMB CUT ${mm(bd.plumb)} DEEP` : `SEAT ${mm(bd.seat)}\nSEAT CUT ${deg(p)} TO THE EDGE`, view, [...toward(tip, 1, -1), ...toward(tip, -1, -1)]);
  }
  titleUnder(b, vm, bubble, title, scale, undefined, `${mm(x.m.size[0])} x ${mm(x.m.size[1])}, ${mm(pr.length)} LONG POINT TO LONG POINT`);
  R.views[view] = stations(lines, { across: [...topSt, 0, pr.length, ...botSt.map((q) => q[0])], up: [0, D] });
  return b;
}

/* ---------------- the pages ---------------- */

export type RoofCtx = {
  standing: string[];
  split: (own: string[], legend: string[], title: string) => { notes: string[]; block: Block[] };
  firstOf: Map<number, PartInfo>;
  spec: (p: PartInfo) => string;
  title: string;
  inArrangement: boolean;
};

/** A roof's pages: its plan, its section with the eave detail, its rafters, and its schedule. */
export function roofPages(R: RoofInfo, ctx: RoofCtx): Page[] {
  // (a hip or hip-and-valley roof has sheets of its own: hip-sheets.ts)
  if (R.made.geom.skeleton) return hipPages(R, ctx);
  const g = R.made.geom, r = g.r, p = r.pitch, f = R.made.facts;
  const per = Math.round(Math.tan((p * Math.PI) / 180) * 1000);
  const pages: Page[] = [];
  const kind = label(R.made);
  const sheet = (kindS: FrameSheet["kind"], extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind: kindS, roof: R.tag, ...extra });
  const common = [
    `${kind} ROOF ${R.tag}, STICK FRAMED (CUT ON SITE). PITCH ${deg(p)}: PLUMB CUTS ${deg(90 - p)} TO THE RAFTER'S EDGE (${deg(p)} OFF SQUARE), SEAT CUTS ${deg(p)} TO THE EDGE, ${per} RISE IN 1000 RUN.`,
    "RAFTER AND MEMBER LENGTHS ARE LONG POINT TO LONG POINT. A BIRDSMOUTH'S HEEL SITS ON THE OUTSIDE TOP CORNER OF ITS PLATE; THE SET-OUT LINE RUNS THROUGH THE HEELS.",
    ...(ctx.inArrangement ? [`PART MARKS ARE THE 3D MODEL'S PART NUMBERS IN ${ctx.title.toUpperCase()}.`] : ["PART MARKS ARE THE 3D MODEL'S PART NUMBERS."]),
  ];
  const v = (s: string) => `${R.tag}${s}`;
  // ---- the plan ----
  const planOwn = [
    ...common,
    `ROOF PLAN SEEN FROM ABOVE. THE WALL FRAMES BELOW${(["ceiling_joist", "collar_tie", "gable_stud"] as const).filter((k) => R.members.some((x) => x.m.kind === k)).map((k) => `, ${k === "ceiling_joist" ? "CEILING JOISTS" : k === "collar_tie" ? "COLLAR TIES" : "GABLE STUDS"}`).join("")} ARE DASHED.${R.members.some((x) => x.m.kind === "batten") || g.battenFamily ? " BATTENS ARE NOT DRAWN (SEE SECTION A AND THE SCHEDULE)." : ""}`,
    `RAFTER CENTRES ALONG THE BOTTOM ARE RUNNING SIZES FROM THE SET-OUT END (THE ${r.rafters.setOut.toUpperCase()}, THE OUTSIDE OF THE FRAME). PITCH ARROWS POINT DOWN THE SLOPE.`,
  ];
  let planPage: Page | null = null;
  for (const sc of ROOF_PLAN_SCALES) {
    const pv = roofPlan(R, sc, v("P"));
    if (!fitsArea(pv.b) || pv.missing.length) continue;
    const { notes, block } = ctx.split(planOwn, [], `${R.tag} PLAN NOTES`);
    const got = firstFit([join([pv.b, ...block], true), join([pv.b, ...block], false)]);
    if (!got) continue;
    planPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} PLAN`, notes, legend: [], scale: sc, frame: sheet("roof-plan", { view: v("P") }) };
    break;
  }
  if (!planPage) throw new FrameError(`${R.tag}'s roof plan doesn't fit on an A3 sheet even at 1:200, or its marks have nowhere to go.`);
  pages.push(planPage);
  // ---- section A and the eave detail ----
  let secPage: Page | null = null;
  const secOwn = [...common, `SECTION A IS ACROSS THE ROOF AT A COMMON RAFTER${r.kind === "gable" ? " PAIR" : ""}, LOOKING TOWARD THE START. ${r.kind === "gable" ? "GABLE END" : "END"} FRAMING IS NOT SHOWN.`, "HEIGHTS ARE ABOVE THE FLOOR (THE UNDERSIDE OF THE WALL FRAMES)."];
  for (const sc of ROOF_SECTION_SCALES) {
    const sv = roofSection(R, sc, v("S"));
    if (!fitsArea(sv.b)) continue;
    const tries: Block[] = [];
    for (const dsc of [...ROOF_DETAIL_SCALES].reverse()) {
      const dv = eaveDetail(R, dsc, v("D"));
      tries.push(join([sv.b, dv], true), join([sv.b, dv], false));
    }
    tries.push(sv.b);
    const { notes, block } = ctx.split(secOwn, [], `${R.tag} SECTION NOTES`);
    const got = firstFit(tries.flatMap((t) => (block.length ? [join([t, ...block], true), join([t, ...block], false)] : [t])));
    if (!got || sv.missing.length) continue;
    secPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} SECTION`, notes, legend: [], scale: sc, frame: sheet("roof-section", { view: v("S") }) };
    break;
  }
  if (!secPage) throw new FrameError(`${R.tag}'s section doesn't fit on an A3 sheet even at 1:100.`);
  pages.push(secPage);
  // ---- each kind of rafter, laid flat, and the cuts table ----
  const kinds = new Map<number, { mark: number; m: RoofMember; count: number }>();
  for (const x of R.members) if (x.m.profile) kinds.set(x.mark, { mark: x.mark, m: x.m, count: (kinds.get(x.mark)?.count ?? 0) + 1 });
  const cutsTable = tableBlock(`${R.tag} RAFTER CUTS`, ["MARK", "RAFTER", "PITCH", "PLUMB CUT", "SEAT CUT", "RISE IN 1000 RUN", "BIRDSMOUTH", "TAIL"], [...kinds.values()].map((x) => {
    const bd = x.m.profile!.birds;
    return [String(x.mark), x.m.name.toUpperCase(), deg(p), `${deg(90 - p)} TO EDGE`, `${deg(p)} TO EDGE`, String(per), bd.length ? bd.map((q) => (q.plumb ? `SEAT ${mm(q.seat)}, PLUMB ${mm(q.plumb)}` : `SEAT ${mm(q.seat)}`)).join("; ") : "NONE", r.eave > 0 ? (r.tail === "plumb" ? "PLUMB" : "SQUARE") : "PLUMB, FLUSH"];
  }), [false, true, false, true, true, false, true, true]);
  const raftersOwn = [...common, "EACH RAFTER IS DRAWN LAID FLAT, ITS TAIL ON THE LEFT. SIZES ABOVE ARE ALONG ITS TOP EDGE; SIZES BELOW ALONG ITS UNDERSIDE, FROM THE TAIL'S LONG POINT TO EACH HEEL, SEAT END AND THE FAR END."];
  // the rafters at the largest scale they go at, as many to a sheet as fit (one above another, or in two columns)
  const letters = "CDEFHJKLMN";
  let raftPages: Page[] | null = null;
  for (const sc of ROOF_SECTION_SCALES) {
    const views = [...kinds.values()].map((x, i) => rafterView(R, x, x.count, sc, `${v("T")}${i + 1}`, letters[i] ?? String(i + 1)));
    if (views.some((x) => !fitsArea(x))) continue;
    const { notes, block } = ctx.split(raftersOwn, [], `${R.tag} RAFTER NOTES`);
    const got: Block[] = [];
    let i = 0;
    while (i < views.length) {
      let placed = 0;
      for (let n = views.length - i; n >= 1 && !placed; n--) {
        const vs = views.slice(i, i + n), half = Math.ceil(vs.length / 2), extra = got.length ? [] : block;
        const b = firstFit([join([...vs, ...extra], false), join([join(vs.slice(0, half), false), join([...vs.slice(half), ...extra], false)], true)]);
        if (b) ((placed = n), got.push(b));
      }
      if (!placed) break;
      i += placed;
    }
    if (i < views.length) continue;
    raftPages = got.map((b, k) => ({ blocks: [centre(b)], subtitle: `ROOF ${R.tag} RAFTERS${got.length > 1 ? ` ${k + 1} OF ${got.length}` : ""}`, notes, legend: [], scale: sc, frame: sheet("roof-rafters") }));
    break;
  }
  if (!raftPages) throw new FrameError(`${R.tag}'s rafters don't fit on an A3 sheet even at 1:100.`);
  pages.push(...raftPages);
  // ---- the member schedule and the metres by section ----
  const counts = new Map<number, number>();
  for (const x of R.members) counts.set(x.mark, (counts.get(x.mark) ?? 0) + 1);
  const marks = [...counts].sort((a, c) => a[0] - c[0]);
  const noteOf = (mk: number) => {
    const x = R.members.find((q) => q.mark === mk)!.m;
    return x.profile ? (x.profile.birds.length ? `BIRDSMOUTH ${x.profile.birds.length === 2 ? "ON EACH PLATE" : `SEAT ${mm(x.profile.birds[0].seat)}`}` : "NO BIRDSMOUTH") : x.kind === "ceiling_joist" && x.sec.length > 4 ? "TOP CORNERS CUT TO THE SLOPE" : x.kind === "collar_tie" ? "ENDS CUT TO THE RAFTERS' BACKS" : x.kind === "gable_stud" ? "TOP CUT TO THE END RAFTER" : "";
  };
  const rows = marks.map(([mk, qty]) => {
    const pi = ctx.firstOf.get(mk)!;
    return [String(mk), pi.label, `${mm(pi.W)} x ${mm(pi.T)}`, mm(pi.L), String(qty), noteOf(mk)];
  });
  if (g.battenFamily && r.battens) rows.push(["–", "BATTEN", `${mm(r.battens.w)} x ${mm(r.battens.t)}`, mm(g.battenFamily.length), String(g.battenFamily.rows), "COUNTED, NOT MODELLED"]);
  const sched = tableBlock(`${R.tag} ROOF MEMBERS`, ["MARK", "MEMBER", "SECTION", "LENGTH", "QTY", "NOTE"], rows, [false, true, false, false, false, true]);
  const metres = tableBlock(`${R.tag} METRES BY SECTION`, ["SECTION", "METRES", "MEMBERS"], f.metres_by_section.map((x) => [x.section.toUpperCase().replace(/ X /g, " x "), (Math.round(x.metres * 100) / 100).toFixed(2), String(x.members)]), [true, false, false]);
  const schedOwn = [...common, "QTY IS FOR THIS ROOF. SECTIONS ARE DEPTH x THICKNESS (A BATTEN'S WIDTH x THICKNESS); LENGTHS ARE CUT LENGTHS, LONG POINT TO LONG POINT."];
  const { notes, block } = ctx.split(schedOwn, [], `${R.tag} SCHEDULE NOTES`);
  const got = firstFit([join([sched, join([cutsTable, metres, ...block], false)], false), join([sched, join([cutsTable, metres, ...block], false)], true), join([join([sched, metres], true), join([cutsTable, ...block], true)], false)]);
  if (!got) throw new FrameError(`${R.tag}'s member schedule doesn't fit on an A3 sheet.`);
  pages.push({
    blocks: [centre(got)],
    subtitle: `ROOF ${R.tag} SCHEDULE`,
    notes,
    legend: [],
    scale: 1,
    frame: sheet("roof-schedule", { table: marks.map(([mark, qty]) => ({ mark, qty })), lengths: marks.map(([mark]) => ({ mark, L: ctx.firstOf.get(mark)!.L })) }),
    schedule: marks.map(([mark, qty]) => { const pi = ctx.firstOf.get(mark)!; return { mark, qty, T: pi.T, W: pi.W, L: pi.L, material: ctx.spec(pi) }; }),
  });
  return pages;
}
