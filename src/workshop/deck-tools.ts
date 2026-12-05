// The six outdoor tools. Registration is deliberately left for the shared-list merge.
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { getItem, recentItems } from "../store/items.js";
import { getSetting } from "../store/proactive.js";
import { DECK_RECIPE, PERGOLA_RECIPE } from "../store/model.js";
import { mayUseItem } from "../hq/ownership.js";
import { showModel } from "../brain/modelTools.js";
import { showTable } from "../brain/showTools.js";
import { buildModel } from "../shared/model3d/build.js";
import { workshopModel } from "./tools.js";
import { changedParts } from "./wall-tools.js";
import { DECK, DECK_STYLE, makeDeck, parseDeck, resolveDeck, retainedOverride } from "./deck.js";
import { PERGOLA, PERGOLA_STYLE, makePergola, parsePergola, resolvePergola } from "./pergola.js";
import { fail, merge, override, parse } from "./outdoor.js";
import { offerPreview, previewing } from "../gateway/preview.js";

type Kind = "deck" | "pergola";
type Model = Extract<Item, { kind: "model" }>;
const recipe = (kind: Kind) => kind === "deck" ? DECK_RECIPE : PERGOLA_RECIPE;
const txt = (v: unknown) => typeof v === "string" ? v.trim() : "";
const canonical = (x: unknown): unknown => Array.isArray(x) ? x.map(canonical) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)])) : x;
const fingerprint = (kind: Kind, x: unknown) => createHash("sha256").update(kind + JSON.stringify(canonical(x))).digest("hex");
const changesSchema = z.array(z.discriminatedUnion("action", [
  z.object({ action: z.literal("set"), values: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal("override"), override }).strict(),
  z.object({ action: z.literal("drop_override"), number: z.number().int().min(1) }).strict(),
  z.object({ action: z.literal("style"), style: z.union([z.string(), z.record(z.string(), z.unknown())]) }).strict(),
])).min(1).max(60);

function withStyle(kind: Kind, raw: Record<string, unknown>) {
  if (typeof raw.style !== "string") return raw;
  const name = raw.style.trim();
  if (!name) { const { style: _s, ...rest } = raw; return rest; }
  const saved = getSetting(`wall_style:${name.toLowerCase()}`);
  if (!saved) fail(`The framing style ${name} is not saved; give the member sizes or a saved style name.`);
  let s: Record<string, unknown>;
  try { s = JSON.parse(saved!) as Record<string, unknown>; } catch { return fail("The framing style cannot be read; give its member sizes again."); }
  if (!s[kind]) fail(`The framing style ${name} has no ${kind} members; give them explicitly until the style extension is merged.`);
  const values = parse(kind === "deck" ? DECK_STYLE : PERGOLA_STYLE as z.ZodType<unknown>, s![kind]);
  return { ...raw, style: { name, ...(s!.from ? { from: s!.from } : {}), [kind]: values } };
}
function model(kind: Kind, turn: TurnInfo, ref: unknown) {
  const m = workshopModel(turn, txt(ref) || undefined);
  if (m.payload.made_by?.recipe !== recipe(kind)) fail(`This model was not made by make_${kind}; give a saved ${kind} from that maker.`);
  return m;
}
function changedInput(kind: Kind, turn: TurnInfo, a: Record<string, unknown>) {
  const old = model(kind, turn, a.item);
  let values = structuredClone(old.payload.made_by!.params) as Record<string, unknown>;
  const changes = parse(changesSchema, a.changes);
  for (const c of changes) {
    if (c.action === "set") {
      if (["overrides", "style"].some(k => k in c.values)) fail("Use override or style as the change action; give other values with set.");
      values = merge(values, c.values);
    } else if (c.action === "override") {
      const list = values.overrides as z.infer<typeof retainedOverride>[] ?? [];
      // Include stale references, so a later copy cannot acquire a removed copy's identity.
      const used = list.flatMap((o, i) => [o.copy_number ?? i + 1, ...[...(o.member ?? "").matchAll(/-d(\d+)/g)].map(m => Number(m[1]))]);
      const added = c.override.do === "double" ? { ...c.override, copy_number: Math.max(list.length, ...used) + 1 } : c.override;
      values.overrides = [...list, added];
    } else if (c.action === "drop_override") {
      const list = values.overrides as z.infer<typeof retainedOverride>[] ?? [];
      if (c.number > list.length) fail(`There is no override ${c.number}; give a number from the saved overrides list.`);
      list.forEach((o, i) => { if (o.do === "double") o.copy_number ??= i + 1; });
      list.splice(c.number - 1, 1); if (!list.length) delete values.overrides;
    } else {
      delete values.style;
      values = withStyle(kind, { ...values, style: c.style });
    }
  }
  return { old, values };
}
function prepare(kind: Kind, turn: TurnInfo, a: Record<string, unknown>) {
  const { confirmed: _c, check_item: _i, item, changes, ...rest } = a;
  if (changes !== undefined) {
    if (Object.keys(rest).length) fail("Give either a new structure or an item with changes; check the proposed change on its own.");
    return changedInput(kind, turn, { item, changes }).values;
  }
  if (item !== undefined) fail("Give changes with the saved item, or give the new structure's values.");
  return withStyle(kind, rest);
}
const make = (kind: Kind, values: unknown) => kind === "deck" ? makeDeck(values) : makePergola(values);

export function checkOutdoor(kind: Kind, turn: TurnInfo, a: Record<string, unknown>) {
  let rows: string[][] = [], missing: string[] = [], refused: string | undefined, hash: string | undefined;
  let overrides: { number: number; result: string }[] = [];
  let change: { old: Model; payload: Model["payload"] } | undefined;
  try {
    const values = prepare(kind, turn, a);
    const resolved = kind === "deck" ? resolveDeck(parseDeck(values)) : resolvePergola(parsePergola(values));
    missing = resolved.missing;
    const flatten = (o: unknown, prefix: string): void => {
      if (prefix === "overrides" && Array.isArray(o)) o = o.map(({ copy_number: _identity, ...edit }: z.infer<typeof retainedOverride>) => edit);
      if (o && typeof o === "object" && !Array.isArray(o)) {
        for (const [k, v] of Object.entries(o)) if (!["style", "title", "from"].includes(k)) flatten(v, prefix ? `${prefix}.${k}` : k);
      } else rows.push([prefix.replaceAll(".", " "), Array.isArray(o) ? JSON.stringify(o) : String(o), resolved.from[prefix] ?? "given"]);
    };
    flatten(resolved.input, "");
    for (const m of missing) rows.push([m, "?", "missing"]);
    if (!missing.length) {
      const made = make(kind, values);
      if ("error" in made) refused = made.error;
      else {
        hash = fingerprint(kind, made.payload.made_by!.params);
        if (a.changes !== undefined) change = { old: model(kind, turn, a.item), payload: made.payload };
        overrides = made.facts.overrides;
        for (const o of overrides) rows.push([`Override ${o.number} result`, o.result, "worked out"]);
        rows.push(["Members", Object.entries(made.facts.counts).map(([k, n]) => `${k}: ${n}`).join("; "), "worked out"]);
        if ("board_fit" in made.facts) {
          const f = made.facts.board_fit;
          rows.push(["Board fit", `${f.fit.replace("_", " ")}: ${f.rows} rows at a ${f.gap_mm} gap, first row ${f.first_row_width_mm} wide, last ${f.last_row_width_mm}. ${f.why ?? ""} ${f.others}`.replace(/\s+/g, " ").trim(), f.how === "stated" ? "given" : "worked out"]);
        }
        if ("omitted" in made.facts) for (const s of made.facts.omitted) rows.push(["Joist left out or moved", s, "worked out"]);
        if ("board_family" in made.facts && made.facts.board_family) rows.push(["Boards counted separately", made.facts.board_family.note, "maker limit"]);
        rows.push(["Measured", made.facts.measured, "maker"]);
      }
    }
  } catch (e) { refused = e instanceof Error ? e.message : String(e); }
  const note = refused ?? (missing.length ? `Give all missing values together: ${missing.join(", ")}.` : `Nothing is saved as a model until your yes; check:${hash}`);
  const shown = showTable(turn, { title: `${kind === "deck" ? "Deck" : "Pergola"} to check`, columns: ["What", "Understood", "From"], rows: rows.length ? rows : [[kind, "?", "missing"]], note, source: `${kind} maker check`, quiet: !!hash && previewing(turn, change?.old) });
  // (a checked change to a deck or pergola he has open in the project space is drawn there before anything is saved)
  if (hash && change) offerPreview(turn, { old: change.old, payload: change.payload, tool: `change_${kind}`, how: `change_${kind} with the same item and changes, check_item ${shown.item.id} and confirmed true` });
  return { shown: shown.item.title, item: shown.item.id, rows, overrides, ...(missing.length ? { missing, ask: "Ask for all missing values at once, in one question." } : {}), ...(refused ? { refused } : {}), ready: !!hash, next: hash ? `Wait for his yes, then call make_${kind} or change_${kind} with confirmed true and check_item ${shown.item.id}; changing any value needs a fresh check.` : `Correct these values, then check_${kind} again.` };
}

function confirmation(kind: Kind, turn: TurnInfo, a: Record<string, unknown>, params: unknown) {
  if (a.confirmed !== true) fail(`Nothing is built before your yes; use check_${kind} and confirm its table first.`);
  const table = getItem(txt(a.check_item));
  if (!table || table.kind !== "table" || !mayUseItem(turn, table) || !table.payload.note?.endsWith(`check:${fingerprint(kind, params)}`)) fail(`These values do not match a ready check; use check_${kind} again and confirm that table.`);
}
function shownResult(kind: Kind, turn: TurnInfo, a: Record<string, unknown>, old?: Model) {
  if (a.confirmed !== true) fail(`Nothing is built before your yes; use check_${kind} and confirm its table first.`);
  if (!old && a.changes !== undefined) fail(`Use change_${kind} for a saved model; give a new structure's values to make_${kind}.`);
  const values = prepare(kind, turn, a), made = make(kind, values);
  if ("error" in made) return fail(made.error);
  confirmation(kind, turn, a, made.payload.made_by!.params);
  const shown = showModel(turn, { title: old?.title ?? (txt(values.title) || `${kind === "deck" ? "Deck" : "Pergola"} ${txt(values.tag)}`), payload: made.payload, ...(old ? { replaces: old.id } : {}) }, old ? `change_${kind}` : `make_${kind}`);
  if ("error" in shown) return fail(shown.error);
  const sets = old ? recentItems(500).flatMap(i => i.kind === "model" && i.payload.arrangement && mayUseItem(turn, i) ? i.payload.arrangement.pieces.filter(p => p.item === old.id || p.title === old.title).map(p => ({ item: i.id, arrangement: i.title, piece: p.name })) : []) : [];
  const placement = { at: buildModel(made.payload).bbox.min, turn: 0 };
  return { shown: shown.item.title, item: shown.item.id, facts: made.facts, arrangement_placement: placement, ...(old ? { changed: changedParts(old.payload.parts, made.payload.parts) } : {}), ...(sets.length ? { in_arrangements: sets, arrangement_note: "Use change_arrangement refresh on the named piece; for a piece placed at its wall datum, follow refresh with move using arrangement_placement to retain that datum when its footprint changes." } : {}), check: `Read the counts, lengths, positions and angles from facts; spans are numbers only, measured between final contacting supports. Use joist_supports for each deck joist or spans_mm.by_beam and by_rafter for each pergola member; an empty clear_mm list has no between-support interval. Use every rafter_groups entry for pergola cutting lengths and cuts; rafters covers only the generated profile, excluding added members with different stock.${kind === "deck" ? " Tell him which board fit facts.board_fit used, why when it was chosen, and offer the others it lists; tell him each joist facts.omitted says was left out or moved." : ""}`, geometry_checks: { clashes: shown.facts.clashes, warnings: shown.facts.warnings } };
}
export const checkDeck = (turn: TurnInfo, a: Record<string, unknown>) => checkOutdoor("deck", turn, a);
export const checkPergola = (turn: TurnInfo, a: Record<string, unknown>) => checkOutdoor("pergola", turn, a);
export const makeDeckTool = (turn: TurnInfo, a: Record<string, unknown>) => shownResult("deck", turn, a);
export const makePergolaTool = (turn: TurnInfo, a: Record<string, unknown>) => shownResult("pergola", turn, a);
export const changeDeck = (turn: TurnInfo, a: Record<string, unknown>) => shownResult("deck", turn, a, model("deck", turn, a.item));
export const changePergola = (turn: TurnInfo, a: Record<string, unknown>) => shownResult("pergola", turn, a, model("pergola", turn, a.item));

const attempt = async (run: () => unknown) => { try { return { content: [{ type: "text" as const, text: JSON.stringify(await run()) }] }; } catch (e) { return { content: [{ type: "text" as const, text: JSON.stringify({ error: e instanceof Error ? e.message : "Give the values again." }) }] }; } };
export const deckTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => (["deck", "pergola"] as const).flatMap(kind => {
  const schema = kind === "deck" ? DECK : PERGOLA;
  const shape = { ...schema.shape, tag: schema.shape.tag.optional(), style: z.union([z.string(), schema.shape.style]).optional(), item: z.string().optional(), changes: changesSchema.optional(), confirmed: z.boolean().optional(), check_item: z.string().optional() };
  // (how deck rows fill the width, and joists left out beside a fixed member: said to the bot for decks only)
  const deckWords = kind === "deck" ? " Board rows: boards.fit from_start (full rows from the start edge, the last ripped to what is left), even_gap (whole boards, the gap changed to fit) or balanced (the stated gap, first and last rows ripped alike, each at least half a board). Unstated, straight boards whose last row would be under half a board get even_gap if the gap moves 1.5 mm or less, else balanced. Say which fit facts.board_fit used and offer the others. A joist closer than its own thickness to an end or rim joist, or one he placed, is left out and the next ones may move a little to share the space: say what facts.omitted lists." : "";
  return [
    tool(`check_${kind}`, `Show what was understood and its sources before building a ${kind}; list all missing values together and wait for his yes; for a change give item and changes instead of new values.${deckWords}`, shape, async a => attempt(() => checkOutdoor(kind, ctx.turn, a))),
    tool(`make_${kind}`, `Build one saved ${kind} after his yes to the matching check table: confirmed true and check_item are required; mm only; never choose member sizes, grid, spacing, height or overhang; read the returned facts without doing sums; decks have no stairs or balustrades.${deckWords}`, shape, async a => attempt(() => shownResult(kind, ctx.turn, a))),
    tool(`change_${kind}`, `Rebuild a saved ${kind} from its kept parameters after checking and confirming the changes; set values, override a member (move, double, remove or add), drop_override by number or style; overrides are replayed on each rebuild, and an edit that no longer fits is reported and kept.${kind === "deck" ? " Set boards.fit to change how the rows fill the width. A joist he moves or doubles is his: it stays where he put it, measured from its stated centre." : ""}`, { item: z.string().optional(), changes: changesSchema, confirmed: z.boolean().optional(), check_item: z.string().optional() }, async a => attempt(() => shownResult(kind, ctx.turn, a, model(kind, ctx.turn, a.item)))),
  ];
});
