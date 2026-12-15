import "../isolate.js";
import assert from "node:assert/strict";
import { wordsBox } from "../../ui/src/shared/words-box.js";

// Without live words the written-up words go at the end, with the caret after them, exactly as before.
for (const [before, after] of [["Please", "Please Bring the blue notebook"], ["Please  ", "Please Bring the blue notebook"], ["", "Bring the blue notebook"]]) {
  assert.deepEqual(wordsBox().final(before, "Bring the blue notebook"), { value: after, caret: after.length });
}

// The drafts go after what he typed before the tap, replace each other, and the written-up words replace the last.
let box = wordsBox();
assert.deepEqual(box.draft("Please", "Bring", null), { value: "Please Bring", caret: null });
assert.deepEqual(box.draft("Please Bring", "Bring the", null), { value: "Please Bring the", caret: null });
assert.deepEqual(box.final("Please Bring the", "Bring the blue notebook."), { value: "Please Bring the blue notebook.", caret: 31 });
assert.equal(box.draft("Please Bring the", "", null), null, "An empty draft changes nothing.");

// What he types before or after the draft while he speaks stays where he put it.
box = wordsBox();
box.draft("Please", "Bring", null);
assert.deepEqual(box.draft("Please Bring also", "Bring the", null), { value: "Please Bring the also", caret: null });
assert.deepEqual(box.draft("Hi Please Bring the also", "Bring the blue", null), { value: "Hi Please Bring the blue also", caret: null });
assert.deepEqual(box.final("Hi Please Bring the blue also", "Bring the blue notebook."), { value: "Hi Please Bring the blue notebook. also", caret: 34 });

// If he changes the drafted words themselves, his words win: no more drafts, and the written-up words go at the end.
box = wordsBox();
box.draft("Please", "Bring the", null);
assert.equal(box.draft("Please Ring the", "Bring the blue", null), null);
assert.equal(box.draft("Please Ring the", "Bring the blue notebook", null), null);
assert.deepEqual(box.final("Please Ring the", "Bring the blue notebook."), { value: "Please Ring the Bring the blue notebook.", caret: 40 });

// The same words typed earlier are not mistaken for the draft.
box = wordsBox();
assert.equal(box.draft("Bring", "Bring", null)?.value, "Bring Bring");
assert.equal(box.draft("Bring Bring", "Bring it", null)?.value, "Bring Bring it");

// His caret while he is in the box: at the end it follows the words; in his own words it stays; after the draft it
// moves with the text it is in.
box = wordsBox();
assert.deepEqual(box.draft("Please", "Bring", 6), { value: "Please Bring", caret: 12 });
assert.deepEqual(box.draft("Please Bring", "Bring the", 12), { value: "Please Bring the", caret: 16 });
assert.deepEqual(box.draft("Please Bring the", "Bring the blue", 3), { value: "Please Bring the blue", caret: 3 });
assert.deepEqual(box.draft("Please Bring the blue also", "Bring the blue notebook", 26), { value: "Please Bring the blue notebook also", caret: 35 });
assert.deepEqual(box.draft("Please Bring the blue notebook also", "Bring the blue note", 25), { value: "Please Bring the blue note also", caret: 26 });
assert.deepEqual(wordsBox().draft("Please", "Bring", 2), { value: "Please Bring", caret: 2 });
console.log("Live words in the message box: drafts in place, his own typing kept, the written-up words last, and the caret.");
