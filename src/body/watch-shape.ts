// The Watch's figures as Tavi keeps them: one fact a kind a day (source "watch"), each with its fixed unit and the
// range a real reading falls in. Shared by the daily packet (packet.ts), the history import (apple-export.ts) and what
// Tavi makes of them (watch.ts). No imports, so the import script's dry run never opens the database.

/** A figure the packet carries: its kind in the daily record, its unit, the range a real one falls in, and its name. */
export type Field = { kind: string; unit: string; min: number; max: number; places: number; label: string };
export const FIELDS = {
  resting_pulse: { kind: "resting_pulse", unit: "a minute", min: 25, max: 200, places: 0, label: "resting pulse" },
  hrv_ms: { kind: "hrv_ms", unit: "ms", min: 3, max: 300, places: 0, label: "recovery measure (Watch)" },
  walking_pulse: { kind: "walking_pulse", unit: "a minute", min: 30, max: 220, places: 0, label: "walking pulse" },
  breaths_per_min: { kind: "breaths", unit: "a minute", min: 4, max: 60, places: 1, label: "breaths a minute" },
  blood_oxygen_pct: { kind: "blood_oxygen", unit: "%", min: 70, max: 100, places: 0, label: "blood oxygen" },
  wrist_temp_delta: { kind: "wrist_temp_delta", unit: "°C", min: -5, max: 5, places: 2, label: "wrist temperature change" },
  wrist_temp: { kind: "wrist_temp", unit: "°C", min: 30, max: 42, places: 2, label: "wrist temperature" },
  vo2max: { kind: "vo2max", unit: "mL/kg/min", min: 10, max: 90, places: 1, label: "cardio fitness (VO2 max)" },
  steps: { kind: "steps", unit: "steps", min: 1, max: 150000, places: 0, label: "steps" },
  distance_m: { kind: "distance_m", unit: "m", min: 1, max: 300000, places: 0, label: "walking and running distance" },
  flights: { kind: "flights", unit: "flights", min: 1, max: 1000, places: 0, label: "flights climbed" },
  active_kcal: { kind: "active_kcal", unit: "Cal", min: 1, max: 15000, places: 0, label: "active energy" },
  exercise_min: { kind: "exercise_min", unit: "min", min: 1, max: 1440, places: 0, label: "exercise minutes" },
  stand_hours: { kind: "stand_hours", unit: "h", min: 1, max: 24, places: 0, label: "stand hours" },
  weight_kg: { kind: "weight_kg", unit: "kg", min: 20, max: 400, places: 1, label: "weight" },
} as const satisfies Record<string, Field>;
export type FieldName = keyof typeof FIELDS;
export const FIELD_NAMES = Object.keys(FIELDS) as FieldName[];

/** Sleep in minutes (start and end as ISO instants, when known). */
export type Sleep = { asleep_min?: number; in_bed_min?: number; core_min?: number; deep_min?: number; rem_min?: number; awake_min?: number; start?: string; end?: string };
export const SLEEP_PARTS = ["asleep_min", "in_bed_min", "core_min", "deep_min", "rem_min", "awake_min"] as const;
export type SleepPart = (typeof SLEEP_PARTS)[number];
/** A night: up to 20 hours asleep, 24 in bed; a stage up to 20 hours. */
export const SLEEP_MAX: Record<SleepPart, number> = { asleep_min: 1200, in_bed_min: 1440, core_min: 1200, deep_min: 1200, rem_min: 1200, awake_min: 1200 };
export const SLEEP_KIND = "sleep_min";

/** A workout the Watch recorded: its kind in Apple's words, when, how long, energy, pulse and distance. */
export type Workout = { type: string; start?: string; end?: string; minutes?: number; active_kcal?: number; avg_pulse?: number; max_pulse?: number; distance_m?: number };
export const WORKOUT_RANGE = { minutes: [1, 1440], active_kcal: [0, 10000], avg_pulse: [30, 230], max_pulse: [30, 240], distance_m: [0, 300000] } as const;
export const WORKOUTS_KIND = "workouts";

/** One day's figures, as read from a packet or the history file, before they are checked. pieced: the night was put
 * together on the PC from the phone's separate sleep pieces, so it replaces a stored night only when it is as long. */
export type PacketDay = { day: string; values: Partial<Record<FieldName, number>>; sleep?: Sleep; workouts?: Workout[]; pieced?: boolean };

/**
 * The names a packet may use for each figure, lower case with spaces and dashes as underscores: Tavi's own first, then
 * the plain words a hand-built Shortcut is likely to use. Sleep parts start sleep_, a workout's parts workout_.
 */
export const ALIASES: Record<string, FieldName | `sleep.${SleepPart | "start" | "end"}` | "day" | "ignore"> = {
  day: "day", date: "day",
  source: "ignore", device: "ignore", sent: "ignore", sent_at: "ignore", version: "ignore",
  resting_pulse: "resting_pulse", resting_heart_rate: "resting_pulse", resting_hr: "resting_pulse", rhr: "resting_pulse",
  hrv_ms: "hrv_ms", hrv: "hrv_ms", heart_rate_variability: "hrv_ms", heart_rate_variability_sdnn: "hrv_ms", recovery_measure: "hrv_ms", recovery: "hrv_ms",
  walking_pulse: "walking_pulse", walking_heart_rate: "walking_pulse", walking_heart_rate_average: "walking_pulse",
  breaths_per_min: "breaths_per_min", breaths: "breaths_per_min", respiratory_rate: "breaths_per_min", breathing_rate: "breaths_per_min",
  blood_oxygen_pct: "blood_oxygen_pct", blood_oxygen: "blood_oxygen_pct", spo2: "blood_oxygen_pct", oxygen_saturation: "blood_oxygen_pct", blood_oxygen_saturation: "blood_oxygen_pct",
  wrist_temp_delta: "wrist_temp_delta", wrist_temperature_change: "wrist_temp_delta", wrist_temp: "wrist_temp", wrist_temperature: "wrist_temp",
  vo2max: "vo2max", vo2_max: "vo2max", cardio_fitness: "vo2max",
  steps: "steps", step_count: "steps",
  distance_m: "distance_m", distance: "distance_m", walking_running_distance: "distance_m", distance_walking_running: "distance_m",
  flights: "flights", flights_climbed: "flights",
  active_kcal: "active_kcal", active_energy: "active_kcal", active_calories: "active_kcal", move: "active_kcal", active_energy_burned: "active_kcal",
  exercise_min: "exercise_min", exercise: "exercise_min", exercise_minutes: "exercise_min", exercise_time: "exercise_min", apple_exercise_time: "exercise_min",
  stand_hours: "stand_hours", stand: "stand_hours", apple_stand_hour: "stand_hours",
  weight_kg: "weight_kg", weight: "weight_kg", body_mass: "weight_kg", weight_body_mass: "weight_kg",
  sleep: "sleep.asleep_min", asleep: "sleep.asleep_min", asleep_min: "sleep.asleep_min", sleep_min: "sleep.asleep_min", sleep_asleep: "sleep.asleep_min", sleep_asleep_min: "sleep.asleep_min", total_sleep: "sleep.asleep_min",
  in_bed: "sleep.in_bed_min", in_bed_min: "sleep.in_bed_min", sleep_in_bed: "sleep.in_bed_min", sleep_in_bed_min: "sleep.in_bed_min",
  core: "sleep.core_min", core_min: "sleep.core_min", sleep_core: "sleep.core_min", sleep_core_min: "sleep.core_min",
  deep: "sleep.deep_min", deep_min: "sleep.deep_min", sleep_deep: "sleep.deep_min", sleep_deep_min: "sleep.deep_min",
  rem: "sleep.rem_min", rem_min: "sleep.rem_min", sleep_rem: "sleep.rem_min", sleep_rem_min: "sleep.rem_min",
  awake: "sleep.awake_min", awake_min: "sleep.awake_min", sleep_awake: "sleep.awake_min", sleep_awake_min: "sleep.awake_min",
  sleep_start: "sleep.start", bedtime: "sleep.start", fell_asleep: "sleep.start", sleep_end: "sleep.end", woke: "sleep.end", wake: "sleep.end", woke_at: "sleep.end",
};
/** A workout's parts in the plain lines (workout_type, or workout, starts a new one). */
export const WORKOUT_ALIASES: Record<string, keyof Workout> = {
  type: "type", name: "type", kind: "type", activity: "type",
  start: "start", started: "start", end: "end", ended: "end",
  minutes: "minutes", min: "minutes", duration: "minutes", length: "minutes",
  kcal: "active_kcal", active_kcal: "active_kcal", energy: "active_kcal", calories: "active_kcal", active_energy: "active_kcal",
  avg_pulse: "avg_pulse", average_pulse: "avg_pulse", avg_hr: "avg_pulse", avg_heart_rate: "avg_pulse", average_heart_rate: "avg_pulse",
  max_pulse: "max_pulse", top_pulse: "max_pulse", max_hr: "max_pulse", max_heart_rate: "max_pulse",
  distance_m: "distance_m", distance: "distance_m",
};
/** A name as the packet reads it: lower case, spaces and dashes as underscores, other marks dropped, so a display name
 * such as "Weight & Body Mass" or "Walking + Running Distance" reads as weight_body_mass, walking_running_distance. */
export const nameOf = (raw: string) => raw.trim().toLowerCase().replace(/[\s-]+/g, "_").replace(/[^a-z0-9_.]/g, "").replace(/_+/g, "_").replace(/^_|_$/g, "");
/** The figures that are a day's total: given more than once in a day, they are added (others: the last given is kept). */
export const DAILY_TOTALS = new Set<FieldName>(["steps", "distance_m", "flights", "active_kcal", "exercise_min", "stand_hours"]);

/** Calories (kcal) to kilojoules, as the apps show energy: Calories with kilojoules beside. */
export const kj = (kcal: number) => Math.round(kcal * 4.184);
/** A strength workout, from Apple's name for it ("Traditional Strength Training", "Functional Strength Training"). */
export const isStrength = (type: string) => /strength|weight ?lifting|weight training/i.test(type);
/** Apple's workout name in plain words: HKWorkoutActivityTypeTraditionalStrengthTraining is Traditional Strength Training. */
export const workoutName = (raw: string) => raw.replace(/^HKWorkoutActivityType/, "").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Workout";
