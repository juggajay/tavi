// A plan to tap through (16 December 2026), without the drawing reader: tags found among a sheet's words by their exact
// text (whole words only, any case, brackets and stops round them dropped), a schedule's row round a found word, and the
// item's shape as the store checks it. tap-plan.test.ts runs the same on real made-up sheets, with the PDF and web page.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { lineAround, tagPlaces } from "../../src/drawings/tapPlan.js";
import { createItem } from "../../src/store/items.js";
import { newTurn } from "../../src/brain/turn.js";
import type { Word } from "../../src/drawings/library.js";

const w = (x: number, y: number, text: string, width = 0.01): Word => [x, y, x + width, y + 0.006, text];
const words: Word[] = [
  w(0.1, 0.1, "D01"), w(0.2, 0.1, "D010"), w(0.3, 0.1, "D01A"), w(0.4, 0.1, "XD01"), w(0.5, 0.1, "D01/D02"), w(0.6, 0.1, "D01-2"),
  w(0.1, 0.3, "(D02)"), w(0.2, 0.3, "D02."), w(0.3, 0.3, "d02"),
  w(0.1, 0.5, "WC"), w(0.112, 0.5, "1"), w(0.3, 0.5, "WC"), w(0.3, 0.6, "1"),
  w(0.7, 0.7, "D05"), w(0.7, 0.7, "D05"), // drawn twice on top of itself
  w(0.8, 0.8, "D‑06"), // a non-breaking hyphen in the drawing's text
];
assert.equal(tagPlaces(words, "D01").length, 1, "whole words: never D010, D01A, XD01, D01/D02 or D01-2");
assert.deepEqual(tagPlaces(words, "D01")[0], [0.1, 0.1, 0.11, 0.106]);
assert.equal(tagPlaces(words, "D02").length, 3, "in brackets, with a full stop, in any case");
assert.equal(tagPlaces(words, "D03").length, 0, "not there");
assert.equal(tagPlaces(words, "D0").length, 0, "part of a tag isn't the tag");
assert.equal(tagPlaces(words, "WC 1").length, 1, "two words side by side, not one above the other");
assert.equal(tagPlaces(words, "D05").length, 1, "the same word drawn twice is one place");
assert.equal(tagPlaces(words, "D-06").length, 1, "dashes are dashes");
assert.equal(tagPlaces(words, "  ").length, 0);

// a schedule's row round a found word: its cells along the line, not the words on the lines above and below
const row: Word[] = [w(0.05, 0.4, "D01"), w(0.15, 0.4, "Model QX-14 lever", 0.08), w(0.35, 0.4, "Passage", 0.04), w(0.5, 0.4, "Satin", 0.03), w(0.05, 0.45, "D02"), w(0.95, 0.4, "Far away")];
const box = lineAround(row, tagPlaces(row, "D01")[0]);
assert.ok(box[0] < 0.05 && box[2] > 0.53 && box[2] < 0.9, `the row: ${box}`);
assert.ok(box[1] < 0.4 && box[3] > 0.406 && box[3] < 0.45, "with a little room above and below, not the next row");

// the item's shape: taps go with a sheet; the store refuses a bad one
const sheet = { sheet_id: "s1", sheet_no: "A-110", title: "Level 1 plan", revision: "B", status: "current", project: "Example", aspect: 1.4, marks: [], view: [0, 0, 1, 1] };
const tap = { id: "t1", tag: "D01", boxes: [[0.1, 0.1, 0.11, 0.106]], title: "Store door", rows: [{ label: "Lock", value: "Passage" }], note: "Made up." };
const turn = newTurn({ persist: false });
const item = createItem(turn, { kind: "sheet", title: "Level 1 doors", payload: { ...sheet, taps: [tap] } });
assert.deepEqual((item.payload as typeof sheet & { taps: unknown[] }).taps, [tap]);
assert.throws(() => createItem(turn, { kind: "sheet", title: "x", payload: { ...sheet, taps: [{ ...tap, boxes: [] }] } }), /taps/, "a tag needs a place");
assert.throws(() => createItem(turn, { kind: "sheet", title: "x", payload: { ...sheet, taps: [{ ...tap, picture: { sheet_id: "s2", box: [0, 0, 1, 1], src: "https://example.com/a.png" } }] } }), /taps/, "a card's picture only from Tavi's own crops");
assert.throws(() => createItem(turn, { kind: "sheet", title: "x", payload: { ...sheet, files: { pdf: { file_id: "doc_0123456789abcdef", name: "a.pdf", href: "https://example.com/a.pdf", bytes: 1 } } } }), /files/, "its files only by their own address");
const plain = createItem(turn, { kind: "sheet", title: "A sheet", payload: sheet });
assert.equal((plain.payload as { taps?: unknown }).taps, undefined, "a sheet shown as before has none");
console.log("Plan to tap through: tags by their exact words, a schedule's row, and the item's shape pass.");
