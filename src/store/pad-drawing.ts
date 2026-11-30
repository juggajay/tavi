import { z } from "zod";
import { distance, type Drawing } from "../shared/pad-drawing.js";

export const MAX_DRAWING_BYTES = 1024 * 1024;
export const MAX_DRAWING_THINGS = 300;
const n = z.number().finite().min(-200_000).max(200_000);
const pos = z.number().finite().positive().max(200_000);
const pt = z.tuple([n, n]);
const measurement = z.object({ mm: pos, source: z.enum(["typed", "worked"]) }).strict();
const base = { id: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/), by: z.enum(["owner", "bot"]), ink: z.enum(["dark", "red"]).optional(), name: z.string().max(100).optional() };
const thing = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("stroke"), points: z.array(pt).min(1).max(6000) }).strict(),
  z.object({ ...base, type: z.literal("line"), a: pt, b: pt, style: z.enum(["solid", "dashed"]).optional(), weight: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(), length: measurement.optional() }).strict(),
  z.object({ ...base, type: z.literal("rect"), x: n, y: n, w: pos, h: pos, fill: z.enum(["none", "timber", "hatch"]).optional(), width: measurement.optional(), height: measurement.optional() }).strict(),
  z.object({ ...base, type: z.literal("dim"), a: pt, b: pt, offset: n, text: z.string().max(200).optional(), measurement }).strict(),
  z.object({ ...base, type: z.literal("label"), at: pt, text: z.string().min(1).max(200), leader: pt.optional() }).strict(),
  z.object({ ...base, type: z.literal("angle"), at: pt, from_deg: n, to_deg: n, text: z.string().max(200).optional() }).strict(),
  z.object({ ...base, type: z.literal("piece"), piece: z.enum(["door", "window", "opening", "post", "run"]), at: pt, rotation: n, width: pos, depth: pos, hand: z.enum(["left", "right"]), count: z.number().int().min(2).max(100), centres: pos, sized: z.boolean().optional() }).strict(),
]);
export const DRAWING = z.object({
  version: z.literal(1),
  paper: z.discriminatedUnion("type", [z.object({ type: z.literal("blank") }).strict(), z.object({ type: z.literal("photo"), file: z.string().regex(/^doc_[a-f0-9]{16}$/), w: z.number().int().positive().max(30000), h: z.number().int().positive().max(30000) }).strict()]),
  scale: z.number().finite().positive().min(0.000001).max(200_000).optional(),
  things: z.array(thing).max(MAX_DRAWING_THINGS),
  previous: z.string().regex(/^doc_[a-f0-9]{16}$/).optional(),
}).strict().superRefine((d, ctx) => {
  if (new Set(d.things.map(t => t.id)).size !== d.things.length) ctx.addIssue({ code: "custom", message: "Each thing needs its own id." });
  for (const t of d.things) if (t.type === "piece" && t.piece === "run" && (Math.abs(t.width - (t.count - 1) * t.centres) > .01 || t.width + t.depth > 200_000)) ctx.addIssue({ code: "custom", message: "The run's length must match its count and centres." });
  if (d.scale) for (const t of d.things) {
    const check = (m: { source: string; mm: number } | undefined, units: number) => { if (m?.source === "worked" && Math.abs(m.mm - units * d.scale!) > .01) ctx.addIssue({ code: "custom", message: "A worked out length must match the paper scale." }); };
    if (t.type === "line") check(t.length, distance(t.a, t.b));
    if (t.type === "dim") check(t.measurement, distance(t.a, t.b));
    if (t.type === "rect") { check(t.width, t.w); check(t.height, t.h); }
  }
  if (d.paper.type === "photo" && (d.scale !== undefined || d.things.some(t => t.type === "dim" && t.measurement.source === "worked" || t.type === "line" && t.length?.source === "worked" || t.type === "rect" && (t.width?.source === "worked" || t.height?.source === "worked")))) ctx.addIssue({ code: "custom", message: "A photo can only have typed measurements." });
  if (!d.scale && d.things.some(t => t.type === "dim" && t.measurement.source === "worked" || t.type === "line" && t.length?.source === "worked" || t.type === "rect" && (t.width?.source === "worked" || t.height?.source === "worked"))) ctx.addIssue({ code: "custom", message: "Worked out lengths need a paper scale." });
});
export function readDrawing(input: unknown): Drawing {
  if (new TextEncoder().encode(JSON.stringify(input) ?? "").length > MAX_DRAWING_BYTES) throw new Error("That drawing is too big. Keep it under 1 MB.");
  const r = DRAWING.safeParse(input);
  if (!r.success) throw new Error(`Please check the drawing: ${r.error.issues[0].message}`);
  return r.data as Drawing;
}
