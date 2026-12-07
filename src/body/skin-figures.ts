// A skin spot's figures in millimetres, from its outline in photo pixels and the coin beside it: worked out the same
// way on the phone (to draw them while he marks the spot) and on the PC (to check what the phone sent). Plain
// arithmetic on points; no picture comes here. Nothing here judges a spot: it only measures it.
//
// The scale. A coin photographed straight on is a circle; at a slant it is an ellipse whose LONG axis is still its true
// diameter, while the short axis is foreshortened by the tilt. So pixels per mm come from the long axis. The skin
// beside the coin is foreshortened the same way, so a point is measured on the skin by turning it to the coin's axes
// and stretching the short-axis part back by long over short before dividing by pixels per mm. Straight on the
// stretch is 1 and this is plain division. It assumes the spot lies on about the same slope of skin as the coin, which
// is why the coin goes right beside the spot.

export type Pt = [number, number];
/** The coin as found in the photo: centre, half the long and short axes (a ≥ b > 0) in pixels, the long axis's angle in radians. */
export type Ellipse = { cx: number; cy: number; a: number; b: number; angle: number };

/** Pixels per mm along the coin's long axis. */
export const pxPerMm = (coin: Ellipse, mm: number) => (2 * coin.a) / mm;
/** How flat the coin came out: short over long, 1 when the phone was held flat. */
export const flatness = (coin: Ellipse) => coin.b / coin.a;
export const round1 = (n: number) => Math.round(n * 10) / 10;

/** A photo point as mm on the skin (see the note at the top). */
export function toMm(p: Pt, coin: Ellipse, mm: number): Pt {
  const k = pxPerMm(coin, mm), c = Math.cos(coin.angle), s = Math.sin(coin.angle);
  const u = p[0] * c + p[1] * s, v = (-p[0] * s + p[1] * c) * (coin.a / coin.b);
  return [u / k, v / k];
}
/** Back from mm on the skin to a photo point, to draw a line where it was measured. */
export function fromMm(q: Pt, coin: Ellipse, mm: number): Pt {
  const k = pxPerMm(coin, mm), c = Math.cos(coin.angle), s = Math.sin(coin.angle);
  const u = q[0] * k, v = q[1] * k * (coin.b / coin.a);
  return [u * c - v * s, u * s + v * c];
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
/** The convex hull (Andrew's monotone chain), anticlockwise in y-up terms; fewer than three points come back as they are. */
export function hull(points: readonly Pt[]): Pt[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lower: Pt[] = [], upper: Pt[] = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}
export type Line = { length: number; from: Pt; to: Pt };
/** The longest straight line across the points: every pair on the hull (a spot's hull has at most a few hundred). */
export function longest(points: readonly Pt[]): Line {
  const h = hull(points);
  let best: Line = { length: 0, from: h[0] ?? [0, 0], to: h[0] ?? [0, 0] };
  for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) {
    const d = Math.hypot(h[i][0] - h[j][0], h[i][1] - h[j][1]);
    if (d > best.length) best = { length: d, from: h[i], to: h[j] };
  }
  return best;
}
/** The width at right angles to a long line: the spread of the points that way, drawn through the long line's middle. */
export function across(points: readonly Pt[], long: Line): Line {
  const dx = long.to[0] - long.from[0], dy = long.to[1] - long.from[1], n = Math.hypot(dx, dy) || 1;
  const ux = -dy / n, uy = dx / n, mx = (long.from[0] + long.to[0]) / 2, my = (long.from[1] + long.to[1]) / 2;
  let lo = Infinity, hi = -Infinity;
  for (const p of points) { const t = (p[0] - mx) * ux + (p[1] - my) * uy; lo = Math.min(lo, t); hi = Math.max(hi, t); }
  if (!points.length) lo = hi = 0;
  return { length: hi - lo, from: [mx + ux * lo, my + uy * lo], to: [mx + ux * hi, my + uy * hi] };
}
/** The area inside a closed outline (the shoelace sum). */
export function area(points: readonly Pt[]): number {
  let s = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) s += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  return Math.abs(s) / 2;
}

export type SpotFigures = {
  px_per_mm: number; width_mm: number; across_mm: number; area_mm2: number;
  /** Where the two widths were measured, as photo points, to draw them. */
  long: [Pt, Pt]; short: [Pt, Pt];
  /** The middle of the outline's box, in photo points. */
  centre: Pt;
};
/** The figures a session keeps: the longest width, the width at right angles to it and the area, on the skin, in mm. */
export function spotFigures(outline: readonly Pt[], coin: Ellipse, mm: number): SpotFigures {
  const onSkin = outline.map(p => toMm(p, coin, mm));
  const long = longest(onSkin), wide = across(onSkin, long);
  const back = (q: Pt) => fromMm(q, coin, mm);
  const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
  return {
    px_per_mm: Math.round(pxPerMm(coin, mm) * 1000) / 1000,
    width_mm: round1(long.length), across_mm: round1(wide.length), area_mm2: round1(area(onSkin)),
    long: [back(long.from), back(long.to)], short: [back(wide.from), back(wide.to)],
    centre: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2],
  };
}
