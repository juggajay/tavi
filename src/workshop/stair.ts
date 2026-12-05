// Timber stairs. Shared calculators select step geometry; this file builds and checks physical members.
// All coordinates and lengths are mm. A flight's x climbs, y crosses, z rises from its lower floor.
import { z } from "zod";
import type { ModelPart, ModelPayload, RecipeValue, Solid, Vec3 } from "../shared/protocol.js";
import { stairCalc, stairOptions } from "../shared/calc/stairs.js";
import { NCC_BARRIERS as BARRIER, NCC_HEADROOM, NCC_STAIRS, nccSource } from "../shared/calc/ncc.js";
import { MAKERS, STAIR_RECIPE, modelProblem } from "../store/model.js";
import { buildModel, buildPart } from "../shared/model3d/build.js";
import { boxesOverlap } from "../shared/model3d/math.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";

const mm = (lo = 0, hi = 30000) => z.number().finite().min(lo).max(hi);
const size = z.tuple([mm(10, 600), mm(10, 300)]);
const strings = z.object({ kind: z.enum(["cut", "housed"]).optional(), size: size.optional(), count: z.number().int().min(2).max(12).optional(), housing_depth_mm: mm(1, 100).optional(), top_margin_mm: mm(0, 200).optional() }).strict();
const tread = z.object({ thickness_mm: mm(10, 150).optional(), nosing_mm: mm(0, 100).optional() }).strict();
const landing = z.object({ lower_risers: z.number().int().min(2).max(18).optional(), length_mm: mm(100, 5000).optional(), gap_mm: mm(0, 3000).optional(), deck_mm: mm(10, 150).optional(), trimmer: size.optional(), joist: size.optional(), spacing_mm: mm(20, 1200).optional(), support: z.enum(["posts", "walls"]).optional(), post: size.optional() }).strict();
const guard = z.object({ flight: z.number().int().min(1).max(2), side: z.enum(["left", "right"]), newel: size.optional(), newel_height_mm: mm(100, 2500).optional(), rail: size.optional(), height_mm: mm(100, 1800).optional(), baluster: size.optional(), spacing_mm: mm(10, 600).optional(), first_gap_mm: mm(0, 600).optional() }).strict();
export const STAIR_MEMBERS = { strings: strings.optional(), tread: tread.optional(), riser_mm: mm(5, 100).optional(), carriage: size.optional(), guards: z.array(guard).max(4).optional() };
export const STAIR_STYLE = z.object({ ...STAIR_MEMBERS }).strict();
export const STAIR_OVERRIDE = z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().max(40).optional(), flight: z.number().int().min(1).max(2).optional(), by: mm(-5000, 5000).optional(), at: mm(0, 10000).optional(), side: z.enum(["left", "right"]).optional() }).strict();
export const STAIR = z.object({
  tag: z.string().trim().min(1).max(12).regex(/^[\w.-]+$/).optional(), title: z.string().max(120).optional(),
  layout: z.enum(["straight", "quarter", "half"]).optional(), total_rise_mm: mm(100, 6500).optional(), width_mm: mm(200, 3000).optional(),
  going_mm: mm(1, 600).optional(), run_available_mm: mm(100, 15000).optional(), room_mm: z.tuple([mm(100, 20000), mm(100, 20000)]).optional(), risers: z.number().int().min(2).max(36).optional(),
  open_risers: z.boolean().optional(), top_tread: z.enum(["level", "below"]).optional(), ...STAIR_MEMBERS,
  landing: landing.optional(), ceiling_mm: mm(100, 15000).optional(), upper_floor_depth_mm: mm(1, 2000).optional(),
  // Distance below the finished external upper floor to the underside receiving the terminal riser.
  upper_floor_receiving_mm: mm(0, 2000).optional(),
  style: z.object({ name: z.string().max(40), from: z.string().max(80).optional(), stair: STAIR_STYLE }).strict().optional(),
  overrides: z.array(STAIR_OVERRIDE).max(60).optional(), from: z.string().max(80).optional(),
}).strict();
export type StairInput = z.infer<typeof STAIR>;
export type StairOverride = z.infer<typeof STAIR_OVERRIDE>;
export class StairError extends Error {}
const fail = (s: string): never => { throw new StairError(s); };
const words = (a: string[]) => a.join(", ");
type P2 = [number, number];
const EPS = 1e-7, RAD = Math.PI / 180;

export function parseStair(raw: unknown): StairInput {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (obj.winders !== undefined) return fail("Winders are not built yet; give a framed turning landing instead.");
    if (obj.layout !== undefined && !["straight", "quarter", "half"].includes(String(obj.layout))) return fail("That stair layout is not built yet; give a straight flight, a quarter turn or a dog-leg with a framed landing.");
  }
  const p = STAIR.safeParse(raw);
  if (p.success) return p.data;
  const i = p.error.issues[0];
  return fail(`The stair ${i.path.join(" ") || "input"} is not understood; give ${i.code === "unrecognized_keys" ? "only straight, quarter or half flights and their named values" : "a value within the stated input limits"}.`);
}

// Resolve individual leaves, so a job's thickness can replace a style's thickness without losing its nosing.
export function resolveStair(input: StairInput) {
  const w = structuredClone(input), from: Record<string, string> = {}, missing: string[] = [];
  const merge = (own: Record<string, unknown>, st: Record<string, unknown>, path = "") => {
    for (const k of new Set([...Object.keys(own), ...Object.keys(st)])) {
      const key = path + k, a = own[k], b = st[k];
      if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) merge(a as Record<string, unknown>, b as Record<string, unknown>, key + ".");
      else if (a !== undefined) from[key] = input.from ? `given (${input.from})` : "given";
      else if (b !== undefined) { own[k] = structuredClone(b); from[key] = `style ${input.style!.name}${input.style?.from ? ` (${input.style.from})` : ""}`; }
    }
  };
  merge(w as unknown as Record<string, unknown>, input.style?.stair ?? {});
  const need = (key: string, v: unknown, label = key.replace(/_/g, " ")) => { if (v === undefined) missing.push(label); };
  need("tag", w.tag, "stair tag"); need("layout", w.layout); need("total_rise_mm", w.total_rise_mm, "floor-to-floor rise"); need("width_mm", w.width_mm, "stair width");
  if (w.going_mm === undefined && w.run_available_mm === undefined && w.room_mm === undefined) missing.push("the going or available room");
  need("open_risers", w.open_risers, "whether risers are open or closed"); need("top_tread", w.top_tread, "whether the top tread is level with or below the upper floor");
  need("strings.kind", w.strings?.kind, "cut or housed stringers"); need("strings.size", w.strings?.size, "stringer size"); need("strings.count", w.strings?.count, "stringer count");
  need("tread.thickness_mm", w.tread?.thickness_mm, "tread thickness"); need("tread.nosing_mm", w.tread?.nosing_mm, "tread nosing (0 for none)");
  if (w.open_risers === false) need("riser_mm", w.riser_mm, "riser thickness");
  if (w.top_tread === "below") need("upper_floor_receiving_mm", w.upper_floor_receiving_mm, "external upper floor receiving underside below finished floor (upper_floor_receiving_mm)");
  if (w.strings?.kind === "housed") { need("strings.housing_depth_mm", w.strings.housing_depth_mm, "housing depth"); need("strings.top_margin_mm", w.strings.top_margin_mm, "stringer top edge above the nosing line, measured plumb"); }
  if (w.layout && w.layout !== "straight") {
    for (const [k, label] of Object.entries({ lower_risers: "risers to the landing", length_mm: "landing length", deck_mm: "landing deck thickness", trimmer: "landing trimmer size", joist: "landing joist size", spacing_mm: "landing joist centres", support: "landing support: posts or walls" })) need(`landing.${k}`, w.landing?.[k as keyof NonNullable<StairInput["landing"]>], label);
    if (w.layout === "half") need("landing.gap_mm", w.landing?.gap_mm, "gap between flights (0 for none)");
    if (w.landing?.support === "posts") need("landing.post", w.landing.post, "landing post size");
  }
  for (const [i, g] of (w.guards ?? []).entries()) {
    if (!g.newel && !g.rail && !g.baluster) missing.push(`flight ${g.flight} ${g.side}: which members and their sizes`);
    if (g.newel) need(`guards.${i}.newel_height_mm`, g.newel_height_mm, `flight ${g.flight} ${g.side} newel height from its base`);
    if (g.rail || g.baluster) need(`guards.${i}.height_mm`, g.height_mm, `flight ${g.flight} ${g.side} rail top or free baluster top height above nosings`);
    if (g.baluster) {
      need(`guards.${i}.spacing_mm`, g.spacing_mm, `flight ${g.flight} ${g.side} baluster centres`);
      need(`guards.${i}.first_gap_mm`, g.first_gap_mm, `flight ${g.flight} ${g.side} first baluster clear gap from the lower newel inside face, or flight start without a newel (first_gap_mm)`);
    }
  }
  return { input: w, original: input, from, missing };
}

export type FlightFacts = { id: string; risers: number; goings: number; rise_mm: number; going_mm: number; nosing_mm: number; two_r_plus_g_mm: number; pitch_deg: number; total_rise_mm: number; total_going_mm: number; top_tread: string; origin_mm: Vec3; turn_deg: number; checks: ReturnType<typeof stairCalc>["checks"]; headroom?: { opening_from_top_riser_mm: number; opening_start_x_mm: number; ceiling_adjustment_for_nosing_mm: number; measured: string } };
export type StringFacts = { id: string; flight: string; kind: string; section_mm: P2; overall_mm: number; blank_length_mm: number; bottom_long_point_mm: Vec3; top_long_point_mm: Vec3; plumb_cut_deg: number; level_cut_deg: number; ends: string; throat_mm?: number; marks: { step: number; rise_line_mm: number; going_line_mm: number; seat_start_mm: P2; seat_end_mm: P2 }[]; housings: { step: number; kind: string; position_mm: Vec3; size_mm: Vec3; depth_mm: number }[] };
export type MemberFact = { id: string; name: string; section_mm: P2; length_mm: number };
export type StairMade = { payload: ModelPayload; facts: {
  stair: string; datum: string; measured: string; width_means: string;
  risers: number; goings: number; total_rise_mm: number; total_going_mm: number; top_tread: string;
  flights: FlightFacts[]; stringers: StringFacts[]; members: Record<string, number>; schedule: MemberFact[]; total_length_mm: number;
  tread_sizes: { id: string; size_mm: Vec3 }[]; riser_sizes: { id: string; size_mm: Vec3 }[];
  landing?: { height_mm: number; size_mm: Vec3; support: string; members: string[] };
  guards: { flight: number; side: string; height_mm?: number; newel_height_mm?: number; spacing_mm?: number; clear_gaps_mm?: number[]; checks: FlightFacts["checks"]; members: string[] }[];
  footprint_mm: P2; shift_mm: Vec3; overrides: { number: number; result: string }[]; warnings: string[]; parts: number;
} };

/** Clip a side outline above the lower floor. */
function aboveFloor(poly: P2[]): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (a[1] >= 0) out.push(a);
    if ((a[1] >= 0) !== (b[1] >= 0)) { const t = -a[1] / (b[1] - a[1]); out.push([a[0] + t * (b[0] - a[0]), 0]); }
  }
  return out.filter((p, i) => Math.hypot(p[0] - out[(i + 1) % out.length][0], p[1] - out[(i + 1) % out.length][1]) > EPS);
}

export function buildStair(resolved: ReturnType<typeof resolveStair>): StairMade {
  if (resolved.missing.length) fail(`Give ${words(resolved.missing)} before making the stair.`);
  const w = resolved.input, layout = w.layout!, H = w.total_rise_mm!, W = w.width_mm!, st = w.strings!, [D, t] = st.size!, tt = w.tread!.thickness_mm!, nose = w.tread!.nosing_mm!, rt = w.open_risers ? 0 : w.riser_mm!, housed = st.kind === "housed", hd = st.housing_depth_mm ?? 0;
  const B = W + (housed ? 2 * t : 0), l = w.landing, nf = layout === "straight" ? 1 : 2;
  if (!w.tag) fail("The stair needs a tag; give its short name.");
  if (layout === "straight" && l) fail("A straight flight has no turning landing here; leave out landing or give a quarter or half turn.");
  if (housed && st.count !== 2) fail("Housed flights have two outer strings here; give count 2 and a carriage size for a centre support.");
  if (housed && hd >= t) fail("The housing would go through the stringer; give a housing depth smaller than its thickness.");
  if (!housed && (st.housing_depth_mm !== undefined || st.top_margin_mm !== undefined)) fail("Housing depth and top margin belong to housed strings; leave them out for cut strings.");
  if (layout !== "straight" && l!.length_mm! < B) fail("The turning landing is shorter than the flight is wide; give a landing length at least the outside flight width.");
  if (w.ceiling_mm !== undefined && w.upper_floor_depth_mm !== undefined) fail("Give either the ceiling height or the upper floor depth so the headroom source is clear.");
  if ((w.guards ?? []).some(g => g.flight > nf)) fail("That guard names a flight which is absent; give a flight present in this stair.");
  if (new Set((w.guards ?? []).map(g => `${g.flight}-${g.side}`)).size !== (w.guards ?? []).length) fail("Two guards name the same flight side; give each side once.");

  // Ask the existing calculator for every candidate, including all its checks; no local code-limit table.
  const candidates: { n: number; G: number; score: number; calcs: ReturnType<typeof stairCalc>[] }[] = [];
  let reason = "No flight fits those values";
  for (const n of w.risers ? [w.risers] : Array.from({ length: nf === 1 ? 17 : 33 }, (_, i) => i + 2 * nf)) {
    const ns = nf === 1 ? [n] : [l!.lower_risers!, n - l!.lower_risers!];
    if (ns.some(v => v < 2)) continue;
    let cap = w.run_available_mm === undefined ? Infinity : w.run_available_mm / Math.max(...ns.map(v => v - 1));
    if (w.room_mm) {
      const [x, y] = w.room_mm;
      if (layout === "straight") cap = Math.min(cap, (x - rt - nose) / (n - 1 + (w.top_tread === "level" ? 1 : 0)));
      else if (layout === "quarter") cap = Math.min(cap, (x - rt - nose - l!.length_mm!) / (ns[0] - 1), (y - B) / (ns[1] - 1 + (w.top_tread === "level" ? 1 : 0)));
      else cap = Math.min(cap, (x - rt - nose - l!.length_mm!) / (ns[0] - 1), (x - l!.length_mm!) / (ns[1] - 1 + (w.top_tread === "level" ? 1 : 0)));
    }
    if (cap <= 0) continue;
    try {
      const seed = stairCalc({ total_rise_mm: H, risers: n, going_mm: w.going_mm, ...(Number.isFinite(cap) ? { run_available_mm: cap * (n - 1) } : {}) });
      const G = Number(seed.answer.going_mm);
      // Headroom is measured below from the actual nose line. The shared calculator clamps its
      // crossing at the first riser and can return negative lengths; do not forward those figures.
      const calcs = ns.map(nn => stairCalc({ total_rise_mm: H * nn / n, risers: nn, going_mm: G, width_mm: W, open_risers: w.open_risers, tread_thickness_mm: tt, ...(Number.isFinite(cap) ? { run_available_mm: (nn - 1) * cap } : {}) }));
      const bad = calcs.flatMap(c => c.checks).find(c => !c.ok);
      if (bad) { reason = `${bad.what} is ${bad.value}, outside ${bad.limit}`; continue; }
      if (calcs.some(c => c.answer.fits_run === false)) { reason = "The flight exceeds the available room"; continue; }
      candidates.push({ n, G, calcs, score: stairOptions(H).findIndex(o => o.risers === n) });
    } catch (e) { reason = e instanceof Error ? e.message.replace(/\.$/, "") : reason; }
  }
  // The preferred count is the calculator's own choice, followed by its listed alternatives' order.
  if (!candidates.length) fail(`${reason}; give a different rise, going, riser count or more room.`);
  const preference = stairCalc({ total_rise_mm: H, going_mm: w.going_mm, run_available_mm: nf === 1 ? w.run_available_mm : undefined }).answer.risers;
  candidates.sort((a, b) => Number(b.n === preference) - Number(a.n === preference) || a.score - b.score);
  const chosen = candidates[0];
  if (!chosen) fail(`${reason}; give a different rise, going, riser count or more room.`);
  const { n, G, calcs } = chosen!;
  // The public calculator rounds its displayed riser; retain the exact floor division for vertices.
  const R = H / n, p = Math.atan2(R, G), c = Math.cos(p), s = Math.sin(p), T = R / G;
  if (tt >= R || rt >= G) fail("A tread or riser consumes a whole step; give thinner members.");
  if ((st.count! * t > B) || (w.carriage && w.carriage[1] > W - 2 * t)) fail("The stringers cannot fit across the width; give fewer or narrower strings or more width.");
  const ns = nf === 1 ? [n] : [l!.lower_risers!, n - l!.lower_risers!];
  const L1 = (ns[0] - 1) * G;
  const parts: ModelPart[] = [], schedule: MemberFact[] = [], sf: StringFacts[] = [], flights: FlightFacts[] = [], treadSizes: { id: string; size_mm: Vec3 }[] = [], riserSizes: { id: string; size_mm: Vec3 }[] = [], overrides: StairMade["facts"]["overrides"] = [], guardFacts: StairMade["facts"]["guards"] = [];
  const warnings = [...new Set(calcs.flatMap(x => x.warnings))];
  const add = (part: ModelPart, section: P2, length: number) => {
    if (parts.length >= MAKERS[STAIR_RECIPE].most) fail(`The stair exceeds ${MAKERS[STAIR_RECIPE].most} parts; give fewer optional members or separate flights.`);
    parts.push(part); schedule.push({ id: part.id, name: part.name, section_mm: section, length_mm: length });
  };
  const box = (id: string, name: string, at: Vec3, sz: Vec3, grain: "x" | "y" | "z" = "y", rot: Vec3 = [0, 0, 0]) => add({ id, name, material: "hardwood", stock: { type: "box", size: sz }, at, rot, grain }, [sz[(grain === "x" ? 1 : 0)], sz[(grain === "z" ? 1 : 2)]], sz[grain === "x" ? 0 : grain === "y" ? 1 : 2]);
  for (let fi = 0; fi < nf; fi++) {
    const N = ns[fi], F = `F${fi + 1}`, lastLevel = fi === nf - 1 && w.top_tread === "level", m = N - 1 + Number(lastLevel), run = m * G;
    const receiving = fi < nf - 1 ? l!.deck_mm! : lastLevel ? tt : w.upper_floor_receiving_mm;
    const terminalHeight = R - receiving!;
    if (!w.open_risers && terminalHeight <= 0) fail(`${F} terminal riser has no positive height; give the actual receiving underside less than the rise.`);
    const terminalGap = w.open_risers ? R - receiving! : undefined;
    if (terminalGap !== undefined && (terminalGap < 0 || terminalGap >= NCC_STAIRS.openRiserSphere.mm)) fail(`${F} open gap below the receiving surface is ${terminalGap} mm; it must be nonnegative and under ${NCC_STAIRS.openRiserSphere.mm} mm. Give the actual receiving thickness or close the risers.`);
    const origin: Vec3 = fi === 0 ? [0, 0, 0] : layout === "quarter" ? [L1 + l!.length_mm!, B, ns[0] * R] : [L1, 2 * B + l!.gap_mm!, ns[0] * R];
    const turn = fi === 0 ? 0 : layout === "quarter" ? 90 : 180, ca = Math.round(Math.cos(turn * RAD)), sa = Math.round(Math.sin(turn * RAD));
    const world = (x: number, y: number, z: number): Vec3 => [origin[0] + ca * x - sa * y, origin[1] + sa * x + ca * y, origin[2] + z];
    const startPart = parts.length;
    const treadY = housed ? t - hd : 0, treadWidth = housed ? W + 2 * hd : W;
    const steps = Array.from({ length: m }, (_, k) => ({ k, x: k * G, z: (k + 1) * R }));
    // Built from the bottom up: riser, tread, riser. A closed riser stands on the back of the tread below it, so
    // every tread with a riser above runs back under that riser by its thickness.
    const under = (k: number) => k < N - 1 ? rt : 0;
    for (const { k, x, z } of steps) {
      const sz: Vec3 = [G + nose + under(k), treadWidth, tt], id = `${F}-T${k + 1}`;
      box(id, "Tread", [x - rt - nose, treadY, z - tt], sz); treadSizes.push({ id, size_mm: sz });
    }
    if (!w.open_risers) for (let k = 0; k < N; k++) {
      const id = `${F}-R${k + 1}`, sz: Vec3 = [rt, treadWidth, k === N - 1 ? terminalHeight : R - tt];
      box(id, "Riser", [k * G - rt, treadY, k * R], sz); riserSizes.push({ id, size_mm: sz });
    }
    type StringPlace = { id: string; y: number; D: number; t: number; kind: "cut" | "housed"; fixed?: boolean };
    const places: StringPlace[] = Array.from({ length: st.count! }, (_, k) => ({ id: `${F}-S${k + 1}`, y: k * (B - t) / (st.count! - 1), D, t, kind: st.kind!, fixed: housed }));
    if (w.carriage) places.push({ id: `${F}-C`, y: (B - w.carriage[1]) / 2, D: w.carriage[0], t: w.carriage[1], kind: "cut" });
    for (const [oi, o] of (w.overrides ?? []).entries()) {
      if ((o.flight ?? (Number(/^F(\d+)/.exec(o.member ?? "")?.[1]) || 1)) !== fi + 1) continue;
      const result = (text: string) => overrides.push({ number: oi + 1, result: text });
      const q = places.find(x => x.id === o.member), isAdd = o.do === "add";
      if (!q && !isAdd) { result(`no longer fits: ${o.member ?? "member"} is absent; give a stringer id`); continue; }
      if (q?.fixed) { result("not done: outer housed strings define the width; change the width or add a cut carriage"); continue; }
      if (o.do === "remove") {
        if (places.length <= 2) { result("not done: at least two strings must remain"); continue; }
        places.splice(places.indexOf(q!), 1); result("done"); continue;
      }
      if ((o.do === "move" && o.by === undefined) || (isAdd && o.at === undefined) || (o.do === "double" && o.side === undefined)) { result("not done: give by for move, at for add, or side for double"); continue; }
      const base = q ?? { id: "", y: 0, D: w.carriage?.[0] ?? D, t: w.carriage?.[1] ?? t, kind: "cut" as const };
      const y = isAdd ? o.at! : o.do === "move" ? base.y + o.by! : o.side === "right" ? base.y - base.t : base.y + base.t;
      if (y < -EPS || y + base.t > B + EPS || places.some(x => (o.do !== "move" || x !== q) && Math.min(y + base.t, x.y + x.t) - Math.max(y, x.y) > EPS)) { result("no longer fits: it crosses another string or the outside edge"); continue; }
      if (o.do === "move") q!.y = y;
      else places.push({ ...base, id: isAdd ? `${F}-A${oi + 1}` : `${base.id}-D${oi + 1}`, y, fixed: false });
      result("done");
    }
    if (places.some((a, i) => places.some((b, j) => i !== j && Math.min(a.y + a.t, b.y + b.t) - Math.max(a.y, b.y) > EPS))) fail("A carriage overlaps another string; give a different string count or a narrower carriage.");
    for (const q of places) {
      const top0 = q.kind === "cut" ? R - tt : R + (rt + nose) * T + st.top_margin_mm!, bottom0 = top0 - q.D / c;
      const raw = aboveFloor([[0, bottom0], [run, bottom0 + run * T], [run, top0 + run * T], [0, top0]]);
      const projected = raw.map(([x, z]): P2 => [x * c + z * s, -x * s + z * c]);
      const a0 = Math.min(...projected.map(v => v[0])), b0 = Math.min(...projected.map(v => v[1])), a1 = Math.max(...projected.map(v => v[0]));
      const own = (x: number, z: number): P2 => [x * c + z * s - a0, -x * s + z * c - b0];
      const cuts: Solid[] = [], marks: StringFacts["marks"] = [], housings: StringFacts["housings"] = [];
      let throat: number | undefined;
      if (q.kind === "cut") {
        throat = q.D - G * s;
        if (throat <= 0) fail("The step cuts pass through a stringer; give a deeper stringer or a different step geometry.");
        for (const { k, x, z } of steps) {
          const za = z - tt;
          cuts.push({ type: "prism", plane: "xz", depth: q.t + 2, at: [0, -1, 0], points: [[x, za], [x + G, za], [x + G, za + R + 1], [x, za + R + 1]].map(([xx, zz]) => own(xx, zz)) });
          // The vertical line at x and level line at za intersect the original straight top edge here.
          const riseMark = own(x, top0 + x * T)[0], levelX = (za - top0) / T;
          marks.push({ step: k + 1, rise_line_mm: riseMark, going_line_mm: own(levelX, za)[0], seat_start_mm: [x, za], seat_end_mm: [x + G, za] });
        }
      } else {
        const cy = q.y === 0 ? q.t - hd : -1, depth = hd + 1;
        // Each housing is listed as its own rectangle; the timber is cut to their outline.
        const housing = (k: number, kind: string, x: number, z: number, dx: number, dz: number): P2[] => {
          const pts: P2[] = [[x, z], [x + dx, z], [x + dx, z + dz], [x, z + dz]];
          const crossDepth = pts.map(([xx, zz]) => own(xx, zz)[1]);
          if (Math.min(...crossDepth) < -EPS || Math.max(...crossDepth) > q.D + EPS) fail("A housing breaks a stringer's long edge; give more string depth or change the stated top margin.");
          housings.push({ step: k + 1, kind, position_mm: [x, q.y === 0 ? q.t - hd : q.y, z], size_mm: [dx, hd, dz], depth_mm: hd });
          return pts;
        };
        // Cutter coordinates are in the string's own sloping frame; the slot stays level in the flight.
        const cut = (outline: P2[]) => {
          // a point given twice running is left out; one on a straight run stays, as a housing's own corner
          const pts = outline.filter((v, i, o) => Math.hypot(v[0] - o[(i + 1) % o.length][0], v[1] - o[(i + 1) % o.length][1]) > EPS);
          cuts.push({ type: "prism", plane: "xz", points: pts.map(([xx, zz]) => own(xx, zz)), depth, at: [0, cy, 0] });
        };
        // Closed risers: each riser stands on the back of the tread below, so its pocket opens into that tread's.
        // A step's pocket is cut as one outline, and where it meets the pocket below it dips into that one by a
        // small point, so two cuts never end on the same face.
        const dip = (x: number, z: number): P2[] => [[x - rt, z], [x - rt / 2, z - tt / 2], [x, z]];
        for (const { k, x, z } of steps) {
          const xa = Math.max(0, x - rt - nose), xb = x + G - rt + under(k);
          if (xa >= xb) fail("A tread has no housing length; give a smaller nosing or riser thickness.");
          const treadPocket = housing(k, "tread", xa, z - tt, xb - xa, tt);
          if (w.open_risers || k === 0) { cut(treadPocket); continue; }
          housing(k, "riser", x - rt, k * R, rt, R - tt);
          cut([[xa, z - tt], [x - rt, z - tt], ...dip(x, k * R), [x, z - tt], [xb, z - tt], [xb, z], [xa, z]]);
        }
        // The landing nose receives the same stated housing depth as the flight's treads.
        const nosePocket = fi < nf - 1 && rt + nose > 0 ? { x: run - rt - nose, z: N * R - l!.deck_mm! } : null;
        if (!w.open_risers && !lastLevel) {
          const z0 = (N - 1) * R, z1 = z0 + terminalHeight;
          housing(N - 1, "riser", run - rt, z0, rt, terminalHeight);
          if (nosePocket) housing(N - 1, "landing", nosePocket.x, nosePocket.z, rt + nose, l!.deck_mm!);
          cut([...dip(run, z0), [run, z1], ...(nosePocket ? [[run, N * R], [nosePocket.x, N * R], [nosePocket.x, nosePocket.z]] as P2[] : []), [run - rt, z1]]);
        } else if (nosePocket) cut(housing(N - 1, "landing", nosePocket.x, nosePocket.z, rt + nose, l!.deck_mm!));
      }
      const at: Vec3 = [a0 * c - b0 * s, q.y, a0 * s + b0 * c];
      const pts = raw.map(([x, z]) => own(x, z));
      const part: ModelPart = { id: q.id, name: q.id.endsWith("-C") ? "Carriage" : "Stringer", material: "hardwood", grain: "x", stock: { type: "prism", points: pts, plane: "xz", depth: q.t }, cuts, at, rot: [0, -p / RAD, 0] };
      const bp = buildPart(part), verts = bp.polys.flatMap(poly => poly.v), along = (v: Vec3) => v[0] * c + v[2] * s;
      const low = verts.reduce((a, b) => along(a) < along(b) ? a : b), high = verts.reduce((a, b) => along(a) > along(b) ? a : b);
      add(part, [q.D, q.t], bp.size[0]);
      sf.push({ id: q.id, flight: F, kind: q.kind, section_mm: [q.D, q.t], overall_mm: bp.size[0], blank_length_mm: a1 - a0, bottom_long_point_mm: world(...low), top_long_point_mm: world(...high), plumb_cut_deg: 90 - p / RAD, level_cut_deg: p / RAD, ends: "bottom: level on the lower floor and plumb at the first riser; top: plumb at the back of the last tread; angles are to the original long edge", throat_mm: throat, marks, housings });
    }
    for (const g of (w.guards ?? []).filter(g => g.flight === fi + 1)) {
      const ids: string[] = [], [pd, pw] = g.newel ?? [0, 0], [rd, rw] = g.rail ?? [0, 0], [bd, bw] = g.baluster ?? [0, 0], h = g.height_mm ?? 0, space = g.spacing_mm ?? 0, key = `${F}-G${g.side === "left" ? "L" : "R"}`, nosingZ0 = R + (rt + nose) * T;
      const guardChecks: FlightFacts["checks"] = [], gaps: number[] = [];
      const guardCheck = (what: string, value: number, limit: string, ok: boolean, clause: string) => {
        guardChecks.push({ what, value: String(value), limit, ok, source: nccSource(clause) });
        if (!ok) fail(`${F} ${g.side} ${what} is ${value} mm, required ${limit}; give the actual guard dimensions and check again.`);
      };
      if (g.rail || g.baluster) guardCheck("guard height above nosings", h, `at least ${BARRIER.height.stair} mm`, h >= BARRIER.height.stair, g.rail ? BARRIER.handrail.clause : BARRIER.height.clause);
      if (run <= 2 * pd || (g.baluster && (space < bd || (g.rail && bw > rw))) || (g.newel && g.rail && pw < rw) || ((g.rail || g.baluster) && h - rd / c <= R) || pd > G) fail("The stated guard members or centres do not fit this flight; give smaller members, wider spacing or more rail height.");
      // Going up a flight (along its x), the left-hand side is the high-y side: the same hand the quarter turn and the dog-leg take.
      const yy = (width: number) => g.side === "left" ? B : -width;
      if (lastLevel) fail("A guard changing from a slope to the level top tread is not built yet; give a below-floor top tread or leave that guard out.");
      if (g.newel) for (const [k, x] of [0, run - pd].entries()) {
        const id = `${key}-N${k + 1}`, base = k === 0 ? 0 : (Math.min(m - 1, Math.floor((x + rt) / G)) + 1) * R - tt;
        const top = base + g.newel_height_mm!;
        if (g.rail && top < nosingZ0 + (k === 0 ? pd : run - pd) * T + h - EPS) fail("The rail reaches above a newel; give taller newels or a lower rail height.");
        box(id, "Newel", [x, yy(pw), base], [pd, pw, g.newel_height_mm!], "z"); ids.push(id);
      }
      if (g.rail) {
      const railPts: P2[] = [[pd, nosingZ0 + pd * T + h - rd / c], [run - pd, nosingZ0 + (run - pd) * T + h - rd / c], [run - pd, nosingZ0 + (run - pd) * T + h], [pd, nosingZ0 + pd * T + h]];
      const ownRail = railPts.map(([x, z]): P2 => [x * c + z * s, -x * s + z * c]);
      const amin = Math.min(...ownRail.map(v => v[0])), bmin = Math.min(...ownRail.map(v => v[1]));
      const railId = `${key}-H`;
      add({ id: railId, name: "Handrail", material: "hardwood", grain: "x", stock: { type: "prism", plane: "xz", points: ownRail.map(([a, b]) => [a - amin, b - bmin]), depth: rw }, at: [amin * c - bmin * s, yy(rw), amin * s + bmin * c], rot: [0, -p / RAD, 0] }, [rd, rw], Math.max(...ownRail.map(v => v[0])) - amin); ids.push(railId);
      }
      let previousEnd = pd;
      if (g.baluster) for (let k = 0; pd + g.first_gap_mm! + k * space + bd <= run - pd + EPS; k++) {
        const x = pd + g.first_gap_mm! + k * space, step = Math.min(m - 1, Math.floor((x + rt) / G)), zb = (step + 1) * R - tt, id = `${key}-B${k + 1}`;
        gaps.push(x - previousEnd); previousEnd = x + bd;
        const za = nosingZ0 + x * T + h - rd / c, zz = nosingZ0 + (x + bd) * T + h - rd / c;
        add({ id, name: "Baluster", material: "hardwood", grain: "z", stock: { type: "prism", plane: "xz", depth: bw, points: [[0, 0], [bd, 0], [bd, zz - zb], [0, za - zb]] }, at: [x, yy(bw), zb] }, [bd, bw], zz - zb); ids.push(id);
      }
      if (g.baluster) {
        gaps.push(run - pd - previousEnd);
        gaps.forEach((gap, i) => guardCheck(`clear baluster gap ${i + 1} (including end bays)`, gap, `under ${BARRIER.sphere.mm} mm`, gap < BARRIER.sphere.mm, BARRIER.sphere.clause));
      }
      guardFacts.push({ flight: fi + 1, side: g.side, ...(g.height_mm === undefined ? {} : { height_mm: h }), ...(g.newel ? { newel_height_mm: g.newel_height_mm } : {}), ...(g.baluster ? { spacing_mm: space, clear_gaps_mm: gaps } : {}), checks: guardChecks, members: ids });
    }
    // Place the complete flight, composing its heading with each member's pitch rotation.
    for (const q of parts.slice(startPart)) { q.at = world(...q.at!); q.rot = [q.rot?.[0] ?? 0, q.rot?.[1] ?? 0, turn]; }
    const calc = calcs[fi];
    const checks = [...calc.checks, ...guardFacts.filter(g => g.flight === fi + 1).flatMap(g => g.checks)];
    if (terminalGap !== undefined) checks.push({ what: "Open gap below receiving surface", value: String(terminalGap), limit: `under ${NCC_STAIRS.openRiserSphere.mm}`, ok: true, source: nccSource(NCC_STAIRS.openRiserSphere.clause) });
    const soffit = w.ceiling_mm ?? (w.upper_floor_depth_mm === undefined ? undefined : H - w.upper_floor_depth_mm);
    let headroom: FlightFacts["headroom"];
    if (soffit !== undefined) {
      // run - signed crossing, rearranged to avoid subtracting two runs at the zero boundary.
      const signedLength = (N * R + NCC_HEADROOM.mm + nose * T - (soffit - origin[2])) / T;
      const opening = Math.max(0, Math.ceil(signedLength));
      headroom = { opening_from_top_riser_mm: opening, opening_start_x_mm: (N - 1) * G - rt - opening, ceiling_adjustment_for_nosing_mm: nose * T, measured: "required opening measured level back from this flight's top riser front face; opening_start_x_mm is flight-local from the first riser rear face and may be negative; zero means no opening required; clearance is not measured" };
      checks.push({ what: "Headroom", value: `opening ${opening} mm long from the top riser; starts at flight-local x ${headroom.opening_start_x_mm}`, limit: `${NCC_HEADROOM.mm} above the actual nosing line`, ok: true, source: nccSource(NCC_HEADROOM.clause) });
    }
    flights.push({ id: F, risers: N, goings: N - 1, rise_mm: R, going_mm: G, nosing_mm: nose, two_r_plus_g_mm: 2 * R + G, pitch_deg: p / RAD, total_rise_mm: N * R, total_going_mm: (N - 1) * G, top_tread: lastLevel ? "level with the upper floor; one going of tread extends onto that floor" : "one riser below the next floor or landing", origin_mm: origin, turn_deg: turn, checks, ...(headroom ? { headroom } : {}) });
  }
  for (const [oi, o] of (w.overrides ?? []).entries()) if (!overrides.some(r => r.number === oi + 1)) {
    const target = o.flight ?? (Number(/^F(\d+)/.exec(o.member ?? "")?.[1]) || 1);
    overrides.push({ number: oi + 1, result: `no longer fits: flight ${target} is absent; override retained for a later rebuild` });
  }
  overrides.sort((a, b) => a.number - b.number);
  let landingFact: StairMade["facts"]["landing"];
  if (nf === 2) {
    const z = ns[0] * R, len = l!.length_mm!, breadth = layout === "half" ? 2 * B + l!.gap_mm! : B, deck = l!.deck_mm!, [td, tw] = l!.trimmer!, [jd, jw] = l!.joist!;
    if (len <= 2 * tw || breadth < 2 * jw || z <= deck + Math.max(td, jd)) fail("The landing framing does not fit under its deck; give smaller members or a higher or larger landing.");
    const ids: string[] = [], emit = (id: string, name: string, at: Vec3, sz: Vec3, grain: "x" | "y" | "z") => { box(id, name, at, sz, grain); ids.push(id); };
    if ((housed || breadth > B) && rt + nose > 0) {
      const projection = rt + nose;
      // Only the lower-flight tongue projects; it enters housed strings by their supplied depth.
      const nearY = housed ? t - hd : 0, farY = housed ? B - t + hd : B;
      const points: P2[] = [[0, nearY], [projection, nearY], [projection, 0], [projection + len, 0], [projection + len, breadth], [projection, breadth], [projection, farY], [0, farY]];
      add({ id: "L-deck", name: "Landing deck", material: "hardwood", grain: "y", stock: { type: "prism", plane: "xy", depth: deck, points: points.filter((v, i) => Math.hypot(v[0] - points[(i + 1) % points.length][0], v[1] - points[(i + 1) % points.length][1]) > EPS) }, at: [L1 - projection, 0, z - deck] }, [len + projection, deck], breadth);
      ids.push("L-deck");
    } else emit("L-deck", "Landing deck", [L1 - rt - nose, 0, z - deck], [len + rt + nose, breadth, deck], "y");
    for (const [k, x] of [L1, L1 + len - tw].entries()) emit(`L-trim${k + 1}`, "Landing trimmer", [x, 0, z - deck - td], [tw, breadth, td], "y");
    const ys = [0];
    for (let k = 1; k * l!.spacing_mm! + jw <= breadth + EPS; k++) ys.push(k * l!.spacing_mm!);
    if (Math.abs(ys.at(-1)! - (breadth - jw)) > EPS) ys.push(breadth - jw);
    ys.sort((a, b) => a - b);
    if (ys.some((y, i) => i && y < ys[i - 1] + jw - EPS)) fail("The last landing joist overlaps its neighbour; give different centres or a different landing width.");
    ys.forEach((y, i) => emit(`L-J${i + 1}`, "Landing joist", [L1 + tw, y, z - deck - jd], [len - 2 * tw, jw, jd], "x"));
    if (l!.support === "posts") {
      const [px, py] = l!.post!;
      if (px > tw || 2 * py > breadth) fail("The landing posts do not fit under its trimmers; give narrower posts or wider trimmers.");
      for (const [i, x] of [L1, L1 + len - px].entries()) for (const [j, y] of [0, breadth - py].entries()) emit(`L-P${i + 1}${j + 1}`, "Landing post", [x, y, 0], [px, py, z - deck - td], "z");
    }
    landingFact = { height_mm: z, size_mm: [len + rt + nose, breadth, deck], support: l!.support === "walls" ? "between walls at both trimmers; walls and fixings are external to this model" : "four posts under the trimmers", members: ids };
  }
  if (parts.length > MAKERS[STAIR_RECIPE].most) fail(`The stair has ${parts.length} parts, above ${MAKERS[STAIR_RECIPE].most}; give fewer optional members or separate flights.`);
  // Normalize every solid, including nosings and guards, to an honest lowest corner for arrange_models.
  const built = buildModel({ parts }), shift = built.bbox.min.map(v => -v) as Vec3;
  for (const f of flights) {
    const turn = f.turn_deg * RAD, dx = Math.round(Math.cos(turn)), dy = Math.round(Math.sin(turn));
    const front = (id: string) => Math.min(...built.parts.find(p => p.id === id)!.polys.flatMap(p => p.v).map(v => v[0] * dx + v[1] * dy));
    const noses = treadSizes.filter(p => p.id.startsWith(f.id + "-T")).map(p => front(p.id));
    if (f.id === "F1" && nf === 2) noses.push(front("L-deck"));
    const intervals = noses.slice(1).map((x, i) => x - noses[i]);
    if (intervals.some(v => Math.abs(v - G) > EPS)) fail(`${f.id} has an unequal built going including its landing edge; check the tread and deck positions.`);
    f.checks.push({ what: "Measured going intervals including landing edge", value: intervals.length ? intervals.join(", ") : "one tread; no internal interval", limit: `${G} mm each`, ok: true, source: nccSource(NCC_STAIRS.variation.clause) });
  }
  for (let i = 0; i < built.parts.length; i++) for (let j = i + 1; j < built.parts.length; j++) {
    const a = built.parts[i], b = built.parts[j];
    if (boxesOverlap(a.bbox, b.bbox, 0.1) && volumeOf(intersect(a.polys, b.polys)) > 1) fail(`${a.id} crosses ${b.id}; give different member positions or sizes.`);
  }
  for (const q of parts) q.at = q.at!.map((v, i) => v + shift[i]) as Vec3;
  for (const f of flights) f.origin_mm = f.origin_mm.map((v, i) => v + shift[i]) as Vec3;
  for (const q of sf) for (const key of ["bottom_long_point_mm", "top_long_point_mm"] as const) q[key] = q[key].map((v, i) => v + shift[i]) as Vec3;
  const footprint: P2 = [built.bbox.max[0] - built.bbox.min[0], built.bbox.max[1] - built.bbox.min[1]];
  if (w.room_mm && footprint.some((v, i) => v > w.room_mm![i] + 0.1)) fail("The stair including its nosings, strings and guards exceeds the room; give more room or a smaller going or width.");
  const params = JSON.parse(JSON.stringify(resolved.original)) as Record<string, RecipeValue>;
  const payload: ModelPayload = { parts, note: `${w.tag}: ${layout} stair, ${n} risers, going ${G}, top tread ${w.top_tread}`.slice(0, 200), made_by: { recipe: STAIR_RECIPE, params } };
  const problem = modelProblem(payload);
  if (problem) fail(`The stair cannot be represented (${problem.replace(/\.$/, "")}); give shorter flights or fewer members.`);
  const members: Record<string, number> = {};
  parts.forEach(q => members[q.name] = (members[q.name] ?? 0) + 1);
  return { payload, facts: {
    stair: w.tag!,
    datum: `Lowest outside corner of all solids is [${[0, 0, 0].join(", ")}]; bottom floor is z 0; flight origins locate the first riser rear face and the outside face of the right-hand string going up; the top riser faces the external upper floor; its receiving underside is supplied separately when the top tread is below that floor`,
    measured: "String overall is finished long point to long point projected along the grain; blank length is before step cuts; marks locate each rise and going line on the original top edge, along the grain from the projection of the blank bottom long point; throat is normal to the original underside at full-depth notch heels, excluding the floor toe; seat and housing positions are flight-local x, y, z; housing sizes are level length, depth across, plumb height; all other lengths are finished overall along the grain; total going sums flights and excludes the landing and the level top tread extension",
    width_means: housed ? "clear between the inside faces of the two housed strings; treads enter both strings by the housing depth" : "outside width of treads and strings; intermediate strings evenly fill that width",
    risers: n, goings: n - nf, total_rise_mm: H, total_going_mm: (n - nf) * G, top_tread: w.top_tread!,
    flights, stringers: sf, members, schedule, total_length_mm: schedule.reduce((sum, q) => sum + q.length_mm, 0),
    tread_sizes: treadSizes, riser_sizes: riserSizes, ...(landingFact ? { landing: landingFact } : {}), guards: guardFacts,
    footprint_mm: footprint, shift_mm: shift, overrides,
    warnings: [...warnings, "Display material is hardwood; sizes and spans are supplied values, with no strength decision.", "Balusters and newels fix to outside tread edges; a baluster's bottom follows the lower tread it reaches; the first newel starts at floor level and the last at its tread underside; rail supports are external where no posts or balusters are given.", "The bottom riser meets a housed string's plumb face without a pocket.", "Landing guards, fixings, wedges and upper floor framing are not included."],
    parts: parts.length,
  } };
}

export function makeStair(raw: unknown): StairMade | { error: string; missing?: string[] } {
  try {
    const r = resolveStair(parseStair(raw));
    if (r.missing.length) return { error: `Give ${words(r.missing)} before making the stair.`, missing: r.missing };
    return buildStair(r);
  } catch (e) { if (e instanceof StairError) return { error: e.message }; throw e; }
}
