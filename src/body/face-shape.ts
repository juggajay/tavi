import { z } from "zod";
import { FACE_STILL } from "./face-words.js";
import type { FaceLook, LookSetting, LookWhy } from "./face-look-words.js";
import type { BodyCheck, FigureNormal } from "./shape.js";

// The face check's shapes: what the phone sends (numbers for every frame, a few colour medians, the light check's
// readings and, once, the aligned diary photo) and what the PC works out from it (face.ts). Everything is capped:
// sizes, counts and ranges, so a made-up or broken request is refused whole.
const FRAMES = 3000;
/** The diary photo as base64: 720 x 900 at the phone's JPEG quality is usually 100 to 300 KB; up to about 1.5 MB is taken. */
export const STILL_CHARS = 2_000_000;
const column = (lo: number, hi: number) => z.array(z.number().finite().min(lo).max(hi)).max(FRAMES);
const lab = { L: z.number().finite().min(0).max(100), a: z.number().finite().min(-128).max(128), b: z.number().finite().min(-128).max(128) };
const patch = z.object({ ...lab, n: z.number().int().min(0).max(1_000_000) }).strict();
const score = () => column(0, 1);
/** The columns every frame has, in the same order as the frame times. */
export const FRAME_COLUMNS = ["face", "size", "x", "y", "yaw", "pitch", "roll", "light", "open_r", "open_l", "brow_r", "brow_l", "mouth_r", "mouth_l", "r", "g", "b"] as const;
/** The face tracker's own expression scores the check keeps (MediaPipe's blendshapes, named for his own face). */
export const SCORE_COLUMNS = ["brow_down_r", "brow_down_l", "brow_inner_up", "brow_outer_up_r", "brow_outer_up_l", "squint_r", "squint_l", "blink_r", "blink_l", "jaw_open", "press_r", "press_l", "frown_r", "frown_l", "smile_r", "smile_l"] as const;

export const FACE_INPUT = z.object({
  kind: z.literal("face"),
  /**
   * Every frame the tracker read, as columns: its time in ms; whether a face was found (1) or not (0); the distance
   * between the eyes as a share of the picture's width (size); the point between the eyes, in picture widths from the
   * top left (x, y); the head's turn, tilt and roll in degrees; the skin patches' brightness (0 to 255); and, in the
   * face's own frame (head pose taken out, eye distance as 1), each eye's opening, each brow's height above the eyes
   * and each mouth corner's height (below the eyes, so negative), right first; and the skin patches' mean red, green
   * and blue (0 to 255) for the pulse. A frame without a face has zeros.
   */
  frames: z.object({
    t: z.array(z.number().finite().min(0).max(600_000)).min(2).max(FRAMES), face: z.array(z.union([z.literal(0), z.literal(1)])).max(FRAMES),
    size: column(0, 2), x: column(0, 1), y: column(0, 3), yaw: column(-180, 180), pitch: column(-180, 180), roll: column(-180, 180),
    light: column(0, 255), open_r: column(0, 1), open_l: column(0, 1), brow_r: column(-2, 2), brow_l: column(-2, 2),
    mouth_r: column(-3, 3), mouth_l: column(-3, 3), r: column(0, 255), g: column(0, 255), b: column(0, 255),
  }).strict()
    .refine(f => FRAME_COLUMNS.every(k => f[k].length === f.t.length), "Each frame needs all its numbers.")
    .refine(f => f.t.every((v, i) => i === 0 || v >= f.t[i - 1]), "Frame times must not go backwards."),
  /** The tracker's expression scores (0 to 1) for each frame; zeros where no face was found. */
  scores: z.object({
    brow_down_r: score(), brow_down_l: score(), brow_inner_up: score(), brow_outer_up_r: score(), brow_outer_up_l: score(),
    squint_r: score(), squint_l: score(), blink_r: score(), blink_l: score(), jaw_open: score(),
    press_r: score(), press_l: score(), frown_r: score(), frown_l: score(), smile_r: score(), smile_l: score(),
  }).strict(),
  /** The light over the recording: the face's brightness, how much darker one side is (a share), the background's
   * brightness over the face's, and the whole picture's mean colour (grey-world). */
  light: z.object({ luma: z.number().finite().min(0).max(255), uneven: z.number().finite().min(0).max(1), backlight: z.number().finite().min(0).max(50), grey: z.object(lab).strict() }).strict(),
  /** The median colour of the forehead and each cheek patch, from a few frames spread through the recording. */
  colour: z.object({ forehead: patch, cheek_r: patch, cheek_l: patch, frames: z.number().int().min(0).max(30) }).strict().optional(),
  /** The diary photo: one frame, turned and scaled so the eyes sit at the template's places, as a JPEG. */
  still: z.object({ w: z.literal(FACE_STILL.w), h: z.literal(FACE_STILL.h), jpeg: z.string().min(100).max(STILL_CHARS).regex(/^[A-Za-z0-9+/]+={0,2}$/) }).strict().optional(),
  /** How many times the face was lost for more than 3 seconds and the check paused. */
  pauses: z.number().int().min(0).max(3).default(0),
  device: z.string().trim().max(200).default(""),
}).strict().refine(v => (Object.values(v.scores) as number[][]).every(c => c.length === v.frames.t.length), "Each frame needs its scores.");
export type FaceInput = z.output<typeof FACE_INPUT>;

/** Why the colour was left out; why no pulse was read from the face. */
export type ColourWhy = "dim" | "coloured" | "uneven" | "backlight" | "few" | "none";
export type FacePulseWhy = "short" | "timing" | "movement" | "weak";
/**
 * What the face check worked out. A poor check keeps no figures. Resting expression: the tracker's scores x 100,
 * medians over the still, relaxed frames (brow: brow tension; mouth: jaw and mouth tension; parts: each score alone);
 * eyes_open: the eyes' opening at rest as a percentage of the eye distance. Left minus right differences as a
 * percentage of the eye distance. Colour (low confidence): the skin patches' mean a* (redness) and the mean colour
 * difference between them (evenness, CIE76; lower is more even), with the light's readings beside them. The face pulse
 * (experimental) in beats a minute, with its signal-to-noise ratio in dB, and his fingertip pulse within 15 minutes.
 * still: a diary photo is kept on the PC (never its name or place here). look: what Claude saw in the photo
 * (face-look.ts), kept so the same photo is never asked about again; look_why: why there is no look (yet).
 * measured_words: the measured part's sentences, said smaller below the photo's reading.
 */
export type FaceValues = {
  brow?: number; mouth?: number; eyes_open?: number;
  parts?: { brow_down: number; brow_raise: number; squint: number; jaw_open: number; press: number; frown: number; lip_pull: number };
  eye_diff?: number; brow_diff?: number; mouth_diff?: number; symmetry_why?: "turned";
  redness?: number; evenness?: number; colour_why?: ColourWhy;
  light?: { luma: number; uneven: number; backlight: number; cast: number };
  pulse?: number; pulse_snr?: number; pulse_why?: FacePulseWhy;
  finger_pulse?: number; finger_minutes?: number; pulse_diff?: number;
  seconds?: number; frames?: number; fps?: number; rest_seconds?: number; level_seconds?: number; pauses?: number;
  still?: boolean; why?: string;
  look?: FaceLook; look_why?: LookWhy; measured_words?: string;
};
export const FACE_FIGURES = ["brow", "mouth", "eyes_open", "eye_diff", "brow_diff", "mouth_diff", "redness", "evenness", "pulse"] as const;
export type FaceFigure = (typeof FACE_FIGURES)[number];
/** His normal for each face figure: the 28 local days ending today, ready with readings on at least 7. */
export type FaceNormal = { ready: boolean; days: number; needed: number; figures: Record<FaceFigure, FigureNormal> };
/** The face diary: every check with a photo, newest first (dates only; the photo comes from its own route). */
export type FaceDiary = { entries: { id: string; taken_at: string; local_day: string; words: string }[]; zone: string; stays: string };
export type FaceScreen = { last: BodyCheck | null; history: BodyCheck[]; normal: FaceNormal; normal_words: string; look: LookSetting };
