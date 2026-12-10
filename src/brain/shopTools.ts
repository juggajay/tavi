// Shop drawings (Stage 12.5): drawn from a 3D model the assistant made, as a numbered set with revisions. What a drawing
// needs and the model lacks (who it's for, the job, materials) comes from what he's said, or one question; it says what
// it drew and assumed; look_at_drawing shows it the sheets (Stage 21.2; said once, in the core, since 9 December); never fills
// "checked"; never claims a certification. The functions are also used by the fake brain and the tests.
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { DEV } from "../dev.js";
import { createItem, findItems, getItem, publishItem, touchItem, updateItem } from "../store/items.js";
import { CEILING_RECIPE, DECK_RECIPE, FLOOR_RECIPE, PERGOLA_RECIPE, ROOF_RECIPE, STAIR_RECIPE, WALL_RECIPE } from "../store/model.js";
import { FrameError, type FrameWall } from "../shared/drawing/frames.js";
import { type Drawing, allDrawings, drawingByNumber, getDrawing, getRevision, revisionsOf, setRevisionItem } from "../store/shopdrawings.js";
import { companyDetails, fileNameFor, makeRevision, payloadFor, previewSet, readLogo, setTestDetails, sheetPicture } from "../drawings/shop.js";
import { updateSettings } from "../store/settings.js";
import { screenOf } from "./showTools.js";
import { testSafe, type TurnCtx, type TurnInfo } from "./turn.js";
import type { Item, ModelPayload, ShopDrawingStatus } from "../shared/protocol.js";
import { clientById } from "../gateway/clients.js";
import { buildModel } from "../shared/model3d/build.js";
import { analyseParts, labelOf } from "../shared/drawing/parts.js";
import { applyDesign, findAllJoints, recordFor } from "../shared/drawing/joints.js";
import { type ExtraView, jointBetween } from "../shared/drawing/details.js";
import { type DrawingSet, NOT_DRAWN, makeSet, materialOf } from "../shared/drawing/sheets.js";
import { LayoutError } from "../shared/drawing/blocks.js";
import { ChecksFailed } from "../shared/drawing/checks.js";
import { AddedError, addedText, type Added, type FeatureRef } from "../shared/drawing/added.js";
import type { Side } from "../shared/drawing/dims.js";
import { randomUUID } from "node:crypto";
import { drawingAccess, fileAccess, itemAccess, mayUseDrawing, mayUseItem } from "../hq/ownership.js";
import { db } from "../store/db.js";
import type { DocRow } from "../files/library.js";
import { askOnePiece } from "../workshop/arrange.js";
import { usesCad } from "../shared/model3d/cadFields.js";
import { DrawingUnavailable, shopDrawingRefusal } from "../shared/model3d/drawing-support.js";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const err = (message: string) => json({ error: message });

/**
 * Why a drawing couldn't be made, in a sentence the assistant can pass on: a frame set that failed its own checks, a
 * piece's set whose sizes failed theirs, or a set that won't go on A3 (naming what and why). Anything else is a fault,
 * thrown on for the toolbox to log.
 */
export const plainRefusal = (e: unknown): string | null => (e instanceof FrameError || e instanceof LayoutError || e instanceof ChecksFailed || e instanceof DrawingUnavailable ? e.message : null);
type DrawingItem = Extract<Item, { kind: "shopdrawing" }>;

/** The item for a revision: its own if it still exists, else made again from what's kept. */
function itemFor(turn: TurnInfo, d: Drawing, rev: string, open = true, openAt?: number): DrawingItem {
  const r = getRevision(d.id, rev)!;
  const kept = r.item_id ? getItem(r.item_id) : null;
  if (kept && kept.kind === "shopdrawing" && !openAt) {
    const it = (turn.persist ? touchItem(kept.id) : kept) as DrawingItem;
    turn.items.push(it.id);
    publishItem(it, turn, open);
    return it;
  }
  // (opened at a sheet: the one a view he just asked for went on, 19.3)
  const it = createItem(turn, { kind: "shopdrawing", title: `${d.title}`, source: `Shop drawing ${d.number} ${rev} · ${r.sheets.length} sheets`, payload: payloadFor(d, r, openAt) }) as DrawingItem;
  setRevisionItem(d.id, rev, it.id, turn.persist);
  publishItem(it, turn, open);
  return it;
}

/** The drawing they mean: its number, or the one on their screen, or the one drawn from the model on their screen. */
function drawingFor(turn: TurnInfo, number?: string, look = false): Drawing | { error: string } {
  const checked = (d: Drawing | null | undefined) => {
    if (!d) return { error: "That drawing isn't kept any more." };
    const refusal = drawingAccess(turn, d, look);
    return refusal ? { error: refusal } : d;
  };
  if (number) {
    const d = drawingByNumber(number) ?? findDrawings(number)[0];
    return d ? checked(d) : { error: `There's no drawing "${number}". show_shop_drawing with no words lists them.` };
  }
  const on = screenOf(turn).itemId;
  const it = on ? getItem(on) : null;
  if (it?.kind === "shopdrawing") return checked(getDrawing(it.payload.drawing_id));
  if (it?.kind === "model") {
    const d = allDrawings().find((x) => x.model_item === it.id);
    if (d) return checked(d);
  }
  return { error: "There's no drawing on their screen; say which (its number, or words from its title or job)." };
}

/** Drawings matching words in their number, title, project, client or job, best first. */
export function findDrawings(words: string): Drawing[] {
  const ws = words.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 1 && !["the", "drawing", "drawings", "shop", "for", "pull", "up", "show", "me"].includes(w));
  if (!ws.length) return allDrawings();
  const score = (d: Drawing) => ws.reduce((t, w) => t + (d.number.toLowerCase().includes(w) ? 4 : 0) + (d.title.toLowerCase().includes(w) ? 3 : 0) + (d.project.toLowerCase().includes(w) ? 3 : 0) + (d.client.toLowerCase().includes(w) ? 2 : 0), 0);
  return allDrawings()
    .map((d) => ({ d, s: score(d) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((x) => x.d);
}

export type MakeArgs = { model?: string; drawing?: string; title?: string; project?: string; client?: string; finish?: string; materials?: Record<string, string>; asked?: boolean; notes?: string[]; change?: string };

type ModelItem = Extract<Item, { kind: "model" }>;
const isWall = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === WALL_RECIPE && !m.payload.arrangement;
const isRoof = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === ROOF_RECIPE && !m.payload.arrangement;
const isStair = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === STAIR_RECIPE && !m.payload.arrangement;
const isFloor = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === FLOOR_RECIPE && !m.payload.arrangement;
const isDeck = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === DECK_RECIPE && !m.payload.arrangement;
const isCeiling = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === CEILING_RECIPE && !m.payload.arrangement;
const isPergola = (m: Item | null): m is ModelItem => m?.kind === "model" && m.payload.made_by?.recipe === PERGOLA_RECIPE && !m.payload.arrangement;
/** An arrangement drawn as one set, from the CAD engine's exact shapes: every piece uses the CAD fields (a run of
 *  cabinets). Any other arrangement without walls, roofs or stairs is drawn a piece at a time. */
const drawnWhole = (m: ModelItem) => !!m.payload.arrangement && m.payload.arrangement.pieces.every((pc) => usesCad({ parts: m.payload.parts.filter((p) => pc.parts.includes(p.id)) }));
/** A model of a kind that has sheets of its own (or an arrangement, whose walls and roofs do). */
const frameLike = (m: ModelItem) => [WALL_RECIPE, ROOF_RECIPE, STAIR_RECIPE, FLOOR_RECIPE, DECK_RECIPE, CEILING_RECIPE, PERGOLA_RECIPE].includes(m.payload.made_by?.recipe ?? "") || !!m.payload.arrangement;

/**
 * The wall and roof values a frame drawing is drawn from: a wall frame's or roof's own, or each wall or roof piece's in
 * an arrangement (from the saved model it was placed from); a stair's own, or each stair piece's in an arrangement; a
 * floor frame's, a deck's, a ceiling frame's or a pergola's own, for one on its own (in an arrangement each of those
 * four is an outline, as any other piece). Empty for anything else. A piece whose wall or roof has been
 * changed since it was placed (a newer one of the same name that differs) is refused: the drawing would not agree with
 * the newest one.
 */
export function frameWallsOf(model: ModelItem, turn?: TurnInfo): { walls: FrameWall[]; others: string[] } | { error: string } {
  const p = model.payload;
  if (!p.arrangement) return isWall(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown> }], others: [] } : isRoof(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "roof" }], others: [] } : isStair(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "stair" }], others: [] } : isFloor(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "floor" }], others: [] } : isDeck(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "deck" }], others: [] } : isCeiling(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "ceiling" }], others: [] } : isPergola(model) ? { walls: [{ piece: null, params: p.made_by!.params as Record<string, unknown>, kind: "pergola" }], others: [] } : { walls: [], others: [] };
  const walls: FrameWall[] = [], others: string[] = [];
  for (const pc of p.arrangement.pieces) {
    const it = getItem(pc.item);
    const roof = isRoof(it) ? (it as ModelItem) : null;
    if (roof) {
      const shape = (m: ModelItem) => JSON.stringify(m.payload.parts.map((q) => [q.id, q.stock, q.at ?? null]));
      const newer = findItems(pc.title, 500).filter((i): i is ModelItem => isRoof(i) && i.title.toLowerCase() === pc.title.toLowerCase() && i.created_at > roof.created_at && (!turn || mayUseItem(turn, i)));
      if (newer.some((n) => shape(n) !== shape(roof))) return { error: `${pc.name} has been changed since it was put in the arrangement. Bring the change in first (change_arrangement with refresh on ${pc.name}), then make the drawings again, so they agree with the model.` };
      walls.push({ piece: pc.name, params: roof.payload.made_by!.params as Record<string, unknown>, kind: "roof" });
      continue;
    }
    // a stair placed in the arrangement gets its own sheets too, drawn from its own values
    const stair = isStair(it) ? (it as ModelItem) : null;
    if (stair) {
      const shape = (m: ModelItem) => JSON.stringify(m.payload.parts.map((q) => [q.id, q.stock, q.at ?? null]));
      const newer = findItems(pc.title, 500).filter((i): i is ModelItem => isStair(i) && i.title.toLowerCase() === pc.title.toLowerCase() && i.created_at > stair.created_at && (!turn || mayUseItem(turn, i)));
      if (newer.some((n) => shape(n) !== shape(stair))) return { error: `${pc.name} has been changed since it was put in the arrangement. Bring the change in first (change_arrangement with refresh on ${pc.name}), then make the drawings again, so they agree with the model.` };
      walls.push({ piece: pc.name, params: stair.payload.made_by!.params as Record<string, unknown>, kind: "stair" });
      continue;
    }
    if (!isWall(it)) {
      // a wall whose own saved model is gone can't be read: said, never drawn as an outline
      const names = new Set(pc.parts.map((id) => p.parts.find((q) => q.id === id)?.name));
      if (!it && names.has("Bottom plate") && names.has("Top plate")) return { error: `${pc.name}'s own wall model is no longer kept, so its sizes can't be read for the drawings. Make ${pc.name} again with make_wall_frame and refresh it in the arrangement, then draw again.` };
      others.push(pc.name);
      continue;
    }
    const shape = (m: ModelItem) => JSON.stringify(m.payload.parts.map((q) => [q.id, q.stock, q.at ?? null]));
    const newer = findItems(pc.title, 500).filter((i): i is ModelItem => isWall(i) && i.title.toLowerCase() === pc.title.toLowerCase() && i.created_at > it.created_at && (!turn || mayUseItem(turn, i)));
    if (newer.some((n) => shape(n) !== shape(it))) return { error: `${pc.name} has been changed since it was put on the base. Bring the change in first (change_arrangement with refresh on ${pc.name}), then make the drawings again, so they agree with the model.` };
    walls.push({ piece: pc.name, params: it.payload.made_by!.params as Record<string, unknown> });
  }
  return { walls, others };
}

/** What a frame drawing set is, for the bot to say in a sentence or two. */
function frameResult(set: DrawingSet, others: string[], materials: boolean) {
  const f = set.frames!, n = set.sheets.length;
  const els = set.sheets.filter((s) => s.meta.frame?.kind === "elevation").map((s) => `${s.meta.frame!.wall} at ${s.meta.scaleText}`);
  const assumed = [...new Set([...f.walls.flatMap((w) => w.r.assumed.map((x) => `${w.tag}: ${x}`)), ...f.roofs.flatMap((r) => r.made.geom.r.assumed.map((x) => `${r.tag}: ${x}`))])];
  const wallWords = els.length ? `${f.plan ? `the frame plan at 1:${f.plan.scale} with the sheet list, ` : ""}${els.length === 1 ? "the wall" : `${els.length} walls`} seen from outside with every member marked and sized (${els.join(", ")})${f.plan ? ", and the member schedule for the whole set" : ", with its member table"}` : "";
  const roofWords = f.roofs.map((r) => (r.made.geom.skeleton ? `roof ${r.tag}'s plan with every plane's rafter centres along its eave, a section along a common rafter with the ridge's level and the rise and an eave detail, each ridge laid flat with where its rafters land, every hip and valley and the longest of each other kind of rafter laid flat with its cuts, a section through each different hip and valley with its backing bevel, each different cheek cut seen from above with its angle and long point, the cutting list with a row for every different rafter and creeper (lengths, own pitch, plumb, cheek and seat cuts, drop, creeper step), and its member schedule` : `roof ${r.tag}'s plan with its rafter centres, its section with an eave detail, each kind of rafter laid flat with every cut and angle, and its member schedule`)).join("; ");
  const stairWords = f.stairs.map((s) => `stair ${s.tag}'s plan with where each string sits across the flight, ${s.flights.length === 1 ? "its flight" : "each flight"} seen from the side with its goings as running sizes and every tread's level, a step at a larger scale, ${s.landing.length ? "its landing's own frame plan with running sizes from one corner and its levels, " : ""}${Object.keys(s.guarded).length ? "each guard seen from outside with its balusters set out from the newel, its heights, its rail and a baluster laid flat and a table of every different baluster, " : ""}each string laid flat with its marks along the edge and its cuts and angles, and its member schedule`).join("; ");
  const platforms = [...f.floors, ...f.decks], own = [...platforms, ...f.ceilings, ...f.pergolas];
  const named = (p: (typeof own)[number]) => (p.kind === "floor" ? "floor frame" : p.kind === "ceiling" ? "ceiling frame" : p.kind), changeTool = (p: (typeof own)[number]) => (p.kind === "floor" ? "change_floor_frame" : p.kind === "ceiling" ? "change_ceiling_frame" : p.kind === "pergola" ? "change_pergola" : "change_deck");
  const platformWords = platforms.map((p) => `${named(p)} ${p.tag}'s ${p.words.posts.toLowerCase()} and bearers plan and its joist plan, each with running sizes from one set-out corner and every different member marked${p.cover ? `, its ${p.cover.what.toLowerCase()} plan with a table of every row` : ""}, a section along a bearer with every level above the ground and one along a joist with the spans between supports, a close-up of each, the members that sit on supports or are cut at an angle laid flat, the cutting list (alike pieces together: section, length, how many) and the member schedule`).join("; ");
  const ceilingWords = f.ceilings.map((p) => `ceiling frame ${p.tag}'s joist plan over the walls in outline, with running sizes to every joist${p.members.some((x) => x.layer === "lower") ? " and beam" : ""} from one set-out corner${p.openings.length ? ", each opening sized" : ""}${p.ceiling.joins.length ? ", where joists are joined over a wall" : ""} and every different member marked${p.cover ? ", its batten plan with each row's centre" : ""}, a section along a joist with the levels above the wall plates and one across the joists, a close-up of each with the bearing on the wall, the joists${p.members.some((x) => x.layer === "lower") ? " and beams" : ""} laid flat with where they cross each wall, the cutting list (alike pieces together: section, length, how many) and the member schedule`).join("; ");
  const pergolaWords = f.pergolas.map((p) => `pergola ${p.tag}'s posts and beams plan and its rafter plan, each with running sizes from one set-out corner and every different member marked, two elevations with the levels above the ground${Math.abs(p.pergola.pitch) > 1e-6 ? " and the fall" : ""}, a close-up of each different joint (a rafter over its beam on its post${p.pergola.braces.length ? ", a knee brace" : ""}), each member that is cut to a shape laid flat with every cut placed${p.pergola.battens.length ? " and the battens set out along a rafter" : ""}, the cutting list (alike pieces together: section, length, how many) and the member schedule`).join("; ");
  const onlyStairs = f.stairs.length > 0 && !f.walls.length && !f.roofs.length && !own.length;
  const onlyPlatforms = own.length > 0 && !f.walls.length && !f.roofs.length && !f.stairs.length;
  return {
    sheets: set.sheets.map((s) => s.meta.title.replace(/^.* – /, "")),
    drew: `${n} ${n === 1 ? "sheet" : "sheets"}: ${[wallWords, roofWords, stairWords, platformWords, ceilingWords, pergolaWords].filter(Boolean).join("; and ")}`,
    ...(others.length ? { not_drawn: `${others.join(", ")} ${others.length === 1 ? "is" : "are"} on the plan as an outline only: not a wall frame, so no elevation` } : {}),
    assumed: [...(materials ? [] : ["timber not given (to be confirmed, on the sheets)"]), onlyStairs ? "fixings, wedges and anything not a part of the model aren't drawn; the floor above is shown at the floor-to-floor rise given" : onlyPlatforms ? (own[0].kind === "ceiling" ? "fixings aren't drawn; the walls are drawn in outline from the lines given for them, they are not parts of the model; member sizes and spans are as given, not judged" : own[0].kind === "pergola" ? "fixings, footings and any roof covering aren't drawn; member sizes and spans are as given, not judged" : "fixings, footings and bracing aren't drawn; member sizes and spans are as given, not judged") : "bracing, tie-downs and fixings aren't drawn", ...assumed, ...f.ceilings.flatMap((p) => [...(p.cover && !p.cover.modelled ? [`${p.tag}: its battens are counted by the model, not parts of it, so they are drawn and listed from that count and have no part marks`] : []), ...p.said.map((x) => `${p.tag}: ${x}`)]), ...f.pergolas.flatMap((p) => p.said.map((x) => `${p.tag}: ${x}`)), ...platforms.flatMap((p) => [...(p.cover && !p.cover.modelled ? [`${p.tag}: its ${p.cover.what.toLowerCase()} is counted by the model, not parts of it, so it is drawn and listed from that count and has no part marks`] : []), ...(p.points.length ? [`${p.tag}: its ${p.words.posts.toLowerCase()} are marked points, not parts, so they are on the plan but not in the lists`] : []), ...p.said.map((x) => `${p.tag}: ${x}`)]), ...f.stairs.flatMap((s) => s.made.facts.overrides.filter((o) => o.result !== "done").map((o) => `${s.tag}: own change ${o.number} ${o.result}`))],
    checks: `Every check on the sheets passed: no writing over writing or lines, every chain adds up, every size measures the model at the stated scale${f.walls.length ? ", the plan and the elevations agree, and every mark matches its table and the 3D model's part numbers" : ""}${f.roofs.length ? `${f.walls.length ? "; " : ", "}the roof's schedule counts and lengths, rafter centres and angles are the model's` : ""}${f.stairs.length ? ", the stair's schedule counts and lengths, its levels, goings, string marks and positions, landing, guards and angles are measured from the model" : ""}${own.length ? `, the ${named(own[0])}'s schedule and cutting list count and measure the model, every mark is on a plan, the running sizes are measured again from the model and end at its overall size, and the levels are the model's${f.ceilings.length || f.pergolas.length ? ", and its cuts and joins are measured again from the model's solids" : ""}` : ""}.`,
    say: `It's on their screen. Say in a sentence or two what you drew and what you assumed, and that the drawings and the 3D model come from the same ${onlyStairs ? "stair" : onlyPlatforms ? named(own[0]) : f.roofs.length && !f.walls.length ? "roof" : f.roofs.length ? "wall and roof" : "wall"} values. ${onlyStairs ? "If the stair changes (change_stair), make_shop_drawing again with drawing: its number and a one-line change." : onlyPlatforms ? `If it changes (${changeTool(own[0])}), make_shop_drawing again with drawing: its number and a one-line change.` : "If a wall or roof changes, change it, bring it into the arrangement (change_arrangement refresh), then make_shop_drawing with drawing: its number and a one-line change."} Never say it's checked, certified or structurally adequate.`,
  };
}

const FRAMES_ONLY = "This is a frame drawing, drawn straight from the walls' values, so added views, sizes and notes aren't available on it. Change the wall instead, then reissue it with make_shop_drawing.";

type SheetWords = { title: string; views?: { id: string; title: string }[]; tables?: string[] };
/**
 * What each sheet holds, in words a bot can answer "where's the slat schedule?" from without the pictures: its title,
 * its titled views and its tables (parts, slat and joint schedules, the drawing index). A revision kept before the
 * tables were recorded gives its views only.
 */
export function sheetsHold(sheets: SheetWords[]): string[] {
  return sheets.map((s, i) => {
    const views = (s.views ?? []).filter((v) => v.title).map((v) => `${v.id} ${v.title.toLowerCase()}`);
    const tables = s.tables ? ` Tables: ${s.tables.length ? s.tables.map((t) => t.toLowerCase()).join("; ") : "none"}.` : "";
    return `${i + 1}: ${s.title.replace(/^.* – /, "")}. Views: ${views.length ? views.join("; ") : "none"}.${tables}`;
  });
}
const setSheets = (set: DrawingSet): SheetWords[] => set.sheets.map((s) => ({ title: s.meta.title, views: s.meta.views, ...(s.meta.tables ? { tables: s.meta.tables } : {}) }));
const isFrameDrawing = (d: Drawing) => !!revisionsOf(d.id).at(-1)?.input.frames?.length;
/** Why views, sizes and notes can't be added to a drawing made straight from its model's values: for a floor frame, a
 *  deck, a ceiling frame or a pergola in its own words (it has no walls to change), else as for walls. */
function framesOnly(d: Drawing) {
  const kind = revisionsOf(d.id).at(-1)?.input.frames?.[0]?.kind;
  if (kind !== "floor" && kind !== "deck" && kind !== "ceiling" && kind !== "pergola") return FRAMES_ONLY;
  const what = kind === "floor" ? "floor frame" : kind === "ceiling" ? "ceiling frame" : kind;
  return `This drawing is drawn straight from the ${what}'s own values, so added views, sizes and notes aren't available on it. Change the ${what} instead (${kind === "floor" ? "change_floor_frame" : kind === "ceiling" ? "change_ceiling_frame" : kind === "pergola" ? "change_pergola" : "change_deck"}), then reissue it with make_shop_drawing.`;
}

/** The model's materials that don't say what they really are (species, grade, treatment): "hardwood", "pine", "ply"... */
const GENERIC = ["hardwood", "pine", "oak", "walnut", "ply", "mdf", "steel", "concrete"];

/** Make a shop drawing from a model (or the next revision of one). Returns what's missing, once, if it can't yet. */
export async function makeShopDrawing(turn: TurnInfo, a: MakeArgs) {
  // the model: the one named, or on screen, or the one the drawing on screen was drawn from
  let modelId = a.model;
  const on = screenOf(turn).itemId;
  const onItem = on ? getItem(on) : null;
  if (!modelId && onItem?.kind === "model") modelId = onItem.id;
  let prev: Drawing | null = null;
  if (a.drawing) {
    const d = drawingFor(turn, a.drawing);
    if ("error" in d) return { error: d.error };
    prev = d;
  } else if (!a.model && onItem?.kind === "shopdrawing") prev = getDrawing(onItem.payload.drawing_id); // drawn again from its own model
  const fromPrev = !modelId && !!prev;
  if (!modelId && prev) modelId = prev.model_item ?? undefined;
  const found = modelId ? getItem(modelId) : null;
  if (!found || found.kind !== "model") return { error: "Make the 3D model first (joint_model or show_model), or say which model; a shop drawing is drawn from one." };
  let model: ModelItem = found;
  // a frame drawing reissued from its own drawing: the newest wall or arrangement of that name (a change replaces it)
  if (fromPrev && frameLike(model)) {
    const was = model;
    model = findItems(was.title, 500).filter((i): i is ModelItem => i.kind === "model" && i.title.toLowerCase() === was.title.toLowerCase() && !!i.payload.arrangement === !!was.payload.arrangement && i.created_at > was.created_at && mayUseItem(turn, i)).sort((p, q) => q.created_at.localeCompare(p.created_at))[0] ?? was;
  }
  const refusal = itemAccess(turn, model);
  if (refusal) return { error: refusal };
  const unavailable = shopDrawingRefusal(model.payload);
  if (unavailable) return { error: unavailable };
  // wall frames, on their own or on a base, are drawn from the walls' own values as frame drawings
  let frames: FrameWall[] = [], others: string[] = [];
  if (frameLike(model)) {
    const fw = frameWallsOf(model, turn);
    if ("error" in fw) return { error: fw.error };
    ({ walls: frames, others } = fw);
  }
  if (model.payload.arrangement && !frames.length && !drawnWhole(model)) return { error: askOnePiece(model, "Shop drawings work on one model at a time") };
  if (!prev) prev = allDrawings().find((d) => d.model_item === model.id && mayUseDrawing(turn, d)) ?? null;
  if (prev) { const refusal = drawingAccess(turn, prev); if (refusal) return { error: refusal }; }
  // what a drawing needs that the model doesn't say: asked for once, together
  const project = (a.project ?? prev?.project ?? "").trim(),
    client = (a.client ?? prev?.client ?? "").trim();
  const needs: string[] = [];
  if (!client) needs.push("who it's for (the client)");
  if (!project) needs.push("the job or project name");
  const plain = [...new Set(model.payload.parts.filter((p) => p.material === "plain").map((p) => p.name))];
  if (plain.length) needs.push(`the material for: ${plain.join(", ")} (then remake the model with it)`);
  const last = prev ? revisionsOf(prev.id).at(-1) : null;
  // the real material (species, grade, treatment) and the finish: asked for once with the rest; not known, it says TBC
  const materials = a.materials && Object.keys(a.materials).length ? a.materials : last?.input.materials;
  const finish = a.finish ?? last?.input.finish;
  if (!a.asked && !prev) {
    // (an arrangement's base is the floor it stands on, not something to order)
    const kinds = [...new Set(model.payload.parts.filter((p) => p.id !== model.payload.arrangement?.base?.part).map((p) => p.material).filter((m) => GENERIC.includes(m)))];
    if (!materials && kinds.length) needs.push(`what it's made of, as they'd order it (species or grade and treatment, e.g. "Tas oak, DAR", "MGP10 H3 pine", "18 HMR melamine, white"; the model only says ${kinds.join(", ")})`);
    if (!finish && !frames.length) needs.push(`the finish (e.g. "2 coats clear satin"), if they know it`);
  }
  if (needs.length)
    return {
      needs,
      say: "Not given yet. Use what they've already told you or what's plain from the conversation (\"just for me, at home\" is the client and the job; the timber they named is the material); ask only what you genuinely can't tell, in one question. Then call make_shop_drawing again with them and asked: true; what nobody knows goes on the drawing as TBC.",
    };
  let made: Awaited<ReturnType<typeof makeRevision>>;
  try {
    made = await makeRevision({
      model: model.payload,
      modelItem: model.id,
      title: (a.title ?? prev?.title ?? model.title).slice(0, 80),
      project,
      client,
      finish,
      ...(materials ? { materials } : {}),
      notes: a.notes ?? last?.input.notes,
      ...(last?.input.views?.length && !frames.length ? { views: last.input.views } : {}),
      ...(frames.length ? { frames } : {}),
      text: a.change,
      drawing: prev ?? undefined,
      persist: turn.persist,
    });
  } catch (e) {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  }
  const it = itemFor(turn, made.drawing, made.rev.rev);
  const files = { pdf: fileNameFor(made.drawing, made.rev.rev, "pdf"), dxf: fileNameFor(made.drawing, made.rev.rev, "dxf"), parts: made.files.parts.length, folder: "models/shop-drawings in the folder the app manages" };
  if (made.set.frames) return { shown: it.id, number: made.drawing.number, revision: made.rev.rev, status: made.drawing.status, ...frameResult(made.set, others, !!made.rev.input.materials), files };
  const views = made.set.sheets.flatMap((s) => s.meta.views);
  const ga = views.find((v) => v.kind === "ga");
  const sections = views.filter((v) => v.kind === "section").map((v) => v.id);
  const assumed = [
    ...(made.rev.input.finish ? [] : ["finish not given (shown as TBC)"]),
    ...(made.rev.input.materials ? [] : ["materials not given (TBC in the schedule)"]),
    "fixings not shown unless they're parts of the model",
    ...(model.payload.note ? [`the model's note: ${model.payload.note}`] : []),
  ];
  // parts with no part view of their own: bought fixings, and any too big to draw alone (the schedule says which)
  const notDrawn = made.set.notDrawn ?? [];
  const named = (ns: number[]) => {
    const xs = ns.map((n) => `${n} (${made.set.marks.find((m) => m.mark === n)?.label.toLowerCase() ?? "part"})`);
    return xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? "");
  };
  const fixings = notDrawn.filter((u) => u.note === NOT_DRAWN.fixing).map((u) => u.mark);
  const tooBig = notDrawn.filter((u) => u.note === NOT_DRAWN.big).map((u) => u.mark);
  // where each table is (a slat schedule for a lattice), by sheet
  const tableAt = (t: string) => made.set.sheets.filter((s) => s.meta.tables?.some((x) => x.startsWith(t))).map((s) => s.meta.sheet);
  const slatAt = tableAt("SLAT SCHEDULE");
  return {
    shown: it.id,
    number: made.drawing.number,
    revision: made.rev.rev,
    status: made.drawing.status,
    sheets: made.set.sheets.map((s) => s.meta.title.replace(/^.* – /, "")),
    on_each_sheet: sheetsHold(setSheets(made.set)),
    drew: `${made.set.sheets.length} sheets: a general arrangement${ga ? ` at 1:${ga.scale}` : ""}, ${made.set.marks.length - notDrawn.length} part views${sections.length ? `, ${sections.length === 1 ? "a section" : `${sections.length} sections`} through the joints (${sections.join(", ")})` : ""}, the parts schedule (sheet ${tableAt("PARTS SCHEDULE").join(", ")})${slatAt.length ? `, the slat schedule with every slat's length and end cuts (sheet ${slatAt.join(", ")})` : ""}`,
    // (left out of the answer when there are none: JSON drops what's undefined)
    fixings: fixings.length ? `Part${fixings.length > 1 ? "s" : ""} ${named(fixings)} ${fixings.length > 1 ? "are bought fixings" : "is a bought fixing"}: in the parts schedule with ${fixings.length > 1 ? "their sizes" : "its size"} and in the joint details, with no part view of ${fixings.length > 1 ? "their" : "its"} own.` : undefined,
    not_drawn_alone: tooBig.length ? `Part${tooBig.length > 1 ? "s" : ""} ${named(tooBig)} ${tooBig.length > 1 ? "are" : "is"} too big to draw on a sheet of ${tooBig.length > 1 ? "their" : "its"} own at any scale, so ${tooBig.length > 1 ? "they are" : "it is"} drawn in the general arrangement only, and the parts schedule says so. Tell them that.` : undefined,
    assumed,
    // (a model with the CAD fields, step 6: drawn from the engine's exact shapes, or as plain boards and why)
    shapes: made.set.cad ? "Drawn from the exact shapes the model makes: each part as it is cut, its joints, edges and holes, with their sizes on its own sheet; the dowels the joints add are in the parts schedule." : undefined,
    plain_boards: plainBoards(made.set),
    files: { pdf: fileNameFor(made.drawing, made.rev.rev, "pdf"), dxf: fileNameFor(made.drawing, made.rev.rev, "dxf"), parts: made.files.parts.length, folder: "models/shop-drawings in the folder the app manages" },
    say: "It's on their screen. Say in a sentence or two what you drew and what you assumed. Never say it's checked, certified or structurally adequate; 'checked' stays empty until they say they've checked it.",
  };
}

/** A set from a model with the CAD fields drawn as plain boards (the engine couldn't be had): why, for
 *  the bot to say in a sentence (step 6). Nothing for any other set. */
function plainBoards(set: DrawingSet): string | undefined {
  return set.exactNote ? `${set.exactNote} Tell them that in one plain sentence.` : undefined;
}

/** Show a drawing (a revision of it), or the list of drawings by job when it isn't clear which. */
export function showShopDrawing(turn: TurnInfo, a: { query?: string; rev?: string }) {
  const exact = a.query ? drawingByNumber(a.query) : null;
  if (exact) { const refusal = drawingAccess(turn, exact); if (refusal) return { error: refusal }; }
  const found = (exact ? [exact] : a.query ? findDrawings(a.query) : []).filter((d) => mayUseDrawing(turn, d));
  if (found.length === 1) {
    const d = found[0];
    const refusal = drawingAccess(turn, d);
    if (refusal) return { error: refusal };
    const revs = revisionsOf(d.id);
    const rev = a.rev ? revs.find((r) => r.rev.toUpperCase() === a.rev!.toUpperCase()) : revs.at(-1);
    if (!rev) return { error: `${d.number} has no revision ${a.rev}; it has ${revs.map((r) => r.rev).join(", ")}.` };
    const kept = rev.item_id ? getItem(rev.item_id) : null;
    if (kept) { const refusal = itemAccess(turn, kept); if (refusal) return { error: refusal }; }
    const it = itemFor(turn, d, rev.rev);
    return { shown: it.id, number: d.number, revision: rev.rev, latest: revs.at(-1)!.rev, revisions: revs.map((r) => `${r.rev} ${r.date} ${r.text}`), status: rev.status, on_each_sheet: sheetsHold(rev.sheets) };
  }
  // the list, by job, with each drawing's revisions; a row opens its newest
  const all = (a.query && found.length ? found : allDrawings()).filter((d) => mayUseDrawing(turn, d)).slice(0, 60);
  if (!all.length) return { error: "No shop drawings yet." };
  const byJob = [...new Set(all.map((d) => d.job))];
  const rows = byJob.flatMap((job) =>
    all
      .filter((d) => d.job === job)
      .map((d) => {
        const revs = revisionsOf(d.id);
        const latest = revs.at(-1)!;
        const kept = latest.item_id ? getItem(latest.item_id) : null;
        const target = { type: "item" as const, item_id: (kept ?? itemFor(turn, d, latest.rev, false)).id };
        return { id: d.id, cells: [`${d.number} ${latest.rev}`, d.title, `${d.project} · ${d.status.toLowerCase()} · ${revs.map((r) => r.rev).join(", ")}`], target };
      }),
  );
  const list = createItem(turn, { kind: "list", title: "Shop drawings", source: `${all.length} drawings`, payload: { heading: "Shop drawings", sub: `By job, newest revision first · ${all.length} drawings`, rows } });
  publishItem(list, turn);
  return { shown_list: list.id, drawings: all.map((d) => `${d.number} ${d.rev} ${d.title} (${d.project}, ${d.status.toLowerCase()})`) };
}

/** Mark a drawing for approval or construction (or back to preliminary): its next revision, issued that way. */
export async function setDrawingStatus(turn: TurnInfo, a: { drawing?: string; status: ShopDrawingStatus; note?: string }) {
  const d = drawingFor(turn, a.drawing);
  if ("error" in d) return { error: d.error };
  if (d.status === a.status) return { error: `${d.number} is already ${a.status.toLowerCase()} (revision ${d.rev}).` };
  const last = revisionsOf(d.id).at(-1)!;
  const made = await makeRevision({
    model: last.model,
    modelItem: d.model_item,
    title: last.input.title,
    project: d.project,
    client: d.client,
    finish: last.input.finish,
    ...(last.input.materials ? { materials: last.input.materials } : {}),
    notes: last.input.notes,
    ...(last.input.views?.length ? { views: last.input.views } : {}),
    ...(last.input.frames?.length ? { frames: last.input.frames } : {}),
    status: a.status,
    text: a.note,
    drawing: d,
    persist: turn.persist,
  }).catch((e) => {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  });
  if ("error" in made) return made;
  const it = itemFor(turn, made.drawing, made.rev.rev);
  return { shown: it.id, number: made.drawing.number, revision: made.rev.rev, status: a.status, was: `${d.rev} ${d.status.toLowerCase()}`, plain_boards: plainBoards(made.set) };
}

/** The files for a revision: where they are, and how the owner gets them (the share button on his phone). */
export function exportShopDrawing(turn: TurnInfo, a: { drawing?: string; rev?: string; as?: "pdf" | "dxf" | "parts" }) {
  const d = drawingFor(turn, a.drawing);
  if ("error" in d) return { error: d.error };
  const r = a.rev ? getRevision(d.id, a.rev.toUpperCase()) : revisionsOf(d.id).at(-1);
  if (!r) return { error: `${d.number} has no revision ${a.rev}.` };
  const kept = r.item_id ? getItem(r.item_id) : null;
  if (kept) { const refusal = itemAccess(turn, kept); if (refusal) return { error: refusal }; }
  const it = itemFor(turn, d, r.rev);
  const as = a.as ?? "pdf";
  return {
    shown: it.id,
    file: as === "pdf" ? fileNameFor(d, r.rev, "pdf") : as === "dxf" ? fileNameFor(d, r.rev, "dxf") : `${d.number} ${r.rev} parts (one DXF per part)`,
    path: as === "pdf" ? r.pdf : as === "dxf" ? r.dxf : r.parts_dir,
    say: "The drawing is on their screen with a Share button: tapping it hands the file to their phone's share sheet (Mail, Messages, Files, AirDrop). Sending anywhere happens only on their tap. Say that in a sentence.",
  };
}

/**
 * The title block's details, set by talking ("put Example Club on the drawings", "add our phone number", "take the
 * company name off", "my initials are NV"): each given value is set, null clears it. Kept for later drawings; a drawing
 * already made picks them up on its next revision. A test turn keeps them for that run only.
 */
export function setDrawingDetails(turn: TurnInfo, a: { company?: string | null; line?: string | null; logo?: string | null; drawn_by?: string | null }) {
  if (turn.bot && a.logo) {
    const file = db.prepare("SELECT * FROM docs WHERE path = ?").get(a.logo) as DocRow | undefined;
    if (!file) return { error: "Use a logo file from the owner's file list." };
    const refusal = fileAccess(turn, file);
    if (refusal) return { error: refusal };
  }
  const patch: Record<string, string> = {};
  if (a.company !== undefined) patch["drawings.company"] = (a.company ?? "").trim().slice(0, 80);
  if (a.line !== undefined) patch["drawings.company_line"] = (a.line ?? "").trim().slice(0, 80);
  if (a.drawn_by !== undefined) patch["drawings.drawn_by"] = (a.drawn_by ?? "").replace(/[^A-Za-z.]/g, "").toUpperCase().slice(0, 6);
  if (a.logo !== undefined) {
    const p = (a.logo ?? "").trim();
    if (p && !readLogo(p)) return { error: `"${p}" isn't a PNG or JPEG file I can read. Ask for the logo's file (or bring it across), then try again.` };
    patch["drawings.logo"] = p;
  }
  if (!Object.keys(patch).length) return { error: "Nothing to change: give company, line, logo or drawn_by (null clears one)." };
  if (turn.persist) updateSettings(patch, "brain");
  else setTestDetails(patch as Parameters<typeof setTestDetails>[0]);
  const now = companyDetails(!turn.persist);
  return {
    title_block: { company: now.name || "(none: the project leads the title block)", line: now.line || "(none)", logo: now.logoPath ? "yes" : "none", drawn_by: now.drawn },
    applies: "New drawings from now on. A drawing already made keeps what it had until its next revision (reissue or a status change).",
    say: "Say in a sentence what's on the title block now, and that drawings already made pick it up on their next revision.",
  };
}


/* ---------------- views he asks for (Stage 19.3) ---------------- */

const singular = (w: string) => w.replace(/(?<=[a-z]{3})(es|s)$/, "");
const wordsOf = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !["the", "a", "an", "that", "this", "those", "these", "one", "piece", "part", "bit"].includes(w))
    .map(singular);

/**
 * The parts he means, from his words ("that shelf", "the rail", "left stile"), against the model's part names and their
 * labels on the drawing. One kind of part: its names. Two or three kinds: ask which (a "rail" on a door could be the top
 * rail or the bottom rail). None: say what the parts are.
 */
export function resolveParts(model: ModelPayload, words: string): { names: string[]; label: string } | { ask: string[] } | { none: string[] } {
  const ws = wordsOf(words);
  const parts = model.parts.map((p) => ({ name: p.name, label: labelOf(p.name) }));
  const labels = [...new Set(parts.map((p) => p.label))];
  if (!ws.length) return { none: labels };
  const has = (s: string) => {
    const pw = s.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(/\s+/).map(singular);
    return ws.every((w) => pw.includes(w));
  };
  // a whole name ("left stile") first, then a label ("stile"), then any part whose name has the words
  const exact = parts.filter((p) => has(p.name) && wordsOf(p.name).length === ws.length);
  const hits = exact.length ? exact : parts.filter((p) => has(p.name) || has(p.label));
  const kinds = [...new Set(hits.map((p) => p.label))];
  if (!kinds.length) return { none: labels };
  if (kinds.length > 1 && !exact.length) return { ask: kinds.map((k) => k.toLowerCase()) };
  const names = exact.length ? exact.map((p) => p.name) : hits.map((p) => p.name);
  return { names: [...new Set(names)], label: kinds[0] };
}

export type ViewArgs = {
  drawing?: string;
  kind: "section" | "detail" | "bigger" | "3d";
  part?: string;
  way?: "across" | "along";
  parts?: string[];
  detail?: string;
  from?: "above" | "below" | "front" | "back" | "left" | "right";
  apart?: boolean;
};

/** The joint types of a model, and which detail letter each has: worked out the same way the drawing does. */
function jointsOf(model: ModelPayload, materials?: Record<string, string>) {
  const built = buildModel(model);
  const { parts, marks } = analyseParts(model, built, (p) => materialOf(materials, p));
  return { built, parts, marks, joints: findAllJoints(model, built, parts, marks) };
}

/** The sheet of the drawing on their screen they're looking at (from 1), if it's this drawing. */
function sheetOnScreen(turn: TurnInfo, d: Drawing): number | null {
  const { clientId, itemId } = screenOf(turn);
  const it = itemId ? getItem(itemId) : null;
  if (it?.kind !== "shopdrawing" || it.payload.drawing_id !== d.id) return null;
  const c = clientId ? clientById(clientId) : undefined;
  return (c?.screen?.page_index ?? 0) + 1;
}

/**
 * A detail he asked for himself that "bigger" means: by its letter ("make detail E bigger"), or, with no letter or parts,
 * ("that") the newest view he asked for when it's a detail on the sheet on his screen ("make that detail bigger" just
 * after it).
 */
function askedDetail(a: ViewArgs, turn: TurnInfo, d: Drawing, last: ReturnType<typeof revisionsOf>[number], views: ExtraView[]): ExtraView | undefined {
  const asked = last.sheets.flatMap((s) => s.asked ?? []);
  let id: string | undefined;
  if (a.detail && /^[a-z]$/i.test(a.detail.trim())) id = asked.find((x) => x.label === `Detail ${a.detail!.trim().toUpperCase()}`)?.id;
  else if (!a.parts?.length) {
    const sheet = sheetOnScreen(turn, d);
    const here = sheet ? (last.sheets[sheet - 1]?.asked ?? []) : [];
    const newest = views.at(-1);
    if (newest && here.some((x) => x.id === newest.id)) id = newest.id;
  }
  return views.find((v) => v.id === id && v.kind === "detail");
}

/**
 * Add a view he asked for (19.3.1): a section, a detail of where two parts meet (seen from a side), a standard detail
 * drawn bigger, or a 3D view. Remembered with the drawing; makes the next revision with a plain note ("Section D-D
 * added") and puts up the sheet it's on. If it can't tell which part or joint he means, it says which to ask about.
 */
export async function addDrawingView(turn: TurnInfo, a: ViewArgs) {
  const d = drawingFor(turn, a.drawing);
  if ("error" in d) return { error: d.error };
  if (isFrameDrawing(d)) return { error: framesOnly(d) };
  const last = revisionsOf(d.id).at(-1)!;
  const model = last.model;
  const views = [...(last.input.views ?? [])];
  const id = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const one = (words: string | undefined, what: string) => {
    const r = resolveParts(model, words ?? "");
    if ("ask" in r) return { ask: `Which ${what}: ${r.ask.length === 2 ? r.ask.join(" or ") : `${r.ask.slice(0, -1).join(", ")} or ${r.ask.at(-1)}`}?`, candidates: r.ask };
    if ("none" in r) return { error: `There's no ${words ?? "part"} in this drawing. The parts are: ${r.none.map((x) => x.toLowerCase()).join(", ")}.` };
    return r;
  };
  let view: ExtraView;
  if (a.kind === "section" || a.kind === "3d") {
    const names: string[] = [];
    for (const w of a.kind === "section" ? (a.part ? [a.part] : []) : (a.parts ?? [])) {
      const r = one(w, "part");
      if ("ask" in r || "error" in r) return { ...r, say: "ask" in r ? "Ask which they mean, naming these; don't guess." : undefined };
      names.push(...(a.kind === "section" ? r.names.slice(0, 1) : r.names));
    }
    view = { id, kind: a.kind, ...(names.length ? { parts: names } : {}), ...(a.kind === "section" ? { way: a.way ?? "across" } : { apart: a.apart ?? false }) };
  } else if (a.kind === "bigger" && askedDetail(a, turn, d, last, views)) {
    // a detail he asked for himself, drawn larger: seen from the same side
    const src = askedDetail(a, turn, d, last, views)!;
    view = { id, kind: "bigger", ...(src.parts ? { parts: src.parts } : {}), from: src.from ?? "above" };
  } else {
    // a joint: by its letter, the one on their screen, or the two parts that meet
    const J = jointsOf(model, last.input.materials);
    let pair: [string, string] | null = null;
    const typeNames = (t: (typeof J.joints.types)[number]) => [model.parts[t.insts[0].host].name, model.parts[t.insts[0].guests[0]].name] as [string, string];
    if (a.detail && /^[a-z]$/i.test(a.detail.trim())) {
      const t = J.joints.types.find((x) => x.letter === a.detail!.trim().toUpperCase());
      if (!t) return { error: `There's no detail ${a.detail.toUpperCase()} on ${d.number}. Its details are ${J.joints.types.flatMap((x) => (x.letter ? [x.letter] : [])).join(", ")}.` };
      pair = typeNames(t);
    } else if (a.detail || (!a.parts?.length && a.kind === "bigger")) {
      // "that detail": the ones on the sheet on their screen
      const sheet = sheetOnScreen(turn, d);
      const on = sheet ? (last.sheets[sheet - 1]?.details ?? []) : [];
      const types = J.joints.types.filter((t) => t.letter && on.includes(t.letter));
      if (types.length === 1) pair = typeNames(types[0]);
      else
        return {
          ask: `Which detail: ${(types.length ? types : J.joints.types.filter((t) => t.letter)).map((t) => `${t.letter} (${t.title.toLowerCase()})`).join(", ")}?`,
          candidates: (types.length ? types : J.joints.types.filter((t) => t.letter)).map((t) => t.letter),
          say: "Ask which detail they mean, naming these; don't guess.",
        };
    } else {
      const ws = a.parts ?? [];
      if (ws.length < 2) return { error: "Say the two parts that meet (\"the back\" and \"the side\"), or the detail's letter." };
      const r1 = one(ws[0], "part"),
        r2 = one(ws[1], "part");
      for (const r of [r1, r2]) if ("ask" in r || "error" in r) return { ...r, say: "ask" in r ? "Ask which they mean, naming these; don't guess." : undefined };
      const n1 = (r1 as { names: string[] }).names,
        n2 = (r2 as { names: string[] }).names;
      const idx = (ns: string[]) => model.parts.flatMap((p, i) => (ns.includes(p.name) ? [i] : []));
      const jb = jointBetween(J.joints, idx(n1), idx(n2));
      if (!jb) return { error: `The ${ws[0]} and the ${ws[1]} don't meet anywhere in this drawing.` };
      pair = [model.parts[jb.inst.host].name, model.parts[jb.inst.guests[0]].name];
    }
    view = { id, kind: a.kind, parts: pair, ...(a.kind === "detail" ? { from: a.from ?? "above" } : {}) };
  }
  views.push(view);
  let label = "";
  const made = await makeRevision({
    model,
    modelItem: d.model_item,
    title: last.input.title,
    project: d.project,
    client: d.client,
    finish: last.input.finish,
    ...(last.input.materials ? { materials: last.input.materials } : {}),
    notes: last.input.notes,
    views,
    text: (set) => {
      label = set.extras.find((x) => x.id === id)?.label ?? "View";
      return /drawn larger$/.test(label) ? label : `${label} added`;
    },
    drawing: d,
    persist: turn.persist,
  }).catch((e) => {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  });
  if ("error" in made) return made;
  const x = made.set.extras.find((e) => e.id === id);
  if (!x || !x.sheet) return { error: "That view couldn't be drawn from this model." };
  const it = itemFor(turn, made.drawing, made.rev.rev, true, x.sheet);
  return {
    shown: it.id,
    number: made.drawing.number,
    revision: made.rev.rev,
    added: x.label,
    sheet: x.sheet,
    of: made.set.sheets.length,
    note: made.rev.text,
    plain_boards: plainBoards(made.set),
    say: "It's up on that sheet. Say in one sentence what was added and which sheet it's on.",
  };
}

/** Take a view he asked for off (19.3.1): by its name ("section D", "detail F", "the 3D view") or the last one added. */
export async function removeDrawingView(turn: TurnInfo, a: { drawing?: string; view: string }) {
  const d = drawingFor(turn, a.drawing);
  if ("error" in d) return { error: d.error };
  if (isFrameDrawing(d)) return { error: framesOnly(d) };
  const last = revisionsOf(d.id).at(-1)!;
  const views = [...(last.input.views ?? [])];
  if (!views.length) return { error: `${d.number} has no added views; its standard sheets stay.` };
  // what each is called on the drawing now
  let set: DrawingSet;
  try {
    set = makeSet({ model: last.model, title: last.input.title, number: d.number, revision: last.rev, status: last.status, revisions: [{ rev: last.rev, date: last.date, text: last.text, by: "–" }], project: d.project, client: d.client, drawn: "–", date: last.date, views });
  } catch (e) {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  }
  const labels = views.map((v) => set.extras.find((x) => x.id === v.id)?.label ?? "");
  const w = a.view.trim().toLowerCase();
  let at = /\b(last|latest|that one|the one you just added)\b/.test(w) ? views.length - 1 : labels.findIndex((l) => l && (l.toLowerCase() === w || new RegExp(`\\b${w.replace(/[^a-z0-9 ]/g, "").replace(/^(section|detail|3d view) /, "")}\\b`).test(l.toLowerCase())));
  if (at < 0 && /\b3d\b/.test(w)) at = labels.findIndex((l) => /^3D view/.test(l));
  if (at < 0) return { error: `There's no added view "${a.view}" on ${d.number}. The added views are: ${labels.filter(Boolean).join(", ")}.` };
  const label = labels[at];
  views.splice(at, 1);
  const made = await makeRevision({
    model: last.model,
    modelItem: d.model_item,
    title: last.input.title,
    project: d.project,
    client: d.client,
    finish: last.input.finish,
    ...(last.input.materials ? { materials: last.input.materials } : {}),
    notes: last.input.notes,
    views,
    text: /drawn larger$/.test(label) ? label.replace(/drawn larger$/, "back to its size") : `${label} taken off`,
    drawing: d,
    persist: turn.persist,
  }).catch((e) => {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  });
  if ("error" in made) return made;
  const it = itemFor(turn, made.drawing, made.rev.rev);
  return { shown: it.id, number: made.drawing.number, revision: made.rev.rev, removed: label, note: made.rev.text, plain_boards: plainBoards(made.set), say: "Say in one sentence what was taken off." };
}

/** The model a tool means: the one named, the one a drawing named was drawn from, or the one on their screen (or the one the drawing on their screen was drawn from). */
function modelMeant(turn: TurnInfo, model?: string, drawing?: string): { item: ModelItem; d: Drawing | null } | { error: string } {
  let d: Drawing | null = null;
  if (drawing) {
    const r = drawingFor(turn, drawing, true);
    if ("error" in r) return r;
    d = r;
  }
  let id = model ?? d?.model_item ?? undefined;
  if (!id) {
    const on = screenOf(turn).itemId;
    const it = on ? getItem(on) : null;
    if (it?.kind === "model") id = it.id;
    else if (it?.kind === "shopdrawing") {
      d = getDrawing(it.payload.drawing_id);
      id = d?.model_item ?? undefined;
    }
  }
  const item = id ? getItem(id) : null;
  if (!item || item.kind !== "model") return { error: "Say which model (its item id) or the drawing made from it; there isn't one on their screen." };
  const refusal = itemAccess(turn, item);
  if (refusal) return { error: refusal };
  if (!d) d = allDrawings().find((x) => x.model_item === item.id && mayUseDrawing(turn, x)) ?? null;
  return { item, d };
}

export type JointRecordArgs = { model?: string; drawing?: string; detail?: string; parts?: string[]; name?: string; kind?: string; fixing?: string; by: "owner" | "assistant" };

/**
 * Record how one joint of a model goes together, on the model as it is (nothing rebuilt): what it's called, a few words
 * on what it is, how it's fixed as he said it, and whose choice it was. Found by its detail letter on a drawing of the
 * model, or by the two parts that meet. Every drawing made from the model after says it that way (the joint schedule,
 * the detail's title, its fixing). Returns what the drawing will now say, worked out the way the drawing works it out.
 */
export function recordJoint(turn: TurnInfo, a: JointRecordArgs) {
  const m = modelMeant(turn, a.model, a.drawing);
  if ("error" in m) return { error: m.error };
  const { item, d } = m;
  if (item.payload.arrangement) return { error: askOnePiece(item, "Joints are recorded on one model at a time") };
  const model = item.payload;
  const last = d ? revisionsOf(d.id).at(-1) : undefined;
  const J = jointsOf(model, last?.input.materials);
  const indistinct = { error: "That joint couldn't be told apart from another one in this model, so nothing was recorded." };
  const idsOf = (m: ModelPayload, indices: number[]) => JSON.stringify(indices.map((i) => m.parts[i].id).sort());
  let t: (typeof J.joints.types)[number] | undefined;
  if (a.detail) {
    const letter = a.detail.trim().replace(/^detail\s+/i, "").toUpperCase();
    // the letters as that drawing has them (drawn from the model it was last issued from); with no drawing issued yet (a
    // set refused, or only previewed), as the model draws now: the letters preview_shop_drawing shows
    const was = last?.model ?? model;
    const L = last ? jointsOf(was, last.input.materials) : J;
    const lt = L.joints.types.find((x) => x.letter === letter);
    if (!lt) return { error: `There's no detail ${letter} ${d ? `on ${d.number}` : "in this model's drawings"}. Its details are ${L.joints.types.flatMap((x) => (x.letter ? [x.letter] : [])).join(", ")}.` };
    const ids = new Set(lt.insts.map((j) => idsOf(was, j.parts)));
    const matches = J.joints.types.filter((x) => x.insts.some((j) => ids.has(idsOf(model, j.parts))));
    if (matches.length > 1) return indistinct;
    t = matches[0];
    if (!t) return { error: `Detail ${letter}'s joint (${lt.title.toLowerCase()}) isn't in the model any more.` };
  } else {
    const ws = a.parts ?? [];
    if (ws.length < 2) return { error: "Say which joint: its detail letter on the drawing, or the two parts that meet." };
    const found: string[][] = [];
    for (const w of ws.slice(0, 2)) {
      const r = resolveParts(model, w);
      if ("ask" in r) return { ask: `Which ${w}: ${r.ask.join(" or ")}?`, candidates: r.ask, say: "Ask which they mean, naming these; don't guess." };
      if ("none" in r) return { error: `There's no ${w} in this model. Its parts are: ${r.none.map((x) => x.toLowerCase()).join(", ")}.` };
      found.push(r.names);
    }
    const idx = (ns: string[]) => model.parts.flatMap((p, i) => (ns.includes(p.name) ? [i] : []));
    const first = idx(found[0]), second = idx(found[1]);
    const matches = J.joints.types.filter((x) => x.insts.some((j) => j.parts.some((i) => first.includes(i)) && j.parts.some((i) => second.includes(i))));
    if (!matches.length) return { error: `The ${ws[0]} and the ${ws[1]} don't meet anywhere in this model.` };
    // (more than one joint between them: each by its letter, so the bot can say which, rather than giving up)
    if (matches.length > 1) {
      const lettered = matches.filter((x) => x.letter);
      if (lettered.length !== matches.length) return indistinct;
      return { error: `The ${ws[0]} and the ${ws[1]} meet in ${matches.length} joints: ${lettered.map((x) => `detail ${x.letter} (${x.name.toLowerCase()}, ${x.insts.length} ${x.insts.length === 1 ? "place" : "places"})`).join(" and ")}. Say which by its detail letter${d ? "" : " (as preview_shop_drawing shows them)"}.`, details: lettered.map((x) => x.letter!) };
    }
    t = matches[0];
  }
  const inst = t.insts[0];
  const host = model.parts[inst.host],
    guest = model.parts[inst.guests[0]];
  const old = recordFor(t, model.design, model, J.parts);
  const name = (a.name ?? old?.name)?.trim().slice(0, 40) || undefined;
  // (a new name with no words of its own: the old words were about the old name, so they go)
  const kind = (a.kind?.trim() || (a.name ? a.name.trim() : old?.kind) || t.name.toLowerCase()).slice(0, 60);
  const fixing = a.fixing === undefined ? old?.fixing : a.fixing.trim().slice(0, 60) || undefined;
  const others = (model.design?.joints ?? []).filter((x) => x !== old);
  // by the parts' names; by their ids where the names alone would also be another joint's record
  const make = (parts: string[]) => ({ parts, kind, ...(name ? { name } : {}), ...(fixing ? { fixing } : {}), by: a.by, ...(old?.rules?.length ? { rules: old.rules } : {}) });
  let rec = make([guest.name, host.name]);
  const takes = (r: typeof rec) => J.joints.types.filter((x) => recordFor(x, { by: a.by, joints: [r] }, model, J.parts) === r);
  if (takes(rec).some((x) => x !== t)) rec = make([guest.id, host.id]);
  if (takes(rec).length !== 1 || takes(rec)[0] !== t) return indistinct;
  if (others.length >= 30) return { error: "This model already has 30 joints recorded, the most it keeps. Change the model to record more." };
  const design = { by: !model.design || model.design.by === a.by ? a.by : ("mixed" as const), joints: [rec, ...others] };
  const payload = { ...model, design };
  // what the drawing will now say, worked out as the drawing works it out
  const J2 = jointsOf(payload, last?.input.materials);
  applyDesign(J2.joints, design, payload, J2.parts);
  const matches = J2.joints.types.filter((x) => x.insts.some((j) => idsOf(payload, j.parts) === idsOf(model, inst.parts)));
  const t2 = matches[0];
  if (matches.length !== 1 || recordFor(t2, design, payload, J2.parts) !== rec) return indistinct;
  updateItem(item.id, { payload: { design } });
  return {
    recorded: rec,
    model: item.id,
    joint: `${t2.name}${t2.words ? ` (${t2.words.toLowerCase()})` : ""} between the ${guest.name.toLowerCase()} and the ${host.name.toLowerCase()}`,
    drawing_will_say: { name: t2.name, fixing: t2.fixNote === "FIXING TBC" ? "TO BE CONFIRMED" : t2.fixNote, joint_by: t2.by === "owner" ? "as directed (his)" : "suggested, confirm (the drawing's)" },
    say: `Recorded on the model; nothing was rebuilt. Drawings show it from their next issue${d ? `: preview_shop_drawing to see ${d.number} with it, make_shop_drawing with drawing: ${d.number} and a one-line change to issue it` : ""}.`,
  };
}

export type PreviewArgs = MakeArgs & { sheets?: number[] };

/**
 * A shop drawing as it would come out, not issued (no number taken, no revision, nothing kept but pictures to look at):
 * its sheets as pictures and every check's result, so a change can be tried first. For a drawing already made: its
 * number and revisions, with a row saying it's a preview.
 */
export async function previewShopDrawing(turn: TurnInfo, a: PreviewArgs) {
  const m = modelMeant(turn, a.model, a.drawing);
  if ("error" in m) return { error: m.error };
  const { item, d } = m;
  const unavailable = shopDrawingRefusal(item.payload);
  if (unavailable) return { error: unavailable };
  let frames: FrameWall[] = [];
  if (frameLike(item)) {
    const fw = frameWallsOf(item, turn);
    if ("error" in fw) return { error: fw.error };
    frames = fw.walls;
  }
  if (item.payload.arrangement && !frames.length && !drawnWhole(item)) return { error: askOnePiece(item, "Shop drawings work on one model at a time") };
  const last = d ? revisionsOf(d.id).at(-1) : null;
  const materials = a.materials && Object.keys(a.materials).length ? a.materials : last?.input.materials;
  let p: Awaited<ReturnType<typeof previewSet>>;
  try {
    p = await previewSet({
      model: item.payload,
      title: (a.title ?? d?.title ?? item.title).slice(0, 80),
      project: (a.project ?? d?.project ?? "").trim() || "TBC",
      client: (a.client ?? d?.client ?? "").trim() || "TBC",
      finish: a.finish ?? last?.input.finish,
      ...(materials ? { materials } : {}),
      notes: a.notes ?? last?.input.notes,
      ...(last?.input.views?.length && !frames.length ? { views: last.input.views } : {}),
      ...(frames.length ? { frames } : {}),
      ...(d ? { drawing: d } : {}),
      sheets: a.sheets ?? [1, 2, 3, 4],
      test: !turn.persist,
    });
  } catch (e) {
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  }
  const n = p.set.sheets.length;
  return {
    preview_of: d ? `${d.number}, now at revision ${d.rev}` : "a drawing not made yet",
    sheets: p.set.sheets.map((s, i) => `${i + 1}: ${s.meta.title.replace(/^.* – /, "")} (${s.meta.views.filter((v) => v.title).map((v) => `${v.id} ${v.title.toLowerCase()}`).join(", ")})`),
    tables: p.set.sheets.flatMap((s) => (s.meta.tables ?? []).map((t) => `sheet ${s.meta.sheet}: ${t.toLowerCase()}`)),
    checks: p.failed.length ? p.failed.map((c) => `${c.id}: ${c.why.slice(0, 3).join("; ")}`) : "Every check passed.",
    would_issue: p.refused ? `No: make_shop_drawing would refuse it, because ${p.refused}.` : "Yes.",
    note: `Nothing was issued or kept and no revision was used; ${d ? `${d.number} is still at ${d.rev}` : "no drawing number was taken"}. These are ${p.pictures.length} of its ${n} sheets; ask for others with sheets.`,
    pictures: p.pictures,
  };
}

const STATUS = ["PRELIMINARY", "FOR APPROVAL", "FOR CONSTRUCTION"] as const;

type AddedArgs = { drawing?: string; sheet: number; view: string };
export type DimensionArgs = AddedArgs & { from: FeatureRef; to: FeatureRef; label?: string; side?: Side };
export type NoteArgs = AddedArgs & { at: FeatureRef; text: string };

/** Keep the earlier issues and show the changed sheet, using the same ownership check as added views. */
async function changeAdded(turn: TurnInfo, a: { drawing?: string; sheet: number }, change: (additions: Added[]) => { additions: Added[]; id: string; text: string }) {
  const d = drawingFor(turn, a.drawing);
  if ("error" in d) return { error: d.error };
  if (isFrameDrawing(d)) return { error: framesOnly(d) };
  const last = revisionsOf(d.id).at(-1)!;
  if (!Number.isInteger(a.sheet) || !last.sheets[a.sheet - 1]) return { error: `${d.number} has ${last.sheets.length} sheets; choose one from 1.` };
  try {
    const changed = change([...(last.input.additions ?? [])]);
    const made = await makeRevision({ model: last.model, modelItem: d.model_item, title: last.input.title, project: d.project, client: d.client, finish: last.input.finish, materials: last.input.materials, notes: last.input.notes, views: last.input.views, additions: changed.additions, text: changed.text, drawing: d, persist: turn.persist });
    const it = itemFor(turn, made.drawing, made.rev.rev, true, a.sheet);
    return { shown: it.id, number: d.number, revision: made.rev.rev, sheet: a.sheet, id: changed.id, note: changed.text, plain_boards: plainBoards(made.set) };
  } catch (e) {
    if (e instanceof AddedError) return { error: e.message, ...(e.choices ? { choices: e.choices } : {}) };
    const refusal = plainRefusal(e);
    if (refusal) return { error: refusal };
    throw e;
  }
}

export const addDimension = (turn: TurnInfo, a: DimensionArgs) => changeAdded(turn, a, (additions) => {
  const id = `a${randomUUID().replaceAll("-", "")}`;
  return { additions: [...additions, { id, kind: "dimension", sheet: a.sheet, view: a.view, from: a.from, to: a.to, label: a.label, side: a.side }], id, text: `Size added on sheet ${a.sheet}` };
});

export const addNote = (turn: TurnInfo, a: NoteArgs) => changeAdded(turn, a, (additions) => {
  const id = `a${randomUUID().replaceAll("-", "")}`;
  return { additions: [...additions, { id, kind: "note", sheet: a.sheet, view: a.view, at: a.at, text: a.text }], id, text: `Note added on sheet ${a.sheet}` };
});

export const removeAdded = (turn: TurnInfo, a: { drawing?: string; sheet: number; id: string }) => changeAdded(turn, a, (additions) => {
  const found = additions.find((x) => x.sheet === a.sheet && x.id === a.id);
  if (!found) throw new AddedError(`There is no addition ${a.id} on sheet ${a.sheet}. Use look_at_drawing to see its additions and their ids.`);
  return { additions: additions.filter((x) => x !== found), id: found.id, text: `${found.kind === "note" ? "Note" : "Size"} removed, sheet ${a.sheet}` };
});

const featureRef = z.object({ part: z.number().int().positive(), feature: z.string().regex(/^(left|right|top|bottom|centre|hole:[1-9]\d*|cut:[1-9]\d*|corner:(tl|tr|bl|br))$/) });
const addedWhere = { drawing: z.string().optional(), sheet: z.number().int().min(1).max(40), view: z.string().min(1).max(40) };

export const shopTools = (ctx: TurnCtx) =>
  testSafe(
    ctx,
    [
      tool("add_dimension", "Add one dimension to a drawing view. Name the part marks and their features, never page positions or a measurement. The number is measured from the model; label adds words after it. Hole and cut numbers start at one, counted separately. Use look_at_drawing for view names. If a mark repeats in the assembly, use its part view or a section showing one copy.",
        { ...addedWhere, from: featureRef, to: featureRef, label: z.string().max(40).optional(), side: z.enum(["above", "below", "left", "right"]).optional() },
        async (a) => json(await addDimension(ctx.turn, a))),
      tool("add_note", "Add a leader note pointing to a part feature in a drawing view. One line, up to 80 characters. The change makes a new revision and is refused if it cannot fit clearly.",
        { ...addedWhere, at: featureRef, text: z.string().trim().min(1).max(80) },
        async (a) => json(await addNote(ctx.turn, a))),
      tool("remove_added", "Remove one added dimension or note from a sheet by its id from look_at_drawing. Makes a new revision and keeps earlier issues.",
        { drawing: z.string().optional(), sheet: z.number().int().min(1).max(40), id: z.string().min(1).max(60) },
        async (a) => json(await removeAdded(ctx.turn, a))),
      tool(
        "make_shop_drawing",
        "Draw up shop drawings from a 3D model you've made (joint_model or show_model): a numbered A3 set (a general " +
          "arrangement, each part, sections through the joints, the parts schedule), as PDF and DXF. model: the model's item " +
          "id (default: the one on their screen). It needs who it's for, the job and what it's made of: give what you know " +
          "from the conversation; if it says what's missing, ask only what you can't tell, in one question. To reissue after changing the model: change the model (replaces), then call this again with " +
          "drawing: its number and change: one line saying what changed ('Top 50 wider'); that makes the next revision and " +
          "keeps the earlier one. Its answer says what each sheet holds (on_each_sheet: its views and tables, such as a " +
          "lattice's slat schedule). A piece whose parts use joints, edges, holes or a profile is drawn from the exact " +
          "shapes: each part as it is cut with its joint, hole and edge sizes on its own sheet, the dowels the joints add in " +
          "the schedule, numbered as the cut list is (an arrangement whose pieces all use them, such as a run of cabinets, is " +
          "one set: the run's elevations, each piece pulled apart, every part); if those shapes can't be had the " +
          "answer's plain_boards says why, and the parts are drawn as plain boards. A wall frame (make_wall_frame) or an " +
          "arrangement of them gets frame drawings instead, drawn from the same wall values as the model: the frame plan with " +
          "the sheet list, each wall seen from outside with its set-out, openings, levels and marked members, and the member " +
          "schedule. A roof frame (make_roof_frame), alone or in the arrangement with its walls, gets its own sheets: the roof " +
          "plan with the rafter centres, a section with an eave detail, each kind of rafter with its cuts and angles, and its " +
          "member schedule. A stair in the arrangement gets its own sheets too. Any other piece is an outline on the plan only. After a wall or roof " +
          "changes, bring it into the arrangement (change_arrangement refresh), then reissue with drawing: its number.",
        {
          model: z.string().optional(),
          drawing: z.string().optional().describe("The number of a drawing this is the next revision of"),
          title: z.string().max(80).optional().describe("e.g. 'Household cabinet'"),
          project: z.string().max(80).optional().describe("The job, e.g. 'Household project'"),
          client: z.string().max(80).optional(),
          finish: z.string().max(80).optional().describe("As they said it, e.g. '2 coats clear satin' (else TBC)"),
          materials: z
            .record(z.string().max(40), z.string().max(48))
            .optional()
            .describe('What it\'s made of as they\'d order it, e.g. {"all": "Tas oak, DAR"} or {"carcass": "18 HMR melamine, white", "back": "6 MDF"}: keyed by a part\'s name, a kind from the model (hardwood, pine, ply, mdf, steel) or "all"'),
          asked: z.boolean().optional().describe("true once you've used what they said (or asked): draw with that, TBC for the rest"),
          notes: z.array(z.string().max(160)).max(5).optional().describe("Extra notes for the drawing, e.g. a span table a size came from"),
          change: z.string().max(60).optional().describe("What changed, for the revision table"),
        },
        async (a) => {
          const r = await makeShopDrawing(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
      tool(
        "show_shop_drawing",
        "Put a shop drawing on their screen: by its number or words from its title, job or client ('the Household cabinet'); rev for " +
          "an earlier revision. With no words, or when several match, it shows the list of drawings by job with their revisions.",
        { query: z.string().optional(), rev: z.string().optional() },
        async (a) => {
          const r = showShopDrawing(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
      tool(
        "look_at_drawing",
        "See shop drawing sheets the way they'll print (A3), as pictures made here, to check what you drew " +
          "against what a finished set needs: every part sized, the joints shown and readable, nothing missing, overlapping or crowded. drawing: its " +
          "number (default: the one on their screen, or the one you made this turn); sheets: which ones, from 1 (default the " +
          "first four); box: with one sheet, [x0, y0, x1, y1] as fractions of the sheet to look closer at part of it.",
        {
          drawing: z.string().optional(),
          sheets: z.array(z.number().int().min(1).max(40)).min(1).max(6).optional(),
          box: z.array(z.number().min(0).max(1)).length(4).optional(),
        },
        async (a) => {
          const made = [...ctx.turn.items].reverse().map((id) => getItem(id)).find((it) => it?.kind === "shopdrawing");
          let d: Drawing | { error: string } = a.drawing ? drawingFor(ctx.turn, a.drawing, true) : made?.kind === "shopdrawing" ? (getDrawing(made.payload.drawing_id) ?? { error: "That drawing isn't kept any more." }) : drawingFor(ctx.turn, undefined, true);
          if ("error" in d) return err(d.error);
          d = d as Drawing;
          const refusal = drawingAccess(ctx.turn, d, true);
          if (refusal) return err(refusal);
          const rev = revisionsOf(d.id).at(-1)!;
          const want = (a.sheets ?? Array.from({ length: Math.min(4, rev.sheets.length) }, (_, i) => i + 1)).filter((n) => n <= rev.sheets.length);
          if (!want.length) return err(`${d.number} ${rev.rev} has ${rev.sheets.length} sheets.`);
          const box = a.box && want.length === 1 && a.box[2] > a.box[0] && a.box[3] > a.box[1] ? (a.box as [number, number, number, number]) : undefined;
          const pics: { n: number; png: Buffer }[] = [];
          for (const n of want) {
            const png = await sheetPicture(d.id, rev.rev, n, box ? 1600 : 2048, box);
            if (png) pics.push({ n, png });
          }
          if (!pics.length) return err("The sheets couldn't be drawn just now.");
          const tablesOn = (n: number) => (rev.sheets[n - 1]?.tables ? ` Tables: ${rev.sheets[n - 1].tables!.join(", ") || "none"}.` : "");
          const titles = pics.map((p) => `sheet ${p.n} of ${rev.sheets.length}: ${rev.sheets[p.n - 1]?.title ?? ""}. Views: ${rev.sheets[p.n - 1]?.views?.map((v) => `${v.id} ${v.title}`).join(", ") ?? "reissue this drawing to list its view names"}.${tablesOn(p.n)} Additions: ${addedText(rev.input.additions ?? [], p.n)}`.trim());
          return {
            content: [
              { type: "text" as const, text: `${d.number} revision ${rev.rev}, ${titles.join("; ")}${box ? ` (closer: ${box.join(", ")})` : ""}. Look for what a maker would need and can't find.` },
              ...pics.map((p) => ({ type: "image" as const, data: p.png.toString("base64"), mimeType: "image/png" })),
            ],
          };
        },
      ),
      tool(
        "preview_shop_drawing",
        "See what a shop drawing would come out as, without issuing it: its sheets as pictures (A3, as they'd print) and " +
          "every check's result, with no revision made and nothing kept. Use it when you're trying something (a change to the " +
          "model, a joint you've just named, a different material) and aren't sure it's what he wants yet; issue it with " +
          "make_shop_drawing once it is. model: its item id (default the one on their screen); drawing: the number of a drawing " +
          "already made from it, to preview its next issue; sheets: which to see, from 1 (default the first four).",
        {
          model: z.string().optional(),
          drawing: z.string().optional(),
          title: z.string().max(80).optional(),
          project: z.string().max(80).optional(),
          client: z.string().max(80).optional(),
          finish: z.string().max(80).optional(),
          materials: z.record(z.string().max(40), z.string().max(48)).optional(),
          notes: z.array(z.string().max(160)).max(5).optional(),
          // (four pictures at most: a tool result carries four)
          sheets: z.array(z.number().int().min(1).max(40)).min(1).max(4).optional(),
        },
        async (a) => {
          const r = await previewShopDrawing(ctx.turn, a);
          if ("error" in r) return err(r.error!);
          const { pictures, ...said } = r;
          return { content: [{ type: "text" as const, text: JSON.stringify(said, null, 2) }, ...pictures.map((p) => ({ type: "image" as const, data: p.png.toString("base64"), mimeType: "image/png" }))] };
        },
      ),
      tool(
        "record_joint",
        "Record how one joint of a model goes together, on the model as it is, without rebuilding it: name (what it's " +
          "called, e.g. 'corner half lap'), kind (a few words on what it is, e.g. 'each half 15 deep'), fixing (how it's held, " +
          "only as he said it, e.g. 'glued' or '2 M12 rods'; leave it out when nobody has said, and the drawing says 'to be " +
          "confirmed') and by (owner: he chose it; assistant: you did). Say which joint by detail (its letter on the drawing, " +
          "or in a preview when none is issued yet) or by parts (the two parts that meet). Every drawing made from the model after uses it: the joint " +
          "schedule, the detail's title, its fixing. Use it when a drawing calls a joint the wrong thing, or he tells you how " +
          "one is fixed or whose it is; then preview or reissue the drawing.",
        {
          model: z.string().optional(),
          drawing: z.string().optional(),
          detail: z.string().max(12).optional(),
          parts: z.array(z.string().max(60)).length(2).optional(),
          name: z.string().max(40).optional(),
          kind: z.string().max(60).optional(),
          fixing: z.string().max(60).optional(),
          by: z.enum(["owner", "assistant"]),
        },
        async (a) => {
          const r = recordJoint(ctx.turn, a);
          return "error" in r && r.error ? err(r.error) : json(r);
        },
      ),
      tool(
        "set_drawing_status",
        "Mark a shop drawing PRELIMINARY, FOR APPROVAL or FOR CONSTRUCTION, when they ask. It makes the next revision (the first " +
          "issue for approval is revision A) with the status on every sheet, and keeps the earlier ones. No drawing: the one on " +
          "their screen.",
        { drawing: z.string().optional(), status: z.enum(STATUS), note: z.string().max(60).optional().describe("For the revision table; default 'Issued for approval' etc.") },
        async (a) => {
          const r = await setDrawingStatus(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
      tool(
        "set_drawing_details",
        "Set what goes in the shop drawings' title block, when they tell you: company (the business name), line (one line " +
          "under it, e.g. a phone number or licence), logo (a PNG or JPEG file's path) and drawn_by (initials). null clears " +
          "one ('take the company name off'). Nothing is needed: with no company the project leads the title block. It's " +
          "kept for later drawings; one already made picks it up on its next revision.",
        { company: z.string().max(80).nullable().optional(), line: z.string().max(80).nullable().optional(), logo: z.string().max(500).nullable().optional(), drawn_by: z.string().max(6).nullable().optional() },
        async (a) => {
          const r = setDrawingDetails(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
      tool(
        "add_drawing_view",
        "Add a view to a shop drawing when they ask to see how something is made or for more detail, rather than describing " +
          "it: kind 'section' (part: the part to cut through, e.g. 'that shelf'; no part: through the middle of the whole " +
          "piece; way: across (default) or along), 'detail' (parts: the two parts that meet, e.g. ['back', 'side']; from: the " +
          "side it's seen from, e.g. 'above'), 'bigger' (detail: its letter, or 'that' for the one on their screen; or parts) " +
          "or '3d' (parts: which, none for the whole piece; apart: true to pull it apart). It's kept with the drawing for " +
          "every reissue, makes the next revision with a note ('Section D-D added') and puts that sheet up. If it says ask, " +
          "ask which they mean, naming the candidates; don't guess. Then say in one sentence what was added and on which sheet.",
        {
          drawing: z.string().optional().describe("The drawing's number; default the one on their screen"),
          kind: z.enum(["section", "detail", "bigger", "3d"]),
          part: z.string().max(60).optional(),
          way: z.enum(["across", "along"]).optional(),
          parts: z.array(z.string().max(60)).max(4).optional(),
          detail: z.string().max(20).optional(),
          from: z.enum(["above", "below", "front", "back", "left", "right"]).optional(),
          apart: z.boolean().optional(),
        },
        async (a) => {
          const r = await addDrawingView(ctx.turn, a);
          return "error" in r && r.error ? err(r.error) : json(r);
        },
      ),
      tool(
        "remove_drawing_view",
        "Take a view they asked for off a shop drawing: view is its name on the drawing ('section D', 'detail F', 'the 3D " +
          "view') or 'last' for the one added last. Makes the next revision with a note. The standard sheets always stay.",
        { drawing: z.string().optional(), view: z.string().max(40) },
        async (a) => {
          const r = await removeDrawingView(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
      tool(
        "export_shop_drawing",
        "Get a shop drawing's file for them: as 'pdf' (the set), 'dxf' (the drawing at 1:1 for CAD) or 'parts' (one DXF outline " +
          "per part for a CNC shop). It puts the drawing on their screen; its Share button sends the file from their phone, on " +
          "their tap only. You don't send it.",
        { drawing: z.string().optional(), rev: z.string().optional(), as: z.enum(["pdf", "dxf", "parts"]).optional() },
        async (a) => {
          const r = exportShopDrawing(ctx.turn, a);
          return "error" in r ? err(r.error!) : json(r);
        },
      ),
    ],
    // Showing only reads. Making and issuing write files: on a test turn only in dev (the dev data folder), and never the database.
    // Setting the details on a test turn keeps them for that run only, never the settings.
    // (a preview keeps nothing but pictures to look at, as look_at_drawing does)
    ["show_shop_drawing", "look_at_drawing", "preview_shop_drawing", "set_drawing_details", ...(DEV ? ["make_shop_drawing", "set_drawing_status", "export_shop_drawing", "add_drawing_view", "remove_drawing_view", "record_joint"] : [])],
  );

export const makeShopServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "shop", version: "0.1.0", alwaysLoad: true, tools: shopTools(ctx) });
