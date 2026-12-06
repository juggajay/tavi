// A hip roof read from an arrangement's walls (check_roof and make_roof_frame with on, for hip kinds). Its outline is the
// outside of the wall frames as they stand there, each corner where two frames meet (one runs through, the other butts
// it, so the corner is the pair's outside corner); each edge's plate is its wall's top, and the plates are the walls'
// thickness. Walls in one straight line at one height are one edge; at two heights, two edges with a step between. The
// walls inside the outline are left out of it, and said. Worked on a grid of the walls' own faces in a frame square to
// them (the plan's own axes when the walls are square to the plan), so the outline's corners are exact; the site's
// origin and dir put that frame on the plan. Whatever keeps the walls from closing one right-angled outline is refused
// in a sentence saying what to give instead.
import type { TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { getItem } from "../store/items.js";
import { WALL_RECIPE } from "../store/model.js";
import { rotation } from "../shared/model3d/math.js";
import { type HipSite, RoofError, WALL_EDGE, type WallEdge } from "./roof-frame.js";
import { parseWall, resolveWall } from "./wall-frame.js";
import { gapOf } from "./arrange.js";
import { workshopModel } from "./tools.js";

type Model = Extract<Item, { kind: "model" }>;
type P2 = [number, number];
type Rect = { x0: number; y0: number; x1: number; y1: number };
/** A wall piece: its name, thickness, top above the floor, turn, plan corners, and its footprint in the roof's frame. */
type Wall = { name: string; D: number; z: number; turn: number; plan: P2[]; rect: Rect; along: "x" | "y" };
export type HipWallsArg = { around?: unknown; edges?: unknown; eaves?: unknown; low?: unknown; high?: unknown };

const TOUCH = 0.5;
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const fail = (s: string): never => {
  throw new RoofError(s);
};
/** How far apart two boxes are in plan (0 when they touch or overlap). */
const boxGap = (a: Rect, b: Rect) => Math.hypot(Math.max(0, b.x0 - a.x1, a.x0 - b.x1), Math.max(0, b.y0 - a.y1, a.y0 - b.y1));

/** What he said by wall name, checked: each a wall frame's own eave, gable, overhang or Dutch gable, nothing about its place. */
function edgesSaid(v: unknown, tag: string): Record<string, WallEdge> | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "object" || Array.isArray(v)) return fail(`${tag}: walls.edges takes each wall's own values by its piece name, such as { "W3": { "overhang": 0 }, "W2": "gable" }.`);
  const out: Record<string, WallEdge> = {};
  for (const [name, one] of Object.entries(v as Record<string, unknown>)) {
    const extra = one && typeof one === "object" && !Array.isArray(one) ? Object.keys(one).filter((k) => !["kind", "overhang", "dutch_gable"].includes(k)) : [];
    if (extra.length) fail(`${tag}: walls.edges takes kind, overhang and dutch_gable for a wall; ${extra[0]} ${/^(plate_height|wall|at|points)$/.test(extra[0]) ? `comes from ${name.trim()}'s wall frame, so leave it out` : "isn't one of them"}.`);
    const got = WALL_EDGE.safeParse(one);
    if (!got.success) {
      const i = got.error.issues[0];
      fail(`${tag} (walls edges ${name.trim()}${i.path.length ? ` ${i.path.map(String).join(" ")}` : ""}): ${i.message}.`);
    }
    out[name.trim()] = got.data!;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The hip roof's site on an arrangement's walls: by default every wall frame in it, or the ones named in around. The
 * outline starts on the first wall in around (going toward the second), or on the first outside wall in the
 * arrangement, going round anticlockwise on the plan.
 */
export function hipSiteOf(turn: TurnInfo, ref: string, given: HipWallsArg | undefined, tag: string): HipSite {
  if (given && (given.eaves !== undefined || given.low !== undefined || given.high !== undefined)) fail(`${tag}: a hip roof bears on its walls all round, so it takes no eave, low or high walls: leave walls out, give walls.around to name its walls in order where the set has others, and walls.edges for a wall's own eave, gable or Dutch gable.`);
  let arr: Model;
  try {
    arr = workshopModel(turn, ref);
  } catch (e) {
    return fail(`${tag}: ${/exact name/.test(e instanceof Error ? e.message : "") ? `there's no saved arrangement "${ref}"; give its item or exact name.` : e instanceof Error ? e.message : String(e)}`);
  }
  const A = arr.payload.arrangement;
  if (!A) return fail(`${tag}: "${arr.title}" isn't an arrangement of walls. Give the arrangement the walls are in, or the roof's outline and plate heights as numbers.`);
  if (given?.around !== undefined && given.around !== null && (!Array.isArray(given.around) || !given.around.every((x) => text(x)))) fail(`${tag}: walls.around is a list of the walls' piece names, in order round the building, such as ["W1", "W2", "W3", "W4"].`);
  const around = [...new Set(((given?.around ?? []) as unknown[]).map(text))];
  const said = edgesSaid(given?.edges, tag);
  // the wall pieces: a wall frame's model, or a piece placed by its line or with top plates whose model is gone
  const partName = (id: string) => arr.payload.parts.find((p) => p.id === id)?.name;
  const isWall = (pc: (typeof A.pieces)[number]) => {
    const it = getItem(pc.item);
    return it?.kind === "model" ? it.payload.made_by?.recipe === WALL_RECIPE : !!pc.line || pc.parts.some((id) => partName(id) === "Top plate");
  };
  const all = A.pieces.filter(isWall).map((p) => p.name);
  for (const nm of around) if (!A.pieces.some((p) => p.name.toLowerCase() === nm.toLowerCase())) fail(`${tag}: there's no wall "${nm}" in ${arr.title}; its walls are ${words(all)}.`);
  const named = (pc: (typeof A.pieces)[number]) => around.some((nm) => nm.toLowerCase() === pc.name.toLowerCase());
  const pieces = around.length ? A.pieces.filter(named) : A.pieces.filter(isWall);
  const others = around.length ? all.filter((nm) => !around.some((x) => x.toLowerCase() === nm.toLowerCase())) : [];
  if (!pieces.length) fail(`${tag}: "${arr.title}" has no wall frames made by make_wall_frame to bear on.`);
  const orName = around.length ? "" : ", or name the walls the roof goes on with walls.around";

  // each wall as it stands: its thickness and top from its own values, its corners on the plan from its place
  const read = pieces.map((pc) => {
    const it = getItem(pc.item);
    if (!it || it.kind !== "model") return fail(`${tag}: ${pc.name}'s wall frame isn't saved any more, so its height and thickness can't be read. Make it again and refresh it in ${arr.title}${orName}.`);
    if (it.payload.made_by?.recipe !== WALL_RECIPE) return fail(`${tag}: ${pc.name} isn't a wall frame made by make_wall_frame, so a roof can't bear on it; name only wall frames in walls.around.`);
    let res: ReturnType<typeof resolveWall>;
    try {
      res = resolveWall(parseWall(it.payload.made_by.params));
    } catch (e) {
      return fail(`${tag}: ${pc.name}'s wall frame can't be read (${e instanceof Error ? e.message.replace(/\.$/, "") : String(e)}). Change it so it can be made again, then read the walls again${orName}.`);
    }
    if (res.missing.length || res.refused.length) return fail(`${tag}: ${pc.name}'s wall frame can't be read: ${res.missing.length ? `it needs ${words(res.missing)}` : res.refused[0].replace(/\.$/, "")}. Change it so it can be made again, then read the walls again${orName}.`);
    const place = arr.payload.parts.find((p) => p.id === pc.parts[0])?.place;
    if (!place) return fail(`${tag}: ${pc.name} has no place in ${arr.title}; refresh it there, then read the walls again.`);
    const R = rotation([0, 0, place.turn]), L = res.r.w.length, D = res.r.D;
    const toPlan = (x: number, y: number): P2 => [place.at[0] + R[0] * x + R[1] * y, place.at[1] + R[3] * x + R[4] * y];
    return { name: pc.name, D, z: place.at[2] + res.r.w.height, turn: place.turn, plan: [toPlan(0, 0), toPlan(L, 0), toPlan(L, D), toPlan(0, D)] };
  });

  // the roof's frame: square to the first wall; with walls square to the plan, the plan's own axes
  const phi = ((read[0].turn % 90) + 90) % 90, Rf = rotation([0, 0, phi]);
  const dir: P2 = [Rf[0], Rf[3]], nn: P2 = [-dir[1], dir[0]];
  const snap = (v: number) => Math.round(v * 1e6) / 1e6;
  const local = (p: P2): P2 => [snap(p[0] * dir[0] + p[1] * dir[1]), snap(p[0] * nn[0] + p[1] * nn[1])];
  const plan = (p: P2): P2 => [r1(dir[0] * p[0] + nn[0] * p[1]), r1(dir[1] * p[0] + nn[1] * p[1])];
  const at = (p: P2) => `(${plan(p).join(", ")})`;
  for (const w of read) {
    const off = (((w.turn - phi) % 90) + 90) % 90, by = Math.min(off, 90 - off);
    if (by <= 1e-6) continue;
    const by2 = read.find((o) => o !== w && gapOf(o.plan, w.plan) <= TOUCH && Math.min((((o.turn - w.turn) % 90) + 90) % 90, 90 - ((((o.turn - w.turn) % 90) + 90) % 90)) > 1e-6) ?? read[0];
    const off2 = (((w.turn - by2.turn) % 90) + 90) % 90;
    fail(`${tag}: the corner between ${by2.name} and ${w.name} isn't a right angle (${w.name} is ${r1(Math.min(off2, 90 - off2))} degrees off square to ${by2.name}); a hip roof on walls is built on right-angled walls only. Square the walls up, or give the roof as an outline polygon.`);
  }
  // their footprints in that frame, the coordinates of faces that meet made one
  const raw = read.map((w) => {
    const pts = w.plan.map(local), c = Math.cos(((w.turn - phi) * Math.PI) / 180);
    return { ...w, rect: { x0: Math.min(...pts.map((p) => p[0])), x1: Math.max(...pts.map((p) => p[0])), y0: Math.min(...pts.map((p) => p[1])), y1: Math.max(...pts.map((p) => p[1])) }, along: Math.abs(c) > 0.5 ? ("x" as const) : ("y" as const) };
  });
  const cluster = (vals: number[]) => {
    const map = new Map<number, number>();
    let rep = NaN;
    for (const v of [...new Set(vals)].sort((a, b) => a - b)) {
      if (!(v - rep <= 0.01)) rep = v;
      map.set(v, rep);
    }
    return map;
  };
  const cx = cluster(raw.flatMap((w) => [w.rect.x0, w.rect.x1])), cy = cluster(raw.flatMap((w) => [w.rect.y0, w.rect.y1]));
  const walls: Wall[] = raw.map((w) => ({ ...w, rect: { x0: cx.get(w.rect.x0)!, x1: cx.get(w.rect.x1)!, y0: cy.get(w.rect.y0)!, y1: cy.get(w.rect.y1)! } }));
  for (let i = 0; i < walls.length; i++)
    for (let j = i + 1; j < walls.length; j++) {
      const a = walls[i].rect, b = walls[j].rect, ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (ox > TOUCH && oy > TOUCH) fail(`${tag}: ${walls[i].name} and ${walls[j].name} overlap by ${r1(Math.min(ox, oy))} (near ${at([(Math.max(a.x0, b.x0) + Math.min(a.x1, b.x1)) / 2, (Math.max(a.y0, b.y0) + Math.min(a.y1, b.y1)) / 2])}); move one so its end butts the other's face, then read the walls again.`);
    }

  // a grid of their faces: each cell in a wall or not; the outside found from a corner; the rest is inside the walls
  const uniq = (vs: number[]) => [...new Set(vs)].sort((a, b) => a - b);
  const xs = uniq([Math.min(...walls.map((w) => w.rect.x0)) - 1, ...walls.flatMap((w) => [w.rect.x0, w.rect.x1]), Math.max(...walls.map((w) => w.rect.x1)) + 1]);
  const ys = uniq([Math.min(...walls.map((w) => w.rect.y0)) - 1, ...walls.flatMap((w) => [w.rect.y0, w.rect.y1]), Math.max(...walls.map((w) => w.rect.y1)) + 1]);
  const nx = xs.length - 1, ny = ys.length - 1, cell = (i: number, j: number) => j * nx + i;
  const owner = new Int16Array(nx * ny).fill(-1);
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const mx = (xs[i] + xs[i + 1]) / 2, my = (ys[j] + ys[j + 1]) / 2;
      owner[cell(i, j)] = walls.findIndex((w) => mx > w.rect.x0 && mx < w.rect.x1 && my > w.rect.y0 && my < w.rect.y1);
    }
  const near4 = (c: number) => {
    const i = c % nx, j = (c - i) / nx;
    return [i > 0 ? c - 1 : -1, i + 1 < nx ? c + 1 : -1, j > 0 ? c - nx : -1, j + 1 < ny ? c + nx : -1].filter((k) => k >= 0);
  };
  const outside = new Uint8Array(nx * ny), queue = [0];
  outside[0] = 1;
  while (queue.length)
    for (const k of near4(queue.pop()!))
      if (!outside[k] && owner[k] < 0) {
        outside[k] = 1;
        queue.push(k);
      }
  // the pieces of walls and what they close: one with room inside is an outline
  const seen = new Int32Array(nx * ny).fill(-1), groups: { cells: number[]; air: boolean; walls: Set<number> }[] = [];
  for (let c = 0; c < nx * ny; c++) {
    if (outside[c] || seen[c] >= 0) continue;
    const g = { cells: [] as number[], air: false, walls: new Set<number>() };
    seen[c] = groups.length;
    for (const q = [c]; q.length; ) {
      const k = q.pop()!;
      g.cells.push(k);
      if (owner[k] < 0) g.air = true;
      else g.walls.add(owner[k]);
      for (const m of near4(k)) if (!outside[m] && seen[m] < 0) ((seen[m] = groups.length), q.push(m));
    }
    groups.push(g);
  }
  const closed = groups.filter((g) => g.air), apart = groups.filter((g) => !g.air);
  const names = (g: { walls: Set<number> }) => [...g.walls].sort((a, b) => a - b).map((k) => walls[k].name);
  if (!closed.length) {
    // where they don't meet: each wall end that meets nothing, and the wall nearest it
    const free: { a: string; b: string; d: number; p: P2 }[] = [];
    walls.forEach((w, k) => {
      const r = w.rect, alongX = w.along === "x";
      for (const hi of [false, true]) {
        const e = alongX ? (hi ? r.x1 : r.x0) : hi ? r.y1 : r.y0;
        const seg: Rect = alongX ? { x0: e, x1: e, y0: r.y0, y1: r.y1 } : { x0: r.x0, x1: r.x1, y0: e, y1: e };
        const reach = (o: Wall) => {
          const lo = alongX ? o.rect.x0 : o.rect.y0, up = alongX ? o.rect.x1 : o.rect.y1, m = Math.max(w.D, o.D) + TOUCH;
          return hi ? up >= e - m && lo <= e + TOUCH : lo <= e + m && up >= e - TOUCH;
        };
        if (walls.some((o, n) => n !== k && boxGap(r, o.rect) <= TOUCH && reach(o))) continue;
        let best: { o: Wall; d: number } | null = null;
        for (const o of walls) if (o !== w && (!best || boxGap(seg, o.rect) < best.d)) best = { o, d: boxGap(seg, o.rect) };
        if (!best || best.d <= TOUCH) continue;
        // (the middle of the gap: between the nearest points of the two, axis by axis)
        const mid = (a0: number, a1: number, b0: number, b1: number) => (Math.max(a0, b0) <= Math.min(a1, b1) ? (Math.max(a0, b0) + Math.min(a1, b1)) / 2 : a1 < b0 ? (a1 + b0) / 2 : (b1 + a0) / 2);
        free.push({ a: w.name, b: best.o.name, d: best.d, p: [mid(seg.x0, seg.x1, best.o.rect.x0, best.o.rect.x1), mid(seg.y0, seg.y1, best.o.rect.y0, best.o.rect.y1)] });
      }
    });
    const pairs = new Map<string, (typeof free)[number]>();
    for (const f of free.sort((p, q) => p.d - q.d)) if (!pairs.has([f.a, f.b].sort().join("|"))) pairs.set([f.a, f.b].sort().join("|"), f);
    const gaps = [...pairs.values()].slice(0, 3);
    return fail(`${tag}: the walls don't close into one outline${gaps.length ? `: ${gaps.map((g) => `${g.a}'s end is ${r1(g.d)} from ${g.b} (near ${at(g.p)})`).join("; ")}` : ""}. Move or lengthen the walls so they meet, then read them again${orName}.`);
  }
  if (closed.length > 1) fail(`${tag}: the walls make ${closed.length} separate outlines (${closed.map((g) => words(names(g))).join("; ")}); a roof goes on one: name its walls in order round it with walls.around.`);
  if (apart.length) {
    const lone = apart.flatMap(names);
    fail(`${tag}: ${words(lone)} ${lone.length > 1 ? "stand" : "stands"} apart from the walls that close the outline; ${around.length ? "name only the walls round the roof in walls.around" : "name the walls the roof goes on with walls.around"}, or move ${lone.length > 1 ? "them" : "it"} to meet them.`);
  }

  // round its outside anticlockwise, a unit of the grid at a time, each on the side of the wall it is in
  const inG = new Uint8Array(nx * ny);
  for (const c of closed[0].cells) inG[c] = 1;
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && inG[cell(i, j)] === 1;
  type Seg = { a: P2; b: P2; k: number };
  const next = new Map<string, Seg>();
  const add = (a: P2, b: P2, k: number) => {
    const key = a.join("/");
    if (next.has(key)) fail(`${tag}: the walls' outline touches itself at ${at([xs[a[0]], ys[a[1]]])}; make the walls there meet at a corner or stand apart, then read them again.`);
    next.set(key, { a, b, k });
  };
  for (const c of closed[0].cells) {
    const i = c % nx, j = (c - i) / nx, k = owner[c];
    if (k < 0) continue;
    if (!filled(i, j - 1)) add([i, j], [i + 1, j], k);
    if (!filled(i + 1, j)) add([i + 1, j], [i + 1, j + 1], k);
    if (!filled(i, j + 1)) add([i + 1, j + 1], [i, j + 1], k);
    if (!filled(i - 1, j)) add([i, j + 1], [i, j], k);
  }
  const loop: Seg[] = [];
  for (let s = next.values().next().value!; loop.length <= next.size; ) {
    loop.push(s);
    const t = next.get(s.b.join("/"));
    if (!t) return fail(`${tag}: the walls' outline doesn't close; read them again once every wall meets its neighbours.`);
    if (t === loop[0]) break;
    s = t;
  }
  if (loop.length !== next.size) fail(`${tag}: the walls' outline goes round more than once (a wall or a corner touches it from outside); name the walls the roof goes on with walls.around, or move the others clear.`);
  const pt = (g: P2): P2 => [xs[g[0]], ys[g[1]]];
  const segs = loop.map((s) => {
    const w = walls[s.k], horiz = s.a[1] === s.b[1], face = horiz === (w.along === "x");
    const on = horiz ? ys[s.a[1]] : xs[s.a[0]], A = pt(s.a), B = pt(s.b);
    return { ...s, face, side: face ? (on === (horiz ? w.rect.y0 : w.rect.x0) ? 0 : 1) : -1, len: Math.hypot(B[0] - A[0], B[1] - A[1]), dir: `${Math.sign(s.b[0] - s.a[0])}/${Math.sign(s.b[1] - s.a[1])}` };
  });
  // a wall with both its faces outside runs past a corner or stands out: no roof edge is on it
  for (let k = 0; k < walls.length; k++) {
    const by = [0, 1].map((side) => segs.filter((s) => s.k === k && s.side === side).reduce((t, s) => t + s.len, 0));
    if (by[0] > 0 && by[1] > 0) fail(`${tag}: ${walls[k].name} stands out past the walls' outline: both its faces are outside (${r1(Math.min(...by))} of it). A wall running past a corner, or standing out from the others, can't be under a roof edge: shorten it to the corner or move it${orName}.`);
  }
  // the straight runs of the outline, each split where its walls' tops differ (a step); the end of a wall running
  // through a corner takes the height of the wall beside it
  const first = segs.findIndex((s, i) => s.dir !== segs[(i + segs.length - 1) % segs.length].dir);
  const ring = [...segs.slice(first), ...segs.slice(0, first)];
  const runs: (typeof segs)[] = [];
  for (const s of ring) (runs.at(-1)?.[0].dir === s.dir ? runs.at(-1)!.push(s) : runs.push([s]));
  type Side = { from: P2; to: P2; walls: string[]; ends: string[]; z: number };
  const sides: Side[] = [];
  for (const run of runs) {
    const f0 = run.findIndex((s) => s.face), f1 = run.length - 1 - [...run].reverse().findIndex((s) => s.face);
    if (f0 < 0) fail(`${tag}: the outline of the walls from ${at(pt(run[0].a))} to ${at(pt(run.at(-1)!.b))} is only the end of ${words([...new Set(run.map((s) => walls[s.k].name))])}, not a wall's outside face: the corner there is empty, or a wall stands out. Make one wall run through the corner with the other butting it${orName}.`);
    let cur: Side | null = null;
    run.forEach((s, i) => {
      const by = walls[i < f0 ? run[f0].k : i > f1 ? run[f1].k : s.k], nm = walls[s.k].name;
      if (!cur || Math.abs(by.z - cur.z) > 0.01) sides.push((cur = { from: pt(s.a), to: pt(s.b), walls: [], ends: [], z: by.z }));
      cur.to = pt(s.b);
      const list = s.face ? cur.walls : cur.ends;
      if (!list.includes(nm)) list.push(nm);
    });
  }
  // (a stretch that is only the end of a wall running through, at a height of its own: that wall's)
  for (const s of sides) if (!s.walls.length) s.walls.push(...s.ends);
  if (sides.length > 24) fail(`${tag}: the walls' outline has ${sides.length} edges; a hip roof takes 24 at most.`);
  const outer = [...new Set(segs.filter((s) => s.face).map((s) => walls[s.k].name))];
  const byD = new Map<number, string[]>();
  for (const w of walls) if (outer.includes(w.name)) byD.set(r3(w.D), [...(byD.get(r3(w.D)) ?? []), w.name]);
  if (byD.size > 1) fail(`${tag}: the walls under the roof's edges aren't one thickness: ${[...byD].map(([d, ns]) => `${words(ns)} ${ns.length > 1 ? "are" : "is"} ${d}`).join(", ")}. A hip roof bears on one plate width, so make them one thickness, or give the roof as an outline polygon.`);

  // where it starts: the first wall in around (toward the second), or the first outside wall in the arrangement
  const has = (s: Side, nm: string) => s.walls.some((x) => x.toLowerCase() === nm.toLowerCase());
  const startOn = around.length ? around[0] : pieces.map((p) => p.name).find((nm) => outer.includes(nm))!;
  let order = sides, start = sides.findIndex((s) => has(s, startOn));
  const inside = pieces.map((p) => p.name).filter((nm) => !outer.includes(nm));
  if (start < 0) fail(`${tag}: ${startOn}, the first wall in walls.around, is inside the outline, not under an edge of the roof; start around with one of the outside walls (${words(outer)}).`);
  const N = sides.length;
  if (around.length > 1 && has(sides[(start + N - 1) % N], around[1]) && !has(sides[(start + 1) % N], around[1])) {
    order = [...sides].reverse().map((s) => ({ ...s, from: s.to, to: s.from, walls: [...s.walls].reverse() }));
    start = N - 1 - start;
  }
  const edges = [...order.slice(start), ...order.slice(0, start)];
  // what he said by wall name goes on walls under an edge
  for (const nm of Object.keys(said ?? {})) {
    const low = nm.toLowerCase();
    if (outer.some((x) => x.toLowerCase() === low)) continue;
    if (inside.some((x) => x.toLowerCase() === low)) fail(`${tag}: ${nm} is inside the outline, not under an edge of the roof, so it takes no eave, gable or Dutch gable; give those on the walls under its edges (${words(outer)}).`);
    if (others.some((x) => x.toLowerCase() === low)) fail(`${tag}: ${nm} isn't named in walls.around, so it's no edge of this roof; give an edge's own values on the walls in around.`);
    fail(`${tag}: there's no wall "${nm}" under the roof's edges; they are ${words(outer)}.`);
  }
  const asked = { ...(around.length ? { around } : {}), ...(said ? { edges: said } : {}) };
  return {
    arrangement: arr.title,
    item: arr.id,
    origin: [0, 0],
    dir,
    points: edges.map((s) => s.from),
    sides: edges.map((s) => ({ walls: s.walls, z: r3(s.z), width: r3(walls.find((w) => outer.includes(w.name))!.D) })),
    inside,
    ...(others.length ? { others } : {}),
    ...(Object.keys(asked).length ? { walls: asked } : {}),
  };
}
