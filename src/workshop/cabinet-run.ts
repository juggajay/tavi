// A run of cabinets (CAD follow-up 2): cabinets side by side along a wall, left to right, each made by the cabinet
// maker (src/workshop/cabinet.ts) from its own values, saved as one arrangement whose pieces are those cabinets. Each is
// placed by the maker's placement corner: x 0 the first cabinet's left side's outside face, each next one where the one
// before ends; every back on the wall's line (the deepest cabinet's back), so a shallower one's front stands back from
// the others'; overlay fronts at y -18 from their carcass's front edge, as the maker says. Wall cabinets go above, left
// to right from where he says (the first base cabinet's left side unless told), their undersides at the height he gives.
// Fillers, end panels, benchtops and corner cabinets are not made here. Given an overall length, the base row has to come
// to it; a refusal says by how much it doesn't and what would fit. Nothing here saves anything.
import { z } from "zod";
import type { ModelPart, ModelPayload, Vec3 } from "../shared/protocol.js";
import { MAX_ARRANGED_PARTS, MAX_PIECES, modelProblem } from "../store/model.js";
import { type Piece, assemble, pieceParts } from "./arrange.js";
import { CabinetError, type CabinetMade, makeCabinet } from "./cabinet.js";

export const CABINET_RUN_RECIPE = "cabinet_run";
/** Cabinets in a row: twelve along the floor and twelve above keep within an arrangement's 24 pieces. */
export const MOST_IN_A_ROW = 12;

const mm = (lo: number, hi: number) => z.number().finite().min(lo).max(hi);
const ONE = z.object({ name: z.string().trim().min(1).max(24).optional(), cabinet: z.record(z.string(), z.unknown()) }).strict();
export const CABINET_RUN = z
  .object({
    title: z.string().max(120).optional(),
    from: z.string().max(80).optional(),
    all: z.record(z.string(), z.unknown()).optional(),
    base: z.array(ONE).max(MOST_IN_A_ROW, `takes ${MOST_IN_A_ROW} cabinets at most; make it as two runs`).optional(),
    wall: z.array(ONE).max(MOST_IN_A_ROW, `takes ${MOST_IN_A_ROW} cabinets at most; make it as two runs`).optional(),
    wall_underside_mm: mm(900, 2400).optional(),
    wall_start_mm: mm(0, 20000).optional(),
    length_mm: mm(150, 20000).optional(),
  })
  .strict();
export type CabinetRunInput = z.infer<typeof CABINET_RUN>;

const r1 = (v: number) => Math.round(v * 10) / 10;
const fail = (s: string): never => {
  throw new CabinetError(s);
};

/** One cabinet of the run, made and placed: its corner (the maker's placement corner) where it stands. */
export type RunCabinet = { name: string; row: "base" | "wall"; values: Record<string, unknown>; made: CabinetMade; x: number; y: number; z: number; W: number; H: number; D: number };
export type RunMade = { payload: ModelPayload; cabinets: RunCabinet[]; facts: RunFacts };
export type RunFacts = {
  run: string;
  datum: string;
  cabinets: { name: string; cabinet: string; x_mm: [number, number]; front_edge_y_mm: number; underside_mm: number; parts: number }[];
  length_mm: number;
  base_row_mm: number;
  wall_row_mm?: [number, number];
  wall_line_y_mm: number;
  wall_underside_mm?: number;
  parts: number;
  not_made: string;
};

/** The run's values read; any mistake in their shape a plain sentence. */
export function parseRun(raw: unknown): CabinetRunInput {
  const r = CABINET_RUN.safeParse(raw ?? {});
  if (r.success) return r.data;
  const i = r.error.issues[0];
  if (i.code === "too_big" && (i.path[0] === "base" || i.path[0] === "wall") && i.path.length === 1) return fail(`A run takes ${MOST_IN_A_ROW} ${i.path[0]} cabinets at most; make it as two runs.`);
  if (i.code === "unrecognized_keys") return fail(`${i.keys.join(", ")} ${i.keys.length === 1 ? "isn't a value" : "aren't values"} a run knows; give its named values (title, from, all, base, wall, wall_underside_mm, wall_start_mm, length_mm), and each cabinet as { name, cabinet }.`);
  return fail(`The run's ${i.path.join(".") || "values"}: ${i.message.replace(/^Invalid input: /i, "")}. Give the base cabinets left to right (base: [{ cabinet: { width_mm: 600 } }]), and any wall cabinets in wall with wall_underside_mm.`);
}

const ASK = {
  base: "the base cabinets along the floor, left to right, each with its width",
  wall_underside_mm: "the wall cabinets' underside height above the floor",
};
/** What's missing before the run can be laid out ("key: what it is"), asked for together. */
export function runMissing(input: CabinetRunInput): string[] {
  const missing: (keyof typeof ASK)[] = [];
  if (!input.base?.length) missing.push("base");
  if (input.wall?.length && input.wall_underside_mm === undefined) missing.push("wall_underside_mm");
  return missing.map((k) => `${k}: ${ASK[k]}`);
}
/** The sentence asking for them. */
const askFor = (missing: string[]) => `Give ${missing.map((m) => { const [k, words] = m.split(": "); return `${words} (${k})`; }).join(" and ")} before laying out the run.`;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** b's values over a's, object values merged all the way down (the hinges' cup from all, their ends from the cabinet). */
const under = (a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObject(v) && isObject(out[k]) ? under(out[k] as Record<string, unknown>, v) : v;
  return out;
};
/** Each cabinet's values: the run's shared ones under its own, its kind from its row unless it says (a tall one in the base row). */
function cabinetInput(input: CabinetRunInput, one: { cabinet: Record<string, unknown> }, row: "base" | "wall"): Record<string, unknown> {
  const merged = under(input.all ?? {}, one.cabinet);
  if (merged.kind === undefined) merged.kind = row;
  if (input.from && merged.from === undefined) merged.from = input.from;
  return merged;
}

/** The difference in words: "150 short of" or "150 more than". */
const offBy = (got: number, want: number) => (got < want ? `${r1(want - got)} short of` : `${r1(got - want)} more than`);

/**
 * The whole run made and placed, or a plain refusal (CabinetError) saying why and what works: a cabinet the maker
 * refuses (named), a wall cabinet in the base row, widths that don't come to the overall length given, cabinets that
 * would stand in each other, or too many.
 */
export function buildRun(input: CabinetRunInput): RunMade {
  const missing = runMissing(input);
  if (missing.length) fail(askFor(missing));
  const rows: [("base" | "wall"), { name?: string; cabinet: Record<string, unknown> }[]][] = [["base", input.base ?? []], ["wall", input.wall ?? []]];
  const cabinets: RunCabinet[] = [];
  const names = new Set<string>();
  const counted: Record<string, number> = {};
  for (const [row, list] of rows) {
    for (const one of list) {
      const values = cabinetInput(input, one, row);
      const kind = String(values.kind);
      counted[kind] = (counted[kind] ?? 0) + 1;
      const name = one.name ?? `${kind[0].toUpperCase()}${kind.slice(1)} ${counted[kind]}`;
      if (names.has(name.toLowerCase())) fail(`Two cabinets are called "${name}"; give each its own name.`);
      names.add(name.toLowerCase());
      if (row === "base" && kind === "wall") fail(`${name} is a wall cabinet; put wall cabinets in wall, with their underside height, and only base and tall cabinets in base.`);
      if (row === "wall" && kind !== "wall") fail(`${name} is a ${kind} cabinet; put it in base (cabinets along the floor), and only wall cabinets in wall.`);
      const made = makeCabinet(values);
      if ("error" in made) fail(`${name}: ${made.error}`);
      const m = made as CabinetMade;
      cabinets.push({ name, row, values, made: m, x: 0, y: 0, z: 0, W: m.spec.W, H: m.spec.H, D: m.spec.D });
    }
  }
  if (cabinets.length > MAX_PIECES) fail(`That's ${cabinets.length} cabinets; a run takes ${MAX_PIECES} at most. Make it as two runs.`);
  const base = cabinets.filter((c) => c.row === "base"),
    wall = cabinets.filter((c) => c.row === "wall");
  // along the wall, left to right, each starting where the one before ends; every back on the wall's line
  const line = Math.max(...base.map((c) => c.D), ...wall.map((c) => c.D));
  let x = 0;
  for (const c of base) ((c.x = x), (c.y = line - c.D), (c.z = 0), (x += c.W));
  const baseRow = x;
  x = input.wall_start_mm ?? 0;
  for (const c of wall) ((c.x = x), (c.y = line - c.D), (c.z = input.wall_underside_mm!), (x += c.W));
  const wallEnd = x;
  // an overall length given: the base row comes to it exactly (no fillers or end panels are made here)
  const L = input.length_mm;
  if (L !== undefined && Math.abs(baseRow - L) > 0.5) {
    const d = r1(Math.abs(L - baseRow));
    if (baseRow < L) {
      // (what would fit, within the cabinet maker's widths of 150 to 3000)
      const wider = [...base].reverse().find((c) => c.W + d <= 3000);
      const ways = [...(wider ? [`widen one by ${d} (${wider.name} from ${wider.W} to ${r1(wider.W + d)})`] : []), ...(d >= 150 && d <= 3000 ? [`add a cabinet ${d} wide`] : d > 3000 ? [`add cabinets that come to ${d}`] : [])];
      if (!ways.length) ways.push(`make the cabinets ${d} wider between them`);
      fail(`The base cabinets add up to ${r1(baseRow)} wide, ${offBy(baseRow, L)} the ${r1(L)} run. Fillers and end panels aren't made here, so ${ways.join(", ")}, or say the run is ${r1(baseRow)} long.`);
    }
    const narrower = base.filter((c) => c.W - d >= 150).at(-1);
    fail(`The base cabinets add up to ${r1(baseRow)} wide, ${offBy(baseRow, L)} the ${r1(L)} run. ${narrower ? `Make one ${d} narrower (${narrower.name} from ${narrower.W} to ${r1(narrower.W - d)})` : "Leave a cabinet out"}, or say the run is ${r1(baseRow)} long.`);
  }
  if (L !== undefined && wall.length && wallEnd > L + 0.5) fail(`The wall cabinets end at ${r1(wallEnd)}, ${r1(wallEnd - L)} past the end of the ${r1(L)} run; take ${r1(wallEnd - L)} off their widths or start them sooner (wall_start_mm).`);
  // nothing standing in anything else: a wall cabinet over a tall one, or one low enough to meet a base cabinet
  for (const w of wall)
    for (const b of base) {
      const across = Math.min(w.x + w.W, b.x + b.W) - Math.max(w.x, b.x);
      if (across > 0.5 && w.z < b.H - 0.5) {
        const clear = [...(b.x + b.W < baseRow - 0.5 ? [`start them at ${r1(b.x + b.W)} (wall_start_mm)`] : []), ...(b.x > 0.5 ? [`end them by ${r1(b.x)}`] : [])];
        fail(`${w.name} (x ${r1(w.x)} to ${r1(w.x + w.W)}, from ${r1(w.z)} up) would stand in ${b.name} (x ${r1(b.x)} to ${r1(b.x + b.W)}, ${r1(b.H)} high). Raise the wall cabinets to ${r1(b.H)} or more${clear.length ? `, or ${clear.join(", or ")}` : ""}.`);
      }
    }
  // the arrangement: each cabinet a piece, its placement corner where it stands (assemble puts the lowest corner of its
  // box, its fronts' face with overlay fronts, on the piece's at)
  const pieces: Piece[] = cabinets.map((c, n) => {
    const pp = pieceParts(c.made.payload, String(n + 1));
    if (!pp) return fail(`${c.name} has nothing solid to place.`);
    const at: Vec3 = [c.x, c.y + c.made.facts.arrangement_placement.at[1], c.z];
    return { name: c.name, item: "", title: `${c.name}, ${c.made.facts.cabinet}`.slice(0, 200), at, turn: 0, size: pp.size, parts: pp.parts };
  });
  const count = pieces.reduce((t, pc) => t + pc.parts.length, 0);
  if (count > MAX_ARRANGED_PARTS) fail(`That's ${count} parts; a run takes ${MAX_ARRANGED_PARTS} at most. Make it as two runs.`);
  const made = assemble(pieces);
  const payload = made.payload;
  // pulled apart, each cabinet slides out and comes apart as it does on its own
  let k = 0;
  cabinets.forEach((c) =>
    c.made.payload.parts.forEach((p: ModelPart) => {
      const q = payload.parts[k++];
      const own = p.apart ?? [0, 0, 0];
      q.apart = [r1((q.apart?.[0] ?? 0) + own[0]), r1((q.apart?.[1] ?? 0) + own[1]), r1((q.apart?.[2] ?? 0) + own[2])];
    }),
  );
  const { title: _title, ...params } = input;
  payload.made_by = { recipe: CABINET_RUN_RECIPE, params: JSON.parse(JSON.stringify(params)) };
  const length = Math.max(baseRow, wallEnd);
  payload.note = `${cabinets.length} cabinets in a run, ${r1(length)} long`;
  const problem = modelProblem(payload);
  if (problem) fail(`The run can't be shown as a model (${problem.replace(/\.$/, "")}); check its cabinets.`);
  const facts: RunFacts = {
    run: `${base.length} along the floor${wall.length ? ` and ${wall.length} on the wall` : ""}, ${r1(length)} long overall`,
    datum: `x 0 is the first cabinet's left side's outside face, running left to right; every cabinet's back is on the wall's line, y ${r1(line)} from the deepest one's carcass front edge (y 0); z 0 is the floor`,
    cabinets: cabinets.map((c) => ({ name: c.name, cabinet: c.made.facts.cabinet, x_mm: [r1(c.x), r1(c.x + c.W)], front_edge_y_mm: r1(c.y), underside_mm: r1(c.z), parts: c.made.facts.parts })),
    length_mm: r1(length),
    base_row_mm: r1(baseRow),
    ...(wall.length ? { wall_row_mm: [r1(input.wall_start_mm ?? 0), r1(wallEnd)] as [number, number], wall_underside_mm: r1(input.wall_underside_mm!) } : {}),
    wall_line_y_mm: r1(line),
    parts: payload.parts.length,
    not_made: "Fillers, end panels, benchtops, kickboard runs and corner cabinets are not made here: each cabinet stands on its own.",
  };
  return { payload, cabinets, facts };
}

/** A run made, or a refusal in a sentence (missing: what to ask for). */
export function makeRun(raw: unknown): RunMade | { error: string; missing?: string[] } {
  try {
    const input = parseRun(raw);
    const missing = runMissing(input);
    if (missing.length) return { error: askFor(missing), missing };
    return buildRun(input);
  } catch (e) {
    if (e instanceof CabinetError) return { error: e.message };
    throw e;
  }
}
