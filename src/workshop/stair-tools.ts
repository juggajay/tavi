// The table is a confirmation ticket for one exact proposal, including changes and retained overrides.
import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item, ModelPart } from "../shared/protocol.js";
import { bus } from "../events.js";
import { buildPart } from "../shared/model3d/build.js";
import { showTable } from "../brain/showTools.js";
import { showModel } from "../brain/modelTools.js";
import { getSetting } from "../store/proactive.js";
import { recentItems } from "../store/items.js";
import { STAIR_RECIPE } from "../store/model.js";
import { mayUseItem } from "../hq/ownership.js";
import { workshopModel } from "./tools.js";
import { STAIR, STAIR_OVERRIDE, StairError, makeStair, parseStair, resolveStair, type StairMade } from "./stair.js";
import { offerPreview, previewing } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
type Proposal = { input: Record<string, unknown>; owner: TurnInfo["bot"]; old?: { id: string; payload: string; superseded?: boolean } };
const proposals = new Map<string, Proposal>();
// Tickets live in this process. Track actual replacements for that same lifetime,
// including replacements published by another model tool; titles are not revision ids.
const replaced = new Set<string>();
bus.on("item", ({ replaces }) => {
  if (!replaces) return;
  replaced.add(replaces);
  for (const p of proposals.values()) if (p.old?.id === replaces) p.old.superseded = true;
});
const err = (s: string): never => { throw new StairError(s); };
const msg = (e: unknown) => e instanceof Error ? e.message : "The stair could not be made; check its values again.";
const text = (s: unknown) => typeof s === "string" ? s.trim() : "";
export const STAIR_COLUMNS = ["Stair", "What", "Understood", "From"];

/** Every changed member, including outline changes and machining with unchanged overall size. */
export function stairChangedParts(before: ModelPart[], after: ModelPart[]) {
  const was = new Map(before.map(p => [p.id, p])), now = new Map(after.map(p => [p.id, p]));
  const added = after.filter(p => !was.has(p.id)).map(p => `${p.id} (${p.name})`);
  const removed = before.filter(p => !now.has(p.id)).map(p => `${p.id} (${p.name})`);
  const moved: string[] = [], rotated: string[] = [], resized: string[] = [], recut: string[] = [];
  const same = isDeepStrictEqual;
  for (const p of after) {
    const q = was.get(p.id);
    if (!q) continue;
    if (!same(q.at ?? [0, 0, 0], p.at ?? [0, 0, 0])) moved.push(`${p.id} ${JSON.stringify(q.at ?? [0, 0, 0])} to ${JSON.stringify(p.at ?? [0, 0, 0])} mm`);
    if (!same(q.rot ?? [0, 0, 0], p.rot ?? [0, 0, 0])) rotated.push(p.id);
    if (!same(q.stock, p.stock) || !same(q.cuts ?? [], p.cuts ?? [])) {
      const a = buildPart(q).size, b = buildPart(p).size;
      if (!same(a, b)) resized.push(`${p.id} ${a.join(" x ")} to ${b.join(" x ")} mm`);
      // A changed profile or housing still matters when its enclosing size stays identical.
      recut.push(p.id);
    }
  }
  if (![added, removed, moved, rotated, resized, recut].some(xs => xs.length)) return "nothing moved";
  return { ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}), ...(moved.length ? { moved } : {}), ...(rotated.length ? { rotated } : {}), ...(resized.length ? { resized } : {}), ...(recut.length ? { recut } : {}) };
}

function withStyle(raw: Record<string, unknown>) {
  if (typeof raw.style !== "string") return raw;
  const name = raw.style.trim(), saved = getSetting(`wall_style:${name.toLowerCase()}`);
  if (!saved) return err(`The style ${name} is absent; give the stair members or a saved framing style with stair members.`);
  const s = JSON.parse(saved) as Record<string, unknown>;
  if (!s.stair) return err(`The style ${name} has no stair members; give the stair sizes on this proposal.`);
  return { ...raw, style: { name: s.name, from: s.from, stair: s.stair } };
}

export function mergeStairValues(old: Record<string, unknown>, given: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(old);
  for (const [k, v] of Object.entries(given)) {
    if (v === null) { delete out[k]; continue; }
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = mergeStairValues(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    else out[k] = structuredClone(v);
  }
  return out;
}

export const STAIR_CHANGE = z.object({ action: z.enum(["set", "override", "drop_override"]), stair: z.record(z.string(), z.unknown()).optional(), override: STAIR_OVERRIDE.optional(), number: z.number().int().optional() }).strict();
type Change = z.infer<typeof STAIR_CHANGE>;
function changedInput(old: Model, changes: Change[]) {
  if (old.payload.made_by?.recipe !== STAIR_RECIPE) return err("That model was not made by make_stair; give a stair made by this tool.");
  if (!changes.length) return err("No change was given; give set, override or drop_override.");
  let input = structuredClone(old.payload.made_by.params) as Record<string, unknown>;
  for (const raw of changes) {
    const checked = STAIR_CHANGE.safeParse(raw);
    if (!checked.success) return err("That change is not understood; give set, override or drop_override with its values.");
    const c = checked.data;
    if (c.action === "set") {
      if (!c.stair || !Object.keys(c.stair).length || "overrides" in c.stair) return err("Set needs stair values and cannot replace personal overrides; use override or drop_override for those.");
      input = mergeStairValues(input, c.stair);
    } else if (c.action === "override") {
      if (!c.override) return err("The override is missing; give its action and stringer id or position.");
      input.overrides = [...(input.overrides as unknown[] ?? []), c.override];
    } else {
      const list = [...(input.overrides as unknown[] ?? [])];
      if (c.number === undefined || c.number < 1 || c.number > list.length) return err("That override number is absent; give a number from the stair's retained overrides.");
      list.splice(c.number - 1, 1); input.overrides = list;
    }
  }
  return input;
}

export function stairRows(raw: Record<string, unknown>) {
  const r = resolveStair(parseStair(raw)), w = r.input, rows: string[][] = [];
  const row = (what: string, value: unknown, source: string) => rows.push([w.tag ?? "?", what, typeof value === "string" ? value : JSON.stringify(value), source]);
  const labels: Record<string, string> = {
    layout: "Flight layout", total_rise_mm: "Floor-to-floor rise", width_mm: "Stair width", going_mm: "Going wanted", run_available_mm: "Room along a flight", room_mm: "Room length and width", risers: "Riser count wanted", open_risers: "Open risers", top_tread: "Top tread",
    "strings.kind": "Stringer kind", "strings.size": "Stringer depth and thickness", "strings.count": "Stringer count", "strings.housing_depth_mm": "Housing depth", "strings.top_margin_mm": "String edge above nosings",
    "tread.thickness_mm": "Tread thickness", "tread.nosing_mm": "Tread nosing", riser_mm: "Riser thickness", carriage: "Centre carriage size",
    "landing.lower_risers": "Risers to landing", "landing.length_mm": "Framed landing length before nosing projection", "landing.gap_mm": "Gap between flights", "landing.deck_mm": "Landing deck thickness", "landing.trimmer": "Landing trimmer size", "landing.joist": "Landing joist size", "landing.spacing_mm": "Landing joist centres", "landing.support": "Landing supports", "landing.post": "Landing post size", ceiling_mm: "Ceiling above lower floor", upper_floor_depth_mm: "Upper floor depth", upper_floor_receiving_mm: "External upper floor receiving underside below finished floor",
  };
  const walk = (obj: Record<string, unknown>, path = "") => {
    for (const [k, v] of Object.entries(obj)) {
      if (["style", "overrides", "tag", "title", "from"].includes(k)) continue;
      const key = path + k;
      if (key === "guards" && Array.isArray(v)) {
        for (const g of w.guards ?? []) row(`Flight ${g.flight}, ${g.side} side`, [g.newel ? `newels ${g.newel.join(" x ")}, height ${g.newel_height_mm} from each base` : "", g.rail ? `rail ${g.rail.join(" x ")}, top ${g.height_mm} above nosings` : "", g.baluster ? `balusters ${g.baluster.join(" x ")} at ${g.spacing_mm} centres, first clear gap ${g.first_gap_mm ?? "?"} from lower newel inside face or flight start${g.rail ? "" : `, tops ${g.height_mm} above nosings`}` : ""].filter(Boolean).join("; "), r.from.guards ?? "given");
        continue;
      }
      if (v && typeof v === "object" && !Array.isArray(v)) walk(v as Record<string, unknown>, key + ".");
      else row(labels[key] ?? key.replace(/[._]/g, " "), key === "layout" && v === "quarter" ? "quarter turn to the left" : key === "layout" && v === "half" ? "dog-leg returning on the left" : Array.isArray(v) && v.every(x => typeof x === "number") ? v.join(" x ") : v, r.from[key] ?? r.from[path.slice(0, -1)] ?? (w.from ? `given (${w.from})` : "given"));
    }
  };
  walk(w as unknown as Record<string, unknown>);
  let made: StairMade | undefined, refused: string | undefined;
  if (!r.missing.length) {
    const built = makeStair(w);
    if ("error" in built) refused = built.error;
    else {
      made = built;
      row("Steps", `${built.facts.risers} risers; ${built.facts.goings} goings; ${built.facts.flights.map(f => `${f.id}: rise ${f.rise_mm}, going ${f.going_mm}, pitch ${f.pitch_deg}`).join("; ")}`, "shared stair calculator");
      row("Top tread", built.facts.flights.at(-1)!.top_tread, "given");
      row("Footprint", built.facts.footprint_mm, "measured solids including nosings and guards");
      row("Width means", built.facts.width_means, "maker convention");
      row("Members", `${built.facts.parts} real solids`, "maker");
      if (built.facts.landing) {
        row("Landing height", built.facts.landing.height_mm, "given risers to landing, shared rise");
        row("Landing deck size including nosing projection", built.facts.landing.size_mm, "measured deck solid");
      }
      for (const f of built.facts.flights) if (f.headroom) row(`${f.id} required opening`, `${f.headroom.opening_from_top_riser_mm} mm; starts at flight-local x ${f.headroom.opening_start_x_mm}; ${f.headroom.measured}`, "actual nosing line and supplied ceiling");
      for (const g of built.facts.guards) for (const c of g.checks) row(`Flight ${g.flight} ${g.side}: ${c.what}`, `${c.value}; ${c.limit}`, c.source);
      for (const o of built.facts.overrides) row(`Own change ${o.number}`, o.result, "retained override");
    }
  }
  for (const m of r.missing) row(m, "?", "missing");
  return { rows, missing: r.missing, refused, made };
}

export function checkStair(turn: TurnInfo, args: { stair?: Record<string, unknown>; item?: string; changes?: Change[] }) {
  let input: Record<string, unknown> = args.stair ?? {}, old: Model | undefined;
  try {
    if (args.item) {
      if (args.stair) return err("Give stair for a new model or item and changes for an existing stair; choose one proposal.");
      old = workshopModel(turn, args.item);
      if (replaced.has(old.id)) return err("That stair item has been replaced; give the current saved stair and check its changes again.");
      input = changedInput(old, args.changes ?? []);
    } else if (args.changes) return err("Changes need the saved stair item; give its item or exact name.");
    input = withStyle(input);
    const got = stairRows(input);
    const shown = showTable(turn, { title: `${text(input.title) || `Stair ${text(input.tag)}`} to check`, columns: STAIR_COLUMNS, rows: got.rows, source: "Stair proposal", note: got.refused ?? (got.missing.length ? "Give all missing values together, then check again." : "Nothing is saved as a model until you say yes."), quiet: !!got.made && previewing(turn, old) });
    if (!got.missing.length && !got.refused) {
      if (proposals.size >= 100) proposals.delete(proposals.keys().next().value!);
      proposals.set(shown.item.id, { input: structuredClone(input), owner: turn.bot, ...(old ? { old: { id: old.id, payload: JSON.stringify(old.payload) } } : {}) });
      // (a checked change to a stair he has open in the project space is drawn there before anything is saved)
      if (old && got.made) offerPreview(turn, { old, payload: got.made.payload, tool: "change_stair", how: `change_stair with check ${shown.item.id} and confirmed true` });
    }
    return { shown: shown.item.title, item: shown.item.id, check: shown.item.id, ...(got.missing.length ? { missing: got.missing, ask: "Ask for all missing values at once; never fill one in." } : {}), ...(got.refused ? { refused: got.refused } : {}), ...(got.made ? { facts: got.made.facts } : {}), next: got.missing.length || got.refused ? "Resolve these values and check again." : `Wait for his yes, then call ${old ? "change_stair" : "make_stair"} with this check and confirmed true.` };
  } catch (e) { return { refused: msg(e), next: "Correct the proposal and check again." }; }
}

function save(turn: TurnInfo, args: { check: string; confirmed: boolean }, change: boolean) {
  if (args.confirmed !== true) return err("The stair has no yes yet; ask him to confirm the checked table.");
  const proposal = proposals.get(args.check);
  if (!proposal || proposal.owner !== turn.bot) return err("That stair check is absent; check the stair again and wait for his yes.");
  if (!!proposal.old !== change) return err(`That check is for ${proposal.old ? "a change" : "a new stair"}; use ${proposal.old ? "change_stair" : "make_stair"}.`);
  let old: Model | undefined;
  if (proposal.old) {
    if (proposal.old.superseded || replaced.has(proposal.old.id)) return err("The stair changed after that table; check the changes again before confirming.");
    old = workshopModel(turn, proposal.old.id);
    if (JSON.stringify(old.payload) !== proposal.old.payload) return err("The stair changed after that table; check the changes again before confirming.");
  }
  const made = makeStair(proposal.input);
  if ("error" in made) return err(made.error);
  const shown = showModel(turn, { title: text(proposal.input.title) || old?.title || `Stair ${text(proposal.input.tag)}`, payload: made.payload, ...(old ? { replaces: old.id } : {}) }, change ? "change_stair" : "make_stair");
  if ("error" in shown) return err(shown.error);
  proposals.delete(args.check);
  const sets = old ? recentItems(500).flatMap(i => i.kind === "model" && i.payload.arrangement && mayUseItem(turn, i) ? i.payload.arrangement.pieces.filter(p => p.item === old!.id || p.title === old!.title).map(p => ({ item: i.id, arrangement: i.title, piece: p.name })) : []) : [];
  return { shown: shown.item.title, item: shown.item.id, facts: made.facts, ...(old ? { changed: stairChangedParts(old.payload.parts, made.payload.parts) } : {}), ...(sets.length ? { in_arrangements: sets, arrangement_note: "Use change_arrangement refresh on that piece to bring in this version." } : {}), clashes: shown.facts.clashes, check: "Read back these facts without doing sums; read any clashes and retained override failures first." };
}
export const makeStairModel = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, false);
export const changeStair = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, true);
const attempt = async (fn: () => unknown) => { try { return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] }; } catch (e) { return { content: [{ type: "text" as const, text: JSON.stringify({ error: msg(e) }) }] }; } };
const proposalShape = { ...STAIR.partial().shape, style: z.union([z.string(), STAIR.shape.style.unwrap()]).optional() };
export const stairTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool("check_stair", "Lay out a straight, quarter-turn or dog-leg timber stair and show its values and sources for his yes. Give stair for a new model, or item and changes for an existing stair. Every size, spacing, height and nosing comes from him, a drawing or a style; missing values come back together. Width is outside for cut strings, clear between housed strings. Sizes are [depth, thickness], tread and riser depths run along the flight; strings and rail depths are square to the slope. run_available_mm is the longest flight's riser-face run; room_mm includes all members. Landing lower_risers fixes its height; length_mm is the framed length before the lower-flight nosing projection. A below-floor top tread needs upper_floor_receiving_mm: the actual receiving underside below the finished upper floor; do not substitute tread thickness or soffit depth. Guards name stated flight sides and independently include newel, rail or baluster sizes: newels need newel_height_mm from each base; rails and balusters need height_mm above nosings; balusters need spacing_mm centres and first_gap_mm clear from the lower newel inside face, or flight start without a newel. All built clear bays including ends and supplied rail or baluster heights are checked. The first newel base is the lower floor, the last its tread underside. Unsupported shapes are refused. Returns a check ticket, missing values or a refusal and cutting facts; no model is saved.", { stair: z.object(proposalShape).optional(), item: z.string().optional(), changes: z.array(STAIR_CHANGE).optional() }, async a => attempt(() => checkStair(ctx.turn, a))),
  tool("make_stair", "After his yes to check_stair, save that exact proposal as one 3D stair. Give its check ticket and confirmed true only when he said yes. Every member is a solid with its actual cuts. Returns the saved item and facts: rise, going, pitch, counts, string lengths, square marks or housing positions and depths, throat, member sizes, landing framing, given headroom, datum and footprint. Read them back without sums.", { check: z.string(), confirmed: z.boolean() }, async a => attempt(() => makeStairModel(ctx.turn, a))),
  tool("change_stair", "After his yes to a check_stair table for item and changes, rebuild that exact checked proposal in place of the saved stair. Set merges named parameters; null removes an optional group. Overrides move, double, remove or add cut strings across a named flight; housed outer strings define the width. His retained overrides run on every rebuild, with failures reported. Returns the new item, facts, every added, removed, moved, rotated, resized or recut member id, and arrangements to refresh.", { check: z.string(), confirmed: z.boolean() }, async a => attempt(() => changeStair(ctx.turn, a))),
];
