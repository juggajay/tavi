// Plate loading, rounding a weight to what can be loaded, and warm-up sets. Pure functions with no imports, so the
// phone's workout page and the desktop's calculators use the very same code as the PC. Kilograms only.
//
// Loading: per side, the fewest plates that make the weight exactly, heaviest first among equal counts ("each side: 20,
// 10, 2.5"), never more of a plate than he has (a count is how many he owns, both sides together; no count is plenty).
// When it cannot be made exactly: the nearest loadable weight below and above.

export type Kit = { bar_kg: number; plates: readonly number[]; counts?: Readonly<Record<string, number | null | undefined>> };
export type Loading = { kg: number; side: number[] };
export type Load = { kg: number; exact: boolean; loading: Loading | null; below: Loading | null; above: Loading | null };
export type WarmSet = { kg: number; reps: number };

const INF = 1e9;
const grams = (kg: number) => Math.round(kg * 1000);
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const fix = (n: number) => Math.round(n * 1000) / 1000;

/** Each plate size once, heaviest first, with how many can go on one side. */
function sizes(kit: Kit) {
  return [...new Set(kit.plates.filter(p => p > 0 && Number.isFinite(p)))].sort((a, b) => b - a).map(kg => {
    const c = kit.counts?.[String(kg)];
    return { kg, g: grams(kg), max: c === undefined || c === null ? INF : Math.max(0, Math.floor(c / 2)) };
  }).filter(p => p.max > 0);
}

/** The fewest plates on one side for every total up to top units, using the sizes from i on: t[i][u]. */
function fewest(list: ReturnType<typeof sizes>, unit: number, top: number) {
  const n = list.length, t = Array.from({ length: n + 1 }, () => new Int32Array(top + 1).fill(INF));
  t[n][0] = 0;
  for (let i = n - 1; i >= 0; i--) {
    const step = list[i].g / unit, cap = Math.min(list[i].max, Math.floor(top / step));
    for (let u = 0; u <= top; u++) {
      let best = t[i + 1][u];
      for (let k = 1; k <= cap && k * step <= u; k++) { const v = t[i + 1][u - k * step] + k; if (v < best) best = v; }
      t[i][u] = best;
    }
  }
  return t;
}
/** The plates for one side: at each size, as many as still leave the fewest in all (so heavier plates come first). */
function plates(t: Int32Array[], list: ReturnType<typeof sizes>, unit: number, u: number) {
  const side: number[] = [];
  for (let i = 0; i < list.length && u > 0; i++) {
    const step = list[i].g / unit;
    for (let k = Math.min(list[i].max, Math.floor(u / step)); k >= 0; k--) {
      if (t[i + 1][u - k * step] + k === t[i][u]) { for (let j = 0; j < k; j++) side.push(list[i].kg); u -= k * step; break; }
    }
  }
  return side;
}

/** What goes on each side of the bar for this weight, or the nearest weights below and above that can be loaded. */
export function loadBar(kg: number, kit: Kit): Load {
  const bar = kit.bar_kg, alone: Loading = { kg: bar, side: [] };
  if (kg <= bar + 1e-9) return kg >= bar - 1e-9 ? { kg, exact: true, loading: alone, below: null, above: null } : { kg, exact: false, loading: null, below: null, above: alone };
  const list = sizes(kit);
  if (!list.length) return { kg, exact: false, loading: null, below: alone, above: null };
  const unit = list.reduce((a, p) => gcd(a, p.g), 0);
  const want = grams(kg - bar) / 2 / unit; // units per side, maybe not whole
  const top = Math.floor(want + list[0].g / unit) + 1;
  const t = fewest(list, unit, top);
  const at = (u: number): Loading => ({ kg: fix(bar + (2 * u * unit) / 1000), side: plates(t, list, unit, u) });
  if (Number.isInteger(want) && t[0][want] < INF) return { kg, exact: true, loading: at(want), below: null, above: null };
  let below: Loading | null = null, above: Loading | null = null;
  for (let u = Math.floor(want); u >= 0; u--) if (t[0][u] < INF && u < want) { below = at(u); break; }
  for (let u = Math.ceil(want); u <= top; u++) if (t[0][u] < INF && u > want) { above = at(u); break; }
  return { kg, exact: false, loading: null, below, above };
}

export type RoundHow = "nearest" | "down" | "up";
/** The loadable weight for a barbell lift: this one when it can be made, else the nearer of the two (the lower when
 * they are as near), or the one below or above when asked. */
export function roundToBar(kg: number, kit: Kit, how: RoundHow = "nearest") {
  const r = loadBar(kg, kit);
  if (r.exact) return fix(kg);
  const lo = r.below?.kg ?? null, hi = r.above?.kg ?? null;
  if (lo === null) return hi ?? fix(kg);
  if (hi === null) return lo;
  if (how === "down") return lo;
  if (how === "up") return hi;
  return kg - lo <= hi - kg + 1e-9 ? lo : hi;
}
/** A weight to a step (a dumbbell rack's or a machine stack's): the nearest multiple, the lower when as near. */
export function roundToStep(kg: number, step: number, how: RoundHow = "nearest") {
  if (!(step > 0)) return fix(kg);
  const q = kg / step, f = Math.floor(q + 1e-9);
  if (Math.abs(q - f) < 1e-9) return fix(f * step);
  if (how === "down") return fix(f * step);
  if (how === "up") return fix((f + 1) * step);
  return fix((q - f > 0.5 + 1e-9 ? f + 1 : f) * step);
}
/** The smallest jump the bar can make: two of the smallest plate he has. */
export const barJump = (kit: Kit) => { const list = sizes(kit); return list.length ? fix(2 * list[list.length - 1].kg) : 0; };

/** Warm-up sets worked from the first work weight: the bar x 10, about 50% x 5, about 70% x 3, about 85% x 2, each
 * rounded to what can be loaded. A step at or below the bar, within one plate step of the next, or within one plate
 * step above the bar (the bar row stays first) is dropped; none at all for light work under 1.5 x the bar. Without a
 * bar (dumbbells, machines) the same steps without the bar row, none under 4 steps. Never counted as work. */
export function warmups(work: number, o: { bar: number | null; round: (kg: number) => number; jump: number }): WarmSet[] {
  const base = o.bar ?? 0, jump = Math.max(o.jump, 0);
  if (o.bar !== null ? work < 1.5 * o.bar - 1e-9 : work < 4 * jump - 1e-9 || work <= 0) return [];
  const kept: WarmSet[] = [];
  let next = work;
  for (const [pct, reps] of [[0.85, 2], [0.7, 3], [0.5, 5]] as const) {
    const kg = o.round(work * pct);
    if (kg <= base + 1e-9 || next - kg <= jump + 1e-9 || kg >= work) continue;
    kept.unshift({ kg, reps }); next = kg;
  }
  if (o.bar !== null && kept.length && kept[0].kg - o.bar <= jump + 1e-9) kept.shift();
  return o.bar !== null ? [{ kg: o.bar, reps: 10 }, ...kept] : kept;
}
