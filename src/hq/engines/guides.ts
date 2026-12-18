// Guides for tool groups whose tools are all fetched with find_tools (the trim, 18 December 2026).
//
// The rules for the 3D model, shop drawing, reference shelf and other-computer tools were in a bot's standing words on
// every step, about 17,000 characters, though most turns use none of those tools and a bot listed only its core tools
// must call find_tools before it can use any of them. Now a bot listed only its core tools is given a group's guide with
// find_tools for that group (toolbox/core.ts), and use_tool on one of those tools, before the guide has been given in
// that conversation, gives the guide and does nothing yet. The words are the same; only when they are read changes. A
// bot listed every tool up front keeps them in its standing words, as before.
import { COMPUTER_RULES, GUIDE_RULES, MODEL_RULES, REFERENCE_RULES, SHOP_RULES, SIZE_RULES } from "../../brain/rules.js";

/** The bots' own line on changing a shop drawing (it was added to SHOP_RULES in the standing words). */
export const SHOP_ADDON = "Use add_dimension for a missing size measured from model features, or add_note for a short leader note, naming the sheet and view from look_at_drawing. Use remove_added with the id listed there to take one off; a change makes a new revision and is refused if it overlaps or cannot fit.";
export const SHOP_BOT_RULES = `${SHOP_RULES}\n${SHOP_ADDON}`;
/** The bots' own words on a model's parts, cut lists and layouts (were in the standing words of a bot with models). */
export const MODEL_PARTS = "A figure that fails its second check is refused by the tool: say so, rather than rounding, guessing or working it out another way. Use assembly_view to open a saved model pulled apart. Use cut_list for model parts and totals, show_part for a mark (and show_part with a piece's name lights it in an arrangement), part_labels for a printable sheet, and cutting_layout for stock layouts. Call a layout a good layout unless its tool says fewest possible. Stock on hand changes only when the owner asks on that live turn; after cutting, propose the used stock and new offcuts before recording the asked change. Room view needs an iPhone or iPad; its file remains assembled and at true size.";

const bullets = (text: string) => text.split(/(?=^- )/m);
const CALC_BULLET = bullets(SIZE_RULES).find((part) => part.startsWith("- Figures you work out go through the calculator"))!;
/** What stays in the standing words of SIZE_RULES: its heading and the calculator bullet (the calculators are used
 *  without the reference shelf); the rest goes with the reference guide. */
export const SIZE_STANDING = `${bullets(SIZE_RULES)[0]}${CALC_BULLET}- Sizes from a book or a maker's table, sketches of a shape, editions and standing facts: in the reference guide.`;
const SIZE_GUIDE = bullets(SIZE_RULES).filter((part) => part !== CALC_BULLET).join("").trimEnd();

/** Each guided group's words, as the guide gives them. */
export const GROUP_GUIDES: Readonly<Record<string, string>> = Object.freeze({
  model: `${MODEL_RULES}\n\n${MODEL_PARTS}`.replace('"Design choices carry their reason" above says', '"Design choices carry their reason" in your instructions says'),
  shop: SHOP_BOT_RULES,
  reference: [REFERENCE_RULES, GUIDE_RULES, SIZE_GUIDE].join("\n\n").replaceAll('"How you use your sources" below', '"How you use your sources" in your instructions'),
  computers: COMPUTER_RULES,
});
/** The blocks of the standing words each guide takes the place of. */
export const GUIDED_BLOCKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  model: [MODEL_RULES, MODEL_PARTS], shop: [SHOP_BOT_RULES], reference: [REFERENCE_RULES, GUIDE_RULES], computers: [COMPUTER_RULES],
});
export const guidedGroup = (server: string) => Object.hasOwn(GROUP_GUIDES, server);

// Which guides each bot's conversation has been given: by bot and lane, for the engine conversation it is in now (set by
// the engine as each turn starts: hermes.ts), and by turn. A new conversation has been given none.
const sessions = new Map<string, { session: string; groups: Set<string> }>();
const turns = new WeakMap<object, Set<string>>();
export function guideSession(bot: string, lane: string, session: string) {
  const key = `${bot}|${lane}`;
  if (sessions.get(key)?.session !== session) sessions.set(key, { session, groups: new Set() });
  while (sessions.size > 500) sessions.delete(sessions.keys().next().value!);
}
export function guideGiven(bot: string, lane: string, turn: object, group: string): boolean {
  return !!turns.get(turn)?.has(group) || !!sessions.get(`${bot}|${lane}`)?.groups.has(group);
}
export function noteGuide(bot: string, lane: string, turn: object, group: string) {
  const inTurn = turns.get(turn) ?? new Set<string>(); inTurn.add(group); turns.set(turn, inTurn);
  sessions.get(`${bot}|${lane}`)?.groups.add(group);
}
/** find_tools gives a group's guide again in each turn that asks for that group, unless it gave it earlier in the turn:
 *  a conversation the engine has summarised may no longer hold it word for word. */
export const guideInTurn = (turn: object, group: string) => !!turns.get(turn)?.has(group);
