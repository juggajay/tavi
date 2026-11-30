import type { CuttingInput, CutNode, Layout } from "../shared/cutting/types.js";
import { optimise } from "../shared/cutting/optimiser.js";
import { checkLayout } from "../shared/cutting/checker.js";
import { createItem, publishItem } from "../store/items.js";
import type { TurnInfo } from "../brain/turn.js";
import type { SketchShape } from "../shared/protocol.js";

export function provedLayouts(input: CuttingInput, solve = optimise) {
  const layouts = solve(input);
  if (!layouts.length || layouts.some(l => !checkLayout(input, l).ok)) throw new Error("The layout could not be proved. Use the cut list instead.");
  return layouts;
}
export function layoutShapes(layout: Layout, board: number, mode: CuttingInput["mode"] = "sheets"): SketchShape[] {
  const b = layout.boards[board], bar = mode === "lengths" ? b.stock.length / 9 : 0;
  const shapes: SketchShape[] = [{ type: "rect", x: 0, y: 0, w: b.stock.length, h: bar || b.stock.width, fill: "none" }];
  const size = (length: number, width: number) => bar ? String(length) : `${length} × ${width}`;
  const free = (n: CutNode) => {
    if (n.split) { free(n.split.first); if (n.split.second) free(n.split.second); }
    else if (!n.piece) {
      shapes.push({ type: "rect", x: n.x, y: bar ? 0 : n.y, w: n.length, h: bar || n.width, fill: "hatch" });
      if (n.length >= b.stock.length * (bar ? 0.2 : 0.25) && (bar || n.width >= b.stock.width * 0.08)) shapes.push({ type: "label", at: [n.x + n.length / 2, bar ? bar / 2 : n.y + n.width / 2], text: `Left ${size(n.length, n.width)}`.slice(0, 60) });
    }
  };
  free(b.tree);
  for (const p of b.pieces) {
    shapes.push({ type: "rect", x: p.x, y: bar ? 0 : p.y, w: p.length, h: bar || p.width, fill: "timber" });
    shapes.push({ type: "label", at: [p.x + p.length / 2, bar ? bar / 2 : p.y + p.width / 2], text: (p.length >= b.stock.length * (bar ? 0.2 : 0.25) ? `${p.id.split(":")[0]} · ${size(p.length, p.width)}` : p.id.split(":")[0]).slice(0, 60) });
  }
  return shapes;
}
export function showLayout(turn: TurnInfo, input: CuttingInput, layout: Layout, title: string) {
  if (!checkLayout(input, layout).ok) throw new Error("The layout could not be proved. Use the cut list instead.");
  const rows = layout.boards.flatMap((b, i) => b.pieces.map(p => [String(i + 1), b.source === "buy" ? "Buy" : b.stock.offcut ? "Offcut on hand" : "On hand", `${b.stock.thickness} × ${b.stock.width} × ${b.stock.length}`, input.pieces.find(x => x.id === p.id)!.mark, `${p.length} × ${p.width}`, p.turned ? "Turned" : "As listed"]));
  const item = createItem(turn, { kind: "layout", title: `${title}: ${layout.aim}`, payload: {
    jobTitle: title.slice(0, 200),
    aim: layout.aim, claim: layout.claim, mode: input.mode, blade: input.blade,
    wastePercent: layout.wastePercent, setups: layout.setups,
    bought: layout.bought.map(b => ({ ...input.buy.find(s => s.id === b.stock)!, count: b.count })),
    boards: layout.boards.map((b, i) => ({ ...b.stock, source: b.source, trim: b.trim, shapes: layoutShapes(layout, i, input.mode) })),
    offcuts: layout.offcuts, order: layout.order,
  } });
  publishItem(item, turn);
  return { ...layout, rows };
}
