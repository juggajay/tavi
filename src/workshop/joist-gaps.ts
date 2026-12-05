// A joist from the stated centres that lands almost touching a fixed member, for floors, ceilings and decks. mm only.
//
// "Fixed" members are those whose place is not from the centres: trimming joists beside an opening, edge, end and rim
// joists, and joists the owner placed or moved himself. "Regular" joists are the ones from the stated centres, an
// opening's tails included. A regular joist whose clear gap to a fixed member beside it (face to face, across the
// set-out) is less than its own thickness is left out, when that member runs beside it for its whole length; one only
// partly beside is kept and said. Leaving it out makes the space from the fixed member to the next joist bigger: when
// that space is more than one joist thickness over the stated centres, the next joist moves two thirds of the extra
// toward the fixed member and the one after it a third (whole millimetres), so three spaces share it; when only the
// next one is free it moves half, sharing it over two; when none is, the bigger space stays. A joist is not free when
// the maker says so (its supports, a flooring joint, a wall line), when it would come within one thickness of another
// fixed member, meet another joist, pass one, or was already moved for another space. Every case is said in a sentence.
export type GapLine = { id: string; c: number; a: number; b: number };
export type GapFixed = { id: string; what: string; c0: number; c1: number; a: number; b: number };
export type GapResult = { out: Set<string>; moved: Map<string, number>; said: string[] };

const E = 1e-6;
const n = (v: number) => String(Math.round(v * 10) / 10);

export function shareGaps(o: {
  regular: GapLine[]; fixed: GapFixed[]; t: number; spacing: number;
  /** a maker's own reason a joist cannot move to a centre, else undefined (out: the joists already left out) */
  free: (line: GapLine, to: number, out: Set<string>) => string | undefined;
  /** a maker's own reason a joist must stay although it is close to a fixed member (it carries a flooring joint) */
  keep?: (line: GapLine) => string | undefined;
}): GapResult {
  const { fixed, t, spacing } = o, out = new Set<string>(), moved = new Map<string, number>(), said: string[] = [];
  const beside = (p: { a: number; b: number }, q: { a: number; b: number }) => Math.min(p.b, q.b) - Math.max(p.a, q.a) > E;
  const covers = (f: GapFixed, r: GapLine) => f.a <= r.a + E && f.b >= r.b - E;
  const mid = (f: GapFixed) => (f.c0 + f.c1) / 2;
  const clear = (c: number, f: GapFixed) => (c >= mid(f) ? c - t / 2 - f.c1 : f.c0 - (c + t / 2));
  const cases: { r: GapLine; f: GapFixed; gap: number }[] = [];
  for (const r of [...o.regular].sort((p, q) => p.c - q.c)) {
    const near = fixed.filter((f) => beside(f, r)).map((f) => ({ f, gap: clear(r.c, f) })).filter((x) => x.gap > -E && x.gap < t - E).sort((p, q) => p.gap - q.gap);
    if (!near.length) continue;
    const whole = near.find((x) => covers(x.f, r));
    if (!whole) { said.push(`${r.id}: kept although ${n(near[0].gap)} mm clear of ${near[0].f.what} ${near[0].f.id}, as it runs on past the end of that member`); continue; }
    const why = o.keep?.(r);
    if (why) { said.push(`${r.id}: kept although ${n(whole.gap)} mm clear of ${whole.f.what} ${whole.f.id}, because ${why}`); continue; }
    cases.push({ r, f: whole.f, gap: whole.gap });
    out.add(r.id);
  }
  const live = o.regular.filter((r) => !out.has(r.id)).map((r) => ({ ...r }));
  const at = (r: GapLine) => moved.get(r.id) ?? r.c;
  const blocked = (r: GapLine, to: number): string | undefined => {
    if (moved.has(r.id)) return `${r.id} was already moved to share another space`;
    for (const f of fixed) if (beside(f, r) && (mid(f) - r.c) * (mid(f) - to) < 0) return `${f.what} ${f.id} is in the way of ${r.id}`;
    for (const f of fixed) if (beside(f, r) && clear(to, f) < t - E) return `${r.id} would come within one joist of ${f.what} ${f.id}`;
    for (const q of live) if (q.id !== r.id && beside(q, r)) {
      if ((at(q) - r.c) * (at(q) - to) < 0) return `${q.id} is in the way of ${r.id}`;
      if (Math.abs(at(q) - to) < t - E) return `${r.id} would meet ${q.id}`;
    }
    return o.free(r, to, out);
  };
  for (const { r, f, gap } of cases) {
    const side = r.c > mid(f) ? 1 : -1, fc = mid(f);
    let s = `${r.id}: left out, ${n(gap)} mm clear of ${f.what} ${f.id} (less than one joist, ${n(t)} mm)`;
    // what lies beyond it on that side, nearest first: the joists that are left, and fixed members
    const beyond = [...live.filter((q) => beside(q, r)).map((q) => ({ q, c: at(q), fixed: false as const })), ...fixed.filter((q) => q !== f && beside(q, r)).map((q) => ({ q, c: mid(q), fixed: true as const }))]
      .filter((x) => (x.c - fc) * side > E).sort((p, q) => Math.abs(p.c - fc) - Math.abs(q.c - fc));
    const first = beyond[0];
    if (!first) { said.push(`${s}; nothing lies beyond it on that side`); continue; }
    const space = Math.abs(first.c - fc), extra = space - spacing;
    const name = first.fixed ? `${(first.q as GapFixed).what} ${first.q.id}` : first.q.id;
    if (extra <= t + E) { said.push(`${s}; the space from ${f.id} to ${name} is ${n(space)} mm centre to centre, no more than one joist over the stated ${n(spacing)}, so it stays`); continue; }
    s += `; the space from ${f.id} to ${name} would be ${n(space)} mm centre to centre, ${n(extra)} over the stated ${n(spacing)}`;
    if (first.fixed) { said.push(`${s}, and it stays: ${name} is fixed, so no joist is free to move`); continue; }
    const n1 = first.q as GapLine, second = beyond[1], n2 = second && !second.fixed ? (second.q as GapLine) : undefined;
    const m1 = Math.round((2 * extra) / 3), m2 = Math.round(extra / 3), mh = Math.round(extra / 2);
    const why1 = blocked(n1, n1.c - side * m1), why2 = n2 ? blocked(n2, n2.c - side * m2) : second ? `${(second.q as GapFixed).what} ${second.q.id} beyond it is fixed` : `nothing lies beyond ${n1.id}`;
    const spaces = (cs: number[]) => { const xs = cs.slice(1).map((c, i) => n(Math.abs(c - cs[i]))); return xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs.join(""); };
    if (!why1 && !why2) {
      const c1 = n1.c - side * m1, c2 = n2!.c - side * m2, third = beyond[2]?.c;
      moved.set(n1.id, c1); moved.set(n2!.id, c2);
      said.push(`${s}, so ${n1.id} moved ${m1} mm and ${n2!.id} moved ${m2} mm toward ${f.id}: the spaces there are now ${spaces([fc, c1, c2, ...(third === undefined ? [] : [third])])} mm`);
      continue;
    }
    const whyHalf = blocked(n1, n1.c - side * mh);
    if (!whyHalf) {
      const c1 = n1.c - side * mh;
      moved.set(n1.id, c1);
      said.push(`${s}, so ${n1.id} moved ${mh} mm toward ${f.id}, sharing it over two spaces because ${why1 ?? why2}: the spaces there are now ${spaces([fc, c1, ...(second ? [second.c] : [])])} mm`);
      continue;
    }
    said.push(`${s}, and it stays because ${whyHalf}`);
  }
  return { out, moved, said };
}
