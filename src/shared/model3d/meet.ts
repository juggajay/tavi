// Where picked parts meet (the desktop's project space: a box pulled round a corner, or parts added with Shift-click).
// From the parts' real solids (build.ts): which pairs touch, their faces lying on each other within a millimetre, or run
// into each other; the contact patches, how big they are and which face of each part it is (its end, an edge or a face);
// the point they meet at; and the joint the model already has there: what is cut (the drawings' own joint finder,
// drawing/joints.ts, with the recipe that made it and the joint its design records), else a butt joint with nothing cut.
// Pure: the app works it out for the card and the mark on the model, and the gateway again from the saved item for the bot.
import type { ModelDesign, ModelPayload, Vec3 } from "../protocol.js";
import { type BuiltModel, type BuiltPart, buildPart, polysBox } from "./build.js";
import { type Box3, type V3, boxCentre, boxSize, boxUnion, boxesOverlap, cross, dist, dot, emptyBox, grow, norm } from "./math.js";
import { type Poly, intersect, volumeOf } from "./csg.js";
import { pieceOfPart, spotOn } from "./spot.js";
import { analyseParts, type PartInfo } from "../drawing/parts.js";
import { applyDesign, axisOf, drawAxis, findAllJoints, type JointInst } from "../drawing/joints.js";

/** Faces this close (or overlapping by this little) touch. */
export const MEET_MM = 1;
/** More parts than this picked together are a group of parts, not one joint (box a smaller area). */
export const JOINT_MAX = 24;

export type FaceName = "end" | "edge" | "face" | "side";
/** A contact patch: on part `part`'s face (an index into Meet.ids), its outward way, its corners in the model's mm. */
export type Patch = { part: number; n: V3; pts: V3[] };
/** A half-space, n·x >= w: the part of the model inside the box he drew (as put together). */
export type Half = { n: V3; w: number };
export type JointThere = {
  /** Plain words for the card: "Butt joint, nothing cut", "Haunched mortise and tenon". */
  words: string;
  /** The joint finder's kind ("butt", "mortise and tenon"...), or "overlap" for parts running into each other uncut. */
  kind: string;
  /** Something is cut in either part for it. */
  cut: boolean;
  /** The part let into the other (an index into Meet.ids), when it is a cut joint. */
  host?: number;
  /** What the model's design or its recipe records for these parts, in its own words, and whose it was. */
  recorded?: string;
  by?: "owner" | "assistant";
  /** How it is held, as the drawings say it ("2 / M12 x 90 BOLTS", "GLUED"). */
  held?: string;
};
export type Touch = {
  /** The two parts (indices into Meet.ids). */
  a: number;
  b: number;
  /** faces: faces lying on each other (within MEET_MM); into: one runs into the other. */
  how: "faces" | "into";
  /** mm² of faces in contact. */
  area: number;
  /** How far apart the faces are (0 on each other; up to MEET_MM; less than 0 a little into each other). */
  gap: number;
  /** faces: the contact's two sizes across (largest first); into: the overlap's three sizes (largest first). */
  size: number[];
  /** faces: which face of a and of b the main contact is. */
  faces?: [FaceName, FaceName];
  /** into: whose end runs into the other (0 a's, 1 b's), or null when they only cross; and how far. */
  end?: 0 | 1 | null;
  depth?: number;
  /** Where: the contact (or the overlap), whole; and the part of it inside the box he drew (null: none of it). */
  region: Box3;
  shown: Box3 | null;
  /** The contact patches inside the box he drew (for the mark on the model); an overlap is its region. */
  patches: Patch[];
  joint: JointThere;
  /**
   * Whether this contact is at the meeting point: in the main place, and (inside the box he drew) reaching the point's
   * region. A stud further along that also ends on the plate touches it away from the joint, not in it.
   */
  here: boolean;
};
export type Meet = {
  ids: string[];
  touches: Touch[];
  /** The picked parts in the joint (indices into ids): those with a contact at the meeting point. */
  joint: number[];
  /** Picked parts that touch none of the others (indices into ids). */
  loose: number[];
  /** How many separate places the picked parts meet in. */
  places: number;
  /** Where they meet (the main place): the middle of its contact inside the box he drew, in the model's mm. */
  at: V3 | null;
  region: Box3 | null;
};

const r1 = (v: number) => Math.round(v * 10) / 10;
const sentence = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

/* ---------------- the faces that lie on each other ---------------- */

type P2 = [number, number];
function basis(n: V3): [V3, V3] {
  const u = norm(Math.abs(n[0]) < 0.9 ? cross(n, [1, 0, 0]) : cross(n, [0, 1, 0]));
  return [u, cross(n, u)];
}
const area2d = (p: P2[]) => {
  let a = 0;
  for (let i = 0; i < p.length; i++) a += p[i][0] * p[(i + 1) % p.length][1] - p[(i + 1) % p.length][0] * p[i][1];
  return a / 2;
};
/** A convex polygon clipped by another (both anticlockwise): Sutherland-Hodgman, as the joint finder does it. */
function clipConvex(subject: P2[], clip: P2[]): P2[] {
  let out = subject;
  for (let i = 0; i < clip.length && out.length; i++) {
    const a = clip[i],
      b = clip[(i + 1) % clip.length];
    const side = (p: P2) => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const p = inp[k],
        q = inp[(k + 1) % inp.length];
      const sp = side(p),
        sq = side(q);
      if (sp >= -1e-9) out.push(p);
      if (sp >= -1e-9 !== sq >= -1e-9) {
        const t = sp / (sp - sq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    }
  }
  return out;
}
const polyBox = (p: Poly) => {
  const b = emptyBox();
  for (const v of p.v) grow(b, v);
  return b;
};

type Contact = { n: V3; pts: V3[]; area: number; gap: number };
/**
 * Where a's faces lie on b's within tol: each face of a facing a face of b (opposite ways), their planes no more than
 * tol apart, clipped to each other in a's plane. Unlike the drawings' contactOf (faces exactly on each other), a gap
 * of up to tol counts: a model drawn 0.5 mm apart still meets.
 */
export function contactsOf(a: Poly[], b: Poly[], tol = MEET_MM): Contact[] {
  const out: Contact[] = [];
  const bBoxes = b.map(polyBox);
  for (const p of a) {
    const pb = polyBox(p);
    let sp: P2[] | null = null;
    let uv: [V3, V3] | null = null;
    for (let k = 0; k < b.length; k++) {
      const q = b[k];
      if (dot(p.p.n, q.p.n) > -0.9999) continue;
      // q's plane beyond p's along p's outward way: they are that far apart (less than 0: a little into each other)
      const gap = -(p.p.w + q.p.w);
      if (Math.abs(gap) > tol + 1e-6) continue;
      if (!boxesOverlap(pb, bBoxes[k], -(tol + 1e-6))) continue;
      uv ??= basis(p.p.n);
      const [u, v] = uv;
      const P = (x: V3): P2 => [dot(x, u), dot(x, v)];
      if (!sp) {
        sp = p.v.map(P);
        if (area2d(sp) < 0) sp.reverse();
      }
      let sq = q.v.map(P);
      if (area2d(sq) < 0) sq = sq.reverse();
      const o = clipConvex(sp, sq);
      if (o.length < 3) continue;
      const ar = area2d(o);
      if (ar < 1e-3) continue;
      const n = p.p.n,
        w = p.p.w;
      out.push({ n, area: ar, gap, pts: o.map(([x, y]): V3 => [u[0] * x + v[0] * y + n[0] * w, u[1] * x + v[1] * y + n[1] * w, u[2] * x + v[2] * y + n[2] * w]) });
    }
  }
  return out;
}

/** Which face of a part a way out of it is: its end (along its length), its broad face, an edge, or a side (slanted, round). */
export function faceOf(p: PartInfo, n: V3): FaceName {
  if (p.round) return "side";
  const along = (a: number) => Math.abs(dot(n, drawAxis(p, a)));
  if (along(0) > 0.99) return p.L > Math.max(p.T, p.W) + 0.5 ? "end" : "face";
  // (a square section has four faces, no edges)
  if (along(1) > 0.99) return "face";
  if (along(2) > 0.99) return Math.abs(p.T - p.W) < 0.5 ? "face" : "edge";
  return "side";
}

/** A polygon cut by half-spaces (n·x >= w kept). */
function clipBy(pts: V3[], halves: Half[]): V3[] {
  let out = pts;
  for (const h of halves) {
    const inp = out;
    out = [];
    for (let k = 0; k < inp.length; k++) {
      const p = inp[k],
        q = inp[(k + 1) % inp.length];
      const dp = dot(h.n, p) - h.w,
        dq = dot(h.n, q) - h.w;
      if (dp >= 0) out.push(p);
      if (dp >= 0 !== dq >= 0) {
        const t = dp / (dp - dq);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t]);
      }
    }
    if (out.length < 3) return [];
  }
  return out;
}
const boxOf = (pts: V3[], b = emptyBox()) => {
  for (const p of pts) grow(b, p);
  return b;
};
/** A box's six faces as polygons, for cutting it by the box he drew. */
function boxFaces(b: Box3): V3[][] {
  const c = (i: number, j: number, k: number): V3 => [i ? b.max[0] : b.min[0], j ? b.max[1] : b.min[1], k ? b.max[2] : b.min[2]];
  return [
    [c(0, 0, 0), c(0, 1, 0), c(0, 1, 1), c(0, 0, 1)],
    [c(1, 0, 0), c(1, 1, 0), c(1, 1, 1), c(1, 0, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 0, 1), c(0, 0, 1)],
    [c(0, 1, 0), c(1, 1, 0), c(1, 1, 1), c(0, 1, 1)],
    [c(0, 0, 0), c(1, 0, 0), c(1, 1, 0), c(0, 1, 0)],
    [c(0, 0, 1), c(1, 0, 1), c(1, 1, 1), c(0, 1, 1)],
  ];
}

type Found = Omit<Touch, "a" | "b" | "joint" | "here">;
/** How two parts meet, or null when they don't: faces within tol, or running into each other by more than tol. */
function touchOf(A: BuiltPart, B: BuiltPart, ia: PartInfo, ib: PartInfo, tol: number, focus?: Half[]): Found | null {
  if (!A.polys.length || !B.polys.length || !boxesOverlap(A.bbox, B.bbox, -(tol + 1e-6))) return null;
  let into: Box3 | null = null;
  if (boxesOverlap(A.bbox, B.bbox, tol)) {
    const both = intersect(A.polys, B.polys);
    if (volumeOf(both) > 1) {
      const ob = polysBox(both);
      if (boxSize(ob).every((s) => s > tol)) into = ob;
    }
  }
  const cs = contactsOf(A.polys, B.polys, tol);
  const area = cs.reduce((t, c) => t + c.area, 0);
  if (!into && area < 0.5) return null;
  if (into) {
    const s = boxSize(into);
    // whose end it is: the overlap reaches that part's end along its length, and stops short of its other end
    const endIn = (P: BuiltPart, info: PartInfo) => {
      const k = axisOf(drawAxis(info, 0));
      if (k < 0) return null;
      const atEnd = Math.abs(into!.min[k] - P.bbox.min[k]) < 0.05 || Math.abs(into!.max[k] - P.bbox.max[k]) < 0.05;
      return atEnd && s[k] < P.bbox.max[k] - P.bbox.min[k] - 0.5 ? s[k] : null;
    };
    const da = endIn(A, ia),
      db = endIn(B, ib);
    const end = da !== null && db === null ? 0 : db !== null && da === null ? 1 : null;
    const shown = focus ? boxFaces(into).map((f) => clipBy(f, focus)).filter((f) => f.length).reduce<Box3 | null>((b, f) => boxOf(f, b ?? emptyBox()), null) : into;
    return { how: "into", area, gap: 0, size: [...s].sort((x, y) => y - x).map(r1), end, ...(end !== null ? { depth: r1(end === 0 ? da! : db!) } : {}), region: into, shown, patches: [] };
  }
  // the main contact: the way the most face area lies; its size across, and which face of each part
  const byWay = new Map<string, Contact[]>();
  for (const c of cs) {
    const k = c.n.map((x) => Math.round(x * 1000)).join(",");
    byWay.set(k, [...(byWay.get(k) ?? []), c]);
  }
  const main = [...byWay.values()].sort((x, y) => y.reduce((t, c) => t + c.area, 0) - x.reduce((t, c) => t + c.area, 0))[0];
  const n = main[0].n,
    [u, v] = basis(n);
  const us = main.flatMap((c) => c.pts.map((p) => dot(p, u))),
    vs = main.flatMap((c) => c.pts.map((p) => dot(p, v)));
  const size = [Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)].sort((x, y) => y - x).map(r1);
  const region = boxOf(cs.flatMap((c) => c.pts));
  const patches = cs.map((c) => ({ part: 0, n: c.n, pts: focus ? clipBy(c.pts, focus) : c.pts })).filter((p) => p.pts.length >= 3);
  const shown = patches.length ? boxOf(patches.flatMap((p) => p.pts)) : null;
  const gap = r1(main.reduce((t, c) => t + c.gap * c.area, 0) / main.reduce((t, c) => t + c.area, 0));
  return { how: "faces", area: r1(area), gap: Math.abs(gap) < 0.05 ? 0 : gap, size, faces: [faceOf(ia, n), faceOf(ib, [-n[0], -n[1], -n[2]])], region, shown, patches };
}

/* ---------------- what the model records there ---------------- */

const wordsOf = (s: string) =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.replace(/(?<=[A-Z]{3})(ES|S)$/, ""));
/** The design's record for a joint between these two parts (named by their names or ids, as joints.ts reads them). */
export function recordOf(design: ModelDesign | undefined, a: { id: string; name: string }, b: { id: string; name: string }) {
  const has = (want: string, p: { id: string; name: string }) => [p.name, p.id].some((n) => wordsOf(want).every((w) => wordsOf(n).includes(w)));
  return design?.joints?.find((d) => d.parts.length >= 2 && d.parts.every((w) => has(w, a) || has(w, b)) && d.parts.some((w) => has(w, a)) && d.parts.some((w) => has(w, b)));
}

function jointThere(t: Found, inst: JointInst | undefined, by: "owner" | "assistant" | undefined, rec: ReturnType<typeof recordOf>): JointThere {
  const recorded = rec ? (rec.name ?? rec.kind) : undefined;
  const whose = rec?.by ?? by;
  const extra = { ...(recorded ? { recorded } : {}), ...(whose ? { by: whose } : {}) };
  const cut = !!inst && [...inst.feats.values()].some((f) => f.length > 0);
  if (inst && cut && inst.kind !== "butt") {
    const words = inst.kind === "unnamed" ? sentence(inst.what ?? "cut") : sentence(inst.name);
    return { words, kind: inst.kind, cut, host: inst.host, ...(inst.fixNote ? { held: inst.fixNote } : {}), ...extra };
  }
  if (inst && inst.fixings.length) return { words: `${sentence(inst.name)}, nothing cut`, kind: inst.kind, cut: false, ...(inst.fixNote ? { held: inst.fixNote } : {}), ...extra };
  if (t.how === "into") return { words: recorded ? `Recorded as ${recorded.toLowerCase()}; nothing is cut, the two run into each other` : "Nothing cut: the two run into each other", kind: "overlap", cut: false, ...extra };
  return { words: recorded ? `Butt joint, nothing cut (recorded as ${recorded.toLowerCase()})` : "Butt joint, nothing cut", kind: "butt", cut: false, ...extra };
}

/* ---------------- the whole pick ---------------- */

/**
 * Where these parts meet. built: the model as already built (the app's viewer has it); without it only the picked
 * parts are built. focus: the box he drew, as half-spaces in the model's mm put together: the meeting point and the
 * mark are worked out from the contact inside it (two plates lying on each other along a whole wall meet at the corner
 * he boxed, not half way along). point: where the app found they meet (the gateway has no box): when it is on their
 * contact (within 2 mm), the joint is worked out there rather than at the biggest place. More than JOINT_MAX parts:
 * nothing is worked out (every part loose).
 */
export function meetOf(payload: ModelPayload, ids: string[], built?: BuiltModel, focus?: Half[], point?: Vec3): Meet {
  const index = new Map(payload.parts.map((p, i) => [p.id, i]));
  const at = [...new Set(ids)].map((id) => index.get(id)).filter((n): n is number => n !== undefined);
  const list = at.map((i) => payload.parts[i]);
  const out: Meet = { ids: list.map((p) => p.id), touches: [], joint: [], loose: list.map((_, i) => i), places: 0, at: null, region: null };
  if (list.length < 2 || list.length > JOINT_MAX) return out;
  const parts = at.map((i) => built?.parts[i] ?? buildPart(payload.parts[i]));
  const sub: ModelPayload = { ...payload, parts: list, dims: undefined, arrangement: undefined };
  const all = parts.reduce((b, p) => (p.polys.length ? boxUnion(b, p.bbox) : b), emptyBox());
  const subBuilt: BuiltModel = { parts, bbox: all, bboxApart: all, ms: 0 };
  const { parts: infos, marks } = analyseParts(sub, subBuilt);
  const found: (Found & { a: number; b: number })[] = [];
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      const t = touchOf(parts[i], parts[j], infos[i], infos[j], MEET_MM, focus);
      if (t) found.push({ ...t, a: i, b: j, patches: t.patches.map((p) => ({ ...p, part: i })) });
    }
  if (!found.length) return out;
  // the joint there: what is cut, the recipe, the design's record (the drawings' own finder, on the picked parts alone)
  const js = findAllJoints(sub, subBuilt, infos, marks);
  applyDesign(js, sub.design, sub, infos);
  const instOf = (a: number, b: number) => js.insts.find((j) => (j.host === a && j.guests.includes(b)) || (j.host === b && j.guests.includes(a))) ?? js.insts.find((j) => j.parts.includes(a) && j.parts.includes(b));
  out.touches = found.map((t) => {
    const inst = instOf(t.a, t.b);
    const by = inst ? js.types[inst.type]?.by : undefined;
    return { ...t, joint: jointThere(t, inst, sub.design ? by : undefined, recordOf(sub.design, list[t.a], list[t.b])), here: false };
  });
  // the places: parts joined by touches; the main one has the most parts (then the most contact)
  const group = list.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
  for (const t of out.touches) group[find(t.a)] = find(t.b);
  const touched = new Set(out.touches.flatMap((t) => [t.a, t.b]));
  out.loose = list.map((_, i) => i).filter((i) => !touched.has(i));
  const roots = [...new Set([...touched].map(find))];
  out.places = roots.length;
  const size = (r: number) => [[...touched].filter((i) => find(i) === r).length, out.touches.filter((t) => find(t.a) === r).reduce((s, t) => s + t.area + (t.how === "into" ? 1e6 : 0), 0)];
  // (the app's point, when it is on their contact: the place there, else the biggest)
  const on = point ? out.touches.filter((t) => boxGap(t.region, point) <= 2) : [];
  const pointed = on.length ? new Set(on.map((t) => find(t.a))) : null;
  const mainRoot = roots.filter((r) => !pointed || pointed.has(r)).sort((x, y) => size(y)[0] - size(x)[0] || size(y)[1] - size(x)[1])[0];
  const mine = out.touches.filter((t) => find(t.a) === mainRoot);
  // a joint is where members end on each other: those say where it is (two plates lying on each other all along a wall,
  // or two studs side by side, only run through it); only the part of them inside the box he drew; and where most of
  // the parts come together (a stud near the corner that also ends on the plate is beside the joint, not in it)
  const ends = mine.filter(endsHere);
  const pool = ends.some((t) => !focus || t.shown) ? ends : mine;
  const boxes = pool.map((t) => ({ t, b: focus ? t.shown : t.region })).filter((x): x is { t: Touch; b: Box3 } => !!x.b);
  const use = boxes.length ? boxes : pool.map((t) => ({ t, b: t.region }));
  const reach = Math.max(150, 1.5 * Math.max(...use.map((x) => Math.max(...boxSize(x.b)))));
  let best: typeof use = [],
    score = -Infinity;
  for (const x of use) {
    const c = boxCentre(x.b),
      near = use.filter((y) => dist(boxCentre(y.b), c) <= reach);
    // (around the contact nearest the app's point, when there is one)
    const s = pointed && point ? -boxGap(x.b, point) : new Set(near.flatMap((y) => [y.t.a, y.t.b])).size * 1e9 + near.reduce((t, y) => t + y.t.area, 0);
    if (s > score) (score = s), (best = near);
  }
  out.region = best.map((x) => x.b).reduce((b, r) => boxUnion(b, r));
  out.at = boxCentre(out.region).map(r1) as V3;
  // the parts in the joint: those where members end there, and those with a contact within a member's thickness of
  // it (the part of it inside the box he drew, as the point was found): the second of two top plates lying on the
  // first is in it, a stud further along ending on the plate is not
  const inBest = new Set(best.map((x) => x.t)),
    g = Math.max(...best.flatMap((x) => [infos[x.t.a].T, infos[x.t.b].T])) + MEET_MM,
    near = { min: out.region.min.map((v) => v - g) as V3, max: out.region.max.map((v) => v + g) as V3 },
    shownUsed = !!focus && boxes.length > 0;
  for (const t of out.touches) {
    const b = shownUsed ? t.shown : t.region;
    t.here = inBest.has(t) || (find(t.a) === mainRoot && !!b && boxesOverlap(b, near, -1e-6));
  }
  out.joint = [...new Set(out.touches.filter((t) => t.here).flatMap((t) => [t.a, t.b]))].sort((x, y) => x - y);
  return out;
}
/** How far a point is outside a box (0 inside it or on it). */
const boxGap = (b: Box3, p: Vec3) => Math.hypot(...[0, 1, 2].map((k) => Math.max(0, b.min[k] - p[k], p[k] - b.max[k])));
/** Where a member ends on another (its end on a face, or its end run into it): what makes a joint, not a run along. */
export const endsHere = (t: Touch) => (t.how === "into" ? t.end !== null && t.end !== undefined : !!t.faces?.includes("end"));

/** Whether a point is where these parts meet (within 2 mm of their contact), for a meeting point the app sent. */
export function onMeet(meet: Meet, p: Vec3): boolean {
  return meet.touches.some((t) => [0, 1, 2].every((k) => p[k] >= t.region.min[k] - 2 && p[k] <= t.region.max[k] + 2));
}

/* ---------------- in his terms ---------------- */

/** Each picked part's name, with its piece when the same name is picked in more than one piece: "Top plate (W1)". */
export function partLabels(payload: ModelPayload, ids: string[]): string[] {
  const byId = new Map(payload.parts.map((p) => [p.id, p]));
  const pieceOf = (id: string) => pieceOfPart(payload, id)?.piece.name;
  const pieces = new Map<string, Set<string | undefined>>();
  for (const id of ids) {
    const name = byId.get(id)?.name ?? "Part";
    pieces.set(name, (pieces.get(name) ?? new Set()).add(pieceOf(id)));
  }
  return ids.map((id) => {
    const name = byId.get(id)?.name ?? "Part",
      pc = pieceOf(id);
    return pieces.get(name)!.size > 1 && pc ? `${name} (${pc})` : name;
  });
}

/** Where a meeting point is in each piece it touches: along it from its start, across, up, and whether that is an end. */
export type MeetPlace = { piece: string; along: number; across: number; up: number; length: number; end: "start" | "end" | null };
export function placesOf(payload: ModelPayload, ids: string[], at: Vec3): MeetPlace[] {
  const seen = new Map<string, MeetPlace>();
  for (const id of ids) {
    const found = pieceOfPart(payload, id);
    if (!found || seen.has(found.piece.name)) continue;
    const s = spotOn(payload, id, at),
      L = found.piece.size[0],
      reach = found.piece.size[1] + 60;
    seen.set(found.piece.name, { piece: found.piece.name, along: s.along, across: s.across, up: s.up, length: L, end: s.along <= reach ? "start" : s.along >= L - reach ? "end" : null });
  }
  return [...seen.values()];
}

/** Lower case for a name inside a sentence ("Top plate" → "top plate"; "MDF panel" stays). */
export const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
/** A label for more than one, its piece kept after it: "Top plate (W1)" → "Top plates (W1)"; "Lintel D01" stays. */
export function plural(label: string, n = 2) {
  const m = /^(.*?)( \([^)]*\))?$/.exec(label)!;
  const name = m[1],
    tag = m[2] ?? "";
  if (n === 1 || !/[a-z]$/.test(name)) return label;
  return `${/(s|x|ch|sh)$/.test(name) ? `${name}es` : `${name}s`}${tag}`;
}
const FACE_WORDS: Record<FaceName, string> = { end: "end", edge: "edge", face: "face", side: "side" };
/**
 * How two parts touch, in words: "90 x 45 face to face"; "the end of the stud against the face of the top plate (W1),
 * 90 x 45"; "the end of the rail runs 30 into the stile"; with how far apart when they don't quite touch.
 */
export function touchWords(t: Touch, labels: string[]): string {
  const name = (i: number) => lower(labels[i]);
  const mmw = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));
  if (t.how === "into") {
    if (t.end === null || t.end === undefined) return `the ${name(t.a)} and the ${name(t.b)} run into each other, ${t.size.map(mmw).join(" x ")}`;
    const [g, h] = t.end === 0 ? [t.a, t.b] : [t.b, t.a];
    return `the end of the ${name(g)} runs ${mmw(t.depth ?? 0)} into the ${name(h)}`;
  }
  const [fa, fb] = t.faces ?? ["face", "face"];
  const size = t.size.map(mmw).join(" x ");
  const apart = t.gap > 0 ? `, ${mmw(t.gap)} apart` : "";
  if (fa === "face" && fb === "face") return `${labels[t.a] === labels[t.b] ? `two ${lower(plural(labels[t.a]))}` : `the ${name(t.a)} and the ${name(t.b)}`} face to face, ${size}${apart}`;
  // the part whose end (or edge) it is goes first: "the end of the rail against the face of the stile"
  const swap = fb === "end" && fa !== "end";
  const [x, fx, y, fy] = swap ? [t.b, fb, t.a, fa] : [t.a, fa, t.b, fb];
  return `the ${FACE_WORDS[fx]} of the ${name(x)} against the ${FACE_WORDS[fy]} of the ${name(y)}, ${size}${apart}`;
}
