// Plan operations for the ceiling maker. Coordinates are millimetres in its own x/y frame.
export type P2 = [number, number];
export type Rect = { x0: number; y0: number; x1: number; y1: number };
export type WallLine = { tag: string; from: P2; to: P2; width: number };
const E = 1e-6;
export const rounded = (n: number) => Math.round(n * 1e6) / 1e6;
export const axisOf = (a: P2, b: P2): "x" | "y" | null => Math.abs(a[1] - b[1]) < E && Math.abs(a[0] - b[0]) > E ? "x" : Math.abs(a[0] - b[0]) < E && Math.abs(a[1] - b[1]) > E ? "y" : null;
export function inside(p: P2, poly: P2[]): boolean {
  let yes = false;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (Math.abs((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])) < E && p[0] >= Math.min(a[0], b[0]) - E && p[0] <= Math.max(a[0], b[0]) + E && p[1] >= Math.min(a[1], b[1]) - E && p[1] <= Math.max(a[1], b[1]) + E) return true;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) yes = !yes;
  }
  return yes;
}
export const corners = (r: Rect): P2[] => [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]];
export const unique = (ns: number[]) => [...new Set(ns.map(rounded))].sort((a, b) => a - b);
export function polygonProblem(p: P2[]): string | null {
  if (p.some((a, i) => !axisOf(a, p[(i + 1) % p.length]))) return "the outline needs right-angled corners and nonzero sides";
  const crosses = (a: P2, b: P2, c: P2, d: P2) => {
    if (axisOf(a, b) === axisOf(c, d)) return axisOf(a, b) === "x" ? Math.abs(a[1] - c[1]) < E && Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) >= Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) - E : Math.abs(a[0] - c[0]) < E && Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) >= Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) - E;
    if (axisOf(a, b) === "y") return crosses(c, d, a, b);
    return c[0] >= Math.min(a[0], b[0]) - E && c[0] <= Math.max(a[0], b[0]) + E && a[1] >= Math.min(c[1], d[1]) - E && a[1] <= Math.max(c[1], d[1]) + E;
  };
  for (let i = 0; i < p.length; i++) for (let j = i + 1; j < p.length; j++) if (j !== i + 1 && !(i === 0 && j === p.length - 1) && crosses(p[i], p[(i + 1) % p.length], p[j], p[(j + 1) % p.length])) return "the outline crosses or touches itself";
  return null;
}

/** Grid cells are joined only across a whole shared side with no wall on it. */
export function roomsOf(poly: P2[], walls: WallLine[]): Rect[] {
  const xs = unique([...poly.map(p => p[0]), ...walls.flatMap(w => [w.from[0], w.to[0]])]);
  const ys = unique([...poly.map(p => p[1]), ...walls.flatMap(w => [w.from[1], w.to[1]])]);
  const cells = new Set<string>();
  for (let y = 0; y + 1 < ys.length; y++) for (let x = 0; x + 1 < xs.length; x++) if (inside([(xs[x] + xs[x + 1]) / 2, (ys[y] + ys[y + 1]) / 2], poly)) cells.add(`${x}/${y}`);
  const blocked = (a: P2, b: P2) => walls.some(w => axisOf(a, b) === axisOf(w.from, w.to) && (axisOf(a, b) === "x" ? Math.abs(a[1] - w.from[1]) < E && Math.min(b[0], Math.max(w.from[0], w.to[0])) - Math.max(a[0], Math.min(w.from[0], w.to[0])) > E : Math.abs(a[0] - w.from[0]) < E && Math.min(b[1], Math.max(w.from[1], w.to[1])) - Math.max(a[1], Math.min(w.from[1], w.to[1])) > E));
  const out: Rect[] = [];
  for (let y = 0; y + 1 < ys.length; y++) for (let x = 0; x + 1 < xs.length; x++) {
    if (!cells.has(`${x}/${y}`)) continue;
    let xe = x + 1, ye = y + 1;
    while (xe + 1 < xs.length && cells.has(`${xe}/${y}`) && !blocked([xs[xe], ys[y]], [xs[xe], ys[y + 1]])) xe++;
    while (ye + 1 < ys.length && Array.from({ length: xe - x }, (_, n) => x + n).every(k => cells.has(`${k}/${ye}`)) && !blocked([xs[x], ys[ye]], [xs[xe], ys[ye]])) ye++;
    for (let j = y; j < ye; j++) for (let i = x; i < xe; i++) cells.delete(`${i}/${j}`);
    out.push({ x0: xs[x], y0: ys[y], x1: xs[xe], y1: ys[ye] });
  }
  return out;
}

/** A rectangular member must be inside the polygon throughout, including a concave notch. */
export function rectInside(r: Rect, poly: P2[]): boolean {
  if (!corners(r).every(p => inside(p, poly))) return false;
  const xs = unique([r.x0, r.x1, ...poly.map(p => p[0]).filter(x => x > r.x0 && x < r.x1)]);
  const ys = unique([r.y0, r.y1, ...poly.map(p => p[1]).filter(y => y > r.y0 && y < r.y1)]);
  return xs.slice(1).every((x, i) => ys.slice(1).every((y, j) => inside([(x + xs[i]) / 2, (y + ys[j]) / 2], poly)));
}

/** Fill only the enclosed air and the plates; trace its one outer boundary. */
export function outlineOfPlates(plates: Rect[]): P2[] {
  const xs = unique([Math.min(...plates.map(r => r.x0)) - 1, ...plates.flatMap(r => [r.x0, r.x1]), Math.max(...plates.map(r => r.x1)) + 1]);
  const ys = unique([Math.min(...plates.map(r => r.y0)) - 1, ...plates.flatMap(r => [r.y0, r.y1]), Math.max(...plates.map(r => r.y1)) + 1]);
  const solid = new Set<string>(), outside = new Set<string>(), queue: P2[] = [[0, 0]];
  for (let j = 0; j + 1 < ys.length; j++) for (let i = 0; i + 1 < xs.length; i++) if (plates.some(r => (xs[i] + xs[i + 1]) / 2 > r.x0 - E && (xs[i] + xs[i + 1]) / 2 < r.x1 + E && (ys[j] + ys[j + 1]) / 2 > r.y0 - E && (ys[j] + ys[j + 1]) / 2 < r.y1 + E)) solid.add(`${i}/${j}`);
  for (let n = 0; n < queue.length; n++) {
    const [i, j] = queue[n], k = `${i}/${j}`;
    if (i < 0 || j < 0 || i + 1 >= xs.length || j + 1 >= ys.length || solid.has(k) || outside.has(k)) continue;
    outside.add(k); queue.push([i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]);
  }
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i + 1 < xs.length && j + 1 < ys.length && !outside.has(`${i}/${j}`);
  if (outside.size + solid.size === (xs.length - 1) * (ys.length - 1)) throw new Error("The wall plates do not enclose a room; close the wall outline first.");
  const edges = new Map<string, P2>();
  const add = (a: P2, b: P2) => { const k = a.join("/"); if (edges.has(k)) throw new Error("The wall outline has separate loops or touching corners; give one closed outline instead."); edges.set(k, b); };
  for (let j = 0; j + 1 < ys.length; j++) for (let i = 0; i + 1 < xs.length; i++) if (filled(i, j)) {
    if (!filled(i, j - 1)) add([xs[i], ys[j]], [xs[i + 1], ys[j]]);
    if (!filled(i + 1, j)) add([xs[i + 1], ys[j]], [xs[i + 1], ys[j + 1]]);
    if (!filled(i, j + 1)) add([xs[i + 1], ys[j + 1]], [xs[i], ys[j + 1]]);
    if (!filled(i - 1, j)) add([xs[i], ys[j + 1]], [xs[i], ys[j]]);
  }
  const start = edges.keys().next().value!;
  const out: P2[] = []; let key = start;
  do { const a = key.split("/").map(Number) as P2; out.push(a); const b = edges.get(key); if (!b) throw new Error("The wall outline is open; close it first."); edges.delete(key); key = b.join("/"); } while (key !== start);
  if (edges.size) throw new Error("The walls form separate outlines; make one ceiling for each outline.");
  return out.filter((a, i) => axisOf(out[(i + out.length - 1) % out.length], a) !== axisOf(a, out[(i + 1) % out.length]));
}
