// The phone's Add food page: full screen, one thumb. A search box; with nothing typed, what he has had lately (one tap
// has it again), his saved meals and a glass of water; a food chosen opens its portions (the food data's own measures,
// his label's serve, or grams typed) with a stepper and the meal, then Save. Today's entries by meal below, each with
// how sure its figures are and a Remove. Every figure is worked out on the PC; the line under the portion is the same
// sum shown before saving.
import "./food.css";
import { body, Offline } from "../training/api";
import { energy, MEAL_NAMES, cal, type Choose, type Entry, type FoodLine, type FoodScreen, type Meal } from "./types";

export type AddOptions = { practice?: boolean; onClose?: () => void };
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text: string, cls = "", label?: string) => { const b = el("button", text, cls); b.type = "button"; if (label) b.setAttribute("aria-label", label); return b; };
const MEALS: Meal[] = ["breakfast", "lunch", "dinner", "snack"];
export const CONF_WORD = { exact: "exact", close: "close", rough: "rough" } as const;
const shown = (e: Pick<Entry, "words" | "name">) => e.words || e.name.split(",").slice(0, 2).join(",");

export function mealPicker(value: Meal) {
  const s = el("select", "", "fd-meal-pick"); s.setAttribute("aria-label", "Meal");
  for (const m of MEALS) s.append(new Option(MEAL_NAMES[m] === "Snacks" ? "Snack" : MEAL_NAMES[m], m));
  s.value = value;
  return s;
}
/** Today's entries by meal, each with Remove (asked once). */
export function dayList(screen: FoodScreen, o: { practice?: boolean; remove: (e: Entry) => void }) {
  const box = el("section", "", "fd-today"); box.setAttribute("aria-label", "Today's food");
  box.append(el("h2", screen.today ? "Today" : "That day", "fd-h"), el("p", screen.words, "fd-day"));
  for (const m of screen.meals) {
    const card = el("section", "", "fd-meal"); card.setAttribute("aria-label", MEAL_NAMES[m.meal]);
    const head = el("h2"); head.append(el("span", MEAL_NAMES[m.meal]), el("span", `${cal(m.kj).toLocaleString("en-AU")} Cal`, "fd-row-cal"));
    card.append(head);
    for (const e of m.entries) {
      const row = el("div", "", "fd-entry"); row.dataset.entry = e.id;
      const words = el("div", "", "fd-row-words"); words.append(el("b", shown(e)), el("small", [e.portion, `${cal(e.kj).toLocaleString("en-AU")} Cal`, e.protein_g !== null ? `protein ${Math.round(e.protein_g)} g` : ""].filter(Boolean).join(" · ")));
      const conf = el("span", CONF_WORD[e.confidence], "fd-conf"); conf.dataset.c = e.confidence; conf.title = e.estimated_by === "bot" ? "Estimated by your bot" : `Figures are ${e.confidence}`;
      const remove = button("Remove", "fd-remove", `Remove ${shown(e)}`); remove.disabled = !!o.practice;
      remove.onclick = () => {
        if (row.querySelector(".fd-ask")) return;
        const ask = el("div", "", "fd-ask"), keep = button("Keep it"), yes = button("Remove it", "fd-danger");
        ask.append(el("span", `Remove ${shown(e)}?`), keep, yes); row.append(ask); keep.focus();
        keep.onclick = () => ask.remove(); yes.onclick = () => { yes.disabled = true; o.remove(e); };
      };
      row.append(words, conf, remove);
      card.append(row);
    }
    box.append(card);
  }
  return box;
}

/** "1 biscuit (17 g)" had twice is "2 biscuits (34 g)". */
export function portionWords(label: string, count: number, total: number, unit: string) {
  if (count === 1) return label;
  const base = label.replace(/^1 /, "").replace(/\s*\([^)]*\)$/, ""), [first, ...rest] = base.split(/(?=[ ,])/);
  const many = count > 1 ? (/[^aeiou]y$/.test(first) ? `${first.slice(0, -1)}ies` : /(s|sh|ch|x)$/.test(first) ? `${first}es` : `${first}s`) : first;
  return `${Math.round(count * 100) / 100} ${many}${rest.join("")} (${Math.round(total * 10) / 10} ${unit})`;
}
/** The portion chooser for one food: portions as chips, a count stepper, grams typed, the meal, Save. */
export function chooser(food: Choose, o: { meal: Meal; practice?: boolean; save: (amount: number, portion: string, meal: Meal) => Promise<void>; cancel: () => void; credit?: string | null }) {
  const sheet = el("section", "", "fd-sheet"); sheet.setAttribute("aria-label", food.short);
  sheet.append(el("h2", food.brand ? `${food.name} (${food.brand})` : food.name));
  const per = food.per100;
  if (food.basis !== "meal") sheet.append(el("p", `Per 100 ${food.unit}: ${energy(per.kj ?? 0)}, protein ${per.protein_g ?? "?"} g`, "fd-small"));
  const meal = mealPicker(o.meal);
  const figures = el("p", "", "fd-figures"); figures.setAttribute("role", "status");
  let pick: { label: string; amount: number } | null = food.portions[0] ?? null, grams = food.basis === "meal" ? 1 : pick ? pick.amount : 100;
  let count = food.basis === "meal" || pick ? 1 : grams;
  const chips = el("div", "", "fd-chips");
  const input = el("input"); input.inputMode = "decimal"; input.setAttribute("aria-label", food.basis === "meal" ? "How many" : `Amount in ${food.unit}`);
  const countIn = el("input"); countIn.inputMode = "decimal"; countIn.setAttribute("aria-label", "How many");
  const paint = () => {
    for (const c of chips.querySelectorAll<HTMLButtonElement>("button")) c.setAttribute("aria-pressed", String(c.dataset.label === pick?.label));
    input.value = String(Math.round(grams * 10) / 10); countIn.value = String(count);
    if (food.basis === "meal") { figures.textContent = `${count} × ${food.short}`; return; }
    const k = grams / 100;
    figures.textContent = `${energy(Math.round((per.kj ?? 0) * k))}, protein ${Math.round((per.protein_g ?? 0) * k * 10) / 10} g`;
  };
  if (food.basis !== "meal") {
    for (const p of food.portions) {
      const c = button(p.label, "fd-chip"); c.dataset.label = p.label;
      c.onclick = () => { pick = p; count = 1; grams = p.amount; paint(); };
      chips.append(c);
    }
    const g = button(`Grams`, "fd-chip"); g.dataset.label = "grams";
    g.onclick = () => { pick = { label: "grams", amount: 1 }; count = grams; paint(); input.focus(); };
    chips.append(g);
    sheet.append(chips);
  }
  const step = el("div", "", "fd-step");
  const minus = button("−", "", "Fewer"), plus = button("+", "", "More");
  const by = () => pick && pick.label !== "grams" ? 0.5 : food.basis === "meal" ? 1 : 10;
  minus.onclick = () => { count = Math.max(by(), Math.round((count - by()) * 10) / 10); grams = pick && pick.label !== "grams" ? pick.amount * count : food.basis === "meal" ? count : count; paint(); };
  plus.onclick = () => { count = Math.round((count + by()) * 10) / 10; grams = pick && pick.label !== "grams" ? pick.amount * count : count; paint(); };
  countIn.onchange = () => { const v = Number(countIn.value.replace(",", ".")); if (!(v > 0 && v <= 5000)) { paint(); return; } count = v; grams = pick && pick.label !== "grams" ? pick.amount * v : v; paint(); };
  step.append(minus, countIn, plus);
  sheet.append(step);
  if (food.basis !== "meal") {
    const gl = el("label", "", "fd-grams"); gl.append(input, el("span", food.unit === "mL" ? "mL in all" : "g in all"));
    input.onchange = () => { const v = Number(input.value.replace(",", ".")); if (!(v > 0 && v <= 5000)) { paint(); return; } pick = null; grams = v; count = v; paint(); };
    sheet.append(gl);
  }
  const mealRow = el("label", "", "fd-grams"); mealRow.append(el("span", "Meal"), meal);
  sheet.append(figures, mealRow);
  const actions = el("div", "", "fd-actions"), cancel = button("Cancel"), save = button("Save", "fd-main");
  save.disabled = !!o.practice;
  cancel.onclick = o.cancel;
  save.onclick = async () => {
    save.disabled = true;
    const label = food.basis === "meal" ? `${count} × meal` : pick && pick.label !== "grams" ? portionWords(pick.label, count, grams, food.unit) : `${Math.round(grams * 10) / 10} ${food.unit}`;
    try { await o.save(food.basis === "meal" ? count : Math.round(grams * 10) / 10, label.trim(), meal.value as Meal); }
    finally { save.disabled = !!o.practice; }
  };
  actions.append(cancel, save);
  sheet.append(actions);
  if (o.credit) sheet.append(el("p", o.credit, "fd-credit"));
  paint();
  return sheet;
}

/** Open the Add food page over everything (one at a time). */
export function openAddFood(o: AddOptions = {}) {
  if (document.querySelector(".fd")) return () => undefined;
  const root = el("div", "", "fd fd-add");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Add food");
  const top = el("header", "", "fd-top"), back = button("Back", "fd-back");
  top.append(back, el("h1", "Add food"));
  const error = el("p", "", "fd-error"); error.setAttribute("role", "alert");
  const list = el("main", "", "fd-list");
  root.append(top, error, list);
  document.body.append(root);
  let closed = false, screen: FoodScreen | null = null, meal: Meal = "snack", ticket = 0, wait = 0, choosing = false;
  const fail = (e: unknown) => { error.textContent = e instanceof Offline ? "Can't reach the PC. Check the connection and try again." : (e as Error).message; };
  const close = () => { if (closed) return; closed = true; removeEventListener("tavi:body", onChanged); document.removeEventListener("keydown", onKey); root.remove(); o.onClose?.(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { if (choosing) { choosing = false; draw(); } else close(); } };
  document.addEventListener("keydown", onKey);
  back.onclick = close;
  const onChanged = (e: Event) => { const parts = (e as CustomEvent<string[]>).detail; if (!choosing && (!parts || parts.includes("food"))) void load(); };
  addEventListener("tavi:body", onChanged);

  const search = el("input", "", "fd-search"); search.type = "search"; search.placeholder = "Search: weetbix, milk, banana…"; search.setAttribute("aria-label", "Search foods");
  const results = el("ul", "", "fd-rows"); results.setAttribute("aria-label", "Foods found");
  const lower = el("div");
  search.oninput = () => { clearTimeout(wait); wait = window.setTimeout(() => void find(), 200); };

  async function load() {
    try { screen = await body<FoodScreen>("/food"); if (closed) return; error.textContent = ""; if (!choosing) { meal = screen.meal_now; draw(); } }
    catch (e) { fail(e); }
  }
  function row(title: string, sub: string, right: string, label: string, run: () => void) {
    const li = el("li"), b = button("", "fd-row"); b.setAttribute("aria-label", label);
    const w = el("span", "", "fd-row-words"); w.append(el("b", title), el("small", sub));
    b.append(w, el("span", right, "fd-row-cal")); b.onclick = run; b.disabled = !!o.practice && !/^Choose/.test(label);
    li.append(b); return li;
  }
  function draw() {
    if (!screen || closed) return;
    list.replaceChildren(search);
    if (o.practice) list.append(el("p", "This came from a test turn. Nothing can be saved from it.", "fd-small"));
    if (!screen.reference.ready) { const p = el("p", screen.reference.words, "fd-small fd-missing"); p.setAttribute("role", "note"); list.append(p); }
    if (search.value.trim()) { list.append(results); }
    else {
      const quick = el("div", "", "fd-quick");
      const water = button("+ Glass of water", "", "Add a glass of water"); water.disabled = !!o.practice;
      water.onclick = () => void save({ ref: "basic:water", amount: 250, portion: "1 glass (250 mL)", meal, how: "typed" });
      // his usual coffee again in one tap (a flat white the first time); the day counts coffees and standard drinks
      const coffees = screen.totals.coffees, coffee = button(coffees ? `+ Coffee (${coffees} today)` : "+ Coffee", "", "Add a coffee"); coffee.disabled = !!o.practice;
      coffee.onclick = () => void post("/food/coffee", { meal });
      quick.append(water, coffee); list.append(quick);
      if (screen.usual.some(u => u.kind === "meal")) {
        list.append(el("h2", "Your meals", "fd-h"));
        const ul = el("ul", "", "fd-rows");
        for (const u of screen.usual.filter(x => x.kind === "meal")) ul.append(row(u.name, "Saved meal", "", `Have ${u.name}`, () => void save({ ref: u.ref, amount: 1, portion: "", meal, how: "typed" })));
        list.append(ul);
      }
      if (screen.recent.length) {
        list.append(el("h2", "Again", "fd-h"));
        const ul = el("ul", "", "fd-rows");
        for (const e of screen.recent.slice(0, 8)) ul.append(row(shown(e), e.portion || e.name, `${cal(e.kj).toLocaleString("en-AU")} Cal`, `Again: ${shown(e)}`, () => void again(e)));
        list.append(ul);
      }
    }
    list.append(lower);
    lower.replaceChildren(dayList(screen, { practice: o.practice, remove: e => void remove(e) }), el("p", screen.credits.fsanz.short + ". " + screen.credits.off.short + ".", "fd-credit"));
  }
  async function find() {
    const mine = ++ticket, q = search.value.trim();
    if (!q) { draw(); return; }
    if (!results.isConnected) draw();
    try {
      const { foods } = await body<{ foods: FoodLine[] }>(`/food/find?q=${encodeURIComponent(q)}`);
      if (mine !== ticket || closed) return;
      results.replaceChildren(...foods.map(f => row(f.brand ? `${f.short} (${f.brand})` : f.short, f.kind === "reference" ? f.name : f.kind === "basic" ? "Water" : "Your food", f.basis === "meal" ? "meal" : `${cal(f.per100.kj ?? 0)} Cal /100 ${f.basis === "ml" ? "mL" : "g"}`, `Choose ${f.short}`, () => void choose(f.ref))));
      if (!foods.length) results.append(el("li", "Nothing matches. Try other words, or tell your bot what you had.", "fd-small"));
    } catch (e) { if (mine === ticket) fail(e); }
  }
  async function choose(ref: string) {
    let food: Choose;
    try { food = await body<Choose>(`/food/portions?ref=${encodeURIComponent(ref)}`); } catch (e) { fail(e); return; }
    choosing = true;
    list.replaceChildren(chooser(food, { meal, practice: o.practice, credit: food.kind === "reference" ? screen?.credits.fsanz.short : null,
      cancel: () => { choosing = false; draw(); search.focus(); },
      save: async (amount, portion, m) => { await save({ ref, amount, portion, meal: m, how: "typed" }); } }));
    list.querySelector<HTMLButtonElement>(".fd-main")?.focus();
  }
  const save = (d: { ref: string; amount: number; portion: string; meal: Meal; how: string }) => post("/food/entries", d);
  async function post(route: string, d: Record<string, unknown>) {
    try {
      const r = await body<{ saved: Entry[]; screen: FoodScreen }>(route, "POST", d);
      screen = r.screen; choosing = false; search.value = ""; error.textContent = ""; draw();
      const said = el("p", `Saved ${r.saved.map(shown).join(", ")}: ${energy(r.saved.reduce((n, e) => n + e.kj, 0))}.`, "fd-small fd-saved"); said.setAttribute("role", "status");
      list.insertBefore(said, list.children[1] ?? null);
    } catch (e) { fail(e); }
  }
  async function again(e: Entry) {
    try { const r = await body<{ saved: Entry[]; screen: FoodScreen }>("/food/repeat", "POST", { entry: e.id, meal }); screen = r.screen; draw(); }
    catch (err) { fail(err); }
  }
  async function remove(e: Entry) {
    try { const r = await body<{ screen: FoodScreen }>(`/food/entries/${e.id}`, "DELETE"); screen = r.screen; draw(); }
    catch (err) { fail(err); }
  }
  list.append(el("p", "Opening your food…", "fd-small"));
  void load().then(() => search.focus());
  return close;
}
