// Gym import and export (src/training/transfer.ts), on made-up Strong and Hevy files written here with the apps' real
// column layouts: the CSV reader (quoted commas, line breaks and quotes inside fields, CRLF, a byte-order mark,
// semicolons), decimal commas, lb to kg to 0.25 kg, Strong's and Hevy's set-type markers, RPE, durations, a time with no
// zone read in his time zone, empty sets dropped, unmatched names blocking the import until chosen, a session already in
// skipped, the day facts written, a routine's rules never run, a batch undone. Then the exports: OpenWeight workout logs
// and programmes checked against the OpenWeight schema files (copied into tests/fixtures/openweight with their licence)
// by a small checker of the parts of JSON Schema those files use, the export read back in to the same sessions, the
// Strong-layout CSV, the one-row-per-set CSV, the body-weight CSV, a file of 5,000 sets, and the routes. Made-up data only.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { db } from "../../src/store/db.js";
import { setSetting } from "../../src/store/proactive.js";
import { factsFor } from "../../src/body/day.js";
import { addWeight } from "../../src/body/weight.js";
import { listRoutines, makeRoutine, routineView } from "../../src/training/routines.js";
import { getExercise } from "../../src/training/library.js";
import {
  STRONG_HEADER, exportFile, exportOpenWeight, exportRoutines, exportSetsCsv, exportStrongCsv, exportWeightCsv, importFile, listImports, num, parseDuration, parseFile,
  parseWhen, previewImport, readCsv, setKindOf, toKg, undoImport,
} from "../../src/training/transfer.js";
import { rig } from "./hq-api-fixture.test.js";

setSetting("time.zone", "Australia/Sydney");
const TZ = "Australia/Sydney";

/* ---------- a small JSON Schema checker: the parts the OpenWeight schemas use ---------- */
type Schema = Record<string, unknown>;
const SCHEMAS: Record<string, Schema> = Object.fromEntries(["workout-log", "workout-template", "program"].map(n => [`${n}.schema.json`, JSON.parse(readFileSync(new URL(`../fixtures/openweight/${n}.schema.json`, import.meta.url), "utf8"))]));
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
function check(value: unknown, schema: Schema, root: Schema, path: string, errors: string[]): void {
  if (typeof schema.$ref === "string") {
    const [file, frag] = schema.$ref.split("#"), base = file ? SCHEMAS[file] : root;
    assert.ok(base, `known schema ${file}`);
    const target = (frag ?? "").split("/").filter(Boolean).reduce<Schema>((s, k) => s[k] as Schema, base);
    return check(value, target, base, path, errors);
  }
  for (const s of (schema.allOf as Schema[] | undefined) ?? []) check(value, s, root, path, errors);
  if (schema.if) { const e: string[] = []; check(value, schema.if as Schema, root, path, e); if (!e.length && schema.then) check(value, schema.then as Schema, root, path, errors); }
  const type = schema.type as string | undefined, isObject = value !== null && typeof value === "object" && !Array.isArray(value);
  if (type) {
    const ok = type === "integer" ? Number.isInteger(value) : type === "number" ? typeof value === "number" && Number.isFinite(value) : type === "array" ? Array.isArray(value) : type === "object" ? isObject : typeof value === type;
    if (!ok) { errors.push(`${path}: not ${type}`); return; }
  }
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) errors.push(`${path}: not one of ${schema.enum.join(", ")}`);
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) errors.push(`${path}: too short`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) errors.push(`${path}: too long`);
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: pattern`);
    if (schema.format === "date-time" && !DATE_TIME.test(value)) errors.push(`${path}: not a date-time`);
  }
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: under ${schema.minimum}`);
    if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: over ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems}`);
    if (schema.items) value.forEach((v, i) => check(v, schema.items as Schema, root, `${path}[${i}]`, errors));
  }
  if (isObject) {
    const o = value as Record<string, unknown>;
    for (const k of (schema.required as string[] | undefined) ?? []) if (!(k in o)) errors.push(`${path}.${k}: missing`);
    for (const [k, s] of Object.entries((schema.properties as Record<string, Schema> | undefined) ?? {})) if (k in o) check(o[k], s, root, `${path}.${k}`, errors);
  }
}
const validate = (value: unknown, file: string) => { const errors: string[] = []; check(value, SCHEMAS[file], SCHEMAS[file], "$", errors); return errors; };
// The checker finds what it should.
assert.deepEqual(validate({ exercises: [] }, "workout-log.schema.json"), ["$.date: missing", "$.exercises: fewer than 1"]);
assert.deepEqual(validate({ date: "2026-12-01 10:00", exercises: [{ exercise: { name: "Bench" }, sets: [{ weight: 50 }, { reps: 2.5 }] }] }, "workout-log.schema.json"),
  ["$.date: not a date-time", "$.exercises[0].sets[0].unit: missing", "$.exercises[0].sets[1].reps: not integer"]);
assert.deepEqual(validate({ name: "P", weeks: [{ workouts: [{ name: "A", exercises: [{ exercise: { name: "Squat" }, sets: [{ targetWeight: 80 }] }] }] }] }, "program.schema.json"), ["$.weeks[0].workouts[0].exercises[0].sets[0].unit: missing"]);

/* ---------- reading pieces ---------- */
assert.deepEqual(readCsv('﻿a,b,c\r\n1,"two, three","say ""hi""\nthere"\r\n\r\n4,,6\n'), [["a", "b", "c"], ["1", "two, three", 'say "hi"\nthere'], ["4", "", "6"]]);
assert.deepEqual(readCsv("Date;Weight;Reps\n2026-11-01 10:00:00;62,5;5\n"), [["Date", "Weight", "Reps"], ["2026-11-01 10:00:00", "62,5", "5"]], "a semicolon file");
assert.equal(num("62,5"), 62.5); assert.equal(num("1.062,5"), 1062.5); assert.equal(num(" 80 "), 80); assert.equal(num("abc"), undefined); assert.equal(num(""), undefined); assert.equal(num("Infinity"), undefined);
assert.equal(parseWhen("2026-11-02 18:00:00", TZ)!.toISOString(), "2026-11-02T07:00:00.000Z", "Strong's time is his local time (+11 in November)");
assert.equal(parseWhen("2026-06-02 18:00", TZ)!.toISOString(), "2026-06-02T08:00:00.000Z", "+10 in June");
assert.equal(parseWhen("2024-01-15T10:30:00Z", TZ)!.toISOString(), "2024-01-15T10:30:00.000Z");
assert.equal(parseWhen("2024-01-15T10:30:00+05:30", TZ)!.toISOString(), "2024-01-15T05:00:00.000Z");
assert.equal(parseWhen("30 Nov 2026, 06:15", TZ)!.toISOString(), "2026-11-29T19:15:00.000Z", "Hevy's format, local");
assert.equal(parseWhen("Jan 15, 2026 1:30 PM", TZ)!.toISOString(), "2026-01-15T02:30:00.000Z");
assert.equal(parseWhen("01/15/2026 10:30", TZ)!.toISOString(), "2026-01-14T23:30:00.000Z", "month first, as the converters read it");
assert.equal(parseWhen("25/01/2026 10:30", TZ)!.toISOString(), "2026-01-24T23:30:00.000Z", "day first when the first number can't be a month");
assert.equal(parseWhen("2026-11-31 10:00", TZ), null); assert.equal(parseWhen("not-a-date", TZ), null);
assert.deepEqual(["1h 43m", "55m", "1h 0m", "01:23:45", "23:45", "3600", "0m", "", "2h 30m 15s", "45s", "nope"].map(parseDuration), [6180, 3300, 3600, 5025, 1425, 3600, null, null, 9015, 45, null]);
assert.deepEqual(["Normal", "Warm Up", "Drop Set", "Failure", "1", "2", "3", "4", "warmup", "dropset", "W", "D", "F", "99", ""].map(setKindOf),
  ["work", "warmup", "drop", "failure", "work", "warmup", "drop", "failure", "warmup", "drop", "warmup", "drop", "failure", "work", "work"]);
assert.deepEqual([toKg(95, "lb"), toKg(185, "lb"), toKg(182.5, "lb"), toKg(30, "lb"), toKg(225, "lb"), toKg(62.5, "kg"), toKg(31.255, "kg")], [43, 84, 82.75, 13.5, 102, 62.5, 31.26]);

/* ---------- a Strong file, in lb (Strong's CSV doesn't say the unit) ---------- */
const STRONG = [
  STRONG_HEADER.join(","),
  '2026-11-02 18:00:00,"Push, heavy",1h 5m,"Bench Press (Barbell)",W,95,10,0,0,"","Line one\nLine two",',
  '2026-11-02 18:00:00,"Push, heavy",1h 5m,"Bench Press (Barbell)",1,185,5,0,0,"","",8',
  '2026-11-02 18:00:00,"Push, heavy",1h 5m,"Bench Press (Barbell)",2,"182,5",5,0,0,"Felt good, ""solid""",,"8,5"',
  '2026-11-02 18:00:00,"Push, heavy",1h 5m,"Wobble Board Press",1,30,12,0,0,,,',
  '2026-11-02 18:00:00,"Push, heavy",1h 5m,"Wobble Board Press",D,20,15,0,0,,,',
  "2026-11-05 07:30:00,Legs,45m,Squat (Barbell),1,225,5,0,0,,,",
  "2026-11-05 07:30:00,Legs,45m,Squat (Barbell),2,225,5,0,0,,,",
  "2026-11-05 07:30:00,Legs,45m,Plank,1,0,0,0,60,,,",
  "2026-11-05 07:30:00,Legs,45m,Empty Row,1,0,0,0,0,,,",
].join("\r\n") + "\r\n";
// A routine is set up first: an import must never move its rules.
makeRoutine({ template: "full-body-3" });
const ruleState = () => [(db.prepare("SELECT COUNT(*) n FROM training_slot_log").get() as { n: number }).n, (db.prepare("SELECT group_concat(state_json, '|') s FROM training_slots").get() as { s: string }).s,
  (db.prepare("SELECT COUNT(*) n FROM training_session_plan").get() as { n: number }).n];
const rulesBefore = ruleState();
const preview = previewImport({ text: STRONG, file_name: "strong.csv" });
assert.equal(preview.source, "strong"); assert.equal(preview.needs_unit, true);
assert.deepEqual([preview.sessions, preview.sets, preview.from, preview.to, preview.skipped_rows, preview.duplicates], [2, 8, "2026-11-02", "2026-11-05", 1, 0]);
assert.match(preview.warnings[0], /^Row 10: an empty set/);
const byName = Object.fromEntries(preview.names.map(n => [n.name, n]));
assert.deepEqual(Object.keys(byName), ["Bench Press (Barbell)", "Wobble Board Press", "Squat (Barbell)", "Plank"], "the empty exercise is not listed");
assert.equal(byName["Bench Press (Barbell)"].match!.id, "barbell-bench-press-medium-grip", "a common app name, from the OpenWeight table");
assert.equal(byName["Squat (Barbell)"].match!.id, "barbell-squat");
assert.equal(byName.Plank.match!.id, "plank", "exactly a library name");
assert.equal(byName["Wobble Board Press"].match, null, "not certain: he chooses");
assert.equal(byName["Bench Press (Barbell)"].sets, 3);
assert.equal(db.prepare("SELECT COUNT(*) n FROM training_sessions").get()!.n, 0, "a preview saves nothing");
assert.throws(() => importFile({ text: STRONG }), /which unit the weights in this file are in/);
assert.throws(() => importFile({ text: STRONG, unit: "lb" }), /Choose an exercise for every name first: Wobble Board Press\./, "an unmatched name blocks the import");
assert.throws(() => importFile({ text: STRONG, unit: "lb", choices: { "Wobble Board Press": { exercise: "no-such-lift" } } }), /not in the library/);
assert.equal(db.prepare("SELECT COUNT(*) n FROM training_sessions").get()!.n, 0);
const strong = importFile({ text: STRONG, unit: "lb", file_name: "strong.csv", choices: { "Wobble Board Press": { own: { muscle: "chest", equipment: "other" } } } });
assert.deepEqual([strong.sessions, strong.sets, strong.skipped, strong.own_added], [2, 8, 0, 1]);
assert.equal(strong.words, "Brought in 2 sessions and 8 sets from Strong.");
const sessionRows = () => db.prepare("SELECT * FROM training_sessions ORDER BY started_at").all() as { id: string; started_at: string; ended_at: string | null; local_day: string; name: string; notes: string; state: string; routine_ref: string | null }[];
const setRowsOf = (id: string) => db.prepare("SELECT exercise, kind, kg, reps, effort, seconds, metres, note, done_at FROM training_sets WHERE session = ? ORDER BY position").all(id) as Record<string, unknown>[];
const [push, legs] = sessionRows();
assert.deepEqual([push.started_at, push.ended_at, push.local_day, push.name, push.notes, push.state, push.routine_ref], ["2026-11-02T07:00:00.000Z", "2026-11-02T08:05:00.000Z", "2026-11-02", "Push, heavy", "Line one\nLine two", "done", null]);
const pushSets = setRowsOf(push.id);
assert.deepEqual(pushSets.map(s => [s.exercise, s.kind, s.kg, s.reps, s.effort, s.note]), [
  ["barbell-bench-press-medium-grip", "warmup", 43, 10, null, ""], ["barbell-bench-press-medium-grip", "work", 84, 5, 8, ""], ["barbell-bench-press-medium-grip", "work", 82.75, 5, 8.5, 'Felt good, "solid"'],
  ["own-wobble-board-press", "work", 13.5, 12, null, ""], ["own-wobble-board-press", "drop", 9, 15, null, ""],
], "lb to kg to 0.25, a decimal comma, Strong's W and D, RPE, a quoted note");
assert.ok(pushSets.every(s => s.done_at === push.started_at), "ticked at the workout's start, as a past workout's sets are");
assert.equal(getExercise("own-wobble-board-press")!.source, "own");
assert.deepEqual(setRowsOf(legs.id).map(s => [s.exercise, s.kg, s.reps, s.seconds]), [["barbell-squat", 102, 5, null], ["barbell-squat", 102, 5, null], ["plank", null, null, 60]]);
const fact = factsFor("2026-11-02").find(f => f.kind === "training_session")!;
assert.equal(fact.ref, push.id); assert.equal(fact.value, 65);
assert.deepEqual([fact.detail.sets, fact.detail.minutes, fact.detail.exercises, fact.detail.name], [4, 65, 2, "Push, heavy"], "the same day fact a logged workout writes");
assert.deepEqual(ruleState(), rulesBefore, "an imported session never runs a routine's rules");
assert.deepEqual(listImports().map(i => [i.source, i.unit, i.sessions, i.sets, i.skipped, i.still, i.undone_at, i.file_name]), [["strong", "lb", 2, 8, 0, 2, null, "strong.csv"]]);
const again = importFile({ text: STRONG, unit: "lb", choices: { "Wobble Board Press": { own: { muscle: "chest" } } } });
assert.deepEqual([again.batch, again.sessions, again.skipped], [null, 0, 2], "the same start minute and first exercise: already in");
assert.equal(again.words, "Nothing new: all 2 sessions were already in.");
assert.equal(db.prepare("SELECT COUNT(*) n FROM training_exercises WHERE source = 'own'").get()!.n, 1, "his own exercise of that name is used again, not made twice");
assert.equal(listImports().length, 1, "an import that added nothing is not kept");

/* ---------- a Hevy file (kg in the file) ---------- */
const HEVY = [
  '"title","start_time","end_time","description","exercise_title","superset_id","exercise_notes","set_index","set_type","weight_kg","reps","distance_km","duration_seconds","rpe"',
  '"Upper","30 Nov 2026, 06:15","30 Nov 2026, 07:20","Early one, quick","Bench Press (Dumbbell)",,"Elbows in",0,"warmup",10,12,,,',
  '"Upper","30 Nov 2026, 06:15","30 Nov 2026, 07:20","Early one, quick","Bench Press (Dumbbell)",,"Elbows in",1,"normal",27.5,10,,,8',
  '"Upper","30 Nov 2026, 06:15","30 Nov 2026, 07:20","Early one, quick","Bench Press (Dumbbell)",,"Elbows in",2,"failure",27.5,8,,,10',
  '"Upper","30 Nov 2026, 06:15","30 Nov 2026, 07:20","Early one, quick","Pull Up",,"",0,"normal",,9,,,',
  '"Upper","30 Nov 2026, 06:15","30 Nov 2026, 07:20","Early one, quick","Rowing Machine",,"",0,"normal",,,2,600,',
].join("\n");
const hp = previewImport({ text: HEVY });
assert.deepEqual([hp.source, hp.needs_unit, hp.sessions, hp.sets, hp.from], ["hevy", false, 1, 5, "2026-11-30"], "Hevy's day is his local day (19:15 UTC the day before)");
assert.equal(hp.names.find(n => n.name === "Pull Up")!.match!.id, "pullups");
const hevyChoices = { "Bench Press (Dumbbell)": { exercise: "dumbbell-bench-press" }, "Rowing Machine": { own: { muscle: "quadriceps" as const, equipment: "machine" as const } } };
const hevy = importFile({ text: HEVY, choices: hevyChoices });
assert.deepEqual([hevy.sessions, hevy.sets], [1, 5]);
const upper = sessionRows().find(s => s.name === "Upper")!;
assert.deepEqual([upper.started_at, upper.ended_at, upper.local_day, upper.notes], ["2026-11-29T19:15:00.000Z", "2026-11-29T20:20:00.000Z", "2026-11-30", "Early one, quick"]);
assert.deepEqual(setRowsOf(upper.id).map(s => [s.exercise, s.kind, s.kg, s.reps, s.effort, s.seconds, s.metres, s.note]), [
  ["dumbbell-bench-press", "warmup", 10, 12, null, null, null, "Elbows in"], ["dumbbell-bench-press", "work", 27.5, 10, 8, null, null, ""], ["dumbbell-bench-press", "failure", 27.5, 8, 10, null, null, ""],
  ["pullups", "work", null, 9, null, null, null, ""], ["own-rowing-machine", "work", null, null, null, 600, 2000, ""],
], "Hevy's set types, kg, km to metres; its exercise note kept once");
assert.equal(factsFor("2026-11-30").find(f => f.kind === "training_session")!.detail.volume_kg, 27.5 * 18 * 2, "a per-hand weight counts both hands in volume");
assert.equal(importFile({ text: HEVY, choices: hevyChoices }).words, "Nothing new: the session was already in.");

/* ---------- undo a batch ---------- */
const strongBatch = listImports().find(i => i.source === "strong")!;
assert.deepEqual(undoImport(strongBatch.id), { removed: 2, words: "Took back the Strong import: 2 sessions removed." });
assert.equal(sessionRows().length, 1, "only the Hevy session is left");
assert.equal(factsFor("2026-11-02").filter(f => f.kind === "training_session").length, 0, "its day facts went with it");
assert.ok(getExercise("own-wobble-board-press"), "his own exercise stays");
assert.deepEqual(listImports().find(i => i.id === strongBatch.id)!.still, 0);
assert.ok(listImports().find(i => i.id === strongBatch.id)!.undone_at);
assert.throws(() => undoImport(strongBatch.id), /already been taken back/);
assert.throws(() => undoImport("trimp_0000000000000000"), /no longer here/);

/* ---------- export: OpenWeight, checked against its schema ---------- */
importFile({ text: STRONG, unit: "lb", choices: { "Wobble Board Press": { own: { muscle: "chest" } } } }); // in again, as its own batch
const logs = exportOpenWeight();
assert.equal(logs.length, 3);
for (const log of logs) assert.deepEqual(validate(log, "workout-log.schema.json"), [], JSON.stringify(log));
const first = logs[0] as Record<string, any>;
assert.equal(first.date, "2026-11-02T18:00:00+11:00", "his local time with its offset");
assert.deepEqual([first.name, first.notes, first.durationSeconds], ["Push, heavy", "Line one\nLine two", 3900]);
assert.deepEqual(first.exercises[0].exercise, { name: "Barbell Bench Press - Medium Grip", equipment: "barbell", category: "chest", musclesWorked: ["chest", "shoulders", "triceps"] });
assert.deepEqual(first.exercises[0].sets, [
  { reps: 10, weight: 43, unit: "kg", type: "warmup" }, { reps: 5, weight: 84, unit: "kg", rpe: 8, type: "working" }, { reps: 5, weight: 82.75, unit: "kg", rpe: 8.5, type: "working", notes: 'Felt good, "solid"' },
]);
assert.deepEqual(first.exercises[1].sets[1], { reps: 15, weight: 9, unit: "kg", type: "dropset" });
const upperLog = logs.find(l => (l as { name?: string }).name === "Upper") as Record<string, any>;
assert.equal(upperLog.exercises[0].notes, "Weights are for each hand.");
assert.deepEqual(upperLog.exercises[0].sets[2], { reps: 8, weight: 27.5, unit: "kg", rpe: 10, type: "failure", toFailure: true });
assert.deepEqual(upperLog.exercises[2].sets[0], { durationSeconds: 600, distance: 2000, distanceUnit: "m", type: "working" });
assert.equal(exportOpenWeight({ from: "2026-11-03", to: "2026-11-30" }).length, 2, "a date range");
assert.throws(() => exportOpenWeight({ from: "2026-12-01", to: "2026-11-01" }), /comes after/);
const programs = exportRoutines() as Record<string, any>[];
assert.equal(programs.length, 1);
for (const p of programs) assert.deepEqual(validate(p, "program.schema.json"), [], JSON.stringify(p));
assert.equal(programs[0].name, "Full body, 3 days"); assert.deepEqual(programs[0].tags, ["active"]);
const routine = routineView(listRoutines().routines[0].id);
assert.deepEqual(programs[0].weeks[0].workouts.map((w: { name: string }) => w.name), routine.days.map(d => d.name), "each day of the routine is a workout template");
assert.deepEqual(programs[0].weeks[0].workouts[0].exercises.map((e: { exercise: { name: string } }) => e.exercise.name), routine.days[0].slots.map(s => s.exercise.name));
const slot = programs[0].weeks[0].workouts[0].exercises[0];
assert.ok(slot.sets.length >= 1 && (slot.sets[0].targetReps ?? slot.sets[0].targetRepsMin) >= 1 && typeof slot.sets[0].restSeconds === "number");
assert.match(slot.notes, /^(Same weight|Linear|Double progression|5\/3\/1|GZCLP)\. /, "the rule and why, in words");

/* ---------- export, read back in to the same sessions ---------- */
const snapshot = () => sessionRows().map(s => ({ started: s.started_at, ended: s.ended_at, day: s.local_day, name: s.name, notes: s.notes, sets: setRowsOf(s.id).map(({ done_at: _d, ...x }) => x) }));
const before = snapshot(), owText = exportFile("openweight").text;
for (const i of listImports().filter(x => !x.undone_at)) undoImport(i.id);
assert.equal(sessionRows().length, 0);
const owPreview = previewImport({ text: owText });
assert.deepEqual([owPreview.source, owPreview.needs_unit, owPreview.sessions], ["openweight", false, 3]);
assert.deepEqual(owPreview.names.filter(n => !n.match).map(n => n.name), [], "every name in his own export is an exercise's exact name");
const back = importFile({ text: owText, file_name: "tavi-workouts.json" });
assert.deepEqual([back.sessions, back.sets], [3, 13]);
assert.deepEqual(snapshot(), before, "the same sessions, sets and figures");
assert.equal(importFile({ text: owText }).sessions, 0, "and in again: all already in");

/* ---------- the CSVs ---------- */
const strongCsv = exportStrongCsv();
const table = readCsv(strongCsv);
assert.deepEqual(table[0], STRONG_HEADER);
assert.deepEqual(table[1], ["2026-11-02 18:00:00", "Push, heavy", "1h 5m", "Barbell Bench Press - Medium Grip", "W", "43", "10", "0", "0", "", "Line one\nLine two", ""]);
assert.deepEqual(table[3].slice(4, 7).concat(table[3][9], table[3][11]), ["2", "82.75", "5", 'Felt good, "solid"', "8.5"]);
const reread = parseFile(strongCsv, TZ);
assert.equal(reread.workouts.length, 3); assert.equal(reread.workouts[0].exercises[0].sets[0].kind, "warmup", "W reads back as a warm-up");
assert.equal(reread.workouts[0].start.toISOString(), "2026-11-02T07:00:00.000Z");
const setsCsv = readCsv(exportSetsCsv());
assert.deepEqual(setsCsv[0], ["date", "time", "workout", "minutes", "exercise", "set", "kind", "kg", "reps", "rpe", "seconds", "metres", "weight_is_each_hand", "note", "workout_notes"]);
assert.equal(setsCsv.length, 14);
assert.deepEqual(setsCsv.find(r => r[4] === "Dumbbell Bench Press")!.slice(0, 13), ["2026-11-30", "06:15", "Upper", "65", "Dumbbell Bench Press", "1", "warmup", "10", "12", "", "", "", "yes"]);
addWeight(84.2, "2026-11-01"); addWeight(83.6, "2026-11-20");
assert.deepEqual(readCsv(exportWeightCsv()), [["date", "kg", "trend_kg"], ["2026-11-01", "84.2", "84.2"], ["2026-11-20", "83.6", "84.14"]]);
assert.deepEqual(readCsv(exportWeightCsv({ from: "2026-11-10" })).length, 2);
const file = exportFile("sets_csv");
assert.match(file.name, /^tavi-sets-\d{4}-\d{2}-\d{2}\.csv$/); assert.equal(file.count, 13); assert.equal(file.type, "text/csv");

/* ---------- a file of 5,000 sets in one go ---------- */
{
  const rows = [STRONG_HEADER.join(",")];
  for (let d = 0; d < 500; d++) {
    const day = new Date(Date.UTC(2020, 0, 1) + d * 86400_000).toISOString().slice(0, 10);
    for (let s = 1; s <= 5; s++) rows.push(`${day} 07:00:00,Big,1h,Bench Press (Barbell),${s},${60 + (d % 20)},5,0,0,,,`, `${day} 07:00:00,Big,1h,Squat (Barbell),${s},${80 + (d % 20)},5,0,0,,,`);
  }
  const t0 = Date.now(), big = importFile({ text: rows.join("\n"), unit: "kg" });
  assert.deepEqual([big.sessions, big.sets], [500, 5000]);
  assert.ok(Date.now() - t0 < 20_000, `5,000 sets in ${Date.now() - t0} ms`);
  undoImport(big.batch!);
}

/* ---------- the routes ---------- */
const r = await rig();
try {
  const p = await r.request("/body/training/import/preview", "POST", { text: HEVY, file_name: "hevy.csv" });
  assert.equal(p.status, 200, p.text); assert.equal(p.data.source_name, "Hevy");
  assert.equal((await r.request("/body/training/import/preview", "POST", { text: "just,some\nwords,here" })).status, 400);
  assert.equal((await r.request("/body/training/import", "POST", { text: STRONG, unit: "stone" })).status, 400);
  const list = await r.request("/body/training/imports");
  assert.equal(list.status, 200); assert.ok(list.data.imports.length >= 4);
  assert.equal((await r.request("/body/training/imports/trimp_0000000000000000", "DELETE")).status, 400);
  const out = await r.request("/body/training/export?format=openweight&from=2026-11-01&to=2026-11-30");
  assert.equal(out.status, 200); assert.equal(JSON.parse(out.data.text).length, 3); assert.equal(out.data.type, "application/json");
  assert.equal((await r.request("/body/training/export?format=pdf")).status, 400);
  assert.equal((await r.request("/body/training/export?format=sets_csv&from=1-1-2026")).status, 400);
} finally { await r.close(); }
console.log("Gym import and export: Strong and Hevy files read as their converters do (lb to kg, decimal commas, set types, his time zone), unmatched names block the import, sessions already in skipped, day facts written, rules never run, a batch undone; OpenWeight logs and programmes valid against the schema files, read back in to the same sessions; the CSVs; 5,000 sets; the routes.");
