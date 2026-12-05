// Flat stick ceilings. Every size is supplied; square cuts are the finished stock faces.
// x/y are plan coordinates, z is above the floor. A site turns this frame onto its walls.
import { z } from "zod";
import type { ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { CEILING_RECIPE, MAKERS, modelProblem } from "../store/model.js";
import { axisOf, inside, polygonProblem, rectInside, roomsOf, rounded, type P2, type Rect, type WallLine } from "./ceiling-plan.js";
import { type GapFixed, type GapLine, shareGaps } from "./joist-gaps.js";

const num = (lo: number, hi: number) => z.number().finite().min(lo).max(hi);
const N = num(-30000, 30000), PT = z.tuple([N, N]);
const TAG = z.string().trim().min(1).max(12).regex(/^[\w.-]+$/);
const SIZE = z.tuple([num(19, 600), num(10, 300)]);
const LINE = { tag: TAG, from: PT, to: PT };
const WALL = z.object({ ...LINE, width: num(35, 400) }).strict();
const SIZED = z.object({ size: SIZE.optional() }).strict();
const JOISTS = z.object({ size: SIZE.optional(), spacing: num(100, 1200).optional(), direction: z.enum(["x", "y"]).optional(), set_out_from: z.enum(["start", "end"]).optional(), max_length: num(300, 30000).optional(), joins: z.object({ kind: z.enum(["lap", "butt"]), lap_length: num(1, 2000).optional(), walls: z.array(TAG).min(1).max(40).optional() }).strict().optional() }).strict();
const BATTENS = z.object({ size: SIZE.optional(), spacing: num(50, 1200).optional(), first: num(0, 1200).optional() }).strict();
const FIXING = z.object({ kind: z.enum(["bought_tie", "timber_tie"]), size: z.tuple([num(10, 300), num(1, 100)]).optional(), length: num(20, 2000).optional() }).strict();
const BEAM = z.object({ ...LINE, size: SIZE.optional(), underside: num(300, 15000).optional(), fixing: FIXING.optional() }).strict();
const OPENING = z.object({ tag: TAG, at: PT, length: num(100, 12000), width: num(100, 12000), clear_height: num(1, 15000).optional().describe("Required clear height above the joist underside in mm; supply when a beam crosses the hole"), trimmer: SIZED.optional(), trimming_joist: SIZED.optional() }).strict();
export const CEILING_MEMBERS = { joists: JOISTS.optional(), battens: z.union([BATTENS, z.literal(false)]).optional() };
export const CEILING_OVERRIDE = z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().max(40).optional(), by: N.optional(), side: z.enum(["start", "end"]).optional(), room: z.string().max(12).optional(), at: N.optional() }).strict();
const SITE = z.object({ item: z.string().max(200), arrangement: z.string().max(120), origin: PT, turn: num(-360, 360), outline: z.array(PT).min(4).max(40), plate_height: num(300, 12000), walls: z.array(WALL).max(40), internal_walls: z.array(WALL).max(40) }).strict();
export const CEILING = z.object({
  tag: TAG, title: z.string().max(120).optional(),
  outline: z.object({ length: num(500, 30000).optional(), width: num(500, 30000).optional(), points: z.array(PT).min(4).max(40).optional() }).strict().optional(),
  plate_height: num(300, 12000).optional(), plate_width: num(35, 400).optional(), internal_walls: z.array(WALL).max(40).optional(), site: SITE.optional(),
  ...CEILING_MEMBERS,
  hanging_beams: z.array(BEAM).max(40).optional(), strutting_beams: z.array(BEAM).max(40).optional(), counter_beams: z.array(BEAM).max(40).optional(),
  openings: z.array(OPENING).max(16).optional(),
  material: z.enum(["pine", "hardwood", "oak", "walnut", "plain"]).optional(),
  style: z.object({ name: z.string().max(40), from: z.string().max(80).optional(), ceiling: z.object(CEILING_MEMBERS).strict().optional() }).strict().optional(),
  overrides: z.array(CEILING_OVERRIDE).max(60).optional(), from: z.string().max(80).optional(),
}).strict();
export type CeilingInput = z.infer<typeof CEILING>;
export type CeilingSite = z.infer<typeof SITE>;
export type CeilingOverride = z.infer<typeof CEILING_OVERRIDE>;
export class CeilingError extends Error {}
const fail = (s: string): never => { throw new CeilingError(s); };
const E = 1e-6;
const words = (s: string[]) => s.length > 1 ? `${s.slice(0, -1).join(", ")} and ${s.at(-1)}` : s[0];
const section = (s: number[]) => s.join(" x ");
const solidId = (id: string) => {
  if (id.length <= 40) return id;
  let h = 2166136261;
  for (const c of id) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return `${id.slice(0, 31)}-${(h >>> 0).toString(16).padStart(8, "0")}`;
};
export const MAX_CEILING_PARTS = MAKERS[CEILING_RECIPE].most;
export function parseCeiling(raw: unknown): CeilingInput {
  const r = CEILING.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  return fail(`The ceiling (${issue.path.join(" ") || "values"}): ${issue.message.replace(/[.!]+$/g, "")}; give the named values in mm instead.`);
}
export type CeilingRoom = Rect & { tag: string; direction: "x" | "y"; why: string };
export type ResolvedCeiling = { input: CeilingInput; poly: P2[]; walls: WallLine[]; internal: WallLine[]; height: number; joists: z.infer<typeof JOISTS>; battens?: z.infer<typeof BATTENS>; from: Record<string, string>; missing: string[] };

/** Resolve each individual value, never a guessed size hidden behind a missing-value report. */
export function resolveCeiling(w: CeilingInput): ResolvedCeiling {
  const missing: string[] = [], from: Record<string, string> = {};
  const pick = <T>(k: string, own: T | undefined, saved: T | undefined, need: string): T | undefined => {
    if (own !== undefined) { from[k] = w.from ? `given (${w.from})` : "given"; return own; }
    if (saved !== undefined) { from[k] = `style ${w.style!.name}${w.style!.from ? ` (${w.style!.from})` : ""}`; return saved; }
    if (need) missing.push(need);
    return undefined;
  };
  let poly: P2[] = [], walls: WallLine[] = [], internal: WallLine[] = [], height = 0;
  if (w.site) {
    if ([w.outline, w.plate_height, w.plate_width, w.internal_walls].some(v => v !== undefined)) fail(`${w.tag}: the outline and plates come from the walls; leave the plain outline, heights and wall lines out.`);
    ({ outline: poly, walls, internal_walls: internal, plate_height: height } = w.site);
    from.outline = from.plates = from.internal_walls = `walls ${w.site.arrangement}`;
  } else {
    const o = w.outline;
    if (!o) missing.push("the outline (rectangle length and width, or right-angled points)");
    else if (o.points) {
      if (o.length !== undefined || o.width !== undefined) fail(`${w.tag}: give outline points or rectangle sizes, leaving the other form out.`);
      poly = o.points;
    } else {
      if (o.length === undefined) missing.push("the outline length");
      if (o.width === undefined) missing.push("the outline width");
      if (o.length !== undefined && o.width !== undefined) poly = [[0, 0], [o.length, 0], [o.length, o.width], [0, o.width]];
    }
    height = pick("plates", w.plate_height, undefined, "the plate height above the floor") ?? 0;
    const width = pick("plate_width", w.plate_width, undefined, "the outside plates' width");
    internal = w.internal_walls ?? [];
    if (poly.length && width !== undefined) walls = poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length], axis = axisOf(a, b);
      const mid: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const k = axis === "x" ? 1 : 0;
      const test: P2 = [...mid]; test[k] += 0.01;
      const shift = inside(test, poly) ? width / 2 : -width / 2;
      const f: P2 = [...a], t: P2 = [...b]; f[k] += shift; t[k] += shift;
      return { tag: `edge${i + 1}`, from: f, to: t, width };
    });
    if (o) from.outline = w.from ? `given (${w.from})` : "given";
    from.internal_walls = w.internal_walls ? "given" : "none stated";
  }
  const bad = poly.length ? polygonProblem(poly) : null;
  if (bad) fail(`${w.tag}: ${bad}; give one simple right-angled outline instead.`);
  if (poly.length && (Math.max(...poly.map(p => p[0])) - Math.min(...poly.map(p => p[0])) > 30000 || Math.max(...poly.map(p => p[1])) - Math.min(...poly.map(p => p[1])) > 30000)) fail(`${w.tag}: the outline exceeds 30000 mm; give smaller ceilings instead.`);
  const j = w.joists, saved = w.style?.ceiling?.joists;
  const joists: z.infer<typeof JOISTS> = {};
  for (const k of Object.keys(JOISTS.shape) as (keyof typeof joists)[]) {
    const v = pick(`joists.${k}`, j?.[k], saved?.[k], k === "size" ? "the joist size" : k === "spacing" ? "the joist centres" : "");
    if (v !== undefined) Object.assign(joists, { [k]: v });
  }
  if (!joists.set_out_from) from["joists.set_out_from"] = "start (set-out convention)";
  if (!joists.direction) from["joists.direction"] = "short way of each room (worked out)";
  if (joists.joins?.kind === "lap" && joists.joins.lap_length === undefined) missing.push("the lap length");
  if (joists.joins?.kind === "butt" && joists.joins.lap_length !== undefined) fail(`${w.tag}: a butt has no lap length; leave lap_length out.`);
  if (joists.max_length !== undefined && !joists.joins) missing.push("whether joists join by lap (and its length) or butt over internal walls");
  if (joists.joins && joists.max_length === undefined && joists.joins.walls === undefined) missing.push("the internal walls to join over or the maximum stock length");
  for (const tag of joists.joins?.walls ?? []) if (!internal.some(w => w.tag === tag)) fail(`${w.tag}: there is no internal wall ${tag}; give an internal wall tag from this ceiling instead.`);
  let battens: z.infer<typeof BATTENS> | undefined;
  const b = w.battens === undefined ? w.style?.ceiling?.battens : w.battens;
  if (b) {
    battens = {};
    for (const k of ["size", "spacing", "first"] as const) {
      const s = w.style?.ceiling?.battens;
      const own = w.battens && w.battens[k];
      const v = pick(`battens.${k}`, own === false ? undefined : own, s ? s[k] : undefined, k === "size" ? "the batten size (width and thickness laid flat)" : k === "spacing" ? "the batten centres" : "");
      if (v !== undefined) Object.assign(battens, { [k]: v });
    }
  }
  for (const k of ["hanging_beams", "strutting_beams", "counter_beams"] as const) for (const b of w[k] ?? []) {
    from[`${k}.${b.tag}`] = w.from ? `given (${w.from})` : "given";
    if (!b.size) missing.push(`${b.tag}'s beam size`);
    if (k !== "hanging_beams" && b.underside === undefined) missing.push(`${b.tag}'s underside height above the floor`);
    if (b.fixing && !b.fixing.size) missing.push(`${b.tag}'s tie size`);
    if (b.fixing && b.fixing.length === undefined) missing.push(`${b.tag}'s tie length`);
  }
  for (const o of w.openings ?? []) {
    from[`opening.${o.tag}`] = w.from ? `given (${w.from})` : "given";
    if (!o.trimmer?.size) missing.push(`${o.tag}'s trimmer size`);
    if (!o.trimming_joist?.size) missing.push(`${o.tag}'s trimming joist size`);
    const hole = { x0: o.at[0], y0: o.at[1], x1: o.at[0] + o.length, y1: o.at[1] + o.width };
    if (o.clear_height === undefined && [...(w.hanging_beams ?? []), ...(w.strutting_beams ?? []), ...(w.counter_beams ?? [])].some(b => {
      const axis = axisOf(b.from, b.to);
      if (!axis) return false;
      const k = axis === "x" ? 0 : 1;
      // With an unresolved section, ask now if any permitted beam width could cross.
      // 300 is the schema's maximum thickness, not a proposed section.
      return rectOverlap(hole, laneRect({ id: b.tag, axis, a: Math.min(b.from[k], b.to[k]), b: Math.max(b.from[k], b.to[k]), c: b.from[1 - k], room: "" }, b.size?.[1] ?? 300));
    })) missing.push(`${o.tag}'s clear height above the joist underside`);
  }
  const tags = new Set<string>();
  const plates: WallLine[] = [];
  for (const wall of [...walls, ...internal]) {
    const previous = plates.filter(p => p.tag.toLowerCase() === wall.tag.toLowerCase());
    // A measured plate can have several disjoint perimeter/internal spans under
    // its original name. They must still describe one collinear physical plate.
    if (previous.length) {
      const axis = axisOf(wall.from, wall.to), k = axis === "x" ? 0 : 1, q = 1 - k;
      if (!w.site || !axis || previous.some(p => p.tag !== wall.tag || axisOf(p.from, p.to) !== axis || Math.abs(p.width - wall.width) > E || Math.abs(p.from[q] - wall.from[q]) > E || Math.min(Math.max(p.from[k], p.to[k]), Math.max(wall.from[k], wall.to[k])) - Math.max(Math.min(p.from[k], p.to[k]), Math.min(wall.from[k], wall.to[k])) > E)) fail(`${w.tag}: ${wall.tag} is used twice; give each wall, opening and beam its own tag.`);
    }
    plates.push(wall); tags.add(wall.tag.toLowerCase());
  }
  for (const x of [...(w.openings ?? []), ...(w.hanging_beams ?? []), ...(w.strutting_beams ?? []), ...(w.counter_beams ?? [])]) {
    const k = x.tag.toLowerCase(); if (tags.has(k)) fail(`${w.tag}: ${x.tag} is used twice; give each wall, opening and beam its own tag.`); tags.add(k);
  }
  for (const l of internal) {
    if (!axisOf(l.from, l.to)) fail(`${w.tag}: ${l.tag} is not a straight line along x or y; give a square wall line instead.`);
    if (!inside(l.from, poly) || !inside(l.to, poly)) fail(`${w.tag}: ${l.tag} runs outside the outline; give a wall line within it instead.`);
  }
  return { input: w, poly, walls, internal, height, joists, battens, from, missing };
}

/** A joist run across the set-out. line: the set-out station it came from (an opening's two tails share it); owner: he
 *  added, moved or doubled it (or doubled from it) himself. */
type Lane = { id: string; axis: "x" | "y"; c: number; a: number; b: number; room: string; boundary?: boolean; line?: string; owner?: boolean };
export type CeilingMember = Rect & { id: string; name: string; axis: "x" | "y" | "z"; z0: number; z1: number; length_mm: number; section_mm: [number, number]; room?: string; material?: "steel"; supports?: Support[] };
export type Support = { tag: string; at_mm: number; kind: "wall" | "beam" | "trimmer"; width_mm: number };
export type CeilingJoin = { joist: string; wall: string; kind: "lap" | "butt"; at_mm: number; from_mm: number; to_mm: number; length_mm: number; members: string[] };
export type CeilingMade = { payload: ModelPayload; facts: ReturnType<typeof factsOf>; geom: { rooms: CeilingRoom[]; members: CeilingMember[]; joins: CeilingJoin[]; r: ResolvedCeiling; batten_family: CeilingMember[] } };

function stations(lo: number, hi: number, t: number, spacing: number, end: boolean, first?: number): { c: number; key: string; boundary?: boolean }[] {
  const out: { c: number; key: string; boundary?: boolean }[] = first === undefined ? [{ c: lo + t / 2, key: "start", boundary: true }, { c: hi - t / 2, key: "end", boundary: true }] : [];
  for (let k = first === undefined ? 1 : 0; (first ?? 0) + k * spacing <= hi - lo + E; k++) {
    const d = (first ?? 0) + k * spacing;
    const c = end ? hi - d : lo + d;
    if (c - t / 2 < lo - E || c + t / 2 > hi + E || out.some(o => t - Math.abs(c - o.c) > E)) continue;
    out.push({ c: rounded(c), key: `s${rounded(d)}` });
  }
  return out.sort((a, b) => a.c - b.c);
}
const laneRect = (m: Lane, t: number): Rect => m.axis === "x" ? { x0: m.a, x1: m.b, y0: m.c - t / 2, y1: m.c + t / 2 } : { y0: m.a, y1: m.b, x0: m.c - t / 2, x1: m.c + t / 2 };
const rectOverlap = (a: Rect, b: Rect) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > E && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > E;
const wallRect = (w: WallLine): Rect => axisOf(w.from, w.to) === "x"
  ? { x0: Math.min(w.from[0], w.to[0]), x1: Math.max(w.from[0], w.to[0]), y0: w.from[1] - w.width / 2, y1: w.from[1] + w.width / 2 }
  : { y0: Math.min(w.from[1], w.to[1]), y1: Math.max(w.from[1], w.to[1]), x0: w.from[0] - w.width / 2, x1: w.from[0] + w.width / 2 };

function wallSupports(axis: "x" | "y", c: number, t: number, walls: WallLine[]): Support[] {
  const supports = walls.flatMap(w => {
    if (axisOf(w.from, w.to) === axis) return [];
    const k = axis === "x" ? 0 : 1, q = 1 - k;
    if (Math.min(c + t / 2, Math.max(w.from[q], w.to[q])) - Math.max(c - t / 2, Math.min(w.from[q], w.to[q])) <= E) return [];
    return [{ tag: w.tag, at_mm: w.from[k], kind: "wall" as const, width_mm: w.width }];
  });
  // A member can straddle the split between two spans of the same plate.
  return supports.filter((s, i) => !supports.slice(0, i).some(p => p.tag === s.tag && Math.abs(p.at_mm - s.at_mm) < E));
}

const solidOverlap = (a: CeilingMember, b: CeilingMember) => Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > E && rectOverlap(a, b);

/** Each shifted piece has at most two sides. Pairwise clashes are binary
 * constraints; solve them together rather than consuming a neighbour's only gap.
 */
function fitSides(options: CeilingMember[][]): CeilingMember[] | undefined {
  const graph: number[][] = Array.from({ length: options.length * 2 }, () => []);
  const reverse: number[][] = graph.map(() => []);
  const imply = (a: number, b: number) => { graph[a].push(b); reverse[b].push(a); };
  options.forEach((xs, i) => { if (xs.length === 1) imply(2 * i + 1, 2 * i); });
  for (let i = 0; i < options.length; i++) for (let j = i + 1; j < options.length; j++) {
    options[i].forEach((a, p) => options[j].forEach((b, q) => {
      if (solidOverlap(a, b)) { imply(2 * i + p, (2 * j + q) ^ 1); imply(2 * j + q, (2 * i + p) ^ 1); }
    }));
  }
  const seen = new Set<number>(), order: number[] = [];
  const visit = (n: number) => { if (seen.has(n)) return; seen.add(n); graph[n].forEach(visit); order.push(n); };
  graph.forEach((_, n) => visit(n));
  const components = graph.map(() => -1);
  const assign = (n: number, c: number) => { if (components[n] !== -1) return; components[n] = c; reverse[n].forEach(p => assign(p, c)); };
  let component = 0;
  for (const n of order.reverse()) if (components[n] === -1) assign(n, component++);
  if (options.some((_, i) => components[2 * i] === components[2 * i + 1])) return undefined;
  return options.map((xs, i) => xs[components[2 * i] > components[2 * i + 1] ? 0 : 1]);
}

export function buildCeiling(r: ResolvedCeiling): CeilingMade {
  if (r.missing.length) fail(`${r.input.tag}: give ${words(r.missing)} before making the ceiling.`);
  const w = r.input, [D, t] = r.joists.size!, spacing = r.joists.spacing!, end = r.joists.set_out_from === "end";
  if (t - spacing > E) fail(`${w.tag}: joists at those centres would overlap; give centres at least the joist thickness.`);
  const rooms: CeilingRoom[] = roomsOf(r.poly, r.internal).map((b, i) => {
    const dx = b.x1 - b.x0, dy = b.y1 - b.y0, dir = r.joists.direction ?? (dx < dy ? "x" : "y");
    return { ...b, tag: `room${i + 1}`, direction: dir, why: r.joists.direction ? "direction given" : dx === dy ? "equal sides; y chosen for a repeatable set-out" : `${dir} is the short way (${Math.min(dx, dy)} against ${Math.max(dx, dy)} mm)` };
  });
  if (!rooms.length) fail(`${w.tag}: the outline encloses no room; give a closed outline instead.`);
  const lanes: Lane[] = [], results: { n: number; result: string }[] = [];
  for (const b of rooms) {
    const ax = b.direction, lo = ax === "x" ? b.y0 : b.x0, hi = ax === "x" ? b.y1 : b.x1;
    if (2 * t - (hi - lo) > E) fail(`${w.tag}: ${b.tag} is too narrow for its edge joists; give a wider room or smaller stated section.`);
    for (const s of stations(lo, hi, t, spacing, end)) lanes.push({ id: `${b.tag}-J-${s.key}`, line: `${b.tag}-J-${s.key}`, axis: ax, c: s.c, a: ax === "x" ? b.x0 : b.y0, b: ax === "x" ? b.x1 : b.y1, room: b.tag, boundary: s.boundary });
  }
  // Collinear rooms with the same set-out share a continuous run over their common wall.
  for (let i = 0; i < lanes.length; i++) for (let j = lanes.length - 1; j > i; j--) {
    const a = lanes[i], b = lanes[j];
    if (a.axis === b.axis && Math.abs(a.c - b.c) < E && (Math.abs(a.b - b.a) < E || Math.abs(b.b - a.a) < E)) {
      a.a = Math.min(a.a, b.a); a.b = Math.max(a.b, b.b); lanes.splice(j, 1);
      j = lanes.length; // The extended interval can now meet a previously visited interval.
    }
  }
  // At an inside corner a room edge can be the far face of a through plate.
  // Reach across that actual plate, rather than stopping with no bearing on it.
  const reachPlates = (l: Lane, thickness: number) => {
    const ss = wallSupports(l.axis, l.c, thickness, [...r.walls, ...r.internal]);
    if (!ss.some(s => Math.abs(s.at_mm - l.a) < E)) {
      const s = ss.find(s => Math.abs(s.at_mm + s.width_mm / 2 - l.a) < E);
      if (s) l.a = s.at_mm - s.width_mm / 2;
    }
    if (!ss.some(s => Math.abs(s.at_mm - l.b) < E)) {
      const s = ss.find(s => Math.abs(s.at_mm - s.width_mm / 2 - l.b) < E);
      if (s) l.b = s.at_mm + s.width_mm / 2;
    }
  };
  for (const l of lanes) reachPlates(l, t);
  (w.overrides ?? []).forEach((o, i) => {
    const say = (result: string) => results.push({ n: i + 1, result });
    // Facts expose lap pieces and opening tails; every piece targets its run,
    // including shortened public ids. Keep exact run matches first.
    const m = lanes.find(m => m.id === o.member || solidId(m.id) === o.member) ?? lanes.find(m =>
      ["near", "far", ...Array.from({ length: 41 }, (_, k) => `p${k + 1}`)].some(suffix => solidId(`${m.id}-${suffix}`) === o.member));
    const room = rooms.find(b => b.tag === o.room);
    if (o.do !== "add" && !m) return say(`no longer fits: there is no joist run ${o.member ?? "named"} now`);
    if (o.do === "remove") { lanes.splice(lanes.indexOf(m!), 1); return say("done"); }
    if (o.do === "move" && o.by === undefined) return say("not done: give by in mm across the joist run");
    if (o.do === "add" && (!room || o.at === undefined)) return say("not done: give room and at, the plan coordinate of the new centre");
    const q: Lane = o.do === "add" ? { id: `${room!.tag}-A-${o.at}`, axis: room!.direction, c: o.at!, a: room!.direction === "x" ? room!.x0 : room!.y0, b: room!.direction === "x" ? room!.x1 : room!.y1, room: room!.tag } : { ...m!, c: rounded(m!.c + (o.do === "move" ? o.by! : (o.side === "start" ? -t : t))), id: o.do === "move" ? m!.id : `${m!.id}-d${i + 1}`, boundary: false };
    const rect = laneRect(q, t);
    const clash = lanes.find(l => l !== (o.do === "move" ? m : undefined) && rectOverlap(rect, laneRect(l, t)));
    if (!rectInside(rect, r.poly) || clash) return say(`no longer fits: ${clash ? `it would overlap ${clash.id}` : "it would pass the outline"}`);
    // (his own runs are fixed: the near-joist rule below never leaves one out or moves it)
    q.owner = true; q.line = q.id;
    if (o.do === "move") Object.assign(m!, q); else { lanes.push(q); if (o.do === "double") m!.owner = true; }
    say("done");
  });
  const members: CeilingMember[] = [], joins: CeilingJoin[] = [], memberOrder = new Map<string, number>();
  const add = (id: string, name: string, ax: "x" | "y", a: number, b: number, c: number, size: [number, number], z: number, room?: string) => {
    if (b - a < 1) fail(`${w.tag}: ${id} leaves less than 1 mm of timber; move the opening or member instead.`);
    if ((name === "Ceiling joist" || name === "Trimming joist") && r.joists.max_length !== undefined && b - a > r.joists.max_length + E) fail(`${w.tag}: ${id}'s cut length exceeds the stated stock length; give longer stock or different wall joins instead.`);
    const rect = laneRect({ id, axis: ax, a, b, c, room: room ?? "" }, size[1]);
    if (!rectInside(rect, r.poly)) fail(`${w.tag}: ${id} runs outside the outline; move it or give separate ceiling areas instead.`);
    const m: CeilingMember = { ...rect, id, name, axis: ax, z0: z, z1: z + size[0], length_mm: b - a, section_mm: size, ...(room ? { room } : {}) };
    memberOrder.set(id, memberOrder.size); members.push(m); return m;
  };
  const headers: CeilingMember[] = [];
  const holes: Rect[] = [];
  for (const o of w.openings ?? []) {
    const hole: Rect = { x0: o.at[0], y0: o.at[1], x1: o.at[0] + o.length, y1: o.at[1] + o.width };
    const b = rooms.find(b => hole.x0 > b.x0 && hole.x1 < b.x1 && hole.y0 > b.y0 && hole.y1 < b.y1);
    if (!b) fail(`${w.tag}: ${o.tag} crosses a room edge; give an opening within one room instead.`);
    const room = b!, ax = room.direction, across = ax === "x" ? [hole.y0, hole.y1] : [hole.x0, hole.x1], along = ax === "x" ? [hole.x0, hole.x1] : [hole.y0, hole.y1];
    const tr = o.trimmer!.size!, tj = o.trimming_joist!.size!;
    if (o.clear_height !== undefined && o.clear_height < D) fail(`${w.tag}: ${o.tag}'s clear height is less than the joist depth; give a height covering that depth instead.`);
    if (tr[0] !== D || tj[0] !== D) fail(`${w.tag}: ${o.tag}'s framing has a different depth from the joists; give equal depths or a separate connection detail instead.`);
    const outer = ax === "x" ? { x0: hole.x0 - tr[1], x1: hole.x1 + tr[1], y0: hole.y0 - tj[1], y1: hole.y1 + tj[1] } : { x0: hole.x0 - tj[1], x1: hole.x1 + tj[1], y0: hole.y0 - tr[1], y1: hole.y1 + tr[1] };
    if (!rectInside(outer, r.poly) || [...r.walls, ...r.internal].some(l => rectOverlap(outer, wallRect(l)))) fail(`${w.tag}: ${o.tag}'s framing reaches a wall or the outline; move it within the room instead.`);
    if (holes.some(h => rectOverlap(outer, h))) fail(`${w.tag}: ${o.tag} meets another opening; separate their framing instead.`);
    holes.push(outer);
    const a = ax === "x" ? room.x0 : room.y0, e = ax === "x" ? room.x1 : room.y1;
    for (const [label, c] of [["near", across[0] - tj[1] / 2], ["far", across[1] + tj[1] / 2]] as const) {
      const l: Lane = { id: `${o.tag}-TJ-${label}`, axis: ax, a, b: e, c, room: room.tag };
      reachPlates(l, tj[1]);
      add(l.id, "Trimming joist", ax, l.a, l.b, c, tj, r.height, room.tag);
    }
    for (const [label, c] of [["near", along[0] - tr[1] / 2], ["far", along[1] + tr[1] / 2]] as const) headers.push(add(`${o.tag}-T-${label}`, "Trimmer", ax === "x" ? "y" : "x", across[0], across[1], c, tr, r.height, room.tag));
    for (let i = lanes.length - 1; i >= 0; i--) {
      const l = lanes[i]; if (l.axis !== ax || !rectOverlap(laneRect(l, t), outer)) continue;
      if (l.a < a - E || l.b > e + E) fail(`${w.tag}: ${o.tag} meets a joist continuing through another room; split that ceiling at its wall first.`);
      lanes.splice(i, 1);
      if (l.c - t / 2 >= across[0] - E && l.c + t / 2 <= across[1] + E) lanes.push({ ...l, id: `${l.id}-near`, b: along[0] - tr[1] }, { ...l, id: `${l.id}-far`, a: along[1] + tr[1] });
    }
  }
  // Beams are square sticks above the joists; their support figures refer to the wall lines below.
  const beams: CeilingMember[] = [];
  for (const [key, name] of [["hanging_beams", "Hanging beam"], ["strutting_beams", "Strutting beam"], ["counter_beams", "Counter beam"]] as const) for (const b of w[key] ?? []) {
    const ax = axisOf(b.from, b.to);
    if (!ax) fail(`${w.tag}: ${b.tag} is diagonal or has no length; give a beam line along x or y instead.`);
    const a = ax === "x" ? Math.min(b.from[0], b.to[0]) : Math.min(b.from[1], b.to[1]), e = ax === "x" ? Math.max(b.from[0], b.to[0]) : Math.max(b.from[1], b.to[1]);
    const z = b.underside ?? r.height + D;
    if (key === "hanging_beams" && Math.abs(z - r.height - D) > E) fail(`${w.tag}: ${b.tag} is separated from the joist tops; give its underside at the joist tops or a separate hanging detail instead.`);
    const m = add(b.tag, name, ax!, a, e, ax === "x" ? b.from[1] : b.from[0], b.size!, z);
    m.supports = wallSupports(ax!, ax === "x" ? b.from[1] : b.from[0], b.size![1], [...r.walls, ...r.internal]).filter(s => s.at_mm >= a && s.at_mm <= e).sort((p, q) => p.at_mm - q.at_mm);
    if (m.supports.length < 2) fail(`${w.tag}: ${b.tag} has fewer than two wall lines under its length; extend it to stated walls or give a different beam line instead.`);
    beams.push(m);
  }
  const extraSupports = (l: Lane, thickness = t): Support[] => [...headers, ...beams.filter(b => b.name === "Hanging beam")].flatMap(b => {
    if (b.axis === l.axis || l.c - thickness / 2 < (l.axis === "x" ? b.y0 : b.x0) - E || l.c + thickness / 2 > (l.axis === "x" ? b.y1 : b.x1) + E) return [];
    return [{ tag: b.id, kind: b.name === "Trimmer" ? "trimmer" as const : "beam" as const, at_mm: l.axis === "x" ? (b.x0 + b.x1) / 2 : (b.y0 + b.y1) / 2, width_mm: b.section_mm[1] }];
  });
  // A common run closer than its own thickness to a fixed member beside it is left out, and the bigger space that
  // leaves is shared with the next runs (joist-gaps.ts). Fixed: each room's edge joists, the trimming joists and the
  // runs he placed, moved or doubled. Laps, ties, spans and facts below all use the final runs.
  const omitted: string[] = [];
  for (const ax of ["x", "y"] as const) {
    const across = (m: Rect): [number, number] => ax === "x" ? [m.y0, m.y1] : [m.x0, m.x1], along = (m: Rect): [number, number] => ax === "x" ? [m.x0, m.x1] : [m.y0, m.y1];
    const groups = new Map<string, Lane[]>();
    for (const l of lanes) if (l.axis === ax && !l.boundary && !l.owner) groups.set(l.line ?? l.id, [...(groups.get(l.line ?? l.id) ?? []), l]);
    if (!groups.size) continue;
    const regular: GapLine[] = [...groups].map(([id, ls]) => ({ id, c: ls[0].c, a: Math.min(...ls.map(l => l.a)), b: Math.max(...ls.map(l => l.b)) }));
    const fixed: GapFixed[] = [
      ...lanes.filter(l => l.axis === ax && (l.boundary || l.owner)).map(l => ({ id: l.id, what: l.owner ? "your joist" : "edge joist", c0: l.c - t / 2, c1: l.c + t / 2, a: l.a, b: l.b })),
      ...members.filter(m => m.name === "Trimming joist" && m.axis === ax).map(m => { const [c0, c1] = across(m), [a, b] = along(m); return { id: m.id, what: "trimming joist", c0, c1, a, b }; }),
    ];
    const supportsAt = (l: Lane, c: number) => [...wallSupports(ax, c, t, [...r.walls, ...r.internal]).map(s => `${s.tag}@${s.at_mm}`), ...extraSupports({ ...l, c }).map(s => s.tag)].sort().join();
    const free = (line: GapLine, to: number): string | undefined => {
      for (const l of groups.get(line.id)!) {
        const rect = laneRect({ ...l, c: rounded(to) }, t);
        if (!rectInside(rect, r.poly)) return `${line.id} would pass the outline`;
        const hit = members.find(m => (m.name === "Trimming joist" || m.name === "Trimmer") && rectOverlap(rect, m));
        if (hit) return `${line.id} would meet ${hit.id}`;
        if (supportsAt(l, l.c) !== supportsAt(l, rounded(to))) return `${line.id} would not cross the same walls, beams or trimmers there`;
      }
      return undefined;
    };
    const got = shareGaps({ regular, fixed, t, spacing, free });
    for (let i = lanes.length - 1; i >= 0; i--) {
      const l = lanes[i], key = l.line ?? l.id;
      if (l.axis !== ax || !groups.has(key)) continue;
      if (got.out.has(key)) lanes.splice(i, 1);
      else if (got.moved.has(key)) l.c = rounded(got.moved.get(key)!);
    }
    omitted.push(...got.said);
  }
  const lapOptions: CeilingMember[][] = [];
  for (const l of lanes) {
    const ws = wallSupports(l.axis, l.c, t, [...r.walls, ...r.internal]);
    const supports = [...ws, ...extraSupports(l)].sort((a, b) => a.at_mm - b.at_mm);
    // A trimmed tail ends at a header face: include that header's centre beyond its cut end.
    const supported = supports.filter(s => s.at_mm >= l.a - (s.kind === "trimmer" ? s.width_mm / 2 + E : E) && s.at_mm <= l.b + (s.kind === "trimmer" ? s.width_mm / 2 + E : E));
    if (supported.length < 2) fail(`${w.tag}: ${l.id} has fewer than two supports; give wall lines or a trimming detail at both ends instead.`);
    const candidates = wallSupports(l.axis, l.c, t, r.internal).filter(s => s.at_mm > l.a + E && s.at_mm < l.b - E).sort((a, b) => a.at_mm - b.at_mm);
    const cfg = r.joists.joins, lap = cfg?.kind === "lap" ? cfg.lap_length! : 0;
    const chosen: Support[] = cfg?.walls ? candidates.filter(s => cfg.walls!.includes(s.tag)) : [];
    if (r.joists.max_length !== undefined && !cfg?.walls) {
      let a = l.a;
      while (l.b - a > r.joists.max_length + E) {
        const next = candidates.filter(s => s.at_mm > a + lap / 2 + E && s.at_mm + lap / 2 - a <= r.joists.max_length! + E).at(-1);
        if (!next) fail(`${w.tag}: ${l.id} cannot reach another internal wall within the stated length; give longer stock or another support instead.`);
        chosen.push(next!); a = next!.at_mm - lap / 2;
      }
    }
    const stops = [l.a, ...chosen.map(s => s.at_mm), l.b];
    const ids: string[] = [];
    for (let k = 0; k + 1 < stops.length; k++) {
      const a = stops[k] - (k ? lap / 2 : 0), b = stops[k + 1] + (k + 2 < stops.length ? lap / 2 : 0);
      const id = stops.length > 2 ? `${l.id}-p${k + 1}` : l.id;
      const m = add(id, "Ceiling joist", l.axis, a, b, l.c, [D, t], r.height, l.room);
      const options = (lap && k % 2 ? [l.c + t, l.c - t] : [l.c]).map(c => {
        const actual = [...wallSupports(l.axis, c, t, [...r.walls, ...r.internal]), ...extraSupports({ ...l, c })];
        return { ...m, ...laneRect({ ...l, a, b, c }, t), supports: actual.filter(s => s.at_mm >= stops[k] - (s.kind === "trimmer" ? s.width_mm / 2 + E : E) && s.at_mm <= stops[k + 1] + (s.kind === "trimmer" ? s.width_mm / 2 + E : E)).sort((p, q) => p.at_mm - q.at_mm) };
      }).filter(q => rectInside(q, r.poly) && [chosen[k - 1], chosen[k]].every(s => !s || q.supports.some(p => p.kind === "wall" && p.tag === s.tag)));
      if (!options.length) fail(`${w.tag}: ${id}'s join over ${chosen[k - 1]?.tag ?? chosen[k]?.tag} has no wall contact within the outline; give a different join detail or joist set-out instead.`);
      if (lap && k % 2) { members.pop(); lapOptions.push(options); }
      else Object.assign(m, options[0]);
      ids.push(id);
    }
    chosen.forEach((s, k) => joins.push({ joist: l.id, wall: s.tag, kind: cfg!.kind, at_mm: s.at_mm, from_mm: s.at_mm - lap / 2, to_mm: s.at_mm + lap / 2, length_mm: lap, members: [ids[k], ids[k + 1]] }));
  }
  for (const tag of r.joists.joins?.walls ?? []) if (!joins.some(j => j.wall === tag)) fail(`${w.tag}: no joist run crosses ${tag} for the requested join; give a crossed internal wall or a different joist direction instead.`);
  const endProblem = (m: CeilingMember) => {
    const a = m.axis === "x" ? m.x0 : m.y0, b = m.axis === "x" ? m.x1 : m.y1, ss = m.supports ?? [];
    const start = ss.some(s => s.kind === "trimmer" ? Math.abs(s.at_mm + s.width_mm / 2 - a) <= E : s.at_mm - s.width_mm / 2 <= a + E && s.at_mm + s.width_mm / 2 > a + E);
    const finish = ss.some(s => s.kind === "trimmer" ? Math.abs(s.at_mm - s.width_mm / 2 - b) <= E : s.at_mm + s.width_mm / 2 >= b - E && s.at_mm - s.width_mm / 2 < b - E);
    const joinedStart = joins.some(j => j.members[1] === m.id && ss.some(s => s.kind === "wall" && s.tag === j.wall));
    const joinedEnd = joins.some(j => j.members[0] === m.id && ss.some(s => s.kind === "wall" && s.tag === j.wall));
    return !start && !joinedStart ? "start" : !finish && !joinedEnd ? "far" : undefined;
  };
  if (members.length + lapOptions.length > MAX_CEILING_PARTS) fail(`${w.tag}: the ceiling has ${members.length + lapOptions.length} solid members before battens; give two smaller ceilings instead of more than ${MAX_CEILING_PARTS}.`);
  const clearLaps = lapOptions.map(xs => xs.filter(q => !endProblem(q) && !members.some(p => solidOverlap(q, p))));
  if (clearLaps.some(xs => !xs.length)) fail(`${w.tag}: a lap piece has no clear side; give a different join detail or joist set-out instead.`);
  const laps = fitSides(clearLaps);
  if (!laps) fail(`${w.tag}: the stated laps have no complete arrangement of clear sides; give a different join detail or joist set-out instead.`);
  members.push(...laps!);
  members.sort((a, b) => memberOrder.get(a.id)! - memberOrder.get(b.id)!);
  // Check physical ends before producing facts, including opening framing and shifted lap pieces.
  for (const m of members.filter(m => m.name === "Ceiling joist" || m.name === "Trimming joist")) {
    const axis = m.axis as "x" | "y", a = axis === "x" ? m.x0 : m.y0, b = axis === "x" ? m.x1 : m.y1;
    if (m.name === "Trimming joist") {
      const l: Lane = { id: m.id, axis, a, b, c: axis === "x" ? (m.y0 + m.y1) / 2 : (m.x0 + m.x1) / 2, room: m.room! };
      m.supports = [...wallSupports(axis, l.c, m.section_mm[1], [...r.walls, ...r.internal]), ...extraSupports(l, m.section_mm[1])]
        .filter(s => s.at_mm >= a - E && s.at_mm <= b + E).sort((p, q) => p.at_mm - q.at_mm);
    }
    // Laps extend beyond the wall by half their stated length; that end is joined
    // to the adjacent piece, which must also contact this same wall.
    const badEnd = endProblem(m);
    if (badEnd) fail(`${w.tag}: ${m.id} has no support at its ${badEnd} end; give wall lines or a trimming detail at both ends instead.`);
  }
  for (const b of beams.filter(m => m.name === "Hanging beam")) if (!members.some(m => (m.name === "Ceiling joist" || m.name === "Trimming joist") && m.axis !== b.axis && rectOverlap(m, b))) fail(`${w.tag}: ${b.id} crosses no joists; give a hanging beam line across the joists instead.`);
  const tieOptions: CeilingMember[][] = [];
  for (const b of [...(w.hanging_beams ?? []), ...(w.strutting_beams ?? []), ...(w.counter_beams ?? [])]) if (b.fixing) {
    const beam = beams.find(m => m.id === b.tag)!, fx = b.fixing, [width, thick] = fx.size!;
    if (beam.name !== "Hanging beam") fail(`${w.tag}: ties on ${b.tag} are not built yet; give ties on a hanging beam instead.`);
    if (fx.length! <= D || fx.length! > D + b.size![0] + E) fail(`${w.tag}: ${b.tag}'s tie does not finish within the beam depth above the joists; give a length that reaches into that depth instead.`);
    const cross = members.filter(m => (m.name === "Ceiling joist" || m.name === "Trimming joist") && m.axis !== beam.axis && rectOverlap(m, beam));
    for (const m of cross) {
      const side = beam.axis === "x" ? { x0: m.x1, x1: m.x1 + width, y0: beam.y0 - thick, y1: beam.y0 } : { y0: m.y1, y1: m.y1 + width, x0: beam.x0 - thick, x1: beam.x0 };
      const opposite = beam.axis === "x" ? { ...side, x0: m.x0 - width, x1: m.x0 } : { ...side, y0: m.y0 - width, y1: m.y0 };
      const options: CeilingMember[] = [side, opposite].map(box => ({ ...box, id: `${b.tag}-${m.id}-tie`, name: fx.kind === "bought_tie" ? "Bought tie" : "Timber tie", axis: "z" as const, z0: r.height, z1: r.height + fx.length!, length_mm: fx.length!, section_mm: [width, thick] as [number, number], ...(fx.kind === "bought_tie" ? { material: "steel" as const } : {}) }))
        .filter(q => rectInside(q, r.poly) && !members.some(p => solidOverlap(q, p)) && !(w.openings ?? []).some(o => rectOverlap(q, { x0: o.at[0], y0: o.at[1], x1: o.at[0] + o.length, y1: o.at[1] + o.width })));
      // Ties start at the joist underside, so any positive plan intrusion
      // obstructs every permitted opening clear height, even before it is supplied.
      if (!options.length) fail(`${w.tag}: the tie beside ${m.id} has no clear side; give a different stated tie detail or adjust the joist set-out instead.`);
      tieOptions.push(options);
    }
  }
  if (members.length + tieOptions.length > MAX_CEILING_PARTS) fail(`${w.tag}: the ceiling has ${members.length + tieOptions.length} solid members before battens; give two smaller ceilings instead of more than ${MAX_CEILING_PARTS}.`);
  const ties = fitSides(tieOptions);
  if (!ties) fail(`${w.tag}: the stated ties have no complete arrangement of clear sides; give a different stated tie detail or adjust the joist set-out instead.`);
  members.push(...ties!);
  // Under the joists, flat battens run across them and stop at clear holes.
  const battenStart = members.length;
  if (battenStart > MAX_CEILING_PARTS) fail(`${w.tag}: the ceiling has ${battenStart} solid members before battens; give two smaller ceilings instead of more than ${MAX_CEILING_PARTS}.`);
  if (r.battens) {
    const [width, thick] = r.battens.size!, s = r.battens.spacing!;
    if (width - s > E) fail(`${w.tag}: battens at those centres would overlap; give centres at least their laid width instead.`);
    for (const b of rooms) {
      const ax = b.direction === "x" ? "y" : "x", lo = ax === "x" ? b.y0 : b.x0, hi = ax === "x" ? b.y1 : b.x1;
      for (const st of stations(lo, hi, width, s, false, r.battens.first === undefined ? undefined : r.battens.first + width / 2)) {
        let ranges = [[ax === "x" ? b.x0 : b.y0, ax === "x" ? b.x1 : b.y1]];
        // Below the joist undersides the plates still occupy their full footprints.
        // Stop square at their faces, including internal plates, without ripping a batten narrower.
        for (const wall of [...r.walls, ...r.internal]) {
          const wr = wallRect(wall);
          const cr = ax === "x" ? [wr.y0, wr.y1] : [wr.x0, wr.x1];
          if (st.c + width / 2 <= cr[0] + E || st.c - width / 2 >= cr[1] - E) continue;
          const hr = ax === "x" ? [wr.x0, wr.x1] : [wr.y0, wr.y1];
          ranges = ranges.flatMap(([a, e]) => hr[1] <= a || hr[0] >= e ? [[a, e]] : [[a, Math.min(e, hr[0])], [Math.max(a, hr[1]), e]].filter(([p, q]) => q - p >= 1));
        }
        for (const o of w.openings ?? []) {
          const cr = ax === "x" ? [o.at[1], o.at[1] + o.width] : [o.at[0], o.at[0] + o.length];
          if (st.c + width / 2 <= cr[0] + E || st.c - width / 2 >= cr[1] - E) continue;
          const hr = ax === "x" ? [o.at[0], o.at[0] + o.length] : [o.at[1], o.at[1] + o.width];
          ranges = ranges.flatMap(([a, e]) => hr[1] <= a || hr[0] >= e ? [[a, e]] : [[a, Math.min(e, hr[0])], [Math.max(a, hr[1]), e]].filter(([p, q]) => q - p >= 1));
        }
        ranges.forEach(([a, e], i) => add(`${b.tag}-B-${st.key}-${i + 1}`, "Ceiling batten", ax, a, e, st.c, [thick, width], r.height - thick, b.tag));
      }
    }
  }
  // Validate all final sticks, including laps and owner changes; nothing is silently discarded.
  for (const o of w.openings ?? []) {
    const hole = { x0: o.at[0], y0: o.at[1], x1: o.at[0] + o.length, y1: o.at[1] + o.width };
    for (const m of members) if (rectOverlap(hole, m) && m.z1 > r.height + E) {
      if (o.clear_height === undefined) fail(`${w.tag}: give ${o.tag}'s clear height above the joist underside to check ${m.id} over its hole.`);
      if (m.z0 < r.height + o.clear_height! - E) fail(`${w.tag}: ${o.tag}'s clear height is blocked by ${m.id}; change the stated beam, fixing or opening detail instead.`);
    }
  }
  for (let i = 0; i < members.length; i++) {
    const a = members[i];
    if (!rectInside(a, r.poly)) fail(`${w.tag}: ${a.id} passes the outline; give a different line or fixing size instead.`);
    for (let j = i + 1; j < members.length; j++) {
      const b = members[j];
      if (Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0) > 0.001 && rectOverlap(a, b)) fail(`${w.tag}: ${a.id} overlaps ${b.id}; move the member, opening or join instead.`);
    }
  }
  const batten_family = members.length > MAX_CEILING_PARTS ? members.splice(battenStart) : [];
  if (members.length > MAX_CEILING_PARTS) fail(`${w.tag}: the ceiling has ${members.length} solid members before battens; give two smaller ceilings instead of more than ${MAX_CEILING_PARTS}.`);
  for (const m of [...members, ...batten_family]) {
    m.id = solidId(m.id);
    for (const s of m.supports ?? []) if (s.kind !== "wall") s.tag = solidId(s.tag);
  }
  for (const j of joins) j.members = j.members.map(solidId);
  const toWorld = (p: P2): P2 => {
    const phi = (w.site?.turn ?? 0) * Math.PI / 180, [x, y] = w.site?.origin ?? [0, 0];
    return [rounded(x + Math.cos(phi) * p[0] - Math.sin(phi) * p[1]), rounded(y + Math.sin(phi) * p[0] + Math.cos(phi) * p[1])];
  };
  const parts: ModelPart[] = members.map(m => {
    const [x, y] = toWorld([m.x0, m.y0]);
    return { id: m.id, name: m.name, material: m.material ?? w.material ?? "pine", grain: m.axis, stock: { type: "box", size: [rounded(m.x1 - m.x0), rounded(m.y1 - m.y0), rounded(m.z1 - m.z0)] }, at: [x, y, rounded(m.z0)], ...(w.site?.turn ? { rot: [0, 0, w.site.turn] as Vec3 } : {}), apart: [0, 0, m.name === "Ceiling batten" ? -250 : m.name.includes("beam") ? 350 : 0] };
  });
  const payload: ModelPayload = { parts, note: `${w.tag}: flat ceiling, joists ${section([D, t])} at ${spacing} centres; lengths square end to square end${batten_family.length ? "; battens counted separately" : ""}`.slice(0, 200), made_by: { recipe: CEILING_RECIPE, params: JSON.parse(JSON.stringify(w)) as Record<string, RecipeValue> } };
  const problem = modelProblem(payload); if (problem) fail(`The ceiling cannot be saved (${problem.replace(/[.!]+$/g, "")}); reduce its extent or description instead.`);
  const geom = { rooms, members, joins, r, batten_family };
  return { payload, geom, facts: factsOf(geom, results, omitted) };
}

function factsOf(g: { rooms: CeilingRoom[]; members: CeilingMember[]; joins: CeilingJoin[]; r: ResolvedCeiling; batten_family: CeilingMember[] }, overrides: { n: number; result: string }[], omitted: string[] = []) {
  const all = [...g.members, ...g.batten_family], r = g.r;
  const lengths = new Map<string, { kind: string; section_mm: [number, number]; length_mm: number; count: number }>();
  const totals = new Map<string, { section: string; members: number; total_mm: number; metres: number }>();
  for (const m of all) {
    const key = `${m.name}/${section(m.section_mm)}/${m.length_mm}`;
    const group = lengths.get(key) ?? { kind: m.name, section_mm: m.section_mm, length_mm: rounded(m.length_mm), count: 0 }; group.count++; lengths.set(key, group);
    if (!m.material) {
      const sec = section(m.section_mm), tot = totals.get(sec) ?? { section: sec, members: 0, total_mm: 0, metres: 0 };
      tot.members++; tot.total_mm = rounded(tot.total_mm + m.length_mm); tot.metres = tot.total_mm / 1000; totals.set(sec, tot);
    }
  }
  const spans = (m: CeilingMember) => {
    const supports = m.supports ?? [];
    return { member: m.id, supports, spans_mm: supports.slice(1).map((s, i) => rounded(s.at_mm - supports[i].at_mm)) };
  };
  const setout = all.filter(m => m.name === "Ceiling joist" || m.name === "Trimming joist").map(m => {
    const b = g.rooms.find(b => b.tag === m.room)!;
    const c = m.axis === "x" ? (m.y0 + m.y1) / 2 : (m.x0 + m.x1) / 2;
    return { member: m.id, room: m.room!, axis: m.axis, plan_centre_mm: rounded(c), from_set_out_mm: rounded(r.joists.set_out_from === "end" ? (m.axis === "x" ? b.y1 : b.x1) - c : c - (m.axis === "x" ? b.y0 : b.x0)) };
  });
  return {
    ceiling: r.input.tag,
    measured: "Member lengths are square end to square end along the grain; trimmers are between the trimming joists' inside faces; opening sizes are the clear hole; opening clear_height is measured above the joist underside and is required when a beam crosses the hole; joist running sizes are centres from each room's set-out edge; spans are between support centre lines, including wall lines below hanging beams, and say nothing about member capacity; laps are the shared length beside the other piece, centred over the named wall; no overhang is built.",
    geometry: "x and y are the saved plan axes, z is above the floor; site.origin and site.turn place this plan on the arrangement; positions.from_mm and to_mm are minimum and maximum box corners in this plan, and angle_deg is the horizontal grain direction in the world plan.",
    underside_joists_mm: r.height,
    rooms: g.rooms,
    lengths: [...lengths.values()],
    members: Object.fromEntries([...new Set(all.map(m => m.name))].map(k => [k, all.filter(m => m.name === k).length])),
    joist_centres_mm: setout,
    joist_spans: all.filter(m => m.name === "Ceiling joist" || m.name === "Trimming joist").map(spans),
    beam_spans: all.filter(m => m.name.endsWith("beam")).map(spans),
    joins: g.joins,
    metres_by_section: [...totals.values()],
    positions: all.map(m => ({ member: m.id, from_mm: [m.x0, m.y0, m.z0], to_mm: [m.x1, m.y1, m.z1], axis: m.axis, angle_deg: (m.axis === "x" ? 0 : m.axis === "y" ? 90 : 0) + (r.input.site?.turn ?? 0), length_mm: m.length_mm, modelled: !g.batten_family.includes(m) })),
      ...(g.batten_family.length ? { batten_family: { count: g.batten_family.length, members: g.batten_family, note: "These battens are counted separately in these facts and saved parameters; the unchanged cut list, labels and layout include the solid members only." } } : {}),
    overrides,
    omitted,
    sources: r.from,
    notes: ["Pine is the display material unless another is stated.", "Hanging beam bearings and unrequested ties are not shown; beam spans use the wall lines below them.", "A bought tie is shown only as the stated rectangular strap; shaped hangers need a separate detail.", "Batten centres run from each room's start edge; battens stop at plate faces and clear holes, and any row wholly over a wall plate is omitted.", "A common joist closer than its own thickness to an edge joist, a trimming joist or one he placed is left out, and the next joists may move to share the bigger space; omitted says each case."],
    parts: g.members.length,
  };
}

export function makeCeilingFrame(raw: unknown): CeilingMade | { error: string; missing?: string[] } {
  try {
    const w = parseCeiling(raw), r = resolveCeiling(w);
    if (r.missing.length) return { error: `${w.tag}: give ${words(r.missing)} before making the ceiling.`, missing: r.missing };
    return buildCeiling(r);
  } catch (e) { if (e instanceof CeilingError) return { error: e.message }; throw e; }
}
