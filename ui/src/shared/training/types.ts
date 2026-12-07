// What the Health routes send back, as the apps read it (the server's own shapes live in src/training/shape.ts and
// src/body/day.ts; these mirror the parts the apps use, without pulling server code into the apps).
import type { Best, Exercise, ExerciseLine, Session, SetRow, Settings } from "../../../../src/training/shape";
import type { RuleName, SlotState, Target } from "../../../../src/training/progress";
import type { WarmSet } from "../../../../src/training/plates";
export type { Best, Exercise, ExerciseLine, Session, SetRow, Settings, RuleName, SlotState, Target, WarmSet };

export type Totals = { exercises: number; sets: number; volume_kg: number; minutes: number | null };
/** An exercise's slot in a workout started from a routine (src/training/plan.ts PlanInfo). */
export type PlanInfo = {
  slot: string; day: string; what: string; why: string; rule: RuleName; rule_name: string; targets: Target[]; warmups: WarmSet[];
  rest: number; superset: string; barbell: boolean; note: string; swapped_from: string | null;
};
export type SessionExercise = {
  exercise: { id: string; name: string; equipment: string | null; primary: string[]; bodyweight: boolean; per_side: boolean; picture: string | null; kind: string };
  sets: SetRow[];
  last: { day: string; words: string; sets: Pick<SetRow, "kind" | "kg" | "reps" | "seconds" | "metres">[] } | null;
  plan?: PlanInfo | null;
};
export type SessionView = { session: Session; title: string; exercises: SessionExercise[]; totals: Totals; words: string };
type Brief = { id: string; name: string; equipment: string | null; primary: string[]; per_side: boolean; bodyweight: boolean; picture: string | null };
/** Today's workout from the active routine (src/training/routines.ts TodayPlan). */
export type PlanSlot = { slot: string; exercise: Brief; what: string; why: string; rule: RuleName; rule_name: string; sets: Target[]; warmups: WarmSet[]; rest: number; superset: string; loading: { kg: number; words: string }[]; note: string };
export type TodayPlan = {
  routine: { id: string; name: string } | null; state: "ready" | "open" | "done" | "skipped" | "rest" | "empty" | "none"; words: string;
  day: { id: string; name: string; index: number; count: number } | null; next: string | null; days: { id: string; name: string }[]; slots: PlanSlot[];
};
export type Overview = { open: SessionView | null; settings: Settings; recent: SessionLine[]; today: string | null; muscles: string[]; credit: string; plan?: TodayPlan };
/** A routine's slot as the desktop shows it (routines.ts slotView). */
export type SlotView = {
  id: string; day: string; position: number; exercise: Brief; sets: number; reps: number; reps_max: number | null; amrap: boolean; rule: RuleName; rule_name: string;
  tier: 1 | 2 | 3 | null; start_kg: number | null; one_rm: number | null; step_kg: number | null; rest_seconds: number | null; warmups: boolean; superset: string; note: string;
  state: SlotState; step: number; rest: number; next: { what: string; why: string; sets: Target[] }; state_words: string;
};
export type RoutineLine = { id: string; name: string; notes: string; schedule: "rotation" | "weekdays"; per_week: number | null; active: boolean; archived: boolean; template: string; next_day: string | null; words: string; days: { id: string; name: string; weekdays: number[] }[]; slots: number };
export type RoutineView = {
  routine: RoutineLine;
  days: { id: string; routine: string; position: number; name: string; weekdays: number[]; slots: SlotView[] }[];
  summary: { sessions_a_week: number; muscles: { muscle: string; sets: number; light: boolean }[]; days: { id: string; name: string; minutes: number; exercises: number }[]; words: string };
};
export type RoutineList = { routines: RoutineLine[]; templates: { key: string; name: string; words: string; days: number }[]; rules: { key: RuleName; name: string; words: string }[] };
export type LogEntry = { at: string; day: string; kind: string; words: string; before: SlotState; after: SlotState; from_workout: boolean };
export type Programmes = { routine: RoutineLine | null; words: string; rules: RoutineList["rules"]; slots: (SlotView & { day_name: string; log: LogEntry[] })[] };
export type SessionLine = { id: string; day: string; started_at: string; name: string; state: "open" | "done"; totals: Totals; words: string; exercises: string[] };
export type History = {
  exercise: Exercise; last: { day: string; words: string } | null;
  best_set: { kg: number; reps: number; e1rm: number; day: string } | null; heaviest: { kg: number; reps: number; e1rm: number; day: string } | null;
  most_reps_bodyweight: { reps: number; day: string } | null;
  best_reps: { kg: number; reps: number; e1rm: number; day: string }[];
  sessions: { day: string; e1rm: number; top_kg: number; sets: number }[]; sets_done: number;
};
export type DayFigure = { label: string; value: number; unit: string };
export type DayPart = { title: string; figures: DayFigure[]; words: string; lines?: string[] };
/** A joined-up line (src/body/joined.ts): fixed words connecting the parts of a day, with the figures it used. */
export type JoinedLine = { key: string; words: string; figures: DayFigure[] };
export type DaySummary = { day: string; parts: Record<string, DayPart>; joined?: JoinedLine[]; due?: string[] };
/** /today: today's summary, its one line, and whether nothing has ever been logged (a new install). */
export type TodaySummary = DaySummary & { line: string; day_line?: string; fresh?: boolean };
export type WeightEntry = { id: string; day: string; at: string; kg: number };
export type WeightScreen = { from: string; to: string; entries: WeightEntry[]; series: { day: string; kg: number | null; trend: number }[]; last: WeightEntry | null; trend: number | null; words: string };
