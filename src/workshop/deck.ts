// A deck in plan x/y, z up from ground. Joists run +y; boards run +x or at 45 degrees.
import { z } from "zod";
import type { ModelPart, Vec3 } from "../shared/protocol.js";
import { DECK_RECIPE, partsLimit } from "../store/model.js";
import { buildModel } from "../shared/model3d/build.js";
import { area2, earClip } from "../shared/model3d/solids.js";
import { intersect, subtract, volumeOf } from "../shared/model3d/csg.js";
import { boxesOverlap } from "../shared/model3d/math.js";
import { applyOverrides, band, clashes, contains, datum, dot, extent, fail, finish, grid, inset, members, need, num, outline, override, parse, place, polygon, rect, resolve, setout, shared, sized, spaced, totals, type Member, type P2 } from "./outdoor.js";
import { type GapFixed, type GapLine, shareGaps } from "./joist-gaps.js";

// Copy identities survive removal of earlier edits; displayed edit numbers still follow the list.
export const retainedOverride = override.extend({ copy_number: z.number().int().positive().optional() });
export const retainedOverrides = z.array(retainedOverride).max(60).optional();
export function replayOverrides(parts: ModelPart[], edits: z.infer<typeof retainedOverride>[] = [], bounds?: (parts: ModelPart[]) => string | undefined, numbers = edits.map((_, i) => i + 1)) {
  return edits.flatMap((o, i) => applyOverrides(parts, [o], bounds, [o.copy_number ?? numbers[i]]).map(result => ({ ...result, number: numbers[i] })));
}

const ledger = sized.extend({ sides: z.array(z.number().int().min(0).max(19)).min(1).max(4).optional(), bearing: z.enum(["on_top", "hangers"]).optional(), datum: datum.optional() });
export const BOARD_FITS = ["from_start", "even_gap", "balanced"] as const;
export type BoardFitName = (typeof BOARD_FITS)[number];
const boards = z.object({ width: num(20, 400).optional(), thickness: num(10, 80).optional(), gap: num(0, 30).optional(), angle: z.union([z.literal(0), z.literal(45)]).optional(), overhang: num(0, 300).optional(), stock_length: num(200).optional(), joint_gap: num(0, 10).optional(), picture_frame: z.union([z.literal(false), z.object({ width: num(20, 400).optional(), gap: num(0, 30).optional() }).strict()]).optional(), fit: z.enum(BOARD_FITS).optional().describe("How the rows fill the width: from_start (full rows from the start edge, the last ripped to what is left), even_gap (whole boards, the gap changed to fill exactly) or balanced (the stated gap, first and last rows ripped alike, each at least half a board)") }).strict();
export const DECK_STYLE = z.object({ posts: grid.optional(), bearers: sized.optional(), joists: spaced.optional(), rim: z.union([z.literal(false), sized]).optional(), fascia: z.union([z.literal(false), sized]).optional(), boards: boards.optional(), ledger: ledger.omit({ datum: true, sides: true }).optional() }).strict();
export const DECK = z.object({ ...shared, overrides: retainedOverrides, outline: outline.optional(), height: num(100, 6000).optional(), posts: grid.optional(), bearers: sized.optional(), joists: spaced.optional(), rim: z.union([z.literal(false), sized]).optional(), fascia: z.union([z.literal(false), sized]).optional(), boards: boards.optional(), ledger: ledger.optional(), style: z.object({ name: z.string().max(40), from: z.string().max(80).optional(), deck: DECK_STYLE.optional() }).strict().optional(), fixings: z.object({ board_per_crossing: z.number().int().min(1).max(8).optional(), post_per_bearer: z.number().int().min(1).max(8).optional() }).strict().optional() }).strict();
export type DeckInput = z.infer<typeof DECK>;
export const parseDeck = (raw: unknown) => {
  if (raw && typeof raw === "object") {
    if ("stairs" in raw || "balustrade" in raw || "balustrades" in raw) fail("Deck stairs and balustrades are not built yet; give a deck without them.");
  }
  return parse(DECK, raw);
};
export function resolveDeck(w: DeckInput) {
  const s = resolve(w as unknown as Record<string, unknown>, w.style?.deck as Record<string, unknown> | undefined, w.style?.name, w.style?.from);
  need(s, ["tag", "outline", "height", "posts.size", "posts.x", "posts.y", "bearers.size", "joists.size", "joists.spacing", "joists.set_out_from", "boards.width", "boards.thickness", "boards.gap", "boards.angle", "boards.overhang", "boards.stock_length", "boards.joint_gap"]);
  const v = s.values as DeckInput;
  for (const k of ["rim", "fascia"] as const) if (v[k]) need(s, [`${k}.size`]);
  if (v.ledger) need(s, ["ledger.size", "ledger.sides", "ledger.bearing", "ledger.datum"]);
  if (v.boards?.picture_frame) need(s, ["boards.picture_frame.width", "boards.picture_frame.gap"]);
  return { ...s, input: v, original: w };
}
export type DeckResolved = ReturnType<typeof resolveDeck>;
export type BoardFact = { id: string; row: number; length_mm: number; width_mm: number; outline_mm: P2[]; joints_x_mm: number[]; modelled: boolean };
/** How the rows of boards fill the width across them, and why when it was chosen rather than stated. */
export type BoardFit = { fit: BoardFitName; how: "stated" | "chosen"; why?: string; gap_mm: number; rows: number; first_row_width_mm: number; last_row_width_mm: number; others: string };
export type DeckFacts = {
  deck: string; datum: string; measured: string; area_mm2: number; area_m2: number;
  members: Member[]; counts: Record<string, number>; metres_by_section: ReturnType<typeof totals>;
  joist_centres_mm: Record<string, number>; joist_spans_mm: number[]; joist_supports: { joist: string; supports: string[]; clear_mm: number[] }[]; post_grid_mm: { x: number[]; y: number[] };
  omitted: string[];
  boards: BoardFact[]; board_rows: number; last_row_width_mm: number; last_edge_gap_mm: number; even_gap_suggestion_mm: number | null; board_fit: BoardFit;
  board_family?: { count: number; lengths: { length_mm: number; count: number }[]; note: string };
  fixings?: Record<string, number>; overrides: { number: number; result: string }[]; parts: number;
};
export type DeckMade = { payload: ReturnType<typeof finish>; facts: DeckFacts; input: DeckInput; geometry: { outline: P2[]; deck_outline: P2[]; board_outline: P2[]; joist_z: number; board_z: number; sources: Record<string, string> } };

/** A horizontal member kept in its own grain frame, so existing lists measure its actual cutting length. */
export function planPart(id: string, name: string, poly: P2[], z: number, depth: number, direction: P2, material: ModelPart["material"]): ModelPart {
  const n: P2 = [-direction[1], direction[0]], [a] = extent(poly, direction), [b] = extent(poly, n);
  const points = poly.map((p): P2 => [dot(p, direction) - a, dot(p, n) - b]);
  return { id, name, material, grain: "x", stock: { type: "prism", plane: "xy", points, depth }, at: [direction[0] * a + n[0] * b, direction[1] * a + n[1] * b, z], rot: [0, 0, Math.atan2(direction[1], direction[0]) * 180 / Math.PI] };
}
const unique = (xs: number[], label: string) => { if (new Set(xs).size !== xs.length || xs.some((v, i) => i && v <= xs[i - 1])) fail(`The ${label} grid lines repeat or run backwards; give increasing grid lines.`); };
const counts = (ms: Member[]) => Object.fromEntries([...new Set(ms.map(m => m.kind))].map(k => [k, ms.filter(m => m.kind === k).length]));
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The whole-board fit nearest the stated gap: n full boards with a gap from 0 to 30 between them, else null. */
export function evenGapFit(width: number, w: number, gap: number): { n: number; gap: number } | null {
  if (Math.abs(width - w) < 1e-6) return { n: 1, gap };
  let best: { n: number; gap: number } | null = null;
  for (let n = Math.max(2, Math.ceil((width + 30) / (w + 30) - 1e-9)); n <= Math.floor(width / w + 1e-9); n++) {
    const g = (width - n * w) / (n - 1);
    if (g < -1e-9 || g > 30 + 1e-9) continue;
    if (!best || Math.abs(g - gap) < Math.abs(best.gap - gap) - 1e-9) best = { n, gap: Math.max(0, g) };
  }
  return best;
}

/**
 * Where each row of boards lies across the rows (lo to hi, from n0 to n1), by the fit stated or chosen.
 *   from_start: full rows from the start edge at the stated gap, the last ripped to what is left, however thin;
 *   even_gap: whole boards only, the gap changed so they fill the width exactly (the count whose gap is nearest);
 *   balanced: the stated gap, the first and last rows ripped alike to (board + leftover) / 2, each at least half a board.
 * Unstated: from_start, unless the boards run straight and its last row would be under half a board; then even_gap
 * when that moves the gap 1.5 mm or less, else balanced.
 */
export function layRows(n0: number, n1: number, w: number, gap: number, stated: BoardFitName | undefined, angle: number): { rows: { lo: number; hi: number }[]; fit: BoardFit; even: number | null } {
  const width = n1 - n0, pitch = w + gap, count = Math.ceil((width - 1e-7) / pitch);
  if (count > 2000) fail("The deck has too many board rows; give two smaller decks.");
  const plain = Array.from({ length: count }, (_, k) => { const lo = n0 + k * pitch; return { lo, hi: Math.min(n1, lo + w) }; });
  const left = width - (count - 1) * pitch, last = Math.min(w, left), even = evenGapFit(width, w, gap), half = (w + left) / 2;
  const sliver = angle === 0 && count > 1 && last < w / 2 - 1e-9;
  const fit: BoardFitName = stated ?? (!sliver ? "from_start" : even && Math.abs(even.gap - gap) <= 1.5 + 1e-9 ? "even_gap" : "balanced");
  let rows = plain;
  if (fit === "even_gap") {
    if (!even) fail(`No whole number of ${r1(w)} mm boards fills the ${r1(width)} mm across the rows with a gap from 0 to 30 mm; give from_start or balanced, or another board width.`);
    const g = even!.gap;
    rows = Array.from({ length: even!.n }, (_, k) => k === even!.n - 1 ? { lo: n1 - w, hi: n1 } : { lo: n0 + k * (w + g), hi: n0 + k * (w + g) + w });
    if (even!.n > 2000) fail("The deck has too many board rows; give two smaller decks.");
  } else if (fit === "balanced" && count > 1 && left < w - 1e-9) {
    rows = [{ lo: n0, hi: n0 + half }, ...Array.from({ length: count - 2 }, (_, k) => { const lo = n0 + half + gap + k * pitch; return { lo, hi: lo + w }; }), { lo: n1 - half, hi: n1 }];
  }
  const said = {
    from_start: left >= w - 1e-9 ? `from_start fills it with whole boards${left - w > 0.05 ? `, leaving ${r1(left - w)} mm at the far edge` : ""}` : `from_start would rip the last row to ${r1(last)} mm`,
    even_gap: even ? `even_gap would keep every board whole at a ${r1(even.gap)} mm gap (${even.n} rows)` : "even_gap has no whole-board gap from 0 to 30 mm",
    balanced: count > 1 && left < w - 1e-9 ? `balanced would rip the first and last rows to ${r1(half)} mm each` : "balanced would rip nothing",
  };
  const strip = `From the start edge the last row would be a ${r1(last)} mm strip, under half a board`;
  const why = stated ? undefined
    : fit === "even_gap" ? `${strip}, so the gap is ${r1(even!.gap)} mm instead of ${r1(gap)} and every board stays whole.`
    : fit === "balanced" ? `${strip}, and no whole-board gap is within 1.5 mm of ${r1(gap)}, so the first and last rows are both ripped to ${r1(half)} mm.`
    : angle !== 0 ? "The boards run at 45 degrees, so the rows run full from the start edge and are cut to the outline."
    : count === 1 ? "One row covers the width."
    : left >= w - 1e-9 ? `Whole boards fill the width at the stated gap${left - w > 0.05 ? `, leaving ${r1(left - w)} mm at the far edge` : ""}.`
    : `The last row is ${r1(last)} mm, at least half a board, so the rows run full from the start edge.`;
  const g = fit === "even_gap" ? even!.gap : gap;
  return {
    rows,
    even: even && even.n > 1 ? even.gap : null,
    fit: { fit, how: stated ? "stated" : "chosen", ...(why ? { why } : {}), gap_mm: r1(g), rows: rows.length, first_row_width_mm: r1(rows[0].hi - rows[0].lo), last_row_width_mm: r1(rows.at(-1)!.hi - rows.at(-1)!.lo), others: `Other fits: ${BOARD_FITS.filter(f => f !== fit).map(f => said[f]).join("; ")}.` },
  };
}

/** Feature-local clipping: weld by distance before cancelling triangulation edges.
 * Rounded coordinate keys alone put arbitrarily close vertices in different cells.
 * Keep the clipping/deduplication precision; no geometry acceptance limit is widened. */
function components(p: P2[], halves: ReturnType<typeof band>): P2[][] {
  const clip = (poly: P2[], h: (typeof halves)[number]): P2[] => {
    const out: P2[] = [];
    poly.forEach((a, i) => {
      const b = poly[(i + 1) % poly.length], fa = dot(a, h.n) - h.at, fb = dot(b, h.n) - h.at;
      if (fa >= -1e-7) out.push(a);
      if ((fa >= -1e-7) !== (fb >= -1e-7)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    });
    return out.filter((q, i) => Math.hypot(q[0] - out[(i + 1) % out.length][0], q[1] - out[(i + 1) % out.length][1]) > 1e-6);
  };
  const vertices: P2[] = [];
  const weld = (p: P2) => {
    const old = vertices.findIndex(q => Math.hypot(q[0] - p[0], q[1] - p[1]) <= 1e-6);
    if (old >= 0) return old;
    vertices.push(p); return vertices.length - 1;
  };
  const tiles = earClip(p).map(t => halves.reduce(clip, t.map(i => p[i]))).filter(q => q.length >= 3 && area2(q) > 1e-5).map(q => q.map(weld));
  const edges = new Map<string, [number, number]>();
  for (const tile of tiles) tile.forEach((ai, i) => {
    const bi = tile[(i + 1) % tile.length], a = vertices[ai], b = vertices[bi], d: P2 = [b[0] - a[0], b[1] - a[1]], len2 = dot(d, d);
    const points = [{ t: 0, id: ai }, { t: 1, id: bi }, ...vertices.flatMap((q, id) => {
      const v: P2 = [q[0] - a[0], q[1] - a[1]], t = dot(v, d) / len2;
      return t > 1e-7 && t < 1 - 1e-7 && Math.abs(v[0] * d[1] - v[1] * d[0]) < 1e-5 ? [{ t, id }] : [];
    })].sort((a, b) => a.t - b.t).filter((v, i, all) => !i || v.id !== all[i - 1].id);
    for (let j = 1; j < points.length; j++) {
      const u = points[j - 1].id, v = points[j].id, rev = `${v}|${u}`;
      if (edges.has(rev)) edges.delete(rev); else edges.set(`${u}|${v}`, [u, v]);
    }
  });
  const out: P2[][] = [];
  while (edges.size) {
    const start = edges.values().next().value![0], loop: P2[] = []; let next = start;
    do {
      const edge = [...edges].find(([, v]) => v[0] === next);
      if (!edge || loop.length > 500) fail("The outline could not be clipped cleanly; give a simpler outline.");
      const e = edge!; edges.delete(e[0]); loop.push(vertices[e[1][0]]); next = e[1][1];
    } while (next !== start);
    const simple = loop.filter((b, i) => { const a = loop[(i + loop.length - 1) % loop.length], c = loop[(i + 1) % loop.length]; return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 1e-5; });
    if (simple.length >= 3) out.push(simple);
  }
  return out;
}

export function buildDeck(r: DeckResolved): DeckMade {
  if (r.missing.length) fail(`Give ${r.missing.join(", ")} together so the deck can be checked.`);
  const w = r.input, b = w.boards!, P = polygon(w.outline!), L = extent(P, [1, 0])[1], B = extent(P, [0, 1])[1];
  const [pd, pt] = w.posts!.size!, [bd, bt] = w.bearers!.size!, [jd, jt] = w.joists!.size!;
  const xs = w.posts!.x!, ys = w.posts!.y!, H = w.height!, thick = b.thickness!, material = w.material ?? "plain";
  unique(xs, "post x"); unique(ys, "post y");
  if (xs.some(x => x < pd / 2 || x > L - pd / 2) || ys.some(y => y < pt / 2 || y > B - pt / 2)) fail("A post grid line is outside the outline; give lines that keep whole posts inside it.");
  const ledgerSides = w.ledger?.sides ?? [];
  if (new Set(ledgerSides).size !== ledgerSides.length || ledgerSides.some(i => i >= P.length)) fail("A ledger side is absent or repeated; give each outline edge number once, starting at zero.");
  if (w.ledger && (Math.abs(w.ledger.datum!.height - (H - thick - (w.ledger.bearing === "on_top" ? jd : 0))) > 0.01)) fail("The ledger datum height disagrees with the deck height; give the ledger top at the joist underside for on_top or the joist top for hangers.");
  if (w.ledger && ledgerSides[0] !== 0) fail("The first ledger must be on outline edge zero for the wall datum; reorder the outline to put that wall first.");
  if (w.ledger && (P[0][0] !== 0 || P[0][1] !== 0 || P[1][1] !== 0 || Math.abs(Math.hypot(w.ledger.datum!.to[0] - w.ledger.datum!.from[0], w.ledger.datum!.to[1] - w.ledger.datum!.from[1]) - P[1][0]) > 0.1)) fail("The wall datum must match the deck's first edge along positive x; give that wall line at the full edge length.");
  const boardZ = H - thick, joistZ = boardZ - jd, bearerZ = joistZ - bd;
  if (bearerZ < 50) fail("The deck leaves no post length above ground; give a greater deck height or shallower framing.");
  const parts: ModelPart[] = [], add = (p: ModelPart) => parts.push(p);
  // Offset each edge independently: an attached wall has no decking overhang into it.
  const outer = insetEdges(P, P.map((_, i) => ledgerSides.includes(i) ? 0 : -b.overhang!));
  const rimT = w.rim ? w.rim.size![1] : 0;
  const trim = P.map((_, i) => w.ledger?.bearing === "hangers" && ledgerSides.includes(i) ? w.ledger.size![1] : rimT);
  const joistOutline = insetEdges(P, trim);
  const edgeMember = (id: string, name: string, i: number, inner: P2[], outerP: P2[], depth: number, base: number) => {
    const j = (i + 1) % P.length, a = outerP[i], c = outerP[j], len = Math.hypot(c[0] - a[0], c[1] - a[1]);
    add(planPart(id, name, [a, c, inner[j], inner[i]], base, depth, [(c[0] - a[0]) / len, (c[1] - a[1]) / len], material));
  };
  if (w.rim) {
    if (w.rim.size![0] !== jd) fail("The rim depth differs from the joist depth; give matching depths for this deck.");
    const rimInner = insetEdges(P, trim);
    P.forEach((_, i) => { if (!ledgerSides.includes(i) || w.ledger?.bearing === "on_top") edgeMember(`rim-${i}`, "Rim joist", i, rimInner, P, jd, joistZ); });
  }
  if (w.fascia) { const [fd, ft] = w.fascia.size!; const outside = insetEdges(P, P.map((_, i) => ledgerSides.includes(i) ? 0 : -ft)); P.forEach((_, i) => { if (!ledgerSides.includes(i)) edgeMember(`fascia-${i}`, "Fascia", i, P, outside, fd, boardZ - fd); }); }
  if (w.ledger) {
    const [ld, lt] = w.ledger.size!;
    // An on-top ledger sits below the rims with nothing beside it: its ends are square at the outline's corners,
    // and only two ledgers on meeting walls share a mitre.
    const inner = insetEdges(P, P.map((_, i) => ledgerSides.includes(i) ? lt : w.ledger!.bearing === "hangers" ? rimT : 0));
    for (const i of ledgerSides) edgeMember(`ledger-${i}`, "Ledger", i, inner, P, ld, w.ledger.datum!.height - ld);
  }
  const bearerOutline = w.ledger ? insetEdges(P, P.map((_, i) => ledgerSides.includes(i) ? w.ledger!.size![1] : 0)) : P;
  for (const y of ys) {
    const pieces = components(bearerOutline, band([0, 1], y - bt / 2, y + bt / 2));
    if (!pieces.length || pieces.some(poly => extent(poly, [0, 1])[1] - extent(poly, [0, 1])[0] < bt - 0.1)) fail("A bearer grid line falls outside the deck; give bearer centres inside the outline by half their width.");
    pieces.forEach((poly, i) => add(planPart(`bearer-${y}-${i}`, "Bearer", poly, bearerZ, bd, [1, 0], material)));
    for (const x of xs) {
      const foot = rect(x - pd / 2, y - pt / 2, x + pd / 2, y + pt / 2);
      if (!contains(P, [x, y], 0)) continue; // an L's missing corner has no post
      if (foot.some(q => q[0] < 0 || q[1] < 0 || q[0] > L || q[1] > B) || Math.abs(components(P, [...band([1, 0], x - pd / 2, x + pd / 2), ...band([0, 1], y - pt / 2, y + pt / 2)]).reduce((s, p) => s + area2(p), 0) - pd * pt) > 0.1) fail("A post crosses the outline; give a grid that keeps the whole post inside it.");
      add({ id: `post-${x}-${y}`, name: "Post", material, grain: "z", stock: { type: "box", size: [pd, pt, bearerZ] }, at: [x - pd / 2, y - pt / 2, 0] });
    }
  }
  if (!parts.some(p => p.name === "Post")) fail("No post fits the grid; give post grid lines inside the outline.");
  const running = setout(L, jt, w.joists!.spacing!, w.joists!.set_out_from);
  for (const x of running) {
    components(joistOutline, band([1, 0], x - jt / 2, x + jt / 2)).forEach((poly, i) => add(planPart(`joist-${x}-${i}`, "Joist", poly, joistZ, jd, [0, 1], material)));
  }
  // Owner edits are replayed before laying boards: stock joints use the resulting joist positions.
  const isBoardEdit = (o: NonNullable<DeckInput["overrides"]>[number]) => /^(board-|border-\d)/.test(o.member ?? "") || /^Decking (board|border)$/.test(o.part?.name ?? "");
  const numbered = (w.overrides ?? []).map((o, i) => ({ o, n: i + 1 })), frameEdits = numbered.filter(q => !isBoardEdit(q.o)), boardEdits = numbered.filter(q => isBoardEdit(q.o));
  const within = (candidate: ModelPart[]) => {
    const built = buildModel({ parts: candidate });
    for (const p of built.parts) {
      const boundary = p.name.startsWith("Decking") ? outer : p.name === "Fascia" && w.fascia ? inset(P, -w.fascia.size![1]) : P;
      if (p.polys.some(face => face.v.some(v => !contains(boundary, [v[0], v[1]]) || v[2] < -0.05 || v[2] > H + 0.05))) return `${p.id} goes outside its outline or height`;
    }
    return undefined;
  };
  const initialIssue = within(parts); if (initialIssue) fail(`The members cannot fit because ${initialIssue}; change their positions or sizes.`);
  const overrides = replayOverrides(parts, frameEdits.map(q => q.o), within, frameEdits.map(q => q.n));
  type Solid = ReturnType<typeof buildModel>["parts"][number];
  const lift = (q: Solid) => q.polys.map(f => ({ ...f, v: f.v.map((v): Vec3 => [v[0], v[1], v[2] + 0.01]), p: { n: f.p.n, w: f.p.w + f.p.n[2] * 0.01 } }));
  /** What a joist sits on (bearers, a ledger under it) or hangs from (a hanger ledger at its end), in order along it. */
  const supportsOf = (joist: Solid, frame: Solid[]) => {
    const supports = frame.filter(q => ["Bearer", "Ledger"].includes(q.name) && volumeOf(intersect(joist.polys, lift(q))) > 1e-5);
    // Hanger ledgers meet an end face instead of the underside.
    if (w.ledger?.bearing === "hangers") for (const q of frame.filter(q => q.name === "Ledger")) {
      if (q.bbox.max[0] <= joist.bbox.min[0] || q.bbox.min[0] >= joist.bbox.max[0] || q.bbox.max[2] <= joist.bbox.min[2] || q.bbox.min[2] >= joist.bbox.max[2]) continue;
      const dy = Math.abs(q.bbox.max[1] - joist.bbox.min[1]) < 1e-6 ? 0.01 : Math.abs(q.bbox.min[1] - joist.bbox.max[1]) < 1e-6 ? -0.01 : 0;
      if (!dy) continue;
      const shifted = q.polys.map(f => ({ ...f, v: f.v.map((v): Vec3 => [v[0], v[1] + dy, v[2]]), p: { n: f.p.n, w: f.p.w + f.p.n[1] * dy } }));
      if (volumeOf(intersect(joist.polys, shifted)) > 1e-5) supports.push(q);
    }
    return supports.sort((a, c) => a.bbox.min[1] - c.bbox.min[1]);
  };
  // A common joist closer than its own thickness to a fixed member beside it is left out, and the bigger space that
  // leaves is shared with the next joists (joist-gaps.ts). Fixed: the end joists, rims, a ledger along a side and
  // whatever he placed, moved or doubled himself; his own edits are never moved. A moved joist keeps its id.
  const omitted: string[] = [];
  {
    const touched = new Set(frameEdits.flatMap((q, i) => overrides[i]?.result === "done" && q.o.member ? [q.o.member] : []));
    const stationOf = (id: string) => /^joist-(.+)-\d+$/.exec(id)?.[1];
    const ends = new Set([String(running[0]), String(running.at(-1))]), edited = new Set([...touched].map(stationOf).filter(s => s !== undefined));
    const solids = buildModel({ parts }).parts;
    const lines = new Map<string, { at: number; indices: number[] }>();
    parts.forEach((p, i) => {
      const s = p.name === "Joist" ? stationOf(p.id) : undefined;
      if (s === undefined || ends.has(s) || edited.has(s) || !running.some(x => String(x) === s)) return;
      const key = `joist-${s}`, line = lines.get(key) ?? { at: Number(s), indices: [] };
      line.indices.push(i); lines.set(key, line);
    });
    // (a station's pieces as one line, named by its pieces' ids; an L can give a station more than one piece)
    const named = new Map([...lines.values()].map(q => [q.indices.map(i => parts[i].id).join(" and "), q]));
    const regular: GapLine[] = [...named].map(([id, q]) => ({ id, c: q.at, a: Math.min(...q.indices.map(i => solids[i].bbox.min[1])), b: Math.max(...q.indices.map(i => solids[i].bbox.max[1])) }));
    const mine = new Set([...lines.values()].flatMap(q => q.indices));
    const fixedNames: Record<string, string> = { Joist: "end joist", "Rim joist": "rim joist", Ledger: "ledger", Fascia: "fascia" };
    const fixed: GapFixed[] = solids.flatMap((q, i) => {
      if (mine.has(i) || q.bbox.max[2] <= joistZ + 0.5 || q.bbox.min[2] >= boardZ - 0.5 || q.bbox.max[1] - q.bbox.min[1] <= q.bbox.max[0] - q.bbox.min[0]) return [];
      const own = touched.has(q.id) || !(q.name in fixedNames) || (q.name === "Joist" && !ends.has(stationOf(q.id) ?? ""));
      return [{ id: q.id, what: own ? `your ${q.name.toLowerCase()}` : fixedNames[q.name], c0: q.bbox.min[0], c1: q.bbox.max[0], a: q.bbox.min[1], b: q.bbox.max[1] }];
    });
    /** The line's pieces set out again at a new centre, in the old pieces' order; or why they cannot be. */
    const piecesAt = (line: { indices: number[] }, to: number): ModelPart[] | string => {
      const polys = components(joistOutline, band([1, 0], to - jt / 2, to + jt / 2));
      if (polys.length !== line.indices.length) return "its outline differs there";
      const made = polys.map(poly => planPart("moved", "Joist", poly, joistZ, jd, [0, 1], material)), built = buildModel({ parts: made }).parts;
      const out: ModelPart[] = [];
      for (const i of line.indices) {
        const k = built.findIndex(q => Math.abs(q.bbox.min[1] - solids[i].bbox.min[1]) < 1e-6 && Math.abs(q.bbox.max[1] - solids[i].bbox.max[1]) < 1e-6 && Math.abs(q.bbox.max[0] - q.bbox.min[0] - jt) < 1e-6);
        if (k < 0) return "its length differs there";
        out.push({ ...made[k], id: parts[i].id });
      }
      return out;
    };
    const free = (line: GapLine, to: number, out: Set<string>): string | undefined => {
      const q = named.get(line.id)!, moved = piecesAt(q, to);
      if (typeof moved === "string") return `${line.id} would not be the same joist there: ${moved}`;
      const gone = new Set([...out].flatMap(id => named.get(id)!.indices));
      const built = buildModel({ parts: moved }).parts, others = solids.filter((_, i) => !q.indices.includes(i) && !gone.has(i));
      for (const [k, i] of q.indices.entries()) {
        const hit = others.find(o => boxesOverlap(o.bbox, built[k].bbox, 0.1) && volumeOf(intersect(o.polys, built[k].polys)) > 1);
        if (hit) return `${line.id} would meet ${hit.id}`;
        const was = supportsOf(solids[i], others).map(o => o.id).join(), now = supportsOf(built[k], others).map(o => o.id).join();
        if (was !== now) return `${line.id} would not sit on the same bearers there`;
      }
      return undefined;
    };
    const got = shareGaps({ regular, fixed, t: jt, spacing: w.joists!.spacing!, free });
    for (const [id, to] of got.moved) { const q = named.get(id)!, moved = piecesAt(q, to) as ModelPart[]; q.indices.forEach((i, k) => { parts[i] = moved[k]; }); }
    const gone = new Set([...got.out].flatMap(id => named.get(id)!.indices));
    for (let i = parts.length - 1; i >= 0; i--) if (gone.has(i)) parts.splice(i, 1);
    omitted.push(...got.said);
  }
  const joistsNow = parts.filter(p => p.name === "Joist");
  const joistSolids = buildModel({ parts: joistsNow });
  const centres = joistSolids.parts.map(p => ({ id: p.id, x: (p.bbox.min[0] + p.bbox.max[0]) / 2 }));
  const jointXs = [...new Set(centres.map(q => q.x))].sort((a, c) => a - c);
  const supportedJoint = (poly: P2[], x: number) => {
    // Include material immediately beside both end planes, including a stated gap.
    const half = b.joint_gap! / 2 + 0.001, ends = components(poly, band([1, 0], x - half, x + half));
    // Subtract the union of coplanar framing from each contact slice. A rim and
    // joist may share the end; overlapping supports cannot double-count coverage.
    const slices = buildModel({ parts: ends.map((end, i) => planPart(`contact-${i}`, "Joint contact", end, boardZ - 1, 1, [1, 0], material)) }).parts;
    return slices.length > 0 && slices.every(slice => {
      if (!joistSolids.parts.some(q => q.bbox.min[0] <= x && q.bbox.max[0] >= x && Math.abs(q.bbox.max[2] - boardZ) < 0.01)) return false;
      let uncovered = slice.polys;
      for (const support of jointSupports) {
        if (support.bbox.min[0] >= slice.bbox.max[0] || support.bbox.max[0] <= slice.bbox.min[0] || support.bbox.min[1] >= slice.bbox.max[1] || support.bbox.max[1] <= slice.bbox.min[1]) continue;
        uncovered = subtract(uncovered, support.polys);
        if (!uncovered.length) break;
      }
      return volumeOf(uncovered) <= 1e-5;
    });
  };
  const boardParts: ModelPart[] = [], boardFacts: BoardFact[] = [];
  const direction: P2 = b.angle === 45 ? [Math.SQRT1_2, Math.SQRT1_2] : [1, 0], normal: P2 = [-direction[1], direction[0]];
  const picture = b.picture_frame;
  const field = picture ? inset(outer, picture.width! + picture.gap!) : outer;
  if (picture) {
    // Carry both sides of the border seam. Matching-depth supports use the stated joist section;
    // blocks are cut between existing joists, so no crossing members share the same solid.
    const seam = picture.width! + picture.gap!, outSupport = inset(outer, seam - jt / 2), inSupport = inset(outer, seam + jt / 2);
    if (outSupport.some(q => !contains(P, q, 0))) fail("The border support falls outside the frame; give less overhang or a wider border.");
    const intervals = joistSolids.parts.map(q => [q.bbox.min[0], q.bbox.max[0]]).sort((a, c) => a[0] - c[0]);
    const gaps: [number, number][] = []; let cursor = 0;
    for (const [a, c] of intervals) { if (a > cursor) gaps.push([cursor, a]); cursor = Math.max(cursor, c); }
    if (cursor < L) gaps.push([cursor, L]);
    outSupport.forEach((a, i) => {
      const j = (i + 1) % P.length, e = outSupport[j], direction: P2 = [Math.sign(e[0] - a[0]), Math.sign(e[1] - a[1])];
      gaps.forEach(([left, right], gi) => components([a, e, inSupport[j], inSupport[i]], band([1, 0], left, right)).forEach((poly, pi) => add(planPart(`border-support-${i}-${gi}-${pi}`, "Border support", poly, joistZ, jd, direction, material))));
    });
    const inner = inset(outer, picture.width!);
    outer.forEach((a, i) => {
      const j = (i + 1) % outer.length, e = outer[j], len = Math.hypot(e[0] - a[0], e[1] - a[1]);
      const part = planPart(`border-${i}`, "Decking border", [a, e, inner[j], inner[i]], boardZ, thick, [(e[0] - a[0]) / len, (e[1] - a[1]) / len], material);
      const m = members([part])[0];
      if (m.length_mm > b.stock_length! + 0.01) fail("A picture-frame side exceeds the stock length; give longer stock or a smaller outline.");
      boardParts.push(part); boardFacts.push({ id: part.id, row: -1, length_mm: m.length_mm, width_mm: picture.width!, outline_mm: [a, e, inner[j], inner[i]], joints_x_mm: [], modelled: true });
    });
  }
  const frameMembers = members(parts);
  const jointSupports = buildModel({ parts }).parts.filter(q => Math.abs(q.bbox.max[2] - boardZ) < 0.01);
  // Each row's place across the rows, by the fit: the one record every later step reads (strips, widths, edge gap).
  const [n0, n1] = extent(field, normal), laid = layRows(n0, n1, b.width!, b.gap!, b.fit, b.angle!), lanes = laid.rows, rows = lanes.length;
  const last = lanes[rows - 1].hi - lanes[rows - 1].lo, edgeGap = Math.max(0, n1 - lanes[rows - 1].hi);
  type Layout = { pieces: P2[][]; joints: number[] }[];
  // Keep the existing preferred stagger, but revisit an earlier choice if it
  // leaves a later piece or row without a feasible stock-length path.
  const stripsByRow = lanes.map(q => components(field, band(normal, q.lo, q.hi)));
  const supportCache = new Map<string, boolean>();
  const optionCache = new Map<string, { x: number; piece: P2[]; rest: P2[] }[]>();
  function* layouts(row: number, previous: number[]): Generator<Layout> {
    function* cuts(poly: P2[], component: number, segment = 0): Generator<Layout[number]> {
      const length = extent(poly, direction)[1] - extent(poly, direction)[0];
      if (length <= b.stock_length! + 0.001) { yield { pieces: [poly], joints: [] }; return; }
      if (segment >= 250) return;
      const [x0, x1] = extent(poly, [1, 0]), key = [row, component, x0].join(":");
      let options = optionCache.get(key);
      if (!options) {
        options = jointXs.filter(x => x > x0 + jt && x < x1 - jt).flatMap(x => {
          const supportKey = [row, component, x].join(":");
          if (!supportCache.has(supportKey)) supportCache.set(supportKey, supportedJoint(poly, x));
          if (!supportCache.get(supportKey)) return [];
          const pieces = components(poly, band([1, 0], x0 - 1, x - b.joint_gap! / 2)), rest = components(poly, band([1, 0], x + b.joint_gap! / 2, x1 + 1));
          return pieces.length === 1 && rest.length === 1 && extent(pieces[0], direction)[1] - extent(pieces[0], direction)[0] <= b.stock_length! + 0.001 ? [{ x, piece: pieces[0], rest: rest[0] }] : [];
        }).sort((a, c) => a.x - c.x);
        optionCache.set(key, options);
      }
      const preferred = options[Math.max(0, options.length - 1 - (segment === 0 && row % 2 ? 1 : 0))];
      const ordered = preferred ? [preferred, ...[...options].reverse().filter(o => o !== preferred)] : [];
      for (const option of ordered) {
        if (previous.some(x => Math.abs(x - option.x) < 0.1)) continue;
        for (const tail of cuts(option.rest, component, segment + 1)) yield { pieces: [option.piece, ...tail.pieces], joints: [option.x, ...tail.joints] };
      }
    }
    function* combine(component: number, chosen: Layout): Generator<Layout> {
      if (component === stripsByRow[row].length) { yield chosen; return; }
      for (const result of cuts(stripsByRow[row][component], component)) yield* combine(component + 1, [...chosen, result]);
    }
    yield* combine(0, []);
  }
  const selected: Layout[] = [], attempts: Generator<Layout>[] = [], failed = new Set<string>(), stateKeys: string[] = [];
  let row = 0;
  while (row < rows) {
    const previous = row ? [...new Set(selected[row - 1].flatMap(q => q.joints))].sort((a, c) => a - c) : [];
    const key = row + ":" + previous.join(",");
    if (!attempts[row]) { attempts[row] = layouts(row, previous); stateKeys[row] = key; }
    const next = failed.has(key) ? { done: true as const, value: undefined } : attempts[row].next();
    if (next.done) {
      failed.add(stateKeys[row]); attempts.length = row;
      if (!row) {
        const hasPath = !layouts(0, []).next().done;
        fail(hasPath ? "Adjacent board rows cannot stagger their joints with this stock and set-out; give longer stock or closer joists." : "The board stock cannot reach a joist for its next joint; give longer stock or closer joists.");
      }
      row--; continue;
    }
    selected[row] = next.value; row++;
  }
  selected.forEach((layout, row) => layout.forEach((result, component) => result.pieces.forEach((poly, segment) => {
    const id = "board-" + row + "-" + component + "-" + segment, part = planPart(id, "Decking board", poly, boardZ, thick, direction, material);
    const [start, end] = extent(poly, [1, 0]);
    boardParts.push(part);
    boardFacts.push({ id, row, length_mm: extent(poly, direction)[1] - extent(poly, direction)[0], width_mm: lanes[row].hi - lanes[row].lo, outline_mm: poly, joints_x_mm: result.joints.filter(x => Math.min(Math.abs(x - start), Math.abs(x - end)) <= b.joint_gap! / 2 + 0.01), modelled: true });
  })));
  if (boardEdits.length) {
    const combined = [...parts, ...boardParts], originalBoards = [...boardParts];
    const original = (part: ModelPart) => boardFacts.find(q => part.id === q.id || part.id.startsWith(`${q.id}-d`));
    const boardBounds = (candidate: ModelPart[]) => {
      const why = within(candidate); if (why) return why;
      for (const part of candidate) {
        const old = original(part); if (!old?.joints_x_mm.length) continue;
        const source = originalBoards.find(q => q.id === old.id)!, dx = part.at![0] - source.at![0], dy = part.at![1] - source.at![1];
        const poly = old.outline_mm.map((q): P2 => [q[0] + dx, q[1] + dy]);
        if (Math.abs(part.at![2] - source.at![2]) > 1e-6 || old.joints_x_mm.some(x => !supportedJoint(poly, x + dx))) return `${part.id} has a board joint without joist contact under its whole end`;
      }
      return undefined;
    };
    overrides.push(...replayOverrides(combined, boardEdits.map(q => q.o), boardBounds, boardEdits.map(q => q.n)));
    boardParts.splice(0, boardParts.length, ...combined.filter(q => !parts.some(p => p.id === q.id)));
    // Retain each board's reported actual polygon and length after owner edits.
    const oldFacts = [...boardFacts]; boardFacts.splice(0);
    for (const part of boardParts) {
      const built = buildModel({ parts: [part] }).parts[0], old = oldFacts.find(q => part.id === q.id || part.id.startsWith(`${q.id}-d`));
      // Edits translate, copy or add boxes. Preserve the ordered stock boundary,
      // including concave returns, instead of sorting unconnected face vertices.
      const angle = (part.rot?.[2] ?? 0) * Math.PI / 180, co = Math.cos(angle), si = Math.sin(angle);
      const points: P2[] = part.stock.type === "prism" && part.stock.plane === "xy"
        ? part.stock.points.map(([x, y]): P2 => [part.at![0] + x * co - y * si, part.at![1] + x * si + y * co])
        : rect(built.bbox.min[0], built.bbox.min[1], built.bbox.max[0], built.bbox.max[1]);
      const m = members([part])[0];
      const source = old && originalBoards.find(q => q.id === old.id);
      boardFacts.push({ id: part.id, row: old?.row ?? rows + boardFacts.length, length_mm: m.length_mm, width_mm: extent(points, normal)[1] - extent(points, normal)[0], outline_mm: points, joints_x_mm: old?.joints_x_mm.map(x => x + part.at![0] - source!.at![0]) ?? [], modelled: true });
    }
  }
  overrides.sort((a, c) => a.number - c.number);
  const finalIssue = within([...parts, ...boardParts]); if (finalIssue) fail(`The members cannot fit because ${finalIssue}; change their positions or sizes.`);
  const allBoards = members(boardParts), limit = partsLimit(DECK_RECIPE);
  for (let row = 1; row < rows; row++) {
    const previous = boardFacts.filter(q => q.row === row - 1).flatMap(q => q.joints_x_mm), current = boardFacts.filter(q => q.row === row).flatMap(q => q.joints_x_mm);
    if (current.some(x => previous.some(y => Math.abs(x - y) < 0.1))) fail("Adjacent board rows cannot stagger their joints with this stock and set-out; give longer stock or closer joists.");
  }
  const family = parts.length + boardParts.length > limit;
  if (family) { const hit = clashes([...parts, ...boardParts]); if (hit) fail(`The members cannot fit because ${hit}; change their positions or sizes.`); }
  if (family) { boardFacts.forEach(q => q.modelled = false); allBoards.forEach(q => q.modelled = false); }
  else parts.push(...boardParts);
  const localMembers = [...frameMembers, ...allBoards];
  const joistCentres = Object.fromEntries(centres.map(q => [q.id, w.joists!.set_out_from === "end" ? L - q.x : q.x]));
  const byLength = new Map<number, number>(); allBoards.forEach(q => byLength.set(q.length_mm, (byLength.get(q.length_mm) ?? 0) + 1));
  const fixingFacts: Record<string, number> = {};
  const frameBuilt = buildModel({ parts: parts.filter(p => !p.name.startsWith("Decking")) }).parts;
  const joistSupports = joistSolids.parts.map(joist => {
    const supports = supportsOf(joist, frameBuilt);
    return { joist: joist.id, supports: supports.map(q => q.id), clear_mm: supports.slice(1).map((q, i) => q.bbox.min[1] - supports[i].bbox.max[1]) };
  });
  if (w.fixings?.board_per_crossing !== undefined) {
    let crossings = 0;
    const supports = buildModel({ parts: parts.filter(p => !p.name.startsWith("Decking")) }).parts.filter(p => Math.abs(p.bbox.max[2] - boardZ) < 0.01);
    const boardsBuilt = buildModel({ parts: boardParts });
    for (const board of boardsBuilt.parts) for (const support of supports) {
      const lifted = support.polys.map(face => ({ ...face, v: face.v.map((v): Vec3 => [v[0], v[1], v[2] + 1]), p: { n: face.p.n, w: face.p.w + face.p.n[2] } }));
      if (volumeOf(intersect(board.polys, lifted)) > 0.01) crossings++;
    }
    fixingFacts.board_fixings = crossings * w.fixings.board_per_crossing;
  }
  if (w.fixings?.post_per_bearer !== undefined) fixingFacts.post_fixings = frameBuilt.filter(q => q.name === "Post").reduce((sum, post) => sum + frameBuilt.filter(q => q.name === "Bearer" && volumeOf(intersect(q.polys, lift(post))) > 1e-5).length, 0) * w.fixings.post_per_bearer;
  if (w.ledger?.bearing === "hangers") fixingFacts.bought_joist_hangers = joistSupports.reduce((sum, q) => sum + q.supports.filter(id => frameBuilt.find(p => p.id === id)?.name === "Ledger").length, 0);
  const facts: DeckFacts = {
    deck: w.tag!, datum: w.ledger ? `Ground is z 0; wall ${w.ledger.datum!.wall} runs from [${w.ledger.datum!.from.join(", ")}] to [${w.ledger.datum!.to.join(", ")}]; its ledger top is z ${w.ledger.datum!.height}; the deck lies to the left walking along that line.` : "Ground is z 0; x runs along the deck from the set-out start, y across it; the outline starts at plan zero.",
    measured: "Post lengths run from ground to bearer underside; other lengths are along the grain, long point to long point; board joints are x running sizes from the outline start, on joist centres; overhang is level from the frame edge; height is ground to decking top; section totals use actual ripped widths.",
    area_mm2: area2(outer), area_m2: area2(outer) / 1e6, members: localMembers, counts: counts(localMembers), metres_by_section: totals(localMembers), joist_centres_mm: joistCentres,
    joist_spans_mm: [...new Set(joistSupports.flatMap(q => q.clear_mm))], joist_supports: joistSupports, post_grid_mm: { x: [...new Set(frameBuilt.filter(q => q.name === "Post").map(q => (q.bbox.min[0] + q.bbox.max[0]) / 2))].sort((a, b) => a - b), y: [...new Set(frameBuilt.filter(q => q.name === "Post").map(q => (q.bbox.min[1] + q.bbox.max[1]) / 2))].sort((a, b) => a - b) }, boards: boardFacts, board_rows: boardEdits.length ? new Set(boardFacts.filter(q => q.row >= 0).map(q => q.row)).size : rows, last_row_width_mm: boardEdits.length ? Math.max(0, ...boardFacts.filter(q => q.row === Math.max(...boardFacts.map(q => q.row))).map(q => q.width_mm)) : last,
    last_edge_gap_mm: boardEdits.length ? n1 - Math.max(n0, ...boardFacts.filter(q => q.row >= 0).flatMap(q => q.outline_mm.map(p => dot(p, normal)))) : edgeGap, even_gap_suggestion_mm: boardEdits.length ? null : laid.even, board_fit: laid.fit, omitted,
    ...(family ? { board_family: { count: boardFacts.length, lengths: [...byLength].map(([length_mm, count]) => ({ length_mm, count })), note: "Counted only to keep the saved model within its part limit; existing cut lists, labels and layouts cover modelled framing only; use this board schedule separately." } } : {}),
    ...(Object.keys(fixingFacts).length ? { fixings: fixingFacts } : {}), overrides, parts: parts.length,
  };
  place(parts, w.ledger?.datum);
  const payload = finish(DECK_RECIPE, r.original, parts, `${w.tag}: deck, ${L} by ${B}, decking top ${H} above ground${family ? "; boards counted separately" : ""}`);
  return { payload, facts, input: w, geometry: { outline: P, deck_outline: outer, board_outline: field, joist_z: joistZ, board_z: boardZ, sources: r.from } };
}

/** Right-angle offset with a different distance for each edge (for house sides). */
export function insetEdges(p: P2[], offsets: number[]): P2[] {
  if (offsets.every(v => v === offsets[0])) return offsets[0] === 0 ? p.map(q => [...q]) : inset(p, offsets[0]);
  const q = p.map((b, i): P2 => { const previous = (i + p.length - 1) % p.length, a = p[previous], c = p[(i + 1) % p.length]; return [b[0] - Math.sign(b[1] - a[1]) * offsets[previous] - Math.sign(c[1] - b[1]) * offsets[i], b[1] + Math.sign(b[0] - a[0]) * offsets[previous] + Math.sign(c[0] - b[0]) * offsets[i]]; });
  // Reuse the shared offset validation without changing the points.
  inset(q, 0); return q;
}
export function makeDeck(raw: unknown): DeckMade | { error: string; missing?: string[] } {
  try { const r = resolveDeck(parseDeck(raw)); if (r.missing.length) return { error: `Give ${r.missing.join(", ")} together so the deck can be checked.`, missing: r.missing }; return buildDeck(r); }
  catch (e) { if (e instanceof Error) return { error: e.message }; throw e; }
}
