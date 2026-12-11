// The project space's words and picks, worked out from the model alone (pure, so the unit tests read them): the pieces
// for the Pieces list, a piece's parts by name ("Studs (14)"), what the card says about a pick, the chip's words, and
// the pick that goes with the owner's next message (protocol ScreenPick; the gateway checks it with checkedPick and
// tells the bot again from the saved item).
import type { ModelPayload, ScreenPick, Vec3 } from "../../../../src/shared/protocol.js";
import { mm, pieceOfPart, sizeWords, spotOn } from "../../../../src/shared/model3d/spot.js";
import { JOINT_MAX, lower, partLabels, placesOf, plural as pluralLabel, touchWords, type Half, type Meet } from "../../../../src/shared/model3d/meet.js";

/**
 * What is picked, by part ids (they last when the bot makes a newer version of the model). joint: parts picked together
 * (a box, or Shift-click), taken as the joint where they meet; several: picked that way (a box or Shift-click), so the
 * card offers the joint or just the parts; focus: the box he drew, as half-spaces (where they meet is found inside it).
 */
export type Picked = { kind: "part" | "piece" | "spot" | "joint"; ids: string[]; piece?: string; at?: Vec3; several?: boolean; focus?: Half[] };
export type PieceEntry = { key: string; name: string; sub: string; ids: string[]; wall: boolean; base: boolean };
export type PartFacts = { size: Vec3; min: Vec3; max: Vec3 };

const NUMBERS = ["No", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve"];
export const countWord = (n: number) => NUMBERS[n] ?? String(n);
const MATERIAL: Record<string, string> = { concrete: "Concrete", steel: "Steel", ply: "Plywood", mdf: "MDF", plain: "" };

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** When a step was made, as a person would say it: "Today, 2:14 pm", "Yesterday, 9:05 am", "3 Dec, 4:30 pm" (the year too when it isn't this one). */
export function whenWords(at: string, now = new Date()): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((day(now) - day(d)) / 86_400_000), h = d.getHours();
  const date = days === 0 ? "Today" : days === 1 ? "Yesterday" : `${d.getDate()} ${MONTHS[d.getMonth()]}${d.getFullYear() === now.getFullYear() ? "" : ` ${d.getFullYear()}`}`;
  return `${date}, ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
/** How many parts a change touches, for the preview bar: "2 new", "1 changed", "none removed". */
export const partCount = (n: number, what: "new" | "changed" | "removed") => `${n || "none"} ${what}`;

/** A name for more than one: "Stud" → "Studs", "Bottom plate" → "Bottom plates"; a name ending in a tag ("Lintel D01") stays. */
export function plural(name: string, n: number) {
  if (n === 1 || !/[a-z]$/.test(name)) return name;
  return /(s|x|ch|sh)$/.test(name) ? `${name}es` : `${name}s`;
}

/** Whether a model (or an arrangement's piece, by its parts' names) is a wall frame: a line on the plan, or plates and studs. */
function wallLike(payload: ModelPayload, ids: string[], line?: unknown) {
  if (line) return true;
  const names = new Set(payload.parts.filter((p) => ids.includes(p.id)).map((p) => p.name));
  return names.has("Stud") && (names.has("Top plate") || names.has("Bottom plate"));
}
export const isWallModel = (payload: ModelPayload) => payload.made_by?.recipe === "wall_frame";

/** The pieces for the Pieces list: the base and each piece of an arrangement, or the whole model as one entry. */
export function piecesOf(payload: ModelPayload, title: string): PieceEntry[] {
  const arr = payload.arrangement;
  if (!arr) return [{ key: "model", name: title, sub: "", ids: payload.parts.map((p) => p.id), wall: isWallModel(payload), base: false }];
  const out: PieceEntry[] = [];
  const base = arr.base ? payload.parts.find((p) => p.id === arr.base!.part) : undefined;
  if (base) out.push({ key: "base", name: "Base", sub: MATERIAL[base.material] ?? "", ids: [base.id], wall: false, base: true });
  for (const pc of arr.pieces) {
    const wall = wallLike(payload, pc.parts, pc.line);
    const sub = wall ? `${mm(pc.size[0])} long` : pc.title.toLowerCase().includes(pc.name.toLowerCase()) ? "" : pc.title;
    out.push({ key: `piece:${pc.name}`, name: pc.name, sub, ids: [...pc.parts], wall, base: false });
  }
  return out;
}

/** A piece's parts by name, in the order they first come: [{ name: "Studs", ids }]. */
export function groupsOf(payload: ModelPayload, ids: string[]) {
  const byId = new Map(payload.parts.map((p) => [p.id, p]));
  const groups = new Map<string, string[]>();
  for (const id of ids) {
    const name = byId.get(id)?.name;
    if (name) groups.set(name, [...(groups.get(name) ?? []), id]);
  }
  return [...groups].map(([name, list]) => ({ name: plural(name, list.length), ids: list }));
}

/** The piece a part is in, as the Pieces list names it, and whether it's a wall; nothing for the base or a single model. */
export function pieceFor(payload: ModelPayload, id: string): { name: string; wall: boolean } | null {
  const found = pieceOfPart(payload, id);
  return found ? { name: found.piece.name, wall: wallLike(payload, found.piece.parts, found.piece.line) } : null;
}
/** Whole millimetres, for the card and the chip (the bot is told to a tenth, from the saved model). */
const w = (v: number) => mm(Math.round(v));
const pieceWords = (p: { name: string; wall: boolean }) => (p.wall && !/^wall\b/i.test(p.name) ? `Wall ${p.name}` : p.name);

/** The card for a pick: a title, a line of plain words, and the button that widens it to the whole piece. */
export function cardFor(payload: ModelPayload, facts: (id: string) => PartFacts | undefined, picked: Picked, title: string) {
  const byId = new Map(payload.parts.map((p) => [p.id, p]));
  const first = picked.ids[0], piece = picked.piece ? pieceByName(payload, picked.piece) : first ? pieceFor(payload, first) : null;
  const whole = piece ? `Whole ${pieceWords(piece).replace(/^Wall /, "wall ")}` : payload.arrangement ? "" : "Whole model";
  if (picked.kind === "piece") {
    const ids = piece ? payload.arrangement!.pieces.find((p) => p.name === piece.name)!.parts : payload.parts.map((p) => p.id);
    const size = piece ? payload.arrangement!.pieces.find((p) => p.name === piece.name)!.size : undefined;
    return { title: piece ? pieceWords(piece) : title, line: `${countWord(ids.length)} ${ids.length === 1 ? "part" : "parts"}${size ? `, ${mm(size[0])} long and ${mm(size[2])} high` : ""}.`, whole: "" };
  }
  if (picked.kind === "spot" && picked.at && first) {
    const on = byId.get(first)?.name.toLowerCase() ?? "a part";
    const where = spotWords(payload, first, picked.at);
    return { title: piece ? `A spot on ${piece.name}` : "A spot", line: `${where.charAt(0).toUpperCase()}${where.slice(1)}. On ${/^[aeiou]/.test(on) ? "an" : "a"} ${on}.`, whole };
  }
  const parts = picked.ids.map((id) => byId.get(id)).filter((p) => !!p);
  const names = [...new Set(parts.map((p) => p.name))];
  const sizes = picked.ids.map((id) => facts(id)?.size).filter((s): s is Vec3 => !!s);
  const inPiece = piece ? `${pieceWords(piece)}.` : "";
  if (parts.length === 1) {
    const f = facts(first);
    // a member standing up in a wall: where it is along the wall, from the wall's start
    const upright = f && piece?.wall && f.max[2] - f.min[2] >= Math.max(f.max[0] - f.min[0], f.max[1] - f.min[1]);
    const along = upright ? spotOn(payload, first, [(f.min[0] + f.max[0]) / 2, (f.min[1] + f.max[1]) / 2, f.min[2]]).along : null;
    const words = sizes[0] ? sizeWords(sizes[0]) : "";
    return { title: parts[0].name, line: `${[parts[0].name, words].filter(Boolean).join(", ")}.${inPiece ? ` ${inPiece.slice(0, -1)}${along !== null ? `, ${w(along)} from its start` : ""}.` : ""}`, whole };
  }
  const label = names.length === 1 ? plural(names[0], parts.length) : "parts";
  const all = new Set(sizes.map(sizeWords));
  const lengths = sizes.map((s) => Math.max(...s));
  const sized = all.size === 1 ? `, ${[...all][0]}` : names.length === 1 && sizes.length ? `, ${mm(Math.min(...lengths))} to ${mm(Math.max(...lengths))} long` : "";
  return { title: `${names.length === 1 ? label : `${parts.length} parts`}${piece ? ` in ${piece.name}` : ""}`, line: `${countWord(parts.length)} ${label.charAt(0).toLowerCase()}${label.slice(1)}${sized}.`, whole };
}
function pieceByName(payload: ModelPayload, name: string) {
  const pc = payload.arrangement?.pieces.find((p) => p.name === name);
  return pc ? { name: pc.name, wall: wallLike(payload, pc.parts, pc.line) } : null;
}

/** A spot in words: on a piece along and up it; on the base by x and y; on a single wall along and up; else x, y, z. */
export function spotWords(payload: ModelPayload, id: string, at: Vec3) {
  const s = spotOn(payload, id, at);
  if (s.piece) return `${w(s.along)} along ${s.piece}, ${w(s.up)} up`;
  if (payload.arrangement?.base?.part === id) return `on the base at x ${w(at[0])}, y ${w(at[1])}`;
  if (isWallModel(payload)) return `${w(s.along)} along, ${w(s.up)} up`;
  return `at x ${w(at[0])}, y ${w(at[1])}, z ${w(at[2])}`;
}

/* ---------- several parts picked together (a box, or Shift-click), and the joint where they meet ---------- */

const and = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : (xs[0] ?? ""));
/** The same label more than once is counted: [["Top plate (W1)", 2], ["Stud", 1]]. */
function counted(labels: string[]) {
  const m = new Map<string, number>();
  for (const l of labels) m.set(l, (m.get(l) ?? 0) + 1);
  return [...m];
}
/**
 * Parts as the card lists them: "Top plate (W1), Top plate (W2), Stud"; "2 top plates (W1)". most: at most this many
 * kinds, then how many more parts ("..., and 31 more"), so a box over a big model doesn't fill the screen with names.
 */
export function listWords(labels: string[], most = Infinity) {
  const c = counted(labels), shown = c.slice(0, most), rest = c.slice(most).reduce((t, [, n]) => t + n, 0);
  return `${shown.map(([l, n]) => (n === 1 ? l : `${n} ${lower(pluralLabel(l, n))}`)).join(", ")}${rest ? `, and ${rest} more` : ""}`;
}
/** The most kinds of part a card names for a pick too big for one joint, and for the parts away from the joint. */
const CARD_KINDS = 8, AWAY_KINDS = 3;
/** Parts as the chip says them: "Top plate (W1), Top plate (W2) and a stud". */
function chipList(labels: string[]) {
  return and(counted(labels).map(([l, n]) => (n > 1 ? `${n} ${lower(pluralLabel(l, n))}` : / \(/.test(l) ? l : `${/^[aeiou]/i.test(l) ? "an" : "a"} ${lower(l)}`)));
}
/**
 * The parts of a pick in the joint (with a contact where they meet), those that touch others only away from it (a stud
 * further along, parts in another place), and those that touch none of the others.
 */
function meeting(meet: Meet) {
  const touched = new Set(meet.touches.flatMap((t) => [t.a, t.b])), inJoint = new Set(meet.joint);
  return { inJoint: meet.ids.filter((_, i) => inJoint.has(i)), away: meet.ids.filter((_, i) => touched.has(i) && !inJoint.has(i)), loose: meet.loose.map((i) => meet.ids[i]) };
}

/**
 * Where parts meet, in his terms: "Corner of W1 and W2, 2655 up"; "Where W2 meets W1, 2400 from its start, 1200 up";
 * "Wall W1, 4500 from its start, 2400 up"; on a wall on its own "4500 along the wall, 2400 up"; else x, y and z.
 */
export function meetWhere(payload: ModelPayload, ids: string[], at: Vec3): string {
  const places = placesOf(payload, ids, at);
  const up = (u: number) => `${w(u)} up`;
  if (places.length >= 2) {
    const names = places.map((p) => p.piece), mid = places.filter((p) => !p.end), ends = places.filter((p) => p.end).map((p) => p.piece);
    if (!mid.length) return places.length === 2 ? `Corner of ${names[0]} and ${names[1]}, ${up(places[0].up)}` : `Where ${and(names)} meet, ${up(places[0].up)}`;
    if (mid.length === 1 && ends.length) return `Where ${and(ends)} ${ends.length > 1 ? "meet" : "meets"} ${mid[0].piece}, ${w(mid[0].along)} from its start, ${up(mid[0].up)}`;
    return `Where ${and(names)} cross, ${up(places[0].up)}`;
  }
  if (places.length === 1) {
    const pl = places[0], piece = pieceByName(payload, pl.piece);
    return piece?.wall ? `${pieceWords(piece)}, ${w(pl.along)} from its start, ${up(pl.up)}` : `${w(pl.along)} along ${pl.piece}, ${up(pl.up)}`;
  }
  if (isWallModel(payload)) return `${w(at[0])} along the wall, ${up(at[2])}`;
  return `At x ${w(at[0])}, y ${w(at[1])}, z ${w(at[2])}`;
}
const firstUp = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The card for parts picked together: where they meet and how ("3 parts meet here": the parts, how two of them touch,
 * where, and the joint there now), just the parts, or that they don't touch. meets: whether The joint can be offered.
 */
export function severalCard(payload: ModelPayload, picked: Picked, meet: Meet | null): { title: string; line: string; meets: boolean } {
  const n = picked.ids.length, labels = partLabels(payload, picked.ids);
  // all in one piece: it is said first ("Wall W2: 2 studs.")
  const pieces = [...new Set(picked.ids.map((id) => pieceOfPart(payload, id)?.piece.name))];
  const one = pieces.length === 1 && pieces[0] ? pieceByName(payload, pieces[0]) : null, inOne = one ? `${pieceWords(one)}: ` : "";
  if (n > JOINT_MAX) return { title: `${n} parts`, line: `${inOne}${listWords(labels, CARD_KINDS)}. Too many to work out one joint: box a smaller area.`, meets: false };
  if (!meet?.touches.length) return { title: `These ${n} parts don't touch`, line: `${inOne}${listWords(labels)}.`, meets: false };
  if (picked.kind !== "joint") return { title: `${n} parts`, line: `${inOne}${listWords(labels)}.`, meets: true };
  const { inJoint, away, loose } = meeting(meet), names = partLabels(payload, meet.ids);
  const here = meet.touches.filter((t) => t.here);
  const how = inJoint.length === 2 && here.length === 1 ? `${firstUp(touchWords(here[0], names))}. ` : "";
  const where = meet.at ? `${meetWhere(payload, inJoint, meet.at)}. ` : "";
  const joints = [...new Set(here.map((t) => t.joint.words))];
  const kinds = joints.length > 2 ? `${joints.slice(0, 2).join("; ")}; and others` : joints.join("; ");
  const by = new Map(meet.ids.map((id, i) => [id, names[i]]));
  // (a stud further along that also ends on the plate, or parts meeting somewhere else in the box: named, not counted;
  // many of them, or many touching nothing: how many)
  const awayLabels = away.map((id) => by.get(id)!);
  const beside = !away.length ? "" : counted(awayLabels).length > AWAY_KINDS ? ` ${away.length} other parts meet away from here.` : ` ${listWords(awayLabels)} ${away.length === 1 ? "meets" : "meet"} the others away from here.`;
  const apart = !loose.length ? "" : loose.length > AWAY_KINDS ? ` ${loose.length} of them touch none of the others.` : ` ${and(loose.map((id) => by.get(id)!))} ${loose.length === 1 ? "touches" : "touch"} none of the others.`;
  const places = meet.places > 1 ? ` They meet in ${meet.places} places; this is the biggest.` : "";
  return { title: `${inJoint.length} parts meet here`, line: `${inOne && !/^Wall /.test(where) ? inOne : ""}${listWords(inJoint.map((id) => by.get(id)!))}. ${how}${where}${kinds}.${beside}${apart}${places}`, meets: true };
}

/** The chip for parts picked together: "the joint where Top plate (W1), Top plate (W2) and a stud meet", or the parts. */
function severalChip(payload: ModelPayload, picked: Picked, meet: Meet | null): string {
  const piecesOf = (ids: string[]) => [...new Set(ids.map((id) => pieceOfPart(payload, id)?.piece.name))];
  const oneOf = (ps: (string | undefined)[]) => (ps.length === 1 && ps[0] ? ` in ${ps[0]}` : "");
  const pieces = piecesOf(picked.ids), inOne = oneOf(pieces);
  if (picked.kind === "joint" && meet?.touches.length) {
    // (the parts in the joint: a stud further along, or parts meeting somewhere else in the box, are not)
    const { inJoint } = meeting(meet), labels = partLabels(payload, inJoint), inJ = oneOf(piecesOf(inJoint));
    if (counted(labels).length <= CHIP_ITEMS) return `the joint where ${chipList(labels)} meet${inJ}`;
    // (many parts: where it is first, then how many)
    return meet.at ? `the joint ${placeChip(meetWhere(payload, inJoint, meet.at))} (${inJoint.length} parts)` : `the joint where ${inJoint.length} parts meet${inJ}`;
  }
  const labels = partLabels(payload, picked.ids), named = pieces.filter((x): x is string => !!x);
  return counted(labels).length <= CHIP_ITEMS ? `${chipList(labels)}${inOne}` : `${picked.ids.length} parts${named.length ? ` in ${and(named)}` : ""}`;
}
/** The chip names the parts when they are this many kinds at most; more, and it says where and how many. */
const CHIP_ITEMS = 3;
/** A place said after "the joint": "at the corner of W1 and W2, ...", "where W2 meets W1, ...", "in wall W1, ...". */
function placeChip(where: string) {
  if (/^Corner /.test(where)) return `at the ${lower(where)}`;
  if (/^(Where|At) /.test(where)) return lower(where);
  if (/^Wall /.test(where)) return `in ${lower(where)}`;
  return `at ${where}`;
}

/** The chip's words in the message box: "Stud in W1", "Studs in W1 (7)", "Wall W1", "a spot on W4, 1310 along, 1200 up". */
export function chipFor(payload: ModelPayload, picked: Picked, meet: Meet | null = null): string {
  const byId = new Map(payload.parts.map((p) => [p.id, p]));
  if (picked.kind === "joint" || (picked.several && picked.ids.length > 1)) return severalChip(payload, picked, meet);
  const first = picked.ids[0], piece = picked.piece ? pieceByName(payload, picked.piece) : first ? pieceFor(payload, first) : null;
  if (picked.kind === "piece") return piece ? pieceWords(piece) : "the whole model";
  if (picked.kind === "spot" && picked.at && first) {
    const s = spotOn(payload, first, picked.at);
    if (s.piece) return `a spot on ${s.piece}, ${w(s.along)} along, ${w(s.up)} up`;
    return `a spot ${spotWords(payload, first, picked.at)}`;
  }
  const names = [...new Set(picked.ids.map((id) => byId.get(id)?.name).filter(Boolean))] as string[];
  const label = picked.ids.length === 1 ? names[0] ?? "a part" : names.length === 1 ? plural(names[0], picked.ids.length) : `${picked.ids.length} parts`;
  return `${label}${piece ? ` in ${piece.name}` : ""}${picked.ids.length > 1 ? ` (${picked.ids.length})` : ""}`;
}

/**
 * The pick that goes with the next message: the chip's words, where it is, and the parts, piece and point. Parts picked
 * together name a piece only when they are all in it; a joint carries the point where they meet (the gateway works the
 * rest out again from the saved item).
 */
export function pickFor(itemId: string, title: string, payload: ModelPayload, picked: Picked, meet: Meet | null = null): ScreenPick {
  if (picked.kind === "joint" || (picked.several && picked.ids.length > 1)) {
    const pieces = [...new Set(picked.ids.map((id) => pieceOfPart(payload, id)?.piece.name))];
    const one = pieces.length === 1 ? pieces[0] : undefined, named = pieces.filter((x): x is string => !!x);
    const text = chipFor(payload, picked, meet), where = named.length ? `${title}, ${and(named)}` : title;
    const at = picked.kind === "joint" && meet?.at ? { at: round(meet.at) } : {};
    return { item_id: itemId, kind: picked.kind === "joint" ? "joint" : "part", text, where, model: { parts: [...picked.ids], ...(one ? { piece: one } : {}), ...at } };
  }
  const first = picked.ids[0], piece = picked.piece ?? (first ? pieceFor(payload, first)?.name : undefined);
  const text = chipFor(payload, picked), where = piece ? `${title}, ${piece}` : title;
  if (picked.kind === "piece") return { item_id: itemId, kind: "piece", text, where, model: { parts: [], ...(piece ? { piece } : {}) } };
  if (picked.kind === "spot") return { item_id: itemId, kind: "model spot", text, where, model: { parts: [first], ...(piece ? { piece } : {}), at: round(picked.at!) } };
  return { item_id: itemId, kind: "part", text, where, model: { parts: [...picked.ids], ...(piece ? { piece } : {}), ...(picked.at && picked.ids.length === 1 ? { at: round(picked.at) } : {}) } };
}
const round = (p: Vec3): Vec3 => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10, Math.round(p[2] * 10) / 10];
