import { z } from "zod";
import { distance, pieceSource, angleSource, type Drawing, type PadReport } from "../shared/pad-drawing.js";
import type { PadChange } from "../shared/pad-changes.js";

export const MAX_DRAWING_BYTES = 1024 * 1024;
export const MAX_DRAWING_THINGS = 300;
const n = z.number().finite().min(-200_000).max(200_000);
const pos = z.number().finite().positive().max(200_000);
const pt = z.tuple([n, n]);
const fraction = z.number().finite().min(0).max(1);
const sheetPaper = z.object({ type: z.literal("sheet"), sheet: z.string().regex(/^sht_[a-f0-9]{16}$/), file: z.string().regex(/^[a-f0-9]{64}$/), page: z.number().int().min(0).max(100000), box: z.tuple([fraction, fraction, fraction, fraction]).refine(b => b[2] > b[0] && b[3] > b[1], "Choose a nonempty part of the sheet."), w: z.number().int().positive().max(30000), h: z.number().int().positive().max(30000), number: z.string().max(200).optional(), title: z.string().max(500).optional(), revision: z.string().max(200).optional() }).strict();
const source = z.enum(["typed", "said", "worked", "suggested"]);
const measurement = z.object({ mm: pos, source }).strict();
const ink = z.enum(["dark", "red", "blue", "green", "grey"]);
const style = z.enum(["solid", "dashed"]);
const weight = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const fill = z.enum(["none", "timber", "hatch", "tint"]);
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/);
// Every thing may say how it is drawn. A drawing saved before these were added simply has none of them.
const base = { id, by: z.enum(["owner", "bot"]), ink: ink.optional(), name: z.string().max(100).optional(), changedBy: z.literal("bot").optional(), style: style.optional(), weight: weight.optional() };
const thing = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("stroke"), points: z.array(pt).min(1).max(6000) }).strict(),
  z.object({ ...base, type: z.literal("line"), a: pt, b: pt, length: measurement.optional() }).strict(),
  z.object({ ...base, type: z.literal("rect"), x: n, y: n, w: pos, h: pos, fill: fill.optional(), width: measurement.optional(), height: measurement.optional(), rotation: n.optional() }).strict(),
  z.object({ ...base, type: z.literal("poly"), points: z.array(pt).min(2).max(500), closed: z.boolean().optional(), fill: fill.optional() }).strict(),
  z.object({ ...base, type: z.literal("dim"), a: pt, b: pt, offset: n, text: z.string().max(200).optional(), measurement }).strict(),
  z.object({ ...base, type: z.literal("label"), at: pt, text: z.string().min(1).max(200), leader: pt.optional() }).strict(),
  z.object({ ...base, type: z.literal("angle"), at: pt, from_deg: n, to_deg: n, text: z.string().max(200).optional(), source: source.optional() }).strict(),
  z.object({ ...base, type: z.literal("piece"), piece: z.enum(["door", "window", "opening", "post", "run"]), at: pt, rotation: n, width: pos, depth: pos, hand: z.enum(["left", "right"]), count: z.number().int().min(2).max(100), centres: pos, sized: z.boolean().optional(), sizeSources: z.object({ width: source.optional(), depth: source.optional(), centres: source.optional() }).strict().optional() }).strict(),
]);
export const PAD_CHANGES = z.array(z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), thing }).strict(),
  z.object({ op: z.literal("set"), id, ink: ink.optional(), style: style.optional(), weight: weight.optional(), fill: fill.optional(), name: z.string().max(100).optional(), text: z.string().max(200).optional(),
    a: pt.optional(), b: pt.optional(), points: z.array(pt).min(1).max(6000).optional(), closed: z.boolean().optional(), x: n.optional(), y: n.optional(), w: pos.optional(), h: pos.optional(), rotation: n.optional(),
    at: pt.optional(), leader: pt.nullable().optional(), offset: n.optional(), side: z.enum(["left", "right"]).optional(), from_deg: n.optional(), to_deg: n.optional(), hand: z.enum(["left", "right"]).optional() }).strict(),
  z.object({ op: z.literal("length"), id, mm: pos, source: z.enum(["said", "suggested"]), side: z.enum(["width", "height", "depth", "centres"]).optional() }).strict(),
  z.object({ op: z.literal("move"), id, dx: n, dy: n }).strict(),
  z.object({ op: z.literal("turn"), id, degrees: z.number().finite().min(-360).max(360) }).strict(),
  z.object({ op: z.literal("note"), id, text: z.string().min(1).max(200) }).strict(),
  z.object({ op: z.literal("remove"), id: id.optional(), ids: z.array(id).min(1).max(MAX_DRAWING_THINGS).optional(), all: z.literal("bot").optional() }).strict(),
  z.object({ op: z.literal("replace"), things: z.array(thing).max(MAX_DRAWING_THINGS), his_ink: z.enum(["keep", "remove"]).optional(), owner_asked: z.boolean().optional() }).strict(),
  z.object({ op: z.literal("tidy") }).strict(),
])).min(1).max(100);
export function readPadChanges(input: unknown): PadChange[] {
  const r = PAD_CHANGES.safeParse(input);
  if (!r.success) throw new Error(`Please check the changes: ${r.error.issues[0].message}`);
  return r.data as PadChange[];
}
export const DRAWING = z.object({
  version: z.literal(1),
  paper: z.discriminatedUnion("type", [z.object({ type: z.literal("blank") }).strict(), z.object({ type: z.literal("photo"), file: z.string().regex(/^doc_[a-f0-9]{16}$/), w: z.number().int().positive().max(30000), h: z.number().int().positive().max(30000) }).strict(), sheetPaper]),
  scale: z.number().finite().positive().min(0.000001).max(200_000).optional(),
  things: z.array(thing).max(MAX_DRAWING_THINGS),
  previous: z.string().regex(/^doc_[a-f0-9]{16}$/).optional(),
}).strict().superRefine((d, ctx) => {
  if (new Set(d.things.map(t => t.id)).size !== d.things.length) ctx.addIssue({ code: "custom", message: "Each thing needs its own id." });
  for (const t of d.things) if (t.type === "piece" && t.piece === "run" && (Math.abs(t.width - (t.count - 1) * t.centres) > .01 || t.width + t.depth > 200_000)) ctx.addIssue({ code: "custom", message: "The run's length must match its count and centres." });
  for (const t of d.things) if (t.type === "piece" && (t.sizeSources?.depth === "worked" || t.piece !== "run" && Object.values(t.sizeSources ?? {}).includes("worked"))) ctx.addIssue({ code: "custom", message: "Only a run's length or centres can be worked out from its count and other size." });
  for (const t of d.things) if (t.type === "piece" && t.piece === "run") {
    for (const [computed, given] of [["width", "centres"], ["centres", "width"]] as const) if (t.sizeSources?.[computed] === "worked" && !["typed", "said"].includes(pieceSource(t, given))) ctx.addIssue({ code: "custom", message: "A worked out run size needs an independent recorded measurement; calculations from suggestions stay suggestions." });
  }
  if (d.scale) for (const t of d.things) {
    const check = (m: { source: string; mm: number } | undefined, units: number) => { if (m?.source === "worked" && Math.abs(m.mm - units * d.scale!) > .01) ctx.addIssue({ code: "custom", message: "A worked out length must match the paper scale." }); };
    if (t.type === "line") check(t.length, distance(t.a, t.b));
    if (t.type === "dim") check(t.measurement, distance(t.a, t.b));
    if (t.type === "rect") { check(t.width, t.w); check(t.height, t.h); }
  }
  if (d.paper.type !== "blank" && (d.scale !== undefined || d.things.some(t => t.type === "dim" && t.measurement.source === "worked" || t.type === "line" && t.length?.source === "worked" || t.type === "rect" && (t.width?.source === "worked" || t.height?.source === "worked")))) ctx.addIssue({ code: "custom", message: "A photo or sheet can only have measurements typed or said by the owner, or marked suggestions. No size is worked out from the picture." });
  if (!d.scale && d.things.some(t => t.type === "dim" && t.measurement.source === "worked" || t.type === "line" && t.length?.source === "worked" || t.type === "rect" && (t.width?.source === "worked" || t.height?.source === "worked"))) ctx.addIssue({ code: "custom", message: "Worked out lengths need a paper scale." });
  if (d.paper.type === "sheet" && d.things.some(t => t.type === "angle" && angleSource(t) === "worked")) ctx.addIssue({ code: "custom", message: "Give a measured angle on a sheet, or mark it as a suggestion. It cannot be worked out from the sheet picture." });
});
export function readDrawing(input: unknown): Drawing {
  if (new TextEncoder().encode(JSON.stringify(input) ?? "").length > MAX_DRAWING_BYTES) throw new Error("That drawing is too big. Keep it under 1 MB.");
  const r = DRAWING.safeParse(input);
  if (!r.success) throw new Error(`Please check the drawing: ${r.error.issues[0].message}`);
  return r.data as Drawing;
}

export function readPadReport(input: unknown): PadReport {
  const r = z.object({ session: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), drawing: z.unknown(), selected: z.string().optional(), newest: z.string().optional(), receipts: z.array(z.object({ request: id, revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), error: z.string().max(1000).optional() }).strict()).max(16).optional() }).strict().parse(input);
  const drawing = readDrawing(r.drawing);
  if (r.selected && !drawing.things.some(t => t.id === r.selected) || r.newest !== drawing.things.at(-1)?.id) throw new Error("The selected or newest thing is not in this drawing.");
  if (r.receipts?.some(receipt => receipt.revision > r.revision)) throw new Error("A change receipt cannot be newer than the drawing.");
  return { ...r, drawing };
}
