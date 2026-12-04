import type { ModelPayload } from "../protocol.js";

/** General sheets fail the stair issue checks; use its measured parts outputs until stair sheets exist. */
export function shopDrawingRefusal(model: ModelPayload): string | null {
  return !model.arrangement && model.made_by?.recipe === "stair"
    ? "Drawing sheets for a stair aren't built yet. The cut list, labels and cutting layout work on it."
    : null;
}

export class DrawingUnavailable extends Error {}
