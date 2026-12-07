// The food log's tools, in the Health group (body). Logging, saving a label or a meal, taking food back and setting his
// own targets save on his behalf, so only on a turn he asked for (never a background one); a test turn saves nothing
// (testSafe). Finding a food and reading his food log work on any turn and change nothing. Every figure is the app's,
// worked out in code from the food data, his labels or the stored entries; the only figures a bot may give are its own
// estimate for something nothing matches, which is kept as rough and marked "estimated by the bot".
import { tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { testSafe, type TurnCtx } from "../../brain/turn.js";
import { botGroups, getBot } from "../bots.js";
import { currentCard } from "../cards/index.js";
import { isDay } from "../../body/day.js";
import { localDay } from "../../time.js";
import { cal, CONFIDENCE_WORDS, MEALS, round } from "../../eating/figures.js";
import { findFood, shortName } from "../../eating/find.js";
import { deleteEntry, entriesFor, foodDay, foodWeek, keepScanned, repeatEntries, resolveItem, saveDrafts, saveLabel, saveMeal, undoFood, type Entry, type ItemIn, type Outcome } from "../../eating/log.js";
import { houseUse, useFromHouse, type HouseItem } from "../../eating/house.js";
import { lookupBarcode } from "../../eating/products.js";
import { proteinInfo, setTargets, targets, TARGET_KEYS } from "../../eating/targets.js";
import { REFERENCE_MISSING, referenceStatus } from "../../eating/reference.js";
import { CREDITS } from "../../eating/credits.js";
import { bodyGuard, DAY_LIMITS, reply } from "./body-guard.js";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(isDay, "Write the day as 2026-12-07.");
const meal = z.enum(MEALS);
const CONFIDENCE = `Each entry carries how sure its figures are: exact (${CONFIDENCE_WORDS.exact}), close (${CONFIDENCE_WORDS.close}), rough (${CONFIDENCE_WORDS.rough}). Say it plainly when it matters ("that one's a rough estimate").`;
const FOOD_LIMITS = `${DAY_LIMITS} Never push a calorie target or comment on whether he ate too much or too little; targets are only ever his own. When an answer carries food_data (or find_food a note), the Australian food data isn't on this PC: tell him plainly, with the command it gives; his own foods, labels and barcodes still work.`;
const per = z.object({
  kj: z.number().min(0).max(4000).optional().describe("Energy in kJ (Australian panels give kJ; read kJ, not Cal)."), kcal: z.number().min(0).max(1000).optional().describe("Only when the panel gives Calories and no kJ."),
  protein_g: z.number().min(0).max(100).optional(), fat_g: z.number().min(0).max(100).optional(), sat_fat_g: z.number().min(0).max(100).optional(),
  carb_g: z.number().min(0).max(100).optional(), sugars_g: z.number().min(0).max(100).optional(), fibre_g: z.number().min(0).max(100).optional(),
  sodium_mg: z.number().min(0).max(40000).optional(), alcohol_g: z.number().min(0).max(100).optional(),
}).strict();
const estimate = z.object({
  kj: z.number().min(0).max(40000), protein_g: z.number().min(0).max(500).optional(), fat_g: z.number().min(0).max(500).optional(), carb_g: z.number().min(0).max(1000).optional(),
  sugars_g: z.number().min(0).max(1000).optional(), fibre_g: z.number().min(0).max(200).optional(), alcohol_g: z.number().min(0).max(500).optional(), grams: z.number().min(1).max(5000).optional(),
}).strict().describe("Only for something nothing matches (find_food finds nothing): your own estimate of the whole portion. Kept as rough and marked as estimated by you.");
const item = z.object({
  words: z.string().trim().min(1).max(200).describe("One food in his words, with its amount if he said one: \"2 weetbix\", \"250 mL full cream milk\", \"a medium banana\"."),
  food_ref: z.string().max(40).optional().describe("A food_ref from find_food or from the choices this tool gave back, once he has chosen."),
  barcode: z.string().regex(/^\d{8,14}$/).optional().describe("A packet's barcode digits, when he gives them."),
  grams: z.number().min(0.1).max(5000).optional(), ml: z.number().min(0.1).max(5000).optional(),
  portion: z.string().trim().max(60).optional().describe("The amount when it is apart from the words: \"2 slices\", \"1 cup\", \"half a cup\"."),
  count: z.number().min(0.1).max(50).optional(),
  estimate: estimate.optional(),
}).strict();

const cal_ = (kj: number) => `${cal(kj).toLocaleString("en-AU")} Cal (${Math.round(kj).toLocaleString("en-AU")} kJ)`;
/** An entry as a bot reads it: its handle, what it was, the figures and how sure; never raw rows. */
export const brief = (e: Entry) => ({
  entry: e.id, what: e.words || shortName(e.name), food: e.name, meal: e.meal, day: e.local_day, amount: e.amount === null ? null : `${e.amount} ${e.unit === "ml" ? "mL" : "g"}`, portion: e.portion,
  energy: cal_(e.kj), protein_g: e.protein_g === null ? null : round(e.protein_g, 1), confidence: e.confidence, ...(e.estimated_by === "bot" ? { estimated_by_bot: true } : {}),
});
const notSaved = (o: Exclude<Outcome, { status: "ready" }>) => ({
  words: o.words, question: o.question,
  ...(o.status === "ask" ? { choices: o.candidates.map(c => ({ name: c.name, food_ref: c.ref, per_100: c.per_100.kj === null ? null : `${cal(c.per_100.kj)} Cal, protein ${c.per_100.protein_g ?? "?"} g per 100 ${c.basis === "ml" ? "mL" : "g"}` })) } : {}),
});

export function eatingTools(ctx: TurnCtx) {
  const { me, asked } = bodyGuard(ctx);
  /** body-guard's checks, for tools that wait (a barcode look-up): the job card, then the plain answer or the error. */
  const safe = async (fn: () => unknown) => {
    try {
      const bot = getBot(me()), groups = bot && botGroups(bot);
      if (!bot || (groups !== "all" && !groups?.includes("body"))) throw new Error("This job card does not grant the body checks.");
      return reply(await fn());
    } catch (error) { return reply({ error: error instanceof z.ZodError ? "Check the fields and try again." : (error as Error).message }, true); }
  };
  /** May this bot change the house food record too (its card grants the Home tools)? */
  const mayHome = () => { const bot = getBot(ctx.turn.bot ?? ctx.bot ?? ""); const s = bot && (currentCard(bot.id)?.servers ?? bot.servers); return !!bot && (s === "all" || !!s?.includes("home")); };
  const houseStep = (o: Extract<Outcome, { status: "ready" }>, saved: Entry[]) => {
    if (!o.house) return null;
    const h: HouseItem = o.house, e = saved[0];
    const use = houseUse(h.amount, { count: o.parsed.count, unit: o.parsed.unit, grams: e?.unit === "g" ? e.amount : null, ml: e?.unit === "ml" ? e.amount : null });
    if (use && mayHome()) { const r = useFromHouse(h, use); return { house_item: h.name, took_off: r.took, left: r.left, message: `Took ${r.took} off ${h.name} in the house record; ${r.left} left.` }; }
    return { house_item: h.name, amount_in_house: h.amount, message: `${h.name} is in the house food record (${h.amount}). It was not changed here: if he wants it taken off, change it with the Home tools (change_pantry, action use).` };
  };
  async function logAll(items: ItemIn[], o: { meal?: z.infer<typeof meal>; day?: string; snapped?: boolean; note?: string }) {
    const outs = await Promise.all(items.map(i => resolveItem(i, { how: o.snapped ? "snapped" : "said", snapped: o.snapped })));
    const saved: Entry[] = [], house: unknown[] = [];
    for (const out of outs) {
      if (out.status !== "ready") continue;
      keepScanned(out);
      const s = saveDrafts(out.drafts, { day: o.day, meal: o.meal, note: o.note });
      saved.push(...s);
      const h = houseStep(out, s); if (h) house.push(h);
    }
    const left = outs.filter((x): x is Exclude<Outcome, { status: "ready" }> => x.status !== "ready").map(notSaved);
    const dayNow = saved[0]?.local_day ?? o.day ?? localDay();
    const missing = left.length && !referenceStatus().ready ? { food_data: REFERENCE_MISSING } : {};
    return {
      saved: saved.map(brief), not_saved: left, ...(house.length ? { house } : {}), ...missing,
      day: foodDay(dayNow).words,
      message: left.length ? `${saved.length ? `Saved ${saved.length}. ` : "Nothing saved. "}${left.length === 1 ? "One item needs" : `${left.length} items need`} his answer: ask the question, then call again with only those, using the food_ref he chooses.` : `Saved ${saved.length}.`,
    };
  }
  return testSafe(ctx, [
    tool("log_food", `Log what he ate or drank when he tells you on this turn. Split his sentence into items, one food each, with its amount in his words ("2 weetbix", "250 mL full cream milk", "a medium banana", "a flat white"). Each is matched in code against his own foods, his recent entries and the Australian food data, and its amount turned into grams by the data's portion measures. An item that can't be matched with confidence is NOT saved: it comes back with a question and choices ("the tuna: in springwater or in oil?"): ask him, then call again with only that item and the chosen food_ref. An amount it can't work out comes back as a question too. Only for something nothing matches may you pass your own estimate (estimate), which is saved as rough and marked as estimated by you; never estimate a food that matched. "Same breakfast as yesterday" or "my usual lunch": use repeat, or his saved meal's name as an item. Water, coffee and drinks are logged the same way and counted (alcohol as standard drinks of 10 g). If a food is in the Home bot's house food record, it says what was done there. meal: guessed from the time when left out. day: another day, as 2026-12-07. ${CONFIDENCE} ${FOOD_LIMITS}`, {
      items: z.array(item).max(20).optional(), meal: meal.optional(), day: day.optional(),
      repeat: z.object({ day, meal: meal.optional() }).strict().optional().describe("Log again what he had that day (that meal only, when given), today or on day."),
    }, async a => safe(async () => {
      asked("Log food");
      if (a.repeat) {
        const copied = repeatEntries({ day: a.repeat.day, meal: a.repeat.meal }, { day: a.day, meal: a.meal });
        return { saved: copied.map(brief), not_saved: [], day: foodDay(copied[0].local_day).words, message: `Logged the same again: ${copied.length} ${copied.length === 1 ? "item" : "items"}.` };
      }
      if (!a.items?.length) throw new Error("Give the items he ate, or repeat.");
      return logAll(a.items, { meal: a.meal, day: a.day });
    })),
    tool("log_meal_estimate", `Log a meal from a photo he sent on this turn. Describe the items and amounts in words yourself ("chicken breast about 150 g", "rice about 1.5 cups", "broccoli about a cup") and pass them as items: each is matched to real food figures wherever one fits, so only what nothing matches uses your own estimate. A photo alone runs low, by about 30% on energy and worst for big or protein-heavy meals; with his words about what and how much it is about 14% out. So when one answer would change the total a lot, ask him one question about amounts first ("about how much rice?"). Amounts read from the photo are kept as rough; set amount_said on an item whose amount he told you. description: one line of what the photo shows. ${CONFIDENCE} ${FOOD_LIMITS}`, {
      description: z.string().trim().min(1).max(300), items: z.array(item.extend({ amount_said: z.boolean().optional().describe("True when he said this amount himself.") })).min(1).max(20),
      meal: meal.optional(), day: day.optional(),
    }, async a => safe(async () => {
      asked("Log a meal");
      return logAll(a.items, { meal: a.meal, day: a.day, snapped: true, note: a.description });
    })),
    tool("save_food_label", `Save a packet's nutrition panel among his foods when he sends a photo of it on this turn (or the scan page sent it because the barcode wasn't found). Read the panel yourself and pass its figures exactly as printed: per_100g (per 100 mL for a drink: set basis ml), the serve size in g or mL, per_serve if the panel has that column, and the barcode digits if you can see them. The figures are checked in code before anything is kept (energy against protein, fat, carbohydrate, fibre and alcohol; per-serve against per-100; sugars within carbohydrate; saturated fat within fat). When they don't add up nothing is saved and the problems come back: read the panel again, or ask him to send a clearer photo. Never adjust a figure to make it pass. After saving, log what he had with log_food (its food_ref). ${FOOD_LIMITS}`, {
      name: z.string().trim().min(1).max(120), brand: z.string().trim().max(80).optional(), barcode: z.string().regex(/^\d{8,14}$/).optional(), basis: z.enum(["g", "ml"]).optional(),
      serve_g: z.number().min(1).max(5000).optional().describe("The serving size printed on the panel, in g (or mL)."), serve_name: z.string().trim().max(60).optional().describe("What a serve is: bar, can, slice, 30 g."),
      per_100g: per, per_serve: per.optional(),
    }, async a => safe(() => {
      asked("Save a label");
      const r = saveLabel({ name: a.name, brand: a.brand, barcode: a.barcode, basis: a.basis, serve_g: a.serve_g, serve_name: a.serve_name, per_100g: a.per_100g, per_serve: a.per_serve });
      if (!r.saved) return { saved: false, problems: r.problems, message: "Nothing saved: the panel's figures don't add up. Read them again from the photo, or ask him for a clearer one." };
      return { saved: true, food: r.food.name, food_ref: r.food.id, per_100: `${cal(r.food.kj ?? 0)} Cal, protein ${r.food.protein_g} g`, serve: r.food.serve_g ? `${r.food.serve_g} ${r.food.basis === "ml" ? "mL" : "g"}` : null,
        ...(r.house ? { house_item: r.house.name, house_note: "Linked to the same thing in the house food record." } : {}), notes: r.notes,
        message: "Saved among his foods. Now log what he had with log_food, using this food_ref and the amount he says." };
    })),
    tool("save_meal", `Save some entries as one of his meals when he asks on this turn ("save that as my usual breakfast"), so "my usual breakfast" logs them all again. from: the entry handles (from log_food or read_food), or a day and meal. ${FOOD_LIMITS}`, {
      name: z.string().trim().min(1).max(80), entries: z.array(z.string().regex(/^eat_[a-f0-9]{16}$/)).max(30).optional(), day: day.optional(), meal: meal.optional(),
    }, async a => safe(() => {
      asked("Save a meal");
      const ids = a.entries?.length ? a.entries : a.day ? entriesFor(a.day).filter(e => !a.meal || e.meal === a.meal).map(e => e.id) : [];
      if (!ids.length) throw new Error("Choose the entries, or a day and meal, that make the meal.");
      const r = saveMeal(a.name, ids);
      return { saved: r.food.name, items: ids.length, energy: cal_(r.food.kj ?? 0), replaced: r.replaced, message: `Saved "${r.food.name}". Saying it logs those ${ids.length} again.` };
    })),
    tool("undo_food", `Take back a food entry when he asks on this turn ("scrap that", "I didn't have the banana"): entry is its handle from log_food or read_food, or "last" for everything logged in the last go. ${FOOD_LIMITS}`, {
      entry: z.string().regex(/^(last|eat_[a-f0-9]{16})$/),
    }, async a => safe(() => {
      asked("Take food back");
      const gone = a.entry === "last" ? undoFood("last") : [deleteEntry(a.entry)];
      return { removed: gone.map(e => e.words || shortName(e.name)), day: foodDay(gone[0].local_day).words, message: `Took back ${gone.length} ${gone.length === 1 ? "entry" : "entries"}.` };
    })),
    tool("set_food_targets", `Set, change or clear his own daily food targets when he asks on this turn. None are set unless he sets them; never suggest one. energy_cal (or energy_kj), protein_g (with protein_low_g for a range), fibre_g and the others as he says them; clear: the ones to remove. If he gives his body weight and asks what protein makes sense, pass body_kg alone: it returns the general figure often given for active adults (1.2 to 2.0 g a kg) and saves nothing; then set it only if he says to. ${FOOD_LIMITS}`, {
      energy_cal: z.number().min(500).max(10000).optional(), energy_kj: z.number().min(2000).max(40000).optional(), protein_g: z.number().min(1).max(600).optional(), protein_low_g: z.number().min(1).max(600).optional(),
      fat_g: z.number().min(1).max(500).optional(), carb_g: z.number().min(1).max(1500).optional(), fibre_g: z.number().min(1).max(200).optional(), sugars_g: z.number().min(1).max(800).optional(),
      sodium_mg: z.number().min(1).max(20000).optional(), water_ml: z.number().min(1).max(10000).optional(), std_drinks: z.number().min(0.5).max(30).optional(),
      clear: z.array(z.enum(TARGET_KEYS)).max(10).optional(), body_kg: z.number().min(20).max(400).optional(),
    }, async a => safe(() => {
      asked("Set food targets");
      const { body_kg, ...rest } = a;
      const info = body_kg !== undefined ? proteinInfo(body_kg) : null;
      const anything = Object.values(rest).some(v => v !== undefined);
      if (!anything) return { saved: false, info: info?.words ?? null, targets: targets(), message: info ? "General information only; nothing was set." : "Nothing to set." };
      const list = setTargets(rest);
      return { saved: true, targets: list, today: foodDay(localDay()).words, ...(info ? { info: info.words } : {}) };
    })),
    tool("find_food", `Find a food in his foods and the Australian food data from his words, to check which he means or what a food holds per 100 g, before logging. A barcode's digits look the product up (his foods, then Open Food Facts). certain: one fits clearly; otherwise ask him which. Read-only. ${FOOD_LIMITS}`, {
      words: z.string().trim().min(1).max(200),
    }, async a => safe(async () => {
      const ref = referenceStatus();
      if (/^\d{8,14}$/.test(a.words.replace(/\s/g, ""))) {
        const r = await lookupBarcode(a.words);
        return r.found ? { found: true, product: r.product.name, brand: r.product.brand, food_ref: r.food, barcode: r.product.barcode, per_100: r.product.per100, serve_g: r.product.serve_g, from: r.from, credit: r.credit,
          message: r.food ? "One of his foods." : "Not yet among his foods: logging it with this barcode keeps it." } : { found: false, message: r.words };
      }
      const f = findFood(a.words);
      const one = (c: NonNullable<typeof f.best>) => ({ name: c.brand ? `${c.name} (${c.brand})` : c.name, food_ref: c.ref, his: c.kind !== "reference", per_100: { kj: c.per100.kj, cal: c.per100.kj === null ? null : cal(c.per100.kj), protein_g: c.per100.protein_g, fat_g: c.per100.fat_g, carb_g: c.per100.carb_g },
        basis: c.basis, portions: c.measures.slice(0, 6).map(m => `${[m.unit, m.size].filter(Boolean).join(", ")}: ${round(m.grams, 1)} g`), serve: c.serve_g ? `${c.serve_g} ${c.basis === "ml" ? "mL" : "g"}` : null });
      return { certain: f.certain, best: f.best && one(f.best), others: f.others.map(one), ...(ref.ready ? { credit: CREDITS.fsanz.short } : { note: ref.words }) };
    })),
    tool("read_food", `Read his food log: one day's entries (today when left out) with each one's figures and confidence, the day's totals, how much of it is rough, the counters and his own targets if any; or the last few days' totals (days, up to 14). Read-only. ${CONFIDENCE} ${FOOD_LIMITS}`, {
      day: day.optional(), days: z.number().int().min(1).max(14).optional(),
    }, async a => safe(() => {
      const d = a.day ?? localDay(), screen = foodDay(d);
      const t = screen.totals;
      return {
        day: d, words: screen.words, entries: screen.entries.map(brief),
        totals: { energy: cal_(t.kj), protein_g: t.protein_g, fat_g: t.fat_g, carb_g: t.carb_g, fibre_g: t.fibre_g, sugars_g: t.sugars_g, sodium_mg: t.sodium_mg, rough_share: t.rough_share, water_ml: t.water_ml, coffees: t.coffees, standard_drinks: t.std_drinks },
        ...(a.days && a.days > 1 ? { days: foodWeek(d, a.days).reverse().map(x => ({ day: x.day, energy: x.entries ? cal_(x.kj) : null, protein_g: x.protein_g, rough_share: x.rough_share, entries: x.entries })) } : {}),
        targets: targets(), note: FOOD_LIMITS,
      };
    })),
  ], ["find_food", "read_food"]);
}
