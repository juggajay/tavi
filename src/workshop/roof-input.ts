// What a roof's members take (roof-frame.ts), and the roof part of a framing style (wall-frame.ts STYLE has it as
// `roof`, so one saved style holds a job's wall and roof framing notes). Sizes only as he gave them; nothing here has a
// default. Kept apart so the wall style can take it without the roof maker.
import { z } from "zod";

export const num = (lo: number, hi: number, unit = " mm") => z.number({ error: "must be a number" }).refine(Number.isFinite, "must be a number").refine((v) => v >= lo && v <= hi, `must be from ${lo} to ${hi.toLocaleString("en-AU")}${unit}`);
export const whole = (lo: number, hi: number) => z.number({ error: "must be a whole number" }).int("must be a whole number").min(lo, `must be ${lo} at least`).max(hi, `must be ${hi} at most`);
/** [depth, thickness]: depth up (square to the roof for a member lying in it), thickness across. */
export const RSEC = z.tuple([num(19, 600), num(10, 300)], { error: "must be [depth, thickness] in mm, such as [140, 45]" });
/** A member laid flat on the rafters (a batten): [width up the slope, thickness off the rafters]. */
export const FLAT = z.tuple([num(19, 300), num(10, 100)], { error: "must be [width, thickness] in mm, such as [70, 35]" });
const TAILS = ["plumb", "square"] as const;

/** How a hip roof's rafters are set out: from the rafters the roof's shape places (the default), or each plane from its own eave corner. */
export const SET_OUTS = ["ridge_ends", "corner"] as const;
export const RAFTERS = z.object({ size: RSEC.optional(), spacing: num(200, 1500).optional(), set_out_from: z.enum(["start", "end"], { error: 'set_out_from is "start" or "end"' }).optional(), set_out: z.enum(SET_OUTS, { error: 'set_out is "ridge_ends" or "corner"' }).optional() }, { error: "must be { size, spacing, set_out_from, set_out }" });
export const SIZED = z.object({ size: RSEC }, { error: "must be { size: [depth, thickness] }" });
/** A member he named whose size may not be known yet (it is asked for, not refused). */
export const NAMED = z.object({ size: RSEC.optional() }, { error: "must be { size: [depth, thickness] }" });
export const CEILING_JOISTS = z.object({ size: RSEC.optional(), beside_rafters: z.boolean().optional(), spacing: num(200, 1500).optional() }, { error: "must be { size, beside_rafters: true } or { size, spacing }" });
export const COLLAR_TIES = z.object({ size: RSEC.optional(), height: num(100, 8000).optional(), every: whole(1, 6).optional() }, { error: "must be { size, height (from the plate's top to the tie's underside), every (1 for every pair, 2 for every second pair) }" });
export const GABLE_STUDS = z.object({ size: RSEC.optional(), spacing: num(200, 1500).optional() }, { error: "must be { size, spacing }" });
export const OUTRIGGERS = z.object({ size: RSEC.optional(), spacing: num(200, 1500).optional() }, { error: "must be { size, spacing }" });
export const VERGE = z.object({ overhang: num(0, 1200).optional(), fly_rafter: NAMED.optional(), outriggers: OUTRIGGERS.optional() }, { error: "must be { overhang, fly_rafter, outriggers }" });
export const BATTENS = z.object({ size: FLAT.optional(), spacing: num(100, 1500).optional(), first: num(0, 1500).optional() }, { error: "must be { size: [width, thickness], spacing, first }" });
/** Level beams under each plane's rafters (hip kinds): at "mid" (half way along the rafters' span, plate to ridge,
 *  measured level) or a level distance in from the outside of the wall to the centre of its top face; rows with "mid"
 *  divide the span equally. */
export const UNDERPURLINS = z.object({ size: RSEC.optional(), at: z.union([z.literal("mid"), num(100, 15000)], { error: 'is "mid" or a level distance in mm in from the outside of the wall, such as 1500' }).optional(), rows: whole(1, 4).optional() }, { error: 'must be { size: [depth, thickness], at ("mid" or a distance in from the outside of the wall), rows }' });
/** Optional members: a group as he stated it, or false for none (over a style that has them). */
const or = <T extends z.ZodTypeAny>(g: T) => z.union([g, z.literal(false)], { error: "must be its sizes, or false for none" });

/** The roof part of a framing style: the members a job's roofs share. */
export const ROOF_STYLE_SHAPE = {
  rafters: RAFTERS.optional(),
  ridge: NAMED.optional(),
  hip: NAMED.optional(),
  valley: NAMED.optional(),
  eave_overhang: num(0, 1500).optional(),
  tail_cut: z.enum(TAILS, { error: 'tail_cut is "plumb" or "square"' }).optional(),
  seat: num(10, 400).optional(),
  verge: VERGE.optional(),
  ceiling_joists: or(CEILING_JOISTS).optional(),
  collar_ties: or(COLLAR_TIES).optional(),
  gable_studs: or(GABLE_STUDS).optional(),
  battens: or(BATTENS).optional(),
  fascia: or(NAMED).optional(),
  underpurlins: or(UNDERPURLINS).optional(),
};
export const ROOF_STYLE = z.object(ROOF_STYLE_SHAPE, { error: "must be the roof's members: rafters, ridge, hip, valley, eave_overhang, tail_cut, seat, verge, ceiling_joists, collar_ties, gable_studs, battens, fascia, underpurlins" }).strict();
export type RoofStyle = z.infer<typeof ROOF_STYLE>;

/* ---------------- the same, as the tools describe them to a bot (the maker checks them) ---------------- */

const n = z.number();
const sec = z.array(n).describe("[depth, thickness] in mm, such as [140, 45]");
const off = <T extends z.ZodTypeAny>(g: T) => z.union([g, z.literal(false)]).optional();
export const ROOF_MEMBERS_TOOL = {
  rafters: z.object({ size: sec.optional(), spacing: n.optional().describe("centres along the eaves"), set_out_from: z.enum(["start", "end"]).optional().describe("which end the centres are measured from; else the start, said as assumed"), set_out: z.enum(["ridge_ends", "corner"]).optional().describe('hip kinds: "ridge_ends" (default) sets commons out from the rafters at each ridge end and creepers out from those and each crown, so creepers meet a hip in pairs; "corner" sets each plane out from its own eave corner, the old way') }).optional(),
  ridge: z.object({ size: sec }).optional().describe("the ridge boards"),
  hip: z.object({ size: sec }).optional().describe("hip members, [depth, thickness]"),
  valley: z.object({ size: sec }).optional().describe("valley members, [depth, thickness]"),
  eave_overhang: n.optional().describe("level, from the outside of the wall frame to the end of the rafter (its furthest point); 0 for none"),
  tail_cut: z.enum(["plumb", "square"]).optional().describe("the rafter tails: plumb (a fascia goes on these) or square to the rafter"),
  seat: n.optional().describe("each birdsmouth's level seat; leave out for the plate's full width (said as assumed)"),
  verge: z.object({ overhang: n.optional().describe("level, from the end wall frame to the outside of the fly rafter or outriggers; 0 for none"), fly_rafter: z.object({ size: sec }).optional(), outriggers: z.object({ size: sec.optional(), spacing: n.optional().describe("centres up the slope") }).optional() }).optional().describe("the overhang at a gable's ends (a skillion's sides) and what carries it"),
  ceiling_joists: off(z.object({ size: sec.optional(), beside_rafters: z.boolean().optional(), spacing: n.optional() })).describe("only where stated; false for none"),
  collar_ties: off(z.object({ size: sec.optional(), height: n.optional().describe("from the top of the plate to the tie's underside"), every: n.optional().describe("1 every rafter pair, 2 every second pair") })).describe("only where stated; false for none"),
  gable_studs: off(z.object({ size: sec.optional(), spacing: n.optional() })).describe("studs on a gable end wall up to the end rafters; only where stated"),
  battens: off(z.object({ size: z.array(n).optional().describe("[width, thickness], such as [70, 35]"), spacing: n.optional().describe("centres up the slope"), first: n.optional().describe("from the tail's end to the bottom batten, up the slope; else at the tail") })).describe("only where stated"),
  fascia: off(z.object({ size: sec.optional() })).describe("on plumb-cut tails; only where stated"),
  underpurlins: off(z.object({ size: sec.optional(), at: z.union([z.literal("mid"), n]).optional().describe('"mid" (half way up the rafters, plate to ridge, measured level) or a level distance in mm from the outside of the wall to the centre of its top face'), rows: n.optional().describe('with "mid": 2 or more divide the span equally; default 1') })).describe("hip kinds: level beams under each plane's rafters, seated square to them, mitred at hips and valleys; struts not modelled; only where stated"),
};
