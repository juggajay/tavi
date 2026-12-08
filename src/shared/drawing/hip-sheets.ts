// Hip and hip-and-valley roof drawings: the sheets for a roof made by the hip maker (src/workshop/roof-hips.ts), drawn
// by frames.ts through roof-sheets.ts with the same title block, notes and checks as a gable's:
//   - the roof plan: every member seen from above (ridges, hips, valleys, common, crown and end rafters, creepers), the
//     wall plates under it dashed, the line of the eaves, each plane's rafter centres as running sizes along its own
//     eave from its set-out corner, the overhangs, a pitch arrow on each plane pointing down its slope, a mark on each
//     kind of member;
//   - section A along a common rafter, with its run and rise, the ridge it lands on cut across with its top and
//     underside as levels above the plates, and its eave at a larger scale;
//   - each ridge laid flat with running sizes to the centre of every rafter that lands on its side; each hip and
//     valley, and the longest of each other kind of rafter, laid flat as its own solid is, with every cut placed along
//     its top edge and its underside;
//   - a section square through the top of each different hip and valley with its backing bevel (the angle of each
//     roof plane to its square top), and each different cheek cut as the line it makes across the member's top edge
//     seen from above, with its angle and how far the long point is past the short one;
//   - the cutting list: a row for every different rafter and creeper, its lengths, its own pitch, its plumb, cheek and
//     seat cuts, its drop, and the step from one creeper to the next;
//   - the member schedule and the metres of each section.
// Lengths and stations are measured from the model's solids; angles and steps are the ones the maker cut them to,
// but a backing bevel (from the member's solid and the roof's planes) and a cheek cut's angle on its view (from the
// corners of the solid's top edge), which are measured. Checks: frame-checks.ts (F6, F7, F8, F17).
import type { ViewLines } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, FIRST, GAP, Occupied, PAST, TICK, leaderNote } from "./dims.js";
import { type Box, DASH, type DimMeta, type P2, type Prim, TH, type Text, W, mm, segHitsBox, textBox, textWidth, wrap } from "./prims.js";
import { type Placement, arrow, text, toPage } from "./render.js";
import { type Block, type ViewBuild, addPrims, blockH, blockW, key, placeView, titleUnder } from "./blocks.js";
import { AREA_H, AREA_W, type FrameSheet, FrameError, type Page, centre, firstFit, fitsArea, join, joinSegments, levelsRight, placeMark, runningBelow, tableBlock } from "./frames.js";
import { type V3, apply, compose, invert, rotation } from "../model3d/math.js";
import { ROOF_DETAIL_SCALES, ROOF_PLAN_SCALES, ROOF_SECTION_SCALES, type RoofCtx, type RoofInfo, type RoofView } from "./roof-sheets.js";
import { layFlat } from "./stair-sheets.js";
import type { RoofMember } from "../../workshop/roof-frame.js";
import type { Plane } from "../../workshop/roof-planes.js";
import { needsAngled } from "../../workshop/roof-angled.js";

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
/** A plane's own eave overhang: its edge's, else the roof's one for every eave. */
export const eaveOf = (R: RoofInfo, plane: string) => { const r = R.made.geom.r; return r.eaves?.[Number(plane.slice(1)) - 1] ?? r.eave; };
/** Each plane's eave in words when they differ ("P1 AND P3 450; P2 NONE"), else null. */
export function eavesSaid(R: RoofInfo): string | null {
  const by = new Map<number, string[]>();
  for (const pl of R.made.geom.planes) { const o = r1(eaveOf(R, pl.id)); by.set(o, [...(by.get(o) ?? []), pl.id]); }
  if (by.size < 2) return null;
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : xs[0]);
  return [...by].map(([o, xs]) => `${list(xs)} ${o > 0 ? mm(o) : "NONE"}`).join("; ");
}
/** Each plane's plate height in words when they differ ("P1, P5 AND S2 2692; P2, P3 AND P4 2435"), else null. */
export function platesSaid(R: RoofInfo): string | null {
  if (!R.made.geom.r.plates) return null;
  // (each plane at the plates its rafters sit on: a plane over a wall stepped out under its slope has two)
  const by = new Map<number, string[]>(), of = new Map<string, Set<number>>();
  for (const pl of R.made.geom.planes) of.set(pl.id, new Set(R.members.filter((x) => x.m.plane === pl.id && x.m.plate !== undefined).map((x) => r1(x.m.plate!))));
  for (const pl of R.made.geom.planes) { if (!of.get(pl.id)!.size) of.get(pl.id)!.add(r1(pl.z0)); for (const z of of.get(pl.id)!) by.set(z, [...(by.get(z) ?? []), pl.id]); }
  if (by.size < 2) return null;
  const list = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : xs[0]);
  // (the height most planes bear at, then the others by name: "2692, BUT P2, P3 AND P4 2435"; "P1 ALSO 2466.8")
  const [most, ...rest] = [...by].sort((a, c) => c[1].length - a[1].length || c[0] - a[0]);
  return `${mm(most[0])}, BUT ${rest.map(([z, xs]) => `${list(xs.map((id) => (by.get(most[0])!.includes(id) ? `${id} ALSO` : id)))} ${mm(z)}`).join("; ")}`;
}
/** A plane's rafter centres: every member on it that is set out along its eave, as a distance from its set-out corner. */
export const planeCentres = (R: RoofInfo, plane: string) => uniq(R.members.filter((x) => x.m.plane === plane && x.m.centre !== undefined).map((x) => x.m.centre!));
/** Where a member's top is trimmed to another roof plane (a roof-plane cut, normal in its own axes), the line that
 *  makes across its top edge: its angle off square, as a cheek cut's. */
const trimAngle = (q: { normal: number[] }) => (Math.atan2(Math.abs(q.normal[1]), Math.abs(q.normal[0])) * 180) / Math.PI;
/** Every angle a hip roof's members are cut to, to one place: its sheets write no other. */
export function hipAngles(R: RoofInfo): number[] {
  const out = new Set<number>([90, 45]);
  for (const c of R.made.facts.cutting ?? []) for (const v of [c.pitch_deg, c.plumb_to_edge_deg, ...c.edge_cuts.flatMap((e) => [e.off_square_deg, e.to_side_deg]), ...(c.roof_plane_cuts ?? []).map(trimAngle)]) out.add(r1(v));
  // (and each hip's and valley's backing bevel, measured from its solid and the two planes over it)
  for (const x of R.members) for (const q of backingOf(R, x)?.sides ?? []) out.add(r1(q.angle));
  return [...out];
}

/* ---------------- the roof plan ---------------- */

/** Where a size's line can start on the eave line: its furthest point that way at a place along the other axis. */
function reach(eave: P2[], at: number, side: "above" | "left"): number {
  const i = side === "above" ? 0 : 1, j = 1 - i, vs: number[] = [];
  for (const [a, c] of ring(eave)) {
    if (!(Math.min(a[i], c[i]) - 0.05 <= at && at <= Math.max(a[i], c[i]) + 0.05)) continue;
    // (an eave at an angle to the plan's axes: where it is at that place, not its ends)
    if (Math.abs(c[i] - a[i]) > 0.05 && Math.abs(c[j] - a[j]) > 0.05) vs.push(a[j] + ((c[j] - a[j]) * Math.min(1, Math.max(0, (at - a[i]) / (c[i] - a[i])))));
    else vs.push(a[j], c[j]);
  }
  return side === "above" ? Math.max(...vs) : Math.min(...vs);
}

/** Running sizes along one plane's eave, from its set-out corner: a value at each rafter's centre, outside the eave.
 *  dry: only whether every value has room (null where one has none), nothing drawn. */
function runAlong(b: Block, occ0: Occupied, pl: Placement, P: Plane, eave: number, cs: number[], frame: string, chain: string, edge: [P2, P2] | null, dry = false): DimMeta[] | null {
  const occ = dry ? Object.assign(new Occupied(), { texts: [...occ0.texts], lines: [...occ0.lines] }) : occ0;
  const addPrims = (bb: Block, ps: Prim[]) => { if (!dry) addTo(bb, ps); };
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
    let t = make(0), room = false;
    for (const n of [0, 1, -1, 2, -2, 3, -3]) {
      const tried = make(n * (TH.note + 1.2));
      if (!occ.free(textBox(tried))) continue;
      t = tried;
      room = true;
      if (n) addPrims(b, [{ t: "line", a: off(on(c), FIRST + PAST), b: [at0[0] + P.dir[0] * n * (TH.note + 1.2) - out[0] * 0.1, at0[1] + P.dir[1] * n * (TH.note + 1.2) - out[1] * 0.1], w: W.thin, layer: "DIMS", view }]);
      break;
    }
    if (dry && !room) return null;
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
const addTo = (b: Block, ps: Prim[]) => addPrims(b, ps);

/** free: a Dutch gable's name may go out past the plan as drawn so far (the plan still fitting a sheet). quiet: no line
 *  under its title for collar ties and underpurlins (a plan that won't fit a sheet with it). */
export function hipPlan(R: RoofInfo, scale: number, view: string, free = false, quiet = false): { b: Block; missing: number[]; inner: { plane: string; centres: number[] }[]; crowded: string[] } {
  const g = R.made.geom, r = g.r, sk = g.skeleton!, eave = g.faces?.outline ?? sk.outline, k = 1 / scale;
  // (the fascias and battens are not drawn on the plan: the cutting list has each fascia, the schedule the battens; nor
  // are collar ties, under the rafters; each underpurlin is a dashed line along its top face's centre)
  const framed = R.members.filter((x) => !["batten", "fascia", "collar_tie", "underpurlin"].includes(x.m.kind));
  const vis = framed.flatMap((x) => ring(x.m.plan));
  const purlins = R.members.filter((x) => x.m.kind === "underpurlin" && x.m.cutting).map((x) => ({ pts: x.m.cutting!.setout_ends.map((q): P2 => [q[0], q[1]]), kind: "hidden" as const, part: x.index }));
  // (with different plate heights, dashed too: each line a higher roof bears on with no wall of the outline under it)
  const plates = [...ring(sk.outline), ...(sk.steps ?? []).filter((s) => s.wall === null).map((s): [P2, P2] => [s.a, s.b])].map(([a, c]) => ({ pts: [a, c], kind: "hidden" as const, part: 0 })).concat(purlins);
  const bb = boxOf([...framed.flatMap((x) => x.m.plan), ...eave]), pb = boxOf(sk.outline);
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
  const across: number[] = [], up: number[] = [], inner: { plane: string; centres: number[] }[] = [], crowded: string[] = [];
  for (const plane of g.planes) {
    const cs = planeCentres(R, plane.id);
    if (!cs.length) continue;
    const own = eaveOf(R, plane.id), out: P2 = [-plane.up[0], -plane.up[1]], o: P2 = [plane.a[0] + out[0] * own, plane.a[1] + out[1] * own];
    // (its eave: the edge of the eave line that lies along it; a recess when it isn't on the outside of the whole roof)
    const edge = ring(eave).find(([a, c]) => Math.abs((a[0] - o[0]) * out[0] + (a[1] - o[1]) * out[1]) < 0.05 && Math.abs((c[0] - o[0]) * out[0] + (c[1] - o[1]) * out[1]) < 0.05 && Math.abs((c[0] - a[0]) * plane.dir[1] - (c[1] - a[1]) * plane.dir[0]) < 0.05) ?? null;
    const outer = out[0] ? Math.abs(o[0] - (out[0] < 0 ? bb[0] : bb[2])) < 0.5 : Math.abs(o[1] - (out[1] < 0 ? bb[1] : bb[3])) < 0.5;
    // (an outer plane whose values have no room along it at this scale goes in the table too)
    const fits = outer && runAlong(b, occ, pl, plane, own, cs, `${R.tag}-plan-${plane.id}`, `${view}.setout-${plane.id}`, edge, true) !== null;
    if (fits) {
      b.dims.push(...runAlong(b, occ, pl, plane, own, cs, `${R.tag}-plan-${plane.id}`, `${view}.setout-${plane.id}`, edge)!);
      for (const c of [0, ...cs]) (across.push(plane.a[0] + plane.dir[0] * c), up.push(plane.a[1] + plane.dir[1] * c));
      continue;
    }
    if (outer) crowded.push(plane.id);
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
    const s = scale > 50 ? `${plane.id} ${deg(plane.pitch)}` : `${plane.id} ${deg(plane.pitch)} PITCH`, vert = Math.abs(plane.up[1]) > 0.5;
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
  // each Dutch gable named on its line, between its feet (its sizes are in the plan's notes)
  for (const dg of sk.dutch ?? []) {
    const P0 = g.planes.find((q) => q.id === dg.plane)!, at = (f: number): P2 => [dg.feet[0][0] + (dg.feet[1][0] - dg.feet[0][0]) * f, dg.feet[0][1] + (dg.feet[1][1] - dg.feet[0][1]) * f];
    // (out past its hip end's eave, square to it or past either corner, where the sizes along the walls leave room)
    const out: P2 = [-P0.up[0], -P0.up[1]], tries: P2[] = [];
    for (const d of [16, 26, 36, 48, 60]) for (const [f, side] of [[0.5, 0], [0.15, -1], [0.85, 1]] as const) {
      const q = at(f), w: P2 = [out[0] + P0.dir[0] * side, out[1] + P0.dir[1] * side], l = Math.hypot(...w);
      tries.push(P([q[0] + (w[0] / l) * (dg.d * Math.hypot(1, side) + d * scale), q[1] + (w[1] / l) * (dg.d * Math.hypot(1, side) + d * scale)]));
    }
    // (out past the plan as drawn so far when it may be (free) and the plan still fits a sheet; else only where it keeps
    // inside it, so the plan is no bigger for it; failing both, the plan's notes name it)
    const B = b.box, far = 1e5, outside: Box[] = [[-far, -far, B[0], far], [B[2], -far, far, far], [-far, -far, far, B[1]], [-far, B[3], far, far]];
    let placed = false;
    for (const f of free ? [0.5, 0.15, 0.85] : []) {
      const dry = Object.assign(new Occupied(), { texts: [...occ.texts], lines: [...occ.lines] }), got = leaderNote(P(at(f)), `DUTCH GABLE ON ${dg.plane}`, dry, view, tries);
      if (!got || Math.max(B[2], got.box[2]) - Math.min(B[0], got.box[0]) > AREA_W || Math.max(B[3], got.box[3]) - Math.min(B[1], got.box[1]) > AREA_H) continue;
      addPrims(b, got.prims);
      occ.texts.push(got.box);
      occ.lines.push(...got.prims.flatMap((q): [P2, P2][] => (q.t === "line" ? [[q.a, q.b]] : [])));
      placed = true;
      break;
    }
    for (const f of placed ? [] : [0.5, 0.15, 0.85]) {
      const got = leaderNote(P(at(f)), `DUTCH GABLE ON ${dg.plane}`, occ, view, tries, outside);
      if (got) { addPrims(b, got.prims); break; }
    }
  }
  // a mark on each kind of member, beside one of them: the fewest first
  const rects = new Map<number, Box[]>();
  for (const x of framed) rects.set(x.mark, [...(rects.get(x.mark) ?? []), boxOf(x.m.plan.map(P))]);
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
  // (said under the plan's title, not in the sheet's notes, which a big roof's plan has full)
  const fasciaHere = R.members.some((x) => x.m.kind === "fascia"), battensHere = R.members.some((x) => x.m.kind === "batten") || !!R.made.facts.batten_planes?.length;
  const notDrawn = fasciaHere || battensHere ? `${fasciaHere && battensHere ? "FASCIAS AND BATTENS" : fasciaHere ? "FASCIAS" : "BATTENS"} NOT DRAWN: SEE THE ${fasciaHere && battensHere ? "CUTTING LIST AND SCHEDULE" : fasciaHere ? "CUTTING LIST" : "SCHEDULE"}` : undefined;
  // (collar ties and underpurlins: said on a line of their own, so the line above stays as it was)
  const tiesHere = R.members.some((x) => x.m.kind === "collar_tie"), purlinsHere = purlins.length > 0;
  const under = !quiet && (tiesHere || purlinsHere) ? `${purlinsHere ? `UNDERPURLINS DASHED${tiesHere ? "; " : ""}` : ""}${tiesHere ? "COLLAR TIES NOT DRAWN: SEE THE SCHEDULE" : ""}` : undefined;
  titleUnder(b, vm, R.tag, title, scale, undefined, [notDrawn, under].filter(Boolean).join("\n") || undefined);
  R.views[view] = stations(lines, { across, up });
  return { b, missing, inner, crowded };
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
/** The top of the plate section A's rafter bears on: its own plane's (with different plate heights, each plane's own). */
export function sectionPlate(R: RoofInfo): number {
  // (with different plate heights a plane can bear on walls at two heights, a wall stepped out under its slope: its own)
  const x = sectionRafter(R);
  return x.m.plate ?? R.made.geom.planes.find((q) => q.id === x.m.plane)?.z0 ?? R.made.geom.r.front.z;
}
function sectionLines(R: RoofInfo) {
  const r = R.made.geom.r, x = sectionRafter(R), z0 = sectionPlate(R), w = r.front.w, p = (x.m.cutting!.pitch_deg * Math.PI) / 180;
  const flat = layFlat(R.parts!, [x.index], 0.5), fp = flat.lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const und = uniq(fp.filter((q) => Math.abs(q[1]) < 0.05).map((q) => q[0])), top = uniq(fp.filter((q) => Math.abs(q[1] - flat.D) < 0.05).map((q) => q[0]));
  // the birdsmouth: its plumb cut leaves the underside at the foot, its seat at the seat's end, the heel between them
  // (with no eave the tail is cut plumb at the heel: no underside before the birdsmouth and no plumb cut, so the first
  // point on the underside is the seat's end and the heel is the corner before it)
  const flush = (x.m.cutting!.eave_mm ?? r.eave) < 0.5;
  const foot = flush ? (und[0] ?? 0) : (und[1] ?? 0), seatEnd = flush ? foot : (und[2] ?? foot);
  const heel = fp.filter((q) => q[1] > 0.05 && q[1] < flat.D * 0.8 && (flush || q[0] > foot - 0.05) && q[0] < seatEnd + 0.05).sort((a, c) => c[1] - a[1])[0] ?? ([foot, 0] as P2);
  const rot = (q: P2): P2 => [q[0] * Math.cos(p) - q[1] * Math.sin(p), q[0] * Math.sin(p) + q[1] * Math.cos(p)], H = rot(heel);
  const sec = (q: P2): P2 => [rot(q)[0] - H[0], rot(q)[1] - H[1] + z0];
  const pts = fp.map(sec);
  const segs: [P2, P2][] = [[[0, z0 - WALL_DROP], [0, z0]], [[w, z0 - WALL_DROP], [w, z0]], [[0, z0], [w, z0]]];
  const bb = boxOf([...pts, [0, z0 - WALL_DROP]]);
  const a = sec([top[0], flat.D]), c = sec([top.at(-1)!, flat.D]);
  // the ridge it lands on, cut across: the ridge's own solid as this rafter's side view has it (its top and underside)
  // (the one a corner of this rafter comes within a millimetre of)
  const parts = R.parts!;
  const met = R.members.filter((q) => q.m.kind === "ridge").map((q) => ({ q, vs: inDrawOf(parts, x.index, q.index) })).find(({ q }) => {
    const own = parts[q.index].polys.flatMap((o) => o.v), lo = [0, 1, 2].map((i) => Math.min(...own.map((v) => v[i]))), hi = [0, 1, 2].map((i) => Math.max(...own.map((v) => v[i])));
    return Math.min(...inDrawOf(parts, q.index, x.index).map((v) => Math.hypot(...[0, 1, 2].map((i) => Math.max(lo[i] - v[i], 0, v[i] - hi[i]))))) < 1;
  });
  const cut = met ? hullOf(met.vs.map((v) => sec(flat.seen(v)))) : [];
  const ridge = met && cut.length > 2 ? { x: met.q, pts: cut, top: Math.max(...cut.map((q) => q[1])), under: Math.min(...cut.map((q) => q[1])) } : null;
  const all = boxOf([...pts, [0, z0 - WALL_DROP], ...(ridge ? ridge.pts : [])]);
  const lines: ViewLines = { chains: [...flat.lines.chains.map((ch) => ({ ...ch, pts: ch.pts.map(sec) })), ...joinSegments(segs, 0), ...(ridge ? ring(ridge.pts).map(([p0, p1]) => ({ pts: [p0, p1], kind: "visible" as const, part: ridge.x.index })) : [])], arcs: [], hatches: [], min: [all[0], all[1]], max: [all[2], all[3]], ms: 0 };
  return { x, pts, z0, w, bb, lines, ridge, seat: sec([seatEnd, 0])[0], plumb: z0 - sec([foot, 0])[1], hap: a[1] + ((c[1] - a[1]) * (0 - a[0])) / (c[0] - a[0]) - z0 };
}

export function hipSection(R: RoofInfo, scale: number, view: string): Block {
  const k = 1 / scale, { x, pts, z0, w, bb, lines, hap, ridge } = sectionLines(R), p = x.m.cutting!.pitch_deg;
  const ku = (a: number, c: number) => key(`${R.tag}-sec`, "u", a, c), kz = (a: number, c: number) => key(`${R.tag}-sec`, "z", a, c);
  const lowAt = (u: number) => Math.min(...pts.filter((q) => Math.abs(q[0] - u) < 0.05).map((q) => q[1]));
  const top = pts.reduce((a, c) => (c[1] > a[1] ? c : a));
  const us = uniq([bb[0], 0, bb[2]], 0.5);
  // (with a ridge at its top: the levels go up the right as running sizes from the top of the plates, the ridge's among them)
  const dims: DimSpec[] = [
    { side: "below", stations: us, feet: us.map((u) => (Math.abs(u) < 0.05 ? z0 - WALL_DROP : lowAt(u))), keys: [], keyFn: ku, total: bb[2] - bb[0], tier: 0 },
    ...(ridge ? [] : [{ side: "right" as const, stations: [z0, top[1]], feet: [w, top[0]], keys: [kz(z0, top[1])], overall: true, total: top[1] - z0, tier: 0 }]),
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
  note(b, occ, P(w / 2, z0), `TOP OF ${platesSaid(R) ? "ITS PLATE" : "PLATES"} ${mm(z0)} ABOVE FLOOR`, view);
  if (ridge) {
    // the rise: each level above the top of the plates; and the ridge's top above the floor, beside it
    const raw = [{ v: top[1], what: "TOP OF RAFTER" }, { v: ridge.under, what: "UNDERSIDE OF RIDGE" }, { v: ridge.top, what: "TOP OF RIDGE" }].sort((a, c) => a.v - c.v), levels: { v: number; what: string }[] = [];
    for (const l of raw) { const same = levels.find((o) => Math.abs(o.v - l.v) < 0.05); if (same) same.what = `${same.what}, ${l.what}`; else levels.push({ ...l }); }
    b.dims.push(...levelsRight(b, occ, pl, vm.box[2], levels, (a, c) => key(`${R.tag}-sec`, "lvl", a, c), `${view}.levels`, { from: z0, name: platesSaid(R) ? "TOP OF ITS PLATE" : "TOP OF PLATES", clear: 1.6, footOf: (z) => (Math.abs(z - z0) < 0.05 ? P(w, z0)[0] : Math.abs(z - top[1]) < 0.05 ? P(top[0], top[1])[0] : P(Math.max(...ridge.pts.map((q) => q[0])), z)[0]) }));
    const rp = R.parts![ridge.x.index], tip = P(Math.min(...ridge.pts.map((q) => q[0])), (ridge.top + ridge.under) / 2);
    note(b, occ, tip, `RIDGE ${mm(rp.W)} x ${mm(rp.T)}, MARK ${ridge.x.mark}\nITS TOP ${mm(ridge.top)} ABOVE FLOOR`, view, [[tip[0] - 12, tip[1] + 10], [tip[0] - 16, tip[1] + 5], [tip[0] - 10, tip[1] + 16]]);
  }
  // (the section is the rafter's own solid: a fascia or batten on it isn't drawn, and says so)
  const cover = ["fascia", "batten"].filter((kd) => R.members.some((q) => q.m.kind === kd) || (kd === "batten" && !!R.made.facts.batten_planes?.length));
  const under = ["collar_tie", "underpurlin"].filter((kd) => R.members.some((q) => q.m.kind === kd));
  titleUnder(b, vm, "A", title, scale, undefined, `ALONG ${x.m.name.toUpperCase()} ${x.m.id}, MARK ${x.mark}${cover.length ? `\n${cover.length > 1 ? "FASCIA AND BATTENS" : cover[0] === "fascia" ? "FASCIA" : "BATTENS"} NOT SHOWN` : ""}${under.length ? `\n${under.length > 1 ? "COLLAR TIES AND UNDERPURLINS" : under[0] === "collar_tie" ? "COLLAR TIES" : "UNDERPURLINS"} NOT SHOWN` : ""}`);
  R.views[view] = stations(lines);
  return b;
}

/** The eave at a larger scale: the birdsmouth's seat and plumb cut, and the rafter over the plate. */
export function hipEave(R: RoofInfo, scale: number, view: string): Block | null {
  const r = R.made.geom.r, k = 1 / scale, { x, z0, w, lines, seat: s, plumb, hap } = sectionLines(R), c = x.m.cutting!;
  if (!c.birdsmouth || s < 0.5) return null;
  const p = c.pitch_deg, T = Math.tan((p * Math.PI) / 180), own = c.eave_mm ?? r.eave;
  const clip: [number, number, number, number] = [-own - 60, z0 - 260, w + 260, z0 + hap + (w + 260) * T + 60];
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
  if (own > 0) {
    const t3 = P(-own, z0 + hap - own * T - 20);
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
  // (a Dutch gable's waling plate: its top bevelled across its thickness to the hip end's slope)
  const bevel = x.m.kind === "beam" && c.roof_plane_cuts?.[0] ? (Math.atan2(Math.abs(c.roof_plane_cuts[0].normal[1]), c.roof_plane_cuts[0].normal[2]) * 180) / Math.PI : 0;
  return [
    level ? "LEVEL: ITS ENDS CUT PLUMB" : `ITS OWN PITCH ${deg(c.pitch_deg)}: PLUMB CUTS ${deg(c.plumb_to_edge_deg)} TO THE EDGE${c.birdsmouth ? `, SEAT CUT ${deg(c.seat_to_edge_deg)} TO THE EDGE` : ""}`,
    ...(bevel > 0.05 ? [`ITS TOP BEVELLED ${deg(bevel)} ACROSS ITS THICKNESS TO THE HIP END'S SLOPE: ${mm(x.m.size[0])} DEEP ON ITS OUTSIDE FACE (ON THE GABLE'S LINE), ${mm(x.m.size[0] - x.m.size[1] * Math.tan((bevel * Math.PI) / 180))} ON ITS INSIDE FACE`] : []),
    ...(c.birdsmouth ? [`BIRDSMOUTH: SEAT ${mm(c.birdsmouth.seat_mm)}${c.birdsmouth.plumb_mm > 0.05 ? `, PLUMB CUT ${mm(c.birdsmouth.plumb_mm)}` : ""}`] : []),
    ...(end("low").length ? [`LOW END: ${end("low").join("; ")}`] : []),
    ...(end("high").length ? [`HIGH END: ${end("high").join("; ")}`] : []),
    ...(c.drop_mm > 0.05 ? [`DROPPED ${mm(c.drop_mm)} (MEASURED PLUMB), ITS TOP SQUARE`] : []),
    ...(c.notches ?? []).map((n) => `NOTCHED ${mm(n.depth_mm)} DEEP ACROSS ITS UNDERSIDE (SQUARE TO IT) OVER UNDERPURLIN${n.over.length > 1 ? "S" : ""} ${n.over.join(" AND ").toUpperCase()}, ${mm(n.from_mm)} TO ${mm(n.to_mm)} ALONG IT FROM ITS LOW LONG POINT`),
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

/* ---------------- a ridge laid flat: where each rafter lands along it ---------------- */

/** One member's solid in another member's drawing frame (length along x from 0, thickness along y, width along z). */
function inDrawOf(parts: PartInfo[], of: number, i: number): V3[] {
  const x = compose(parts[of].modelToDraw, invert(parts[i].modelToDraw));
  return parts[i].polys.flatMap((q) => q.v.map((v) => apply(x, v)));
}
/** What lands on a ridge, measured between the solids: each rafter that meets one of its sides square on (its centre
 *  along the ridge from the ridge's own start, and the side it is on), and what meets each of its ends. */
export type RidgeLands = { index: number; mark: number; L: number; square: { at: number; side: -1 | 1; who: Mem }[]; ends: [Mem[], Mem[]] };
export function ridgeLands(R: RoofInfo, parts: PartInfo[], ridge: Mem): RidgeLands {
  const pi = parts[ridge.index], own = pi.polys.flatMap((q) => q.v);
  const lo = [0, 1, 2].map((k) => Math.min(...own.map((v) => v[k]))), hi = [0, 1, 2].map((k) => Math.max(...own.map((v) => v[k])));
  const out: RidgeLands = { index: ridge.index, mark: ridge.mark, L: hi[0] - lo[0], square: [], ends: [[], []] };
  for (const x of R.members) {
    // (a collar tie under the ridge, or an underpurlin, never lands on it)
    if (x.index === ridge.index || x.m.kind === "collar_tie" || x.m.kind === "underpurlin") continue;
    const vs = inDrawOf(parts, ridge.index, x.index);
    // (it touches the ridge: one of its corners within a millimetre of the ridge's own box)
    const gap = Math.min(...vs.map((v) => Math.hypot(...[0, 1, 2].map((k) => Math.max(lo[k] - v[k], 0, v[k] - hi[k])))));
    if (gap > 1) continue;
    const xs = vs.map((v) => v[0]), a0 = Math.min(...xs), a1 = Math.max(...xs), ys = vs.map((v) => v[1]);
    // square on to a side: no wider along the ridge than its own thickness; else it comes in at an end or at an angle
    if (a1 - a0 <= parts[x.index].T + 1 && a0 > lo[0] - 1 && a1 < hi[0] + 1) out.square.push({ at: (a0 + a1) / 2 - lo[0], side: (Math.min(...ys) + Math.max(...ys)) / 2 < (lo[1] + hi[1]) / 2 ? -1 : 1, who: x });
    else out.ends[(a0 + a1) / 2 - lo[0] < out.L / 2 ? 0 : 1].push(x);
  }
  out.square.sort((p, q) => p.at - q.at);
  return out;
}
const marksOf = (xs: Mem[]) => {
  const by = new Map<string, number[]>();
  for (const x of xs) by.set(x.m.name, [...new Set([...(by.get(x.m.name) ?? []), x.mark])].sort((a, c) => a - c));
  return [...by].map(([name, marks]) => `${name.toUpperCase()} MARK${marks.length > 1 ? "S" : ""} ${marks.join(", ")}`).join("; ");
};

/** Running sizes below a ridge laid flat, set out as runningBelow sets them out, for rafters that land closer together
 *  than their values can be written side by side at the scale (a big roof's two sides set out half a space apart): a
 *  value with no room under its own tick goes one row further down, on a line on from its tick between the values
 *  either side of it; failing that it steps on the way the sizes run, as runningBelow's do. */
function runningStaggered(b: Block, occ: Occupied, pl: Placement, bottom: number, stations: number[], label: string, keyOf: (a: number, c: number) => string, chain: string): DimMeta[] {
  const X = (u: number) => pl.ox + u * pl.k, view = pl.view, y = bottom - FIRST, ox = X(0);
  const st = [...new Set(stations.map((s) => Math.round(s * 1000) / 1000))].filter((s) => Math.abs(s) > 0.5).sort((a, c) => Math.abs(a) - Math.abs(c));
  if (!st.length) return [];
  const far = X(st[st.length - 1]), way = far < ox ? -1 : 1;
  const prims: Prim[] = [{ t: "line", a: [Math.min(ox, far), y], b: [Math.max(ox, far), y], w: W.thin, layer: "DIMS", view }, { t: "circle", c: [ox, y], r: 1.1, w: W.thin, layer: "DIMS", view }];
  for (const s of st) prims.push({ t: "line", a: [X(s), bottom - GAP], b: [X(s), y - PAST], w: W.thin, layer: "DIMS", view }, { t: "line", a: [X(s) - TICK, y - TICK], b: [X(s) + TICK, y + TICK], w: W.visible, layer: "DIMS", view });
  prims.push({ t: "line", a: [ox, bottom - GAP], b: [ox, y - PAST], w: W.thin, layer: "DIMS", view });
  addPrims(b, prims);
  occ.addPrims(prims);
  // (the second row's tops: below the longest value in the first)
  const row1 = y - PAST - 0.7, row2 = row1 - Math.max(...st.map((s) => textWidth(mm(Math.abs(s)), TH.note))) - 1.6;
  const metas: DimMeta[] = [];
  for (const s of st) {
    const x = X(s), v = mm(Math.abs(s));
    let t: Text | null = null, lead: [P2, P2] | null = null;
    for (const [top, k] of [[row1, 0], [row2, 0], ...[1, 2, 3, 4, 5].flatMap((n) => [[row1, n], [row2, n]])]) {
      const dx = way * k * (TH.note + 1), c = text([x + dx, top], v, TH.note, { anchor: "end", base: "middle", rot: 90, layer: "DIMS", role: "dim", view });
      const line: [P2, P2] | null = top === row2 ? [[x, y - PAST], [x + dx, top + 0.3]] : k ? [[x, y - PAST], [x + dx, y - PAST - 0.6]] : null;
      if (!occ.free(textBox(c)) || (line && occ.texts.some((q) => segHitsBox(line[0], line[1], q)))) continue;
      t = c;
      lead = line;
      break;
    }
    t ??= text([x, row1], v, TH.note, { anchor: "end", base: "middle", rot: 90, layer: "DIMS", role: "dim", view });
    addPrims(b, [t, ...(lead ? [{ t: "line" as const, a: lead[0], b: lead[1], w: W.thin, layer: "DIMS" as const, view }] : [])]);
    occ.texts.push(textBox(t));
    if (lead) occ.lines.push(lead);
    metas.push({ view, line: [[ox, y], [x, y]], text: textBox(t), value: Math.abs(s), key: keyOf(0, s), chain: `${chain}~running`, feet: [[ox, bottom], [x, bottom]] });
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

/** A ridge laid flat: its length, and running sizes from its left end as drawn to the centre of each rafter that lands
 *  on its side; what meets each end is written beside that end. stagger: its running sizes as runningStaggered sets
 *  them out, for rafters too close together to write each value under its own tick. */
export function ridgeView(R: RoofInfo, parts: PartInfo[], x: Mem, count: number, scale: number, view: string, bubble: string, named = false, stagger = false): Block {
  const k = 1 / scale, { lines, L, D, seen } = layFlat(parts, [x.index], 0.5), lands = ridgeLands(R, parts, x), pi = parts[x.index], frame = `${R.tag}-${named ? x.m.id : x.mark}`;
  // (as the view has it: its drawing frame's start may be drawn on the right)
  const base = Math.min(...pi.polys.flatMap((q) => q.v.map((v) => v[0]))), at = (a: number) => seen([base + a, 0, 0])[0];
  const left = at(0) < at(L) ? 0 : 1, places = uniq(lands.square.map((q) => at(q.at)), 0.05);
  const dims: DimSpec[] = [
    { side: "above", stations: [0, L], keys: [key(frame, "a", 0, L)], overall: true, total: L, tier: 0 },
    { side: "left", stations: [0, D], keys: [key(frame, "b", 0, D)], overall: true, total: D, tier: 0 },
  ];
  // (two ridges of one mark whose rafters land differently: each drawn, and named)
  const title = `${x.m.name.toUpperCase()}, ${count} OFF, MARK ${x.mark}${named ? ` (${x.m.id.toUpperCase()})` : ""}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], scale, dims, kind: "part", title, mark: x.mark };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  if (places.length) b.dims.push(...(stagger ? runningStaggered(b, occ, pl, vm.box[1], [...places, L], "LEFT END", (p, q) => key(frame, "lands", p, q), `${view}.lands`) : runningBelow(b, occ, pl, vm.box[1], 0, [...places, L], "LEFT END", (p, q) => key(frame, "lands", p, q), `${view}.lands`, undefined, true)));
  // each station: a pair (one each side), or one side only
  // each place: a rafter each side, or one side only (named by the plane its rafter is on)
  const here = (s: number) => lands.square.filter((q) => Math.abs(at(q.at) - s) < 0.05), planeOf = (q: RidgeLands["square"][number]) => q.who.m.plane ?? "?";
  const lone = places.filter((s) => new Set(here(s).map((q) => q.side)).size < 2), bothSides = [...new Set(lands.square.map(planeOf))].sort();
  const single = [...new Set(lone.flatMap((s) => here(s).map(planeOf)))].sort().map((id) => `PLANE ${id}'S SIDE ONLY AT ${lone.filter((s) => here(s).some((q) => planeOf(q) === id)).map(mm).join(", ")}`);
  // (a ridge's end on a Dutch gable's line: flush with the outside faces of the gable rafters landing on its sides there)
  const flush = (e: 0 | 1) => lands.square.filter((q) => q.who.m.name === "Gable rafter" && Math.abs(Math.abs(at(q.at) - (e === 0 ? 0 : L)) - q.who.m.size[1] / 2) < 0.5);
  const endWords = (e: 0 | 1) => { const ms = lands.ends[e === 0 ? left : 1 - left], g = flush(e); return ms.length ? `${e === 0 ? "LEFT" : "RIGHT"} END: ${marksOf(ms)}` : g.length ? `${e === 0 ? "LEFT" : "RIGHT"} END: ON THE DUTCH GABLE'S LINE, FLUSH WITH THE OUTSIDE FACES OF ${marksOf(g.map((q) => q.who))}` : `${e === 0 ? "LEFT" : "RIGHT"} END: NOTHING MEETS IT`; };
  const sub = [
    `${mm(pi.W)} x ${mm(pi.T)}, ${mm(L)} LONG, LEVEL, ITS ENDS CUT ${x.m.cutting?.edge_cuts.length ? "AS THE CUTTING LIST SAYS" : "SQUARE"}`,
    ...(places.length ? [`BELOW: FROM ITS LEFT END AS DRAWN TO THE CENTRE OF EACH RAFTER THAT LANDS ON ITS SIDE, THEN ITS LENGTH. ${lands.square.length} RAFTERS AT ${places.length} PLACES${single.length ? `: ${single.join("; ")}${lone.length < places.length ? "; ONE EACH SIDE AT THE REST" : ""}` : `, ONE EACH SIDE (PLANES ${bothSides.join(" AND ")}) AT EVERY PLACE`}`] : ["NO RAFTER LANDS SQUARE ON ITS SIDE"]),
    endWords(0), endWords(1),
  ].flatMap((s) => wrap(s, TH.note, 118)).join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  R.views[view] = stations(lines, { across: [0, L, ...places], up: [0, D] });
  (R.drawn ??= { ridges: {}, cheeks: {}, tops: {} }).ridges[view] = x.index;
  return b;
}

/* ---------------- a hip's backing bevel, a valley's the same way ---------------- */

/** The angle each roof plane makes with a hip's or a valley's square top, in the section square to its length: the
 *  backing bevel. Measured from the member's own solid (the way it lies) and the roof's two planes that meet along it.
 *  down: how far that bevel comes down each face of the member, square to its top. */
export type Backing = { kind: "hip" | "valley"; T: number; W: number; hipPitch: number; sides: { plane: string; angle: number; down: number; left: boolean }[] };
export function backingOf(R: RoofInfo, x: Mem): Backing | null {
  if (x.m.kind !== "hip" && x.m.kind !== "valley") return null;
  const g = R.made.geom, line = g.skeleton?.lines.find((l) => l.id === x.m.id), part = R.made.payload.parts[R.members.indexOf(x)];
  if (!line || !part) return null;
  // the member's own axes as its part is turned (along it, across its thickness, square up from its underside), put
  // back into the roof's own plan frame, which the planes are in
  const r = rotation(part.rot), ang = Math.atan2(g.r.dir[1], g.r.dir[0]), c = Math.cos(ang), s = Math.sin(ang);
  const axis = (i: number): V3 => { const d: V3 = [r[i], r[3 + i], r[6 + i]]; return [d[0] * c + d[1] * s, -d[0] * s + d[1] * c, d[2]]; };
  const along = axis(0), across = axis(1), up = axis(2), dot = (p: V3, q: V3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
  const sides = line.planes.map((id) => {
    const P = g.planes.find((q) => q.id === id)!, p = (P.pitch * Math.PI) / 180, n: V3 = [-P.up[0] * Math.sin(p), -P.up[1] * Math.sin(p), Math.cos(p)];
    if (Math.abs(dot(n, along)) > 1e-6) return null;
    const angle = (Math.atan2(Math.abs(dot(n, across)), dot(n, up)) * 180) / Math.PI;
    // (looking up the member from its low end, across runs to the left: a hip's plane falls away on its own side)
    return { plane: id, angle, down: (x.m.size[1] / 2) * Math.tan((angle * Math.PI) / 180), left: dot(n, across) > 0 === (x.m.kind === "hip") };
  });
  if (sides.some((q) => !q)) return null;
  return { kind: x.m.kind, T: x.m.size[1], W: x.m.size[0], hipPitch: x.m.cutting?.pitch_deg ?? 0, sides: (sides as NonNullable<(typeof sides)[number]>[]).sort((p, q) => Number(q.left) - Number(p.left)) };
}
export const HIP_CUT_SCALES = [2, 5] as const;

/** A section square through the top of a hip (or a valley), looking up it from its low end: the two roof planes over
 *  it as thin chain lines, the bevel that backs it to them dashed, the angle each side and how far it comes down. */
export function backingView(R: RoofInfo, x: Mem, B: Backing, scale: number, view: string, bubble: string, also: string): Block {
  const k = 1 / scale, T = B.T, Dp = B.W, hip = B.kind === "hip", frame = `${R.tag}-${x.mark}-top`;
  const [l, r] = [B.sides.find((q) => q.left) ?? B.sides[0], B.sides.find((q) => !q.left) ?? B.sides[1]], tan = (a: number) => Math.tan((a * Math.PI) / 180);
  const reach = 26, depth = Math.max(34, 2.2 * Math.max(l.down, r.down) + 16), rise = Math.max(l.down, r.down);
  // the planes: over a hip they fall away from above its centre and pass through its top edges (it is dropped); over a
  // valley they rise from its top's centre line
  const planeAt = (side: typeof l, u: number) => (hip ? Dp + side.down - Math.abs(u - T / 2) * tan(side.angle) : Dp + Math.abs(u - T / 2) * tan(side.angle));
  const lines: ViewLines = { chains: [{ pts: [[0, Dp - depth - 6], [0, Dp], [T, Dp], [T, Dp - depth - 6]], kind: "visible", part: x.index }], arcs: [], hatches: [], min: [0, 0], max: [T, Dp], ms: 0 };
  const clip: [number, number, number, number] = [-reach, Dp - depth, T + reach, Dp + (hip ? rise : (T / 2 + reach) * tan(Math.max(l.angle, r.angle))) + 8];
  const levels = (side: typeof l) => (hip ? [Dp - side.down, Dp] : [Dp, Dp + side.down]);
  const alike = Math.abs(l.angle - r.angle) < 0.05;
  const dims: DimSpec[] = [
    { side: "below", stations: [0, T], feet: [Dp - depth, Dp - depth], keys: [key(frame, "t", 0, T)], overall: true, total: T, tier: 0 },
    { side: "left", stations: levels(l), feet: [0, 0], keys: [key(frame, "down-l", levels(l)[0], levels(l)[1])], partial: true, tier: 0 },
    ...(alike ? [] : [{ side: "right" as const, stations: levels(r), feet: [T, T], keys: [key(frame, "down-r", levels(r)[0], levels(r)[1])], partial: true, tier: 0 }]),
  ];
  const draw = (pl: Placement): Prim[] => {
    const P = (u: number, v: number) => toPage(pl, [u, v]);
    const thin = (a: P2, c: P2, dash: readonly number[]): Prim => ({ t: "line", a, b: c, w: W.thin, dash, layer: "CENTRE", view });
    return [
      thin(P(T / 2, Dp - depth + 3), P(T / 2, clip[3] - 2), DASH.centre),
      thin(P(-reach + 2, planeAt(l, -reach + 2)), P(T / 2, planeAt(l, T / 2)), DASH.centre), thin(P(T / 2, planeAt(r, T / 2)), P(T + reach - 2, planeAt(r, T + reach - 2)), DASH.centre),
      // a hip backed to the planes instead of dropped: each top edge planed down from its centre line
      ...(hip ? [{ t: "line" as const, a: P(T / 2, Dp), b: P(0, Dp - l.down), w: W.hidden, dash: DASH.hidden, layer: "HIDDEN" as const, view }, { t: "line" as const, a: P(T / 2, Dp), b: P(T, Dp - r.down), w: W.hidden, dash: DASH.hidden, layer: "HIDDEN" as const, view }] : []),
    ];
  };
  const title = `SECTION THROUGH ${x.m.name.toUpperCase()}, MARK ${x.mark}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title, draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const P = (u: number, vv: number) => toPage(pl, [u, vv]);
  for (const [side, sgn] of [[l, -1], [r, 1]] as const) {
    const u = sgn < 0 ? -reach * 0.55 : T + reach * 0.55, tip = P(u, planeAt(side, u));
    note(b, occ, tip, `PLANE ${side.plane}\n${deg(side.angle)} TO ITS TOP`, view, [[tip[0] + sgn * 9, tip[1] + 9], [tip[0] + sgn * 12, tip[1] + 14], [tip[0] + sgn * 6, tip[1] + 18]]);
  }
  const angles = alike ? `${deg(l.angle)} EACH SIDE` : `${deg(l.angle)} TO PLANE ${l.plane}, ${deg(r.angle)} TO PLANE ${r.plane}`, downs = alike ? mm(l.down) : `${mm(l.down)} AND ${mm(r.down)}`;
  const drop = x.m.cutting?.drop_mm ?? 0;
  const sub = (hip
    ? [`LOOKING UP IT FROM ITS LOW END. BACKING BEVEL ${angles}: THE ANGLE TO PLANE ITS TOP EDGES TO THE ROOF PLANES, ${downs} DOWN EACH FACE (DASHED)`, drop > 0.05 ? `AS MODELLED ITS TOP IS LEFT SQUARE AND IT IS DROPPED ${mm(drop)} (MEASURED PLUMB) INSTEAD, ITS TOP EDGES IN THE ROOF PLANES` : "AS MODELLED ITS TOP IS LEFT SQUARE"]
    : [`LOOKING UP IT FROM ITS LOW END. THE ROOF PLANES RISE ${angles} FROM ITS TOP: TO CUT ITS TOP TO A VEE IN THEM, ${downs} DEEP AT ITS CENTRE LINE`, `AS MODELLED ITS TOP IS LEFT SQUARE, ITS CENTRE LINE IN BOTH PLANES: ITS TOP EDGES ARE ${downs} BELOW THEM, SQUARE TO ITS TOP`]
  ).concat(also ? [also] : []).flatMap((s) => wrap(s, TH.note, 104)).join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  R.views[view] = { across: [0, T], up: [Dp - depth, Dp, ...levels(l), ...levels(r)] };
  (R.drawn ??= { ridges: {}, cheeks: {}, tops: {} }).tops[view] = x.index;
  return b;
}

/* ---------------- a cheek cut seen from above ---------------- */

/** Points round the outside of a set, in order (no three in a line). */
export function hullOf(pts: P2[]): P2[] {
  // (each corner once: a solid's faces repeat it, a hair apart)
  const once = new Map<string, P2>();
  for (const p of pts) once.set(`${Math.round(p[0] * 50)}:${Math.round(p[1] * 50)}`, [Math.round(p[0] * 1e6) / 1e6, Math.round(p[1] * 1e6) / 1e6]);
  const ps = [...once.values()].sort((a, c) => a[0] - c[0] || a[1] - c[1]);
  if (ps.length < 3) return ps;
  const cross = (o: P2, a: P2, c: P2) => (a[0] - o[0]) * (c[1] - o[1]) - (a[1] - o[1]) * (c[0] - o[0]);
  const half = (list: P2[]) => { const h: P2[] = []; for (const p of list) { while (h.length >= 2 && cross(h[h.length - 2], h[h.length - 1], p) <= 0.01) h.pop(); h.push(p); } return h.slice(0, -1); };
  return [...half(ps), ...half([...ps].reverse())];
}
/** A member's top edge as its solid has it, seen from above square to that edge: the outline of its top face, along
 *  the member from its low end (a) and across its thickness (v), a true view (not handed). */
export function topEdge(parts: PartInfo[], index: number): { pts: P2[]; T: number } {
  const q = parts[index], vs = q.polys.flatMap((p) => p.v), o = apply(q.toDraw, [0, 0, 0]);
  const way = (d: V3, i: number) => apply(q.toDraw, d)[i] - o[i] >= 0;
  const lo = [0, 1, 2].map((i) => Math.min(...vs.map((v) => v[i]))), hi = [0, 1, 2].map((i) => Math.max(...vs.map((v) => v[i])));
  // (its own length, thickness and width may each run either way in the drawing frame)
  const upZ = way([0, 0, 1000], 2), top = vs.filter((v) => Math.abs(v[2] - (upZ ? hi[2] : lo[2])) < 0.05);
  const pts = top.map((v): P2 => [way([1000, 0, 0], 0) ? v[0] - lo[0] : hi[0] - v[0], way([0, 1000, 0], 1) ? v[1] - lo[1] : hi[1] - v[1]]);
  return { pts: hullOf(pts), T: hi[1] - lo[1] };
}
/** One end of a member's top edge: the corners of its cuts there, across its thickness, and each cut between two of them
 *  that is not square (its angle off square, and how far its long point is past its short one along the member). */
export type Cheek = { end: "low" | "high"; pts: P2[]; cuts: { a: P2; b: P2; angle: number; offset: number }[] };
export function cheekOf(parts: PartInfo[], index: number, end: "low" | "high"): Cheek | null {
  const { pts, T } = topEdge(parts, index);
  if (pts.length < 3) return null;
  const hiEnd = end === "high", far = (ps: P2[]) => (hiEnd ? Math.max(...ps.map((p) => p[0])) : Math.min(...ps.map((p) => p[0])));
  const near = pts.filter((p) => p[1] < 0.05), other = pts.filter((p) => p[1] > T - 0.05);
  if (!near.length || !other.length) return null;
  const cutoff = hiEnd ? Math.min(far(near), far(other)) - 0.05 : Math.max(far(near), far(other)) + 0.05;
  const corners = pts.filter((p) => (hiEnd ? p[0] >= cutoff : p[0] <= cutoff)).sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  const cuts = corners.slice(1).map((c, i) => ({ a: corners[i], b: c })).filter(({ a, b }) => Math.abs(b[0] - a[0]) > 0.05 && Math.abs(b[1] - a[1]) > 0.05).map(({ a, b }) => ({ a, b, angle: (Math.atan2(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) * 180) / Math.PI, offset: Math.abs(b[0] - a[0]) }));
  return cuts.length ? { end, pts: corners, cuts } : null;
}

export function cheekView(R: RoofInfo, parts: PartInfo[], x: Mem, C: Cheek, scale: number, view: string, bubble: string, alike: number): Block {
  const k = 1 / scale, { pts, T } = topEdge(parts, x.index), hiEnd = C.end === "high", frame = `${R.tag}-${x.mark}-${C.end}`;
  const as = C.pts.map((p) => p[0]), a0 = Math.min(...as), a1 = Math.max(...as), span = Math.max(a1 - a0, 20) + 36;
  const lines: ViewLines = { chains: ring(pts).map(([a, c]) => ({ pts: [a, c], kind: "visible" as const, part: x.index })), arcs: [], hatches: [], min: [Math.min(...pts.map((p) => p[0])), 0], max: [Math.max(...pts.map((p) => p[0])), T], ms: 0 };
  const clip: [number, number, number, number] = hiEnd ? [a1 - span, -8, a1 + 8, T + 8] : [a0 - 8, -8, a0 + span, T + 8];
  const along = uniq(as, 0.05), across = uniq(C.pts.map((p) => p[1]), 0.05);
  // (each station's line starts on the corner there: the lowest across the thickness for sizes below, the furthest along for sizes beside)
  const footA = (a: number) => Math.min(...C.pts.filter((p) => Math.abs(p[0] - a) < 0.05).map((p) => p[1])), footV = (v: number) => { const ps = C.pts.filter((p) => Math.abs(p[1] - v) < 0.05).map((p) => p[0]); return hiEnd ? Math.max(...ps) : Math.min(...ps); };
  const dims: DimSpec[] = [
    { side: "below", stations: along, feet: along.map(footA), keys: [], keyFn: (p, q) => key(frame, "a", p, q), partial: true, tier: 0 },
    { side: hiEnd ? "right" : "left", stations: across, feet: across.map(footV), keys: [], keyFn: (p, q) => key(frame, "v", p, q), total: T, tier: 0 },
  ];
  const title = `${x.m.name.toUpperCase()} MARK ${x.mark}, ${hiEnd ? "HIGH" : "LOW"} END`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // each different angle once (a point cut both ways alike: one note for both)
  const angles = C.cuts.filter((c, i) => C.cuts.findIndex((o) => Math.abs(o.angle - c.angle) < 0.05) === i);
  angles.forEach((c, i) => {
    const tip = toPage(pl, [(c.a[0] + c.b[0]) / 2, (c.a[1] + c.b[1]) / 2]), sgn = hiEnd ? -1 : 1, up = i % 2 ? -1 : 1, both = C.cuts.filter((o) => Math.abs(o.angle - c.angle) < 0.05).length > 1;
    note(b, occ, tip, `${deg(c.angle)} OFF SQUARE${both ? ", BOTH CUTS" : ""}`, view, [[tip[0] + sgn * 9, vm.box[3] + 5 + i * 4.2], [tip[0] + sgn * 9, vm.box[1] - 5 - i * 4.2], [tip[0] + sgn * 12, tip[1] + up * 10]]);
  });
  // (on a roof whose corners aren't all square, or whose pitches differ, its top can be trimmed to another plane at an
  // angle of its own: said with the cuts)
  const sk = R.made.geom.skeleton!, trims = needsAngled(sk.outline, sk.edges, R.pitch) ? (x.m.cutting?.roof_plane_cuts ?? []).filter((q) => q.end === C.end && Math.abs(q.normal[1]) > 1e-6).map((q) => `${deg(trimAngle(q))} WHERE ITS TOP IS TRIMMED TO PLANE ${q.plane}`) : [];
  const said = [...(x.m.cutting?.edge_cuts ?? []).filter((e) => e.end === C.end).map((e) => `${deg(e.off_square_deg)} AGAINST ${e.against.toUpperCase()}`), ...trims];
  const sub = [
    `ITS TOP EDGE SEEN SQUARE ON FROM ABOVE, ${mm(T)} THICK: THE LINE OF THE CHEEK CUT ACROSS IT`,
    `LONG POINT ${C.cuts.map((c) => mm(c.offset)).filter((s, i, a) => a.indexOf(s) === i).join(" AND ")} PAST THE SHORT POINT ALONG THE EDGE${said.length ? `. THE MAKER'S CUTS: ${said.join("; ")}` : ""}`,
    ...(alike > 1 ? [`${alike} MEMBERS OF THIS KIND ARE CUT LIKE THIS AT THIS END (SOME THE OTHER HAND)`] : []),
  ].flatMap((s) => wrap(s, TH.note, 96)).join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  R.views[view] = { across: [...pts.map((p) => p[0]), ...along], up: [...pts.map((p) => p[1]), ...across] };
  (R.drawn ??= { ridges: {}, cheeks: {}, tops: {} }).cheeks[view] = { index: x.index, end: C.end };
  return b;
}

/** Writing on writing in a block, as check A6 finds it on a sheet (each box in by 0.4 all round, over by more than 0.25). */
function writingClashes(b: Block): boolean {
  const bs = b.prims.flatMap((p): Box[] => (p.t === "text" ? [textBox(p)] : [])).map((q): Box => [q[0] + 0.4, q[1] + 0.4, q[2] - 0.4, q[3] - 0.4]);
  for (let i = 0; i < bs.length; i++) for (let j = i + 1; j < bs.length; j++) if (Math.min(bs[i][2], bs[j][2]) - Math.max(bs[i][0], bs[j][0]) > 0.25 && Math.min(bs[i][3], bs[j][3]) - Math.max(bs[i][1], bs[j][1]) > 0.25) return true;
  return false;
}

/** Blocks set out in rows across the sheet, as many rows a sheet as go down it: a block a sheet. */
function packRows(blocks: Block[], gapX = 14, gapY = 12): Block[] {
  const rows: Block[] = [];
  let row: Block[] = [];
  for (const b of blocks) {
    if (row.length && blockW(join([...row, b], true, gapX)) > AREA_W) (rows.push(join(row, true, gapX)), (row = []));
    row.push(b);
  }
  if (row.length) rows.push(join(row, true, gapX));
  const out: Block[] = [];
  let stack: Block[] = [];
  for (const r of rows) {
    if (stack.length && blockH(join([...stack, r], false, gapY)) > AREA_H) (out.push(join(stack, false, gapY)), (stack = []));
    stack.push(r);
  }
  if (stack.length) out.push(join(stack, false, gapY));
  return out;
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
  // (planes at their own pitches: each pitch with its planes, its cuts and its rise)
  const byPitch = new Map<number, string[]>();
  for (const q of g.planes) byPitch.set(q.pitch, [...(byPitch.get(q.pitch) ?? []), q.id]);
  const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : xs[0]);
  const pitches = byPitch.size > 1 ? [...byPitch].sort((a, c) => a[0] - c[0]).map(([q, ids]) => `${and(ids)} ${deg(q)} (PLUMB CUTS ${deg(90 - q)} TO THE EDGE, SEAT CUTS ${deg(q)}, ${Math.round(Math.tan((q * Math.PI) / 180) * 1000)} RISE IN 1000 RUN)`).join("; ") : "";
  const common = [
    byPitch.size > 1
      ? `${r.kind === "hip" ? "HIP" : "HIP AND VALLEY"} ROOF ${R.tag}, STICK FRAMED (CUT ON SITE). EACH PLANE AT ITS OWN PITCH: ${pitches}. HIPS AND VALLEYS HAVE THEIR OWN PITCH AND DIFFERENT CHEEK CUTS EACH SIDE: SEE THE CUTTING LIST.`
      : `${r.kind === "hip" ? "HIP" : "HIP AND VALLEY"} ROOF ${R.tag}, STICK FRAMED (CUT ON SITE). PITCH ${deg(p)}: COMMON RAFTERS' PLUMB CUTS ${deg(90 - p)} TO THE EDGE, SEAT CUTS ${deg(p)} TO THE EDGE, ${per} RISE IN 1000 RUN. HIPS AND VALLEYS HAVE THEIR OWN PITCH: SEE THE CUTTING LIST.`,
    "LENGTHS ARE LONG POINT TO LONG POINT. A BIRDSMOUTH'S HEEL SITS ON THE OUTSIDE TOP CORNER OF ITS PLATE.",
    ...(ctx.inArrangement ? [`PART MARKS ARE THE 3D MODEL'S PART NUMBERS IN ${ctx.title.toUpperCase()}.`] : ["PART MARKS ARE THE 3D MODEL'S PART NUMBERS."]),
  ];
  // ---- the plan ----
  const each = eavesSaid(R), heights = platesSaid(R);
  // (with different plate heights: each plane's, and where the higher roof needs a wall or beam the outline hasn't got)
  const beamed = (g.skeleton?.steps ?? []).some((s) => s.wall === null);
  const heightNote = heights ? [`PLATES AT DIFFERENT HEIGHTS: ${heights}.${beamed ? " DASHED PAST THE WALLS: A WALL OR BEAM NEEDED AT THE HIGHER PLATE (NOT DRAWN)." : ""}`] : [];
  // (each Dutch gable: its sizes, and what stands where)
  // (on the plan's own sheet if it goes there with the plan, else on the cutting list's)
  const dutchNote = (f.dutch_gables ?? []).map((d) => `DUTCH GABLE ON ${d.plane}: ${mm(d.width_mm)} WIDE, ITS FACE ${mm(d.setback_mm)} IN FROM THAT WALL, ${mm(d.height_mm)} HIGH; BARGES ${mm(d.barge_mm)} FOOT TO RIDGE. GABLE RAFTERS ON ITS LINE; WALING PLATE ALONG ITS FOOT. GABLE STUDS NOT DRAWN; NO BARGE OVERHANG.`);
  let dutchOnPlan = dutchNote.length > 0;
  const planOwn = (inner: boolean, missing: boolean, next = false, crowded: string[] = []) => [...common, ...heightNote, ...(dutchOnPlan ? dutchNote : []), `PLAN FROM ABOVE: WALL PLATES DASHED; THE THIN LINE IS THE LINE OF THE EAVES${each ? `, EACH OUT FROM ITS WALL BY ITS OWN OVERHANG: ${each}` : r.eave > 0 ? `, ${mm(r.eave)} OUT` : ""}. ${byPitch.size > 1 ? `EACH PLANE AT ITS OWN PITCH (${[...byPitch].sort((a, c) => a[0] - c[0]).map(([q, ids]) => `${and(ids)} ${deg(q)} PITCH`).join(", ")}), WRITTEN ON IT` : `EVERY PLANE AT ${deg(p)} PITCH`}; ARROWS POINT DOWN THE SLOPE.`, `RAFTER CENTRES ARE RUNNING SIZES ALONG EACH PLANE'S EAVE FROM ITS SET-OUT CORNER (THE CIRCLE WITH ITS NAME).${inner ? ` AN INNER PLANE'S ARE IN THE TABLE${next ? " ON THE NEXT SHEET" : ""}${crowded.length ? ` (AND ${crowded.join(", ")}'S, WITH NO ROOM ALONG ${crowded.length > 1 ? "THEIR EAVES" : "ITS EAVE"} AT THIS SCALE)` : ""}: THE CIRCLE ON ITS PLATE'S CORNER IS ITS SET-OUT CORNER, ITS ARROW THE WAY THEY RUN.` : ""}${missing ? " NOT EVERY CREEPER'S MARK HAS ROOM AT THIS SCALE: FIND IT IN THE CUTTING LIST BY ITS PLANES AND LENGTH." : ""}`];
  let planPage: Page | null = null, setOutPage: Page | null = null;
  // (a sheet's column for a plan whose own notes don't all go in it: the standing notes and as many of its own as go
  // with them (and with also), tried in turn: the two on reading the plan (its last two), the plate heights and Dutch
  // gables, then the roof's notes every sheet has; each kept one in its own order)
  const inColumn = (own: string[], also: string[] = []) => {
    const kept = new Set<string>();
    for (const n of [...own.slice(-2), ...own.slice(common.length, -2), ...own.slice(0, common.length)]) if (!ctx.split([...own.filter((x) => kept.has(x) || x === n), ...also], [], "").block.length) kept.add(n);
    return [...ctx.standing, ...own.filter((x) => kept.has(x))];
  };
  // (the inner planes' centres, in a table: where two eaves meet in a recess their running sizes would cross)
  type PlanView = ReturnType<typeof hipPlan>;
  const innerTableOf = (pv: PlanView, maxW: number) => tableBlock(`${R.tag} SET-OUT OF THE ${pv.crowded.length ? "INNER AND CROWDED" : "INNER"} PLANES`, ["PLANE", "RAFTER CENTRES ALONG ITS EAVE FROM ITS SET-OUT CORNER"], pv.inner.map((q) => { const way = q.centres.some((c) => c > 0.5) ? 1 : -1, list = (xs: number[]) => xs.map((c) => mm(Math.abs(c))).sort((a, c) => Number(a) - Number(c)).join(", "); const on = q.centres.filter((c) => c * way > 0.5), back = q.centres.filter((c) => c * way < -0.5); return [q.plane, `THE WAY ITS ARROW POINTS: ${list(on)}${back.length ? `\nBACK THE OTHER WAY: ${list(back)}` : ""}`]; }), [false, true], maxW);
  const planFrame = (pv: PlanView) => sheet("roof-plan", { view: v("P"), ...(pv.inner.length ? { setOut: pv.inner.map((q) => ({ plane: q.plane, centres: q.centres.filter((c) => Math.abs(c) > 0.5).map((c) => Math.abs(c)) })) } : {}) });
  // (first with the inner planes' table on the plan's own sheet, at any scale; only a roof too big for that at every
  // scale has the table on the sheet after its plan)
  // (a plan that fits a sheet only without its line for collar ties and underpurlins goes without it: last of all)
  const quiets = R.members.some((x) => x.m.kind === "collar_tie" || x.m.kind === "underpurlin") ? [false, true] : [false];
  for (const quiet of quiets) for (const withDutch of dutchNote.length ? [true, false] : [false]) for (const apart of [false, true]) for (const sc of ROOF_PLAN_SCALES) for (const free of dutchNote.length ? [true, false] : [false]) {
    if (planPage) break;
    dutchOnPlan = withDutch;
    const pv = hipPlan(R, sc, v("P"), free, quiet);    if (!fitsArea(pv.b)) continue;
    const { notes, block } = ctx.split(planOwn(pv.inner.length > 0, pv.missing.length > 0, false, pv.crowded), [], `${R.tag} PLAN NOTES`);
    const innerTable = (maxW: number) => innerTableOf(pv, maxW);
    const setOut = pv.inner.length ? [innerTable(124)] : [];
    const frame = planFrame(pv);
    const got = firstFit([join([pv.b, join([...setOut, ...block], false)], true), join([pv.b, join([...setOut, ...block], true)], false), join([pv.b, ...setOut, ...block], false)]);
    if (!apart) {
      if (got) planPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} PLAN`, notes, legend: [], scale: sc, frame };
      continue;
    }
    // (a big roof with many inner planes: the plan goes on the sheet but not with their table, which has the next sheet)
    if (!pv.inner.length) continue;
    const own = planOwn(true, pv.missing.length > 0, true, pv.crowded), alone = ctx.split(own, [], `${R.tag} PLAN NOTES`);
    const plan = firstFit([join([pv.b, ...alone.block], true), join([pv.b, ...alone.block], false)]), table = innerTable(AREA_W - 4);    if (!plan || !fitsArea(table)) continue;
    planPage = { blocks: [centre(plan)], subtitle: `ROOF ${R.tag} PLAN`, notes: alone.notes, legend: [], scale: sc, frame };
    // (the plan's notes too many for the column, in a block beside the plan: the table's sheet has as many of them in
    // its column as go there, its two notes on reading the plan first; all of them ran into its revisions before)
    setOutPage = { blocks: [centre(table)], subtitle: `ROOF ${R.tag} PLAN SET-OUT`, notes: alone.block.length ? inColumn(planOwn(true, pv.missing.length > 0, false, pv.crowded)) : alone.notes, legend: [], scale: 1, frame: sheet("roof-plan") };
  }
  // (a big roof's plan that goes on a sheet only by itself, its notes too many to go with it: those that go in the
  // column stay with it, its two notes on reading the plan first, and all of them are on the next sheet with the table
  // of its inner planes' centres, or by themselves; tried only when nothing above goes, so a smaller roof is as it was)
  const after: Page[] = [];
  for (const quiet of planPage ? [] : quiets) for (const sc of ROOF_PLAN_SCALES) for (const free of dutchNote.length ? [true, false] : [false]) {
    if (planPage) break;
    dutchOnPlan = true;
    const pv = hipPlan(R, sc, v("P"), free, quiet);
    if (!fitsArea(pv.b)) continue;
    // (on the plan's sheet its inner planes' table is on the next sheet; on that sheet, the table)
    const own = planOwn(pv.inner.length > 0, pv.missing.length > 0, pv.inner.length > 0, pv.crowded), here = planOwn(pv.inner.length > 0, pv.missing.length > 0, false, pv.crowded), all = ctx.split(here, [], `${R.tag} PLAN NOTES`);
    const table = pv.inner.length ? innerTableOf(pv, AREA_W - 4) : null;
    if (table && !fitsArea(table)) continue;
    const together = table || all.block.length ? firstFit([join([table, ...all.block], false), join([table, ...all.block], true)]) : null;
    const more = together || !table ? "THE REST OF THE PLAN'S NOTES ARE ON THE NEXT SHEET." : "THE REST OF THE PLAN'S NOTES ARE ON THE SHEET AFTER ITS SET-OUT TABLE.";
    const whole = inColumn(own).length === ctx.standing.length + own.length, kept = whole ? inColumn(own) : inColumn(own, [more]), rest = own.filter((n) => !kept.includes(n));
    planPage = { blocks: [centre(pv.b)], subtitle: `ROOF ${R.tag} PLAN`, notes: [...kept, ...(rest.length ? [more] : [])], legend: [], scale: sc, frame: planFrame(pv) };
    const page = (b: Block | null, what: string, notes: string[]): Page => ({ blocks: b ? [centre(b)] : [], subtitle: `ROOF ${R.tag} PLAN ${what}`, notes, legend: [], scale: 1, frame: sheet("roof-plan") });
    if (together) after.push(page(together, table ? "SET-OUT" : "NOTES", all.notes));
    else if (table) after.push(page(table, "SET-OUT", inColumn(here)), ...all.block.map((b) => page(b, "NOTES", all.notes)));
    else if (rest.length) after.push(page(null, "NOTES", all.notes));
  }
  if (!planPage) throw new FrameError(`${R.tag}'s roof plan doesn't fit on an A3 sheet even at 1:200.`);
  pages.push(planPage);
  if (setOutPage) pages.push(setOutPage);
  pages.push(...after);
  // ---- section A and the eave detail ----
  const withRidge = !!sectionLines(R).ridge;
  const secOwn = [...common, withRidge ? "SECTION A IS ALONG ONE RAFTER FROM ITS TAIL TO ITS HIGH END, WITH THE TOP OF THE WALL UNDER IT AND THE RIDGE IT LANDS ON CUT ACROSS. THE LEVELS UP THE RIGHT ARE THE RISE ABOVE THE TOP OF THE PLATES." : "SECTION A IS ALONG ONE RAFTER FROM ITS TAIL TO ITS HIGH END, WITH THE TOP OF THE WALL UNDER IT. THE MEMBER IT MEETS AT THE TOP IS NOT SHOWN.", "HEIGHTS ARE ABOVE THE FLOOR (THE UNDERSIDE OF THE WALL FRAMES).", ...(each ? [`THE EAVES DIFFER BY WALL: ${each}. SECTION A'S TAIL IS ITS OWN PLANE'S (${sectionLines(R).x.m.plane} ${(() => { const o = eaveOf(R, sectionLines(R).x.m.plane!); return o > 0 ? mm(o) : "NONE"; })()}); EACH OTHER RAFTER'S TAIL IS IN ITS LAID-FLAT VIEW.`] : []), ...(heights ? [`THE WALL PLATES ARE AT DIFFERENT HEIGHTS: ${heights}. SECTION A IS ON ${sectionLines(R).x.m.plane}, ITS PLATE AT ${mm(sectionPlate(R))}; ITS LEVELS ARE ABOVE THAT PLATE. EVERY OTHER RAFTER'S BIRDSMOUTH IS IN ITS LAID-FLAT VIEW.`] : [])];
  // (the section at the largest scale it goes at, the eave beside or under it; with the ridge's levels beside it the
  // two may not go together: then one scale smaller is tried, and failing that the eave has the next sheet to itself)
  let secPage: Page | null = null, eavePage: Page | null = null;
  const fitting = ROOF_SECTION_SCALES.filter((sc) => fitsArea(hipSection(R, sc, v("S"))));
  for (const sc of fitting.slice(0, 2)) {
    const sv = hipSection(R, sc, v("S"));
    const tries: Block[] = [];
    for (const dsc of [...ROOF_DETAIL_SCALES].reverse()) {
      const dv = hipEave(R, dsc, v("D"));
      if (dv) tries.push(join([sv, dv], true), join([sv, dv], false));
    }
    if (!tries.length) tries.push(sv);
    const { notes, block } = ctx.split(secOwn, [], `${R.tag} SECTION NOTES`);
    const got = firstFit(tries.flatMap((t) => (block.length ? [join([t, ...block], true), join([t, ...block], false)] : [t])));
    if (!got) continue;
    secPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} SECTION`, notes, legend: [], scale: sc, frame: sheet("roof-section", { view: v("S") }) };
    break;
  }
  if (!secPage && fitting.length) {
    const sc = fitting[0], sv = hipSection(R, sc, v("S")), { notes, block } = ctx.split(secOwn, [], `${R.tag} SECTION NOTES`);
    const got = firstFit(block.length ? [join([sv, ...block], true), join([sv, ...block], false)] : [sv]) ?? sv;
    secPage = { blocks: [centre(got)], subtitle: `ROOF ${R.tag} SECTION`, notes: block.length && got === sv ? [...ctx.standing, ...secOwn] : notes, legend: [], scale: sc, frame: sheet("roof-section", { view: v("S") }) };
    const dv = [...ROOF_DETAIL_SCALES].map((dsc) => hipEave(R, dsc, v("D"))).find((x) => x && fitsArea(x));
    if (dv) eavePage = { blocks: [centre(dv)], subtitle: `ROOF ${R.tag} EAVE DETAIL`, notes: [...ctx.standing, ...common], legend: [], scale: dv.views[0].scale, frame: sheet("roof-section") };
  }
  if (!secPage) throw new FrameError(`${R.tag}'s section doesn't fit on an A3 sheet even at 1:100.`);
  pages.push(secPage, ...(eavePage ? [eavePage] : []));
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
  // ---- each ridge too: of ridges alike in length and in where their rafters land, one ----
  const ridges: { x: Mem; count: number; named: boolean }[] = [];
  {
    const sig = (x: Mem) => `${x.mark}|${ridgeLands(R, parts, x).square.map((q) => `${r1(q.at)}:${q.side}`).join(",")}`, seen = new Map<string, number>();
    for (const x of R.members.filter((q) => q.m.kind === "ridge").sort((a, c) => a.mark - c.mark)) {
      const at = seen.get(sig(x));
      if (at !== undefined) ridges[at].count++;
      else (seen.set(sig(x), ridges.length), ridges.push({ x, count: 1, named: false }));
    }
    for (const q of ridges) q.named = ridges.filter((o) => o.x.mark === q.x.mark).length > 1;
  }
  const flatOwn = [...common, "EACH MEMBER IS DRAWN LAID FLAT AS ITS OWN SOLID IS, ITS LOW END ON THE LEFT AND ITS TOP EDGE UP. SIZES ABOVE ARE ALONG ITS TOP EDGE BETWEEN THE POINTS OF ITS CUTS; SIZES BELOW ALONG ITS UNDERSIDE, TO ITS BIRDSMOUTH AND ITS ENDS.", `EVERY HIP AND VALLEY IS DRAWN. OF EACH OTHER KIND OF RAFTER THE LONGEST IS DRAWN: THE CUTTING LIST HAS A ROW FOR EVERY ONE.`, ...(ridges.length ? ["A RIDGE IS LEVEL: THE SIZES UNDER IT ARE RUNNING SIZES FROM ITS LEFT END AS DRAWN TO THE CENTRE OF EACH RAFTER THAT LANDS ON ITS SIDE; WHAT MEETS EACH END IS SAID UNDER ITS TITLE."] : [])];
  const letters = "CDEFGHJKLMNQRTUVWXYZ", letter = (i: number) => letters[i] ?? String(i + 1);
  let flatPages: Page[] | null = null;
  const { notes: flatNotes, block: flatBlock } = ctx.split(flatOwn, [], `${R.tag} RAFTER NOTES`);
  // (as many views a sheet as go, six at most, the notes that don't go in the column with the first; every: with each)
  const packFlat = (views: Block[], every = false): Block[] | null => {
    const got: Block[] = [];
    let i = 0;
    while (i < views.length) {
      let placed = 0;
      for (let n = Math.min(views.length - i, 6); n >= 1 && !placed; n--) {
        const vs = views.slice(i, i + n), half = Math.ceil(vs.length / 2), extra = got.length && !every ? [] : flatBlock;
        const b = firstFit([join([...vs, ...extra], false), join([join(vs.slice(0, half), false), join([...vs.slice(half), ...extra], false)], true)]);
        if (b) ((placed = n), got.push(b));
      }
      if (!placed) break;
      i += placed;
    }
    return i < views.length ? null : got;
  };
  const flatSheets = (got: Block[], what: string, sc: number): Page[] => got.map((b, n) => ({ blocks: [centre(b)], subtitle: `ROOF ${R.tag} ${what}${got.length > 1 ? ` ${n + 1} OF ${got.length}` : ""}`, notes: flatNotes, legend: [], scale: sc, frame: sheet("roof-rafters") }));
  const ridgeViews = (sc: number, stagger = false) => ridges.map((q, i) => ridgeView(R, parts, q.x, q.count, sc, `${v("R")}${i + 1}`, letter(i), q.named, stagger));
  for (const sc of ROOF_SECTION_SCALES) {
    const rv = ridgeViews(sc), mv = shown.map((q, i) => memberView(R, parts, q.x, byMark.get(q.x.mark)!.length, sc, `${v("T")}${i + 1}`, letter(ridges.length + i), q.also)), views = [...rv, ...mv];
    if (views.some((x) => !fitsArea(x))) continue;
    // (a ridge whose rafters land too close together to write each one's running size clear at this scale, a big
    // roof's long hip having put every member at 1:100: the ridges have sheets of their own at the largest scale that
    // writes them all clear, the other members stay at this one; the sizes were written over each other before)
    if (rv.some(writingClashes)) {
      const rsc = ROOF_SECTION_SCALES.find((s) => { if (s >= sc) return false; const xs = ridgeViews(s); return xs.every(fitsArea) && !xs.some(writingClashes); });
      const rGot = rsc === undefined ? null : packFlat(ridgeViews(rsc), true), mGot = packFlat(mv);
      if (rGot && mGot) {
        flatPages = [...flatSheets(rGot, "RIDGES", rsc!), ...flatSheets(mGot, "RAFTERS", sc)];
        break;
      }
      // (no larger scale has room for a ridge that long: at this one, each crowded ridge's values two rows deep)
      const deep = ridgeViews(sc, true), two = rv.map((x, i) => (writingClashes(x) ? deep[i] : x));
      const got = two.every(fitsArea) && !two.some(writingClashes) ? packFlat([...two, ...mv]) : null;
      if (got) {
        flatPages = flatSheets(got, "RAFTERS", sc);
        break;
      }
    }
    const got = packFlat(views);
    if (!got) continue;
    flatPages = flatSheets(got, "RAFTERS", sc);
    break;
  }
  if (!flatPages) throw new FrameError(`${R.tag}'s rafters don't fit on an A3 sheet even at 1:100.`);
  pages.push(...flatPages);
  // ---- hips and valleys: a section through the top of each different one with its backing bevel; and each different
  // cheek cut, the member's top edge seen from above ----
  {
    const tops: { x: Mem; B: Backing; n: number }[] = [];
    for (const x of firsts) {
      const B = backingOf(R, x);
      if (!B) continue;
      const same = tops.find((q) => q.B.kind === B.kind && Math.abs(q.B.T - B.T) < 0.05 && q.B.sides.every((sd, i) => Math.abs(sd.angle - B.sides[i].angle) < 0.05));
      if (same) same.n += byMark.get(x.mark)!.length;
      else tops.push({ x, B, n: byMark.get(x.mark)!.length });
    }
    const cheeks: { x: Mem; C: Cheek; n: number }[] = [], bySig = new Map<string, number>();
    for (const x of [...shown.map((q) => q.x), ...R.members.filter((q) => q.m.profile && q.m.kind !== "ridge" && !shown.some((o) => o.x === q)).sort((a, c) => KIND_ORDER.indexOf(a.m.kind) - KIND_ORDER.indexOf(c.m.kind) || a.mark - c.mark)]) for (const end of ["low", "high"] as const) {
      if (!(x.m.cutting?.edge_cuts ?? []).some((e) => e.end === end)) continue;
      const C = cheekOf(parts, x.index, end);
      if (!C) continue;
      const sig = `${x.m.name}|${end}|${r1(parts[x.index].T)}|${C.pts.length}|${C.cuts.map((c) => `${r1(c.angle)}:${r1(c.offset)}`).sort().join(",")}`, at = bySig.get(sig);
      // (the same piece under another name is the same cut: one view a part mark and end, no size twice)
      if (at === undefined && cheeks.some((q) => q.x.mark === x.mark && q.C.end === end)) continue;
      if (at !== undefined) cheeks[at].n++;
      else (bySig.set(sig, cheeks.length), cheeks.push({ x, C, n: 1 }));
    }
    cheeks.sort((a, c) => KIND_ORDER.indexOf(a.x.m.kind) - KIND_ORDER.indexOf(c.x.m.kind) || a.x.mark - c.x.mark || (a.C.end === "low" ? 0 : 1) - (c.C.end === "low" ? 0 : 1));
    if (tops.length || cheeks.length) {
      const cutsOwn = [...common, ...(tops.length ? ["A SECTION SQUARE THROUGH THE TOP OF EACH DIFFERENT HIP AND VALLEY, LOOKING UP IT FROM ITS LOW END: THE THIN CHAIN LINES ARE THE TWO ROOF PLANES OVER IT AND ITS CENTRE LINE. THE ANGLE IS BETWEEN EACH PLANE AND ITS SQUARE TOP."] : []), ...(cheeks.length ? ["A CHEEK CUT IS DRAWN AS THE LINE IT MAKES ACROSS THE MEMBER'S TOP EDGE, SEEN SQUARE ON FROM ABOVE, ITS LOW END TO THE LEFT: ITS ANGLE OFF SQUARE, AND HOW FAR ITS LONG POINT IS PAST ITS SHORT POINT ALONG THE EDGE. ONE VIEW FOR EACH DIFFERENT CUT; THE CUTTING LIST SAYS WHICH MEMBERS HAVE IT."] : [])];
      const make = (sc: number) => [...tops.map((q, i) => backingView(R, q.x, q.B, sc, `${v("B")}${i + 1}`, `S${i + 1}`, q.n > byMark.get(q.x.mark)!.length ? `${q.n} ${q.B.kind === "hip" ? "HIPS" : "VALLEYS"} ARE ALIKE IN THIS` : "")), ...cheeks.map((q, i) => cheekView(R, parts, q.x, q.C, sc, `${v("K")}${i + 1}`, `K${i + 1}`, q.n))];
      const sc = HIP_CUT_SCALES.find((x) => make(x).every(fitsArea));
      if (!sc) throw new FrameError(`${R.tag}'s cheek cuts don't fit on an A3 sheet even at 1:5.`);
      const { notes, block } = ctx.split(cutsOwn, [], `${R.tag} CUT NOTES`);
      const sheetsOf = packRows([...make(sc), ...block]);
      sheetsOf.forEach((b, n) => pages.push({ blocks: [centre(b)], subtitle: `ROOF ${R.tag} HIP AND CHEEK CUTS${sheetsOf.length > 1 ? ` ${n + 1} OF ${sheetsOf.length}` : ""}`, notes, legend: [], scale: sc, frame: sheet("roof-rafters") }));
    }
  }
  // ---- the cutting list: a row for every different rafter and creeper ----
  const cutRows = firsts.map((x) => {
    const c = x.m.cutting!, n = byMark.get(x.mark)!, pi = ctx.firstOf.get(x.mark)!;
    const planes = [...new Set(n.map((q) => q.m.plane).filter(Boolean))].join(" ");
    const cheeks = [...new Set(c.edge_cuts.map((e) => `${deg(e.off_square_deg)} ${e.end === "low" ? "LOW" : "HIGH"}`))].join(", ");
    return [String(x.mark), pi.label, planes || "–", String(n.length), mm(pi.L), mm(c.top_edge_mm), deg(c.pitch_deg), `${deg(c.plumb_to_edge_deg)}`, c.birdsmouth ? `${mm(c.birdsmouth.seat_mm)}${c.birdsmouth.plumb_mm > 0.05 ? ` / ${mm(c.birdsmouth.plumb_mm)}` : ""}` : "–", c.drop_mm > 0.05 ? mm(c.drop_mm) : "–", c.neighbour_difference_mm && c.neighbour_difference_mm > 0.05 ? mm(c.neighbour_difference_mm) : "–", cheeks || "–"];
  });
  // (each different fascia board: level, its ends a mitre in plan or square, as the roof's facts say each board's)
  const boardEnds = new Map((f.fascias?.boards ?? []).map((b) => [b.id, b.ends]));
  const fasciaMarks = new Map<number, Mem[]>();
  for (const x of R.members) if (x.m.kind === "fascia") fasciaMarks.set(x.mark, [...(fasciaMarks.get(x.mark) ?? []), x]);
  for (const xs of [...fasciaMarks.values()].sort((a, c) => a[0].mark - c[0].mark)) {
    const x = xs[0], c = x.m.cutting!, pi = ctx.firstOf.get(x.mark)!, ends = boardEnds.get(x.m.id) ?? [];
    const end = (k: 0 | 1) => {
      const said = ends[k] ?? "", cut = c.edge_cuts.find((e) => e.end === (k ? "end" : "start"));
      return cut ? `MITRE ${deg(cut.off_square_deg)} IN PLAN (${/internal/.test(said) ? "INSIDE CORNER, LONG POINT ON THE BACK" : "OUTSIDE CORNER, LONG POINT OUTSIDE"})` : "SQUARE";
    };
    cutRows.push([String(x.mark), pi.label, [...new Set(xs.map((q) => q.m.plane).filter(Boolean))].join(" "), String(xs.length), mm(pi.L), mm(c.top_edge_mm), "LEVEL", "–", "–", "–", "–", `ONE END ${end(0)}; THE OTHER ${end(1)}`]);
  }
  // (each different collar tie: level, its ends cut to the rafters' backs; each different underpurlin: level, seated
  // square to the rafters, its ends a plumb mitre in plan on a hip's or valley's line, or square)
  const levelMarks = (kd: string) => { const by = new Map<number, Mem[]>(); for (const x of R.members) if (x.m.kind === kd) by.set(x.mark, [...(by.get(x.mark) ?? []), x]); return [...by.values()].sort((a, c) => a[0].mark - c[0].mark); };
  const planesOf = (xs: Mem[]) => [...new Set(xs.flatMap((q) => (q.m.plane ? [q.m.plane] : (q.m.cutting?.meets ?? []).flatMap((id) => R.members.find((o) => o.m.id === id)?.m.plane ?? []))))].sort((a, c) => a.localeCompare(c, undefined, { numeric: true })).join(" ");
  const tieMarks = levelMarks("collar_tie"), purlinMarks = levelMarks("underpurlin");
  for (const xs of tieMarks) {
    const x = xs[0], c = x.m.cutting!, pi = ctx.firstOf.get(x.mark)!;
    cutRows.push([String(x.mark), pi.label, planesOf(xs), String(xs.length), mm(pi.L), mm(c.top_edge_mm), "LEVEL", "–", "–", "–", "–", `BOTH ENDS CUT TO THE RAFTERS' BACKS, ${deg(p)} TO ITS EDGE`]);
  }
  for (const xs of purlinMarks) {
    const x = xs[0], c = x.m.cutting!, pi = ctx.firstOf.get(x.mark)!;
    const end = (k: 0 | 1) => { const cut = c.edge_cuts.find((e) => e.end === (k ? "end" : "start")); return cut ? `MITRE ${deg(cut.off_square_deg)} IN PLAN, PLUMB, ON THE ${/^valley/.test(cut.against) ? "VALLEY" : "HIP"}` : "SQUARE"; };
    cutRows.push([String(x.mark), pi.label, planesOf(xs), String(xs.length), mm(pi.L), mm(c.top_edge_mm), "LEVEL", "–", "–", "–", "–", `ONE END ${end(0)}; THE OTHER ${end(1)}`]);
  }
  const cutHead = ["MARK", "MEMBER", "PLANES", "QTY", "LENGTH", "TOP EDGE", "PITCH", "PLUMB", "SEAT / PLUMB", "DROP", "STEP", "CHEEK CUTS"], cutWordsCol = [false, true, true, false, false, false, false, false, false, false, false, true];
  const listOwn = [...common, ...(dutchOnPlan ? [] : dutchNote), ...(fasciaMarks.size ? ["A FASCIA IS ONE PIECE ON THE TAILS, ITS TOP LEVEL WITH THEIRS; MITRES CUT PLUMB."] : []), "THE CUTTING LIST. LENGTH IS LONG POINT TO LONG POINT; TOP EDGE IS ALONG THE TOP EDGE BETWEEN ITS END CUTS' LONG POINTS. PITCH IS THE MEMBER'S OWN SLOPE; PLUMB IS ITS PLUMB CUT'S ANGLE TO ITS EDGE. A CHEEK CUT IS ACROSS ITS THICKNESS, SO MANY DEGREES OFF SQUARE, AT THE END SAID. SEAT / PLUMB ARE ITS BIRDSMOUTH'S SEAT AND PLUMB CUT. DROP IS HOW FAR A HIP SITS DOWN, MEASURED PLUMB.", ...(has("creeper") || has("valley_creeper") || has("cripple_creeper") ? ["STEP IS THE DIFFERENCE IN LENGTH FROM ONE CREEPER TO THE NEXT AT THE RAFTER CENTRES, ALONG THE RAFTER."] : [])];
  const chunksOf = (room: number) => {
    const out: string[][][] = [];
    for (let i = 0; i < cutRows.length; ) {
      let j = i + 1;
      while (j < cutRows.length && tableBlock("X", cutHead, cutRows.slice(i, j + 1), cutWordsCol, AREA_W - 4).box[3] - tableBlock("X", cutHead, cutRows.slice(i, j + 1), cutWordsCol, AREA_W - 4).box[1] <= room) j++;
      out.push(cutRows.slice(i, j));
      i = j;
    }
    return out;
  };
  let chunks = chunksOf(AREA_H - 40);
  // (its notes too many for the column, in a block under each sheet's rows: a sheet whose rows leave no room for the
  // block has fewer rows, so the notes go under them; they went in the column and ran into its revisions before)
  const listBlock = ctx.split(listOwn, [], `${R.tag} CUTTING NOTES`).block;
  if (listBlock.length && chunks.some((rows) => !fitsArea(join([tableBlock("X", cutHead, rows, cutWordsCol, AREA_W - 4), ...listBlock], false)))) chunks = chunksOf(AREA_H - 9 - blockH(join(listBlock, false)));
  chunks.forEach((rows, n) => {
    const name = `${R.tag} CUTTING LIST${chunks.length > 1 ? ` ${n + 1} OF ${chunks.length}` : ""}`, table = tableBlock(name, cutHead, rows, cutWordsCol, AREA_W - 4);
    const { notes, block } = ctx.split(listOwn, [], `${R.tag} CUTTING NOTES`);
    const got = firstFit([join([table, ...block], false), table]);
    if (!got) throw new FrameError(`${R.tag}'s cutting list doesn't fit on an A3 sheet.`);
    pages.push({ blocks: [centre(got)], subtitle: `ROOF ${name}`, notes: block.length && got === table ? [...ctx.standing, ...listOwn] : notes, legend: [], scale: 1, frame: sheet("roof-rafters") });
  });
  // ---- the member schedule and the metres by section ----
  // (the battens are not listed piece by piece: one line for each plane, its rows, pieces and metres, below)
  const counts = new Map<number, number>();
  for (const x of R.members) if (x.m.kind !== "batten") counts.set(x.mark, (counts.get(x.mark) ?? 0) + 1);
  const marks = [...counts].sort((a, c) => a[0] - c[0]);
  const rows = marks.map(([mk, qty]) => {
    const pi = ctx.firstOf.get(mk)!, x = R.members.find((q) => q.mark === mk)!.m;
    return [String(mk), pi.label, `${mm(pi.W)} x ${mm(pi.T)}`, mm(pi.L), String(qty), x.cutting?.birdsmouth ? "BIRDSMOUTH ON ITS PLATE" : x.kind === "ridge" ? "" : x.profile ? "NO BIRDSMOUTH" : x.kind === "fascia" ? "SEE THE CUTTING LIST" : x.kind === "collar_tie" ? "ENDS CUT TO THE RAFTERS' BACKS" : x.kind === "underpurlin" ? "STRUTS NOT DRAWN" : ""];
  });
  const head = ["MARK", "MEMBER", "SECTION", "LENGTH", "QTY", "NOTE"], wordsCol = [false, true, false, false, false, true];
  const half = Math.ceil(rows.length / 2);
  const sched = tableBlock(`${R.tag} ROOF MEMBERS`, head, rows, wordsCol), sched2 = join([tableBlock(`${R.tag} ROOF MEMBERS`, head, rows.slice(0, half), wordsCol, AREA_W / 2 - 8), tableBlock(`${R.tag} ROOF MEMBERS, CONTINUED`, head, rows.slice(half), wordsCol, AREA_W / 2 - 8)], true);
  const byPlane = (f.batten_planes ?? []).filter((q) => q.pieces > 0), counted = !R.members.some((x) => x.m.kind === "batten");
  const battenTable = byPlane.length && r.battens ? tableBlock(`${R.tag} BATTENS, PLANE BY PLANE`, ["PLANE", "SECTION", "ROWS", "PIECES", "METRES", "NOTE"], byPlane.map((q) => [q.plane, `${mm(r.battens!.w)} x ${mm(r.battens!.t)}`, String(q.rows), String(q.pieces), q.metres.toFixed(2), counted ? "COUNTED, NOT IN THE 3D MODEL" : "IN THE 3D MODEL"]), [false, false, false, false, false, true]) : null;
  const metresTable = tableBlock(`${R.tag} METRES BY SECTION`, ["SECTION", "METRES", "MEMBERS"], f.metres_by_section.map((x) => [x.section.toUpperCase().replace(/ X /g, " x "), (Math.round(x.metres * 100) / 100).toFixed(2), String(x.members)]), [true, false, false]);
  const metres = battenTable ? join([metresTable, battenTable], false) : metresTable;
  const schedOwn = [...common, "QTY IS FOR THIS ROOF. SECTIONS ARE DEPTH x THICKNESS; LENGTHS ARE CUT LENGTHS, LONG POINT TO LONG POINT.", ...(battenTable ? [`BATTENS AT ${mm(r.battens!.S)} CENTRES UP THE SLOPE, LISTED BY PLANE, NOT BY PART NUMBER: EACH ROW CUT PLUMB ON THE HIPS AND VALLEYS.`] : [])];
  const { notes, block } = ctx.split(schedOwn, [], `${R.tag} SCHEDULE NOTES`);
  const got = firstFit([join([sched, join([metres, ...block], false)], true), join([sched, metres, ...block], false), join([sched2, join([metres, ...block], true)], false), join([sched2, metres], false)]);
  // (the sheet with the battens' table says what it lists, for check F6)
  const schedFrame = (ms: [number, number][], withBattens = false) => sheet("roof-schedule", { table: ms.map(([mark, qty]) => ({ mark, qty })), lengths: ms.map(([mark]) => ({ mark, L: ctx.firstOf.get(mark)!.L })), ...(battenTable && withBattens ? { battens: byPlane.map((q) => ({ plane: q.plane, rows: q.rows, pieces: q.pieces, metres: q.metres })) } : {}) });
  const schedule = marks.map(([mark, qty]) => { const pi = ctx.firstOf.get(mark)!; return { mark, qty, T: pi.T, W: pi.W, L: pi.L, material: ctx.spec(pi) }; });
  if (got) {
    pages.push({ blocks: [centre(got)], subtitle: `ROOF ${R.tag} SCHEDULE`, notes, legend: [], scale: 1, frame: schedFrame(marks, true), schedule });
    return pages;
  }
  // (a big roof has more marks than one sheet holds: the schedule runs on over as many sheets as it needs, two columns
  // a sheet, each sheet's rows its own; the metres by section go under the last of them, or on a sheet after it)
  const twoCol = (rs: string[][], name: string) => { const h = Math.ceil(rs.length / 2); return join([tableBlock(name, head, rs.slice(0, h), wordsCol, AREA_W / 2 - 8), ...(rs.length > h ? [tableBlock(`${name}, CONTINUED`, head, rs.slice(h), wordsCol, AREA_W / 2 - 8)] : [])], true); };
  const lots: [number, number][] = [];
  for (let i = 0; i < rows.length; ) {
    let j = Math.min(i + 2, rows.length);
    while (j < rows.length && fitsArea(twoCol(rows.slice(i, Math.min(j + 2, rows.length)), `${R.tag} ROOF MEMBERS 9 OF 9`))) j = Math.min(j + 2, rows.length);
    if (!fitsArea(twoCol(rows.slice(i, j), `${R.tag} ROOF MEMBERS 9 OF 9`))) throw new FrameError(`${R.tag}'s member schedule doesn't fit on an A3 sheet.`);
    lots.push([i, j]);
    i = j;
  }
  const schedNotes = block.length ? [...ctx.standing, ...schedOwn] : notes;
  let metresDrawn = false;
  lots.forEach(([i, j], n) => {
    const of = lots.length > 1 ? ` ${n + 1} OF ${lots.length}` : "", table = twoCol(rows.slice(i, j), `${R.tag} ROOF MEMBERS${of}`), last = n === lots.length - 1;
    const withMetres = last ? firstFit([join([table, metres], false), join([table, metres], true)]) : null;
    if (withMetres) metresDrawn = true;
    pages.push({ blocks: [centre(withMetres ?? table)], subtitle: `ROOF ${R.tag} SCHEDULE${of}`, notes: schedNotes, legend: [], scale: 1, frame: schedFrame(marks.slice(i, j), !!withMetres), ...(n === 0 ? { schedule } : {}) });
  });
  if (!metresDrawn) pages.push({ blocks: [centre(metres)], subtitle: `ROOF ${R.tag} METRES BY SECTION`, notes: schedNotes, legend: [], scale: 1, frame: schedFrame([], true) });
  return pages;
}
