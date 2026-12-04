import type { CuttingInput, Layout, CutNode, Rect } from "./types.js";

// Only the data types are shared. No packing, splitting or summary code is used here.
export function checkLayout(a: CuttingInput, layout: Layout): { ok: boolean; problems: string[] } {
  const problems: string[] = [], seen = new Set<string>(), stocks = new Map<string, number>(), expected = new Map(a.pieces.map(p => [p.id, p]));
  // (a material's name matches whatever its capitals and spacing)
  const same = (x: string, y: string) => x.trim().replace(/\s+/g, " ").toLowerCase() === y.trim().replace(/\s+/g, " ").toLowerCase();
  const close = (x: number, y: number) => Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) <= 1e-6;
  const equal = (r: Rect, s: Rect) => close(r.x, s.x) && close(r.y, s.y) && close(r.length, s.length) && close(r.width, s.width);
  const free: Layout["offcuts"] = [];
  const order: string[] = [], setups = new Set<string>();
  if (expected.size !== a.pieces.length) problems.push("The requested pieces have repeated ids.");
  let totalArea = 0, partArea = 0;
  const purchases = new Map<string, number>();
  layout.boards.forEach((b, index) => {
    const records = b.source === "hand" ? a.onHand : a.buy;
    const source = records.find(s => s.id === b.stock.id);
    if (!source || JSON.stringify(source) !== JSON.stringify(b.stock)) problems.push(`Stock ${index + 1} is not a given stock size.`);
    const key = `${b.source}:${b.stock.id}`, count = (stocks.get(key) ?? 0) + 1;
    stocks.set(key, count);
    if (b.source === "hand" && source && count > source.count) problems.push("More stock on hand was used than exists.");
    if (b.source === "buy") purchases.set(b.stock.id, (purchases.get(b.stock.id) ?? 0) + 1);
    const trim = a.mode === "lengths" && b.stock.offcut ? 0 : a.trim;
    const inner: Rect = { x: trim, y: a.mode === "sheets" ? trim : 0, length: b.stock.length - 2 * trim, width: b.stock.width - (a.mode === "sheets" ? 2 * trim : 0) };
    if (!close(b.trim, trim) || !equal(b.tree, inner) || inner.length <= 0 || inner.width <= 0) problems.push("The stock trims do not fit.");
    const fromTree = new Map<string, Rect>();
    if (trim) order.push(`Stock ${index + 1}: trim ${trim} mm at ${a.mode === "lengths" ? "each end" : "each edge"}.`);
    let nodes = 0;
    const walk = (n: CutNode, region: Rect) => {
      if (++nodes > 5000) { problems.push("Too many cuts to prove."); return; }
      if (!equal(n, region) || ![n.x, n.y, n.length, n.width].every(Number.isFinite) || n.length <= 0 || n.width <= 0) { problems.push("A cut stops short of an edge or leaves its stock."); return; }
      if (n.split) {
        if (n.piece) problems.push("A piece is also marked as a cut.");
        const s = n.split;
        if (s.axis !== "x" && s.axis !== "y") { problems.push("A cut has no direction."); return; }
        const origin = s.axis === "x" ? n.x : n.y, span = s.axis === "x" ? n.length : n.width, cut = s.at - origin;
        if (!(cut > 0 && cut < span)) { problems.push("A cut is outside its stock."); return; }
        setups.add(`${s.axis}:${cut}`);
        order.push(`Stock ${index + 1}: cut ${s.axis === "x" ? "across" : "along"} at ${s.at} mm, edge to edge from ${s.axis === "x" ? n.y : n.x} to ${s.axis === "x" ? n.y + n.width : n.x + n.length} mm.`);
        const r1: Rect = { x: n.x, y: n.y, length: s.axis === "x" ? cut : n.length, width: s.axis === "y" ? cut : n.width };
        walk(s.first, r1);
        const remaining = span - cut - a.blade;
        if (remaining > 1e-6) {
          if (!s.second) problems.push("A cut has lost its leftover.");
          else walk(s.second, { x: n.x + (s.axis === "x" ? cut + a.blade : 0), y: n.y + (s.axis === "y" ? cut + a.blade : 0), length: s.axis === "x" ? remaining : n.length, width: s.axis === "y" ? remaining : n.width });
        } else if (s.second) problems.push("There is no room for the blade gap.");
      } else if (n.piece) {
        if (fromTree.has(n.piece)) problems.push("A piece appears twice in the cuts.");
        fromTree.set(n.piece, n);
      } else if (a.mode === "lengths" ? n.length > 300 : n.length > 300 && n.width > 300) free.push({ x: n.x, y: n.y, length: n.length, width: n.width, board: index, material: b.stock.material, thickness: b.stock.thickness, grain: b.stock.grain });
    };
    walk(b.tree, inner);
    for (const p of b.pieces) {
      const original = expected.get(p.id);
      if (!original || seen.has(p.id)) problems.push("A piece is extra or appears twice.");
      seen.add(p.id);
      if (!original) continue;
      if (!equal(p, fromTree.get(p.id) ?? { x: NaN, y: NaN, length: NaN, width: NaN })) problems.push("A piece disagrees with its cutting order.");
      if (!close(p.length, p.turned ? original.width : original.length) || !close(p.width, p.turned ? original.length : original.width) || !same(original.material, b.stock.material) || original.thickness !== b.stock.thickness) problems.push("A piece has the wrong size or material.");
      if (a.mode === "lengths" && p.turned) problems.push("A length was turned.");
      if (!a.allowTurning && original.grain !== "none" && b.stock.grain !== "none" && ((original.grain === "length" ? !p.turned : p.turned) !== (b.stock.grain === "length"))) problems.push("A piece breaks its grain rule.");
      if (p.x < inner.x - 1e-6 || p.y < inner.y - 1e-6 || p.x + p.length > inner.x + inner.length + 1e-6 || p.y + p.width > inner.y + inner.width + 1e-6) problems.push("A piece sits outside its trims.");
      partArea += p.length * p.width;
    }
    if (fromTree.size !== b.pieces.length) problems.push("The cutting order and pieces differ.");
    for (let i = 0; i < b.pieces.length; i++) for (let j = i + 1; j < b.pieces.length; j++) {
      const p = b.pieces[i], q = b.pieces[j];
      const dx = Math.max(p.x, q.x) - Math.min(p.x + p.length, q.x + q.length), dy = Math.max(p.y, q.y) - Math.min(p.y + p.width, q.y + q.width);
      if (dx < -1e-6 && dy < -1e-6) problems.push("Two pieces overlap.");
      else if ((dx < -1e-6 && dy < a.blade - 1e-6) || (dy < -1e-6 && dx < a.blade - 1e-6)) problems.push("Two pieces have no blade gap.");
    }
    totalArea += b.stock.length * b.stock.width;
  });
  if (seen.size !== expected.size || [...expected.keys()].some(id => !seen.has(id))) problems.push("A requested piece is missing.");
  if (JSON.stringify(free) !== JSON.stringify(layout.offcuts)) problems.push("The offcuts do not match the free stock.");
  if (layout.bought.length !== purchases.size || layout.bought.some(p => purchases.get(p.stock) !== p.count)) problems.push("The buying list does not match the layout.");
  if (!close(layout.wastePercent, totalArea ? 100 - 100 * partArea / totalArea : 0)) problems.push("The waste figure does not match the layout.");
  if (JSON.stringify(order) !== JSON.stringify(layout.order) || setups.size !== layout.setups) problems.push("The cutting order or set-ups disagree with the cuts.");
  if (layout.claim === "fewest possible") {
    const size = a.buy[0];
    if (a.pieces.length > 12 || a.buy.length !== 1 || a.onHand.some(s => s.length !== size.length || s.width !== size.width || !same(s.material, size.material) || s.thickness !== size.thickness || s.grain !== size.grain)) problems.push("This job cannot claim a complete search.");
  }
  return { ok: !problems.length, problems: [...new Set(problems)] };
}
