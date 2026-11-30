import { distance, refreshLengths, type Drawing, type DrawingThing } from "./pad-drawing.js";
import type { Pt } from "./protocol.js";

const deviation = (p: Pt, a: Pt, b: Pt) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], k = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return distance(p, [a[0] + k * dx, a[1] + k * dy]);
};
const measured = (t: DrawingThing) => {
  const real = (m?: { source: string }) => m?.source === "typed" || m?.source === "said";
  return t.type === "line" && real(t.length) || t.type === "rect" && (real(t.width) || real(t.height)) || t.type === "dim" && real(t.measurement);
};

/** Small, conservative corrections in paper units. No words or sizes are inferred from ink. */
export function tidyDrawing(input: Drawing): Drawing {
  const d = structuredClone(input);
  d.things = d.things.map(t => {
    if (t.type !== "stroke" || t.points.length < 3) return t;
    const ps = t.points, a = ps[0], b = ps.at(-1)!, len = distance(a, b);
    const travel = ps.slice(1).reduce((n, p, i) => n + distance(ps[i], p), 0);
    if (len > 12 && travel < len * 1.12 && ps.every(p => deviation(p, a, b) < Math.max(1, len * .025))) {
      const { points: _, ...base } = t;
      return { ...base, type: "line", a, b };
    }
    let edge = 1;
    for (let i = 2; i < ps.length; i++) if (distance(ps[i - 1], ps[i]) > distance(ps[edge - 1], ps[edge])) edge = i;
    const direction = Math.atan2(ps[edge][1] - ps[edge - 1][1], ps[edge][0] - ps[edge - 1][0]);
    for (const rotation of [0, direction]) {
      const cos = Math.cos(rotation), sin = Math.sin(rotation);
      const local = ps.map(([x, y]): Pt => [x * cos + y * sin, -x * sin + y * cos]);
      const xs = local.map(p => p[0]), ys = local.map(p => p[1]);
      const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      const tolerance = Math.min(w, h) * .08;
      const corners: Pt[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
      if (Math.min(w, h) > 15 && distance(a, b) < tolerance * 2 && travel > (w + h) * 1.65 && travel < (w + h) * 2.3 && corners.every(c => local.some(p => distance(c, p) < tolerance * 2)) && local.every(p => Math.min(...corners.map((c, i) => deviation(p, c, corners[(i + 1) % 4]))) < tolerance)) {
        const { points: _, ...base } = t;
        return { ...base, type: "rect", x: x * cos - y * sin, y: x * sin + y * cos, w, h, ...(rotation ? { rotation: rotation * 180 / Math.PI } : {}) };
      }
    }
    return t;
  });
  const lines = d.things.filter((t): t is Extract<DrawingThing, { type: "line" }> => t.type === "line");
  const protectedPoints = d.things.filter(measured).flatMap(t => t.type === "line" || t.type === "dim" ? [t.a, t.b] : t.type === "rect" ? [[t.x, t.y], [t.x + t.w, t.y + t.h]] as Pt[] : []);
  for (const line of lines) {
    if (measured(line) || protectedPoints.some(p => distance(p, line.a) < .001 || distance(p, line.b) < .001)) continue;
    const len = distance(line.a, line.b); if (len < 12) continue;
    const angle = Math.atan2(line.b[1] - line.a[1], line.b[0] - line.a[0]);
    const candidates = [Math.round(angle / (Math.PI / 2)) * Math.PI / 2];
    for (const other of lines) if (other !== line) {
      const r = Math.atan2(other.b[1] - other.a[1], other.b[0] - other.a[0]);
      candidates.push(r + Math.round((angle - r) / (Math.PI / 2)) * Math.PI / 2);
    }
    const best = candidates.sort((a, b) => Math.abs(a - angle) - Math.abs(b - angle))[0];
    if (Math.abs(best - angle) < Math.PI / 60) line.b = [line.a[0] + len * Math.cos(best), line.a[1] + len * Math.sin(best)];
    for (const key of ["a", "b"] as const) {
      const candidates = lines.filter(t => t !== line).flatMap(t => [t.a, t.b].filter(p => distance(p, line[key]) > .001 && distance(p, line[key]) < Math.min(len, distance(t.a, t.b)) * .04));
      if (candidates.length) line[key] = [...candidates.sort((a, b) => distance(a, line[key]) - distance(b, line[key]))[0]];
    }
  }
  refreshLengths(d);
  return d;
}
