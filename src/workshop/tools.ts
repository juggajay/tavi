import { MAX_LAYOUT_PIECES, optimise } from "../shared/cutting/optimiser.js";
import { roomView } from "./room.js";
import { CHANGES, arrangeModels, askOnePiece, changeArrangement } from "./arrange.js";
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { createItem, findItems, getItem, publishItem } from "../store/items.js";
import { itemAccess, isLead, mayUseDrawing, mayUseItem } from "../hq/ownership.js";
import { allDrawings, revisionsOf } from "../store/shopdrawings.js";
import { screenOf, showTable } from "../brain/showTools.js";
import { makeOfficeFile } from "../office/service.js";
import { CUT_COLUMNS, cutCells, makeCutList, sheetMaterial } from "./cut-list.js";
import { STOCK_LINE, askedStockTurn, changeStock, showStock, stockOnHand, type StockLine } from "./stock.js";
import type { CuttingInput, Layout, Piece, Stock } from "../shared/cutting/types.js";
import { provedLayouts, showLayout } from "./layout.js";
import { checkLayout } from "../shared/cutting/checker.js";
import { db, newId } from "../store/db.js";
import { labelsPdf } from "./labels.js";
import { keepWorkshopFile } from "./files.js";
import { localDay } from "../time.js";
import { wallTools } from "./wall-tools.js";
import { latticeTools } from "./lattice-tools.js";
import { roofTools } from "./roof-tools.js";
import { floorTools } from "./floor-tools.js";
import { stairTools } from "./stair-tools.js";
import { deckTools } from "./deck-tools.js";
import { ceilingTools } from "./ceiling-tools.js";
import { cabinetTools } from "./cabinet-tools.js";
import { cabinetRunTools } from "./cabinet-run-tools.js";
import { MAX_ARRANGED_PARTS, MAX_PIECES } from "../store/model.js";
import { cadFor } from "../cad/service.js";
import type { CadModelInfo } from "../shared/model3d/cadWire.js";

type Model = Extract<Item, { kind: "model" }>;
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const attempt = async (run: () => unknown) => { try { return json(await run()); } catch (e) { return json({ error: e instanceof Error ? e.message : "That could not be finished." }); } };
export function workshopModel(turn: TurnInfo, ref?: string): Model {
  const id = ref ?? screenOf(turn).itemId;
  let model = id ? getItem(id) : null;
  if (!model && ref) model = findItems(ref, 500).find(i => i.kind === "model" && i.title.toLowerCase() === ref.toLowerCase() && mayUseItem(turn, i)) ?? null;
  if (!model || model.kind !== "model") throw new Error("Open a saved model or give its exact name.");
  const refusal = itemAccess(turn, model); if (refusal) throw new Error(refusal);
  return model;
}
/**
 * The materials as the newest issued shop drawing of this very model names them (its number and revision in words for
 * the answer); materials null when that revision names none, so its parts are TBC as on the drawing. No drawing: null,
 * and the cut list keeps the model's own materials.
 */
export function drawnMaterials(turn: TurnInfo, model: Model): { materials: Record<string, string> | null; from: string; short: string } | null {
  const d = allDrawings().find(x => x.model_item === model.id && mayUseDrawing(turn, x));
  const last = d ? revisionsOf(d.id).at(-1) : undefined;
  if (!d || !last) return null;
  const materials = last.input.materials && Object.keys(last.input.materials).length ? last.input.materials : null;
  return { materials, from: `Materials as named on shop drawing ${d.number} revision ${last.rev}${materials ? "" : ", which names none, so TBC"}. The model's own material is only its colour.`, short: `materials as on shop drawing ${d.number} revision ${last.rev}` };
}
/**
 * The CAD engine's sizes for a model that uses its fields (joints, edges, holes, an outline): its file's header, or the
 * plain sentence why it can't be had, and the sizes are the plain boards'. null for a model without them, which never
 * starts the engine. The cut list, the labels, the cutting layouts and show_part all take their sizes through here.
 */
export type CadSizes = { info?: CadModelInfo; said: string } | null;
export async function cadSizes(model: Model): Promise<CadSizes> {
  const job = cadFor(model.payload);
  if (!job) return null;
  const r = await job;
  return r.ok ? { info: r.info, said: "Sizes are finished sizes, with what the joints add; dowels and splines are listed on their own." } : { said: `${r.error} So these sizes are each part's plain board, without what its joints add, and no dowels are listed.` };
}
/** A model's cut list, its materials named as its newest issued shop drawing names them (from: which one). */
export function cutListOf(turn: TurnInfo, model: Model, cad?: CadSizes) {
  const drawn = drawnMaterials(turn, model);
  return { list: makeCutList(model.payload, model.title, drawn ? drawn.materials : undefined, cad?.info), from: drawn?.from, short: drawn?.short, ...(cad ? { sizes: cad.said } : {}) };
}
export function showCutList(turn: TurnInfo, model: Model, cad?: CadSizes) {
  const { list, from, short } = cutListOf(turn, model, cad);
  showTable(turn, { title: `${model.title}: cut list`, columns: CUT_COLUMNS, rows: list.rows.map(cutCells), note: `${list.pieces} pieces. Checked a second way: piece count and finished solid volume. Shaped parts need the drawing.${cad ? ` ${cad.said}` : ""}${from ? ` ${from}` : ""}` });
  showTable(turn, { title: `${model.title}: totals`, columns: ["Material", "Section", "Total", "Units"], rows: list.totals.map(t => [t.material, t.section, String(Math.round(t.total * 1000) / 1000), t.unit]) });
  return { ...list, ...(cad ? { sizes: cad.said } : {}), ...(from ? { materials_from: from, materials_short: short! } : {}) };
}
export function showPart(turn: TurnInfo, model: Model, ref: string, cad?: CadSizes): { model: string; piece?: string; mark?: string; parts: string[]; size: string; item: string; sizes?: string } {
  // a piece of an arrangement, by its name: all its parts lit
  const piece = model.payload.arrangement?.pieces.find(p => p.name.toLowerCase() === ref.trim().toLowerCase());
  if (piece) {
    const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: `Piece view: ${piece.name}` });
    publishItem(item, turn);
    return { model: model.title, piece: piece.name, parts: piece.parts, size: `${piece.size.map(v => Math.round(v * 10) / 10).join(" × ")} mm (length × width × height)`, item: item.id };
  }
  const list = makeCutList(model.payload, model.title, undefined, cad?.info);
  const row = list.rows.find(r => r.mark === ref.trim()) ?? list.rows.find(r => r.name.toLowerCase() === ref.trim().toLowerCase() || r.parts.some(i => model.payload.parts[i].name.toLowerCase() === ref.trim().toLowerCase()));
  if (!row) throw new Error(`Choose ${model.payload.arrangement ? `a piece (${model.payload.arrangement.pieces.map(p => p.name).join(", ")}), or ` : ""}a mark or name from the cut list: ${list.rows.map(r => `${r.mark} ${r.name}`).join(", ")}.`);
  const named = row.mark === ref.trim() || row.name.toLowerCase() === ref.trim().toLowerCase() ? [] : row.parts.filter(i => model.payload.parts[i].name.toLowerCase() === ref.trim().toLowerCase());
  if (named.length > 1) throw new Error("That name is used by several pieces. Use their mark to show the group.");
  // (dowels: the parts whose joints they are in are lit)
  const parts = named.length ? named : row.made ? row.joins ?? [] : row.parts;
  // the viewer numbers parts by their plain boards: where the engine's sizes number them otherwise, they are named outright
  const plain = cad?.info ? makeCutList(model.payload, model.title).rows.find(r => r.mark === row.mark) : row;
  const outright = !named.length && (row.made || plain?.parts.join() !== row.parts.join());
  const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: `Part view: ${row.mark}${named.length ? `; piece ${named[0] + 1}` : outright ? `; parts ${parts.map(i => i + 1).join(",")}` : ""}` });
  publishItem(item, turn);
  return { model: model.title, mark: row.mark, parts: parts.map(i => model.payload.parts[i].id), size: `${row.thickness} × ${row.width} × ${row.length} mm`, item: item.id, ...(cad ? { sizes: cad.said } : {}) };
}
export function showAssembly(turn: TurnInfo, model: Model) {
  if (model.payload.arrangement) throw new Error(askOnePiece(model, "Assembly view works on one model at a time"));
  const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: "Assembly view" });
  publishItem(item, turn);
  return { item: item.id, model: model.title, parts_order: model.payload.parts.map(p => p.name), message: "Use Next part together to put it back in the order its parts were given." };
}
const size = z.number().finite().positive().max(50000);
const namedPiece = z.object({ mark: z.string().min(1).max(20), quantity: z.number().int().min(1).max(MAX_LAYOUT_PIECES), material: z.string().min(1).max(60), thickness: size, width: size, length: size, grain: z.enum(["length", "width", "none"]).default("length") });
export type LayoutArgs = { item?: string; pieces?: z.infer<typeof namedPiece>[]; blade?: number; trim?: number; use_stock?: boolean; lengths?: number[]; sheets?: [number, number][]; allow_turning?: boolean; mode?: "lengths" | "sheets" };
/** Material names match whatever their capitals and spacing ("Western red cedar", "WESTERN RED CEDAR"). */
const sameName = (m: string) => m.trim().replace(/\s+/g, " ").toLowerCase();
export function layoutInputs(turn: TurnInfo, a: LayoutArgs, cad?: CadSizes): { title: string; requests: CuttingInput[]; cutList?: ReturnType<typeof makeCutList>; materialsFrom?: string } {
  const model = a.pieces?.length ? null : workshopModel(turn, a.item);
  // (a model's parts named as its newest issued shop drawing names them; its own material still says sheet or length)
  const drawn = model ? cutListOf(turn, model, cad) : null, list = drawn?.list;
  const kinds = new Map<string, string>();
  const pieces: Piece[] = list ? list.rows.flatMap(r => r.parts.map((part, n) => {
    kinds.set(`${r.mark}:${n + 1}`, r.kind);
    return { id: `${r.mark}:${n + 1}`, mark: r.mark, material: r.material, thickness: r.thickness, width: r.width, length: r.length, grain: r.grains[n] === "none" ? "none" as const : r.grains[n] === "width" ? "width" as const : "length" as const };
  })) : (a.pieces ?? []).flatMap((p, i) => Array.from({ length: p.quantity }, (_, n) => ({ ...p, id: `${p.mark}:${i}:${n + 1}` })));
  if (model?.payload.arrangement && pieces.length > MAX_LAYOUT_PIECES) throw new Error(askOnePiece(model, `That arrangement has ${pieces.length} pieces to cut and a cutting layout takes ${MAX_LAYOUT_PIECES} at most`));
  if (!pieces.length || pieces.length > MAX_LAYOUT_PIECES) throw new Error(`Choose 1 to ${MAX_LAYOUT_PIECES} pieces.`);
  if (list?.rows.some(r => r.grains.includes("thickness"))) throw new Error("The grain needs a separate cutting request for these parts. Use the cut list and the drawing.");
  const kindOf = (p: Piece) => kinds.get(p.id) ?? p.material;
  const groups = new Map<string, { mode: CuttingInput["mode"]; pieces: Piece[] }>();
  for (const p of pieces) {
    // (parts whose material is still TBC are kept apart by the model's own material: never steel with timber)
    const mode = a.mode ?? (sheetMaterial(kindOf(p)) ? "sheets" : "lengths"), key = `${mode}:${sameName(p.material)}${p.material === "TBC" ? `:${kindOf(p)}` : ""}:${p.thickness}:${mode === "lengths" ? p.width : ""}`;
    const group = groups.get(key) ?? { mode, pieces: [] }; group.pieces.push(p); groups.set(key, group);
  }
  const hand = a.use_stock === false ? [] : stockOnHand();
  const requests = [...groups.values()].map(g => {
    const p = g.pieces[0];
    const buy: Stock[] = (g.mode === "lengths" ? (a.lengths ?? [2400, 3000, 3600, 4200, 4800, 5400, 6000]).map(length => [length, p.width]) : a.sheets ?? [[2400, 1200]]).map(([length, width], n) => ({ id: `buy-${n + 1}`, material: p.material, thickness: p.thickness, length, width, count: 1, offcut: false, grain: kindOf(p) === "mdf" || p.grain === "none" ? "none" : "length" }));
    return { mode: g.mode, pieces: g.pieces, onHand: hand.filter(s => s.mode === g.mode && sameName(s.material) === sameName(p.material) && s.thickness === p.thickness && (g.mode === "sheets" || s.width === p.width)), buy, blade: a.blade ?? 3, trim: a.trim ?? 0, allowTurning: a.allow_turning ?? false };
  });
  return { title: model?.title ?? "Named pieces", requests, ...(list ? { cutList: list } : {}), ...(drawn?.from ? { materialsFrom: drawn.from } : {}) };
}

/**
 * One way to cut in plain words and numbers, for the bot to say as it is: what to buy (each stock size and how many),
 * the total, what comes from stock on hand, the pieces' own total, the waste and each usable offcut. Every figure is
 * worked out here from the proved layout.
 */
export function buyingOf(input: CuttingInput, layout: Layout, id: string) {
  const lengths = input.mode === "lengths", r1 = (v: number) => Math.round(v * 10) / 10, m = (mm: number) => Math.round(mm) / 1000, m2 = (mm2: number) => Math.round(mm2 / 1e4) / 100;
  const s0 = input.buy[0] ?? input.pieces[0];
  const sizeOf = (s: { length: number; width: number }) => lengths ? s.length : `${s.length} × ${s.width}`;
  const count = <T,>(xs: T[], key: (x: T) => string) => { const out = new Map<string, { x: T; count: number }>(); for (const x of xs) { const k = key(x); out.set(k, { x, count: (out.get(k)?.count ?? 0) + 1 }); } return [...out.values()]; };
  const bought = layout.boards.filter(b => b.source === "buy").map(b => b.stock);
  const buy = count(bought, s => `${s.length}:${s.width}`).sort((p, q) => q.x.length - p.x.length || q.x.width - p.x.width).map(({ x, count }) => lengths ? { length_mm: x.length, count } : { sheet_mm: `${x.length} × ${x.width}`, count });
  const hand = count(layout.boards.filter(b => b.source === "hand").map(b => b.stock), s => `${s.length}:${s.width}:${s.offcut}`).map(({ x, count }) => ({ ...(lengths ? { length_mm: x.length } : { sheet_mm: `${x.length} × ${x.width}` }), count, offcut: x.offcut }));
  const offcuts = count(layout.offcuts, o => `${o.length}:${o.width}`).sort((p, q) => q.x.length * q.x.width - p.x.length * p.x.width).map(({ x, count }) => lengths ? { length_mm: r1(x.length), count } : { size_mm: `${r1(x.length)} × ${r1(x.width)}`, count });
  const area = (xs: { length: number; width: number }[]) => xs.reduce((n, s) => n + s.length * s.width, 0);
  const boughtTotal = lengths ? `${m(bought.reduce((n, s) => n + s.length, 0))} m` : `${m2(area(bought))} m²`;
  const piecesTotal = lengths ? `${m(input.pieces.reduce((n, p) => n + p.length, 0))} m` : `${m2(area(input.pieces))} m²`;
  const what = `${s0.material} ${s0.thickness}${lengths ? ` × ${s0.width}` : " mm sheet"}`;
  const say = `${buy.length ? `Buy ${buy.map(b => `${b.count} × ${"length_mm" in b ? b.length_mm : b.sheet_mm}`).join(", ")} (${bought.length} ${lengths ? (bought.length === 1 ? "length" : "lengths") : (bought.length === 1 ? "sheet" : "sheets")}, ${boughtTotal})` : "Nothing to buy"} of ${what}${hand.length ? `, using ${hand.reduce((n, h) => n + h.count, 0)} from stock on hand` : ""}; ${r1(layout.wastePercent)}% left as offcuts, trims and blade waste; ${offcuts.length ? `${offcuts.reduce((n, o) => n + o.count, 0)} usable offcuts` : "no usable offcuts"}.`;
  return {
    option: layout.aim, layout: id, claim: layout.claim, material: s0.material,
    ...(lengths ? { section_mm: `${s0.thickness} × ${s0.width}` } : { thickness_mm: s0.thickness }),
    buy, bought_count: bought.length, bought_total: boughtTotal,
    from_stock_on_hand: hand, pieces: input.pieces.length, pieces_total: piecesTotal,
    waste_percent: r1(layout.wastePercent), usable_offcuts: offcuts, set_ups: layout.setups, in_words: say,
  };
}
export function recordCut(ctx: TurnCtx, id: string, apply: boolean) {
  askedStockTurn(ctx);
  const row = db.prepare("SELECT * FROM workshop_layouts WHERE id=?").get(id) as { bot: string | null; input_json: string; layout_json: string; cut: number } | undefined;
  if (!row || (!isLead(ctx.turn) && row.bot !== ctx.turn.bot)) throw new Error("Choose a layout made by this bot, or ask the lead.");
  if (row.cut) throw new Error("That layout has already been recorded as cut. Nothing was changed.");
  const input: CuttingInput = JSON.parse(row.input_json), layout: Layout = JSON.parse(row.layout_json);
  if (!checkLayout(input, layout).ok) throw new Error("The kept layout could not be proved. Nothing was changed.");
  const current = stockOnHand(), used = new Map<string, number>(), changes: string[] = [];
  for (const b of layout.boards) if (b.source === "hand") used.set(b.stock.id, (used.get(b.stock.id) ?? 0) + 1);
  for (const [stock, n] of used) {
    const before = input.onHand.find(s => s.id === stock), now = current.find(s => s.id === stock);
    if (!now || JSON.stringify(now) !== JSON.stringify(before) || now.count < n) throw new Error("Stock changed since this layout. Make a fresh layout before recording the cut.");
    changes.push(`Use ${n} ${now.material} ${now.thickness} × ${now.width} × ${now.length} mm; count ${now.count} to ${now.count - n}.`);
  }
  for (const o of layout.offcuts) changes.push(`Add offcut ${o.material} ${o.thickness} × ${o.width} × ${o.length} mm.`);
  if (!apply) { showTable(ctx.turn, { title: "Proposed stock changes", columns: ["Change"], rows: changes.map(c => [c]), note: "No stock changed. Record this only when you say the layout was cut." }); return { layout: id, proposed: changes, changed: false }; }
  db.exec("BEGIN");
  try {
    for (const [stock, n] of used) {
      const now = current.find(s => s.id === stock)!;
      if (now.count === n) db.prepare("DELETE FROM workshop_stock WHERE id=?").run(stock);
      else db.prepare("UPDATE workshop_stock SET line_json=? WHERE id=?").run(JSON.stringify({ ...now, count: now.count - n }), stock);
    }
    for (const o of layout.offcuts) {
      const id = newId("stock"), line: StockLine = { id, mode: input.mode, material: o.material, thickness: o.thickness, width: o.width, length: o.length, count: 1, offcut: true, grain: o.grain };
      db.prepare("INSERT INTO workshop_stock VALUES (?,?)").run(id, JSON.stringify(line));
    }
    if (stockOnHand().length > 100) throw new Error("There would be more than 100 stock lines. Combine matching lines first.");
    db.prepare("UPDATE workshop_layouts SET cut=1 WHERE id=?").run(id);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return { layout: id, changed: true, ...showStock(ctx, changes) };
}
/** What is cut from each stock piece, a line each: "Stock 3, buy 12 × 25 × 4200: 4 at 1924.7, 4 at 1924.7" (mark at size). */
export function stockLines(layout: Layout, mode: CuttingInput["mode"]) {
  return layout.boards.map((b, i) => `Stock ${i + 1}, ${b.source === "buy" ? "buy" : b.stock.offcut ? "offcut on hand" : "on hand"} ${b.stock.thickness} × ${b.stock.width} × ${b.stock.length}: ${b.pieces.map(p => `${p.id.split(":")[0]} at ${mode === "lengths" ? p.length : `${p.length} × ${p.width}${p.turned ? " turned" : ""}`}`).join(", ")}`);
}
export function planCutting(ctx: TurnCtx, a: LayoutArgs, solve = optimise, cad?: CadSizes) {
    const { title, requests, cutList, materialsFrom } = layoutInputs(ctx.turn, a, cad);
    let all: { input: CuttingInput; layouts: Layout[] }[];
    try { all = requests.map(input => ({ input, layouts: provedLayouts(input, solve) })); }
    catch (e) { if (cutList) showCutList(ctx.turn, workshopModel(ctx.turn, a.item), cad); else showTable(ctx.turn, { title: "Cut list", columns: ["Mark", "Size mm", "Material"], rows: requests.flatMap(r => r.pieces.map(p => [p.mark, `${p.thickness} × ${p.width} × ${p.length}`, p.material])) }); return { error: e instanceof Error && e.message ? e.message : "The layout could not be proved. Use the cut list instead.", cut_list: cutList ?? requests.flatMap(r => r.pieces) }; }
    return all.map(({ input, layouts }) => {
      // (each way to cut: its card and its kept record; then, first in the answer, what it means to buy, in plain fields)
      const alternatives = layouts.map(layout => {
        const id = newId("layout");
        if (ctx.turn.persist) db.prepare("INSERT INTO workshop_layouts(id,bot,input_json,layout_json) VALUES (?,?,?,?)").run(id, ctx.turn.bot ?? null, JSON.stringify(input), JSON.stringify(layout));
        return { id, ...showLayout(ctx.turn, input, layout, title) };
      });
      return { mode: input.mode, buying: layouts.map((layout, i) => buyingOf(input, layout, alternatives[i].id)), ...(materialsFrom ? { materials_from: materialsFrom } : {}), ...(cad ? { sizes: cad.said } : {}), alternatives };
    });
}

const base = z.object({ length: z.number(), width: z.number(), thickness: z.number().optional() });
const at = z.array(z.number()).describe("[x, y] or [x, y, z] in mm: where the lowest corner of the piece's footprint goes once it is turned, and its underside");
const turned = z.number().describe("Degrees anticlockwise seen from above");
const line = z.object({ from: z.array(z.number()).describe("[x, y] on the plan in mm where the model's start goes, or [x, y, z]"), to: z.array(z.number()).describe("[x, y] where its end goes"), side: z.enum(["left", "right"]).describe("which side of the line the model sits on, seen walking from from to to"), thickness: z.number().optional().describe("checked against the model's own thickness") })
  .describe("Instead of at and turn: place it by its line on the plan, such as a wall by its outside face line. Its length must match the line within 2 mm.");

// Test calls may show cards, but their file and stock paths never persist.
export const workshopTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => {
  if (ctx.test) ctx = { ...ctx, turn: { ...ctx.turn, persist: false, ...(ctx.bot ? { bot: ctx.bot, given_items: ctx.given_items } : {}) } };
  return [
  tool("assembly_view", "Open a saved model pulled apart, with its drawing marks and steps back together in the original part order. Give its item or exact name, or use the model on screen.", { item: z.string().optional() }, async a => attempt(() => showAssembly(ctx.turn, workshopModel(ctx.turn, a.item)))),
  tool("room_view", "Open a saved model on the phone with See it in the room lit. Needs an iPhone or iPad. Its choices: size (full size down to 1:50) and which way it faces; then the link at the bottom; point at the floor and tap to place. It goes down where he taps (sliding it with one finger moves it back); it cannot be set to land a distance away. At full size pinching does not resize it. An arrangement goes down as one object, with its base's outline on the floor at full size.", { item: z.string().optional() }, async a => attempt(() => roomView(ctx.turn, a.item))),
  tool("arrange_models", "Put several saved models together in one view at their real sizes, on a flat base if asked. It is saved and shown as one item, and See it in the room places it as one object. Sizes in mm, z up; the front is low y and the left is low x. " +
    "turn is in degrees anticlockwise seen from above. at is where the lowest corner of the piece's footprint goes once it is turned (its least x and y), and z where its underside goes, 0 unless given, standing on the base. " +
    "Example: a model 6000 long in x and 90 deep in y, with turn 90 and at [0, 0], runs along y: it covers x 0 to 90 and y 0 to 6000. " +
    "Walls: give line instead of at and turn: from and to on the plan and the side the frame sits on, and its start goes on from. Example: a wall whose outside face runs from [0, 0] to [6000, 0], with the frame north of it, is { from: [0, 0], to: [6000, 0], side: \"left\" }. " +
    `base: its top is at z 0 and its corner at [0, 0], length along x, width along y, thickness 100 unless given. Up to ${MAX_PIECES} pieces and ${MAX_ARRANGED_PARTS.toLocaleString("en-AU")} parts. ` +
    "The result gives each piece's size, its footprint's corners after turning, the x, y and z it covers, and any overlaps or anything past the base; for walls, how each pair meets: a corner or a T (touching without overlap), or an overlap or a gap and by how much. Check these against what was asked before you speak.",
    { title: z.string().max(120), base: base.optional(), pieces: z.array(z.object({ item: z.string().describe("A saved model: its item id or exact name"), name: z.string().optional().describe("What to call the piece, such as Left; default the model's title"), at: at.optional(), turn: turned.optional(), line: line.optional() })) },
    async a => attempt(() => arrangeModels(ctx.turn, a))),
  tool("change_arrangement", "Change an arrangement made by arrange_models: give its item or exact name, or use the one on screen. It is shown again in the old one's place with the same facts. Changes run in order, each naming a piece by its name: " +
    "move (at, and turn if given; or line), turn (it keeps the lowest corner of its footprint where it was), swap (item: another saved model in its place), remove, add (item, name, and at and turn or line), base (base sets or changes it; no base takes it away), and refresh (the newest saved model with the piece's model's title; no piece refreshes them all; a piece placed by its line stays on it, from its start). at, turn and line work as in arrange_models. check true only works it out and says what would change: nothing is saved, and in his project space it is drawn for him to Apply or refuse; after his yes send the same changes without check.",
    { item: z.string().optional(), changes: z.array(z.object({ action: z.enum(CHANGES), piece: z.string().optional(), at: at.optional(), turn: turned.optional(), line: line.optional(), item: z.string().optional(), name: z.string().optional(), base: base.optional() })), check: z.boolean().optional().describe("true: say what would change and save nothing") },
    async a => attempt(() => changeArrangement(ctx.turn, a))),
  ...wallTools(ctx),
  ...roofTools(ctx),
  ...latticeTools(ctx),
  ...floorTools(ctx),
  ...stairTools(ctx),
  ...deckTools(ctx),
  ...ceilingTools(ctx),
  ...cabinetTools(ctx),
  ...cabinetRunTools(ctx),
  tool("cut_list", "Show a saved model's cut list with the same marks as its shop drawing; for an arrangement, every piece's parts without the base. Once a shop drawing has been issued from the model, each part's material is named as its newest revision names it (materials_from says which). Give its item or exact name, or use the model on screen. file makes a real workbook.", { item: z.string().optional(), file: z.boolean().optional() }, async a => attempt(async () => {
    const model = workshopModel(ctx.turn, a.item), { materials_short: short, ...list } = showCutList(ctx.turn, model, await cadSizes(model));
    const file = a.file ? await makeOfficeFile(ctx.turn, "spreadsheet", { name: `${model.title} cut list`, sheets: [{ name: "Parts", title: model.title, columns: CUT_COLUMNS.map((name, n) => ({ name, kind: n === 1 || (n >= 3 && n <= 5) ? "number" : "words" })), rows: list.rows.map(r => [r.mark, r.quantity, r.name, r.thickness, r.width, r.length, r.material, r.grain, r.note]) }, { name: "Totals", title: `${list.pieces} pieces${short ? `, ${short}` : ""}`.slice(0, 200), columns: ["Material", "Section", "Total", "Units"].map(name => ({ name, kind: name === "Total" ? "number" : "words" })), rows: list.totals.map(t => [t.material, t.section, t.total, t.unit]) }] }) : undefined;
    return { ...list, ...(file ? { file } : {}) };
  })),
  tool("show_part", "Open a saved model with a part mark or exact name lit and the other parts faded, or an arrangement with one piece lit by its name. Returns its finished size.", { item: z.string().optional(), part: z.string().min(1).max(80) }, async a => attempt(async () => { const model = workshopModel(ctx.turn, a.item); return showPart(ctx.turn, model, a.part, await cadSizes(model)); })),
  tool("part_labels", "Make an A4 PDF of one label for every piece. Print at actual size. small has 21, medium 14, large 8 labels per sheet. Materials are named as on the cut list.", { item: z.string().optional(), size: z.enum(["small", "medium", "large"]).default("medium") }, async a => attempt(async () => {
    const model = workshopModel(ctx.turn, a.item), { list, from, sizes } = cutListOf(ctx.turn, model, await cadSizes(model));
    return { ...(await keepWorkshopFile(ctx.turn, `${model.title} labels`, labelsPdf(list, a.size, localDay()))), ...(sizes ? { sizes } : {}), ...(from ? { materials_from: from } : {}) };
  })),
  tool("stock_on_hand", "Show the lengths, sheets and offcuts the owner has recorded.", {}, async () => attempt(() => showStock(ctx))),
  tool("set_stock", "Change stock only when the owner asked on this turn. count zero removes a line. For a cut layout, first propose its changes with apply false; apply true records that it was cut, once, only when the owner said so.", { lines: z.array(STOCK_LINE).max(100).optional(), cut_layout: z.string().optional(), apply: z.boolean().default(false) }, async a => attempt(() => {
    if (!!a.cut_layout === !!a.lines?.length) throw new Error("Give stock lines or one cut layout.");
    return a.cut_layout ? recordCut(ctx, a.cut_layout, a.apply) : changeStock(ctx, a.lines!);
  })),
  tool("cutting_layout", `Show one card per proved way to cut, with buying, stock drawings, usable offcuts and sheet cutting order. Use a model (up to ${MAX_LAYOUT_PIECES} pieces, a whole lattice at once) or named pieces, using matching offcuts and stock on hand before buying. Sizes are millimetres; blade defaults to 3 and trim to zero, stated on screen. Leave lengths and sheets out unless the owner named the sizes they can buy: it then chooses among the common lengths from 2.4 to 6 m, or 2400 by 1200 sheets, and buys the smallest that does the job. Sheet cuts run edge to edge. A model with a shop drawing has its materials named as the drawing names them. ` +
    "The answer gives, for each material and section, buying: each way to cut with what to buy (each length or sheet and how many), the total bought, what comes from stock on hand, the waste percentage and every usable offcut, worked out from the proved layout. Say the totals from there; never add them up yourself or with a command. Each way's stock lists what is cut from each stock piece. Nothing changes stock until the owner says it was cut.", { item: z.string().optional(), pieces: z.array(namedPiece).max(MAX_LAYOUT_PIECES).optional(), mode: z.enum(["lengths", "sheets"]).optional(), blade: z.number().finite().min(0).max(20).optional(), trim: z.number().finite().min(0).max(100).optional(), lengths: z.array(size).min(1).max(20).optional(), sheets: z.array(z.tuple([size, size])).min(1).max(20).optional(), use_stock: z.boolean().optional(), allow_turning: z.boolean().optional() }, async a => attempt(async () => {
    const planned = planCutting(ctx, a, optimise, a.pieces?.length ? null : await cadSizes(workshopModel(ctx.turn, a.item)));
    // (the bot reads the buying and a line per stock piece; the cutting tree of every stock piece stays on the cards and
    // in the kept layout: a 120-piece job's whole tree ran to about 140 KB of answer)
    return Array.isArray(planned) ? planned.map(g => ({ mode: g.mode, buying: g.buying, ...(g.materials_from ? { materials_from: g.materials_from } : {}), ...(g.sizes ? { sizes: g.sizes } : {}), alternatives: g.alternatives.map(l => ({ id: l.id, aim: l.aim, claim: l.claim, stock: stockLines(l, g.mode) })) })) : planned;
  })),
];
};
