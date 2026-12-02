import { distance, measureWords, angleWords, pieceWords, pieceSource, refreshLengths, setLineLength, setRectLength, settlePlaced, type Drawing, type DrawingThing, type Ink, type PadFill, type PadReport } from "./pad-drawing.js";
import { tidyDrawing } from "./pad-tidy.js";
import { readDrawing, readPadChanges, MAX_DRAWING_THINGS } from "../store/pad-drawing.js";
import type { Pt } from "./protocol.js";

/** Change a thing where it stands: how it is drawn, its words, or its shape. Only the fields given are changed. */
export type PadSet = {
  op: "set"; id: string;
  ink?: Ink; style?: "solid" | "dashed"; weight?: 1 | 2 | 3; fill?: PadFill; name?: string; text?: string;
  a?: Pt; b?: Pt; points?: Pt[]; closed?: boolean; x?: number; y?: number; w?: number; h?: number; rotation?: number;
  at?: Pt; leader?: Pt | null; offset?: number; side?: "left" | "right"; from_deg?: number; to_deg?: number; hand?: "left" | "right";
};
export type PadChange =
  | { op: "add"; thing: DrawingThing }
  | PadSet
  | { op: "length"; id: string; mm: number; source: "said" | "suggested"; side?: "width" | "height" | "depth" | "centres" }
  | { op: "move"; id: string; dx: number; dy: number }
  | { op: "turn"; id: string; degrees: number }
  | { op: "note"; id: string; text: string }
  /** One thing by id, several by ids, or all: "bot" for everything a bot drew. */
  | { op: "remove"; id?: string; ids?: string[]; all?: "bot" }
  /** A fresh drawing in one step. The owner's own ink stays unless he asked for it to go. */
  | { op: "replace"; things: DrawingThing[]; his_ink?: "keep" | "remove"; owner_asked?: boolean }
  | { op: "tidy" };

export function transformThing(t: DrawingThing, f: (p: Pt) => Pt) {
  if (t.type === "stroke" || t.type === "poly") t.points = t.points.map(f);
  else if (t.type === "line" || t.type === "dim") { t.a = f(t.a); t.b = f(t.b); }
  else if (t.type === "rect") { const p = f([t.x, t.y]); t.x = p[0]; t.y = p[1]; }
  else { t.at = f(t.at); if (t.type === "label" && t.leader) t.leader = f(t.leader); }
}

/** What a set may change on each kind of thing, beside how any thing is drawn (ink, style, weight) and its name. */
const SET_FIELDS: Record<DrawingThing["type"], readonly (keyof PadSet)[]> = {
  stroke: ["points"], line: ["a", "b"], dim: ["a", "b", "offset", "side"], rect: ["x", "y", "w", "h", "rotation", "fill"],
  poly: ["points", "closed", "fill"], label: ["at", "leader", "text"], angle: ["at", "from_deg", "to_deg"], piece: ["at", "rotation", "hand"],
};
const DRAWN: readonly (keyof PadSet)[] = ["ink", "style", "weight", "name"];
/** Fields that redraw a line, rectangle or outline, so its stated sizes have to be checked against the paper again. */
const SHAPE_FIELDS: readonly (keyof PadSet)[] = ["a", "b", "points", "x", "y", "w", "h"];

/** A thing as a bot may put it on the paper: the bot's own, with no size passed off as a measurement the owner made. */
function admit(thing: DrawingThing): DrawingThing {
  const t = structuredClone(thing); t.by = "bot"; t.changedBy = "bot";
  const check = (m?: { source: string }) => { if (m && m.source !== "said" && m.source !== "suggested") throw new Error("A bot adds sizes as said by the owner or suggested, never typed or measured from ink."); };
  if (t.type === "line") check(t.length);
  if (t.type === "rect") { check(t.width); check(t.height); }
  if (t.type === "dim") { check(t.measurement); delete t.text; }
  if (t.type === "angle") { if (t.source && !["said", "suggested"].includes(t.source)) throw new Error("Give the angle as said or suggested."); t.source ??= "suggested"; }
  if (t.type === "piece") {
    for (const source of Object.values(t.sizeSources ?? {})) if (!["said", "suggested"].includes(source)) throw new Error("Give each piece size as said or suggested.");
    t.sizeSources = { width: "suggested", depth: "suggested", centres: "suggested", ...t.sizeSources }; delete t.sized;
  }
  return t;
}

function setThing(t: DrawingThing, c: PadSet): boolean {
  const fields = (Object.keys(c) as (keyof PadSet)[]).filter(key => key !== "op" && key !== "id" && c[key] !== undefined);
  if (!fields.length) throw new Error("Say what to change on that thing.");
  const allowed = [...DRAWN, ...SET_FIELDS[t.type]];
  const stray = fields.find(key => !allowed.includes(key));
  if (stray) throw new Error(`A ${t.type} has no ${stray} to change. It can take: ${allowed.join(", ")}.`);
  if (c.ink) t.ink = c.ink;
  if (c.style) t.style = c.style;
  if (c.weight) t.weight = c.weight;
  if (c.name !== undefined) { if (c.name) t.name = c.name; else delete t.name; }
  if ((t.type === "line" || t.type === "dim") && (c.a || c.b)) { if (c.a) t.a = c.a; if (c.b) t.b = c.b; }
  if (t.type === "dim") {
    if (c.offset !== undefined) t.offset = c.offset;
    // The dimension line stands to the left of a to b when its offset is above zero.
    if (c.side) t.offset = Math.abs(t.offset) * (c.side === "left" ? 1 : -1);
  }
  if (t.type === "rect") {
    for (const key of ["x", "y", "w", "h", "rotation"] as const) if (c[key] !== undefined) t[key] = c[key]!;
    if (c.fill) t.fill = c.fill;
  }
  if ((t.type === "poly" || t.type === "stroke") && c.points) {
    if (t.type === "poly" && c.points.length < 2) throw new Error("An outline needs two points or more.");
    t.points = c.points;
  }
  if (t.type === "poly") { if (c.closed !== undefined) t.closed = c.closed; if (c.fill) t.fill = c.fill; }
  if (t.type === "label") {
    if (c.text !== undefined) { if (!c.text.trim()) throw new Error("A note needs some words."); t.text = c.text; }
    if (c.at) t.at = c.at;
    if (c.leader === null) delete t.leader; else if (c.leader) t.leader = c.leader;
  }
  if (t.type === "angle") { if (c.at) t.at = c.at; if (c.from_deg !== undefined) t.from_deg = c.from_deg; if (c.to_deg !== undefined) t.to_deg = c.to_deg; }
  if (t.type === "piece") { if (c.at) t.at = c.at; if (c.rotation !== undefined) t.rotation = c.rotation; if (c.hand) t.hand = c.hand; }
  return (t.type === "line" || t.type === "rect") && fields.some(key => SHAPE_FIELDS.includes(key));
}

/**
 * Always make a separate drawing; neither a partial batch nor a failed check can alter the input. notes are plain
 * lines for the bot about anything that was done to its work that it did not ask for in so many words.
 */
export function changeDrawingNoted(input: Drawing, changes: PadChange[]): { drawing: Drawing; notes: string[] } {
  let d = structuredClone(input);
  changes = readPadChanges(changes);
  if (!Array.isArray(changes) || !changes.length || changes.length > 100) throw new Error("Use from 1 to 100 changes at once.");
  if (changes.some((c, i) => c.op === "replace" && i > 0)) throw new Error("A replace starts the drawing again, so it has to be the first change.");
  const placed = new Set<string>(), notes: string[] = [];
  const add = (thing: DrawingThing) => {
    if (d.things.length >= MAX_DRAWING_THINGS) throw new Error(`The pad holds at most ${MAX_DRAWING_THINGS} things. Remove some first.`);
    if (d.things.some(x => x.id === thing.id)) throw new Error(`There is already a thing called ${thing.id}. Give the new one its own id.`);
    d.things.push(admit(thing)); placed.add(thing.id);
  };
  for (const c of changes) {
    if (c.op === "tidy") {
      const before = d; d = tidyDrawing(d);
      for (const t of d.things) if (JSON.stringify(t) !== JSON.stringify(before.things.find(x => x.id === t.id))) t.changedBy = "bot";
      continue;
    }
    if (c.op === "add") { add(c.thing); continue; }
    if (c.op === "replace") {
      const his = d.things.filter(t => t.by === "owner");
      if (c.his_ink === "remove" && his.length && c.owner_asked !== true) throw new Error("That would remove what the owner drew himself. Leave his_ink out to keep it, or ask him first: send owner_asked true only when he has said it can go.");
      d.things = c.his_ink === "remove" ? [] : his;
      // With nothing of his left there is no measurement left to hold the old scale.
      if (!d.things.length) delete d.scale;
      for (const thing of c.things) add(thing);
      continue;
    }
    if (c.op === "remove") {
      if ([c.id, c.ids, c.all].filter(v => v !== undefined).length !== 1) throw new Error("To remove, give one id, a list of ids, or all: \"bot\".");
      const ids = c.all ? d.things.filter(t => t.by === "bot").map(t => t.id) : c.ids ?? [c.id!];
      for (const id of ids) if (!d.things.some(t => t.id === id)) throw new Error(`That thing (${id}) is no longer on the pad. Read it again.`);
      d.things = d.things.filter(t => !ids.includes(t.id));
      for (const id of ids) placed.delete(id);
      continue;
    }
    const t = d.things.find(t => t.id === c.id);
    if (!t) throw new Error(`That thing (${c.id}) is no longer on the pad. Read it again.`);
    t.changedBy = "bot";
    if (c.op === "set") { if (setThing(t, c)) placed.add(t.id); }
    else if (c.op === "length") {
      if (!Number.isFinite(c.mm) || c.mm <= 0 || c.mm > 200_000 || !["said", "suggested"].includes(c.source)) throw new Error("Give a length in mm, marked said or suggested.");
      if (t.type === "line") { if (!distance(t.a, t.b)) throw new Error("That line has no direction yet."); setLineLength(d, t, c.mm, c.source); }
      else if (t.type === "rect" && (c.side === "width" || c.side === "height")) setRectLength(d, t, c.side, c.mm, c.source);
      else if (t.type === "dim") { t.measurement = { mm: c.mm, source: c.source }; delete t.text; }
      else if (t.type === "piece" && (c.side === "width" || c.side === "depth" || c.side === "centres")) {
        t.sizeSources = { width: pieceSource(t, "width"), depth: pieceSource(t, "depth"), centres: pieceSource(t, "centres"), ...t.sizeSources, [c.side]: c.source }; t[c.side] = c.mm;
        if (t.piece === "run" && c.side !== "depth") {
          const other = c.side === "width" ? "centres" : "width";
          const mm = c.side === "width" ? t.width / (t.count - 1) : t.centres * (t.count - 1);
          if (t.sizeSources[other] === "typed" || t.sizeSources[other] === "said") {
            if (Math.abs(t[other] - mm) > .01 && !changes.some(next => next.op === "length" && next.id === t.id && next.side === other)) throw new Error("That would change another measured size on the run. Check its count and sizes with the owner first.");
          } else { t[other] = mm; t.sizeSources[other] = c.source === "suggested" ? "suggested" : "worked"; }
        }
      } else throw new Error("Choose a line, dimension, rectangle side or piece size.");
    } else if (c.op === "note") {
      if (t.type !== "label") throw new Error("That thing is not a note."); t.text = c.text;
    } else if (c.op === "move") {
      if (![c.dx, c.dy].every(Number.isFinite)) throw new Error("Give a finite move.");
      transformThing(t, p => [p[0] + c.dx, p[1] + c.dy]);
    } else if (c.op === "turn") {
      if (!Number.isFinite(c.degrees) || Math.abs(c.degrees) > 360) throw new Error("Turn by at most 360 degrees.");
      if (t.type === "piece") t.rotation += c.degrees;
      else if (t.type === "rect") t.rotation = (t.rotation ?? 0) + c.degrees;
      else {
        const at: Pt = t.type === "line" || t.type === "dim" ? t.a : t.type === "stroke" || t.type === "poly" ? t.points[0] : t.at;
        const r = c.degrees * Math.PI / 180;
        transformThing(t, p => [at[0] + (p[0] - at[0]) * Math.cos(r) - (p[1] - at[1]) * Math.sin(r), at[1] + (p[0] - at[0]) * Math.sin(r) + (p[1] - at[1]) * Math.cos(r)]);
        if (t.type === "angle") { t.from_deg += c.degrees; t.to_deg += c.degrees; }
      }
    } else throw new Error("That change is not available.");
  }
  // Everything this change drew settles onto the paper as one group, so things placed to meet still meet.
  const before = d.scale, factor = settlePlaced(d, placed);
  if (factor !== undefined && d.scale) {
    const round = (n: number) => Number(n.toPrecision(4));
    notes.push(`The paper's scale is ${round(d.scale)} mm to one unit${before ? "" : ", set by the first measurement in this change"}. What you drew was sized at ${round(d.scale * factor)} mm to one unit, so all of it was made ${round(factor)} times the size about the paper's zero point (0, 0). It keeps its shape and its parts still meet. The positions in your next read are the ones to use.`);
  }
  refreshLengths(d);
  return { drawing: readDrawing(d), notes };
}
export const changeDrawing = (input: Drawing, changes: PadChange[]): Drawing => changeDrawingNoted(input, changes).drawing;

export function padList(r: PadReport) {
  return { session: r.session, revision: r.revision, selected: r.selected ?? null, newest: r.newest ?? null, receipts: r.receipts, paper: r.drawing.paper, scale: r.drawing.scale ?? null,
    units: r.drawing.paper.type !== "blank" ? "Positions are pixels of the picture underneath, x to the right and y up from its bottom left corner. Nothing here is to scale."
      : r.drawing.scale ? `Positions are paper units, x to the right and y up. One unit is ${Number(r.drawing.scale.toPrecision(6))} mm.` : "Positions are paper units, x to the right and y up. The paper has no scale yet: the first size the owner gives sets it. Drawing one unit to the millimetre keeps things simple.",
    things: r.drawing.things.map(t => {
      const sizes = t.type === "line" && t.length ? measureWords(t.length) : t.type === "rect" ? [t.width && `width ${measureWords(t.width)}`, t.height && `height ${measureWords(t.height)}`].filter(Boolean) : t.type === "dim" ? measureWords(t.measurement) : t.type === "piece" ? pieceWords(t) : t.type === "angle" ? angleWords(t) : undefined;
      // A finger stroke, or a very long outline, is summed up: how many points, where it starts and ends, and its box.
      if (t.type === "stroke" || t.type === "poly" && t.points.length > 40) {
        const { points, ...rest } = t;
        return { ...rest, points: points.length, from: points[0], to: points.at(-1), bounds: [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))], sizes };
      }
      return { ...t, sizes };
    }) };
}

/** The ids a change reads or writes, or "all" when it depends on the whole drawing. */
function touched(c: PadChange, d: Drawing): string[] | "all" {
  if (c.op === "tidy" || c.op === "replace") return "all";
  if (c.op === "add") return [];
  if (c.op === "remove") return c.all ? d.things.filter(t => t.by === "bot").map(t => t.id) : c.ids ?? (c.id ? [c.id] : []);
  return [c.id];
}
/** A change can wait for a gesture, but cannot overwrite a thing that gesture changed. */
export function canFollowGesture(before: Drawing, after: Drawing, changes: PadChange[]) {
  if (JSON.stringify(before.paper) !== JSON.stringify(after.paper) || before.scale !== after.scale) return false;
  return changes.every(c => {
    const ids = touched(c, before);
    if (ids === "all") return JSON.stringify(before) === JSON.stringify(after);
    if (c.op === "add") return !after.things.some(t => t.id === c.thing.id);
    return ids.every(id => JSON.stringify(before.things.find(t => t.id === id)) === JSON.stringify(after.things.find(t => t.id === id)));
  });
}
