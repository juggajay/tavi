// Repairs are surveyed jobs with source-specific details. All lengths are mm.
// x runs from the removed end towards sound timber; the retained member is cropped only for display.
import type { Dim3, Solid, Vec3 } from "../../protocol.js";
import { rule, ruleCite, timesOf } from "../designRules.js";
import { type Made, type ParamSpec, type Reader, type Recipe, type RepairFacts, type RPart, dim, prism, refuse, span, withCommon } from "./kit.js";

type P2 = [number, number];
const mm = (name: string, what: string, extra: Partial<ParamSpec> = {}): ParamSpec => ({ name, what, kind: "mm", min: 0.01, max: 50000, ...extra });
const choice = (name: string, what: string, choices: string[], value?: string): ParamSpec => ({ name, what, kind: "choice", choices, ...(value ? { default: value } : {}) });
const section = [{ name: "existing", what: "surveyed [depth, width]; required, new timber matches", default: [150, 100] as [number, number] }];
const job: ParamSpec[] = [
  choice("member", "what is being repaired", ["beam", "plate", "post", "rail", "stile", "sill"]),
  choice("end", "removed datum end (start or end); for a patch, which end its offset is from", ["start", "end"]),
  mm("cut_out", "surveyed distance from the removed end to sound timber; give this or new_length"),
  mm("new_length", "full new blank length including overlap; alternative to cut_out"),
  mm("sound_length", "surveyed sound length available inward from the cut-out boundary"),
  mm("existing_show", "sound timber displayed beyond the joint, cropped to available sound timber (display only)", { default: (r) => r.members[0][0], defaultText: "one depth for display only" }),
];
const fixing: ParamSpec[] = [
  choice("fixing", "optional transverse fixing; none unless requested", ["none", "peg", "bolt", "rod"], "none"),
  mm("fixing_diameter", "specified peg, bolt or rod diameter"),
  mm("fixing_at", "first fixing centre from the removed datum end"),
  { name: "fixing_count", what: "specified number of fixings", kind: "count", min: 1, max: 8, default: 1 },
  mm("fixing_spacing", "specified spacing of multiple fixing centres along the member"),
  mm("fixing_length", "specified full fixing length; must reach through the split depth"),
  mm("fixing_across", "specified hole centre across the width from the near face"),
];
const keySpecs: ParamSpec[] = [
  choice("key", "optional key or folding wedges; none unless requested", ["none", "key", "wedges"], "none"),
  mm("key_at", "key pocket near edge from the removed datum end"),
  mm("key_length", "key pocket length along the member"),
  mm("key_depth", "key pocket depth across the scarf plane"),
  mm("key_level", "key pocket bottom depth from the low section face"),
  { name: "wedge_ratio", what: "specified folding wedge taper, one in this many across the width", kind: "ratio", min: 1, max: 1000 },
];
function sourcedLength(id: string, conditional?: (r: Reader) => boolean): ParamSpec {
  return mm("joint_length", "overall overlap in sound timber", {
    default: (r) => !conditional || conditional(r) ? timesOf(id, r.members[0][0]).value : undefined,
    defaultText: `${rule(id).value.prefer} times depth (${rule(id).sources[0].ref}); otherwise required`,
    because: () => ruleCite(rule(id)) + "; geometry guidance only, not a load rating",
  });
}
const lengthBasis = choice("length_basis", "for an overlap below the illustrated minimum, explicitly select a separately specified detail; no capacity is inferred", ["independent_detail"]);
function surveyed(r: Reader) {
  if (r.assumed.existing) refuse("give the surveyed old member section");
}
function angle(what: string, along: number, across: number, measured_from: string): RepairFacts["angles"][number] {
  return { what, degrees: Math.atan2(Math.abs(across), Math.abs(along)) * 180 / Math.PI,
    ratio: along === 0 ? "square (1 in 0)" : across === 0 ? "level (0 in 1)" : `1 in ${Math.abs(along / across)}`,
    measured_from };
}
const caution = "Geometry only; an engineer must determine a structural repair's adequacy.";
function facts(source: string, L: number, N: number, a: number, shown: number, end: string): RepairFacts {
  return { datum: `The original ${end} end at the removed tip; distances run inward along the member.`, joint_length_mm: L,
    new_timber_length_mm: N, sound_boundary_mm: a, existing_shown_mm: shown, cuts: [], angles: [], sizes: {}, source, caution };
}
// Complementary polygons share the exact boundary. They partition the timber without an artificial fit clearance.
function partition(path: P2[], H: number, B: number, far: number, y = 0, width = B): [Solid, Solid] {
  const first = path[0][0], last = path.at(-1)![0];
  const left: P2[] = [[-1, -1], [first, -1], ...path, [last, H + 1], [-1, H + 1]];
  const right: P2[] = [[first, -1], [far + 1, -1], [far + 1, H + 1], [last, H + 1], ...[...path].reverse()];
  return [prism("xz", left, y, width), prism("xz", right, y, width)];
}
function pointCuts(f: RepairFacts, path: P2[], B: number, label = "joint profile", across = 0) {
  for (const part of ["existing", "new_piece"]) path.forEach(([x, z], i) => f.cuts.push({ part, what: `${label} corner ${i + 1}`,
    from_datum_mm: x, depth_mm: z, across_mm: across, measured_to: "Intersection of the cut faces; depth from the low section face, across from the near face." }));
  for (let i = 1; i < path.length; i++) {
    const [x, z] = path[i], [px, pz] = path[i - 1];
    f.angles.push(angle(`${label} face ${i}`, x - px, z - pz, "Member length axis in the scarf plane; an undercut is also described from the square shoulder."));
  }
  f.sizes.section_width_mm = B;
}
function profileDims(path: P2[], B: number): Dim3[] {
  const out: Dim3[] = [];
  for (const part of ["existing", "new_piece"]) {
    for (const x of [...new Set(path.map((p) => p[0]))]) if (x > 0) out.push(dim([0, -15, -15], [x, -15, -15], { part, show: "apart" }));
    for (const z of [...new Set(path.map((p) => p[1]))]) if (z > 0) out.push(dim([path[0][0] - 15, -15, 0], [path[0][0] - 15, -15, z], { part, show: "apart" }));
  }
  out.push(dim([0, 0, -25], [0, B, -25], { part: "new_piece" }));
  return out;
}
function addKeys(r: Reader, parts: RPart[], f: RepairFacts, H: number, B: number, a: number, b: number) {
  const kind = r.choice("key");
  if (kind === "none") {
    if (["key_at", "key_length", "key_depth", "key_level", "wedge_ratio"].some((k) => r.has(k))) refuse("request a key or wedges when giving their sizes");
    return;
  }
  if (r.num("fit_gap") !== 0) refuse("a fitted key or wedge needs fit_gap zero");
  const x = r.num("key_at"), k = r.num("key_length"), d = r.num("key_depth"), z = r.num("key_level");
  if (x <= a || x + k >= b || z + d >= H) refuse("the key pocket must stay inside the scarf and section");
  // At each longitudinal slice, at least one boundary must cross the pocket interior.
  // Undercuts can add other boundaries outside it. Split at every profile vertex and
  // pocket-level crossing: between these events each branch's engagement is constant.
  const boundary = f.cuts.filter((c) => c.part === "existing" && c.what.startsWith("joint profile")).map((c): P2 => [c.from_datum_mm, c.depth_mm]);
  const breaks = new Set([x, x + k]);
  const branches: { lo: number; hi: number; level: (at: number) => number }[] = [];
  const split = (at: number) => { if (at > x && at < x + k) breaks.add(at); };
  for (let i = 1; i < boundary.length; i++) {
    const [px, pz] = boundary[i - 1], [qx, qz] = boundary[i];
    split(px); split(qx);
    if (px === qx) continue; // The intervals on either side check both limits of a vertical step.
    const lo = Math.max(x, Math.min(px, qx)), hi = Math.min(x + k, Math.max(px, qx));
    if (lo >= hi) continue;
    branches.push({ lo, hi, level: (at) => pz + (at - px) * (qz - pz) / (qx - px) });
    if (pz !== qz) for (const height of [z, z + d]) {
      const at = px + (height - pz) * (qx - px) / (qz - pz);
      if (at > lo && at < hi) split(at);
    }
  }
  const intervals = [...breaks].sort((a, b) => a - b);
  for (let i = 1; i < intervals.length; i++) {
    const lo = intervals[i - 1], hi = intervals[i];
    const active = branches.filter((branch) => branch.lo <= lo && branch.hi >= hi);
    // Strict engagement at each exact endpoint preserves the contact-only refusal.
    // Only branches present on this interval count, including at a pocket-edge step.
    if (![lo, (lo + hi) / 2, hi].every((at) => active.some(({ level }) => level(at) > z && level(at) < z + d)))
      refuse("the key pocket must cross both joint halves along its full length");
  }
  const pocket = span([x, 0, z], [x + k, B, z + d]);
  parts[0].cuts!.push(pocket); parts[1].cuts!.push(pocket);
  if (kind === "key") parts.push({ id: "key", name: "Key", material: r.material, grain: "y", stock: pocket, apart: [0, -(B + 60), 0] });
  else {
    const ratio = r.num("wedge_ratio"), delta = B / ratio;
    if (delta >= k) refuse("the wedge taper leaves no thickness at its narrow end");
    const l = x + (k - delta) / 2, h = x + (k + delta) / 2;
    parts.push({ id: "wedge1", name: "Folding wedge 1", material: r.material, grain: "y", stock: prism("xy", [[x, 0], [h, 0], [l, B], [x, B]], z, d), apart: [0, -(B + 60), 0] },
      { id: "wedge2", name: "Folding wedge 2", material: r.material, grain: "y", stock: prism("xy", [[h, 0], [x + k, 0], [x + k, B], [l, B]], z, d), apart: [0, B + 60, 0] });
    f.angles.push(angle("folding wedge taper", B, delta, "Across the member width; difference in wedge thickness divided by that width."));
  }
  for (const part of ["existing", "new_piece", kind === "key" ? "key" : "wedge1", ...(kind === "wedges" ? ["wedge2"] : [])])
    f.cuts.push({ part, what: "key pocket", from_datum_mm: x, depth_mm: d, across_mm: B, measured_to: `Near pocket edge; bottom is ${z} from the low face; far edge is ${x + k} from the datum.` });
  Object.assign(f.sizes, { key_at_mm: x, key_length_mm: k, key_depth_mm: d, key_level_mm: z });
}
function addFixings(r: Reader, parts: RPart[], f: RepairFacts, H: number, B: number, a: number, b: number) {
  const kind = r.choice("fixing");
  if (kind === "none") {
    if (fixing.filter((p) => p.name !== "fixing").some((p) => r.has(p.name))) refuse("request a fixing when giving fixing sizes");
    return;
  }
  if (r.num("fit_gap") !== 0) refuse("a fitted repair fixing needs fit_gap zero");
  const d = r.num("fixing_diameter"), x = r.num("fixing_at"), z = r.num("fixing_across"), n = r.num("fixing_count"), len = r.num("fixing_length");
  const spacing = n > 1 ? r.num("fixing_spacing") : 0;
  if (len < H || z - d / 2 <= 0 || z + d / 2 >= B) refuse("the fixing must cross the split depth and stay inside the width");
  if (n > 1 && spacing <= d) refuse("the fixing holes overlap");
  for (let i = 0; i < n; i++) {
    const cx = x + i * spacing;
    if (cx - d / 2 <= a || cx + d / 2 >= b) refuse("the fixing hole must stay within the scarf ends");
    const keyAt = Number(f.sizes.key_at_mm), keyLength = Number(f.sizes.key_length_mm);
    if (Number.isFinite(keyAt) && cx + d / 2 > keyAt && cx - d / 2 < keyAt + keyLength) refuse("the fixing hole meets the key pocket; give separate positions");
    const blade = Number(f.sizes.blade_length_mm), cheek = Number(f.sizes.blade_near_cheek_mm), thick = Number(f.sizes.blade_thickness_mm);
    if (Number.isFinite(blade)) {
      const radius = d / 2;
      // The disk may straddle a shoulder even with its centre between the shoulders.
      // At the nearest restricted x slice its transverse half-width is sqrt(r^2 - dx^2).
      const dx = Math.max(0, Math.min(cx - (a + blade), b - blade - cx));
      const reach = dx < radius ? Math.sqrt(radius * radius - dx * dx) : 0;
      if (dx < radius && (z - reach <= cheek || z + reach >= cheek + thick)) refuse("the whole fixing hole must stay inside the blade cheeks wherever it crosses a tongue");
    }
    // Across y, a scarf with the same profile on both faces cannot have a transverse hole through both halves.
    // Therefore place the hole along the split depth (z), through BOTH halves, at the owner's transverse centre.
    const hole: Solid = { type: "cyl", axis: "z", r: d / 2, h: H, at: [cx, z, 0] };
    parts[0].cuts!.push(hole); parts[1].cuts!.push(hole);
    parts.push({ id: `fixing${i + 1}`, name: kind === "peg" ? "Peg" : kind === "bolt" ? "Bolt" : "Rod", material: kind === "peg" ? r.material : "steel", grain: "z",
      stock: { type: "cyl", axis: "z", r: d / 2, h: len, at: [cx, z, -(len - H) / 2] }, apart: [0, 0, H + len + 60] });
    f.cuts.push({ part: "both members", what: `${kind} hole centre`, from_datum_mm: cx, depth_mm: H, across_mm: z, measured_to: "Hole centre from datum, across from near face; hole goes through the split depth." });
  }
  Object.assign(f.sizes, { fixing_diameter_mm: d, fixing_length_mm: len });
  f.angles.push(angle("fixing axis", 0, H, "Member length axis; through the selected split depth."));
}

type ScarfKind = "stop" | "table" | "half" | "blade" | "foot" | "tenoned";
function makeScarf(kind: ScarfKind, source: string, r: Reader): Made {
  surveyed(r);
  const member = r.choice("member"), end = r.choice("end");
  if (kind === "foot" && member !== "post") refuse("a post foot repair needs member post");
  const weatherFace = kind === "foot" ? r.choice("weather_face") : undefined;
  const sideFoot = weatherFace === "left" || weatherFace === "right";
  const orientation = kind === "half" ? r.choice("halving") : "edge";
  const [D, W] = r.members[0];
  const H = orientation === "face" || sideFoot ? W : D, B = orientation === "face" || sideFoot ? D : W;
  const L = r.num("joint_length"), sound = r.num("sound_length");
  const lengthRule = kind === "table" ? rule("repair_tabled_length") : kind === "half" && orientation === "edge" ? rule("repair_edge_length") : undefined;
  const minimum = lengthRule?.value.min !== undefined ? lengthRule.value.min * H : undefined;
  if (minimum !== undefined && L < minimum) {
    if (!r.has("length_basis")) refuse(`joint_length is below the illustrated minimum of ${minimum} mm; give length_basis independent_detail for a separately specified detail`);
    r.choice("length_basis");
  }
  if (L > sound) refuse("the scarf is longer than the available sound timber allows");
  const out = r.maybe("cut_out"), full = r.maybe("new_length");
  if (out === undefined && full === undefined) refuse("give cut_out to the surveyed sound boundary or the full new_length");
  if (out !== undefined && full !== undefined) refuse("give cut_out or new_length, not both");
  const a = out ?? full! - L, b = a + L;
  if (a <= 0) refuse("the new piece must extend beyond the scarf to the removed end");
  const stub = Math.min(r.num("existing_show"), sound - L);
  const f = facts(source, L, b, a, L + stub, end);
  let path: P2[];
  if (kind === "stop" || kind === "foot") {
    const nib = r.num("nib");
    if (nib >= H / 2) refuse("the nibs leave no splay between them");
    if (kind === "foot") {
      const face = weatherFace!, bevel = r.num("weather_angle"), q = nib * Math.tan(bevel * Math.PI / 180);
      if (2 * q >= L) refuse("the weather bevels consume the scarf length");
      path = [[a, 0], [a + q, nib], [b - q, H - nib], [b, H]];
      if (face === "back" || face === "right") path = [[a + q, 0], [a, nib], [b, H - nib], [b - q, H]];
      f.angles.push({ what: "weather shoulders", degrees: bevel, ratio: `1 in ${1 / Math.tan(bevel * Math.PI / 180)}`, measured_from: `Square shoulder, falling outward to the ${face} face; front/left is the low section face, back/right the high face.` });
      f.sizes.weather_face = face;
    } else {
      const under = r.bool("under_squinted"), q = under ? nib / r.num("squint_ratio") : 0;
      if (2 * q >= L) refuse("the squints consume the scarf length");
      path = [[a + q, 0], [a, nib], [b, H - nib], [b - q, H]];
      if (under) f.angles.push(angle("butt undercut from square", nib, q, "Square butt; longitudinal setback per nib depth."));
    }
    f.sizes.nib_mm = nib;
  } else if (kind === "table") {
    const d = r.num("table_depth"), t = r.num("table_length"), at = r.num("table_at");
    const z = r.num("table_level");
    if (at <= a || at + t >= b || z + d >= H) refuse("the table must fit within the scarf and leave timber above it");
    path = [[a, 0], [a, z], [at, z], [at, z + d], [at + t, z + d], [at + t, z], [b, z], [b, H]];
    // The caller states the table's bearing length; the far segment keeps that land visible as a separate cut datum.
    Object.assign(f.sizes, { table_depth_mm: d, table_length_mm: t, table_at_mm: at, table_level_mm: z });
  } else {
    const lap = r.num("lap_depth");
    if (lap >= H) refuse("the lap cuts through the member");
    const ends = kind === "half" ? r.choice("ends") : "square";
    const ratio = ends === "under_squinted" ? r.num("squint_ratio") : Infinity;
    const q = lap / ratio, q2 = (H - lap) / ratio;
    if (q + q2 >= L) refuse("the squint consumes the lap length");
    path = [[a + q, 0], [a, lap], [b, lap], [b - q2, H]];
    f.sizes.lap_depth_mm = lap;
    if (q) f.angles.push(angle("near butt undercut from square", lap, q, "Square butt; longitudinal setback per lap depth."), angle("far butt undercut from square", H - lap, q2, "Square butt; longitudinal setback per remaining depth."));
  }
  pointCuts(f, path, B);
  const [oldCut, newCut] = partition(path, H, B, b + stub);
  const parts: RPart[] = [
    { id: "existing", name: `Existing ${member}`, material: r.material, grain: "x", stock: span([a, 0, 0], [b + stub, B, H]), cuts: [oldCut] },
    { id: "new_piece", name: "New piece", material: r.material, grain: "x", stock: span([0, 0, 0], [b, B, H]), cuts: [newCut], apart: [0, -(B + 60), 0], moves: true },
  ];
  if (kind === "blade" || (kind === "half" && r.used.ends === "bridled")) {
    const blade = r.num("blade_length"), thick = r.num("blade_thickness"), lap = r.num("lap_depth");
    if (2 * blade >= L || thick >= B) refuse("the blades must fit inside the overlap and be narrower than the member");
    const y0 = (B - thick) / 2, y1 = y0 + thick;
    // Middle-width tongues extend beyond the outer cheeks by blade_length.
    path = [[a + blade, 0], [a + blade, lap], [b - blade, lap], [b - blade, H]];
    const bladePath: P2[] = [[a, 0], [a, lap], [b, lap], [b, H]];
    const left = partition(path, H, B, b + stub, 0, y0);
    const centre = partition(bladePath, H, B, b + stub, y0, thick);
    const right = partition(path, H, B, b + stub, y1, B - y1);
    parts[0].cuts = [left[0], centre[0], right[0]];
    parts[1].cuts = [left[1], centre[1], right[1]];
    parts[1].apart = [0, 0, H + 60];
    Object.assign(f.sizes, { blade_length_mm: blade, blade_thickness_mm: thick, blade_near_cheek_mm: y0, blade_far_cheek_mm: y1 });
    f.cuts = []; f.angles = [];
    pointCuts(f, path, B);
    pointCuts(f, bladePath, B, "blade near cheek", y0);
    pointCuts(f, bladePath, B, "blade far cheek", y1);
  }
  if (kind === "stop" || kind === "table") addKeys(r, parts, f, H, B, a, b);
  if (kind === "tenoned") {
    const len = r.num("tenon_length"), wide = r.num("tenon_width"), thick = r.num("tenon_thickness");
    if (wide >= H || thick >= B) refuse("the tenon is wider or thicker than its member allows");
    if (len >= a) refuse("the tenon shoulder must stay outside the repair overlap");
    const y0 = (B - thick) / 2, z0 = (H - wide) / 2;
    parts[1].cuts!.push(span([-1, -1, -1], [len, y0, H + 1]), span([-1, y0 + thick, -1], [len, B + 1, H + 1]),
      span([-1, y0, -1], [len, y0 + thick, z0]), span([-1, y0, z0 + wide], [len, y0 + thick, H + 1]));
    Object.assign(f.sizes, { tenon_length_mm: len, tenon_width_mm: wide, tenon_thickness_mm: thick });
    f.cuts.push({ part: "new_piece", what: "tenon shoulder", from_datum_mm: len, depth_mm: z0, across_mm: y0, measured_to: "Shoulder plane from the removed tip; centred tenon, cheeks measured from near and low faces." });
    for (const x of [0, len]) for (const y of [y0, y0 + thick]) for (const z of [z0, z0 + wide])
      f.cuts.push({ part: "new_piece", what: "tenon corner", from_datum_mm: x, depth_mm: z, across_mm: y, measured_to: "Intersection at the tip or shoulder; depth from low face and across from near face." });
  }
  addFixings(r, parts, f, H, B, a, b);
  const dims = profileDims(path, B);
  for (const part of ["existing", "new_piece"]) {
    if (f.sizes.key_length_mm !== undefined) {
      const x = Number(f.sizes.key_at_mm), len = Number(f.sizes.key_length_mm), z = Number(f.sizes.key_level_mm), d = Number(f.sizes.key_depth_mm);
      dims.push(dim([x, -15, z], [x + len, -15, z], { part, show: "apart" }), dim([x, -15, z], [x, -15, z + d], { part, show: "apart" }));
    }
    if (f.sizes.blade_length_mm !== undefined) {
      const len = Number(f.sizes.blade_length_mm), y = Number(f.sizes.blade_near_cheek_mm), thick = Number(f.sizes.blade_thickness_mm);
      dims.push(dim([a, -15, 0], [a + len, -15, 0], { part, show: "apart" }), dim([a, y, -15], [a, y + thick, -15], { part, show: "apart" }));
    }
  }
  if (kind === "tenoned") {
    const len = Number(f.sizes.tenon_length_mm), w = Number(f.sizes.tenon_width_mm), t = Number(f.sizes.tenon_thickness_mm);
    dims.push(dim([0, -15, 0], [len, -15, 0], { part: "new_piece", show: "apart" }), dim([0, (B - t) / 2, (H - w) / 2], [0, (B + t) / 2, (H - w) / 2], { part: "new_piece", show: "apart" }), dim([0, (B - t) / 2, (H - w) / 2], [0, (B - t) / 2, (H + w) / 2], { part: "new_piece", show: "apart" }));
  }
  dims.push(dim([0, -30, -30], [b, -30, -30], { part: "new_piece" }));
  // Local repair coordinates are retained for cut lists. Only the assembled placement changes.
  let rot: Vec3 = end === "end" ? [0, 0, 180] : [0, 0, 0];
  if (orientation === "face") rot = end === "end" ? [90, 0, 180] : [90, 0, 0];
  if (kind === "foot") rot = [0, -90, sideFoot ? 90 : 0];
  // Dimensions follow the same rigid rotation as the solids (including their apart vectors).
  const transform = (p: Vec3): Vec3 => {
    let [x, y, z] = p;
    if (orientation === "face") [y, z] = [-z, y];
    if (kind === "foot") { [x, z] = [-z, x]; if (sideFoot) [x, y] = [-y, x]; }
    else if (end === "end") [x, y] = [-x, -y];
    return [x, y, z];
  };
  return { parts: parts.map((p) => ({ ...p, rot, ...(p.apart ? { apart: transform(p.apart) } : {}) })), dims: dims.map((d) => ({ ...d, a: transform(d.a), b: transform(d.b) })),
    note: `${source}. ${caution}`, facts: f };
}

const squint: ParamSpec[] = [
  { name: "under_squinted", what: "inclined butts; distinct from blades", kind: "bool", default: false },
  { name: "squint_ratio", what: "longitudinal undercut is butt depth divided by this number", kind: "ratio", min: 1, max: 100 },
];
const lap = mm("lap_depth", "depth of the halving in the actual split plane", { default: (r) => (r.used.halving === "face" ? r.members[0][1] : r.members[0][0]) / 2,
  defaultText: "half the selected split depth (Fairham)", because: () => ruleCite(rule("repair_half")) });
const blades = [mm("blade_length", "each end blade's longitudinal length"), mm("blade_thickness", "centred tongue thickness across the width")];
const tenon = [mm("tenon_length", "new integral tenon length from the tip to its shoulder"), mm("tenon_width", "centred tenon width across depth"), mm("tenon_thickness", "centred tenon thickness across width")];
const scarfRecipe = (name: string, what: string, kind: ScarfKind, source: string, params: ParamSpec[]): Recipe => ({ name, what, members: section,
  params: withCommon([...job, ...params, ...fixing]), make: (r) => makeScarf(kind, source, r) });

const stop = scarfRecipe("repair_stop_splayed", "Stop-splayed scarf (stopped splayed scarf, nibbed splice); optional under-squinted butts, key or folding wedges. Wall plates and horizontal repairs.", "stop", "New Forest; SPAB Boutwood; Sobon pp. 48-49", [sourcedLength("repair_common_three"), mm("nib", "specified end abutment depth"), ...squint, ...keySpecs]);
const table = scarfRecipe("repair_tabled", "Tabled scarf (halved and tabled, tabled and keyed); beam and joist repairs in tension/compression, subject to engineering.", "table", "Feilden Fig. 4.6(i); Fairham Figs. 219-220", [sourcedLength("repair_tabled_length"), lengthBasis, mm("table_depth", "specified height of the central bearing step"), mm("table_length", "specified longitudinal table land"), mm("table_at", "table near edge from the removed datum end"), mm("table_level", "specified lower land depth from the low section face"), ...keySpecs]);
const half = scarfRecipe("repair_halved", "Halved scarf (half-lap splice), face-halved/side-halved or edge-halved; optional under-squinted or bridled ends. Supported sill/plate repairs; SPAB excludes the simple lap from bending.", "half", "Feilden Fig. 4.6(g); Fairham Fig. 211; Magee pp. 6-7; Sobon p. 47; Bath Fig. 2", [choice("halving", "face keeps full depth/half width; edge keeps full width/half depth", ["face", "edge"]), sourcedLength("repair_edge_length", (r) => r.used.halving === "edge"), lap,
  lengthBasis, choice("ends", "end detail", ["square", "under_squinted", "bridled"], "square"), { ...squint[1], default: 2, because: () => ruleCite(rule("repair_squint")) }, ...blades]);
const blade = scarfRecipe("repair_bladed", "Bladed scarf (halved and bladed, barefaced end tenons); post repairs and plates needing restraint against twisting; no claimed suitability for highly tensioned ties.", "blade", "Sobon p. 47; Hutton + Rostron p. 59", [sourcedLength("repair_blade_length"), lap, ...blades]);
const foot = scarfRecipe("repair_post_foot", "Scarfed new foot (post-base splice); post compression and lateral loads need engineering. Choose exterior explicitly; exposed shoulders fall outward, no universal face is prescribed.", "foot", "SPAB Boutwood Fig. 6; Queensland Minor Repairs p. 3", [mm("joint_length", "specified scarf overlap; no universal post-foot ratio"), mm("nib", "specified shoulder depth"), choice("weather_face", "exterior: front/back across section depth, left/right across section width", ["front", "back", "left", "right"]), { name: "weather_angle", what: "specified outward shoulder bevel from square", kind: "deg", min: 0.1, max: 60 }]);
const newEnd = scarfRecipe("repair_tenoned_end", "New tenoned end (tenon/shoulder reconstruction) for rail or stile; a specified halved attachment joins the new end to retained timber, with an integral tenon at the tip.", "tenoned", "Feilden Fig. 4.6; SPAB Windows Fig. 7", [mm("joint_length", "specified attachment overlap"), mm("lap_depth", "specified attachment lap depth"), ...tenon]);

const patch: Recipe = {
  name: "repair_piecing_in", what: "Piecing in (dutchman, timber patch, indent repair); square or dovetailed ends, face or edge. Local non-structural joinery; a structural patch needs assessment.", members: section,
  params: withCommon([choice("member", "member being patched", ["beam", "plate", "post", "rail", "stile", "sill"]), choice("end", "datum end for the patch offset", ["start", "end"]),
    mm("offset", "surveyed patch near edge from datum end"), mm("sound_length", "surveyed sound length inward from the far patch edge"), mm("patch_length", "full patch length at its widest face"), mm("patch_width", "patch width on the selected face"), mm("patch_depth", "depth into the selected face"), mm("across", "patch near edge across the selected face", { min: 0 }),
    choice("face", "face cuts depth, edge cuts width", ["face", "edge"]), choice("ends", "patch ends", ["square", "dovetailed"], "square"), { name: "end_ratio", what: "specified end taper in the face plane, one in this many across patch width", kind: "ratio", min: 1, max: 1000 }]),
  make(r) {
    surveyed(r);
    const member = r.choice("member"), end = r.choice("end"), face = r.choice("face"), ends = r.choice("ends");
    const [D, W] = r.members[0], H = face === "face" ? D : W, B = face === "face" ? W : D;
    const x = r.num("offset"), L = r.num("patch_length"), w = r.num("patch_width"), d = r.num("patch_depth"), y = r.num("across"), sound = r.num("sound_length");
    if (d >= H) refuse("the patch is deeper than the member allows");
    if (y + w > B) refuse("the patch is wider than the selected face allows");
    const taper = ends === "dovetailed" ? w / r.num("end_ratio") : 0;
    if (2 * taper >= L) refuse("the dovetailed ends leave no patch length");
    // Dovetailed ends lie in the exposed face plane. The insert can enter straight into its pocket.
    const footprint: P2[] = [[x, y], [x + L, y], [x + L - taper, y + w], [x + taper, y + w]];
    const path: P2[] = [[x, H - d], [x + L, H - d], [x + L, H], [x, H]];
    const pocket = prism("xy", footprint, H - d, d), stub = Math.min(sound, D);
    const f = facts("NPS Brief 45 p. 9; Historic England Traditional Windows", L, L, x, L + stub + Math.min(x, stub), end);
    f.datum += " Patch length is its long edge on the near side; depth is inward from the selected exposed face.";
    f.sound_boundary_mm = x + L;
    Object.assign(f.sizes, { patch_width_mm: w, patch_depth_mm: d, patch_offset_mm: x, patch_across_mm: y });
    for (const part of ["existing", "new_piece"]) footprint.forEach(([xx, yy], i) => f.cuts.push({ part, what: `patch pocket corner ${i + 1}`, from_datum_mm: xx, depth_mm: d, across_mm: yy, measured_to: "Pocket corner in the selected face plane; depth inward from the exposed face; across from the section near edge." }));
    f.angles.push(angle("patch end off square", w, taper, "Square end in the exposed face plane; insert enters normal to that face."));
    const rot: Vec3 = face === "edge" ? [90, 0, end === "end" ? 180 : 0] : [0, 0, end === "end" ? 180 : 0];
    const t = (p: Vec3): Vec3 => { let [xx, yy, zz] = p; if (face === "edge") [yy, zz] = [-zz, yy]; if (end === "end") [xx, yy] = [-xx, -yy]; return [xx, yy, zz]; };
    return { parts: [{ id: "existing", name: `Existing ${member}`, material: r.material, grain: "x", rot, stock: span([Math.max(0, x - stub), 0, 0], [x + L + stub, B, H]), cuts: [pocket] },
      { id: "new_piece", name: "New piece", material: r.material, grain: "x", rot, stock: pocket, apart: t([0, 0, H + 60]), moves: true }],
      dims: [...profileDims(path, B).filter((v) => v.part === "existing"),
        dim([x, y, H], [x + L, y, H], { part: "new_piece" }),
        dim([x, y, H], [x, y + w, H], { part: "new_piece" }),
        dim([x, y, H - d], [x, y, H], { part: "new_piece" }),
        ...(taper ? [dim([x + taper, y + w, H], [x + L - taper, y + w, H], { part: "new_piece" })] : [])
      ].map((v) => ({ ...v, a: t(v.a), b: t(v.b) })),
      note: "Local patch; match the surveyed profile. Structural adequacy is for an engineer.", facts: f };
  },
};

const slip: Recipe = {
  name: "repair_slip_tenon", what: "Slip tenon (false, loose, free or fish tenon) for a lost rail or stile tenon; an open insertion slot receives the separate new tongue. The mating frame and access closure need their own surveyed detail.", members: section,
  params: withCommon([...job, mm("embed", "new tenon length embedded into sound timber"), mm("projection", "new tenon projection past the cut-back face"), mm("tenon_width", "tongue width across member depth"), mm("tenon_thickness", "tongue thickness across member width")]),
  make(r) {
    surveyed(r);
    const member = r.choice("member"), end = r.choice("end"), [H, B] = r.members[0], a = r.num("cut_out"), embed = r.num("embed"), projection = r.num("projection"), sound = r.num("sound_length"), w = r.num("tenon_width"), thick = r.num("tenon_thickness");
    if (r.has("new_length")) refuse("a slip tenon needs cut_out, embed and projection instead of new_length");
    if (w >= H || thick >= B) refuse("the tenon is wider or thicker than its member allows");
    if (embed > sound || projection > a) refuse("the slip tenon exceeds the surveyed sound timber or removed length");
    const stub = Math.min(r.num("existing_show"), sound - embed), y = (B - thick) / 2, z = (H - w) / 2;
    const tongue = span([a - projection, y, z], [a + embed, y + thick, z + w]);
    const f = facts("SPAB Boutwood Fig. 7C; Feilden Fig. 4.6", embed, embed + projection, a, embed + stub, end);
    Object.assign(f.sizes, { embed_mm: embed, projection_mm: projection, tenon_width_mm: w, tenon_thickness_mm: thick, tip_from_datum_mm: a - projection, slot_end_from_datum_mm: a + embed, near_cheek_mm: y, far_cheek_mm: y + thick, low_cheek_mm: z, high_cheek_mm: z + w });
    for (const part of ["existing", "new_piece"]) for (const xx of [a, a + embed]) f.cuts.push({ part, what: "slip tenon seat", from_datum_mm: xx, depth_mm: z, across_mm: y, measured_to: "Slot end plane; tongue centred in the old section; projection measured outward from the cut-back face." });
    f.angles.push(angle("slot shoulder", 0, w, "Member length axis."));
    const t = (p: Vec3): Vec3 => end === "end" ? [-p[0], -p[1], p[2]] : p, rot: Vec3 = [0, 0, end === "end" ? 180 : 0];
    return { parts: [{ id: "existing", name: `Existing ${member}`, material: r.material, grain: "x", rot, stock: span([a, 0, 0], [a + embed + stub, B, H]), cuts: [tongue] },
      { id: "new_piece", name: "New piece", material: r.material, grain: "x", rot, stock: tongue, apart: t([-(embed + projection + 60), 0, 0]), moves: true }],
      dims: [dim([a - projection, y, z], [a + embed, y, z], { part: "new_piece" }), dim([a, y, z], [a + embed, y, z], { part: "existing" }), dim([a, y, z], [a, y + thick, z], { part: "new_piece" }), dim([a, y, z], [a, y, z + w], { part: "new_piece" })].map((v) => ({ ...v, a: t(v.a), b: t(v.b) })),
      note: "Separate slip tenon; mating frame and any insertion closure require a surveyed detail. Geometry is not a load rating.", facts: f };
  },
};

export const repairRecipes: Recipe[] = [stop, table, half, blade, foot, patch, newEnd, slip];
export const REPAIR_NAMES = repairRecipes.map((r) => r.name);
export const REPAIR_DETAILS = repairRecipes.map((r) => ({ name: r.name, what: r.what, needs: ["surveyed old member section", ...r.params.filter((p) => p.default === undefined && p.name !== "fit_gap").map((p) => `${p.name}: ${p.what}`)],
  sizes: r.params.map((p) => ({ name: p.name, what: p.what, kind: p.kind, ...(p.choices ? { choices: p.choices } : {}), ...(p.default !== undefined ? { default: typeof p.default === "function" ? p.defaultText : p.default } : {}) })),
  source: r === stop ? "New Forest; SPAB Boutwood pp. 9-10; Sobon pp. 48-49" : r === table ? "Feilden Fig. 4.6(i); Fairham Figs. 219-220" : r === half ? "Feilden Fig. 4.6(g); Fairham Fig. 211; Magee pp. 6-7; Sobon p. 47; Bath Fig. 2" : r === blade ? "Sobon p. 47; Hutton + Rostron p. 59" : r === foot ? "SPAB Boutwood Fig. 6; Queensland p. 3" : r === patch ? "NPS Brief 45 p. 9; Historic England Traditional Windows" : r === newEnd ? "Feilden Fig. 4.6; SPAB Windows Fig. 7" : "SPAB Boutwood Fig. 7C; Feilden Fig. 4.6", caution }));
