// The gym's tools, in the Health group (body). Logging, starting, finishing, taking back and adding an exercise save
// on his behalf, so only on a turn he asked for (never a background one); a test turn saves nothing (testSafe). Finding
// an exercise and reading his training work on any turn and change nothing. Every figure comes from the record, worked
// out in code; the answers never hold raw rows, only the fields listed here.
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { createItem, publishItem } from "../../store/items.js";
import { isDay } from "../../body/day.js";
import { addOwnExercise, findExercise, type Found } from "../../training/library.js";
import { exerciseHistory, finishSession, lastTime, listSessions, logSets, openSession, sessionView, startSession, undoLast, type SessionView } from "../../training/service.js";
import { EQUIPMENT, KINDS, MUSCLE, SET_KIND } from "../../training/shape.js";
import { GENERAL, NOT_FOUND, NOT_SURE } from "../../training/words.js";
import { addDays, localDay } from "../../time.js";
import { bodyGuard, NEVER_SAY } from "./body-guard.js";
import {
  findDay, findRoutine, findSlot, listRoutines, makeRoutine, patchSlot, pickDay, routineView, setActive, setSlotState, skipToday, startDay, todayPlan,
  type RoutineView, type TodayPlan,
} from "../../training/routines.js";
import { TEMPLATES, templateFor } from "../../training/templates.js";
import { RULES } from "../../training/progress.js";

const LIMITS = `${GENERAL} ${NEVER_SAY}.`;
/** Said in every routine tool: the weights are the app's. */
const TARGETS = "Every weight and target comes from these tools, worked out by the app from his routine, his record and his plates: never invent, round or change a weight yourself, and never coach technique or say what is right for his body. General information only.";
const WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
/** Today's plan as a bot reads it: names, figures and the app's own sentences; no ids. */
const planBrief = (p: TodayPlan) => ({
  routine: p.routine?.name ?? null, state: p.state, words: p.words, day: p.day ? `${p.day.name} (day ${p.day.index} of ${p.day.count})` : null, next: p.next,
  days: p.days.map(d => d.name),
  exercises: p.slots.map(x => ({
    name: x.exercise.name, what: x.what, rule: x.rule_name, why: x.why, rest_seconds: x.rest,
    targets: x.sets.map(t => ({ kg: t.kg, reps: t.reps, ...(t.amrap ? { as_many_as_he_can: true } : {}) })),
    ...(x.warmups.length ? { warmups: x.warmups } : {}), ...(x.loading.length ? { plates: x.loading } : {}),
    ...(x.superset ? { superset: x.superset } : {}), ...(x.exercise.per_side ? { weight_is_each_hand: true } : {}), ...(x.note ? { note: x.note } : {}),
  })),
});
const routineBrief = (v: RoutineView) => ({
  name: v.routine.name, active: v.routine.active, put_away: v.routine.archived, schedule: v.routine.words,
  days: v.days.map(d => ({
    name: d.name, ...(d.weekdays.length ? { weekdays: d.weekdays.map(w => WEEKDAY[w]) } : {}),
    exercises: d.slots.map(s => ({ name: s.exercise.name, what: s.next.what, rule: s.rule_name, next: s.next.sets.map(t => ({ kg: t.kg, reps: t.reps })), why: s.next.why, ...(s.state_words ? { where_it_stands: s.state_words } : {}), ...(s.superset ? { superset: s.superset } : {}) })),
  })),
  sets_a_week: v.summary.muscles, minutes_a_day: v.summary.days.map(d => ({ day: d.name, minutes: d.minutes })), summary_note: v.summary.words,
});
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, "Write the day as 2026-12-07.");
/** A workout as a bot reads it: names, figures and the app's words; never ids or raw rows. */
const brief = (v: SessionView) => ({
  name: v.title, day: v.session.local_day, state: v.session.state, words: v.words, totals: v.totals,
  exercises: v.exercises.map(e => ({ name: e.exercise.name, sets: e.sets.filter(s => s.done_at !== null).length, done: e.sets.filter(s => s.done_at !== null).map(s => ({ kind: s.kind, kg: s.kg, reps: s.reps, ...(s.effort !== null ? { effort: s.effort } : {}) })) })),
});
const choices = (f: Found) => [f.best, ...f.others].filter(Boolean).map(e => ({ name: e!.name, equipment: e!.equipment }));

export function trainingTools(ctx: TurnCtx) {
  const { safe, asked, client } = bodyGuard(ctx);
  /** Put the workout page up on the phone that asked (with Undo for sets just logged); on the desktop, the Training part. */
  const show = (v: SessionView, added: string[] = []) => {
    const item = createItem(ctx.turn, { kind: "body", title: v.title, source: "Health", payload: { view: "workout", part: "training", session: v.session.id, ...(added.length ? { added } : {}) } });
    publishItem(item, ctx.turn);
    const where = client();
    return where === "phone" ? "The workout page is open on his phone." : where === "desktop" ? "The Training part of the Health space is open on his desktop." : "It is kept as a card.";
  };
  const exercise = (words: string) => {
    const found = findExercise(words);
    return found.certain && found.best ? { id: found.best.id, found } : { id: null, found };
  };
  return testSafe(ctx, [
    tool("log_sets", `Log gym sets he tells you on this turn, as he says them: "bench 80 for 5, three sets" is exercise "bench", kg 80, reps 5, sets 3. kg: the weight on the bar or machine, or each dumbbell's; leave it out for bodyweight. effort: RPE 1 to 10 if he says it. kind: warmup, work (the default), drop or failure. day: another day, as 2026-12-07; today when left out. Starts a workout if none is open today. When it is not clear which exercise he means, nothing is saved and the likely ones come back: ask him which. Returns what was saved, last time's figures for that exercise, and any new best, all from the record. ${LIMITS}`, {
      exercise: z.string().trim().min(1).max(120).describe("The exercise in his words: bench, squat, ohp, rdl, lat pulldown..."),
      kg: z.number().min(0).max(1000).optional(), reps: z.number().int().min(0).max(1000), sets: z.number().int().min(1).max(20).optional(),
      effort: z.number().min(1).max(10).optional(), kind: SET_KIND.optional(), day: day.optional(),
    }, async a => safe(() => {
      asked("Log sets");
      const { id, found } = exercise(a.exercise);
      if (!id) return { saved: false, message: found.best ? NOT_SURE : NOT_FOUND, candidates: choices(found) };
      const r = logSets({ exercise: id, kg: a.kg, reps: a.reps, sets: a.sets, effort: a.effort, kind: a.kind, day: a.day });
      const shown = show(r.session, r.added.map(s => s.id));
      return {
        saved: true, exercise: r.exercise.name, sets: r.added.length, each: { kg: r.added[0].kg, reps: r.added[0].reps, kind: r.added[0].kind },
        last_time: r.before ? { day: r.before.day, sets: r.before.words } : null,
        new_bests: r.bests.map(b => b.words), workout: r.session.words, shown,
      };
    })),
    tool("start_workout", `Start a gym workout when he asks on this turn (or say which is already open): the workout page opens on his phone. With an active routine, today's day is laid out with every set's target and warm-ups; day: another day of his routine by its name ("pull", "day 2"); free: true for a workout without the routine. name: what he calls a free workout ("push day"). ${LIMITS}`, {
      name: z.string().trim().max(120).optional(), day: z.string().trim().min(1).max(60).optional(), free: z.boolean().optional(),
    }, async a => safe(() => {
      asked("Start a workout");
      let r: { view: SessionView; started: boolean };
      if (a.day && !a.free) {
        const routine = findRoutine(), d = routine && findDay(routine.id, a.day);
        if (!d) return { started: false, message: "No day of his routine has that name; nothing was started. Ask him which day.", days: todayPlan().days.map(x => x.name) };
        r = startDay({ day: d.id });
      } else r = !a.free && todayPlan().state === "ready" ? startDay({}) : startSession(a.name ? { name: a.name } : {});
      return { started: r.started, workout: brief(r.view), message: r.started ? "A workout has started." : "A workout was already open; it carries on.", shown: show(r.view) };
    })),
    tool("finish_workout", `Finish the open workout when he says he's done on this turn: sets not ticked are dropped, and the day's line is written. For a workout from his routine, next_time says what each exercise's rule set for next time, in the app's words. Returns the summary from the record. ${LIMITS}`, {}, async () => safe(() => {
      asked("Finish a workout");
      const open = openSession();
      if (!open) throw new Error("No workout is open.");
      const r = finishSession(open.id);
      if (!r.kept) return { finished: true, kept: false, message: r.words };
      return { finished: true, kept: true, workout: brief(r.view), message: r.words, ...(r.next.length ? { next_time: r.next } : {}), shown: show(r.view) };
    })),
    tool("undo_last_sets", `Take back the sets logged last (those saved together, of one exercise) in today's workout, when he asks on this turn ("scrap that", "undo"). ${LIMITS}`, {}, async () => safe(() => {
      asked("Take sets back");
      const r = undoLast();
      return { removed: r.removed, exercise: r.exercise, workout: r.view.words, message: `Took back ${r.removed} ${r.removed === 1 ? "set" : "sets"} of ${r.exercise}.` };
    })),
    tool("find_exercise", `Find an exercise in his library from his words, to check which one he means before logging. certain: one stands clearly above the rest; otherwise ask him to choose from the list. Read-only. ${LIMITS}`, { words: z.string().trim().min(1).max(120) }, async a => safe(() => {
      const found = findExercise(a.words);
      return { certain: found.certain, best: found.best && { name: found.best.name, equipment: found.best.equipment, muscles: found.best.primary }, others: found.others.map(e => ({ name: e.name, equipment: e.equipment })) };
    })),
    tool("read_training", `Read his gym record: the workouts in the last days (14 when left out, up to 90) with each exercise's sets, and the open one. exercise: also that exercise's last time, best set (highest estimated one-rep max, Epley, worked out in code), heaviest, most reps at each weight and the estimated max over time. Read-only. ${LIMITS}`, {
      exercise: z.string().trim().min(1).max(120).optional(), days: z.number().int().min(1).max(90).optional(),
    }, async a => safe(() => {
      const days = Math.min(90, a.days ?? 14), today = localDay();
      const sessions = listSessions({ from: addDays(today, -(days - 1)), to: today }).filter(s => s.state === "done").map(s => brief(sessionView(s.id)));
      const open = openSession();
      const out: Record<string, unknown> = { days, workouts: sessions, open: open ? brief(sessionView(open.id)) : null, note: LIMITS };
      if (a.exercise) {
        const { id, found } = exercise(a.exercise);
        if (!id) out.exercise = { not_sure: true, message: found.best ? "Not sure which exercise; ask him." : "No exercise matches those words.", candidates: choices(found) };
        else {
          const h = exerciseHistory(id), last = lastTime(id);
          out.exercise = { name: h.exercise.name, sets_done: h.sets_done, last_time: last && { day: last.day, sets: last.words },
            best_set: h.best_set, heaviest: h.heaviest, most_reps_bodyweight: h.most_reps_bodyweight, best_reps: h.best_reps,
            estimated_max_by_workout: h.sessions.slice(-12).map(s => ({ day: s.day, kg: s.e1rm })) };
        }
      }
      return out;
    })),
    tool("add_exercise", `Add one of his own exercises to the library when he asks on this turn, with its name and the muscles it works (from the fixed list). equipment and kind are optional. ${LIMITS}`, {
      name: z.string().trim().min(2).max(80), muscles: z.array(MUSCLE).min(1).max(6), equipment: z.enum(EQUIPMENT).optional(), kind: z.enum(KINDS).optional(),
    }, async a => safe(() => {
      asked("Add an exercise");
      const e = addOwnExercise({ name: a.name, muscles: a.muscles, ...(a.equipment ? { equipment: a.equipment } : {}), ...(a.kind ? { kind: a.kind } : {}) });
      return { added: e.name, muscles: e.primary, equipment: e.equipment, message: `${e.name} is in his library now.` };
    })),

    /* ---------- routines (track E) ---------- */
    tool("read_routines", `Read his gym routines: without routine, each one's name, whether it is the active one and its schedule, and the templates he can start from; with routine (its name), its days, each exercise's sets and reps, rule, next target and why, his sets a week for each main muscle, and each day's length. Read-only. ${TARGETS} ${LIMITS}`, {
      routine: z.string().trim().min(1).max(80).optional(),
    }, async a => safe(() => {
      if (a.routine) {
        const r = findRoutine(a.routine);
        if (!r) return { found: false, message: "No routine has that name. Ask him which one.", routines: listRoutines().routines.map(x => x.name) };
        return { found: true, routine: routineBrief(routineView(r.id)) };
      }
      const all = listRoutines();
      return { routines: all.routines.map(x => ({ name: x.name, active: x.active, put_away: x.archived, schedule: x.words, days: x.days.map(d => d.name) })),
        templates: all.templates.map(t => ({ name: t.name, words: t.words })), rules: all.rules.map(r => ({ name: r.name, words: r.words })) };
    })),
    tool("read_today_plan", `What today's gym workout is from his active routine: the day ("Push, day 2 of 3"), or that it is a rest day, skipped or done, and for each exercise its targets (kg and reps for each set, which set is as many as he can), warm-ups, the plates for each side of the bar, rest, supersets, and the app's sentence saying why the weight is what it is. Read-only, any turn. ${TARGETS} ${LIMITS}`, {}, async () => safe(() => planBrief(todayPlan()))),
    tool("set_active_routine", `Make one of his routines the active one when he asks on this turn: its days are what "start a workout" lays out from now on. routine: its name. ${TARGETS} ${LIMITS}`, { routine: z.string().trim().min(1).max(80) }, async a => safe(() => {
      asked("Change the active routine");
      const r = findRoutine(a.routine);
      if (!r) return { saved: false, message: "No routine has that name; nothing was changed. Ask him which one.", routines: listRoutines().routines.filter(x => !x.archived).map(x => x.name) };
      setActive(r.id);
      return { saved: true, active: r.name, today: planBrief(todayPlan()).words };
    })),
    tool("make_routine", `Make a gym routine when he asks on this turn, either from a template (template: ${TEMPLATES.map(t => `"${t.name}"`).join(", ")}) or from what he describes, which you turn into days and exercises: days [{ name, weekdays (mon..sun, for set days), exercises [{ exercise in his words, sets, reps (or the bottom of a range), reps_max (the top of a range), rule, kg (a start weight he gave; leave it out and his first session finds it), warmups, superset (a letter shared by exercises done in turn) }] }]. schedule: weekdays (set days) or rotation (the next day each time he trains). rule: ${RULES.join(", ")} (double progression when left out). Every exercise is checked against his library: when any is unclear or unknown, nothing is saved and unknown lists each with the likely ones, to ask him. The first routine becomes the active one, or say make_active. ${TARGETS} ${LIMITS}`, {
      template: z.string().trim().min(1).max(60).optional(), name: z.string().trim().min(1).max(80).optional(),
      schedule: z.enum(["weekdays", "rotation"]).optional(), sessions_a_week: z.number().int().min(1).max(14).optional(), make_active: z.boolean().optional(),
      days: z.array(z.object({
        name: z.string().trim().min(1).max(60), weekdays: z.array(z.enum(WEEKDAY)).max(7).optional(),
        exercises: z.array(z.object({
          exercise: z.string().trim().min(1).max(120), sets: z.number().int().min(1).max(20).optional(), reps: z.number().int().min(1).max(100).optional(),
          reps_max: z.number().int().min(1).max(100).optional(), rule: z.enum(RULES).optional(), kg: z.number().min(0).max(1000).optional(),
          warmups: z.boolean().optional(), superset: z.string().regex(/^[A-Za-z]$/).optional(),
        })).min(1).max(20),
      })).min(1).max(14).optional(),
    }, async a => safe(() => {
      asked("Make a routine");
      if (a.template) {
        const t = templateFor(a.template);
        if (!t) return { saved: false, message: "No template has that name; nothing was saved.", templates: TEMPLATES.map(x => x.name) };
        const v = makeRoutine({ template: t.key, ...(a.name ? { name: a.name } : {}), ...(a.make_active ? { active: true } : {}) });
        return { saved: true, routine: routineBrief(v), message: `${v.routine.name} is made${v.routine.active ? " and active" : ""}.` };
      }
      if (!a.days) throw new Error("Give a template, or the days and their exercises.");
      const unknown: { day: string; words: string; candidates: { name: string; equipment: string | null }[] }[] = [];
      const days = a.days.map(d => ({
        name: d.name, ...(d.weekdays ? { weekdays: d.weekdays.map(w => WEEKDAY.indexOf(w)) } : {}),
        slots: d.exercises.map(x => {
          const { id, found } = exercise(x.exercise);
          if (!id) unknown.push({ day: d.name, words: x.exercise, candidates: choices(found) });
          return { exercise: id ?? "unknown", ...(x.sets ? { sets: x.sets } : {}), ...(x.reps ? { reps: x.reps } : {}), ...(x.reps_max ? { reps_max: x.reps_max } : {}),
            ...(x.rule ? { rule: x.rule } : {}), ...(x.kg !== undefined ? { start_kg: x.kg } : {}), ...(x.warmups !== undefined ? { warmups: x.warmups } : {}), ...(x.superset ? { superset: x.superset.toUpperCase() } : {}) };
        }),
      }));
      if (unknown.length) return { saved: false, message: "Some exercises are not clear; nothing was saved. Ask him which he means, then make it again.", unknown };
      const v = makeRoutine({ name: a.name ?? "My routine", schedule: a.schedule ?? (a.days.some(d => d.weekdays?.length) ? "weekdays" : "rotation"), ...(a.sessions_a_week ? { per_week: a.sessions_a_week } : {}), days, ...(a.make_active ? { active: true } : {}) });
      return { saved: true, routine: routineBrief(v), message: `${v.routine.name} is made${v.routine.active ? " and active" : ""}.` };
    })),
    tool("change_routine_slot", `Change one exercise in a routine when he asks on this turn: routine (its name; the active one when left out), day (its name or number; any day when left out), exercise (the one to change, in his words); then any of: to (another exercise, in his words: swaps it in the routine), sets, reps, reps_max, rule, kg (his own next weight: it becomes the new base), one_rm (5/3/1: his one-rep max, the training max is 90% of it), rest_seconds, warmups, superset (a letter, or "" for none). A new exercise or rule starts its rule again. When the exercise is not clear nothing is changed and the choices come back. To change just today's workout, he uses Swap for today on the phone. ${TARGETS} ${LIMITS}`, {
      routine: z.string().trim().min(1).max(80).optional(), day: z.string().trim().min(1).max(60).optional(), exercise: z.string().trim().min(1).max(120),
      to: z.string().trim().min(1).max(120).optional(), sets: z.number().int().min(1).max(20).optional(), reps: z.number().int().min(1).max(100).optional(),
      reps_max: z.number().int().min(1).max(100).nullable().optional(), rule: z.enum(RULES).optional(), kg: z.number().min(0).max(1000).optional(),
      one_rm: z.number().min(0).max(1000).optional(), rest_seconds: z.number().int().min(10).max(900).optional(), warmups: z.boolean().optional(), superset: z.string().regex(/^[A-Za-z]?$/).optional(),
    }, async a => safe(() => {
      asked("Change the routine");
      const r = findRoutine(a.routine);
      if (!r) return { saved: false, message: a.routine ? "No routine has that name; nothing was changed." : "No routine is active; nothing was changed.", routines: listRoutines().routines.map(x => x.name) };
      const d = a.day ? findDay(r.id, a.day) : null;
      if (a.day && !d) return { saved: false, message: "No day of that routine has that name; nothing was changed.", days: routineView(r.id).days.map(x => x.name) };
      const slot = findSlot(r.id, a.exercise, d);
      if (!slot) return { saved: false, message: "Not sure which exercise in the routine he means; nothing was changed. Ask him.", exercises: routineView(r.id).days.filter(x => !d || x.id === d.id).flatMap(x => x.slots.map(s => `${x.name}: ${s.exercise.name}`)) };
      let to: string | undefined;
      if (a.to) { const { id, found } = exercise(a.to); if (!id) return { saved: false, message: found.best ? NOT_SURE : NOT_FOUND, candidates: choices(found) }; to = id; }
      const patch = { ...(to ? { exercise: to } : {}), ...(a.sets ? { sets: a.sets } : {}), ...(a.reps ? { reps: a.reps } : {}), ...(a.reps_max !== undefined ? { reps_max: a.reps_max } : {}),
        ...(a.rule ? { rule: a.rule } : {}), ...(a.one_rm !== undefined ? { one_rm: a.one_rm } : {}), ...(a.rest_seconds ? { rest_seconds: a.rest_seconds } : {}),
        ...(a.warmups !== undefined ? { warmups: a.warmups } : {}), ...(a.superset !== undefined ? { superset: a.superset.toUpperCase() } : {}) };
      if (!Object.keys(patch).length && a.kg === undefined) throw new Error("Say what to change.");
      if (Object.keys(patch).length) patchSlot(slot.id, patch);
      if (a.kg !== undefined) setSlotState(slot.id, { kg: a.kg });
      const v = routineView(r.id), day = v.days.find(x => x.id === slot.day)!, now = day.slots.find(x => x.id === slot.id)!;
      return { saved: true, routine: v.routine.name, day: day.name, exercise: now.exercise.name, what: now.next.what, rule: now.rule_name, next: now.next.sets.map(t => ({ kg: t.kg, reps: t.reps })), why: now.next.why };
    })),
    tool("skip_today", `Skip today's workout from his routine when he asks on this turn ("not training today", "skip today"): on a rotation the day after comes up next time he trains; on set weekdays it waits for its next day. Returns the plan as it now stands. ${TARGETS} ${LIMITS}`, {}, async () => safe(() => {
      asked("Skip today");
      return planBrief(skipToday());
    })),
    tool("pick_day", `Do another day of his routine today when he asks on this turn ("do legs today instead"): day, its name or number. Returns today's plan with every target. ${TARGETS} ${LIMITS}`, { day: z.string().trim().min(1).max(60) }, async a => safe(() => {
      asked("Pick a day");
      const r = findRoutine();
      if (!r) throw new Error("No routine is active.");
      const d = findDay(r.id, a.day);
      if (!d) return { saved: false, message: "No day of his routine has that name; nothing was changed. Ask him which day.", days: todayPlan().days.map(x => x.name) };
      return planBrief(pickDay(d.id));
    })),
  ], ["find_exercise", "read_training", "read_routines", "read_today_plan"]);
}
