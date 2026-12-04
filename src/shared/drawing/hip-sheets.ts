// Hip and hip-and-valley roof drawings: the sheets for a roof made by the hip maker (src/workshop/roof-hips.ts), drawn
// by frames.ts through roof-sheets.ts with the same title block, notes and checks as a gable's:
//   - the roof plan: every member seen from above (ridges, hips, valleys, common, crown and end rafters, creepers), the
//     wall plates under it dashed, the line of the eaves, each plane's rafter centres as running sizes along its own
//     eave from its set-out corner, the overhangs, a pitch arrow on each plane pointing down its slope, a mark on each
//     kind of member;
//   - section A along a common rafter, with its run and rise, and its eave at a larger scale;
//   - each hip and valley, and the longest of each other kind of rafter, laid flat as its own solid is, with every cut
//     placed along its top edge and its underside;
//   - the cutting list: a row for every different rafter and creeper, its lengths, its own pitch, its plumb, cheek and
//     seat cuts, its drop, and the step from one creeper to the next;
//   - the member schedule and the metres of each section.
// Lengths and stations are measured from the model's solids; angles and steps are the ones the maker cut them to.
import type { ViewLines } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, FIRST, GAP, Occupied, PAST, TICK, leaderNote } from "./dims.js";
import { type Box, type DimMeta, type P2, type Prim, TH, W, mm, textBox, wrap } from "./prims.js";
import { type Placement, arrow, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, key, placeView, titleUnder } from "./blocks.js";
import { AREA_H, AREA_W, type FrameSheet, FrameError, type Page, centre, firstFit, fitsArea, join, joinSegments, placeMark, tableBlock } from "./frames.js";
import { ROOF_DETAIL_SCALES, ROOF_PLAN_SCALES, ROOF_SECTION_SCALES, type RoofCtx, type RoofInfo, type RoofView } from "./roof-sheets.js";
import { layFlat } from "./stair-sheets.js";
import type { RoofMember } from "../../workshop/roof-frame.js";
import type { Plane } from "../../workshop/roof-planes.js";

const r1 = (v: number) => Math.round(v * 10) / 10;
const deg = (v: number) => `${r1(v)}°`;
const uniq = (xs: number[], tol = 0.05) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > tol);
const ring = (pts: P2[]): [P2, P2][] => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]);
const boxOf = (pts: P2[]): Box => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const WALL_DROP = 450;
const KIND_ORDER = ["ridge", "hip", "valley", "rafter", "crown_rafter", "end_rafter", "fly_rafter", "creeper", "valley_creeper", "cripple_creeper"];
type Mem = RoofInfo["members"][number];
/** The kinds drawn laid flat one a mark (their cuts differ end to end); the others, the longest of each name. */
const EVERY = ["hip", "valley"];
const stations = (lines: ViewLines, extra: { across?: number[]; up?: number[] } = {}): RoofView => {
  const pts = lines.chains.flatMap((c) => c.pts);
  return { across: [...pts.map((p) => p[0]), ...(extra.across ?? [])], up: [...pts.map((p) => p[1]), ...(extra.up ?? [])] };
};
function note(b: Block, occ: Occupied, tip: P2, s: string, view: string, prefer: P2[] = []) {
  const n = leaderNote(tip, s, occ, view, prefer);
  if (n) addPrims(b, n.prims);
  return !!n;
}
/** A plane's rafter centres: every member on it that is set out along its eave, as a distance from its set-out corner. */
export const planeCentres = (R: RoofInfo, plane: string) => uniq(R.members.filter((x) => x.m.plane === plane && x.m.centre !== undefined).map((x) => x.m.centre!));
/** Every angle a hip roof's members are cut to, to one place: its sheets write no other. */
export function hipAngles(R: RoofInfo): number[] {
  const out = new Set<number>([90, 45]);
  for (const c of R.made.facts.cutting ?? []) for (const v of [c.pitch_deg, c.plumb_to_edge_deg, ...c.edge_cuts.flatMap((e) => [e.off_square_deg, e.to_side_deg])]) out.add(r1(v));
  return [...out];
}

/* ---------------- the roof plan ---------------- */

/** Where a size's line can start on the eave line: its furthest point that way at a place along the other axis. */
function reach(eave: P2[], at: number, side: "above" | "left"): number {
  const i = side === "above" ? 0 : 1, j = 1 - i, vs: number[] = [];
  for (const [a, c] of ring(eave)) if (Math.min(a[i], c[i]) - 0.05 <= at && at <= Math.max(a[i], c[i]) + 0.05) vs.push(a[j], c[j]);
  return side === "above" ? Math.max(...vs) : Math.min(...vs);
}

/** Running sizes along one plane's eave, from its set-out corner: a value at each rafter's centre, outside the eave. */
function runAlong(b: Block, occ: Occupied, pl: Placement, P: Plane, eave: number, cs: number[], frame: string, chain: string, edge: [P2, P2] | null): DimMeta[] {
  const view = pl.view, out: P2 = [-P.up[0], -P.up[1]], o: P2 = [P.a[0] + out[0] * eave, P.a[1] + out[1] * eave];
  const on = (c: number): P2 => toPage(pl, [o[0] + P.dir[0] * c, o[1] + P.dir[1] * c]);
  const off = (p: P2, d: number): P2 => [p[0] + out[0] * d, p[1] + out[1] * d];
  const st = cs.filter((c) => Math.abs(c) > 0.5);
  if (!st.length) return [];
  const lo = Math.min(0, ...st), hi = Math.max(0, ...st), hor = Math.abs(P.dir[0]) > 0.5;
  const prims: Prim[] = [{ t: "line", a: off(on(lo), FIRST), b: off(on(hi), FIRST), w: W.thin, layer: "DIMS", view }, { t: "circle", c: off(on(0), FIRST), r: 1.1, w: W.thin, layer: "DIMS", view }];
  for (const c of [0, ...st]) {
    const q = off(on(c), FIRST);
    prims.push({ t: "line", a: off(on(c), GAP), b: off(on(c), FIRST + PAST), w: W.thin, layer: "DIMS", view });
    if (c) prims.push({ t: "line", a: [q[0] - TICK, q[1] - TICK], b: [q[0] + TICK, q[1] + TICK], w: W.visible, layer: "DIMS", view });
  }
  addPrims(b, prims);
  occ.addPrims(prims);
  // (a foot on the eave line itself: at a recess the set-out corner is past the eave line's end)
  const clamp = (p: P2): P2 => {
    if (!edge) return p;
    const [a, c] = edge.map((q) => toPage(pl, q));
    return [Math.min(Math.max(p[0], Math.min(a[0], c[0])), Math.max(a[0], c[0])), Math.min(Math.max(p[1], Math.min(a[1], c[1])), Math.max(a[1], c[1]))];
  };
  const metas: DimMeta[] = [];
  for (const c of st) {
    const at0 = off(on(c), FIRST + PAST + 0.7);
    const make = (sh: number) => {
      const at: P2 = [at0[0] + P.dir[0] * sh, at0[1] + P.dir[1] * sh];
      return hor ? text(at, mm(Math.abs(c)), TH.note, { anchor: out[1] < 0 ? "end" : "start", base: "middle", rot: 90, layer: "DIMS", role: "dim", view }) : text(at, mm(Math.abs(c)), TH.note, { anchor: out[0] < 0 ? "end" : "start", base: "middle", layer: "DIMS", role: "dim", view });
    };
    // (two centres close together: the second value steps aside, a short line back to its tick)
    let t = make(0);
    for (const n of [0, 1, -1, 2, -2, 3, -3]) {
      const tried = make(n * (TH.note + 1.2));
      if (!occ.free(textBox(tried))) continue;
      t = tried;
      if (n) addPrims(b, [{ t: "line", a: off(on(c), FIRST + PAST), b: [at0[0] + P.dir[0] * n * (TH.note + 1.2) - out[0] * 0.1, at0[1] + P.dir[1] * n * (TH.note + 1.2) - out[1] * 0.1], w: W.thin, layer: "DIMS", view }]);
      break;
    }
    addPrims(b, [t]);
    occ.texts.push(textBox(t));
    metas.push({ view, line: [off(on(0), FIRST), off(on(c), FIRST)], text: textBox(t), value: Math.abs(c), key: key(frame, "run", 0, c), chain: `${chain}~running`, feet: [clamp(on(0)), clamp(on(c))] });
  }
  // the plane's name by its set-out corner, back from the first size
  const back = st[0] > 0 ? -1 : 1, q = off(on(0), FIRST), at: P2 = [q[0] + P.dir[0] * back * 2.4, q[1] + P.dir[1] * back * 2.4];
  const name = hor ? text(at, P.id, TH.note, { anchor: P.dir[0] * back < 0 ? "end" : "start", base: "middle", bold: true, layer: "DIMS", role: "note", view }) : text([at[0], at[1] + (P.dir[1] * back < 0 ? -TH.note : 0)], P.id, TH.note, { anchor: "middle", base: "baseline", bold: true, layer: "DIMS", role: "note", view });
  if (occ.free(textBox(name))) (addPrims(b, [name]), occ.texts.push(textBox(name)));
  return metas;
}

export function hipPlan(R: RoofInfo, scale: number, view: string): { b: Block; missing: number[]; inner: { plane: string; centres: number[] }[] } {
  const g = R.made.geom, r = g.r, sk = g.skeleton!, eave = g.faces?.outline ?? sk.outline, k = 1 / scale;
  const vis = R.members.flatMap((x) => ring(x.m.plan));
  const plates = ring(sk.outline).map(([a, c]) => ({ pts: [a, c], kind: "hidden" as const, part: 0 }));
  const bb = boxOf([...R.members.flatMap((x) => x.m.plan), ...eave]), pb = boxOf(sk.outline);
  const lines: ViewLines = { chains: [...joinSegments([...vis, ...ring(eave)]), ...plates], arcs: [], hatches: [], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  const kx = (a: number, c: number) => key(`${R.tag}-plan`, "x", a, c), ky = (a: number, c: number) => key(`${R.tag}-plan`, "y", a, c);
  // the overhangs and the plates' overall sizes, outside every plane's set-out
  const xs = uniq([bb[0], pb[0], pb[2], bb[2]], 0.5), ys = uniq([bb[1], pb[1], pb[3], bb[3]], 0.5);
  const dims: DimSpec[] = [];
  if (xs.length > 2) dims.push({ side: "above", stations: xs, feet: xs.map((x) => reach(eave, x, "above")), keys: [], keyFn: kx, total: bb[2] - bb[0], tier: 3 });
  dims.push({ side: "above", stations: [bb[0], bb[2]], feet: [reach(eave, bb[0], "above"), reach(eave, bb[2], "above")], keys: [kx(bb[0], bb[2])], overall: true, total: bb[2] - bb[0], tier: xs.length > 2 ? 4 : 3 });
  if (ys.length > 2) dims.push({ side: "left", stations: ys, feet: ys.map((y) => reach(eave, y, "left")), keys: [], keyFn: ky, total: bb[3] - bb[1], tier: 3 });
  dims.push({ side: "left", stations: [bb[1], bb[3]], feet: [reach(eave, bb[1], "left"), reach(eave, bb[3], "left")], keys: [ky(bb[1], bb[3])], overall: true, total: bb[3] - bb[1], tier: ys.length > 2 ? 4 : 3 });
  const title = `${R.tag} ROOF PLAN`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (p: P2) => toPage(pl, p);
  // each plane's rafter centres along its own eave, from its set-out corner
  const across: number[] = [], up: number[] = [], inner: { plane: string; centres: number[] }[] = [];
  for (const plane of g.planes) {
    const cs = planeCentres(R, plane.id);
    if (!cs.length) continue;
    const out: P2 = [-plane.up[0], -plane.up[1]], o: P2 = [plane.a[0] + out[0] * r.eave, plane.a[1] + out[1] * r.eave];
    // (its eave: the edge of the eave line that lies along it; a recess when it isn't on the outside of the whole roof)
    const edge = ring(eave).find(([a, c]) => Math.abs((a[0] - o[0]) * out[0] + (a[1] - o[1]) * out[1]) < 0.05 && Math.abs((c[0] - o[0]) * out[0] + (c[1] - o[1]) * out[1]) < 0.05 && Math.abs((c[0] - a[0]) * plane.dir[1] - (c[1] - a[1]) * plane.dir[0]) < 0.05) ?? null;
    const outer = out[0] ? Math.abs(o[0] - (out[0] < 0 ? bb[0] : bb[2])) < 0.5 : Math.abs(o[1] - (out[1] < 0 ? bb[1] : bb[3])) < 0.5;
    if (outer) {
      b.dims.push(...runAlong(b, occ, pl, plane, r.eave, cs, `${R.tag}-plan-${plane.id}`, `${view}.setout-${plane.id}`, edge));
      for (const c of [0, ...cs]) (across.push(plane.a[0] + plane.dir[0] * c), up.push(plane.a[1] + plane.dir[1] * c));
      continue;
    }
    // an inner plane (its eave is in a recess, where the sizes of two planes would cross): its set-out corner and the
    // way its centres run are marked, and its centres are in the table beside the plan
    inner.push({ plane: plane.id, centres: cs });
    const c0 = P(plane.a), way = cs.some((c) => c > 0.5) ? 1 : -1, d: P2 = [plane.dir[0] * way, plane.dir[1] * way];
    const at: P2 = [c0[0] + plane.up[0] * 2.6 + d[0] * 2.2, c0[1] + plane.up[1] * 2.6 + d[1] * 2.2], tip: P2 = [at[0] + d[0] * 7, at[1] + d[1] * 7];
    const ps: Prim[] = [{ t: "circle", c: c0, r: 1.1, w: W.thin, layer: "SYMBOLS", view }, { t: "line", a: at, b: tip, w: W.thin, layer: "NOTES", view }, arrow(tip, d, "NOTES")];
    addPrims(b, ps);
    occ.addPrims(ps.slice(1, 2));
    if (!note(b, occ, c0, `${plane.id} SET-OUT`, view, [[c0[0] - plane.up[0] * 9 - d[0] * 3, c0[1] - plane.up[1] * 9 - d[1] * 3], [c0[0] - plane.up[0] * 14 - d[0] * 6, c0[1] - plane.up[1] * 14 - d[1] * 6]])) inner[inner.length - 1].plane = plane.id;
  }
  // a pitch arrow on each plane, in a bay between two of its rafters, pointing down its slope
  for (const plane of g.planes) {
    const mine = R.members.filter((x) => x.m.plane === plane.id && x.m.centre !== undefined).sort((a, c) => a.m.centre! - c.m.centre!);
    const runOf = (x: Mem) => Math.max(...x.m.plan.map((q) => (q[0] - plane.a[0]) * plane.up[0] + (q[1] - plane.a[1]) * plane.up[1]));
    const s = scale > 50 ? `${plane.id} ${deg(R.pitch)}` : `${plane.id} ${deg(R.pitch)} PITCH`, vert = Math.abs(plane.up[1]) > 0.5;
    const bays = mine.slice(1).map((x, j) => ({ c: (mine[j].m.centre! + x.m.centre!) / 2, run: Math.min(runOf(mine[j]), runOf(x)), gap: x.m.centre! - mine[j].m.centre! })).sort((a, c) => c.run - a.run);
    let done = false;
    for (const bay of bays) {
      const at = (u: number) => P([plane.a[0] + plane.dir[0] * bay.c + plane.up[0] * u, plane.a[1] + plane.dir[1] * bay.c + plane.up[1] * u]);
      const hi = at(bay.run * 0.62), lo = at(bay.run * 0.05);
      const t = text(hi, s, TH.note, { anchor: "middle", base: "middle", ...(vert ? { rot: 90 as const } : {}), layer: "NOTES", role: "note", view });
      const tb = textBox(t), d: P2 = [-plane.up[0], -plane.up[1]];
      const tail: P2 = vert ? [hi[0], d[1] < 0 ? tb[1] - 1.2 : tb[3] + 1.2] : [d[0] < 0 ? tb[0] - 1.2 : tb[2] + 1.2, hi[1]];
      if ((lo[0] - tail[0]) * d[0] + (lo[1] - tail[1]) * d[1] < 4 || !occ.free(tb)) continue;
      const ps: Prim[] = [t, { t: "line", a: tail, b: lo, w: W.thin, layer: "NOTES", view }, arrow(lo, d, "NOTES")];
      addPrims(b, ps);
      occ.addPrims(ps);
      done = true;
      break;
    }
    if (!done && mine.length) note(b, occ, P([plane.a[0] + plane.dir[0] * mine[0].m.centre! + plane.up[0] * 300, plane.a[1] + plane.dir[1] * mine[0].m.centre! + plane.up[1] * 300]), s, view);
  }
  // a mark on each kind of member, beside one of them: the fewest first
  const rects = new Map<number, Box[]>();
  for (const x of R.members) rects.set(x.mark, [...(rects.get(x.mark) ?? []), boxOf(x.m.plan.map(P))]);
  const missing: number[] = [];
  // (ridges, hips and valleys first, then the rafters, then the creepers: on a big roof not every creeper's mark has room)
  const rank = (mark: number) => KIND_ORDER.indexOf(R.members.find((x) => x.mark === mark)!.m.kind);
  for (const [mark, rs] of [...rects].sort((a, c) => rank(a[0]) - rank(c[0]) || a[1].length - c[1].length || a[0] - c[0])) {
    // (a member lying at an angle: the mark goes to its middle, where its box's middle is on it)
    const got = placeMark(occ, rs.map((q) => (Math.min(q[2] - q[0], q[3] - q[1]) > 4 ? [(q[0] + q[2]) / 2 - 0.2, (q[1] + q[3]) / 2 - 0.1, (q[0] + q[2]) / 2 + 0.2, (q[1] + q[3]) / 2 + 0.1] as Box : q)), mark, view, [(vm.box[0] + vm.box[2]) / 2, (vm.box[1] + vm.box[3]) / 2]);
    if (!got) {
      missing.push(mark);
      continue;
    }
    addPrims(b, got.prims);
    b.balloons.push({ mark, at: got.at, view });
  }
  titleUnder(b, vm, R.tag, title, scale);
  R.views[view] = stations(lines, { across, up });
  return { b, missing, inner };
}

/* ---------------- section A along a common rafter, and its eave ---------------- */

/** The rafter the section is drawn along: a common rafter, else a crown rafter, else the longest creeper. */
function sectionRafter(R: RoofInfo): Mem {
  const order = ["rafter", "crown_rafter", "end_rafter", "creeper", "valley_creeper", "cripple_creeper"];
  // (one with square ends across its thickness before one with a cheek cut)
  const xs = R.members.filter((x) => x.m.profile && order.includes(x.m.kind) && x.m.cutting?.birdsmouth).sort((a, c) => order.indexOf(a.m.kind) - order.indexOf(c.m.kind) || a.m.cutting!.edge_cuts.length - c.m.cutting!.edge_cuts.length || c.m.length - a.m.length);
  if (!xs.length) throw new FrameError(`${R.tag}: none of its rafters sits on a plate, so there is no section to draw.`);
  return xs[0];
}
/** Its linework: the rafter's own solid seen from its side and stood at its pitch, its birdsmouth's heel on the plate's
 *  outside top corner, and the wall's top under it. The seat, plumb cut and height over the plate are measured from it. */
function sectionLines(R: RoofInfo) {
  const r = R.made.geom.r, x = sectionRafter(R), z0 = r.front.z, w = r.front.w, p = (x.m.cutting!.pitch_deg * Math.PI) / 180;
  const flat = layFlat(R.parts!, [x.index], 0.5), fp = flat.lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const und = uniq(fp.filter((q) => Math.abs(q[1]) < 0.05).map((q) => q[0])), top = uniq(fp.filter((q) => Math.abs(q[1] - flat.D) < 0.05).map((q) => q[0]));
  // the birdsmouth: its plumb cut leaves the underside at the foot, its seat at the seat's end, the heel between them
  const foot = und[1] ?? 0, seatEnd = und[2] ?? foot;
  const heel = fp.filter((q) => q[1] > 0.05 && q[1] < flat.D * 0.8 && q[0] > foot - 0.05 && q[0] < seatEnd + 0.05).sort((a, c) => c[1] - a[1])[0] ?? ([foot, 0] as P2);
  const rot = (q: P2): P2 => [q[0] * Math.cos(p) - q[1] * Math.sin(p), q[0] * Math.sin(p) + q[1] * Math.cos(p)], H = rot(heel);
  const sec = (q: P2): P2 => [rot(q)[0] - H[0], rot(q)[1] - H[1] + z0];
  const pts = fp.map(sec);
  const segs: [P2, P2][] = [[[0, z0 - WALL_DROP], [0, z0]], [[w, z0 - WALL_DROP], [w, z0]], [[0, z0], [w, z0]]];
  const bb = boxOf([...pts, [0, z0 - WALL_DROP]]);
  const a = sec([top[0], flat.D]), c = sec([top.at(-1)!, flat.D]);
  const lines: ViewLines = { chains: [...flat.lines.chains.map((ch) => ({ ...ch, pts: ch.pts.map(sec) })), ...joinSegments(segs, 0)], arcs: [], hatches: [], min: [bb[0], bb[1]], max: [bb[2], bb[3]], ms: 0 };
  return { x, pts, z0, w, bb, lines, seat: sec([seatEnd, 0])[0], plumb: z0 - sec([foot, 0])[1], hap: a[1] + ((c[1] - a[1]) * (0 - a[0])) / (c[0] - a[0]) - z0 };
}

export function hipSection(R: RoofInfo, scale: number, view: string): Block {
  const k = 1 / scale, { x, pts, z0, w, bb, lines, hap } = sectionLines(R), p = x.m.cutting!.pitch_deg;
  const ku = (a: number, c: number) => key(`${R.tag}-sec`, "u", a, c), kz = (a: number, c: number) => key(`${R.tag}-sec`, "z", a, c);
  const lowAt = (u: number) => Math.min(...pts.filter((q) => Math.abs(q[0] - u) < 0.05).map((q) => q[1]));
  const top = pts.reduce((a, c) => (c[1] > a[1] ? c : a));
  const us = uniq([bb[0], 0, bb[2]], 0.5);
  const dims: DimSpec[] = [
    { side: "below", stations: us, feet: us.map((u) => (Math.abs(u) < 0.05 ? z0 - WALL_DROP : lowAt(u))), keys: [], keyFn: ku, total: bb[2] - bb[0], tier: 0 },
    { side: "right", stations: [z0, top[1]], feet: [w, top[0]], keys: [kz(z0, top[1])], overall: true, total: top[1] - z0, tier: 0 },
  ];
  const title = "SECTION A";
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "section", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (u: number, z: number) => toPage(pl, [u, z]);
  const T = Math.tan((p * Math.PI) / 180), mid = (bb[2] + 0) / 2;
  note(b, occ, P(mid, z0 + hap + mid * T), `${deg(p)} PITCH, ${Math.round(T * 1000)} IN 1000`, view);
  note(b, occ, P(w / 2, z0), `TOP OF PLATES ${mm(z0)} ABOVE FLOOR`, view);
  titleUnder(b, vm, "A", title, scale, undefined, `ALONG ${x.m.name.toUpperCase()} ${x.m.id}, MARK ${x.mark}`);
  R.views[view] = stations(lines);
  return b;
}

/** The eave at a larger scale: the birdsmouth's seat and plumb cut, and the rafter over the plate. */
export function hipEave(R: RoofInfo, scale: number, view: string): Block | null {
  const r = R.made.geom.r, k = 1 / scale, { x, z0, w, lines, seat: s, plumb, hap } = sectionLines(R), c = x.m.cutting!;
  if (!c.birdsmouth || s < 0.5) return null;
  const p = c.pitch_deg, T = Math.tan((p * Math.PI) / 180);
  const clip: [number, number, number, number] = [-r.eave - 60, z0 - 260, w + 260, z0 + hap + (w + 260) * T + 60];
  const dims: DimSpec[] = [
    { side: "below", stations: [0, s], feet: [z0, z0], keys: [], keyFn: (a, q) => key(`${R.tag}-eave`, "u", a, q), partial: true, tier: 0 },
    { side: "left", stations: uniq([z0 - plumb, z0, z0 + hap]), feet: uniq([z0 - plumb, z0, z0 + hap]).map(() => 0), keys: [], keyFn: (a, q) => key(`${R.tag}-eave`, "z", a, q), partial: true, tier: 0 },
  ];
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title: "EAVE DETAIL" };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (u: number, z: number) => toPage(pl, [u, z]);
  const near = (tip: P2, dx: number, dy: number): P2[] => [12, 18, 26].map((d) => [tip[0] + dx * d, tip[1] + dy * d] as P2);
  const t1 = P(s * 0.5, z0), t2 = P(0, z0 - plumb / 2);
  note(b, occ, t1, `SEAT CUT ${deg(c.seat_to_edge_deg)}\nTO THE EDGE`, view, near(t1, 1, -1));
  if (plumb > 0.5) note(b, occ, t2, `PLUMB CUT ${deg(c.plumb_to_edge_deg)}\nTO THE EDGE`, view, [...near(t2, -1.4, -1), ...near(t2, -1, -1.6)]);
  if (r.eave > 0) {
    const t3 = P(-r.eave, z0 + hap - r.eave * T - 20);
    note(b, occ, t3, `TAIL CUT ${r.tail === "plumb" ? "PLUMB" : "SQUARE"}`, view, near(t3, 1, 1));
  }
  titleUnder(b, vm, "B", "EAVE DETAIL", scale);
  R.views[view] = stations(lines, { up: [z0 - plumb, z0, z0 + hap], across: [0, s] });
  return b;
}

/* ---------------- a member laid flat, as its solid is ---------------- */

/** What a member's cuts are, in lines of words under its view: its own pitch, each end, its seat, its drop. */
function cutWords(x: Mem): string[] {
  const c = x.m.cutting;
  if (!c) return [];
  const end = (e: "low" | "high") => c.edge_cuts.filter((q) => q.end === e).map((q) => `CHEEK CUT ${deg(q.off_square_deg)} OFF SQUARE AGAINST ${q.against.toUpperCase()}`);
  const level = c.pitch_deg < 0.05;
  return [
    level ? "LEVEL: ITS ENDS CUT PLUMB" : `ITS OWN PITCH ${deg(c.pitch_deg)}: PLUMB CUTS ${deg(c.plumb_to_edge_deg)} TO THE EDGE${c.birdsmouth ? `, SEAT CUT ${deg(c.seat_to_edge_deg)} TO THE EDGE` : ""}`,
    ...(c.birdsmouth ? [`BIRDSMOUTH: SEAT ${mm(c.birdsmouth.seat_mm)}${c.birdsmouth.plumb_mm > 0.05 ? `, PLUMB CUT ${mm(c.birdsmouth.plumb_mm)}` : ""}`] : []),
    ...(end("low").length ? [`LOW END: ${end("low").join("; ")}`] : []),
    ...(end("high").length ? [`HIGH END: ${end("high").join("; ")}`] : []),
    ...(c.drop_mm > 0.05 ? [`DROPPED ${mm(c.drop_mm)} (MEASURED PLUMB), ITS TOP SQUARE`] : []),
  ];
}

export function memberView(R: RoofInfo, parts: PartInfo[], x: Mem, count: number, scale: number, view: string, bubble: string, also: string): Block {
  const k = 1 / scale, { lines, L, D } = layFlat(parts, [x.index], 0.5);
  const pts = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const at = (v: number) => uniq(pts.filter((p) => Math.abs(p[1] - v) < 0.05).map((p) => p[0]));
  const top = at(D), under = at(0), frame = `${R.tag}-${x.mark}`;
  // (an end's long point is where its outline reaches furthest: a foot there for the overall size)
  const footOf = (u: number, low: boolean) => { const vs = pts.filter((p) => Math.abs(p[0] - u) < 0.05).map((p) => p[1]); return vs.length ? (low ? Math.min(...vs) : Math.max(...vs)) : low ? 0 : D; };
  const below = uniq([0, ...under, L]);
  const dims: DimSpec[] = [
    ...(top.length > 1 ? [{ side: "above" as const, stations: top, feet: top.map(() => D), keys: [], keyFn: (a: number, c: number) => key(frame, "a", a, c), total: top.at(-1)! - top[0], tier: 0 }] : []),
    { side: "above", stations: [0, L], feet: [footOf(0, false), footOf(L, false)], keys: [key(frame, "a", 0, L)], overall: true, total: L, tier: top.length > 1 ? 1 : 0 },
    { side: "below", stations: below, feet: below.map((u) => footOf(u, true)), keys: [], keyFn: (a, c) => key(frame, "under", a, c), total: L, tier: 0 },
    ...(top.length && under.length ? [{ side: "left" as const, stations: [0, D], feet: [under[0], top[0]], keys: [key(frame, "b", 0, D)], overall: true, total: D, tier: 0 }] : []),
  ];
  const title = `${x.m.name.toUpperCase()}, ${count} OFF, MARK ${x.mark}${also}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], scale, dims, kind: "part", title, mark: x.mark };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pi = parts[x.index];
  titleUnder(b, vm, bubble, title, scale, undefined, [`${mm(pi.W)} x ${mm(pi.T)}, ${mm(L)} LONG POINT TO LONG POINT${top.length > 1 ? `, ${mm(top.at(-1)! - top[0])} ALONG ITS TOP EDGE` : ""}`, ...cutWords(x)].flatMap((s) => wrap(s, TH.note, 118)).join("\n"));
  R.views[view] = stations(lines, { across: [0, L], up: [0, D] });
  return b;
}

/* ---------------- the pages ---------------- */

/** A hip roof's pages: its plan, section A with the eave, its members laid flat, the cutting list, its schedule. */
export function hipPages(R: RoofInfo, ctx: RoofCtx): Page[] {
  const g = R.made.geom, r = g.r, p = r.pitch, f = R.made.facts, parts = R.parts!;
  const per = Math.round(Math.tan((p * Math.PI) / 180) * 1000);
  const pages: Page[] = [];
  const sheet = (kind: FrameSheet["kind"], extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind, roof: R.tag, ...extra });
  const v = (s: string) => `${R.tag}${s}`;
  const has = (kd: string) => R.members.some((x) => x.m.kind === kd);
  const common = [
    `${r.kind === "hip" ? "HIP" : "HIP AND VALLEY"} ROOF ${R.tag}, STICK FRAMED (CUT ON SITE). PITCH ${deg(p)}: COMMON RAFTERS' PLUMB CUTS ${deg(90 - p)} TO THE EDGE, SEAT CUTS ${deg(p)} TO THE EDGE, ${per} RISE IN 1000 RUN. HIPS AND VALLEYS HAVE THEIR OWN PITCH: SEE THE CUTTING LIST.`,
    "LENGTHS ARE LONG POINT TO LONG POINT. A BIRDSMOUTH'S HEEL SITS ON THE OUTSIDE TOP CORNER OF ITS PLATE.",
    ...(ctx.inArrangement ? [`PART MARKS ARE THE 3D MODEL'S PART NUMBERS IN ${ctx.title.toUpperCase()}.`] : ["PART MARKS ARE THE 3D MODEL'S PART NUMBERS."]),
  ];
  // ---- the plan ----
  const planOwn = (inner: boolean, missing: boolean) => [...common, `PLAN FROM ABOVE: WALL PLATES DASHED; THE THIN LINE IS THE LINE OF THE EAVES${r.eave > 0 ? `, ${mm(r.eave)} OUT` : ""}. EVERY PLANE AT ${deg(p)} PITCH; ARROWS POINT DOWN THE SLOPE.`, `RAFTER CENTRES ARE RUNNING SIZES ALONG EACH PLANE'S EAVE FROM ITS SET-OUT CORNER (THE CIRCLE WITH ITS NAME).${inner ? " AN INNER PLANE'S ARE IN THE TABLE: THE CIRCLE ON ITS PLATE'S CORNER IS ITS SET-OUT CORNER, ITS ARROW THE WAY THEY RUN." : ""}${missing ? " NOT EVERY CREEPER'S MARK HAS ROOM AT THIS SCALE: FIND IT IN THE CUTTING LIST BY ITS PLANES AND LENGTH." : ""}`];
  let planPage: Page | null = null;
  for (const sc of ROOF_PLAN_SCALES) {
    const pv = hipPlan(R, sc, v("P"));
    if (!fitsArea(pv.b)) continue;
    const { notes, block } = ctx.split(planOwn(pv.inner.length > 0, pv.missing.length > 0), [], `${R.tag} PLAN NOTES`);
    // (the inner planes' centres, in a table: where two eaves meet in a recess their running sizes would cross)
    const setOut = pv.inner.length ? [tableBlock(`${R.tag} SET-OUT OF THE INNER PLANES`, ["PLANE", "RAFTER CENTRES ALONG ITS EAVE FROM ITS SET-OUT CORNER"], pv.inner.map((q) => { const way = q.centres.some((c) => c > 0.5) ? 1 : -1, list = (xs: number[]) => xs.map((c) => mm(Math.abs(c))).sort((a, c) => Number(a) - Number(c)).join(", "); const on = q.centres.filter((c) => c * way > 0.5), back = q.centres.filter((c) => c * way < -0.5); return [q.plane, `THE WAY ITS ARROW POINTS: ${list(on)}${back.length ? `\nBACK THE OTHER WAY: ${list(back)}` : ""}`]; }), [false, true], 124)] : [];
    const got = firstFit([join([pv.b, join([...setOut, ...block], false)], true), join([pv.b, join([...setOut, ...block], true)], false), join([pv.b, ...setOut, ...block], false)]);
    if (!got) continue;
    planPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} PLAN`, notes, legend: [], scale: sc, frame: sheet("roof-plan", { view: v("P"), ...(pv.inner.length ? { setOut: pv.inner.map((q) => ({ plane: q.plane, centres: q.centres.filter((c) => Math.abs(c) > 0.5).map((c) => Math.abs(c)) })) } : {}) }) };
    break;
  }
  if (!planPage) throw new FrameError(`${R.tag}'s roof plan doesn't fit on an A3 sheet even at 1:200.`);
  pages.push(planPage);
  // ---- section A and the eave detail ----
  const secOwn = [...common, "SECTION A IS ALONG ONE RAFTER FROM ITS TAIL TO ITS HIGH END, WITH THE TOP OF THE WALL UNDER IT. THE MEMBER IT MEETS AT THE TOP IS NOT SHOWN.", "HEIGHTS ARE ABOVE THE FLOOR (THE UNDERSIDE OF THE WALL FRAMES)."];
  let secPage: Page | null = null;
  for (const sc of ROOF_SECTION_SCALES) {
    const sv = hipSection(R, sc, v("S"));
    if (!fitsArea(sv)) continue;
    const tries: Block[] = [];
    for (const dsc of [...ROOF_DETAIL_SCALES].reverse()) {
      const dv = hipEave(R, dsc, v("D"));
      if (dv) tries.push(join([sv, dv], true), join([sv, dv], false));
    }
    tries.push(sv);
    const { notes, block } = ctx.split(secOwn, [], `${R.tag} SECTION NOTES`);
    const got = firstFit(tries.flatMap((t) => (block.length ? [join([t, ...block], true), join([t, ...block], false)] : [t])));
    if (!got) continue;
    secPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} SECTION`, notes, legend: [], scale: sc, frame: sheet("roof-section", { view: v("S") }) };
    break;
  }
  if (!secPage) throw new FrameError(`${R.tag}'s section doesn't fit on an A3 sheet even at 1:100.`);
  pages.push(secPage);
  // ---- laid flat: every different hip and valley; of each other kind of rafter, the longest ----
  const byMark = new Map<number, Mem[]>();
  for (const x of R.members) if (x.m.profile && x.m.kind !== "ridge") byMark.set(x.mark, [...(byMark.get(x.mark) ?? []), x]);
  const firsts = [...byMark.values()].map((xs) => xs[0]).sort((a, c) => KIND_ORDER.indexOf(a.m.kind) - KIND_ORDER.indexOf(c.m.kind) || c.m.length - a.m.length || a.mark - c.mark);
  const shown: { x: Mem; also: string }[] = [];
  for (const x of firsts) {
    if (EVERY.includes(x.m.kind)) shown.push({ x, also: "" });
    else if (!shown.some((q) => q.x.m.name === x.m.name)) {
      const n = firsts.filter((q) => q.m.name === x.m.name).length;
      shown.push({ x, also: n > 1 ? ` (THE LONGEST OF ${n})` : "" });
    }
  }
  const flatOwn = [...common, "EACH MEMBER IS DRAWN LAID FLAT AS ITS OWN SOLID IS, ITS LOW END ON THE LEFT AND ITS TOP EDGE UP. SIZES ABOVE ARE ALONG ITS TOP EDGE BETWEEN THE POINTS OF ITS CUTS; SIZES BELOW ALONG ITS UNDERSIDE, TO ITS BIRDSMOUTH AND ITS ENDS.", `EVERY HIP AND VALLEY IS DRAWN. OF EACH OTHER KIND OF RAFTER THE LONGEST IS DRAWN: THE CUTTING LIST HAS A ROW FOR EVERY ONE.`];
  const letters = "CDEFGHJKLMNQRTUVWXYZ";
  let flatPages: Page[] | null = null;
  for (const sc of ROOF_SECTION_SCALES) {
    const views = shown.map((q, i) => memberView(R, parts, q.x, byMark.get(q.x.mark)!.length, sc, `${v("T")}${i + 1}`, letters[i] ?? String(i + 1), q.also));
    if (views.some((x) => !fitsArea(x))) continue;
    const { notes, block } = ctx.split(flatOwn, [], `${R.tag} RAFTER NOTES`);
    const got: Block[] = [];
    let i = 0;
    while (i < views.length) {
      let placed = 0;
      for (let n = Math.min(views.length - i, 6); n >= 1 && !placed; n--) {
        const vs = views.slice(i, i + n), half = Math.ceil(vs.length / 2), extra = got.length ? [] : block;
        const b = firstFit([join([...vs, ...extra], false), join([join(vs.slice(0, half), false), join([...vs.slice(half), ...extra], false)], true)]);
        if (b) ((placed = n), got.push(b));
      }
      if (!placed) break;
      i += placed;
    }
    if (i < views.length) continue;
    flatPages = got.map((b, n) => ({ blocks: [centre(b)], subtitle: `ROOF ${R.tag} RAFTERS${got.length > 1 ? ` ${n + 1} OF ${got.length}` : ""}`, notes, legend: [], scale: sc, frame: sheet("roof-rafters") }));
    break;
  }
  if (!flatPages) throw new FrameError(`${R.tag}'s rafters don't fit on an A3 sheet even at 1:100.`);
  pages.push(...flatPages);
  // ---- the cutting list: a row for every different rafter and creeper ----
  const cutRows = firsts.map((x) => {
    const c = x.m.cutting!, n = byMark.get(x.mark)!, pi = ctx.firstOf.get(x.mark)!;
    const planes = [...new Set(n.map((q) => q.m.plane).filter(Boolean))].join(" ");
    const cheeks = [...new Set(c.edge_cuts.map((e) => `${deg(e.off_square_deg)} ${e.end === "low" ? "LOW" : "HIGH"}`))].join(", ");
    return [String(x.mark), pi.label, planes || "–", String(n.length), mm(pi.L), mm(c.top_edge_mm), deg(c.pitch_deg), `${deg(c.plumb_to_edge_deg)}`, c.birdsmouth ? `${mm(c.birdsmouth.seat_mm)}${c.birdsmouth.plumb_mm > 0.05 ? ` / ${mm(c.birdsmouth.plumb_mm)}` : ""}` : "–", c.drop_mm > 0.05 ? mm(c.drop_mm) : "–", c.neighbour_difference_mm && c.neighbour_difference_mm > 0.05 ? mm(c.neighbour_difference_mm) : "–", cheeks || "–"];
  });
  const cutHead = ["MARK", "MEMBER", "PLANES", "QTY", "LENGTH", "TOP EDGE", "PITCH", "PLUMB", "SEAT / PLUMB", "DROP", "STEP", "CHEEK CUTS"], cutWordsCol = [false, true, true, false, false, false, false, false, false, false, false, true];
  const listOwn = [...common, "THE CUTTING LIST. LENGTH IS LONG POINT TO LONG POINT; TOP EDGE IS ALONG THE TOP EDGE BETWEEN ITS END CUTS' LONG POINTS. PITCH IS THE MEMBER'S OWN SLOPE; PLUMB IS ITS PLUMB CUT'S ANGLE TO ITS EDGE. A CHEEK CUT IS ACROSS ITS THICKNESS, SO MANY DEGREES OFF SQUARE, AT THE END SAID. SEAT / PLUMB ARE ITS BIRDSMOUTH'S SEAT AND PLUMB CUT. DROP IS HOW FAR A HIP SITS DOWN, MEASURED PLUMB.", ...(has("creeper") || has("valley_creeper") || has("cripple_creeper") ? ["STEP IS THE DIFFERENCE IN LENGTH FROM ONE CREEPER TO THE NEXT AT THE RAFTER CENTRES, ALONG THE RAFTER."] : [])];
  const chunks: string[][][] = [];
  for (let i = 0; i < cutRows.length; ) {
    let j = i + 1;
    while (j < cutRows.length && tableBlock("X", cutHead, cutRows.slice(i, j + 1), cutWordsCol, AREA_W - 4).box[3] - tableBlock("X", cutHead, cutRows.slice(i, j + 1), cutWordsCol, AREA_W - 4).box[1] <= AREA_H - 40) j++;
    chunks.push(cutRows.slice(i, j));
    i = j;
  }
  chunks.forEach((rows, n) => {
    const name = `${R.tag} CUTTING LIST${chunks.length > 1 ? ` ${n + 1} OF ${chunks.length}` : ""}`, table = tableBlock(name, cutHead, rows, cutWordsCol, AREA_W - 4);
    const { notes, block } = ctx.split(listOwn, [], `${R.tag} CUTTING NOTES`);
    const got = firstFit([join([table, ...block], false), table]);
    if (!got) throw new FrameError(`${R.tag}'s cutting list doesn't fit on an A3 sheet.`);
    pages.push({ blocks: [centre(got)], subtitle: `ROOF ${name}`, notes: block.length && got === table ? [...ctx.standing, ...listOwn] : notes, legend: [], scale: 1, frame: sheet("roof-rafters") });
  });
  // ---- the member schedule and the metres by section ----
  const counts = new Map<number, number>();
  for (const x of R.members) counts.set(x.mark, (counts.get(x.mark) ?? 0) + 1);
  const marks = [...counts].sort((a, c) => a[0] - c[0]);
  const rows = marks.map(([mk, qty]) => {
    const pi = ctx.firstOf.get(mk)!, x = R.members.find((q) => q.mark === mk)!.m;
    return [String(mk), pi.label, `${mm(pi.W)} x ${mm(pi.T)}`, mm(pi.L), String(qty), x.cutting?.birdsmouth ? "BIRDSMOUTH ON ITS PLATE" : x.kind === "ridge" ? "" : x.profile ? "NO BIRDSMOUTH" : ""];
  });
  const head = ["MARK", "MEMBER", "SECTION", "LENGTH", "QTY", "NOTE"], wordsCol = [false, true, false, false, false, true];
  const half = Math.ceil(rows.length / 2);
  const sched = tableBlock(`${R.tag} ROOF MEMBERS`, head, rows, wordsCol), sched2 = join([tableBlock(`${R.tag} ROOF MEMBERS`, head, rows.slice(0, half), wordsCol, AREA_W / 2 - 8), tableBlock(`${R.tag} ROOF MEMBERS, CONTINUED`, head, rows.slice(half), wordsCol, AREA_W / 2 - 8)], true);
  const metres = tableBlock(`${R.tag} METRES BY SECTION`, ["SECTION", "METRES", "MEMBERS"], f.metres_by_section.map((x) => [x.section.toUpperCase().replace(/ X /g, " x "), (Math.round(x.metres * 100) / 100).toFixed(2), String(x.members)]), [true, false, false]);
  const schedOwn = [...common, "QTY IS FOR THIS ROOF. SECTIONS ARE DEPTH x THICKNESS; LENGTHS ARE CUT LENGTHS, LONG POINT TO LONG POINT."];
  const { notes, block } = ctx.split(schedOwn, [], `${R.tag} SCHEDULE NOTES`);
  const got = firstFit([join([sched, join([metres, ...block], false)], true), join([sched, metres, ...block], false), join([sched2, join([metres, ...block], true)], false), join([sched2, metres], false)]);
  if (!got) throw new FrameError(`${R.tag}'s member schedule doesn't fit on an A3 sheet.`);
  pages.push({
    blocks: [centre(got)], subtitle: `ROOF ${R.tag} SCHEDULE`, notes, legend: [], scale: 1,
    frame: sheet("roof-schedule", { table: marks.map(([mark, qty]) => ({ mark, qty })), lengths: marks.map(([mark]) => ({ mark, L: ctx.firstOf.get(mark)!.L })) }),
    schedule: marks.map(([mark, qty]) => { const pi = ctx.firstOf.get(mark)!; return { mark, qty, T: pi.T, W: pi.W, L: pi.L, material: ctx.spec(pi) }; }),
  });
  return pages;
}
