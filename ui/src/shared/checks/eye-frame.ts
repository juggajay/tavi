// The eye check's reading of one frame on the phone, from the face tracker's 478 points (MediaPipe's face mesh with
// irises; x and y run 0 to 1 across the picture, z is depth on about the same scale as x) and, for the whites, the
// frame's own pixels. Pure arithmetic: nothing here keeps or sends a picture.
//
// Which points, and why:
// - Each eye's opening ratio (the eye aspect ratio of Soukupova and Cech, 2016): the mean gap between three pairs of
//   lid points over the middle of the eye, over the distance between its corners. Right eye (his right, on the left
//   of an unmirrored picture): corners 33 and 133, lid pairs 160/144, 159/145, 158/153. Left eye: corners 263 and 362,
//   pairs 385/380, 386/374, 387/373. These are the mesh's lid points facing each other a quarter, a half and three
//   quarters of the way along the lid, the middle pair added to the usual two so one jittery point moves it less.
// - Each eye's outline (the mesh's 16-point eye contours) bounds the white; the iris is a circle on 468 (right) or 473
//   (left) through its four edge points 469-472 or 474-477.
// - The face's width runs between 234 and 454 (the face's outline at the cheekbones); its turn (yaw) is how far one of
//   those is behind the other, its tilt (pitch) how far the chin (152) is in front of or behind the top of the
//   forehead (10).
// - The skin for the colour reference: the cheeks (50, 280) and the middle of the forehead (151).

export type Point = { x: number; y: number; z: number };
export type EyePoints = { corners: [number, number]; lids: [number, number][]; ring: number[]; iris: number; edge: number[] };
export const RIGHT_EYE: EyePoints = { corners: [33, 133], lids: [[160, 144], [159, 145], [158, 153]], ring: [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246], iris: 468, edge: [469, 470, 471, 472] };
export const LEFT_EYE: EyePoints = { corners: [263, 362], lids: [[385, 380], [386, 374], [387, 373]], ring: [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466], iris: 473, edge: [474, 475, 476, 477] };
export const FACE = { sides: [234, 454] as const, top: 10, chin: 152, cheeks: [50, 280] as const, forehead: 151 };

const px = (p: Point, w: number, h: number) => ({ x: p.x * w, y: p.y * h });
const gap = (a: Point, b: Point, w: number, h: number) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);

/** The eye's opening ratio in the picture's own pixels (so a picture's shape does not change it). */
export function openingRatio(points: Point[], eye: EyePoints, w: number, h: number) {
  const width = gap(points[eye.corners[0]], points[eye.corners[1]], w, h);
  if (!(width > 0)) return 0;
  return eye.lids.reduce((s, [a, b]) => s + gap(points[a], points[b], w, h), 0) / eye.lids.length / width;
}
/** The face's width as a share of the picture's width. */
export const faceSize = (points: Point[], w: number, h: number) => gap(points[FACE.sides[0]], points[FACE.sides[1]], w, h) / w;
/** The head's turn and tilt in degrees (0 and 0 when facing the camera). */
export function headTurn(points: Point[], w: number, h: number) {
  const [r, l] = [points[FACE.sides[0]], points[FACE.sides[1]]], top = points[FACE.top], chin = points[FACE.chin];
  const yaw = Math.atan2((l.z - r.z) * w, Math.hypot((l.x - r.x) * w, (l.y - r.y) * h)) * 180 / Math.PI;
  const pitch = Math.atan2((chin.z - top.z) * w, Math.hypot((chin.x - top.x) * w, (chin.y - top.y) * h)) * 180 / Math.PI;
  return { yaw, pitch };
}
/** The face's box in pixels, from its outline at the sides, the forehead and the chin. */
export function faceBox(points: Point[], w: number, h: number) {
  const list = [FACE.sides[0], FACE.sides[1], FACE.top, FACE.chin].map(i => px(points[i], w, h));
  return { x0: Math.min(...list.map(p => p.x)), x1: Math.max(...list.map(p => p.x)), y0: Math.min(...list.map(p => p.y)), y1: Math.max(...list.map(p => p.y)) };
}
/** An iris's width in pixels: the mean of its two diameters. */
export function irisWidth(points: Point[], eye: EyePoints, w: number, h: number) {
  const [a, b, c, d] = eye.edge.map(i => points[i]);
  return (gap(a, c, w, h) + gap(b, d, w, h)) / 2;
}

/* ---------- colour ---------- */
const linear = (c: number) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const f = (t: number) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
/** sRGB (0 to 255) to CIELAB under D65. */
export function lab(r: number, g: number, b: number): [number, number, number] {
  const R = linear(r), G = linear(g), B = linear(b);
  const x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047, y = 0.2126729 * R + 0.7151522 * G + 0.0721750 * B, z = (0.0193339 * R + 0.1191920 * G + 0.9503041 * B) / 1.08883;
  const fx = f(x), fy = f(y), fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
export type Pixels = { data: Uint8ClampedArray | number[]; width: number; height: number; left: number; top: number };
/**
 * A pool of pixels' colours, each with its brightness: the brightest 5% (glints) and the darkest 10% (lashes, shadow)
 * are dropped, and the median of L*, a* and b* each is taken from the rest.
 */
export function medianLab(pool: readonly [number, number, number][]) {
  const kept = [...pool].sort((p, q) => p[0] - q[0]);
  const rest = kept.slice(Math.floor(kept.length * 0.1), kept.length - Math.floor(kept.length * 0.05));
  const mid = (k: number) => { const v = rest.map(p => p[k]).sort((a, b) => a - b), h = v.length >> 1; return v.length % 2 ? v[h] : (v[h - 1] + v[h]) / 2; };
  return rest.length ? { L: round(mid(0)), a: round(mid(1)), b: round(mid(2)), n: rest.length } : { L: 0, a: 0, b: 0, n: 0 };
}
const round = (n: number) => Math.round(n * 100) / 100;
/** Distance from a point to a segment. */
function toSegment(x: number, y: number, a: { x: number; y: number }, b: { x: number; y: number }) {
  const dx = b.x - a.x, dy = b.y - a.y, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len)) : 0;
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}
function inside(x: number, y: number, poly: { x: number; y: number }[]) {
  let yes = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    if ((poly[i].y > y) !== (poly[j].y > y) && x < (poly[j].x - poly[i].x) * (y - poly[i].y) / (poly[j].y - poly[i].y) + poly[i].x) yes = !yes;
  }
  return yes;
}
/** The box (in whole pixels) to read for an eye's white. */
export function eyeArea(points: Point[], eye: EyePoints, w: number, h: number) {
  const ring = eye.ring.map(i => px(points[i], w, h));
  const x0 = Math.max(0, Math.floor(Math.min(...ring.map(p => p.x)))), y0 = Math.max(0, Math.floor(Math.min(...ring.map(p => p.y))));
  const x1 = Math.min(w, Math.ceil(Math.max(...ring.map(p => p.x)))), y1 = Math.min(h, Math.ceil(Math.max(...ring.map(p => p.y))));
  return { left: x0, top: y0, width: Math.max(0, x1 - x0), height: Math.max(0, y1 - y0) };
}
/**
 * The white of one eye in one frame: the pixels inside the eye's outline, at least a margin in from its edge (6% of
 * the eye's width, at least a pixel: lids and lashes left out), and outside the iris's circle grown by the same margin
 * (its rim left out). Each pixel's colour in CIELAB.
 */
export function whitePixels(img: Pixels, points: Point[], eye: EyePoints, w: number, h: number): [number, number, number][] {
  const ring = eye.ring.map(i => px(points[i], w, h)), centre = px(points[eye.iris], w, h);
  const width = gap(points[eye.corners[0]], points[eye.corners[1]], w, h), margin = Math.max(1, 0.06 * width);
  const radius = eye.edge.reduce((s, i) => s + gap(points[i], points[eye.iris], w, h), 0) / eye.edge.length + margin;
  const out: [number, number, number][] = [];
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const X = img.left + x + 0.5, Y = img.top + y + 0.5;
    if (Math.hypot(X - centre.x, Y - centre.y) < radius || !inside(X, Y, ring)) continue;
    let near = Infinity;
    for (let i = 0; i < ring.length; i++) near = Math.min(near, toSegment(X, Y, ring[i], ring[(i + 1) % ring.length]));
    if (near < margin) continue;
    const k = (y * img.width + x) * 4;
    out.push(lab(img.data[k], img.data[k + 1], img.data[k + 2]));
  }
  return out;
}
/** The skin patches' boxes: squares a twelfth of the face's width on each cheek and the middle of the forehead. */
export function skinAreas(points: Point[], w: number, h: number) {
  const side = Math.max(2, Math.round(faceSize(points, w, h) * w / 12));
  return [FACE.cheeks[0], FACE.cheeks[1], FACE.forehead].map(i => {
    const c = px(points[i], w, h);
    const left = Math.max(0, Math.min(w - side, Math.round(c.x - side / 2))), top = Math.max(0, Math.min(h - side, Math.round(c.y - side / 2)));
    return { left, top, width: side, height: side };
  });
}
export function allPixels(img: Pixels): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let k = 0; k < img.data.length; k += 4) out.push(lab(img.data[k], img.data[k + 1], img.data[k + 2]));
  return out;
}
/** Mean brightness (0 to 255) of a box of a small picture, and of its left and right halves. */
export function brightness(img: Pixels, box: { x0: number; x1: number; y0: number; y1: number }) {
  let left = 0, right = 0, nl = 0, nr = 0;
  const mid = (box.x0 + box.x1) / 2;
  for (let y = Math.max(0, Math.floor(box.y0)); y < Math.min(img.height, Math.ceil(box.y1)); y++) for (let x = Math.max(0, Math.floor(box.x0)); x < Math.min(img.width, Math.ceil(box.x1)); x++) {
    const k = (y * img.width + x) * 4, v = 0.299 * img.data[k] + 0.587 * img.data[k + 1] + 0.114 * img.data[k + 2];
    if (x + 0.5 < mid) { left += v; nl++; } else { right += v; nr++; }
  }
  const l = nl ? left / nl : 0, r = nr ? right / nr : 0;
  return { mean: nl + nr ? (left + right) / (nl + nr) : 0, left: l, right: r };
}
