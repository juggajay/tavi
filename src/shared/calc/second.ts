import { CalcInputError, type CalcResult, type Check } from "./result.js";
import type { QuantityIn } from "./quantity.js";
import type { SetoutIn } from "./setout.js";
import type { ShelfIn } from "./shelf.js";

export class SecondWorkingError extends CalcInputError {
  constructor(what: string) {
    super(`${what} did not check a second way. No figure may be given. Do not round, guess or work it out yourself to get past this check.`);
  }
}

// A scoped seam lets a test break the first working without changing any formula.
let broken: ((what: string, value: number) => number) | undefined;
export function withBrokenWorkingForTest<T>(change: (what: string, value: number) => number, run: () => T): T {
  const old = broken;
  broken = change;
  try { return run(); } finally { broken = old; }
}

export function second(what: string, first: number, other: number, unit: "mm" | "count" | "number" = "mm", bound = true): Check {
  first = broken ? broken(what, first) : first;
  const tolerance = unit === "count" ? 0 : unit === "mm" ? Math.min(0.5, Math.abs(other) / 10000) : Math.abs(other) / 10000;
  const difference = Math.abs(first - other);
  // Only floating point noise is allowed in addition to the stated tolerance.
  const noise = unit === "count" ? 0 : Number.EPSILON * Math.max(1, Math.abs(first), Math.abs(other)) * 16;
  return { kind: "second", what, first, other, tolerance, value: `${first} and ${other}${unit === "mm" ? " mm" : ""}`, limit: `within ${tolerance}${unit === "mm" ? " mm" : ""}`, ok: bound && Number.isFinite(first) && Number.isFinite(other) && difference <= tolerance + noise, source: "Checked a second way" };
}

export function requireSecond(checks: Check[]): void {
  const failed = checks.find(c => c.kind === "second" && !c.ok);
  if (failed) throw new SecondWorkingError(failed.what);
}

export function checked(r: CalcResult, checks: Check[]): CalcResult {
  requireSecond(checks);
  return { ...r, checks: [...r.checks, ...checks], table: { ...r.table, rows: [...r.table.rows, ...checks.map(c => ["Check", `${c.what}: ${c.value}`, c.limit, c.source].slice(0, r.table.columns.length))] } };
}

export function coverage(what: string, count: number, cover: number, needed: number): Check {
  const epsilon = Number.EPSILON * Math.max(1, Math.abs(needed), Math.abs(count * cover)) * 16;
  const check = second(what, count, count, "count", Number.isInteger(count) && count >= 0 && count * cover >= needed - epsilon && (count === 0 || (count - 1) * cover < needed - epsilon));
  check.value += `; ${count} × ${cover} covers ${needed}; one fewer covers ${(count - 1) * cover}`;
  return check;
}

export function shelfInMetres(a: ShelfIn) {
  const length = a.span_mm / 1000, width = a.depth_mm / 1000, thickness = a.thickness_mm / 1000;
  const load = a.load_kg ?? a.load_kg_per_m! * length;
  const own = (a.density_kg_m3 ?? 0) * length * width * thickness;
  const forcePerMetre = (load + own) * 9.81 / length;
  const inertia = width * thickness ** 3 / 12, stiffness = a.e_mpa * 1e6;
  return 5 * forcePerMetre * length ** 4 / (384 * stiffness * inertia) * 1000;
}

export function concreteSecond(a: QuantityIn, total: number, withWaste: number, order: number): Check[] {
  let cubicMm = 0;
  for (const p of a.pours ?? []) {
    const face = p.shape === "pier_round" ? Math.PI * p.size_mm! ** 2 / 4 : p.shape === "pier_square" ? p.size_mm! ** 2 : p.length_mm! * p.width_mm!;
    cubicMm += face * p.depth_mm * Math.round(p.count ?? 1);
  }
  const needed = cubicMm * (100 + (a.waste_pct ?? 10)) / 100 / 1e9;
  const step = a.order_step_m3 ?? 0.2;
  return [second("Concrete volume", total, cubicMm / 1e9, "number", total > 0), second("Concrete with waste", withWaste, needed, "number"), coverage("Order steps", Math.round(order / step), step, needed), second("Order volume", order, Math.round(order / step) * step, "number")];
}

export function plasterSecond(a: QuantityIn, area: number, order: { len: number; count: number; withWaste: number }[], sw: number): Check[] {
  const mmArea = (a.surfaces ?? []).reduce((v, s) => v + s.length_mm * s.height_mm * Math.round(s.count ?? 1), 0);
  const checks = [second("Surface area", area, mmArea / 1e6, "number", area > 0)];
  for (const o of order) checks.push(coverage(`Sheets ${o.len} with waste`, o.withWaste, 1, o.count * (1 + (a.waste_pct ?? 10) / 100)));
  // Check the bare sheet count by covering each surface from its far edge.
  const expected = new Map<number, number>();
  const lengths = [...(a.sheet_lengths_mm?.length ? a.sheet_lengths_mm : [2400, 2700, 3000, 3600, 4200, 4800, 5400, 6000])].sort((x, y) => x - y);
  for (const s of a.surfaces ?? []) {
    const length = lengths.find(v => v >= s.length_mm) ?? lengths.at(-1)!;
    let rows = 0, cols = 0;
    for (let left = s.height_mm; left > 1e-7; left -= sw) rows++;
    for (let left = s.length_mm; left > 1e-7; left -= length) cols++;
    expected.set(length, (expected.get(length) ?? 0) + rows * cols * Math.round(s.count ?? 1));
  }
  for (const o of order) checks.push(second(`Sheets ${o.len}`, o.count, expected.get(o.len) ?? 0, "count"));
  return checks;
}

export function levelSecond(a: SetoutIn, out: { label: string; rl: number }[], closure?: [number, number]): Check[] {
  const rs = a.readings!;
  let previousReading = rs[0].bs!, level = a.benchmark_rl_m!;
  const checks: Check[] = [];
  for (let i = 1; i < rs.length; i++) {
    const read = (rs[i].fs ?? rs[i].is)!;
    level += previousReading - read;
    checks.push(second(`Level ${rs[i].label}`, out[i - 1].rl * 1000, level * 1000));
    previousReading = rs[i].bs ?? read;
  }
  if (closure) checks.push(second("Level booking closure", closure[0], closure[1]));
  if (!checks.length) checks.push(second("Benchmark", level * 1000, a.benchmark_rl_m! * 1000));
  return checks;
}

export function studSecond(a: SetoutIn, marks: number[], full: number, short: number, length: number | null, plates: number, nogs: number): Check[] {
  const L = a.length_mm!, t = a.stud_mm ?? 45, c = a.centres_mm!;
  const interior = Math.max(0, Math.ceil((L - t * 1.5) / c) - 1);
  let count = interior + 2, shorts = 0;
  for (const o of a.openings ?? []) {
    const near = o.from_mm - t / 2, far = o.from_mm + o.width_mm + t / 2;
    const lo = Math.max(1, Math.floor(near / c) + 1), hi = Math.min(interior, Math.ceil(far / c) - 1);
    const inside = Math.max(0, hi - lo + 1) + [t / 2, L - t / 2].filter(x => x > near && x < far).length;
    count += 2 - inside;
    shorts += inside * (o.kind === "door" ? 1 : 2);
  }
  const checks = [second("Stud positions", marks.length, interior + 2, "count"), second("Full studs", full, count, "count", count >= 0), second("Short studs", short, shorts, "count")];
  marks.forEach((m, i) => checks.push(second("Set-out from far end", m, L - (i === 0 ? L - t / 2 : i === marks.length - 1 ? t / 2 : L - i * c))));
  if (length !== null) checks.push(second("Frame height", length + Math.round(a.plates ?? 2) * (a.plate_mm ?? 45), a.frame_height_mm!, "mm", length > 0));
  const stock = a.stock_mm ?? 6000, factor = 1 + (a.waste_pct ?? 10) / 100;
  checks.push(coverage("Plate stock", plates, stock, L * Math.round(a.plates ?? 2) * factor));
  checks.push(coverage("Nogging stock", nogs, stock, Math.round(a.nogging_rows ?? 1) * Math.max(0, L - marks.length * t) * factor));
  return checks;
}
