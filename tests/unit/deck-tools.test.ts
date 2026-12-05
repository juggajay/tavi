import "../isolate.js";
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { getItem, recentItems } from "../../src/store/items.js";
import { setSetting } from "../../src/store/proactive.js";
import { deckTools } from "../../src/workshop/deck-tools.js";
import { arrangeModels, changeArrangement } from "../../src/workshop/arrange.js";
import { showModel } from "../../src/brain/modelTools.js";
import { makeWallFrame } from "../../src/workshop/wall-frame.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import type { Item } from "../../src/shared/protocol.js";
import { audit, deckInput, near, pergolaInput, random } from "./outdoor-proof.js";
import { makeDeck } from "../../src/workshop/deck.js";
import { makePergola } from "../../src/workshop/pergola.js";
type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn(), tools = deckTools({ ...newTurnCtx(), turn });
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await tools.find(t => t.name === name)!.handler(args, {})) as { content: { text: string }[] }).content[0].text);
assert.deepEqual(tools.map(t => t.name), ["check_deck", "make_deck", "change_deck", "check_pergola", "make_pergola", "change_pergola"]);
const missing = await call("check_deck", { tag: "D2" }); assert.ok(missing.missing.length >= 15); assert.match(missing.ask, /all missing/); assert.equal(missing.ready, false);
const empty = await call("check_deck", {}); assert.ok(empty.missing.includes("tag") && empty.missing.includes("boards thickness") && empty.missing.includes("height"));
assert.equal(recentItems(100).filter(i => i.kind === "model").length, 0);
assert.match((await call("make_deck", deckInput())).error, /before your yes/);
const check = await call("check_deck", { ...deckInput(), from: "Sample plan A" }); assert.equal(check.ready, true); assert.ok(check.rows.some((r: string[]) => r[0] === "joists size" && r[2] === "given (Sample plan A)"));
// The board fit is in the table: which, why it was chosen and what the others would give.
assert.ok(check.rows.some((r: string[]) => r[0] === "Board fit" && /^from start: 21 rows at a 5 gap, first row 140 wide, last 100\. The last row is 100 mm, at least half a board.*Other fits: even_gap would keep every board whole at a 3 mm gap \(21 rows\); balanced would rip the first and last rows to 120 mm each\.$/.test(r[1]) && r[2] === "worked out"));
// A joist left out beside the end joist is a row of its own; a stated fit is "given".
const close = await call("check_deck", { ...deckInput(), outline: { length: 4590, width: 2950 }, posts: { ...deckInput().posts, x: [100, 2400, 4490], y: [100, 2850] }, boards: { ...deckInput().boards, fit: "even_gap" } });
assert.equal(close.ready, true, close.refused);
assert.ok(close.rows.some((r: string[]) => r[0] === "Joist left out or moved" && /^joist-4500-0: left out, 22\.5 mm clear of end joist/.test(r[1])));
assert.ok(close.rows.some((r: string[]) => r[0] === "Board fit" && /^even gap: 20 rows at a 7\.9 gap/.test(r[1]) && r[2] === "given"));
assert.equal(recentItems(100).filter(i => i.kind === "model").length, 0, "checking saves a table only");
const forged = await call("make_deck", { ...deckInput(), from: "Sample plan A", height: 1000, confirmed: true, check_item: check.item }); assert.match(forged.error, /do not match/);
const made = await call("make_deck", { ...deckInput(), from: "Sample plan A", confirmed: true, check_item: check.item }); assert.equal(made.error, undefined, made.error); assert.equal(made.facts.counts.Post, 6);
const stored = getItem(made.item) as Model; assert.equal(stored.payload.made_by!.recipe, "deck");
const remake = makeDeck(stored.payload.made_by!.params); assert.ok(!("error" in remake)); if (!("error" in remake)) audit(remake);

const changes = [{ action: "set", values: { height: 1000 } }, { action: "override", override: { do: "move", member: "joist-450-0", by: [20, 0, 0] } }];
const proposed = await call("check_deck", { item: made.item, changes }); assert.equal(proposed.ready, true, proposed.refused);
assert.match((await call("change_deck", { item: made.item, changes, check_item: proposed.item })).error, /before your yes/);
const changed = await call("change_deck", { item: made.item, changes, confirmed: true, check_item: proposed.item }); assert.equal(changed.error, undefined, changed.error); assert.equal(changed.facts.overrides[0].result, "done"); near(changed.facts.joist_centres_mm["joist-450-0"], 470);
const againChanges = [{ action: "set", values: { height: 1100 } }];
const againCheck = await call("check_deck", { item: changed.item, changes: againChanges });
const again = await call("change_deck", { item: changed.item, changes: againChanges, confirmed: true, check_item: againCheck.item }); assert.equal(again.facts.overrides[0].result, "done"); near(again.facts.joist_centres_mm["joist-450-0"], 470);
const drop = [{ action: "drop_override", number: 1 }, { action: "set", values: { height: 900 } }];
const dropCheck = await call("check_deck", { item: again.item, changes: drop });
const back = await call("change_deck", { item: again.item, changes: drop, confirmed: true, check_item: dropCheck.item }); assert.deepEqual((getItem(back.item) as Model).payload.parts, stored.payload.parts);

// A style group is read from the existing store; the existing save tool is deliberately untouched.
const full = deckInput(), { tag: _t, title: _title, outline: _o, height: _h, ...styleValues } = full;
setSetting("wall_style:sample outdoor", JSON.stringify({ name: "Sample outdoor", from: "Sample notes B", deck: styleValues }));
const styleInput = { tag: "D3", outline: full.outline, height: full.height, style: "Sample outdoor", joists: { spacing: 600 } };
const styleCheck = await call("check_deck", styleInput); assert.equal(styleCheck.ready, true, styleCheck.refused); assert.ok(styleCheck.rows.some((r: string[]) => r[0] === "joists size" && r[2] === "style Sample outdoor (Sample notes B)"));
assert.ok(styleCheck.rows.some((r: string[]) => r[0] === "joists spacing" && r[1] === "600" && r[2] === "given"));
const styled = await call("make_deck", { ...styleInput, confirmed: true, check_item: styleCheck.item }); assert.equal(styled.error, undefined, styled.error);
assert.deepEqual(((getItem(styled.item) as Model).payload.made_by!.params.joists as object), { spacing: 600 }, "style-derived members do not become owner overrides");
assert.match((await call("check_deck", { ...styleInput, style: "Absent sample" })).refused, /not saved/);

// Every edit form stays in params; stale targets are reported, retained and can be dropped.
const ownChanges = [
  { action: "override", override: { do: "double", member: "joist-450-0", by: [45, 0, 0] } },
  { action: "override", override: { do: "remove", member: "joist-900-0" } },
  { action: "override", override: { do: "add", part: { id: "extra-sample", name: "Extra joist", size: [45, 3000, 140], at: [1000, 0, 738], grain: "y" } } },
];
const ownCheck = await call("check_deck", { item: back.item, changes: ownChanges }); assert.equal(ownCheck.ready, true, ownCheck.refused);
const own = await call("change_deck", { item: back.item, changes: ownChanges, confirmed: true, check_item: ownCheck.item }); assert.equal(own.error, undefined, own.error); assert.ok(own.facts.overrides.every((q: { result: string }) => q.result === "done"));
const staleChanges = [{ action: "set", values: { joists: { spacing: 600 } } }], staleCheck = await call("check_deck", { item: own.item, changes: staleChanges });
const stale = await call("change_deck", { item: own.item, changes: staleChanges, confirmed: true, check_item: staleCheck.item }); assert.match(stale.facts.overrides[0].result, /no longer present/); assert.equal(((getItem(stale.item) as Model).payload.made_by!.params.overrides as unknown[]).length, 3);

const pc = await call("check_pergola", pergolaInput()); assert.equal(pc.ready, true, pc.refused);
// Hand sum: deck centre450-500=-50, left face=-72.5; pergola centre600-700=-100.
// Each rejected request and its reason must be visible before confirming either maker.
for (const [kind, values, member, dx, item] of [
  ["deck", deckInput(), "joist-450-0", -500, made.item],
  ["pergola", pergolaInput(), "rafter-600", -700, undefined],
] as const) {
  const overrides = [{ do: "move", member, by: [dx, 0, 0] }];
  const result = await call(`check_${kind}`, item ? { item, changes: [{ action: "override", override: overrides[0] }] } : { ...values, overrides });
  assert.equal(result.ready, true, result.refused);
  assert.match(result.overrides[0].result, /not applied/);
  assert.ok(result.rows.some((r: string[]) => r[0] === "overrides" && r[1].includes(member)));
  assert.ok(result.rows.some((r: string[]) => r[0] === "Override 1 result" && r[1] === result.overrides[0].result));
  const table = getItem(result.item); assert.ok(table && table.kind === "table");
  assert.ok(JSON.stringify(table.payload).includes(result.overrides[0].result));
}
const pergola = await call("make_pergola", { ...pergolaInput(), confirmed: true, check_item: pc.item }); assert.equal(pergola.error, undefined, pergola.error);
// Hand sum: both first centres100+100=200;3500-200-140=3160 on each beam.
const shiftedPosts = { ...pergolaInput(), overrides: [{ do: "move", member: "post-100-100", by: [100, 0, 0] }, { do: "move", member: "post-100-2800", by: [100, 0, 0] }] };
const spanCheck = await call("check_pergola", shiftedPosts); assert.equal(spanCheck.ready, true, spanCheck.refused);
const spanMade = await call("make_pergola", { ...shiftedPosts, confirmed: true, check_item: spanCheck.item }); assert.equal(spanMade.error, undefined, spanMade.error);
assert.deepEqual(spanMade.facts.spans_mm.beam_between_posts, [3160]);
assert.deepEqual(spanMade.facts.spans_mm.by_beam.map((q: { clear_mm: number[] }) => q.clear_mm), [[3160], [3160]]);
for (const y of [100, 2800]) {
  const built = buildModel((getItem(spanMade.item) as Model).payload);
  near(built.parts.find(q => q.id === `post-3500-${y}`)!.bbox.min[0] - built.parts.find(q => q.id === `post-100-${y}`)!.bbox.max[0], 3160);
}
// The shallow housing puts a centred45 brace2.5 clear of its post; ask for its offset.
const braceCheck = await call("check_pergola", { ...pergolaInput(), beams: { ...pergolaInput().beams, housing_depth: 20 }, braces: { size: [90, 45], length: 600, places: [{ post: "post-100-2800", toward: "end" }] } });
assert.equal(braceCheck.ready, false); assert.match(braceCheck.refused, /offset_from_beam/);
const pm = makePergola((getItem(pergola.item) as Model).payload.made_by!.params); assert.ok(!("error" in pm)); if (!("error" in pm)) audit(pm);
assert.match((await call("change_pergola", { item: made.item, changes: [{ action: "set", values: { pitch: 5 } }] })).error, /not made by/);
const pchanges = [{ action: "set", values: { posts: { height: 2500 } } }, { action: "override", override: { do: "move", member: "rafter-600", by: [20, 0, 0] } }];
const pcheck = await call("check_pergola", { item: pergola.item, changes: pchanges }); assert.equal(pcheck.ready, true, pcheck.refused);
const pchanged = await call("change_pergola", { item: pergola.item, changes: pchanges, confirmed: true, check_item: pcheck.item }); assert.equal(pchanged.error, undefined, pchanged.error); near(pchanged.facts.rafter_centres_mm["rafter-600"], 620);

// Hand sum:100+140(copy)+140(move)=380; descendant380+140+140=660.
// Dropping only the rafter/joist move must leave both post centres and ids intact.
async function savedChange(kind: string, item: string, changes: Record<string, unknown>[]) {
  const check = await call(`check_${kind}`, { item, changes }); assert.equal(check.ready, true, check.refused);
  const next = await call(`change_${kind}`, { item, changes, confirmed: true, check_item: check.item }); assert.equal(next.error, undefined, next.error); return next;
}
for (const [kind, values, member] of [["deck", deckInput(), "joist-450-0"], ["pergola", pergolaInput(), "rafter-600"]] as const) {
  const check = await call(`check_${kind}`, values), start = await call(`make_${kind}`, { ...values, confirmed: true, check_item: check.item });
  const edited = await savedChange(kind, start.item, [
    { action: "override", override: { do: "move", member, by: [10,0,0] } },
    { action: "override", override: { do: "double", member: "post-100-100", by: [140,0,0] } },
    { action: "override", override: { do: "move", member: "post-100-100-d2", by: [140,0,0] } },
    { action: "override", override: { do: "double", member: "post-100-100-d2", by: [140,0,0] } },
    { action: "override", override: { do: "move", member: "post-100-100-d2-d4", by: [140,0,0] } },
  ]);
  assert.ok(edited.facts.overrides.every((q: { result: string }) => q.result === "done"));
  const undone = await savedChange(kind, edited.item, [{ action: "drop_override", number: 1 }]);
  assert.ok(undone.facts.overrides.every((q: { result: string }) => q.result === "done"));
  const final = getItem(undone.item) as Model, solid = buildModel(final.payload);
  for (const [id, expected] of [["post-100-100-d2", 380], ["post-100-100-d2-d4", 660]] as const) {
    const q = solid.parts.find(q => q.id === id)!; assert.ok(q, id); near((q.bbox.min[0] + q.bbox.max[0]) / 2, expected);
  }
  const rebuilt = kind === "deck" ? makeDeck(final.payload.made_by!.params) : makePergola(final.payload.made_by!.params);
  assert.ok(!("error" in rebuilt)); if (!("error" in rebuilt)) assert.deepEqual(JSON.parse(JSON.stringify(rebuilt.payload.parts)), final.payload.parts, "saved JSON rebuild");
  // Remove the parent copy: its retained move/descendant must stay stale. A new
  // copy at100+140=240 must not inherit either old positioning edit.
  const parentGone = await savedChange(kind, undone.item, [{ action: "drop_override", number: 1 }, { action: "override", override: { do: "double", member: "post-100-100", by: [140,0,0] } }]);
  assert.ok(parentGone.facts.overrides.slice(0, 3).every((q: { result: string }) => q.result.includes("no longer present")));
  const fresh = buildModel((getItem(parentGone.item) as Model).payload).parts.filter(q => q.name === "Post" && q.id.includes("-d"));
  assert.equal(fresh.length, 1); near((fresh[0].bbox.min[0] + fresh[0].bbox.max[0]) / 2, 240);
}

// Ordinary arrangements accept each saved maker model without any registry changes.
// Board edits replay separately from framing.145+145(copy)+145(move)=435;
// undoing the first framing edit must keep the board copy at435, with id d4.
const boardCopies = await savedChange("deck", made.item, [
  { action: "override", override: { do: "move", member: "joist-450-0", by: [10,0,0] } },
  { action: "override", override: { do: "remove", member: "board-2-0-0" } },
  { action: "override", override: { do: "remove", member: "board-3-0-0" } },
  { action: "override", override: { do: "double", member: "board-1-0-0", by: [0,145,0] } },
  { action: "override", override: { do: "move", member: "board-1-0-0-d4", by: [0,145,0] } },
]);
const boardUndo = await savedChange("deck", boardCopies.item, [{ action: "drop_override", number: 1 }]);
assert.ok(boardUndo.facts.overrides.every((q: { result: string }) => q.result === "done"));
near(boardUndo.facts.members.find((q: { id: string }) => q.id === "board-1-0-0-d4")!.at_mm[1], 435);
const copyRng = random(0x3dec2026);
for (let i = 0; i < 12; i++) {
  const kind = i % 2 ? "pergola" : "deck", values = kind === "deck" ? deckInput() : pergolaInput(), member = kind === "deck" ? "joist-450-0" : "rafter-600", shift = 140 + Math.floor(copyRng() * 40);
  const check = await call(`check_${kind}`, values), start = await call(`make_${kind}`, { ...values, confirmed: true, check_item: check.item });
  const edited = await savedChange(kind, start.item, [
    { action: "override", override: { do: "move", member, by: [5 + i,0,0] } },
    { action: "override", override: { do: "double", member: "post-100-100", by: [shift,0,0] } },
    { action: "override", override: { do: "move", member: "post-100-100-d2", by: [shift,0,0] } },
    { action: "override", override: { do: "double", member: "post-100-100-d2", by: [shift,0,0] } },
  ]);
  const undone = await savedChange(kind, edited.item, [{ action: "drop_override", number: 1 }]);
  assert.ok(undone.facts.overrides.every((q: { result: string }) => q.result === "done"));
  const payload = (getItem(undone.item) as Model).payload;
  const solid = buildModel(payload);
  // Parent centre100+2*shift; its copied descendant100+3*shift.
  for (const [id, expected] of [["post-100-100-d2", 100 + 2 * shift], ["post-100-100-d2-d4", 100 + 3 * shift]] as const) {
    const q = solid.parts.find(q => q.id === id)!; assert.ok(q); near((q.bbox.min[0] + q.bbox.max[0]) / 2, expected);
  }
  const rebuilt = kind === "deck" ? makeDeck(payload.made_by!.params) : makePergola(payload.made_by!.params);
  assert.ok(!("error" in rebuilt)); if (!("error" in rebuilt)) { assert.deepEqual(JSON.parse(JSON.stringify(rebuilt.payload.parts)), payload.parts, "saved JSON rebuild"); audit(rebuilt); }
}
console.log(JSON.stringify({ retained_copy_undo_audit_inputs: 12 }));
const wall = makeWallFrame({ tag: "W1", length: 4800, height: 2700, studs: [90, 45], spacing: 450, bottom_plates: { count: 1, thickness: 45 }, top_plates: { count: 2, thickness: 45 }, noggings: { rows: 0 }, start: { studs: 1 }, end: { studs: 1 } }); assert.ok(!("error" in wall));
if ("error" in wall) throw new Error(String(wall.error));
const wallSaved = showModel(turn, { title: "Sample wall", payload: wall.payload }, "make_wall_frame"); assert.ok(!("error" in wallSaved)); if ("error" in wallSaved) throw new Error(String(wallSaved.error));
const arr = arrangeModels(turn, { title: "Sample outdoor set", pieces: [{ item: wallSaved.item.id, name: "Wall", at: [0, -90, 0] }, { item: own.item, name: "Deck", at: [0, 0, 0] }, { item: pchanged.item, name: "Pergola", at: [6000, 0, 0] }] });
assert.equal((getItem(arr.item as string) as Model).payload.arrangement!.pieces.length, 3);
const ref = changeArrangement(turn, { item: arr.item as string, changes: [{ action: "refresh", piece: "Deck" }] }); assert.ok(ref.item);
assert.ok(buildModel((getItem(ref.item) as Model).payload).parts.length > 40);

// Explicit wall plan line and height, including a rotated wall: members rotate once, all facts stay local.
const attached = { ...full, posts: { ...full.posts, y: [2900] }, ledger: { size: [190, 45], sides: [0], bearing: "on_top", datum: { from: [1000, 2000], to: [1000, 6800], height: 738, wall: "Turned sample wall" } } };
const ac = await call("check_deck", attached); assert.equal(ac.ready, true, ac.refused); const am = await call("make_deck", { ...attached, confirmed: true, check_item: ac.item }); assert.equal(am.error, undefined, am.error);
const rotated = makeDeck((getItem(am.item) as Model).payload.made_by!.params); assert.ok(!("error" in rotated)); if (!("error" in rotated)) audit(rotated);
const placed = arrangeModels(turn, { title: "Sample attached set", pieces: [{ item: wallSaved.item.id, name: "Wall", at: [1000, 2000, 0], turn: 90 }, { item: am.item, name: "Deck", ...am.arrangement_placement }] });
const comparePlacement = (setId: string, modelId: string) => {
  const set = getItem(setId) as Model, own = getItem(modelId) as Model, built = buildModel(set.payload), shape = buildModel(own.payload), piece = set.payload.arrangement!.pieces.find(p => p.name === "Deck")!;
  piece.parts.forEach((id, i) => { const got = built.parts.find(p => p.id === id)!; for (const k of [0, 1, 2]) { near(got.bbox.min[k], shape.parts[i].bbox.min[k], "placed minimum"); near(got.bbox.max[k], shape.parts[i].bbox.max[k], "placed maximum"); } });
};
comparePlacement(placed.item as string, am.item);
const wider = [{ action: "set", values: { boards: { overhang: 20 } } }], widerCheck = await call("check_deck", { item: am.item, changes: wider }); assert.equal(widerCheck.ready, true, widerCheck.refused);
const widerMade = await call("change_deck", { item: am.item, changes: wider, confirmed: true, check_item: widerCheck.item }); assert.equal(widerMade.error, undefined, widerMade.error);
const rePlaced = changeArrangement(turn, { item: placed.item as string, changes: [{ action: "refresh", piece: "Deck" }, { action: "move", piece: "Deck", ...widerMade.arrangement_placement }] }); comparePlacement(rePlaced.item, widerMade.item);
console.log("outdoor tools: six direct tools, confirmation, saved parameters, styles, all edit forms, arrangements and rotated datum passed");
