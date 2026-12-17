// The face check's reading of one frame on the phone, from the face tracker's 478 points (MediaPipe's face mesh; x and
// y run 0 to 1 across the picture, z is depth on about the same scale as x) and the frame's own pixels. Pure
// arithmetic: nothing here keeps or sends a picture, and the unit tests run it on made-up faces.
//
// The face's own frame: its x axis runs from the centre of his right eye (corners 33, 133) to the centre of his left
// (263, 362), its y axis from the chin (152) to the top of the forehead (10), made square to x, and the distance between
// the eye centres is 1. Points are read in 3D (x and z in picture widths, y in picture heights, then all in pixels), so
// the head's turn, tilt and roll and the face's size in the picture drop out of what is measured in it:
// - each eye's opening: the mean 3D gap of its three facing lid pairs (eye-frame.ts), over the eye distance;
// - each brow's height: the mean height of its upper edge above the line through the eyes (his right brow 70, 63, 105,
//   66, 107; his left 300, 293, 334, 296, 336);
// - each mouth corner's height (61 his right, 291 his left): below the eyes, so negative.
// The skin patches (for the colour and the pulse): squares 0.3 eye distances across, on the middle of the forehead (151)
// and each cheek (50 his right, 280 his left), as the eye check places its skin patches.
import { FACE, LEFT_EYE, RIGHT_EYE, headTurn, type EyePoints, type Pixels, type Point } from "./eye-frame.js";
import { FACE_LIGHT, FACE_STILL } from "../../../../src/body/face-words.js";

export const BROWS = { right: [70, 63, 105, 66, 107], left: [300, 293, 334, 296, 336] } as const;
export const MOUTH = { right: 61, left: 291 } as const;
/** A skin patch's side as a share of the eye distance. */
export const PATCH = 0.3;

type V = [number, number, number];
const at3 = (p: Point, w: number, h: number): V => [p.x * w, p.y * h, p.z * w];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const times = (a: V, k: number): V => [a[0] * k, a[1] * k, a[2] * k];
const size3 = (a: V) => Math.sqrt(dot(a, a));
const mid = (a: V, b: V): V => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];

export type FaceAxes = { centre: V; ex: V; ey: V; iod: number; right: V; left: V };
/** The face's own frame, in pixels (see the top of this file). */
export function faceAxes(points: Point[], w: number, h: number): FaceAxes {
  const eye = (e: EyePoints) => mid(at3(points[e.corners[0]], w, h), at3(points[e.corners[1]], w, h));
  const right = eye(RIGHT_EYE), left = eye(LEFT_EYE), across = sub(left, right), iod = size3(across);
  const ex = iod > 0 ? times(across, 1 / iod) : [1, 0, 0] as V;
  const upward = sub(at3(points[FACE.top], w, h), at3(points[FACE.chin], w, h)), square = sub(upward, times(ex, dot(upward, ex))), tall = size3(square);
  const ey = tall > 0 ? times(square, 1 / tall) : [0, -1, 0] as V;
  return { centre: mid(right, left), ex, ey, iod, right, left };
}
/** A point in the face's own frame: across and up from between the eyes, in eye distances. */
export function inFace(a: FaceAxes, p: Point, w: number, h: number): [number, number] {
  const d = sub(at3(p, w, h), a.centre);
  return [dot(d, a.ex) / a.iod, dot(d, a.ey) / a.iod];
}
const opening = (a: FaceAxes, points: Point[], eye: EyePoints, w: number, h: number) =>
  eye.lids.reduce((s, [p, q]) => s + size3(sub(at3(points[p], w, h), at3(points[q], w, h))), 0) / eye.lids.length / a.iod;

export type FaceReading = {
  /** The eye distance as a share of the picture's width; the point between the eyes in picture widths. */
  size: number; x: number; y: number;
  /** Degrees. */
  yaw: number; pitch: number; roll: number;
  open_r: number; open_l: number; brow_r: number; brow_l: number; mouth_r: number; mouth_l: number;
};
/** One frame's numbers for the PC. */
export function faceReading(points: Point[], w: number, h: number): FaceReading {
  const a = faceAxes(points, w, h), turn = headTurn(points, w, h);
  const across = sub(a.left, a.right), roll = Math.atan2(across[1], across[0]) * 180 / Math.PI;
  const brow = (list: readonly number[]) => list.reduce((s, i) => s + inFace(a, points[i], w, h)[1], 0) / list.length;
  return {
    size: a.iod / w, x: a.centre[0] / w, y: a.centre[1] / w, yaw: turn.yaw, pitch: turn.pitch, roll,
    open_r: opening(a, points, RIGHT_EYE, w, h), open_l: opening(a, points, LEFT_EYE, w, h),
    brow_r: brow(BROWS.right), brow_l: brow(BROWS.left),
    mouth_r: inFace(a, points[MOUTH.right], w, h)[1], mouth_l: inFace(a, points[MOUTH.left], w, h)[1],
  };
}

export type Box = { left: number; top: number; width: number; height: number };
/** The three skin patches' boxes in whole pixels, kept inside the picture. */
export function facePatches(points: Point[], w: number, h: number): { forehead: Box; cheek_r: Box; cheek_l: Box } {
  const a = faceAxes(points, w, h), side = Math.max(2, Math.round(PATCH * Math.hypot(a.left[0] - a.right[0], a.left[1] - a.right[1])));
  const box = (i: number): Box => {
    const cx = points[i].x * w, cy = points[i].y * h;
    return { left: Math.max(0, Math.min(w - side, Math.round(cx - side / 2))), top: Math.max(0, Math.min(h - side, Math.round(cy - side / 2))), width: side, height: side };
  };
  return { forehead: box(FACE.forehead), cheek_r: box(FACE.cheeks[0]), cheek_l: box(FACE.cheeks[1]) };
}
/** The box that holds all of them, to read the pixels once. */
export function around(boxes: Box[]): Box {
  const left = Math.min(...boxes.map(b => b.left)), top = Math.min(...boxes.map(b => b.top));
  return { left, top, width: Math.max(...boxes.map(b => b.left + b.width)) - left, height: Math.max(...boxes.map(b => b.top + b.height)) - top };
}
/** The mean red, green and blue of the boxes' pixels, read from a picture that covers them (its left and top say where). */
export function meanColour(img: Pixels, boxes: Box[]): [number, number, number] {
  let r = 0, g = 0, b = 0, n = 0;
  for (const box of boxes) for (let y = box.top; y < box.top + box.height; y++) for (let x = box.left; x < box.left + box.width; x++) {
    const X = x - img.left, Y = y - img.top;
    if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
    const k = (Y * img.width + X) * 4;
    r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [0, 0, 0];
}
/** The pixels of one box, each as [r, g, b]. */
export function boxPixels(img: Pixels, box: Box): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let y = box.top; y < box.top + box.height; y++) for (let x = box.left; x < box.left + box.width; x++) {
    const X = x - img.left, Y = y - img.top;
    if (X < 0 || Y < 0 || X >= img.width || Y >= img.height) continue;
    const k = (Y * img.width + X) * 4;
    out.push([img.data[k], img.data[k + 1], img.data[k + 2]]);
  }
  return out;
}
export const luma = (c: readonly [number, number, number]) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];

/**
 * The light on a small picture of the whole frame and the face's box in it: the face's mean brightness, how much darker
 * its darker half is (a share of the brighter), the rest of the picture's brightness over the face's (backlight), and the
 * whole picture's mean red, green and blue (for the grey-world colour of the light).
 */
export function lightReading(img: Pixels, box: { x0: number; x1: number; y0: number; y1: number }) {
  let left = 0, right = 0, nl = 0, nr = 0, all = 0, r = 0, g = 0, b = 0;
  const midX = (box.x0 + box.x1) / 2, n = img.width * img.height;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const k = (y * img.width + x) * 4, v = 0.299 * img.data[k] + 0.587 * img.data[k + 1] + 0.114 * img.data[k + 2];
    r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2]; all += v;
    if (x + 0.5 < box.x0 || x + 0.5 > box.x1 || y + 0.5 < box.y0 || y + 0.5 > box.y1) continue;
    if (x + 0.5 < midX) { left += v; nl++; } else { right += v; nr++; }
  }
  const l = nl ? left / nl : 0, rr = nr ? right / nr : 0, face = nl + nr ? (left + right) / (nl + nr) : 0;
  const rest = n - nl - nr ? (all - left - right) / (n - nl - nr) : 0;
  return {
    luma: face, uneven: Math.max(l, rr) ? Math.abs(l - rr) / Math.max(l, rr) : 0, backlight: face > 0 ? Math.min(50, rest / face) : 50,
    mean: (n ? [r / n, g / n, b / n] : [0, 0, 0]) as [number, number, number],
  };
}
/** What is wrong with the light, the worst first; null when nothing is. grey: the picture's mean colour in CIELAB. */
export function lightProblem(l: { luma: number; uneven: number; backlight: number }, grey: { a: number; b: number }): "dim" | "backlight" | "uneven" | "coloured" | null {
  if (l.luma < FACE_LIGHT.dim) return "dim";
  if (l.backlight > FACE_LIGHT.backlight) return "backlight";
  if (l.uneven > FACE_LIGHT.uneven) return "uneven";
  if (Math.hypot(grey.a, grey.b) > FACE_LIGHT.colour) return "coloured";
  return null;
}

/**
 * Where to draw a frame so it lands on the diary photo's template: shown as in a mirror, turned and scaled so his eye
 * centres sit at the template's places (his right eye on the right). The six numbers for a canvas's setTransform.
 */
export function stillMatrix(points: Point[], w: number, h: number): [number, number, number, number, number, number] {
  const a = faceAxes(points, w, h);
  // In the mirror, a point (x, y) is at (w - x, y). As complex numbers z, the template is s z + t.
  const R = { re: w - a.right[0], im: a.right[1] }, L = { re: w - a.left[0], im: a.left[1] };
  const qR = { re: FACE_STILL.eyeX[1] * FACE_STILL.w, im: FACE_STILL.eyeY * FACE_STILL.h }, qL = { re: FACE_STILL.eyeX[0] * FACE_STILL.w, im: FACE_STILL.eyeY * FACE_STILL.h };
  const dz = { re: R.re - L.re, im: R.im - L.im }, dq = { re: qR.re - qL.re, im: qR.im - qL.im }, den = dz.re ** 2 + dz.im ** 2 || 1;
  const s = { re: (dq.re * dz.re + dq.im * dz.im) / den, im: (dq.im * dz.re - dq.re * dz.im) / den };
  const t = { re: qR.re - (s.re * R.re - s.im * R.im), im: qR.im - (s.im * R.re + s.re * R.im) };
  return [-s.re, -s.im, -s.im, s.re, s.re * w + t.re, s.im * w + t.im];
}
