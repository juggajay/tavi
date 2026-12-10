// A run of cabinets' tools (CAD follow-up 2): check_cabinet_run lays the run out as a table (each cabinet, where it
// stands, the run's overall length) with the CAD engine's word on every cabinet's joints, and keeps that exact proposal
// as a ticket; make_cabinet_run and change_cabinet_run save it as one arrangement after his yes, as the cabinet tools do.
import { tool, type SdkMcpToolDefinition } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { bus } from "../events.js";
import { showTable } from "../brain/showTools.js";
import { cadChecked } from "../brain/modelTools.js";
import { checkModel } from "../shared/model3d/check.js";
import { createItem, publishItem } from "../store/items.js";
import { cadModel } from "../cad/service.js";
import { landing } from "../gateway/preview.js";
import { workshopModel } from "./tools.js";
import { CabinetError, resolveCabinet, parseCabinet, CABINET_WORDS } from "./cabinet.js";
import { mergeCabinetValues } from "./cabinet-tools.js";
import { CABINET_RUN, CABINET_RUN_RECIPE, type RunMade, makeRun, parseRun, runMissing } from "./cabinet-run.js";

type Model = Extract<Item, { kind: "model" }>;
type Proposal = { input: Record<string, unknown>; owner: TurnInfo["bot"]; old?: { id: string; payload: string; superseded?: boolean } };
const proposals = new Map<string, Proposal>();
// (tickets live in this process; a replacement by any tool makes a ticket on the old run stale)
const replaced = new Set<string>();
bus.on("item", ({ replaces }) => {
  if (!replaces) return;
  replaced.add(replaces);
  for (const p of proposals.values()) if (p.old?.id === replaces) p.old.superseded = true;
});
const err = (s: string): never => {
  throw new CabinetError(s);
};
const msg = (e: unknown) => (e instanceof Error ? e.message : "The run could not be made; check its values again.");
const text = (s: unknown) => (typeof s === "string" ? s.trim() : "");
export const RUN_COLUMNS = ["What", "Understood", "From"];

export const RUN_CHANGE = z.object({ action: z.literal("set"), run: z.record(z.string(), z.unknown()) }).strict();
type Change = z.infer<typeof RUN_CHANGE>;
function changedInput(old: Model, changes: Change[]) {
  if (old.payload.made_by?.recipe !== CABINET_RUN_RECIPE) return err("That model was not made by make_cabinet_run; give a run made by this tool.");
  if (!changes.length) return err("No change was given; give a set change with the run's values to change (base or wall in full, left to right).");
  let input = structuredClone(old.payload.made_by.params) as Record<string, unknown>;
  for (const raw of changes) {
    const checked = RUN_CHANGE.safeParse(raw);
    if (!checked.success || !Object.keys(checked.data.run).length) return err("That change is not understood; give action set with the run's values to change (base or wall in full, left to right; null takes one back).");
    input = mergeCabinetValues(input, checked.data.run);
  }
  if (old.title && !input.title) input.title = old.title;
  return input;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The table's rows: each cabinet (what it is, where it stands, what he gave), the run's line and length, what isn't made. */
export function runRows(raw: Record<string, unknown>) {
  const input = parseRun(raw);
  const rows: string[][] = [];
  const row = (what: string, value: string, from: string) => rows.push([what, value, from]);
  const missing = runMissing(input);
  let made: RunMade | undefined, refused: string | undefined;
  if (!missing.length) {
    try {
      made = buildRunChecked(input);
    } catch (e) {
      if (!(e instanceof CabinetError)) throw e;
      refused = e.message;
    }
  }
  if (made) {
    const f = made.facts;
    for (const c of made.cabinets) {
      const s = c.made.spec;
      const holds = [s.doors.count ? plural(s.doors.count, "door") : "", s.drawers.count ? plural(s.drawers.count, "drawer") : "", s.shelves.fixed ? plural(s.shelves.fixed, "fixed shelf", "fixed shelves") : "", s.shelves.adjustable ? plural(s.shelves.adjustable, "adjustable shelf", "adjustable shelves") : ""].filter(Boolean);
      const given = Object.entries(resolveCabinet(parseCabinet(c.values)).from)
        .filter(([k, v]) => k !== "kind" && v.startsWith("given"))
        .map(([k]) => (CABINET_WORDS[k] ?? k).toLowerCase());
      row(c.name, `${c.made.facts.cabinet}${holds.length ? `; ${holds.join(", ")}` : ""}; x ${c.x} to ${c.x + c.W}${c.row === "wall" ? `, underside ${c.z} up` : ""}`, given.length ? `given: ${given.join(", ")}; the rest the cabinet maker's defaults` : "the cabinet maker's defaults");
    }
    row("The wall's line", `every back at y ${f.wall_line_y_mm} (the deepest cabinet's depth from y 0, its carcass front edge)`, "worked out by the run");
    if (f.wall_row_mm) row("Wall cabinets", `x ${f.wall_row_mm[0]} to ${f.wall_row_mm[1]}, undersides ${f.wall_underside_mm} above the floor`, "given");
    row("Overall length", `${f.length_mm} (the base row ${f.base_row_mm})`, input.length_mm !== undefined ? "given, and the cabinets come to it" : "the cabinets' widths added up");
    row("Not made here", "fillers, end panels, benchtops and corner cabinets: each cabinet stands on its own", "the run");
    row("Parts", `${f.parts} boards in ${plural(made.cabinets.length, "cabinet")}; the joints' dowels are counted in the cut list`, "the model");
    for (const c of made.cabinets) for (const w of c.made.facts.warnings) row("Worth a look", `${c.name}: ${w}`, "the cabinet maker");
  }
  for (const m of missing) row(m, "?", "missing");
  return { rows, missing, refused, made, input };
}
/** buildRun, re-exported through makeRun's checks (the values kept for the table). */
function buildRunChecked(input: ReturnType<typeof parseRun>): RunMade {
  const r = makeRun(input);
  if ("error" in r) return err(r.error);
  return r;
}

export async function checkCabinetRun(turn: TurnInfo, args: { run?: Record<string, unknown>; item?: string; changes?: Change[] }) {
  let input: Record<string, unknown> = args.run ?? {},
    old: Model | undefined;
  try {
    if (args.item) {
      if (args.run) return err("Give run for a new one, or item and changes for a saved one; choose one.");
      old = workshopModel(turn, args.item);
      if (replaced.has(old.id)) return err("That run has been replaced; give the current saved run and check its changes again.");
      input = changedInput(old, args.changes ?? []);
    } else if (args.changes) return err("Changes need the saved run; give its item or exact name.");
    const got = runRows(input);
    // the CAD engine works every cabinet's joints out before he is asked (each kind of cabinet once), and measures the
    // cabinets against each other: a joint it can't make, or two cabinets in each other, is said now, not after his yes
    if (got.made) {
      const r = await cadModel(got.made.payload);
      if (!r.ok) {
        got.refused = r.error;
        got.made = undefined;
      } else {
        const facts = checkModel(got.made.payload, undefined, cadChecked(r));
        if (facts.errors.length) {
          got.refused = `The cabinets can't stand like that: ${facts.errors.join(" ")}`;
          got.made = undefined;
        } else got.rows.push(["Joints", `${r.info.joints.length} worked out in the CAD engine${r.info.warnings.length ? `; ${r.info.warnings.join("; ")}` : ", nothing out of the ordinary"}; no cabinet stands in another`, "the CAD engine"]);
      }
    }
    const title = text(input.title) || old?.title || "Cabinet run";
    const shown = showTable(turn, { title: `${title} to check`, columns: RUN_COLUMNS, rows: got.rows, source: "Cabinet run proposal", note: got.refused ?? (got.missing.length ? "Give what's missing, then check again." : "Nothing is saved as a model until you say yes.") });
    if (!got.missing.length && !got.refused) {
      if (proposals.size >= 100) proposals.delete(proposals.keys().next().value!);
      proposals.set(shown.item.id, { input: structuredClone(input), owner: turn.bot, ...(old ? { old: { id: old.id, payload: JSON.stringify(old.payload) } } : {}) });
    }
    return {
      shown: shown.item.title,
      item: shown.item.id,
      check: shown.item.id,
      ...(got.missing.length ? { missing: got.missing, ask: "Ask for what's missing; never fill it in." } : {}),
      ...(got.refused ? { refused: got.refused } : {}),
      ...(got.made ? { facts: got.made.facts } : {}),
      next: got.missing.length || got.refused ? "Resolve these values and check again." : `Wait for his yes, then call ${old ? "change_cabinet_run" : "make_cabinet_run"} with this check and confirmed true.`,
    };
  } catch (e) {
    return { refused: msg(e), next: "Correct the run and check again." };
  }
}

async function save(turn: TurnInfo, args: { check: string; confirmed: boolean }, change: boolean) {
  if (args.confirmed !== true) return err("The run has no yes yet; ask him to confirm the checked table.");
  const proposal = proposals.get(args.check);
  if (!proposal || proposal.owner !== turn.bot) return err("That run check is absent; check the run again and wait for his yes.");
  if (!!proposal.old !== change) return err(`That check is for ${proposal.old ? "a change" : "a new run"}; use ${proposal.old ? "change_cabinet_run" : "make_cabinet_run"}.`);
  let old: Model | undefined;
  if (proposal.old) {
    if (proposal.old.superseded || replaced.has(proposal.old.id)) return err("The run changed after that table; check the changes again before confirming.");
    old = workshopModel(turn, proposal.old.id);
    if (JSON.stringify(old.payload) !== proposal.old.payload) return err("The run changed after that table; check the changes again before confirming.");
  }
  const made = makeRun(proposal.input);
  if ("error" in made) return err(made.error);
  const r = await cadModel(made.payload);
  if (!r.ok) return err(r.error);
  const facts = checkModel(made.payload, undefined, cadChecked(r));
  if (facts.errors.length) return err(`The cabinets can't stand like that: ${facts.errors.join(" ")}`);
  // (a change drawn for him in the project space and not yet answered: only that one may be saved, gateway/preview.ts)
  const waiting = old ? landing(turn, old.id, made.payload) : null;
  if (waiting) return err(waiting);
  const title = text(proposal.input.title) || old?.title || `Cabinet run ${made.facts.length_mm}`;
  const item = createItem(turn, { kind: "model", title: title.slice(0, 120), source: `3D model · cabinet run`, payload: made.payload }) as Model;
  publishItem(item, turn, true, true, old?.id);
  proposals.delete(args.check);
  return {
    shown: item.title,
    item: item.id,
    facts: made.facts,
    cabinets: made.cabinets.map((c) => ({ name: c.name, facts: { cabinet: c.made.facts.cabinet, fronts: c.made.facts.fronts, shelves: c.made.facts.shelves, drawers: c.made.facts.drawers } })),
    joints: `${r.info.joints.length} worked out in the CAD engine`,
    clashes: facts.clashes,
    check: "Read back these facts without doing sums; read any clashes and warnings first. Its cut list, cutting layout, labels, STEP file and shop drawings (one set for the run) come from the usual tools.",
  };
}
export const makeCabinetRun = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, false);
export const changeCabinetRun = (turn: TurnInfo, args: { check: string; confirmed: boolean }) => save(turn, args, true);
const attempt = async (fn: () => unknown) => {
  try {
    return { content: [{ type: "text" as const, text: JSON.stringify(await fn()) }] };
  } catch (e) {
    return { content: [{ type: "text" as const, text: JSON.stringify({ error: msg(e) }) }] };
  }
};
export const cabinetRunTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => [
  tool(
    "check_cabinet_run",
    "Lay out a run of cabinets along one wall, left to right, as one model, and show each cabinet, where it stands and the run's overall length for his yes. Give run for a new one, or item and changes for a saved run. base: the cabinets along the floor, left to right (base or tall), each { name?, cabinet: check_cabinet's values, width at least }; wall: wall cabinets above, left to right, with wall_underside_mm (their underside above the floor) and wall_start_mm (where they start along the run, 0 if not said); all: values every cabinet takes unless it says otherwise (board, material, construction, fronts); length_mm: the run's overall length when he gives one, which the base cabinets must come to. Each starts where the one before ends; every back is on the wall's line. Fillers, end panels and corner cabinets are not made. Widths that don't add up come back as a plain refusal saying by how much and what would fit. The CAD engine works every cabinet's joints out before he is asked. Returns a check ticket and the facts; nothing is saved.",
    { run: CABINET_RUN.optional(), item: z.string().optional(), changes: z.array(RUN_CHANGE).optional() },
    async (a) => attempt(() => checkCabinetRun(ctx.turn, a)),
  ),
  tool(
    "make_cabinet_run",
    "After his yes to check_cabinet_run, save that exact run as one 3D model: each cabinet a piece with its real joints, grooves and holes, so the cut list, cutting layout on sheets, labels, STEP file and one set of shop drawings come from it as usual. Give its check ticket and confirmed true only when he said yes. Returns the saved item and its facts; read them back without sums.",
    { check: z.string(), confirmed: z.boolean() },
    async (a) => attempt(() => makeCabinetRun(ctx.turn, a)),
  ),
  tool(
    "change_cabinet_run",
    "After his yes to a check_cabinet_run table for item and changes, rebuild that exact checked run in place of the saved one. A set change merges the named values; base or wall given replace that whole row, left to right; null takes a value back to its default.",
    { check: z.string(), confirmed: z.boolean() },
    async (a) => attempt(() => changeCabinetRun(ctx.turn, a)),
  ),
];
