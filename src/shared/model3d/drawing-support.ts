import type { ModelPayload } from "../protocol.js";

/**
 * Why a model has no drawing sheets, in a sentence, or null when it has. A stair was refused here until its own sheets
 * were built (stair-sheets.ts); nothing is now. Kept as the one place the drawing tools and the Make menu ask.
 */
export function shopDrawingRefusal(_model: ModelPayload): string | null {
  return null;
}

/**
 * The sheets of its own a model on its own is drawn on, as the frame drawings take them: a stair's (the general sheets
 * fail their issue checks on a stair's strings, so it is never drawn on those). Empty for anything else.
 */
export function ownFrames(model: ModelPayload): { piece: null; params: Record<string, unknown>; kind: "stair" }[] {
  return !model.arrangement && model.made_by?.recipe === "stair" ? [{ piece: null, params: model.made_by.params as Record<string, unknown>, kind: "stair" }] : [];
}

export class DrawingUnavailable extends Error {}
