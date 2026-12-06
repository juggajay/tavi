// Wall frames for the bots: framing styles kept in the settings store, the table he confirms before anything is built
// (check_walls), making a wall (make_wall_frame) and changing one by talking (change_wall_frame), which makes it again
// from what made_by keeps and says what moved. The maker itself is wall-frame.ts.
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item, ModelPart } from "../shared/protocol.js";
import { db } from "../store/db.js";
import { getSetting, setSetting } from "../store/proactive.js";
import { recentItems } from "../store/items.js";
import { WALL_RECIPE } from "../store/model.js";
import { mayUseItem } from "../hq/ownership.js";
import { showModel } from "../brain/modelTools.js";
import { showTable } from "../brain/showTools.js";
import { type OpeningInput, type Override, type WallInput, type WallMade, type WallStyle, MEETS, WallError, buildWall, makeWallFrame, memberText, parseStyle, parseWall, resolveWall, words } from "./wall-frame.js";
import { ROOF_MEMBERS_TOOL, type RoofStyle } from "./roof-input.js";
import { FLOOR_STYLE } from "./floor-frame.js";
import { STAIR_STYLE } from "./stair.js";
import { DECK_STYLE } from "./deck.js";
import { PERGOLA_STYLE } from "./pergola.js";
import { CEILING_MEMBERS } from "./ceiling-frame.js";
import { workshopModel } from "./tools.js";
import { checkedOnly } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
const KEY = "wall_style:";
const r1 = (v: number) => Math.round(v * 10) / 10;
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/* ---------------- framing styles ---------------- */

export function getStyle(name: string): WallStyle | null {
  const raw = getSetting(KEY + name.trim().toLowerCase());
  if (!raw) return null;
  try {
    return parseStyle(JSON.parse(raw));
  } catch {
    return null;
  }
}
export const styleNames = () => (db.prepare("SELECT value FROM settings WHERE key LIKE ? ORDER BY key").all(`${KEY}%`) as { value: string }[]).flatMap((r) => { try { return [String(JSON.parse(r.value).name)]; } catch { return []; } });
export const noStyle = (name: string) => { const all = styleNames(); return `There's no framing style "${name}". ${all.length ? `The styles are ${words(all)}.` : "None is saved yet: save one with save_wall_style."}`; };

/** Save a style: the values given replace those saved under its name, the rest stay; remove takes values out. */
export function saveStyle(a: Record<string, unknown> & { remove?: unknown }) {
  const { remove, ...given } = a;
  const name = text(given.name);
  if (!name) throw new WallError("Give the style a name, such as the job's name.");
  const old = getStyle(name);
  const merged: Record<string, unknown> = { ...(old ?? {}), ...given, name: old?.name ?? name };
  // Each recipe merges by named member group, retaining other supplied groups.
  const groups = ["roof", "floor", "stair", "deck", "pergola", "ceiling"] as const;
  for (const group of groups) if (old?.[group] && given[group] && typeof given[group] === "object") merged[group] = { ...old[group], ...(given[group] as object) };
  for (const k of Array.isArray(remove) ? remove : []) {
    const key = String(k);
    const group = groups.find(g => key.startsWith(`${g}.`));
    if (group && merged[group] && typeof merged[group] === "object") delete (merged[group] as Record<string, unknown>)[key.slice(group.length + 1)];
    else if (key !== "name") delete merged[key];
  }
  const style = parseStyle(merged);
  setSetting(KEY + name.toLowerCase(), JSON.stringify(style));
  return { saved: style.name, replaced: !!old, style: styleFacts(style), note: "A style holds only what you were told. Every wall made with it says where each size came from." };
}
/** A style in words, each value as given. */
export function styleFacts(s: WallStyle) {
  const jacks = s.jack_studs === undefined ? undefined : typeof s.jack_studs === "number" ? `${s.jack_studs} each side` : s.jack_studs.map((x) => `up to ${x.up_to}: ${x.count} each side`).join("; ");
  const set: [string, string | undefined][] = [
    ["from", s.from],
    ["studs", s.studs && `${s.studs[0]} x ${s.studs[1]}${s.spacing ? ` at ${s.spacing} centres` : ""}`],
    ["spacing", !s.studs && s.spacing ? `${s.spacing} centres` : undefined],
    ["set_out_from", s.set_out_from && `the ${s.set_out_from}`],
    ["bottom_plates", s.bottom_plates && `${s.bottom_plates.count} x ${s.bottom_plates.thickness} thick`],
    ["top_plates", s.top_plates && `${s.top_plates.count} x ${s.top_plates.thickness} thick`],
    ["noggings", s.noggings && (s.noggings.heights?.length ? `rows at ${s.noggings.heights.join(", ")}` : `${s.noggings.rows ?? 0} rows`) + (s.noggings.size ? `, ${s.noggings.size[0]} x ${s.noggings.size[1]}` : "") + (s.noggings.staggered ? ", staggered" : "")],
    ["corners", s.corners && Object.entries(s.corners).map(([k, v]) => `${k === "junction" ? "a junction in its side" : MEETS[k as keyof typeof MEETS]}: ${v} studs`).join("; ")],
    ["jamb_studs", s.jamb_studs === undefined ? undefined : `${s.jamb_studs} each side`],
    ["jack_studs", jacks],
    ["sill_trimmer", s.sill_trimmer && memberText(s.sill_trimmer)],
    ["width_is", s.width_is && (s.width_is === "clear" ? "the clear hole between the jack studs" : "between the jamb studs")],
    ["lintels", s.lintels?.length ? [...s.lintels].sort((p, q) => p.up_to - q.up_to).map((x) => `up to ${x.up_to}: ${memberText(x)}`).join("; ") : undefined],
    ["material", s.material],
    ["roof", s.roof && roofWords(s.roof)],
    ...(["floor", "stair", "deck", "pergola", "ceiling"] as const).map(group => [group, s[group] && memberWords(s[group])] as [string, string | undefined]),
  ];
  return { name: s.name, ...Object.fromEntries(set.filter(([, v]) => v !== undefined)) };
}
/** Supplied member fields in words, including nested set-out and join details. */
function memberWords(value: unknown): string {
  if (Array.isArray(value)) return value.map(memberWords).join(", ");
  if (value && typeof value === "object") return Object.entries(value).map(([key, v]) => `${key.replaceAll("_", " ")}: ${memberWords(v)}`).join("; ");
  return value === false ? "none" : String(value);
}

/** A style's roof members in words, each as given. */
function roofWords(r: RoofStyle) {
  const sz = (x?: number[]) => (x ? `${x[0]} x ${x[1]}` : "");
  const opt = <T>(v: T | false | undefined, f: (x: T) => string) => (v === false ? "none" : v === undefined ? undefined : f(v));
  const parts: [string, string | undefined][] = [
    ["rafters", r.rafters && [sz(r.rafters.size), r.rafters.spacing ? `at ${r.rafters.spacing} centres` : "", r.rafters.set_out_from ? `from the ${r.rafters.set_out_from}` : ""].filter(Boolean).join(" ")],
    ["ridge", r.ridge && sz(r.ridge.size)],
    ["hip", r.hip && sz(r.hip.size)],
    ["valley", r.valley && sz(r.valley.size)],
    ["eave overhang", r.eave_overhang === undefined ? undefined : String(r.eave_overhang)],
    ["tails", r.tail_cut],
    ["birdsmouth seat", r.seat === undefined ? undefined : String(r.seat)],
    ["verge", r.verge && [r.verge.overhang !== undefined ? `${r.verge.overhang} overhang` : "", r.verge.fly_rafter ? `fly rafter ${sz(r.verge.fly_rafter.size)}` : "", r.verge.outriggers ? `outriggers ${sz(r.verge.outriggers.size)}${r.verge.outriggers.spacing ? ` at ${r.verge.outriggers.spacing}` : ""}` : ""].filter(Boolean).join(", ")],
    ["ceiling joists", opt(r.ceiling_joists, (x) => `${sz(x.size)}${x.beside_rafters ? " beside every rafter" : x.spacing ? ` at ${x.spacing}` : ""}`)],
    ["collar ties", opt(r.collar_ties, (x) => `${sz(x.size)}${x.height !== undefined ? `, ${x.height} above the plate` : ""}${x.every ? `, every ${x.every === 1 ? "pair" : `${x.every} pairs`}` : ""}`)],
    ["gable studs", opt(r.gable_studs, (x) => `${sz(x.size)}${x.spacing ? ` at ${x.spacing}` : ""}`)],
    ["battens", opt(r.battens, (x) => `${sz(x.size)}${x.spacing ? ` at ${x.spacing}` : ""}`)],
    ["fascia", opt(r.fascia, (x) => sz(x.size))],
    ["underpurlins", opt(r.underpurlins, (x) => `${sz(x.size)}${x.at !== undefined ? `${x.size ? ", " : ""}${x.at === "mid" ? "half way up the rafters" : `${x.at} in from the wall`}` : ""}${x.rows && x.rows > 1 ? `, ${x.rows} rows` : ""}`)],
  ];
  return parts.filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => `${k}: ${v}`).join("; ");
}

/* ---------------- the wall as given to a tool ---------------- */

/** The wall a tool was given, with its style (by name) put in as it is saved now. */
function withStyle(raw: Record<string, unknown>, fallback?: string): Record<string, unknown> {
  const { style, ...rest } = raw;
  const name = text(style) || text(fallback);
  if (style && typeof style === "object") return raw;
  if (!name) return rest;
  const s = getStyle(name);
  if (!s) throw new WallError(`${text(rest.tag) || "The wall"}: ${noStyle(name)}`);
  return { ...rest, style: s };
}
const titleOf = (w: { tag?: unknown; title?: unknown }) => text(w.title) || `Wall ${text(w.tag)}`;

/** What the bot reads back about a wall: its facts, and the shape checks in a few words (no list of every part). */
function shownFacts(made: WallMade, item: Model, checked: { clashes: unknown[]; floating: string[]; warnings: string[] }) {
  return {
    shown: item.title,
    item: item.id,
    ...made.facts,
    ...(checked.clashes.length ? { clashes: checked.clashes } : {}),
    ...(checked.floating.length ? { floating: checked.floating } : {}),
    ...(checked.warnings.length ? { warnings: checked.warnings } : {}),
    check: checked.clashes.length || checked.floating.length ? "Read these before you speak." : "Every member touches the frame and nothing overlaps.",
  };
}

export function makeWall(turn: TurnInfo, a: Record<string, unknown>) {
  const input = withStyle(a);
  const made = makeWallFrame(input);
  if ("error" in made) throw new WallError(made.error);
  const shown = showModel(turn, { title: titleOf(input), payload: made.payload }, "make_wall_frame");
  if ("error" in shown) throw new WallError(shown.error);
  return shownFacts(made, shown.item, shown.facts);
}

/** The model on screen or named, as a wall the maker made. */
function wallModel(turn: TurnInfo, ref?: string): Model & { payload: { made_by: { recipe: string; params: Record<string, unknown> } } } {
  const m = workshopModel(turn, ref);
  if (m.payload.made_by?.recipe !== WALL_RECIPE) throw new WallError(`"${m.title}" wasn't made by make_wall_frame, so it can't be changed as a wall. Make it with make_wall_frame first.`);
  return m as never;
}

export const WALL_CHANGES = ["set", "add_opening", "change_opening", "remove_opening", "style", "override", "drop_override"] as const;
type Change = { action?: unknown; wall?: Record<string, unknown>; tag?: unknown; opening?: Record<string, unknown>; style?: unknown; override?: Override; number?: unknown };

/** Change a wall by talking: each change in order on what made_by keeps, then it is made again in the old one's place. */
export function changeWall(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const { old, made } = remadeWall(turn, a);
  const shown = showModel(turn, { title: old.title, payload: made.payload, replaces: old.id }, "change_wall_frame");
  if ("error" in shown) throw new WallError(shown.error);
  const sets = arrangementsWith(turn, old);
  return {
    ...shownFacts(made, shown.item, shown.facts),
    changed: changedParts(old.payload.parts, made.payload.parts),
    ...(sets.length ? { in_arrangements: sets, arrangement_note: "Those arrangements still show the wall as it was; nothing in them was changed. To bring this one in, use change_arrangement with refresh on that piece." } : {}),
  };
}
/** The same changes worked out and said, with nothing saved; drawn in his project space when he has the wall or its set open there. */
export function checkWallChange(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const { old, made } = remadeWall(turn, a);
  return checkedOnly(turn, { old, payload: made.payload, tool: "change_wall_frame", how: "change_wall_frame with the same item and changes, without check" }, { changed: changedParts(old.payload.parts, made.payload.parts) });
}
/** A wall with its changes applied in order and made again from what made_by keeps: nothing saved yet. */
function remadeWall(turn: TurnInfo, a: { item?: string; changes?: unknown }) {
  const old = wallModel(turn, a.item);
  const w = JSON.parse(JSON.stringify(old.payload.made_by.params)) as Record<string, unknown> & { openings?: OpeningInput[]; overrides?: Override[] };
  if (!Array.isArray(a.changes) || !a.changes.length) throw new WallError(`Say what to change: ${words([...WALL_CHANGES])}.`);
  const tagOf = () => text(w.tag) || "The wall";
  const find = (tag: unknown) => {
    const list = w.openings ?? [];
    const i = list.findIndex((o) => o.tag.toLowerCase() === text(tag).toLowerCase());
    if (i < 0) throw new WallError(`${tagOf()}: there's no opening "${text(tag)}".${list.length ? ` Its openings are ${words(list.map((o) => o.tag))}.` : " It has no openings."}`);
    return i;
  };
  for (const c of a.changes as Change[]) {
    const action = text(c?.action);
    if (action === "set") {
      const { style: _s, overrides: _o, ...rest } = c.wall ?? {};
      if (!Object.keys(rest).length) throw new WallError(`${tagOf()}: set needs wall: the values to change, such as { length: 5400 }.`);
      Object.assign(w, rest);
    } else if (action === "add_opening") {
      if (!c.opening) throw new WallError(`${tagOf()}: add_opening needs opening: its tag, offset, width, height and sill.`);
      w.openings = [...(w.openings ?? []), c.opening as OpeningInput];
    } else if (action === "change_opening") {
      const i = find(c.tag);
      w.openings![i] = { ...w.openings![i], ...(c.opening ?? {}) } as OpeningInput;
    } else if (action === "remove_opening") w.openings!.splice(find(c.tag), 1);
    else if (action === "style") {
      const name = text(c.style);
      if (!name) delete w.style;
      else {
        const s = getStyle(name);
        if (!s) throw new WallError(`${tagOf()}: ${noStyle(name)}`);
        w.style = s;
      }
    } else if (action === "override") {
      if (!c.override || typeof c.override !== "object") throw new WallError(`${tagOf()}: override needs { do, member, by, side or at }.`);
      w.overrides = [...(w.overrides ?? []), c.override];
    } else if (action === "drop_override") {
      const n = Number(c.number), list = w.overrides ?? [];
      if (!Number.isInteger(n) || n < 1 || n > list.length) throw new WallError(`${tagOf()}: ${list.length ? `there are ${list.length} of your own changes; say which by its number, 1 to ${list.length}` : "it has none of your own changes to drop"}.`);
      list.splice(n - 1, 1);
    } else throw new WallError(`"${action || "nothing"}" isn't a change. Use ${words([...WALL_CHANGES])}.`);
  }
  if (!w.openings?.length) delete w.openings;
  if (!w.overrides?.length) delete w.overrides;
  const made = makeWallFrame(w);
  if ("error" in made) throw new WallError(made.error);
  return { old, made };
}

/** What changed between the wall before and after, by member id, in a short form. */
export function changedParts(before: ModelPart[], after: ModelPart[]) {
  const was = new Map(before.map((p) => [p.id, p])), now = new Map(after.map((p) => [p.id, p]));
  const cap = (xs: string[]) => (xs.length > 15 ? [...xs.slice(0, 15), `and ${xs.length - 15} more`] : xs);
  const added = after.filter((p) => !was.has(p.id)).map((p) => `${p.id} (${p.name})`);
  const removed = before.filter((p) => !now.has(p.id)).map((p) => `${p.id} (${p.name})`);
  const moved: string[] = [], resized: string[] = [];
  for (const p of after) {
    const q = was.get(p.id);
    if (!q) continue;
    const [a, b] = [q.at ?? [0, 0, 0], p.at ?? [0, 0, 0]], d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const way = [d[0] ? `${r1(Math.abs(d[0]))} toward the ${d[0] > 0 ? "end" : "start"}` : "", d[2] ? `${r1(Math.abs(d[2]))} ${d[2] > 0 ? "up" : "down"}` : "", d[1] ? `${r1(Math.abs(d[1]))} across` : ""].filter(Boolean);
    if (way.length) moved.push(`${p.id} ${way.join(" and ")}`);
    const sz = (x: ModelPart) => (x.stock.type === "box" ? x.stock.size.map(r1).join(" x ") : "");
    if (sz(p) !== sz(q)) resized.push(`${p.id} ${sz(q)} to ${sz(p)}`);
  }
  if (!added.length && !removed.length && !moved.length && !resized.length) return "nothing moved";
  return { ...(added.length ? { added: cap(added) } : {}), ...(removed.length ? { removed: cap(removed) } : {}), ...(moved.length ? { moved: cap(moved) } : {}), ...(resized.length ? { resized: cap(resized) } : {}) };
}

/** The arrangements (made by this bot or that it may use) with a piece from this wall, by its item or its title. */
function arrangementsWith(turn: TurnInfo, wall: Model) {
  return recentItems(500).flatMap((i) => i.kind === "model" && i.payload.arrangement && mayUseItem(turn, i) ? i.payload.arrangement.pieces.filter((p) => p.item === wall.id || p.title.toLowerCase() === wall.title.toLowerCase()).map((p) => ({ arrangement: i.title, item: i.id, piece: p.name })) : []);
}

/* ---------------- the table he confirms first ---------------- */

const KEY_WORDS: Record<string, string> = { studs: "stud size", spacing: "spacing", set_out_from: "set-out end", bottom_plates: "bottom plates", top_plates: "top plates", noggings: "noggings", start: "start make-up", end: "end make-up", material: "timber" };
export const TABLE_COLUMNS = ["Wall", "What", "Offset", "Width", "Height", "Sill", "Head", "Members", "From"];

/** One wall's rows for the table: what will be built and where each value came from, and what's still missing. */
export function wallRows(raw: Record<string, unknown>): { rows: string[][]; missing: string[]; refused?: string; tag: string } {
  let w: WallInput;
  try {
    w = parseWall(raw);
  } catch (e) {
    return { rows: [], missing: [], refused: e instanceof Error ? e.message : String(e), tag: text(raw.tag) || "?" };
  }
  let res: ReturnType<typeof resolveWall>;
  try {
    res = resolveWall(w);
  } catch (e) {
    return { rows: [], missing: [], refused: e instanceof Error ? e.message : String(e), tag: w.tag };
  }
  const { r, missing } = res;
  let refused: string | undefined = res.refused[0];
  if (!missing.length && !refused) try { buildWall(r); } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  const st = w.style, styleLabel = st ? `style ${st.name}${st.from ? ` (${st.from})` : ""}` : "";
  const label = (src: string | undefined, own?: string) => (src === "given" ? `given${own ?? w.from ? ` (${own ?? w.from})` : ""}` : src?.startsWith("style ") ? styleLabel : src ?? "missing");
  const known = (k: string) => r.from[k] !== undefined;
  const groups = new Map<string, string[]>();
  groups.set(label("given"), ["length", "height"]);
  for (const k of Object.keys(KEY_WORDS)) { const g = label(r.from[k]); groups.set(g, [...(groups.get(g) ?? []), KEY_WORDS[k]]); }
  const fromCell = [...groups].map(([g, ks]) => `${g}: ${ks.join(", ")}`).join("; ");
  const end = (e: "start" | "end") => (known(e) ? `${w[e]?.meets ? `${MEETS[w[e]!.meets!]}, ` : ""}${r.ends[e]} ${r.ends[e] === 1 ? "stud" : "studs"}` : "?");
  const nog = !known("noggings") ? "noggings ?" : r.nog.heights.length ? `noggings at ${r.nog.heights.join(", ")} (${r.nog.size ? `${r.nog.size[0]} x ${r.nog.size[1]}` : "size ?"})` : "no noggings";
  const members = [
    `studs ${known("studs") ? `${r.D} x ${r.t}` : "?"} at ${known("spacing") ? r.s : "?"} from the ${r.setOut}`,
    `plates ${known("bottom_plates") ? `${r.bottom.count} x ${r.bottom.thickness}` : "?"} bottom, ${known("top_plates") ? `${r.top.count} x ${r.top.thickness}` : "?"} top`,
    nog,
    `start: ${end("start")}; end: ${end("end")}`,
  ].join("; ");
  const rows: string[][] = [[w.tag, "Wall", "", String(r1(w.length)), String(r1(w.height)), "", "", members, fromCell]];
  for (const j of r.junctions) rows.push([w.tag, `Junction${j.wall ? ` with ${j.wall}` : ""}`, String(r1(j.at)), String(r1(j.width)), "", "", "", `${j.studs} studs`, label(w.junctions?.find((x) => x.at === j.at)?.studs !== undefined ? "given" : st?.corners?.junction !== undefined ? `style ${st.name}` : undefined)]);
  for (const o of r.openings) {
    const need = (m: string) => missing.some((x) => x.includes(o.tag) && x.includes(m)) || o.src[m === "jamb" ? "jamb_studs" : m === "jack" ? "jack_studs" : m] === "refused";
    const frame = [`lintel ${need("lintel") ? "?" : memberText(o.lintelM)}`, `${need("jamb") ? "?" : o.jambs} jamb + ${need("jack") ? "?" : o.jacks} jack each side`, ...(o.kind === "window" ? [`sill trimmer ${o.sillM ? memberText(o.sillM) : "?"}`] : [])].join("; ");
    const srcs = new Map<string, string[]>();
    srcs.set(label("given", o.from), ["offset", "size"]);
    for (const [k, nm] of [["lintel", "lintel"], ["jamb_studs", "jambs"], ["jack_studs", "jacks"], ["sill_trimmer", "sill trimmer"], ["width_is", "what width means"]] as const) {
      if (k === "sill_trimmer" && o.kind !== "window") continue;
      const g = o.src[k] === "the usual meaning" ? "the usual meaning" : label(o.src[k], o.src[k] === "given" ? o.from : undefined);
      srcs.set(g, [...(srcs.get(g) ?? []), nm]);
    }
    rows.push([w.tag, `${o.tag} ${o.kind}`, String(r1(o.offset)), `${r1(o.width)} ${o.widthIs === "clear" ? "clear" : "between jambs"}`, String(r1(o.height)), String(r1(o.sill)), String(r1(o.head)), frame, [...srcs].map(([g, ks]) => `${g}: ${ks.join(", ")}`).join("; ")]);
  }
  return { rows, missing, refused, tag: w.tag };
}

/** The table of every wall about to be built, on his screen, for his yes. Nothing is built or saved. */
export function checkWalls(turn: TurnInfo, a: { walls?: unknown; style?: unknown; title?: unknown }) {
  if (!Array.isArray(a.walls) || !a.walls.length) throw new WallError("Give the walls to check: each with its tag, length, height and openings.");
  const all = a.walls.map((raw) => {
    try {
      return wallRows(withStyle((raw ?? {}) as Record<string, unknown>, text(a.style)));
    } catch (e) {
      return { rows: [], missing: [], refused: e instanceof Error ? e.message : String(e), tag: text((raw as { tag?: unknown })?.tag) || "?" };
    }
  });
  const missing = all.filter((x) => x.missing.length).map((x) => `${x.tag} needs ${words(x.missing)}`);
  const refused = all.flatMap((x) => (x.refused ? [x.refused] : []));
  const note = missing.length || refused.length ? `Not ready: ${[...missing, ...refused].join(". ")}.`.replace(/\.\./g, ".").slice(0, 600) : "Nothing is built until you say yes.";
  const { item, cut } = showTable(turn, { title: text(a.title) || "Walls to build", columns: TABLE_COLUMNS, rows: all.flatMap((x) => x.rows), note, source: "Wall frames to check" });
  return {
    shown: item.title,
    item: item.id,
    walls: all.length,
    ...(missing.length ? { missing, ask: "Ask him for all of these at once, in one question. Never fill one in yourself." } : {}),
    ...(refused.length ? { refused } : {}),
    ...(cut ? { cut } : {}),
    next: missing.length || refused.length ? "Sort these out, then check the walls again." : "Wait for his yes before make_wall_frame. If he changes something, check again.",
  };
}

/* ---------------- the tools ---------------- */

const n = z.number();
const sec = z.array(n).describe("[depth, thickness] in mm: depth across the wall, thickness along it, such as [90, 45]");
const member = z.object({ size: sec, pieces: n.optional().describe("how many pieces, such as 2 for 2/190 x 45"), on: z.enum(["edge", "flat"]).optional().describe("edge: depth upright; flat: depth across the wall") });
const plates = z.object({ count: n, thickness: n });
const noggings = z.object({ rows: n.optional().describe("rows spaced evenly up the studs"), heights: z.array(n).optional().describe("or each row's centre height above the floor"), size: sec.optional(), staggered: z.boolean().optional() });
const end = z.object({ meets: z.enum(["through", "between", "free"]).optional().describe("through: this wall runs past the other's face; between: it fits between other walls; free: nothing meets it"), studs: n.optional().describe("how many studs make up this end; else the style's corners for that kind") });
const opening = z.object({
  tag: z.string(),
  offset: n.describe("from the wall's start to the near side of the opening (its clear hole, or the jamb stud face with width_is between_jambs)"),
  width: n.describe("the clear hole between the jack studs under the lintel; the lintel sits on them and runs to the full-height jamb studs"),
  height: n.describe("from the floor (door) or the top of the sill trimmer (window) to the underside of the lintel"),
  sill: n.describe("from the floor to the top of the sill trimmer; 0 for a door"),
  width_is: z.enum(["clear", "between_jambs"]).optional().describe("only when the drawing measures the width between the full-height jamb studs; else leave it out"),
  lintel: member.optional(),
  jamb_studs: n.optional(),
  jack_studs: n.optional(),
  sill_trimmer: member.optional(),
  from: z.string().optional().describe("where its sizes came from, such as 'drawing A-04' or 'you said'"),
});
const shared = {
  studs: sec.optional(),
  spacing: n.optional().describe("stud centres in mm"),
  set_out_from: z.enum(["start", "end"]).optional().describe("which end the stud spacing is measured from"),
  bottom_plates: plates.optional(),
  top_plates: plates.optional(),
  noggings: noggings.optional(),
  material: z.enum(["pine", "hardwood", "oak", "walnut", "ply", "mdf", "steel", "concrete", "plain"]).optional(),
};
const wallShape = {
  tag: z.string().describe("The wall's tag, such as W1"),
  title: z.string().optional().describe("The saved model's name, unique to the job, such as 'Garden studio W1'; default 'Wall <tag>'"),
  length: n.describe("the frame's length, start to end, in mm"),
  height: n.describe("from the floor to the top of the top plate"),
  ...shared,
  style: z.string().optional().describe("A saved framing style's name; the wall's own values win over it"),
  start: end.optional(),
  end: end.optional(),
  junctions: z.array(z.object({ at: n.describe("from the wall's start to the near face of the wall meeting its side"), width: n.optional().describe("that wall's thickness; default this wall's"), studs: n.optional(), wall: z.string().optional() })).optional(),
  openings: z.array(opening).optional(),
  outside: z.enum(["right", "left"]).optional().describe("which face is outside, walking from start to end; default right"),
  from: z.string().optional().describe("where the wall's own facts came from, such as 'drawing A-02' or 'you said'"),
};
const styleShape = {
  name: z.string(),
  from: z.string().optional().describe("where its values came from, such as 'drawing A-04' or 'you said'"),
  ...shared,
  corners: z.object({ through: n.optional(), between: n.optional(), free: n.optional(), junction: n.optional() }).optional().describe("how many studs at an end that runs through, fits between, or is free, and at a junction in a wall's side"),
  jamb_studs: n.optional(),
  jack_studs: z.union([n, z.array(z.object({ up_to: n, count: n }))]).optional().describe("a number, or by opening width: [{ up_to: 1900, count: 1 }, { up_to: 3000, count: 2 }]"),
  sill_trimmer: member.optional(),
  width_is: z.enum(["clear", "between_jambs"]).optional(),
  lintels: z.array(z.object({ up_to: n, size: sec, pieces: n.optional(), on: z.enum(["edge", "flat"]).optional() })).optional().describe("by clear opening width: [{ up_to: 1200, size: [140, 45], pieces: 2, on: 'edge' }, ...]; a wider opening is refused"),
  roof: z.object(ROOF_MEMBERS_TOOL).optional().describe("the job's roof members, as make_roof_frame takes them (rafters, ridge, hip, valley, overhangs, tail cut, joists, ties, studs, battens, fascia, underpurlins); each given replaces the saved one of the same name"),
  floor: FLOOR_STYLE.optional(),
  stair: STAIR_STYLE.optional(),
  deck: DECK_STYLE.optional(),
  pergola: PERGOLA_STYLE.optional(),
  ceiling: z.object(CEILING_MEMBERS).strict().optional(),
  remove: z.array(z.string()).optional().describe("values to take out of the saved style; recipe.member removes one group, such as ceiling.battens or floor.rim"),
};
const change = z.object({
  action: z.enum(WALL_CHANGES),
  wall: z.object(Object.fromEntries(Object.entries(wallShape).filter(([k]) => k !== "style").map(([k, v]) => [k, (v as z.ZodTypeAny).optional()]))).optional().describe("set: the wall's values to change"),
  tag: z.string().optional().describe("change_opening, remove_opening: the opening's tag"),
  opening: opening.partial().optional().describe("add_opening: the whole opening; change_opening: only what changes"),
  style: z.string().optional().describe("style: a saved style's name as it is saved now; empty takes the style off"),
  override: z.object({ do: z.enum(["move", "double", "remove", "add"]), member: z.string().optional().describe("the member's id, such as s1350 or n1-s450 (row 1, the bay after s450)"), by: n.optional().describe("move: mm along the wall, plus toward its end, minus toward its start"), side: z.enum(["start", "end"]).optional().describe("double: which side the new stud goes"), at: n.optional().describe("add: the new stud's centre from the wall's start") }).optional(),
  number: n.optional().describe("drop_override: its number in the overrides list"),
});

const attempt = async (run: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await run(), null, 2) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : "That could not be finished." }) }] };
  }
};

export const wallTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool("check_walls", "Put the walls about to be built on the owner's screen as one table, before anything is built: per wall its length, height, stud size and spacing, plates, noggings and end make-up; per opening its offset, width, height, sill, head and framing; and where each value came from (the wall's from, a style, or assumed). Give every wall as make_wall_frame takes it. Anything missing or impossible comes back listed, to ask him all at once. Nothing is built or saved. Wait for his yes before make_wall_frame.",
    { title: z.string().optional(), style: z.string().optional().describe("A style for every wall that doesn't name its own"), walls: z.array(z.object(wallShape)) },
    async (a) => attempt(() => checkWalls(ctx.turn, a))),
  tool("make_wall_frame", "Build one wall frame as a 3D model from its description, after he said yes to check_walls: studs on the set-out, plates, noggings, and each opening framed with jamb studs, jack studs under the lintel, the lintel, a sill trimmer for a window and short studs above and below. Sizes in mm. The wall runs along x from its start; its thickness is y; z is up from the floor. An opening's width is its clear hole between the jack studs under the lintel (the lintel sits on them and runs to the full-height jamb studs); give width_is between_jambs only when the drawing measures it between the jamb studs. Each end needs its make-up (meets through, between or free, and the style's or its own stud count), and the studs need the end they are set out from (else the start, said as assumed): when the drawings don't settle these, ask him once. Every member size comes from the wall or its style; one that neither gives is refused and named, never guessed. It is saved and shown, and the result gives its size, members by name, stud centres from the start, each opening's clear hole and the members framing it, what was left out of the set-out and why, and anything assumed.",
    wallShape, async (a) => attempt(() => makeWall(ctx.turn, a))),
  tool("change_wall_frame", "Change a wall made by make_wall_frame and make it again in the old one's place: give its item or exact name, or use the one on screen. Changes run in order: set (any of the wall's values), add_opening, change_opening (move or resize it by tag), remove_opening, style (switch to a saved style as it is now, or none), override (his own change to one member: move a stud by mm along the wall, double a stud, remove a stud or nogging, or add a stud at a point) and drop_override (by its number). His own changes stay with the wall and are done again every time it is made; one that no longer fits is said, not dropped. The result says which members were added, removed or moved, and whether the wall is a piece in an arrangement. check true only works it out and says what would change: nothing is saved, and in his project space it is drawn for him to Apply or refuse; after his yes send the same changes without check.",
    { item: z.string().optional(), changes: z.array(change), check: z.boolean().optional().describe("true: say what would change and save nothing") }, async (a) => attempt(() => (a.check === true ? checkWallChange(ctx.turn, a) : changeWall(ctx.turn, a)))),
  tool("save_wall_style", "Save a framing style: the values a job's walls share (stud size and spacing, set-out end, plates, noggings, corner make-up, jamb and jack studs, sill trimmer, and a lintel table by opening width), and in roof the members its roofs share (rafters, ridge, hip, valley, overhangs, tail cut, joists, ties, gable studs, battens, fascia) for make_roof_frame. Only what he said or the drawings give: a new style holds no sizes until you put them in, and you never add one he didn't give. Values given replace the saved ones of the same name; the rest stay. Also save supplied floor, stair, deck, pergola and ceiling member groups for their makers; remove recipe.member takes one group out. Each model's own values win over its style.",
    styleShape, async (a) => attempt(() => saveStyle(a))),
  tool("wall_styles", "The saved framing styles, including supplied roof, floor, stair, deck, pergola and ceiling members: with no name, their names; with a name, that style's values in words.", { name: z.string().optional() }, async (a) => attempt(() => {
    if (!text(a.name)) return { styles: styleNames() };
    const s = getStyle(text(a.name));
    if (!s) throw new WallError(noStyle(text(a.name)));
    return styleFacts(s);
  })),
];
