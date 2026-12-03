import { optimise } from "../shared/cutting/optimiser.js";
import { roomView } from "./room.js";
import { CHANGES, arrangeModels, askOnePiece, changeArrangement } from "./arrange.js";
import { type SdkMcpToolDefinition, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import type { TurnCtx, TurnInfo } from "../brain/turn.js";
import type { Item } from "../shared/protocol.js";
import { createItem, findItems, getItem, publishItem } from "../store/items.js";
import { itemAccess, isLead, mayUseItem } from "../hq/ownership.js";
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
import { MAX_ARRANGED_PARTS, MAX_PIECES } from "../store/model.js";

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
export function showCutList(turn: TurnInfo, model: Model) {
  const list = makeCutList(model.payload, model.title);
  showTable(turn, { title: `${model.title}: cut list`, columns: CUT_COLUMNS, rows: list.rows.map(cutCells), note: `${list.pieces} pieces. Checked a second way: piece count and finished solid volume. Shaped parts need the drawing.` });
  showTable(turn, { title: `${model.title}: totals`, columns: ["Material", "Section", "Total", "Units"], rows: list.totals.map(t => [t.material, t.section, String(Math.round(t.total * 1000) / 1000), t.unit]) });
  return list;
}
export function showPart(turn: TurnInfo, model: Model, ref: string): { model: string; piece?: string; mark?: string; parts: string[]; size: string; item: string } {
  // a piece of an arrangement, by its name: all its parts lit
  const piece = model.payload.arrangement?.pieces.find(p => p.name.toLowerCase() === ref.trim().toLowerCase());
  if (piece) {
    const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: `Piece view: ${piece.name}` });
    publishItem(item, turn);
    return { model: model.title, piece: piece.name, parts: piece.parts, size: `${piece.size.map(v => Math.round(v * 10) / 10).join(" × ")} mm (length × width × height)`, item: item.id };
  }
  const list = makeCutList(model.payload, model.title);
  const row = list.rows.find(r => r.mark === ref.trim()) ?? list.rows.find(r => r.name.toLowerCase() === ref.trim().toLowerCase() || r.parts.some(i => model.payload.parts[i].name.toLowerCase() === ref.trim().toLowerCase()));
  if (!row) throw new Error(`Choose ${model.payload.arrangement ? `a piece (${model.payload.arrangement.pieces.map(p => p.name).join(", ")}), or ` : ""}a mark or name from the cut list: ${list.rows.map(r => `${r.mark} ${r.name}`).join(", ")}.`);
  const named = row.mark === ref.trim() || row.name.toLowerCase() === ref.trim().toLowerCase() ? [] : row.parts.filter(i => model.payload.parts[i].name.toLowerCase() === ref.trim().toLowerCase());
  if (named.length > 1) throw new Error("That name is used by several pieces. Use their mark to show the group.");
  const parts = named.length ? named : row.parts;
  const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: `Part view: ${row.mark}${named.length ? `; piece ${named[0] + 1}` : ""}` });
  publishItem(item, turn);
  return { model: model.title, mark: row.mark, parts: parts.map(i => model.payload.parts[i].id), size: `${row.thickness} × ${row.width} × ${row.length} mm`, item: item.id };
}
export function showAssembly(turn: TurnInfo, model: Model) {
  if (model.payload.arrangement) throw new Error(askOnePiece(model, "Assembly view works on one model at a time"));
  const item = createItem(turn, { kind: "model", title: model.title, payload: model.payload, source: "Assembly view" });
  publishItem(item, turn);
  return { item: item.id, model: model.title, parts_order: model.payload.parts.map(p => p.name), message: "Use Next part together to put it back in the order its parts were given." };
}
const size = z.number().finite().positive().max(50000);
const namedPiece = z.object({ mark: z.string().min(1).max(20), quantity: z.number().int().min(1).max(120), material: z.string().min(1).max(60), thickness: size, width: size, length: size, grain: z.enum(["length", "width", "none"]).default("length") });
export type LayoutArgs = { item?: string; pieces?: z.infer<typeof namedPiece>[]; blade?: number; trim?: number; use_stock?: boolean; lengths?: number[]; sheets?: [number, number][]; allow_turning?: boolean; mode?: "lengths" | "sheets" };
export function layoutInputs(turn: TurnInfo, a: LayoutArgs): { title: string; requests: CuttingInput[]; cutList?: ReturnType<typeof makeCutList> } {
  const model = a.pieces?.length ? null : workshopModel(turn, a.item), list = model ? makeCutList(model.payload, model.title) : undefined;
  const pieces: Piece[] = list ? list.rows.flatMap(r => r.parts.map((part, n) => ({ id: `${r.mark}:${n + 1}`, mark: r.mark, material: r.material, thickness: r.thickness, width: r.width, length: r.length, grain: r.grains[n] === "none" ? "none" as const : r.grains[n] === "width" ? "width" as const : "length" as const }))) : (a.pieces ?? []).flatMap((p, i) => Array.from({ length: p.quantity }, (_, n) => ({ ...p, id: `${p.mark}:${i}:${n + 1}` })));
  if (model?.payload.arrangement && pieces.length > 120) throw new Error(askOnePiece(model, `That arrangement has ${pieces.length} pieces to cut and a cutting layout takes 120 at most`));
  if (!pieces.length || pieces.length > 120) throw new Error("Choose 1 to 120 pieces.");
  if (list?.rows.some(r => r.grains.includes("thickness"))) throw new Error("The grain needs a separate cutting request for these parts. Use the cut list and the drawing.");
  const groups = new Map<string, { mode: CuttingInput["mode"]; pieces: Piece[] }>();
  for (const p of pieces) {
    const mode = a.mode ?? (sheetMaterial(p.material) ? "sheets" : "lengths"), key = `${mode}:${p.material}:${p.thickness}:${mode === "lengths" ? p.width : ""}`;
    const group = groups.get(key) ?? { mode, pieces: [] }; group.pieces.push(p); groups.set(key, group);
  }
  const hand = a.use_stock === false ? [] : stockOnHand();
  const requests = [...groups.values()].map(g => {
    const p = g.pieces[0];
    const buy: Stock[] = (g.mode === "lengths" ? (a.lengths ?? [2400, 3000, 3600, 4200, 4800, 5400, 6000]).map(length => [length, p.width]) : a.sheets ?? [[2400, 1200]]).map(([length, width], n) => ({ id: `buy-${n + 1}`, material: p.material, thickness: p.thickness, length, width, count: 1, offcut: false, grain: p.material === "mdf" || p.grain === "none" ? "none" : "length" }));
    return { mode: g.mode, pieces: g.pieces, onHand: hand.filter(s => s.mode === g.mode && s.material === p.material && s.thickness === p.thickness && (g.mode === "sheets" || s.width === p.width)), buy, blade: a.blade ?? 3, trim: a.trim ?? 0, allowTurning: a.allow_turning ?? false };
  });
  return { title: model?.title ?? "Named pieces", requests, ...(list ? { cutList: list } : {}) };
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
export function planCutting(ctx: TurnCtx, a: LayoutArgs, solve = optimise) {
    const { title, requests, cutList } = layoutInputs(ctx.turn, a);
    let all: { input: CuttingInput; layouts: Layout[] }[];
    try { all = requests.map(input => ({ input, layouts: provedLayouts(input, solve) })); }
    catch (e) { if (cutList) showCutList(ctx.turn, workshopModel(ctx.turn, a.item)); else showTable(ctx.turn, { title: "Cut list", columns: ["Mark", "Size mm", "Material"], rows: requests.flatMap(r => r.pieces.map(p => [p.mark, `${p.thickness} × ${p.width} × ${p.length}`, p.material])) }); return { error: e instanceof Error && e.message ? e.message : "The layout could not be proved. Use the cut list instead.", cut_list: cutList ?? requests.flatMap(r => r.pieces) }; }
    return all.map(({ input, layouts }) => ({ mode: input.mode, alternatives: layouts.map(layout => {
      const id = newId("layout");
      if (ctx.turn.persist) db.prepare("INSERT INTO workshop_layouts(id,bot,input_json,layout_json) VALUES (?,?,?,?)").run(id, ctx.turn.bot ?? null, JSON.stringify(input), JSON.stringify(layout));
      return { id, ...showLayout(ctx.turn, input, layout, title) };
    }) }));
}

const base = z.object({ length: z.number(), width: z.number(), thickness: z.number().optional() });
const at = z.array(z.number()).describe("[x, y] or [x, y, z] in mm: where the lowest corner of the piece's footprint goes once it is turned, and its underside");
const turned = z.number().describe("Degrees anticlockwise seen from above");
const line = z.object({ from: z.array(z.number()).describe("[x, y] on the plan in mm where the model's start goes, or [x, y, z]"), to: z.array(z.number()).describe("[x, y] where its end goes"), side: z.enum(["left", "right"]).describe("which side of the line the model sits on, seen walking from from to to"), thickness: z.number().optional().describe("checked against the model's own thickness") })
  .describe("Instead of at and turn: place it by its line on the plan, such as a wall by its outside face line. Its length must match the line within 2 mm.");

// Test calls may show cards, but their file and stock paths never persist.
export const workshopTools = (ctx: TurnCtx): SdkMcpToolDefinition<any>[] => {
  if (ctx.test) ctx = { ...ctx, turn: { ...ctx.turn, persist: false } };
  return [
  tool("assembly_view", "Open a saved model pulled apart, with its drawing marks and steps back together in the original part order. Give its item or exact name, or use the model on screen.", { item: z.string().optional() }, async a => attempt(() => showAssembly(ctx.turn, workshopModel(ctx.turn, a.item)))),
  tool("room_view", "Open a saved model on the phone with See it in the room lit. Needs an iPhone or iPad; point at the floor and tap to place. Pinching does not resize it. An arrangement goes down as one object, with its base's outline on the floor.", { item: z.string().optional() }, async a => attempt(() => roomView(ctx.turn, a.item))),
  tool("arrange_models", "Put several saved models together in one view at their real sizes, on a flat base if asked. It is saved and shown as one item, and See it in the room places it as one object. Sizes in mm, z up; the front is low y and the left is low x. " +
    "turn is in degrees anticlockwise seen from above. at is where the lowest corner of the piece's footprint goes once it is turned (its least x and y), and z where its underside goes, 0 unless given, standing on the base. " +
    "Example: a model 6000 long in x and 90 deep in y, with turn 90 and at [0, 0], runs along y: it covers x 0 to 90 and y 0 to 6000. " +
    "Walls: give line instead of at and turn: from and to on the plan and the side the frame sits on, and its start goes on from. Example: a wall whose outside face runs from [0, 0] to [6000, 0], with the frame north of it, is { from: [0, 0], to: [6000, 0], side: \"left\" }. " +
    `base: its top is at z 0 and its corner at [0, 0], length along x, width along y, thickness 100 unless given. Up to ${MAX_PIECES} pieces and ${MAX_ARRANGED_PARTS.toLocaleString("en-AU")} parts. ` +
    "The result gives each piece's size, its footprint's corners after turning, the x, y and z it covers, and any overlaps or anything past the base; for walls, how each pair meets: a corner or a T (touching without overlap), or an overlap or a gap and by how much. Check these against what was asked before you speak.",
    { title: z.string().max(120), base: base.optional(), pieces: z.array(z.object({ item: z.string().describe("A saved model: its item id or exact name"), name: z.string().optional().describe("What to call the piece, such as Left; default the model's title"), at: at.optional(), turn: turned.optional(), line: line.optional() })) },
    async a => attempt(() => arrangeModels(ctx.turn, a))),
  tool("change_arrangement", "Change an arrangement made by arrange_models: give its item or exact name, or use the one on screen. It is shown again in the old one's place with the same facts. Changes run in order, each naming a piece by its name: " +
    "move (at, and turn if given; or line), turn (it keeps the lowest corner of its footprint where it was), swap (item: another saved model in its place), remove, add (item, name, and at and turn or line), base (base sets or changes it; no base takes it away), and refresh (the newest saved model with the piece's model's title; no piece refreshes them all; a piece placed by its line stays on it, from its start). at, turn and line work as in arrange_models.",
    { item: z.string().optional(), changes: z.array(z.object({ action: z.enum(CHANGES), piece: z.string().optional(), at: at.optional(), turn: turned.optional(), line: line.optional(), item: z.string().optional(), name: z.string().optional(), base: base.optional() })) },
    async a => attempt(() => changeArrangement(ctx.turn, a))),
  ...wallTools(ctx),
  ...latticeTools(ctx),
  tool("cut_list", "Show a saved model's cut list with the same marks as its shop drawing; for an arrangement, every piece's parts without the base. Give its item or exact name, or use the model on screen. file makes a real workbook.", { item: z.string().optional(), file: z.boolean().optional() }, async a => attempt(async () => {
    const model = workshopModel(ctx.turn, a.item), list = showCutList(ctx.turn, model);
    const file = a.file ? await makeOfficeFile(ctx.turn, "spreadsheet", { name: `${model.title} cut list`, sheets: [{ name: "Parts", title: model.title, columns: CUT_COLUMNS.map((name, n) => ({ name, kind: n === 1 || (n >= 3 && n <= 5) ? "number" : "words" })), rows: list.rows.map(r => [r.mark, r.quantity, r.name, r.thickness, r.width, r.length, r.material, r.grain, r.note]) }, { name: "Totals", title: `${list.pieces} pieces`, columns: ["Material", "Section", "Total", "Units"].map(name => ({ name, kind: name === "Total" ? "number" : "words" })), rows: list.totals.map(t => [t.material, t.section, t.total, t.unit]) }] }) : undefined;
    return { ...list, ...(file ? { file } : {}) };
  })),
  tool("show_part", "Open a saved model with a part mark or exact name lit and the other parts faded, or an arrangement with one piece lit by its name. Returns its finished size.", { item: z.string().optional(), part: z.string().min(1).max(80) }, async a => attempt(() => showPart(ctx.turn, workshopModel(ctx.turn, a.item), a.part))),
  tool("part_labels", "Make an A4 PDF of one label for every piece. Print at actual size. small has 21, medium 14, large 8 labels per sheet.", { item: z.string().optional(), size: z.enum(["small", "medium", "large"]).default("medium") }, async a => attempt(async () => {
    const model = workshopModel(ctx.turn, a.item), list = makeCutList(model.payload, model.title);
    return keepWorkshopFile(ctx.turn, `${model.title} labels`, labelsPdf(list, a.size, localDay()));
  })),
  tool("stock_on_hand", "Show the lengths, sheets and offcuts the owner has recorded.", {}, async () => attempt(() => showStock(ctx))),
  tool("set_stock", "Change stock only when the owner asked on this turn. count zero removes a line. For a cut layout, first propose its changes with apply false; apply true records that it was cut, once, only when the owner said so.", { lines: z.array(STOCK_LINE).max(100).optional(), cut_layout: z.string().optional(), apply: z.boolean().default(false) }, async a => attempt(() => {
    if (!!a.cut_layout === !!a.lines?.length) throw new Error("Give stock lines or one cut layout.");
    return a.cut_layout ? recordCut(ctx, a.cut_layout, a.apply) : changeStock(ctx, a.lines!);
  })),
  tool("cutting_layout", "Show one card per proved way to cut, with buying, stock drawings, usable offcuts and sheet cutting order. Use a model or named pieces, using matching offcuts and stock on hand before buying. Sizes are millimetres; blade defaults to 3 and trim to zero, stated on screen. Leave lengths and sheets out unless the owner named the sizes they can buy: it then chooses among the common lengths from 2.4 to 6 m, or 2400 by 1200 sheets, and buys the smallest that does the job. Sheet cuts run edge to edge. Nothing changes stock until the owner says it was cut.", { item: z.string().optional(), pieces: z.array(namedPiece).max(120).optional(), mode: z.enum(["lengths", "sheets"]).optional(), blade: z.number().finite().min(0).max(20).optional(), trim: z.number().finite().min(0).max(100).optional(), lengths: z.array(size).min(1).max(20).optional(), sheets: z.array(z.tuple([size, size])).min(1).max(20).optional(), use_stock: z.boolean().optional(), allow_turning: z.boolean().optional() }, async a => attempt(() => {
    return planCutting(ctx, a);
  })),
];
};
