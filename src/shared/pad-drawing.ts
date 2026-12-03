import type { Pt, SketchShape } from "./protocol.js";

export type SizeSource = "typed" | "said" | "worked" | "suggested";
export type Measure = { mm: number; source: SizeSource };
/** The inks a thing can be drawn in. A bot's thing with no ink named is drawn blue, as it always was. */
export const INKS = ["dark", "red", "blue", "green", "grey"] as const;
export type Ink = (typeof INKS)[number];
/** How a rectangle or a closed outline is filled. "timber" is the older name for a light wash. */
export type PadFill = NonNullable<Extract<SketchShape, { type: "rect" }>["fill"]> | "tint";
type Made = { id: string; by: "owner" | "bot"; ink?: Ink; name?: string; changedBy?: "bot"; style?: "solid" | "dashed"; weight?: 1 | 2 | 3 };
export type Piece = { type: "piece"; piece: "door" | "window" | "opening" | "post" | "run"; at: Pt; rotation: number; width: number; depth: number; hand: "left" | "right"; count: number; centres: number; sized?: boolean; by?: "owner" | "bot"; sizeSources?: Partial<Record<"width" | "depth" | "centres", SizeSource>> };
export type DrawingThing = Made & (
  | { type: "stroke"; points: Pt[] }
  | (Extract<SketchShape, { type: "line" }> & { length?: Measure })
  | (Omit<Extract<SketchShape, { type: "rect" }>, "fill"> & { fill?: PadFill; width?: Measure; height?: Measure; rotation?: number })
  /** Straight segments through the points, in order: never smoothed. Closed joins the last point to the first. */
  | { type: "poly"; points: Pt[]; closed?: boolean; fill?: PadFill }
  | (Extract<SketchShape, { type: "dim" }> & { measurement: Measure })
  | Extract<SketchShape, { type: "label" }>
  | (Extract<SketchShape, { type: "angle" }> & { source?: SizeSource })
  | Piece
);
export type Drawing = {
  version: 1;
  paper: { type: "blank" } | { type: "photo"; file: string; w: number; h: number } | SheetPaper;
  scale?: number;
  things: DrawingThing[];
  previous?: string;
};
export type SheetPaper = { type: "sheet"; sheet: string; file: string; page: number; box: [number, number, number, number]; w: number; h: number; number?: string; title?: string; revision?: string };
export const sheetPadUrl = (p: SheetPaper, image = false) => `/api/sheets/${encodeURIComponent(p.sheet)}/pad${image ? "-image" : ""}?box=${p.box.join(",")}&file=${encodeURIComponent(p.file)}&page=${p.page}`;
export const blankDrawing = (): Drawing => ({ version: 1, paper: { type: "blank" }, things: [] });
export type PadReport = { session: string; revision: number; drawing: Drawing; selected?: string; newest?: string; receipts?: { request: string; revision: number; error?: string }[] };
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
  const v = (key: "width" | "depth" | "centres") => pieceSource(p, key) === "worked" ? `≈ ${n(p[key])}` : pieceSource(p, key) === "suggested" ? `(${n(p[key])})` : n(p[key]);
  return p.piece === "run" ? `${p.count} at ${v("centres")} centres` : p.piece === "post" ? `${v("width")} × ${v("depth")}` : `${p.piece[0].toUpperCase()}${p.piece.slice(1)} ${v("width")}`;
};
export const pieceSource = (p: Piece, key: "width" | "depth" | "centres") => p.sizeSources?.[key] ?? (p.sized && p.by !== "bot" ? "typed" : "suggested");
export const pieceWords = (p: Piece) => `${p.piece}: width ${measureWords({ mm: p.width, source: pieceSource(p, "width") })}, depth ${measureWords({ mm: p.depth, source: pieceSource(p, "depth") })}${p.piece === "run" ? `; ${p.count} at ${measureWords({ mm: p.centres, source: pieceSource(p, "centres") })} centres` : p.piece === "door" ? `, ${p.hand} hand` : ""}`;

export function parseLength(words: string): number | null {
  const m = /^\s*(\d+(?:,\d{3})*(?:\.\d+)?)\s*(mm|m)?\s*$/i.exec(words);
  if (!m) return null;
  const n = Number(m[1].replaceAll(",", "")) * (m[2]?.toLowerCase() === "m" ? 1000 : 1);
  return n > 0 && n <= 200_000 ? n : null;
}

/**
 * How things keep their places when a size is given.
 *
 * On blank paper a first real length sets the paper scale: so many millimetres to one unit of the paper. A thing whose
 * stated size disagrees with the scale is redrawn to its size. Done one thing at a time, each about its own start or
 * corner, that pulled apart things which had been placed to meet: a bot drew an opening 1200 wide with two leaves of
 * 600 side by side in it, the paper already had another scale, each rectangle shrank towards its own corner, and the
 * second leaf was left standing outside the opening. So things placed together are now moved together: one change of
 * size for the whole group, about the paper's own zero point, and only what still disagrees after that is redrawn
 * alone.
 */
const SAME_SCALE = 0.005; // sizes within half a percent of each other are drawn to the same scale
const sameScale = (a: number, b: number) => Math.abs(a / b - 1) <= SAME_SCALE;
type Claim = { k: number; real: boolean };
/** The scales a thing's own stated sizes imply: millimetres for one unit of the paper. */
function claims(t: DrawingThing): Claim[] {
  const out: Claim[] = [];
  const add = (m: Measure | undefined, units: number) => { if (m && m.source !== "worked" && units > 0) out.push({ k: m.mm / units, real: m.source !== "suggested" }); };
  if (t.type === "line") add(t.length, distance(t.a, t.b));
  if (t.type === "rect") { add(t.width, t.w); add(t.height, t.h); }
  if (t.type === "dim") add(t.measurement, distance(t.a, t.b));
  return out;
}
/** The scale most of these sizes agree on. Equal support goes to the scale preferred, else to the first given. */
function commonScale(list: Claim[], prefer?: number): number {
  let best = list[0].k, most = 0;
  for (const c of list) {
    const count = list.filter(o => sameScale(o.k, c.k)).length, preferred = prefer !== undefined && sameScale(c.k, prefer);
    if (count > most || count === most && preferred && !sameScale(best, prefer!)) { best = preferred ? prefer! : c.k; most = count; }
  }
  return best;
}
/** Make a thing bigger or smaller about the paper's zero point, with everything that places it. */
export function scaleThing(t: DrawingThing, f: number) {
  const p = (q: Pt): Pt => [q[0] * f, q[1] * f];
  if (t.type === "stroke" || t.type === "poly") t.points = t.points.map(p);
  else if (t.type === "line") { t.a = p(t.a); t.b = p(t.b); }
  else if (t.type === "dim") { t.a = p(t.a); t.b = p(t.b); t.offset *= f; }
  else if (t.type === "rect") { t.x *= f; t.y *= f; t.w *= f; t.h *= f; }
  else { t.at = p(t.at); if (t.type === "label" && t.leader) t.leader = p(t.leader); }
}
/** Move a group drawn to one scale onto the paper's scale, as one. Things sized to some other scale stay put. */
function moveTogether(d: Drawing, group: DrawingThing[], sized: Claim[]): number | undefined {
  if (!d.scale || !sized.length) return undefined;
  const k = commonScale(sized, d.scale);
  if (sameScale(k, d.scale)) return undefined;
  const f = k / d.scale;
  for (const t of group) { const own = claims(t); if (!own.length || own.some(c => sameScale(c.k, k))) scaleThing(t, f); }
  return f;
}
/** A thing whose stated size still disagrees with how long it is drawn is redrawn from its own start or corner. */
function fitOwn(d: Drawing, t: DrawingThing, only?: SizeSource) {
  if (!d.scale) return;
  if (t.type === "line" && t.length && t.length.source !== "worked" && (!only || t.length.source === only)) {
    const len = distance(t.a, t.b), want = t.length.mm / d.scale;
    if (len && !sameScale(len, want)) t.b = [t.a[0] + (t.b[0] - t.a[0]) * want / len, t.a[1] + (t.b[1] - t.a[1]) * want / len];
  }
  if (t.type === "rect") for (const [side, key] of [["width", "w"], ["height", "h"]] as const) {
    const m = t[side];
    if (m && m.source !== "worked" && (!only || m.source === only) && !sameScale(t[key], m.mm / d.scale)) t[key] = m.mm / d.scale;
  }
}
/** Sizes proposed before a scale was known take their place when the first measurement supplies it. */
function fitSuggestions(d: Drawing, skip?: Set<string>) {
  if (d.paper.type !== "blank" || !d.scale) return;
  const older = d.things.filter(t => !skip?.has(t.id));
  // What a bot drew goes as one group, so its things still meet where it put them.
  const bots = older.filter(t => t.by === "bot");
  moveTogether(d, bots, bots.flatMap(t => t.type === "line" || t.type === "rect" ? claims(t).filter(c => !c.real) : []));
  for (const t of older) fitOwn(d, t, "suggested");
}
/**
 * Things a bot has just put on the paper, or redrawn, settle onto it together (see the note above). Returns the one
 * change of size that was applied to them, if any, so the bot can be told its drawing was moved to the paper's scale.
 */
export function settlePlaced(d: Drawing, ids: Set<string>): number | undefined {
  if (d.paper.type !== "blank" || !ids.size) return undefined;
  const placed = d.things.filter(t => ids.has(t.id));
  const sized = placed.flatMap(t => t.type === "line" || t.type === "rect" ? claims(t) : []);
  const real = sized.filter(c => c.real);
  const first = !d.scale && real.length > 0;
  if (first) d.scale = commonScale(real);
  const factor = moveTogether(d, placed, sized);
  for (const t of placed) fitOwn(d, t);
  if (first) fitSuggestions(d, ids);
  return factor;
}
/** A first real length sets paper scale. Later lengths keep the start and direction. */
export function setLineLength(d: Drawing, line: Extract<DrawingThing, { type: "line" }>, mm: number, source: "typed" | "said" | "suggested" = "typed") {
  const len = distance(line.a, line.b);
  if (!len || !Number.isFinite(mm) || mm <= 0 || mm > 200_000) return;
  const firstScale = d.paper.type === "blank" && !d.scale && source !== "suggested";
  if (d.paper.type === "blank") {
    if (!d.scale && source !== "suggested") d.scale = mm / len;
    if (d.scale) { const k = mm / d.scale / len;
      line.b = [line.a[0] + (line.b[0] - line.a[0]) * k, line.a[1] + (line.b[1] - line.a[1]) * k]; }
  }
  line.length = { mm, source };
  if (firstScale) fitSuggestions(d, new Set([line.id]));
  refreshLengths(d);
}
/**
 * Lengths worked out from the paper scale follow the ink. Only the owner's own lines and rectangles get one: a shape a
 * bot drew carries the sizes the bot stated and no others, so the paper is not covered in numbers nobody asked for.
 * A page with nothing left on it has no scale left either.
 */
export function refreshLengths(d: Drawing) {
  if (!d.things.length) delete d.scale;
  const scaled = d.paper.type === "blank" && !!d.scale;
  for (const t of d.things) {
    if (t.type === "dim" && t.measurement.source === "worked" && scaled) t.measurement.mm = distance(t.a, t.b) * d.scale!;
    if (t.type === "line" && (t.length ? t.length.source === "worked" : t.by === "owner")) t.length = scaled ? { mm: distance(t.a, t.b) * d.scale!, source: "worked" } : undefined;
    if (t.type === "rect") for (const [key, size] of [["width", t.w], ["height", t.h]] as const) {
      if (t[key] ? t[key]!.source === "worked" : t.by === "owner") t[key] = scaled ? { mm: size * d.scale!, source: "worked" } : undefined;
    }
  }
}
export function angleFromPoints(a: Pt, at: Pt, b: Pt) {
  let from_deg = Math.atan2(a[1] - at[1], a[0] - at[0]) * 180 / Math.PI;
  let to_deg = Math.atan2(b[1] - at[1], b[0] - at[0]) * 180 / Math.PI;
  if (((to_deg - from_deg) % 360 + 360) % 360 > 180) [from_deg, to_deg] = [to_deg, from_deg];
  return { from_deg, to_deg };
}
export function setRectLength(d: Drawing, r: Extract<DrawingThing, { type: "rect" }>, side: "width" | "height", mm: number, source: "typed" | "said" | "suggested" = "typed") {
  const key = side === "width" ? "w" : "h";
  const firstScale = d.paper.type === "blank" && !d.scale && source !== "suggested";
  if (d.paper.type === "blank") {
    if (!d.scale && source !== "suggested") d.scale = mm / r[key];
    if (d.scale) r[key] = mm / d.scale;
  }
  r[side] = { mm, source };
  if (firstScale) fitSuggestions(d, new Set([r.id]));
  refreshLengths(d);
}

/**
 * Where the end being drawn or dragged should land. `tolerance` is a finger's reach on the paper (12 screen pixels).
 *
 * A point worth landing on (a line's end or middle, a rectangle's corner, a shape's point, a measurement's end) takes
 * the end when it is within three quarters of that reach, the nearest one first.
 *
 * A direction (level, plumb, a few common angles, in line with or square to a drawn line) pulls only when the end is
 * already within a few pixels of where the pull would put it. It used to pull anything within three degrees: on a long
 * line that is a jump of a finger's width or more, the windows of the common angles ran into each other, and the end
 * could not be put where the owner wanted it ("it was going above or below the point").
 */
export function snapPoint(a: Pt, raw: Pt, things: DrawingThing[], tolerance: number, off = false): { point: Pt; label: string } {
  if (off) return { point: raw, label: "" };
  const lines = things.filter((t): t is Extract<DrawingThing, { type: "line" }> => t.type === "line");
  const places: [Pt, string][] = [];
  for (const t of things) {
    if (t.type === "line") places.push([t.a, "End"], [t.b, "End"], [[(t.a[0] + t.b[0]) / 2, (t.a[1] + t.b[1]) / 2], "Middle"]);
    else if (t.type === "dim") places.push([t.a, "End"], [t.b, "End"]);
    else if (t.type === "poly") for (const p of t.points) places.push([p, "Corner"]);
    else if (t.type === "rect") { const r = (t.rotation ?? 0) * Math.PI / 180; for (const [x, y] of [[0, 0], [t.w, 0], [t.w, t.h], [0, t.h]]) places.push([[t.x + x * Math.cos(r) - y * Math.sin(r), t.y + x * Math.sin(r) + y * Math.cos(r)], "Corner"]); }
  }
  let reach = tolerance * 0.75, hit: { point: Pt; label: string } = { point: raw, label: "" };
  for (const [p, label] of places) { const d = distance(p, raw); if (d <= reach) { reach = d; hit = { point: [...p], label }; } }
  if (hit.label) return hit;
  const len = distance(a, raw), angle = Math.atan2(raw[1] - a[1], raw[0] - a[0]);
  // Level, plumb and a drawn line's own direction are what a hand is usually aiming for, so they pull a little further.
  const choices: { deg: number; label: string; pull: number }[] = [];
  for (const base of [0, 15, 22.5, 25, 30, 35, 45, 90]) for (const sign of [-1, 1]) for (const turn of [0, 180]) choices.push({ deg: base * sign + turn, label: base === 0 ? "Level" : base === 90 ? "Plumb" : `${base} degrees`, pull: base === 0 || base === 90 ? 0.6 : 0.35 });
  for (const l of lines) {
    const deg = Math.atan2(l.b[1] - l.a[1], l.b[0] - l.a[0]) * 180 / Math.PI;
    for (const turn of [0, 90, 180, 270]) choices.push({ deg: deg + turn, label: turn % 180 ? "Square" : "In line", pull: 0.6 });
  }
  let best = Infinity;
  for (const c of choices) {
    const r = c.deg * Math.PI / 180;
    // Only a direction the end is already pointing along, never one behind it.
    if (Math.cos(angle - r) <= 0) continue;
    const point: Pt = [a[0] + len * Math.cos(r), a[1] + len * Math.sin(r)], away = distance(point, raw);
    if (away <= tolerance * c.pull && away < best) { best = away; hit = { point, label: c.label }; }
  }
  return hit;
}

export const sourceWords = (source: SizeSource) => source === "typed" ? "measured" : source === "said" ? "measured, said by owner" : source === "suggested" ? "bot suggestion, not measured" : "worked out";
export const measureWords = (m: Measure) => `${m.source === "worked" ? Math.round(m.mm * 10) / 10 : m.mm} mm (${sourceWords(m.source)})`;
export const angleSource = (t: Extract<DrawingThing, { type: "angle" }>): SizeSource => t.source ?? (t.by === "bot" ? "suggested" : t.text ? "typed" : "worked");
export const angleWords = (t: Extract<DrawingThing, { type: "angle" }>) => `${t.text?.replace(/\s*\(typed\)$/, "").replace(/\s+/g, " ") ?? `${Math.round(((t.to_deg - t.from_deg) % 360 + 360) % 360)} degrees`} (${sourceWords(angleSource(t))})`;
/** A size the owner gave: typed on the pad, or said and written down for him. Anything else is not a measurement. */
export const isGiven = (source: SizeSource) => source === "typed" || source === "said";
/**
 * On the paper a size the owner gave is the bare number in millimetres. A size he did not give never looks like one:
 * a suggestion sits in brackets, the way a drafter marks a size that is for reference only, and a worked out size
 * carries "≈". The words a bot reads (measureWords) always name the source in full.
 */
export const measureShort = (m: Measure) => m.source === "worked" ? `≈ ${Math.round(m.mm)}` : m.source === "suggested" ? `(${m.mm})` : `${m.mm}`;
/** The angle as written on the paper, by the same rule as a size. */
export const angleShort = (t: Extract<DrawingThing, { type: "angle" }>) => {
  const source = angleSource(t), text = t.text?.replace(/\s*\(typed\)$/, "") ??`${Math.round(((t.to_deg - t.from_deg) % 360 + 360) % 360)}°`;
  return source === "worked" ? `≈ ${text}` : source === "suggested" ? `(${text})` : text;
};
/** Which kinds of size that he did not give are written on the paper, for the one line of key at the pad's edge. */
export function quietSizes(d: Drawing): { suggested: boolean; worked: boolean } {
  const sources: SizeSource[] = d.things.flatMap((t): (SizeSource | undefined)[] => t.type === "line" ? [t.length?.source] : t.type === "rect" ? [t.width?.source, t.height?.source] : t.type === "dim" ? [t.measurement.source] : t.type === "angle" ? [angleSource(t)]
    : t.type === "piece" ? (t.piece === "run" ? ["centres"] as const : t.piece === "post" ? ["width", "depth"] as const : ["width"] as const).map(key => pieceSource(t, key)) : []).filter((s): s is SizeSource => !!s);
  return { suggested: sources.includes("suggested"), worked: sources.includes("worked") };
}
export function drawingWords(d: Drawing): string {
  const sizes = d.things.flatMap(t => t.type === "line" ? [t.length] : t.type === "dim" ? [t.measurement] : t.type === "rect" ? [t.width, t.height] : t.type === "piece" ? ["width", "depth", ...(t.piece === "run" ? ["centres"] : [])].map(key => ({ mm: t[key as "width" | "depth" | "centres"], source: pieceSource(t, key as "width" | "depth" | "centres") })) : []);
  const typed = sizes.some(m => m?.source === "typed" || m?.source === "said");
  const said = sizes.some(m => m?.source === "said");
  const head = !typed ? "drawn by hand (not to scale)" : d.paper.type === "photo" ? `marked photo; only typed${said ? " or said" : ""} sizes are measurements; not to scale` : d.scale ? "paper drawing to scale; typed and said sizes are measurements" : "drawn by hand (not to scale); typed and said sizes are measurements";
  const lines: string[] = [];
  for (const t of d.things) {
    const name = (t.name || `${t.type} ${d.things.indexOf(t) + 1}`).replace(/\s+/g, " ");
    if (t.type === "line" && t.length) lines.push(`${name}: ${measureWords(t.length)}`);
    if (t.type === "rect") for (const [side, m] of [["width", t.width], ["height", t.height]] as const) if (m) lines.push(`${name} ${side}: ${measureWords(m)}`);
    if (t.type === "dim") lines.push(`${name}: ${measureWords(t.measurement)}`);
    if (t.type === "label") lines.push(`Note: ${t.text.replace(/\s+/g, " ")}`);
    if (t.type === "angle") lines.push(`Angle: ${angleWords(t)}`);
    if (t.type === "piece") lines.push(`${pieceWords(t)}${!t.sizeSources && !t.sized ? " (starting size, not measured)" : ""}`);
  }
  const sheet = d.paper.type === "sheet" ? `Marked sheet ${d.paper.number ?? d.paper.sheet}, ${d.paper.title ?? "untitled"}, revision ${d.paper.revision ?? "unknown"}; file ${d.paper.file}, page ${d.paper.page + 1}, part ${d.paper.box.join(", ")}; not to scale; only typed or said sizes are measurements. ` : "";
  return [sheet + head, ...lines.slice(0, 18), ...(lines.length > 18 ? [`${lines.length - 18} more labels or sizes are in the drawing; ask which matters.`] : [])].join("\n");
}
