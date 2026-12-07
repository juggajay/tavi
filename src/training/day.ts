// The gym's part of the day summary: "Trained 52 min: 5 exercises, 18 sets." and a line for each exercise.
import { db } from "../store/db.js";
import { registerDayPart } from "../body/day.js";
import { getExercise } from "./library.js";
import { totals } from "./service.js";
import { dayWords, setsWords } from "./words.js";
import type { Session, SetRow } from "./shape.js";

registerDayPart("training", day => {
  const sessions = db.prepare("SELECT * FROM training_sessions WHERE local_day = ? ORDER BY started_at").all(day) as Session[];
  if (!sessions.length) return null;
  const sets = sessions.flatMap(s => db.prepare("SELECT * FROM training_sets WHERE session = ? AND done_at IS NOT NULL ORDER BY position, rowid").all(s.id) as SetRow[]);
  if (!sets.length) return null;
  const each = sessions.map(s => totals(s, sets.filter(x => x.session === s.id)));
  const minutes = each.reduce((n, t) => n + (t.minutes ?? 0), 0) || null;
  const exercises = new Map<string, SetRow[]>();
  for (const s of sets) exercises.set(s.exercise, [...(exercises.get(s.exercise) ?? []), s]);
  const count = sets.filter(s => s.kind !== "warmup").length, volume = Math.round(each.reduce((n, t) => n + t.volume_kg, 0) * 10) / 10;
  const open = sessions.some(s => s.state === "open");
  return {
    title: "Training",
    figures: [...(minutes ? [{ label: "Minutes", value: minutes, unit: "min" }] : []), { label: "Exercises", value: exercises.size, unit: "" }, { label: "Sets", value: count, unit: "" }, { label: "Volume", value: volume, unit: "kg" }],
    words: dayWords({ minutes, exercises: exercises.size, sets: count, open }),
    lines: [...exercises].map(([id, list]) => `${getExercise(id)?.name ?? id}: ${setsWords(list)}`),
  };
});
