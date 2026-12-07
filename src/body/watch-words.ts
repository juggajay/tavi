// Every sentence Tavi says about the Watch's figures, in one place so it is easy to review. Made in code from these fixed
// words, never by a model. They compare him only with his own normal; they never judge his health, never say he is
// fine or safe, and give no advice beyond the fixed lines here.
import { against } from "./words.js";

const pad = (n: number) => String(n).padStart(2, "0");
/** 400 minutes as "6 h 40"; under an hour as "40 min". */
export function hm(minutes: number) {
  const m = Math.round(minutes);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)}`;
}
const five = (n: number) => Math.round(n / 5) * 5;

/** "Slept 6 h 40 (usual 7 h 10)." The usual to the nearest 5 minutes; none while his normal is still building. */
export const sleptWords = (asleep: number, usual: number | null) => `Slept ${hm(asleep)}${usual === null ? "" : ` (usual ${hm(five(usual))})`}.`;
export const inBedWords = (inBed: number) => `In bed ${hm(inBed)}; no time asleep recorded.`;
export const SHORT_NIGHT = "Short night.";
/** spreads: how many of his usual day-to-day spreads from his normal; null while it is building. */
/** late: the figure is yesterday's (or the day before's), as the Shortcut sends it. */
export const restingWords = (bpm: number, spreads: number | null, late?: "yesterday" | "the day before") => {
  const name = late === "yesterday" ? "Yesterday's resting pulse" : late ? "Resting pulse the day before" : "Resting pulse";
  return spreads === null ? `${name} ${bpm}.` : `${name} ${bpm}, ${against(spreads)}.`;
};
export const recoveryWords = (ms: number, spreads: number | null) => spreads === null ? `Recovery measure ${ms} ms.` : `Recovery measure ${against(spreads)}.`;
export const runDownWords = (days: number) =>
  `Resting pulse up and recovery down ${days} days running. That pattern can go with a heavy week, short sleep, drinks or something coming on. An easier day is worth thinking about.`;
export const UNUSUAL_RESTING = "That is an unusual resting pulse for you over several days. Worth mentioning to a doctor.";
export const unloggedWords = (minutes: number) => `Watch recorded a ${minutes} minute strength workout with nothing logged.`;
/** The sleep midpoint's spread over the week: twice it (about two nights in three sit inside), to the nearest 5 minutes. */
export const regularityBand = (sd: number) => Math.max(5, five(2 * sd));
export const regularityWords = (sd: number) => `Sleep times within about ${regularityBand(sd)} minutes of each other this week.`;
export const stagesWords = (s: { deep_min?: number; core_min?: number; rem_min?: number; awake_min?: number }) => {
  const parts = [s.deep_min && `deep ${hm(s.deep_min)}`, s.core_min && `core ${hm(s.core_min)}`, s.rem_min && `REM ${hm(s.rem_min)}`, s.awake_min && `awake ${hm(s.awake_min)}`].filter(Boolean) as string[];
  return parts.length ? `${parts.join(", ").replace(/^./, c => c.toUpperCase())}.` : "";
};
const thousands = (n: number) => Math.round(n).toLocaleString("en-AU");
/** "8,421 steps, 6.2 km, 412 Cal (1724 kJ) active energy, 34 min exercise, stood 11 hours." */
export function activityWords(v: { steps?: number; distance_m?: number; active_kcal?: number; exercise_min?: number; stand_hours?: number; flights?: number }) {
  const parts = [
    v.steps !== undefined && `${thousands(v.steps)} steps`,
    v.distance_m !== undefined && `${(v.distance_m / 1000).toFixed(1)} km`,
    v.flights !== undefined && `${v.flights} ${v.flights === 1 ? "flight" : "flights"} climbed`,
    v.active_kcal !== undefined && `${thousands(v.active_kcal)} Cal (${thousands(v.active_kcal * 4.184)} kJ) active energy`,
    v.exercise_min !== undefined && `${v.exercise_min} min exercise`,
    v.stand_hours !== undefined && `stood ${v.stand_hours} ${v.stand_hours === 1 ? "hour" : "hours"}`,
  ].filter(Boolean) as string[];
  return parts.length ? `${parts.join(", ").replace(/^./, c => c.toUpperCase())}.` : "";
}
/** "Traditional Strength Training 48 min, average pulse 112, top 156, 320 Cal (1339 kJ)." and what it was matched to. */
export function workoutWords(w: { type: string; minutes?: number; avg_pulse?: number; max_pulse?: number; active_kcal?: number; distance_m?: number }, session?: string) {
  const parts = [w.minutes !== undefined && `${w.minutes} min`, w.distance_m !== undefined && `${(w.distance_m / 1000).toFixed(1)} km`,
    w.avg_pulse !== undefined && `average pulse ${w.avg_pulse}`, w.max_pulse !== undefined && `top ${w.max_pulse}`,
    w.active_kcal !== undefined && `${thousands(w.active_kcal)} Cal (${thousands(w.active_kcal * 4.184)} kJ)`].filter(Boolean);
  return `${w.type}${parts.length ? ` ${parts.join(", ")}` : ""}${session ? `: with the logged session${session === "Workout" ? "" : ` "${session}"`}` : ""}.`;
}
/** On a logged session: "Watch: 48 min, average pulse 112, top 156, 320 Cal (1339 kJ)." */
export function sessionWatchWords(w: { minutes?: number; avg_pulse?: number; max_pulse?: number; active_kcal?: number }) {
  const parts = [w.minutes !== undefined && `${w.minutes} min`, w.avg_pulse !== undefined && `average pulse ${w.avg_pulse}`, w.max_pulse !== undefined && `top ${w.max_pulse}`,
    w.active_kcal !== undefined && `${thousands(w.active_kcal)} Cal (${thousands(w.active_kcal * 4.184)} kJ)`].filter(Boolean);
  return `Watch: ${parts.length ? parts.join(", ") : "a workout recorded"}.`;
}
/** The other figures, plainly, with no verdict on any. */
export function otherWords(v: { walking_pulse?: number; breaths_per_min?: number; blood_oxygen_pct?: number; wrist_temp_delta?: number; wrist_temp?: number; vo2max?: number }) {
  const parts = [
    v.walking_pulse !== undefined && `walking pulse ${v.walking_pulse}`,
    v.breaths_per_min !== undefined && `${v.breaths_per_min} breaths a minute`,
    v.blood_oxygen_pct !== undefined && `blood oxygen ${v.blood_oxygen_pct}%`,
    v.wrist_temp_delta !== undefined && `wrist temperature ${v.wrist_temp_delta > 0 ? "+" : ""}${v.wrist_temp_delta} °C against the Watch's own baseline`,
    v.wrist_temp !== undefined && `wrist temperature ${v.wrist_temp} °C`,
    v.vo2max !== undefined && `cardio fitness (VO2 max) ${v.vo2max}`,
  ].filter(Boolean) as string[];
  return parts.length ? `${parts.join(", ").replace(/^./, c => c.toUpperCase())}.` : "";
}

/** When the last packet came: "Last packet came today at 7:12 am." */
export function lastPacketWords(at: string | null, today: string, dayOf: (iso: string) => string, timeOf: (iso: string) => string) {
  if (!at) return "No packet from the phone yet.";
  const day = dayOf(at), when = day === today ? "today" : new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });
  return `Last packet came ${when} at ${timeOf(at)}.`;
}
/** Said when nothing has come for two days or more, to the apps and to the bots: point to the set-up, never guess. */
export const noPacketWords = (days: number | null) => days === null
  ? "No packet from the phone has arrived yet. The set-up steps are in Health, Body, Set up the daily packet."
  : `No packet from the phone for ${days} days. Open the phone once to send it, or check the set-up steps in Health, Body, Set up the daily packet.`;
export const NOTHING_YET = "Nothing from the Watch yet.";
/** Said in the set-up panel, the guide and the bots' answers. */
export const WORKOUTS_ROUTE = "Watch workouts arrive only through the Health Auto Export app or the history import, never through the Apple Shortcut.";
export const RESTING_LATE = "By the Apple Shortcut the resting pulse comes a day late: this morning's packet carries yesterday's resting pulse with last night's sleep and recovery measure, and it is said as yesterday's.";
