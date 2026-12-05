// Pergola drawings: a pergola made by the pergola maker (src/workshop/pergola.ts), made again from its values and
// matched part by part to the model drawn, then drawn by frames.ts with the frame drawings' title block, notes and
// checks, from the model's own parts, measured:
//   - the posts and beams plan: the post grid and the beam lines as running sizes from the set-out corner, any ledger
//     and knee braces, the beams' overhangs;
//   - the rafter plan: the whole pergola seen from above, the rafters' centres as running sizes from the same corner,
//     the rafters' overhangs past the supports, any battens, every different member marked;
//   - elevation A (seen from the bottom of the plans, along the rafters) and elevation B (seen from the right-hand end,
//     along the beams), each with the levels above the ground of one row of supports and the spans between supports;
//   - a close-up of each different joint: a rafter over each row's beam (or the ledger) on its post, with the housing,
//     the seat and the sizes; a knee brace between its post and beam;
//   - each different member that is cut to a shape laid flat (a rafter with its birdsmouths and end cuts, a post with
//     its housing, a brace with its two cuts), a beam with where its posts are, the battens' set-out along a rafter;
//   - the cutting list, the member schedule and the metres of each section (platform-sheets.ts).
// The frame's own outline on the plans is measured: the outside faces of the posts and the end rafters one way, of
// the posts and the beams (or the ledger's wall face) the other. Checks: frame-checks.ts (F11 to F15).
import type { ModelPayload } from "../protocol.js";
import type { BuiltModel } from "../model3d/build.js";
import { type V3, apply, applyDir } from "../model3d/math.js";
import { type ViewDir, type ViewLines, drawView, partEdges } from "./hlr.js";
import type { PartInfo } from "./parts.js";
import { type DimSpec, Occupied, cornerAt, footAt } from "./dims.js";
import { type Box, DASH, type P2, type Prim, TH, W, mm, wrap } from "./prims.js";
import { type Placement, toPage } from "./render.js";
import { type Block, type ViewBuild, clipLines, key, placeView, titleUnder } from "./blocks.js";
import { type FrameSheet, type FrameWall, FrameError, type Page, centre, firstFit, fitsArea, join, levelsRight, runningBelow, tableBlock } from "./frames.js";
import type { RoofCtx } from "./roof-sheets.js";
import { layFlat, runningAbove } from "./stair-sheets.js";
import { type PMember, type PlanSpec, type PlatformInfo, type Running, PLATFORM_DETAIL_SCALES, PLATFORM_PLAN_SCALES, PLATFORM_SCALES, cornerWords, crowded, edgeAt, farOf, flatView, flatWithLists, listPages, markAll, note, packViews, planView, platformOf, sameParts, stations } from "./platform-sheets.js";
import { makePergola } from "../../workshop/pergola.js";

/** A line of supports across the rafters: its posts and the beam (or ledger) the rafters sit on there. */
export type PergolaRow = { at: number; posts: PMember[]; carrier: PMember; ledger: boolean };
/** A member laid flat, as its solid measures: its outline's points along its two long edges and inside them. */
export type PergolaFlat = { index: number; lines: ViewLines; L: number; D: number; face: "side" | "edge"; seen: (d: V3) => P2; top: number[]; under: number[]; inner: P2[]; square: boolean; ends: [number, number]; notches: { edge: "under" | "top"; u0: number; u1: number; deep: number; long: number }[] };
export type PergolaOwn = {
  /** degrees, measured from a rafter's solid: positive rises up the plans, away from row 1 */
  pitch: number;
  rows: PergolaRow[];
  posts: PMember[];
  carriers: PMember[];
  rafters: PMember[];
  battens: PMember[];
  braces: PMember[];
  wall: string | null;
  tops?: Partial<Record<"posts" | "all", { solid: [P2, P2][]; under: [P2, P2][] }>>;
  elev?: Partial<Record<"A" | "B", ViewLines>>;
  flats?: Map<number, PergolaFlat>;
  /** what the laid-flat views and the joint close-ups say, for check F15: cut places along a member, sizes at a joint */
  said: { view: string; mark: number; what: "notches" | "battens" | "posts" | "housing" | "seat" | "brace"; values: number[] }[];
};
export type PergolaInfo = PlatformInfo & { pergola: PergolaOwn };

const RAD = Math.PI / 180;
const r1 = (v: number) => Math.round(v * 10) / 10;
const deg = (v: number) => `${r1(v)}°`;
const uniq = (xs: number[], tol = 0.05) => [...xs].sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > tol);
const ring = (pts: P2[]): [P2, P2][] => pts.map((p, i) => [p, pts[(i + 1) % pts.length]] as [P2, P2]);
const mid = (b: Box, i: number) => (b[i] + b[i + 2]) / 2;
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} AND ${xs.at(-1)}` : (xs[0] ?? ""));
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const overlap = (p: Box, q: Box, i: number) => Math.min(p[i + 2], q[i + 2]) - Math.max(p[i], q[i]);
const sideOf = (axis: number): "below" | "right" => (axis === 0 ? "below" : "right");

/** Each pergola made again from its values and matched part by part to the model drawn; a mismatch is refused. */
export function framePergolas(m: ModelPayload, frames: FrameWall[], parts: PartInfo[], built: BuiltModel): PergolaInfo[] {
  return frames.map((f) => {
    const tag = String((f.params as { tag?: unknown }).tag ?? "The pergola");
    if (f.piece !== null) throw new FrameError(`${f.piece}: a pergola is drawn from its own model, not as a piece of an arrangement.`);
    const made = makePergola(f.params);
    if ("error" in made) throw new FrameError(`${tag}: its values can't be made into a pergola now (${made.error}).`);
    if (!sameParts(m, made.payload)) throw new FrameError(`${tag}'s model doesn't match its own values. Make it again with change_pergola, then draw again.`);
    // the plan's two ways: along the wall the pergola is fixed to and square off it (else as the model has them)
    const d = made.input.ledger?.datum, ang = d ? Math.atan2(d.to[1] - d.from[1], d.to[0] - d.from[0]) : 0;
    const right: V3 = [Math.cos(ang), Math.sin(ang), 0], up: V3 = [-Math.sin(ang), Math.cos(ang), 0], zero: V3 = d ? [d.from[0], d.from[1], 0] : [0, 0, 0];
    const P = platformOf({
      kind: "pergola", tag, model: m, built, parts, right, up, zero, bearerWay: 0, outline: [[0, 0], [1, 0], [1, 1], [0, 1]], setOut: made.input.rafters?.set_out_from ?? "start",
      points: [], joins: [], openings: [], cover: null, said: made.facts.overrides.filter((o) => o.result !== "done").map((o) => `own change ${o.number} ${o.result}`), joistZ: 0, coverZ: 0,
      words: { NAME: "PERGOLA", post: "POST", posts: "POSTS", ...(d ? { wall: `WALL THE LEDGER IS FIXED TO (${d.wall.toUpperCase()})` } : {}) },
      // (by what each member is: an added member of another name is a post when it stands plumb, else it lies with the rafters)
      layerOf: (name, way) => (/^post$/i.test(name) ? "post" : /^(beam|ledger)$/i.test(name) || /brace$/i.test(name) ? "lower" : /batten$/i.test(name) ? "cover" : /rafter$/i.test(name) ? "upper" : way === 2 ? "post" : "upper"),
    }) as PergolaInfo;
    const posts = P.members.filter((x) => x.layer === "post"), carriers = P.members.filter((x) => x.layer === "lower" && x.way === 0), braces = P.members.filter((x) => x.layer === "lower" && x.way !== 0);
    const rafters = P.members.filter((x) => x.layer === "upper" && x.way !== 0 && x.way !== 2), battens = P.members.filter((x) => x.layer === "cover");
    if (!carriers.length || !rafters.length) throw new FrameError(`${tag} has no beams or no rafters left to draw: its drawing sheets need both.`);
    // the frame on the plans, measured: the posts' and the rafters' outside faces one way, the posts' and the beams' the other
    const xs = [...posts, ...rafters].flatMap((x) => [x.box[0], x.box[2]]), ys = [...posts, ...carriers].flatMap((x) => [x.box[1], x.box[3]]);
    const frame: Box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    P.outline = [[frame[0], frame[1]], [frame[2], frame[1]], [frame[2], frame[3]], [frame[0], frame[3]]];
    P.frame = frame;
    P.corner = [P.setOut === "start" ? frame[0] : frame[2], frame[1]];
    const rows = carriers.map((c): PergolaRow => {
      const under = posts.filter((x) => overlap(x.box, c.box, 0) > 0.05 && overlap(x.box, c.box, 1) > 0.05);
      return { carrier: c, posts: under, at: under.length ? uniq(under.map((x) => mid(x.box, 1)))[0] : mid(c.box, 1), ledger: /^ledger$/i.test(c.name) };
    }).sort((p, q) => p.at - q.at);
    // the pitch, from a rafter's own solid: the way its length runs
    const sloped = rafters.find((x) => x.way === -1);
    let pitch = 0;
    if (sloped) {
      const bp = built.parts[sloped.index], g = applyDir(bp.frame, bp.grain === "x" ? [1, 0, 0] : bp.grain === "y" ? [0, 1, 0] : [0, 0, 1]), u = dot(g, up);
      pitch = Math.round((Math.atan2(u < 0 ? -g[2] : g[2], Math.abs(u)) / RAD) * 1e6) / 1e6;
    }
    P.pergola = { pitch, rows, posts, carriers, rafters, battens, braces, wall: d ? d.wall : null, said: [] };
    P.own = {
      // where a beam's posts are along it, and where a level rafter crosses each row's beam, from its end at the set-out corner
      bearings: (x) => {
        if (x.way !== 0 && x.way !== 1) return [];
        const w = x.way, e0 = Math.abs(x.box[w] - P.corner[w]) <= Math.abs(x.box[w + 2] - P.corner[w]) ? x.box[w] : x.box[w + 2];
        const on = x.layer === "lower" ? (rows.find((q) => q.carrier === x)?.posts ?? []) : x.layer === "upper" ? rows.filter((q) => overlap(q.carrier.box, x.box, 0) > 0.05 && overlap(q.carrier.box, x.box, 1) > 0.05).map((q) => q.carrier) : [];
        return uniq(on.map((s) => Math.abs(Math.min(Math.max(mid(s.box, w), x.box[w]), x.box[w + 2]) - e0)));
      },
      below: (x) => (x.layer === "lower" ? "BELOW: TO THE CENTRE OF EACH POST UNDER IT" : "BELOW: TO THE CENTRE LINE OF EACH BEAM IT SITS ON"),
      differs: (x) => `WHERE IT SITS ON ITS ${x.layer === "lower" ? "POSTS" : "BEAMS"} DIFFERS FROM ONE TO THE NEXT: SEE THE PLANS`,
      markedOn: (x) => (x.layer === "upper" || x.layer === "cover" ? "RAFTER PLAN" : "POSTS AND BEAMS PLAN"),
      ends: (index) => endWords(P, index),
    };
    return P;
  });
}

/* ---------------- views from above ---------------- */

/** What is seen looking down on some of the pergola's members, and what is under something: true hidden lines. */
function fromAbove(P: PergolaInfo, which: "posts" | "all") {
  const G = P.pergola;
  G.tops ??= {};
  const kept = G.tops[which];
  if (kept) return kept;
  const ms = which === "posts" ? [...G.posts, ...G.carriers, ...G.braces] : P.members;
  const hl = drawView(ms.map((x) => partEdges(P.built.parts[x.index].polys, x.index)), { f: [0, 0, -1], right: P.right, up: P.up });
  const off: P2 = [dot(P.zero, P.right), dot(P.zero, P.up)];
  const of = (kind: "visible" | "hidden") => hl.chains.filter((c) => (kind === "hidden" ? c.kind === "hidden" : c.kind !== "hidden")).flatMap((c) => {
    const pts = c.pts.map((p): P2 => [p[0] - off[0], p[1] - off[1]]);
    return [...pts.slice(1).map((p, i) => [pts[i], p] as [P2, P2]), ...(c.closed && pts.length > 2 ? [[pts.at(-1)!, pts[0]] as [P2, P2]] : [])];
  });
  return (G.tops[which] = { solid: of("visible"), under: of("hidden") });
}

/** The posts and beams plan: the post grid and the beam lines as running sizes from the set-out corner. */
export function pergolaSupportPlan(P: PergolaInfo, scale: number, view: string, bubble: string) {
  const G = P.pergola, f = P.frame, { solid, under } = fromAbove(P, "posts");
  const cols = uniq(G.posts.map((x) => mid(x.box, 0))), lines = uniq([...G.posts.map((x) => mid(x.box, 1)), ...G.carriers.map((x) => mid(x.box, 1))]);
  const pad = 2.5 * scale, grid: [P2, P2][] = [];
  for (const x of cols) {
    const on = G.posts.filter((q) => Math.abs(mid(q.box, 0) - x) < 0.05).map((q) => mid(q.box, 1));
    grid.push([[x, Math.max(f[1], Math.min(...on) - pad)], [x, Math.min(f[3], Math.max(...on) + pad)]]);
  }
  for (const y of lines) {
    const on = G.carriers.filter((q) => Math.abs(mid(q.box, 1) - y) < 0.05);
    grid.push(on.length ? [[Math.min(...on.map((q) => q.box[0])), y], [Math.max(...on.map((q) => q.box[2])), y]] : [[f[0], y], [f[2], y]]);
  }
  const running: Running[] = [
    { side: sideOf(0), from: P.corner[0], to: [...cols, farOf(P, 0)], id: "cols" },
    { side: sideOf(1), from: P.corner[1], to: [...lines, farOf(P, 1)], id: "rows" },
  ];
  // along the top: how far the beams run past the frame, when they do
  const lo = Math.min(...G.carriers.map((x) => x.box[0])), hi = Math.max(...G.carriers.map((x) => x.box[2]));
  const st = uniq([lo, f[0], f[2], hi], 0.5), dims: DimSpec[] = [];
  if (st.length > 2) {
    const keyFn = (p: number, q: number) => key(`${P.tag}-posts`, "x", p, q);
    const foot = (x: number) => (x < f[0] - 0.05 || x > f[2] + 0.05 ? undefined : edgeAt(P.outline, x, "above"));
    dims.push({ side: "above", stations: st, feet: st.map(foot), keys: [], keyFn, total: hi - lo, tier: 0 }, { side: "above", stations: [lo, hi], feet: [foot(lo), foot(hi)], keys: [keyFn(lo, hi)], overall: true, total: hi - lo, tier: 1 });
  }
  const n = G.posts.length;
  return planView(P, scale, {
    view, bubble, title: `${P.tag} POSTS AND BEAMS PLAN`, solid, under, centres: [...ring(P.outline), ...grid], dims, running, marks: [...G.carriers, ...G.braces, ...G.posts],
    sub: `${cols.length * G.rows.filter((q) => q.posts.length).length === n ? `${cols.length} x ${G.rows.filter((q) => q.posts.length).length} GRID, ` : ""}${n} POSTS${G.braces.length ? `, ${G.braces.length} KNEE BRACES UNDER THE BEAMS (DASHED)` : ""}; THE RAFTERS ARE NOT DRAWN`,
  });
}

/** The rafter plan: the whole pergola from above, the rafters' centres as running sizes, the overhangs, the overall sizes. */
export function pergolaRafterPlan(P: PergolaInfo, scale: number, view: string, bubble: string) {
  const G = P.pergola, f = P.frame, { solid, under } = fromAbove(P, "all");
  const centres = uniq(G.rafters.map((x) => mid(x.box, 0)));
  const over = [...G.rafters, ...G.battens];
  const dims: DimSpec[] = [];
  for (const i of [0, 1] as const) {
    const side = i === 0 ? ("above" as const) : ("left" as const), lo = Math.min(f[i], ...over.map((x) => x.box[i])), hi = Math.max(f[i + 2], ...over.map((x) => x.box[i + 2]));
    const st = uniq([lo, f[i], f[i + 2], hi], 0.5), keyFn = (p: number, q: number) => key(`${P.tag}-rafters`, i === 0 ? "x" : "y", p, q);
    const foot = (v: number) => (v < f[i] - 0.05 || v > f[i + 2] + 0.05 ? undefined : edgeAt(P.outline, v, side));
    if (st.length > 2) dims.push({ side, stations: st, feet: st.map(foot), keys: [], keyFn, total: hi - lo, tier: 0 });
    dims.push({ side, stations: [lo, hi], feet: [foot(lo), foot(hi)], keys: [keyFn(lo, hi)], overall: true, total: hi - lo, tier: st.length > 2 ? 1 : 0 });
  }
  const running: Running[] = [{ side: sideOf(0), from: P.corner[0], to: [...centres, farOf(P, 0)], id: "rafters" }];
  return planView(P, scale, {
    view, bubble, title: `${P.tag} RAFTER PLAN`, solid, under, centres: ring(P.outline), dims, running, marks: [...G.rafters, ...G.battens, ...P.members.filter((x) => x.layer === "upper" && !G.rafters.includes(x))],
    sub: `${G.rafters.length} RAFTERS${G.battens.length ? `, ${G.battens.length} BATTENS OVER THEM` : ""}; WHAT IS UNDER THEM IS DASHED`,
  });
}

/* ---------------- elevations ---------------- */

const dirOf = (P: PergolaInfo, which: "A" | "B"): ViewDir => (which === "A" ? { f: P.up, right: P.right, up: [0, 0, 1] } : { f: [-P.right[0], -P.right[1], 0], right: P.up, up: [0, 0, 1] });
/** How far along a view's width the plan's zero is. */
const offOf = (P: PergolaInfo, which: "A" | "B") => dot(P.zero, which === "A" ? P.right : P.up);

/** The whole pergola seen from the bottom of the plans (A) or from their right-hand end (B), on the ground's line. */
function elevationLines(P: PergolaInfo, which: "A" | "B"): ViewLines {
  const G = P.pergola;
  G.elev ??= {};
  const kept = G.elev[which];
  if (kept) return kept;
  const hl = drawView(P.members.map((x) => partEdges(P.built.parts[x.index].polys, x.index)), dirOf(P, which), { hidden: false }), off = offOf(P, which);
  const chains = hl.chains.map((c) => ({ ...c, pts: c.pts.map((p): P2 => [p[0] - off, p[1]]) }));
  const h0 = hl.min[0] - off, h1 = hl.max[0] - off;
  return (G.elev[which] = { ...hl, chains: [...chains, { pts: [[h0, 0], [h1, 0]], kind: "visible", part: P.members[0].index }], arcs: [], hatches: [], min: [h0, 0], max: [h1, hl.max[1]] });
}
/** A part's box as an elevation has it. */
function elevBox(P: PergolaInfo, which: "A" | "B", i: number): Box {
  const d = dirOf(P, which).right, off = offOf(P, which);
  let u0 = Infinity, u1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const poly of P.built.parts[i].polys) for (const v of poly.v) {
    const u = dot(v, d) - off;
    u0 = Math.min(u0, u);
    u1 = Math.max(u1, u);
    z0 = Math.min(z0, v[2]);
    z1 = Math.max(z1, v[2]);
  }
  return [u0, z0, u1, z1];
}

/** The levels of one row of supports above the ground, and the top of what is over it. */
export function rowLevels(P: PergolaInfo, row: PergolaRow): { v: number; what: string }[] {
  const G = P.pergola, out: { v: number; what: string }[] = [], name = row.carrier.name.toUpperCase();
  const top = row.posts.length ? Math.max(...row.posts.map((x) => x.z1)) : null;
  if (top !== null) out.push({ v: top, what: "TOP OF POSTS" });
  if (top === null || Math.abs(row.carrier.z0 - top) > 0.05) out.push({ v: row.carrier.z0, what: `UNDERSIDE OF ${name}` });
  out.push({ v: row.carrier.z1, what: `TOP OF ${name}` });
  out.push({ v: Math.max(...G.rafters.map((x) => x.z1)), what: G.pitch ? "HIGHEST POINT OF THE RAFTERS" : "TOP OF RAFTERS" });
  if (G.battens.length) out.push({ v: Math.max(...G.battens.map((x) => x.z1)), what: G.pitch ? "HIGHEST POINT OF THE BATTENS" : "TOP OF BATTENS" });
  // (two things at one height are one level)
  const merged: { v: number; what: string }[] = [];
  for (const l of out.sort((p, q) => p.v - q.v)) {
    const same = merged.find((q) => Math.abs(q.v - l.v) < 0.05);
    if (same) same.what = `${same.what} AND ${l.what.replace(/^TOP OF /, "")}`;
    else merged.push({ ...l });
  }
  return merged;
}

export function pergolaElevation(P: PergolaInfo, which: "A" | "B", scale: number, view: string): Block {
  const G = P.pergola, k = 1 / scale, lines = elevationLines(P, which), frame = `${P.tag}-E${which}`;
  const row = which === "A" ? G.rows[0] : G.rows.at(-1)!;
  // along the bottom: A from end to end of the beams to each post's centre; B from end to end of the rafters to each row
  const ext = (ms: PMember[], i: number): [number, number] => [Math.min(...ms.map((x) => x.box[i])), Math.max(...ms.map((x) => x.box[i + 2]))];
  const ends = which === "A" ? ext(G.carriers, 0) : ext(G.rafters, 1);
  const inner = which === "A" ? uniq(G.posts.map((x) => mid(x.box, 0))) : G.rows.map((q) => q.at);
  const st = uniq([ends[0], ...inner.filter((x) => x > ends[0] + 0.05 && x < ends[1] - 0.05), ends[1]]);
  const dims: DimSpec[] = [{ side: "below", stations: st, feet: st.map(() => 0), keys: [], keyFn: (p, q) => key(frame, "h", p, q), total: ends[1] - ends[0], tier: 0 }];
  const lv = rowLevels(P, row).filter((l) => (footAt(lines, "right", l.v) ?? cornerAt(lines, "right", l.v)) !== null);
  // (B, with a fall: the first row's heights up the left, the last row's as the levels on the right)
  const first = which === "B" && G.rows.length > 1 && Math.abs(G.pitch) > 1e-6 ? uniq([0, ...rowLevels(P, G.rows[0]).slice(0, -1 - Number(G.battens.length > 0)).map((l) => l.v)]).filter((z) => footAt(lines, "left", z) !== null) : [];
  if (first.length > 1) dims.push({ side: "left", stations: first, keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 });
  // (B, fixed to a wall: the wall's face, where the ledger is against it)
  const face = which === "B" && P.words.wall && G.rows[0].ledger ? G.rows[0].carrier.box[1] : null;
  const draw = (pl: Placement): Prim[] => [...inner, ...(face === null ? [] : [face])].map((x) => ({ t: "line" as const, a: toPage(pl, [x, 0]), b: toPage(pl, [x, lines.max[1] + 2.5 * scale]), w: W.thin, dash: DASH.centre, layer: "CENTRE" as const, view }));
  const title = `ELEVATION ${which}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, scale, dims, kind: "ga", title, draw };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  b.dims.push(...levelsRight(b, occ, pl, vm.box[2], lv, (p, q) => key(frame, "lvl", p, q), `${view}.levels`, { name: "GROUND", footOf: (z) => toPage(pl, [Math.abs(z) < 0.05 ? lines.max[0] : (footAt(lines, "right", z) ?? cornerAt(lines, "right", z) ?? lines.max[0]), z])[0] }));
  const pageBox = (q: Box): Box => { const p0 = toPage(pl, [q[0], q[1]]), p1 = toPage(pl, [q[2], q[3]]); return [p0[0], p0[1], p1[0], p1[1]]; };
  markAll(b, occ, view, P.members.map((x) => ({ mark: x.mark, rect: pageBox(elevBox(P, which, x.index)), angled: x.way === -1 })), [mid(vm.box, 0), mid(vm.box, 1)], 1);
  const n = G.rows.indexOf(row) + 1;
  const fall = Math.abs(G.pitch) > 1e-6 ? `THE RAFTERS ${G.pitch > 0 ? "RISE" : "FALL"} ${deg(Math.abs(G.pitch))} FROM ROW 1 TO ROW ${G.rows.length}` : "THE RAFTERS ARE LEVEL";
  const sub = which === "A"
    ? `SEEN FROM THE BOTTOM OF THE PLANS${P.words.wall ? " (THE WALL'S SIDE, THE WALL NOT DRAWN)" : ""}, ALONG THE RAFTERS. THE LEVELS ARE ROW ${n}'S (THE NEAREST). ${fall}.`
    : `SEEN FROM THE RIGHT-HAND END OF THE PLANS, ALONG THE BEAMS: ROW 1 IS ON THE LEFT. THE LEVELS ARE ROW ${n}'S${first.length > 1 ? "; ROW 1'S HEIGHTS ARE UP THE LEFT" : ""}. ${fall}.`;
  titleUnder(b, vm, which, title, scale, undefined, wrap(`${sub}${face === null ? "" : " THE CHAIN LINE AT THE LEDGER IS THE FACE OF THE WALL IT IS FIXED TO (THE WALL IS NOT DRAWN)."}`, TH.note, Math.min(150, Math.max(110, vm.box[2] - vm.box[0] - 10))).join("\n"));
  P.views[view] = stations(lines, { across: st, up: [0, ...lv.map((l) => l.v), ...first] });
  return b;
}

/* ---------------- joints at a larger scale ---------------- */

/** A rafter's seats: the level faces of its solid that sit on something, each as where it is on the plans and how high,
 *  and the height of the plumb heel cut that meets it (0 when the seat is the whole underside of a level rafter). */
type Seat = { y0: number; y1: number; z: number; heel: number };
function seatsOf(P: PergolaInfo, rafter: PMember): Seat[] {
  const out: Seat[] = [], polys = P.built.parts[rafter.index].polys;
  const upright = polys.filter((q) => Math.abs(q.p.n[2]) < 1e-6 && Math.abs(dot(q.p.n, P.up)) > 0.999999);
  for (const poly of polys) {
    if (poly.p.n[2] > -0.999999) continue;
    const ys = poly.v.map((v) => dot(v, P.up) - dot(P.zero, P.up)), z = poly.v[0][2];
    const heels = upright.filter((h) => Math.abs(Math.max(...h.v.map((v) => v[2])) - z) < 0.06 && h.v.some((v) => poly.v.some((w) => Math.hypot(v[0] - w[0], v[1] - w[1], v[2] - w[2]) < 0.06)));
    out.push({ y0: Math.min(...ys), y1: Math.max(...ys), z, heel: heels.length ? Math.max(...heels.map((h) => z - Math.min(...h.v.map((v) => v[2])))) : 0 });
  }
  return out;
}

type Joint = { row: PergolaRow; rows: number[]; lines: ViewLines; clip: [number, number, number, number]; post: PMember | null; rafter: PMember | null; batten: PMember | null; seat: Seat | null; also: PMember[] };
/** The joint at a row of supports, seen as elevation B has it: its last post, its beam, the rafter nearest the viewer. */
function jointAt(P: PergolaInfo, row: PergolaRow): Joint {
  const G = P.pergola, c = row.carrier;
  const post = [...row.posts].sort((p, q) => q.box[2] - p.box[2])[0] ?? null;
  const over = G.rafters.filter((x) => overlap(x.box, c.box, 0) > 0.05 && overlap(x.box, c.box, 1) > 0.05).sort((p, q) => q.box[2] - p.box[2]);
  // (the rafter that crosses the post when one does, so a housed post's cut round it shows; else the last one)
  const rafter = (post ? over.find((x) => overlap(x.box, post.box, 0) > 0.05) : undefined) ?? over[0] ?? null;
  const y0 = Math.min(c.box[1], post?.box[1] ?? Infinity) - 240, y1 = Math.max(c.box[3], post?.box[3] ?? -Infinity) + 240;
  const batten = rafter ? (G.battens.filter((x) => x.box[3] > y0 && x.box[1] < y1 && overlap(x.box, rafter.box, 0) > 0.05)[0] ?? null) : null;
  const shown = [post, c, rafter, ...G.battens.filter((x) => rafter && x.box[3] > y0 - 100 && x.box[1] < y1 + 100)].filter((x): x is PMember => !!x);
  const hl = drawView(shown.map((x) => partEdges(P.built.parts[x.index].polys, x.index)), dirOf(P, "B")), off = offOf(P, "B");
  const lines: ViewLines = { ...hl, chains: hl.chains.map((ch) => ({ ...ch, pts: ch.pts.map((p): P2 => [p[0] - off, p[1]]) })), arcs: [], hatches: [], min: [hl.min[0] - off, hl.min[1]], max: [hl.max[0] - off, hl.max[1]] };
  const inY = clipLines(lines, [y0, -1e9, y1, 1e9]).chains.flatMap((ch) => ch.pts.map((p) => p[1]));
  const clip: [number, number, number, number] = [y0, c.z0 - 230, y1, Math.max(...inY, c.z1) + 50];
  const seat = rafter ? (seatsOf(P, rafter).find((s) => Math.abs(s.z - c.z1) < 0.06 && s.y1 > c.box[1] - 0.05 && s.y0 < c.box[3] + 0.05) ?? null) : null;
  return { row, rows: [G.rows.indexOf(row) + 1], lines, clip, post, rafter, batten, seat, also: [] };
}
/** A joint's linework as a shape, wherever it is: two rows whose joints are the same shape are drawn once. */
const shapeOf = (J: Joint) => JSON.stringify(clipLines(J.lines, J.clip).chains.map((ch) => [ch.kind, ...ch.pts.map((p) => [r1(p[0] - J.row.carrier.box[1]), r1(p[1] - J.row.carrier.z1)])]).map((x) => JSON.stringify(x)).sort());

/** Each different joint of a rafter over a row's beam, in row order. */
export function pergolaJoints(P: PergolaInfo): Joint[] {
  const out: (Joint & { shape: string })[] = [];
  for (const row of P.pergola.rows) {
    const J = jointAt(P, row), shape = shapeOf(J), same = out.find((q) => q.shape === shape);
    // (the rows drawn as one: their own posts, beams and rafters are named with the ones drawn)
    if (same) (same.rows.push(...J.rows), same.also.push(...[J.post, J.row.carrier, J.rafter].filter((x): x is PMember => !!x)));
    else out.push({ ...J, shape });
  }
  return out;
}

export function jointView(P: PergolaInfo, J: Joint, scale: number, view: string, bubble: string): Block {
  const G = P.pergola, k = 1 / scale, { lines, clip, post, rafter, batten, seat } = J, c = J.row.carrier, frame = `${P.tag}-J${J.rows[0]}`;
  const seen = clipLines(lines, clip), has = (side: "below" | "left" | "right" | "above", s: number) => footAt(seen, side, s) !== null;
  const dims: DimSpec[] = [];
  // along the bottom: the post's and the beam's faces (so how far the beam is let in to the post); then the seat
  // (and the rafter's end, where it is in the view: how far it runs past them)
  const faces = uniq([c.box[1], c.box[3], ...(post ? [post.box[1], post.box[3]] : []), ...(rafter ? [rafter.box[1], rafter.box[3]].filter((y) => y > clip[0] + 20 && y < clip[2] - 20) : [])]).filter((y) => has("below", y));
  if (faces.length > 1) dims.push({ side: "below", stations: faces, keys: [], keyFn: (p, q) => key(frame, "y", p, q), partial: true, tier: 0 });
  // (a seat cut in the rafter: a level face that lies on the beam, not the whole underside of a level rafter)
  const seated = seat && seat.y1 - seat.y0 > 0.5 && seat.y0 > c.box[1] - 0.06 && seat.y1 < c.box[3] + 0.06 && (seat.heel > 0.05 || Math.abs(seat.y0 - c.box[1]) > 0.05 || Math.abs(seat.y1 - c.box[3]) > 0.05) ? seat : null;
  // (sized of its own only where it is not the whole top of the beam, which is sized already)
  const partSeat = !!seated && (Math.abs(seated.y0 - c.box[1]) > 0.05 || Math.abs(seated.y1 - c.box[3]) > 0.05);
  if (seated && partSeat) dims.push({ side: "below", stations: [seated.y0, seated.y1], feet: [seated.z, seated.z], keys: [], keyFn: (p, q) => key(frame, "seat", p, q), partial: true, tier: 1 });
  // up the left: the beam's underside and top, and the post's top where it is not one of them
  // (and a level rafter's depth over them)
  const zs = uniq([c.z0, c.z1, ...(post ? [post.z1] : []), ...(rafter && Math.abs(G.pitch) < 1e-6 ? [rafter.z0, rafter.z1] : [])]).filter((z) => has("left", z));
  if (zs.length > 1) dims.push({ side: "left", stations: zs, keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 });
  const what = J.row.ledger ? "LEDGER" : "BEAM", title = `RAFTER OVER ${what}, ROW${J.rows.length > 1 ? "S" : ""} ${words(J.rows.map(String))}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  // each member named once with its size and mark, in a column on the right, each beside what it names (so no two
  // leaders cross); the housing and the seat said in words
  const x = vm.box[2] + 6;
  const say = (at: P2, s: string) => {
    const tip = toPage(pl, [Math.min(Math.max(at[0], clip[0] + 12), clip[2] - 12), Math.min(Math.max(at[1], clip[1] + 12), clip[3] - 12)]);
    note(b, occ, tip, s, view, [0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6].map((n) => [x, tip[1] + n * 4.2] as P2));
  };
  const sized = (m: PMember) => {
    const pi = P.parts[m.index], marks = [...new Set([m, ...J.also.filter((x) => x.layer === m.layer && x.way === m.way)].map((x) => x.mark))].sort((p, q) => p - q);
    return `${marks.length > 1 ? m.name.toUpperCase() : pi.label} ${mm(pi.W)} x ${mm(pi.T)}, MARK${marks.length > 1 ? "S" : ""} ${words(marks.map(String))}`;
  };
  if (batten) say([mid(batten.box, 1), (batten.z0 + batten.z1) / 2], sized(batten));
  if (rafter) {
    const at = clip[2] - 70, zr = lineAt(lines, rafter.index, at);
    say([at, zr ?? c.z1 + 40], `${sized(rafter)}${Math.abs(G.pitch) > 1e-6 ? `\n${G.pitch > 0 ? "RISING" : "FALLING"} ${deg(Math.abs(G.pitch))} TO THE RIGHT` : ""}`);
  }
  if (seated) say([seated.y1 - Math.min(10, (seated.y1 - seated.y0) / 2), seated.z], `SEAT ${mm(seated.y1 - seated.y0)} LEVEL ON THE ${what}${seated.heel > 0.05 ? `, HEEL ${mm(seated.heel)} PLUMB` : ""}${Math.abs(G.pitch) > 1e-6 ? `\n(SEAT CUT ${deg(Math.abs(G.pitch))} TO THE RAFTER'S EDGE)` : ""}`);
  say([c.box[3] - Math.min(15, (c.box[3] - c.box[1]) / 2), (c.z0 + c.z1) / 2], sized(c));
  const let_in = post ? overlap(post.box, c.box, 1) : 0, high = post ? Math.min(post.z1, c.z1) - c.z0 : 0;
  const housed = !!post && let_in > 0.5 && high > 0.5;
  if (post) say([post.box[3] - Math.min(15, (post.box[3] - post.box[1]) / 2), c.z0 - 120], `${sized(post)}${housed ? `\nHOUSED ${mm(let_in)} DEEP x ${mm(high)} HIGH FOR THE ${what}` : `\nTHE ${what} SITS ON ITS TOP`}`);
  titleUnder(b, vm, bubble, title, scale, undefined, "SEEN AS ELEVATION B HAS IT");
  P.views[view] = stations(lines, { across: [...faces, ...(seated && partSeat ? [seated.y0, seated.y1] : [])], up: zs });
  if (housed) G.said.push({ view, mark: post!.mark, what: "housing", values: [let_in, high] });
  if (seated && rafter) G.said.push({ view, mark: rafter.mark, what: "seat", values: [seated.y1 - seated.y0] });
  return b;
}
/** The height of the middle of a part's lines at a place across a view (for pointing at a sloping member). */
function lineAt(lines: ViewLines, part: number, u: number): number | null {
  const zs: number[] = [];
  for (const ch of lines.chains) {
    if (ch.part !== part || ch.kind === "hidden") continue;
    for (let i = 0; i + 1 < ch.pts.length; i++) {
      const a = ch.pts[i], c = ch.pts[i + 1];
      if (Math.abs(a[0] - c[0]) < 1e-6 || (a[0] - u) * (c[0] - u) > 0) continue;
      zs.push(a[1] + ((c[1] - a[1]) * (u - a[0])) / (c[0] - a[0]));
    }
  }
  return zs.length > 1 ? (Math.min(...zs) + Math.max(...zs)) / 2 : null;
}

type BraceJoint = { brace: PMember; post: PMember; beam: PMember; count: number; lines: ViewLines; box: Box; clip: [number, number, number, number]; angle: number; inset: number };
/** Each different knee brace between its post and its beam, seen as elevation A has it. */
export function pergolaBraces(P: PergolaInfo): BraceJoint[] {
  const G = P.pergola, out: (BraceJoint & { shape: string })[] = [];
  for (const brace of [...G.braces].sort((p, q) => p.box[1] - q.box[1] || p.box[0] - q.box[0])) {
    const beam = G.carriers.find((x) => overlap(x.box, brace.box, 0) > 0.05 && overlap(x.box, brace.box, 1) > 0.05);
    const post = G.posts.find((x) => overlap(x.box, brace.box, 1) > 0.05 && (Math.abs(x.box[2] - brace.box[0]) < 0.06 || Math.abs(x.box[0] - brace.box[2]) < 0.06));
    if (!beam || !post) continue;
    const box = elevBox(P, "A", brace.index), toRight = brace.box[0] > post.box[0];
    const bp = P.built.parts[brace.index], g = applyDir(bp.frame, bp.grain === "x" ? [1, 0, 0] : bp.grain === "y" ? [0, 1, 0] : [0, 0, 1]);
    const angle = Math.atan2(Math.abs(g[2]), Math.abs(dot(g, P.right))) / RAD;
    const pi = P.parts[brace.index], shape = JSON.stringify([r1(box[2] - box[0]), r1(box[3] - box[1]), r1(pi.W), r1(pi.T), r1(angle), toRight, r1(beam.z0 - box[3])]);
    const same = out.find((q) => q.shape === shape);
    if (same) { same.count++; continue; }
    const shown = [post, beam, brace];
    const hl = drawView(shown.map((x) => partEdges(P.built.parts[x.index].polys, x.index)), dirOf(P, "A")), off = offOf(P, "A");
    const lines: ViewLines = { ...hl, chains: hl.chains.map((ch) => ({ ...ch, pts: ch.pts.map((p): P2 => [p[0] - off, p[1]]) })), arcs: [], hatches: [], min: [hl.min[0] - off, hl.min[1]], max: [hl.max[0] - off, hl.max[1]] };
    const clip: [number, number, number, number] = [Math.min(post.box[0], box[0]) - 90, box[1] - 170, Math.max(post.box[2], box[2]) + 150, beam.z1 + 50];
    out.push({ brace, post, beam, count: 1, lines, box, clip, angle, inset: brace.box[1] - beam.box[1], shape });
  }
  // (a brace and its mirror image are drawn once, as the first is)
  const merged: BraceJoint[] = [];
  for (const q of out) {
    const key2 = JSON.stringify((JSON.parse(q.shape) as unknown[]).filter((_, i) => i !== 5)), same = merged.find((x) => (x as BraceJoint & { k?: string }).k === key2);
    if (same) same.count += q.count;
    else merged.push(Object.assign(q, { k: key2 }));
  }
  return merged;
}

export function braceView(P: PergolaInfo, J: BraceJoint, scale: number, view: string, bubble: string): Block {
  const k = 1 / scale, { lines, clip, box, brace, post, beam } = J, frame = `${P.tag}-K${brace.mark}`, toRight = brace.box[0] > post.box[0];
  // its reach along the beam from the post's face, and down the post from the beam's underside
  const dims: DimSpec[] = [
    { side: "below", stations: [box[0], box[2]], feet: toRight ? [box[1], box[3]] : [box[3], box[1]], keys: [], keyFn: (p, q) => key(frame, "h", p, q), partial: true, tier: 0 },
    { side: toRight ? "right" : "left", stations: [box[1], box[3]], feet: toRight ? [box[0], box[2]] : [box[2], box[0]], keys: [], keyFn: (p, q) => key(frame, "z", p, q), partial: true, tier: 0 },
  ];
  const title = `KNEE BRACE, MARK ${brace.mark}, ${J.count} ${J.count === 1 ? "PLACE" : "PLACES"}`;
  const v: ViewBuild = { id: view, lines, min: lines.min, max: lines.max, clip, scale, dims, kind: "detail", title };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, view };
  const pi = P.parts[brace.index], tip = toPage(pl, [mid(box, 0), mid(box, 1)]);
  // (named beside the view, past its sizes, level with the brace)
  const x = toRight ? b.box[2] + 5 : b.box[0] - 5;
  note(b, occ, tip, `${pi.label} ${mm(pi.W)} x ${mm(pi.T)}, ${mm(pi.L)} LONG, MARK ${brace.mark}\n${deg(J.angle)} TO THE BEAM, ${deg(90 - J.angle)} TO THE POST`, view, [0, 1, -1, 2, -2, 3, -3, 4, -4].map((n) => [x, tip[1] + n * 4.2] as P2));
  const sized = (m: PMember) => { const q = P.parts[m.index]; return `${q.label} ${mm(q.W)} x ${mm(q.T)}, MARK ${m.mark}`; };
  const beamTip = toPage(pl, [toRight ? clip[2] - 40 : clip[0] + 40, (beam.z0 + beam.z1) / 2]), postTip = toPage(pl, [mid(post.box, 0), clip[1] + 50]);
  note(b, occ, beamTip, sized(beam), view, [0, 1, -1, 2, -2, 3, -3].map((n) => [x, beamTip[1] + n * 4.2] as P2));
  note(b, occ, postTip, sized(post), view, [0, 1, -1, 2, -2, 3, -3].map((n) => [x, postTip[1] + n * 4.2] as P2));
  titleUnder(b, vm, bubble, title, scale, undefined, wrap(`SEEN AS ELEVATION A HAS IT${J.count > 1 ? "; THE OTHERS ARE THE SAME, OR ITS MIRROR IMAGE" : ""}. ITS FACE IS SET IN ${mm(J.inset)} FROM THE BEAM'S FACE NEAREST THE BOTTOM OF THE PLANS.`, TH.note, 96).join("\n"));
  P.views[view] = stations(lines, { across: [box[0], box[2]], up: [box[1], box[3]] });
  P.pergola.said.push({ view, mark: brace.mark, what: "brace", values: [box[2] - box[0], box[3] - box[1], J.angle] });
  return b;
}

/* ---------------- a member laid flat ---------------- */

/** A member's outline laid flat, seen from the side that shows its cuts as steps in its outline. */
export function pergolaFlat(P: PergolaInfo, ms: PMember[]): PergolaFlat {
  const G = P.pergola;
  G.flats ??= new Map();
  const kept = G.flats.get(ms[0].mark);
  if (kept) return kept;
  const { index, lines, L, D, face, seen } = layFlat(P.parts, [ms[0].index], 0.5, "notch");
  const segs = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => [...c.pts.slice(1).map((p, i) => [c.pts[i], p] as [P2, P2]), ...(c.closed && c.pts.length > 2 ? [[c.pts.at(-1)!, c.pts[0]] as [P2, P2]] : [])]);
  const pts = segs.flat();
  const one = pts.filter((p, i) => pts.findIndex((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) < 0.05) === i);
  // what is left of each long edge: the stretches of the outline that lie along it, joined where they meet
  const along = (v: number): [number, number][] => {
    const spans = segs.filter(([p, q]) => Math.abs(p[1] - v) < 0.05 && Math.abs(q[1] - v) < 0.05).map(([p, q]): [number, number] => [Math.min(p[0], q[0]), Math.max(p[0], q[0])]).sort((p, q) => p[0] - q[0]);
    const out: [number, number][] = [];
    for (const sp of spans) {
      const last = out.at(-1);
      if (last && sp[0] <= last[1] + 0.05) last[1] = Math.max(last[1], sp[1]);
      else out.push([sp[0], sp[1]]);
    }
    return out;
  };
  const topOn = along(D), underOn = along(0);
  const top = uniq(topOn.flat()), under = uniq(underOn.flat());
  const inner = one.filter((p) => p[1] > 0.05 && p[1] < D - 0.05 && p[0] > 0.05 && p[0] < L - 0.05);
  // each end's cut: one straight line from edge to edge, at the angle it makes with them (90 when square); an end that
  // is stepped (a housing at the end of a post) is square with a notch in it
  const joined = (p: P2, q: P2) => segs.some(([a, c]) => (Math.hypot(a[0] - p[0], a[1] - p[1]) < 0.06 && Math.hypot(c[0] - q[0], c[1] - q[1]) < 0.06) || (Math.hypot(a[0] - q[0], a[1] - q[1]) < 0.06 && Math.hypot(c[0] - p[0], c[1] - p[1]) < 0.06));
  const end = (t: number | undefined, u: number | undefined) => (t === undefined || u === undefined || Math.abs(t - u) < 0.05 || !joined([t, D], [u, 0]) ? 90 : Math.atan2(D, Math.abs(t - u)) / RAD);
  const ends: [number, number] = [end(top[0], under[0]), end(top.at(-1), under.at(-1))];
  // the notches: where a long edge is cut away (between two stretches of it, or at an end that is not one straight cut)
  const notches: PergolaFlat["notches"] = [];
  for (const [edge, v, on] of [["under", 0, underOn], ["top", D, topOn]] as const) {
    const gaps: [number, number][] = [];
    if (on.length && on[0][0] > 0.05 && ends[0] === 90) gaps.push([0, on[0][0]]);
    for (let i = 0; i + 1 < on.length; i++) gaps.push([on[i][1], on[i + 1][0]]);
    if (on.length && on.at(-1)![1] < L - 0.05 && ends[1] === 90) gaps.push([on.at(-1)![1], L]);
    for (const [a, c] of gaps) {
      const within = one.filter((p) => p[0] > a - 0.06 && p[0] < c + 0.06 && Math.abs(p[1] - v) > 0.05 && Math.abs(p[1] - v) < D - 0.05);
      if (within.length) notches.push({ edge, u0: a, u1: c, deep: Math.max(...within.map((p) => Math.abs(p[1] - v))), long: c - a });
    }
  }
  const square = one.length === 4 && !notches.length && ends[0] === 90 && ends[1] === 90;
  const got: PergolaFlat = { index, lines, L, D, face, seen, top, under, inner, square, ends, notches };
  G.flats.set(ms[0].mark, got);
  return got;
}
const notchesOf = (F: PergolaFlat) => F.notches;
/** Whether a member laid flat has a line in it that runs at an angle and is not one of its two end cuts. */
const sloped = (F: PergolaFlat) => F.lines.chains.some((c) => c.kind === "visible" && c.pts.some((p, i) => i > 0 && Math.abs(p[0] - c.pts[i - 1][0]) > 0.05 && Math.abs(p[1] - c.pts[i - 1][1]) > 0.05 && Math.abs(p[1] - c.pts[i - 1][1]) < F.D - 0.1));
/** A member's cuts in a few words, for the cutting list. */
function endWords(P: PergolaInfo, index: number): string {
  const m = P.members[index], F = pergolaFlat(P, P.members.filter((x) => x.mark === m.mark));
  if (F.square) return "SQUARE";
  const n = notchesOf(F), ends = F.ends.every((a) => a === 90) ? "" : Math.abs(F.ends[0] - F.ends[1]) < 0.05 ? `BOTH ENDS ${deg(F.ends[0])} TO THE EDGE` : `ENDS ${F.ends.map((a) => (a === 90 ? "SQUARE" : deg(a))).join(" AND ")} TO THE EDGE`;
  const cuts = !n.length ? "" : m.layer === "post" ? `HOUSED AT ITS TOP${sloped(F) ? " AND CUT UNDER A RAFTER" : ""}` : m.layer === "upper" ? `${n.length} ${n.length === 1 ? "BIRDSMOUTH" : "BIRDSMOUTHS"}` : `${n.length} ${n.length === 1 ? "NOTCH" : "NOTCHES"}`;
  return [ends, cuts].filter(Boolean).join(", ") || "CUT TO THE SHAPE DRAWN";
}

/** One view of a member cut to a shape (or a rafter with battens to set out): its outline laid flat, every cut placed. */
export function memberView(P: PergolaInfo, ms: PMember[], scale: number, view: string, bubble: string): Block {
  const G = P.pergola, m = ms[0], F = pergolaFlat(P, ms), { lines, L, D } = F, k = 1 / scale, frame = `${P.tag}-${m.mark}`, pi = P.parts[F.index];
  const pts = lines.chains.filter((c) => c.kind === "visible").flatMap((c) => c.pts);
  const footOf = (u: number, low: boolean) => { const vs = pts.filter((p) => Math.abs(p[0] - u) < 0.05).map((p) => p[1]); return vs.length ? (low ? Math.min(...vs) : Math.max(...vs)) : low ? 0 : D; };
  const notches = notchesOf(F);
  // the battens over a rafter: each one's middle along the rafter's top edge
  const here = m.layer === "upper" ? G.battens.filter((x) => overlap(x.box, P.members[F.index].box, 0) > 0.05 && overlap(x.box, P.members[F.index].box, 1) > 0.05) : [];
  const middle = (x: PMember): V3 => { const vs = P.built.parts[x.index].polys.flatMap((q) => q.v); return [0, 1, 2].map((i) => (Math.min(...vs.map((v) => v[i])) + Math.max(...vs.map((v) => v[i]))) / 2) as V3; };
  const centroid = (x: PMember): V3 => { const vs = P.built.parts[x.index].polys.flatMap((q) => q.v), n = vs.length; return [0, 1, 2].map((i) => vs.reduce((t, v) => t + v[i], 0) / n) as V3; };
  void middle;
  const along = uniq(here.map((x) => F.seen(apply(pi.modelToDraw, centroid(x)))[0]));
  // a long member with nothing between its two ends is drawn larger, its plain middle broken out
  const busy = [...F.inner.map((p) => p[0]), ...F.top, ...F.under, ...along];
  const end = Math.max(1.5 * D + 4 * scale, 12 * scale, ...busy.filter((u) => u < L / 2).map((u) => u + 6 * scale), ...busy.filter((u) => u >= L / 2).map((u) => L - u + 6 * scale));
  const brk = !along.length && L > 110 * scale && L > 2 * end + 30 * scale ? { u0: end, u1: L - end, gap: 6 } : undefined;
  const under = uniq([0, ...F.under, L]), topSt = uniq([0, ...F.top, L]);
  const plainTop = F.top.length === 2 && Math.abs(F.top[0]) < 0.05 && Math.abs(F.top[1] - L) < 0.05, plainUnder = F.under.length === 2 && Math.abs(F.under[0]) < 0.05 && Math.abs(F.under[1] - L) < 0.05;
  const dims: DimSpec[] = [];
  // which end of it is at row 1 (the bottom of the plans), for a rafter: the battens are set out from there
  const lowEnd = (() => {
    const vs = P.built.parts[F.index].polys.flatMap((q) => q.v), first = vs.reduce((a, c) => (dot(c, P.up) < dot(a, P.up) ? c : a));
    return F.seen(apply(pi.modelToDraw, first))[0] < L / 2 ? 0 : 1;
  })();
  // (a level rafter drawn here for its battens: where its beams' centre lines are along it, end to end)
  const sat = F.square && m.layer === "upper" ? uniq([0, ...(P.own?.bearings?.(P.members[F.index]) ?? []).map((u) => (lowEnd === 0 ? u : L - u)).filter((u) => u > 0.5 && u < L - 0.5), L]) : [];
  if (!plainUnder) dims.push({ side: "below", stations: under, feet: under.map((u) => footOf(u, true)), keys: [], keyFn: (a, c) => key(frame, "under", a, c), total: L, tier: 0 });
  else if (sat.length > 2) dims.push({ side: "below", stations: sat, feet: sat.map(() => 0), keys: [], keyFn: (a, c) => key(frame, "sat", a, c), total: L, tier: 0 });
  dims.push({ side: "below", stations: [0, L], feet: [footOf(0, true), footOf(L, true)], keys: [key(frame, "a", 0, L)], overall: true, total: L, tier: plainUnder && sat.length < 3 ? 0 : 1 });
  if (!plainTop && !along.length) dims.push({ side: "above", stations: topSt, feet: topSt.map((u) => footOf(u, false)), keys: [], keyFn: (a, c) => key(frame, "top", a, c), total: L, tier: 0 });
  // across it: its depth, and at the end a cut steps in from an edge, how far
  const steps = (lo: boolean) => uniq([0, D, ...notches.filter((n) => (lo ? n.u0 < 0.06 : n.u1 > L - 0.06)).map((n) => (n.edge === "under" ? n.deep : D - n.deep))]);
  const sideSteps = steps(false).length > 2 ? "right" : "left", st = sideSteps === "right" ? steps(false) : steps(true);
  dims.push({ side: sideSteps, stations: st, keys: [], keyFn: (a, c) => key(frame, "b", a, c), total: D, tier: 0 });
  if (st.length > 2) dims.push({ side: sideSteps, stations: [0, D], keys: [key(frame, "b", 0, D)], overall: true, total: D, tier: 1 });
  const marks = [...new Set(ms.map((x) => x.mark))].sort((p, q) => p - q);
  const title = `${pi.label}, ${ms.length} OFF, MARK${marks.length > 1 ? "S" : ""} ${words(marks.map(String))}`;
  const v: ViewBuild = { id: view, lines, min: [0, 0], max: [L, D], scale, dims, kind: "part", title, mark: m.mark, ...(brk ? { brk } : {}) };
  const occ = new Occupied();
  const b = placeView(v, 0, 0, occ);
  const vm = b.views[0];
  const pl: Placement = { ox: vm.ox, oy: vm.oy, k, ...(brk ? { brk } : {}), view };
  if (along.length) {
    const origin: P2 = [lowEnd === 0 ? F.top[0] : F.top.at(-1)!, D];
    b.dims.push(...runningAbove(b, occ, pl, vm.box[3], origin, along.map((u): P2 => [u, D]), "ROW 1 END", (a, c) => key(frame, "bat", Math.abs(a - origin[0]), Math.abs(c - origin[0])), `${view}.battens`));
    G.said.push({ view, mark: m.mark, what: "battens", values: along.map((u) => Math.abs(u - origin[0])).sort((a, c) => a - c) });
  }
  // each end's cut and each different notch said beside it
  const toward = (tip: P2, dx: number, dy: number): P2[] => [8, 12, 18, 26].flatMap((d) => [[tip[0] + dx * d, tip[1] + dy * d], [tip[0] + dx * d * 1.7, tip[1] + dy * d]] as P2[]);
  const lines2: string[] = [];
  F.ends.forEach((a, i) => {
    if (a === 90) return;
    const u = i === 0 ? (F.top[0] + F.under[0]) / 2 : (F.top.at(-1)! + F.under.at(-1)!) / 2, tip = toPage(pl, [u, D / 2]);
    const plumb = m.layer === "upper" && Math.abs(a - (90 - Math.abs(G.pitch))) < 0.05;
    note(b, occ, tip, `${plumb ? "PLUMB CUT" : "CUT"} ${deg(a)}\nTO THE EDGE`, view, i === 0 ? [...toward(tip, -1, 1), ...toward(tip, -1, -1)] : [...toward(tip, 1, 1), ...toward(tip, 1, -1)]);
  });
  const kinds = new Map<string, typeof notches>();
  for (const n of notches) kinds.set(`${n.edge}|${r1(n.long)}|${r1(n.deep)}`, [...(kinds.get(`${n.edge}|${r1(n.long)}|${r1(n.deep)}`) ?? []), n]);
  for (const group of kinds.values()) {
    const n = group[0], what = m.layer === "post" ? "HOUSING" : m.layer === "upper" ? "BIRDSMOUTH" : "NOTCH";
    lines2.push(`${group.length > 1 ? `${group.length} ${what}S, EACH` : what} ${mm(n.long)} ALONG THE ${n.edge === "under" ? "UNDER" : "TOP"} EDGE AND ${mm(n.deep)} DEEP`);
  }
  if (notches.length) G.said.push({ view, mark: m.mark, what: "notches", values: notches.flatMap((n) => [n.u0, n.u1, n.deep]) });
  const sub = [
    `${mm(pi.W)} x ${mm(pi.T)}, ${mm(L)} ${F.ends.every((a) => a === 90) ? "LONG" : "LONG POINT TO LONG POINT"}`,
    ...lines2,
    ...(m.layer === "upper" && Math.abs(G.pitch) > 1e-6 && notches.length ? [`SEAT CUTS ${deg(Math.abs(G.pitch))} TO THE EDGE, HEEL CUTS ${deg(90 - Math.abs(G.pitch))}`] : []),
    ...(m.layer === "post" && notches.length ? ["THE HOUSING IS AT ITS TOP END"] : []),
    ...(m.layer === "post" && sloped(F) ? ["ITS TOP IS ALSO CUT TO THE UNDERSIDE OF THE RAFTER THAT CROSSES IT (THE SLOPING LINE): SEE THE JOINT"] : []),
    ...(along.length ? [`ABOVE: TO THE MIDDLE OF EACH OF THE ${along.length} BATTENS, ALONG ITS TOP EDGE FROM THE END AT ROW 1`] : []),
    ...(plainUnder && sat.length > 2 ? ["BELOW: FROM END TO END, TO THE CENTRE LINE OF EACH BEAM IT SITS ON"] : []),
    ...(brk ? ["ITS PLAIN MIDDLE IS BROKEN OUT OF THE VIEW"] : []),
  ].flatMap((s) => wrap(s, TH.note, 130)).join("\n");
  titleUnder(b, vm, bubble, title, scale, undefined, sub);
  P.views[view] = stations(lines, { across: [0, L, ...under, ...topSt, ...along, ...sat], up: [0, D, ...st] });
  return b;
}

/* ---------------- the pages ---------------- */

/** A pergola's pages. */
export function pergolaPages(P: PergolaInfo, ctx: RoofCtx): Page[] {
  const pages: Page[] = [], G = P.pergola, NAME = P.words.NAME;
  const sheet = (kind: string, extra: Partial<FrameSheet> = {}): FrameSheet => ({ kind: `pergola-${kind}` as FrameSheet["kind"], pergola: P.tag, ...extra });
  const v = (s: string) => `${P.tag}${s}`;
  const rowsSaid = `ROW 1 IS THE LINE OF SUPPORTS AT THE BOTTOM OF THE PLANS${G.rows[0].ledger ? " (THE LEDGER)" : ""}, ROW ${G.rows.length} THE ONE AT THE TOP.`;
  const common = [
    `${NAME} ${P.tag}. THE SET-OUT CORNER IS THE ${cornerWords(P)} CORNER OF THE FRAME ON THE PLANS (THE SMALL CIRCLES MARKED 0): THE OUTSIDE FACE OF THE END RAFTER AND OF ${G.rows[0].ledger ? "THE LEDGER (THE WALL'S FACE)" : "ROW 1'S POSTS OR BEAM"}. EVERY RUNNING SIZE STARTS THERE AND ITS LAST ONE IS THE FRAME'S SIZE THAT WAY, OVER ITS SUPPORTS. ${rowsSaid}${P.words.wall ? ` THE ${P.words.wall} IS ALONG THE BOTTOM OF THE PLANS.` : ""}`,
    "PART MARKS ARE THE 3D MODEL'S PART NUMBERS. FIXINGS, FOOTINGS AND ANY ROOF COVERING ARE NOT DRAWN. MEMBER SIZES AND SPANS ARE AS GIVEN.",
  ];
  const fail = (what: string): never => { throw new FrameError(`${P.tag}'s ${what} doesn't fit on an A3 sheet even at 1:100. Make it as two pergolas.`); };
  const place = (b: Block, own: string[], title: string): { got: Block; notes: string[] } | null => {
    const { notes, block } = ctx.split(own, [], title);
    const got = firstFit(block.length ? [join([b, ...block], true), join([b, ...block], false)] : [b]);
    return got ? { got, notes } : null;
  };
  // ---- the two plans, each at the largest scale it goes at ----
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
    if (missing.length) throw new FrameError(`${P.tag}'s ${what.toLowerCase()} has no room for ${missing.length === 1 ? `mark ${missing[0]}` : `marks ${missing.join(", ")}`} at a scale that fits an A3 sheet. Make it as two pergolas.`);
    if (tight) throw new FrameError(`${P.tag}'s ${what.toLowerCase()} has no room to write a running size at each member at a scale that fits an A3 sheet: they are too close together for its length. Make it as two pergolas.`);
    return fail(what.toLowerCase());
  };
  planPage((sc) => pergolaSupportPlan(P, sc, v("P1"), "1"), [...common, `THE ${words(["POSTS", "BEAMS", ...(G.rows.some((q) => q.ledger) ? ["LEDGER"] : []), ...(G.braces.length ? ["KNEE BRACES"] : [])])}` + " SEEN FROM ABOVE WITH THE RAFTERS TAKEN OFF; WHAT IS UNDER A BEAM IS DASHED. THE THIN CHAIN LINES ARE THE FRAME'S OUTLINE, THE LINES OF POSTS AND THE BEAMS' CENTRE LINES. RUNNING SIZES ALONG THE BOTTOM: TO THE CENTRE OF EACH LINE OF POSTS. UP THE RIGHT-HAND SIDE: TO THE CENTRE OF EACH ROW OF POSTS AND TO EACH BEAM'S CENTRE LINE."], "POSTS AND BEAMS PLAN", v("P1"));
  planPage((sc) => pergolaRafterPlan(P, sc, v("P2"), "2"), [...common, `THE WHOLE PERGOLA SEEN FROM ABOVE; WHAT IS UNDER SOMETHING IS DASHED. RUNNING SIZES ALONG THE BOTTOM: TO THE CENTRE OF EACH RAFTER. THE SIZES ALONG THE TOP AND UP THE LEFT ARE THE FRAME OVER ITS SUPPORTS AND HOW FAR THE RAFTERS${G.battens.length ? " AND BATTENS" : ""} RUN PAST IT, MEASURED LEVEL. A MARK IS ON EVERY MEMBER WHERE FOUR OR FEWER ARE ALIKE, ELSE ON ONE OF THEM: THE REST OF THAT KIND ARE THE SAME.${G.battens.length ? " THE BATTENS ARE SET OUT ALONG A RAFTER'S TOP EDGE: SEE THE RAFTER LAID FLAT." : ""}`], "RAFTER PLAN", v("P2"));

  // ---- the two elevations: on one sheet when they go at 1:25 or larger, else a sheet each ----
  const elevOwn = [...common, "ELEVATION A IS SEEN FROM THE BOTTOM OF THE PLANS AND ELEVATION B FROM THEIR RIGHT-HAND END; WHAT IS BEHIND SOMETHING IS NOT DRAWN. LEVELS ARE ABOVE THE GROUND (THE MODEL'S ZERO, TAKEN AS LEVEL) AND ARE THOSE OF THE ROW OF SUPPORTS SAID UNDER EACH VIEW. THE SIZES ALONG THE BOTTOM ARE BETWEEN POST CENTRES (A) AND BETWEEN ROWS OF SUPPORTS (B), FROM END TO END OF THE BEAMS AND OF THE RAFTERS, MEASURED LEVEL."];
  const levelRows = G.rows.length > 2 || Math.abs(G.pitch) > 1e-6 ? tableBlock(`${P.tag} LEVELS ABOVE THE GROUND`, ["ROW", "FROM THE SET-OUT CORNER", "TOP OF POSTS", "UNDERSIDE OF BEAM", "TOP OF BEAM"], G.rows.map((q, i) => [String(i + 1), mm(Math.abs(q.at - P.corner[1])), q.posts.length ? mm(Math.max(...q.posts.map((x) => x.z1))) : "–", mm(q.carrier.z0), `${mm(q.carrier.z1)}${q.ledger ? " (LEDGER)" : ""}`]), [false, false, false, false, true]) : null;
  {
    // (or at a smaller scale that either of them would need on a sheet of its own anyway)
    const alone = (which: "A" | "B") => PLATFORM_SCALES.find((sc) => fitsArea(pergolaElevation(P, which, sc, v(`E${which}`)))) ?? 100;
    const limit = Math.max(25, alone("A"), alone("B"));
    const both = PLATFORM_SCALES.filter((sc) => sc <= limit).map((sc) => {
      const A = pergolaElevation(P, "A", sc, v("EA")), B = pergolaElevation(P, "B", sc, v("EB"));
      const { notes, block } = ctx.split(elevOwn, [], `${P.tag} ELEVATION NOTES`);
      const got = fitsArea(A) && fitsArea(B) ? firstFit([join([join([A, B], true, 16), join([levelRows, ...block], true, 12)], false, 10), join([A, B, join([levelRows, ...block], true, 12)], false, 10)]) : null;
      return got ? { got, notes, sc } : null;
    }).find((x) => x);
    if (both) pages.push({ blocks: [centre(both.got)], subtitle: `${NAME} ${P.tag} ELEVATIONS`, notes: both.notes, legend: [], scale: both.sc, frame: sheet("elevation", { view: v("EA") }) });
    else {
      for (const which of ["A", "B"] as const) {
        let done = false;
        for (const sc of PLATFORM_SCALES) {
          const E = pergolaElevation(P, which, sc, v(`E${which}`));
          if (!fitsArea(E)) continue;
          const { notes, block } = ctx.split(elevOwn, [], `${P.tag} ELEVATION NOTES`);
          const extra = which === "B" ? [levelRows, ...block] : block;
          const got = firstFit([join([E, ...extra], false, 10), join([E, join(extra, false, 10)], true, 12), ...(which === "B" && levelRows ? [join([E, ...block], false, 10), E] : [E])]);
          if (!got) continue;
          pages.push({ blocks: [centre(got)], subtitle: `${NAME} ${P.tag} ELEVATION ${which}`, notes: got === E && block.length ? [...ctx.standing, ...elevOwn] : notes, legend: [], scale: sc, frame: sheet("elevation", { view: v(`E${which}`) }) });
          done = true;
          break;
        }
        if (!done) fail(`elevation ${which}`);
      }
      // (the elevations were drawn again for that: what they say is the same at any scale)
    }
  }

  // ---- each different joint at a larger scale ----
  const letters = "CDEFGHJKLMNQRTUVWXYZ";
  let li = 0;
  {
    const joints = pergolaJoints(P), braces = pergolaBraces(P);
    const own = [...common, `EACH DIFFERENT JOINT IS DRAWN ONCE, LARGER: A RAFTER OVER A ROW'S BEAM${G.rows.some((q) => q.ledger) ? " OR THE LEDGER" : ""}, WITH THE POST AT THE RIGHT-HAND END OF THE PLANS AND THE RAFTER THAT CROSSES IT${braces.length ? "; AND A KNEE BRACE BETWEEN ITS POST AND ITS BEAM" : ""}. WHAT IS BEHIND SOMETHING IS DASHED. ${rowsSaid}`];
    const ids = [...joints.map((_, i) => ({ id: v(`J${i + 1}`), letter: letters[li++] })), ...braces.map((_, i) => ({ id: v(`K${i + 1}`), letter: letters[li++] }))];
    const views = (sc: number) => [...joints.map((J, i) => jointView(P, J, sc, ids[i].id, ids[i].letter)), ...braces.map((J, i) => braceView(P, J, sc, ids[joints.length + i].id, ids[joints.length + i].letter))];
    // at the larger scale when they all go on one sheet at it; else at the scale that takes the fewest sheets
    const packed = (sc: number) => {
      const vs = views(sc);
      if (vs.some((x) => !fitsArea(x))) return null;
      const { notes, block } = ctx.split(own, [], `${P.tag} JOINT NOTES`);
      const got = packViews(vs, block);
      return got ? { got, notes, sc } : null;
    };
    const tries = PLATFORM_DETAIL_SCALES.map(packed).filter((x): x is NonNullable<typeof x> => !!x).sort((p, q) => p.got.length - q.got.length || p.sc - q.sc);
    if (!tries.length) fail("joints");
    // (drawn once more at the scale chosen, so what the views say they size is what is on the sheets)
    G.said = G.said.filter((q) => !ids.some((x) => x.id === q.view));
    const best = packed(tries[0].sc)!;
    best.got.forEach((g, n) => pages.push({ blocks: [centre(g)], subtitle: `${NAME} ${P.tag} JOINTS${best.got.length > 1 ? ` ${n + 1} OF ${best.got.length}` : ""}`, notes: best.notes, legend: [], scale: best.sc, frame: sheet("joints") }));
  }

  // ---- laid flat: each member cut to a shape, each rafter when there are battens to set out, each beam on its posts ----
  const flat: Page[] = [];
  {
    const byMark = new Map<number, PMember[]>();
    for (const m of P.members) byMark.set(m.mark, [...(byMark.get(m.mark) ?? []), m]);
    const shown: { ms: PMember[]; own: boolean }[] = [];
    for (const ms of byMark.values()) {
      const m = ms[0], F = pergolaFlat(P, ms);
      if (m.layer === "cover") continue;
      if (!F.square || (m.layer === "upper" && G.battens.length && G.rafters.includes(m))) shown.push({ ms, own: true });
      else if ((m.way === 0 || m.way === 1) && P.own!.bearings!(m).length) shown.push({ ms, own: false });
    }
    const order = ["post", "lower", "upper", "cover"];
    shown.sort((p, q) => order.indexOf(p.ms[0].layer) - order.indexOf(q.ms[0].layer) || P.parts[q.ms[0].index].L - P.parts[p.ms[0].index].L || p.ms[0].mark - q.ms[0].mark);
    if (shown.length) {
      const own = [...common, "EACH MEMBER DRAWN HERE IS LAID FLAT AS ITS OWN SOLID IS, SEEN FROM THE SIDE THAT SHOWS ITS CUTS. THE SIZES BELOW ONE ARE ALONG ITS UNDER EDGE, END TO END, TO WHERE EACH CUT STARTS AND STOPS; ITS OVERALL LENGTH IS LONG POINT TO LONG POINT. A BEAM, OR A RAFTER THAT IS A PLAIN LENGTH, HAS RUNNING SIZES FROM ITS END AT THE SET-OUT CORNER TO THE CENTRE OF EACH SUPPORT, THE LAST ONE ITS LENGTH.", "A MEMBER NOT DRAWN HERE IS A PLAIN LENGTH CUT SQUARE AT BOTH ENDS: THE CUTTING LIST HAS A ROW FOR EVERY ONE."];
      const ids = shown.map((_, i) => ({ id: `${v("T")}${i + 1}`, letter: letters[li++] ?? String(i + 1) }));
      const draw = (q: { ms: PMember[]; own: boolean }, i: number, sc: number) => (q.own ? memberView(P, q.ms, sc, ids[i].id, ids[i].letter) : flatView(P, q.ms, sc, ids[i].id, ids[i].letter, ""));
      // each at the largest scale it goes at (one broken in its middle goes larger)
      const scaleOf = shown.map((q, i) => [...PLATFORM_DETAIL_SCALES, ...PLATFORM_SCALES.filter((x) => x > 10)].find((sc) => { const b = draw(q, i, sc); return fitsArea(b) && (q.own ? pergolaFlat(P, q.ms).D : P.parts[q.ms[0].index].W) / sc <= 45; }) ?? 100);
      // (plain lengths and whole rafters at one scale, the largest any of them needs)
      const whole = Math.max(...shown.map((q, i) => scaleOf[i]));
      G.said = G.said.filter((q) => !ids.some((x) => x.id === q.view));
      const blocks = shown.map((q, i) => draw(q, i, scaleOf[i] >= 20 ? whole : scaleOf[i]));
      const { notes, block } = ctx.split(own, [], `${P.tag} MEMBER NOTES`);
      const got = packViews(blocks, block);
      if (!got) fail("members laid flat");
      got!.forEach((g, n) => flat.push({ blocks: [centre(g)], subtitle: `${NAME} ${P.tag} MEMBERS LAID FLAT${got!.length > 1 ? ` ${n + 1} OF ${got!.length}` : ""}`, notes, legend: [], scale: whole, frame: sheet("members") }));
    }
  }
  // (the lists on the same sheet as the members laid flat when there is little of either)
  pages.push(...flatWithLists(flat, listPages(P, ctx, common), ctx, `${NAME} ${P.tag}`));
  return pages;
}
