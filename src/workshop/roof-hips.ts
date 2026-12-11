// The same plane/profile maker for rectilinear hips and valleys. All joint faces are real half-space cuts in the
// member's own frame. Lengths are measured from the finished solid, including compound long points.
import type { ModelPart, Solid, Vec3, RecipeValue } from "../shared/protocol.js";
import { apply, applyDir, compose, dot, invert, rotation, xf, type Xf } from "../shared/model3d/math.js";
import { buildPart } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { contactOf } from "../shared/drawing/joints.js";
import { MAX_ROOF_PARTS, ROOF_RECIPE, modelProblem } from "../store/model.js";
import { planesMeet } from "../shared/calc/roof.js";
import { MIN_CREEPER, RoofError, hipSite, type HipSite, type WallEdge, type RoofInput, type Resolved, type RoofMade, type RoofMember, type MemberKind, type MemberCutting, type OverrideResult } from "./roof-frame.js";
import { type Framed, hipTies, hipUnderpurlins } from "./roof-hip-ties.js";
import { type P2, type Plane, type Cut, type Profile, RAD, dot2, uOf, rafterProfile, heightAbovePlate, hull, overlapDepth } from "./roof-planes.js";
import { type RoofLine, type RoofEdge, type RoofSkeleton, SkeletonError, area, clip, inside, outlineError, eaveOutline, edgeOverhangs, outsideCorner, roofSkeleton, faceRuns, straightCorner } from "./roof-skeleton.js";
import { hipCover } from "./roof-hip-cover.js";
import { OutlineRefusal, squareOutline } from "./roof-angled.js";

const E = 1e-6, r1 = (v: number) => Math.round(v * 10) / 10;
const fail = (tag: string, s: string): never => { throw new RoofError(`${tag}: ${s}.`); };
const consumedBeams = new WeakSet<RoofError>();
/** Each different eave overhang with the outline edges that have it: "edges 1, 2 and 6: 450; edges 3, 4 and 5: none". */
export function eaveWords(edges: RoofEdge[], each: number[]): string {
  const by = new Map<number, number[]>();
  edges.forEach((e, i) => { if (e.kind === "eave") by.set(each[i], [...(by.get(each[i]) ?? []), i + 1]); });
  const list = (xs: number[]) => (xs.length > 1 ? `edges ${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : `edge ${xs[0]}`);
  return [...by].map(([o, xs]) => `${list(xs)}: ${o > 0 ? r1(o) : "none"}`).join("; ");
}

/** The roof's planes and faces (roofSkeleton), or, where the skeleton can't place a face, a refusal in plain words naming
 *  the edges nearest that place and what to give instead; never a raw error. */
export function skeletonOf(tag: string, ...args: Parameters<typeof roofSkeleton>): RoofSkeleton {
  try {
    return roofSkeleton(...args);
  } catch (e) {
    if (e instanceof RoofError) throw e;
    // (the skeleton's own refusals for an outline that isn't right-angled, in its words)
    if (e instanceof OutlineRefusal) return fail(tag, e.message);
    const [, edges, , plates, overhang = 0, dutch = []] = args, near = e instanceof SkeletonError ? e.edges : [];
    const eaveOnes = edges.flatMap((edge, i) => (edge.kind === "eave" ? [i] : []));
    const differ = (values: number[]) => eaveOnes.some(i => Math.abs(values[i] - values[eaveOnes[0]]) > E);
    const list = (xs: number[]) => (xs.length > 1 ? `edges ${xs.slice(0, -1).map(i => i + 1).join(", ")} and ${xs.at(-1)! + 1}` : `edge ${xs[0] + 1}`);
    const them = near.length ? list(near) : "the edges";
    const ways = [
      ...(typeof overhang !== "number" && differ(edgeOverhangs(edges, overhang)) ? [`${them} the same eave overhang as the walls beside them`] : []),
      ...(typeof plates !== "number" && differ(plates) ? [`${them} the plate height of the walls beside them`] : []),
      ...(dutch.length ? ["a different Dutch gable width"] : []),
    ];
    return fail(tag, `the roof's planes can't be worked out ${near.length ? `near ${list(near)}` : "for this outline"} as given: ${ways.length ? `give ${ways.join(", or ")}, or change the outline there` : "change the outline there"}`);
  }
}

/** Each different plate height with the outline edges at it: "edges 1, 5 and 6: 2692; edges 2, 3 and 4: 2435". */
export function heightWords(edges: RoofEdge[], plates: number[]): string {
  const by = new Map<number, number[]>();
  edges.forEach((e, i) => { if (e.kind === "eave") by.set(r1(plates[i]), [...(by.get(r1(plates[i])) ?? []), i + 1]); });
  const list = (xs: number[]) => (xs.length > 1 ? `edges ${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : `edge ${xs[0]}`);
  return [...by].sort((a, b) => b[0] - a[0]).map(([h, xs]) => `${list(xs)}: ${h}`).join("; ");
}

/** Each outline edge of a hip roof made on walls: its wall's top for its plate, its walls' names, and what he said by
 *  wall name (an eave, a gable, its own overhang or a Dutch gable). */
export function edgesOnWalls(tag: string, s: HipSite): RoofEdge[] {
  const said = new Map(Object.entries(s.walls?.edges ?? {}).map(([k, v]) => [k.trim().toLowerCase(), { k, v }]));
  const under = s.sides.flatMap(x => x.walls), words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? "");
  for (const [low, { k }] of said) if (!under.some(n => n.toLowerCase() === low)) fail(tag, `${k} isn't under an edge of the roof, so it can't take an edge's own values; the walls under its edges are ${words([...new Set(under)])}`);
  return s.sides.map((x, i) => {
    const own = x.walls.flatMap(n => said.get(n.toLowerCase()) ?? []);
    if (new Set(own.map(o => JSON.stringify(o.v))).size > 1) fail(tag, `${words(own.map(o => o.k))} are one edge (edge ${i + 1}, in one line at one plate height), so they take one eave, gable or Dutch gable: give it on one of them`);
    const v = own[0]?.v, o: Exclude<WallEdge, string> = typeof v === "string" ? { kind: v } : v ?? {};
    return { kind: o.kind ?? "eave", plate_height: x.z, wall: x.walls.join(" and "), ...(o.overhang !== undefined ? { overhang: o.overhang } : {}), ...(o.dutch_gable ? { dutch_gable: o.dutch_gable } : {}) };
  });
}

/** A hip roof made on walls, as if given by numbers: its outline, each edge's plate height and the plate width are theirs. */
function fromWalls(w: RoofInput, s: HipSite): RoofInput {
  for (const k of ["outline", "plate_height", "plate_heights", "plate_width", "low_plate_height", "high_plate_height"] as const) if (w[k] !== undefined) fail(w.tag, `it sits on the walls of ${s.arrangement}, so its ${k.replace(/_/g, " ").replace(/s$/, "")} comes from them; leave ${k} out`);
  if (new Set(s.sides.map(x => x.width)).size > 1) fail(w.tag, "the walls under its edges aren't one thickness; a hip roof bears on one plate width");
  return { ...w, outline: { points: s.points, edges: edgesOnWalls(w.tag, s) }, plate_width: s.sides[0].width };
}

export function resolveHipRoof(given: RoofInput, kind: "hip" | "hip-and-valley"): { r: Resolved; missing: string[] } {
  const site = hipSite(given);
  if (given.site && !site) fail(given.tag, "its walls were read for a gable or skillion; read them again for a hip roof with change_roof_frame walls, or give the hip roof as an outline polygon");
  const w = site ? fromWalls(given, site) : given;
  const missing: string[] = [], from: Record<string, string> = {}, assumed: string[] = [], tag = w.tag, st = w.style?.roof;
  const pick = <T>(key: string, own: T | undefined, styled: T | undefined, need?: string): T | undefined => {
    if (own !== undefined) { from[key] = "given"; return own; }
    if (styled !== undefined) { from[key] = `style ${w.style!.name}`; return styled; }
    if (need) missing.push(need);
    return undefined;
  };
  if (site) {
    from.outline = from.plates = `walls ${site.arrangement}`;
    assumed.push(`the outline is the outside of the walls of ${site.arrangement} as they stand, each corner where the two frames meet`, "each edge's plate is the top of its wall's top plate", `the plates are the walls' thickness, ${site.sides[0].width} wide`);
  }
  if (w.low_plate_height !== undefined || w.high_plate_height !== undefined || w.low_beam || w.high_beam) fail(tag, "hip roofs need one plate height");
  if (w.high_overhang !== undefined) fail(tag, "give one eave_overhang for a hip roof");
  const pitch = w.pitch;
  if (pitch === undefined) missing.push("the pitch");
  // (an outline edge may give its own plate height over the roof's one; the roof's isn't asked for when every eave does)
  const everyEdgeHeight = (w.outline?.edges ?? []).length > 0 && w.outline!.edges!.every(e => typeof e === "string" ? e === "gable" : e.kind === "gable" || e.plate_height !== undefined);
  if (w.plate_height === undefined && !everyEdgeHeight) missing.push("the wall plates' height");
  if (w.plate_width === undefined) missing.push("the wall plates' width");
  let points: P2[] = [], edges: RoofEdge[] = [];
  let inverseTurn = false;
  // (on walls: the frame the walls' outline was read in, square to them)
  let origin: P2 = site ? site.origin : w.outline?.at ?? [0, 0], roofDir: P2 = site ? site.dir : [1, 0];
  if (!w.outline) missing.push("the outline's points and an eave or gable value for each edge");
  else if (w.outline.points) {
    if (w.outline.length !== undefined || w.outline.width !== undefined) fail(tag, "give points or length and width for the outline");
    points = w.outline.points;
    if (!w.outline.edges) missing.push("an eave or gable value for each outline edge");
    else edges = w.outline.edges.map(e => typeof e === "string" ? { kind: e } : e);
  } else if (w.outline.length !== undefined && w.outline.width !== undefined) {
    const { length: l, width: b } = w.outline;
    points = [[0, 0], [l, 0], [l, b], [0, b]];
    edges = w.outline.edges?.map(e => typeof e === "string" ? { kind: e } : e) ?? points.map(() => ({ kind: "eave" }));
  } else missing.push("the outline's points or its length and width");
  if (points.length && Math.abs(points[1][0] - points[0][0]) > E && Math.abs(points[1][1] - points[0][1]) > E) {
    inverseTurn = true;
    const a = points[0], dx = points[1][0] - a[0], dy = points[1][1] - a[1], len = Math.hypot(dx, dy);
    roofDir = [dx / len, dy / len];
    origin = [origin[0] + a[0], origin[1] + a[1]];
    points = points.map(q => [(q[0] - a[0]) * roofDir[0] + (q[1] - a[1]) * roofDir[1], -(q[0] - a[0]) * roofDir[1] + (q[1] - a[1]) * roofDir[0]]);
    points = points.map(q => q.map(v => Math.abs(v) < E ? 0 : v) as P2);
  }
  // Each eave edge's plate height: its own, else the roof's. plate_heights (a list) isn't how they're given.
  if (w.plate_heights?.some(h => Math.abs(h - (w.plate_height ?? w.plate_heights![0])) > E)) fail(tag, `plate_heights isn't how a hip roof takes different heights: give each outline edge whose plate is at another height its own plate_height (an edge given as { "kind": "eave", "plate_height": 2435 }); plate_height is the height of the edges that give none`);
  for (const [i, e] of edges.entries()) if (e.plate_height !== undefined && (e.plate_height < 300 || e.plate_height > 12000)) fail(tag, `edge ${i + 1}'s plate_height must be between 300 and 12000`);
  const known = edges.flatMap(e => (e.kind === "eave" && (e.plate_height ?? w.plate_height) !== undefined ? [(e.plate_height ?? w.plate_height)!] : []));
  const uneven = known.some(h => Math.abs(h - known[0]) > E);
  const plates = uneven ? edges.map(e => e.plate_height ?? w.plate_height ?? Math.min(...known)) : undefined;
  if (edges.length) { const why = outlineError(points, edges, plates); if (why) fail(tag, why); }
  if (inverseTurn) {
    // Equal axes and exact coordinate limits must survive a rigid turn. Only
    // canonicalise machine round-off, after validating the unsnapped angles.
    const roundoff = 32 * Number.EPSILON * Math.max(1, ...points.flat().map(Math.abs));
    const axes: number[][] = [[], []];
    points = points.map(q => q.map((value, axis) => {
      const limit = Math.sign(value) * 30000;
      const v = Math.abs(value - limit) <= roundoff ? limit : value;
      const same = axes[axis].find(x => Math.abs(x - v) <= roundoff);
      if (same !== undefined) return same;
      axes[axis].push(v); return v;
    }) as P2);
  }
  // Each eave's pitch: its own (an outline edge's pitch), else the roof's. pitches (a list) isn't how they're given.
  if (w.pitches?.some(q => Math.abs(q - (pitch ?? w.pitches![0])) > E)) fail(tag, `pitches isn't how a hip roof takes unequal pitches: give each outline edge whose plane is at another pitch its own pitch (an edge given as { "kind": "eave", "pitch": 35 }); pitch is the pitch of the edges that give none`);
  for (const [i, e] of edges.entries()) {
    if (e.pitch === undefined) continue;
    if (e.kind === "gable") fail(tag, `edge ${i + 1} is a gable, which has no slope; leave its pitch out`);
    if (!(e.pitch >= 1 && e.pitch <= 75)) fail(tag, `edge ${i + 1}'s pitch must be from 1 to 75 degrees`);
  }
  const unequal = pitch !== undefined && edges.some(e => e.kind === "eave" && e.pitch !== undefined && Math.abs(e.pitch - pitch) > E);
  if (points.some(q => q.some(v => Math.abs(v) > 30000))) fail(tag, "outline coordinates must be within 30000 mm");
  // (one height all round: the roof's own, or the one every edge gives)
  const plate = w.plate_height ?? known[0];
  // An outline whose corners aren't all right angles, or unequal pitches, is built on the weighted skeleton
  // (roof-angled.ts): so far at one plate height, with hip ends only, no Dutch gable, and every eave at one height
  // (checked once the eaves are known).
  const angled = points.length > 0 && (!squareOutline(points) || unequal), angledWhat = unequal && squareOutline(points) ? "a roof whose pitches differ" : unequal ? "a roof whose corners aren't all right angles, and whose pitches differ," : "a roof whose corners aren't all right angles";
  if (angled) {
    if (plates) fail(tag, `${angledWhat} is built at one plate height so far: give every edge the same plate_height`);
    for (const [i, e] of edges.entries()) if (e.dutch_gable) fail(tag, `a Dutch gable on edge ${i + 1} isn't built on ${angledWhat} yet: leave dutch_gable out`);
  }
  if (plates) {
    // A gable end between two eaves at different heights, or one beside a step, isn't built yet.
    for (const [i, e] of edges.entries()) if (e.kind === "gable") fail(tag, `edge ${i + 1} is a gable; a roof whose walls are at different plate heights is built with hip ends only so far: give edge ${i + 1} as an eave, or one plate height`);
  }
  const skeleton = points.length && edges.length && pitch !== undefined && plate !== undefined && (w.plate_height !== undefined || everyEdgeHeight) ? skeletonOf(tag, points, edges, pitch, plates ?? plate) : undefined;
  const D = pick("rafter_size", w.rafters?.size, st?.rafters?.size, "the rafters' size"), S = pick("spacing", w.rafters?.spacing, st?.rafters?.spacing, "the rafter spacing");
  const ridge = pick("ridge", w.ridge?.size, st?.ridge?.size, skeleton && !skeleton.lines.some(l => l.kind === "ridge") ? undefined : "the ridge's size");
  const hip = pick("hip", w.hip?.size, st?.hip?.size, skeleton && !skeleton.lines.some(l => l.kind === "hip") ? undefined : "the hips' size");
  const hasReflexCorner = points.some((a, i) => {
    const b = points[(i + 1) % points.length], c = points[(i + 2) % points.length];
    return ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) * area(points) < 0;
  });
  const needsValley = skeleton ? skeleton.lines.some(l => l.kind === "valley") : kind === "hip-and-valley" || hasReflexCorner;
  const valley = pick("valley", w.valley?.size, st?.valley?.size, needsValley ? "the valleys' size" : undefined);
  // One overhang for every eave, and any edge's own over it (0: its rafters stop at the outside of the plate).
  for (const [i, e] of edges.entries()) if (e.kind === "gable" && e.overhang !== undefined) fail(tag, `edge ${i + 1} is a gable, which has no eave; leave its overhang out`);
  const everyEaveOwn = edges.length > 0 && edges.every(e => e.kind === "gable" || e.overhang !== undefined);
  const eave = pick("eave_overhang", w.eave_overhang, st?.eave_overhang, everyEaveOwn ? undefined : "the eave overhang (0 for none)");
  const eaves = edges.map(e => e.kind === "gable" ? 0 : e.overhang ?? eave ?? 0);
  if (angled && !unequal && eaves.some((o, i) => edges[i].kind === "eave" && Math.abs(o - eaves[edges.findIndex(e => e.kind === "eave")]) > E)) fail(tag, `${angledWhat} takes one eave overhang for every eave so far: give every eave the same overhang`);
  if (unequal) {
    // With unequal pitches every eave is at one height so far: an overhang o on a pitch p drops its eave o tan(p) below
    // its plate, the same all round. Given within half a millimetre of that (overhangs written to a tenth), each is taken
    // exactly at the first eave's height, and said; further out, the overhangs that would do it are said.
    // (a gable has no eave and no slope: left out)
    const f0 = edges.findIndex(e => e.kind === "eave"), eaved = (i: number) => edges[i].kind === "eave";
    const tanOf = (i: number) => Math.tan((edges[i].pitch ?? pitch!) * RAD), drop = eaves.map((o, i) => o * tanOf(i)), ref = drop[f0];
    if (drop.some((d, i) => eaved(i) && Math.abs(d - ref) > 0.5)) {
      const by = new Map<string, number[]>();
      edges.forEach((e, i) => { if (eaved(i) && Math.abs(drop[i] - ref) > E) { const k = `(${r1(e.pitch ?? pitch!)} degrees) an overhang of ${r1(ref / tanOf(i))}`; by.set(k, [...(by.get(k) ?? []), i + 1]); } });
      fail(tag, `with unequal pitches every eave is at one height so far (each edge's overhang times the tangent of its pitch the same all round): with edge ${f0 + 1}'s overhang of ${r1(eaves[f0])} at ${r1(edges[f0].pitch ?? pitch!)} degrees, give ${[...by].map(([o, xs]) => `${xs.length > 1 ? `edges ${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : `edge ${xs[0]}`} ${o}`).join("; ")}`);
    }
    eaves.forEach((o, i) => {
      if (!eaved(i)) return;
      const exact = ref / tanOf(i);
      if (Math.abs(exact - o) > 1e-9) { assumed.push(`edge ${i + 1}'s overhang is taken as ${Math.round(exact * 100) / 100} (${r1(o)} given), which puts its eave at the same height as edge ${f0 + 1}'s`); eaves[i] = exact; }
    });
  }
  const tail = pick("tail_cut", w.tail_cut, st?.tail_cut, eave || eaves.some(o => o > 0) ? "how the rafter tails are cut (plumb or square)" : undefined) ?? "plumb";
  const seat = pick("seat", w.seat, st?.seat) ?? w.plate_width ?? 0;
  if (w.seat === undefined && st?.seat === undefined && w.plate_width !== undefined) assumed.push(`the rafter seats are the plate's full ${seat} width`);
  if (seat > (w.plate_width ?? Infinity) + E) fail(tag, "the birdsmouth seat is wider than its plate");
  const setOut = pick("set_out_from", w.rafters?.set_out_from, st?.rafters?.set_out_from) ?? "start";
  const rule = pick("set_out", w.rafters?.set_out, st?.rafters?.set_out) ?? "ridge_ends";
  if (!w.rafters?.set_out_from && !st?.rafters?.set_out_from) assumed.push(rule === "corner" ? "the rafters are set out from each plane's representative directed eave edge's start; merged eaves share that datum" : "between the two ends of a ridge the commons are set out from the one at the start (toward the outline's first corner)");
  const verge = { ...st?.verge, ...w.verge };
  if (verge.overhang || verge.fly_rafter || verge.outriggers) fail(tag, "overhang framing at a mixed roof's gable ends isn't built yet");
  if (w.ceiling_joists ?? st?.ceiling_joists) fail(tag, "ceiling joists on hip roofs aren't built by the roof maker: make the ceiling as a frame of its own with make_ceiling_frame (joists, hanging beams and strutting beams), and leave ceiling_joists off the roof");
  if (w.gable_studs ?? st?.gable_studs) fail(tag, "gable studs on hip roofs aren't built yet");
  // Collar ties beside the commons paired across each ridge, and underpurlins under each plane (roof-hip-ties.ts).
  const ct = pick("collar_ties", w.collar_ties, st?.collar_ties) || undefined, up = pick("underpurlins", w.underpurlins, st?.underpurlins) || undefined;
  if (ct && !ct.size) missing.push("the collar ties' size");
  if (ct && ct.height === undefined) missing.push("the collar ties' height (from the top of the plate to the tie's underside)");
  if (ct && ct.every === undefined) missing.push("which rafter pairs get a collar tie (every pair, or every second or third)");
  if (up && !up.size) missing.push("the underpurlins' size");
  if (up && up.at === undefined) missing.push("where the underpurlins go: \"mid\" (half way up the rafters) or their distance in from the outside of the wall");
  if (up && typeof up.at === "number" && (up.rows ?? 1) > 1) fail(tag, `rows divides the rafters' span equally, so it goes with at "mid"; for one underpurlin ${up.at} in from the wall, leave rows out`);
  if (up?.size && typeof up.at === "number" && up.at - up.size[1] * Math.cos((pitch ?? 0) * RAD) / 2 < (w.plate_width ?? 0) + E) fail(tag, `an underpurlin ${up.at} in from the outside of the wall would sit over the wall's plate; give it further in than ${r1((w.plate_width ?? 0) + up.size[1] * Math.cos((pitch ?? 0) * RAD) / 2)}`);
  const bt = pick("battens", w.battens, st?.battens) || undefined, fa = pick("fascia", w.fascia, st?.fascia) || undefined;
  if (bt && !bt.size) missing.push("the battens' size");
  if (bt && bt.spacing === undefined) missing.push("the batten spacing");
  if (fa && !fa.size) missing.push("the fascia's size");
  if (fa && tail !== "plumb") fail(tag, "a fascia is fixed to plumb-cut tails; make the tails plumb, or leave the fascia out");
  // (the bottom batten at the end of the tails unless he says how far up, as on a gable)
  if (bt && bt.first === undefined) assumed.push("the bottom batten sits at the end of the rafter tails");
  // (with unequal pitches the frame is built; what goes on or under it at one pitch isn't yet)
  const extras = [...(fa ? ["a fascia"] : []), ...(bt ? ["battens"] : []), ...(ct ? ["collar ties"] : []), ...(up ? ["underpurlins"] : [])];
  if (unequal && extras.length) fail(tag, `with unequal pitches ${extras.length > 1 ? `${extras.slice(0, -1).join(", ")} and ${extras.at(-1)} aren't` : `${extras[0]} isn't`} built yet: leave ${extras.length > 1 ? "them" : "it"} out (the frame itself is built)`);
  const material = w.material ?? "pine";
  if (!w.material) assumed.push("the timber is shown as pine");
  // A hip end finished in a Dutch gable: checked on the roof as it would be without one, then the skeleton made again
  // with each hip end stopping at its gable's line.
  for (const [i, e] of edges.entries()) if (e.kind === "gable" && e.dutch_gable) fail(tag, `edge ${i + 1} is a gable end; a Dutch gable goes on a hip end's wall: give dutch_gable on that eave edge, or leave it out`);
  const dutch = skeleton && edges.some(e => e.dutch_gable) ? dutchGables(tag, skeleton, pitch!, eaves, plates, w.plate_width ?? 0, D?.[1] ?? 0) : undefined;
  if (dutch && rule === "corner") fail(tag, "a Dutch gable's rafters are set out from the ridge ends; leave rafters.set_out \"corner\" out");
  const made = dutch ? skeletonOf(tag, points, edges, pitch!, plates ?? plate!, 0, dutch.map(g => ({ edge: g.edge, d: g.d }))) : skeleton;
  if (dutch && made && made.dutch?.length !== dutch.length) fail(tag, "a Dutch gable there doesn't leave its hip end a plain end of the ridge; give it a different width");
  const xs = points.map(q => q[0]), ys = points.map(q => q[1]);
  const size = (s: [number, number] | undefined) => s ? { D: s[0], t: s[1] } : undefined;
  return {
    missing: [...new Set(missing)],
    r: {
      input: given, kind, skeleton: made, ...(dutch ? { dutch } : {}),
      L: points.length ? Math.max(...xs) - Math.min(...xs) : 0,
      B: points.length ? Math.max(...ys) - Math.min(...ys) : 0,
      origin, dir: roofDir, on: site ? site.arrangement : null,
      // (with different plate heights, the lowest: each plane bears at its own, r.plates)
      front: { z: plates ? Math.min(...known) : plate ?? 0, w: w.plate_width ?? 0 },
      back: { z: plates ? Math.min(...known) : plate ?? 0, w: w.plate_width ?? 0 },
      ...(plates ? { plates } : {}),
      ends: [], pitch: pitch ?? 0, pitchFrom: "given",
      rafters: { D: D?.[0] ?? 0, t: D?.[1] ?? 0, S: S ?? 0, setOut, rule },
      ridge: size(ridge), hip: size(hip), valley: size(valley),
      eave: eave ?? 0, eaves, high: 0, tail, seat, verge: { o: 0 }, beams: {}, material, from, assumed,
      ...(bt?.size && bt.spacing !== undefined ? { battens: { w: bt.size[0], t: bt.size[1], S: bt.spacing, first: bt.first ?? 0 } } : {}),
      ...(fa && fa.size ? { fascia: size(fa.size) } : {}),
      ...(ct?.size && ct.height !== undefined && ct.every !== undefined ? { ties: { D: ct.size[0], t: ct.size[1], h: ct.height, every: ct.every } } : {}),
      ...(up?.size && up.at !== undefined ? { purlins: { D: up.size[0], t: up.size[1], at: up.at, rows: up.rows ?? 1 } } : {}),
    },
  };
}

/** Each Dutch gable he asked for, checked on the roof as it would be without one: its hip end must be a plain one (its
 *  wall between two outside corners, its plane a triangle with a hip from each corner to the end of one ridge, no valley),
 *  its three walls at one plate height and one overhang, and the gable narrower than the end's span and wide enough to
 *  frame. Its setback d from the end wall's outside: (span - width) / 2. */
function dutchGables(tag: string, sk: RoofSkeleton, pitch: number, eaves: number[], plates: number[] | undefined, plateWidth: number, rafterThick: number): NonNullable<Resolved["dutch"]> {
  const n = sk.edges.length, out: NonNullable<Resolved["dutch"]> = [], words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? "");
  sk.edges.forEach((e, i) => {
    const g = e.dutch_gable;
    if (!g) return;
    const name = `edge ${i + 1}`, ways = (["width", "setback", "barge"] as const).filter(k => g[k] !== undefined);
    if (ways.length !== 1) fail(tag, `give ${name}'s Dutch gable by one of its width, its setback from the end wall's outside or its barge length${ways.length ? `, not ${words([...ways])} together` : ""}`);
    const before = (i + n - 1) % n, after = (i + 1) % n, a = sk.outline[i], b = sk.outline[after], S = Math.hypot(b[0] - a[0], b[1] - a[1]);
    // (its three walls alike first: a higher side wall would make it no plain hip end, which would be the wrong reason)
    const three = `the hip end and its two side walls (edges ${before + 1}, ${i + 1} and ${after + 1})`;
    if (plates && (Math.abs(plates[before] - plates[i]) > E || Math.abs(plates[after] - plates[i]) > E)) fail(tag, `a Dutch gable on ${name} needs ${three} at one plate height so far: give them the same plate_height`);
    if (Math.abs(eaves[before] - eaves[i]) > E || Math.abs(eaves[after] - eaves[i]) > E) fail(tag, `a Dutch gable on ${name} needs ${three} at one eave overhang so far: give them the same overhang`);
    const pl = sk.planes.find(p => p.id === `P${i + 1}`);
    const lines = pl ? sk.lines.filter(l => l.planes.includes(pl.id)) : [], hips = lines.filter(l => l.kind === "hip"), top = hips[0]?.b;
    const sides = pl ? hips.map(h => h.planes.find(id => id !== pl.id)!) : [];
    // (no other wall in line with it under its plane: then it isn't a hip end of its own)
    const alone = pl && !sk.edges.some((o, j) => j !== i && o.kind === "eave" && Math.abs(uOf(pl, sk.outline[j])) < E && Math.abs(uOf(pl, sk.outline[(j + 1) % n])) < E);
    const plain = alone && sk.edges[before].kind === "eave" && sk.edges[after].kind === "eave" && outsideCorner(sk.outline, i) && outsideCorner(sk.outline, after)
      && lines.length === 2 && hips.length === 2 && hips.every(h => distance(h.b, top!) < 1e-3) && new Set(sides).size === 2
      && [a, b].every(c => hips.some(h => Math.hypot(h.a[0] - c[0], h.a[1] - c[1]) < 1e-3))
      && sk.lines.some(l => l.kind === "ridge" && sides.every(id => l.planes.includes(id)) && [l.a, l.b].some(q => distance(q, top!) < 1e-3));
    if (!plain) fail(tag, `${name} isn't a plain hip end, so it can't take a Dutch gable: give dutch_gable on the wall of a hip end, between two outside corners whose hips run up to the end of one ridge with no valley in that end`);
    const W = g.width ?? (g.setback !== undefined ? S - 2 * g.setback : 2 * g.barge! * Math.cos(pitch * RAD));
    const as = g.width !== undefined ? "" : g.setback !== undefined ? ` (set back ${r1(g.setback)})` : ` (barges ${r1(g.barge!)})`;
    if (W >= S - 0.5) fail(tag, `${name}'s Dutch gable would be ${r1(W)} wide${as}, but its hip end spans only ${r1(S)} between the outsides of its side walls: give a width under ${r1(S)}, or a setback over 0`);
    if (W < 600 - E) fail(tag, `${name}'s Dutch gable would be ${r1(W)} wide${as}, too small to frame: give a width of 600 or more (a setback of ${r1((S - 600) / 2)} or less)`);
    // (the waling plate stands inside the gable's line: clear of the end wall's plate, and the hips reach past their seats)
    const least = plateWidth + (g.trimmer?.size[1] ?? rafterThick);
    if ((S - W) / 2 < least - E) fail(tag, `${name}'s Dutch gable would stand only ${r1((S - W) / 2)} in from that wall's outside${as}, over the wall's own frame: its face must be at least ${r1(least)} in (the plate's ${r1(plateWidth)} and the waling plate's ${r1(least - plateWidth)}), so give a width of ${r1(S - 2 * least)} or less`);
    out.push({ edge: i, d: (S - W) / 2, S, width: W, given: ways[0], ...(g.trimmer ? { trimmer: g.trimmer.size } : {}) });
  });
  return out;
}

type EndFace = { n: P2; d: number; against: string; end: "low" | "high" };
type Beam = {
  id: string; kind: MemberKind; name: string;
  a: Vec3; b: Vec3; setout?: [Vec3, Vec3];
  depth: number; thick: number; top0: number; low: number; high: number;
  bird: boolean; drop: number; faces: EndFace[];
  roofCuts?: { n: Vec3; d: number; plane: string; end: "low" | "high" }[];
  plane?: string; centre?: number; line?: RoofLine; tail: "plumb" | "square"; step?: number;
  /** A common rafter at the end of a ridge, placed by the roof's shape: hips are cut to its side as to a crown's. */
  ridgeEnd?: boolean;
  /** The level overhang its tail runs out to, when its low end is at an eave. */
  eave?: number;
  /** Where two plate heights meet: its tail over a lower roof is cut away below that roof's top (low), past its own
   *  plane's eave line (past); removed where n1 . x > d1 and n2 . x > d2. */
  wedges?: { n1: Vec3; d1: number; n2: Vec3; d2: number; low: string; past: string }[];
  /** Its ends that butt a higher wall's or beam's line where two plate heights meet, with no member there to meet. */
  onStep?: ("low" | "high")[];
};
type Finished = { beam: Beam; part: ModelPart; member: RoofMember; frame: Xf; plateBearing: boolean };
const xy = (v: Vec3): P2 => [v[0], v[1]];
const distance = (a: Vec3, b: Vec3) => Math.hypot(...a.map((v, i) => v - b[i]));
const direction = (b: Beam): P2 => { const l = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]); return [(b.b[0] - b.a[0]) / l, (b.b[1] - b.a[1]) / l]; };
const atNode = (p: Vec3, line: RoofLine) => distance(p, line.a) < 1e-4 || distance(p, line.b) < 1e-4;
const onLine = (p: P2, a: P2, b: P2, tol = 1e-4) => {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy), t = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (l * l);
  return t >= -tol / l && t <= 1 + tol / l && Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / l < tol;
};
const onRoofLine = (p: Vec3, line: RoofLine) => onLine(xy(p), xy(line.a), xy(line.b)) && Math.abs(p[2] - (line.a[2] + (line.b[2] - line.a[2]) * distance(p, line.a) / line.length)) < 1e-4;
/** The outside face of a host, on the side from which the new member approaches. */
function butt(host: Beam, point: Vec3, toward: P2, end: EndFace["end"]): EndFace {
  const dir = direction(host), across: P2 = [-dir[1], dir[0]];
  let n: P2, d: number;
  if (Math.abs(dot2(across, toward)) > 1e-4) {
    const sign = Math.sign(dot2(across, toward));
    n = [-sign * across[0], -sign * across[1]];
    d = dot2(n, xy(host.a)) - host.thick / 2;
  } else {
    const sign = Math.sign(dot2(dir, toward));
    n = [-sign * dir[0], -sign * dir[1]];
    // Ridge caps extend half a rafter thickness past their skeleton nodes.
    const v = dot2(dir, [point[0] - host.a[0], point[1] - host.a[1]]);
    const low = v < distance(host.a, host.b) / 2;
    // Outside a low cap is always behind the host; outside a high cap is beyond it.
    // An offset guest can overlap the cap from either end of its own short interval.
    n = low ? dir : [-dir[0], -dir[1]];
    let cap = low ? host.low : host.high;
    let finishedFace: EndFace | undefined;
    // Stock allowances are not finished caps. Include every existing vertical trim,
    // retaining its actual plane when an earlier joint made an oblique end.
    for (const face of host.faces) {
      const along = dot2(face.n, dir);
      if (low ? along >= -E : along <= E) continue;
      const at = (face.d - dot2(face.n, xy(host.a))) / along;
      if (low ? at > cap : at < cap) { cap = at; finishedFace = face; }
    }
    if (finishedFace) return { n: [-finishedFace.n[0], -finishedFace.n[1]], d: -finishedFace.d, against: host.id, end };
    d = dot2(n, [host.a[0] + dir[0] * cap, host.a[1] + dir[1] * cap]);
  }
  return { n, d, against: host.id, end };
}

/** A box representing the removed side of n dot x = w, in the part's own frame. */
export function halfSpace(n: Vec3, w: number, centre: Vec3): Solid {
  const l = Math.hypot(...n), N = n.map(v => v / l) as Vec3, W = w / l;
  const rot: Vec3 = [0, -Math.atan2(N[2], Math.hypot(N[0], N[1])) / RAD, Math.atan2(N[1], N[0]) / RAD], R = rotation(rot);
  const Y: Vec3 = [R[1], R[4], R[7]], Z: Vec3 = [R[2], R[5], R[8]];
  const q = centre.map((v, i) => v + N[i] * (W - dot(N, centre))) as Vec3;
  const M = 22000;
  return { type: "box", size: [44000, 44000, 44000], at: q.map((v, i) => v - M * (Y[i] + Z[i])) as Vec3, rot };
}

/** The part removed where both n1 . x > w1 and n2 . x > w2, in the part's own frame: a box when the two faces are
 *  square to each other, a prism across the member when both are square to its thickness; [] otherwise. */
function wedge(n1: Vec3, w1: number, n2: Vec3, w2: number, centre: Vec3): Solid[] {
  const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2), A = n1.map(v => v / l1) as Vec3, B = n2.map(v => v / l2) as Vec3, W1 = w1 / l1, W2 = w2 / l2, M = 22000;
  if (Math.abs(dot(A, B)) < 1e-9) {
    const Z: Vec3 = [A[1] * B[2] - A[2] * B[1], A[2] * B[0] - A[0] * B[2], A[0] * B[1] - A[1] * B[0]];
    const q = A.map((v, i) => v * W1 + B[i] * W2) as Vec3, s = dot(Z, centre.map((v, i) => v - q[i]) as Vec3);
    const R = [A[0], B[0], Z[0], A[1], B[1], Z[1], A[2], B[2], Z[2]];
    return [{ type: "box", size: [2 * M, 2 * M, 2 * M], at: q.map((v, i) => v + Z[i] * (s - M)) as Vec3, rot: [Math.atan2(R[7], R[8]) / RAD, Math.atan2(-R[6], Math.hypot(R[0], R[3])) / RAD, Math.atan2(R[3], R[0]) / RAD] }];
  }
  if (Math.abs(A[1]) > 1e-9 || Math.abs(B[1]) > 1e-9) return [];
  const a: P2 = [A[0], A[2]], b: P2 = [B[0], B[2]], det = a[0] * b[1] - a[1] * b[0];
  if (Math.abs(det) < 1e-9) return [];
  const p0: P2 = [(W1 * b[1] - W2 * a[1]) / det, (a[0] * W2 - b[0] * W1) / det];
  let t1: P2 = [-a[1], a[0]], t2: P2 = [-b[1], b[0]];
  if (dot2(b, t1) < 0) t1 = [-t1[0], -t1[1]];
  if (dot2(a, t2) < 0) t2 = [-t2[0], -t2[1]];
  const pts: P2[] = [p0, [p0[0] + M * t1[0], p0[1] + M * t1[1]], [p0[0] + M * (t1[0] + t2[0]), p0[1] + M * (t1[1] + t2[1])], [p0[0] + M * t2[0], p0[1] + M * t2[1]]];
  return [{ type: "prism", points: pts, plane: "xz", depth: 2 * M, at: [0, -M, 0] }];
}

/** What a seat can bear on: each eave wall's plate (its outside line a to b, the inside to its left as the outline
 *  turns), at its height; with different plate heights also each line where the higher roof bears with no wall of the
 *  outline under it (a wall or beam needed there, its outside line on that line), at that roof's plate height. */
function plateStrips(r: Resolved): { a: P2; b: P2; z: number }[] {
  // (a stepped-out wall's side walls are under the slope, their tops raked to it: nothing sits on them)
  const sk = r.skeleton!, n = sk.outline.length, w = r.front.w, winding = Math.sign(area(sk.outline));
  const plateOf = (i: number) => (sk.edges[i].kind === "eave" && !sk.sides?.includes(i) ? steppedPlate(r, i) ?? r.plates?.[i] ?? r.front.z : undefined);
  const strips = sk.edges.flatMap((_, i) => {
    const z = plateOf(i), a = sk.outline[i], b = sk.outline[(i + 1) % n];
    if (z === undefined) return [];
    // At an inside corner the two walls' plates close the corner between their inside lines (one wall's plate runs on
    // through it; here the one arriving at the corner): without it a valley with no eave stands on nothing but two
    // lines. Carried on until its inside line meets the next wall's (the plate width at a right angle).
    const j = (i + 1) % n, c = sk.outline[(j + 1) % n], zj = plateOf(j);
    if (zj === undefined || Math.abs(zj - z) > E || outsideCorner(sk.outline, j)) return [{ a, b, z }];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]), lenNext = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const d1: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len], d2: P2 = [(c[0] - b[0]) / lenNext, (c[1] - b[1]) / lenNext];
    const n1: P2 = [-winding * d1[1], winding * d1[0]], n2: P2 = [-winding * d2[1], winding * d2[0]], toward = dot2(n2, d1);
    if (toward < E) return [{ a, b, z }];
    const past = w * (1 - dot2(n1, n2)) / toward;
    return [{ a, b: [b[0] + d1[0] * past, b[1] + d1[1] * past] as P2, z }];
  });
  if (!r.plates) return strips;
  for (const line of bearingLines(r)) {
    // (carried on past an end that isn't at a corner of the outline, where a valley's foot is, far enough for its seat)
    const pl = sk.planes.find(p => p.id === line.high)!, len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]), d: P2 = [(line.b[0] - line.a[0]) / len, (line.b[1] - line.a[1]) / len];
    const a: P2 = [line.a[0] - d[0] * line.past[0], line.a[1] - d[1] * line.past[0]], b: P2 = [line.b[0] + d[0] * line.past[1], line.b[1] + d[1] * line.past[1]], forward = dot2(d, pl.dir) > 0;
    strips.push({ a: forward ? a : b, b: forward ? b : a, z: pl.z0 });
  }
  return strips;
}

/** A wall stepped out or in under another wall's slope (its plate given on that slope to a millimetre): the slope's own
 *  height on its line, where the rafters over it are seated, so its plate is not taken a fraction above their seats
 *  (a plate given 0.03 over put the seats of the rafters on it a sliver below the plate: no bearing found). Undefined for
 *  any other wall. */
function steppedPlate(r: Resolved, i: number): number | undefined {
  const sk = r.skeleton!, plates = r.plates;
  if (!plates || sk.edges[i].kind !== "eave") return undefined;
  const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length], T = Math.tan(r.pitch * RAD);
  const pl = sk.planes.find(p => Math.abs(uOf(p, a)) > E && Math.abs(uOf(p, a) - uOf(p, b)) < E && Math.abs(p.z0 + uOf(p, a) * T - plates[i]) < 1 && dot2([b[0] - a[0], b[1] - a[1]], p.dir) > 0);
  return pl ? pl.z0 + uOf(pl, a) * T : undefined;
}

/** With different plate heights: each line where a higher roof's rafters bear with no wall of the outline under them
 *  (a wall or beam needed there), in one piece along its line: the higher plane, the lower ones beside it, its ends,
 *  and how far it must be carried on past each end that isn't at a corner of the outline (a valley's foot is there: its
 *  plate width and the valley's thickness more, for the valley's seat). */
export function bearingLines(r: Resolved): { high: string; lows: string[]; a: P2; b: P2; past: [number, number] }[] {
  const sk = r.skeleton!, out: { high: string; lows: string[]; axis: number; at: number; lo: number; hi: number }[] = [];
  const steps = (sk.steps ?? []).filter(s => s.wall === null).map(s => { const axis = Math.abs(s.a[0] - s.b[0]) < 1e-6 ? 1 : 0; return { s, axis, at: s.a[1 - axis], lo: Math.min(s.a[axis], s.b[axis]), hi: Math.max(s.a[axis], s.b[axis]) }; }).sort((p, q) => p.lo - q.lo);
  for (const { s, axis, at, lo, hi } of steps) {
    const on = out.find(o => o.high === s.high && o.axis === axis && Math.abs(o.at - at) < 1e-6 && o.lo <= hi + 1e-6 && o.hi >= lo - 1e-6);
    if (!on) { out.push({ high: s.high, lows: [s.low], axis, at, lo, hi }); continue; }
    on.lo = Math.min(on.lo, lo); on.hi = Math.max(on.hi, hi);
    if (!on.lows.includes(s.low)) on.lows.push(s.low);
  }
  const corner = (q: P2) => sk.outline.some(c => Math.hypot(c[0] - q[0], c[1] - q[1]) < 1e-3), more = r.front.w + (r.valley?.t ?? 0);
  return out.map(o => {
    const p = (v: number): P2 => (o.axis === 0 ? [v, o.at] : [o.at, v]), a = p(o.lo), b = p(o.hi);
    return { high: o.high, lows: o.lows, a, b, past: [corner(a) ? 0 : more, corner(b) ? 0 : more] };
  });
}

function finish(r: Resolved, beam: Beam): Finished {
  const dir = direction(beam), plan = Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]), pitch = Math.atan2(beam.b[2] - beam.a[2], plan) / RAD;
  const c = Math.cos(pitch * RAD), t = Math.tan(pitch * RAD), cross: P2 = [-dir[1], dir[0]];
  const cuts: Cut[] = [{ kind: "tail", u: beam.low, shape: beam.tail }, ...(beam.bird ? [{ kind: "birdsmouth" as const, u: 0, plate: 0 }] : []), { kind: "ridge", u: beam.high }];
  const profile = rafterProfile(pitch, beam.depth, beam.top0, cuts);
  if (typeof profile === "string") fail(r.input.tag, `${beam.id}: ${profile}`);
  const pr = profile as Profile, [u, z] = pr.origin;
  const at: Vec3 = [beam.a[0] + dir[0] * u - cross[0] * beam.thick / 2, beam.a[1] + dir[1] * u - cross[1] * beam.thick / 2, beam.a[2] + z];
  const rot: Vec3 = [0, -pitch, Math.atan2(dir[1], dir[0]) / RAD], frame = xf(rot, at), inv = invert(frame);
  const localFaces = beam.faces.map(f => {
    const n = applyDir(inv, [...f.n, 0]), w = f.d - dot([...f.n, 0], at);
    return { ...f, normal: n, w };
  });
  const roofFaces = (beam.roofCuts ?? []).map(f => {
    const len = Math.hypot(...f.n), normal = applyDir(inv, f.n).map(v => v / len) as Vec3;
    return { ...f, normal, w: (f.d - dot(f.n, at)) / len };
  });
  const part: ModelPart = { id: beam.id, name: beam.name, material: r.material, grain: "x", stock: { type: "prism", points: pr.pts, plane: "xz", depth: beam.thick }, at, rot, apart: [0, 0, 300], cuts: [...roofFaces, ...localFaces].map(f => halfSpace(f.normal, f.w, [pr.length / 2, beam.thick / 2, beam.depth / 2])) };
  if (beam.wedges?.length) part.cuts!.push(...beam.wedges.flatMap(g => wedge(applyDir(inv, g.n1), g.d1 - dot(g.n1, at), applyDir(inv, g.n2), g.d2 - dot(g.n2, at), [pr.length / 2, beam.thick / 2, beam.depth / 2])));
  let built = buildPart(part);
  if (beam.bird && beam.kind !== "ridge") {
    // At a re-entrant corner a plate starts before the diagonal centre-line heel on one side
    // of the member. Extend the seat only over the real plate footprint, not a rectangular
    // notch across its whole width. The plate's underside is irrelevant to the seat at its top.
    const sk = r.skeleton!, sign = Math.sign(area(sk.outline));
    // (with different plate heights, only the plates and beams at this member's own seat height)
    for (const { a, b, z } of plateStrips(r)) {
      if (r.plates && Math.abs(z - beam.a[2]) > 1) continue;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const offset = sign < 0 ? r.front.w : 0;
      const origin: Vec3 = [a[0] + along[1] * offset, a[1] - along[0] * offset, z - 22000];
      // (a plate whose footprint is nowhere near the member can't take anything off it: no trial needed)
      const foot = [0, length].flatMap(s => [0, r.front.w].map(w0 => [origin[0] + along[0] * s - along[1] * w0, origin[1] + along[1] * s + along[0] * w0]));
      if ([0, 1].some(i => Math.min(...foot.map(q => q[i])) > built.bbox.max[i] + 1 || Math.max(...foot.map(q => q[i])) < built.bbox.min[i] - 1) || built.bbox.min[2] > z + 1) continue;
      const placement = compose(inv, xf([0, 0, Math.atan2(along[1], along[0]) / RAD], origin)), R = placement.r;
      const cut: Solid = { type: "box", size: [length, r.front.w, 22000], at: placement.t, rot: [Math.atan2(R[7], R[8]) / RAD, Math.atan2(-R[6], Math.hypot(R[0], R[3])) / RAD, Math.atan2(R[3], R[0]) / RAD] };
      const trial = buildPart({ ...part, cuts: [...part.cuts!, cut] });
      if (built.volume - trial.volume > 0.1) { part.cuts!.push(cut); built = trial; }
    }
  }
  // Redundant half-spaces arise at multi-way nodes; keep only cuts which changed the solid.
  if (built.cutEffects.some(e => e.problem === "removes nothing")) {
    const redundant = new Set(built.cutEffects.filter(e => e.problem === "removes nothing").map(e => e.cut - 1));
    part.cuts = part.cuts!.filter((_, i) => !redundant.has(i));
    built = buildPart(part);
  }
  if (!built.polys.length) {
    const e = new RoofError(`${r.input.tag}: ${beam.id} has no length after its cuts.`);
    consumedBeams.add(e); throw e;
  }
  if (built.volume < 1 || built.size[0] < 1) fail(r.input.tag, `${beam.id} has no length after its cuts`);
  const verts = built.polys.flatMap(p => p.v), own = verts.map(q => apply(inv, q));
  const minX = Math.min(...own.map(q => q[0])), maxX = Math.max(...own.map(q => q[0]));
  const top = own.filter(q => Math.abs(q[2] - beam.depth) < 0.01), start = Math.min(...top.map(q => q[0])), end = Math.max(...top.map(q => q[0]));
  const toCut: Record<string, number> = { "low end long point on top": 0, "high end long point on top": end - start };
  for (const f of localFaces) {
    const xs = top.filter(q => Math.abs(dot(f.normal, q) - f.w) < 0.02).map(q => q[0] - start);
    if (xs.length) { toCut[`${f.end} ${f.against} short point`] = Math.min(...xs); toCut[`${f.end} ${f.against} long point`] = Math.max(...xs); }
  }
  const templateBird = pr.birds[0];
  const seatFaces = beam.bird ? built.polys.filter(poly => poly.p.n[2] < -0.999999 && poly.v.every(q => Math.abs(q[2] - beam.a[2]) < 0.001)) : [];
  // A horizontal cut in free space is not plate bearing. Intersect every seat
  // with each finite eave plate, including the plate's ends and inside edge.
  const sk = r.skeleton!, winding = Math.sign(area(sk.outline));
  const strips = plateStrips(r);
  const bearingFaces = seatFaces.flatMap(face => strips.flatMap(({ a, b, z }) => {
    if (r.plates && Math.abs(z - beam.a[2]) > 1) return [];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length], inward: P2 = [-winding * along[1], winding * along[0]];
    let polygon = face.v.map(xy);
    for (const [n, d] of [[along, dot2(along, b)], [[-along[0], -along[1]], -dot2(along, a)], [inward, dot2(inward, a) + r.front.w], [[-inward[0], -inward[1]], -dot2(inward, a)]] as [P2, number][]) polygon = clip(polygon, n, d);
    return Math.abs(area(polygon)) > E ? [polygon.map(q => [...q, beam.a[2]] as Vec3)] : [];
  }));
  const bird = seatFaces.length ? templateBird : undefined;
  let remainingSeat = 0, bearing = 0, heelRemoved = false, notchSquare = bird?.square ?? 0;
  if (bird) {
    const stations: number[] = [];
    let minSeatU = Infinity;
    for (const face of seatFaces) for (let i = 0; i < face.v.length; i++) {
      const a = face.v[i], b = face.v[(i + 1) % face.v.length];
      const A: P2 = [a[0] - beam.a[0], a[1] - beam.a[1]], B: P2 = [b[0] - beam.a[0], b[1] - beam.a[1]];
      const acrossA = dot2(A, cross), acrossB = dot2(B, cross), uA = dot2(A, dir), uB = dot2(B, dir);
      minSeatU = Math.min(minSeatU, uA);
      if (Math.abs(acrossA) < E) stations.push(uA);
      if (acrossA * acrossB < 0) stations.push(uA + (uB - uA) * acrossA / (acrossA - acrossB));
    }
    if (stations.length) {
      const lo = Math.min(...stations), hi = Math.max(...stations);
      remainingSeat = hi - lo;
    }
    const intervals = bearingFaces.flatMap(face => {
      const stations: number[] = [];
      for (let i = 0; i < face.length; i++) {
        const a = face[i], b = face[(i + 1) % face.length];
        const A: P2 = [a[0] - beam.a[0], a[1] - beam.a[1]], B: P2 = [b[0] - beam.a[0], b[1] - beam.a[1]];
        const acrossA = dot2(A, cross), acrossB = dot2(B, cross), uA = dot2(A, dir), uB = dot2(B, dir);
        if (Math.abs(acrossA) < E) stations.push(uA);
        if (acrossA * acrossB < 0) stations.push(uA + (uB - uA) * acrossA / (acrossA - acrossB));
      }
      return stations.length ? [[Math.min(...stations), Math.max(...stations)]] : [];
    }).sort((a, b) => a[0] - b[0]);
    let last = -Infinity;
    for (const [lo, hi] of intervals) { bearing += Math.max(0, hi - Math.max(lo, last)); last = Math.max(last, hi); }
    heelRemoved = minSeatU > 0.001;
    notchSquare = Math.max(0, (beam.depth / c - beam.top0 - minSeatU * t) * c);
  }
  if (bird) { toCut["birdsmouth heel line"] = pr.own(0, beam.top0)[0] - start; toCut["birdsmouth seat end line"] = pr.own(bird.seat, beam.top0 + bird.seat * t)[0] - start; }
  const edgeCuts = localFaces.filter(f => Math.abs(f.normal[1]) > 1e-6).map(f => {
    const off = Math.atan2(Math.abs(f.normal[1]), Math.abs(f.normal[0])) / RAD;
    return { end: f.end, against: f.against, off_square_deg: off, to_side_deg: 90 - off };
  });
  // (a hip or valley cut into the corner of a ridge's end, against its crown or the rafters at that end, which stand
  // in for the ridge's side there: those cuts are its reduction at the ridge too)
  const ridgeFaces = localFaces.filter(f => f.against.startsWith("ridge") || (beam.line && beam.kind !== "ridge" && f.end === "high" && /^P\d+-/.test(f.against)));
  const setout = beam.setout ?? [beam.a, beam.b];
  const reductions = Object.fromEntries(ridgeFaces.map(f => {
    const point = setout[f.end === "high" ? 1 : 0];
    const n = f.n, centreU = dot2(n, xy(point)), delta = Math.abs(centreU - f.d) / Math.abs(dot2(n, dir));
    return [`${f.end} ${f.against}`, delta / c];
  }));
  const ridgeReduction = (["low", "high"] as const).reduce((sum, end) => sum + Math.max(0, ...Object.entries(reductions).filter(([key]) => key.startsWith(end)).map(([, value]) => value)), 0);
  const roofPlaneCuts = roofFaces.flatMap(f => built.polys.filter(poly => {
    const n = applyDir(inv, poly.p.n);
    return dot(n, f.normal) > 1 - E && poly.v.every(q => Math.abs(dot(f.normal, apply(inv, q)) - f.w) < 0.001);
  }).map(poly => ({ end: f.end, plane: f.plane, normal: f.normal, offset_mm: f.w - f.normal[0] * start, face_mm: poly.v.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; }) })));
  const lowMemberCut = beam.faces.some(f => f.end === "low" && !f.against.startsWith("tail-"));
  const tailNormal: Vec3 = beam.tail === "plumb" ? [-dir[0], -dir[1], 0] : [-dir[0] * c, -dir[1] * c, -Math.sin(pitch * RAD)];
  const tailPoint: Vec3 = [beam.a[0] + dir[0] * beam.low, beam.a[1] + dir[1] * beam.low, beam.a[2] + beam.top0 + beam.low * t];
  const keepsTail = beam.bird && built.polys.some(poly => dot(poly.p.n, tailNormal) > 1 - E && poly.v.every(q => Math.abs(dot(tailNormal, q) - dot(tailNormal, tailPoint)) < 0.001));
  const cutting: MemberCutting = { id: beam.id, kind: beam.kind, length_mm: maxX - minX, top_edge_mm: end - start, setout_length_mm: distance(setout[0], setout[1]),
    measured: "Overall is the finished long point to long point along the member axis; cut stations run along the top edge from its low long point, including each cheek's short and long point." + (bird ? " Birdsmouth seat_faces_mm gives every finished seat polygon, and bearing_faces_mm its intersections with finite eave plates, as [along axis from the low top long point, across from the stock's near face, depth above the stock's underside plane]. Bearing_mm is the union of plate contact intervals on the member centre line; partial-width contacts can have zero centre-line bearing." : "") + (roofPlaneCuts.length ? " Roof_plane_cuts gives the unit normal, plane offset and finished face vertices in member axes: [along from the low top long point, across from the stock's near face, depth above the stock's underside plane]; normal dot point = offset_mm." : ""),
    to_each_cut_mm: toCut, pitch_deg: pitch, plumb_to_edge_deg: 90 - pitch, plumb_off_square_deg: pitch, seat_to_edge_deg: pitch, edge_cuts: edgeCuts,
    ...(bird ? { birdsmouth: { heel_mm: toCut["birdsmouth heel line"], seat_end_mm: toCut["birdsmouth seat end line"], seat_mm: bird.seat, remaining_seat_mm: remainingSeat, heel_removed: heelRemoved, plumb_mm: heelRemoved ? 0 : bird.plumb, square_mm: notchSquare, bearing_mm: bearing, seat_faces_mm: seatFaces.map(f => f.v.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; })), bearing_faces_mm: bearingFaces.map(f => f.map(q => { const own = apply(inv, q); return [own[0] - start, own[1], own[2]] as Vec3; })), ...(!heelRemoved ? { height_above_plate_mm: heightAbovePlate(bird) } : {}) } } : {}),
    tail: lowMemberCut ? keepsTail ? `${beam.tail} tail with a member cheek cut` : "no tail: cut against a member" : beam.tail, drop_mm: beam.drop, convention: beam.kind === "hip" ? "dropped hip, square top; drop measured vertically" : beam.kind === "valley" ? "square top at the valley centre; no drop" : "top in its roof plane", ridge_reduction_mm: ridgeReduction, ridge_reductions_mm: reductions,
    ...(beam.step !== undefined ? { neighbour_difference_mm: beam.step } : {}), ...(roofPlaneCuts.length ? { roof_plane_cuts: roofPlaneCuts } : {}), meets: [...new Set(beam.faces.map(f => f.against))], setout_ends: setout as [Vec3, Vec3],
    ...(beam.eave !== undefined ? { eave_mm: beam.eave } : {}) };
  const member: RoofMember = { id: beam.id, name: beam.name, kind: beam.kind, plane: beam.plane, centre: beam.centre, plan: hull(verts.map(q => [q[0], q[1]])), sec: hull(verts.map(q => [q[1], q[2]])), x: [Math.min(...verts.map(q => q[0])), Math.max(...verts.map(q => q[0]))], size: [beam.depth, beam.thick], length: cutting.length_mm, profile: pr, cutting, runs: "a", ...(r.plates && beam.bird ? { plate: beam.a[2] } : {}) };
  return { beam, part, member, frame, plateBearing: bearingFaces.length > 0 };
}

export function buildHipRoof(r: Resolved): RoofMade {
  const sk = r.skeleton!, tag = r.input.tag, { D, t, S } = r.rafters, p = r.pitch, T = Math.tan(p * RAD), c = Math.cos(p * RAD);
  if (S < t + 20) fail(tag, "the rafters would nearly touch at those centres");
  const top0 = D / c - r.seat * T;
  if (top0 < D / c / 3) fail(tag, "the birdsmouth leaves too little rafter over the plate");
  // (made on the weighted skeleton, roof-angled.ts: an outline whose corners aren't all square, or unequal pitches)
  const angledRoof = !squareOutline(sk.outline) || sk.planes.some(q => Math.abs(q.pitch - p) > E);
  // Each plane's own pitch: its tangent and cosine, and its rafters' top over its set-out line (the roof's own at its
  // pitch, the very same numbers, wherever a plane is at the roof's pitch).
  const tanOf = (pl: Plane) => (pl.pitch === p ? T : Math.tan(pl.pitch * RAD)), cosOf = (pl: Plane) => (pl.pitch === p ? c : Math.cos(pl.pitch * RAD));
  const top0Of = (pl: Plane) => (pl.pitch === p ? top0 : D / cosOf(pl) - r.seat * tanOf(pl));
  for (const pl of sk.planes) if (top0Of(pl) < D / cosOf(pl) / 3) fail(tag, `the birdsmouth leaves too little rafter over the plate on ${pl.id} at ${r1(pl.pitch)} degrees`);
  // Each edge's own overhang. Two that differ meet at an outside corner (the hip's tail stops on the narrower eave's
  // line and the wider eave runs on to that line); at an inside corner only when one of them is none.
  const each = edgeOverhangs(sk.edges, r.eaves ?? r.eave), eaveOnes = each.filter((_, i) => sk.edges[i].kind !== "gable");
  const oneEave = eaveOnes.every(o => Math.abs(o - eaveOnes[0]) < E);
  // (unequal pitches, every eave at one height: the overhangs differ but no eave runs past another; the eave line is the
  // skeleton's own, roof-angled.ts)
  const edgeTan = (i: number) => Math.tan((sk.edges[i].pitch ?? p) * RAD), firstEave = sk.edges.findIndex(e => e.kind === "eave");
  const levelEaves = !oneEave && angledRoof && sk.edges.every((e, i) => e.kind === "gable" || Math.abs(each[i] * edgeTan(i) - each[firstEave] * edgeTan(firstEave)) < 1e-6);
  // Each plane bears at its own plate height where they differ (r.plates); a step in one wall line takes one overhang.
  const plates = r.plates, uneven = plates !== undefined;
  if (plates) sk.edges.forEach((_, i) => {
    const before = (i + sk.edges.length - 1) % sk.edges.length;
    if (straightCorner(sk.outline, i) && Math.abs(each[before] - each[i]) > E) fail(tag, `edges ${before + 1} and ${i + 1} are in one wall line at different plate heights (a step at its corner ${i + 1}), so they take one overhang; give them the same`);
  });
  sk.edges.forEach((edge, i) => {
    const before = (i + sk.edges.length - 1) % sk.edges.length, a = each[before], b = each[i];
    if (levelEaves || edge.kind === "gable" || sk.edges[before].kind === "gable" || outsideCorner(sk.outline, i) || Math.abs(a - b) < E || a < E || b < E || sk.sides?.includes(i) || sk.sides?.includes(before)) return;
    fail(tag, `edges ${before + 1} and ${i + 1} meet at an inside corner with overhangs of ${r1(a)} and ${r1(b)}, so one eave would run over the other; give the two the same overhang, or 0 on one of them`);
  });
  const boundary = eaveOutline(sk.outline, sk.edges, each);
  // (a stepped-out wall's side under one slope has no eave line of its own when that eave is straight past it: left out
  // of the check, its two neighbours meet in one line)
  const sides = sk.sides ?? [], gone = sides.filter(i => Math.hypot(boundary[(i + 1) % boundary.length][0] - boundary[i][0], boundary[(i + 1) % boundary.length][1] - boundary[i][1]) < 1e-6);
  const keep = boundary.map((_, i) => i).filter(i => !gone.includes((i + boundary.length - 1) % boundary.length));
  const bad = outlineError(keep.map(i => boundary[i]), keep.map(i => (gone.includes(i) ? sk.edges[(i + 1) % sk.edges.length] : sk.edges[i])), plates && keep.map(i => (gone.includes(i) ? plates[(i + 1) % plates.length] : plates[i])));
  if (bad || boundary.some((a, i) => {
    const b = boundary[(i + 1) % boundary.length], oldA = sk.outline[i], oldB = sk.outline[(i + 1) % boundary.length];
    return !gone.includes(i) && dot2([b[0] - a[0], b[1] - a[1]], [oldB[0] - oldA[0], oldB[1] - oldA[1]]) <= 0;
  })) fail(tag, "the eave overhang closes or reverses a recess or makes the outline cross itself; reduce eave_overhang");
  const faces = skeletonOf(tag, sk.outline, sk.edges, p, plates ?? r.front.z, oneEave ? eaveOnes[0] ?? 0 : each, (r.dutch ?? []).map(g => ({ edge: g.edge, d: g.d })));
  // A Dutch gable: where the ridge ends on its line, and where its hips stop (its feet).
  const dutch = sk.dutch ?? [], dutchAt = (q: Vec3) => dutch.find(g => distance(q, g.gable) < 1e-4);
  const dutchFoot = (q: Vec3) => dutch.find(g => g.feet.some(f => distance(q, f) < 1e-4));
  /** The gable rafter on each Dutch gable's side planes, and its waling plate, by the gable's plane. */
  const gableRafters = new Map<string, Beam>(), walings = new Map<string, Finished>();
  // A plane's eave edges (collinear eaves share a plane): where each runs along it, and its overhang.
  // (u: where its wall's line is on the plane: 0 but for a wall stepped out or in under that plane's one slope)
  const planeEdges = new Map<string, { edge: number; lo: number; hi: number; o: number; u: number }[]>();
  sk.edges.forEach((edge, i) => {
    if (edge.kind !== "eave" || sk.sides?.includes(i)) return;
    const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
    // (with different plate heights: the plane its own coincides with, its line on that plane at that plane's height there)
    const pl = sk.planes.find(pl => (plates ? Math.abs(uOf(pl, a) - uOf(pl, b)) < E && Math.abs(pl.z0 + uOf(pl, a) * T - plates[i]) < (Math.abs(uOf(pl, a)) < E ? E : 1) : Math.abs(uOf(pl, a)) < E && Math.abs(uOf(pl, b)) < E) && dot2([b[0] - a[0], b[1] - a[1]], pl.dir) > 0);
    if (!pl) return;
    const va = dot2([a[0] - pl.a[0], a[1] - pl.a[1]], pl.dir), vb = dot2([b[0] - pl.a[0], b[1] - pl.a[1]], pl.dir);
    planeEdges.set(pl.id, [...(planeEdges.get(pl.id) ?? []), { edge: i, lo: Math.min(va, vb), hi: Math.max(va, vb), o: each[i], u: plates ? uOf(pl, a) : 0 }]);
  });
  // (a step's own plane, the higher roof's end over it: the higher edge's eave; edge -1, as it has no edge of its own)
  for (const k of sk.corners ?? []) if (!planeEdges.has(k.plane)) planeEdges.set(k.plane, [{ edge: -1, lo: 0, hi: 0, o: each[k.high], u: 0 }]);
  /** Where two plate heights meet over the walls (roofSkeleton's steps): beside a higher wall, or a line where the
   *  higher roof needs a wall or beam the outline hasn't got. */
  const steps = sk.steps ?? [], planeById = (id: string) => sk.planes.find(q => q.id === id)!;
  /** Is a plan point on a step line where one of these planes is the lower side, and which step? */
  const stepAt = (q: P2, low: string[]) => steps.find(s => low.includes(s.low) && onLine(q, s.a, s.b, 1e-3));
  /** What a member ending on a step butts, for its cut names: the higher wall, or the line the higher roof bears on. */
  const stepWho = (s: (typeof steps)[number]) => (s.wall !== null ? `edge ${s.wall + 1} wall` : `${s.high} bearing line`);
  // (eaves in one line, either side of a wing, are one roof plane: one overhang; a wall stepped out or in under one
  // slope takes the overhang that keeps that plane's eave one straight line)
  for (const list of planeEdges.values()) {
    const other = list.find(e => Math.abs(e.o - list[0].o) > E && Math.abs(e.u - list[0].u) < E);
    if (other) fail(tag, `edges ${list[0].edge + 1} and ${other.edge + 1} are in one line under one roof plane, so they take one overhang; give them the same`);
    const off = list.find(e => Math.abs(e.u - e.o - (list[0].u - list[0].o)) > 0.5);
    const want = off ? list[0].o - (list[0].u - off.u) : 0;
    if (off) fail(tag, `edge ${off.edge + 1}'s wall is ${r1(Math.abs(off.u - list[0].u))} ${off.u < list[0].u ? "out" : "in"} from edge ${list[0].edge + 1}'s under the same slope (its plate puts it on that slope), so its eave is the same straight line: ${want >= 0 ? `give it an overhang of ${r1(want)}` : `give edge ${list[0].edge + 1} an overhang of at least ${r1(list[0].u - off.u)}`}`);
  }
  /** The plane as it bears on the wall under a place along its eave: itself, but for a wall stepped out or in under its
   *  slope, whose line and plate it then starts from (the same slope). */
  const wallPlane = (pl: Plane, v: number): Plane => {
    const list = planeEdges.get(pl.id) ?? [], away = (e: { lo: number; hi: number }) => Math.max(e.lo - v, v - e.hi, 0);
    const e = list.reduce((best, x) => (away(x) < away(best) - E ? x : best), list[0]);
    return !e || Math.abs(e.u) < E ? pl : { ...pl, a: [pl.a[0] + pl.up[0] * e.u, pl.a[1] + pl.up[1] * e.u], z0: pl.z0 + e.u * T };
  };
  /** The overhang of a plane's eave at a place along it (the nearest of its edges, past their ends). */
  const eaveAt = (pl: Plane, v: number) => {
    const list = planeEdges.get(pl.id) ?? [];
    const away = (e: { lo: number; hi: number }) => Math.max(e.lo - v, v - e.hi, 0);
    return list.reduce((best, e) => (away(e) < away(best) - E ? e : best), list[0])?.o ?? 0;
  };
  // Beside a wall with no eave at an inside corner, the other wall's eave ends against that wall's outside face: a
  // rafter with a tail may not stand across that face.
  const wallFaces: { plane: string; v: number }[] = [];
  sk.edges.forEach((edge, i) => {
    const before = (i + sk.edges.length - 1) % sk.edges.length;
    if (edge.kind !== "eave" || sk.edges[before].kind !== "eave" || outsideCorner(sk.outline, i) || (each[i] < E) === (each[before] < E)) return;
    const eaved = each[i] < E ? before : i, corner = sk.outline[i];
    const pl = sk.planes.find(pl => (planeEdges.get(pl.id) ?? []).some(e => e.edge === eaved));
    if (pl) wallFaces.push({ plane: pl.id, v: dot2([corner[0] - pl.a[0], corner[1] - pl.a[1]], pl.dir) });
  });
  // A stationary boundary can carry the two continuing side slopes. A third
  // face or a diagonal arriving there needs end framing which this maker cannot describe.
  sk.edges.forEach((edge, i) => {
    if (edge.kind !== "gable") return;
    const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
    const truncates = sk.faces.some(f => {
      const pl = sk.planes.find(pl => pl.id === f.plane)!;
      if (Math.abs(dot2(pl.dir, [b[0] - a[0], b[1] - a[1]])) < E) return false;
      return f.points.some((q, j) => onLine(q, a, b) && onLine(f.points[(j + 1) % f.points.length], a, b) && Math.hypot(q[0] - f.points[(j + 1) % f.points.length][0], q[1] - f.points[(j + 1) % f.points.length][1]) > E);
    });
    const diagonal = sk.lines.some(l => l.kind !== "ridge" && [l.a, l.b].some(q => q[2] > r.front.z + E && onLine(xy(q), a, b)));
    if (truncates || diagonal) fail(tag, `gable edge ${i + 1} truncates a roof face or diagonal; its end framing isn't built yet`);
  });
  const finished: Finished[] = [], hosts: Beam[] = [], leftOut: string[] = [], results: OverrideResult[] = [], centres: Record<string, number> = {};
  /** A rafter the roof's shape places, which the others on its plane are set out from: a crown end rafter, a rafter at
   *  the end of a ridge, a gable's end rafter (its centres run from the gable's own line, datum). */
  type Anchor = { pl: Plane; v: number; datum: number; id: string; what: string; virtual?: boolean };
  const anchors: Anchor[] = [];
  // (a half-millimetre place has the same name after a rigid turn of the outline)
  const stationName = (v: number) => { const half = Math.round(v * 2) / 2; return Math.round(Math.abs(v - half) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v)) ? half : v); };
  const solids = new WeakMap<ModelPart, ReturnType<typeof buildPart>>();
  // (two solids whose boxes are more than a touch apart can't overlap or touch: no need to test their faces)
  const apart = (a: ReturnType<typeof buildPart>, b: ReturnType<typeof buildPart>) => a.bbox.min.some((v, i) => v > b.bbox.max[i] + 0.05 || a.bbox.max[i] < b.bbox.min[i] - 0.05);
  const solidOf = (part: ModelPart) => { let solid = solids.get(part); if (!solid) { solid = buildPart(part); solids.set(part, solid); } return solid; };
  const add = (b: Beam) => { const f = fitRoofFaces(b, finished); finished.push(f); hosts.push(b); };
  function finiteButt(beam: Beam, host: Finished, preferred: EndFace): EndFace {
    const dir = direction(beam), sign = preferred.end === "high" ? 1 : -1;
    const hostSolid = solidOf(host.part);
    // A side plane may miss the finite cap entirely. Use a finished host face
    // only when the resulting guest really touches that face at the intended end.
    const alternatives = hostSolid.polys.filter(p => Math.abs(p.p.n[2]) < E).map(p => ({
      n: [-p.p.n[0], -p.p.n[1]] as P2, d: -p.p.w, against: host.beam.id, end: preferred.end,
    }));
    for (const face of [preferred, ...alternatives]) {
      if (dot2(face.n, dir) * sign <= E) continue;
      try {
        const trial = finish(r, { ...beam, faces: [...beam.faces, face] }), solid = solidOf(trial.part);
        if (volumeOf(intersect(solid.polys, hostSolid.polys)) > 0.1) continue;
        if (contactOf(solid.polys, hostSolid.polys)?.faces.some(f => dot2(xy(f.n), dir) * sign > E)) return face;
      } catch (e) { if (!(e instanceof RoofError) || !consumedBeams.has(e)) throw e; }
    }
    // Preserve the consumed-insert handling; the final contact check rejects a
    // surviving member whose end cannot be described by a finite butt face.
    return preferred;
  }
  function trimGables(beam: Beam) {
    if (!sk.edges.some(edge => edge.kind === "gable")) return;
    const plan = finish(r, beam).member.plan, winding = Math.sign(area(sk.outline)), dir = direction(beam);
    sk.edges.forEach((edge, i) => {
      if (edge.kind !== "gable") return;
      const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const along: P2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const n: P2 = [winding * along[1], -winding * along[0]], d = dot2(n, a);
      const strip = clip(clip(plan, along, dot2(along, b)), [-along[0], -along[1]], -dot2(along, a));
      if (!strip.some(q => dot2(n, q) > d + E) || !strip.some(q => dot2(n, q) <= d + E)) return;
      if (!beam.faces.some(f => f.against === `gable-${i + 1}`)) beam.faces.push({ n, d, against: `gable-${i + 1}`, end: dot2(n, dir) > 0 ? "high" : "low" });
    });
  }
  /** Where two plate heights meet: a member of a higher roof whose tail lies over a lower roof (that roof's eave carried
   *  on over it, or the lower eave under it) is cut away below the lower roof's top, past its own plane's eave line, so
   *  the lower roof's rafters run on under it. */
  function addWedges(beam: Beam) {
    const owners: string[] = beam.line?.planes ?? (beam.plane ? [beam.plane] : []);
    const sides = (o: NonNullable<RoofSkeleton["over"]>[number]) => (o.above ? { high: o.plane, low: o.other } : { high: o.other, low: o.plane });
    const near = (faces.over ?? []).filter(o => owners.includes(sides(o).high) && !owners.includes(sides(o).low));
    if (!near.length) return;
    const plan = finish(r, beam).member.plan;
    for (const o of near) {
      const { high, low } = sides(o);
      if (beam.wedges?.some(w => w.low === low && w.past === high) || overlapDepth(plan, o.points) <= 0.5) continue;
      const hp = planeById(high), lp = planeById(low);
      (beam.wedges ??= []).push({ n1: [-hp.up[0], -hp.up[1], 0], d1: -dot2(hp.up, hp.a), n2: [T * lp.up[0], T * lp.up[1], -1], d2: -(lp.z0 + top0 - T * dot2(lp.up, lp.a)), low, past: high });
    }
  }
  function fitRoofFaces(beam: Beam, candidates: Finished[]): Finished {
    if (uneven) addWedges(beam);
    let result = fitAgainstHosts(beam, candidates);
    let changed = false;
    const owners: string[] = beam.line?.planes ?? (beam.plane ? [beam.plane] : []);
    const adjacent = new Set(faces.lines.filter(l => l.kind !== "valley" && l.planes.some(id => owners.includes(id))).flatMap(l => l.planes).filter(id => !owners.includes(id)));
    const dir = direction(beam), slope = (beam.b[2] - beam.a[2]) / Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]);
    // An explicitly extended cap can reach faces beyond its original node.
    // Test the finite footprint against every face it reaches, too.
    for (const other of sk.planes.filter(p => beam.kind === "ridge" ? !owners.includes(p.id) : adjacent.has(p.id))) {
      if (beam.roofCuts?.some(f => f.plane === other.id)) continue;
      const excess: P2[] = [];
      for (const f of faces.faces.filter(f => f.plane === other.id && Math.abs(area(f.points)) > E)) {
        let overlap = result.member.plan;
        const sign = Math.sign(area(f.points));
        for (let i = 0; i < f.points.length && overlap.length; i++) {
          const a = f.points[i], b = f.points[(i + 1) % f.points.length];
          const n: P2 = [sign * (b[1] - a[1]), -sign * (b[0] - a[0])];
          overlap = clip(overlap, n, dot2(n, a));
        }
        if (Math.abs(area(overlap)) > E) excess.push(...overlap.filter(q => beam.a[2] + beam.top0 + dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir) * slope > other.z0 + top0Of(other) + uOf(other, q) * tanOf(other) + E));
      }
      if (excess.length) {
        const station = excess.reduce((sum, q) => sum + dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir), 0) / excess.length;
        const end = station < Math.hypot(beam.b[0] - beam.a[0], beam.b[1] - beam.a[1]) / 2 ? "low" : "high", To = tanOf(other);
        (beam.roofCuts ??= []).push({ n: [-To * other.up[0], -To * other.up[1], 1], d: other.z0 + top0Of(other) - To * dot2(other.up, other.a), plane: other.id, end });
        changed = true;
      }
    }
    if (changed) result = fitAgainstHosts(beam, candidates);
    return result;
  }
  function fitAgainstHosts(beam: Beam, candidates: Finished[]): Finished {
    trimGables(beam);
    let result = finish(r, beam), solid = buildPart(result.part);
    for (const host of candidates) {
      const hostSolid = solidOf(host.part);
      if (solid.bbox.min.some((v, i) => v >= hostSolid.bbox.max[i] || solid.bbox.max[i] <= hostSolid.bbox.min[i])) continue;
      const overlap = intersect(solid.polys, hostSolid.polys);
      if (volumeOf(overlap) <= 0.1) continue;
      const dir = direction(beam), station = (q: Vec3) => dot2([q[0] - beam.a[0], q[1] - beam.a[1]], dir);
      const ownStations = solid.polys.flatMap(p => p.v).map(station), jointStations = overlap.flatMap(p => p.v).map(station);
      // A long host's centre can be beside the opposite end of a short guest.
      // Classify the actual finite overlap in the guest's finished interval.
      const mid = (Math.min(...ownStations) + Math.max(...ownStations)) / 2;
      const jointU = jointStations.reduce((sum, u) => sum + u, 0) / jointStations.length;
      const ends = (beam.setout ?? [beam.a, beam.b]).map(station), lo = Math.min(...ends), hi = Math.max(...ends);
      // Stock extending past a node cannot move a low joint to the high end
      // (or the reverse). Within the set-out interval use the finite overlap.
      const end = jointU < lo - E ? "low" : jointU > hi + E ? "high" : jointU < mid ? "low" : "high";
      const point = beam.setout?.[end === "low" ? 0 : 1] ?? (end === "low" ? beam.a : beam.b);
      const face = butt(host.beam, point, end === "low" ? dir : [-dir[0], -dir[1]], end);
      if (Math.abs(dot2(face.n, dir)) < E) fail(tag, `${beam.id} overlaps ${host.beam.id} along its side; give a different rafter station`);
      face.end = dot2(face.n, dir) < 0 ? "low" : "high";
      beam.faces.push(finiteButt(beam, host, face));
      result = finish(r, beam); solid = buildPart(result.part);
    }
    return result;
  }
  /** A hip's or valley's two planes, each with |sin| and |cos| of the plan angle from its eave to the line: up . along
   *  and up . across (along: the line's plan direction). Square on plan with one pitch, the old 45-degree values. */
  const lineSides = (line: RoofLine) => {
    const len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]), d: P2 = [(line.b[0] - line.a[0]) / len, (line.b[1] - line.a[1]) / len];
    const [pp, qq] = line.planes.map(id => sk.planes.find(q => q.id === id)!);
    const square = Math.abs(dot2(pp.up, qq.up)) < 1e-9 && Math.abs(pp.pitch - qq.pitch) < E;
    return { square, sides: [pp, qq].map(pl => ({ pl, sin: Math.abs(dot2(pl.up, d)), cos: Math.abs(dot2(pl.up, [-d[1], d[0]])) })) };
  };
  const makeBeam = (line: RoofLine): Beam => {
    const sz = r[line.kind]!, len = Math.hypot(line.b[0] - line.a[0], line.b[1] - line.a[1]), pitchH = Math.atan2(line.b[2] - line.a[2], len) / RAD;
    // A dropped hip, its top square: lowered until neither top arris stands above its plane. Each plane falls away from
    // the centre line by tan(its pitch) times up . across per mm across, so half the thickness times the larger of the
    // two (square on plan at one pitch: tan(pitch) / sqrt(2), as planesMeet has it).
    const shape = line.kind === "ridge" ? undefined : lineSides(line);
    const dropped = line.kind === "hip" ? (shape!.square ? sz.t / 2 * planesMeet(p, p, 1).dropPer1 : sz.t / 2 * Math.max(...shape!.sides.map(s => Math.tan(s.pl.pitch * RAD) * s.cos))) : 0;
    // (with unequal pitches each plane's rafters stand their own height over its set-out line: a hip's top is lowered
    // until neither arris stands above its plane's rafters' tops, a valley's centre line and a ridge's arrises go under
    // both; its drop is then how far below the lower plane's rafters' top over its line it is. At one pitch, as before)
    const planesOf = line.planes.map(id => planeById(id)), onePitch = planesOf.every(pl => pl.pitch === p);
    const lineTop0 = line.kind === "ridge" ? (onePitch ? top0 - sz.t / 2 * T : Math.min(...planesOf.map(pl => top0Of(pl) - sz.t / 2 * tanOf(pl))))
      : onePitch ? top0 - dropped : line.kind === "hip" ? Math.min(...shape!.sides.map(s => top0Of(s.pl) - sz.t / 2 * tanOf(s.pl) * s.cos)) : Math.min(...planesOf.map(top0Of));
    const drop = line.kind === "hip" && !onePitch ? Math.min(...planesOf.map(top0Of)) - lineTop0 : dropped;
    // (its foot on a plate: with different plate heights, on one of its planes' own eave lines, a wall or a beam line)
    const bird = uneven ? line.kind !== "ridge" && line.planes.some(id => Math.abs(uOf(planeById(id), xy(line.a))) < 1e-4) : line.a[2] <= r.front.z + E && line.kind !== "ridge";
    if (line.kind !== "ridge" && sz.D / Math.cos(pitchH * RAD) - (onePitch ? top0 - drop : lineTop0) >= sz.D / Math.cos(pitchH * RAD) * 2 / 3) fail(tag, `${line.id}'s birdsmouth leaves too little depth`);
    // Construct the complete seat in stock, even when the finished peak trims it
    // part way along. The final end faces, rather than this allowance, define the length.
    const seatEnd = bird ? (onePitch ? sz.D / Math.cos(pitchH * RAD) - top0 + drop : sz.D / Math.cos(pitchH * RAD) - lineTop0) / Math.tan(pitchH * RAD) : -Infinity;
    // (its stock runs out past the wider of the two eaves at its corner; its tail's cheeks are cut to each eave's own line.
    // In plan along it, an eave o out is o / (up . along) from its foot: o sqrt 2 square on plan at one pitch)
    const out = bird ? Math.max(...cornerEaves(line)) : 0;
    const past = !bird ? 0 : shape!.square ? out * Math.SQRT2 : Math.max(...cornerEaves(line).map((o, k) => o / Math.max(shape!.sides[k].sin, 1e-6)));
    return { id: line.id, name: line.kind === "ridge" ? "Ridge" : line.kind === "hip" ? "Hip" : "Valley", kind: line.kind, a: line.a, b: line.b, depth: sz.D, thick: sz.t, top0: lineTop0, low: line.kind === "ridge" ? -t / 2 : bird ? -past - sz.t : -sz.t * 2, high: Math.max(len + (line.kind === "ridge" ? t / 2 : sz.t * 2), seatEnd + 1), bird, drop, faces: [], line, tail: "plumb", ...(bird ? { eave: Math.min(...cornerEaves(line)) } : {}) };
  };
  /** The two eaves' overhangs at the plate corner a hip or a valley starts from. */
  const cornerEaves = (line: RoofLine) => line.planes.map(id => {
    const pl = sk.planes.find(p => p.id === id)!;
    // (a valley whose foot is on a line where the higher roof bears with no wall under it ends on that line: the lower
    // roof's rafters run on under the higher eave there)
    if (uneven && line.kind === "valley" && steps.some(s => s.wall === null && s.high === id && line.planes.includes(s.low) && onLine(xy(line.a), s.a, s.b, 1e-3))) return 0;
    return eaveAt(pl, dot2([line.a[0] - pl.a[0], line.a[1] - pl.a[1]], pl.dir));
  });
  const valleysAt = (point: Vec3) => sk.lines.filter(l => l.kind === "valley" && atNode(point, l));
  const orderNumber = (a: number, b: number) => Math.abs(a - b) < 1e-4 ? 0 : a - b;
  const ridges = sk.lines.filter(l => l.kind === "ridge").sort((a, b) => orderNumber(b.a[2], a.a[2]) || orderNumber(b.length, a.length) || a.id.localeCompare(b.id));
  for (const [i, a] of ridges.entries()) for (const b of ridges.slice(i + 1)) {
    const da = [a.b[0] - a.a[0], a.b[1] - a.a[1]], db = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
    const det = da[0] * db[1] - da[1] * db[0];
    if (Math.abs(det) < E) continue;
    const dx = b.a[0] - a.a[0], dy = b.a[1] - a.a[1];
    const u = (dx * db[1] - dy * db[0]) / det, v = (dx * da[1] - dy * da[0]) / det;
    if (u <= 0 || u >= 1 || v <= 0 || v >= 1) continue;
    const point = a.a.map((x, k) => x + u * (a.b[k] - x)) as Vec3;
    if (onRoofLine(point, b) && !atNode(point, a) && !atNode(point, b)) fail(tag, `interior ridge crossing ${a.id} / ${b.id} needs an explicit split ridge assembly; that assembly isn't built yet`);
  }
  const junctions: { through: RoofLine; incoming: RoofLine; point: Vec3 }[] = [];
  for (const through of ridges) for (const incoming of ridges.filter(l => l !== through)) for (const point of [incoming.a, incoming.b]) {
    if (!onRoofLine(point, through) || atNode(point, through)) continue;
    if (!r.input.ridge_junctions?.some(j => j.through === through.id && j.incoming === incoming.id)) fail(tag, `give ridge_junctions with through ${through.id} and incoming ${incoming.id} to confirm the T ridge assembly`);
    junctions.push({ through, incoming, point });
  }
  for (const j of r.input.ridge_junctions ?? []) if (!junctions.some(q => q.through.id === j.through && q.incoming.id === j.incoming)) fail(tag, `ridge junction ${j.through} / ${j.incoming} does not match a T with that through ridge; an interrupted through ridge isn't built yet`);
  // Build the explicitly continuous host first, even when its incoming ridge is longer.
  const pending = ridges.slice(), ordered: RoofLine[] = [];
  while (pending.length) {
    const index = pending.findIndex(l => !junctions.some(j => j.incoming === l && pending.includes(j.through)));
    if (index < 0) fail(tag, "the ridge junction choices form a cycle");
    ordered.push(pending.splice(index, 1)[0]);
  }
  for (const line of ordered) {
    const b = makeBeam(line), dir = direction(b);
    for (const [point, end] of [[line.a, "low"], [line.b, "high"]] as const) {
      // (on a Dutch gable's line: finished flush with the gable rafters' outside faces, on that line)
      if (dutchAt(point)) { if (end === "low") b.low = 0; else b.high = line.length; continue; }
      if (r.input.compound_cap_extension_mm !== undefined && valleysAt(point).length >= 2) {
        if (end === "low") b.low = -r.input.compound_cap_extension_mm;
        else b.high = line.length + r.input.compound_cap_extension_mm;
      }
      const host = hosts.find(h => h.line && onRoofLine(point, h.line));
      if (host) b.faces.push(butt(host, point, end === "low" ? dir : [-dir[0], -dir[1]], end));
      // (a lower roof's ridge that ends against a higher wall's line, or the line where a higher roof bears: cut square
      // to it there; the wall or beam it butts isn't a member)
      const st = uneven && !host ? stepAt(xy(point), line.planes) : undefined;
      if (st) { const hp = planeById(st.high); b.faces.push({ n: [hp.up[0], hp.up[1]], d: dot2(hp.up, hp.a), against: stepWho(st), end }); (b.onStep ??= []).push(end); }
      // Stationary gable: trim the cap to the outline.
      sk.edges.forEach((edge, i) => {
        if (edge.kind !== "gable" || !onLine(xy(point), sk.outline[i], sk.outline[(i + 1) % sk.outline.length])) return;
        if (end === "low") b.low = 0; else b.high = line.length;
      });
      for (const pl of sk.planes) {
        if (line.planes.includes(pl.id) || dot2(pl.up, dir) * (end === "low" ? 1 : -1) < E) continue;
        const u = uOf(pl, xy(point)), v = dot2([point[0] - pl.a[0], point[1] - pl.a[1]], pl.dir);
        const Tp = tanOf(pl);
        if (Math.abs(pl.z0 + u * Tp - point[2]) > E || !faceRuns(faces, pl, v).some(([lo, hi]) => u >= lo - E && u <= hi + E)) continue;
        (b.roofCuts ??= []).push({ n: [-Tp * pl.up[0], -Tp * pl.up[1], 1], d: pl.z0 + top0Of(pl) - Tp * dot2(pl.up, pl.a), plane: pl.id, end });
      }
    }
    add(b);
  }
  // Crown ends sit square to an end eave on each ridge node. They also give the hips a real side to butt.
  const crowns = new Map<string, { plane: Plane; v: number; hi: number; ridge: Beam }>();
  for (const ridge of hosts.slice()) for (const node of [ridge.a, ridge.b]) for (const pl of sk.planes) {
    // (a ridge's end on a Dutch gable's line: its hip end's crown runs up to the waling plate, made with its rafters)
    if (dutchAt(node)) continue;
    if (Math.abs(dot2(pl.up, direction(ridge))) < 1 - E) continue;
    const v = dot2([node[0] - pl.a[0], node[1] - pl.a[1]], pl.dir), hi = uOf(pl, xy(node));
    if (hi < 1 || !faceRuns(faces, pl, v).some(([lo, h]) => lo < E && Math.abs(h - hi) < 1e-4)) continue;
    // A half-millimetre tie has the same id after a rigid transform. Correct
    // machine round-off at the tie before applying the existing rounding rule.
    const half = Math.round(v * 2) / 2;
    const idStation = Math.abs(v - half) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v)) ? half : v;
    const key = `${pl.id}-crown-${Math.round(idStation)}`;
    if (crowns.has(key)) continue;
    crowns.set(key, { plane: pl, v, hi, ridge });
    // (on the wall under it: a wall stepped out under the plane's slope starts it further out and lower)
    const wp = wallPlane(pl, v), a: Vec3 = [wp.a[0] + wp.dir[0] * v, wp.a[1] + wp.dir[1] * v, wp.z0], away: P2 = [-pl.up[0], -pl.up[1]], o = eaveAt(pl, v);
    add({ id: key, kind: "crown_rafter", name: "Crown end rafter", a, b: node, depth: D, thick: t, top0: top0Of(pl), low: -o, high: uOf(wp, xy(node)) + t * 2, bird: true, drop: 0, faces: [butt(ridge, node, away, "high")], plane: pl.id, centre: v, tail: o > 0 ? r.tail : "plumb", eave: o });
    const crownCuts = finished.at(-1)!.member.cutting!;
    crownCuts.setout_ends = [[a[0] - pl.up[0] * o, a[1] - pl.up[1] * o, a[2] - o * tanOf(pl)], node];
    crownCuts.setout_length_mm = distance(...crownCuts.setout_ends);
    anchors.push({ pl, v, datum: v, id: key, what: "crown end rafter" });
  }
  // A common rafter each side at each end of a ridge, square to it, where the plane runs from its eave to that end:
  // with the crown they are what the rest is set out from, and a hip is cut into the corner between them. Where two
  // ridges meet at a corner, the crown of one is already the rafter at the end of the other.
  if (r.rafters.rule !== "corner") for (const ridge of hosts.filter(h => h.kind === "ridge")) for (const node of [ridge.a, ridge.b]) for (const id of ridge.line!.planes) {
    // (a ridge's end on a Dutch gable's line has its gable rafters instead, below)
    if (dutchAt(node)) continue;
    const pl = sk.planes.find(p => p.id === id)!;
    if (sk.edges.some((edge, i) => edge.kind === "gable" && onLine(xy(node), sk.outline[i], sk.outline[(i + 1) % sk.outline.length]))) continue;
    const v = dot2([node[0] - pl.a[0], node[1] - pl.a[1]], pl.dir), hi = uOf(pl, xy(node));
    if (hi < 1 || !faceRuns(faces, pl, v).some(([lo, h]) => lo < E && Math.abs(h - hi) < 1e-4)) continue;
    // (its whole width runs up from the eave: not where a valley starts at an inside corner beside it)
    if ([-t / 2, t / 2].some(d => !faceRuns(faces, pl, v + d).some(([lo]) => lo < E))) continue;
    const key = `${pl.id}-r${stationName(v)}`, near = anchors.find(q => q.pl.id === pl.id && Math.abs(q.v - v) < Math.max(2 * t, t + 20) - E);
    // (the same place as a crown already there: that crown is this rafter; a short ridge's two ends too close: one)
    if (near) { if (Math.abs(near.v - v) > 0.5) leftOut.push(`${key}: left out, ${r1(Math.abs(near.v - v) - t)} mm clear of ${near.what} ${near.id} (less than one rafter, ${r1(t)} mm)`); continue; }
    const wp = wallPlane(pl, v), a: Vec3 = [wp.a[0] + wp.dir[0] * v, wp.a[1] + wp.dir[1] * v, wp.z0], away: P2 = [-pl.up[0], -pl.up[1]], o = eaveAt(pl, v);
    try {
      add({ id: key, kind: "rafter", name: "Common rafter", a, b: node, setout: [[a[0] - pl.up[0] * o, a[1] - pl.up[1] * o, a[2] - o * tanOf(pl)], node], depth: D, thick: t, top0: top0Of(pl), low: -o, high: uOf(wp, xy(node)) + t * 2, bird: true, drop: 0, faces: [butt(ridge, node, away, "high")], plane: pl.id, centre: v, tail: o > 0 ? r.tail : "plumb", ridgeEnd: true, eave: o, step: 0 });
    } catch (e) {
      // (an end no rafter can be fitted to as it stands: said, and the plane is set out from what else it has)
      if (!(e instanceof RoofError)) throw e;
      leftOut.push(`${key}: left out, a rafter does not fit at that end of ${ridge.id}`);
      continue;
    }
    centres[key] = v;
    anchors.push({ pl, v, datum: v, id: key, what: "ridge-end rafter" });
  }
  // A Dutch gable: a common rafter each side at the gable's line, plate to ridge, its outside face on that line (the
  // gable rafters: what the side planes are set out from at that end, and what the hips are cut against); and its hip
  // end's crown, which the rest of that plane is set out from, running up to the waling plate with the hip end's rafters.
  const dutchCrowns: { id: string; pl: Plane; v: number }[] = [], vOn = (pl: Plane, q: P2) => dot2([q[0] - pl.a[0], q[1] - pl.a[1]], pl.dir);
  for (const g of dutch) {
    const P = planeById(g.plane), ridge = hosts.find(h => h.kind === "ridge" && h.line && [h.line.a, h.line.b].some(q => distance(q, g.gable) < 1e-4));
    if (!ridge) fail(tag, `the ridge doesn't reach edge ${g.edge + 1}'s Dutch gable; give a different width`);
    for (const id of g.sides) {
      const pl = planeById(id), into = Math.sign(dot2(pl.dir, P.up)), v = vOn(pl, xy(g.gable)) + into * t / 2;
      const top: Vec3 = [g.gable[0] + P.up[0] * t / 2, g.gable[1] + P.up[1] * t / 2, g.gable[2]];
      const wp = wallPlane(pl, v), a: Vec3 = [wp.a[0] + wp.dir[0] * v, wp.a[1] + wp.dir[1] * v, wp.z0], away: P2 = [-pl.up[0], -pl.up[1]], o = eaveAt(pl, v), key = `${pl.id}-r${stationName(v)}`;
      const beam: Beam = { id: key, kind: "rafter", name: "Gable rafter", a, b: top, setout: [[a[0] - pl.up[0] * o, a[1] - pl.up[1] * o, a[2] - o * T], top], depth: D, thick: t, top0, low: -o, high: uOf(wp, xy(top)) + t * 2, bird: true, drop: 0, faces: [butt(ridge!, top, away, "high")], plane: pl.id, centre: v, tail: o > 0 ? r.tail : "plumb", eave: o, step: 0 };
      try { add(beam); } catch (e) { if (e instanceof RoofError) fail(tag, `edge ${g.edge + 1}'s Dutch gable: its gable rafter on ${pl.id} can't be made there (${e.message.replace(`${tag}: `, "").replace(/\.$/, "")})`); throw e; }
      gableRafters.set(`${g.plane}-${id}`, beam);
      centres[key] = v;
      anchors.push({ pl, v, datum: v, id: key, what: "gable rafter" });
    }
    const v = vOn(P, xy(g.gable)), half = Math.round(v * 2) / 2, key = `${P.id}-crown-${Math.round(Math.abs(v - half) <= 32 * Number.EPSILON * Math.max(1, Math.abs(v)) ? half : v)}`;
    dutchCrowns.push({ id: key, pl: P, v });
    anchors.push({ pl: P, v, datum: v, id: key, what: "crown end rafter" });
  }
  // Valleys first at a broken hip node. At all other nodes the ridge or crown has already claimed the joint.
  const diagonal = sk.lines.filter(l => l.kind !== "ridge").sort((a, b) => (a.kind === "valley" ? 0 : 1) - (b.kind === "valley" ? 0 : 1) || orderNumber(b.b[2], a.b[2]) || a.id.localeCompare(b.id));
  for (const line of diagonal) {
    try {
      const b = makeBeam(line), dir = direction(b);
      // (the member as it stands, made again only after a cut is added)
      let trialSolid: ReturnType<typeof buildPart> | null = null;
      for (const [point, end] of [[line.a, "low"], [line.b, "high"]] as const) {
        // (a Dutch gable's hip stops at the gable's foot: one cheek cut against its gable rafter's outside face)
        const foot = end === "high" ? dutchFoot(point) : undefined;
        if (foot) {
          const P = planeById(foot.plane), side = line.planes.find(id => id !== foot.plane)!;
          b.faces.push({ n: [P.up[0], P.up[1]], d: dot2(P.up, P.a) + foot.d, against: gableRafters.get(`${foot.plane}-${side}`)!.id, end: "high" });
          continue;
        }
        const toward: P2 = end === "low" ? dir : [-dir[0], -dir[1]];
        // (where rafters at a ridge's end stand, a hip is cut into the corner between them: the crown and those
        // rafters first, then the ridge, whose side is the crown's side there)
        const here = hosts.filter(h => h.line && onRoofLine(point, h.line) || (h.kind === "crown_rafter" || h.ridgeEnd) && distance(h.b, point) < 1e-4);
        for (const host of line.kind === "hip" && end === "high" && here.some(h => h.ridgeEnd) ? [...here.filter(h => !h.line), ...here.filter(h => h.line)] : here) {
          // A crown is contained in its ridge's strip at the node; their common side is one face.
          // (a broken hip's square foot, below: what meets it there is cut against that foot; two diagonals mitred
          // together at their tops, below: the second is cut on the first one's mitre)
          const foot = host.line && distance(point, host.line.a) < 1e-4 ? host.faces.find(f => f.against === "foot") : undefined;
          const mitre = host.line && end === "high" && distance(point, host.line.b) < 1e-4 ? host.faces.find(f => f.against === line.id && f.end === "high") : undefined;
          const face: EndFace = foot ? { n: [-foot.n[0], -foot.n[1]], d: -foot.d, against: host.id, end } : mitre ? { n: [-mitre.n[0], -mitre.n[1]], d: -mitre.d, against: host.id, end } : butt(host, point, toward, end);
          if (b.faces.some(f => Math.hypot(f.n[0] - face.n[0], f.n[1] - face.n[1]) < E && Math.abs(f.d - face.d) < E)) continue;
          const actualHost = finished.find(f => f.beam === host)!;
          trialSolid ??= buildPart(finish(r, b).part);
          const hostSolid = solidOf(actualHost.part);
          if (!apart(trialSolid, hostSolid) && volumeOf(intersect(trialSolid.polys, hostSolid.polys)) > 0.1) { b.faces.push(finiteButt(b, actualHost, face)); trialSolid = null; }
        }
      }
      // (on the skeleton's path, where diagonals meet at their tops with nothing there yet, as a bay's two valleys and its
      // hip do under the main roof: this one is mitred with the one coming most nearly the other way, of its own kind
      // first, on the vertical plane halfway between them; that one is cut on the same plane, and the rest against both)
      const planDir = (l: RoofLine): P2 => { const k = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]); return [(l.b[0] - l.a[0]) / k, (l.b[1] - l.a[1]) / k]; };
      const partner = angledRoof && !b.faces.some(f => f.end === "high") ? diagonal.filter(l => l !== line && distance(l.b, line.b) < 1e-4 && !hosts.some(h => h.line === l)).sort((p, q) => Number(p.kind !== line.kind) - Number(q.kind !== line.kind) || dot2(planDir(p), dir) - dot2(planDir(q), dir))[0] : undefined;
      if (partner) {
        const m: P2 = [dir[0] - planDir(partner)[0], dir[1] - planDir(partner)[1]], k = Math.hypot(m[0], m[1]);
        if (k > 1e-6) b.faces.push({ n: [m[0] / k, m[1] / k], d: dot2([m[0] / k, m[1] / k], xy(line.b)), against: partner.id, end: "high" });
      }
      if (!b.faces.some(f => f.end === "high")) b.faces.push({ n: dir, d: dot2(dir, xy(line.b)), against: "peak", end: "high" });
      // (on the skeleton's path: a broken hip whose foot is where two hips from a splayed corner meet, nothing there
      // yet, is cut square there; those hips, made after it, are cut against its foot)
      if (angledRoof && !b.bird && !b.faces.some(f => f.end === "low")) b.faces.push({ n: [-dir[0], -dir[1]], d: -dot2(dir, xy(line.a)), against: "foot", end: "low" });
      if (b.bird) {
        // The corner tail is cut against both eave faces, making its two real cheek cuts. With two different
        // overhangs each face is on its own eave's line: the tail stops on the narrower eave's.
        const outs = cornerEaves(line);
        for (const [k, id] of line.planes.entries()) {
          const pl = sk.planes.find(p => p.id === id)!;
          b.faces.push({ n: [-pl.up[0], -pl.up[1]], d: -dot2(pl.up, pl.a) + outs[k], against: `tail-${id}`, end: "low" });
        }
      }
      add(b);
    } catch (e) {
      // A short broken diagonal can be wholly inside one already fitted ridge's
      // footprint. Its end cuts then leave no insert, rather than an invalid roof.
      const covered = finished.some(f => f.beam.kind === "ridge" && [line.a, line.b].every(q => {
        const plan = f.member.plan, signs = plan.map((a, i) => {
          const b = plan[(i + 1) % plan.length];
          return (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
        });
        return signs.every(v => v >= -E) || signs.every(v => v <= E);
      }));
      if (!(e instanceof RoofError) || !consumedBeams.has(e) || !covered) throw e;
      leftOut.push(`${line.id}: diagonal is inside a fitted ridge joint; no timber remains after its end cuts`);
    }
  }
  // A Dutch gable's waling plate: level along the gable's foot on its hip end's side, its outside face on the gable's
  // line, its top bevelled to the underside of the hip end's rafters, which land on it; its ends cut against the hips.
  for (const g of dutch) {
    const P = planeById(g.plane), [Dw, tw] = r.dutch!.find(q => q.edge === g.edge)!.trimmer ?? [D, t];
    // (the underside of the hip end's rafters at the gable's line: the waling plate's top there)
    const under = P.z0 + g.d * T + top0 - D / c, back = (q: Vec3): Vec3 => [q[0] - P.up[0] * tw / 2, q[1] - P.up[1] * tw / 2, under];
    const a = back(g.feet[0]), b = back(g.feet[1]), len = distance(a, b), past = 2 * ((r.hip?.t ?? t) + tw);
    const beam: Beam = { id: `${P.id}-waling`, kind: "beam", name: "Waling plate", a, b, depth: Dw, thick: tw, top0: 0, low: -past, high: len + past, bird: false, drop: 0, faces: [], roofCuts: [{ n: [-T * P.up[0], -T * P.up[1], 1], d: P.z0 + top0 - D / c - T * dot2(P.up, P.a), plane: P.id, end: "high" }], tail: "plumb" };
    try { add(beam); } catch (e) { if (e instanceof RoofError) fail(tag, `edge ${g.edge + 1}'s Dutch gable: its waling plate can't be made there (${e.message.replace(`${tag}: `, "").replace(/\.$/, "")}); give a different width`); throw e; }
    walings.set(g.plane, finished.at(-1)!);
  }
  for (const f of finished.filter(f => f.beam.kind !== "ridge")) {
    const axis = f.beam.b.map((v, i) => v - f.beam.a[i]) as Vec3, length = Math.hypot(...axis);
    const contacts = finished.filter(h => h !== f && !apart(solidOf(f.part), solidOf(h.part))).flatMap(h => contactOf(solidOf(f.part).polys, solidOf(h.part).polys)?.faces ?? []);
    for (const end of ["low", "high"] as const) {
      if ((end === "low" && f.plateBearing) || f.beam.onStep?.includes(end)) continue;
      if (!contacts.some(face => dot(axis, face.n) / length * (end === "low" ? -1 : 1) > E)) fail(tag, `${f.beam.id} has no finite member contact at its ${end} end${end === "low" ? " and no finite plate bearing" : ""}; its end assembly isn't built yet`);
    }
  }
  const hostFinished = finished.slice();
  /** own: placed by one of his own changes, which the set-out's leaving-out rules do not touch. */
  type Place = { id: string; pl: Plane; v: number; fixed?: boolean; own?: boolean; crown?: boolean };
  const places: Place[] = [];
  const ridgeEnds = r.rafters.rule !== "corner", fromStart = r.rafters.setOut === "start";
  const setOutPlanes: { plane: string; from: string; at_mm: number[] }[] = [];
  // Centres closer than this leave less than one rafter's thickness clear between two rafters (never less than 20).
  // (set out from each plane's corner, as before: 20 clear)
  const tooNear = ridgeEnds ? Math.max(2 * t, t + 20) : t + 20;
  /** With different plate heights: does a rafter at a place along a plane's eave reach in over the walls (not only an
   *  eave past the end of its wall, beside a higher one, where it would have nothing to bear on)? */
  const inSpan = (pl: Plane, v: number) => faceRuns(faces, pl, v).some(([a, b]) => {
    const u = (Math.max(a, 0) + b) / 2;
    return b > Math.max(a, 0) + t && inside(sk.outline, [pl.a[0] + pl.dir[0] * v + pl.up[0] * u, pl.a[1] + pl.dir[1] * v + pl.up[1] * u]);
  });
  /** A lower roof's rafter that would stand in a higher wall's frame (that wall's plate width in from its outside), or
   *  across a line where a higher roof bears, beside which it runs: why it is left out. */
  const stepBlock = (pl: Plane, v: number): string | undefined => {
    for (const s of steps) {
      if (s.low !== pl.id || Math.abs(dot2([s.b[0] - s.a[0], s.b[1] - s.a[1]], pl.dir)) > 1e-6) continue;
      const clear = (s.wall !== null ? r.front.w : 0) + t / 2, us = [uOf(pl, s.a), uOf(pl, s.b)].sort((a, b) => a - b);
      if (Math.abs(v - vOn(pl, s.a)) >= clear - E || !faceRuns(faces, pl, v).some(([a, b]) => b > us[0] + E && a < us[1] - E)) continue;
      const hp = planeById(s.high), z = r1(hp.z0);
      return s.wall !== null
        ? `it would stand in edge ${s.wall + 1}'s wall frame: that wall's plate is higher (${z}) and this roof runs against its inside face there`
        : `it would stand across the line where ${hp.id}'s rafters bear at ${z} (a wall or beam needed there, not modelled)`;
    }
    return undefined;
  };
  // The roof's start end, whichever way the outline is turned or wound: along the first edge, toward its first corner;
  // square to it, toward that edge (in from it).
  const firstLen = Math.hypot(sk.outline[1][0] - sk.outline[0][0], sk.outline[1][1] - sk.outline[0][1]);
  const firstDir: P2 = [(sk.outline[1][0] - sk.outline[0][0]) / firstLen, (sk.outline[1][1] - sk.outline[0][1]) / firstLen];
  const inward: P2 = [-Math.sign(area(sk.outline)) * firstDir[1], Math.sign(area(sk.outline)) * firstDir[0]];
  // A gable gets an end rafter flush with the stationary boundary on both slopes.
  const gableEnds = new Map<string, Place[]>();
  for (const pl of sk.planes) {
    const index = Number(pl.id.slice(1)) - 1, ends: Place[] = [];
    sk.edges.forEach((edge, i) => {
      const a = sk.outline[i], b = sk.outline[(i + 1) % sk.outline.length];
      if (edge.kind !== "eave" || Math.abs(uOf(pl, a)) > E || Math.abs(uOf(pl, b)) > E || dot2([b[0] - a[0], b[1] - a[1]], pl.dir) < 0) return;
      for (const [q, end, neighbour, offset] of [[a, "start", (i + sk.edges.length - 1) % sk.edges.length, t / 2], [b, "end", (i + 1) % sk.edges.length, -t / 2]] as const) {
        if (sk.edges[neighbour].kind !== "gable") continue;
        const v = vOn(pl, q) + offset, id = `${pl.id}${i === index ? "" : `-edge${i + 1}`}-${end}`;
        if (ends.some(p => Math.abs(p.v - v) < E)) continue;
        ends.push({ id, pl, v, fixed: true });
        anchors.push({ pl, v, datum: v - offset, id, what: "end rafter" });
      }
    });
    gableEnds.set(pl.id, ends);
  }
  // A side of a ridge with a rafter at one end of it (or a gable there) but none at the other (a valley in the way):
  // its commons are still set out between the two ends, from the one at the roof's start, so they line up with the
  // other side's; and a rafter goes at that end where the plane runs up to it. A side with none at either end (a valley
  // or a broken hip at both, as on the inside of a U between its legs), where the other side has a rafter at an end,
  // may get the same at both ends (bothEnds, below, once the stretches and their hips are known).
  const onGable = (node: Vec3) => sk.edges.some((edge, i) => edge.kind === "gable" && onLine(xy(node), sk.outline[i], sk.outline[(i + 1) % sk.outline.length]));
  const realAt = (pl: Plane, w: number) => anchors.some(q => q.pl.id === pl.id && !q.virtual && Math.abs(q.v - w) < tooNear - E);
  const bothEnds: Anchor[] = [];
  if (ridgeEnds) for (const ridge of hosts.filter(h => h.kind === "ridge")) for (const [node, other] of [[ridge.a, ridge.b], [ridge.b, ridge.a]]) {
    if (onGable(node)) continue;
    for (const id of ridge.line!.planes) {
      const pl = sk.planes.find(p => p.id === id)!, v = vOn(pl, xy(node)), real = (w: number) => realAt(pl, w);
      if (!faces.faces.some(f => f.plane === pl.id && f.points.some(q => Math.hypot(q[0] - node[0], q[1] - node[1]) < 1e-3)) || real(v)) continue;
      const end: Anchor = { pl, v, datum: v, id: `${ridge.id}'s end`, what: "ridge end with no rafter of its own", virtual: true };
      if (!onGable(other) && !real(vOn(pl, xy(other)))) {
        const across = sk.planes.find(p => p.id === ridge.line!.planes.find(o => o !== id))!;
        if ([node, other].some(q => realAt(across, vOn(across, xy(q))))) bothEnds.push(end);
        continue;
      }
      anchors.push(end);
    }
  }
  // Each separate stretch of a plane along its eave (collinear eaves share a plane), with the places the roof's shape
  // gives it. A stretch with none of them takes its set-out from the plane across a hip at one of its corners, so
  // the creepers still meet that hip in pairs: from that plane's place nearest the corner, or from the set-out it took
  // the same way. Where neither side of such a hip has one, both are set out from the corner the hip starts at. A
  // stretch with no such hip is set out from its eave's corner.
  type Part = { pl: Plane; a: number; b: number; here: Anchor[]; datum?: number; from?: string };
  const partsOf = new Map<string, Part[]>();
  for (const pl of sk.planes) {
    const ranges: [number, number][] = [];
    for (const [a, b] of faces.faces.filter(f => f.plane === pl.id).map(f => { const vs = f.points.map(q => vOn(pl, q)); return [Math.min(...vs), Math.max(...vs)] as [number, number]; }).sort((p, q) => p[0] - q[0])) {
      const last = ranges.at(-1);
      if (last && a <= last[1] + E) last[1] = Math.max(last[1], b); else ranges.push([a, b]);
    }
    partsOf.set(pl.id, ranges.map(([a, b]) => ({ pl, a, b, here: anchors.filter(q => q.pl.id === pl.id && q.v >= a - E && q.v <= b + E).sort((p, q) => p.v - q.v) })));
  }
  const partAt = (pl: Plane, v: number) => partsOf.get(pl.id)!.find(p => v >= p.a - 1e-4 && v <= p.b + 1e-4);
  // (with different plate heights, a hip from its foot on a wall or a beam line: a creeper d along one plane from its
  // foot meets it where the one d along the other does)
  const cornerHips = sk.lines.filter(l => l.kind === "hip" && (uneven ? l.planes.some(id => Math.abs(uOf(planeById(id), xy(l.a))) < 1e-4) : l.a[2] <= r.front.z + E)).sort((p, q) => p.id.localeCompare(q.id));
  /** The hips from a plate corner at a stretch's ends, each with the stretch of the plane across it there. */
  const hipsOf = (part: Part) => cornerHips.flatMap(l => {
    if (!l.planes.includes(part.pl.id) || partAt(part.pl, vOn(part.pl, xy(l.a))) !== part) return [];
    const pl = sk.planes.find(p => p.id === l.planes.find(id => id !== part.pl.id))!, other = partAt(pl, vOn(pl, xy(l.a)));
    return other ? [{ l, other }] : [];
  });
  const known = (part: Part) => part.here.length > 0 || part.datum !== undefined;
  // (a creeper d from the corner along one plane meets the hip where the one d from it along the other does)
  const across = (part: Part, l: RoofLine, other: Part) => {
    const c = xy(l.a), top = xy(l.b), vc = vOn(part.pl, c), oc = vOn(other.pl, c);
    const datum = other.here.length ? other.here.reduce((best, q) => (Math.abs(q.v - oc) < Math.abs(best.v - oc) ? q : best)).datum : other.datum!;
    // (at two pitches the hip doesn't bisect the corner: a creeper d along one eave meets it s = d / cos from the corner,
    // cos the plan angle between the hip and that eave, and so does the one s cos' along the other)
    if (part.pl.pitch !== other.pl.pitch) {
      const k = Math.hypot(top[0] - c[0], top[1] - c[1]), h: P2 = [(top[0] - c[0]) / k, (top[1] - c[1]) / k];
      return vc + Math.sign(vOn(part.pl, top) - vc) * Math.sign(vOn(other.pl, top) - oc) * (datum - oc) * Math.abs(dot2(h, part.pl.dir)) / Math.abs(dot2(h, other.pl.dir));
    }
    return vc + Math.sign(vOn(part.pl, top) - vc) * Math.sign(vOn(other.pl, top) - oc) * (datum - oc);
  };
  // (a side of a ridge with no rafter at either end, the other side with one: set out from that ridge's two ends, so its
  // commons line up across the ridge, where its stretch has no rafter the roof's shape places and would otherwise be set
  // out from its eave's corner (no hip from a plate corner), which lines up with nothing; or where it has hips at both
  // ends that one set-out across a hip can't pair both of (a T's back wall either side of its stem) and its
  // two ends pair them all (the end nearest each corner on the grid the plane across that hip gives). A stretch whose
  // hips one set-out pairs keeps it, as before)
  const onGrid = (a: number, b: number) => { const k = (a - b) / S; return Math.abs(k - Math.round(k)) * S < 0.5; };
  if (ridgeEnds) for (const part of [...partsOf.values()].flat()) {
    const ends = bothEnds.filter(q => partAt(q.pl, q.v) === part).sort((p, o) => p.v - o.v);
    if (!ends.length || part.here.length) continue;
    const all = hipsOf(part), hips = all.filter(h => h.other.here.length).map(h => ({ ...h, want: across(part, h.l, h.other) }));
    const nearest = (l: RoofLine) => { const vc = vOn(part.pl, xy(l.a)); return Math.abs(vc - ends[0].v) <= Math.abs(vc - ends.at(-1)!.v) ? ends[0] : ends.at(-1)!; };
    if (all.length && (hips.length < 2 || hips.every(h => onGrid(h.want, hips[0].want)) || !hips.every(h => onGrid(nearest(h.l).datum, h.want)))) continue;
    part.here.push(...ends); anchors.push(...ends);
  }
  if (ridgeEnds) {
    const open = () => [...partsOf.values()].flat().filter(p => !known(p));
    for (;;) {
      let changed = false;
      for (const part of open()) {
        const by = hipsOf(part).find(h => known(h.other));
        if (!by) continue;
        part.datum = across(part, by.l, by.other);
        part.from = `the rafters on ${by.other.pl.id} across ${by.l.id}, so the creepers meet it in pairs`;
        changed = true;
      }
      if (changed) continue;
      const seed = open().find(p => hipsOf(p).length);
      if (!seed) break;
      const { l } = hipsOf(seed)[0];
      seed.datum = vOn(seed.pl, xy(l.a));
      seed.from = `the corner ${l.id} starts at (the plane across it has no ridge end or crown either)`;
    }
  }
  for (const pl of sk.planes) {
    const parts = partsOf.get(pl.id)!, ends = gableEnds.get(pl.id)!;
    const lo = Math.min(...parts.map(p => p.a)), hi = Math.max(...parts.map(p => p.b));
    // (a step's own plane has no edge: its eave runs from the step's corner)
    const index = Number(pl.id.slice(1)) - 1, end = sk.outline[(index + 1) % sk.outline.length], edgeLen = pl.id.startsWith("S") ? hi : Math.hypot(end[0] - pl.a[0], end[1] - pl.a[1]);
    const mine = anchors.filter(a => a.pl.id === pl.id && !a.virtual).sort((a, b) => a.v - b.v);
    // The places the stated centres give. Set out from the corner: along the plane's eave from its own first edge's
    // start or end. Set out from the ridge ends: on each stretch of the plane, from the rafters the roof's shape
    // places on it: both ways from one alone (a crown: creepers each side; a ridge end: commons one way, creepers the
    // other); between two, from the one at the roof's start (or end) to the other, the last space what is left; and
    // out past the first and the last. A stretch with none of them both ways from the set-out it took across a hip,
    // or from its eave's corner.
    const given: { id: string; v: number }[] = [];
    const fromCorner = (a: number, b: number) => {
      const first = fromStart ? a : edgeLen - b, last = fromStart ? b : edgeLen - a;
      for (let k = Math.floor(first / S) - 1; k * S <= last + S; k++) {
        const at = k * S, v = fromStart ? at : edgeLen - at;
        if (v >= a - E && v <= b + E) given.push({ id: ridgeEnds ? `${pl.id}-r${stationName(v)}` : `${pl.id}-r${at}`, v });
      }
    };
    if (!ridgeEnds) fromCorner(lo, hi);
    else for (const part of parts) {
      const { a, b, here } = part;
      const run = (from: number, way: 1 | -1, stop: number, first = 1) => {
        for (let k = first; way * (from + way * k * S - stop) < -0.5; k++) {
          const v = from + way * k * S;
          if (v >= a - E && v <= b + E) given.push({ id: `${pl.id}-r${stationName(v)}`, v });
        }
      };
      if (!here.length) {
        if (part.datum === undefined) { fromCorner(a, b); part.from = `its eave's ${fromStart ? "start" : "end"} corner (it has no ridge end or crown of its own, nor a hip at a corner)`; }
        else { run(part.datum, -1, a - S, 0); run(part.datum, 1, b + S); }
        setOutPlanes.push({ plane: pl.id, from: part.from!, at_mm: [r1(part.datum ?? (fromStart ? 0 : edgeLen))] });
        continue;
      }
      const world = (q: Anchor) => { const at: P2 = [pl.a[0] + pl.dir[0] * q.v, pl.a[1] + pl.dir[1] * q.v]; return dot2(at, Math.abs(dot2(pl.dir, firstDir)) > 0.5 ? firstDir : inward); };
      for (const q of here) if (q.virtual) given.push({ id: `${pl.id}-r${stationName(q.v)}`, v: q.v });
      run(here[0].datum, -1, a - S);
      run(here.at(-1)!.datum, 1, b + S);
      for (let i = 1; i < here.length; i++) {
        const p = here[i - 1], q = here[i], first = (world(p) < world(q)) === fromStart ? p : q, other = first === p ? q : p;
        run(first.datum, first === p ? 1 : -1, other.v);
      }
      const words = (s: string) => ({ "crown end rafter": "crown end rafters", "ridge-end rafter": "ridge-end rafters", "end rafter": "end rafters", "ridge end with no rafter of its own": "ridge ends with no rafter of their own" })[s] ?? s;
      setOutPlanes.push({ plane: pl.id, from: [...new Set(here.map(q => q.what))].map(s => `its ${here.filter(q => q.what === s).length > 1 ? words(s) : s}`).join(" and "), at_mm: here.map(q => r1(q.v)) });
    }
    // A place too near a rafter the roof's shape placed is left out, and said; so is one whose tail would stand
    // across the face of a wall with no eave.
    const out: { id: string; v: number; by: Anchor; gap: number }[] = [];
    for (const { id, v } of given) {
      if (v < lo + t / 2 + 20 || v > hi - t / 2 - 20 || !faceRuns(faces, pl, v).some(([a, b]) => b > Math.max(a, 0) + t)) continue;
      if (places.some(q => q.pl === pl && q.id === id)) continue;
      // (with different plate heights: past the ends of a plane's own walls and bearing lines there is only eave, with
      // nothing to bear on; and none of a lower roof's rafters stands in a higher wall's frame or across a bearing line)
      if (uneven && !inSpan(pl, v)) continue;
      const blocked = uneven ? stepBlock(pl, v) : undefined;
      if (blocked) { leftOut.push(`${id}: left out, ${blocked}`); continue; }
      const by = mine.filter(q => Math.abs(q.v - v) < tooNear - E).sort((p, q) => Math.abs(p.v - v) - Math.abs(q.v - v))[0];
      if (by) { if (Math.abs(by.v - v) > 0.5) out.push({ id, v, by, gap: Math.abs(by.v - v) - t }); continue; }
      // (where two set-outs meet on one plane, the one that pairs creepers at a hip has its place first)
      const beside = places.find(q => q.pl === pl && Math.abs(q.v - v) < tooNear - E);
      if (beside) { leftOut.push(`${id}: left out, ${r1(Math.abs(beside.v - v) - t)} mm clear of rafter ${beside.id} (less than one rafter, ${r1(t)} mm)`); continue; }
      if (wallFaces.some(w => w.plane === pl.id && Math.abs(w.v - v) < t / 2 - E) && faceRuns(faces, pl, v).some(([a]) => a < -E)) { leftOut.push(`${id}: left out, its tail would run into the wall with no eave beside it at the inside corner`); continue; }
      places.push({ id, pl, v });
    }
    places.push(...ends);
    for (const { id, v, by, gap } of out) {
      const side = Math.sign(v - by.v), next = [...places.filter(q => q.pl === pl && !q.fixed).map(q => q.v), ...mine.map(q => q.v)].filter(x => (x - by.v) * side > 0.5).sort((p, q) => Math.abs(p - by.v) - Math.abs(q - by.v))[0];
      leftOut.push(`${id}: left out, ${gap < 0 ? `it would sit on ${by.what} ${by.id}` : `${r1(gap)} mm clear of ${by.what} ${by.id} (less than one rafter, ${r1(t)} mm)`}${next === undefined ? "" : `; the space from ${by.id} to the next rafter that side is ${r1(Math.abs(next - by.v))} mm centre to centre`}`);
    }
  }
  // (a Dutch gable's hip end: its crown, made with the rafters that run up to the waling plate)
  for (const q of dutchCrowns) places.push({ id: q.id, pl: q.pl, v: q.v, crown: true });
  (r.input.overrides ?? []).forEach((o, i) => {
    const say = (result: string) => results.push({ n: i + 1, what: `${o.do} ${o.member ?? o.at ?? "rafter"}`, result });
    const named = o.member?.match(/^(P\d+)-(.+)$/), plane = o.plane ?? named?.[1];
    const targets = places.filter(q => (!plane || q.pl.id === plane) && (o.do === "add" || q.id === o.member || q.id.slice(q.id.indexOf("-") + 1) === o.member));
    if (o.do !== "add" && !targets.length && anchors.some(q => (q.what === "ridge-end rafter" || q.what === "gable rafter") && (!plane || q.pl.id === plane) && (q.id === o.member || q.id.slice(q.id.indexOf("-") + 1) === o.member))) return say("not done: the rafter at the end of a ridge is placed by the roof's shape and stays");
    if (o.do !== "add" && !targets.length) return say(`no longer fits: there's no rafter ${o.member} now`);
    if (o.do !== "add" && targets.some(q => q.fixed) && o.do !== "double") return say("not done: an end rafter stays flush with the gable");
    if (o.do !== "add" && targets.some(q => q.crown)) return say("not done: the crown end rafter is placed by the roof's shape and stays");
    if (o.do === "remove") { for (const q of targets) places.splice(places.indexOf(q), 1); return say("done"); }
    const newPlaces: Place[] = o.do === "add" ? sk.planes.filter(pl => !plane || pl.id === plane).map(pl => ({ id: `${pl.id}-a${o.at}`, pl, v: o.at ?? NaN })) : targets.map(q => ({ ...q, fixed: false, id: o.do === "double" ? `${q.id}-dbl` : q.id, v: q.v + (o.do === "move" ? o.by ?? 0 : (o.side === "start" ? -t : t)) }));
    if (!newPlaces.length) return say(`not done: there's no plane ${plane}`);
    const bad = newPlaces.find(q => !Number.isFinite(q.v) || !faceRuns(faces, q.pl, q.v).length || places.some(a => a.pl.id === q.pl.id && !(o.do === "move" && a.id === q.id) && Math.abs(a.v - q.v) < t - E) || anchors.some(a => a.what !== "end rafter" && !a.virtual && a.pl.id === q.pl.id && Math.abs(a.v - q.v) < t - E));
    if (bad) return say("no longer fits: the rafter is outside its plane or overlaps another rafter");
    // (with different plate heights: not in a higher wall's frame, nor across a line where a higher roof bears)
    const blocked = uneven ? newPlaces.map(q => stepBlock(q.pl, q.v)).find(s => s !== undefined) : undefined;
    if (blocked) return say(`no longer fits: ${blocked}`);
    // Validate the actual cut solids before changing any station. A rejected move retains its original member.
    try { for (const q of newPlaces) buildPlace(q); }
    catch (e) { if (e instanceof RoofError) return say(`no longer fits: ${e.message}`); throw e; }
    if (o.do === "move") for (const q of newPlaces) { const moved = targets.find(a => a.id === q.id)!; moved.v = q.v; moved.own = true; }
    else for (const q of newPlaces) { let id = q.id; for (let k = 2; places.some(a => a.id === id); k++) id = `${q.id}${k}`; places.push({ ...q, id, own: true }); }
    say("done");
  });
  function buildPlace(place: Place): Finished[] {
    const made: Finished[] = [];
    // (on the wall under it: a wall stepped out under the plane's slope starts it further out and lower)
    const v = place.v, pl = wallPlane(place.pl, v), ranges = faceRuns(faces, pl, v), Tp = tanOf(pl), cp = cosOf(pl);
    ranges.forEach(([lo, hi], index) => {
      const point = (u: number): Vec3 => [pl.a[0] + pl.dir[0] * v + pl.up[0] * u, pl.a[1] + pl.dir[1] * v + pl.up[1] * u, pl.z0 + u * Tp];
      const a = point(lo), b = point(hi), middle = xy(point((lo + hi) / 2));
      const bound: EndFace[] = [], meets: Beam[] = [], onStep: ("low" | "high")[] = [];
      // (a Dutch gable's hip end: a rafter running up to its gable's line lands on the waling plate, its end flush with it)
      let onWaling: Finished | undefined;
      for (const [q, end] of [[a, "low"], [b, "high"]] as const) {
        const dg = end === "high" ? dutch.find(g => g.plane === place.pl.id && Math.abs(hi - g.d) < 1e-4) : undefined;
        if (dg) {
          const P = planeById(dg.plane);
          onWaling = walings.get(dg.plane)!;
          bound.push({ n: [P.up[0], P.up[1]], d: dot2(P.up, P.a) + dg.d, against: onWaling.beam.id, end });
          continue;
        }
        // (with different plate heights: a lower roof's rafter running square into a higher wall's line, or the line a
        // higher roof bears on, is cut square to it there; the wall or beam it butts isn't a member)
        const st = uneven ? stepAt(xy(q), [pl.id]) : undefined;
        if (st && Math.abs(dot2(planeById(st.high).up, pl.up)) > 1 - E) { const hp = planeById(st.high); bound.push({ n: [hp.up[0], hp.up[1]], d: dot2(hp.up, hp.a), against: stepWho(st), end }); onStep.push(end); continue; }
        // An eave and a valley can coincide at either a flush corner or an overhung tail; retain the valley cut.
        const cap = hosts.find(h => h.kind === "ridge" && h.line && !h.line.planes.includes(pl.id) && atNode(q, h.line) && Math.abs(dot2(direction(h), pl.up)) > 1 - E);
        if (cap) {
          const valleys = valleysAt(q);
          if (cap.thick < t - E && valleys.length >= 2) {
            // A square cap outside the two valley cheeks needs an explicit extension.
            // Choosing that assembly instead of a shouldered end belongs to the input.
            // (each valley's half thickness, measured along the cap: (t / 2) / sin of its plan angle to the cap,
            // t / sqrt 2 at 45 degrees)
            const capDir = direction(cap), sines = valleys.map(l => { const d: P2 = [l.b[0] - l.a[0], l.b[1] - l.a[1]], k = Math.hypot(d[0], d[1]); return Math.abs(d[0] * capDir[1] - d[1] * capDir[0]) / k; });
            const needed = sines.every(s => Math.abs(s - Math.SQRT1_2) < 1e-9) ? t / 2 + r.valley!.t / Math.SQRT2 : t / 2 + Math.max(...sines.map(s => r.valley!.t / 2 / Math.max(s, 1e-6)));
            if (r.input.compound_cap_extension_mm === undefined || r.input.compound_cap_extension_mm < needed - E) fail(tag, `give compound_cap_extension_mm of at least ${needed} to confirm the extended ridge cap assembly at ${cap.id}; a shouldered end isn't built yet`);
          }
          bound.push(butt(cap, q, end === "low" ? pl.up : [-pl.up[0], -pl.up[1]], end)); meets.push(cap);
          continue;
        }
        const at = hosts.filter(h => {
          // (with different plate heights the eaves' skeleton can split a line in two at an eave corner: either piece)
          const lines = !h.line ? [] : uneven ? faces.lines.filter(l => l.kind === h.line!.kind && l.planes.join() === h.line!.planes.join()) : [faces.lines.find(l => l.id === h.line!.id)].filter((l): l is RoofLine => l !== undefined);
          // Exact face boundaries establish the initial ends. Width-only contacts
          // are handled by the finite solid intersection pass, not an extended line.
          return lines.some(line => onLine(xy(q), xy(line.a), xy(line.b)));
        });
        // Only lines bounding this plane; nearby lines on a different face must not cut through a rafter.
        for (const host of at.filter(h => h.line!.planes.includes(pl.id))) {
          const dir = direction(host), normal: P2 = [-dir[1], dir[0]], side = dot2(normal, [middle[0] - host.a[0], middle[1] - host.a[1]]);
          if (Math.abs(side) < E) continue;
          const sign = Math.sign(side), n: P2 = [-sign * normal[0], -sign * normal[1]];
          bound.push({ n, d: dot2(n, xy(host.a)) - host.thick / 2, against: host.id, end }); meets.push(host);
        }
      }
      const hip = meets.some(h => h.kind === "hip") && !bound.some(f => f.end === "high" && f.against.startsWith("ridge-")), valley = meets.some(h => h.kind === "valley");
      const kind: MemberKind = place.fixed ? "end_rafter" : place.crown ? "crown_rafter" : hip && valley ? "cripple_creeper" : valley ? "valley_creeper" : hip ? "creeper" : "rafter";
      const name = kind === "end_rafter" ? "End rafter" : kind === "crown_rafter" ? "Crown end rafter" : kind === "cripple_creeper" ? "Cripple creeper" : kind === "valley_creeper" ? "Valley creeper" : kind === "creeper" ? "Hip creeper" : onWaling ? "Jack rafter" : "Common rafter";
      // Make the complete seat before compound cuts trim it, including a partial seat on a short creeper.
      // A cheek can reach the eave even when its centre starts at a valley.
      // Temporary stock must not become a finished tail beyond that boundary.
      // (its own eave's overhang: the tail is cut on that eave's line, and stops at the plate where there is none)
      const eave = eaveAt(pl, v), atEave = Math.abs(lo + eave) < 1e-4;
      const lowU = Math.max(-eave, atEave ? -eave : lo - t * 3);
      const bird = lowU <= E;
      const highU = Math.max(hi + t * 3, bird ? r.seat + 1 : -Infinity);
      const base: Vec3 = [pl.a[0] + pl.dir[0] * v, pl.a[1] + pl.dir[1] * v, pl.z0];
      const id = `${place.id}${ranges.length > 1 ? `-${index + 1}` : ""}`;
      const slope = (end: EndFace["end"]) => { const f = bound.find(f => f.end === end); return f ? -dot2(f.n, pl.dir) / dot2(f.n, pl.up) : 0; };
      const beam: Beam = { id, name, kind, a: base, b: point(Math.max(hi, 1)), setout: [a, b], depth: D, thick: t, top0: top0Of(pl), low: lowU, high: highU, bird, drop: 0, faces: bound, plane: pl.id, centre: v, tail: bird && Math.abs(lowU + eave) < 1e-4 && eave > 0 ? r.tail : "plumb", step: Math.abs(slope("high") - slope("low")) * S / cp, ...(atEave ? { eave } : {}), ...(onStep.length ? { onStep } : {}) };
      // Profile coordinates are from the eave, even for a valley creeper which starts further up the slope.
      const result = fitRoofFaces(beam, hostFinished);
      if (!result.plateBearing && (hi <= E || !beam.faces.some(f => f.end === "low"))) fail(tag, `${id} has no bearing remaining on its plate; give a different rafter station`);
      const solid = solidOf(result.part), axis: Vec3 = [pl.up[0] * cp, pl.up[1] * cp, Math.sin(pl.pitch * RAD)];
      const contacts = hostFinished.flatMap(host => { const h = solidOf(host.part); return apart(solid, h) ? [] : contactOf(solid.polys, h.polys)?.faces ?? []; });
      for (const end of ["low", "high"] as const) {
        if ((end === "low" && result.plateBearing) || onStep.includes(end)) continue;
        // (landing on a Dutch gable's waling plate: it bears on its top)
        if (end === "high" && onWaling) {
          const w = solidOf(onWaling.part);
          if (apart(solid, w) || !contactOf(solid.polys, w.polys)?.faces.some(f => f.n[2] < -E)) fail(tag, `${id} doesn't land on the waling plate; give a different rafter station`);
          continue;
        }
        if (!contacts.some(f => dot(axis, f.n) * (end === "low" ? -1 : 1) > E)) fail(tag, `${id} has no finite member contact at its ${end} end; give a different rafter station or an explicit end assembly`);
      }
      made.push(result);
    });
    return made;
  }
  for (const place of places) {
    try {
      const all = buildPlace(place);
      // A creeper too short to be worth cutting is left out, and said (one he placed himself stays).
      const made = place.own ? all : all.filter(f => !(/creeper$/.test(f.beam.kind) && f.member.length < MIN_CREEPER - E));
      for (const f of all) if (!made.includes(f)) leftOut.push(`${f.beam.id}: left out, a creeper only ${r1(f.member.length)} mm long (under ${MIN_CREEPER})`);
      finished.push(...made);
      const edgeEnd = sk.outline[Number(place.pl.id.slice(1)) % sk.outline.length];
      // (set out from the ridge ends: where it is along its plane's eave from the plane's first corner, as its plan shows it)
      for (const { member } of made) centres[member.id] = ridgeEnds || fromStart ? place.v : dot2([edgeEnd[0] - place.pl.a[0], edgeEnd[1] - place.pl.a[1]], place.pl.dir) - place.v;
    } catch (e) {
      if (e instanceof RoofError && /no length after/.test(e.message)) leftOut.push(`${place.id}: too short between the members`);
      // Set out from the ridge ends, the roof's shape decides where a rafter lands: one that cannot be made there
      // (no bearing left on its plate beside a corner, nothing to land on) is left out and said, not a refusal of
      // the whole roof. One he placed himself, and a gable's end rafter, still stop it.
      else if (e instanceof RoofError && ridgeEnds && !place.own && !place.fixed && !place.crown) leftOut.push(`${place.id}: left out, ${e.message.replace(`${tag}: `, "").replace(/^\S+ (has|overlaps) /, "it $1 ").replace(/; give a different rafter station.*$/, "").replace(/\.$/, "")}`);
      else throw e;
    }
  }
  // His collar ties and underpurlins on the frame as made (roof-hip-ties.ts), before the fascias and battens.
  let extra: { part: ModelPart; member: RoofMember }[] = [], tied: ReturnType<typeof hipTies> | undefined, purlined: ReturnType<typeof hipUnderpurlins> | undefined;
  if (r.ties || r.purlins) {
    const framed: Framed[] = finished.map(f => ({ part: f.part, member: f.member, frame: f.frame, kind: f.beam.kind, name: f.beam.name, plane: f.beam.plane, centre: f.beam.centre, against: f.beam.faces.map(x => x.against), line: f.beam.line }));
    // (a ridge's end at the roof's set-out start, where its commons are set out from, as the set-out has it)
    const startOf = (line: RoofLine): Vec3 => {
      const d: P2 = [line.b[0] - line.a[0], line.b[1] - line.a[1]], axis = Math.abs(dot2(d, firstDir)) > 0.5 * Math.hypot(d[0], d[1]) ? firstDir : inward;
      return (dot2(xy(line.a), axis) <= dot2(xy(line.b), axis)) === fromStart ? line.a : line.b;
    };
    const given = { r, sk, faces, top0, made: framed, ridges: hosts.filter(h => h.kind === "ridge" && h.line).map(h => ({ id: h.id, line: h.line! })), startOf, solidOf };
    tied = r.ties ? hipTies(given) : undefined;
    const ties = tied ? tied.parts.map((part, i) => ({ part, member: tied!.members[i] })) : [];
    purlined = r.purlins ? hipUnderpurlins({ ...given, others: [...framed, ...ties] }) : undefined;
    // (a hip or valley notched over the underpurlins that meet under it)
    for (const [id, part] of purlined?.notched ?? []) finished.find(f => f.member.id === id)!.part = part;
    extra =[...ties, ...(purlined ? purlined.parts.map((part, i) => ({ part, member: purlined!.members[i] })) : [])];
    leftOut.push(...(tied?.leftOut ?? []), ...(purlined?.leftOut ?? []));
  }
  // His fascias and battens on the frame as made (roof-hip-cover.ts): fascias as members, battens as members when the
  // whole roof stays within the limit, else counted rows.
  const cover = r.fascia || r.battens ? hipCover({ r, sk, faces, top0, material: r.material, each, made: [...finished.map(f => ({ part: f.part, member: f.member })), ...extra],
    eaveU: pl => { const e = planeEdges.get(pl.id)?.[0]; return e ? e.u - e.o : 0; }, eaveO: pl => planeEdges.get(pl.id)?.[0]?.o ?? 0, edgesOf: pl => (planeEdges.get(pl.id) ?? []).map(e => e.edge).filter(i => i >= 0) }) : undefined;
  if (cover) leftOut.push(...cover.leftOut);
  const total = finished.length + extra.length + (cover?.parts.length ?? 0);
  if (total > MAX_ROOF_PARTS) fail(tag, `this roof has ${total} members and the limit is ${MAX_ROOF_PARTS}`);
  // (a batten has no cutting facts of its own: its plane's rows say its lengths and cuts)
  const members = [...finished.map(f => f.member), ...extra.map(x => x.member), ...(cover?.members ?? [])], parts = [...finished.map(f => f.part), ...extra.map(x => x.part), ...(cover?.parts ?? [])], cutting = members.filter(m => m.kind !== "batten").map(m => m.cutting!);
  const counts: Record<string, number> = {}, sections = new Map<string, { metres: number; members: number }>();
  for (const m of members) { counts[m.name] = (counts[m.name] ?? 0) + 1; const key = m.kind === "batten" ? `${m.size.join(" x ")} (batten)` : m.size.join(" x "), old = sections.get(key) ?? { metres: 0, members: 0 }; old.metres += m.length / 1000; old.members++; sections.set(key, old); }
  if (cover?.counted && r.battens) sections.set(`${r.battens.w} x ${r.battens.t} (batten)`, { metres: cover.counted.metres, members: cover.counted.pieces });
  /** What happens where two eaves of different overhang meet, corner by corner. */
  function cornerWords(): string[] {
    const said = (o: number) => (o > E ? `${r1(o)}` : "none");
    // (unequal pitches with every eave at one height: each hip and valley runs out to its eave corner, nothing runs past)
    if (levelEaves) return [];
    return sk.edges.flatMap((edge, j) => {
      const i = (j + sk.edges.length - 1) % sk.edges.length;
      if (edge.kind !== "eave" || sk.edges[i].kind !== "eave" || Math.abs(each[i] - each[j]) < E || sides.includes(i) || sides.includes(j)) return [];
      const head = `Edges ${i + 1} and ${j + 1} (${said(each[i])} and ${said(each[j])})`, wide = each[i] > each[j] ? i : j, narrow = wide === i ? j : i;
      if (!outsideCorner(sk.outline, j)) return [`${head} meet at an inside corner: the valley stops at the plate corner, and edge ${wide + 1}'s eave runs on to edge ${narrow + 1}'s wall and ends against its outside face`];
      // (the wider eave runs on past the corner by the narrower overhang; what carries its end there)
      const pl = sk.planes.find(p => (planeEdges.get(p.id) ?? []).some(e => e.edge === wide))!, out = wide === i ? 1 : -1;
      const end = vOn(pl, sk.outline[j]) + out * each[narrow];
      const last = finished.filter(f => f.beam.plane === pl.id && f.beam.eave !== undefined && f.beam.eave > E && f.member.centre !== undefined && (f.member.centre - end) * out < 0).sort((a, b) => Math.abs(a.member.centre! - end) - Math.abs(b.member.centre! - end))[0];
      const hip = sk.lines.find(l => l.kind === "hip" && Math.hypot(l.a[0] - sk.outline[j][0], l.a[1] - sk.outline[j][1]) < 1e-3);
      const name = hip?.id ?? "the hip", back = last ? Math.abs(last.member.centre! - end) : 0;
      const how = each[narrow] > E
        ? `${name}'s tail stops on edge ${narrow + 1}'s eave line, ${r1(each[narrow])} out; edge ${wide + 1}'s eave runs on past it to that line and ends square there (its end ${r1(each[wide] - each[narrow])} long, sloping up to the hip's tail)`
        : `${name} has no tail: it stops at the plate corner; edge ${wide + 1}'s eave runs on to the line of edge ${narrow + 1}'s wall and ends square there (its end ${r1(each[wide])} long, sloping up to the plate corner)`;
      const carry = !last ? "" : back <= 2 * t ? `; the last rafter under it, ${last.member.id}, ${r1(back)} back from that end, carries the fascia's end` : `; the last rafter under it, ${last.member.id}, is ${r1(back)} back from that end, so fix a trimmer from its tail to the ${each[narrow] > E ? "hip's tail" : "hip at the plate corner"} to carry the fascia's end`;
      return [`${head} meet at an outside corner: ${how}${carry}`];
    });
  }
  /** Where two plate heights meet, corner by corner: the lines the higher roof bears on with no wall of the outline
   *  (a wall or beam needed there), and the walls a lower roof runs against. Plan places in the roof's own frame. */
  function heightWhere(): string[] {
    const at = (q: P2) => `(${Math.round(q[0])}, ${Math.round(q[1])})`, n = sk.outline.length;
    const cornerOf = (s: (typeof steps)[number]) => [s.a, s.b].flatMap(q => sk.outline.flatMap((c, k) => (Math.hypot(c[0] - q[0], c[1] - q[1]) < 1e-3 ? [{ k, q }] : [])))[0];
    const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? "");
    const cornerName = (q: P2) => { const k = sk.outline.findIndex(c => Math.hypot(c[0] - q[0], c[1] - q[1]) < 1e-3); return k < 0 ? undefined : `corner ${k + 1} (edges ${((k + n - 1) % n) + 1} and ${k + 1})`; };
    // The lines a higher roof bears on with no wall of the outline under them.
    const said = bearingLines(r).map(b => {
      const hp = planeById(b.high), lows = [...b.lows].sort((p, q) => p.localeCompare(q, undefined, { numeric: true })).map(planeById), len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
      const corners = [b.a, b.b].map(q => ({ k: sk.outline.findIndex(c => Math.hypot(c[0] - q[0], c[1] - q[1]) < 1e-3), name: cornerName(q) })).filter(c => c.name !== undefined).sort((p, q) => p.k - q.k).map(c => c.name!);
      const head = corners.length ? `At ${words(corners)}` : `From ${at(b.a)} to ${at(b.b)}`;
      const own = (planeEdges.get(hp.id) ?? []).filter(e => e.edge >= 0).map(e => `${e.edge + 1}`);
      const line = hp.id.startsWith("S") ? "square across the step in the wall line there" : `in line with the wall${own.length > 1 ? "s" : ""} of edge${own.length > 1 ? "s" : ""} ${words(own)}, carried on past the corner`;
      const feet = sk.lines.filter(l => l.kind === "valley" && l.planes.includes(hp.id) && b.lows.some(id => l.planes.includes(id)) && onLine(xy(l.a), b.a, b.b, 1e-3));
      const lo = Math.min(vOn(hp, b.a), vOn(hp, b.b)) - E, hi = Math.max(vOn(hp, b.a), vOn(hp, b.b)) + E;
      const on = finished.filter(f => f.beam.plane === hp.id && f.member.centre !== undefined && f.member.centre >= lo - t / 2 && f.member.centre <= hi + t / 2 && f.plateBearing).map(f => f.member.id);
      const past = Math.max(...b.past), carry = past > E && feet.length ? `, carried on ${r1(past)} past ${words(feet.map(f => `${f.id}'s foot`))} to take its seat` : "";
      // (how high each lower roof is where it meets that line, along its own piece of it)
      const lowTop = Math.max(...steps.filter(s => s.wall === null && s.high === b.high && b.lows.includes(s.low) && onLine(s.a, b.a, b.b, 1e-3) && onLine(s.b, b.a, b.b, 1e-3)).flatMap(s => { const lp = planeById(s.low); return [s.a, s.b].map(q => lp.z0 + uOf(lp, q) * T); }));
      const lower = `${words(lows.map(lp => lp.id))} (at ${words([...new Set(lows.map(lp => `${r1(lp.z0)}`))])})`;
      const beside = feet.length
        ? `${lower} run${lows.length > 1 ? "" : "s"} under ${hp.id}'s eave beside that line, ${lows.length > 1 ? "their" : "its"} rafters and eave passing under`
        : `${lower} never reach${lows.length > 1 ? "" : "es"} ${r1(hp.z0)} there (${r1(lowTop)} at most): ${lows.length > 1 ? "they end" : "it ends"} against that line under ${hp.id}'s eave, and the wall or beam there stands above ${lows.length > 1 ? "their" : "its"} roof up to ${r1(hp.z0)}; that wall and its flashing are not modelled`;
      return `${head}: ${hp.id}'s rafters${on.length ? ` (${on.join(", ")})` : ""}${feet.length ? ` and ${words(feet.map(f => `${f.id}'s foot`))}` : ""} bear on a line ${line}, from ${at(b.a)} to ${at(b.b)}, ${r1(len)} long, at ${r1(hp.z0)}: the outline has no wall there, so a wall or beam in line with it at ${r1(hp.z0)} is needed under them${carry} (not modelled). ${beside}`;
    });
    // The higher walls a lower roof runs against.
    for (const s of steps) {
      if (s.wall === null) continue;
      const hp = planeById(s.high), lp = planeById(s.low), len = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]), c = cornerOf(s);
      const from = c ? c.q : s.a, to = c && Math.hypot(c.q[0] - s.b[0], c.q[1] - s.b[1]) < 1e-3 ? s.a : s.b;
      const head = c ? `At corner ${c.k + 1} (edges ${((c.k + n - 1) % n) + 1} and ${c.k + 1})` : `From ${at(s.a)} to ${at(s.b)}`;
      const foot = sk.lines.find(l => l.kind !== "ridge" && l.planes.includes(hp.id) && l.planes.includes(lp.id) && [s.a, s.b].some(q => Math.hypot(l.a[0] - q[0], l.a[1] - q[1]) < 1e-3));
      const heights = [lp.z0 + uOf(lp, s.a) * T, lp.z0 + uOf(lp, s.b) * T].map(r1).sort((p, q) => p - q);
      const eaveNote = each[s.wall] > E && c ? `; edge ${s.wall + 1}'s eave from the corner${foot ? ` to ${foot.id}'s foot` : ""} has no rafter of its own (the lower roof is inside the wall there): frame that piece of eave by hand (not modelled)` : "";
      said.push(`${head}: ${lp.id} (at ${r1(lp.z0)}) runs against the inside face of edge ${s.wall + 1}'s wall (plate at ${r1(hp.z0)}) from ${at(from)} to ${at(to)}, ${r1(len)} long, its set-out line ${heights[0] === heights[1] ? `at ${heights[0]}` : `from ${heights[0]} to ${heights[1]}`} there; the wall above that roof and its flashing are not modelled, and no rafter of ${lp.id} stands in that wall's frame${foot ? `; ${foot.id} starts on that wall at ${at(to)}, ${r1(len)} from the corner, at its plate` : ""}${eaveNote}`);
    }
    // (a wall stepped out or in under one slope: one plane, its side walls with no slope of their own)
    for (const [pid, list] of planeEdges) for (const e of list) {
      const n2 = sk.edges.length, prev = (e.edge + n2 - 1) % n2, next = (e.edge + 1) % n2;
      if (e.edge < 0 || Math.abs(e.u) < E || !sides.includes(prev) || !sides.includes(next)) continue;
      const pl = planeById(pid), base = list.find(x => Math.abs(x.u) < E), exact = pl.z0 + e.u * T;
      said.push(`Edge ${e.edge + 1}'s wall is ${r1(Math.abs(e.u))} ${e.u < 0 ? "out" : "in"} from ${base ? `edge ${base.edge + 1}'s` : "the plane's eave line"} under ${pid}'s one slope, its plate at ${r1(plates![e.edge])} (on that slope at ${r1(exact)}): one plane, with no hip, valley or seam there; edges ${prev + 1} and ${next + 1} are its side walls, under that slope with no slope of their own, and ${pid}'s eave runs past them in one straight line (edge ${e.edge + 1}'s overhang ${r1(e.o)}). Each rafter's birdsmouth is on the wall under it, at that wall's plate`);
    }
    // (members of a lower roof that end square against a higher wall's line or a bearing line)
    for (const f of finished) if (f.beam.onStep?.length) said.push(`${f.member.id} ends square against ${f.beam.faces.filter(g => f.beam.onStep!.includes(g.end) && / (wall|bearing line)$/.test(g.against)).map(g => g.against.replace(/^edge (\d+) wall$/, "edge $1's wall").replace(/^(\S+) bearing line$/, "the line $1 bears on")).join(" and ")}, with nothing modelled there for it to meet: the wall or beam carries it`);
    return said;
  }
  /** Each Dutch gable: its sizes, and what stands where, in words. */
  function dutchWords(): NonNullable<RoofMade["facts"]["dutch_gables"]> {
    const sec = (f: Finished) => `${r1(f.member.size[0])} x ${r1(f.member.size[1])}`;
    return dutch.map(g => {
      const P = planeById(g.plane), S = r.dutch!.find(q => q.edge === g.edge)!.S, w = walings.get(g.plane)!, height = g.width / 2 * T, foot = P.z0 + g.d * T, barge = g.width / 2 / c;
      const sides = g.sides.map(id => finished.find(f => f.beam === gableRafters.get(`${g.plane}-${id}`))!);
      const jacks = finished.filter(f => f.beam.plane === g.plane && f.beam.faces.some(x => x.against === w.beam.id)).sort((p, q) => (p.member.centre ?? 0) - (q.member.centre ?? 0));
      const lengths = [...new Set(jacks.map(f => r1(f.member.length)))], words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] ?? "");
      const top = P.z0 + g.d * T + top0 - D / c;
      const said = `Edge ${g.edge + 1}'s hip end (${P.id}) finishes in a Dutch gable ${r1(g.width)} wide, its face set back ${r1(g.d)} from the outside of that wall (the hip end spans ${r1(S)}). The two hips stop at the gable's feet, ${r1(g.d)} in from both walls at ${r1(foot)} on the set-out line, each with one cheek cut against the outside face of its gable rafter (${words(sides.map(f => f.member.id))}): common rafters, plate to ridge, with their outside faces on the gable's line; the ridge runs on to that line, flush with them. The gable is ${r1(height)} high from its foot to the ridge's set-out line, and each barge is ${r1(barge)} from foot to ridge along the rafter. The waling plate (${w.member.id}, ${sec(w)}, ${r1(w.member.length)} long point to long point) runs level along the gable's foot on the hip end's side, its outside face on the gable's line and its top bevelled to the hip end's slope (${r1(top)} above the floor at the gable's line); its ends are cut against the hips. The crown and the jack rafters (${words(jacks.map(f => f.member.id))}) run from edge ${g.edge + 1}'s plate up onto the waling plate, ${lengths.length === 1 ? `each ${lengths[0]} long` : `${words(lengths.map(String))} long`}. Not modelled: the gable studs from the waling plate up to the gable rafters, and the gable's cladding; there is no barge overhang past the gable's face.`;
      return { edge: g.edge + 1, plane: P.id, width_mm: g.width, setback_mm: g.d, height_mm: height, foot_mm: foot, barge_mm: barge, span_mm: S, gable_rafters: sides.map(f => f.member.id), waling_plate: w.member.id, jack_rafters: jacks.map(f => f.member.id), said };
    });
  }
  const angle = Math.atan2(r.dir[1], r.dir[0]) / RAD;
  for (const part of parts) { const at = part.at!; part.at = [at[0] * r.dir[0] - at[1] * r.dir[1] + r.origin[0], at[0] * r.dir[1] + at[1] * r.dir[0] + r.origin[1], at[2]]; part.rot![2] += angle; }
  const payload: RoofMade["payload"] = {
    // Match the saved JSON exactly, including normalising negative zero.
    parts: JSON.parse(JSON.stringify(parts)) as ModelPart[],
    note: `${tag}: ${r.kind} at ${angledRoof && sk.planes.some(q => q.pitch !== p) ? [...new Set(sk.planes.map(q => q.pitch))].sort((a, b) => a - b).join(" and ") : p} degrees, ${parts.length} members`,
    made_by: { recipe: ROOF_RECIPE, params: JSON.parse(JSON.stringify(r.input)) as Record<string, RecipeValue> },
  };
  const problem = modelProblem(payload);
  if (problem) throw new RoofError(`${tag}: ${problem}`);
  return {
    payload,
    geom: { r, planes: sk.planes, members, skeleton: sk, faces, top0, xs: [0, r.L], centres },
    facts: {
      roof: tag, kind: r.kind,
      geometry: "The skeleton and cutting positions use the roof's own plan frame; r.origin and r.dir place that frame in the model; z is height above the floor.",
      measured: "Skeleton lengths are centre line to centre line on the plate set-out planes; every cutting length is finished long point to long point along its member axis; cut stations run along the top edge from its low long point.",
      outline_mm: { length: r.L, width: r.B },
      planes: sk.planes.map(pl => {
        const run = Math.max(...sk.faces.filter(f => f.plane === pl.id).flatMap(f => f.points.map(q => uOf(pl, q))));
        if (uneven) {
          // (each plane at its own plate height; a step's own plane, and any line it bears on with no wall under it)
          const own = (planeEdges.get(pl.id) ?? []).filter(e => e.edge >= 0), lines = steps.filter(s => s.wall === null && s.high === pl.id);
          // (a wall stepped out or in under its slope bears at its own plate: each height said)
          const atHeights = [...new Set(own.map(e => r1(pl.z0 + e.u * T)))];
          const walls = own.length ? `${[...new Set(own.map(e => sk.edges[e.edge].wall ?? "plate"))].join(" and ")}${atHeights.length > 1 ? "s" : ""} at ${atHeights.join(" and ")} (${r.front.w} wide)${atHeights.length > 1 ? `, edge${own.length > 1 ? "s" : ""} ${own.map(e => `${e.edge + 1} at ${r1(pl.z0 + e.u * T)}`).join(", ")}` : ""}` : "";
          const beams = lines.length ? `a wall or beam needed at ${r1(pl.z0)} on the line${lines.length > 1 ? "s" : ""} ${lines.map(s => `from (${Math.round(s.a[0])}, ${Math.round(s.a[1])}) to (${Math.round(s.b[0])}, ${Math.round(s.b[1])})`).join(" and ")} (not in the outline, not modelled)` : "";
          return { plane: pl.id, bears_on: [walls, beams].filter(Boolean).join("; and "), pitch_deg: p, rise_per_1000_run: T * 1000, run_mm: run, rise_mm: run * T, eave_overhang_mm: eaveAt(pl, 0) };
        }
        return {
          plane: pl.id,
          bears_on: `${sk.edges[Number(pl.id.slice(1)) - 1].wall ?? "plate"} at ${r.front.z} (${r.front.w} wide)`,
          pitch_deg: pl.pitch, rise_per_1000_run: tanOf(pl) * 1000, run_mm: run, rise_mm: run * tanOf(pl), eave_overhang_mm: each[Number(pl.id.slice(1)) - 1],
        };
      }),
      heights_mm: uneven
        ? { "top of the lowest plates": Math.min(...plates!.filter((_, i) => sk.edges[i].kind === "eave" && !sides.includes(i))), "top of the highest plates": Math.max(...plates!.filter((_, i) => sk.edges[i].kind === "eave" && !sides.includes(i))), "highest set-out ridge": Math.max(...sk.lines.flatMap(l => [l.a[2], l.b[2]])) }
        : { "top of plates": r.front.z, "highest set-out ridge": Math.max(...sk.lines.flatMap(l => [l.a[2], l.b[2]])) },
      ...(plates ? { plate_heights: { by_edge: `each edge its own, the top of its wall's plate: ${heightWords(sk.edges, plates)}; each plane rises at the pitch from its own wall's plate`, where: heightWhere() } } : {}),
      ...(dutch.length ? { dutch_gables: dutchWords() } : {}),
      set_out: ridgeEnds
        ? `${D} x ${t} rafters at ${S} centres, set out from the rafters the roof's shape places: a common each side at each end of a ridge, square to it, a crown end rafter from a ridge's end to the middle of a hip end, a gable's end rafters flush with it. Between a ridge's two ends the commons run from the one at the roof's ${r.rafters.setOut} (${fromStart ? "toward" : "away from"} the outline's first corner along its first edge, ${fromStart ? "toward" : "away from"} that edge across it), on both sides alike, and the last space is what is left; past each end the creepers run out to the corner; from a crown they run both ways, so the creepers each side of a hip meet it in pairs. Valley creepers stay on their plane's commons. A plane with no ridge end or crown of its own takes its set-out across a hip at one of its corners from the plane there, so the pairs still match; with no such hip, from its eave's corner. No rafter is kept less than one thickness clear of another: it is left out and said; so is a creeper under ${MIN_CREEPER} long. set_out_planes says what each plane is set out from; rafter_centres_mm is where each rafter is along its plane's eave, from the plane's first corner`
        : `${D} x ${t} rafters at ${S} centres from each plane's representative directed eave edge's ${r.rafters.setOut}; merged eaves share that datum, including signed stations beyond it; crown ends at ridge nodes; gable end rafters flush with the gable`,
      rafter_centres_mm: centres, ...(setOutPlanes.length ? { set_out_planes: setOutPlanes } : {}), rafters: [], members: counts,
      metres_by_section: [...sections].map(([section, data]) => ({ section, ...data, metres: r1(data.metres) })),
      overhangs: {
        eaves: oneEave ? `${eaveOnes[0] ?? 0} level, rafter tails ${r.tail}; hip and valley corner tails cut against both eave faces` : `each edge its own, level from the outside of its wall frame: ${eaveWords(sk.edges, each)}; rafter tails ${r.tail} where there is an eave, cut plumb at the outside of the plate where there is none`,
        ...(oneEave || !cornerWords().length ? {} : { corners: `${cornerWords().join(". ")}.` }),
      },
      bears: ["Birdsmouth bearing_faces_mm gives actual finite plate contacts; a seat cut alone does not establish plate bearing. Ends without plate contact butt the real sides or ends of hips, valleys and ridges; hips are dropped with square tops; valley tops follow their centre line. Roof-plane cuts trim corners and extended caps to the finite roof faces; use the reported roof_plane_cuts for those finished faces."],
      ...(tied?.facts ? { collar_ties: tied.facts } : {}),
      ...(purlined?.facts ? { underpurlins: purlined.facts } : {}),
      ...(cover?.fascias ? { fascias: cover.fascias } : {}),
      ...(cover?.battens ? { battens: cover.battens, batten_planes: cover.battenPlanes } : {}),
      cutting, skeleton: sk, frame: { origin: r.origin, dir: r.dir },
      ...(leftOut.length ? { left_out: leftOut } : {}),
      ...(results.length ? { overrides: results } : {}),
      ...(r.assumed.length ? { assumed: r.assumed } : {}),
      parts: parts.length,
    },
  };
}
