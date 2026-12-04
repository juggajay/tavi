import type { Board, CutNode, CuttingInput, Layout, Piece, Rect, Stock } from "./types.js";

const leaves = (n: CutNode): CutNode[] => n.split ? [...leaves(n.split.first), ...(n.split.second ? leaves(n.split.second) : [])] : n.piece ? [] : [n];
const area = (r: Pick<Rect, "length" | "width">) => r.length * r.width;
// Material names match whatever their capitals and spacing ("Western red cedar" on hand, "WESTERN RED CEDAR" drawn).
const same = (x: string, y: string) => x.trim().replace(/\s+/g, " ").toLowerCase() === y.trim().replace(/\s+/g, " ").toLowerCase();
function orientations(p: Piece, stock: Stock, a: CuttingInput) {
  return [false, ...(a.mode === "sheets" ? [true] : [])].filter(turned => {
    if (a.mode === "lengths") return !turned && p.width === stock.width;
    if (a.allowTurning || p.grain === "none" || stock.grain === "none") return true;
    return (p.grain === "length" ? !turned : turned) === (stock.grain === "length");
  });
}
function board(stock: Stock, source: "hand" | "buy", number: number, a: CuttingInput): Board {
  const trim = a.mode === "lengths" && stock.offcut ? 0 : a.trim;
  return { stock: { ...stock }, source, number, trim, pieces: [], tree: { x: trim, y: a.mode === "sheets" ? trim : 0, length: stock.length - 2 * trim, width: stock.width - (a.mode === "sheets" ? 2 * trim : 0) } };
}
function split(node: CutNode, axis: "x" | "y", size: number, blade: number): CutNode {
  const span = axis === "x" ? node.length : node.width;
  if (Math.abs(size - span) < 1e-7) return node;
  const first: CutNode = { x: node.x, y: node.y, length: axis === "x" ? size : node.length, width: axis === "y" ? size : node.width };
  const remainder = span - size - blade;
  const second: CutNode | undefined = remainder > 1e-7 ? { x: node.x + (axis === "x" ? size + blade : 0), y: node.y + (axis === "y" ? size + blade : 0), length: axis === "x" ? remainder : node.length, width: axis === "y" ? remainder : node.width } : undefined;
  node.split = { axis, at: (axis === "x" ? node.x : node.y) + size, first, ...(second ? { second } : {}) };
  return first;
}
function place(b: Board, n: CutNode, p: Piece, turned: boolean, a: CuttingInput, across: boolean) {
  const length = turned ? p.width : p.length, width = turned ? p.length : p.width;
  let leaf: CutNode;
  if (a.mode === "lengths") leaf = split(n, "x", length, a.blade);
  else if (across) leaf = split(split(n, "y", width, a.blade), "x", length, a.blade);
  else leaf = split(split(n, "x", length, a.blade), "y", width, a.blade);
  leaf.piece = p.id;
  b.pieces.push({ id: p.id, turned, x: leaf.x, y: leaf.y, length, width });
}
function fits(b: Board, p: Piece, a: CuttingInput) {
  if (!same(b.stock.material, p.material) || b.stock.thickness !== p.thickness) return [];
  return leaves(b.tree).flatMap(n => orientations(p, b.stock, a).filter(t => (t ? p.width : p.length) <= n.length + 1e-7 && (t ? p.length : p.width) <= n.width + 1e-7).map(turned => ({ n, turned })));
}
function summary(boards: Board[], a: CuttingInput, claim: Layout["claim"] = "a good layout"): Layout {
  const bought = new Map<string, number>(), setups = new Set<string>(), order: string[] = [];
  const offcuts: Layout["offcuts"] = [];
  boards.forEach((b, i) => {
    if (b.source === "buy") bought.set(b.stock.id, (bought.get(b.stock.id) ?? 0) + 1);
    for (const r of leaves(b.tree)) if (a.mode === "lengths" ? r.length > 300 : r.length > 300 && r.width > 300) offcuts.push({ x: r.x, y: r.y, length: r.length, width: r.width, board: i, material: b.stock.material, thickness: b.stock.thickness, grain: b.stock.grain });
    const walk = (n: CutNode) => {
      if (!n.split) return;
      const s = n.split, position = s.at - (s.axis === "x" ? n.x : n.y);
      setups.add(`${s.axis}:${position}`);
      order.push(`Stock ${i + 1}: cut ${s.axis === "x" ? "across" : "along"} at ${s.at} mm, edge to edge from ${s.axis === "x" ? n.y : n.x} to ${s.axis === "x" ? n.y + n.width : n.x + n.length} mm.`);
      walk(s.first); if (s.second) walk(s.second);
    };
    if (b.trim) order.push(`Stock ${i + 1}: trim ${b.trim} mm at ${a.mode === "lengths" ? "each end" : "each edge"}.`);
    walk(b.tree);
  });
  const inputArea = boards.reduce((n, b) => n + b.stock.length * b.stock.width, 0), used = boards.reduce((n, b) => n + b.pieces.reduce((s, p) => s + area(p), 0), 0);
  return { aim: "Fewest bought", claim, boards, bought: [...bought].map(([stock, count]) => ({ stock, count })), offcuts, wastePercent: inputArea ? 100 * (inputArea - used) / inputArea : 0, setups: setups.size, order };
}
function greedy(a: CuttingInput, strategy: number) {
  const pieces = [...a.pieces].sort((x, y) => strategy % 3 === 1 ? x.mark.localeCompare(y.mark) || y.length - x.length || x.id.localeCompare(y.id) : strategy % 3 === 2 ? x.length - y.length || x.width - y.width || x.id.localeCompare(y.id) : area(y) - area(x) || y.length - x.length || x.id.localeCompare(y.id));
  const hand = a.onHand.flatMap(s => Array.from({ length: s.count }, (_, number) => board(s, "hand", number, a))).sort((x, y) => Number(y.stock.offcut) - Number(x.stock.offcut) || area(x.tree) - area(y.tree) || x.stock.id.localeCompare(y.stock.id) || x.number - y.number);
  const boards: Board[] = [];
  for (const p of pieces) {
    // All usable stock on hand is considered before anything can be bought.
    let chosen: { b: Board; n: CutNode; turned: boolean } | undefined;
    for (const b of hand) {
      const f = fits(b, p, a).sort((x, y) => area(x.n) - area(y.n) || Number(x.turned) - Number(y.turned))[0];
      if (f) { chosen = { b, ...f }; break; }
    }
    if (!chosen) for (const b of boards.filter(b => b.source === "buy")) {
      const f = fits(b, p, a)[0]; if (f) { chosen = { b, ...f }; break; }
    }
    if (!chosen) {
      const options = a.buy.map(s => board(s, "buy", boards.filter(b => b.source === "buy" && b.stock.id === s.id).length, a)).flatMap(b => fits(b, p, a).map(f => ({ b, ...f })));
      options.sort((x, y) => strategy % 3 === 2 ? area(y.b.tree) - area(x.b.tree) || x.b.stock.id.localeCompare(y.b.stock.id) : area(x.b.tree) - area(y.b.tree) || x.b.stock.id.localeCompare(y.b.stock.id));
      chosen = options[0];
    }
    if (!chosen) throw new Error(`Piece ${p.mark} does not fit the stock sizes. Give a larger stock size.`);
    if (!boards.includes(chosen.b)) boards.push(chosen.b);
    place(chosen.b, chosen.n, p, chosen.turned, a, strategy !== 0);
  }
  return summary(boards, a);
}

// A bought length or sheet is swapped for the smallest buying size that still takes its pieces, so nobody is told to
// buy six metres to cut under three. Stock on hand is left as it is.
function smallestThatFits(layout: Layout, a: CuttingInput): Layout {
  if (a.buy.length < 2) return layout;
  const sizes = [...a.buy].sort((x, y) => area(x) - area(y) || x.id.localeCompare(y.id));
  let changed = false;
  const boards = layout.boards.map(b => {
    if (b.source !== "buy") return b;
    const wanted = b.pieces.map(q => a.pieces.find(p => p.id === q.id)!).sort((x, y) => area(y) - area(x) || y.length - x.length || x.id.localeCompare(y.id));
    for (const s of sizes) {
      if (area(s) >= area(b.stock)) break;
      const trial = board(s, "buy", 0, a);
      const all = wanted.every(p => {
        const spot = fits(trial, p, a).sort((x, y) => area(x.n) - area(y.n) || Number(x.turned) - Number(y.turned))[0];
        if (spot) place(trial, spot.n, p, spot.turned, a, true);
        return !!spot;
      });
      if (all) { changed = true; return trial; }
    }
    return b;
  });
  if (!changed) return layout;
  const count = new Map<string, number>();
  for (const b of boards) if (b.source === "buy") { b.number = count.get(b.stock.id) ?? 0; count.set(b.stock.id, b.number + 1); }
  return summary(boards, a, layout.claim);
}

// A single stock size may include matching pieces already on hand.
function oneStockSize(a: CuttingInput) {
  const s = a.buy[0];
  return a.buy.length === 1 && a.onHand.every(h => h.length === s.length && h.width === s.width && h.thickness === s.thickness && same(h.material, s.material) && h.grain === s.grain);
}
function stockPool(a: CuttingInput) {
  return a.onHand.flatMap(s => Array.from({ length: Math.min(s.count, a.pieces.length) }, (_, n) => board(s, "hand", n, a))).sort((x, y) => Number(y.stock.offcut) - Number(x.stock.offcut) || x.stock.id.localeCompare(y.stock.id) || x.number - y.number);
}
// Every assignment is searched unless a bound or interchangeable bin proves
// that it cannot improve buying. Stock on hand is tried first.
function exactLengths(a: CuttingInput): Layout | null {
  if (a.mode !== "lengths" || a.pieces.length > 12 || !oneStockSize(a)) return null;
  const stock = a.buy[0], capacity = stock.length - 2 * a.trim;
  const pieces = [...a.pieces].sort((x, y) => y.length - x.length || x.id.localeCompare(y.id));
  type Choice = { base: Board; pieces: Piece[] };
  const bins: Choice[] = stockPool(a).map(base => ({ base, pieces: [] })), used = bins.map(() => 0);
  let best: Choice[] | null = null, bestBought = Infinity;
  function search(i: number, bought: number) {
    if (i === pieces.length) {
      if (bought < bestBought) { bestBought = bought; best = bins.filter(b => b.pieces.length).map(b => ({ base: b.base, pieces: [...b.pieces] })); }
      return;
    }
    if (bought >= bestBought) return;
    const p = pieces[i], candidates = bins.map((b, n) => ({ b, n })).filter(({ b, n }) => used[n] + p.length + (b.pieces.length ? a.blade : 0) <= b.base.tree.length + 1e-7);
    const seen = new Set<string>();
    for (const { b, n } of candidates) {
      const rank = b.base.source === "buy" ? 2 : b.base.stock.offcut ? 0 : 1;
      const key = [rank, b.base.tree.length, used[n]].join(":");
      if (seen.has(key)) continue; seen.add(key);
      const old = used[n]; used[n] += p.length + (b.pieces.length ? a.blade : 0);
      b.pieces.push(p); search(i + 1, bought); b.pieces.pop(); used[n] = old;
    }
    if (p.length <= capacity) {
      bins.push({ base: board(stock, "buy", bought, a), pieces: [p] }); used.push(p.length);
      search(i + 1, bought + 1); bins.pop(); used.pop();
    }
  }
  search(0, 0);
  if (!best) return null;
  const boards: Board[] = (best as Choice[]).map(choice => {
    const b = board(choice.base.stock, choice.base.source, choice.base.number, a);
    for (const p of choice.pieces) place(b, leaves(b.tree)[0], p, false, a, false);
    return b;
  });
  return summary(boards, a, "fewest possible");
}

type Arrangement = { length: number; width: number; piece?: Piece; turned?: boolean; axis?: "x" | "y"; first?: Arrangement; second?: Arrangement };
function exactSheets(a: CuttingInput): Layout | null {
  if (a.mode !== "sheets" || a.pieces.length > 12 || !oneStockSize(a)) return null;
  const stock = a.buy[0], length = stock.length - 2 * a.trim, width = stock.width - 2 * a.trim;
  const end = (1 << a.pieces.length) - 1, shapes: Arrangement[][] = Array.from({ length: end + 1 }, () => []);
  const keep = (mask: number, candidate: Arrangement) => {
    if (candidate.length > length + 1e-7 || candidate.width > width + 1e-7) return;
    const old = shapes[mask];
    if (old.some(s => s.length <= candidate.length && s.width <= candidate.width)) return;
    shapes[mask] = old.filter(s => !(candidate.length <= s.length && candidate.width <= s.width));
    shapes[mask].push(candidate);
  };
  a.pieces.forEach((p, i) => orientations(p, stock, a).forEach(turned => keep(1 << i, { piece: p, turned, length: turned ? p.width : p.length, width: turned ? p.length : p.width })));
  // Enumerate every binary guillotine arrangement of each subset. A dominated
  // envelope cannot fit a stock size that its smaller envelope cannot also fit.
  for (let mask = 1; mask <= end; mask++) {
    if (!(mask & (mask - 1))) continue;
    const firstBit = mask & -mask;
    for (let left = (mask - 1) & mask; left; left = (left - 1) & mask) {
      if (!(left & firstBit)) continue;
      const right = mask ^ left; if (!right) continue;
      for (const p of shapes[left]) for (const q of shapes[right]) {
        keep(mask, { axis: "x", first: p, second: q, length: p.length + a.blade + q.length, width: Math.max(p.width, q.width) });
        keep(mask, { axis: "y", first: p, second: q, width: p.width + a.blade + q.width, length: Math.max(p.length, q.length) });
      }
    }
  }
  const counts = new Map<number, number>([[0, 0]]), chosen = new Map<number, number>();
  function count(mask: number): number {
    if (counts.has(mask)) return counts.get(mask)!;
    if (shapes[mask].length) { counts.set(mask, 1); chosen.set(mask, mask); return 1; }
    const bit = mask & -mask;
    let best = Infinity;
    for (let part = mask; part; part = (part - 1) & mask) {
      if (!(part & bit) || !shapes[part].length) continue;
      const n = 1 + count(mask ^ part);
      if (n < best) { best = n; chosen.set(mask, part); }
    }
    counts.set(mask, best); return best;
  }
  if (!Number.isFinite(count(end))) return null;
  const boards: Board[] = [], pool = stockPool(a);
  for (let mask = end; mask;) {
    const part = chosen.get(mask)!, b = pool[boards.length] ?? board(stock, "buy", Math.max(0, boards.length - pool.length), a);
    const draw = (s: Arrangement, node: CutNode) => {
      if (s.piece) { place(b, node, s.piece, !!s.turned, a, false); return; }
      const first = split(node, s.axis!, s.axis === "x" ? s.first!.length : s.first!.width, a.blade);
      draw(s.first!, first); draw(s.second!, node.split!.second!);
    };
    draw(shapes[part][0], b.tree); boards.push(b); mask ^= part;
  }
  return summary(boards, a, "fewest possible");
}
/**
 * The most pieces one cutting layout takes: a whole lattice model (MAX_LATTICE_PARTS, 400) at once. Measured on this
 * PC (December 2026): 124 pieces in about 40 ms, 250 in about 110 ms, 400 in about 0.3 s, with 300 pieces of stock on
 * hand too; the checker under 10 ms. The solver stays quick past this (1,000 pieces in about 1.3 s); the limit is
 * what a card and a bot's answer can sensibly carry.
 */
export const MAX_LAYOUT_PIECES = 400;
export function optimise(a: CuttingInput): Layout[] {
  if (!a.pieces.length || a.pieces.length > MAX_LAYOUT_PIECES || !a.buy.length || a.onHand.reduce((n, s) => n + s.count, 0) > 300) throw new Error(`Use 1 to ${MAX_LAYOUT_PIECES} pieces, a buying size, and at most 300 stock pieces.`);
  if (![a.blade, a.trim].every(v => Number.isFinite(v) && v >= 0)) throw new Error("Blade and trim need to be zero or more.");
  for (const s of [...a.pieces, ...a.buy, ...a.onHand]) if (![s.length, s.width, s.thickness].every(v => Number.isFinite(v) && v > 0 && v <= 50000)) throw new Error("Every size needs to be above zero and at most 50,000 mm.");
  // With several buying sizes, each size is also tried on its own; every candidate then has its bought stock cut down
  // to the smallest size that takes the same pieces.
  const alone = a.buy.length > 1 ? a.buy.flatMap(s => [0, 1, 2].flatMap(i => { try { return [greedy({ ...a, buy: [s] }, i)]; } catch { return []; } })) : [];
  // A length cannot be turned, so a piece whose grain runs across it has to be said plainly instead of failing the proof.
  if (a.mode === "lengths" && !a.allowTurning) {
    const across = a.pieces.find(p => p.grain !== "none" && [...a.buy, ...a.onHand].some(s => s.grain !== "none" && s.grain !== p.grain));
    if (across) throw new Error(`Piece ${across.mark} has its grain running across it, so it cannot be cut from a length. Cut it from a sheet or a wide board, or allow turning if the grain does not matter.`);
  }
  const candidates = [...[0, 1, 2, 3, 4, 5].map(i => greedy(a, i)), ...alone].map(l => smallestThatFits(l, a)), exact = exactLengths(a) ?? exactSheets(a);
  if (exact) candidates.push(exact);
  const bought = (r: Layout) => r.bought.reduce((s, b) => s + b.count, 0);
  const size = (r: Layout) => r.boards.filter(b => b.source === "buy").reduce((s, b) => s + b.stock.length * b.stock.width, 0);
  const largest = (r: Layout) => Math.max(0, ...r.offcuts.map(area));
  const sorts = [(x: Layout, y: Layout) => (a.buy.length > 1 ? size(x) - size(y) || bought(x) - bought(y) : bought(x) - bought(y) || size(x) - size(y)) || Number(y.claim === "fewest possible") - Number(x.claim === "fewest possible"), (x: Layout, y: Layout) => x.setups - y.setups || bought(x) - bought(y), (x: Layout, y: Layout) => largest(y) - largest(x) || bought(x) - bought(y)];
  const names = [a.buy.length > 1 ? "Least to buy" : "Fewest bought", "Easiest to cut", "Largest offcut"], seen = new Set<string>(), out: Layout[] = [];
  sorts.forEach((sort, i) => {
    const ranked = [...candidates].sort(sort), first = ranked[0];
    const r = ranked.find(l => sort(l, first) === 0 && !seen.has(JSON.stringify(l.boards))) ?? first;
    const key = JSON.stringify(r.boards);
    // Another way to cut is only worth showing when it costs no more to buy than the first.
    if (!seen.has(key) && (!out.length || size(r) <= size(out[0]))) { seen.add(key); out.push({ ...r, aim: names[i] }); }
  });
  return out;
}
