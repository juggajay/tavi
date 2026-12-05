// Floor tools remain unregistered until merge. A checked table and an explicit yes precede either saved build.
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { rotation } from "../shared/model3d/math.js";
import { FLOOR_RECIPE, WALL_RECIPE, MAX_PIECES, MAX_ARRANGED_PARTS } from "../store/model.js";
import { getItem, recentItems } from "../store/items.js";
import { mayUseItem } from "../hq/ownership.js";
import { showModel } from "../brain/modelTools.js";
import { showTable } from "../brain/showTools.js";
import { getSetting, setSetting } from "../store/proactive.js";
import { workshopModel } from "./tools.js";
import { changedParts } from "./wall-tools.js";
import { parseWall, resolveWall } from "./wall-frame.js";
import { changeArrangement, type ChangeArg } from "./arrange.js";
import { FLOOR, FLOOR_STYLE, FLOOR_OVERRIDE, FloorError, buildFloor, parseFloor, resolveFloor, round, type FloorInput, type FloorMade } from "./floor-frame.js";
import { fitsRect, unique, type Point, type Rect } from "./floor-plan.js";
import { offerPreview, previewing } from "../gateway/preview.js";
type Model = Extract<Item, { kind: "model" }>;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const fail = (s: string): never => { throw new FloorError(s); };
const latest = (turn: TurnInfo, ref: string): Model => {
  const old = workshopModel(turn, ref);
  return recentItems(500).find((m): m is Model => m.kind === "model" && m.title === old.title && !!m.payload.arrangement && mayUseItem(turn, m)) ?? old;
};
/** Fill the enclosed region of a union of wall footprints; open notches remain outside (L/T/U). */
export function outlineOfWalls(rects: Rect[]): Point[] {
  const xs = unique(rects.flatMap(q => [q[0], q[2]])), ys = unique(rects.flatMap(q => [q[1], q[3]]));
  const nx = xs.length - 1, ny = ys.length - 1, cells = new Set<string>(), outside = new Set<string>();
  const key = (i: number, j: number) => `${i}:${j}`;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) if (rects.some(r => r[0] <= xs[i] && r[2] >= xs[i + 1] && r[1] <= ys[j] && r[3] >= ys[j + 1])) cells.add(key(i, j));
  const queue: Point[] = [];
  for (let i = 0; i < nx; i++) queue.push([i, 0], [i, ny - 1]);
  for (let j = 0; j < ny; j++) queue.push([0, j], [nx - 1, j]);
  for (let n = 0; n < queue.length; n++) {
    const [i, j] = queue[n], k = key(i, j);
    if (i < 0 || j < 0 || i >= nx || j >= ny || cells.has(k) || outside.has(k)) continue;
    outside.add(k); queue.push([i - 1, j], [i + 1, j], [i, j - 1], [i, j + 1]);
  }
  let enclosed = false;
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) if (!outside.has(key(i, j)) && !cells.has(key(i, j))) { enclosed = true; cells.add(key(i, j)); }
  if (!enclosed) return fail("The walls enclose no floor region; give an explicit floor outline or close the wall loop.");
  const edges = new Map<string, { a: Point; b: Point }>();
  const pk = (p: Point) => p.join(":");
  const edge = (a: Point, b: Point) => { if (edges.has(pk(a))) fail("The wall footprints touch only at a corner; give a closed outside outline instead."); edges.set(pk(a), { a, b }); };
  for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) if (cells.has(key(i, j))) {
    const a: Point = [xs[i], ys[j]], b: Point = [xs[i + 1], ys[j]], c: Point = [xs[i + 1], ys[j + 1]], d: Point = [xs[i], ys[j + 1]];
    if (!cells.has(key(i, j - 1))) edge(a, b);
    if (!cells.has(key(i + 1, j))) edge(b, c);
    if (!cells.has(key(i, j + 1))) edge(c, d);
    if (!cells.has(key(i - 1, j))) edge(d, a);
  }
  const start = [...edges.values()][0]; if (!start) return fail("The arrangement has no wall outline; give a closed outline instead.");
  const path: Point[] = [], used = new Set<string>(); let e = start;
  do { const k = pk(e.a); if (used.has(k)) fail("The wall outline branches; give a simple outside polygon instead."); used.add(k); path.push(e.a); const next = edges.get(pk(e.b)); if (!next) return fail("The wall outline is open; give a closed outside polygon instead."); e = next; } while (e !== start);
  if (used.size !== edges.size) fail("The walls form separate outlines; give a separate floor for each outline.");
  return path.filter((b, i) => { const a = path[(i + path.length - 1) % path.length], c = path[(i + 1) % path.length]; return Math.abs((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0])) > 0.001; });
}
export function floorSiteOf(turn: TurnInfo, ref: string, explicit?: FloorInput["outline"], at?: Point) {
  const arr = latest(turn, ref), A = arr.payload.arrangement;
  if (!A) return fail("The floor needs an arrangement of wall frames; give that arrangement or an outline in millimetres.");
  const boxes: Rect[] = [], walls: string[] = [], bottoms: number[] = [], grounds: number[] = [];
  let floors = 0;
  for (const pc of A.pieces) {
    const m = getItem(pc.item);
    if (m?.kind === "model" && m.payload.made_by?.recipe === FLOOR_RECIPE) {
      if (++floors > 1) return fail("The arrangement already holds more than one floor; give separate arrangements for the floors.");
      const site = m.payload.made_by.params.site as FloorInput["site"]; if (site) grounds.push(site.wall_bottom); continue;
    }
    if (!m || m.kind !== "model" || m.payload.made_by?.recipe !== WALL_RECIPE) return fail("This arrangement contains a piece other than walls or a floor; give an arrangement of wall frames only.");
    const w = resolveWall(parseWall(m.payload.made_by.params));
    if (w.missing.length || w.refused.length) return fail("A wall has incomplete saved values; give wall frames with their full saved values.");
    const place = arr.payload.parts.find(p => p.id === pc.parts[0])?.place;
    if (!place || Math.abs(place.turn / 90 - Math.round(place.turn / 90)) > 1e-6) return fail("A wall is turned away from the plan axes; give walls at right angles to those axes.");
    const R = rotation([0, 0, place.turn]), corners = [[0, 0], [w.r.w.length, 0], [w.r.w.length, w.r.D], [0, w.r.D]].map(([x, y]) => [round(place.at[0] + R[0] * x + R[1] * y), round(place.at[1] + R[3] * x + R[4] * y)]);
    boxes.push([Math.min(...corners.map(q => q[0])), Math.min(...corners.map(q => q[1])), Math.max(...corners.map(q => q[0])), Math.max(...corners.map(q => q[1]))]);
    walls.push(pc.name); bottoms.push(place.at[2]);
  }
  if (!boxes.length || Math.max(...bottoms) - Math.min(...bottoms) > 0.1) return fail("The walls have no common underside level; give wall frames with one floor level.");
  const ox = at?.[0] ?? Math.min(...boxes.map(b => b[0])), oy = at?.[1] ?? Math.min(...boxes.map(b => b[1]));
  const local = boxes.map(b => [round(b[0] - ox), round(b[1] - oy), round(b[2] - ox), round(b[3] - oy)] as Rect);
  const points: Point[] = explicit ? "points" in explicit ? explicit.points : [[0, 0], [explicit.length, 0], [explicit.length, explicit.width], [0, explicit.width]] : outlineOfWalls(local);
  if (local.some(b => !fitsRect(points, b))) return fail("The stated floor outline leaves a wall outside it; give an outline reaching the walls' outside faces.");
  // With no explicit polygon, verify the outer loop is closed by walls: no gap is silently spanned.
  if (!explicit) for (let n = 0; n < points.length; n++) {
    const a = points[n], b = points[(n + 1) % points.length], horizontal = a[1] === b[1];
    const lo = Math.min(a[horizontal ? 0 : 1], b[horizontal ? 0 : 1]), hi = Math.max(a[horizontal ? 0 : 1], b[horizontal ? 0 : 1]);
    const spans = local.filter(r => horizontal ? r[1] <= a[1] && r[3] >= a[1] : r[0] <= a[0] && r[2] >= a[0]).map(r => horizontal ? [r[0], r[2]] : [r[1], r[3]]).sort((x, y) => x[0] - y[0]);
    let reached = lo; for (const s of spans) if (s[0] <= reached + 0.1 && s[1] > reached) reached = s[1];
    if (reached < hi - 0.1) return fail("The outside wall outline has a gap; give a closed outline or an explicit floor outline.");
  }
  return { outline: { points }, at: [ox, oy] as Point, wall_bottom_mm: bottoms[0], site: { item: arr.id, arrangement: arr.title, walls, wall_bottom: grounds[0] ?? bottoms[0], level: A.base ? "ground" as const : "stump_top" as const } };
}
function savedStyle(name: string) {
  const raw = getSetting(`wall_style:${name.toLowerCase()}`);
  if (!raw) return fail(`There is no framing style named ${name}; give a saved style or the floor sizes directly.`);
  const s = JSON.parse(raw) as { name: string; from?: string; floor?: unknown };
  const parsed = FLOOR_STYLE.safeParse(s.floor ?? {});
  if (!parsed.success) return fail(`The floor values in style ${name} are invalid; give valid floor member values.`);
  return { name: s.name, ...(s.from ? { from: s.from } : {}), floor: parsed.data };
}
function prepare(turn: TurnInfo, raw: Record<string, unknown>): FloorInput {
  const { checked: _c, confirmed: _yes, on, style, ...rest } = raw;
  const out = { ...rest };
  if (typeof style === "string" && style.trim()) out.style = savedStyle(style.trim());
  else if (style !== undefined) out.style = style;
  if (text(on)) {
    if (out.at !== undefined) return fail("The wall arrangement supplies the floor's plan position; leave at out when giving on.");
    const site = floorSiteOf(turn, text(on), out.outline as FloorInput["outline"]);
    const existing = latest(turn, site.site.item).payload.arrangement!.pieces.find(pc => { const m = getItem(pc.item); return m?.kind === "model" && m.payload.made_by?.recipe === FLOOR_RECIPE; });
    if (existing && existing.name.toLowerCase() !== text(out.tag).toLowerCase()) return fail("This arrangement already has a floor with another tag; change that floor or give its tag to replace it.");
    Object.assign(out, { outline: site.outline, at: site.at, site: site.site });
  }
  return parseFloor(out);
}
export const FLOOR_CHANGES = ["set", "override", "drop_override", "style", "walls"] as const;
const changeSchema = z.object({ action: z.enum(FLOOR_CHANGES), floor: FLOOR.partial().optional(), override: FLOOR_OVERRIDE.optional(), number: z.number().optional(), style: z.string().optional(), on: z.string().optional() }).strict();
export function floorChanges(turn: TurnInfo, old: Model, changes: unknown): FloorInput {
  if (old.payload.made_by?.recipe !== FLOOR_RECIPE) return fail("That model was not made by make_floor_frame; give a floor made by this maker.");
  const result = z.array(changeSchema).min(1).max(60).safeParse(changes);
  if (!result.success) return fail("The floor changes need set, override, drop_override, style or walls with their values; give a list of those changes.");
  const w = structuredClone(parseFloor(old.payload.made_by.params)) as Record<string, unknown>;
  for (const c of result.data) {
    if (c.action === "set") {
      if (!c.floor || !Object.keys(c.floor).length || Object.keys(c.floor).some(k => ["tag", "site", "style", "overrides"].includes(k))) return fail("Set needs floor values while tag, site, style and overrides keep their own actions; give the floor values to change.");
      for (const [k, v] of Object.entries(c.floor)) {
        if (k === "wall_lines" && Array.isArray(v)) {
          const previous = (w.wall_lines ?? []) as NonNullable<FloorInput["wall_lines"]>;
          w.wall_lines = c.floor.wall_lines!.map(line => {
            const saved = previous.find(old => old.at === line.at && old.action === line.action && old.side === line.side);
            return saved?.creation === undefined || line.creation !== undefined ? line : { ...line, creation: saved.creation };
          });
          continue;
        }
        const switchesFlooring = k === "flooring" && v && typeof v === "object" && "kind" in v && w.flooring && typeof w.flooring === "object" && "kind" in w.flooring && v.kind !== w.flooring.kind;
        w[k] = k !== "outline" && !switchesFlooring && v && typeof v === "object" && !Array.isArray(v) && w[k] && typeof w[k] === "object" && !Array.isArray(w[k]) ? { ...(w[k] as object), ...v } : v;
      }
    } else if (c.action === "override") { if (!c.override) return fail("Override has no member change; give do and its member or add position."); w.overrides = [...((w.overrides ?? []) as unknown[]), c.override]; }
    else if (c.action === "drop_override") {
      const list = (w.overrides ?? []) as unknown[];
      if (!Number.isInteger(c.number) || c.number! < 1 || c.number! > list.length) return fail("That override number is absent; give a number from the floor's overrides list.");
      list.splice(c.number! - 1, 1); if (!list.length) delete w.overrides;
    } else if (c.action === "style") { if (text(c.style)) w.style = savedStyle(text(c.style)); else delete w.style; }
    else {
      const site = w.site as FloorInput["site"];
      const ref = text(c.on) || site?.arrangement; if (!ref) return fail("This floor has no wall arrangement; give on with an arrangement of walls.");
      const current = floorSiteOf(turn, ref);
      Object.assign(w, { outline: current.outline, at: current.at, site: current.site });
    }
  }
  const input = parseFloor(w);
  if (input.site) {
    const current = floorSiteOf(turn, input.site.arrangement, input.outline, input.at);
    input.site = { ...input.site, item: current.site.item, walls: current.site.walls };
  }
  return input;
}
function canonical(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => JSON.stringify(k) + ":" + canonical(x)).join(",") + "}";
  return JSON.stringify(v);
}
const digest = (v: unknown) => createHash("sha256").update(canonical(v)).digest("hex");
export const FLOOR_COLUMNS = ["Floor", "What", "Understood", "From"];
export function floorRows(raw: unknown) {
  const r = resolveFloor(parseFloor(raw));
  const made = r.missing.length ? undefined : buildFloor(r), w = r.input;
  const names: Record<string, string> = { supports: "Stumps", bearers: "Bearers", joists: "Joists", rim: "Rim", end_joists: "End joists", blocking: "Blocking", flooring: "Flooring", size: "size", spacing: "centres", set_out_from: "set-out end", stock_length: "stock length", lines: "centre lines", first: "first centre line", last: "last centre line", rows: "row centres", ends: "ends", floor_height: "Floor top above ground", bearer_direction: "Bearer direction", at: "Outline corner", material: "Shown material", height: "height", thickness: "thickness", joints: "end joint lines", edge: "long edges", width: "width", length: "length", points: "corners", outline: "Outline", kind: "kind", side_framing: "side framing" };
  const valueWords = (v: unknown): string => v === false ? "none" : v === true ? "yes" : Array.isArray(v) ? v.map(x => x && typeof x === "object" ? `(${valueWords(x)})` : valueWords(x)).join(", ") : v && typeof v === "object" ? Object.entries(v).filter(([k]) => k !== "creation").map(([k, x]) => `${names[k] ?? k} ${valueWords(x)}`).join("; ") : String(v).replaceAll("_", " ");
  const rows = Object.entries(r.from).filter(([k]) => !k.startsWith("style.") && !k.startsWith("site.") && !["title", "tag", "from"].includes(k)).map(([k, v]) => [w.tag, k.split(".").filter(k => k !== "grid").map(k => names[k] ?? k.replaceAll("_", " ")).join(" "), valueWords(k.split(".").reduce<unknown>((a, key) => a && typeof a === "object" ? (a as Record<string, unknown>)[key] : undefined, w)), v]);
  for (const label of r.missing) rows.push([w.tag, label, "?", "missing"]);
  if (w.site) rows.unshift([w.tag, "Outline", `Outside wall faces of ${w.site.arrangement}; walls will be placed on the finished floor; their original underside marks ${w.site.level === "ground" ? "ground at the base top" : "stump top"}`, "wall models and arrangement positions"]);
  if (made) rows.push([w.tag, "Layout", `${made.facts.stump_grid.count} stumps; ${made.facts.parts} solid members; depth ${made.facts.heights_mm.overall_depth}; flooring ${made.geom.flooring?.count ?? 0} counted pieces`, "worked out from the stated values"]);
  if (made && (w.openings?.length || w.overrides?.length)) rows.push([w.tag, "Override scope", made.facts.override_scope, "floor override contract"]);
  if (made && made.geom.members.some(m => m.overhangs_mm.some(x => x < 0))) rows.push([w.tag, "Support stations", made.facts.support_note, "measured contact faces and centres"]);
  if (made) for (const omission of made.facts.omitted) rows.push([w.tag, "Omitted", omission, "worked out from the stated values"]);
  return { rows, missing: r.missing, made, input: r.original };
}
/** The digest is kept beside the table in settings, so a restart still requires the same checked values. */
export function checkFloor(turn: TurnInfo, a: Record<string, unknown>) {
  try {
    const old = text(a.item) || a.changes !== undefined ? workshopModel(turn, text(a.item) || undefined) : undefined;
    const input = old ? floorChanges(turn, old, a.changes) : prepare(turn, a), got = floorRows(input);
    const note = got.missing.length ? `Needs ${got.missing.join(", ")}; ask for all of these at once.` : "Nothing is built until you say yes.";
    const shown = showTable(turn, { title: `Floor ${input.tag} to check`, columns: FLOOR_COLUMNS, rows: got.rows, note, source: "Floor frame to check", quiet: !!got.made && previewing(turn, old) });
    if (!got.missing.length && turn.persist) setSetting(`floor_check:${shown.item.id}`, digest({ input, old: old?.id ?? "" }));
    // (a checked change to a floor he has open in the project space is drawn there before anything is saved)
    if (old && got.made) offerPreview(turn, { old, payload: got.made.payload, tool: "change_floor_frame", how: `change_floor_frame with the same item and changes, checked ${shown.item.id} and confirmed true` });
    return { shown: shown.item.title, item: shown.item.id, rows: got.rows, ...(got.missing.length ? { missing: got.missing, ask: "Ask for everything missing in one question." } : {}), ...(got.made ? { facts: got.made.facts } : {}), next: got.missing.length ? "Supply those values and check again." : "Wait for his yes, then give checked (this table item) and confirmed true with exactly these values." };
  } catch (e) { const refused = e instanceof Error ? e.message : String(e); return { refused, next: "Correct this and check the floor again." }; }
}
function confirm(turn: TurnInfo, a: Record<string, unknown>, input: FloorInput, old?: Model) {
  const checked = getItem(text(a.checked));
  if (a.confirmed !== true || !checked || !mayUseItem(turn, checked) || checked.kind !== "table" || checked.source !== "Floor frame to check" || getSetting(`floor_check:${checked.id}`) !== digest({ input, old: old?.id ?? "" })) fail("The floor has no matching confirmed check; run check_floor with these values and wait for his yes.");
}
function checkedBuild(input: FloorInput) { return buildFloor(resolveFloor(input)); }
function placeFloor(turn: TurnInfo, made: FloorMade, item: Model, old?: Model) {
  const site = made.input.site; if (!site) return undefined;
  const arr = latest(turn, site.arrangement), A = arr.payload.arrangement!;
  const current = floorSiteOf(turn, arr.id, made.input.outline, made.input.at);
  const exists = A.pieces.find(p => old ? p.item === old.id || p.title === old.title : p.name.toLowerCase() === made.input.tag.toLowerCase());
  if (exists && getItem(exists.item)?.kind === "model" && (getItem(exists.item) as Model).payload.made_by?.recipe !== FLOOR_RECIPE) return fail("The floor tag is already used by another piece; give the floor a different tag.");
  if (A.pieces.length + (exists ? 0 : 1) > MAX_PIECES || arr.payload.parts.length - (exists?.parts.length ?? 0) + made.payload.parts.length > MAX_ARRANGED_PARTS) return fail("The arrangement would exceed its piece or part limit; give a smaller arrangement.");
  const box = buildModel(item.payload).bbox, height = made.facts.heights_mm.floor_top, ground = site.wall_bottom - (site.level === "stump_top" ? made.facts.heights_mm.stump_top : 0);
  // A wall-only arrangement rises by frame depth. With a base, its top remains ground,
  // so the walls rise by the full ground-to-floor height and the stumps sit on that base.
  const changes: ChangeArg[] = [];
  for (const name of site.walls) {
    const pc = A.pieces.find(p => p.name === name); if (!pc) return fail("A checked wall piece is absent; read the walls and check again.");
    if (pc.line) changes.push({ action: "move", piece: name, line: { ...pc.line, from: [pc.line.from[0], pc.line.from[1], ground + height] } });
    else changes.push({ action: "move", piece: name, at: [pc.at[0], pc.at[1], ground + height], turn: pc.turn });
  }
  changes.push(exists ? { action: "swap", piece: exists.name, item: item.id } : { action: "add", name: made.input.tag, item: item.id, at: [box.min[0], box.min[1], ground + box.min[2]], turn: 0 });
  if (exists) changes.push({ action: "move", piece: exists.name, at: [box.min[0], box.min[1], ground + box.min[2]], turn: 0 });
  const placed = changeArrangement(turn, { item: arr.id, changes });
  return { item: placed.item, arrangement: placed.shown, piece: exists?.name ?? made.input.tag, ground_mm: round(ground), stump_top_mm: round(ground + made.facts.heights_mm.stump_top), walls_on_floor_top_mm: round(ground + height), walls_raised_mm: round(ground + height - current.wall_bottom_mm), note: "Walls were placed on the floor top; walls_raised_mm is their movement from the current underside, negative for a lowering; the original placement reference and plan lines were kept.", ...(placed.overlaps ? { overlaps: placed.overlaps } : {}) };
}
function present(turn: TurnInfo, a: Record<string, unknown>, input: FloorInput, old?: Model) {
  confirm(turn, a, input, old);
  const made = checkedBuild(input);
  if (made.input.site) floorSiteOf(turn, made.input.site.arrangement, made.input.outline, made.input.at);
  const shown = showModel(turn, { title: old?.title ?? input.title ?? `Floor ${input.tag}`, payload: made.payload, ...(old ? { replaces: old.id } : {}) }, old ? "change_floor_frame" : "make_floor_frame");
  if ("error" in shown) return fail(shown.error);
  let arrangement: ReturnType<typeof placeFloor> | { error: string };
  try { arrangement = placeFloor(turn, made, shown.item, old); } catch (e) { arrangement = { error: `${e instanceof Error ? e.message : String(e)} The floor is saved on its own.` }; }
  return { shown: shown.item.title, item: shown.item.id, facts: made.facts, ...(old ? { changed: changedParts(old.payload.parts, made.payload.parts) } : {}), ...(arrangement ? { arrangement } : {}), check: "Read the supplied facts without doing sums; spans require span tables or an engineer; flooring is counted separately." };
}
export function makeFloor(turn: TurnInfo, a: Record<string, unknown>) { return present(turn, a, prepare(turn, a)); }
export function changeFloor(turn: TurnInfo, a: Record<string, unknown>) { const old = workshopModel(turn, text(a.item) || undefined); return present(turn, a, floorChanges(turn, old, a.changes), old); }
const yes = { checked: z.string().optional(), confirmed: z.boolean().optional() };
const shape = { ...FLOOR.omit({ site: true, style: true }).shape, style: z.union([z.string(), FLOOR.shape.style.unwrap()]).optional(), on: z.string().optional().describe("Arrangement of wall frames; its outside faces supply the outline unless an explicit outline is given"), ...yes };
const attempt = async (run: () => unknown) => { try { return { content: [{ type: "text" as const, text: JSON.stringify(run()) }] }; } catch (e) { return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : "The floor could not be made." }) }] }; } };
export const floorTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool("check_floor", "Lay out a floor for the owner to confirm: rectangle or right-angled polygon, explicit sizes, stump grid, bearer lines and stock joins, joist centres and set-out end, optional perimeter, blocking, trimmed openings and counted flooring; return a table with sources, all missing values in one list and measured facts, saving no model; for a change give item and changes instead of a new floor; wait for his yes. A common joist closer than its own thickness to an end or trimming joist, or one he placed, is left out and the next ones may move a little to share the space (one under a flooring joint or wall line never moves): say what the Omitted rows list.", { ...Object.fromEntries(Object.entries(shape).map(([k, v]) => [k, v.optional()])), item: z.string().optional(), changes: z.array(changeSchema).optional() }, async a => attempt(() => checkFloor(ctx.turn, a))),
  tool("make_floor_frame", "Build the floor exactly as check_floor understood it, only after the owner's yes: repeat the floor values and give checked (table item) and confirmed true; all sizes are millimetres; u runs along bearers, v across, grid lines are centres, ends outline explicitly requests square cuts at the outline; stumps without a section are marked points; floor_height is ground to finished top; sheets and boards are counted layouts, separate from model cut lists; report facts exactly and never judge spans; tell him each joist facts.omitted says was left out or moved; on walls adds one floor piece and places the walls on its top.", shape, async a => attempt(() => makeFloor(ctx.turn, a))),
  tool("change_floor_frame", "Rebuild a floor from its saved parameters after check_floor with item and changes and the owner's yes; set merges named groups, replaces outline and replaces flooring when its kind changes; override move/double/remove/add changes a common joist (one he moves, doubles or adds stays where he put it, from its stated centre, and is never left out or moved to share a space), drop_override removes a number from facts.overrides, and facts.wall_lines reports wall actions separately; style takes a saved style, walls reads the arrangement again; overrides remain and any that no longer fit are reported; give checked and confirmed true; attached edits must still contain every current wall footprint before saving, then the floor is swapped and walls placed on its new top.", { item: z.string().optional(), changes: z.array(changeSchema), ...yes }, async a => attempt(() => changeFloor(ctx.turn, a))),
];
