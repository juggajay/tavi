import { z } from "zod";
import { AREAS, SCALE_KINDS, SIDES, type Answers, type Scale } from "./skin.js";
import type { BodyCheck } from "./shape.js";

// The skin spot diary's shapes: a spot he keeps an eye on (body_spots), and what a photo session of it keeps in a
// body_checks row of kind skin. The photo and its thumbnail are files beside the other check recordings; the routes
// serve them only to his own apps and the bots' tools never give them, nor the outline.

export type Pt = [number, number];
export type Spot = { id: string; name: string; area: string; side: string; notes: string; created_at: string; archived_at: string | null };

/** What a skin session keeps. Points are in the photo's pixels; widths in mm on the skin, to one decimal. */
export type SkinValues = {
  spot: string;
  /** What was beside the spot, and its size across in mm. */
  scale: Scale;
  px_per_mm: number;
  /** The coin as marked: middle, half its long and short axes in px, the long axis's angle; found by the app or moved by him. */
  coin: { cx: number; cy: number; a: number; b: number; angle: number; made: "auto" | "adjusted" };
  /** Short over long of the coin: under 0.85 the phone was tilted. */
  flat: number;
  outline: Pt[];
  width_mm: number; across_mm: number; area_mm2: number;
  /** Where the two widths were measured, in photo pixels. */
  long: [Pt, Pt]; short: [Pt, Pt];
  /** How the outline was made: found by the app, found and then made smaller or larger by him, or drawn by his finger. */
  made: "auto" | "adjusted" | "drawn";
  answers: Answers;
  photo: { file: string; w: number; h: number };
  /** The thumbnail: a square of the photo (its top left and side in photo pixels) around the spot, px across. */
  thumb: { file: string; x: number; y: number; side: number; px: number };
};

const finite = z.number().finite();
const point = z.tuple([finite.min(-2).max(4002), finite.min(-2).max(4002)]);
const base64 = (max: number) => z.string().max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/, "That photo could not be read.");
/** What the phone sends for a photo session. The PC works the mm out again from the pixels and the scale. */
export const SKIN_INPUT = z.object({
  kind: z.literal("skin"),
  spot: z.string().regex(/^spot_[a-f0-9]{16}$/),
  scale: z.object({ kind: z.enum(SCALE_KINDS), mm: finite.min(3).max(100) }).strict(),
  coin: z.object({ cx: finite.min(-2000).max(6000), cy: finite.min(-2000).max(6000), a: finite.min(4).max(4000), b: finite.min(2).max(4000), angle: finite.min(-7).max(7), made: z.enum(["auto", "adjusted"]) }).strict()
    .refine(c => c.b <= c.a * 1.000001 && c.b >= c.a * 0.5, "That coin's shape could not be read."),
  outline: z.array(point).min(6).max(2000),
  made: z.enum(["auto", "adjusted", "drawn"]),
  answers: z.object({ changed: z.boolean().optional(), itch_bleed: z.boolean().optional(), raised: z.boolean().optional() }).strict(),
  /** The phone's own figures, checked against the PC's. */
  figures: z.object({ px_per_mm: finite, width_mm: finite, across_mm: finite, area_mm2: finite }).strict(),
  photo: z.object({ w: z.number().int().min(64).max(2000), h: z.number().int().min(64).max(2000), jpeg: base64(16_000_000) }).strict(),
  thumb: z.object({ x: finite.min(-8000).max(8000), y: finite.min(-8000).max(8000), side: finite.min(8).max(8000), px: z.number().int().min(64).max(1024), jpeg: base64(1_000_000) }).strict(),
  device: z.string().trim().max(200).default(""),
}).strict();
export type SkinInput = z.input<typeof SKIN_INPUT>;

export const SPOT_INPUT = z.object({
  name: z.string().trim().min(1, "Give the spot a name, such as left forearm, near the elbow.").max(80),
  area: z.enum(AREAS),
  side: z.enum(SIDES).default(""),
  notes: z.string().trim().max(500).default(""),
}).strict();
export const SPOT_CHANGE = z.object({
  name: z.string().trim().min(1, "Give the spot a name.").max(80).optional(),
  area: z.enum(AREAS).optional(),
  side: z.enum(SIDES).optional(),
  notes: z.string().trim().max(500).optional(),
  archived: z.boolean().optional(),
}).strict();

/** A spot on the Checks page: its last photo's figures and whether photos are due. */
export type SpotSummary = Spot & {
  sessions: number; due: boolean;
  last: { id: string; taken_at: string; local_day: string; width_mm: number; across_mm: number; words: string } | null;
};
export type SkinScreen = { spots: SpotSummary[]; archived: SpotSummary[]; scale: Scale };
/** A spot's own page: the spot and every photo session of it, oldest first. */
export type SpotPage = { spot: SpotSummary; sessions: BodyCheck[]; zone: string };
