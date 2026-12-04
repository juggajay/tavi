// Shared input, outline and member bookkeeping for the outdoor makers. All distances are mm.
import { z } from "zod";
import type { ModelPart, ModelPayload, RecipeValue, Vec3 } from "../shared/protocol.js";
import { modelProblem, PART, partsLimit } from "../store/model.js";
import { buildModel } from "../shared/model3d/build.js";
import { area2, earClip, outlineProblem } from "../shared/model3d/solids.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { boxesOverlap } from "../shared/model3d/math.js";

export type P2 = [number, number];
export class OutdoorError extends Error {}
export const fail = (s: string): never => { throw new OutdoorError(s); };
export const num = (lo = 0, hi = 30000) => z.number().finite().min(lo).max(hi);
export const section = z.tuple([num(10, 600), num(10, 600)]);
export const point = z.tuple([num(-30000), num(-30000)]);
export const vector = z.tuple([num(-30000), num(-30000), num(-12000, 12000)]);
export const sized = z.object({ size: section.optional() }).strict();
export const spaced = sized.extend({ spacing: num(20, 2400).optional(), set_out_from: z.enum(["start", "end"]).optional() });
export const grid = sized.extend({ x: z.array(num()).min(1).max(100).optional(), y: z.array(num()).min(1).max(100).optional() });
export const outline = z.union([z.object({ length: num(200), width: num(200) }).strict(), z.array(point).min(4).max(20)]);
export const datum = z.object({ from: point, to: point, height: num(-12000, 12000), wall: z.string().max(80) }).strict();
export const override = z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().max(40).optional(), by: vector.optional(), part: z.object({ id: z.string().min(1).max(40), name: z.string().min(1).max(40), size: z.tuple([num(1), num(1), num(1)]), at: vector, grain: z.enum(["x", "y", "z"]) }).strict().optional() }).strict();
export const shared = { tag: z.string().min(1).max(12).regex(/^[\w.-]+$/).optional(), title: z.string().max(120).optional(), material: z.enum(["pine", "hardwood", "oak", "plain"]).optional(), from: z.string().max(80).optional(), overrides: z.array(override).max(60).optional() };
export type Override = z.infer<typeof override>;
export type Source = { values: Record<string, unknown>; from: Record<string, string>; missing: string[] };
export function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const i = r.error.issues[0];
  return fail(`Give ${i.path.join(" ") || "the values"} again: ${i.message.replace(/[.!]+$/, "")}.`);
}
const group = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
export function merge(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = group(v) && group(a[k]) ? merge(a[k], v) : v;
  return out;
}
export function resolve(own: Record<string, unknown>, style: Record<string, unknown> | undefined, name?: string, source?: string): Source {
  const from: Record<string, string> = {};
  const walk = (x: Record<string, unknown>, prefix: string, label: string) => {
    for (const [k, v] of Object.entries(x)) {
      if (["style", "overrides"].includes(k)) continue;
      const path = prefix + k;
      if (group(v)) walk(v, path + ".", label); else if (v !== undefined) from[path] = label;
    }
  };
  walk(style ?? {}, "", `style ${name ?? "given"}${source ? ` (${source})` : ""}`);
  walk(own, "", own.from ? `given (${own.from})` : "given");
  return { values: merge(style ?? {}, own), from, missing: [] };
}
export function need(s: Source, paths: string[]) {
  for (const path of paths) {
    const value = path.split(".").reduce<unknown>((o, k) => group(o) ? o[k] : undefined, s.values);
    if (value === undefined) s.missing.push(path.replaceAll(".", " "));
  }
}
export function polygon(raw: z.infer<typeof outline>): P2[] {
  let p: P2[] = Array.isArray(raw) ? raw.map(q => [...q]) : [[0, 0], [raw.length, 0], [raw.length, raw.width], [0, raw.width]];
  const why = outlineProblem(p);
  if (why) fail(`The outline ${why}; give a simple outline with right-angled corners.`);
  if (area2(p) < 0) p = p.reverse();
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length], c = p[(i + 2) % p.length];
    if ((a[0] !== b[0] && a[1] !== b[1]) || (a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1])) fail("The outline needs right-angled corners; give a rectangle or a simple right-angled polygon.");
  }
  if (Math.min(...p.map(q => q[0])) !== 0 || Math.min(...p.map(q => q[1])) !== 0) fail("Start the outline at plan coordinates whose minimum x and y are zero; give its position separately by the wall datum.");
  return p;
}
export const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
export const rect = (x: number, y: number, X: number, Y: number): P2[] => [[x, y], [X, y], [X, Y], [x, Y]];
export const extent = (p: P2[], d: P2): [number, number] => [Math.min(...p.map(q => dot(q, d))), Math.max(...p.map(q => dot(q, d)))];
export function inset(p: P2[], amount: number): P2[] {
  const q = p.map((b, i): P2 => {
    const a = p[(i + p.length - 1) % p.length], c = p[(i + 1) % p.length];
    const before: P2 = [Math.sign(b[0] - a[0]), Math.sign(b[1] - a[1])], after: P2 = [Math.sign(c[0] - b[0]), Math.sign(c[1] - b[1])];
    return [b[0] - (before[1] + after[1]) * amount, b[1] + (before[0] + after[0]) * amount];
  });
  if (outlineProblem(q) || area2(q) <= 0 || p.some((a, i) => dot([q[(i + 1) % q.length][0] - q[i][0], q[(i + 1) % q.length][1] - q[i][1]], [p[(i + 1) % p.length][0] - a[0], p[(i + 1) % p.length][1] - a[1]]) <= 0)) fail("The border leaves no clear outline; give a narrower border or a larger outline.");
  return q;
}
type Half = { n: P2; at: number }; // keep dot(n,p) >= at
function clip(p: P2[], h: Half): P2[] {
  const out: P2[] = [];
  p.forEach((a, i) => {
    const b = p[(i + 1) % p.length], fa = dot(a, h.n) - h.at, fb = dot(b, h.n) - h.at;
    if (fa >= -1e-7) out.push(a);
    if ((fa >= -1e-7) !== (fb >= -1e-7)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  });
  return out.filter((q, i) => Math.hypot(q[0] - out[(i + 1) % out.length][0], q[1] - out[(i + 1) % out.length][1]) > 1e-6);
}
/** Clip triangles, cancel their shared edges, then trace each separate outline: handles re-entrant corners. */
export function components(p: P2[], halves: Half[]): P2[][] {
  const tiles = earClip(p).map(t => halves.reduce((q, h) => clip(q, h), t.map(i => p[i]))).filter(q => q.length >= 3 && area2(q) > 1e-5);
  const vertices = tiles.flat(), key = (q: P2) => q.map(x => Math.round(x * 1e5)).join(":"), edges = new Map<string, [P2, P2]>();
  for (const tile of tiles) tile.forEach((a, i) => {
    const b = tile[(i + 1) % tile.length], d: P2 = [b[0] - a[0], b[1] - a[1]], len2 = dot(d, d);
    const ts = [0, 1, ...vertices.flatMap(q => {
      const v: P2 = [q[0] - a[0], q[1] - a[1]], t = dot(v, d) / len2;
      return t > 1e-7 && t < 1 - 1e-7 && Math.abs(v[0] * d[1] - v[1] * d[0]) < 1e-5 ? [t] : [];
    })].sort((x, y) => x - y).filter((v, j, all) => !j || v - all[j - 1] > 1e-7);
    for (let j = 1; j < ts.length; j++) {
      const u: P2 = [a[0] + d[0] * ts[j - 1], a[1] + d[1] * ts[j - 1]], v: P2 = [a[0] + d[0] * ts[j], a[1] + d[1] * ts[j]];
      const rev = `${key(v)}|${key(u)}`, k = `${key(u)}|${key(v)}`;
      if (edges.has(rev)) edges.delete(rev); else edges.set(k, [u, v]);
    }
  });
  const out: P2[][] = [];
  while (edges.size) {
    const first = edges.values().next().value!, loop: P2[] = [], start = key(first[0]); let next = start;
    for (let guard = 0; guard < 500; guard++) {
      const e = [...edges].find(([, v]) => key(v[0]) === next);
      if (!e) return fail("The outline could not be clipped cleanly; give a simpler outline.");
      edges.delete(e[0]); loop.push(e[1][0]); next = key(e[1][1]); if (next === start) break;
    }
    const simple = loop.filter((b, i) => { const a = loop[(i + loop.length - 1) % loop.length], c = loop[(i + 1) % loop.length]; return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-5; });
    if (simple.length >= 3) out.push(simple);
  }
  return out;
}
export const band = (n: P2, lo: number, hi: number): Half[] => [{ n, at: lo }, { n: [-n[0], -n[1]], at: -hi }];
export function inside(p: P2[], q: P2) {
  let yes = false;
  p.forEach((a, i) => { const b = p[(i + 1) % p.length]; if ((a[1] > q[1]) !== (b[1] > q[1]) && q[0] < (b[0] - a[0]) * (q[1] - a[1]) / (b[1] - a[1]) + a[0]) yes = !yes; });
  return yes;
}
export function contains(p: P2[], q: P2, tolerance = 0.05) {
  if (inside(p, q)) return true;
  return p.some((a, i) => { const b = p[(i + 1) % p.length], d: P2 = [b[0] - a[0], b[1] - a[1]], v: P2 = [q[0] - a[0], q[1] - a[1]], t = Math.max(0, Math.min(1, dot(v, d) / dot(d, d))); return Math.hypot(q[0] - a[0] - t * d[0], q[1] - a[1] - t * d[1]) <= tolerance; });
}
export function setout(length: number, thickness: number, spacing: number, end: "start" | "end" = "start") {
  if (spacing < thickness || length < 2 * thickness) fail("The members cannot fit at those centres; give more room or wider centres.");
  const xs = [thickness / 2, length - thickness / 2];
  for (let x = spacing; x < length - thickness; x += spacing) if (x >= thickness * 1.5 && length - x >= thickness * 1.5) xs.push(end === "start" ? x : length - x);
  return xs.sort((a, b) => a - b);
}
export type Member = { id: string; kind: string; section: [number, number]; length_mm: number; at_mm: Vec3; angles_deg: Vec3; modelled: boolean };
export function members(parts: ModelPart[]): Member[] {
  const built = buildModel({ parts });
  return parts.map((p, i) => {
    const size = built.parts[i].size, ax = ["x", "y", "z"].indexOf(p.grain ?? "x"), other = [0, 1, 2].filter(k => k !== ax);
    return { id: p.id, kind: p.name, section: [size[other[0]], size[other[1]]], length_mm: size[ax], at_mm: p.at ?? [0, 0, 0], angles_deg: p.rot ?? [0, 0, 0], modelled: true };
  });
}
export function totals(ms: Member[]) {
  const groups = new Map<string, { section_mm: [number, number]; count: number; total_mm: number; total_m: number }>();
  for (const m of ms) {
    const sec = [...m.section].sort((a, b) => a - b) as [number, number], k = sec.map(x => Math.round(x * 1e5) / 1e5).join("x"), g = groups.get(k) ?? { section_mm: sec, count: 0, total_mm: 0, total_m: 0 };
    g.count++; g.total_mm += m.length_mm; g.total_m = g.total_mm / 1000; groups.set(k, g);
  }
  return [...groups.values()];
}
export function clashes(parts: ModelPart[]) {
  const b = buildModel({ parts });
  for (let i = 0; i < b.parts.length; i++) for (let j = 0; j < i; j++) {
    const a = b.parts[i], c = b.parts[j];
    if (!boxesOverlap(a.bbox, c.bbox, 0.1)) continue;
    if (volumeOf(intersect(a.polys, c.polys)) > 1) return `${a.id} overlaps ${c.id}`;
  }
  return undefined;
}
export function applyOverrides(parts: ModelPart[], changes: Override[] = [], bounds?: (parts: ModelPart[]) => string | undefined, numbers?: number[]) {
  const results: { number: number; result: string }[] = [];
  changes.forEach((o, index) => {
    const candidate = structuredClone(parts), q = candidate.find(p => p.id === o.member);
    let why: string | undefined;
    if (o.do === "add") {
      if (!o.part) why = "give the added member's id, name, size, at and grain";
      else candidate.push({ id: o.part.id, name: o.part.name, stock: { type: "box", size: o.part.size }, at: o.part.at, grain: o.part.grain, material: "plain" });
    } else if (!q) why = `member ${o.member ?? "?"} is no longer present`;
    else if (o.do === "remove") candidate.splice(candidate.indexOf(q), 1);
    else if (!o.by) why = "give by as the three distances to move or double it";
    else {
      const moved = structuredClone(q); moved.at = (moved.at ?? [0, 0, 0]).map((v, i) => v + o.by![i]) as Vec3;
      if (o.do === "double") { moved.id = `${q.id}-d${numbers?.[index] ?? index + 1}`; candidate.push(moved); } else candidate[candidate.indexOf(q)] = moved;
    }
    why ??= new Set(candidate.map(p => p.id)).size !== candidate.length ? "each member needs a separate id" : !candidate.length || candidate.some(p => !PART.safeParse(p).success) ? "give valid member sizes, coordinates and names" : bounds?.(candidate) ?? clashes(candidate);
    if (!why) parts.splice(0, parts.length, ...candidate);
    results.push({ number: numbers?.[index] ?? index + 1, result: why ? `not applied: ${why}` : "done" });
  });
  return results;
}
export function finish(recipe: string, input: unknown, parts: ModelPart[], note: string): ModelPayload {
  if (parts.length > partsLimit(recipe)) fail(`This needs ${parts.length} members; give two smaller ${recipe === "deck" ? "decks" : "pergolas"} to stay within ${partsLimit(recipe)} parts.`);
  const payload: ModelPayload = { parts, note: note.slice(0, 200), made_by: { recipe, params: JSON.parse(JSON.stringify(input)) as Record<string, RecipeValue> } };
  const why = modelProblem(payload); if (why) fail(`The model cannot be saved: ${why.replace(/[.!]+$/, "")}; give smaller values.`);
  const hit = clashes(parts); if (hit) fail(`The members cannot fit because ${hit}; change their positions or sizes.`);
  return payload;
}
export function place(parts: ModelPart[], line?: z.infer<typeof datum>) {
  if (!line) return;
  const angle = Math.atan2(line.to[1] - line.from[1], line.to[0] - line.from[0]), c = Math.cos(angle), s = Math.sin(angle);
  if (Math.hypot(line.to[0] - line.from[0], line.to[1] - line.from[1]) < 1) fail("The wall line has no length; give its two different plan ends.");
  for (const p of parts) { const [x, y, z] = p.at ?? [0, 0, 0]; p.at = [line.from[0] + x * c - y * s, line.from[1] + x * s + y * c, z]; const r = p.rot ?? [0, 0, 0]; p.rot = [r[0], r[1], r[2] + angle * 180 / Math.PI]; }
}
