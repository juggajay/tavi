// Where something picked on a 3D model is, in words and numbers a bot can act on (the desktop's project space). Which
// piece of an arrangement a part belongs to, and where a point is in that piece's own millimetres: along it from its
// start, across it from its first face, and up from its underside. For a wall frame those are the wall's own x, y and z
// (make_wall_frame's frame), so "put a window here" gives change_wall_frame its offset and sill straight from the pick.
// Pure, no imports beyond the types: the app works it out for the chip, and the gateway again from the saved item.
import type { ModelPayload, Vec3 } from "../protocol.js";

type Piece = NonNullable<ModelPayload["arrangement"]>["pieces"][number];
export type SpotPlace = { piece?: string; along: number; across: number; up: number };

const r1 = (v: number) => Math.round(v * 10) / 10;

/** The arrangement piece a part belongs to, with the part's place in the piece's list; null for the base or a single model. */
export function pieceOfPart(payload: ModelPayload, partId: string): { piece: Piece; n: number } | null {
  for (const piece of payload.arrangement?.pieces ?? []) {
    const n = piece.parts.indexOf(partId);
    if (n >= 0) return { piece, n };
  }
  return null;
}

/**
 * A point given in the model's own millimetres (put together), as the piece the part belongs to sees it. An
 * arrangement turns and moves each piece's parts by one place (turn about the vertical, then a move): undoing it gives
 * the piece's own frame, whose lowest corner is 0 (pieceParts), which for a wall frame is the wall's own frame. A part
 * of no piece (the base, or a model on its own) keeps the model's own x, y and z.
 */
export function spotOn(payload: ModelPayload, partId: string, at: Vec3): SpotPlace {
  const found = pieceOfPart(payload, partId);
  const place = found ? payload.parts.find((p) => p.id === partId)?.place : undefined;
  if (!found || !place) return { along: r1(at[0]), across: r1(at[1]), up: r1(at[2]) };
  const a = (place.turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const dx = at[0] - place.at[0], dy = at[1] - place.at[1];
  // turning back by the piece's turn: the transpose of the turn it was given
  return { piece: found.piece.name, along: r1(c * dx + s * dy), across: r1(-s * dx + c * dy), up: r1(at[2] - place.at[2]) };
}

/** A size in mm as people write it: whole when it is whole, else to a tenth. */
export const mm = (v: number) => (Math.abs(v - Math.round(v)) < 0.05 ? String(Math.round(v)) : v.toFixed(1));

/**
 * A part's size in words from its finished size: a long member by its section and length ("90 x 45, 2565 long"),
 * anything else by its three sizes, largest first ("6000 x 4000 x 100").
 */
export function sizeWords(size: Vec3): string {
  const [l, a, b] = [...size].sort((p, q) => q - p);
  if (!(l > 0)) return "";
  return l >= 3 * a ? `${mm(a)} x ${mm(b)}, ${mm(l)} long` : `${mm(l)} x ${mm(a)} x ${mm(b)}`;
}
