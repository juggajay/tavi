// Several saved models in one view (arrange_models, change_arrangement). An arrangement is an ordinary model: its parts
// are each piece's parts, moved so the lowest corner of the model's own box is at 0, then turned about the vertical and
// moved by the piece's place, which buildModel applies after each part's own at and rot; and a flat base if asked for.
// The piece's at is where the lowest corner of its footprint goes once turned (and z its underside); the place that
// puts it there is worked out from its at and turn each time. Its arrangement field says which parts are which piece,
// so one piece can be moved, swapped or lit. A piece can instead be placed by its line on the plan (a wall by its
// reference line): its model's start goes on the line's start, its length along the line, on the side asked; and for
// walls, the facts say how each pair meets (a corner, a T, an overlap or a gap) from their turned footprints.
import type { TurnInfo } from "../brain/turn.js";
import type { Dim3, Item, ModelPart, ModelPayload, PlanLine } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { type Box3, type V3, boxSize, boxesOverlap, emptyBox, grow, rotation, shiftBox } from "../shared/model3d/math.js";
import { MAX_ARRANGED_PARTS, MAX_COORD, MAX_NAME, MAX_PIECES, ROOF_RECIPE, WALL_RECIPE, modelProblem } from "../store/model.js";
import { createItem, findItems, getItem, publishItem } from "../store/items.js";
import { itemAccess, mayUseItem } from "../hq/ownership.js";
import { workshopModel } from "./tools.js";
import { checkedOnly, landing } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
export type Piece = { name: string; item: string; title: string; at: V3; turn: number; size: V3; parts: ModelPart[]; line?: PlanLine };
export type PieceArg = { item?: unknown; name?: unknown; at?: unknown; turn?: unknown; line?: unknown };
export type BaseArg = { length?: unknown; width?: unknown; thickness?: unknown };
export type ChangeArg = { action?: unknown; piece?: unknown; at?: unknown; turn?: unknown; line?: unknown; item?: unknown; name?: unknown; base?: BaseArg | null };

export const BASE_PART = "base";
export const CHANGES = ["move", "turn", "swap", "remove", "add", "base", "refresh"] as const;
const r1 = (v: number) => Math.round(v * 10) / 10;
const fits = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const words = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A tool that works on one model at a time, asked about an arrangement: one sentence pointing at a piece's own model. */
export function askOnePiece(m: Model, why: string) {
  const p = m.payload.arrangement!.pieces[0];
  return `${why}, so ask for that on one piece's own model, such as ${p.name} (item ${p.item}).`;
}

/** A saved model's parts with the lowest corner of its own box at 0, their ids given the piece's key, and its size. */
export function pieceParts(source: ModelPayload, key: string): { parts: ModelPart[]; size: V3 } | null {
  const box = buildModel(source).bbox;
  if (!Number.isFinite(box.min[0])) return null;
  const ids = new Set<string>();
  const renamed = new Map<string, string>();
  const parts = source.parts.map((p, i) => {
    let id = `${key}/${p.id}`;
    for (let n = i + 1; id.length > MAX_NAME || ids.has(id); n += source.parts.length) id = `${key}/${n}`;
    ids.add(id);
    renamed.set(p.id, id);
    const { apart: _apart, place: _place, at = [0, 0, 0], ...rest } = p;
    return { ...rest, id, at: [at[0] - box.min[0], at[1] - box.min[1], at[2] - box.min[2]] as V3 };
  });
  // a joint names its mate by id, so it follows the mate's new id (the CAD fields)
  for (const p of parts) if (p.joints) p.joints = p.joints.map((j) => ({ ...j, mate: renamed.get(j.mate) ?? j.mate }));
  return { parts, size: boxSize(box) };
}

/** The arrangement as a model: the base first, then each piece's parts in place, pulled apart a whole piece at a time. */
export function assemble(pieces: Piece[], base?: V3) {
  // each piece turned where it stands first, to find the lowest corner of its footprint once turned (any angle: the
  // box of its turned solids); then moved so that corner lands on its at, and its underside on at's z
  const turned = buildModel({ parts: pieces.flatMap((pc) => pc.parts.map((p) => ({ ...p, place: { turn: pc.turn, at: [0, 0, 0] as V3 } }))) });
  let k = 0;
  const boxes: Box3[] = [], moves: V3[] = [];
  for (const pc of pieces) {
    const b = emptyBox();
    for (let n = 0; n < pc.parts.length; n++, k++) if (turned.parts[k].polys.length) grow(grow(b, turned.parts[k].bbox.min), turned.parts[k].bbox.max);
    const d: V3 = Number.isFinite(b.min[0]) ? [pc.at[0] - b.min[0], pc.at[1] - b.min[1], pc.at[2] - b.min[2]] : [...pc.at];
    moves.push(d);
    boxes.push(Number.isFinite(b.min[0]) ? shiftBox(b, d) : b);
  }
  const parts: ModelPart[] = base ? [{ id: BASE_PART, name: "Base", material: "concrete", stock: { type: "box", size: base, at: [0, 0, -base[2]] } }] : [];
  pieces.forEach((pc, n) => { for (const p of pc.parts) parts.push({ ...p, place: { turn: pc.turn, at: moves[n] } }); });
  const index = new Map(parts.map((p, i) => [p.id, i]));
  const all = boxes.reduce((b, x) => (Number.isFinite(x.min[0]) ? grow(grow(b, x.min), x.max) : b), base ? { min: [0, 0, -base[2]] as V3, max: [base[0], base[1], 0] as V3 } : emptyBox());
  const size = boxSize(all), span = Math.max(size[0], size[1], 1);
  const mid = [(all.min[0] + all.max[0]) / 2, (all.min[1] + all.max[1]) / 2];
  // pulled apart, each whole piece slides out from the middle; the base stays where it is
  pieces.forEach((pc, n) => {
    const b = boxes[n];
    if (!Number.isFinite(b.min[0])) return;
    const d = [(b.min[0] + b.max[0]) / 2 - mid[0], (b.min[1] + b.max[1]) / 2 - mid[1]], l = Math.hypot(d[0], d[1]), k = Math.max(0.35 * l, 0.1 * span) / (l || 1);
    const apart: V3 = l >= 1 ? [d[0] * k, d[1] * k, 0] : pieces.length > 1 ? [0, 0, 0.25 * span] : [0, 0, 0];
    for (const p of pc.parts) parts[index.get(p.id)!].apart = apart;
  });
  const top = boxes.reduce((b, x) => (Number.isFinite(x.min[0]) ? grow(grow(b, x.min), x.max) : b), emptyBox());
  const lo = all.min, hi = all.max, off = 0.04 * span;
  const dims: Dim3[] = [
    { a: [lo[0], lo[1] - off, lo[2]], b: [hi[0], lo[1] - off, lo[2]], show: "together" },
    { a: [hi[0] + off, lo[1], lo[2]], b: [hi[0] + off, hi[1], lo[2]], show: "together" },
    { a: [hi[0] + off, lo[1] - off, top.min[2]], b: [hi[0] + off, lo[1] - off, top.max[2]], show: "together" },
  ];
  if (base && (Math.abs(base[0] - size[0]) > 1 || Math.abs(base[1] - size[1]) > 1)) dims.push({ a: [0, base[1] + off, 0], b: [base[0], base[1] + off, 0], show: "together" }, { a: [-off, 0, 0], b: [-off, base[1], 0], show: "together" });
  // the line under it: the pieces by name, or how many when the names would fill the screen
  const on = base ? ` on a ${r1(base[0])} × ${r1(base[1])} base` : "";
  const named = pieces.length <= 6 ? `${words(pieces.map((p) => p.name))}${on}` : "";
  const payload: ModelPayload = {
    parts,
    dims,
    note: named && named.length <= 120 ? named : `${pieces.length} models${on}`,
    arrangement: { ...(base ? { base: { size: base, part: BASE_PART } } : {}), pieces: pieces.map((pc) => ({ name: pc.name, item: pc.item, title: pc.title, at: pc.at, turn: pc.turn, size: pc.size, parts: pc.parts.map((p) => p.id), ...(pc.line ? { line: pc.line } : {}) })) },
  };
  return { payload, boxes, all, moves };
}

/* ---------------- footprints on the plan ---------------- */

type P2 = [number, number];
const sub2 = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const dot2 = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
/** How far two convex outlines overlap where they overlap least (at or below 0: they don't). */
export function overlapDepth(A: P2[], B: P2[]) {
  let least = Infinity;
  for (const poly of [A, B])
    for (let i = 0; i < poly.length; i++) {
      const e = sub2(poly[(i + 1) % poly.length], poly[i]), l = Math.hypot(e[0], e[1]);
      if (l < 1e-9) continue;
      const ax: P2 = [-e[1] / l, e[0] / l], pa = A.map((p) => dot2(p, ax)), pb = B.map((p) => dot2(p, ax));
      least = Math.min(least, Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)));
    }
  return least;
}
const segDist = (p: P2, a: P2, b: P2) => {
  const ab = sub2(b, a), t = Math.max(0, Math.min(1, dot2(sub2(p, a), ab) / (dot2(ab, ab) || 1)));
  return Math.hypot(p[0] - a[0] - ab[0] * t, p[1] - a[1] - ab[1] * t);
};
const edgeDist = (p: P2, poly: P2[]) => Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])));
/** The gap between two outlines that don't overlap: the least distance from a corner of one to an edge of the other. */
export const gapOf = (A: P2[], B: P2[]) => Math.min(...A.map((p) => edgeDist(p, B)), ...B.map((p) => edgeDist(p, A)));
const TOUCH = 0.5, NEAR = 30;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
export type Meeting = { a: string; b: string; how: "corner" | "T" | "side by side" | "corners only" | "overlap" | "gap"; where?: string; by_mm?: number; at?: number[] };

/** How each pair of walls meets on the plan, from their turned footprints: a clean corner or T touches without overlap. */
function meetingsOf(names: string[], foot: P2[][], sizes: V3[], zs: [number, number][], walls: boolean[]) {
  const out: Meeting[] = [];
  const axis = (n: number) => { const o = foot[n][0], e = sub2(foot[n][1], o), l = Math.hypot(e[0], e[1]) || 1; return (p: P2) => dot2(sub2(p, o), [e[0] / l, e[1] / l]); };
  for (let i = 0; i < foot.length; i++)
    for (let j = i + 1; j < foot.length; j++) {
      if (!walls[i] || !walls[j] || zs[i][0] >= zs[j][1] - TOUCH || zs[j][0] >= zs[i][1] - TOUCH) continue;
      const [a, b] = [names[i], names[j]], depth = overlapDepth(foot[i], foot[j]);
      if (depth > TOUCH) { out.push({ a, b, how: "overlap", by_mm: r1(depth) }); continue; }
      const gap = gapOf(foot[i], foot[j]);
      if (gap > NEAR) continue;
      if (gap > TOUCH) { out.push({ a, b, how: "gap", by_mm: r1(gap) }); continue; }
      const touch = [...foot[i].filter((p) => edgeDist(p, foot[j]) <= TOUCH), ...foot[j].filter((p) => edgeDist(p, foot[i]) <= TOUCH)];
      const at = touch.reduce((m, p) => [m[0] + p[0] / touch.length, m[1] + p[1] / touch.length], [0, 0]).map(r1);
      const endOf = (n: number, other: number) => {
        const ts = touch.map(axis(n)), lo = Math.min(...ts), hi = Math.max(...ts), L = sizes[n][0], w = sizes[other][1];
        return { lo, hi, end: hi <= w + TOUCH ? "start" : lo >= L - w - TOUCH ? "end" : null };
      };
      const ei = endOf(i, j), ej = endOf(j, i);
      if (ei.hi - ei.lo < 1 && ej.hi - ej.lo < 1) out.push({ a, b, how: "corners only", where: `only a corner of ${a} touches a corner of ${b}, so the corner between them is empty`, at });
      else if (ei.end && ej.end) out.push({ a, b, how: "corner", where: `${a}'s ${ei.end} meets ${b}'s ${ej.end}`, at });
      else if (ei.end || ej.end) {
        const [x, y, e, side] = ei.end ? [a, b, ei.end, ej] : [b, a, ej.end!, ei];
        out.push({ a, b, how: "T", where: `${x}'s ${e} meets the side of ${y}, ${r1(side.lo)} to ${r1(side.hi)} from ${y}'s start`, at });
      } else out.push({ a, b, how: "side by side", where: `${a} and ${b} touch along their sides`, at });
    }
  return out;
}

/**
 * A roof sits over its walls, so their boxes always overlap: a roof piece is checked by its members' real shapes
 * instead. Each pair of a roof member and another piece's part that truly run into each other (more than a whisker:
 * touching, a rafter's birdsmouth on a plate, isn't), by the pieces, with how far.
 */
function roofOverlaps(payload: ModelPayload, roofs: boolean[]) {
  const pcs = payload.arrangement!.pieces, built = buildModel(payload);
  const at = new Map<string, number>();
  pcs.forEach((pc, n) => pc.parts.forEach((id) => at.set(id, n)));
  const idx = payload.parts.map((p) => at.get(p.id) ?? -1);
  const found = new Map<string, { a: string; b: string; by_mm: number[] }>();
  built.parts.forEach((A, i) => {
    if (idx[i] < 0 || !roofs[idx[i]] || !A.polys.length) return;
    built.parts.forEach((Bp, j) => {
      if (j === i || idx[j] === idx[i] || !Bp.polys.length || (idx[j] >= 0 && roofs[idx[j]] && j < i)) return;
      if (!boxesOverlap(A.bbox, Bp.bbox, 0.5)) return;
      const both = intersect(A.polys, Bp.polys);
      if (volumeOf(both) <= 50) return;
      const b = emptyBox();
      for (const p of both) for (const v of p.v) grow(b, v);
      const size = boxSize(b);
      if (Math.min(...size) <= 0.5) return;
      const k = `${idx[i]}|${idx[j]}`;
      if (!found.has(k)) found.set(k, { a: pcs[idx[i]].name, b: idx[j] >= 0 ? pcs[idx[j]].name : "the base", by_mm: size.map(r1) });
    });
  });
  return [...found.values()];
}

/** What the bot checks its placing against without a picture: sizes, footprints, overlaps and anything past the base. */
export function arrangementFacts(made: ReturnType<typeof assemble>, walls: boolean[] = [], roofs: boolean[] = []) {
  const { payload, boxes, all, moves } = made, arr = payload.arrangement!, base = arr.base?.size;
  const span = (b: Box3, k: number) => [r1(b.min[k]), r1(b.max[k])];
  // the corners of each model's own footprint once turned, from its own first corner along its length
  const foot = arr.pieces.map((pc, n) => {
    const r = rotation([0, 0, pc.turn]), [L, W] = pc.size, d = moves[n];
    const corner = (x: number, y: number): P2 => [d[0] + r[0] * x + r[1] * y, d[1] + r[3] * x + r[4] * y];
    return [corner(0, 0), corner(L, 0), corner(L, W), corner(0, W)];
  });
  const pieces = arr.pieces.map((pc, n) => ({ name: pc.name, model: pc.title, item: pc.item, at: pc.at.map(r1), turn: pc.turn, ...(pc.line ? { line: { from: pc.line.from.slice(0, 2).map(r1), to: pc.line.to.map(r1), side: pc.line.side } } : {}), size_mm: pc.size.map(r1), corners: foot[n].map((p) => p.map(r1)), covers_mm: { x: span(boxes[n], 0), y: span(boxes[n], 1), z: span(boxes[n], 2) }, parts: pc.parts.length }));
  const overlaps: { a: string; b: string; by_mm: number[] }[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      if (roofs[i] || roofs[j]) continue;
      const by = [0, 1, 2].map((k) => Math.min(boxes[i].max[k], boxes[j].max[k]) - Math.max(boxes[i].min[k], boxes[j].min[k]));
      // boxes square to the plan can overlap where turned footprints don't (two walls at 45 degrees): those don't count
      if (by.every((v) => v > 0.5) && overlapDepth(foot[i], foot[j]) > 0.5) overlaps.push({ a: arr.pieces[i].name, b: arr.pieces[j].name, by_mm: by.map(r1) });
    }
  if (roofs.some(Boolean)) overlaps.push(...roofOverlaps(payload, roofs));
  const meetings = walls.some(Boolean) ? meetingsOf(arr.pieces.map((p) => p.name), foot, arr.pieces.map((p) => p.size), boxes.map((b) => [b.min[2], b.max[2]]), walls) : [];
  const alone = arr.pieces.filter((p, n) => walls[n] && walls.filter(Boolean).length > 1 && !meetings.some((m) => m.a === p.name || m.b === p.name)).map((p) => p.name);
  const odd = meetings.filter((m) => m.how === "overlap" || m.how === "gap" || m.how === "corners only");
  const past: { piece: string; side: string; by_mm: number }[] = [];
  if (base)
    arr.pieces.forEach((pc, n) => {
      const b = boxes[n];
      // (a roof's eaves are meant to hang past the slab)
      for (const [side, by] of [["left", -b.min[0]], ["right", b.max[0] - base[0]], ["front", -b.min[1]], ["back", b.max[1] - base[1]], ["down into the base", -b.min[2]]] as const) if (by > 0.5 && (!roofs[n] || side === "down into the base")) past.push({ piece: pc.name, side, by_mm: r1(by) });
    });
  const clear = base ? "No pieces overlap and nothing hangs past the base." : "No pieces overlap.";
  return {
    overall_size_mm: boxSize(all).map(r1),
    ...(base ? { base: { size_mm: base.map(r1), where: `Its top is at z 0. It runs x 0 to ${r1(base[0])} (left to right) and y 0 to ${r1(base[1])} (front to back).` } } : {}),
    pieces,
    ...(overlaps.length ? { overlaps } : {}),
    ...(past.length ? { past_the_base: past } : {}),
    ...(meetings.length ? { meetings } : {}),
    ...(alone.length ? { walls_meeting_nothing: alone } : {}),
    parts: payload.parts.length,
    check: overlaps.length || past.length || odd.length || alone.length
      ? `Read these before you speak: fix a piece that overlaps another or goes past the base unless that was asked for (change_arrangement)${odd.length || alone.length ? ", and walls that overlap, leave a gap, touch only at a corner or meet nothing" : ""}, or say plainly why it's meant.`
      : meetings.length ? `${clear} Every wall meets cleanly: ${plural(meetings.filter((m) => m.how === "corner").length, "corner")} and ${plural(meetings.filter((m) => m.how === "T").length, "T junction")}.` : clear,
  };
}

function atOf(v: unknown, label: string): V3 {
  if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3) || !v.every((x) => fits(x, -MAX_COORD, MAX_COORD))) throw new Error(`${label}: at must be two or three numbers in mm within 50,000 either way, such as [0, 0].`);
  return [v[0], v[1], v[2] ?? 0];
}
function turnOf(v: unknown, label: string): number {
  if (v === undefined || v === null) return 0;
  if (!fits(v, -1e6, 1e6)) throw new Error(`${label}: turn must be a number of degrees, such as 90.`);
  const t = Math.round((((v % 360) + 360) % 360) * 1e6) / 1e6;
  return t === 360 ? 0 : t;
}
function baseOf(b: BaseArg | null | undefined): V3 | undefined {
  if (b === undefined || b === null) return undefined;
  const t = b.thickness ?? 100;
  if (!fits(b.length, 1, MAX_COORD) || !fits(b.width, 1, MAX_COORD) || !fits(t, 1, 2000)) throw new Error("The base needs a length and a width in mm up to 50,000, and a thickness up to 2,000 if you give one, such as { length: 6000, width: 4000 }.");
  return [b.length, b.width, t];
}

/** A piece's line on the plan: from [x, y] or [x, y, z] to [x, y], the side its model sits on, and its thickness if given. */
function lineOf(v: unknown, label: string): { line: PlanLine; thickness?: number } {
  const l = (v ?? {}) as { from?: unknown; to?: unknown; side?: unknown; thickness?: unknown };
  const pt = (p: unknown, three: boolean) => Array.isArray(p) && (p.length === 2 || (three && p.length === 3)) && p.every((x) => fits(x, -MAX_COORD, MAX_COORD));
  if (typeof v !== "object" || !pt(l.from, true) || !pt(l.to, false)) throw new Error(`${label}: line needs from and to, each [x, y] in mm within 50,000 either way, such as { from: [0, 0], to: [6000, 0], side: "left" }.`);
  if (l.side !== "left" && l.side !== "right") throw new Error(`${label}: line needs side: "left" or "right", the side of the line the model sits on, seen walking from its from to its to.`);
  const from = l.from as number[], to = l.to as number[];
  if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 1) throw new Error(`${label}: its line's two ends are the same point.`);
  if (l.thickness !== undefined && !fits(l.thickness, 1, MAX_COORD)) throw new Error(`${label}: the line's thickness must be a number in mm.`);
  return { line: { from: [from[0], from[1], from[2] ?? 0], to: [to[0], to[1]], side: l.side }, thickness: l.thickness as number | undefined };
}
export const LINE_TOL = 2;
/**
 * Where a piece goes when placed by its line: turned to run along it, with its model's start corner on the line's from
 * (the model's y 0 face on the line when it sits on the left, its far face when on the right). Its length has to match
 * the line within 2 mm: on a first placing a mismatch is refused; on a refresh it goes on from the line's start, noted.
 */
function placeOnLine(pc: Piece, l: { line: PlanLine; thickness?: number }, label: string, notes?: string[]) {
  const { line } = l, dx = line.to[0] - line.from[0], dy = line.to[1] - line.from[1], len = Math.hypot(dx, dy), off = len - pc.size[0];
  if (Math.abs(off) > LINE_TOL) {
    const why = `${label}: its model is ${r1(pc.size[0])} long but its line is ${r1(len)} long, ${r1(Math.abs(off))} ${off > 0 ? "longer" : "shorter"}.`;
    if (!notes) throw new Error(`${why} Check the wall's length or the line's ends.`);
    notes.push(`${why} It was placed from the line's start.`);
  }
  if (l.thickness !== undefined && Math.abs(l.thickness - pc.size[1]) > LINE_TOL) throw new Error(`${label}: its model is ${r1(pc.size[1])} thick but its line says ${r1(l.thickness)}.`);
  const turn = turnOf((Math.atan2(dy, dx) * 180) / Math.PI, label);
  const m = buildModel({ parts: pc.parts.map((p) => ({ ...p, place: { turn, at: [0, 0, 0] as V3 } })) }).bbox.min, r = rotation([0, 0, turn]), yRef = line.side === "left" ? 0 : pc.size[1];
  pc.at = [line.from[0] - r[1] * yRef + m[0], line.from[1] - r[4] * yRef + m[1], line.from[2]];
  pc.turn = turn;
  pc.line = line;
  return pc;
}

/** A saved model named by its item or exact name, for the piece called label. */
function sourceModel(turn: TurnInfo, ref: string, label: string): Model {
  let m: Model;
  try {
    m = workshopModel(turn, ref);
  } catch (e) {
    const why = e instanceof Error ? e.message : "";
    throw new Error(/exact name/.test(why) ? `${label}: there's no saved model "${ref}". Give its item or exact name.` : `${label}: ${why}`);
  }
  if (m.payload.arrangement) throw new Error(`${label}: "${m.title}" is already an arrangement. Use the models in it instead.`);
  return m;
}
function shaped(m: Model, key: string, label: string) {
  const made = pieceParts(m.payload, key);
  if (!made) throw new Error(`${label}: "${m.title}" has nothing solid to place.`);
  return made;
}
const keyOf = (pc: Piece) => pc.parts[0].id.split("/")[0];
function freshKey(pieces: Piece[]) {
  const used = new Set(pieces.map(keyOf));
  let k = 1;
  while (used.has(String(k))) k++;
  return String(k);
}
function newPiece(turn: TurnInfo, a: PieceArg, pieces: Piece[], n: number): Piece {
  const given = text(a.name), label = given || text(a.item) || `Piece ${n}`;
  if (!text(a.item)) throw new Error(`${label}: say which saved model it is, by its item or exact name.`);
  if (given.length > MAX_NAME) throw new Error(`${label.slice(0, MAX_NAME)}...: a piece's name is ${MAX_NAME} characters at most.`);
  const line = a.line === undefined || a.line === null ? undefined : lineOf(a.line, label);
  if (line && ((a.at !== undefined && a.at !== null) || (a.turn !== undefined && a.turn !== null))) throw new Error(`${label}: give at and turn, or line, not both.`);
  const m = sourceModel(turn, text(a.item), label);
  // (a roof made on this arrangement's walls was made where it goes: with no at, it goes there)
  const own = !line && (a.at === undefined || a.at === null) ? ownPlace(m) : null;
  const at = line ? ([0, 0, 0] as V3) : own ?? atOf(a.at, label), turnBy = line || own ? 0 : turnOf(a.turn, label);
  let name = given || m.title.slice(0, MAX_NAME);
  const taken = (s: string) => pieces.some((p) => p.name.toLowerCase() === s.toLowerCase());
  if (!given) for (let k = 2; taken(name); k++) name = `${m.title.slice(0, MAX_NAME - String(k).length - 1)} ${k}`;
  const made = shaped(m, freshKey(pieces), label);
  const pc: Piece = { name, item: m.id, title: m.title, at, turn: turnBy, size: made.size, parts: made.parts };
  return line ? placeOnLine(pc, line, label) : pc;
}
const isWall = (pc: Piece) => { if (pc.line) return true; const m = getItem(pc.item); return m?.kind === "model" && m.payload.made_by?.recipe === WALL_RECIPE; };
const isRoof = (pc: Piece) => { const m = getItem(pc.item); return m?.kind === "model" && m.payload.made_by?.recipe === ROOF_RECIPE; };
/**
 * Where a model made on an arrangement's own plan goes (a roof made on its walls, roof-frame.ts: its parts are already
 * where the walls are): the lowest corner of its own box, unturned. Null for any other model.
 */
export function ownPlace(m: Model): V3 | null {
  const params = m.payload.made_by?.params as { site?: unknown } | undefined;
  if (m.payload.made_by?.recipe !== ROOF_RECIPE || !params?.site) return null;
  const b = buildModel(m.payload).bbox;
  return Number.isFinite(b.min[0]) ? [b.min[0], b.min[1], b.min[2]] : null;
}

/** The whole arrangement put together and checked against its limits, without saving anything. */
function assembled(pieces: Piece[], base: V3 | undefined) {
  const seen = new Set<string>();
  for (const pc of pieces) {
    if (seen.has(pc.name.toLowerCase())) throw new Error(`Two pieces are called "${pc.name}"; give each its own name.`);
    seen.add(pc.name.toLowerCase());
  }
  const count = pieces.reduce((n, pc) => n + pc.parts.length, base ? 1 : 0);
  if (count > MAX_ARRANGED_PARTS) throw new Error(`That's ${count} parts; an arrangement takes ${MAX_ARRANGED_PARTS} at most. Leave a piece out or use simpler models.`);
  const made = assemble(pieces, base);
  const problem = modelProblem(made.payload);
  if (problem) throw new Error(problem);
  return made;
}

/** Check the whole arrangement, save it as a model and show it (in the old one's place when it changed one). */
function present(turn: TurnInfo, title: string, pieces: Piece[], base: V3 | undefined, replaces?: string, notes: string[] = []) {
  const made = assembled(pieces, base);
  // (a change drawn for him in the project space and not yet answered: only that one may be saved, gateway/preview.ts)
  const refusal = replaces ? landing(turn, replaces, made.payload) : null;
  if (refusal) throw new Error(refusal);
  const item = createItem(turn, { kind: "model", title: title.slice(0, 120) || "Arrangement", source: `Arrangement of ${pieces.length} ${pieces.length === 1 ? "model" : "models"}`, payload: made.payload }) as Model;
  publishItem(item, turn, true, true, replaces);
  return { shown: item.title, item: item.id, ...arrangementFacts(made, pieces.map(isWall), pieces.map(isRoof)), ...(notes.length ? { notes } : {}) };
}

export function arrangeModels(turn: TurnInfo, a: { title?: unknown; base?: BaseArg | null; pieces?: unknown }) {
  if (!Array.isArray(a.pieces) || !a.pieces.length) throw new Error("Give at least one piece: a saved model and where it goes.");
  if (a.pieces.length > MAX_PIECES) throw new Error(`That's ${a.pieces.length} pieces; an arrangement takes ${MAX_PIECES} at most.`);
  const base = baseOf(a.base);
  const pieces: Piece[] = [];
  a.pieces.forEach((p, n) => pieces.push(newPiece(turn, (p ?? {}) as PieceArg, pieces, n + 1)));
  return present(turn, text(a.title), pieces, base);
}

/** A roof made on the walls goes back where its own frame puts it (its eaves may have grown or shrunk). */
function inPlace(pc: Piece, m: Model) {
  const own = ownPlace(m);
  if (own) ((pc.at = own), (pc.turn = 0));
}

/** The newest saved model with the piece's model's title this bot may use, or the very item it came from. */
function newestSource(turn: TurnInfo, pc: Piece): Model | null {
  const same = (i: Item): i is Model => i.kind === "model" && !i.payload.arrangement && i.title.toLowerCase() === pc.title.toLowerCase() && mayUseItem(turn, i);
  const own = getItem(pc.item);
  const m = findItems(pc.title, 500).find(same) ?? (own?.kind === "model" && !own.payload.arrangement ? own : null);
  if (!m) return null;
  const refusal = itemAccess(turn, m);
  if (refusal) throw new Error(`${pc.name}: ${refusal}`);
  return m;
}

/** An arrangement's pieces as they stand, each with its own parts, ready to change. */
function piecesIn(old: Model): Piece[] {
  const byId = new Map(old.payload.parts.map((p) => [p.id, p]));
  return old.payload.arrangement!.pieces.map((pc) => ({ name: pc.name, item: pc.item, title: pc.title, at: [...pc.at], turn: pc.turn, size: [...pc.size], parts: pc.parts.map((id) => {
    const { place: _place, apart: _apart, ...rest } = byId.get(id)!;
    return rest;
  }), ...(pc.line ? { line: pc.line } : {}) }));
}

/**
 * An arrangement as it would be with one of its pieces' models made again (a wall changed, not yet saved): that piece
 * takes the would-be model's parts where it stands, as refresh would place it. Nothing is saved. For the project
 * space's preview of a change to one piece (gateway/preview.ts).
 */
export function remadeIn(_turn: TurnInfo, set: Model, old: Model, payload: ModelPayload): ModelPayload {
  if (!set.payload.arrangement) throw new Error("That isn't an arrangement.");
  const pieces = piecesIn(set);
  for (const pc of pieces) {
    if (pc.item !== old.id && pc.title.toLowerCase() !== old.title.toLowerCase()) continue;
    const made = pieceParts(payload, keyOf(pc));
    if (!made) throw new Error(`${pc.name} would have nothing solid.`);
    Object.assign(pc, { size: made.size, parts: made.parts });
    if (pc.line) placeOnLine(pc, { line: pc.line }, pc.name, []);
    else inPlace(pc, { ...old, payload });
  }
  return assembled(pieces, set.payload.arrangement.base?.size).payload;
}

/** check: work it out and say what would change, saving nothing (drawn in his project space when he has it open there). */
export function changeArrangement(turn: TurnInfo, a: { item?: string; changes?: unknown; check?: false }): ReturnType<typeof present>;
export function changeArrangement(turn: TurnInfo, a: { item?: string; changes?: unknown; check?: boolean }): ReturnType<typeof present> | ReturnType<typeof checkedOnly>;
export function changeArrangement(turn: TurnInfo, a: { item?: string; changes?: unknown; check?: boolean }) {
  const old = workshopModel(turn, a.item), arr = old.payload.arrangement;
  if (!arr) throw new Error(`"${old.title}" isn't an arrangement. Make one with arrange_models.`);
  // (a run of cabinets keeps its cabinets' values: it changes through its own tools, so it stays a run)
  if (old.payload.made_by?.recipe === "cabinet_run") throw new Error(`"${old.title}" is a run of cabinets; change it with check_cabinet_run (item and changes), then change_cabinet_run.`);
  if (!Array.isArray(a.changes) || !a.changes.length) throw new Error(`Say what to change: ${words([...CHANGES])}.`);
  let pieces: Piece[] = piecesIn(old);
  let base = arr.base?.size;
  const notes: string[] = [];
  const find = (ref: unknown, doing: string) => {
    const names = words(pieces.map((p) => p.name));
    if (!text(ref)) throw new Error(`Say which piece to ${doing}: ${names}.`);
    const pc = pieces.find((p) => p.name.toLowerCase() === text(ref).toLowerCase());
    if (!pc) throw new Error(`There's no piece "${text(ref)}". The pieces are ${names}.`);
    return pc;
  };
  for (const c of a.changes as ChangeArg[]) {
    const action = text(c?.action);
    if (action === "move") {
      const pc = find(c.piece, "move");
      if (c.line !== undefined && c.line !== null) {
        if ((c.at !== undefined && c.at !== null) || (c.turn !== undefined && c.turn !== null)) throw new Error(`${pc.name}: give at and turn, or line, not both.`);
        placeOnLine(pc, lineOf(c.line, pc.name), pc.name);
        continue;
      }
      pc.at = atOf(c.at, pc.name);
      delete pc.line;
      if (c.turn !== undefined && c.turn !== null) pc.turn = turnOf(c.turn, pc.name);
    } else if (action === "turn") {
      const pc = find(c.piece, "turn");
      if (c.turn === undefined || c.turn === null) throw new Error(`${pc.name}: say how far to turn it, in degrees, such as 90.`);
      pc.turn = turnOf(c.turn, pc.name);
      delete pc.line;
    } else if (action === "swap") {
      const pc = find(c.piece, "swap");
      if (!text(c.item)) throw new Error(`${pc.name}: say which saved model goes in its place, by its item or exact name.`);
      const m = sourceModel(turn, text(c.item), pc.name), made = shaped(m, keyOf(pc), pc.name);
      Object.assign(pc, { item: m.id, title: m.title, size: made.size, parts: made.parts });
      if (pc.line) placeOnLine(pc, { line: pc.line }, pc.name, notes);
      else inPlace(pc, m);
    } else if (action === "remove") {
      const pc = find(c.piece, "remove");
      if (pieces.length === 1) throw new Error(`${pc.name} is the only piece, and an arrangement needs one at least.`);
      pieces = pieces.filter((p) => p !== pc);
    } else if (action === "add") {
      if (pieces.length >= MAX_PIECES) throw new Error(`An arrangement takes ${MAX_PIECES} pieces at most; remove one first.`);
      pieces.push(newPiece(turn, { item: c.item, name: c.name, at: c.at, turn: c.turn, line: c.line }, pieces, pieces.length + 1));
    } else if (action === "base") base = baseOf(c.base);
    else if (action === "refresh") {
      for (const pc of text(c.piece) ? [find(c.piece, "refresh")] : pieces) {
        const m = newestSource(turn, pc), made = m ? pieceParts(m.payload, keyOf(pc)) : null;
        if (!m || !made) {
          notes.push(m ? `${pc.name}: "${m.title}" has nothing solid now, so it keeps the shape it had.` : `${pc.name}'s model is no longer saved, so it keeps the shape it had.`);
          continue;
        }
        Object.assign(pc, { item: m.id, title: m.title, size: made.size, parts: made.parts });
        if (pc.line) placeOnLine(pc, { line: pc.line }, pc.name, notes);
        else inPlace(pc, m);
      }
    } else throw new Error(`"${action || "nothing"}" isn't a change. Use ${words([...CHANGES])}.`);
  }
  if (a.check === true) {
    const made = assembled(pieces, base);
    return checkedOnly(turn, { old, payload: made.payload, tool: "change_arrangement", how: "change_arrangement with the same item and changes, without check" }, { ...arrangementFacts(made, pieces.map(isWall), pieces.map(isRoof)), ...(notes.length ? { notes } : {}) });
  }
  return present(turn, old.title, pieces, base, old.id, notes);
}
