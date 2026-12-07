// A made-up body for the body scan's tests: a simple body of known size (stacked elliptical sections for the legs apart,
// hips, waist, chest, shoulders and neck, an ellipsoid head, arms held out as capsules), standing on a floor in front of
// a wall, turning about a vertical axis in steps with a little sway and breathing, seen by a still camera 2.2 m away.
// Depth frames are cast ray by ray at 192 x 256 or 576 x 768 (portrait), with noise, quantisation, soft edges (a pixel
// on an edge is the mixture of what it covers, then blurred a little the way a phone fills its sparse laser points) and
// holes. Every width, depth, girth and height is known exactly. Never a picture of a person.
import type { Scan, ScanFrame, Vec3 } from "../../src/body/scan/shape.js";

/* ---------- the body (heights in metres above the floor; a = half width, b = half depth) ---------- */
type Key = { h: number; a: number; b: number; z?: number };
export type Body = {
  torso: Key[]; leg: (Key & { c: number })[]; crotch: number;
  head: { y: number; ax: number; ay: number; az: number; z: number };
  arms: { sx: number; sy: number; angle: number; parts: { len: number; r: number }[] };
  breath: number;
};
/** The default made-up man, 1.78 m tall. scale changes his size (all lengths). */
export function makeBody(o: { scale?: number; waist?: number; breath?: number; armAngle?: number } = {}): Body {
  const k = o.scale ?? 1, w = o.waist ?? 1;
  const torso: Key[] = [
    { h: 0.80, a: 0.175, b: 0.115 }, { h: 0.90, a: 0.186, b: 0.125 }, { h: 1.06, a: 0.150 * w, b: 0.112 * w },
    { h: 1.24, a: 0.163, b: 0.122 }, { h: 1.32, a: 0.166, b: 0.121 }, { h: 1.42, a: 0.180, b: 0.118 },
    { h: 1.47, a: 0.125, b: 0.095 }, { h: 1.51, a: 0.064, b: 0.062 }, { h: 1.56, a: 0.058, b: 0.060 }, { h: 1.62, a: 0.060, b: 0.062 },
  ];
  const leg = [
    { h: 0.0, a: 0.040, b: 0.110, c: 0.150, z: -0.04 }, { h: 0.07, a: 0.036, b: 0.045, c: 0.148 }, { h: 0.33, a: 0.058, b: 0.062, c: 0.135 },
    { h: 0.47, a: 0.052, b: 0.056, c: 0.125 }, { h: 0.72, a: 0.085, b: 0.090, c: 0.095 }, { h: 0.80, a: 0.0875, b: 0.095, c: 0.0875 },
  ];
  const s = (x: Key) => ({ ...x, h: x.h * k, a: x.a * k, b: x.b * k, ...(x.z === undefined ? {} : { z: x.z * k }) });
  return {
    torso: torso.map(s), leg: leg.map(l => ({ ...s(l), c: l.c * k })), crotch: 0.80 * k,
    head: { y: 1.665 * k, ax: 0.074 * k, ay: 0.115 * k, az: 0.095 * k, z: 0.005 * k },
    arms: { sx: 0.185 * k, sy: 1.415 * k, angle: (o.armAngle ?? 40) * Math.PI / 180, parts: [{ len: 0.29 * k, r: 0.047 * k }, { len: 0.26 * k, r: 0.037 * k }, { len: 0.17 * k, r: 0.030 * k }] },
    breath: o.breath ?? 0.008,
  };
}
const smooth = (t: number) => t * t * (3 - 2 * t);
/** A stack's section at height h: smooth between its keys (flat at each key, so a key is a true widest or narrowest). */
function section(keys: readonly Key[], h: number): { a: number; b: number; z: number } {
  if (h <= keys[0].h) return { a: keys[0].a, b: keys[0].b, z: keys[0].z ?? 0 };
  for (let i = 1; i < keys.length; i++) if (h <= keys[i].h) {
    const p = keys[i - 1], q = keys[i], s = smooth((h - p.h) / (q.h - p.h));
    return { a: p.a + (q.a - p.a) * s, b: p.b + (q.b - p.b) * s, z: (p.z ?? 0) + ((q.z ?? 0) - (p.z ?? 0)) * s };
  }
  const l = keys[keys.length - 1];
  return { a: l.a, b: l.b, z: l.z ?? 0 };
}
function legSection(body: Body, h: number) {
  const s = section(body.leg, h);
  let c = body.leg[0].c;
  // the legs' middles move in straight lines, so the gap between the thighs closes in a V at the crotch, as a body's does
  for (let i = 1; i < body.leg.length; i++) if (h <= body.leg[i].h) { const p = body.leg[i - 1], q = body.leg[i]; c = p.c + (q.c - p.c) * ((h - p.h) / (q.h - p.h)); break; } else c = body.leg[i].c;
  return { ...s, c };
}
/** Breathing: the trunk swells and settles by a fraction, most at the chest and waist, none at the hips or neck. */
const breathAt = (body: Body, h: number, t: number) => {
  const lo = body.torso[1].h, hi = body.torso[5].h;
  if (h <= lo || h >= hi) return 1;
  return 1 + body.breath * Math.sin(Math.PI * (h - lo) / (hi - lo)) * Math.sin(2 * Math.PI * t / 4.3);
};
const perimeter = (a: number, b: number) => { const h = ((a - b) / (a + b)) ** 2; return Math.PI * (a + b) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h))); };

/** The convex hull's perimeter of points (x, z): a tape round them. */
export function hullPerimeter(pts: [number, number][]) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const crossz = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower: [number, number][] = [], upper: [number, number][] = [];
  for (const q of p) { while (lower.length >= 2 && crossz(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (const q of [...p].reverse()) { while (upper.length >= 2 && crossz(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  const hull = [...lower.slice(0, -1), ...upper.slice(0, -1)];
  let s = 0; for (let i = 0; i < hull.length; i++) { const a = hull[i], b = hull[(i + 1) % hull.length]; s += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  return s;
}
/** What is true of the body, still and breathing out halfway (the mean shape). Widths, depths and girths in cm. The
 * trunk's section near the top includes the head where its ellipsoid reaches lower than the neck's top. */
export function truth(body: Body) {
  const torsoTop = body.torso[body.torso.length - 1].h;
  const torso = (h: number) => {
    const s = section(body.torso, h), hd = body.head, k2 = 1 - ((h - hd.y) / hd.ay) ** 2;
    if (k2 <= 0 || h > torsoTop) return { width: 200 * s.a, depth: 200 * s.b, girth: 100 * perimeter(s.a, s.b), area: 1e4 * Math.PI * s.a * s.b };
    const k = Math.sqrt(k2), pts: [number, number][] = [];
    for (let i = 0; i < 720; i++) { const t = i * Math.PI / 360; pts.push([s.a * Math.cos(t), s.z + s.b * Math.sin(t)], [hd.ax * k * Math.cos(t), hd.z + hd.az * k * Math.sin(t)]); }
    const xs = pts.map(q => q[0]), zs = pts.map(q => q[1]);
    return { width: 100 * (Math.max(...xs) - Math.min(...xs)), depth: 100 * (Math.max(...zs) - Math.min(...zs)), girth: 100 * hullPerimeter(pts), area: 1e4 * Math.PI * Math.max(s.a * s.b, hd.ax * hd.az * k2) };
  };
  const leg = (h: number) => { const s = legSection(body, h); return { width: 200 * s.a, depth: 200 * s.b, girth: 100 * perimeter(s.a, s.b), centre: s.c }; };
  return {
    height: 100 * (body.head.y + body.head.ay), crotch: 100 * body.crotch, torsoTop: 100 * torsoTop,
    torso, leg,
    /** Front widths at a height (cm): the trunk alone, or both legs apart below the crotch. */
    front: (hCm: number) => hCm / 100 >= body.crotch ? torso(hCm / 100).width : leg(hCm / 100).width,
    side: (hCm: number) => hCm / 100 >= body.crotch ? torso(hCm / 100).depth : leg(hCm / 100).depth,
    girth: (hCm: number) => hCm / 100 >= body.crotch ? torso(hCm / 100).girth : leg(hCm / 100).girth,
    hips: 100 * body.torso[1].h, waist: 100 * body.torso[2].h, neck: 100 * body.torso[8].h,
  };
}

/* ---------- the turn ---------- */
export type Motion = { seconds: number; fps: number; still: number; steps: number; stepMove: number; stepError: number[]; sway: number; legLag: number; turnDirection: 1 | -1; total: number };
export function motion(o: Partial<Motion> = {}): Motion {
  return { seconds: 32, fps: 5, still: 2, steps: 8, stepMove: 0.8, stepError: [1.5, -2, 2.5, -1, 2, -2.5, 1, 0], sway: 0.008, legLag: 6, turnDirection: 1, total: 360, ...o };
}
/** The body's turn (degrees) and its sway (metres, lateral and forward) at time t. */
export function poseAt(m: Motion, t: number, seed = 0) {
  const turning = m.seconds - 2 * m.still, stepS = turning / m.steps;
  let angle = 0, leg = 0;
  const into = t - m.still;
  if (into > 0) {
    const n = Math.min(m.steps, Math.floor(into / stepS)), inStep = into - n * stepS;
    const err = (i: number) => i <= 0 ? 0 : i >= m.steps ? 0 : m.stepError[(i - 1) % m.stepError.length];
    const at = (i: number) => i * m.total / m.steps + err(i);
    if (n >= m.steps) angle = m.total;
    else {
      const s = inStep < m.stepMove ? smooth(inStep / m.stepMove) : 1;
      angle = at(n) + (at(n + 1) - at(n)) * s;
      leg = inStep < m.stepMove ? m.legLag * Math.sin(Math.PI * inStep / m.stepMove) : 0;
    }
  }
  const sx = m.sway * Math.sin(2 * Math.PI * t / 5.1 + seed), sz = m.sway * 0.6 * Math.sin(2 * Math.PI * t / 6.7 + 1.3 + seed);
  const wobble = 0.8 * Math.sin(2 * Math.PI * t / 3.7 + seed * 2);
  return { angle: m.turnDirection * (angle + wobble), leg: m.turnDirection * leg, sx, sz, phase: t < m.still || t > m.seconds - m.still ? "still" as const : "turn" as const };
}

/* ---------- the camera and the room ---------- */
export type Camera = { width: number; height: number; fx: number; fy: number; cx: number; cy: number; y: number; pitch: number; roll: number; distance: number; wall: number };
export function camera(res: "256x192" | "576x768", o: Partial<Camera> = {}): Camera {
  const [width, height, f] = res === "256x192" ? [192, 256, 212] : [576, 768, 636];
  return { width, height, fx: f, fy: f, cx: (width - 1) / 2 + 0.3, cy: (height - 1) / 2 - 0.4, y: 1.0, pitch: 1.5, roll: 0.6, distance: 2.2, wall: 3.6, ...o };
}
function axes(c: Camera) {
  const p = c.pitch * Math.PI / 180, r = c.roll * Math.PI / 180;
  const f: Vec3 = [0, -Math.sin(p), Math.cos(p)], d0: Vec3 = [0, -Math.cos(p), -Math.sin(p)], r0: Vec3 = [1, 0, 0];
  const right: Vec3 = [r0[0] * Math.cos(r) + d0[0] * Math.sin(r), r0[1] * Math.cos(r) + d0[1] * Math.sin(r), r0[2] * Math.cos(r) + d0[2] * Math.sin(r)];
  const down: Vec3 = [d0[0] * Math.cos(r) - r0[0] * Math.sin(r), d0[1] * Math.cos(r) - r0[1] * Math.sin(r), d0[2] * Math.cos(r) - r0[2] * Math.sin(r)];
  return { f, right, down };
}
/** Gravity as the phone would report it, in the camera frame (x right, y down, z forward). */
export function gravityOf(c: Camera): Vec3 { const { f, right, down } = axes(c); return [-right[1], -down[1], -f[1]]; }

/* ---------- casting one ray ---------- */
const MISS = Infinity;
/** Entry t of a 2D ray (ox + t dx, oz + t dz) into an ellipse centred (cx, cz), half axes a (x) and b (z). */
function ellipseHit(ox: number, oz: number, dx: number, dz: number, cx: number, cz: number, a: number, b: number) {
  const px = (ox - cx) / a, pz = (oz - cz) / b, qx = dx / a, qz = dz / b;
  const A = qx * qx + qz * qz, B = 2 * (px * qx + pz * qz), C = px * px + pz * pz - 1;
  const D = B * B - 4 * A * C;
  if (D < 0 || A === 0) return MISS;
  const t = (-B - Math.sqrt(D)) / (2 * A);
  return t > 0 ? t : MISS;
}
/** A ray against a stack of sections between h0 and h1: settle on the height where the ray meets its own section. */
function stackHit(o: Vec3, d: Vec3, h0: number, h1: number, at: (h: number) => { a: number; b: number; cx: number; cz: number }) {
  const hd = d[0] * d[0] + d[2] * d[2];
  let t = -(o[0] * d[0] + o[2] * d[2]) / hd; // closest approach to the axis
  const tries = [t];
  let best = MISS;
  for (const start of tries) {
    t = start;
    for (let k = 0; k < 6; k++) {
      const y = Math.min(h1, Math.max(h0, o[1] + t * d[1]));
      const s = at(y);
      const n = ellipseHit(o[0], o[2], d[0], d[2], s.cx, s.cz, s.a, s.b);
      if (n === MISS) { t = MISS; break; }
      if (Math.abs(n - t) < 1e-6) { t = n; break; }
      t = n;
    }
    if (t !== MISS) { const y = o[1] + t * d[1]; if (y >= h0 - 1e-4 && y <= h1 + 1e-4) best = Math.min(best, t); }
  }
  return best;
}
function sphereHit(o: Vec3, d: Vec3, c: Vec3, r: number) {
  const ox = o[0] - c[0], oy = o[1] - c[1], oz = o[2] - c[2];
  const A = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], B = 2 * (ox * d[0] + oy * d[1] + oz * d[2]), C = ox * ox + oy * oy + oz * oz - r * r;
  const D = B * B - 4 * A * C; if (D < 0) return MISS;
  const t = (-B - Math.sqrt(D)) / (2 * A); return t > 0 ? t : MISS;
}
function capsuleHit(o: Vec3, d: Vec3, p: Vec3, q: Vec3, r: number) {
  // the cylinder between p and q, then the two end spheres
  const ax: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]], len = Math.hypot(...ax), u: Vec3 = [ax[0] / len, ax[1] / len, ax[2] / len];
  const op: Vec3 = [o[0] - p[0], o[1] - p[1], o[2] - p[2]];
  const dd = d[0] * u[0] + d[1] * u[1] + d[2] * u[2], od = op[0] * u[0] + op[1] * u[1] + op[2] * u[2];
  const dp: Vec3 = [d[0] - dd * u[0], d[1] - dd * u[1], d[2] - dd * u[2]], opp: Vec3 = [op[0] - od * u[0], op[1] - od * u[1], op[2] - od * u[2]];
  const A = dp[0] ** 2 + dp[1] ** 2 + dp[2] ** 2, B = 2 * (dp[0] * opp[0] + dp[1] * opp[1] + dp[2] * opp[2]), C = opp[0] ** 2 + opp[1] ** 2 + opp[2] ** 2 - r * r;
  let best = MISS;
  const D = B * B - 4 * A * C;
  if (D >= 0 && A > 1e-12) { const t = (-B - Math.sqrt(D)) / (2 * A); const s = od + t * dd; if (t > 0 && s >= 0 && s <= len) best = t; }
  return Math.min(best, sphereHit(o, d, p, r), sphereHit(o, d, q, r));
}
function ellipsoidHit(o: Vec3, d: Vec3, c: Vec3, ax: number, ay: number, az: number) {
  const ox = (o[0] - c[0]) / ax, oy = (o[1] - c[1]) / ay, oz = (o[2] - c[2]) / az, dx = d[0] / ax, dy = d[1] / ay, dz = d[2] / az;
  const A = dx * dx + dy * dy + dz * dz, B = 2 * (ox * dx + oy * dy + oz * dz), C = ox * ox + oy * oy + oz * oz - 1;
  const D = B * B - 4 * A * C; if (D < 0) return MISS;
  const t = (-B - Math.sqrt(D)) / (2 * A); return t > 0 ? t : MISS;
}
/** The body's arm capsules (body frame), each part from joint to joint. */
function armSegments(body: Body) {
  const out: { p: Vec3; q: Vec3; r: number }[] = [];
  for (const side of [-1, 1]) {
    let p: Vec3 = [side * body.arms.sx, body.arms.sy, 0];
    const dir: Vec3 = [side * Math.sin(body.arms.angle), -Math.cos(body.arms.angle), 0];
    for (const part of body.arms.parts) { const q: Vec3 = [p[0] + dir[0] * part.len, p[1] + dir[1] * part.len, p[2] + dir[2] * part.len]; out.push({ p, q, r: part.r }); p = q; }
  }
  return out;
}

/* ---------- a frame ---------- */
export type Render = { body: Body; cam: Camera; motion: Motion; noise: number; holes: number; blur: boolean; quantise: number; seed: number; absent?: boolean; floor?: boolean; moveAt?: number };
/** A small fixed random sequence, so every run of a test is the same. */
export function rng(seed: number) { let s = (seed >>> 0) || 1; return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; }; }
const gauss = (r: () => number) => { const u = Math.max(1e-12, r()), v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };

type Frame = { A: Vec3; ct: number; st: number; cl: number; sl: number; t: number; arms: ReturnType<typeof armSegments>; armBounds: { c: Vec3; r: number }[] };
function frameOf(R: Render, pose: ReturnType<typeof poseAt>, t: number): Frame {
  const th = pose.angle * Math.PI / 180, lt = (pose.angle + pose.leg) * Math.PI / 180, arms = armSegments(R.body);
  const armBounds = [0, 3].map(k => { const p = arms[k].p, q = arms[k + 2].q; return { c: [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2] as Vec3, r: Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / 2 + 0.06 }; });
  return { A: [pose.sx, 0, R.cam.distance + pose.sz], ct: Math.cos(th), st: Math.sin(th), cl: Math.cos(lt), sl: Math.sin(lt), t, arms, armBounds };
}
/** How near a ray comes to a point (for the quick bounds). */
const passes = (o: Vec3, d: Vec3, c: Vec3, r: number) => {
  const ox = c[0] - o[0], oy = c[1] - o[1], oz = c[2] - o[2], dd = d[0] * d[0] + d[1] * d[1] + d[2] * d[2], k = (ox * d[0] + oy * d[1] + oz * d[2]) / dd;
  const x = ox - k * d[0], y = oy - k * d[1], z = oz - k * d[2];
  return x * x + y * y + z * z <= r * r;
};
const axisGap = (o: Vec3, d: Vec3) => { const hd = d[0] * d[0] + d[2] * d[2], k = -(o[0] * d[0] + o[2] * d[2]) / hd; return Math.hypot(o[0] + k * d[0], o[2] + k * d[2]); };
/** Cast one pixel's rays (s x s through the pixel) and return the covered depth and what was hit (0 room, 1 body). */
function castPixel(R: Render, ax: ReturnType<typeof axes>, F: Frame, u: number, v: number, s: number) {
  const { cam, body } = R, { A, ct, st, cl, sl, t, arms } = F;
  let depthSum = 0, bodyHits = 0, n = 0;
  for (let i = 0; i < s; i++) for (let j = 0; j < s; j++) {
    const x = (u - 0.5 + (i + 0.5) / s - cam.cx) / cam.fx, y = (v - 0.5 + (j + 0.5) / s - cam.cy) / cam.fy;
    const d: Vec3 = [ax.right[0] * x + ax.down[0] * y + ax.f[0], ax.right[1] * x + ax.down[1] * y + ax.f[1], ax.right[2] * x + ax.down[2] * y + ax.f[2]];
    const o: Vec3 = [0, cam.y, 0];
    // the room: the floor (y = 0) and the wall (z = wall)
    let tRoom = MISS;
    if (d[1] < 0 && R.floor !== false) tRoom = Math.min(tRoom, -o[1] / d[1]);
    if (d[2] > 0) tRoom = Math.min(tRoom, (cam.wall - o[2]) / d[2]);
    // the body, in its own frame: subtract the axis and sway, turn back by the angle
    const rel: Vec3 = [o[0] - A[0], o[1], o[2] - A[2]];
    const ob: Vec3 = [ct * rel[0] - st * rel[2], rel[1], st * rel[0] + ct * rel[2]], db: Vec3 = [ct * d[0] - st * d[2], d[1], st * d[0] + ct * d[2]];
    const ol: Vec3 = [cl * rel[0] - sl * rel[2], rel[1], sl * rel[0] + cl * rel[2]], dl: Vec3 = [cl * d[0] - sl * d[2], d[1], sl * d[0] + cl * d[2]];
    let tb = MISS;
    if (R.absent) { /* an empty room */ } else if (axisGap(ob, db) < 0.26) tb = stackHit(ob, db, body.crotch, body.torso[body.torso.length - 1].h, h => { const sec = section(body.torso, h), k = breathAt(body, h, t); return { a: sec.a * k, b: sec.b * k, cx: 0, cz: sec.z }; });
    if (!R.absent && axisGap(ol, dl) < 0.34) for (const side of [-1, 1]) tb = Math.min(tb, stackHit(ol, dl, 0, body.crotch, h => { const sec = legSection(body, h); return { a: sec.a, b: sec.b, cx: side * sec.c, cz: sec.z }; }));
    if (!R.absent && passes(ob, db, [0, body.head.y, body.head.z], 0.13)) tb = Math.min(tb, ellipsoidHit(ob, db, [0, body.head.y, body.head.z], body.head.ax, body.head.ay, body.head.az));
    for (let k = 0; k < arms.length; k++) if (!R.absent && passes(ob, db, F.armBounds[k < 3 ? 0 : 1].c, F.armBounds[k < 3 ? 0 : 1].r)) tb = Math.min(tb, capsuleHit(ob, db, arms[k].p, arms[k].q, arms[k].r));
    const hit = Math.min(tRoom, tb);
    if (hit === MISS) continue;
    depthSum += hit; n++; // the ray's t is camera z, since d's forward part is 1
    if (tb <= tRoom) bodyHits++;
  }
  return { depth: n ? depthSum / n : 0, cover: n ? bodyHits / n : 0 };
}

/** Render one frame's depth (metres, row by row, 0 for a hole). */
export function renderFrame(R0: Render, t: number) {
  // the camera knocked part way through (moveAt): 6 cm higher and tipped 2 degrees
  const R = R0.moveAt !== undefined && t >= R0.moveAt ? { ...R0, cam: { ...R0.cam, y: R0.cam.y + 0.06, pitch: R0.cam.pitch + 2 } } : R0;
  const { cam } = R, ax = axes(cam), pose = poseAt(R.motion, t, R.seed), F = frameOf(R, pose, t);
  const W = cam.width, H = cam.height, out = new Float32Array(W * H), cover = new Float32Array(W * H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) { const p = castPixel(R, ax, F, u, v, 1); out[v * W + u] = p.depth; cover[v * W + u] = p.cover; }
  // Edges: where a pixel and a neighbour differ a lot, cast 4 x 4 rays through it and keep their mean (a mixed pixel).
  const edge = new Uint8Array(W * H);
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    const i = v * W + u, d = out[i];
    for (const [du, dv] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) { const x = u + du, y = v + dv; if (x < 0 || y < 0 || x >= W || y >= H) continue; if (Math.abs(out[y * W + x] - d) > 0.03 || cover[y * W + x] !== cover[i]) { edge[i] = 1; break; } }
  }
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) if (edge[v * W + u]) { const p = castPixel(R, ax, F, u, v, 4); out[v * W + u] = p.depth; }
  let img = out;
  if (R.blur) {
    // The phone fills between sparse laser points: a small blur, only across depth steps (flat surfaces stay sharp).
    img = new Float32Array(out);
    for (let v = 1; v < H - 1; v++) for (let u = 1; u < W - 1; u++) {
      const i = v * W + u;
      let near = false;
      for (const j of [i - 1, i + 1, i - W, i + W]) if (Math.abs(out[j] - out[i]) > 0.05) near = true;
      if (!near) continue;
      img[i] = (2 * out[i] + out[i - 1] + out[i + 1] + out[i - W] + out[i + W]) / 6;
    }
  }
  const r = rng(R.seed * 7919 + Math.round(t * 1000) + 17);
  for (let i = 0; i < W * H; i++) {
    if (img[i] <= 0) continue;
    if (r() < R.holes) { img[i] = 0; continue; }
    let d = img[i] + gauss(r) * R.noise * (0.6 + 0.2 * img[i]);
    if (R.quantise > 0) d = Math.round(d / R.quantise) * R.quantise;
    img[i] = d;
  }
  return { depth: img, pose };
}

export type SynthOptions = { res?: "256x192" | "576x768"; body?: Body; motion?: Partial<Motion>; camera?: Partial<Camera>; noise?: number; holes?: number; blur?: boolean; quantise?: number; seed?: number; gravity?: boolean; phases?: boolean; fps?: number; absent?: boolean; floor?: boolean; moveAt?: number };
/** A whole made-up scan in the contract's internal shape; frames are cast once, when first read, and kept. */
export function synthScan(o: SynthOptions = {}): Scan & { truth: ReturnType<typeof truth>; poses: ReturnType<typeof poseAt>[]; body: Body; cam: Camera } {
  const res = o.res ?? "256x192", body = o.body ?? makeBody(), cam = camera(res, o.camera), m = motion({ ...o.motion, ...(o.fps ? { fps: o.fps } : {}) });
  const R: Render = { body, cam, motion: m, noise: o.noise ?? (res === "256x192" ? 0.006 : 0.008), holes: o.holes ?? 0.01, blur: o.blur ?? res === "256x192", quantise: o.quantise ?? (res === "576x768" ? 0.001 : 0), seed: o.seed ?? 1, absent: o.absent, floor: o.floor, moveAt: o.moveAt };
  const n = Math.round(m.seconds * m.fps) + 1, frames: ScanFrame[] = [], poses: ReturnType<typeof poseAt>[] = [];
  for (let i = 0; i < n; i++) {
    const t = i / m.fps, pose = poseAt(m, t, R.seed);
    let cached: Float32Array | null = null;
    poses.push(pose);
    frames.push({ i, t, depth: () => (cached ??= renderFrame(R, t).depth), conf: null, colour: null, phase: o.phases === false ? null : pose.phase });
  }
  return {
    source: "synthetic", device: "Made-up camera", captured_at: null, width: cam.width, height: cam.height,
    intrinsics: { fx: cam.fx, fy: cam.fy, cx: cam.cx, cy: cam.cy }, gravity: o.gravity === false ? null : gravityOf(cam),
    frames, notes: [], protocol: o.phases === false ? null : { turn_started_t: m.still, turn_ended_t: m.seconds - m.still, steps: m.steps, step_s: (m.seconds - 2 * m.still) / m.steps },
    truth: truth(body), poses, body, cam,
  };
}
