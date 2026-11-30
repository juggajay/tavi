import type { Drawing, DrawingThing } from "../../../src/shared/pad-drawing.js";
import { measureShort, piecePaths, pieceLabel, angleSource, type Measure } from "../../../src/shared/pad-drawing.js";
import type { Pt } from "../../../src/shared/protocol.js";
export type View = { s: number; x: number; y: number };
export const screenPoint = (p: Pt, v: View): Pt => [v.x + p[0] * v.s, v.y - p[1] * v.s];
export function points(t: DrawingThing, scale?: number): Pt[] {
  if (t.type === "stroke") return t.points;
  if (t.type === "line") return [t.a, t.b];
  if (t.type === "dim") { const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], len = Math.hypot(dx, dy) || 1; return [t.a, t.b, [t.a[0] - dy / len * t.offset, t.a[1] + dx / len * t.offset], [t.b[0] - dy / len * t.offset, t.b[1] + dx / len * t.offset]]; }
  if (t.type === "rect") { const r = (t.rotation ?? 0) * Math.PI / 180; return [[0, 0], [t.w, 0], [t.w, t.h], [0, t.h], [0, 0]].map(([x, y]): Pt => [t.x + x * Math.cos(r) - y * Math.sin(r), t.y + x * Math.sin(r) + y * Math.cos(r)]); }
  if (t.type === "piece") return piecePaths(t, scale).flat();
  if (t.type === "angle") return [t.at, [t.at[0] - 80, t.at[1] - 80], [t.at[0] + 80, t.at[1] + 80]];
  return [t.at, ...(t.type === "label" && t.leader ? [t.leader] : [])];
}
export function shiftThing(t: DrawingThing, dx: number, dy: number) {
  const move = (p: Pt): Pt => [p[0] + dx, p[1] + dy];
  if (t.type === "stroke") t.points = t.points.map(move);
  else if (t.type === "line" || t.type === "dim") { t.a = move(t.a); t.b = move(t.b); }
  else if (t.type === "rect") { t.x += dx; t.y += dy; }
  else { t.at = move(t.at); if (t.type === "label" && t.leader) t.leader = move(t.leader); }
}
export function drawingBounds(d: Drawing) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (p: Pt) => { x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]); };
  for (const t of d.things) for (const p of points(t, d.scale)) add(p);
  if (d.paper.type !== "blank") { add([0, 0]); add([d.paper.w, d.paper.h]); }
  if (!Number.isFinite(x0)) { add([-500, -700]); add([500, 700]); }
  return { x0, y0, x1, y1 };
}
export function segmentDistance(p: Pt, a: Pt, b: Pt) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const k = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - dx * k, p[1] - a[1] - dy * k);
}
export function hitThing(d: Drawing, p: Pt, tolerance: number) {
  return [...d.things].reverse().find(t => {
    const ps = points(t, d.scale);
    if (t.type === "piece") return piecePaths(t, d.scale).some(path => path.slice(1).some((q, i) => segmentDistance(p, path[i], q) < tolerance));
    if (t.type === "dim") return [[ps[0], ps[2]], [ps[1], ps[3]], [ps[2], ps[3]], [ps[0], ps[1]]].some(([a, b]) => segmentDistance(p, a, b) < tolerance);
    if (ps.length === 1) return Math.hypot(p[0] - ps[0][0], p[1] - ps[0][1]) < tolerance * (t.type === "label" ? 3 : 1.5);
    return ps.slice(1).some((q, i) => segmentDistance(p, ps[i], q) < tolerance);
  });
}
export function paintDrawing(c: CanvasRenderingContext2D, d: Drawing, v: View, selected?: string, lengths = false, preview?: string) {
  const P = (p: Pt) => screenPoint(p, v);
  const path = (ps: Pt[], smooth = false) => {
    c.beginPath(); const p = ps.map(P); c.moveTo(...p[0]);
    if (p.length === 1) c.lineTo(p[0][0] + .01, p[0][1]);
    for (let i = 1; i < p.length; i++) {
      if (smooth && i < p.length - 1) c.quadraticCurveTo(...p[i], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
      else c.lineTo(...p[i]);
    }
    c.stroke();
  };
  // A worked out size is drawn lighter than one the owner typed, as well as carrying its "≈".
  const size = (m: Measure, p: Pt, rotation = 0) => { const ink = c.fillStyle; if (m.source === "worked") c.fillStyle = "#66736c"; text(measureShort(m), p, rotation); c.fillStyle = ink; };
  const text = (t: string, p: Pt, rotation = 0) => {
    c.font = "600 14px system-ui"; c.textAlign = "center"; c.textBaseline = "middle";
    const width = c.measureText(t).width, transform = c.getTransform(), w = c.canvas.width / transform.a, h = c.canvas.height / transform.d;
    const halfX = Math.abs(Math.cos(rotation)) * width / 2 + 10, halfY = Math.abs(Math.sin(rotation)) * width / 2 + 10;
    c.save(); c.translate(Math.max(halfX, Math.min(w - halfX, p[0])), Math.max(halfY, Math.min(h - halfY, p[1]))); c.rotate(rotation);
    c.lineWidth = 5; c.strokeStyle = "#fff"; c.strokeText(t, 0, 0); c.fillText(t, 0, 0); c.restore();
  };
  c.lineCap = "round"; c.lineJoin = "round";
  for (const t of d.things) {
    const colour = t.by === "bot" || t.changedBy === "bot" ? "#216b9a" : t.ink === "red" ? "#c93228" : "#202928"; c.fillStyle = colour;
    const shape = () => {
      if (t.type === "stroke") path(t.points, true);
      else if (t.type === "line" || t.type === "rect") path(points(t));
      else if (t.type === "piece") for (const ps of piecePaths(t, d.scale)) path(ps);
      else if (t.type === "label" && t.leader) path([t.at, t.leader]);
      else if (t.type === "dim") {
        const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], len = Math.hypot(dx, dy) || 1, n: Pt = [-dy / len, dx / len];
        const a: Pt = [t.a[0] + n[0] * t.offset, t.a[1] + n[1] * t.offset], b: Pt = [t.b[0] + n[0] * t.offset, t.b[1] + n[1] * t.offset];
        path([t.a, [a[0] + n[0] * 6 / v.s, a[1] + n[1] * 6 / v.s]]); path([t.b, [b[0] + n[0] * 6 / v.s, b[1] + n[1] * 6 / v.s]]); path([a, b]);
        for (const p of [a, b]) path([[p[0] - 5 / v.s, p[1] - 5 / v.s], [p[0] + 5 / v.s, p[1] + 5 / v.s]]);
      } else if (t.type === "angle") {
        const p = P(t.at); c.beginPath(); c.arc(...p, 36, -t.to_deg * Math.PI / 180, -t.from_deg * Math.PI / 180); c.stroke();
        for (const angle of [t.from_deg, t.to_deg]) path([t.at, [t.at[0] + 50 / v.s * Math.cos(angle * Math.PI / 180), t.at[1] + 50 / v.s * Math.sin(angle * Math.PI / 180)]]);
      }
    };
    if (d.paper.type !== "blank") { c.strokeStyle = "white"; c.lineWidth = 6; shape(); }
    c.strokeStyle = colour; c.lineWidth = 2.6; shape();
    if (t.type === "label") text(t.text, P(t.at));
    if (t.type === "dim" && t.id !== preview) {
      const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], len = Math.hypot(dx, dy) || 1;
      let rotation = Math.atan2(-dy, dx); if (rotation > Math.PI / 2) rotation -= Math.PI; if (rotation < -Math.PI / 2) rotation += Math.PI;
      // The number sits above the middle of the dimension line. On a short one it moves out past the far end, clear of the ticks.
      c.font = "600 14px system-ui";
      const short = c.measureText(measureShort(t.measurement)).width + 16 > len * v.s, along = short ? len / 2 + (c.measureText(measureShort(t.measurement)).width / 2 + 14) / v.s : 0;
      const out = t.offset + (short ? 0 : 15 / v.s);
      size(t.measurement, P([(t.a[0] + t.b[0]) / 2 + dx / len * along - dy / len * out, (t.a[1] + t.b[1]) / 2 + dy / len * along + dx / len * out]), rotation);
    }
    if (t.type === "angle") {
      const source = angleSource(t);
      if (source === "worked") c.fillStyle = "#66736c";
      text(`${source === "worked" ? "≈ " : ""}${t.text?.replace(/\s*\(typed\)$/, "") ?? `${Math.round(((t.to_deg - t.from_deg) % 360 + 360) % 360)}°`}${source === "suggested" ? " suggested" : ""}`, [P(t.at)[0] + 60, P(t.at)[1] - 18]);
      c.fillStyle = colour;
    }
    if (t.type === "piece") {
      // A piece's label goes under the piece however it is turned, never across it.
      const ps = piecePaths(t, d.scale).flat().map(P);
      text(pieceLabel(t), [(Math.min(...ps.map(p => p[0])) + Math.max(...ps.map(p => p[0]))) / 2, Math.max(...ps.map(p => p[1])) + 16]);
    }
    if (lengths && t.type === "line" && t.length) {
      // In the picture that is sent, a line's length is written beside its middle, clear of the line.
      const a = P(t.a), b = P(t.b);
      let rotation = Math.atan2(b[1] - a[1], b[0] - a[0]); if (rotation > Math.PI / 2) rotation -= Math.PI; if (rotation < -Math.PI / 2) rotation += Math.PI;
      size(t.length, [(a[0] + b[0]) / 2 + Math.sin(rotation) * 14, (a[1] + b[1]) / 2 - Math.cos(rotation) * 14], rotation);
    }
    if (lengths && t.type === "rect") {
      const ps = points(t).map(P);
      const side = (m: Measure, a: Pt, b: Pt, sign: number) => { let r = Math.atan2(b[1] - a[1], b[0] - a[0]); const p: Pt = [(a[0] + b[0]) / 2 + Math.sin(r) * 14 * sign, (a[1] + b[1]) / 2 - Math.cos(r) * 14 * sign]; if (r > Math.PI / 2) r -= Math.PI; if (r < -Math.PI / 2) r += Math.PI; size(m, p, r); };
      if (t.width) side(t.width, ps[3], ps[2], 1);
      if (t.height) side(t.height, ps[1], ps[2], -1);
    }
    if (t.id === selected) {
      c.strokeStyle = "#df671c"; c.fillStyle = "white"; c.lineWidth = 2;
      for (const p of points(t, d.scale).filter((_, i, a) => i === 0 || i === a.length - 1)) { c.beginPath(); c.arc(...P(p), 6, 0, Math.PI * 2); c.fill(); c.stroke(); }
    }
  }
}
