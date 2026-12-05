import type { ModelPayload } from "../protocol.js";

/**
 * Why a model has no drawing sheets, in a sentence, or null when it has. A stair was refused here until its own sheets
 * were built (stair-sheets.ts); nothing is now. Kept as the one place the drawing tools and the Make menu ask.
 */
export function shopDrawingRefusal(_model: ModelPayload): string | null {
  return null;
}

/** The recipes whose models, on their own, have drawing sheets of their own, and the kind the frame drawings know each by. */
const OWN: Record<string, "stair" | "floor" | "deck" | "ceiling" | "pergola"> = { stair: "stair", floor_frame: "floor", deck: "deck", ceiling_frame: "ceiling", pergola: "pergola" };

/**
 * The sheets of its own a model on its own is drawn on, as the frame drawings take them: a stair's (the general sheets
 * fail their issue checks on a stair's strings, so it is never drawn on those), a floor frame's, a deck's, a ceiling
 * frame's and a pergola's (their plans, sections or elevations and cutting list, not a pile of parts). Empty for
 * anything else.
 */
export function ownFrames(model: ModelPayload): { piece: null; params: Record<string, unknown>; kind: "stair" | "floor" | "deck" | "ceiling" | "pergola" }[] {
  const kind = model.arrangement ? undefined : OWN[model.made_by?.recipe ?? ""];
  return kind ? [{ piece: null, params: model.made_by!.params as Record<string, unknown>, kind }] : [];
}

export class DrawingUnavailable extends Error {}
