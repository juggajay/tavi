import { distance, measureWords, angleWords, pieceWords, pieceSource, refreshLengths, setLineLength, setRectLength, type Drawing, type DrawingThing, type PadReport } from "./pad-drawing.js";
import { tidyDrawing } from "./pad-tidy.js";
import { readDrawing, readPadChanges } from "../store/pad-drawing.js";
import type { Pt } from "./protocol.js";

export type PadChange =
  | { op: "add"; thing: DrawingThing }
  | { op: "length"; id: string; mm: number; source: "said" | "suggested"; side?: "width" | "height" | "depth" | "centres" }
  | { op: "move"; id: string; dx: number; dy: number }
  | { op: "turn"; id: string; degrees: number }
  | { op: "note"; id: string; text: string }
  | { op: "remove"; id: string }
  | { op: "tidy" };

export function transformThing(t: DrawingThing, f: (p: Pt) => Pt) {
  if (t.type === "stroke") t.points = t.points.map(f);
  else if (t.type === "line" || t.type === "dim") { t.a = f(t.a); t.b = f(t.b); }
  else if (t.type === "rect") { const p = f([t.x, t.y]); t.x = p[0]; t.y = p[1]; }
  else { t.at = f(t.at); if (t.type === "label" && t.leader) t.leader = f(t.leader); }
}

/** Always make a separate drawing; neither a partial batch nor a failed check can alter the input. */
export function changeDrawing(input: Drawing, changes: PadChange[]): Drawing {
  let d = structuredClone(input);
  changes = readPadChanges(changes);
  if (!Array.isArray(changes) || !changes.length || changes.length > 100) throw new Error("Use from 1 to 100 changes at once.");
  for (const c of changes) {
    if (c.op === "tidy") {
      const before = d; d = tidyDrawing(d);
      for (const t of d.things) if (JSON.stringify(t) !== JSON.stringify(before.things.find(x => x.id === t.id))) t.changedBy = "bot";
      continue;
    }
    if (c.op === "add") {
      const t = structuredClone(c.thing); t.by = "bot"; t.changedBy = "bot";
      const check = (m?: { source: string }) => { if (m && m.source !== "said" && m.source !== "suggested") throw new Error("A bot adds sizes as said by the owner or suggested, never typed or measured from ink."); };
      if (t.type === "line") check(t.length);
      if (t.type === "rect") { check(t.width); check(t.height); }
      if (t.type === "dim") { check(t.measurement); delete t.text; }
      if (t.type === "angle") { if (t.source && !["said", "suggested"].includes(t.source)) throw new Error("Give the angle as said or suggested."); t.source ??= "suggested"; }
      if (t.type === "piece") {
        for (const source of Object.values(t.sizeSources ?? {})) if (!["said", "suggested"].includes(source)) throw new Error("Give each piece size as said or suggested.");
        t.sizeSources = { width: "suggested", depth: "suggested", centres: "suggested", ...t.sizeSources }; delete t.sized;
      }
      d.things.push(t);
      if (t.type === "line" && t.length && t.length.source !== "worked" && t.length.source !== "typed") setLineLength(d, t, t.length.mm, t.length.source);
      if (t.type === "rect") {
        for (const side of ["width", "height", "width"] as const) { const m = t[side]; if (m?.source === "said" || m?.source === "suggested") setRectLength(d, t, side, m.mm, m.source); }
      }
      continue;
    }
    const t = d.things.find(t => t.id === c.id);
    if (!t) throw new Error(`That thing (${c.id}) is no longer on the pad. Read it again.`);
    if (c.op === "remove") { d.things = d.things.filter(x => x !== t); continue; }
    t.changedBy = "bot";
    if (c.op === "length") {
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
        const at: Pt = t.type === "line" || t.type === "dim" ? t.a : t.type === "stroke" ? t.points[0] : t.at;
        const r = c.degrees * Math.PI / 180;
        transformThing(t, p => [at[0] + (p[0] - at[0]) * Math.cos(r) - (p[1] - at[1]) * Math.sin(r), at[1] + (p[0] - at[0]) * Math.sin(r) + (p[1] - at[1]) * Math.cos(r)]);
        if (t.type === "angle") { t.from_deg += c.degrees; t.to_deg += c.degrees; }
      }
    } else throw new Error("That change is not available.");
  }
  refreshLengths(d);
  return readDrawing(d);
}

export function padList(r: PadReport) {
  return { session: r.session, revision: r.revision, selected: r.selected ?? null, newest: r.newest ?? null, receipts: r.receipts, paper: r.drawing.paper, scale: r.drawing.scale ?? null,
    things: r.drawing.things.map(t => {
      const { points, ...rest } = t.type === "stroke" ? t : { ...t, points: undefined };
      return { ...rest, ...(points ? { points: points.length, from: points[0], to: points.at(-1), bounds: [Math.min(...points.map(p => p[0])), Math.min(...points.map(p => p[1])), Math.max(...points.map(p => p[0])), Math.max(...points.map(p => p[1]))] } : {}), sizes: t.type === "line" && t.length ? measureWords(t.length) : t.type === "rect" ? [t.width && `width ${measureWords(t.width)}`, t.height && `height ${measureWords(t.height)}`].filter(Boolean) : t.type === "dim" ? measureWords(t.measurement) : t.type === "piece" ? pieceWords(t) : t.type === "angle" ? angleWords(t) : undefined };
    }) };
}

/** A change can wait for a gesture, but cannot overwrite a thing that gesture changed. */
export function canFollowGesture(before: Drawing, after: Drawing, changes: PadChange[]) {
  if (JSON.stringify(before.paper) !== JSON.stringify(after.paper) || before.scale !== after.scale) return false;
  return changes.every(c => c.op === "tidy" ? JSON.stringify(before) === JSON.stringify(after) : c.op === "add" ? !after.things.some(t => t.id === c.thing.id) : JSON.stringify(before.things.find(t => t.id === c.id)) === JSON.stringify(after.things.find(t => t.id === c.id)));
}
