import "../isolate.js";
import assert from "node:assert/strict";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { stairTools, stairChangedParts } from "../../src/workshop/stair-tools.js";
import { getItem, recentItems, updateItem } from "../../src/store/items.js";
import { showModel } from "../../src/brain/modelTools.js";
import { setSetting } from "../../src/store/proactive.js";
import { arrangeModels, changeArrangement } from "../../src/workshop/arrange.js";
import { buildModel } from "../../src/shared/model3d/build.js";
import { STAIR_RECIPE } from "../../src/store/model.js";
import { makeStair } from "../../src/workshop/stair.js";
import type { Item } from "../../src/shared/protocol.js";

type Model = Extract<Item, { kind: "model" }>;
const turn = newTurn(), ctx = { ...newTurnCtx(), turn }, list = stairTools(ctx);
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await list.find(t => t.name === name)!.handler(args, {});
  return JSON.parse((result as { content: { text: string }[] }).content[0].text);
};
const base = { tag: "S1", title: "Sample hall stair", layout: "straight", total_rise_mm: 2700, width_mm: 900, going_mm: 260, risers: 15, open_risers: false, top_tread: "below", strings: { kind: "cut", size: [300, 45], count: 2 }, tread: { thickness_mm: 40, nosing_mm: 25 }, riser_mm: 18, upper_floor_receiving_mm: 40, from: "Sample sheet S-04" };
assert.deepEqual(list.map(t => t.name), ["check_stair", "make_stair", "change_stair"]);
const countModels = () => recentItems(500).filter(i => i.kind === "model").length;
const before = countModels();
const missing = await call("check_stair", { stair: { tag: "S2" } });
assert.ok(missing.missing.length >= 10); assert.match(missing.ask, /all missing values at once/);
assert.equal(countModels(), before);
assert.match((await call("make_stair", { check: missing.check, confirmed: true })).error, /check is absent/);
const checked = await call("check_stair", { stair: base });
assert.equal(checked.refused, undefined); assert.equal(checked.missing, undefined); assert.equal(countModels(), before);
const table = getItem(checked.item) as Extract<Item, { kind: "table" }>;
assert.ok(table.payload.rows.some(r => r[1] === "Tread nosing" && r[2] === "25" && r[3] === "given (Sample sheet S-04)"));
assert.match((await call("make_stair", { check: checked.check, confirmed: false })).error, /no yes yet/);
assert.equal(countModels(), before);
const saved = await call("make_stair", { check: checked.check, confirmed: true });
assert.equal(saved.error, undefined, saved.error); assert.equal(countModels(), before + 1);
assert.equal(saved.facts.parts, 31); assert.deepEqual(saved.clashes, []);
const old = getItem(saved.item) as Model;
assert.equal(old.payload.made_by!.recipe, STAIR_RECIPE); assert.equal(old.title, base.title);
assert.deepEqual((makeStair(old.payload.made_by!.params) as { payload: unknown }).payload, old.payload);
assert.match((await call("make_stair", { check: checked.check, confirmed: true })).error, /check is absent/);

// Ordinary arrangement placement and refresh: lower floor remains at the base, turned footprint remains honest.
const arranged = arrangeModels(turn, { title: "Sample landing set", base: { length: 5000, width: 5000 }, pieces: [{ item: saved.item, name: "Steps", at: [200, 300, 0], turn: 90 }] });
const arr = getItem(arranged.item) as Model, built = buildModel(arr.payload), piece = arr.payload.arrangement!.pieces[0];
const pcs = built.parts.filter(p => piece.parts.includes(p.id));
assert.ok(pcs.every(p => p.bbox.min[2] >= -0.1));
assert.ok(Math.abs(Math.min(...pcs.map(p => p.bbox.min[0])) - 200) < 0.1);
assert.ok(Math.abs(Math.min(...pcs.map(p => p.bbox.min[1])) - 300) < 0.1);

const preview = await call("check_stair", { item: saved.item, changes: [{ action: "set", stair: { width_mm: 1000 } }, { action: "override", override: { do: "add", flight: 1, at: 450 } }] });
assert.equal(preview.refused, undefined, preview.refused); assert.equal(countModels(), before + 2);
const changed = await call("change_stair", { check: preview.check, confirmed: true });
assert.equal(changed.error, undefined, changed.error); assert.equal(changed.facts.parts, 32);
assert.deepEqual(changed.facts.overrides, [{ number: 1, result: "done" }]);
assert.ok(changed.in_arrangements.some((a: { piece: string }) => a.piece === "Steps"));
const secondPreview = await call("check_stair", { item: changed.item, changes: [{ action: "set", stair: { tread: { thickness_mm: 45 } } }] });
const second = await call("change_stair", { check: secondPreview.check, confirmed: true });
assert.equal(second.error, undefined, second.error);
assert.equal(second.facts.tread_sizes[0].size_mm[0], 303, "going, the nosing beyond the riser front, and the thickness of the riser that stands on its back");
assert.ok((getItem(second.item) as Model).payload.parts.some(p => p.id === "F1-A1"));
const fresh = changeArrangement(turn, { item: arranged.item, changes: [{ action: "refresh", piece: "Steps" }] });
const refreshed = getItem(fresh.item) as Model;
assert.equal(refreshed.payload.arrangement!.pieces[0].parts.length, second.facts.parts);

// Two concurrent proposals cannot silently replace a later saved revision.
const stale = await call("check_stair", { item: second.item, changes: [{ action: "set", stair: { width_mm: 1100 } }] });
const current = await call("check_stair", { item: second.item, changes: [{ action: "set", stair: { width_mm: 1200 } }] });
const third = await call("change_stair", { check: current.check, confirmed: true });
assert.equal(third.error, undefined, third.error);
assert.match((await call("change_stair", { check: stale.check, confirmed: true })).error, /changed after that table/);

// Revision identity survives a rename: 1000 - 880 = 120 mm must never be lost to an old ticket.
const renameBase = await call("check_stair", { stair: { ...base, title: "Sample cedar stair", width_mm: 860 } });
const renameSaved = await call("make_stair", { check: renameBase.check, confirmed: true });
const renameStale = await call("check_stair", { item: renameSaved.item, changes: [{ action: "set", stair: { width_mm: 880 } }] });
const renameCheck = await call("check_stair", { item: renameSaved.item, changes: [{ action: "set", stair: { title: "Sample ash stair", width_mm: 1000 } }] });
const renamed = await call("change_stair", { check: renameCheck.check, confirmed: true });
assert.equal(renamed.error, undefined, renamed.error);
assert.equal(renamed.facts.footprint_mm[1], 1000);
assert.match((await call("change_stair", { check: renameStale.check, confirmed: true })).error, /changed after that table/);
assert.match((await call("check_stair", { item: renameSaved.item, changes: [{ action: "set", stair: { width_mm: 880 } }] })).refused, /replaced/);

// An independent model with the same title is not a revision: 1000 - 80 = 920 mm.
const sameNameCheck = await call("check_stair", { item: renamed.item, changes: [{ action: "set", stair: { width_mm: 920 } }] });
const unrelatedCheck = await call("check_stair", { stair: { ...base, title: "Sample ash stair" } });
const unrelated = await call("make_stair", { check: unrelatedCheck.check, confirmed: true });
assert.equal(unrelated.error, undefined, unrelated.error);
const independent = await call("change_stair", { check: sameNameCheck.check, confirmed: true });
assert.equal(independent.error, undefined, independent.error);
assert.equal(independent.facts.footprint_mm[1], 920);

// 15*265=3975 run; x=70+29*130=3840 admits baluster 30, x=3970 excludes 31.
// First long edge = 942 + 136*(2813/16)/265 = 1032.2283018867925.
// Widening 35-25=10 adds 10*(2813/16)/265 = 6.634433962264151 to every long edge.
const reviewBase = { ...base, title: "Sample fractional guard", total_rise_mm: 2813, risers: 16, going_mm: 265, width_mm: 860, strings: { kind: "cut", size: [320, 45], count: 2 }, tread: { thickness_mm: 42, nosing_mm: 22 }, riser_mm: 19, upper_floor_receiving_mm: 32 };
const freeGuard = { flight: 1, side: "left", baluster: [25, 25], height_mm: 900, spacing_mm: 130, first_gap_mm: 70 };
const freeCheck = await call("check_stair", { stair: { ...reviewBase, guards: [freeGuard] } });
const freeSaved = await call("make_stair", { check: freeCheck.check, confirmed: true });
const widerCheck = await call("check_stair", { item: freeSaved.item, changes: [{ action: "set", stair: { guards: [{ ...freeGuard, baluster: [35, 25] }] } }] });
const widerSaved = await call("change_stair", { check: widerCheck.check, confirmed: true });
assert.equal(widerSaved.error, undefined, widerSaved.error);
const oldBalusters = buildModel((getItem(freeSaved.item) as Model).payload).parts.filter(p => p.name === "Baluster");
const newBalusters = buildModel((getItem(widerSaved.item) as Model).payload).parts.filter(p => p.name === "Baluster");
assert.equal(oldBalusters.length, 30); assert.equal(newBalusters.length, 30);
assert.ok(Math.abs(oldBalusters[0].size[2] - (942 + 136 * (2813 / 16) / 265)) < 1e-7);
for (const [i, p] of newBalusters.entries()) {
  assert.equal(p.size[0] - oldBalusters[i].size[0], 10);
  assert.ok(Math.abs(p.size[2] - oldBalusters[i].size[2] - 10 * (2813 / 16) / 265) < 1e-7);
  assert.ok(widerSaved.changed.resized?.some((s: string) => s.startsWith(p.id + " ")), `${p.id} must be read back`);
}
assert.equal(widerSaved.changed.resized.length, 30, "return every resized id, without truncation");
assert.deepEqual(widerSaved.changed.recut, newBalusters.map(p => p.id), "unchanged string machining is not a change");

// A replacement published outside change_stair invalidates both outstanding tickets too.
// 1000 - 920 = 80 mm is a revision, irrespective of either model's title.
const externalTickets = [];
for (const width of [960, 980]) externalTickets.push(await call("check_stair", { item: independent.item, changes: [{ action: "set", stair: { width_mm: width } }] }));
const externalMade = makeStair({ ...base, width_mm: 1000 });
assert.ok(!("error" in externalMade));
const external = showModel(turn, { title: "Sample external revision", payload: externalMade.payload, replaces: independent.item });
assert.ok(!("error" in external));
for (const ticket of externalTickets) assert.match((await call("change_stair", { check: ticket.check, confirmed: true })).error, /changed after that table/);
const inPlace = await call("check_stair", { item: external.item.id, changes: [{ action: "set", stair: { width_mm: 1020 } }] });
// The payload snapshot must still catch an edit made without publishing a replacement.
updateItem(external.item.id, { payload: { note: "Sample revised receiving detail" } });
assert.match((await call("change_stair", { check: inPlace.check, confirmed: true })).error, /changed after that table/);

// Same-size housings still change machining: depth 13-12=1, tread width 900+2*12=924 -> 926.
const pocketBase = { ...base, strings: { kind: "housed", size: [360, 45], count: 2, housing_depth_mm: 12, top_margin_mm: 30 } };
const pocketCheck = await call("check_stair", { stair: { ...pocketBase, title: "Sample pocket stair" } });
const pocketSaved = await call("make_stair", { check: pocketCheck.check, confirmed: true });
const deepCheck = await call("check_stair", { item: pocketSaved.item, changes: [{ action: "set", stair: { strings: { housing_depth_mm: 13 } } }] });
const deepSaved = await call("change_stair", { check: deepCheck.check, confirmed: true });
assert.equal(deepSaved.error, undefined, deepSaved.error);
for (const id of ["F1-S1", "F1-S2"]) {
  assert.ok(deepSaved.changed.recut.includes(id), `${id} new pocket depths must be read back`);
  const a = buildModel((getItem(pocketSaved.item) as Model).payload).parts.find(p => p.id === id)!;
  const b = buildModel((getItem(deepSaved.item) as Model).payload).parts.find(p => p.id === id)!;
  assert.deepEqual(a.size, b.size);
  assert.ok(b.volume < a.volume);
}
assert.equal(deepSaved.facts.tread_sizes[0].size_mm[1], 926);

// Equal enclosing sizes do not imply equal prism profiles; the short edge grows 10 mm.
const profile = (getItem(freeSaved.item) as Model).payload.parts.find(p => p.name === "Baluster")!;
const alteredProfile = structuredClone(profile);
assert.equal(alteredProfile.stock.type, "prism");
if (alteredProfile.stock.type === "prism") alteredProfile.stock.points[3][1] += 10;
const profileSummary = stairChangedParts([profile], [alteredProfile]);
assert.notEqual(profileSummary, "nothing moved");
if (typeof profileSummary !== "string") { assert.deepEqual(profileSummary.recut, [profile.id]); assert.equal(profileSummary.resized, undefined); }
const rotatedProfile = structuredClone(profile); rotatedProfile.rot = [0, 0, 90];
const rotationSummary = stairChangedParts([profile], [rotatedProfile]);
assert.notEqual(rotationSummary, "nothing moved");
if (typeof rotationSummary !== "string") assert.deepEqual(rotationSummary.rotated, [profile.id]);

// A saved/rebuilt model is unchanged even though schema parsing reorders object keys.
for (const savedId of [freeSaved.item, widerSaved.item, pocketSaved.item, deepSaved.item]) {
  const stored = (getItem(savedId) as Model).payload, rebuilt = makeStair(stored.made_by!.params);
  assert.ok(!("error" in rebuilt));
  assert.equal(stairChangedParts(stored.parts, rebuilt.payload.parts), "nothing moved");
}

const badOverride = await call("check_stair", { item: third.item, changes: [{ action: "override", override: { do: "move", member: "F1-absent", by: 20 } }] });
const withBad = await call("change_stair", { check: badOverride.check, confirmed: true });
assert.match(withBad.facts.overrides[1].result, /no longer fits/);
assert.equal(((getItem(withBad.item) as Model).payload.made_by!.params.overrides as unknown[]).length, 2);
const drop = await call("check_stair", { item: withBad.item, changes: [{ action: "drop_override", number: 2 }] });
const dropped = await call("change_stair", { check: drop.check, confirmed: true });
assert.equal(dropped.facts.overrides.length, 1);
assert.match((await call("check_stair", { item: dropped.item, changes: [{ action: "drop_override", number: 9 }] })).refused, /number is absent/);
assert.match((await call("check_stair", { stair: { ...base, strings: { kind: "cut", size: [100, 45], count: 2 } } })).refused, /pass through/);
assert.match((await call("check_stair", { stair: { ...base, style: "Unknown sample style" } })).refused, /style.*absent/);

// Inline style fallback is fully sourced, with job leaves winning; the saved input keeps that distinction.
const style = { name: "Sample style", from: "Sample framing notes", stair: { strings: base.strings, tread: { thickness_mm: 40, nosing_mm: 30 }, riser_mm: 18 } };
const styled = { ...base, title: "Sample style stair", strings: undefined, tread: { nosing_mm: 25 }, riser_mm: undefined, style };
const sc = await call("check_stair", { stair: styled });
assert.equal(sc.refused, undefined, sc.refused);
const st = getItem(sc.item) as Extract<Item, { kind: "table" }>;
assert.ok(st.payload.rows.some(r => r[1] === "Stringer kind" && /style Sample style/.test(r[3])));
assert.ok(st.payload.rows.some(r => r[1] === "Tread thickness" && /style Sample style/.test(r[3])));
const sm = await call("make_stair", { check: sc.check, confirmed: true });
const params = (getItem(sm.item) as Model).payload.made_by!.params;
assert.equal(params.strings, undefined); assert.deepEqual(params.tread, { nosing_mm: 25 });
assert.equal((makeStair(params) as { facts: { parts: number } }).facts.parts, 31);
setSetting("wall_style:sample style", JSON.stringify(style));
const namedStyle = await call("check_stair", { stair: { ...styled, style: "Sample style" } });
assert.equal(namedStyle.refused, undefined, namedStyle.refused);
assert.deepEqual(namedStyle.facts, sc.facts);
const unnamed = await call("check_stair", { stair: { total_rise_mm: 2700 } });
assert.ok(unnamed.missing.includes("stair tag") && unnamed.missing.includes("stringer size") && unnamed.missing.includes("tread thickness"));

// Unknown external construction must be asked for, rather than using the 40 thick tread.
const receivingMissing = await call("check_stair", { stair: { ...base, upper_floor_receiving_mm: undefined } });
assert.ok(receivingMissing.missing.some((s: string) => s.includes("upper_floor_receiving_mm")));
assert.match((await call("make_stair", { check: receivingMissing.check, confirmed: true })).error, /check is absent/);
const side = { flight: 1, side: "left", newel: [90, 90], newel_height_mm: 1200, rail: [65, 45], height_mm: 865, baluster: [25, 25], spacing_mm: 130, first_gap_mm: 100 };
const setoutMissing = await call("check_stair", { stair: { ...base, guards: [{ ...side, first_gap_mm: undefined }] } });
assert.ok(setoutMissing.missing.some((s: string) => s.includes("first_gap_mm")));
// Hand sums: 300-25=275 clear; 865-300=565 short; 130-25=105 internal clear for the good proposal.
for (const guard of [{ ...side, spacing_mm: 300 }, { ...side, height_mm: 300 }]) {
  const bad = await call("check_stair", { stair: { ...base, guards: [guard] } });
  assert.match(bad.refused, /gap|height/);
  assert.equal(bad.facts, undefined);
  assert.match((await call("make_stair", { check: bad.check, confirmed: true })).error, /check is absent/);
}
const guardCheck = await call("check_stair", { stair: { ...base, title: "Sample checked bays", guards: [side] } });
assert.equal(guardCheck.refused, undefined);
assert.ok(guardCheck.facts.guards[0].checks.every((c: { ok: boolean }) => c.ok));
assert.equal(guardCheck.facts.guards[0].clear_gaps_mm[1], 105);
assert.ok((getItem(guardCheck.item) as Extract<Item, { kind: "table" }>).payload.rows.some(r => /clear baluster gap/.test(r[1]) && /under 125/.test(r[2])));
const guardSaved = await call("make_stair", { check: guardCheck.check, confirmed: true });
assert.deepEqual(guardSaved.facts, guardCheck.facts);

// Signed crossing -140.555556: ceil(3640+140.555556)=3781. A high ceiling needs zero.
for (const [ceiling, expected] of [[2100, 3781], [6000, 0]]) {
  const hc = await call("check_stair", { stair: { ...base, title: `Sample ceiling ${ceiling}`, ceiling_mm: ceiling } });
  assert.equal(hc.facts.flights[0].headroom.opening_from_top_riser_mm, expected);
  const hs = await call("make_stair", { check: hc.check, confirmed: true });
  assert.deepEqual(hs.facts, hc.facts);
  assert.ok((getItem(hc.item) as Extract<Item, { kind: "table" }>).payload.rows.some(r => r[1] === "F1 required opening" && r[2].includes(`${expected} mm`)));
}

const reviewLanding = { lower_risers: 8, length_mm: 1100, deck_mm: 20, trimmer: [190, 90], joist: [140, 45], spacing_mm: 285, support: "walls" };
const turnCheck = await call("check_stair", { stair: { ...base, title: "Sample review turn", layout: "quarter", landing: reviewLanding, overrides: [{ do: "add", flight: 2, at: 450 }] } });
assert.equal(turnCheck.refused, undefined);
const turnSaved = await call("make_stair", { check: turnCheck.check, confirmed: true });
assert.deepEqual(turnSaved.facts, turnCheck.facts);
const turnBuilt = buildModel((getItem(turnSaved.item) as Model).payload), deck = turnBuilt.parts.find(p => p.id === "L-deck")!, last = turnBuilt.parts.find(p => p.id === "F1-T7")!, terminal = turnBuilt.parts.find(p => p.id === "F1-R8")!;
// 1777-1517=260 final going; 1440-20-1260=160 terminal height; deck length=1100+43=1143.
assert.ok(Math.abs(deck.bbox.min[0] - last.bbox.min[0] - 260) < .05);
assert.ok(Math.abs(terminal.size[2] - 160) < .05);
assert.equal(turnSaved.facts.landing.size_mm[0], 1143);
assert.deepEqual(turnSaved.facts.overrides, [{ number: 1, result: "done" }]);
const toStraight = await call("check_stair", { item: turnSaved.item, changes: [{ action: "set", stair: { layout: "straight", landing: null } }] });
assert.equal(toStraight.facts.overrides.length, 1); // 1 retained - 1 outcome = 0 silent instructions.
assert.match(toStraight.facts.overrides[0].result, /flight 2 is absent/);
assert.ok((getItem(toStraight.item) as Extract<Item, { kind: "table" }>).payload.rows.some(r => r[1] === "Own change 1" && /flight 2 is absent/.test(r[2])));
const asStraight = await call("change_stair", { check: toStraight.check, confirmed: true });
assert.deepEqual(asStraight.facts, toStraight.facts);
assert.equal(((getItem(asStraight.item) as Model).payload.made_by!.params.overrides as unknown[]).length, 1);
const backToTurn = await call("check_stair", { item: asStraight.item, changes: [{ action: "set", stair: { layout: "quarter", landing: reviewLanding } }] });
const restoredTurn = await call("change_stair", { check: backToTurn.check, confirmed: true });
assert.deepEqual(restoredTurn.facts.overrides, [{ number: 1, result: "done" }]);
assert.ok((getItem(restoredTurn.item) as Model).payload.parts.some(p => p.id === "F2-A1"));

// Seed 0x2af310b7: revisions with renames and fractional-rise guard resizing.
// 35-25=10; each survivor's long edge grows 10*R/265; 1000-880=120 width cannot be overwritten.
let revisionSeed = 0x2af310b7;
for (let i = 0; i < 16; i++) {
  revisionSeed = (Math.imul(revisionSeed, 1664525) + 1013904223) >>> 0;
  const rise = 170 + revisionSeed / 2 ** 32 * 15;
  const g = { ...freeGuard, side: i % 2 ? "right" : "left", ...(i % 4 < 2 ? { rail: [65, 45] } : {}) };
  const c = await call("check_stair", { stair: { ...reviewBase, title: `Sample seeded stair ${i}`, total_rise_mm: 16 * rise, guards: [g] } });
  assert.equal(c.refused, undefined, c.refused);
  const s = await call("make_stair", { check: c.check, confirmed: true });
  assert.equal(s.error, undefined, s.error);
  const late = await call("check_stair", { item: s.item, changes: [{ action: "set", stair: { width_mm: 880 } }] });
  const latest = await call("check_stair", { item: s.item, changes: [{ action: "set", stair: { title: `Sample seeded revision ${i}`, width_mm: 1000, guards: [{ ...g, baluster: [35, 25] }] } }] });
  assert.equal(latest.refused, undefined, latest.refused);
  const next = await call("change_stair", { check: latest.check, confirmed: true });
  assert.equal(next.error, undefined, next.error);
  assert.equal(next.facts.footprint_mm[1], 1000 + (g.rail ? 45 : 25), "1000 plus the explicitly supplied outside guard thickness, 45 or 25");
  const bs = buildModel((getItem(s.item) as Model).payload).parts.filter(p => p.name === "Baluster");
  const ns = buildModel((getItem(next.item) as Model).payload).parts.filter(p => p.name === "Baluster");
  assert.equal(ns.length, 30);
  for (const [k, b] of ns.entries()) {
    assert.ok(Math.abs(b.size[2] - bs[k].size[2] - 10 * rise / 265) < 1e-7);
    assert.ok(next.changed.resized.some((line: string) => line.startsWith(b.id + " ")));
  }
  assert.match((await call("change_stair", { check: late.check, confirmed: true })).error, /changed after that table/);
}
console.log("stair tools: confirmation, sources, rebuilds, overrides, revision identity, all changed members and arrangement refresh passed; seeded rename/guard cases 16");
