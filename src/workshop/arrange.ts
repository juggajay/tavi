// Several saved models in one view (arrange_models, change_arrangement). An arrangement is an ordinary model: its parts
// are each piece's parts, moved so the lowest corner of the model's own box is at 0, then turned about the vertical and
// moved by the piece's place, which buildModel applies after each part's own at and rot; and a flat base if asked for.
// The piece's at is where the lowest corner of its footprint goes once turned (and z its underside); the place that
// puts it there is worked out from its at and turn each time. Its arrangement field says which parts are which piece,
// so one piece can be moved, swapped or lit.
import type { TurnInfo } from "../brain/turn.js";
import type { Dim3, Item, ModelPart, ModelPayload } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { type Box3, type V3, boxSize, emptyBox, grow, rotation, shiftBox } from "../shared/model3d/math.js";
import { MAX_ARRANGED_PARTS, MAX_COORD, MAX_NAME, MAX_PIECES, modelProblem } from "../store/model.js";
import { createItem, findItems, getItem, publishItem } from "../store/items.js";
import { itemAccess, mayUseItem } from "../hq/ownership.js";
import { workshopModel } from "./tools.js";

type Model = Extract<Item, { kind: "model" }>;
export type Piece = { name: string; item: string; title: string; at: V3; turn: number; size: V3; parts: ModelPart[] };
export type PieceArg = { item?: unknown; name?: unknown; at?: unknown; turn?: unknown };
export type BaseArg = { length?: unknown; width?: unknown; thickness?: unknown };
export type ChangeArg = { action?: unknown; piece?: unknown; at?: unknown; turn?: unknown; item?: unknown; name?: unknown; base?: BaseArg | null };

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
  const parts = source.parts.map((p, i) => {
    let id = `${key}/${p.id}`;
    for (let n = i + 1; id.length > MAX_NAME || ids.has(id); n += source.parts.length) id = `${key}/${n}`;
    ids.add(id);
    const { apart: _apart, place: _place, at = [0, 0, 0], ...rest } = p;
    return { ...rest, id, at: [at[0] - box.min[0], at[1] - box.min[1], at[2] - box.min[2]] as V3 };
  });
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
    arrangement: { ...(base ? { base: { size: base, part: BASE_PART } } : {}), pieces: pieces.map((pc) => ({ name: pc.name, item: pc.item, title: pc.title, at: pc.at, turn: pc.turn, size: pc.size, parts: pc.parts.map((p) => p.id) })) },
  };
  return { payload, boxes, all, moves };
}

/** What the bot checks its placing against without a picture: sizes, footprints, overlaps and anything past the base. */
export function arrangementFacts(made: ReturnType<typeof assemble>) {
  const { payload, boxes, all, moves } = made, arr = payload.arrangement!, base = arr.base?.size;
  const span = (b: Box3, k: number) => [r1(b.min[k]), r1(b.max[k])];
  const pieces = arr.pieces.map((pc, n) => {
    // the corners of the model's own footprint once turned, from its own first corner along its length
    const r = rotation([0, 0, pc.turn]), [L, W] = pc.size, d = moves[n];
    const corner = (x: number, y: number) => [r1(d[0] + r[0] * x + r[1] * y), r1(d[1] + r[3] * x + r[4] * y)];
    return { name: pc.name, model: pc.title, item: pc.item, at: pc.at.map(r1), turn: pc.turn, size_mm: pc.size.map(r1), corners: [corner(0, 0), corner(L, 0), corner(L, W), corner(0, W)], covers_mm: { x: span(boxes[n], 0), y: span(boxes[n], 1), z: span(boxes[n], 2) }, parts: pc.parts.length };
  });
  const overlaps: { a: string; b: string; by_mm: number[] }[] = [];
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const by = [0, 1, 2].map((k) => Math.min(boxes[i].max[k], boxes[j].max[k]) - Math.max(boxes[i].min[k], boxes[j].min[k]));
      if (by.every((v) => v > 0.5)) overlaps.push({ a: arr.pieces[i].name, b: arr.pieces[j].name, by_mm: by.map(r1) });
    }
  const past: { piece: string; side: string; by_mm: number }[] = [];
  if (base)
    arr.pieces.forEach((pc, n) => {
      const b = boxes[n];
      for (const [side, by] of [["left", -b.min[0]], ["right", b.max[0] - base[0]], ["front", -b.min[1]], ["back", b.max[1] - base[1]], ["down into the base", -b.min[2]]] as const) if (by > 0.5) past.push({ piece: pc.name, side, by_mm: r1(by) });
    });
  const clear = base ? "No pieces overlap and nothing hangs past the base." : "No pieces overlap.";
  return {
    overall_size_mm: boxSize(all).map(r1),
    ...(base ? { base: { size_mm: base.map(r1), where: `Its top is at z 0. It runs x 0 to ${r1(base[0])} (left to right) and y 0 to ${r1(base[1])} (front to back).` } } : {}),
    pieces,
    ...(overlaps.length ? { overlaps } : {}),
    ...(past.length ? { past_the_base: past } : {}),
    parts: payload.parts.length,
    check: overlaps.length || past.length ? "Read these before you speak: fix a piece that overlaps another or goes past the base unless that was asked for (change_arrangement), or say plainly why it's meant." : clear,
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
  const at = atOf(a.at, label), turnBy = turnOf(a.turn, label);
  const m = sourceModel(turn, text(a.item), label);
  let name = given || m.title.slice(0, MAX_NAME);
  const taken = (s: string) => pieces.some((p) => p.name.toLowerCase() === s.toLowerCase());
  if (!given) for (let k = 2; taken(name); k++) name = `${m.title.slice(0, MAX_NAME - String(k).length - 1)} ${k}`;
  const made = shaped(m, freshKey(pieces), label);
  return { name, item: m.id, title: m.title, at, turn: turnBy, size: made.size, parts: made.parts };
}

/** Check the whole arrangement, save it as a model and show it (in the old one's place when it changed one). */
function present(turn: TurnInfo, title: string, pieces: Piece[], base: V3 | undefined, replaces?: string, notes: string[] = []) {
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
  const item = createItem(turn, { kind: "model", title: title.slice(0, 120) || "Arrangement", source: `Arrangement of ${pieces.length} ${pieces.length === 1 ? "model" : "models"}`, payload: made.payload }) as Model;
  publishItem(item, turn, true, true, replaces);
  return { shown: item.title, item: item.id, ...arrangementFacts(made), ...(notes.length ? { notes } : {}) };
}

export function arrangeModels(turn: TurnInfo, a: { title?: unknown; base?: BaseArg | null; pieces?: unknown }) {
  if (!Array.isArray(a.pieces) || !a.pieces.length) throw new Error("Give at least one piece: a saved model and where it goes.");
  if (a.pieces.length > MAX_PIECES) throw new Error(`That's ${a.pieces.length} pieces; an arrangement takes ${MAX_PIECES} at most.`);
  const base = baseOf(a.base);
  const pieces: Piece[] = [];
  a.pieces.forEach((p, n) => pieces.push(newPiece(turn, (p ?? {}) as PieceArg, pieces, n + 1)));
  return present(turn, text(a.title), pieces, base);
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

export function changeArrangement(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const old = workshopModel(turn, a.item), arr = old.payload.arrangement;
  if (!arr) throw new Error(`"${old.title}" isn't an arrangement. Make one with arrange_models.`);
  if (!Array.isArray(a.changes) || !a.changes.length) throw new Error(`Say what to change: ${words([...CHANGES])}.`);
  const byId = new Map(old.payload.parts.map((p) => [p.id, p]));
  let pieces: Piece[] = arr.pieces.map((pc) => ({ name: pc.name, item: pc.item, title: pc.title, at: [...pc.at], turn: pc.turn, size: [...pc.size], parts: pc.parts.map((id) => {
    const { place: _place, apart: _apart, ...rest } = byId.get(id)!;
    return rest;
  }) }));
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
      pc.at = atOf(c.at, pc.name);
      if (c.turn !== undefined && c.turn !== null) pc.turn = turnOf(c.turn, pc.name);
    } else if (action === "turn") {
      const pc = find(c.piece, "turn");
      if (c.turn === undefined || c.turn === null) throw new Error(`${pc.name}: say how far to turn it, in degrees, such as 90.`);
      pc.turn = turnOf(c.turn, pc.name);
    } else if (action === "swap") {
      const pc = find(c.piece, "swap");
      if (!text(c.item)) throw new Error(`${pc.name}: say which saved model goes in its place, by its item or exact name.`);
      const m = sourceModel(turn, text(c.item), pc.name), made = shaped(m, keyOf(pc), pc.name);
      Object.assign(pc, { item: m.id, title: m.title, size: made.size, parts: made.parts });
    } else if (action === "remove") {
      const pc = find(c.piece, "remove");
      if (pieces.length === 1) throw new Error(`${pc.name} is the only piece, and an arrangement needs one at least.`);
      pieces = pieces.filter((p) => p !== pc);
    } else if (action === "add") {
      if (pieces.length >= MAX_PIECES) throw new Error(`An arrangement takes ${MAX_PIECES} pieces at most; remove one first.`);
      pieces.push(newPiece(turn, { item: c.item, name: c.name, at: c.at, turn: c.turn }, pieces, pieces.length + 1));
    } else if (action === "base") base = baseOf(c.base);
    else if (action === "refresh") {
      for (const pc of text(c.piece) ? [find(c.piece, "refresh")] : pieces) {
        const m = newestSource(turn, pc), made = m ? pieceParts(m.payload, keyOf(pc)) : null;
        if (!m || !made) {
          notes.push(m ? `${pc.name}: "${m.title}" has nothing solid now, so it keeps the shape it had.` : `${pc.name}'s model is no longer saved, so it keeps the shape it had.`);
          continue;
        }
        Object.assign(pc, { item: m.id, title: m.title, size: made.size, parts: made.parts });
      }
    } else throw new Error(`"${action || "nothing"}" isn't a change. Use ${words([...CHANGES])}.`);
  }
  return present(turn, old.title, pieces, base, old.id, notes);
}
