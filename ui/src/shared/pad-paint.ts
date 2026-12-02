import type { Drawing, DrawingThing, Ink } from "../../../src/shared/pad-drawing.js";
import { measureShort, piecePaths, pieceLabel, pieceSource, angleSource, angleShort, isGiven, type Measure } from "../../../src/shared/pad-drawing.js";
import type { Pt } from "../../../src/shared/protocol.js";
export type View = { s: number; x: number; y: number };
export const screenPoint = (p: Pt, v: View): Pt => [v.x + p[0] * v.s, v.y - p[1] * v.s];

/**
 * The inks. Each is dark enough to read as a thin line on white paper, and on a photo or a plan sheet every line is
 * drawn over a white edge, so the same five work there too. The paper itself is always light, whatever the app's theme.
 */
export const INK_COLOURS: Record<Ink, string> = { dark: "#202928", red: "#c93228", blue: "#216b9a", green: "#2b7a4b", grey: "#6f7a75" };
/** The same inks a step lighter, for a number the owner did not give. */
const QUIET_COLOURS: Record<Ink, string> = { dark: "#66736c", red: "#c9665e", blue: "#5a8eb2", green: "#5d9a78", grey: "#8a938e" };
/** A thing is drawn in the ink it asks for. With none named, a bot's thing is blue and the owner's is dark, as before. */
export const inkOf = (t: DrawingThing): Ink => t.ink ?? (t.by === "bot" ? "blue" : "dark");
const WEIGHTS = { 1: 1.5, 2: 2.6, 3: 4.2 } as const;
const GIVEN_FONT = "600 14px system-ui", QUIET_FONT = "italic 500 14px system-ui";
/** Dimensions: the gap left between the measured point and its extension line, and how far that line runs past. */
export const DIM_GAP = 5, DIM_PAST = 6;

export function points(t: DrawingThing, scale?: number): Pt[] {
  if (t.type === "stroke") return t.points;
  if (t.type === "poly") return t.closed ? [...t.points, t.points[0]] : t.points;
  if (t.type === "line") return [t.a, t.b];
  if (t.type === "dim") { const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], len = Math.hypot(dx, dy) || 1; return [t.a, t.b, [t.a[0] - dy / len * t.offset, t.a[1] + dx / len * t.offset], [t.b[0] - dy / len * t.offset, t.b[1] + dx / len * t.offset]]; }
  if (t.type === "rect") { const r = (t.rotation ?? 0) * Math.PI / 180; return [[0, 0], [t.w, 0], [t.w, t.h], [0, t.h], [0, 0]].map(([x, y]): Pt => [t.x + x * Math.cos(r) - y * Math.sin(r), t.y + x * Math.sin(r) + y * Math.cos(r)]); }
  if (t.type === "piece") return piecePaths(t, scale).flat();
  if (t.type === "angle") return [t.at, [t.at[0] - 80, t.at[1] - 80], [t.at[0] + 80, t.at[1] + 80]];
  return [t.at, ...(t.type === "label" && t.leader ? [t.leader] : [])];
}
export function shiftThing(t: DrawingThing, dx: number, dy: number) {
  const move = (p: Pt): Pt => [p[0] + dx, p[1] + dy];
  if (t.type === "stroke" || t.type === "poly") t.points = t.points.map(move);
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

/** A length tag beside a line or a rectangle's side, as the pad shows it and as a picture of the pad shows it. */
export type TagFace = { x: number; y: number; text: string; kind: "given" | "quiet" | "ask" };
/** A box with round corners, or a plain one where an older browser's canvas cannot round them. */
const roundBox = (c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) => { c.beginPath(); if (typeof c.roundRect === "function") c.roundRect(x, y, w, h, r); else c.rect(x, y, w, h); };
export function paintTags(c: CanvasRenderingContext2D, tags: TagFace[]) {
  for (const tag of tags) {
    c.save();
    c.font = tag.kind === "given" ? GIVEN_FONT : tag.kind === "quiet" ? QUIET_FONT : "500 14px system-ui"; c.textAlign = "center"; c.textBaseline = "middle";
    const w = c.measureText(tag.text).width + 14, h = 21, x = tag.x - w / 2, y = tag.y - h / 2;
    roundBox(c, x, y, w, h, 8); c.fillStyle = "#ffffffeb"; c.fill();
    c.lineWidth = 1; c.strokeStyle = tag.kind === "ask" ? "#e9c9b3" : tag.kind === "quiet" ? "#aab4ad" : "#d3dbd3";
    if (tag.kind === "quiet") c.setLineDash([3, 3]);
    c.stroke(); c.setLineDash([]);
    c.fillStyle = tag.kind === "ask" ? "#b4541a" : tag.kind === "quiet" ? QUIET_COLOURS.dark : INK_COLOURS.dark;
    c.fillText(tag.text, tag.x, tag.y + .5); c.restore();
  }
}

/**
 * lengths: also write each line's and rectangle's sizes beside it (the picture that is sent). preview: a dimension
 * still being dragged, drawn without its number. who: lay a soft band under everything a bot drew, for the owner's
 * "whose is whose" switch.
 */
export function paintDrawing(c: CanvasRenderingContext2D, d: Drawing, v: View, selected?: string, lengths = false, preview?: string, who = false) {
  const P = (p: Pt) => screenPoint(p, v);
  const path = (ps: Pt[], smooth = false, close = false) => {
    c.beginPath(); const p = ps.map(P); c.moveTo(...p[0]);
    if (p.length === 1) c.lineTo(p[0][0] + .01, p[0][1]);
    for (let i = 1; i < p.length; i++) {
      if (smooth && i < p.length - 1) c.quadraticCurveTo(...p[i], (p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2);
      else c.lineTo(...p[i]);
    }
    if (close) c.closePath();
    c.stroke();
  };
  const screenLine = (a: Pt, b: Pt) => { c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke(); };
  // A size the owner gave is written upright and strong. One he did not give is lighter and slanted, and its own
  // brackets or "≈" say so again, so the two can never be taken for each other.
  const number = (t: string, given: boolean, ink: Ink, p: Pt, rotation = 0) => { c.fillStyle = given ? INK_COLOURS[ink] : QUIET_COLOURS[ink]; text(t, p, rotation, given ? GIVEN_FONT : QUIET_FONT); };
  const size = (m: Measure, ink: Ink, p: Pt, rotation = 0) => number(measureShort(m), isGiven(m.source), ink, p, rotation);
  const text = (t: string, p: Pt, rotation = 0, font = GIVEN_FONT) => {
    c.font = font; c.textAlign = "center"; c.textBaseline = "middle";
    const width = c.measureText(t).width, transform = c.getTransform(), w = c.canvas.width / transform.a, h = c.canvas.height / transform.d;
    const halfX = Math.abs(Math.cos(rotation)) * width / 2 + 10, halfY = Math.abs(Math.sin(rotation)) * width / 2 + 10;
    // Words that would fall just over the edge are kept on the paper. Words whose place is well off the screen are
    // left out: a number parked at the edge, far from the line it belongs to, reads as belonging to something else.
    if (p[0] < -halfX - 30 || p[0] > w + halfX + 30 || p[1] < -halfY - 30 || p[1] > h + halfY + 30) return;
    c.save(); c.translate(Math.max(halfX, Math.min(w - halfX, p[0])), Math.max(halfY, Math.min(h - halfY, p[1]))); c.rotate(rotation);
    c.setLineDash([]); c.lineWidth = 5; c.strokeStyle = "#fff"; c.strokeText(t, 0, 0); c.fillText(t, 0, 0); c.restore();
  };
  const upright = (r: number) => r > Math.PI / 2 - 1e-6 ? r - Math.PI : r < -Math.PI / 2 - 1e-6 ? r + Math.PI : r;
  c.lineCap = "round"; c.lineJoin = "round";
  // Painted in layers over the whole drawing, so no line is ever drawn across a number: fills, then the band that
  // marks a bot's work, then every line, then every word and number, then the chosen thing's handles.
  const layer = (t: DrawingThing, pass: "fill" | "band" | "lines" | "words" | "handles") => {
    const ink = inkOf(t), colour = INK_COLOURS[ink], weight = WEIGHTS[t.weight ?? 2], dashed = t.style === "dashed";
    // A dimension is drawn finer than the thing it measures, so the thing's own outline stays the strongest line.
    const thin = Math.max(1.2, weight * .58);
    c.fillStyle = colour;
    const outline = t.type === "rect" || t.type === "poly" && t.closed ? points(t).map(P) : undefined;
    const fill = (t.type === "rect" || t.type === "poly") && outline && t.fill && t.fill !== "none" ? t.fill : undefined;
    if (pass === "fill" && fill && outline) {
      c.save(); c.beginPath(); c.moveTo(...outline[0]); for (const p of outline.slice(1)) c.lineTo(...p); c.closePath();
      if (fill === "hatch") {
        c.clip(); c.strokeStyle = colour; c.globalAlpha = .5; c.lineWidth = 1;
        const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys), tall = y1 - y0;
        c.beginPath(); for (let x = x0 - tall; x < x1; x += 9) { c.moveTo(x, y1); c.lineTo(x + tall, y0); } c.stroke();
      } else { c.globalAlpha = .13; c.fill(); }
      c.restore();
    }
    const shape = (extra = 0) => {
      const w = weight + extra;
      c.lineWidth = w; c.setLineDash(dashed ? [Math.max(6, weight * 3.2), Math.max(5, weight * 2.6)] : []);
      // A finger stroke is smoothed. A bot's stroke is drawn point to point, so a straight line stays straight.
      if (t.type === "stroke") path(t.points, t.by !== "bot");
      else if (t.type === "poly") path(t.points, false, !!t.closed);
      else if (t.type === "line" || t.type === "rect") path(points(t));
      else if (t.type === "piece") for (const ps of piecePaths(t, d.scale)) path(ps);
      else if (t.type === "label" && t.leader) {
        // The leader starts clear of the words and ends in a small dot on what it points at.
        c.font = GIVEN_FONT; const at = P(t.at), to = P(t.leader), len = Math.hypot(to[0] - at[0], to[1] - at[1]) || 1, ux = (to[0] - at[0]) / len, uy = (to[1] - at[1]) / len;
        const clear = Math.min((c.measureText(t.text).width / 2 + 7) / Math.max(Math.abs(ux), 1e-6), 16 / Math.max(Math.abs(uy), 1e-6));
        if (len > clear + 2) { screenLine([at[0] + ux * clear, at[1] + uy * clear], to); c.setLineDash([]); c.beginPath(); c.arc(to[0], to[1], 1.6 + w / 2, 0, Math.PI * 2); c.fillStyle = c.strokeStyle; c.fill(); c.fillStyle = colour; }
      } else if (t.type === "dim") {
        // Drawn as a drafter draws one: each extension line starts a small gap off the measured point, so the thing
        // measured keeps a clean outline, and stops just past the dimension line. A short stroke marks each end.
        const a = P(t.a), b = P(t.b), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
        const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], long = Math.hypot(dx, dy) || 1, n: Pt = [-dy / long, -dx / long], off = t.offset * v.s, side = off < 0 ? -1 : 1;
        c.lineWidth = thin + extra; c.setLineDash(dashed ? [6, 5] : []);
        const ends = [a, b].map((p): Pt => [p[0] + n[0] * off, p[1] + n[1] * off]);
        if (Math.abs(off) > DIM_GAP + 2) for (const [i, p] of [a, b].entries()) screenLine([p[0] + n[0] * side * DIM_GAP, p[1] + n[1] * side * DIM_GAP], [ends[i][0] + n[0] * side * DIM_PAST, ends[i][1] + n[1] * side * DIM_PAST]);
        screenLine(ends[0], ends[1]);
        c.setLineDash([]); c.lineWidth = thin + .7 + extra;
        const tick: Pt = [(u[0] + n[0]) * 4.2, (u[1] + n[1]) * 4.2];
        for (const p of ends) screenLine([p[0] - tick[0], p[1] - tick[1]], [p[0] + tick[0], p[1] + tick[1]]);
      } else if (t.type === "angle") {
        c.lineWidth = thin + extra;
        const p = P(t.at); c.beginPath(); c.arc(...p, 36, -t.to_deg * Math.PI / 180, -t.from_deg * Math.PI / 180); c.stroke();
        for (const angle of [t.from_deg, t.to_deg]) path([t.at, [t.at[0] + 50 / v.s * Math.cos(angle * Math.PI / 180), t.at[1] + 50 / v.s * Math.sin(angle * Math.PI / 180)]]);
      }
      c.setLineDash([]);
    };
    if (pass === "band" && t.by === "bot") {
      c.strokeStyle = "#ffc93c66"; shape(11);
      if (t.type === "label") { c.font = GIVEN_FONT; const p = P(t.at), w = c.measureText(t.text).width + 16; c.fillStyle = "#ffc93c66"; roundBox(c, p[0] - w / 2, p[1] - 13, w, 26, 8); c.fill(); c.fillStyle = colour; }
    }
    if (pass === "lines") {
      if (d.paper.type !== "blank") { c.strokeStyle = "white"; shape(3.4); }
      c.strokeStyle = colour; shape();
    }
    if (pass === "handles" && t.id === selected) {
      c.strokeStyle = "#df671c"; c.fillStyle = "white"; c.lineWidth = 2;
      for (const p of points(t, d.scale).filter((_, i, a) => i === 0 || i === a.length - 1)) { c.beginPath(); c.arc(...P(p), 6, 0, Math.PI * 2); c.fill(); c.stroke(); }
    }
    if (pass !== "words") return;
    if (t.type === "label") { c.fillStyle = colour; text(t.text, P(t.at)); }
    if (t.type === "dim" && t.id !== preview) {
      const a = P(t.a), b = P(t.b), len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, u: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const dx = t.b[0] - t.a[0], dy = t.b[1] - t.a[1], long = Math.hypot(dx, dy) || 1, n: Pt = [-dy / long, -dx / long], off = t.offset * v.s, side = off < 0 ? -1 : 1;
      const words = measureShort(t.measurement), given = isGiven(t.measurement.source);
      c.font = given ? GIVEN_FONT : QUIET_FONT;
      // The number sits beyond the dimension line, on the far side from what is measured, clear of every line. On a
      // dimension too short to hold it, it moves along past the far end instead.
      const wide = c.measureText(words).width, short = wide + 18 > len, along = short ? len / 2 + wide / 2 + 14 : 0, out = off + (short ? 0 : side * 13);
      number(words, given, ink, [(a[0] + b[0]) / 2 + u[0] * along + n[0] * out, (a[1] + b[1]) / 2 + u[1] * along + n[1] * out], upright(Math.atan2(u[1], u[0])));
    }
    if (t.type === "angle") number(angleShort(t), isGiven(angleSource(t)), ink, [P(t.at)[0] + 60, P(t.at)[1] - 18]);
    if (t.type === "piece") {
      // A piece's label goes under the piece however it is turned, never across it.
      const ps = piecePaths(t, d.scale).flat().map(P);
      const shown = t.piece === "run" ? ["centres"] as const : t.piece === "post" ? ["width", "depth"] as const : ["width"] as const;
      number(pieceLabel(t), shown.every(key => isGiven(pieceSource(t, key))), ink, [(Math.min(...ps.map(p => p[0])) + Math.max(...ps.map(p => p[0]))) / 2, Math.max(...ps.map(p => p[1])) + 16]);
    }
    if (lengths && t.type === "line" && t.length) {
      // In the picture that is sent, a line's length is written beside its middle, clear of the line.
      const a = P(t.a), b = P(t.b);
      const rotation = upright(Math.atan2(b[1] - a[1], b[0] - a[0]));
      size(t.length, ink, [(a[0] + b[0]) / 2 + Math.sin(rotation) * 14, (a[1] + b[1]) / 2 - Math.cos(rotation) * 14], rotation);
    }
    if (lengths && t.type === "rect") {
      const ps = points(t).map(P);
      const side = (m: Measure, a: Pt, b: Pt, sign: number) => { const r = Math.atan2(b[1] - a[1], b[0] - a[0]); const p: Pt = [(a[0] + b[0]) / 2 + Math.sin(r) * 14 * sign, (a[1] + b[1]) / 2 - Math.cos(r) * 14 * sign]; size(m, ink, p, upright(r)); };
      if (t.width) side(t.width, ps[3], ps[2], 1);
      if (t.height) side(t.height, ps[1], ps[2], -1);
    }
  };
  for (const pass of ["fill", ...(who ? ["band"] as const : []), "lines", "words", "handles"] as const) for (const t of d.things) layer(t, pass);
}
