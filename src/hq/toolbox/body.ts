import { tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { ownerRequested } from "../turns/requester.js";
import { createItem, publishItem } from "../../store/items.js";
import { HEALTH_PART, KIND, NAMES, type HealthPart } from "../../body/shape.js";
import { readForBot } from "../../body/service.js";
import { CHANGE_LINE } from "../../body/skin.js";
import { addWeight, weightScreen } from "../../body/weight.js";
import { daySummaries, type DaySummary } from "../../body/day-parts.js";
import { isDay } from "../../body/day.js";
import { bodyGuard, DAY_LIMITS, FIXED_LINES, NEVER_SAY } from "./body-guard.js";
import { trainingTools } from "./training.js";
import { progressTools } from "./progress.js";
import { bodyWatchTools } from "./body-watch.js";
import { eatingTools } from "./eating.js";
import { bodyMeasureTools } from "./body-measure.js";

const LIMITS = `These are wellbeing trends against his own normal, worked out by the app in code; they are not medical readings. ${NEVER_SAY}. When a reading could not be read, say it could not be read: it has no figures. ${FIXED_LINES}`;
const EYE_LIMITS = "The eye check and the vision test never name a condition and never say his eyes or sight are fine or healthy. Eyelid-closure measures were validated with laboratory infrared cameras, not phone selfies; redness from a phone depends on the light; the vision test is a home trend, not an eye examination. A red eye that hurts, a sudden change in sight, flashes, a curtain or shadow across his sight, or an eye injury: an optometrist or GP the same day, or emergency.";
const SKIN = `Skin spot photos: the app measures a spot's width in mm from his photo with a coin beside it and puts it beside his earlier photos of the same spot. Neither you nor the app ever sees the photos. Never comment on what a spot is or looks like, never say it is harmless, normal or nothing to worry about, never reassure, and never guess at a cause. When a spot has changed, or he says he is worried about one, repeat the app's fixed line word for word: "${CHANGE_LINE}"`;
const FACE = "The face check: first what Claude saw in its one photo (when he has photo reading on), each sign graded none, mild, moderate or strong on a fixed scale with how sure it was (seen_ figures: under-eye puffiness, dark circles, puffiness of the face, redness of the whites, redness of the skin, heavy eyelids, left-right evenness, dryness, shine), and the app's own words for them, with common everyday reasons; then the measured part (measured_words: brow tension, jaw and mouth tension, eye openness at rest, left-right differences, colour and a face pulse, each only against his own earlier checks). Its photos stay on his PC apart from that one reading by Claude: neither you nor any tool ever gets one. Say what the check saw as it says it; never add your own view of how he looks, never guess his age, never name a condition, and never call a left-right difference a sign of anything (if the check's words say to call 000, repeat that line as it is). Colour is low confidence (it depends on the light) and the face pulse is experimental: say so when you give them.";
const KIND_WORDS = "pulse: the morning check. alert: the alertness test. eyes: the eye check. sight: the vision test. skin: the skin spot photos. face: the face check.";
const PART_NAMES: Record<HealthPart, string> = { today: "Today", training: "Training", food: "Food", body: "Body", progress: "Progress" };
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, "Write the day as 2026-12-07.");
/** A day as a bot reads it, compact: the joined-up lines' words, then each part's fixed sentence, its figures by name
 * ("Sleep": "6.7 h") and its lines. Figures and words only, never ids or rows. */
const dayForBot = (s: DaySummary) => ({
  day: s.day, joined: s.joined.map(l => l.words), ...(s.due.some(d => !s.joined.some(l => l.words === d)) ? { due: s.due.filter(d => !s.joined.some(l => l.words === d)) } : {}),
  parts: Object.fromEntries(Object.entries(s.parts).map(([name, p]) => [name, {
    words: p.words, figures: Object.fromEntries(p.figures.map(f => [f.label, f.unit ? `${f.value} ${f.unit}` : f.value])), ...(p.lines?.length ? { lines: p.lines } : {}),
  }])),
});

export function bodyTools(ctx: TurnCtx) {
  const { safe, asked, client } = bodyGuard(ctx, "Choose the morning check (pulse), the alertness test (alert), the eye check (eyes), the face check (face), the vision test (sight) or the skin spot photos (skin).");
  return testSafe(ctx, [
    tool("open_body_check", `Open one of his body checks on his phone when he asks for it on this turn: kind pulse is the morning check (his pulse and a recovery measure from a fingertip resting over the phone's back camera, about a minute), kind alert is the alertness test (3 minutes of tapping the moment a counter starts), kind eyes is the eye check (25 seconds looking at a dot by the front camera: how often he blinks, how long his blinks are, how much of the time his eyes are mostly shut, and how red the whites are, against his own normal; no picture is kept), kind sight is the vision test (a turning E, one eye at a time at 40 cm, and an optional grid check; suggested once a month), kind skin is the skin spot photos (he chooses the spot, puts a coin beside it and takes the photo himself; the app measures it), kind face is the face check (30 seconds of a still, relaxed face to the front camera, the same way each time; one still photo goes to his face diary on his PC, and once to Claude to say what it sees when he has said OK to that). He presses Start or takes the photo himself and the app shows him the result. Say only what this tool reports happened. ${LIMITS} ${EYE_LIMITS} ${SKIN} ${FACE}`, { kind: KIND.describe(KIND_WORDS) }, async a => safe(() => {
      if (ctx.background || ctx.turn.background || ownerRequested(ctx.turn.job_id) !== true) throw new Error("Open a body check only when the owner asks for one on this turn.");
      const name = NAMES[a.kind];
      if (ctx.test) ctx.turn.persist = false;
      const item = createItem(ctx.turn, { kind: "body", title: name, source: "Body checks", payload: { open: a.kind, ...(ctx.test ? { practice: true } : {}) } });
      publishItem(item, ctx.turn);
      if (ctx.test) return { shown: name, message: "This is a test turn: a practice card was shown and nothing is saved." };
      const where = client();
      const onPhone = a.kind === "skin"
        ? "The skin spot photos are open on his phone, waiting for him to choose the spot and take the photo. The app measures it and shows him the result beside his earlier photos; read_body_checks reads the figures afterwards. Say nothing about what any spot is or looks like."
        : `The ${name.toLowerCase()} is open on his phone, waiting for him to press Start. The app works it out and shows him the result; read_body_checks reads it afterwards.`;
      return where === "phone"
        ? { shown: name, where: "his phone", message: onPhone }
        : where === "desktop"
          ? { shown: name, where: "his desktop", message: `It is on his desktop as a note: body checks are taken on the phone. Tell him to open Health on his phone, then Checks, or to ask for it from the phone.` }
          : { shown: name, where: "not on a screen", message: "It is kept as a card but not open on a screen. Tell him to open Health on his phone, then Checks." };
    })),
    tool("read_body_checks", `Read his recent body checks and where his normal stands: the app's own figures and words for each check, numbers only. kind: one kind (${KIND_WORDS}), or all of them when left out. days: how far back, 14 when left out. The eye check's redness and yellowness indexes are only comparisons with his own earlier checks, never amounts to quote as a measure; a vision test score is logMAR at 40 cm (lower means smaller letters read). For skin, his photo sessions in those days (widths in mm, dates, his answers and the app's fixed words) and every spot he keeps an eye on with its last width and whether photos are due; never a photo or an outline. For face, the face check's figures (tension figures are the face tracker's scores x 100; left-right differences and eye openness are percentages of the distance between his eyes) and why a part was not read; never the photo. ${LIMITS} ${EYE_LIMITS} ${SKIN} ${FACE}`, { kind: KIND.optional(), days: z.number().int().min(1).max(90).optional() }, async a => safe(() => ({ ...readForBot(a.kind, a.days ?? 14), note: `${LIMITS} ${EYE_LIMITS} ${SKIN} ${FACE}` }))),
    tool("open_health", `Open Health when he asks for it on this turn. On his desktop it opens the Health space at a part: today (the day's summary), training (gym sessions, routines, programmes, exercises, calculators, import and export, settings), food (the day by meal, the week, his foods, his own targets), body (weight, the Watch's figures, body checks and skin spot photos) or progress (his lifts, sets per muscle, the weeks he trained, volume and weight). On his phone it opens the Health home (start or continue a workout with today's day from his routine, add or scan food, log weight, checks, last night from the Watch, progress), the workout page for training, or the Add food page for food. Say only what this tool reports happened. ${DAY_LIMITS}`, { part: HEALTH_PART.optional().describe("Which part: today when left out."), section: z.enum(["scans", "measurements"]).optional().describe("Within body: the body scans (his scans, bringing in a recording, scanning with the Tavi app, the set-up test) or the tape measurements.") }, async a => safe(() => {
      asked("Open Health");
      const part: HealthPart = a.section ? "body" : a.part ?? "today", title = a.section === "scans" ? "Health: Body scan" : a.section === "measurements" ? "Health: Measurements" : part === "today" ? "Health" : `Health: ${PART_NAMES[part]}`;
      if (ctx.test) ctx.turn.persist = false;
      const view = a.section === "scans" ? "scans" : a.section === "measurements" ? "measure" : part === "training" ? "workout" : part === "food" ? "food" : "home";
      const item = createItem(ctx.turn, { kind: "body", title, source: "Health", payload: { view, part, ...(ctx.test ? { practice: true } : {}) } });
      publishItem(item, ctx.turn);
      if (ctx.test) return { shown: title, message: "This is a test turn: a practice card was shown and nothing is saved." };
      const where = client();
      return where === "phone"
        ? { shown: title, where: "his phone", message: a.section === "scans" ? "The Body scan page is open on his phone." : a.section === "measurements" ? "The Measurements page is open on his phone." : part === "training" ? "The workout page is open on his phone." : part === "food" ? "The Add food page is open on his phone." : "The Health home is open on his phone." }
        : where === "desktop"
          ? { shown: title, where: "his desktop", message: `The Health space is open on his desktop at ${PART_NAMES[part]}${a.section === "scans" ? ", Body scan" : a.section === "measurements" ? ", Measurements" : ""}.` }
          : { shown: title, where: "not on a screen", message: "It is kept as a card but not open on a screen. Tell him to open Health from the menu on his phone, or from the sidebar's More on his PC." };
    })),
    tool("log_body_weight", `Save his body weight in kilograms when he tells you it on this turn ("I weighed 82.4 this morning"). day: another day, as 2026-12-07; today when left out. Returns the weighing and the app's own smoothed trend. Never estimate or round his figure differently, never judge it, never suggest a target. ${DAY_LIMITS}`, { kg: z.number().min(20).max(400).describe("His weight in kilograms, as he said it."), day: day.optional() }, async a => safe(() => {
      asked("Save a weight");
      const saved = addWeight(a.kg, a.day), screen = weightScreen(84);
      return { saved: { kg: saved.kg, day: saved.day }, trend_kg: screen.trend, words: screen.words, message: `Saved ${saved.kg} kg for ${saved.day}.` };
    })),
    tool("read_day", `Read his daily record, the one picture of a day across Health: one day's summary (today when left out), or the last few days up to that day (days, up to 14), newest first. "How am I going", "how did I sleep", "what did I lift last week", "how much protein today" are each answered from this. joined: the app's joined-up lines for the day (at most three, most important first: a short night or the run-down flag on a training day, protein after training against his own target, his weight trend beside what he logged eating, a Watch workout with nothing logged, a check coming due, on Mondays last week's sessions): say them as they are, first. Each part (watch, training, food, weight, checks) has the app's own fixed sentence, its figures by name and its lines (the training part's lines are each exercise's sets); the food part is the day's energy (Calories with kilojoules), protein and how much was rough estimates, with a line a meal (read_food reads more); the watch part is what his Watch recorded (sleep, resting pulse, which the Shortcut sends a day late and the part names as the day before's, the recovery measure (Watch), steps; read_watch reads more); the checks part gives the day's last morning check, alertness test, eye check (blinks a minute and blink length; never the whites' indexes) and vision test (each eye's logMAR score at 40 cm, lower means smaller letters read), a skin spot photographed that day as its width in mm, and whether a face check was taken (its words among the lines); due: every check coming due. Read-only. show: true also puts a compact card of that day in the conversation ("how am I going today?"), only when he asks on this turn. ${DAY_LIMITS} ${EYE_LIMITS} ${SKIN} ${FACE}`, { day: day.optional(), days: z.number().int().min(1).max(14).optional(), show: z.boolean().optional() }, async a => safe(() => {
      const out: Record<string, unknown> = { days: daySummaries(Math.min(14, a.days ?? 1), a.day).map(dayForBot), note: DAY_LIMITS };
      if (!a.show) return out;
      asked("Show the day");
      if (ctx.test) return { ...out, on_screen: "nothing", message: "This is a test turn: nothing was shown." };
      publishItem(createItem(ctx.turn, { kind: "body", title: a.day ? "Health: the day" : "Health: today", source: "Health", payload: { view: "today", ...(a.day ? { day: a.day } : {}) } }), ctx.turn);
      const where = client();
      return { ...out, on_screen: "the day's card", where: where === "phone" ? "his phone" : where === "desktop" ? "his desktop" : "kept as a card" };
    })),
  ], ["open_body_check", "read_body_checks", "open_health", "read_day"]);
}
/** The Health group's own server for the built-in engine: the body tools, the gym's (sessions, routines and progress),
 * the Watch's and the food log's. */
export const makeBodyServer = (ctx: TurnCtx) => createSdkMcpServer({ name: "body", version: "0.1.0", tools: [...bodyTools(ctx), ...trainingTools(ctx), ...progressTools(ctx), ...bodyWatchTools(ctx), ...eatingTools(ctx), ...bodyMeasureTools(ctx)] });
