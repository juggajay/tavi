// Roof frames for the bots: the table he confirms before anything is built (check_roof), making a roof
// (make_roof_frame) on the walls of an arrangement, where it then goes in as one more piece, or from plain numbers, and
// changing one by talking (change_roof_frame), which makes it again from what made_by keeps. The roof part of a framing
// style is saved with save_wall_style (roof), so a job's walls and roof share one style. The maker is roof-frame.ts.
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { getItem, recentItems } from "../store/items.js";
import { ROOF_RECIPE, WALL_RECIPE } from "../store/model.js";
import { mayUseItem } from "../hq/ownership.js";
import { rotation } from "../shared/model3d/math.js";
import { showModel } from "../brain/modelTools.js";
import { showTable } from "../brain/showTools.js";
import { HIPS, type HipSite, type RoofInput, type RoofMade, type RoofOverride, type RoofSite, RoofError, buildRoof, hipSite, makeRoofFrame, parseRoof, resolveRoof, roofKind } from "./roof-frame.js";
import { ROOF_MEMBERS_TOOL } from "./roof-input.js";
import { eaveWords, edgesOnWalls, heightWords } from "./roof-hips.js";
import { hipSiteOf } from "./roof-walls.js";
import { parseWall, resolveWall } from "./wall-frame.js";
import { changedParts, getStyle, noStyle } from "./wall-tools.js";
import { changeArrangement } from "./arrange.js";
import { workshopModel } from "./tools.js";
import { checkedOnly } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
type P2 = [number, number];
const r1 = (v: number) => Math.round(v * 10) / 10;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const words = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : (xs[0] ?? ""));
const dot = (a: P2, b: P2) => a[0] * b[0] + a[1] * b[1];
const isHip = (kind: unknown) => /^(hip|hip-and-valley)$/.test(text(kind).toLowerCase());
/** The walls it bears on: a gable names its eave walls, a skillion its low and high; a hip roof bears on them all round
 *  (around names them in order where the set has others; edges gives a wall's own eave, gable or Dutch gable). */
export type WallsArg = { eaves?: unknown; low?: unknown; high?: unknown; around?: unknown; edges?: unknown };

/* ---------------- the walls it bears on, read from an arrangement ---------------- */

/**
 * The roof's site from the walls in an arrangement: each wall piece's saved wall values and where the piece sits, so
 * its top plates' places and heights are the walls' own. A gable bears on two walls facing each other (eaves, the first
 * at the front), a skillion on a low and a high one; walls square to them at the ends are its end walls. The outline
 * must be a rectangle: two eave walls that don't line up end to end need hips or valleys.
 */
export function siteOf(turn: TurnInfo, ref: string, walls: WallsArg | undefined, kind: string, tag: string): RoofSite {
  const k = roofKind(tag, kind);
  if (k === "hip" || k === "hip-and-valley") throw new RoofError(`${tag}: give the hip roof as an outline polygon and one plate height.`);
  let arr: Model;
  try {
    arr = workshopModel(turn, ref);
  } catch (e) {
    throw new RoofError(`${tag}: ${/exact name/.test(e instanceof Error ? e.message : "") ? `there's no saved arrangement "${ref}"; give its item or exact name.` : e instanceof Error ? e.message : String(e)}`);
  }
  const A = arr.payload.arrangement;
  if (!A) throw new RoofError(`${tag}: "${arr.title}" isn't an arrangement of walls. Give the arrangement the walls are in, or the roof's outline and plate height as numbers.`);
  const info = A.pieces.flatMap((pc) => {
    const it = getItem(pc.item);
    if (!it || it.kind !== "model" || it.payload.made_by?.recipe !== WALL_RECIPE) return [];
    let res: ReturnType<typeof resolveWall>;
    try {
      res = resolveWall(parseWall(it.payload.made_by.params));
    } catch {
      return [];
    }
    if (res.missing.length || res.refused.length) return [];
    const r = res.r, place = arr.payload.parts.find((p) => p.id === pc.parts[0])?.place;
    if (!place) return [];
    const R = rotation([0, 0, place.turn]);
    const toPlan = (x: number, y: number): P2 => [place.at[0] + R[0] * x + R[1] * y, place.at[1] + R[3] * x + R[4] * y];
    const o = toPlan(0, 0), e = toPlan(1, 0);
    return [{ name: pc.name, D: r.D, z: place.at[2] + r.w.height, dir: [e[0] - o[0], e[1] - o[1]] as P2, corners: [toPlan(0, 0), toPlan(r.w.length, 0), toPlan(r.w.length, r.D), toPlan(0, r.D)], plates: r.top }];
  });
  if (!info.length) throw new RoofError(`${tag}: "${arr.title}" has no wall frames made by make_wall_frame to bear on.`);
  const names = words(info.map((w) => w.name));
  const find = (v: unknown, what: string) => {
    const nm = text(v);
    if (!nm) throw new RoofError(`${tag}: say which wall ${what}, by its piece name (${names}).`);
    const w = info.find((x) => x.name.toLowerCase() === nm.toLowerCase());
    if (!w) throw new RoofError(`${tag}: there's no wall "${nm}" in ${arr.title}; its walls are ${names}.`);
    return w;
  };
  const gable = kind.trim().toLowerCase() === "gable";
  const eaves = Array.isArray(walls?.eaves) ? walls!.eaves : [];
  if (gable && eaves.length !== 2) throw new RoofError(`${tag}: say which two walls the eaves bear on, as eaves: [front, back] by their piece names (${names}).`);
  const front = gable ? find(eaves[0], "the front eave bears on") : find(walls?.low, "is the low side");
  const back = gable ? find(eaves[1], "the back eave bears on") : find(walls?.high, "is the high side");
  if (front === back) throw new RoofError(`${tag}: its two sides bear on two different walls.`);
  const l = Math.hypot(...front.dir);
  let dir: P2 = [front.dir[0] / l, front.dir[1] / l];
  if (Math.abs(front.dir[0] * back.dir[1] - front.dir[1] * back.dir[0]) / (l * Math.hypot(...back.dir)) > 1e-6) throw new RoofError(`${tag}: ${front.name} and ${back.name} aren't parallel; ${HIPS}.`);
  const span = (w: (typeof info)[number], ax: P2): [number, number] => [Math.min(...w.corners.map((c) => dot(c, ax))), Math.max(...w.corners.map((c) => dot(c, ax)))];
  let nn: P2 = [-dir[1], dir[0]];
  if (span(back, nn)[0] < span(front, nn)[0]) ((dir = [-dir[0], -dir[1]]), (nn = [-dir[1], dir[0]]));
  const fN = span(front, nn), bN = span(back, nn);
  if (fN[1] > bN[0] + 0.5) throw new RoofError(`${tag}: ${front.name} and ${back.name} overlap across the roof.`);
  const nmin = fN[0], nmax = bN[1];
  // the end walls: square to the eaves, between them
  const ends = info.filter((w) => w !== front && w !== back && Math.abs(dot(w.dir, dir)) / Math.hypot(...w.dir) < 1e-6 && span(w, nn)[0] >= nmin - 2 && span(w, nn)[1] <= nmax + 2);
  const along = [front, back, ...ends].map((w) => span(w, dir));
  const x0 = Math.min(...along.map((a) => a[0])), x1 = Math.max(...along.map((a) => a[1]));
  const endAt = (at: "start" | "end") => ends.find((w) => (at === "start" ? Math.abs(span(w, dir)[0] - x0) < 2 : Math.abs(span(w, dir)[1] - x1) < 2));
  const startW = endAt("start"), endW = endAt("end");
  for (const w of [front, back]) {
    const a = span(w, dir);
    const slackS = (startW ? span(startW, dir)[1] - span(startW, dir)[0] : 0) + 2, slackE = (endW ? span(endW, dir)[1] - span(endW, dir)[0] : 0) + 2;
    if (a[0] - x0 > slackS || x1 - a[1] > slackE) throw new RoofError(`${tag}: ${front.name} and ${back.name} don't line up end to end, so the roof's outline isn't a rectangle; ${HIPS}.`);
  }
  const origin: P2 = [dir[0] * x0 + nn[0] * nmin, dir[1] * x0 + nn[1] * nmin];
  const side = (w: (typeof info)[number]) => ({ wall: w.name, z: r3(w.z), width: r3(w.D), plates: { count: w.plates.count, thickness: w.plates.thickness } });
  return {
    arrangement: arr.title,
    item: arr.id,
    origin: [r3(origin[0]), r3(origin[1])],
    dir,
    length: r3(x1 - x0),
    width: r3(nmax - nmin),
    front: side(front),
    back: side(back),
    ends: ([["start", startW], ["end", endW]] as const).flatMap(([at, w]) => (w ? [{ at, wall: w.name, z: r3(w.z), x0: r3(span(w, dir)[0] - x0), x1: r3(span(w, dir)[1] - x0), y0: r3(span(w, nn)[0] - nmin), y1: r3(span(w, nn)[1] - nmin) }] : [])),
  };
}

/** The roof a tool was given: its style (by name) put in as it's saved now, and its site read from the arrangement. */
function prepare(turn: TurnInfo, raw: Record<string, unknown>): Record<string, unknown> {
  const { on, walls, style, ...rest } = raw;
  const tag = text(rest.tag) || "The roof";
  const out: Record<string, unknown> = { ...rest };
  const name = text(style);
  if (style && typeof style === "object") out.style = style;
  else if (name) {
    const s = getStyle(name);
    if (!s) throw new RoofError(`${tag}: ${noStyle(name)}`);
    out.style = { name: s.name, ...(s.from ? { from: s.from } : {}), ...(s.roof ? { roof: s.roof } : {}) };
  }
  if (text(on)) out.site = isHip(rest.kind) ? hipSiteOf(turn, text(on), walls as WallsArg | undefined, tag) : siteOf(turn, text(on), walls as WallsArg | undefined, text(rest.kind), tag);
  else if (walls) throw new RoofError(`${tag}: walls are named in an arrangement; give on (the arrangement's item or exact name) too.`);
  return out;
}

/* ---------------- the table he confirms first ---------------- */

export const ROOF_COLUMNS = ["Roof", "What", "Understood", "From"];

/** A hip roof on walls: each edge as read from them (its walls, where it runs, its length and plate, what it is), and
 *  the walls inside the outline or not named in around. No apostrophe in these lines (scripts/public/tools.mjs). */
function wallRows(tag: string, s: HipSite): string[][] {
  const edges = edgesOnWalls(tag, s), n = s.points.length, said = Object.keys(s.walls?.edges ?? {}).map((k) => k.toLowerCase());
  const plan = (p: P2) => `(${r1(s.origin[0] + s.dir[0] * p[0] - s.dir[1] * p[1])}, ${r1(s.origin[1] + s.dir[1] * p[0] + s.dir[0] * p[1])})`;
  const rows = s.sides.map((x, i) => {
    const a = s.points[i], b = s.points[(i + 1) % n], e = edges[i];
    const what = e.kind === "gable" ? "a gable end" : `an eave${e.overhang === undefined ? "" : e.overhang ? ` of ${e.overhang}, its own` : " with no overhang"}${e.dutch_gable ? ", its hip end finished in a Dutch gable" : ""}`;
    const given = x.walls.filter((nm) => said.includes(nm.toLowerCase()));
    return [tag, `Edge ${i + 1}`, `${words(x.walls)}: ${r1(Math.hypot(b[0] - a[0], b[1] - a[1]))} long, ${plan(a)} to ${plan(b)}, plate ${x.z} (${x.width} wide); ${what}`, `walls ${s.arrangement}${given.length ? `; ${words(given)} as given` : ""}`];
  });
  if (s.inside.length) rows.push([tag, "Inside walls", `${words(s.inside)}: inside the outline, so no edge bears on ${s.inside.length > 1 ? "them" : "it"}`, `walls ${s.arrangement}`]);
  if (s.others?.length) rows.push([tag, "Walls not read", `${words(s.others)}: not named in around`, "given"]);
  return rows;
}

/** The roof's rows for the table: what will be built and where each value came from, and what's still missing. */
export function roofRows(raw: Record<string, unknown>): { rows: string[][]; missing: string[]; refused?: string; tag: string } {
  const tag = text(raw.tag) || "?";
  let w: RoofInput;
  let res: ReturnType<typeof resolveRoof>;
  try {
    w = parseRoof(raw);
    res = resolveRoof(w);
  } catch (e) {
    return { rows: [], missing: [], refused: e instanceof Error ? e.message : String(e), tag };
  }
  const { r, missing } = res;
  let made: RoofMade | null = null,
    refused: string | undefined;
  if (!missing.length)
    try {
      made = buildRoof(r);
    } catch (e) {
      refused = e instanceof Error ? e.message : String(e);
    }
  const f = made?.facts;
  if (r.kind === "hip" || r.kind === "hip-and-valley") {
    // (each edge its own plate height where they differ: by edge, and what is needed where two heights meet)
    const plates = r.plates && r.skeleton ? `each edge its own, the top of its wall's plate: ${heightWords(r.skeleton.edges, r.plates)}; ${r.front.w} wide; each plane rises from its own wall's plate` : `${r.front.z} high, ${r.front.w} wide`;
    // (on walls: the outline as read from them, edge by edge, and the walls inside it)
    const site = hipSite(w);
    const roofWords = site ? `${r.kind}, on the walls of ${site.arrangement}: its outline is their outside, ${site.sides.length} edges at ${r.plates ? "different plate heights" : "one plate height"}` : `${r.kind}, outline polygon at ${r.plates ? "different plate heights" : "one plate height"}`;
    // (an edge at a pitch of its own: each pitch with its edges)
    const ownPitch = new Map<number, number[]>();
    (r.skeleton?.edges ?? []).forEach((e, i) => { if (e.kind === "eave") ownPitch.set(e.pitch ?? r.pitch, [...(ownPitch.get(e.pitch ?? r.pitch) ?? []), i + 1]); });
    const pitchWords = ownPitch.size > 1 ? [...ownPitch].sort((a, b) => a[0] - b[0]).map(([q, xs]) => (xs.length > 1 ? "edges " + xs.slice(0, -1).join(", ") + " and " + xs.at(-1) : "edge " + xs[0]) + ": " + q + " degrees").join("; ") + "; each plane rises at the pitch of its own wall, every eave at one height" : `${r.pitch} degrees`;
    const rows: string[][] = [[w.tag, "Roof", roofWords, r.from.outline ?? "given"], ...(site ? wallRows(w.tag, site) : []), [w.tag, "Pitch", missing.includes("the pitch") ? "?" : pitchWords, ownPitch.size > 1 ? "given, by edge" : "given"], [w.tag, "Plates", plates, site ? r.from.plates : r.plates ? "given, by edge" : "given"]];
    for (const said of f?.plate_heights?.where ?? []) rows.push([w.tag, "Where plate heights meet", said, "worked out"]);
    // (each edge's own eave where they differ, from the outside of its wall frame)
    const edges = r.skeleton?.edges ?? [], own = r.eaves ?? [];
    const differ = new Set(edges.flatMap((e, i) => (e.kind === "eave" ? [own[i] ?? r.eave] : []))).size > 1;
    rows.push([w.tag, "Overhangs", missing.some(m => m.startsWith("the eave overhang")) ? "?" : differ ? `each edge its own, level from the outside of its wall frame: ${eaveWords(edges, own)}; tails ${r.tail} where there is an eave` : `${r.eave ? `${r.eave} level from the outside of the wall frames` : "none"}${r.eave ? `; tails ${r.tail}` : ""}`, differ ? "given, by edge" : r.from.eave_overhang ?? "given"]);
    // (each hip end finished in a Dutch gable: its sizes, what frames it, what isn't modelled)
    for (const g of r.dutch ?? []) {
      const d = f?.dutch_gables?.find(q => q.edge === g.edge + 1), size = g.trimmer ?? [r.rafters.D, r.rafters.t], sized = size[0] > 0 ? ` ${size[0]} x ${size[1]}` : "";
      const how = g.given === "width" ? "given, by its width" : g.given === "setback" ? "given, by its setback" : "given, by its barge length";
      rows.push([w.tag, "Dutch gable", `edge ${g.edge + 1}: ${r1(g.width)} wide, its face ${r1(g.d)} in from that wall's outside (the end spans ${r1(g.S)})${d ? `, ${r1(d.height_mm)} high, barges ${r1(d.barge_mm)} foot to ridge; gable rafters ${words(d.gable_rafters)} on its line, plate to ridge; the hips stop at its feet; waling plate ${d.waling_plate}${sized} along its foot, the hip end's crown and ${d.jack_rafters.length - 1} jack rafters landing on it` : `; a waling plate${sized} along its foot`}; gable studs not modelled, no barge overhang`, how]);
    }
    for (const key of ["rafters", "ridge", "hip", "valley"] as const) {
      const member = key === "rafters" ? r.rafters : r[key];
      if (member?.D) rows.push([w.tag, key, `${member.D} x ${member.t}${key === "rafters" ? ` at ${r.rafters.S} centres` : ""}`, r.from[key === "rafters" ? "rafter_size" : key] ?? "given"]);
    }
    // (a fascia on the plumb tails, mitred at the corners; battens in rows cut on the hips and valleys, as on a gable)
    // (no apostrophe in these lines: the public tool list reads this file as plain text, scripts/public/tools.mjs)
    if (r.fascia || missing.some((m) => /^the fascia/.test(m))) {
      const fa = f?.fascias, square = fa?.boards.flatMap((b) => b.ends).filter((e) => /^(start|end): square/.test(e)).length ?? 0;
      rows.push([w.tag, "Fascia", r.fascia ? `${r.fascia.D} x ${r.fascia.t} on the plumb tails, its top level with the tops of the rafters${fa ? `: ${fa.boards.length} board${fa.boards.length > 1 ? "s" : ""}, ${fa.metres} m, mitred 45° in plan at the corners${square ? `, ${square} end${square > 1 ? "s" : ""} square where an eave ends` : ""}` : ""}` : "?", r.from.fascia ?? "given"]);
    }
    if (r.battens || missing.some((m) => /^the batten/.test(m))) rows.push([w.tag, "Battens", r.battens ? `${r.battens.w} x ${r.battens.t} at ${r.battens.S} up the slope${f?.battens ? `: ${f.battens.replace(/ of [\d.]+ x [\d.]+ battens at [\d.]+ centres up the slope/, "").replace(/; each row cut .*?: /, "; ")}` : ""}` : "?", r.from.battens ?? "given"]);
    // (collar ties beside the commons paired across each ridge; underpurlins under each plane, struts not modelled)
    if (r.ties || missing.some((m) => /^the collar ties|^which rafter pairs/.test(m))) {
      const ct = f?.collar_ties, apart = r.ties ? `every ${["", "", "second ", "third ", "fourth ", "fifth ", "sixth "][r.ties.every] ?? ""}pair` : "";
      rows.push([w.tag, "Collar ties", r.ties ? `${r.ties.D} x ${r.ties.t}, underside ${r.ties.h} above the plate${r.plates ? " (the higher plate where the two sides of a ridge differ)" : ""}, beside ${apart} of commons across each ridge${ct ? `: ${ct.ties.length} ties, ${ct.metres} m, each ${words([...new Set(ct.ties.map((x) => String(x.length_mm)))])} long point to long point` : f ? ": none fit" : ""}` : "?", r.from.collar_ties ?? "given"]);
    }
    if (r.purlins || missing.some((m) => /underpurlins/.test(m))) {
      const up = f?.underpurlins, at = r.purlins ? (r.purlins.at === "mid" ? (r.purlins.rows > 1 ? `${r.purlins.rows} rows dividing each plane run equally` : "half way up each plane run") : `${r.purlins.at} in from the outside of the walls`) : "";
      rows.push([w.tag, "Underpurlins", r.purlins ? `${r.purlins.D} x ${r.purlins.t} under the rafters, seated square to them, ${at}${up ? `: ${up.pieces.length} pieces, ${up.metres} m, mitred under the hips and valleys; struts not modelled` : f ? ": none fit" : ""}` : "?", r.from.underpurlins ?? "given"]);
    }
    if (f) {
      for (const [name, count] of Object.entries(f.members)) rows.push([w.tag, name, `${count} members`, "worked out"]);
      for (const line of f.skeleton?.lines ?? []) rows.push([w.tag, line.id, `${r1(line.length)} centre line to centre line on the plate set-out planes`, "worked out"]);
      for (const joint of w.ridge_junctions ?? []) rows.push([w.tag, "Ridge junction", `${joint.through} continues through; ${joint.incoming} butts its face`, "given"]);
      if (w.compound_cap_extension_mm !== undefined) rows.push([w.tag, "Compound ridge caps", `${w.compound_cap_extension_mm} mm past the set-out node at two-valley ends`, "given"]);
      rows.push([w.tag, "Cuts", "Finished long point to long point; cut stations along the top edge; dropped hips with the computed vertical drop; valley tops on the centre line", "worked out"]);
      for (const cut of f.cutting ?? []) if (cut.roof_plane_cuts?.length && cut.kind !== "beam") rows.push([w.tag, `${cut.id} roof plane cuts`, cut.roof_plane_cuts.map(c => `${c.end} cap trimmed to ${c.plane}; full face coordinates in cutting facts`).join("; "), "worked out"]);
      for (const cut of f.cutting ?? []) if ((cut.kind === "crown_rafter" || cut.kind === "valley") && cut.birdsmouth) {
        const bird = cut.birdsmouth;
        rows.push([w.tag, `${cut.id} plate seat`, `${bird.seat_faces_mm?.length ?? 0} finished seat polygons; ${bird.bearing_faces_mm?.length ?? 0} finite plate contact polygons; ${r1(bird.bearing_mm)} mm centre-line bearing; full face coordinates in cutting facts`, "worked out"]);
      }
      for (const omitted of f.left_out ?? []) rows.push([w.tag, "Left out", omitted, "worked out"]);
      const drops = [...new Set(f.cutting?.filter(c => c.kind === "hip").map(c => r1(c.drop_mm)))];
      if (drops.length) rows.push([w.tag, "Hip drop", `${drops.join(", ")} mm vertically, square top`, "worked out"]);
      rows.push([w.tag, "Parts", String(f.parts), "worked out"]);
    }
    if (site && r.assumed.length) rows.push([w.tag, "Assumed", r.assumed.join("; "), "assumed"]);
    if (missing.length) rows.push([w.tag, "Missing", words(missing), "missing"]);
    return { rows, missing, refused, tag: w.tag };
  }
  const src = (k: string) => (r.from[k] === "given" ? (w.from ? `given (${w.from})` : "given") : r.from[k]?.startsWith("style ") ? `${r.from[k]}${w.style?.from ? ` (${w.style.from})` : ""}` : (r.from[k] ?? "missing"));
  const has = (s: string) => missing.some((m) => m.includes(s));
  const q = (v: string | undefined, need: string) => (has(need) || v === undefined ? "?" : v);
  const per = Math.round(Math.tan((r.pitch * Math.PI) / 180) * 1000);
  const rows: string[][] = [];
  const row = (what: string, understood: string, from: string) => rows.push([w.tag, what, understood, from]);
  row("Roof", `${r.kind}, ${q(r.L ? `${r1(r.L)} along the eaves by ${r1(r.B)} across` : undefined, "outline")}, to the outside of the wall frames${r.on ? `, on the walls of ${r.on}` : ""}`, src("outline"));
  row("Pitch", has("pitch") ? "?" : `${r1(r.pitch)}° (${per} rise in 1000 run)${r.pitchFrom !== "given" ? `, from ${r.pitchFrom}` : ""}`, has("pitch") ? "missing" : r.pitchFrom === "given" ? (w.from ? `given (${w.from})` : "given") : "worked out");
  for (const pl of f?.planes ?? []) row(`Plane ${pl.plane}`, `bears on ${pl.bears_on}; run ${pl.run_mm}, rise ${pl.rise_mm}`, src("plates"));
  if (!f) row(r.kind === "gable" ? "Plates" : "Low and high plates", has("plate") ? "?" : `${r.front.wall ?? "front"} at ${r1(r.front.z)}${Number.isNaN(r.back.z) ? "" : `, ${r.back.wall ?? "back"} at ${r1(r.back.z)}`} (${r1(r.front.w)} wide)`, src("plates"));
  const commons = f?.rafters.find((x) => x.kind === "Common rafter"), endR = f?.rafters.find((x) => x.kind === "End rafter");
  const perSide = commons ? Math.round(commons.count / (r.kind === "gable" ? 2 : 1)) + (endR ? 2 : 0) : 0;
  row("Rafters", has("rafter") ? `${has("rafters' size") ? "?" : `${r1(r.rafters.D)} x ${r1(r.rafters.t)}`} at ${has("spacing") ? "?" : r1(r.rafters.S)} centres` : `${r1(r.rafters.D)} x ${r1(r.rafters.t)} at ${r1(r.rafters.S)} centres from the ${r.rafters.setOut}${f ? `: ${perSide} a side counting the end rafters (${(commons?.count ?? 0) + (endR?.count ?? 0)} in all), each ${commons?.overall_mm ?? endR?.overall_mm} long, long point to long point` : ""}`, `${src("rafter_size")}; set-out end ${src("set_out_from")}`);
  if (r.kind === "gable") row("Ridge", has("ridge") ? "?" : `${r1(r.ridge!.D)} x ${r1(r.ridge!.t)}${f ? `, ${f.ridge!.replace(/^[^,]+, /, "").replace(/ \(.*$/, "")}` : ""}`, src("ridge"));
  row("Overhangs", `${r.kind === "gable" ? "eaves" : "low side"} ${q(String(r1(r.eave)), "eave overhang")}${r.kind === "skillion" ? `, high side ${q(String(r1(r.high)), "high side's overhang")}` : ""}; tails ${q(r.tail, "tails are cut")}; ${r.kind === "gable" ? "gable ends" : "sides"} ${has("overhang at the") ? "?" : r.verge.o ? `${r1(r.verge.o)}${r.verge.fly ? `, fly rafters ${r1(r.verge.fly.D)} x ${r1(r.verge.fly.t)}` : ""}${r.verge.out ? `, outriggers ${r1(r.verge.out.D)} x ${r1(r.verge.out.t)} at ${r1(r.verge.out.S)}` : ""}` : "none"}`, `${src("eave_overhang")}; ends ${src("verge")}`);
  row("Birdsmouth", `seat ${r1(r.seat)}${f ? `; ${commons?.birdsmouth.replace(/^seat [\d.]+ wide \(level\), /, "") ?? ""}` : ""}`, src("seat"));
  const count = (name: string) => f?.members[name];
  if (r.joists || has("ceiling joists")) row("Ceiling joists", r.joists ? `${r1(r.joists.D)} x ${r1(r.joists.t)} ${r.joists.S ? `at ${r1(r.joists.S)}` : "beside every common rafter"}${count("Ceiling joist") ? ` (${count("Ceiling joist")})` : ""}` : "?", src("ceiling_joists"));
  if (r.ties || has("collar ties")) row("Collar ties", r.ties ? `${r1(r.ties.D)} x ${r1(r.ties.t)}, underside ${r1(r.ties.h)} above the plate, every ${r.ties.every === 1 ? "pair" : `${r.ties.every} pairs`}${count("Collar tie") ? ` (${count("Collar tie")})` : ""}` : "?", src("collar_ties"));
  if (r.studs || has("gable studs")) row("Gable studs", r.studs ? `${r1(r.studs.D)} x ${r1(r.studs.t)} at ${r1(r.studs.S)} from the ridge line${count("Gable stud") ? ` (${count("Gable stud")}, on ${words([...new Set(r.ends.map((e) => e.wall))])})` : ""}` : "?", src("gable_studs"));
  if (r.battens || has("batten")) row("Battens", r.battens ? `${r1(r.battens.w)} x ${r1(r.battens.t)} at ${r1(r.battens.S)} up the slope${count("Batten") ? ` (${count("Batten")} rows)` : f?.battens ? ` (${f.battens.replace(/:.*$/, "")})` : ""}` : "?", src("battens"));
  if (r.fascia || has("fascia")) row("Fascia", r.fascia ? `${r1(r.fascia.D)} x ${r1(r.fascia.t)} on the tails` : "?", src("fascia"));
  if (f) row("Heights", Object.entries(f.heights_mm).map(([k, v]) => `${k} ${v}`).join("; "), "worked out");
  if (r.assumed.length) row("Assumed", r.assumed.join("; "), "assumed");
  return { rows, missing, refused, tag: w.tag };
}

/** The table of the roof about to be built, on his screen, for his yes. Nothing is built or saved. */
export function checkRoof(turn: TurnInfo, a: Record<string, unknown>) {
  const tag = text(a.tag) || "The roof";
  let got: ReturnType<typeof roofRows>;
  try {
    got = roofRows(prepare(turn, a));
  } catch (e) {
    got = { rows: [], missing: [], refused: e instanceof Error ? e.message : String(e), tag };
  }
  const { rows, missing, refused } = got;
  const note = missing.length || refused ? `Not ready: ${[...(missing.length ? [`${got.tag} needs ${words(missing)}`] : []), ...(refused ? [refused] : [])].join(". ")}.`.replace(/\.\./g, ".").slice(0, 600) : "Nothing is built until you say yes.";
  const { item, cut } = showTable(turn, { title: text(a.title) ? `${text(a.title)}: roof to build` : `Roof ${got.tag} to build`, columns: ROOF_COLUMNS, rows: rows.length ? rows : [[got.tag, "Roof", "?", ""]], note, source: "Roof frame to check" });
  return {
    shown: item.title,
    item: item.id,
    ...(missing.length ? { missing, ask: "Ask him for all of these at once, in one question. Never fill one in yourself." } : {}),
    ...(refused ? { refused } : {}),
    ...(cut ? { cut } : {}),
    next: missing.length || refused ? "Sort these out, then check the roof again." : "Wait for his yes before make_roof_frame. If he changes something, check again.",
  };
}

/* ---------------- making it, and putting it on the walls ---------------- */

/** What the bot reads back about a roof: its facts, and the shape checks in a few words. */
function shownFacts(made: RoofMade, item: Model, checked: { clashes: { a: string; b: string; overlap_mm3: number; overlap_size_mm: number[] }[] }) {
  // (touching faces, a birdsmouth on a plate or an outrigger in its housing, aren't clashes)
  const clashes = checked.clashes.filter((c) => c.overlap_mm3 > 50 && Math.min(...c.overlap_size_mm) > 0.5);
  return {
    shown: item.title,
    item: item.id,
    ...made.facts,
    ...(clashes.length ? { clashes } : {}),
    check: clashes.length ? "Read the clashes before you speak." : made.geom.skeleton ? "No member overlaps were found. The cutting facts describe finished geometry and plate seats. Say the lengths, counts and angles from these facts, never from your own sums." : "No members overlap; every rafter sits on its plates. Say the lengths, counts and angles from these facts, never from your own sums.",
  };
}

/** Put the roof in the arrangement it was made on, as one more piece (or in place of its old self), where its walls are. */
function onWalls(turn: TurnInfo, site: RoofSite | HipSite, roof: Model, tag: string) {
  let arr: Model;
  try {
    arr = workshopModel(turn, site.item);
  } catch {
    try {
      arr = workshopModel(turn, site.arrangement);
    } catch {
      return { error: `${site.arrangement} isn't kept any more, so the roof is saved on its own.` };
    }
  }
  const has = arr.payload.arrangement?.pieces.find((p) => p.name.toLowerCase() === tag.toLowerCase());
  try {
    const r = changeArrangement(turn, { item: arr.id, changes: [has ? { action: "swap", piece: has.name, item: roof.id } : { action: "add", item: roof.id, name: tag }] });
    return { arrangement: r.shown, item: r.item, piece: tag, parts: r.parts, ...("overlaps" in r && r.overlaps ? { overlaps: r.overlaps } : {}), check: r.check };
  } catch (e) {
    return { error: `${e instanceof Error ? e.message : String(e)} The roof is saved on its own.` };
  }
}

export function makeRoof(turn: TurnInfo, a: Record<string, unknown>) {
  const input = prepare(turn, a);
  const made = makeRoofFrame(input);
  if ("error" in made) throw new RoofError(made.error);
  const title = text(a.title) || `Roof ${text(a.tag)}`;
  const shown = showModel(turn, { title, payload: made.payload }, "make_roof_frame");
  if ("error" in shown) throw new RoofError(shown.error);
  const site = made.geom.r.input.site;
  const arrangement = site ? onWalls(turn, site, shown.item, made.geom.r.input.tag) : undefined;
  return { ...shownFacts(made, shown.item, shown.facts), ...(arrangement ? { on_the_walls: arrangement } : {}) };
}

/** The model on screen or named, as a roof the maker made. */
function roofModel(turn: TurnInfo, ref?: string): Model & { payload: { made_by: { recipe: string; params: Record<string, unknown> } } } {
  const m = workshopModel(turn, ref);
  if (m.payload.made_by?.recipe !== ROOF_RECIPE) throw new RoofError(`"${m.title}" wasn't made by make_roof_frame, so it can't be changed as a roof. Make it with make_roof_frame first.`);
  return m as never;
}

export const ROOF_CHANGES = ["set", "override", "drop_override", "walls", "style"] as const;
type Change = { action?: unknown; roof?: Record<string, unknown>; override?: RoofOverride; number?: unknown; style?: unknown; on?: unknown; walls?: WallsArg };

/** Change a roof by talking: each change in order on what made_by keeps, then it is made again in the old one's place. */
export function changeRoof(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const { old, made } = remadeRoof(turn, a);
  const shown = showModel(turn, { title: old.title, payload: made.payload, replaces: old.id }, "change_roof_frame");
  if ("error" in shown) throw new RoofError(shown.error);
  const sets = recentItems(500).flatMap((i) => (i.kind === "model" && i.payload.arrangement && mayUseItem(turn, i) ? i.payload.arrangement.pieces.filter((p) => p.item === old.id || p.title.toLowerCase() === old.title.toLowerCase()).map((p) => ({ arrangement: i.title, item: i.id, piece: p.name })) : []));
  return {
    ...shownFacts(made, shown.item, shown.facts),
    changed: changedParts(old.payload.parts, made.payload.parts),
    ...(sets.length ? { in_arrangements: sets, arrangement_note: "Those arrangements still show the roof as it was. To bring this one in, use change_arrangement with refresh on that piece: it goes back on its walls where it belongs." } : {}),
  };
}
/** The same changes worked out and said, with nothing saved; drawn in his project space when he has the roof or its set open there. */
export function checkRoofChange(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const { old, made } = remadeRoof(turn, a);
  return checkedOnly(turn, { old, payload: made.payload, tool: "change_roof_frame", how: "change_roof_frame with the same item and changes, without check" }, { changed: changedParts(old.payload.parts, made.payload.parts) });
}
/** A roof with its changes applied in order and made again from what made_by keeps: nothing saved yet. */
function remadeRoof(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const old = roofModel(turn, a.item);
  const w = JSON.parse(JSON.stringify(old.payload.made_by.params)) as Record<string, unknown> & { overrides?: RoofOverride[]; site?: RoofSite | HipSite };
  if (!Array.isArray(a.changes) || !a.changes.length) throw new RoofError(`Say what to change: ${words([...ROOF_CHANGES])}.`);
  const tag = text(w.tag) || "The roof";
  for (const c of a.changes as Change[]) {
    const action = text(c?.action);
    if (action === "set") {
      const { style: _s, overrides: _o, site: _w, on: _on, walls: _walls, ...rest } = c.roof ?? {};
      if (!Object.keys(rest).length) throw new RoofError(`${tag}: set needs roof: the values to change, such as { pitch: 22.5 } or { rafters: { spacing: 450 } }.`);
      // a group's values given replace those of the same name in it; the rest of the group stays
      for (const [k, v] of Object.entries(rest)) {
        const was = w[k];
        w[k] = v && typeof v === "object" && !Array.isArray(v) && was && typeof was === "object" && !Array.isArray(was) ? { ...(was as object), ...(v as object) } : v;
        if (k === "outline" && v && typeof v === "object" && !Array.isArray(v)) {
          const given = v as Record<string, unknown>, outline = w[k] as Record<string, unknown>;
          if (Array.isArray(given.points)) { delete outline.length; delete outline.width; }
          else if (given.length !== undefined || given.width !== undefined) { delete outline.points; if (given.edges === undefined) delete outline.edges; }
        }
        if (v === null) delete w[k];
      }
    } else if (action === "walls") {
      const ref = text(c.on) || w.site?.arrangement;
      if (!ref) throw new RoofError(`${tag}: it wasn't made on an arrangement's walls; give on, the arrangement, and walls.`);
      if (isHip(w.kind)) {
        // (a hip roof reads its walls all round again; what he said by wall name stays unless given again)
        const was = w.site && "points" in w.site ? (w.site.walls ?? {}) : {};
        w.site = hipSiteOf(turn, ref, { ...was, ...(c.walls ?? {}) }, tag);
        delete w.plate_heights;
      } else {
        const s = w.site && "front" in w.site ? w.site : undefined;
        const names: WallsArg = c.walls ?? (s ? (text(w.kind).toLowerCase() === "gable" ? { eaves: [s.front.wall, s.back.wall] } : { low: s.front.wall, high: s.back.wall }) : {});
        w.site = siteOf(turn, ref, names, text(w.kind), tag);
      }
      for (const k of ["outline", "plate_height", "low_plate_height", "high_plate_height", "plate_width"]) delete w[k];
    } else if (action === "style") {
      const name = text(c.style);
      if (!name) delete w.style;
      else {
        const s = getStyle(name);
        if (!s) throw new RoofError(`${tag}: ${noStyle(name)}`);
        w.style = { name: s.name, ...(s.from ? { from: s.from } : {}), ...(s.roof ? { roof: s.roof } : {}) };
      }
    } else if (action === "override") {
      if (!c.override || typeof c.override !== "object") throw new RoofError(`${tag}: override needs { do, member, by, side, at or plane }.`);
      w.overrides = [...(w.overrides ?? []), c.override];
    } else if (action === "drop_override") {
      const n = Number(c.number), list = w.overrides ?? [];
      if (!Number.isInteger(n) || n < 1 || n > list.length) throw new RoofError(`${tag}: ${list.length ? `there are ${list.length} of your own changes; say which by its number, 1 to ${list.length}` : "it has none of your own changes to drop"}.`);
      list.splice(n - 1, 1);
    } else throw new RoofError(`"${action || "nothing"}" isn't a change. Use ${words([...ROOF_CHANGES])}.`);
  }
  if (!w.overrides?.length) delete w.overrides;
  const made = makeRoofFrame(w);
  if ("error" in made) throw new RoofError(made.error);
  return { old, made };
}

/* ---------------- the tools ---------------- */

const n = z.number();
const DUTCH_TOOL = z.object({ width: n.optional().describe("the gable's width across the end"), setback: n.optional().describe("or how far its face sits in from this wall's outside"), barge: n.optional().describe("or its barge length, foot to ridge along the rafter"), trimmer: z.object({ size: z.array(n) }).optional().describe("the waling plate's size if not the rafters'") }).describe("hip kinds, on a hip end's wall: finish that end in a Dutch gable (gablet); give one of width, setback or barge");
const roofShape = {
  tag: z.string().describe("The roof's tag, such as R1"),
  title: z.string().optional().describe("The saved model's name, unique to the job, such as 'Garden studio roof'; default 'Roof <tag>'"),
  kind: z.string().describe('"gable", "skillion", "hip" or "hip-and-valley"; without on, hip kinds take an outline polygon with eave and gable edges'),
  on: z.string().optional().describe("The arrangement of wall frames it sits on: its item or exact name. Then leave out the outline, plate heights and plate width: a gable or skillion names its walls in walls; a hip roof reads its outline, each edge's plate height and the plate width from the outside walls"),
  walls: z.object({ eaves: z.array(z.string()).optional().describe("gable: the two wall pieces the eaves bear on, [front, back]"), low: z.string().optional().describe("skillion: the low wall piece"), high: z.string().optional().describe("skillion: the high wall piece"), around: z.array(z.string()).optional().describe("hip kinds: the outside wall pieces in order round the building, only where the set has walls the roof is not on (default: every wall frame, internal ones left out)"), edges: z.record(z.string(), z.union([z.enum(["eave", "gable"]), z.object({ kind: z.enum(["eave", "gable"]).optional(), overhang: n.optional().describe("its own eave overhang; 0 for none"), dutch_gable: DUTCH_TOOL.optional() })])).optional().describe('hip kinds: an edge said by its wall piece, as an outline edge takes it: { "W3": { "overhang": 0 }, "W5": "gable", "W2": { "dutch_gable": { "width": 2500 } } }') }).optional(),
  outline: z.object({ length: n.optional().describe("rectangle length"), width: n.optional().describe("rectangle width"), points: z.array(z.array(n)).optional().describe("polygon corners in mm, either winding"), edges: z.array(z.union([z.enum(["eave", "gable"]), z.object({ kind: z.enum(["eave", "gable"]), pitch: n.optional().describe("hip kinds: this eave's own pitch over pitch; its plane rises at it"), plate_height: n.optional().describe("hip kinds: this wall's own plate top above the floor, over plate_height; its plane rises from it"), wall: z.string().optional(), overhang: n.optional().describe("this eave's own overhang over eave_overhang; 0 for none"), dutch_gable: DUTCH_TOOL.optional() })])).optional().describe("one entry per edge, from each point to the next; a gable has no rising plane"), at: z.array(n).optional() }).optional().describe("Outside of the wall frames, without on; hip kinds take points and edges, or rectangle length and width. Corners may be any angle (45-degree splays, bays, hexagon ends); one outline only, no courtyard"),
  dormers: z.boolean().optional().describe("dormers are refused"),
  pitches: z.array(n).optional().describe("not used: a hip roof's edge at another pitch gives its own pitch in outline.edges"),
  ridge_junctions: z.array(z.object({ through: z.string(), incoming: z.string() })).optional().describe("At a T ridge joint, explicitly name the ridge continuing through and the incoming ridge that butts it; check_roof asks for the ids when needed"),
  compound_cap_extension_mm: z.number().optional().describe("Explicit ridge cap extension past a two-valley set-out node, in mm; check_roof asks when a thinner ridge needs this assembly choice"),
  plate_heights: z.array(n).optional().describe("not used: a hip roof's wall at another height gives its own plate_height in outline.edges"),
  plate_height: n.optional().describe("Gable and hip kinds: floor to the top of the wall plates (hip kinds: of the edges that give none of their own)"),
  low_plate_height: n.optional().describe("Without walls, a skillion: the low side's plate top above the floor"),
  high_plate_height: n.optional().describe("Without walls, a skillion: the high side's (leave out to have it worked out from the pitch)"),
  plate_width: n.optional().describe("Without walls: the wall frames' thickness"),
  pitch: n.optional().describe("Degrees; a skillion on walls of two heights may leave it out"),
  high_overhang: n.optional().describe("A skillion's high side overhang, level, as eave_overhang"),
  low_beam: z.object({ size: z.array(n) }).optional().describe("Without walls, a skillion: a beam it bears on at the low side, where stated"),
  high_beam: z.object({ size: z.array(n) }).optional().describe("the same at the high side"),
  ...ROOF_MEMBERS_TOOL,
  material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"]).optional(),
  style: z.string().optional().describe("A saved framing style's name; its roof members are used where the roof doesn't give its own"),
  from: z.string().optional().describe("where its values came from, such as 'drawing A-06' or 'you said'"),
};
const change = z.object({
  action: z.enum(ROOF_CHANGES),
  roof: z.object(Object.fromEntries(Object.entries(roofShape).filter(([k]) => !["tag", "on", "walls", "style"].includes(k)).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()]))).optional().describe("set: the values to change; a group's values replace those of the same name in it, false takes an optional member out"),
  override: z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().optional().describe("a rafter's id: r1200 for the pair on both planes, P1-r1200 for one; start or end for an end rafter"), by: n.optional().describe("move: mm along the eaves, plus toward the end"), side: z.enum(["start", "end"]).optional().describe("double: which side the new rafter goes"), at: n.optional().describe("add: the new rafter's centre from the start"), plane: z.string().optional().describe("add: one plane only, such as P1") }).optional(),
  number: n.optional().describe("drop_override: its number in the overrides list"),
  style: z.string().optional().describe("style: a saved style's name as it is saved now; empty takes the style off"),
  on: z.string().optional().describe("walls: the arrangement to read the walls from again (default the one it was made on)"),
  walls: z.object({ eaves: z.array(z.string()).optional(), low: z.string().optional(), high: z.string().optional(), around: z.array(z.string()).optional(), edges: roofShape.walls.unwrap().shape.edges }).optional().describe("walls: as make_roof_frame takes them; a hip roof keeps its around and edges unless given again"),
});

const attempt = async (run: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run(), null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : "That could not be finished." }) }] };
  }
};

export const roofTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool(
    "check_roof",
    "Put the roof about to be built on the owner's screen as one table, before anything is built: what it is and its outline, the pitch, each plane and the plate it bears on with its run and rise (a hip roof's walls may each have their own plate height, and where two heights meet the table says what is needed), the rafters (size, centres, how many, their length long point to long point), the ridge, any Dutch gable on a hip end (its width, setback, height and barges), the overhangs and tails, the birdsmouth, any joists, ties, gable studs, battens, fascia and underpurlins, the heights, and where each value came from; a hip roof on an arrangement's walls (on) has each edge as read from them: its walls, length and plate height, and the walls left inside. Give the roof as make_roof_frame takes it. Anything missing or impossible comes back listed, to ask him all at once. Nothing is built or saved. Wait for his yes before make_roof_frame.",
    roofShape,
    async (a) => attempt(() => checkRoof(ctx.turn, a)),
  ),
  tool(
    "make_roof_frame",
    "Build a stick-framed roof as one 3D model after he said yes to check_roof: gable, skillion, hip or hip-and-valley. Any kind can be made on an arrangement's walls (on) and goes into it where they are: a gable or skillion names its walls in walls; a hip roof reads its outline, each edge's plate height and the plate width from the outside walls, so give none of them (walls.around names its walls in order, only where the set has others; walls.edges says an edge by its wall piece: its own overhang, a gable or a Dutch gable). Without walls, gable and skillion take outline length and width and plate heights; hip kinds take outline points and one eave or gable entry per edge (either winding), plate_height and plate_width. A hip roof takes one pitch, rafter size and centres, ridge, hip and valley sizes as needed, eave_overhang and tail_cut. Rectangle hips can take length and width. Sizes come from him or a saved style's roof group; all missing sizes are listed once. Hip roofs build ridges, dropped hips, valleys, crown ends, commons, hip and valley creepers and cripples, and, where given, a fascia on the plumb tails (mitred at the corners) and batten rows cut on the hips and valleys (the result gives each plane's rows and piece lengths), collar_ties as on a gable (beside every pair, or every second or third, of commons standing opposite each other across a ridge) and underpurlins (at \"mid\" or a distance in from the wall: a level beam under each plane's rafters, seated square to them, mitred under the hips and valleys, which are notched over them; struts not modelled; gable and skillion roofs refuse them). Ceiling joists on a hip roof are refused: make the ceiling with make_ceiling_frame; gable studs and verge framing are for gable and skillion roofs only. An outline edge may give its own plate_height (a wall at another height): each plane rises from its own wall's plate, and where a higher roof bears with no wall under it the result says a wall or beam is needed there; a wall stepped out under one straight eave stays one plane when its plate is lower by the step times tan(pitch) and its overhang that much less. Corners need not be right angles: a splayed corner, a bay window or a hexagon end is built, on walls too, its hips and valleys at their real angles with each member's cuts worked from the planes. An outline edge may give its own pitch: its plane rises at that pitch, so the hips no longer bisect the corners and each side's cuts and creepers differ. Either way the roof is built at one plate height, its ends hips or plain gables (no Dutch gable or verge framing), so far; a gable roof at two pitches is a hip kind with gable edges, each eave its own pitch; with corners off square every eave takes one overhang, and with unequal pitches every eave must be at one height (the refusal says the overhangs that do it), and fascia, battens, collar ties and underpurlins are refused. A corner within 0.5 degrees of square, of straight or of turning back is refused, so give it exact. Dormers and courtyards are refused. The result's skeleton gives each plane, face and ridge, hip or valley with its ends and set-out length; cutting gives every member's finished long point length, top-edge cut stations from its low long point, plumb, seat and cheek angles, birdsmouth, hip drop, ridge reductions and creeper difference. These are different measurements: read and name them as returned. Hip rafters are set out from the ridge ends, so creepers pair at each hip (rafters.set_out \"corner\": from each plane's own eave corner); an outline edge may give its own overhang, 0 for none. A hip end's edge may take dutch_gable (by width, setback from that wall, or barge length): the ridge runs on to the gable's line, the hips stop at its feet against a pair of gable rafters, and a waling plate along its foot carries that end's rafters. Every kind has shop drawings (make_shop_drawing).",
    roofShape,
    async (a) => attempt(() => makeRoof(ctx.turn, a)),
  ),
  tool(
    "change_roof_frame",
    "Change a roof made by make_roof_frame and make it again in the old one's place: give its item or exact name, or use the one on screen. Changes run in order: set (any of its values: pitch, rafters, overhangs, members; false takes an optional member out), walls (read the walls again from the arrangement, after a wall changed or moved; a hip roof reads its outline and plate heights again), style, override (his own change to a rafter: move one along the eaves, double one, remove one, or add one; r1200 means the pair on both planes, P1-r1200 one of them) and drop_override (by its number). His own changes stay with the roof and are done again every time it is made; one that no longer fits is said, not dropped. The result says which members were added, removed or moved, and whether the roof is a piece in an arrangement (change_arrangement refresh puts the new one back on its walls). check true only works it out and says what would change: nothing is saved, and in his project space it is drawn for him to Apply or refuse; after his yes send the same changes without check.",
    { item: z.string().optional(), changes: z.array(change), check: z.boolean().optional().describe("true: say what would change and save nothing") },
    async (a) => attempt(() => (a.check === true ? checkRoofChange(ctx.turn, a) : changeRoof(ctx.turn, a))),
  ),
];
