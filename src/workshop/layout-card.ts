import { z } from "zod";
import { SHAPE } from "../store/sketch.js";
import { MAX_LAYOUT_PIECES } from "../shared/cutting/optimiser.js";

const size = z.number().finite().positive();
const stock = z.object({
  id: z.string().max(100), material: z.string().max(60),
  thickness: size, width: size, length: size,
});
// (a layout of up to MAX_LAYOUT_PIECES pieces: a stock piece holds one piece or more, a piece cut from a sheet takes
// two cuts and leaves a little at most, and every stock piece may be trimmed)
export const LAYOUT_PAYLOAD = z.object({
  jobTitle: z.string().max(200),
  aim: z.string().max(80), claim: z.enum(["a good layout", "fewest possible"]),
  mode: z.enum(["lengths", "sheets"]), blade: z.number().finite().min(0),
  wastePercent: z.number().finite().min(0).max(100), setups: z.number().int().min(0),
  bought: z.array(stock.extend({ count: z.number().int().positive() })).max(120),
  boards: z.array(stock.extend({
    source: z.enum(["hand", "buy"]), offcut: z.boolean(), trim: z.number().finite().min(0),
    shapes: z.array(SHAPE).min(1).max(5 * MAX_LAYOUT_PIECES),
  })).min(1).max(MAX_LAYOUT_PIECES),
  offcuts: z.array(z.object({
    board: z.number().int().min(0), material: z.string().max(60),
    thickness: size, length: size, width: size,
  })).max(3 * MAX_LAYOUT_PIECES),
  order: z.array(z.string().max(1000)).max(4 * MAX_LAYOUT_PIECES),
});
export type LayoutPayload = z.infer<typeof LAYOUT_PAYLOAD>;
