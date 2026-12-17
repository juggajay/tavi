import { z } from "zod";

// Body checks: a reading taken on the phone, of some kind, all on the same table, routes, tool group and page.
// eyes: the eye check (blinks and the whites from the front camera, src/body/eyes.ts); sight: the vision test
// (src/body/sight.ts); skin: the skin spot photo diary (its shapes in skin-shape.ts); face: the face check (resting
// expression, left-right differences, colour and a pulse from a still selfie clip, src/body/face.ts and face-shape.ts).
export const KINDS = ["pulse", "alert", "eyes", "sight", "skin", "face"] as const;
export const KIND = z.enum(KINDS);
export type Kind = z.infer<typeof KIND>;
export const NAMES: Record<Kind, string> = { pulse: "Morning check", alert: "Alertness test", eyes: "Eye check", sight: "Vision test", skin: "Skin spot photos", face: "Face check" };
export type Quality = "good" | "pulse_only" | "poor";

const level = z.number().finite().min(0).max(255);
const device = z.string().trim().max(200).default("");
/** One unbroken run of samples: a frame's time in ms and the mean red, green and blue of the patch. */
const segment = z.object({
  t: z.array(z.number().finite().min(0)).min(2).max(15000),
  r: z.array(level).max(15000), g: z.array(level).max(15000), b: z.array(level).max(15000),
}).strict().refine(s => s.r.length === s.t.length && s.g.length === s.t.length && s.b.length === s.t.length, "Each frame needs its time and all three colours.")
  .refine(s => s.t.every((v, i) => i === 0 || v >= s.t[i - 1]), "Frame times must not go backwards.");
export const PULSE_INPUT = z.object({
  kind: z.literal("pulse"),
  segments: z.array(segment).min(1).max(4).refine(list => list.reduce((n, s) => n + s.t.length, 0) <= 20000, "That recording is too long."),
  fps: z.number().finite().min(0).max(240), torch: z.boolean(), device,
  /** The share of the patch's pixels at 253 or above in each colour, over the recorded frames. */
  clipped: z.object({ r: z.number().finite().min(0).max(1), g: z.number().finite().min(0).max(1), b: z.number().finite().min(0).max(1) }).strict().optional(),
}).strict();
export type PulseInput = z.output<typeof PULSE_INPUT>;

const wait = z.number().finite().min(0).max(10000);
const trial = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("tap"), wait, rt: z.number().finite().min(0).max(5000) }).strict(),
  z.object({ outcome: z.literal("false_start"), wait, rt: z.number().finite().min(0).max(5000).optional() }).strict(),
  z.object({ outcome: z.literal("miss"), wait }).strict(),
]);
export const ALERT_INPUT = z.object({
  kind: z.literal("alert"), trials: z.array(trial).max(600), length_ms: z.number().int().min(1000).max(600000), device,
  /** The screen's frame interval measured just before the test, in ms. */
  frame_ms: z.number().finite().min(0).max(1000).optional(),
}).strict();
export type AlertInput = z.output<typeof ALERT_INPUT>;
export type Trial = AlertInput["trials"][number];

/* ---------- the eye check: numbers only, never a picture ---------- */
const FRAMES = 3000;
const column = (lo: number, hi: number) => z.array(z.number().finite().min(lo).max(hi)).max(FRAMES);
/** A median colour in CIELAB and how many pixels it came from. */
const lab = { L: z.number().finite().min(0).max(100), a: z.number().finite().min(-128).max(128), b: z.number().finite().min(-128).max(128) };
const patch = z.object({ ...lab, n: z.number().int().min(0).max(1_000_000) }).strict();
export const EYES_INPUT = z.object({
  kind: z.literal("eyes"),
  /**
   * Every frame the face tracker read, as columns: its time in ms; whether a face was found (1) or not (0); each
   * eye's opening ratio and blink score, right eye first; the face's width as a share of the picture's; the head's
   * turn and tilt in degrees; the face's mean brightness (0 to 255). A frame without a face has zeros.
   */
  frames: z.object({
    t: z.array(z.number().finite().min(0)).min(2).max(FRAMES), face: z.array(z.union([z.literal(0), z.literal(1)])).max(FRAMES),
    ear_r: column(0, 2), ear_l: column(0, 2), blink_r: column(0, 1).optional(), blink_l: column(0, 1).optional(),
    size: column(0, 2), yaw: column(-180, 180), pitch: column(-180, 180), light: column(0, 255),
  }).strict()
    .refine(f => (["face", "ear_r", "ear_l", "size", "yaw", "pitch", "light"] as const).every(k => f[k].length === f.t.length)
      && (["blink_r", "blink_l"] as const).every(k => f[k] === undefined || f[k]!.length === f.t.length), "Each frame needs all its numbers.")
    .refine(f => f.t.every((v, i) => i === 0 || v >= f.t[i - 1]), "Frame times must not go backwards."),
  /** The whites of each eye, a skin patch on the cheeks and forehead, and the whole picture's mean colour, from a few open-eye frames. */
  whites: z.object({ right: patch, left: patch, skin: patch, grey: z.object(lab).strict(), frames: z.number().int().min(0).max(30) }).strict().optional(),
  /** How many times the face was lost for more than 3 seconds and the check paused. */
  pauses: z.number().int().min(0).max(3).default(0),
  device,
}).strict();
export type EyesInput = z.output<typeof EYES_INPUT>;

/* ---------- the vision test ---------- */
const DIRECTION = z.enum(["up", "right", "down", "left"]);
const sightLine = z.object({ logmar: z.number().finite().min(-0.3).max(1.3), shown: z.array(DIRECTION).min(1).max(5), answered: z.array(DIRECTION).min(1).max(5) }).strict()
  .refine(l => l.shown.length === l.answered.length, "Each letter needs an answer.");
const sightEye = z.object({ lines: z.array(sightLine).min(1).max(12) }).strict();
export const SIGHT_INPUT = z.object({
  kind: z.literal("sight"),
  right: sightEye, left: sightEye,
  /** The screen's size from his bank card: CSS pixels a millimetre, and the screen's device pixels a CSS pixel. */
  px_per_mm: z.number().finite().min(1).max(40), dpr: z.number().finite().min(0.5).max(6),
  /** Whether the face tracker checked he held the phone at 40 cm, and the distance it saw. */
  distance: z.object({ checked: z.boolean(), mm: z.number().finite().min(100).max(1500).optional() }).strict(),
  /** The grid check, when he did it: did any lines look wavy, broken or missing to each eye. */
  grid: z.object({ right: z.enum(["yes", "no"]), left: z.enum(["yes", "no"]) }).strict().optional(),
  device,
}).strict();
export type SightInput = z.output<typeof SIGHT_INPUT>;

export const CHECK_INPUT = z.discriminatedUnion("kind", [PULSE_INPUT, ALERT_INPUT, EYES_INPUT, SIGHT_INPUT]);
export type CheckInput = z.input<typeof CHECK_INPUT>;

/** What the morning check worked out. A poor reading keeps no figures: only why it could not be read. */
export type PulseValues = {
  pulse?: number; rmssd?: number; ln_rmssd?: number; beats?: number; clean_share?: number; seconds?: number;
  fps?: number; channel?: "red" | "green" | "blue"; torch: boolean; why?: string;
};
/** What the alertness test worked out. A poor test keeps no figures. */
export type AlertValues = { valid?: number; median_ms?: number; slowest_ms?: number; lapses?: number; false_starts?: number; trials?: number; speed?: number; frame_ms?: number; why?: string };
/**
 * What the eye check worked out. A poor check keeps no figures. Blink lengths are left out when the camera ran under
 * 20 frames a second, and the whites' figures when they could not be read (whites_why says why).
 */
export type EyesValues = {
  blinks_per_min?: number; blinks?: number; median_ms?: number; longest_ms?: number; shut_share?: number;
  seconds?: number; frames?: number; fps?: number; open_ratio?: number; blink_source?: "lids" | "shape"; lid_blinks?: number; shape_blinks?: number;
  redness?: number; yellowness?: number; redness_right?: number; redness_left?: number; yellowness_right?: number; yellowness_left?: number;
  whites_why?: "dim" | "coloured" | "few" | "none"; pauses?: number; why?: string;
};
/** One eye's vision test: the score by letters (logMAR, lower is smaller letters read), lines passed of the lines drawn. */
export type SightEye = { score: number; passed: number; of: number; letters: number };
export type SightValues = {
  right?: SightEye; left?: SightEye; smallest?: number; distance_checked?: boolean; distance_mm?: number;
  grid_right?: "yes" | "no"; grid_left?: "yes" | "no"; why?: string;
};
export type CheckValues = PulseValues | AlertValues | EyesValues | SightValues | import("./skin-shape.js").SkinValues | import("./face-shape.js").FaceValues;

/** One kept check as the apps and the bots see it: never the raw recording or where it is kept. */
export type BodyCheck = { id: string; kind: Kind; taken_at: string; local_day: string; quality: Quality; values: CheckValues; words: string };

/** The five parts of the Health space on the desktop. */
export const HEALTH_PARTS = ["today", "training", "food", "body", "progress"] as const;
export const HEALTH_PART = z.enum(HEALTH_PARTS);
export type HealthPart = z.infer<typeof HEALTH_PART>;
/** The Checks page as an item: `open` puts that check's own screen up on the phone when a bot opens it. view: the
 * phone's Health home or its workout page instead of Checks; part: the part of the desktop's Health space it opens at.
 * session and added: a workout and the sets a bot just logged (the workout page offers to undo them). view today: a
 * compact card of one day (day; today when left out) in the conversation, from read_day's show. */
export const BODY_PAYLOAD = z.object({
  open: KIND.optional(), practice: z.boolean().optional(),
  view: z.enum(["checks", "home", "workout", "food", "today", "scans", "measure"]).optional(), part: HEALTH_PART.optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  session: z.string().regex(/^trs_[a-f0-9]{16}$/).optional(), added: z.array(z.string().regex(/^tset_[a-f0-9]{16}$/)).max(20).optional(),
}).strict();
export type BodyPayload = z.infer<typeof BODY_PAYLOAD>;

export type PulseNormal = {
  ready: boolean; days: number; needed: number;
  pulse?: { mean: number; sd: number }; ln_rmssd?: { mean: number; sd: number }; rmssd?: number;
  recent?: { days: number; pulse: number; ln_rmssd: number; rmssd: number };
};
export type AlertUsual = { ready: boolean; tests: number; needed: number; median_ms?: number; lapses?: number };
/** His normal for one eye check figure: the 28 local days ending today, ready with readings on at least 7. */
export type FigureNormal = { ready: boolean; days: number; needed: number; mean?: number; sd?: number };
export type EyesNormal = { ready: boolean; days: number; needed: number; blinks: FigureNormal; median_ms: FigureNormal; shut_share: FigureNormal; redness: FigureNormal; yellowness: FigureNormal };
export type SightUsual = { tests: number; right?: number; left?: number; gap?: number; next?: string };
export type ChecksScreen = {
  zone: string;
  pulse: { last: BodyCheck | null; history: BodyCheck[]; normal: PulseNormal; normal_words: string };
  alert: { last: BodyCheck | null; history: BodyCheck[]; usual: AlertUsual; usual_words: string };
  eyes: { last: BodyCheck | null; history: BodyCheck[]; normal: EyesNormal; normal_words: string };
  sight: { last: BodyCheck | null; history: BodyCheck[]; usual: SightUsual; usual_words: string };
  skin: import("./skin-shape.js").SkinScreen;
  face: import("./face-shape.js").FaceScreen;
};
