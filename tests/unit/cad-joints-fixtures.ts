// Made-up models for the CAD engine's second set of joints: mitres (a frame's, with unequal widths, a box corner's,
// splined and dowelled), a haunched tenon, a half-blind dovetail and panels in grooves (a framed door, a drawer
// bottom). Millimetres, z up, front is low y, left is low x. Each with the numbers worked out by hand.
import type { ModelPayload } from "../../src/shared/protocol.js";

/** A picture frame lying flat, 400 x 300 outside, its four parts 45 wide and 20 thick, each placed running to the
 *  outside corners; the rails carry the mitres. */
export const FRAME: ModelPayload = {
  parts: [
    { id: "left", name: "Stile", material: "oak", stock: { type: "box", size: [45, 300, 20] } },
    { id: "right", name: "Stile", material: "oak", stock: { type: "box", size: [45, 300, 20] }, at: [355, 0, 0] },
    { id: "bottom", name: "Rail", material: "oak", stock: { type: "box", size: [400, 45, 20] }, joints: [{ kind: "mitre", mate: "left" }, { kind: "mitre", mate: "right" }] },
    { id: "top", name: "Rail", material: "oak", stock: { type: "box", size: [400, 45, 20] }, at: [0, 255, 0], joints: [{ kind: "mitre", mate: "left" }, { kind: "mitre", mate: "right" }] },
  ],
};
/** The same frame with a 60 wide top rail: its corners are cut on the line corner to corner, 36.9° and 53.1° off square. */
export const FRAME_WIDE_TOP: ModelPayload = {
  parts: [
    { id: "left", name: "Stile", material: "oak", stock: { type: "box", size: [45, 300, 20] } },
    { id: "right", name: "Stile", material: "oak", stock: { type: "box", size: [45, 300, 20] }, at: [355, 0, 0] },
    { id: "bottom", name: "Bottom rail", material: "oak", stock: { type: "box", size: [400, 45, 20] }, joints: [{ kind: "mitre", mate: "left" }, { kind: "mitre", mate: "right" }] },
    { id: "top", name: "Top rail", material: "oak", stock: { type: "box", size: [400, 60, 20] }, at: [0, 240, 0], joints: [{ kind: "mitre", mate: "left" }, { kind: "mitre", mate: "right" }] },
  ],
};
/** A frame's corner with a loose spline (5 thick, 10 into each part, stopped clear of both corners). */
export const FRAME_SPLINED: ModelPayload = {
  parts: FRAME.parts.map((p) => (p.joints ? { ...p, joints: p.joints.map((j) => ({ ...j, spline: true as const })) } : p)),
};
/** A frame's corners with two dowels each. */
export const FRAME_DOWELLED: ModelPayload = {
  parts: FRAME.parts.map((p) => (p.joints ? { ...p, joints: p.joints.map((j) => ({ ...j, dowels: 2 })) } : p)),
};
/** A box's top corner: an 18 side and an 18 top, 300 deep, mitred through their thickness; splined when asked. */
export const BOX_CORNER: ModelPayload = {
  parts: [
    { id: "side", name: "Side", material: "ply", stock: { type: "box", size: [18, 300, 400] } },
    { id: "top", name: "Top", material: "ply", stock: { type: "box", size: [600, 300, 18] }, at: [0, 0, 382], joints: [{ kind: "mitre", mate: "side" }] },
  ],
};
export const BOX_CORNER_SPLINED: ModelPayload = {
  parts: [BOX_CORNER.parts[0], { ...BOX_CORNER.parts[1], joints: [{ kind: "mitre", mate: "side", spline: true }] }],
};

/** A door's top rail (70 wide, 22 thick) haunched into a plain stile at its top end: tenon 7 thick, 33 long, its outer
 *  third (21) cut back to a 10 haunch. */
export const HAUNCH: ModelPayload = {
  parts: [
    { id: "stile", name: "Stile", material: "oak", stock: { type: "box", size: [50, 22, 700] } },
    { id: "rail", name: "Top rail", material: "oak", stock: { type: "box", size: [350, 22, 70] }, at: [50, 0, 630], joints: [{ kind: "tenon", mate: "stile", haunch: true }] },
  ],
};

/** A drawer's side half-blind dovetailed into its 20 front: the lap 5, the tails 15 long. */
export const HALF_BLIND: ModelPayload = {
  parts: [
    { id: "side", name: "Drawer side", material: "oak", stock: { type: "box", size: [400, 15, 120] }, joints: [{ kind: "dovetail", mate: "front", lap: true }] },
    { id: "front", name: "Drawer front", material: "oak", stock: { type: "box", size: [20, 300, 120] } },
  ],
};

/** A framed door standing up, 400 x 700: two 50 stiles, a 70 top rail and a 90 bottom rail, all 22 thick, the rails
 *  haunched into the stiles; a 9 panel touching the frame's inside edges, in grooves 9 wide and 10 deep all round. */
export const PANEL_DOOR: ModelPayload = {
  parts: [
    { id: "ls", name: "Stile", material: "oak", stock: { type: "box", size: [50, 22, 700] } },
    { id: "rs", name: "Stile", material: "oak", stock: { type: "box", size: [50, 22, 700] }, at: [350, 0, 0] },
    { id: "top", name: "Top rail", material: "oak", stock: { type: "box", size: [300, 22, 70] }, at: [50, 0, 630], joints: [{ kind: "tenon", mate: "ls", haunch: true }, { kind: "tenon", mate: "rs", haunch: true }] },
    { id: "bot", name: "Bottom rail", material: "oak", stock: { type: "box", size: [300, 22, 90] }, at: [50, 0, 0], joints: [{ kind: "tenon", mate: "ls", haunch: true }, { kind: "tenon", mate: "rs", haunch: true }] },
    {
      id: "panel", name: "Panel", material: "oak", stock: { type: "box", size: [300, 9, 540] }, at: [50, 6.5, 90], grain: "z",
      joints: [{ kind: "groove", mate: "ls" }, { kind: "groove", mate: "rs" }, { kind: "groove", mate: "top" }, { kind: "groove", mate: "bot" }],
    },
  ],
};

/** A drawer: a 20 front half-blind dovetailed to 12 sides, a 12 back through dovetailed, and a 6 ply bottom in grooves
 *  in all four (10 deep in the front, 6 in the sides and back, half their thickness). */
export const DRAWER: ModelPayload = {
  parts: [
    { id: "front", name: "Drawer front", material: "oak", stock: { type: "box", size: [400, 20, 150] } },
    { id: "back", name: "Drawer back", material: "oak", stock: { type: "box", size: [400, 12, 150] }, at: [0, 438, 0] },
    { id: "ls", name: "Drawer side", material: "oak", stock: { type: "box", size: [12, 450, 150] }, joints: [{ kind: "dovetail", mate: "front", lap: true }, { kind: "dovetail", mate: "back" }] },
    { id: "rs", name: "Drawer side", material: "oak", stock: { type: "box", size: [12, 450, 150] }, at: [388, 0, 0], joints: [{ kind: "dovetail", mate: "front", lap: true }, { kind: "dovetail", mate: "back" }] },
    {
      id: "bottom", name: "Drawer bottom", material: "ply", stock: { type: "box", size: [376, 418, 6] }, at: [12, 20, 10],
      joints: [{ kind: "groove", mate: "front" }, { kind: "groove", mate: "back" }, { kind: "groove", mate: "ls" }, { kind: "groove", mate: "rs" }],
    },
  ],
};
