// One open pergola plane, beams along x and rafters up +y. No roof covering is inferred.
import { z } from "zod";
import { replayOverrides, retainedOverrides } from "./deck.js";
import type { ModelPart, Solid, Vec3 } from "../shared/protocol.js";
import { PERGOLA_RECIPE } from "../store/model.js";
import { buildModel } from "../shared/model3d/build.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { commonRafter } from "../shared/calc/roof.js";
import { rafterProfile, setOutZ, type Plane, type Profile } from "./roof-planes.js";
import { datum, fail, finish, grid, members, need, num, parse, place, resolve, section, setout, shared, sized, spaced, totals, type P2 } from "./outdoor.js";

const beams = sized.extend({ bearing: z.enum(["on_top", "housed"]).optional(), housing_depth: num(1, 200).optional(), overhang: z.tuple([num(0, 1500), num(0, 1500)]).optional() });
const rafters = spaced.extend({ overhang: z.tuple([num(0, 1500), num(0, 1500)]).optional(), ends: z.enum(["square", "plumb"]).optional(), seat: num(1, 400).optional() });
const battens = sized.extend({ spacing: num(20, 2400).optional(), first: num(0, 2400).optional(), overhang: z.tuple([num(0, 1500), num(0, 1500)]).optional() });
const braces = sized.extend({ length: num(100, 3000).optional(), places: z.array(z.object({ post: z.string().max(40), toward: z.enum(["start", "end"]), offset_from_beam: num(0, 600).optional() }).strict()).min(1).max(40).optional() });
export const PERGOLA_STYLE = z.object({ posts: grid.extend({ height: num(300, 6000).optional() }).optional(), beams: beams.optional(), rafters: rafters.optional(), battens: z.union([z.literal(false), battens]).optional(), braces: z.union([z.literal(false), braces]).optional() }).strict();
export const PERGOLA = z.object({ ...shared, overrides: retainedOverrides, outline: z.object({ length: num(200), width: num(200) }).strict().optional(), posts: PERGOLA_STYLE.shape.posts, beams: beams.optional(), rafters: rafters.optional(), pitch: num(-35, 35).optional(), fall: z.object({ rise: num(0, 10000), run: num(1) }).strict().optional(), battens: PERGOLA_STYLE.shape.battens, braces: PERGOLA_STYLE.shape.braces, ledger: sized.extend({ datum: datum.optional() }).optional(), style: z.object({ name: z.string().max(40), from: z.string().max(80).optional(), pergola: PERGOLA_STYLE.optional() }).strict().optional() }).strict();
export type PergolaInput = z.infer<typeof PERGOLA>;
export const parsePergola = (raw: unknown) => {
  if (raw && typeof raw === "object" && ("planes" in raw || "roof" in raw || "kind" in raw)) fail("A pergola with several roof planes is not built yet; give one flat or pitched open plane.");
  return parse(PERGOLA, raw);
};
export function resolvePergola(w: PergolaInput) {
  const s = resolve(w as unknown as Record<string, unknown>, w.style?.pergola as Record<string, unknown> | undefined, w.style?.name, w.style?.from);
  need(s, ["tag", "outline", "posts.size", "posts.x", "posts.y", "beams.size", "beams.bearing", "beams.overhang", "rafters.size", "rafters.spacing", "rafters.set_out_from", "rafters.overhang", "rafters.ends"]);
  const v = s.values as PergolaInput;
  if (v.posts?.height === undefined && v.ledger?.datum?.height !== undefined && v.beams?.size && v.beams.bearing) {
    v.posts = { ...v.posts, height: v.ledger.datum.height - (v.beams.bearing === "on_top" ? v.beams.size[0] : 0) };
    s.from["posts.height"] = "from ledger top and beam depth";
  } else need(s, ["posts.height"]);
  if (v.pitch === undefined && !v.fall) s.missing.push("pitch or fall (zero for flat)");
  if (v.beams?.bearing === "housed") need(s, ["beams.housing_depth"]);
  if (Math.abs(v.pitch ?? v.fall?.rise ?? 0) > 0) need(s, ["rafters.seat"]);
  if (v.ledger) need(s, ["ledger.size", "ledger.datum"]);
  if (v.battens) need(s, ["battens.size", "battens.spacing", "battens.first", "battens.overhang"]);
  if (v.braces) need(s, ["braces.size", "braces.length", "braces.places"]);
  return { ...s, input: v, original: w };
}
export type PergolaResolved = ReturnType<typeof resolvePergola>;
export type RafterGroup = { ids: string[]; count: number; length_mm: number; measured: string; end_cut_off_square_deg: number; end_cut_to_edge_deg: number; seat_cut_to_edge_deg: number; cuts: { heel_mm: number; seat_end_mm: number; seat_mm: number; depth_square_mm: number }[] };
export type PergolaFacts = {
  pergola: string; datum: string; measured: string; pitch_deg: number; members: ReturnType<typeof members>; counts: Record<string, number>;
  metres_by_section: ReturnType<typeof totals>; rafter_centres_mm: Record<string, number>;
  rafters: RafterGroup;
  rafter_groups: (RafterGroup & { section_mm: [number, number]; stock: ModelPart["stock"] })[];
  housings: { post: string; size_mm: Vec3; at_from_post_base_mm: Vec3 }[]; beam_undersides_mm: { y: number; height: number }[];
  post_top_reliefs: { post: string; rafter: string; x_from_post_mm: number; width_mm: number; profile_yz_from_post_mm: P2[] }[];
  overhangs_mm: { beams: [number, number]; rafters: [number, number] }; spans_mm: { beam_between_posts: number[]; rafter_between_beams: number[]; by_beam: { beam: string; supports: string[]; clear_mm: number[] }[]; by_rafter: { rafter: string; supports: string[]; clear_mm: number[] }[] };
  overrides: { number: number; result: string }[]; parts: number;
};
export type PergolaMade = { payload: ReturnType<typeof finish>; facts: PergolaFacts; input: PergolaInput; geometry: { plane: Plane; rafter_profile: Profile; sources: Record<string, string> } };

export function buildPergola(r: PergolaResolved): PergolaMade {
  if (r.missing.length) fail(`Give ${r.missing.join(", ")} together so the pergola can be checked.`);
  const w = r.input, L = w.outline!.length, B = w.outline!.width, signedPitch = w.pitch ?? -Math.atan2(w.fall!.rise, w.fall!.run) * 180 / Math.PI, p = Math.abs(signedPitch), sign = signedPitch < 0 ? -1 : 1;
  if (p > 35 || (w.pitch !== undefined && w.fall && Math.abs(signedPitch + Math.atan2(w.fall.rise, w.fall.run) * 180 / Math.PI) > 0.001)) fail("The fall and pitch disagree or exceed 35 degrees; give one signed pitch or a fall away from the first side.");
  const material = w.material ?? "plain", [px, py] = w.posts!.size!, H = w.posts!.height!, [bd, bt] = w.beams!.size!, [rd, rt] = w.rafters!.size!;
  if (H <= 0) fail("The ledger leaves no post height below the beam; give a higher ledger or shallower beam.");
  const xs = w.posts!.x!, ys = w.posts!.y!, housed = w.beams!.bearing === "housed", housing = housed ? w.beams!.housing_depth! : 0;
  if (new Set(xs).size !== xs.length || new Set(ys).size !== ys.length || xs.some((x, i) => x < px / 2 || x > L - px / 2 || (i > 0 && x - xs[i - 1] < px)) || ys.some((y, i) => y < py / 2 || y > B - py / 2 || (i > 0 && y - ys[i - 1] < py))) fail("The post grid crosses an edge, repeats or overlaps; give increasing centres with each whole post inside the outline.");
  if (xs.length < 2 || (!w.ledger && ys.length < 2)) fail("The pergola needs two post lines along each beam and two beam lines across it; give those grid lines or an attached ledger.");
  if (housed && (housing >= py || housing > bt || H <= bd)) fail("The housing cuts through the post or misses the beam; give a depth smaller than the post width and no greater than the beam width.");
  const beamY = (y: number) => housed ? y + py / 2 - housing : y - bt / 2;
  const allY = [...(w.ledger ? [0] : []), ...ys.map(beamY)];
  if (allY.some((y, i) => y < 0 || y + (i === 0 && w.ledger ? w.ledger.size![1] : bt) > B || (i > 0 && y < allY[i - 1] + (i === 1 && w.ledger ? w.ledger.size![1] : bt)))) fail("The beams or ledger overlap or go past the outline; give different grid lines or narrower members.");
  const widths = allY.map((_, i) => i === 0 && w.ledger ? w.ledger.size![1] : bt);
  const heels = allY.map((y, i) => sign > 0 ? y : y + widths[i]);
  const beamTop0 = housed ? H : H + bd, lowY = heels[0];
  if (w.ledger && (Math.abs(w.ledger.datum!.height - beamTop0) > 0.01 || Math.abs(Math.hypot(w.ledger.datum!.to[0] - w.ledger.datum!.from[0], w.ledger.datum!.to[1] - w.ledger.datum!.from[1]) - L) > 0.1)) fail("The wall datum must match the first beam top and the full pergola length; give that line and height.");
  const plane: Plane = { id: "P1", a: [0, lowY], dir: [sign, 0], up: [0, sign], z0: beamTop0, pitch: p };
  const seat = p ? w.rafters!.seat! : 0, c = Math.cos(p * Math.PI / 180);
  if (p && (seat > bt || (w.ledger && seat > w.ledger.size![1]) || seat * Math.sin(p * Math.PI / 180) >= rd)) fail("The rafter seat exceeds a support width or cuts through the rafter; give a smaller seat or different members.");
  const f = commonRafter(B, p, { depth: rd, seat }), top0 = rd / c - (f.bird?.plumb ?? 0);
  const [lowOver, highOver] = w.rafters!.overhang!, [startOver, endOver] = w.beams!.overhang!;
  const lowEnd = sign > 0 ? -lowOver - lowY : lowY - B - highOver, highEnd = sign > 0 ? B + highOver - lowY : lowY + lowOver;
  const pr = rafterProfile(p, rd, top0, [
    { kind: "tail", u: lowEnd, shape: w.rafters!.ends! },
    ...(p ? heels.map(y => ({ kind: "birdsmouth" as const, u: (y - lowY) * sign, plate: setOutZ(plane, [0, y]) - beamTop0 })) : []),
    { kind: "high_tail", u: highEnd, shape: w.rafters!.ends! },
  ]);
  if (typeof pr === "string") fail(`The rafter cannot be cut because ${pr}; give more overhang or different seat values.`);
  const profile = pr as Profile, parts: ModelPart[] = [], beamHeights: PergolaFacts["beam_undersides_mm"] = [];
  const box = (id: string, name: string, size: Vec3, at: Vec3, grain: ModelPart["grain"], cuts?: Solid[]) => parts.push({ id, name, material, stock: { type: "box", size }, at, grain, ...(cuts?.length ? { cuts } : {}) });
  ys.forEach(y => {
    const by = beamY(y), rise = setOutZ(plane, [0, by + (sign < 0 ? bt : 0)]) - beamTop0, beamTop = beamTop0 + rise, beamBottom = beamTop - bd;
    beamHeights.push({ y: by, height: beamBottom });
    box(`beam-${y}`, "Beam", [L + startOver + endOver, bt, bd], [-startOver, by, beamBottom], "x");
    for (const x of xs) {
      const id = `post-${x}-${y}`, postH = H + rise;
      if (postH <= 0 || (housed && postH < bd)) fail(`The post at y ${y} leaves its housing or beam below ground; give a greater first post height, less fall or shallower beam.`);
      const cuts: Solid[] = housed ? [{ type: "box", size: [px, housing, bd], at: [0, py - housing, postH - bd] }] : [];
      box(id, "Post", [px, py, postH], [x - px / 2, y - py / 2, 0], "z", cuts);
    }
  });
  if (w.ledger) { const [ld, lt] = w.ledger.size!; box("ledger", "Ledger", [L, lt, ld], [0, 0, beamTop0 - ld], "x"); beamHeights.unshift({ y: 0, height: beamTop0 - ld }); }
  const centres = setout(L, rt, w.rafters!.spacing!, w.rafters!.set_out_from);
  centres.forEach(x => parts.push({ id: `rafter-${x}`, name: "Rafter", material, grain: "x", stock: { type: "prism", plane: "xz", points: profile.pts, depth: rt }, at: [x + sign * rt / 2, lowY + sign * profile.origin[0], beamTop0 + profile.origin[1]], rot: [0, -p, sign * 90] }));
  const cuttingShape = (q: ModelPart) => JSON.stringify([q.stock, q.grain, q.rot, q.cuts]);
  const generatedShape = cuttingShape(parts.find(q => q.name === "Rafter")!);
  // A housed post continues beside its beam: where a pitched rafter crosses it, its top is coped
  // to that actual rafter profile, rather than leaving two solids occupying the same timber.
  const postReliefs: PergolaFacts["post_top_reliefs"] = [];
  const braceSupports = new Map<string, { post: string; beam: string; toward: string }>();
  let battenYBounds: [number, number] | undefined;
  const copePosts = (candidate: ModelPart[], reliefs: PergolaFacts["post_top_reliefs"] = []) => {
  if (housed && p > 0) for (const post of candidate.filter(q => q.name === "Post" && q.stock.type === "box")) {
    const at = post.at!;
    post.cuts = post.cuts?.filter(q => q.type === "box") ?? [];
    for (const raft of candidate.filter(q => q.name === "Rafter" && q.stock.type === "prism")) {
      const solid = buildModel({ parts: [raft] }).parts[0], size = (post.stock as Extract<Solid, { type: "box" }>).size;
      const left = Math.max(at[0], solid.bbox.min[0]), right = Math.min(at[0] + size[0], solid.bbox.max[0]);
      if (right <= left + 1e-6) continue;
      const stock = raft.stock as Extract<Solid, { type: "prism" }>, ra = raft.at!, s = Math.sin(p * Math.PI / 180);
      const yz = stock.points.map(([u, v]): P2 => [ra[1] + sign * (u * c - v * s) - at[1], ra[2] + u * s + v * c - at[2]]);
      const cut: Solid = { type: "prism", plane: "yz", points: yz, depth: right - left, at: [left - at[0], 0, 0] };
      const trial = buildModel({ parts: [{ ...post, cuts: [...post.cuts!, cut] }] }).parts[0];
      if (trial.cutEffects.some(q => q.cut === post.cuts!.length + 1)) continue;
      post.cuts!.push(cut);
      reliefs.push({ post: post.id, rafter: raft.id, x_from_post_mm: left - at[0], width_mm: right - left, profile_yz_from_post_mm: yz });
    }
  } };
  copePosts(parts);
  // Battens have their own frame on the rafter top. Centres are along the slope, not in plan.
  if (w.battens) {
    const [bw, bth] = w.battens.size!, [bo0, bo1] = w.battens.overhang!, first = w.battens.first!, step = w.battens.spacing!;
    if (step < bw) fail("The battens overlap at those centres; give centres at least their width.");
    const topStart = profile.sec.at(-1)![0], topEnd = profile.sec.at(-2)![0], len = (topEnd - topStart) / c;
    const ends = [lowY + sign * topStart, lowY + sign * topEnd], projection = -sign * bth * Math.sin(p * Math.PI / 180);
    battenYBounds = [Math.min(...ends) + Math.min(0, projection), Math.max(...ends) + Math.max(0, projection)];
    for (let k = 0; first + k * step + bw <= len + 1e-7; k++) {
      const u = topStart + (first + k * step) * c + (sign < 0 ? bw * c : 0), y = lowY + sign * u, z = beamTop0 + top0 + u * Math.tan(p * Math.PI / 180);
      parts.push({ id: `batten-${k}`, name: "Batten", material, grain: "x", stock: { type: "box", size: [L + bo0 + bo1, bw, bth] }, at: [-bo0, y, z], rot: [sign * p, 0, 0] });
    }
  }
  if (w.braces) {
    const [depth, thickness] = w.braces.size!, length = w.braces.length!, leg = length / Math.SQRT2;
    if (leg <= depth * Math.SQRT2) fail("The brace is too short for its section and two 45 degree cuts; give a longer brace or smaller section.");
    const seen = new Set<string>();
    for (const br of w.braces.places!) {
      const post = parts.find(q => q.id === br.post && q.name === "Post");
      if (!post || post.stock.type !== "box") fail("A brace names a missing post; give a post id from the pergola check.");
      const stock = post!.stock as Extract<Solid, { type: "box" }>, at = post!.at!, y = at[1] + py / 2, by = beamY(y), bottom = beamHeights.find(q => q.y === by)!.height;
      const sign = br.toward === "end" ? 1 : -1, start = at[0] + (sign > 0 ? px : 0), key = `${br.post}-${br.toward}`;
      if (seen.has(key) || start + sign * leg < 0 || start + sign * leg > L || thickness > bt || bottom - leg < 0 || stock.size[2] < bottom) fail("The brace repeats, crosses an end or does not fit under its beam; give a different place, length or section.");
      seen.add(key);
      const offset = br.offset_from_beam ?? (bt - thickness) / 2;
      if (offset + thickness > bt || by + offset >= at[1] + py || by + offset + thickness <= at[1]) fail("The brace misses its post or beam; give braces places offset_from_beam in mm from the beam's near y face so the brace touches both.");
      const sec: P2[] = [[0, 0], [leg, leg], [leg - depth * Math.SQRT2, leg], [0, depth * Math.SQRT2]];
      // Project section into its grain frame; rotate it back for the installed brace.
      const own = sec.map(([x, z]): P2 => [(x + z) / Math.SQRT2, (z - x) / Math.SQRT2]);
      parts.push({ id: `brace-${key}`, name: "Knee brace", material, grain: "x", stock: { type: "prism", plane: "xz", points: own, depth: thickness }, at: [start, by + offset + (sign > 0 ? 0 : thickness), bottom - leg], rot: [0, -45, sign > 0 ? 0 : 180] });
      braceSupports.set(`brace-${key}`, { post: br.post, beam: `beam-${y}`, toward: br.toward });
    }
  }
  const braceContacts = (candidate: ModelPart[]) => {
    const b = buildModel({ parts: candidate });
    for (const brace of candidate.filter(q => q.name === "Knee brace")) {
      // Repeated copies retain the original post, beam and contact direction.
      const source = [...braceSupports.keys()].find(id => brace.id === id || brace.id.startsWith(id) && /^(?:-d\d+)+$/.test(brace.id.slice(id.length)));
      const br = source ? braceSupports.get(source) : undefined;
      if (!br) return `${brace.id} needs an associated post and beam; give it through braces places`;
      const post = b.parts.find(q => q.id === br.post), beam = b.parts.find(q => q.id === br.beam);
      const shifted = (by: Vec3) => buildModel({ parts: [{ ...brace, at: brace.at!.map((v, i) => v + by[i]) as Vec3 }] }).parts[0];
      if (!post || !beam || volumeOf(intersect(post.polys, shifted([br.toward === "end" ? -0.01 : 0.01, 0, 0]).polys)) <= 1e-5 || volumeOf(intersect(beam.polys, shifted([0, 0, 0.01]).polys)) <= 1e-5) return `${brace.id} loses contact with its post or beam; give a brace place and offset_from_beam that touch both`;
    }
    return undefined;
  };
  const bounds = (candidate: ModelPart[]) => {
    copePosts(candidate);
    const b = buildModel({ parts: candidate });
    for (const q of b.parts) {
      const xover = q.name === "Beam" ? [startOver, endOver] : q.name === "Batten" && w.battens ? w.battens.overhang! : [0, 0];
      const ybounds = q.name === "Batten" && battenYBounds ? battenYBounds : q.name === "Rafter" ? [-lowOver, B + highOver] : [0, B];
      if (q.bbox.min[0] < -xover[0] - 0.05 || q.bbox.max[0] > L + xover[1] + 0.05 || q.bbox.min[1] < ybounds[0] - 0.05 || q.bbox.max[1] > ybounds[1] + 0.05 || q.bbox.min[2] < -0.05) return `${q.id} goes outside its outline or below ground`;
    }
    return braceContacts(candidate);
  };
  const initialIssue = bounds(parts); if (initialIssue) fail(`The members cannot fit because ${initialIssue}; change their positions or sizes.`);
  const overrides = replayOverrides(parts, w.overrides, bounds);
  copePosts(parts, postReliefs);
  const braceIssue = braceContacts(parts); if (braceIssue) fail(`The members cannot fit because ${braceIssue}; change their positions or sizes.`);
  const ms = members(parts), rs = ms.filter(q => q.kind === "Rafter");
  // A moved member still reports its real origin and angles; housing locations remain relative to its own base.
  const actualHousings: PergolaFacts["housings"] = parts.filter(q => q.name === "Post").flatMap(post => (post.cuts ?? []).flatMap(cut =>
    cut.type === "box" ? [{ post: post.id, size_mm: cut.size, at_from_post_base_mm: cut.at ?? [0, 0, 0] as Vec3 }] : []));
  const built = buildModel({ parts }).parts;
  // Measure support contact after every accepted edit, before the wall placement.
  const lifted = (q: (typeof built)[number]) => q.polys.map(f => ({ ...f, v: f.v.map((v): Vec3 => [v[0], v[1], v[2] + 0.01]), p: { n: f.p.n, w: f.p.w + f.p.n[2] * 0.01 } }));
  const beamSpans = built.filter(q => q.name === "Beam").map(beam => {
    const posts = built.filter(q => q.name === "Post" && volumeOf(intersect(beam.polys, lifted(q))) > 1e-5).sort((a, b) => a.bbox.min[0] - b.bbox.min[0]);
    return { beam: beam.id, supports: posts.map(q => q.id), clear_mm: posts.slice(1).map((q, i) => q.bbox.min[0] - posts[i].bbox.max[0]) };
  });
  const rafterSpans = built.filter(q => q.name === "Rafter").map(raft => {
    const supports = built.filter(q => ["Beam", "Ledger"].includes(q.name) && volumeOf(intersect(raft.polys, lifted(q))) > 1e-5).sort((a, b) => a.bbox.min[1] - b.bbox.min[1]);
    return { rafter: raft.id, supports: supports.map(q => q.id), clear_mm: supports.slice(1).map((q, i) => q.bbox.min[1] - supports[i].bbox.max[1]) };
  });
  const groups = new Map<string, PergolaFacts["rafter_groups"][number]>();
  for (const member of rs) {
    const part = parts.find(q => q.id === member.id)!, shape = cuttingShape(part);
    const key = JSON.stringify([shape, member.section, member.length_mm]);
    const generated = shape === generatedShape;
    const group = groups.get(key) ?? {
      ids: [], count: 0, length_mm: member.length_mm, section_mm: member.section, stock: structuredClone(part.stock),
      measured: "long point to long point along the grain",
      end_cut_off_square_deg: generated && w.rafters!.ends === "plumb" ? f.bevel : 0,
      end_cut_to_edge_deg: generated && w.rafters!.ends === "plumb" ? f.plumbToEdge : 90,
      seat_cut_to_edge_deg: generated ? p : 0,
      cuts: generated ? profile.birds.map(b => ({ heel_mm: b.heel[0], seat_end_mm: b.seatEnd[0], seat_mm: b.seat, depth_square_mm: b.square })) : [],
    };
    group.ids.push(member.id); group.count++; groups.set(key, group);
  }
  const rafterGroups = [...groups.values()];
  // The legacy field describes only the generated profile. All final members,
  // including added box stock, occur exactly once in the grouped schedule.
  const common = rafterGroups.find(g => g.ids.some(id => cuttingShape(parts.find(q => q.id === id)!) === generatedShape));
  const facts: PergolaFacts = {
    pergola: w.tag!, datum: w.ledger ? `Ground is z 0; wall ${w.ledger.datum!.wall} runs from [${w.ledger.datum!.from.join(", ")}] to [${w.ledger.datum!.to.join(", ")}]; ledger top is z ${beamTop0}; +y is left of that wall line.` : "Ground is z 0; x runs along the beams from the outline start; y runs across; post height is ground to the first row's post top.",
    measured: "Member cutting lengths are along the grain, long point to long point; clear spans are horizontal plan distances between final contacting support faces; housing positions and rafter relief profiles are from each post's own bottom corner; housed post tops are coped to crossing rafters; beam underside heights are above ground; overhangs are level beyond the outline; origins and angles are in the local plan before the wall datum turn.",
    pitch_deg: signedPitch, members: ms, counts: Object.fromEntries([...new Set(ms.map(q => q.kind))].map(k => [k, ms.filter(q => q.kind === k).length])), metres_by_section: totals(ms),
    rafter_centres_mm: Object.fromEntries(built.filter(q => q.name === "Rafter").map(q => { const x = (q.bbox.min[0] + q.bbox.max[0]) / 2; return [q.id, w.rafters!.set_out_from === "end" ? L - x : x]; })),
    rafters: common ?? { ids: [], count: 0, length_mm: 0, measured: "no generated rafters remain; use rafter_groups", end_cut_off_square_deg: 0, end_cut_to_edge_deg: 90, seat_cut_to_edge_deg: 0, cuts: [] },
    rafter_groups: rafterGroups,
    housings: actualHousings, post_top_reliefs: postReliefs, beam_undersides_mm: parts.filter(q => ["Beam", "Ledger"].includes(q.name)).map(q => ({ y: q.at![1], height: q.at![2] })), overhangs_mm: { beams: w.beams!.overhang!, rafters: w.rafters!.overhang! },
    spans_mm: { beam_between_posts: [...new Set(beamSpans.flatMap(q => q.clear_mm))], rafter_between_beams: [...new Set(rafterSpans.flatMap(q => q.clear_mm))], by_beam: beamSpans, by_rafter: rafterSpans }, overrides, parts: parts.length,
  };
  place(parts, w.ledger?.datum);
  return { payload: finish(PERGOLA_RECIPE, r.original, parts, `${w.tag}: pergola ${L} by ${B}, ${signedPitch} degrees, first post top ${H} above ground`), facts, input: w, geometry: { plane, rafter_profile: profile, sources: r.from } };
}
export function makePergola(raw: unknown): PergolaMade | { error: string; missing?: string[] } {
  try { const r = resolvePergola(parsePergola(raw)); if (r.missing.length) return { error: `Give ${r.missing.join(", ")} together so the pergola can be checked.`, missing: r.missing }; return buildPergola(r); }
  catch (e) { if (e instanceof Error) return { error: e.message }; throw e; }
}
