// Made-up face check recordings for the tests and the notes: what the phone would send for a drawn face (a few dozen
// points placed in 3D, turned, tilted and rolled, then seen by a made-up camera), at a chosen frame rate and timing,
// with noise on the points, made-up expression scores, and the skin patches' colour carrying a made-up pulse (or none),
// with chosen spells of smiling, talking, blinking, swaying or the face lost. The phone's own arithmetic
// (ui/src/shared/checks/face-frame.ts) turns each frame's points into the numbers sent. Numbers only: never a face from
// a photo, and the "diary photo" is a few bytes shaped like a JPEG.
import { random } from "./body-eyes-synth.js";
import { FACE_INPUT, SCORE_COLUMNS, type FaceInput } from "../../src/body/face-shape.js";
import { FACE_STILL } from "../../src/body/face-words.js";
import { FACE as MESH, LEFT_EYE, RIGHT_EYE, type Point } from "../../ui/src/shared/checks/eye-frame.js";
import { BROWS, MOUTH, faceReading } from "../../ui/src/shared/checks/face-frame.js";

type V = [number, number, number];
/** The made-up camera's picture: portrait, as a phone's front camera gives it. */
export const W = 480, H = 640;
/** The drawn face at rest, in eye distances from the point between the eyes (x to the picture's right, y down, z away). */
const EYE_GAP = 0.078, BROW = 0.42, MOUTH_DROP = 1.1;
export type Offsets = { eye?: number; brow?: number; mouth?: number };
/** Each place on the face at rest; open: each eye's opening (share of the eye distance); offsets: left minus right. */
export function drawnFace(o: { open?: [number, number]; brow?: [number, number]; mouth?: [number, number] } = {}): Map<number, V> {
  const p = new Map<number, V>();
  const [openR, openL] = o.open ?? [2 * 0.9 * EYE_GAP, 2 * 0.9 * EYE_GAP], [browR, browL] = o.brow ?? [0, 0], [dropR, dropL] = o.mouth ?? [0, 0];
  const eye = (e: typeof RIGHT_EYE, side: -1 | 1, opening: number) => {
    p.set(e.corners[0], [side * 0.72, 0, 0.1]); p.set(e.corners[1], [side * 0.28, 0, 0.05]);
    const g = opening / (2 * 0.9);
    e.lids.forEach(([up, down], k) => {
      const x = side * (k === 1 ? 0.5 : side === -1 ? [0.61, 0.5, 0.39][k] : [0.39, 0.5, 0.61][k]), shape = k === 1 ? 1 : 0.85;
      p.set(up, [x, -g * shape, 0.05]); p.set(down, [x, g * shape, 0.05]);
    });
  };
  eye(RIGHT_EYE, -1, openR); eye(LEFT_EYE, 1, openL);
  BROWS.right.forEach((i, k) => p.set(i, [-0.95 + k * 0.18, -(BROW + browR), 0]));
  BROWS.left.forEach((i, k) => p.set(i, [0.95 - k * 0.18, -(BROW + browL), 0]));
  p.set(MOUTH.right, [-0.4, MOUTH_DROP + dropR, 0.2]); p.set(MOUTH.left, [0.4, MOUTH_DROP + dropL, 0.2]);
  p.set(MESH.sides[0], [-1.2, 0.25, 0.9]); p.set(MESH.sides[1], [1.2, 0.25, 0.9]);
  p.set(MESH.top, [0, -1.55, 0.35]); p.set(MESH.chin, [0, 2.05, 0.35]);
  p.set(MESH.cheeks[0], [-0.62, 0.6, 0.15]); p.set(MESH.cheeks[1], [0.62, 0.6, 0.15]); p.set(MESH.forehead, [0, -0.95, 0.2]);
  return p;
}
/** The drawn face turned (yaw), tilted (pitch) and rolled, in degrees, then seen by the camera: 478 points 0 to 1. */
export function seen(face: Map<number, V>, pose: { yaw: number; pitch: number; roll: number }, place: { x: number; y: number; size: number }, noise: () => number): Point[] {
  const rad = Math.PI / 180, [cy, sy] = [Math.cos(pose.yaw * rad), Math.sin(pose.yaw * rad)], [cp, sp] = [Math.cos(pose.pitch * rad), Math.sin(pose.pitch * rad)], [cr, sr] = [Math.cos(pose.roll * rad), Math.sin(pose.roll * rad)];
  const s = place.size * W;
  const turn = ([x, y, z]: V): V => {
    const x1 = x * cy + z * sy, z1 = -x * sy + z * cy;
    const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
    return [x1 * cr - y2 * sr, x1 * sr + y2 * cr, z2];
  };
  const out: Point[] = Array.from({ length: 478 }, () => ({ x: place.x, y: place.y * W / H, z: 0 }));
  for (const [i, v] of face) {
    const [x, y, z] = turn(v);
    out[i] = { x: (place.x * W + s * x + noise()) / W, y: (place.y * W + s * y + noise()) / H, z: (s * z + noise()) / W };
  }
  return out;
}

type Span = [number, number];
const inside = (t: number, spans: readonly Span[] = []) => spans.some(([a, b]) => t >= a && t < b);
export type FacePlan = {
  fps?: number; seconds?: number; seed?: number;
  /** ms of normal noise on each frame time; share of frames the camera drops. */
  jitter?: number; drop?: number;
  /** The made-up pulse in beats a minute (null: none), its strength (share of the green's level) and the colour noise (0 to 255 levels). */
  pulse?: number | null; amp?: number; noise?: number;
  /** Pixels of noise on each point. */
  wobble?: number;
  yaw?: number; pitch?: number; roll?: number;
  /** The head swaying side to side: eye distances and how often (Hz), and the shading it brings. */
  sway?: { amp: number; hz: number };
  offsets?: Offsets; open?: number;
  smile?: Span[]; talk?: Span[]; lost?: Span[]; blinkEvery?: number;
  /** The tracker's scores at rest (0 to 1), by column. */
  rest?: Partial<Record<(typeof SCORE_COLUMNS)[number], number>>;
  size?: number; skin?: V; dark?: number;
  light?: FaceInput["light"]; colour?: FaceInput["colour"] | null; still?: boolean; pauses?: number;
};
export const REST: Record<(typeof SCORE_COLUMNS)[number], number> = {
  brow_down_r: 0.08, brow_down_l: 0.07, brow_inner_up: 0.06, brow_outer_up_r: 0.03, brow_outer_up_l: 0.03, squint_r: 0.15, squint_l: 0.14,
  blink_r: 0.05, blink_l: 0.05, jaw_open: 0.03, press_r: 0.1, press_l: 0.11, frown_r: 0.04, frown_l: 0.05, smile_r: 0.02, smile_l: 0.02,
};
export const LIGHT: FaceInput["light"] = { luma: 150, uneven: 0.08, backlight: 0.9, grey: { L: 55, a: 3, b: 6 } };
export const COLOUR: NonNullable<FaceInput["colour"]> = {
  forehead: { L: 62, a: 13, b: 17, n: 600 }, cheek_r: { L: 60, a: 16, b: 16, n: 500 }, cheek_l: { L: 61, a: 15.5, b: 16.5, n: 500 }, frames: 5,
};
/** A few bytes shaped like a JPEG of this size (the start, a JFIF header, a frame header, filler, the end). */
export const jpeg = (w: number, h: number) => Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
  Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]),
  Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9]),
]);

/** What the phone would send for the plan. */
export function faceRecord(plan: FacePlan = {}): FaceInput {
  const rng = random(plan.seed ?? 1), fps = plan.fps ?? 30, seconds = plan.seconds ?? 30, step = 1000 / fps;
  const off = plan.offsets ?? {}, open = plan.open ?? 0.14;
  const face = drawnFace({ open: [open - (off.eye ?? 0) / 2, open + (off.eye ?? 0) / 2], brow: [-(off.brow ?? 0) / 2, (off.brow ?? 0) / 2], mouth: [(off.mouth ?? 0) / 2, -(off.mouth ?? 0) / 2] });
  const shut = drawnFace({ open: [0.012, 0.012], brow: [-(off.brow ?? 0) / 2, (off.brow ?? 0) / 2], mouth: [(off.mouth ?? 0) / 2, -(off.mouth ?? 0) / 2] });
  const rest = { ...REST, ...plan.rest }, skin = plan.skin ?? [190, 140, 120];
  const frames: Record<string, number[]> = { t: [], face: [], size: [], x: [], y: [], yaw: [], pitch: [], roll: [], light: [], open_r: [], open_l: [], brow_r: [], brow_l: [], mouth_r: [], mouth_l: [], r: [], g: [], b: [] };
  const scores: Record<string, number[]> = Object.fromEntries(SCORE_COLUMNS.map(k => [k, []]));
  const bpm = plan.pulse === undefined ? 66 : plan.pulse, amp = plan.amp ?? 0.004, noise = plan.noise ?? 0.35, wobble = plan.wobble ?? 0.4;
  // The direction a pulse moves the colours (Wang et al.'s standardised skin-tone pulse direction, roughly).
  const pv = [0.33, 0.77, 0.53], phase2 = rng.next() * 2 * Math.PI;
  let beat = 0, last = 0;
  for (let k = 0; k * step <= seconds * 1000; k++) {
    if (plan.drop && rng.next() < plan.drop) continue;
    const t = Math.max(last, k * step + (plan.jitter ? rng.normal(plan.jitter) : 0) + 1000);
    last = t;
    const s = (t - 1000) / 1000;
    frames.t.push(Math.round(t * 10) / 10);
    if (inside(t - 1000, plan.lost)) {
      for (const key of Object.keys(frames)) if (key !== "t") frames[key].push(0);
      for (const key of SCORE_COLUMNS) scores[key].push(0);
      continue;
    }
    const blinking = plan.blinkEvery ? ((t - 1000) % plan.blinkEvery) < 180 : false;
    const swayAt = plan.sway ? plan.sway.amp * Math.sin(2 * Math.PI * plan.sway.hz * s) : 0;
    const pose = { yaw: (plan.yaw ?? 0) + (plan.sway ? 12 * plan.sway.amp * Math.sin(2 * Math.PI * plan.sway.hz * s) : 0) + rng.normal(0.3), pitch: (plan.pitch ?? 0) + rng.normal(0.3), roll: (plan.roll ?? 0) + rng.normal(0.2) };
    const points = seen(blinking ? shut : face, pose, { x: 0.5 + swayAt * (plan.size ?? 0.13), y: 0.55, size: plan.size ?? 0.13 }, () => rng.normal(wobble));
    const read = faceReading(points, W, H);
    frames.face.push(1);
    for (const key of ["size", "x", "y", "yaw", "pitch", "roll", "open_r", "open_l", "brow_r", "brow_l", "mouth_r", "mouth_l"] as const) frames[key].push(Math.round(read[key] * 1e4) / 1e4);
    // The skin patches' colour: the light's slow drift, the made-up pulse, the sway's shading, and camera noise.
    beat += bpm ? (bpm / 60) * (1 + 0.02 * Math.sin(2 * Math.PI * 0.05 * s)) * (step / 1000) : 0;
    const pulse = bpm ? Math.sin(2 * Math.PI * beat) + 0.25 * Math.sin(4 * Math.PI * beat + phase2) : 0;
    const drift = 1 + 0.01 * Math.sin(2 * Math.PI * 0.07 * s), shade = plan.sway ? 1 + 0.03 * Math.sin(2 * Math.PI * plan.sway.hz * s) : 1;
    const rgb = skin.map((c, i) => Math.max(0, Math.min(255, c * (plan.dark ?? 1) * drift * shade * (1 + amp * pv[i] / pv[1] * pulse) * (i === 0 && plan.sway ? 1 + 0.006 * Math.sin(2 * Math.PI * plan.sway.hz * s) : 1) + rng.normal(noise))));
    frames.r.push(Math.round(rgb[0] * 1000) / 1000); frames.g.push(Math.round(rgb[1] * 1000) / 1000); frames.b.push(Math.round(rgb[2] * 1000) / 1000);
    frames.light.push(Math.round(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]));
    const smiling = inside(t - 1000, plan.smile), talking = inside(t - 1000, plan.talk);
    for (const key of SCORE_COLUMNS) {
      let v = rest[key] + rng.normal(0.01);
      if (smiling && (key === "smile_r" || key === "smile_l")) v = 0.7 + rng.normal(0.03);
      if (smiling && (key === "squint_r" || key === "squint_l")) v = 0.45;
      if (smiling && (key === "press_r" || key === "press_l" || key === "frown_r" || key === "frown_l")) v = 0.01;
      if (talking && key === "jaw_open") v = 0.05 + 0.25 * (1 + Math.sin(2 * Math.PI * 4 * s)) / 2;
      if (blinking && (key === "blink_r" || key === "blink_l")) v = 0.9;
      scores[key].push(Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000);
    }
  }
  const still = plan.still ? { w: FACE_STILL.w, h: FACE_STILL.h, jpeg: jpeg(FACE_STILL.w, FACE_STILL.h).toString("base64") } : undefined;
  return FACE_INPUT.parse({
    kind: "face", frames, scores, light: plan.light ?? LIGHT, ...(plan.colour === null ? {} : { colour: plan.colour ?? COLOUR }),
    ...(still ? { still } : {}), pauses: plan.pauses ?? 0, device: "Made-up phone",
  });
}
