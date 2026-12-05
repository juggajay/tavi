// Timber subfloors. u runs along bearers, v across them, z up from ground; all millimetres.
// Every frame member is a square-cut solid. Flooring is a counted layout, never a fake slab.
import { z } from "zod";
import type { ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { FLOOR_RECIPE, MAKERS, modelProblem } from "../store/model.js";
import { EPS, area, difference, fitsRect, overlap, planProblem, strip, transpose, unique, type Interval, type Point, type Rect } from "./floor-plan.js";
import { type GapFixed, type GapLine, shareGaps } from "./joist-gaps.js";

const mm = (lo: number, hi: number) => z.number().finite().min(lo).max(hi);
const coord = mm(0, 30000), section = z.tuple([mm(19, 600), mm(10, 300)]);
const point = z.tuple([coord, coord]);
const tag = z.string().min(1).max(12).regex(/^[\w.-]+$/);
const grid = z.object({ lines: z.array(coord).min(2).max(160).optional(), spacing: mm(100, 10000).optional(), first: coord.optional(), last: coord.optional() }).strict();
const sized = z.object({ size: section.optional() }).strict();
const off = <T extends z.ZodType>(s: T) => z.union([s, z.literal(false)]).optional();
export const FLOOR_MEMBERS = {
  supports: z.object({ grid: grid.optional(), size: z.tuple([mm(50, 600), mm(50, 600)]).optional(), height: mm(10, 10000).optional(), material: z.enum(["pine", "hardwood", "concrete", "steel", "plain"]).optional() }).strict().optional(),
  bearer_direction: z.enum(["x", "y"]).optional(),
  bearers: z.object({ size: section.optional(), grid: grid.optional(), ends: z.literal("outline").optional(), stock_length: mm(100, 30000).optional(), joins: z.array(z.object({ line: coord, at: z.array(coord).min(1).max(30) }).strict()).max(160).optional() }).strict().optional(),
  joists: z.object({ size: section.optional(), spacing: mm(100, 1500).optional(), set_out_from: z.enum(["start", "end"]).optional(), ends: z.literal("outline").optional() }).strict().optional(),
  end_joists: off(z.object({ size: section.optional(), connections: z.enum(["bearers_only", "rim"]).optional().describe("State rim explicitly to count measured rim contact faces when an end joist has fewer than two bearer supports") }).strict()),
  rim: off(sized),
  blocking: off(z.object({ size: section.optional(), rows: z.array(coord).max(40).optional() }).strict()),
};
export const FLOOR_STYLE = z.object(FLOOR_MEMBERS).strict();
const creation = z.number().int().positive().max(1000000000).optional().describe("Saved double identity; retained across edits");
export const FLOOR_OVERRIDE = z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().max(40).optional().describe("A reported common joist piece ID targets its entire joist line"), by: mm(-30000, 30000).optional(), side: z.enum(["start", "end"]).optional(), at: coord.optional(), creation }).strict();
export const FLOOR = z.object({
  tag, title: z.string().max(120).optional(),
  outline: z.union([z.object({ length: mm(300, 30000), width: mm(300, 30000) }).strict(), z.object({ points: z.array(point).min(4).max(24) }).strict()]).optional(),
  at: z.tuple([mm(-15000, 15000), mm(-15000, 15000)]).optional(),
  floor_height: mm(38, 12000).optional(),
  ...FLOOR_MEMBERS,
  wall_lines: z.array(z.object({ at: coord, action: z.enum(["add", "double"]), side: z.enum(["start", "end"]).optional(), creation }).strict()).max(30).optional(),
  openings: z.array(z.object({ tag, at: point, length: mm(100, 10000), width: mm(100, 10000), trimmer: section.optional(), trimmer_pieces: z.number().int().min(1).max(3).optional(), trimming_joist: section.optional(), trimming_pieces: z.number().int().min(1).max(3).optional(), side_framing: z.enum(["independent", "shared"]).optional().describe("State shared on both openings to reuse identical full-length side members; independent side members must not overlap") }).strict()).max(12).optional(),
  flooring: off(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("sheets"), size: z.tuple([mm(100, 6000), mm(100, 3000)]), thickness: mm(5, 100), joints: z.array(coord).max(160), edge: z.literal("tongue_groove") }).strict(),
    z.object({ kind: z.literal("boards"), width: mm(30, 300), stock_length: mm(300, 30000), thickness: mm(10, 100), joints: z.array(coord).max(160) }).strict(),
  ])),
  material: z.enum(["pine", "hardwood", "oak", "walnut", "plain"]).optional(),
  style: z.object({ name: z.string().max(40), from: z.string().max(80).optional(), floor: FLOOR_STYLE.optional() }).strict().optional(),
  site: z.object({ item: z.string().max(200), arrangement: z.string().max(120), walls: z.array(z.string().max(40)).max(24), wall_bottom: mm(-12000, 12000), level: z.enum(["ground", "stump_top"]) }).strict().optional(),
  overrides: z.array(FLOOR_OVERRIDE).max(60).optional(), from: z.string().max(80).optional(),
}).strict();
export type FloorInput = z.infer<typeof FLOOR>;
export type FloorOverride = z.infer<typeof FLOOR_OVERRIDE>;
export class FloorError extends Error {}
const fail = (s: string): never => { throw new FloorError(s); };
export const round = (v: number) => Math.round(v * 1000) / 1000;
const words = (xs: string[]) => xs.join(", ");
export function parseFloor(raw: unknown): FloorInput {
  const p = FLOOR.safeParse(raw);
  if (p.success) {
    // Preserve legacy suffixes on first read, then persist identities before any edit.
    const actions = [...(p.data.wall_lines ?? []), ...(p.data.overrides ?? [])];
    const used = new Set(actions.flatMap(a => a.creation === undefined ? [] : [a.creation]));
    if (used.size !== actions.filter(a => a.creation !== undefined).length) return fail("The floor repeats a saved double identity; give distinct identities.");
    actions.forEach((a, n) => {
      if (("do" in a ? a.do : a.action) !== "double" || a.creation !== undefined) return;
      let id = n + 1; while (used.has(id)) id++;
      a.creation = id; used.add(id);
    });
    return p.data;
  }
  const e = p.error.issues[0];
  return fail(`The floor${e.path.length ? ` (${e.path.join(" ")})` : ""}: ${e.code === "unrecognized_keys" ? "that value is not supported; give only the named floor values" : `${e.message}; give this value in millimetres or the stated choices`}.`);
}
export type ResolvedFloor = { input: FloorInput; original: FloorInput; from: Record<string, string>; missing: string[] };
/** Resolve each leaf separately so a local spacing keeps a style's size and provenance. */
export function resolveFloor(w: FloorInput): ResolvedFloor {
  const input = structuredClone(w), from: Record<string, string> = {}, missing: string[] = [];
  function merge(own: Record<string, unknown>, style: Record<string, unknown>, path = ""): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(style), ...Object.keys(own)])) {
      const a = own[k], b = style[k], key = path ? `${path}.${k}` : k;
      if (a && typeof a === "object" && !Array.isArray(a) || a === undefined && b && typeof b === "object" && !Array.isArray(b)) out[k] = merge((a ?? {}) as Record<string, unknown>, (b ?? {}) as Record<string, unknown>, key);
      else if (a !== undefined || b !== undefined) { out[k] = a !== undefined ? a : b; from[key] = a !== undefined ? (w.from ? `given (${w.from})` : "given") : `style ${w.style!.name}${w.style?.from ? ` (${w.style.from})` : ""}`; }
    }
    return out;
  }
  Object.assign(input, merge(w as unknown as Record<string, unknown>, (w.style?.floor ?? {}) as Record<string, unknown>));
  if (w.site) for (const key of Object.keys(from)) if (key === "at" || key.startsWith("outline.")) from[key] = `wall arrangement ${w.site.arrangement}`;
  if (input.material === undefined) { input.material = "pine"; from.material = "shown as pine; no timber species was stated"; }
  const need = (value: unknown, label: string) => { if (value === undefined) missing.push(label); };
  need(input.outline, "the outline"); need(input.floor_height, "the floor top height above ground"); need(input.bearer_direction, "the bearer direction (x or y)");
  need(input.bearers?.size, "the bearer size"); need(input.bearers?.grid, "the bearer lines or spacing with first and last lines"); need(input.bearers?.ends, "the bearer ends (outline means cut flush to the outline)"); need(input.bearers?.stock_length, "the bearer stock length");
  need(input.supports?.grid, "the stump lines or spacing with first and last lines along each bearer");
  need(input.joists?.size, "the joist size"); need(input.joists?.spacing, "the joist centres"); need(input.joists?.set_out_from, "the joist set-out end"); need(input.joists?.ends, "the joist ends (outline means cut flush to the outline)");
  for (const [label, g] of [["bearer", input.bearers?.grid], ["stump", input.supports?.grid]] as const) if (g && !g.lines) { need(g.spacing, `the ${label} spacing`); need(g.first, `the first ${label} line`); need(g.last, `the last ${label} line`); }
  if (input.supports?.size) need(input.supports.height, "the stump height");
  if (input.supports?.height && !input.supports.size) missing.push("the stump section (or leave height out for marked points)");
  for (const k of ["end_joists", "rim", "blocking"] as const) { const g = input[k]; if (g) { need(g.size, `the ${k.replaceAll("_", " ")} size`); if (k === "blocking") need(input.blocking && input.blocking.rows, "the blocking row positions"); } }
  for (const o of input.openings ?? []) { need(o.trimmer, `${o.tag} trimmer size`); need(o.trimming_joist, `${o.tag} trimming joist size`); need(o.trimmer_pieces, `${o.tag} trimmer pieces at each end`); need(o.trimming_pieces, `${o.tag} trimming joist pieces at each side`); }
  return { input, original: w, from, missing };
}
function gridLines(g: z.infer<typeof grid>, label: string): number[] {
  if (g.lines && (g.spacing !== undefined || g.first !== undefined || g.last !== undefined)) fail(`${label}: give lines or spacing with first and last, leaving the other form out.`);
  const lines = g.lines ? [...g.lines] : Array.from({ length: Math.floor((g.last! - g.first!) / g.spacing! + EPS) + 1 }, (_, i) => round(g.first! + i * g.spacing!));
  if (!g.lines && Math.abs((lines.at(-1) ?? -1) - g.last!) > EPS) fail(`${label}: the spacing does not land on the last line; give explicit lines instead.`);
  if (lines.length < 2 || lines.length > 160 || unique(lines).length !== lines.length) fail(`${label}: give two to 160 distinct increasing lines.`);
  if (lines.some((v, i) => i > 0 && v <= lines[i - 1])) fail(`${label}: give the lines in increasing order.`);
  return lines;
}
export type FloorMember = { id: string; kind: "stump" | "bearer" | "joist" | "end_joist" | "rim" | "trimmer" | "trimming_joist" | "blocking"; rect: Rect; z: Interval; axis: "u" | "v" | "z"; size: Point; length_mm: number; centre_mm: number; supports: { id: string; at_mm: number }[]; spans_mm: number[]; overhangs_mm: number[]; angle_deg: number; at_mm: Vec3 };
export type FloorMade = { payload: ModelPayload; facts: ReturnType<typeof factsFor> & { wall_lines: { number: number; result: string }[]; end_connections: { member: string; rim: string; face_area_mm2: number }[] }; geom: { outline: Point[]; members: FloorMember[]; stumps: { id: string; u: number; v: number; top_mm: number }[]; flooring?: FlooringFamily }; input: FloorInput; from: Record<string, string> };
type FlooringFamily = { kind: "sheets" | "boards"; counted_only: true; thickness_mm: number; count: number; rows: number; area_mm2: number; area_m2: number; pieces: { id: string; row: number; rect: Rect; length_mm: number; width_mm: number }[]; note: string };

export function buildFloor(r: ResolvedFloor): FloorMade {
  if (r.missing.length) fail(`The floor needs ${words(r.missing)}; give all of these before building.`);
  const w = r.input, b = w.bearers!, j = w.joists!, sup = w.supports!, dir = w.bearer_direction!, [bd, bt] = b.size!, [jd, jt] = j.size!;
  const raw: Point[] = "points" in w.outline! ? w.outline.points : [[0, 0], [w.outline!.length, 0], [w.outline!.length, w.outline!.width], [0, w.outline!.width]];
  const problem = planProblem(raw); if (problem) fail(`${w.tag}: ${problem}; give one simple outline with right-angled corners.`);
  if (Math.min(...raw.map(p => p[0])) !== 0 || Math.min(...raw.map(p => p[1])) !== 0) fail(`${w.tag}: the outline must start at its minimum x and y of zero; use at to place it.`);
  const p = dir === "x" ? raw : transpose(raw), pt = transpose(p), U = Math.max(...p.map(q => q[0])), V = Math.max(...p.map(q => q[1]));
  const lines = gridLines(b.grid!, "Bearers"), along = gridLines(sup.grid!, "Stumps"), top = w.floor_height!, ft = w.flooring ? w.flooring.thickness : 0, stumpTop = top - ft - jd - bd, joistZ = top - ft - jd;
  if (stumpTop < 0) fail(`${w.tag}: the floor height leaves the stump tops below ground; give a greater floor height.`);
  if (sup.size && Math.abs(sup.height! - stumpTop) > 0.1) fail(`${w.tag}: the stump height and floor height disagree after the member depths; give matching heights.`);
  if (j.spacing! <= jt) fail(`${w.tag}: joists would overlap at those centres; give centres greater than their thickness.`);
  const members: FloorMember[] = [], stumps: FloorMade["geom"]["stumps"] = [], joins: { bearer: string; at_mm: number; support: string }[] = [], omitted: string[] = [];
  if (b.joins && (unique(b.joins.map(q => q.line)).length !== b.joins.length || b.joins.some(q => !lines.includes(q.line) || unique(q.at).length !== q.at.length))) fail(`${w.tag}: a join is duplicated or outside a bearer run; give each internal join once on its bearer line.`);
  const toWorld = (u: number, v: number, z: number): Vec3 => [round((w.at?.[0] ?? 0) + (dir === "x" ? u : v)), round((w.at?.[1] ?? 0) + (dir === "x" ? v : u)), round(z)];
  const supportsFor = (rect: Rect, axis: FloorMember["axis"], supports: FloorMember["supports"]) => supports.filter(s => {
    const m = members.find(m => m.id === s.id);
    // Bearer centres can lie beyond the cut ends while their faces still bear on it.
    if (axis === "v" && m?.kind === "bearer") return overlap(rect, m.rect);
    const start = axis === "u" ? rect[0] : rect[1], end = axis === "u" ? rect[2] : rect[3];
    return s.at_mm >= start - EPS && s.at_mm <= end + EPS;
  }).sort((a, c) => a.at_mm - c.at_mm);
  const add = (id: string, kind: FloorMember["kind"], rect: Rect, z: Interval, axis: FloorMember["axis"], supports: FloorMember["supports"] = []) => {
    rect = rect.map(round) as Rect; z = z.map(round) as Interval;
    if (!fitsRect(p, rect)) fail(`${w.tag}: ${id} crosses the outline; give a line or member size that fits inside it.`);
    if (rect[2] - rect[0] < 1 || rect[3] - rect[1] < 1 || z[1] - z[0] < 1) fail(`${w.tag}: ${id} leaves a piece under 1 mm; change the set-out.`);
    const size: Point = axis === "z" ? [rect[2] - rect[0], rect[3] - rect[1]] : [z[1] - z[0], axis === "u" ? rect[3] - rect[1] : rect[2] - rect[0]];
    const start = axis === "u" ? rect[0] : rect[1], end = axis === "u" ? rect[2] : rect[3];
    const ss = supportsFor(rect, axis, supports);
    const m: FloorMember = { id, kind, rect, z, axis, size, length_mm: round(axis === "z" ? z[1] - z[0] : end - start), centre_mm: round(axis === "u" ? (rect[1] + rect[3]) / 2 : j.set_out_from === "start" ? (rect[0] + rect[2]) / 2 : U - (rect[0] + rect[2]) / 2), supports: ss, spans_mm: ss.slice(1).map((s, i) => round(s.at_mm - ss[i].at_mm)), overhangs_mm: ss.length ? [round(ss[0].at_mm - start), round(end - ss.at(-1)!.at_mm)] : [], angle_deg: axis === "z" ? 90 : axis === "u" ? (dir === "x" ? 0 : 90) : (dir === "x" ? 90 : 0), at_mm: toWorld(rect[0], rect[1], z[0]) };
    if (members.some(q => q.id === id)) fail(`${w.tag}: member ids repeat; change the duplicate set-out value.`);
    const hit = members.find(q => overlap(q.rect, rect) && Math.min(q.z[1], z[1]) - Math.max(q.z[0], z[0]) > 0.01);
    if (hit) fail(`${w.tag}: ${id} overlaps ${hit.id}; change those lines or sizes.`);
    if (members.length >= MAKERS[FLOOR_RECIPE].most) fail(`${w.tag}: the frame reaches ${members.length + 1} members, above the ${MAKERS[FLOOR_RECIPE].most} limit; give two separate floors.`);
    members.push(m); return m;
  };
  for (const line of lines) {
    const runs = strip(p, line - bt / 2, line + bt / 2);
    if (!runs.length) fail(`${w.tag}: bearer line ${line} is outside the outline; give a line inside it.`);
    const given = b.joins?.find(q => q.line === line)?.at ?? [];
    if (given.some(x => !runs.some(([a, c]) => x > a && x < c))) fail(`${w.tag}: a join is outside a bearer run or at its end; give each internal join once on its bearer line.`);
    for (const [n, [a, c]] of runs.entries()) {
      const id = `b${line}-${n + 1}`, ss: FloorMember["supports"] = [];
      for (const u of along.filter(x => x >= a - EPS && x <= c + EPS)) {
        const sid = `s${line}-${u}`;
        if (!stumps.some(s => s.id === sid)) {
          stumps.push({ id: sid, u, v: line, top_mm: round(stumpTop) });
          if (sup.size) add(sid, "stump", [u - sup.size[0] / 2, line - sup.size[1] / 2, u + sup.size[0] / 2, line + sup.size[1] / 2], [0, sup.height!], "z");
        }
        ss.push({ id: sid, at_mm: u });
      }
      if (ss.length < 2) fail(`${w.tag}: ${id} has fewer than two stated stumps; give its support lines.`);
      const cuts = given.filter(x => x > a && x < c);
      for (const cut of cuts) { const s = ss.find(s => Math.abs(s.at_mm - cut) < EPS); if (!s) fail(`${w.tag}: the bearer join at ${cut} is not over a stump; give a join on a stated support line.`); joins.push({ bearer: id, at_mm: cut, support: s!.id }); }
      const ends = unique([a, ...cuts, c]);
      for (let k = 1; k < ends.length; k++) {
        if (ends[k] - ends[k - 1] > b.stock_length! + EPS) fail(`${w.tag}: ${id} has a piece longer than the stated stock; give joins over stumps or a longer stock length.`);
        const rect: Rect = [ends[k - 1], line - bt / 2, ends[k], line + bt / 2];
        const piece = add(`${id}-p${k}`, "bearer", rect, [stumpTop, joistZ], "u", ss);
        if (piece.supports.length < 2) fail(`${w.tag}: ${piece.id} has fewer than two stated stumps after splitting; single-stump bearer connections are not modeled, so give support lines or joins leaving two stated stumps per piece.`);
      }
    }
  }
  const bearingMembers = members.filter(m => m.kind === "bearer");
  const bearingAt = (u0: number, u1: number) => lines.flatMap(line => {
    const row = bearingMembers.filter(m => Math.abs((m.rect[1] + m.rect[3]) / 2 - line) < EPS);
    let uncovered: Interval[] = [[u0, u1]];
    for (const m of row) uncovered = difference(uncovered, [m.rect[0], m.rect[2]]);
    const hit = row.find(m => m.rect[0] < u1 && m.rect[2] > u0);
    return !uncovered.length && hit ? [{ id: hit.id, at_mm: line }] : [];
  });
  // Perimeter: horizontal boundary members first, then vertical ones between their faces.
  for (const k of ["rim", "end_joists"] as const) if (w[k]) {
    const [d, t] = w[k]!.size!; if (d > jd) fail(`${w.tag}: ${k} is deeper than the joists; give its flush-top depth no greater than theirs.`);
    p.forEach((a, n) => {
      const c = p[(n + 1) % p.length], horizontal = Math.abs(a[1] - c[1]) < EPS;
      if (horizontal !== (k === "rim")) return;
      const axis = horizontal ? "u" : "v", poly = horizontal ? p : pt, lo = Math.min(a[horizontal ? 0 : 1], c[horizontal ? 0 : 1]), hi = Math.max(a[horizontal ? 0 : 1], c[horizontal ? 0 : 1]), at = a[horizontal ? 1 : 0];
      const insidePlus = strip(poly, at, at + 0.01).some(([x, y]) => x <= (lo + hi) / 2 && y >= (lo + hi) / 2), v0 = insidePlus ? at : at - t;
      const reach = !horizontal && w.rim ? w.rim.size![1] : 0;
      let spans = strip(poly, v0, v0 + t).map(([x, y]) => [Math.max(x, lo - reach), Math.min(y, hi + reach)] as Interval).filter(([x, y]) => y > x);
      if (!horizontal) for (const m of members.filter(q => q.kind === "rim" && q.rect[0] < v0 + t && q.rect[2] > v0)) spans = difference(spans, [m.rect[1], m.rect[3]]);
      spans.forEach(([x, y], i) => add(`${k}-${n}-${i}`, horizontal ? "rim" : "end_joist", horizontal ? [x, v0, y, v0 + t] : [v0, x, v0 + t, y], [top - ft - d, top - ft], axis, horizontal ? [] : bearingAt(v0, v0 + t)));
    });
  }
  const endConnections: { member: string; rim: string; face_area_mm2: number }[] = [];
  const endPolicy = w.end_joists && w.end_joists.connections;
  for (const end of members.filter(m => m.kind === "end_joist")) {
    const contacts = members.filter(m => m.kind === "rim").flatMap(rim => {
      const z = Math.min(end.z[1], rim.z[1]) - Math.max(end.z[0], rim.z[0]);
      const u = Math.min(end.rect[2], rim.rect[2]) - Math.max(end.rect[0], rim.rect[0]);
      const v = Math.min(end.rect[3], rim.rect[3]) - Math.max(end.rect[1], rim.rect[1]);
      const side = Math.abs(end.rect[0] - rim.rect[2]) < EPS || Math.abs(end.rect[2] - rim.rect[0]) < EPS;
      const tip = Math.abs(end.rect[1] - rim.rect[3]) < EPS || Math.abs(end.rect[3] - rim.rect[1]) < EPS;
      const face = z > EPS ? side && v > EPS ? v * z : tip && u > EPS ? u * z : 0 : 0;
      return face > 0 ? [{ member: end.id, rim: rim.id, face_area_mm2: round(face) }] : [];
    });
    if (end.supports.length < 2 && !endPolicy) fail(`${w.tag}: ${end.id} has fewer than two bearer supports; state end_joists connections as bearers_only or rim before building.`);
    if (end.supports.length + (endPolicy === "rim" ? contacts.length : 0) < 2) fail(`${w.tag}: ${end.id} has fewer than two stated bearer or rim connections; give its support lines or a rim with contact faces.`);
    if (endPolicy === "rim") endConnections.push(...contacts);
  }
  const holes: Rect[] = [], reserved: Rect[] = [], openingFacts: { tag: string; clear: Rect; members: string[] }[] = [];
  const sideOwners = new Map<string, { tag: string; policy: "independent" | "shared" | undefined }>();
  for (const o of w.openings ?? []) {
    const [u, v] = dir === "x" ? o.at : [o.at[1], o.at[0]], du = dir === "x" ? o.length : o.width, dv = dir === "x" ? o.width : o.length;
    const [hd, ht] = o.trimmer!, [td, tt] = o.trimming_joist!, hp = o.trimmer_pieces!, tp = o.trimming_pieces!;
    const clear: Rect = [u, v, u + du, v + dv], outer: Rect = [u - tp * tt, v - hp * ht, u + du + tp * tt, v + dv + hp * ht];
    if (hd > jd || td !== jd) fail(`${w.tag}: ${o.tag} needs trimming joists at the common joist depth and trimmers no deeper; give matching depths.`);
    if (!fitsRect(p, outer) || reserved.some(q => overlap(q, outer)) || bearingMembers.some(q => overlap(q.rect, clear))) fail(`${w.tag}: ${o.tag} crosses a bearer, another opening or the outline; give a clear opening between them.`);
    holes.push(clear); reserved.push(outer);
    const ids: string[] = [];
    for (let side = 0; side < 2; side++) {
      for (let n = 0; n < tp; n++) {
        const x = side ? u + du + n * tt : u - (n + 1) * tt;
        const spans = strip(pt, x, x + tt);
        if (spans.length !== 1) fail(`${w.tag}: ${o.tag} side framing crosses a notch; give a separate floor there.`);
        let run = spans;
        for (const m of members.filter(m => m.kind === "rim" && m.rect[0] < x + tt && m.rect[2] > x)) run = difference(run, [m.rect[1], m.rect[3]]);
        if (run.length !== 1) fail(`${w.tag}: ${o.tag} side framing is split; give a separate floor there.`);
        const ss = supportsFor([x, run[0][0], x + tt, run[0][1]], "v", bearingAt(x, x + tt)); if (ss.length < 2) fail(`${w.tag}: ${o.tag} side framing has fewer than two bearer lines; give its supports.`);
        const rect = [x, run[0][0], x + tt, run[0][1]].map(round) as Rect;
        const existing = members.find(m => m.kind === "trimming_joist" && overlap(m.rect, rect));
        if (existing) {
          const owner = sideOwners.get(existing.id)!;
          if (owner.tag === o.tag) fail(`${w.tag}: opening tags repeat; give each opening a distinct tag.`);
          if (o.side_framing !== "shared" || owner.policy !== "shared") fail(`${w.tag}: ${o.tag} and ${owner.tag} share a side framing run; state openings side_framing as shared on both to reuse identical members, or give separate positions for independent framing.`);
          if (existing.rect.some((v, i) => Math.abs(v - rect[i]) > EPS)) fail(`${w.tag}: ${o.tag} and ${owner.tag} have overlapping side framing with different faces; give identical shared side members or separate positions for independent framing.`);
          ids.push(existing.id);
        } else {
          const id = `${o.tag}-side${side}-${n}`; ids.push(id); add(id, "trimming_joist", rect, [joistZ, top - ft], "v", ss);
          sideOwners.set(id, { tag: o.tag, policy: o.side_framing });
        }
      }
      for (let n = 0; n < hp; n++) {
        const y = side ? v + dv + n * ht : v - (n + 1) * ht, id = `${o.tag}-head${side}-${n}`; ids.push(id);
        add(id, "trimmer", [u, y, u + du, y + ht], [top - ft - hd, top - ft], "u");
      }
    }
    openingFacts.push({ tag: o.tag, clear, members: ids });
  }
  type JoistLine = { id: string; at: number };
  const js: JoistLine[] = [];
  const blocked = () => members.filter(m => ["rim", "end_joist", "trimmer", "trimming_joist"].includes(m.kind));
  const joistRuns = (at: number): Interval[] => {
    const x0 = at - jt / 2, x1 = at + jt / 2;
    let runs = strip(pt, x0, x1);
    for (const rect of [...blocked().map(m => m.rect), ...holes]) if (rect[0] < x1 - EPS && rect[2] > x0 + EPS) runs = difference(runs, [rect[1], rect[3]]);
    return runs;
  };
  const joistPieces = (at: number) => {
    const x0 = round(at - jt / 2), x1 = round(at + jt / 2);
    return joistRuns(at).map(([a, c]) => {
      const rect: Rect = [x0, round(a), x1, round(c)], ss = bearingAt(x0, x1);
      for (const m of members.filter(m => m.kind === "trimmer" && m.rect[0] <= x0 + EPS && m.rect[2] >= x1 - EPS)) if (Math.abs(m.rect[3] - a) < EPS || Math.abs(m.rect[1] - c) < EPS) ss.push({ id: m.id, at_mm: Math.abs(m.rect[3] - a) < EPS ? a : c });
      return { rect, supports: supportsFor(rect, "v", ss) };
    });
  };
  for (let n = 1; n * j.spacing! < U + EPS; n++) {
    const distance = round(n * j.spacing!), at = j.set_out_from === "start" ? distance : U - distance;
    if (at - jt / 2 < 0 || at + jt / 2 > U || !joistRuns(at).length) { omitted.push(`j${distance}: on the end or side framing`); continue; }
    js.push({ id: `j${distance}`, at });
  }
  const results: { number: number; result: string }[] = [];
  const wallResults: { number: number; result: string }[] = [];
  /** joist lines he added, moved or doubled (or doubled from), by wall line or override: fixed for the rule below */
  const owned = new Set<string>();
  const changes: FloorOverride[] = [...(w.wall_lines ?? []).map(l => ({ do: l.action, creation: l.creation, ...(l.action === "add" ? { at: l.at } : { member: js.find(q => Math.abs(q.at - l.at) < EPS)?.id ?? `wall${l.at}`, side: l.side }) } as FloorOverride)), ...(w.overrides ?? [])];
  changes.forEach((o, n) => {
    const wall = n < (w.wall_lines?.length ?? 0), number = wall ? n + 1 : n + 1 - (w.wall_lines?.length ?? 0);
    const say = (s: string) => { if (wall && s !== "done") fail(`${w.tag}: wall line ${w.wall_lines![n].at} cannot be applied (${s}); give a clear add line or an existing joist to double.`); (wall ? wallResults : results).push({ number, result: s }); };
    const found = js.find(q => q.id === o.member || joistRuns(q.at).length > 1 && joistRuns(q.at).some((_, i) => `${q.id}-p${i + 1}` === o.member));
    if (o.do !== "add" && !found) return say(`not applied: ${o.member ?? "member"} is absent or fixed framing; change its parameters`);
    if (o.do === "remove") { js.splice(js.indexOf(found!), 1); return say("done"); }
    if (o.do === "move" && o.by === undefined || o.do === "add" && o.at === undefined || o.do === "double" && !o.side) return say("not applied: give the move distance, add centre or double side");
    const at = round(o.do === "add" ? o.at! : o.do === "move" ? found!.at + o.by! : found!.at + (o.side === "end" ? jt : -jt));
    const hit = at - jt / 2 < 0 || at + jt / 2 > U || js.some(q => q !== (o.do === "move" ? found : undefined) && Math.abs(q.at - at) < jt - EPS);
    if (hit || !joistRuns(at).length) return say("not applied: that position is outside the outline or overlaps another member");
    const pieces = joistPieces(at);
    if (pieces.some(q => q.rect[3] - q.rect[1] < 1 || !fitsRect(p, q.rect))) return say("not applied: that position leaves a piece under 1 mm or outside the outline");
    if (pieces.some(q => q.supports.length < 2)) return say("not applied: a candidate piece has fewer than two bearer or trimmer supports; give its support lines or another position");
    if (o.do === "move") (found!.at = round(at), owned.add(found!.id));
    else {
      const id = o.do === "add" ? `a${o.at}` : `${found!.id}-d${o.creation ?? n + 1}`;
      js.push({ id, at: round(at) }); owned.add(id);
      if (found) owned.add(found.id);
    }
    say("done");
  });
  // A common joist closer than its own thickness to a fixed member beside it is left out, and the bigger space that
  // leaves is shared with the next joists (joist-gaps.ts). Fixed: end joists, trimming joists and his own joists. One
  // that carries a flooring joint stays; one under a flooring joint or a wall line never moves.
  {
    const extent = (at: number) => { const rs = joistRuns(at); return { a: Math.min(...rs.map(q => q[0])), b: Math.max(...rs.map(q => q[1])) }; };
    const under = (c: number, x: number) => x >= c - jt / 2 - EPS && x <= c + jt / 2 + EPS;
    const joints = w.flooring ? w.flooring.joints : [];
    const regular: GapLine[] = js.filter(q => !owned.has(q.id)).map(q => ({ id: q.id, c: q.at, ...extent(q.at) }));
    const fixed: GapFixed[] = [
      ...members.filter(m => m.kind === "end_joist" || m.kind === "trimming_joist").map(m => ({ id: m.id, what: m.kind === "end_joist" ? "end joist" : "trimming joist", c0: m.rect[0], c1: m.rect[2], a: m.rect[1], b: m.rect[3] })),
      ...js.filter(q => owned.has(q.id)).map(q => ({ id: q.id, what: "your joist", c0: q.at - jt / 2, c1: q.at + jt / 2, ...extent(q.at) })),
    ];
    const keep = (line: GapLine) => { const x = joints.find(x => under(line.c, x)); return x === undefined ? undefined : `it carries the flooring joint at ${x}`; };
    const free = (line: GapLine, to: number): string | undefined => {
      const x = joints.find(x => under(line.c, x)), wall = (w.wall_lines ?? []).find(l => under(line.c, l.at));
      if (x !== undefined) return `${line.id} carries the flooring joint at ${x}`;
      if (wall) return `${line.id} is under the wall line at ${wall.at}`;
      if (to - jt / 2 < -EPS || to + jt / 2 > U + EPS) return `${line.id} would pass the outline`;
      const was = joistPieces(line.c), now = joistPieces(round(to));
      if (was.length !== now.length || was.some((q, i) => Math.abs(q.rect[1] - now[i].rect[1]) > EPS || Math.abs(q.rect[3] - now[i].rect[3]) > EPS)) return `${line.id} would not run the same length there`;
      if (was.some((q, i) => q.supports.map(s => s.id).join() !== now[i].supports.map(s => s.id).join())) return `${line.id} would not sit on the same bearers or trimmers there`;
      return undefined;
    };
    const got = shareGaps({ regular, fixed, t: jt, spacing: j.spacing!, free, keep });
    for (let i = js.length - 1; i >= 0; i--) {
      if (got.out.has(js[i].id)) js.splice(i, 1);
      else if (got.moved.has(js[i].id)) js[i].at = round(got.moved.get(js[i].id)!);
    }
    omitted.push(...got.said);
  }
  for (const q of js) {
    const pieces = joistPieces(q.at);
    if (!pieces.length) fail(`${w.tag}: ${q.id} has no clear run; change its set-out.`);
    pieces.forEach(({ rect, supports }, n) => {
      if (supports.length < 2) fail(`${w.tag}: ${q.id} has fewer than two bearer or trimmer supports; give its support lines.`);
      add(pieces.length === 1 ? q.id : `${q.id}-p${n + 1}`, "joist", rect, [joistZ, top - ft], "v", supports);
    });
  }
  if (w.blocking) {
    const [d, t] = w.blocking.size!; if (d > jd) fail(`${w.tag}: blocking is deeper than the joists; give a depth no greater than theirs.`);
    for (const row of w.blocking.rows!) {
      let runs = strip(p, row - t / 2, row + t / 2);
      if (!runs.length) fail(`${w.tag}: blocking row ${row} has no full-thickness run inside the outline; give a row that fits.`);
      const before = members.length;
      for (const hole of holes) if (hole[1] < row + t / 2 && hole[3] > row - t / 2) runs = difference(runs, [hole[0], hole[2]]);
      const obstacles = members.filter(m => m.z[1] > top - ft - d + EPS && m.rect[1] < row + t / 2 - EPS && m.rect[3] > row - t / 2 + EPS);
      for (const m of obstacles) runs = difference(runs, [m.rect[0], m.rect[2]]);
      runs.forEach(([a, c]) => {
        const left = obstacles.find(m => Math.abs(m.rect[2] - a) < EPS), right = obstacles.find(m => Math.abs(m.rect[0] - c) < EPS);
        if (left && right) add(`n${row}-${round(a)}`, "blocking", [a, row - t / 2, c, row + t / 2], [top - ft - d, top - ft], "u");
      });
      if (members.length === before) omitted.push(`blocking row ${row}: no eligible bays between members`);
    }
  }
  if (!members.some(m => m.kind !== "stump" && m.kind !== "bearer" && Math.abs(m.z[1] - (top - ft)) < EPS)) fail(`${w.tag}: no joist layer remains at the stated top; give a joist set-out, added joists or perimeter framing that builds that layer.`);
  const flooring = w.flooring ? floorFamily(w, p, members, holes, U, V) : undefined;
  if (members.length > MAKERS[FLOOR_RECIPE].most) fail(`${w.tag}: the frame has ${members.length} members, above the ${MAKERS[FLOOR_RECIPE].most} limit; give two separate floors.`);
  const parts: ModelPart[] = members.map(m => {
    const [a, v, c, d] = m.rect, xyz = toWorld(a, v, m.z[0]), size: Vec3 = dir === "x" ? [c - a, d - v, m.z[1] - m.z[0]] : [d - v, c - a, m.z[1] - m.z[0]];
    return { id: m.id, name: m.kind.replaceAll("_", " "), material: m.kind === "stump" ? sup.material ?? w.material ?? "pine" : w.material ?? "pine", stock: { type: "box", size: size.map(round) as Vec3 }, at: xyz, grain: m.axis === "z" ? "z" : m.axis === "u" ? dir : dir === "x" ? "y" : "x" };
  });
  const payload: ModelPayload = { parts, made_by: { recipe: FLOOR_RECIPE, params: JSON.parse(JSON.stringify(r.original)) as Record<string, RecipeValue> }, note: `${w.tag}: square-cut floor frame; flooring counted separately; spans need span tables or an engineer.` };
  const invalid = modelProblem(payload); if (invalid) fail(`${w.tag}: ${invalid.replace(/\.$/, "")}; give values within the model limits.`);
  return { payload, input: w, from: r.from, geom: { outline: p, members, stumps, ...(flooring ? { flooring } : {}) }, facts: { ...factsFor(w, members, stumps, joins, openingFacts, flooring, stumpTop, joistZ, raw, omitted, results), wall_lines: wallResults, end_connections: endConnections } };
}

function floorFamily(w: FloorInput, p: Point[], members: FloorMember[], holes: Rect[], U: number, V: number): FlooringFamily {
  const f = w.flooring!; if (!f) return fail("Give a flooring layout before counting it.");
  const width = f.kind === "sheets" ? f.size[1] : f.width, maxLength = f.kind === "sheets" ? f.size[0] : f.stock_length;
  if (unique(f.joints).length !== f.joints.length || f.joints.some(x => x <= 0 || x >= U)) fail(`${w.tag}: flooring joints must be distinct internal lines; give them between the floor ends.`);
  const ys = unique([0, V, ...p.map(q => q[1]), ...holes.flatMap(h => [h[1], h[3]]), ...Array.from({ length: Math.ceil(V / width) }, (_, n) => n * width)]), xs = unique([0, U, ...f.joints]);
  const pieces: FlooringFamily["pieces"] = [];
  const topFaces = members.filter(m => Math.abs(m.z[1] - (w.floor_height! - f.thickness)) < EPS);
  for (let n = 1; n < ys.length; n++) {
    let spans = strip(p, ys[n - 1], ys[n]);
    for (const h of holes) if (h[1] < ys[n] && h[3] > ys[n - 1]) spans = difference(spans, [h[0], h[2]]);
    for (const [a, b] of spans) {
      const cuts = unique([a, ...xs.filter(x => x > a && x < b), b]);
      for (let k = 1; k < cuts.length; k++) {
        const lo = cuts[k - 1], hi = cuts[k];
        if (hi - lo > maxLength + EPS) fail(`${w.tag}: a flooring piece exceeds the stated stock length; give more end joints on joists.`);
        for (const x of [lo, hi].filter(x => f.joints.includes(x))) {
          // Each sheet side needs continuous contact; two touching faces can supply it.
          for (const side of [-1, 1]) {
            let support: Interval[] = [[ys[n - 1], ys[n]]];
            for (const m of topFaces.filter(m => side < 0 ? m.rect[0] < x - EPS && m.rect[2] >= x : m.rect[0] <= x && m.rect[2] > x + EPS)) support = difference(support, [m.rect[1], m.rect[3]]);
            if (support.length) fail(`${w.tag}: flooring joint ${x} misses a joist along part of the row; give a supported joint line.`);
          }
        }
        if (f.kind === "sheets") for (const [y, side] of [[ys[n - 1], 1], [ys[n], -1]]) {
          if (Math.abs(y / width - Math.round(y / width)) < EPS) continue;
          let uncovered: Interval[] = [[lo, hi]];
          for (const m of topFaces.filter(m => side < 0 ? m.rect[1] < y - EPS && m.rect[3] >= y : m.rect[1] <= y && m.rect[3] > y + EPS)) uncovered = difference(uncovered, [m.rect[0], m.rect[2]]);
          if (uncovered.length) fail(`${w.tag}: cut sheet long edge at ${y} has no continuous backing; give backing rows or a layout retaining the stated tongue and groove edges.`);
        }
        pieces.push({ id: `F-${n}-${k}-${a}`, row: n, rect: [lo, ys[n - 1], hi, ys[n]], length_mm: round(hi - lo), width_mm: round(ys[n] - ys[n - 1]) });
      }
    }
  }
  const covered = pieces.reduce((s, q) => s + q.length_mm * q.width_mm, 0), expected = area(p) - holes.reduce((s, h) => s + (h[2] - h[0]) * (h[3] - h[1]), 0);
  if (Math.abs(covered - expected) > 0.1) fail(`${w.tag}: the flooring layout does not cover the outline; give a simpler outline.`);
  return { kind: f.kind, counted_only: true, thickness_mm: f.thickness, count: pieces.length, rows: ys.length - 1, area_mm2: round(covered), area_m2: round(covered) / 1e6, pieces, note: "Cut rectangles in u/v coordinates; end joints land on joists; sheets retain stated tongue and groove factory long edges and cut long edges have measured continuous backing; flooring is counted separately from the model cut list and labels." };
}
function factsFor(w: FloorInput, members: FloorMember[], stumps: FloorMade["geom"]["stumps"], joins: { bearer: string; at_mm: number; support: string }[], openings: { tag: string; clear: Rect; members: string[] }[], flooring: FlooringFamily | undefined, stumpTop: number, joistZ: number, outline: Point[], omitted: string[], overrides: { number: number; result: string }[]) {
  const counts: Record<string, number> = {}, totals = new Map<string, { section: string; count: number; length_mm: number; metres: number; counted_only?: true }>();
  for (const m of members) { counts[m.kind] = (counts[m.kind] ?? 0) + 1; const section = m.size.map(round).join(" x "), t = totals.get(section) ?? { section, count: 0, length_mm: 0, metres: 0 }; t.count++; t.length_mm = round(t.length_mm + m.length_mm); t.metres = t.length_mm / 1000; totals.set(section, t); }
  if (flooring?.kind === "boards") for (const piece of flooring.pieces) {
    const section = `${piece.width_mm} x ${flooring.thickness_mm} (flooring)`, t = totals.get(section) ?? { section, count: 0, length_mm: 0, metres: 0, counted_only: true as const };
    t.count++; t.length_mm = round(t.length_mm + piece.length_mm); t.metres = t.length_mm / 1000; totals.set(section, t);
  }
  const override_scope = "Move, double and remove target the entire common joist line, including every opening-split piece; any reported piece ID can name that line.";
  const support_note = "Bearing uses contacting faces even when the support centre is beyond a cut end; support stations stay at their true centres; overhangs_mm are signed end-to-centre offsets, negative when that centre is beyond the cut end.";
  return { override_scope, support_note, floor: w.tag, geometry: `u runs along bearers (${w.bearer_direction}); v runs across them; z rises from ground zero; at places the outline's minimum corner.`, measured: "All member lengths are square end face to square end face; centres run from the stated joist set-out end along u (bearer and blocking rows from v zero); joins and support stations run from u zero on bearers and v zero on joists; spans are centre to centre, with trimmer supports measured to their contact face.", span_note: "Spans are measurements only; whether a span is adequate is for the span tables or an engineer, never judged here.", set_out: w.joists!.set_out_from!, outline_mm: outline, counts, members: members.map(m => structuredClone(m)), stump_grid: { count: stumps.length, marked_only: !w.supports?.size, points: stumps.map(s => ({ ...s })) }, joins, openings, ...(flooring ? { flooring } : {}), metres_by_section: [...totals.values()], heights_mm: { ground: 0, stump_top: round(stumpTop), bearer_top: round(joistZ), joist_top: round(w.floor_height! - (flooring?.thickness_mm ?? 0)), floor_top: w.floor_height!, overall_depth: round(w.floor_height! - stumpTop) }, omitted, overrides, parts: members.length };
}
export function makeFloorFrame(raw: unknown): FloorMade | { error: string; missing?: string[] } {
  try { const r = resolveFloor(parseFloor(raw)); if (r.missing.length) return { error: `The floor needs ${words(r.missing)}; give all of these before building.`, missing: r.missing }; return buildFloor(r); }
  catch (e) { if (e instanceof FloorError) return { error: e.message }; throw e; }
}
