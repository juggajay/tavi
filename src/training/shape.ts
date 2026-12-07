// The gym's shapes: what the apps and the bots send (checked here) and what they get back. Kilograms only; every
// figure is worked out in code (service.ts), never by a model.
import { z } from "zod";

/** The fixed muscle names (the library's own). */
export const MUSCLES = ["abdominals", "abductors", "adductors", "biceps", "calves", "chest", "forearms", "glutes", "hamstrings", "lats", "lower back", "middle back", "neck", "quadriceps", "shoulders", "traps", "triceps"] as const;
export const MUSCLE = z.enum(MUSCLES);
export const KINDS = ["strength", "cardio", "stretch", "other"] as const;
export const SET_KINDS = ["warmup", "work", "drop", "failure"] as const;
export const SET_KIND = z.enum(SET_KINDS);
export type SetKind = (typeof SET_KINDS)[number];
export const EQUIPMENT = ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "ez bar", "medicine ball", "exercise ball", "foam roll", "other"] as const;

export const SESSION_ID = /^trs_[a-f0-9]{16}$/;
export const SET_ID = /^tset_[a-f0-9]{16}$/;
export const EXERCISE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

export type Exercise = {
  id: string; name: string; aliases: string[]; kind: (typeof KINDS)[number]; mechanic: string | null; force: string | null; level: string | null;
  equipment: string | null; primary: string[]; secondary: string[]; instructions: string[]; pictures: string[];
  source: "library" | "own"; credit: string; hidden: boolean; bodyweight: boolean; per_side: boolean;
};
/** A short line for lists and the search: no instructions. */
export type ExerciseLine = Pick<Exercise, "id" | "name" | "kind" | "equipment" | "primary" | "source" | "hidden" | "bodyweight" | "per_side"> & { picture: string | null; uses: number; last: string | null };

/** plate_counts: how many of a plate size he has, both sides together (a size not listed: plenty); exercise_steps: his
 * own step for an exercise (1 kg dumbbells, a 5 kg machine stack), used to round its weights and to add after a success. */
export type Settings = { rest_seconds: number; bar_kg: number; plates: number[]; step_kg: number; plate_counts: Record<string, number>; exercise_steps: Record<string, number> };
export const DEFAULT_SETTINGS: Settings = { rest_seconds: 120, bar_kg: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], step_kg: 2.5, plate_counts: {}, exercise_steps: {} };
export const SETTINGS = z.object({
  rest_seconds: z.number().int().min(10).max(900),
  bar_kg: z.number().min(0).max(50),
  plates: z.array(z.number().positive().max(50)).min(1).max(12),
  step_kg: z.number().positive().max(20),
  plate_counts: z.record(z.string().regex(/^\d{1,2}(\.\d{1,3})?$/), z.number().int().min(0).max(60)),
  exercise_steps: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/), z.number().positive().max(50)),
}).strict().partial();

export type SetRow = { id: string; session: string; exercise: string; position: number; kind: SetKind; kg: number | null; reps: number | null; effort: number | null; seconds: number | null; metres: number | null; done_at: string | null; note: string };
export type Session = { id: string; started_at: string; ended_at: string | null; local_day: string; name: string; notes: string; routine_ref: string | null; state: "open" | "done" };

const kg = z.number().min(0).max(1000).nullable();
const reps = z.number().int().min(0).max(1000).nullable();
export const SET_INPUT = z.object({
  exercise: z.string().regex(EXERCISE_ID),
  kind: SET_KIND.optional(),
  kg: kg.optional(), reps: reps.optional(),
  effort: z.number().min(1).max(10).nullable().optional(),
  seconds: z.number().int().min(0).max(86400).nullable().optional(),
  metres: z.number().min(0).max(1_000_000).nullable().optional(),
  done: z.boolean().optional(), note: z.string().max(500).optional(),
}).strict();
export type SetInput = z.infer<typeof SET_INPUT>;
export const SET_PATCH = SET_INPUT.omit({ exercise: true }).strict();
export type SetPatch = z.infer<typeof SET_PATCH>;
export const SESSION_START = z.object({
  name: z.string().trim().max(120).optional(),
  /** A past session added by hand: its day and start time, and how long it ran. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(), minutes: z.number().int().min(1).max(600).optional(),
}).strict();
export const SESSION_PATCH = z.object({
  name: z.string().trim().max(120).optional(), notes: z.string().max(5000).optional(),
  state: z.enum(["open", "done"]).optional(),
  order: z.array(z.string().regex(EXERCISE_ID)).max(60).optional(),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), time: z.string().regex(/^\d{1,2}:\d{2}$/).optional(), minutes: z.number().int().min(1).max(600).nullable().optional(),
}).strict();
export const OWN_EXERCISE = z.object({
  name: z.string().trim().min(2).max(80),
  muscles: z.array(MUSCLE).min(1).max(6),
  secondary: z.array(MUSCLE).max(8).optional(),
  equipment: z.enum(EQUIPMENT).optional(),
  kind: z.enum(KINDS).optional(),
  per_side: z.boolean().optional(),
}).strict();
export const EXERCISE_PATCH = z.object({
  aliases: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  hidden: z.boolean().optional(),
}).strict();

/** The estimated one-rep max (Epley): kg x (1 + reps / 30), reps counted up to 12. One formula, in progress.ts. */
export { epley } from "./progress.js";
export type Best = { kind: "weight" | "e1rm" | "reps"; value: number; kg: number | null; reps: number | null; words: string };
