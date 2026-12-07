// The exercise library: loaded once at first use, refreshed when its version changes without touching his own
// exercises or what he changed (spoken names, hidden), and finding an exercise from his words: "bench", "ohp", "rdl", a
// misspelling, and an ambiguous word that comes back with choices. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { db } from "../../src/store/db.js";
import { addOwnExercise, editExercise, ensureLibrary, findExercise, forgetLibrary, getExercise, libraryFile, listExercises, loadLibrary } from "../../src/training/library.js";
import { MUSCLES } from "../../src/training/shape.js";

const count = () => (db.prepare("SELECT COUNT(*) n FROM training_exercises").get() as { n: number }).n;
const lib = libraryFile();

/* ---------- the file ---------- */
assert.ok(lib.exercises.length > 800, "about 870 exercises");
assert.match(lib.credit, /public domain, the Unlicense/); assert.match(lib.credit, /CC0/);
assert.equal(new Set(lib.exercises.map(e => e.id)).size, lib.exercises.length, "stable, unique ids");
for (const e of lib.exercises) {
  assert.match(e.id, /^[a-z0-9][a-z0-9-]{0,79}$/);
  assert.ok(!("images" in e), "the text library's own pictures are not used");
  for (const m of [...e.primary, ...e.secondary]) assert.ok((MUSCLES as readonly string[]).includes(m), m);
  for (const p of e.pictures) {
    assert.match(p, /^\/app\/training\/[a-z0-9-]+\/(start|end|mid|hold)\.webp$/);
    assert.ok(existsSync(path.resolve("ui/public", p.slice(5))), `the picture is in the app: ${p}`);
  }
}
const pictures = lib.exercises.flatMap(e => e.pictures);
const bytes = [...new Set(pictures)].reduce((n, p) => n + statSync(path.resolve("ui/public", p.slice(5))).size, 0);
assert.ok(bytes < 15 * 1024 * 1024, `the pictures stay under about 15 MB: ${bytes}`);
assert.ok(lib.exercises.find(e => e.name === "Barbell Squat")?.pictures.length, "the common lifts have pictures");

/* ---------- loaded once at first use ---------- */
assert.equal(count(), 0, "nothing until first use");
ensureLibrary();
assert.equal(count(), lib.exercises.length);
assert.equal((db.prepare("SELECT version FROM training_library").get() as { version: string }).version, lib.version);
const bench = getExercise("barbell-bench-press-medium-grip")!;
assert.equal(bench.name, "Barbell Bench Press - Medium Grip"); assert.equal(bench.source, "library"); assert.deepEqual(bench.primary, ["chest"]);
assert.ok(bench.instructions.length > 2); assert.ok(bench.aliases.includes("bench"));
assert.equal(getExercise("dumbbell-bench-press")?.per_side, true, "dumbbells: the weight is each hand's");
assert.equal(getExercise("pullups")?.bodyweight, true);
ensureLibrary(); forgetLibrary(); ensureLibrary();
assert.equal(count(), lib.exercises.length, "loaded once: the same version loads nothing again");

/* ---------- his edits and his own exercises survive a refresh ---------- */
const mine = addOwnExercise({ name: "Sandbag carry", muscles: ["forearms", "traps"], equipment: "other" });
assert.equal(mine.id, "own-sandbag-carry"); assert.equal(mine.source, "own");
assert.equal(addOwnExercise({ name: "Sandbag carry", muscles: ["forearms"] }).id, "own-sandbag-carry-2");
assert.throws(() => addOwnExercise({ name: "X", muscles: ["chest"] }));
assert.throws(() => addOwnExercise({ name: "Neck thing", muscles: ["brain"] }));
editExercise("barbell-squat", { aliases: ["back squat", "Squats!"] });
editExercise("good-morning", { hidden: true });
const changed = { ...lib, version: "test-next", exercises: lib.exercises.map(e =>
  e.id === "barbell-squat" ? { ...e, name: "Barbell Back Squat", aliases: ["squat", "sq"] } :
  e.id === "good-morning" ? { ...e, instructions: ["A new first step."] } :
  e.id === "barbell-bench-press-medium-grip" ? { ...e, aliases: [...e.aliases, "flat bench press"] } : e)
  .concat([{ ...lib.exercises[0], id: "made-up-new-lift", name: "Made-up new lift", aliases: [] }]) };
loadLibrary(changed);
const squat = getExercise("barbell-squat")!;
assert.equal(squat.name, "Barbell Back Squat", "the file's fields refresh");
assert.deepEqual(squat.aliases, ["back squat", "squats"], "his spoken names are kept");
assert.equal(getExercise("good-morning")?.hidden, true, "what he hid stays hidden");
assert.deepEqual(getExercise("good-morning")?.instructions, ["A new first step."]);
assert.ok(getExercise("barbell-bench-press-medium-grip")!.aliases.includes("flat bench press"), "names he never changed follow the file");
assert.equal(getExercise("own-sandbag-carry")?.name, "Sandbag carry", "his own are never touched");
assert.equal(getExercise("made-up-new-lift")?.source, "library");
loadLibrary(lib);

/* ---------- finding from his words ---------- */
const name = (words: string) => { const f = findExercise(words); return f.certain ? f.best!.name : null; };
assert.equal(name("bench"), "Barbell Bench Press - Medium Grip");
assert.equal(name("Bench Press"), "Barbell Bench Press - Medium Grip");
assert.equal(name("ohp"), "Standing Military Press");
assert.equal(name("OHP"), "Standing Military Press");
assert.equal(name("overhead press"), "Standing Military Press");
assert.equal(name("rdl"), "Romanian Deadlift");
assert.equal(name("RDLs"), "Romanian Deadlift");
assert.equal(name("deadlift"), "Barbell Deadlift");
assert.equal(name("dedlift"), "Barbell Deadlift", "a misspelling");
assert.equal(name("romanain deadlift"), "Romanian Deadlift", "a misspelling in two words");
assert.equal(name("lat pull down"), "Wide-Grip Lat Pulldown");
assert.equal(name("pull-ups"), "Pullups");
assert.equal(name("chin-up"), "Chin-Up");
assert.equal(name("db bench"), "Dumbbell Bench Press");
assert.equal(name("hip thrust"), "Barbell Hip Thrust");
assert.equal(name("Sandbag carry"), null, "two of his own with one name: he is asked which");
editExercise("own-sandbag-carry-2", { hidden: true });
assert.equal(name("Sandbag carry"), "Sandbag carry", "his own, by name");
assert.equal(name("barbell-squat"), "Barbell Squat", "an exact id");
const press = findExercise("press");
assert.equal(press.certain, false, "an ambiguous word is not certain");
assert.ok(press.best && press.others.length >= 1 && press.others.length <= 4, "the best and up to 4 others");
const nothing = findExercise("zzqx wobble");
assert.equal(nothing.certain, false); assert.equal(nothing.best, null);
assert.equal(findExercise("good morning").best?.name === "Good Morning", false, "a hidden exercise is not offered");

/* ---------- the list for the apps ---------- */
const chest = listExercises({ muscle: "chest", equipment: "barbell", limit: 500 });
assert.ok(chest.length > 5 && chest.every(e => e.equipment === "barbell"));
assert.ok(listExercises({ q: "curl" }).slice(0, 5).some(e => e.name === "Barbell Curl"));
assert.ok(!listExercises({ limit: 1000 }).some(e => e.id === "good-morning"), "hidden ones only when asked");
assert.ok(listExercises({ hidden: true, limit: 1000 }).some(e => e.id === "good-morning"));
assert.ok(!("instructions" in listExercises({ limit: 1 })[0]), "a list line carries no instructions");
console.log(`The exercise library: ${lib.exercises.length} exercises, ${(bytes / 1048576).toFixed(1)} MB of pictures; loaded once, refreshed keeping his edits; spoken names, misspellings and choices when unsure.`);
