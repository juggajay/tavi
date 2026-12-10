// The cabinet maker's tools: check_cabinet lays the cabinet out as a table of what was understood and where each value
// came from (his words, a default, or a common hardware value), with the CAD engine's word on its joints, and keeps that
// exact proposal as a ticket; make_cabinet and change_cabinet save it after his yes.
import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item, ModelPart } from "../shared/protocol.js";
import { bus } from "../events.js";
import { buildPart } from "../shared/model3d/build.js";
import { showTable } from "../brain/showTools.js";
import { cadChecked, showModel } from "../brain/modelTools.js";
import { recentItems } from "../store/items.js";
import { CABINET_RECIPE } from "../store/model.js";
import { mayUseItem } from "../hq/ownership.js";
import { cadModel } from "../cad/service.js";
import { joineryFacts } from "../cad/facts.js";
import { workshopModel } from "./tools.js";
import { CABINET, CABINET_WORDS, CabinetError, HARDWARE, HARDWARE_WORDS, buildCabinet, makeCabinet, parseCabinet, resolveCabinet, type CabinetMade } from "./cabinet.js";
import { offerPreview, previewing } from "../gateway/preview.js";

type Model = Extract<Item, { kind: "model" }>;
type Proposal = { input: Record<string, unknown>; owner: TurnInfo["bot"]; old?: { id: string; payload: string; superseded?: boolean } };
const proposals = new Map<string, Proposal>();
// (tickets live in this process; a replacement by any tool makes a ticket on the old model stale)
const replaced = new Set<string>();
bus.on("item", ({ replaces }) => {
  if (!replaces) return;
  replaced.add(replaces);
  for (const p of proposals.values()) if (p.old?.id === replaces) p.old.superseded = true;
});
const err = (s: string): never => {
  throw new CabinetError(s);
};
const msg = (e: unknown) => (e instanceof Error ? e.message : "The cabinet could not be made; check its values again.");
const text = (s: unknown) => (typeof s === "string" ? s.trim() : "");
export const CABINET_COLUMNS = ["What", "Understood", "From"];

/** Every part added, removed, moved or recut (a changed joint, hole or edge counts, even at the same size). */
export function cabinetChangedParts(before: ModelPart[], after: ModelPart[]) {
  const was = new Map(before.map((p) => [p.id, p])),
    now = new Map(after.map((p) => [p.id, p]));
  const added = after.filter((p) => !was.has(p.id)).map((p) => `${p.id} (${p.name})`);
  const removed = before.filter((p) => !now.has(p.id)).map((p) => `${p.id} (${p.name})`);
  const moved: string[] = [],
    resized: string[] = [],
    recut: string[] = [];
  const same = isDeepStrictEqual;
  for (const p of after) {
    const q = was.get(p.id);
    if (!q) continue;
    if (!same(q.at ?? [0, 0, 0], p.at ?? [0, 0, 0])) moved.push(`${p.id} ${JSON.stringify(q.at ?? [0, 0, 0])} to ${JSON.stringify(p.at ?? [0, 0, 0])} mm`);
    const a = buildPart(q).size,
      b = buildPart(p).size;
    if (!same(a, b)) resized.push(`${p.id} ${a.join(" x ")} to ${b.join(" x ")} mm`);
    if (!same(q.stock, p.stock) || !same(q.cuts ?? [], p.cuts ?? []) || !same(q.joints ?? [], p.joints ?? []) || !same(q.holes ?? [], p.holes ?? []) || !same(q.edges ?? [], p.edges ?? [])) recut.push(p.id);
  }
  if (![added, removed, moved, resized, recut].some((xs) => xs.length)) return "nothing moved";
  return { ...(added.length ? { added } : {}), ...(removed.length ? { removed } : {}), ...(moved.length ? { moved } : {}), ...(resized.length ? { resized } : {}), ...(recut.length ? { recut } : {}) };
}

export function mergeCabinetValues(old: Record<string, unknown>, given: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(old);
  for (const [k, v] of Object.entries(given)) {
    if (v === null) {
      delete out[k];
      continue;
    }
    if (v && typeof v === "object" && !Array.isArray(v) && out[k] && typeof out[k] === "object" && !Array.isArray(out[k])) out[k] = mergeCabinetValues(out[k] as Record<string, unknown>, v as Record<string, unknown>);
    else out[k] = structuredClone(v);
  }
  return out;
}

export const CABINET_CHANGE = z.object({ action: z.literal("set"), cabinet: z.record(z.string(), z.unknown()) }).strict();
type Change = z.infer<typeof CABINET_CHANGE>;
function changedInput(old: Model, changes: Change[]) {
  if (old.payload.made_by?.recipe !== CABINET_RECIPE) return err("That model was not made by make_cabinet; give a cabinet made by this tool.");
  if (!changes.length) return err("No change was given; give a set change with the cabinet values to change.");
  let input = structuredClone(old.payload.made_by.params) as Record<string, unknown>;
  for (const raw of changes) {
    const checked = CABINET_CHANGE.safeParse(raw);
    if (!checked.success || !Object.keys(checked.data.cabinet).length) return err("That change is not understood; give action set with the cabinet values to change (null takes one back to its default).");
    input = mergeCabinetValues(input, checked.data.cabinet);
  }
  if (old.title && !input.title) input.title = old.title;
  return input;
}

const MM = (v: number) => `${Math.round(v * 10) / 10} mm`;
const SAYS: Record<string, (v: unknown) => string> = {
  construction: (v) => (v === "dowels" ? "dowelled" : "housed into the sides"),
  "back.style": (v) => (v === "groove" ? "in grooves" : v === "rebate" ? "in a rebate in each side" : "planted on the back edges"),
  "toe.style": (v) => (v === "notch" ? "notched sides with a toe board" : "a separate plinth under the carcass"),
  "top.style": (v) => (v === "rails" ? "two rails, front and back" : "a full top"),
  "fronts.style": (v) => (v === "overlay" ? "full overlay" : "inset in the opening"),
  "doors.hinge": (v) => `${v} side`,
  "drawers.box.corners": (v) => (v === "dowels" ? "dowelled" : "through dovetails"),
};

/** The table's rows: every value settled, where it came from, then what the cabinet comes to. */
export function cabinetRows(raw: Record<string, unknown>) {
  const r = resolveCabinet(parseCabinet(raw));
  const s = r.spec,
    rows: string[][] = [];
  const row = (what: string, value: string, from: string) => rows.push([what, value, from]);
  const value = (key: string, v: unknown) => (SAYS[key] ? SAYS[key](v) : typeof v === "number" ? (key.endsWith("_mm") ? MM(v) : String(v)) : Array.isArray(v) ? v.map((x) => (typeof x === "number" ? MM(x) : String(x))).join(", ") : String(v));
  const put = (key: string, v: unknown) => r.from[key] !== undefined && row(CABINET_WORDS[key] ?? key, value(key, v), r.from[key]);
  if (r.input.kind) put("kind", r.input.kind);
  put("width_mm", s.W);
  put("height_mm", s.H);
  put("depth_mm", s.D);
  put("board_mm", s.t);
  put("material", s.material);
  put("construction", s.construction);
  put("back.style", s.back.style);
  put("back.thickness_mm", s.back.thickness);
  put("back.inset_mm", s.back.inset);
  put("back.depth_mm", s.back.depth);
  if (s.toe) {
    put("toe.style", s.toe.style);
    put("toe.height_mm", s.toe.height);
    put("toe.setback_mm", s.toe.setback);
  }
  put("top.style", s.top.style);
  put("top.rail_mm", s.top.rail);
  put("doors.count", s.doors.count);
  put("doors.hinge", s.doors.hinge);
  if (s.doors.count || s.drawers.count) {
    put("fronts.style", s.fronts.style);
    put("fronts.reveal_mm", s.fronts.reveal);
    put("fronts.gap_mm", s.fronts.gap);
  }
  put("shelves.fixed", s.shelves.fixed);
  put("shelves.adjustable", s.shelves.adjustable);
  put("drawers.count", s.drawers.count);
  if (s.drawers.count) {
    put("drawers.box.thickness_mm", s.drawers.box.thickness);
    put("drawers.box.corners", s.drawers.box.corners);
    put("drawers.box.bottom_mm", s.drawers.box.bottom);
    put("drawers.box.bottom_up_mm", s.drawers.box.up);
  }
  // the hardware that this cabinet uses: each a common value, not a standard
  const uses = { pins: s.shelves.adjustable > 0, hinges: s.doors.count > 0, runners: s.drawers.count > 0 };
  for (const group of ["pins", "hinges", "runners"] as const) {
    if (!uses[group]) continue;
    for (const k of Object.keys(HARDWARE[group])) row(HARDWARE_WORDS[`${group}.${k}`] ?? k, MM((s.hw[group] as Record<string, number>)[k]), r.from[`hardware.${group}.${k}`]);
  }
  let made: CabinetMade | undefined, refused: string | undefined;
  if (!r.missing.length) {
    try {
      made = buildCabinet(r);
    } catch (e) {
      if (!(e instanceof CabinetError)) throw e;
      refused = e.message;
    }
  }
  if (made) {
    const f = made.facts;
    for (const fr of f.fronts) row(fr.name === "Door" ? `Door ${fr.id === "door" ? "" : fr.id === "door-l" ? "(left)" : "(right)"}`.trim() : `Drawer front ${fr.id.replace(/\D+/g, "")}`, `${fr.size_mm[0]} wide x ${fr.size_mm[1]} high, ${fr.from_floor_mm} up${fr.hinge ? `; hinged ${fr.hinge}, hinge cups ${fr.hinge_cups_mm!.join(", ")} up the door` : ""}`, "worked out by the maker");
    if (s.shelves.fixed) row("Fixed shelves' top faces", f.shelves.filter((x) => x.kind === "fixed").map((x) => MM(x.top_face_mm)).join(", "), r.from["shelves.fixed_at_mm"]);
    if (s.shelves.adjustable) row("Adjustable shelves' top faces (to start)", f.shelves.filter((x) => x.kind === "adjustable").map((x) => MM(x.top_face_mm)).join(", "), "spaced evenly on the pin holes");
    for (const p of f.pin_rows) row(`Pin holes, ${p.space}`, `${p.holes_per_row} in each row, ${p.first_mm} to ${p.last_mm} up; rows ${p.rows_mm_from_front.join(" and ")} from the front`, "worked out by the maker");
    for (const d of f.drawers) row(`Drawer ${d.id.replace(/\D+/g, "")} box`, `${d.box_mm.width} wide x ${d.box_mm.depth} deep x ${d.box_mm.height} high outside, ${d.box_bottom_from_floor_mm} up, ${d.corners}; ${d.runner_mm} runner`, "worked out by the maker");
    row("Dowels", f.dowels, "worked out by the maker");
    row("Parts", `${f.parts}: ${Object.entries(f.counts).map(([n, c]) => `${c} ${n.toLowerCase()}`).join(", ")}`, "the model");
    for (const w of f.warnings) row("Worth a look", w, "the maker");
  }
  for (const m of r.missing) row(m, "?", "missing");
  return { rows, missing: r.missing, refused, made };
}

export async function checkCabinet(turn: TurnInfo, args: { cabinet?: Record<string, unknown>; item?: string; changes?: Change[] }) {
  let input: Record<string, unknown> = args.cabinet ?? {},
    old: Model | undefined;
  try {
    if (args.item) {
      if (args.cabinet) return err("Give cabinet for a new one, or item and changes for a saved one; choose one.");
      old = workshopModel(turn, args.item);
      if (replaced.has(old.id)) return err("That cabinet has been replaced; give the current saved cabinet and check its changes again.");
      input = changedInput(old, args.changes ?? []);
    } else if (args.changes) return err("Changes need the saved cabinet; give its item or exact name.");
    const got = cabinetRows(input);
    // the CAD engine works its joints out before he is asked: a joint it can't make is said now, not after his yes
    let joints: ReturnType<typeof joineryFacts> | undefined;
    if (got.made) {
      const r = await cadModel(got.made.payload);
      if (!r.ok) {
        got.refused = r.error;
        got.made = undefined;
      } else {
        joints = joineryFacts(r.info);
        got.rows.push(["Joints", `${r.info.joints.length} worked out in the CAD engine${r.info.warnings.length ? `; ${r.info.warnings.join("; ")}` : ", nothing out of the ordinary"}`, "the CAD engine"]);
      }
    }
    const kind = text(input.kind);
    const title = text(input.title) || old?.title || `${kind ? kind[0].toUpperCase() + kind.slice(1) : "A"} cabinet`;
    const shown = showTable(turn, { title: `${title} to check`, columns: CABINET_COLUMNS, rows: got.rows, source: "Cabinet proposal", note: got.refused ?? (got.missing.length ? "Give what's missing, then check again." : "Nothing is saved as a model until you say yes."), quiet: !!got.made && previewing(turn, old) });
    if (!got.missing.length && !got.refused) {
      if (proposals.size >= 100) proposals.delete(proposals.keys().next().value!);
      proposals.set(shown.item.id, { input: structuredClone(input), owner: turn.bot, ...(old ? { old: { id: old.id, payload: JSON.stringify(old.payload) } } : {}) });
      // (a checked change to a cabinet he has open in the project space is drawn there before anything is saved)
      if (old && got.made) offerPreview(turn, { old, payload: got.made.payload, tool: "change_cabinet", how: `change_cabinet with check ${shown.item.id} and confirmed true` });
    }
    return {
      shown: shown.item.title,
      item: shown.item.id,
      check: shown.item.id,
      ...(got.missing.length ? { missing: got.missing, ask: "Ask for what's missing; never fill it in." } : {}),
      ...(got.refused ? { refused: got.refused } : {}),
      ...(got.made ? { facts: got.made.facts, joints: joints?.joints } : {}),
      next: got.missing.length || got.refused ? "Resolve these values and check again." : `Wait for his yes, then call ${old ? "change_cabinet" : "make_cabinet"} with this check and confirmed true.`,
    };
  } catch (e) {
    return { refused: msg(e), next: "Correct the proposal and check again." };
  }
}

async function save(turn: TurnInfo, args: { check: string; confirmed: boolean }, change: boolean) {
  if (args.confirmed !== true) return err("The cabinet has no yes yet; ask him to confirm the checked table.");
  const proposal = proposals.get(args.check);
  if (!proposal || proposal.owner !== turn.bot) return err("That cabinet check is absent; check the cabinet again and wait for his yes.");
  if (!!proposal.old !== change) return err(`That check is for ${proposal.old ? "a change" : "a new cabinet"}; use ${proposal.old ? "change_cabinet" : "make_cabinet"}.`);
  let old: Model | undefined;
  if (proposal.old) {
    if (proposal.old.superseded || replaced.has(proposal.old.id)) return err("The cabinet changed after that table; check the changes again before confirming.");
    old = workshopModel(turn, proposal.old.id);
    if (JSON.stringify(old.payload) !== proposal.old.payload) return err("The cabinet changed after that table; check the changes again before confirming.");
  }
  const made = makeCabinet(proposal.input);
  if ("error" in made) return err(made.error);
  const r = await cadModel(made.payload);
  if (!r.ok) return err(r.error);
  const kind = made.spec.kind;
  const title = text(proposal.input.title) || old?.title || `${kind[0].toUpperCase() + kind.slice(1)} cabinet ${made.spec.W}`;
  const shown = showModel(turn, { title, payload: made.payload, cad: cadChecked(r), ...(old ? { replaces: old.id } : {}) }, change ? "change_cabinet" : "make_cabinet");
  if ("error" in shown) return err(shown.error);
  proposals.delete(args.check);
  const sets = old ? recentItems(500).flatMap((i) => (i.kind === "model" && i.payload.arrangement && mayUseItem(turn, i) ? i.payload.arrangement.pieces.filter((p) => p.item === old!.id || p.title === old!.title).map((p) => ({ item: i.id, arrangement: i.title, piece: p.name })) : [])) : [];
  return {
    shown: shown.item.title,
    item: shown.item.id,
    facts: made.facts,
    joints: joineryFacts(r.info).joints,
    ...(old ? { changed: cabinetChangedParts(old.payload.parts, made.payload.parts) } : {}),
    ...(sets.length ? { in_arrangements: sets, arrangement_note: "Use change_arrangement refresh on that piece to bring in this version." } : {}),
    clashes: shown.facts.clashes,
    check: "Read back these facts without doing sums; read any clashes and warnings first. Its cut list, cutting layout, labels and shop drawings come from the usual tools.",
  };
}
export const makeCabinetModel = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, false);
export const changeCabinet = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, true);
const attempt = async (fn: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: msg(e) }) }] };
  }
};
export const cabinetTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool(
    "check_cabinet",
    "Lay out a frameless sheet cabinet (kind base, wall or tall; one cabinet per model) and show every value with where it came from for his yes. Give cabinet for a new one, or item and changes for a saved one. Only kind is needed: width, height (underside to top, a base's toe kick included), depth (carcass front edge to the back; doors stand in front), board 18 or 16, carcass dowelled or housed, the back in grooves, a rebate or planted on, the toe kick notched or a plinth, a base's two top rails or a full top, adjustable shelves on pins and fixed housed ones, 0-2 doors overlay or inset, and up to 6 drawers on a base (equal fronts or heights top first; over doors, 150 each) all have stated defaults; hardware (shelf pins, hinge cups, runners) uses common values he can change. Impossible combinations come back as a plain refusal saying what works. The CAD engine works the joints out before he is asked. Returns a check ticket, facts (fronts, shelves, pin rows, drawer boxes, dowels, placement datum) and the joints; nothing is saved.",
    { cabinet: CABINET.optional(), item: z.string().optional(), changes: z.array(CABINET_CHANGE).optional() },
    async (a) => attempt(() => checkCabinet(ctx.turn, a)),
  ),
  tool(
    "make_cabinet",
    "After his yes to check_cabinet, save that exact proposal as one 3D cabinet. Give its check ticket and confirmed true only when he said yes. Every part is a board with its real joints, grooves, pin holes and hinge cup holes, so the cut list, cutting layout on sheets, labels, shop drawings and 3D files come from it as usual. Returns the saved item and its facts; read them back without sums.",
    { check: z.string(), confirmed: z.boolean() },
    async (a) => attempt(() => makeCabinetModel(ctx.turn, a)),
  ),
  tool(
    "change_cabinet",
    "After his yes to a check_cabinet table for item and changes, rebuild that exact checked cabinet in place of the saved one. A set change merges the named values; null takes one back to its default. Returns the new item, facts, every added, removed, moved, resized or recut part id, and arrangements to refresh.",
    { check: z.string(), confirmed: z.boolean() },
    async (a) => attempt(() => changeCabinet(ctx.turn, a)),
  ),
];
