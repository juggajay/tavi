// What changes between two versions of a model (the project space's preview and its steps). Pure: read by the gateway
// (what a checked change would do, a step's words) and by the desktop's project space (the colours). Parts are matched
// by id: one only in the newer version is new, one only in the older is removed, and one in both whose shape, place,
// material or name differs is changed. Sizes are compared to a hundredth of a millimetre, so sums done twice agree.
import type { ModelPart, ModelPayload, Solid } from "../protocol.js";
import { partUsesCad } from "./cadFields.js";

export type ModelDiff = { added: string[]; changed: string[]; removed: string[] };
type Rec = Record<string, unknown>;

const rounded = (_k: string, v: unknown) => (typeof v === "number" ? Math.round(v * 100) / 100 || 0 : v);
const O = [0, 0, 0];
const solid = (s: Solid) => (s.type === "box" ? ["box", s.size, s.at ?? O, s.rot ?? O] : s.type === "cyl" ? ["cyl", s.r, s.h, s.axis, s.at] : ["prism", s.points, s.plane, s.depth, s.at ?? O]);
/**
 * A part as words to compare: everything that draws it, without how it slides when pulled apart. Written out value by
 * value, so a part reads the same however its fields were ordered (a saved model's are put in the store's own order).
 */
export const shapeOf = (p: ModelPart) => JSON.stringify([p.name, p.material, solid(p.stock), (p.cuts ?? []).map(solid), p.at ?? O, p.rot ?? O, p.place ? [p.place.turn, p.place.at] : null, p.grain ?? null, ...cadOf(p)], rounded);
/** The CAD fields, each value in a fixed order; nothing at all for a part without them, so it reads as before. */
const sorted = (v: unknown): unknown => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.keys(v).sort().map((k) => [k, sorted((v as Rec)[k])]) : v);
const cadOf = (p: ModelPart) => (partUsesCad(p) ? [sorted([p.joints ?? [], p.edges ?? [], p.holes ?? [], p.profile ?? null])] : []);

export function diffModels(before: Pick<ModelPayload, "parts">, after: Pick<ModelPayload, "parts">): ModelDiff {
  const was = new Map(before.parts.map((p) => [p.id, p])), now = new Set(after.parts.map((p) => p.id));
  const added: string[] = [], changed: string[] = [];
  for (const p of after.parts) {
    const q = was.get(p.id);
    if (!q) added.push(p.id);
    else if (shapeOf(q) !== shapeOf(p)) changed.push(p.id);
  }
  return { added, changed, removed: before.parts.filter((p) => !now.has(p.id)).map((p) => p.id) };
}
export const nothingChanged = (d: ModelDiff) => !d.added.length && !d.changed.length && !d.removed.length;

/**
 * The model to draw for a preview: the newer version, with the parts it no longer has kept at the end (drawn as
 * ghosts), and which parts are new, changed and removed.
 */
export function previewModel(before: ModelPayload, after: ModelPayload): { payload: ModelPayload; diff: ModelDiff } {
  const diff = diffModels(before, after), gone = new Set(diff.removed);
  return { payload: { ...after, parts: [...after.parts, ...before.parts.filter((p) => gone.has(p.id)).map(({ apart: _apart, ...p }) => p)] }, diff };
}

const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const count = (n: number) => NUMBERS[n] ?? String(n);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** "Two new parts, eight changed, none removed." */
export function countWords(d: ModelDiff) {
  if (nothingChanged(d)) return "No part changes.";
  return `${cap(count(d.added.length))} new ${d.added.length === 1 ? "part" : "parts"}, ${d.changed.length ? count(d.changed.length) : "none"} changed, ${d.removed.length ? count(d.removed.length) : "none"} removed.`;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const plain = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const r1 = (v: number) => String(Math.round(v * 10) / 10);
const same = (a: unknown, b: unknown) => JSON.stringify(a, rounded) === JSON.stringify(b, rounded);
const label = (prefix: string, key: string) => `${prefix} ${key.replace(/_mm$/, "").replace(/_/g, " ")}`.trim();
const say = (v: unknown): string => (num(v) ? r1(v) : typeof v === "boolean" ? (v ? "yes" : "no") : Array.isArray(v) && v.every(num) ? v.map(r1).join(" x ") : String(v).replace(/_/g, " "));
const simple = (v: unknown) => num(v) || typeof v === "string" || typeof v === "boolean" || (Array.isArray(v) && v.length > 0 && v.length <= 4 && v.every(num));
/** A list of things each with its own tag (a wall's openings): compared tag by tag. */
const tagged = (v: unknown): v is (Rec & { tag: string })[] => Array.isArray(v) && v.length > 0 && v.every((x) => plain(x) && typeof x.tag === "string");

/**
 * What changed between the values two versions were made from (a maker's own values: a wall's length, an opening by its
 * tag), each as a few plain words: "length 6000 to 6300", "WIN01 width 1200 to 1500", "D02 added".
 */
export function valueChanges(a: Rec, b: Rec, prefix = ""): string[] {
  const out: string[] = [];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[k], y = b[k], name = label(prefix, k);
    if (same(x, y)) continue;
    if (k === "overrides" && (x === undefined || Array.isArray(x)) && (y === undefined || Array.isArray(y))) {
      const n = (y?.length ?? 0) - (x?.length ?? 0);
      out.push(n > 0 ? `${count(n)} of your own changes added` : n < 0 ? `${count(-n)} of your own changes dropped` : "your own changes altered");
    } else if (k === "style" && (plain(x) || plain(y))) out.push(plain(x) && plain(y) && x.name !== y.name ? `style ${String(x.name)} to ${String(y.name)}` : plain(y) && !plain(x) ? `style ${String(y.name)}` : plain(x) && !plain(y) ? "style taken off" : "style values changed");
    else if ((tagged(x) || x === undefined) && (tagged(y) || y === undefined)) {
      const was = new Map((x ?? []).map((o) => [o.tag, o])), now = new Map((y ?? []).map((o) => [o.tag, o]));
      for (const [tag, o] of now) {
        if (!was.has(tag)) out.push(`${tag} added`);
        else if (!same(was.get(tag), o)) out.push(...valueChanges(was.get(tag)!, o, tag));
      }
      for (const tag of was.keys()) if (!now.has(tag)) out.push(`${tag} removed`);
    } else if (simple(x) && simple(y)) out.push(`${name} ${say(x)} to ${say(y)}`);
    else if (plain(x) && plain(y)) out.push(...valueChanges(x, y, name));
    else if (x === undefined) out.push(simple(y) ? `${name} ${say(y)}` : `${name} added`);
    else if (y === undefined) out.push(`${name} taken off`);
    else out.push(`${name} changed`);
  }
  return out;
}

const few = (said: string[], most = 3) => (said.length > most ? `${said.slice(0, most).join("; ")}; and ${count(said.length - most)} more` : said.join("; "));

/**
 * One line for what changed between two versions, in plain words. A model a maker made: its values that changed. An
 * arrangement: which pieces were added, removed, moved, turned or made again (source: the saved model a piece came
 * from, when the caller can look it up, to say what changed in it). Anything else: how many parts.
 */
export function stepWords(before: ModelPayload, after: ModelPayload, source?: (item: string) => ModelPayload | undefined): string {
  const said: string[] = [];
  const A = before.arrangement, B = after.arrangement;
  if (A && B) {
    const was = new Map(A.pieces.map((p) => [p.name, p]));
    for (const p of B.pieces) {
      const q = was.get(p.name);
      if (!q) { said.push(`${p.name} added`); continue; }
      if (q.item !== p.item) {
        const from = source?.(q.item), to = source?.(p.item);
        const inside = from?.made_by && to?.made_by && from.made_by.recipe === to.made_by.recipe ? valueChanges(from.made_by.params, to.made_by.params) : [];
        said.push(inside.length ? `${p.name}: ${few(inside, 2)}` : `${p.name} made again`);
      } else if (!same(q.parts, p.parts) || !same(q.size, p.size)) said.push(`${p.name} made again`);
      if (!same(q.turn, p.turn)) said.push(`${p.name} turned`);
      else if (!same(q.at, p.at) || !same(q.line ?? null, p.line ?? null)) said.push(`${p.name} moved`);
    }
    for (const q of A.pieces) if (!B.pieces.some((p) => p.name === q.name)) said.push(`${q.name} removed`);
    if (!same(A.base ?? null, B.base ?? null)) said.push(B.base ? (A.base ? "base changed" : "base added") : "base taken off");
  } else if (before.made_by && after.made_by && before.made_by.recipe === after.made_by.recipe) said.push(...valueChanges(before.made_by.params, after.made_by.params));
  if (said.length) return cap(few(said));
  const d = diffModels(before, after);
  return nothingChanged(d) ? "Made again, the same" : countWords(d).replace(/\.$/, "");
}
