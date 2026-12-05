// The ceiling table, confirmed model and parameter changes; no shared registration here.
import { createHash } from "node:crypto";
import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item, ModelPart } from "../shared/protocol.js";
import { buildModel } from "../shared/model3d/build.js";
import { boxesOverlap, rotation } from "../shared/model3d/math.js";
import { intersect, volumeOf } from "../shared/model3d/csg.js";
import { getItem } from "../store/items.js";
import { getSetting } from "../store/proactive.js";
import { CEILING_RECIPE, ROOF_RECIPE, WALL_RECIPE, MAX_ARRANGED_PARTS, MAX_PIECES } from "../store/model.js";
import { showModel } from "../brain/modelTools.js";
import { showTable } from "../brain/showTools.js";
import { changedParts } from "./wall-tools.js";
import { changeArrangement } from "./arrange.js";
import { workshopModel } from "./tools.js";
import { CEILING, CEILING_OVERRIDE, CeilingError, makeCeilingFrame, parseCeiling, resolveCeiling, type CeilingMade, type CeilingSite } from "./ceiling-frame.js";
import { axisOf, inside, outlineOfPlates, rounded, type P2, type Rect, type WallLine } from "./ceiling-plan.js";
import { offerPreview, previewing } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
const text = (v: unknown) => typeof v === "string" ? v.trim() : "";
const fail = (s: string): never => { throw new CeilingError(s); };
export const CEILING_COLUMNS = ["Ceiling", "What", "Understood", "From"];

/** Read placed top-plate solids, rather than the dimensions of an arrangement's box. */
export function ceilingSiteOf(turn: TurnInfo, ref: string): CeilingSite {
  const arr = workshopModel(turn, ref), set = arr.payload.arrangement;
  if (!set) fail(`"${arr.title}" is not an arrangement of walls; give an arrangement or the plain outline and plate height instead.`);
  const frame = set!.pieces.find(pc => {
    const item = getItem(pc.item); return item?.kind === "model" && item.payload.made_by?.recipe === WALL_RECIPE;
  });
  if (!frame) fail(`"${arr.title}" has no made wall frames; make its walls first or give plain numbers instead.`);
  const first = arr.payload.parts.find(p => p.id === frame!.parts[0])?.place;
  if (!first) fail(`"${arr.title}" has no placed wall plates; give a fresh arrangement instead.`);
  const turnBy = first!.turn, phi = turnBy * Math.PI / 180;
  // Use a zero origin: inverse rotation keeps every placed plate's actual plan location.
  const local = ([x, y]: P2): P2 => [rounded(x * Math.cos(phi) + y * Math.sin(phi)), rounded(-x * Math.sin(phi) + y * Math.cos(phi))];
  const info: (Rect & { tag: string; z: number; line: WallLine })[] = [];
  for (const pc of set!.pieces) {
    const source = getItem(pc.item);
    if (source?.kind !== "model" || source.payload.made_by?.recipe !== WALL_RECIPE) continue;
    const angle = ((pc.turn - turnBy) % 90 + 90) % 90;
    if (angle > 1e-6 && 90 - angle > 1e-6) fail(`"${arr.title}" has walls that are not square to each other; give a right-angled wall arrangement instead.`);
    const plates = source.payload.parts.flatMap((p, i) => p.name === "Top plate" ? [arr.payload.parts.find(q => q.id === pc.parts[i])] : []).filter((p): p is NonNullable<typeof p> => !!p);
    if (!plates.length) fail(`${pc.name} has no saved top plates; refresh that wall before making a ceiling.`);
    const built = buildModel({ parts: plates });
    const pts = built.parts.flatMap(p => p.polys.flatMap(f => f.v.map(v => local([v[0], v[1]]))));
    const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0])), y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
    const R = rotation([0, 0, pc.turn - turnBy]), ax = Math.abs(R[0]) > 0.5 ? "x" : "y";
    const width = ax === "x" ? y1 - y0 : x1 - x0;
    const line: WallLine = { tag: pc.name, from: ax === "x" ? [x0, (y0 + y1) / 2] : [(x0 + x1) / 2, y0], to: ax === "x" ? [x1, (y0 + y1) / 2] : [(x0 + x1) / 2, y1], width: rounded(width) };
    info.push({ x0, x1, y0, y1, tag: pc.name, z: rounded(built.bbox.max[2]), line });
  }
  if (info.some(w => Math.abs(w.z - info[0].z) > 0.01)) fail(`"${arr.title}" has plate tops at different heights; give walls with level plate tops for a flat ceiling instead.`);
  let outline: P2[];
  try { outline = outlineOfPlates(info); } catch (e) { return fail(e instanceof Error ? e.message : "The plates do not enclose one room; give a closed wall outline instead."); }
  const walls: WallLine[] = [], internal_walls: WallLine[] = [];
  const xs = [...new Set([...info.flatMap(p => [p.x0, p.x1]), ...outline.map(p => p[0])])].sort((a, b) => a - b);
  const ys = [...new Set([...info.flatMap(p => [p.y0, p.y1]), ...outline.map(p => p[1])])].sort((a, b) => a - b);
  const air = (p: P2) => inside(p, outline) && !info.some(r => p[0] > r.x0 && p[0] < r.x1 && p[1] > r.y0 && p[1] < r.y1);
  for (const w of info) {
    const axis = axisOf(w.line.from, w.line.to)!, k = axis === "x" ? 0 : 1;
    const lo = w.line.from[k], hi = w.line.to[k];
    const faces = axis === "x" ? [w.y0, w.y1] : [w.x0, w.x1];
    const along = k === 0 ? xs : ys, across = k === 0 ? ys : xs;
    const stops = [lo, ...along.filter(n => n > lo && n < hi), hi];
    // Sample the adjacent cells, including perpendicular plates at inside corners.
    const below = across.filter(n => n < faces[0]).at(-1) ?? faces[0] - 1;
    const above = across.find(n => n > faces[1]) ?? faces[1] + 1;
    const probes = [(below + faces[0]) / 2, (above + faces[1]) / 2];
    let previous: { internal: boolean; line: WallLine } | undefined;
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1], b = stops[i], mid = (a + b) / 2;
      const internal = probes.every(c => air(k === 0 ? [mid, c] : [c, mid]));
      if (previous?.internal === internal) { previous.line.to[k] = b; continue; }
      const from: P2 = [...w.line.from], to: P2 = [...w.line.to]; from[k] = a; to[k] = b;
      const line = { ...w.line, from, to };
      (internal ? internal_walls : walls).push(line); previous = { internal, line };
    }
  }
  return { item: arr.id, arrangement: arr.title, origin: [0, 0], turn: turnBy, outline, plate_height: info[0].z, walls, internal_walls };
}

function roofJoists(turn: TurnInfo, site: CeilingSite): string[] {
  const arr = workshopModel(turn, site.item), A = arr.payload.arrangement;
  return (A?.pieces ?? []).flatMap(pc => {
    const m = getItem(pc.item);
    if (m?.kind !== "model" || m.payload.made_by?.recipe !== ROOF_RECIPE) return [];
    return pc.parts.some(id => arr.payload.parts.find(p => p.id === id)?.name === "Ceiling joist") ? [pc.name] : [];
  });
}
function currentHost(turn: TurnInfo, site: CeilingSite) {
  try { return workshopModel(turn, site.arrangement); }
  catch { return workshopModel(turn, site.item); }
}
function styleByName(name: string) {
  const saved = getSetting(`wall_style:${name.toLowerCase()}`);
  if (!saved) fail(`There is no saved framing style "${name}"; give the ceiling sizes or a saved style name instead.`);
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(saved!); } catch { return fail(`The style "${name}" cannot be read; give its ceiling sizes again instead.`); }
  // Read only the proposed ceiling group; the existing wall-style writer is intentionally unchanged.
  return { name: raw.name, ...(raw.from ? { from: raw.from } : {}), ...(raw.ceiling ? { ceiling: raw.ceiling } : {}) };
}
function prepare(turn: TurnInfo, raw: Record<string, unknown>): Record<string, unknown> {
  const { on, style, check_item: _check, confirmed: _yes, item: _item, changes: _changes, ...rest } = raw;
  const out = { ...rest };
  if (text(style)) out.style = styleByName(text(style));
  else if (style !== undefined) out.style = style;
  if (text(on)) out.site = ceilingSiteOf(turn, text(on));
  if (out.site) {
    const saved = out.site as CeilingSite, host = currentHost(turn, saved);
    const current = ceilingSiteOf(turn, host.id);
    const geometry = (s: CeilingSite) => JSON.stringify([s.origin, s.turn, s.outline, s.plate_height, s.walls, s.internal_walls]);
    if (geometry(saved) !== geometry(current)) fail("The saved wall plates have changed; check a walls change to read the arrangement again instead.");
    out.site = current;
    const conflicts = roofJoists(turn, current);
    if (conflicts.length) fail(`The roof pieces ${conflicts.join(", ")} already have ceiling joists; say which set to keep, and if keeping the full ceiling use change_roof_frame with ceiling_joists false and refresh those roofs first.`);
  }
  return out;
}

export const CEILING_CHANGES = ["set", "override", "drop_override", "walls", "style"] as const;
export function ceilingChanges(turn: TurnInfo, old: Model, changes: unknown): Record<string, unknown> {
  if (old.payload.made_by?.recipe !== CEILING_RECIPE) fail(`"${old.title}" was not made by make_ceiling_frame; give a ceiling made by that tool instead.`);
  const raw = JSON.parse(JSON.stringify(old.payload.made_by!.params)) as Record<string, unknown>;
  if (!Array.isArray(changes) || !changes.length) fail("Give the ceiling changes as set, override, drop_override, walls or style instead of an empty list.");
  for (const c of changes as Record<string, unknown>[]) {
    if (c.action === "set") {
      const values = c.ceiling;
      if (!values || typeof values !== "object" || Array.isArray(values) || !Object.keys(values).length) fail("A set needs ceiling values to change; give its named values instead.");
      for (const [k, v] of Object.entries(values!)) {
        if (["site", "style", "overrides", "tag"].includes(k)) fail(`Use the named change for ${k}; set takes ceiling dimensions and members instead.`);
        if (v === null) { delete raw[k]; continue; }
        const was = raw[k];
        raw[k] = v && typeof v === "object" && !Array.isArray(v) && was && typeof was === "object" && !Array.isArray(was) ? { ...was, ...v } : v;
      }
    } else if (c.action === "override") raw.overrides = [...(raw.overrides as unknown[] ?? []), c.override];
    else if (c.action === "drop_override") {
      const list = raw.overrides as unknown[] ?? [], n = Number(c.number);
      if (!Number.isInteger(n) || n < 1 || n > list.length) fail(`There are ${list.length} member changes; give a change number from 1 to ${list.length} instead.`);
      list.splice(n - 1, 1); if (list.length) raw.overrides = list; else delete raw.overrides;
    } else if (c.action === "walls") {
      const oldSite = raw.site as CeilingSite | undefined;
      const ref = text(c.on) || oldSite?.arrangement;
      if (!ref) fail("The ceiling has no saved wall arrangement; give on with the arrangement name instead.");
      raw.site = ceilingSiteOf(turn, ref!);
      for (const k of ["outline", "plate_height", "plate_width", "internal_walls"]) delete raw[k];
    } else if (c.action === "style") {
      if (text(c.style)) raw.style = styleByName(text(c.style)); else delete raw.style;
    } else fail(`"${String(c.action)}" is not a ceiling change; give set, override, drop_override, walls or style instead.`);
  }
  return prepare(turn, raw);
}
function planned(turn: TurnInfo, a: Record<string, unknown>) {
  const old = text(a.item) ? workshopModel(turn, text(a.item)) : undefined;
  if (a.changes !== undefined && !old) fail("Checking a change needs item, the saved ceiling; give its item or exact name instead.");
  const input = old ? ceilingChanges(turn, old, a.changes) : prepare(turn, a);
  return { input, old };
}
const signature = (input: Record<string, unknown>, old?: Model) => createHash("sha256").update(JSON.stringify({ input: parseCeiling(input), old: old?.id })).digest("hex");
const checks = new Map<string, { hash: string; owner: string }>();
const owner = (turn: TurnInfo) => JSON.stringify([turn.bot ?? "", turn.origin]);

export function ceilingRows(raw: Record<string, unknown>) {
  const w = parseCeiling(raw), r = resolveCeiling(w), rows: string[][] = [];
  const row = (what: string, understood: unknown, source: string) => {
    const value = typeof understood === "string" ? understood : JSON.stringify(understood);
    for (let i = 0; i < Math.max(1, value.length); i += 480) rows.push([w.tag, i ? `${what} continued` : what, value.slice(i, i + 480), source]);
  };
  row("Outline", r.poly.length ? r.poly : "?", r.from.outline ?? "missing");
  row("Underside of joists", r.height || "?", r.from.plates ?? "missing");
  for (const plate of [...r.walls, ...r.internal]) row(`Plate ${plate.tag}`, plate, w.site ? r.from.plates : r.from.plate_width ?? "missing");
  for (const [key, v] of Object.entries(r.joists)) row(`Joists ${key}`, v, r.from[`joists.${key}`]);
  for (const k of ["size", "spacing"]) if (!(k in r.joists)) row(`Joists ${k}`, "?", "missing");
  if (r.battens) for (const [key, v] of Object.entries(r.battens)) row(`Battens ${key}`, v, r.from[`battens.${key}`]);
  for (const k of ["hanging_beams", "strutting_beams", "counter_beams", "openings", "overrides"] as const) for (const v of w[k] ?? []) row(k.replaceAll("_", " "), v, w.from ? `given (${w.from})` : "given");
  row("Conventions", "Square end cuts; no overhang; edge joists flush; common centres from the set-out edge; battens stop at plate faces and clear holes; opening clear_height is above the joist underside and is required when a beam crosses the hole; a common joist closer than its own thickness to an edge or trimming joist is left out; pine display material unless stated", "maker conventions");
  let made: CeilingMade | undefined, refused: string | undefined;
  if (!r.missing.length) {
    const result = makeCeilingFrame(w);
    if ("error" in result) refused = result.error;
    else {
      made = result;
      for (const room of made.facts.rooms) row(room.tag, `Joists along ${room.direction}: ${room.why}`, r.from["joists.direction"]);
      for (const length of made.facts.lengths) row("Lengths and counts", length, "laid out");
      const spanGroups = new Map<string, number>();
      for (const s of made.facts.joist_spans) { const k = JSON.stringify({ supports: s.supports, spans_mm: s.spans_mm }); spanGroups.set(k, (spanGroups.get(k) ?? 0) + 1); }
      for (const [s, count] of spanGroups) row("Joist spans", `${count} members: ${s}`, "support centre lines");
      for (const s of made.facts.beam_spans) row("Beam spans", s, "wall centre lines below the beams");
      const joinGroups = new Map<string, number>();
      for (const j of made.facts.joins) { const k = JSON.stringify({ wall: j.wall, kind: j.kind, at_mm: j.at_mm, length_mm: j.length_mm }); joinGroups.set(k, (joinGroups.get(k) ?? 0) + 1); }
      for (const [j, count] of joinGroups) row("Joins", `${count} joins: ${j}`, "laid out over internal walls");
      for (const s of made.facts.omitted) row("Omitted", s, "worked out from the stated values");
      if (made.facts.batten_family) row("Counted battens", made.facts.batten_family.note, "part limit");
    }
  }
  if (rows.length > 200) refused = "The ceiling needs more than 200 check rows; give smaller ceilings to confirm separately instead.";
  return { rows, missing: r.missing, refused, made };
}

export function checkCeiling(turn: TurnInfo, a: Record<string, unknown>) {
  let rows: string[][] = [], missing: string[] = [], refused: string | undefined, hash: string | undefined;
  let change: { old: Model; made: CeilingMade } | undefined;
  try {
    const plan = planned(turn, a), got = ceilingRows(plan.input);
    ({ rows, missing, refused } = got);
    if (!missing.length && !refused) { preflight(turn, got.made!, plan.old); hash = signature(plan.input, plan.old); if (plan.old) change = { old: plan.old, made: got.made! }; }
  } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  const { item } = showTable(turn, { title: text(a.title) ? `${text(a.title)}: ceiling to check` : "Ceiling to check", columns: CEILING_COLUMNS, rows: rows.length ? rows : [[text(a.tag) || "Ceiling", "Not ready", refused ?? "?", ""]], note: refused ?? (missing.length ? `Give ${missing.join(", ")} together.` : "Nothing is saved as a model until you say yes."), source: "Ceiling frame to check", quiet: !!hash && previewing(turn, change?.old) });
  if (hash) { if (checks.size >= 100) checks.delete(checks.keys().next().value!); checks.set(item.id, { hash, owner: owner(turn) }); }
  // (a checked change to a ceiling he has open in the project space is drawn there before anything is saved)
  if (hash && change) offerPreview(turn, { old: change.old, payload: change.made.payload, tool: "change_ceiling_frame", how: `change_ceiling_frame with the same item and changes, check_item ${item.id} and confirmed true` });
  return { shown: item.title, item: item.id, ...(missing.length ? { missing, ask: "Ask for all missing values together in one question." } : {}), ...(refused ? { refused } : {}), next: hash ? "Wait for his yes, then give this item as check_item with confirmed true and the same values to make_ceiling_frame or change_ceiling_frame." : "Resolve these values, then check_ceiling again." };
}
function approval(turn: TurnInfo, a: Record<string, unknown>, input: Record<string, unknown>, old?: Model) {
  const got = checks.get(text(a.check_item));
  if (a.confirmed !== true || !got || got.owner !== owner(turn) || got.hash !== signature(input, old)) fail("The ceiling has no confirmed check for these values; run check_ceiling and wait for his yes, then give check_item and confirmed true instead.");
}
function preflight(turn: TurnInfo, made: CeilingMade, old?: Model) {
  const site = made.geom.r.input.site; if (!site) return;
  const arr = currentHost(turn, site), A = arr.payload.arrangement!;
  const pc = A.pieces.find(p => p.name.toLowerCase() === made.geom.r.input.tag.toLowerCase());
  if (pc) {
    const source = getItem(pc.item);
    if (source?.kind !== "model" || source.payload.made_by?.recipe !== CEILING_RECIPE || (old && pc.title !== old.title)) fail(`${pc.name} is already another piece; give the ceiling a different tag instead.`);
    if (!old) fail(`${pc.name} is already a ceiling; use change_ceiling_frame with that ceiling's item to replace it explicitly instead.`);
  } else if (A.pieces.length >= MAX_PIECES) fail(`The arrangement already has ${MAX_PIECES} pieces; give a smaller arrangement instead.`);
  if (arr.payload.parts.length - (pc?.parts.length ?? 0) + made.payload.parts.length > MAX_ARRANGED_PARTS) fail(`The ceiling would take the arrangement above ${MAX_ARRANGED_PARTS} parts; give smaller arrangements instead.`);
  // Compare finished, placed solids, including counted battens. A replacement
  // may occupy its own former space; every other host piece still occupies it.
  const omitted = new Set(pc?.parts ?? []);
  const host = buildModel({ parts: arr.payload.parts.filter(p => !omitted.has(p.id)) });
  const phi = site.turn * Math.PI / 180;
  const counted: ModelPart[] = made.geom.batten_family.map(m => ({
    id: m.id, name: m.name, material: "plain", grain: m.axis,
    stock: { type: "box", size: [m.x1 - m.x0, m.y1 - m.y0, m.z1 - m.z0] },
    at: [site.origin[0] + Math.cos(phi) * m.x0 - Math.sin(phi) * m.y0, site.origin[1] + Math.sin(phi) * m.x0 + Math.cos(phi) * m.y0, m.z0], rot: [0, 0, site.turn],
  }));
  const fresh = buildModel({ parts: [...made.payload.parts, ...counted] });
  for (const a of fresh.parts) for (const b of host.parts) {
    if (!boxesOverlap(a.bbox, b.bbox) || volumeOf(intersect(a.polys, b.polys)) <= 1e-6) continue;
    const piece = A.pieces.find(p => p.parts.includes(b.id));
    const source = piece ? getItem(piece.item) : undefined;
    const kind = source?.kind === "model" && source.payload.made_by?.recipe === WALL_RECIPE ? "wall" : source?.kind === "model" && source.payload.made_by?.recipe === CEILING_RECIPE ? "ceiling" : "piece";
    fail(`${made.geom.r.input.tag}: ${a.id} overlaps ${kind} ${piece?.name ?? b.id} (${b.name}); change the stated placement or detail, or explicitly change the existing ceiling instead.`);
  }
}
/** Explicit placement works with the unchanged arrangement code, which normalises each source box. */
function onWalls(turn: TurnInfo, made: CeilingMade, item: Model) {
  const site = made.geom.r.input.site;
  if (!site) return undefined;
  const arr = currentHost(turn, site), tag = made.geom.r.input.tag;
  const pc = arr.payload.arrangement!.pieces.find(p => p.name.toLowerCase() === tag.toLowerCase());
  const b = buildModel(item.payload).bbox;
  const at = b.min;
  const changes = pc ? [{ action: "swap", piece: pc.name, item: item.id }, { action: "move", piece: pc.name, at, turn: 0 }] : [{ action: "add", name: tag, item: item.id, at, turn: 0 }];
  return changeArrangement(turn, { item: arr.id, changes });
}
function save(turn: TurnInfo, a: Record<string, unknown>, input: Record<string, unknown>, old?: Model) {
  approval(turn, a, input, old);
  const made = makeCeilingFrame(input); if ("error" in made) return fail(made.error);
  preflight(turn, made, old);
  const shown = showModel(turn, { title: old?.title ?? (text(a.title) || `Ceiling ${made.geom.r.input.tag}`), payload: made.payload, ...(old ? { replaces: old.id } : {}) }, old ? "change_ceiling_frame" : "make_ceiling_frame");
  if ("error" in shown) return fail(shown.error);
  const on = onWalls(turn, made, shown.item);
  checks.delete(text(a.check_item));
  return { shown: shown.item.title, item: shown.item.id, facts: made.facts, ...made.facts, ...(old ? { changed: changedParts(old.payload.parts, made.payload.parts) } : {}), ...(on ? { on_the_walls: on } : {}), check: "Read counts, cut lengths and spans from facts without further sums; spans carry no capacity judgement." };
}
export const makeCeiling = (turn: TurnInfo, a: Record<string, unknown>) => save(turn, a, prepare(turn, a));
export function changeCeiling(turn: TurnInfo, a: Record<string, unknown>) {
  const old = workshopModel(turn, text(a.item) || undefined);
  return save(turn, a, ceilingChanges(turn, old, a.changes), old);
}
const attempt = async (run: () => unknown) => {
  try { return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] }; }
  catch (e) { return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }) }] }; }
};
const base = { ...CEILING.omit({ site: true, style: true, overrides: true }).shape, on: z.string().optional().describe("Wall arrangement item or exact name; omit the plain outline and plates"), style: z.union([z.string(), CEILING.shape.style]).optional() };
const changes = z.array(z.object({ action: z.enum(CEILING_CHANGES), ceiling: CEILING.partial().optional(), override: CEILING_OVERRIDE.optional(), number: z.number().optional(), on: z.string().optional(), style: z.string().optional() }).strict()).min(1).max(60);
const yes = { check_item: z.string().describe("The successful check_ceiling table item for exactly these values"), confirmed: z.boolean().describe("True only after the owner said yes to that table") };
export const ceilingTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool("check_ceiling", "Lay out a flat stick ceiling for the owner's confirmation, as a table with sources and every missing value together; only the table is saved. Give a new ceiling's values or item and changes to check a change. Joists run the short way of each room unless directed. No size, centres, plate height or lap length is guessed. A common joist closer than its own thickness to an edge or trimming joist, or one he placed, is left out and the next ones may move a little to share the space: say what the Omitted rows list. Wait for his yes before making or changing the model.", { ...Object.fromEntries(Object.entries(base).map(([k, v]) => [k, v.optional()])), item: z.string().optional(), changes: changes.optional() }, async a => attempt(() => checkCeiling(ctx.turn, a))),
  tool("make_ceiling_frame", "Build one confirmed flat ceiling from plain rectangle or right-angled polygon and plate height/width/internal wall lines, or on an arrangement's real top plates. All sizes are mm. Joists at given centres; joins over internal walls, with stated lap length or butt; hanging beams above joists, optional stated rectangular bought or timber ties; stated strutting/counter beams; openings with stated trimmers and trimming joists; stated battens below. Beam from/to are centre lines with square ends. Facts give cut lengths, running centres, support spans, joins, underside height and metres; read them without sums or capacity judgements; tell him each joist facts.omitted says was left out or moved. No overhang. Attached members must leave existing wall and other placed solids clear; an existing ceiling is replaced only through change_ceiling_frame. A roof already containing joists blocks a second set until the owner chooses and that roof is changed. Counted battens beyond the part limit are separate facts, outside the unchanged solid-only cut list.", { ...base, ...yes }, async a => attempt(() => makeCeiling(ctx.turn, a))),
  tool("change_ceiling_frame", "Rebuild a confirmed ceiling from saved parameters: set dimensions or member groups, walls to read the plates again, style, override or drop_override by number. Joist run overrides move across the set-out by mm, double beside a run, remove it or add at a plan centre in a named room. Use the visible joist-piece id or the run id; either targets the entire run, including lap pieces and opening tails. A run he moves, doubles or adds stays where he put it and is never left out or moved to share a space. Kept overrides run again and a failed one is reported. Check item and changes with check_ceiling first, wait for yes, then send the same changes. An attached ceiling is swapped and explicitly placed back on its walls.", { item: z.string().optional(), changes, ...yes }, async a => attempt(() => changeCeiling(ctx.turn, a))),
];
