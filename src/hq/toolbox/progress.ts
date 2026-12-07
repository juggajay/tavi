// The gym's progress tools, in the Health group (body). read_progress reads on any turn and changes nothing; every figure
// and sentence comes from stats.ts, worked out in code from his record. The answers hold names, figures and the app's
// fixed sentences, never ids or raw rows.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx, type TurnInfo } from "../../brain/turn.js";
import { db } from "../../store/db.js";
import { createItem, publishItem } from "../../store/items.js";
import { healthExport, keepHealthFile } from "../../body/export.js";
import { isDay } from "../../body/day.js";
import { findExercise } from "../../training/library.js";
import { liftIds, liftScreen, loadRecord, progressScreen, weightFigures } from "../../training/stats-data.js";
import { liftFigures, liftWords, shiftDay, weekStart, weeklyVolume, turningUp } from "../../training/stats.js";
import { exportFile, FORMATS, FORMAT_NAMES, type Format } from "../../training/transfer.js";
import { GENERAL } from "../../training/words.js";
import { localDay } from "../../time.js";
import { bodyGuard, DAY_LIMITS, reply } from "./body-guard.js";

/** Keep a Health file among the files Tavi made and hand it over as a card he can open or save (as a made workbook is). */
export async function handHealthFile(turn: TurnInfo, name: string, data: string | Buffer, label: string, text: string) {
  const doc = await keepHealthFile(name, data, { made_by_bot: turn.bot ?? null });
  const item = createItem(turn, { kind: "doc", title: name, source: "A file made by Tavi", payload: { file_id: doc.id, name, part_label: label, text, more: false } });
  db.prepare("UPDATE docs SET meta_json=json_set(meta_json, '$.item', ?) WHERE id=?").run(item.id, doc.id);
  publishItem(item, turn);
}
const handOver = (turn: TurnInfo, file: ReturnType<typeof exportFile>, format: Format) =>
  handHealthFile(turn, file.name, file.text, FORMAT_NAMES[format], `${FORMAT_NAMES[format]}: ${file.count} ${file.what}. Open or save a copy below.`);

const LIMITS = `${GENERAL} ${DAY_LIMITS}`;
const HOW = "The estimated one-rep max is Epley's, from sets of 12 reps or fewer, the best set of each session; warm-ups never count; a bodyweight exercise is followed by its most reps in a set. The trend word compares the best of the last 8 weeks with the best of the 8 weeks before (within 2.5% is level). Hard sets: each work set counts 1 for each main muscle group of its exercise and a half for each other group.";

export function progressTools(ctx: TurnCtx) {
  const { safe, asked } = bodyGuard(ctx);
  /** The group check and the plain answer, for a tool that waits on a file being written. */
  const safeAsync = async (fn: () => Promise<unknown>) => {
    const gate = safe(() => true);
    if (gate.isError) return gate;
    try { return reply(await fn()); } catch (error) { return reply({ error: error instanceof z.ZodError ? "Check the fields and try again." : (error as Error).message }, true); }
  };
  const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, "Write the day as 2026-12-07.");
  return testSafe(ctx, [
    tool("read_progress", `Read his gym progress, worked out by the app in code. Without exercise: his main lifts (the ones he pinned, or the ones he does most), each with the app's sentence (estimated one-rep max, the trend word up, level or down over 8 weeks, and the best set); this week's sessions and sets; hard sets per muscle group this week and the average of the 4 weeks before; push against pull and upper body against lower body over 4 weeks; sessions per week and the runs of weeks with 2 or more; kg lifted per week; his body-weight trend. With exercise (in his words): that lift's sentence, its estimated max (or most reps) for each session over the weeks asked (12 when left out, up to 104), its bests with their dates (heaviest, best estimated max, most reps at each weight, best session volume) and its last 6 sessions. Say the app's sentences as they are; a chart of it is on the PC under Health, Progress (open_health with part progress). Read-only, any turn. ${HOW} ${LIMITS}`, {
      exercise: z.string().trim().min(1).max(120).optional(), weeks: z.number().int().min(1).max(104).optional(),
    }, async a => safe(() => {
      const today = localDay(), weeks = a.weeks ?? 12, from = shiftDay(weekStart(today), -7 * (weeks - 1));
      if (a.exercise) {
        const found = findExercise(a.exercise);
        if (!found.certain || !found.best) return { not_sure: true, message: found.best ? "Not sure which exercise; ask him which he means." : "No exercise in the library matches those words.", candidates: [found.best, ...found.others].filter(Boolean).map(e => ({ name: e!.name, equipment: e!.equipment })), note: LIMITS };
        const f = liftScreen(found.best.id, { range: "all" });
        const kgOrReps = f.measure === "reps" ? "reps" : "estimated_max_kg";
        return {
          name: f.name, words: f.words, followed_by: f.measure === "reps" ? "most reps in a set" : "estimated one-rep max", trend: f.trend && { word: f.trend.word, change: f.trend.change, unit: f.unit },
          sessions: f.sessions, last_done: f.last,
          by_session: f.series.filter(p => p.day >= from).map(p => ({ day: p.day, [kgOrReps]: f.measure === "reps" ? p.reps : p.e1rm, top_kg: p.top_kg, volume_kg: p.volume })),
          bests: {
            heaviest: f.bests.weight && { kg: f.bests.weight.value, reps: f.bests.weight.reps, day: f.bests.weight.day },
            best_estimated_max: f.bests.e1rm && { kg: f.bests.e1rm.value, from_set: `${f.bests.e1rm.kg} x ${f.bests.e1rm.reps}`, day: f.bests.e1rm.day },
            most_reps: f.bests.reps && { reps: f.bests.reps.value, day: f.bests.reps.day },
            best_session_volume_kg: f.bests.volume && { kg: f.bests.volume.value, day: f.bests.volume.day },
            most_reps_at_each_weight: f.bests.at_weight.slice(0, 12),
          },
          last_sessions: f.recent.map(r => ({ day: r.day, sets: r.words })),
          ...(f.per_side ? { weight_is_each_hand: true } : {}), how: HOW, note: LIMITS,
        };
      }
      const screen = progressScreen({ range: "12w" }), record = loadRecord(), ids = liftIds(record, today);
      const up = turningUp(record, today, Math.min(12, weeks));
      return {
        lifts: ids.ids.map(id => liftFigures(record, id, today)).filter(Boolean).map(f => ({ name: f!.name, words: liftWords(f!, today), trend: f!.trend?.word ?? null, ...(ids.pins.includes(f!.id) ? { pinned: true } : {}) })),
        lifts_are: ids.pins.length ? "the lifts he pinned, then the ones he did most in the last 12 weeks" : "the lifts he did most in the last 12 weeks",
        this_week: screen.week.words,
        hard_sets_by_muscle_group: screen.muscles.filter(m => m.this_week || m.average).map(m => ({ group: m.group, this_week: m.this_week, average_of_4_weeks_before: m.average })),
        balance_last_4_weeks: { push: screen.balance.push, pull: screen.balance.pull, upper: screen.balance.upper, lower: screen.balance.lower, lines: screen.balance.lines },
        sessions_per_week: up.weeks, current_run_weeks_with_2_or_more: up.current_run, longest_run_weeks_with_2_or_more: up.longest_run, guideline: up.guideline,
        kg_lifted_per_week: weeklyVolume(record, from, today).map(w => ({ week: w.week, kg: w.kg, sessions: w.sessions, average_minutes: w.minutes })),
        body_weight: weightFigures(shiftDay(today, -83), today).words,
        how: HOW, note: LIMITS,
      };
    })),
    tool("export_training", `Make a file of his gym record when he asks for one on this turn, and hand it to him as a card with the file to open or save, kept among the files Tavi made. format: openweight (his workouts in OpenWeight JSON, the open format other apps can read), routines (his routines as OpenWeight programmes: days, exercises, sets, reps and next weights; the rules that move weights are Tavi's own and not in the file), strong_csv (his workouts in the Strong app's CSV layout), sets_csv (one row per set, every field), weight_csv (his body weighings with the trend). from and to: days written 2026-12-07 (everything when left out; routines take no days). Weights are in kg. Say only what this tool reports. ${LIMITS}`, {
      format: z.enum(FORMATS), from: day.optional(), to: day.optional(),
    }, async a => safeAsync(async () => {
      asked("Export the gym record");
      const format = z.enum(FORMATS).parse(a.format);
      if (!ctx.turn.persist) return { saved: false, message: "Nothing was made on this test turn." };
      const file = exportFile(format, format === "routines" ? {} : { from: a.from, to: a.to });
      if (!file.count) return { saved: false, message: `There is nothing to export${format === "routines" ? ": he has no routines with exercises yet" : a.from || a.to ? " in those days" : " yet"}. No file was made.` };
      await handOver(ctx.turn, file, format);
      return { saved: true, file: file.name, what: FORMAT_NAMES[format], holds: `${file.count} ${file.what}`,
        message: `${file.name} is made, with ${file.count} ${file.what}. It is on a card in the conversation to open or save a copy, and kept among the files Tavi made.` };
    })),
    tool("export_health", `Make one zip of all his Health data when he asks for it on this turn ("export my health data"), and hand it to him as a card with the file to open or save, kept among the files Tavi made: the daily record (the Watch's figures, each workout's and food day's totals, weighings) as CSV, his body checks as CSV with the skin spot photos as picture files and an index, his workouts and routines in OpenWeight JSON and one row per set, his food log, his own foods and targets as CSV, body weight with its trend, and a README saying what each file is. from and to: days written 2026-12-07 (everything when left out). It never holds a key, a password, a sign-in or any setting. Deleting Health data is not something you can do: if he asks, say it is done by hand on the PC (the owner's guide says how). Say only what this tool reports. ${LIMITS}`, {
      from: day.optional(), to: day.optional(),
    }, async a => safeAsync(async () => {
      asked("Export his Health data");
      if (!ctx.turn.persist) return { saved: false, message: "Nothing was made on this test turn." };
      const made = healthExport({ from: a.from, to: a.to });
      const holds = `${made.counts.facts} daily figures, ${made.counts.checks} checks (${made.counts.photos} skin photos), ${made.counts.workouts} workouts, ${made.counts.food} food entries`;
      await handHealthFile(ctx.turn, made.name, made.data, "Your Health data", `${holds}, in open formats, with a README. Open or save a copy below.`);
      return { saved: true, file: made.name, holds, message: `${made.name} is made, with ${holds}. It is on a card in the conversation to open or save a copy, and kept among the files Tavi made.` };
    })),
  ], ["read_progress"]);
}
