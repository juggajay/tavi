import type { CuttingInput, CutNode, Layout } from "../shared/cutting/types.js";
import { optimise } from "../shared/cutting/optimiser.js";
import { checkLayout } from "../shared/cutting/checker.js";
import { showSketch, showTable } from "../brain/showTools.js";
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
      if (n.length >= b.stock.length * (bar ? 0.12 : 0.25) && (bar || n.width >= b.stock.width * 0.08)) shapes.push({ type: "label", at: [n.x + n.length / 2, bar ? bar / 2 : n.y + n.width / 2], text: `Left ${size(n.length, n.width)}`.slice(0, 60) });
    }
  };
  free(b.tree);
  for (const p of b.pieces) {
    shapes.push({ type: "rect", x: p.x, y: bar ? 0 : p.y, w: p.length, h: bar || p.width, fill: "timber" });
    shapes.push({ type: "label", at: [p.x + p.length / 2, bar ? bar / 2 : p.y + p.width / 2], text: (p.length >= b.stock.length * (bar ? 0.12 : 0.25) ? `${p.id.split(":")[0]} · ${size(p.length, p.width)}` : p.id.split(":")[0]).slice(0, 60) });
  }
  return shapes;
}
export function showLayout(turn: TurnInfo, input: CuttingInput, layout: Layout, title: string) {
  const rows = layout.boards.flatMap((b, i) => b.pieces.map(p => [String(i + 1), b.source === "buy" ? "Buy" : b.stock.offcut ? "Offcut on hand" : "On hand", `${b.stock.thickness} × ${b.stock.width} × ${b.stock.length}`, input.pieces.find(x => x.id === p.id)!.mark, `${p.length} × ${p.width}`, p.turned ? "Turned" : "As listed"]));
  for (let i = 0; i < rows.length; i += 200) showTable(turn, { title: `${title}: ${layout.aim}`, columns: ["Stock", "Use", "Stock size mm", "Mark", "Size mm", "Direction"], rows: rows.slice(i, i + 200), note: `${layout.claim}. ${layout.wastePercent.toFixed(1)}% left as offcuts, trims and blade waste; ${layout.setups} different set-ups. Nothing changes stock on hand.` });
  showTable(turn, { title: "What to buy", columns: ["Stock size", "Count"], rows: layout.bought.map(b => { const s = input.buy.find(s => s.id === b.stock)!; return [`${s.material} ${s.thickness} × ${s.width} × ${s.length} mm`, String(b.count)]; }) });
  layout.boards.forEach((b, i) => {
    const shapes = layoutShapes(layout, i, input.mode);
    for (let start = 1; start < shapes.length; start += 198) {
    const shown = showSketch(turn, { title: `${title}: stock ${i + 1}${shapes.length > 200 ? `, view ${Math.floor((start - 1) / 198) + 1}` : ""}`, shapes: [shapes[0], ...shapes.slice(start, start + 198)], note: `${b.stock.material} ${b.stock.thickness} × ${b.stock.width} × ${b.stock.length} mm. Blade ${input.blade} mm; trim ${b.trim} mm. Hatched pieces are left over.${input.mode === "lengths" ? " The bar is drawn deeper than it is so the marks can be read." : ""} Shape blanks from their drawing.` });
    if ("error" in shown) throw new Error(shown.error);
    }
  });
  if (input.mode === "sheets") for (let i = 0; i < layout.order.length; i += 200) showTable(turn, { title: "Cutting order", columns: ["Step", "Cut"], rows: layout.order.slice(i, i + 200).map((line, n) => [String(i + n + 1), line]) });
  showTable(turn, { title: "Usable offcuts after cutting", columns: ["Stock", "Material", "Thickness mm", "Length mm", "Width mm"], rows: layout.offcuts.map(o => [String(o.board + 1), o.material, String(o.thickness), String(o.length), String(o.width)]) });
  return { ...layout, rows };
}
