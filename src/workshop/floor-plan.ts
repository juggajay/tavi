// Plan operations for square-ended floor members; independent of the model renderer.
import { outlineProblem } from "../shared/model3d/solids.js";
export type Point = [number, number];
export type Interval = [number, number];
export type Rect = [number, number, number, number]; // u min, v min, u max, v max
export const EPS = 1e-6;
export const unique = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);
export const area = (p: Point[]) => Math.abs(p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0)) / 2;
export function planProblem(p: Point[]): string | null {
  const bad = outlineProblem(p);
  if (bad) return bad;
  if (p.some((a, i) => { const b = p[(i + 1) % p.length]; return Math.abs(a[0] - b[0]) > EPS && Math.abs(a[1] - b[1]) > EPS; })) return "the outline has a sloping side";
  if (area(p) < 10000) return "the outline has too little area";
  return null;
}
export function difference(xs: Interval[], cut: Interval): Interval[] {
  return xs.flatMap(([a, b]) => b <= cut[0] + EPS || a >= cut[1] - EPS ? [[a, b] as Interval] : [[a, Math.min(b, cut[0])], [Math.max(a, cut[1]), b]].filter(([c, d]) => d - c > EPS) as Interval[]);
}
function cross(p: Point[], v: number): Interval[] {
  const hits: number[] = [];
  p.forEach((a, i) => { const b = p[(i + 1) % p.length]; if ((a[1] > v) !== (b[1] > v)) hits.push(a[0] + (b[0] - a[0]) * (v - a[1]) / (b[1] - a[1])); });
  hits.sort((a, b) => a - b);
  return hits.flatMap((a, i) => i % 2 ? [] : [[a, hits[i + 1]] as Interval]);
}
/** Full-width rectangular members only: intersect all slices through their thickness. */
export function strip(p: Point[], v0: number, v1: number): Interval[] {
  const cuts = unique([v0, ...p.map(q => q[1]).filter(v => v > v0 && v < v1), v1]);
  let result: Interval[] | undefined;
  for (let i = 1; i < cuts.length; i++) {
    const here = cross(p, (cuts[i - 1] + cuts[i]) / 2);
    result = result === undefined ? here : result.flatMap(([a, b]) => here.map(([c, d]) => [Math.max(a, c), Math.min(b, d)] as Interval).filter(([c, d]) => d - c > EPS));
  }
  return result ?? [];
}
export const transpose = (p: Point[]): Point[] => p.map(([u, v]) => [v, u]);
export const fitsRect = (p: Point[], r: Rect) => strip(p, r[1], r[3]).some(([a, b]) => a <= r[0] + EPS && b >= r[2] - EPS);
export const overlap = (a: Rect, b: Rect) => Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > EPS && Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > EPS;
