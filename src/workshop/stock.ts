import { z } from "zod";
import { db, newId } from "../store/db.js";
import type { TurnCtx } from "../brain/turn.js";
import { ownerRequested } from "../hq/turns/requester.js";
import { showTable } from "../brain/showTools.js";
import type { Stock } from "../shared/cutting/types.js";

const size = z.number().finite().positive().max(50000);
export const STOCK_LINE = z.object({
  id: z.string().max(80).optional(), mode: z.enum(["lengths", "sheets"]), material: z.string().min(1).max(60),
  thickness: size, width: size, length: size, count: z.number().int().min(0).max(300), offcut: z.boolean().default(false),
  grain: z.enum(["length", "width", "none"]).default("length"),
}).strict();
export type StockLine = Stock & { mode: "lengths" | "sheets" };
export function stockOnHand(): StockLine[] {
  return (db.prepare("SELECT line_json FROM workshop_stock ORDER BY id").all() as { line_json: string }[]).map(r => JSON.parse(r.line_json));
}
export function askedStockTurn(ctx: TurnCtx) {
  if (ctx.test || !ctx.turn.persist || ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) throw new Error("Stock changes only on a live turn the owner asked for. Nothing was changed.");
}
export function showStock(ctx: TurnCtx, changes: string[] = []) {
  const lines = stockOnHand();
  const rows = lines.map((s, index) => [String(index + 1), s.mode === "lengths" ? "Length" : "Sheet", s.material, String(s.thickness), String(s.width), String(s.length), String(s.count), s.offcut ? "Offcut" : "Full"]);
  showTable(ctx.turn, { title: "Stock on hand", columns: ["Line", "Kind", "Material", "Thickness mm", "Width mm", "Length mm", "Count", "Stock"], rows, note: changes.length ? changes.join(" ").slice(0, 500) : "Nothing changes until you say so." });
  if (changes.length) for (let i = 0; i < changes.length; i += 200) showTable(ctx.turn, { title: "Stock changes", columns: ["What changed"], rows: changes.slice(i, i + 200).map(c => [c]) });
  return { lines, changes };
}
export function changeStock(ctx: TurnCtx, inputs: z.input<typeof STOCK_LINE>[]) {
  askedStockTurn(ctx);
  const changes: string[] = [];
  db.exec("BEGIN");
  try {
    for (const input of inputs) {
      const parsed = STOCK_LINE.parse(input), id = parsed.id ?? newId("stock");
      const before = db.prepare("SELECT line_json FROM workshop_stock WHERE id=?").get(id) as { line_json: string } | undefined;
      if (parsed.id && !before) throw new Error("That stock line is no longer kept. Read stock on hand again.");
      const line: StockLine = { ...parsed, id };
      if (line.count === 0) {
        if (!before) throw new Error("Choose an existing line to remove.");
        db.prepare("DELETE FROM workshop_stock WHERE id=?").run(id);
      } else db.prepare("INSERT INTO workshop_stock (id,line_json) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET line_json=excluded.line_json").run(id, JSON.stringify(line));
      changes.push(`${before ? line.count ? "Changed" : "Removed" : "Added"} ${line.material}, ${line.thickness} × ${line.width} × ${line.length} mm: ${before ? (JSON.parse(before.line_json) as StockLine).count : 0} to ${line.count}.`);
    }
    if (stockOnHand().length > 100) throw new Error("Keep stock on hand within 100 lines.");
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return showStock(ctx, changes);
}
