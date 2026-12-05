// The Make… menu beside a 3D model (ui/src/shared/model3d-viewer/make-menu.ts): which things can be made from the model
// on screen, and the plain words sent to its bot for each, as if the owner had typed them with the model attached. The
// bot does the work with its own tools (make_shop_drawing, cut_list, cutting_layout, part_labels, assembly_view); these
// rules only follow what those tools take, so nothing is offered that they would turn down.
import type { ModelPayload } from "../protocol.js";
import { MAX_LAYOUT_PIECES } from "../cutting/optimiser.js";
import { shopDrawingRefusal } from "./drawing-support.js";

export type MakeKind = "shop" | "cut" | "layout" | "labels" | "assembly";
/** The menu's words, in its order. */
export const MAKE_LABEL: Record<MakeKind, string> = { shop: "Shop drawings", cut: "Cut list", layout: "Cutting layout", labels: "Labels", assembly: "Pulled-apart view" };
const ORDER: MakeKind[] = ["shop", "cut", "layout", "labels", "assembly"];
/** What the menu needs of the item on screen: a model, a part or piece view of one, an assembly or room view. */
export type MakeModel = { id: string; title: string; job_id?: string | null; payload: ModelPayload };

/**
 * A piece of an arrangement that is a wall or roof frame. Frame drawings are the one kind of shop drawing an arrangement
 * can have (make_shop_drawing draws its walls and roofs and outlines the rest; with none it asks for one piece at a
 * time). Told by its members' names, as the drawing tool tells a wall whose own model has gone: a wall has bottom and
 * top plates, a roof has rafters.
 */
function isFrame(payload: ModelPayload, parts: string[]) {
  const names = new Set(parts.map((id) => payload.parts.find((p) => p.id === id)?.name ?? ""));
  return (names.has("Bottom plate") && names.has("Top plate")) || [...names].some((n) => /rafter$/i.test(n));
}

/**
 * Which of the five apply, in menu order. A model on its own has all five: a wall frame, a roof, a stair, a floor frame
 * and a deck are drawn on sheets of their own, pergola and ceiling solids (and any other piece) on the general sheets.
 * An arrangement of several models has the cut list, the cutting layout and the labels (each covers every piece, the
 * base left out), shop drawings only when a piece is a wall or roof frame, and no pulled-apart view (assembly_view takes
 * one model at a time). The cutting layout takes at most MAX_LAYOUT_PIECES pieces at once, so it is left out above that.
 * A part, piece, assembly or room view shows its model whole, so it offers the same as its model.
 */
export function makeChoices(m: MakeModel): MakeKind[] {
  const p = m.payload, arr = p.arrangement;
  const pieces = p.parts.filter((x) => x.id !== arr?.base?.part).length;
  if (!pieces) return [];
  const has: Record<MakeKind, boolean> = {
    shop: !shopDrawingRefusal(p) && (!arr || arr.pieces.some((pc) => isFrame(p, pc.parts))),
    cut: true,
    layout: pieces <= MAX_LAYOUT_PIECES,
    labels: true,
    assembly: !arr,
  };
  return ORDER.filter((k) => has[k]);
}

const ASK: Record<MakeKind, string> = {
  // (a "set", so the desktop build's word swap for its screens, shop drawings to drawing sets, leaves the bot's words as
  // its tool's: to a bot, "drawing sets" are drawings he has loaded, not ones made from a model)
  shop: "Make the shop drawing set for",
  cut: "Make the cut list for",
  layout: "Make the cutting layout for",
  labels: "Make the part labels for",
  assembly: "Show the pulled-apart assembly view of",
};
/** A title as one plain quoted line: no control characters, not too long. */
const quoted = (title: string) => JSON.stringify(title.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Model");
/**
 * The words sent to the bot: plain and specific. The model is named by its title and its item id, written as the line
 * about what is on screen writes it ("[item itm_…]"), so the bot uses exactly this item even if another model has been
 * shown since, or the message waits its turn behind other work.
 */
export function makeRequest(kind: MakeKind, m: MakeModel): string {
  return `${ASK[kind]} this model, ${quoted(m.title)} [item ${m.id}].`;
}

const ASKED: Record<MakeKind, string> = { shop: "the shop drawings", cut: "the cut list", layout: "the cutting layout", labels: "the part labels", assembly: "the pulled-apart view" };
/** The line shown once it has gone: "Asked Scout for the cut list." */
export function makeAsked(kind: MakeKind, name?: string): string {
  return `Asked ${name ? `${name} ` : ""}for ${ASKED[kind]}.`;
}

/** The bot whose work made this item, from its job (a bot's turn is lh-<bot>-<uuid>), or null when it doesn't say. */
export function modelMaker(m: { job_id?: string | null }): string | null {
  return /^lh-([a-z0-9][a-z0-9-]{0,24})-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.exec(m.job_id ?? "")?.[1] ?? null;
}

/** Said when the safety switch has paused or stopped the bots: nothing can be asked for until it is back on. */
export const MAKE_STOPPED = "The safety switch has stopped the bots. Switch it back on, then ask again.";
