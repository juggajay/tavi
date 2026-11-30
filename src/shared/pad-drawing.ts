import type { Pt, SketchShape } from "./protocol.js";

export type Measure = { mm: number; source: "typed" | "worked" };
type Made = { id: string; by: "owner" | "bot"; ink?: "dark" | "red"; name?: string };
export type Piece = { type: "piece"; piece: "door" | "window" | "opening" | "post" | "run"; at: Pt; rotation: number; width: number; depth: number; hand: "left" | "right"; count: number; centres: number; sized?: boolean };
export type DrawingThing = Made & (
  | { type: "stroke"; points: Pt[] }
  | (Extract<SketchShape, { type: "line" }> & { length?: Measure })
  | (Extract<SketchShape, { type: "rect" }> & { width?: Measure; height?: Measure })
  | (Extract<SketchShape, { type: "dim" }> & { measurement: Measure })
  | Extract<SketchShape, { type: "angle" | "label" }>
  | Piece
);
export type Drawing = {
  version: 1;
  paper: { type: "blank" } | { type: "photo"; file: string; w: number; h: number };
  scale?: number;
  things: DrawingThing[];
  previous?: string;
};
export const blankDrawing = (): Drawing => ({ version: 1, paper: { type: "blank" }, things: [] });
export const distance = (a: Pt, b: Pt) => Math.hypot(b[0] - a[0], b[1] - a[1]);
export function newPiece(piece: Piece["piece"], at: Pt): DrawingThing & Piece {
  return { type: "piece", piece, id: crypto.randomUUID(), by: "owner", at, rotation: 0, width: piece === "post" ? 90 : piece === "run" ? 2250 : piece === "door" ? 820 : 1200, depth: piece === "post" || piece === "run" ? 45 : 100, hand: "left", count: 6, centres: 450 };
}
/** Each path is original, simple drafting ink. Sizes stay in millimetres before a paper scale exists. */
export function piecePaths(p: Piece, scale?: number): Pt[][] {
  const unit = scale ?? p.width / (p.piece === "post" ? 100 : 220), w = p.width / unit, depth = p.depth / unit;
  let paths: Pt[][] = [];
  if (p.piece === "opening") paths = [[[0, -depth / 2], [0, depth / 2]], [[w, -depth / 2], [w, depth / 2]]];
  if (p.piece === "window") paths = [[[0, -depth / 2], [w, -depth / 2], [w, depth / 2], [0, depth / 2], [0, -depth / 2]], [[0, 0], [w, 0]]];
  if (p.piece === "post") paths = [[[0, 0], [w, 0], [w, depth], [0, depth], [0, 0]], [[0, 0], [w, depth]], [[0, depth], [w, 0]]];
  if (p.piece === "door") {
    const flip = p.hand === "right", x = flip ? w : 0, sign = flip ? -1 : 1;
    paths = [[[0, 0], [w, 0]], [[x, 0], [x, w]], Array.from({ length: 25 }, (_, i): Pt => { const a = i / 24 * Math.PI / 2; return [x + sign * w * Math.cos(a), w * Math.sin(a)]; })];
  }
  // Members are drawn as long as suits the run, whatever the paper scale.
  if (p.piece === "run") { const long = Math.max(40, w * .4); for (let i = 0; i < p.count; i++) { const x = i * p.centres / unit; paths.push([[x, 0], [x, long]], [[x + depth, 0], [x + depth, long]]); } }
  const r = p.rotation * Math.PI / 180;
  return paths.map(path => path.map(([x, y]): Pt => [p.at[0] + x * Math.cos(r) - y * Math.sin(r), p.at[1] + x * Math.sin(r) + y * Math.cos(r)]));
}
/** The short label written beside a piece on the paper. The bot gets the fuller words below. */
export const pieceLabel = (p: Piece) => {
  const n = (v: number) => String(Math.round(v * 10) / 10);
  return p.piece === "run" ? `${p.count} at ${n(p.centres)} centres` : p.piece === "post" ? `${n(p.width)} × ${n(p.depth)}` : `${p.piece[0].toUpperCase()}${p.piece.slice(1)} ${n(p.width)}`;
};
export const pieceWords = (p: Piece) => p.piece === "run" ? `${p.count} at ${p.centres} mm centres` : `${p.piece}: ${p.width} mm${p.piece === "post" ? ` by ${p.depth} mm` : p.piece === "door" ? `, ${p.hand} hand` : ""}`;

export function parseLength(words: string): number | null {
  const m = /^\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(mm|m)?\s*$/i.exec(words);
  if (!m) return null;
  const n = Number(m[1].replaceAll(",", "")) * (m[2]?.toLowerCase() === "m" ? 1000 : 1);
  return n > 0 && n <= 200_000 ? n : null;
}

/** A first real length sets paper scale. Later lengths keep the start and direction. */
export function setLineLength(d: Drawing, line: Extract<DrawingThing, { type: "line" }>, mm: number) {
  const len = distance(line.a, line.b);
  if (!len || !Number.isFinite(mm) || mm <= 0 || mm > 200_000) return;
  if (d.paper.type === "blank") {
    if (!d.scale) d.scale = mm / len;
    const k = mm / d.scale / len;
    line.b = [line.a[0] + (line.b[0] - line.a[0]) * k, line.a[1] + (line.b[1] - line.a[1]) * k];
  }
  line.length = { mm, source: "typed" };
  refreshLengths(d);
}
export function refreshLengths(d: Drawing) {
  for (const t of d.things) {
    if (t.type === "dim" && t.measurement.source === "worked" && d.paper.type === "blank" && d.scale) t.measurement.mm = distance(t.a, t.b) * d.scale;
    if (t.type === "line" && t.length?.source !== "typed") {
      t.length = d.paper.type === "blank" && d.scale ? { mm: distance(t.a, t.b) * d.scale, source: "worked" } : undefined;
    }
    if (t.type === "rect") for (const [key, size] of [["width", t.w], ["height", t.h]] as const) {
      if (t[key]?.source !== "typed") t[key] = d.paper.type === "blank" && d.scale ? { mm: size * d.scale, source: "worked" } : undefined;
    }
  }
}
export function angleFromPoints(a: Pt, at: Pt, b: Pt) {
  let from_deg = Math.atan2(a[1] - at[1], a[0] - at[0]) * 180 / Math.PI;
  let to_deg = Math.atan2(b[1] - at[1], b[0] - at[0]) * 180 / Math.PI;
  if (((to_deg - from_deg) % 360 + 360) % 360 > 180) [from_deg, to_deg] = [to_deg, from_deg];
  return { from_deg, to_deg };
}
export function setRectLength(d: Drawing, r: Extract<DrawingThing, { type: "rect" }>, side: "width" | "height", mm: number) {
  const key = side === "width" ? "w" : "h";
  if (d.paper.type === "blank") {
    if (!d.scale) d.scale = mm / r[key];
    r[key] = mm / d.scale;
  }
  r[side] = { mm, source: "typed" };
  refreshLengths(d);
}

export function snapPoint(a: Pt, raw: Pt, things: DrawingThing[], tolerance: number, off = false): { point: Pt; label: string } {
  if (off) return { point: raw, label: "" };
  const lines = things.filter((t): t is Extract<DrawingThing, { type: "line" }> => t.type === "line");
  for (const l of lines) for (const [p, label] of [[l.a, "End"], [l.b, "End"], [[(l.a[0] + l.b[0]) / 2, (l.a[1] + l.b[1]) / 2], "Middle"]] as [Pt, string][]) {
    if (distance(p, raw) <= tolerance) return { point: [...p], label };
  }
  const len = distance(a, raw), angle = Math.atan2(raw[1] - a[1], raw[0] - a[0]);
  const choices: { deg: number; label: string }[] = [];
  for (const base of [0, 15, 22.5, 25, 30, 35, 45, 90]) for (const sign of [-1, 1]) for (const turn of [0, 180]) choices.push({ deg: base * sign + turn, label: base === 0 ? "Level" : base === 90 ? "Plumb" : `${base} degrees` });
  for (const l of lines) {
    const deg = Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180 / Math.PI;
    for (const turn of [0, 90, 180, 270]) choices.push({ deg: deg + turn, label: turn % 180 ? "Square" : "In line" });
  }
  let best = Infinity, hit = { point: raw, label: "" };
  for (const c of choices) {
    const r = c.deg * Math.PI / 180;
    const delta = Math.abs(Math.atan2(Math.sin(angle - r), Math.cos(angle - r)));
    if (delta < best && delta < 3 * Math.PI / 180) {
      best = delta;
      hit = { point: [a[0] + len * Math.cos(r), a[1] + len * Math.sin(r)], label: c.label };
    }
  }
  return hit;
}

export const measureWords = (m: Measure) => `${m.source === "typed" ? m.mm : Math.round(m.mm * 10) / 10} mm (${m.source === "typed" ? "measured" : "worked out"})`;
/** On the paper a typed size is the bare number in millimetres; a worked out one always carries "≈". */
export const measureShort = (m: Measure) => m.source === "typed" ? String(m.mm) : `≈ ${Math.round(m.mm)}`;
export function drawingWords(d: Drawing): string {
  const typed = d.things.some(t => t.type === "dim" && t.measurement.source === "typed" || t.type === "line" && t.length?.source === "typed" || t.type === "rect" && (t.width?.source === "typed" || t.height?.source === "typed"));
  const head = !typed ? "drawn by hand (not to scale)" : d.paper.type === "photo" ? "marked photo; only typed sizes are measurements; not to scale" : d.scale ? "paper drawing to scale; typed sizes are measurements" : "drawn by hand (not to scale); typed sizes are measurements";
  const lines: string[] = [];
  for (const t of d.things) {
    const name = (t.name || `${t.type} ${d.things.indexOf(t) + 1}`).replace(/\s+/g, " ");
    if (t.type === "line" && t.length) lines.push(`${name}: ${measureWords(t.length)}`);
    if (t.type === "rect") for (const [side, m] of [["width", t.width], ["height", t.height]] as const) if (m) lines.push(`${name} ${side}: ${measureWords(m)}`);
    if (t.type === "dim") lines.push(`${name}: ${measureWords(t.measurement)}`);
    if (t.type === "label") lines.push(`Note: ${t.text.replace(/\s+/g, " ")}`);
    if (t.type === "angle") lines.push(`Angle: ${t.text?.replace(/\s+/g, " ") ?? `${Math.round(((t.to_deg - t.from_deg) % 360 + 360) % 360)} degrees (worked out)`}`);
    if (t.type === "piece") lines.push(`${pieceWords(t)} (${t.sized ? "entered size" : "starting size, not measured"})`);
  }
  return [head, ...lines.slice(0, 18), ...(lines.length > 18 ? [`${lines.length - 18} more labels or sizes are in the drawing; ask which matters.`] : [])].join("\n");
}
