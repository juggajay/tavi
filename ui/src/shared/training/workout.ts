// The phone's workout page: full screen, for one thumb and sweaty hands. The session clock and Finish at the top; a card
// for each exercise with last time's figures and its sets as rows (weight and reps steppers that repeat when held, the
// number typed when tapped, a big Done tick); Same as last and Add set; Add exercise from the library; a rest ring that
// starts when a set is ticked and keeps time by the clock, even with the page put away. Each change is sent as it
// happens and tried again if the connection drops; "Not saved yet" shows until the PC has it. Every figure (bests, the
// day's line) is worked out on the PC.
// With a routine (track E): the start screen says today's day ("Today: Push (day 2 of 3)") with its exercises, or
// another day, or a free workout; each card shows its target ("3 x 8-12 · rest 2:00") and the rule's sentence, warm-up
// rows, a "+" on the as-many-as-you-can set, and for a barbell the plates for each side under the weight; supersets are
// drawn as a pair and the rest starts after the last of the pair; More offers Swap for today (the same main muscle); and
// Finish lists what changes next time. All of it worked out on the PC, the plates by the same code (src/training/plates.ts).
import "./workout.css";
import { body, Offline, Outbox } from "./api";
import type { Best, ExerciseLine, History, Overview, SessionExercise, SessionView, SetRow, Settings, TodaySummary } from "./types";
import { loadBar } from "../../../../src/training/plates";
import { loadWords } from "../../../../src/training/words";

export type WorkoutOptions = { session?: string; added?: string[]; start?: boolean; practice?: boolean; onClose?: () => void };
const EQUIPMENT = ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "ez bar", "medicine ball", "exercise ball", "other"];
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", cls = "") => { const n = document.createElement(tag); n.textContent = text; if (cls) n.className = cls; return n; };
const button = (text: string, cls = "", label?: string) => { const b = el("button", text, cls); b.type = "button"; if (label) b.setAttribute("aria-label", label); return b; };
const num = (n: number | null) => n === null ? "" : String(Math.round(n * 100) / 100);
const clockText = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(x).padStart(2, "0")}`; };
const RING = 2 * Math.PI * 44;
// The page closed while "Not saved yet" showed: only how many changes didn't go is noted (never the changes: nothing of
// the workout is kept on the phone), so the page says so plainly when it opens again over what the PC has.
const UNSENT = "tavi-workout-unsent";
const noteUnsent = (session: string, n: number) => { try { localStorage.setItem(UNSENT, JSON.stringify({ session, n })); } catch { /* only a courtesy */ } };
const clearUnsent = () => { try { localStorage.removeItem(UNSENT); } catch { /* nothing to clear */ } };
/** A closed page's changes still trying to reach the PC (while the app stays open); dropped if the page opens again. */
let left: Outbox | null = null;
function takeUnsent(session: string): number {
  try { const v = JSON.parse(localStorage.getItem(UNSENT) ?? "null") as { session?: string; n?: number } | null; localStorage.removeItem(UNSENT); return v?.session === session && (v.n ?? 0) > 0 ? v.n! : 0; }
  catch { return 0; }
}
export const unsentWords = (n: number) => `${n === 1 ? "One change" : `${n} changes`} made before the page closed didn't reach the PC. What shows now is what the PC has: check the sets.`;

/** Open the workout page over everything (one at a time). */
export function openWorkout(o: WorkoutOptions = {}) {
  if (document.querySelector(".wk")) return;
  const root = el("div", "", "wk");
  root.setAttribute("role", "dialog"); root.setAttribute("aria-modal", "true"); root.setAttribute("aria-label", "Workout");
  root.innerHTML = `<header class="wk-top"><button type="button" class="wk-back">Back</button><span class="wk-clock" role="timer" aria-label="Workout time">0:00</span><span class="wk-unsaved" role="status" hidden>Not saved yet</span><button type="button" class="wk-finish">Finish</button></header>
    <p class="wk-error" role="alert"></p><div class="wk-undo" hidden></div><main class="wk-list"></main>
    <div class="wk-rest" hidden><svg viewBox="0 0 100 100" aria-hidden="true"><circle class="wk-ring-back" cx="50" cy="50" r="44"/><circle class="wk-ring" cx="50" cy="50" r="44"/></svg><div class="wk-rest-text"><b class="wk-rest-time" role="timer" aria-label="Rest left">2:00</b><span class="wk-rest-label">Rest</span></div><button type="button" class="wk-rest-more">+30 s</button><button type="button" class="wk-rest-skip">Skip</button></div>`;
  document.body.append(root);
  const $ = <T extends Element>(q: string) => root.querySelector<T>(q)!;
  const list = $<HTMLElement>(".wk-list"), error = $<HTMLElement>(".wk-error"), unsaved = $<HTMLElement>(".wk-unsaved"), clock = $<HTMLElement>(".wk-clock");
  const finishButton = $<HTMLButtonElement>(".wk-finish"), undoBar = $<HTMLElement>(".wk-undo");
  let view: SessionView | null = null, settings: Settings = { rest_seconds: 120, bar_kg: 20, plates: [25, 20, 15, 10, 5, 2.5, 1.25], step_kg: 2.5, plate_counts: {}, exercise_steps: {} };
  let overview: Overview | null = null, closed = false, changes = 0, tmp = 0, clockTimer = 0, restTimer = 0, restEnd = 0, restTotal = 0, buzzed = false;
  const realIds = new Map<string, string>(), real = (id: string) => realIds.get(id) ?? id;
  const bests = new Map<string, string>();
  // The page opens again while a closed one's changes still wait: those are dropped, and the page says so (below).
  if (left) { left.drop(); left = null; }
  const outbox: Outbox = new Outbox((pending, waiting) => {
    unsaved.hidden = !waiting; root.dataset.saving = pending ? "1" : "0";
    if (!pending && closed) { if (left === outbox) { clearUnsent(); left = null; } outbox.close(); } // all reached the PC after all
    if (!pending) void refresh();
  });
  const fail = (e: unknown) => { error.textContent = e instanceof Offline ? "Can't reach the PC. Check the connection and try again." : (e as Error).message; };

  /** Changes still waiting (sent or held a moment) when the page goes: noted by count only. */
  const unsentNow = () => { const n = outbox.size + patches.size; if (n && view) noteUnsent(view.session.id, n); else if (!n) clearUnsent(); };
  const onHide = () => unsentNow();
  addEventListener("pagehide", onHide);
  function close() {
    if (closed) return;
    closed = true; clearInterval(clockTimer); clearInterval(restTimer);
    // Figures held a moment go now; anything not yet on the PC keeps trying while the app is open, and is noted in case
    // the app closes first (the page says so when it opens again).
    for (const [id, p] of patches) { clearTimeout(p.timer); patches.delete(id); outbox.push({ run: () => body(`/training/sets/${real(id)}`, "PATCH", p.fields) }); }
    unsentNow();
    if (outbox.pending) left = outbox; else outbox.close();
    removeEventListener("tavi:body", onChanged); removeEventListener("pagehide", onHide); document.removeEventListener("keydown", onKey);
    root.remove(); o.onClose?.();
  }
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !root.querySelector(".wk-sheet")) close(); };
  document.addEventListener("keydown", onKey);
  $<HTMLButtonElement>(".wk-back").onclick = close;

  /* ---------- reading the workout ---------- */
  async function refresh() {
    if (!view || closed) return;
    const mark = changes;
    try {
      const fresh = await body<SessionView>(`/training/sessions/${view.session.id}`);
      if (closed || mark !== changes || outbox.pending || root.contains(document.activeElement) && document.activeElement?.matches("input, textarea")) return;
      view = fresh; draw();
    } catch { /* the next change or message reads it again */ }
  }
  const onChanged = (e: Event) => { const parts = (e as CustomEvent<string[]>).detail; if (!parts || parts.includes("training")) void refresh(); };
  addEventListener("tavi:body", onChanged);

  /* ---------- sending changes ---------- */
  const touched = () => { changes++; };
  const patches = new Map<string, { fields: Partial<SetRow> & { done?: boolean }; timer: number }>();
  /** Figures typed or stepped wait a moment so a held stepper sends once; a tick goes at once with them. */
  function patchSet(id: string, fields: Partial<SetRow> & { done?: boolean }, now = false) {
    touched();
    const p = patches.get(id) ?? { fields: {}, timer: 0 };
    Object.assign(p.fields, fields); clearTimeout(p.timer); patches.set(id, p);
    const send = () => {
      patches.delete(id);
      const data: Record<string, unknown> = {};
      for (const k of ["kg", "reps", "kind", "done"] as const) if (k in p.fields) data[k] = p.fields[k];
      outbox.push({ run: () => body<{ bests: Best[] }>(`/training/sets/${real(id)}`, "PATCH", data), done: v => showBests(id, (v as { bests: Best[] }).bests), failed: fail });
    };
    if (now) send(); else p.timer = window.setTimeout(send, 400);
  }
  function showBests(setId: string, found: Best[]) {
    const s = view?.exercises.flatMap(e => e.sets).find(x => x.id === setId || real(x.id) === real(setId));
    if (!s || !found.length) return;
    bests.set(s.exercise, found[0].words);
    const line = root.querySelector<HTMLElement>(`.wk-card[data-exercise="${s.exercise}"] .wk-best`);
    if (line) { line.textContent = found[0].words; line.hidden = false; }
  }

  /* ---------- the page ---------- */
  function draw() {
    if (!view) return;
    const top = list.scrollTop;
    list.replaceChildren();
    if (o.practice) list.append(el("p", "This came from a test turn. Nothing can be saved from it.", "wk-note-line"));
    const current = view.exercises.find(e => e.sets.some(s => !s.done_at)) ?? view.exercises.at(-1);
    // A superset: the cards that share a letter, one after the other, drawn as a pair.
    for (let i = 0; i < view.exercises.length;) {
      const ex = view.exercises[i], letter = ex.plan?.superset, group = [ex];
      while (letter && view.exercises[i + group.length]?.plan?.superset === letter) group.push(view.exercises[i + group.length]);
      if (group.length > 1) {
        const pair = el("div", "", "wk-pair"); pair.setAttribute("role", "group"); pair.setAttribute("aria-label", `Superset ${letter}`);
        pair.append(el("p", `Superset ${letter}: a set of each in turn, then rest.`, "wk-pair-label"));
        group.forEach((g, j) => pair.append(card(g, i + j, g === current)));
        list.append(pair);
      } else list.append(card(ex, i, ex === current));
      i += group.length;
    }
    if (!view.exercises.length) list.append(el("p", "Add the first exercise, or tell your bot what you did.", "wk-empty"));
    const add = button("Add exercise", "wk-add"); add.onclick = () => void openPicker(); add.disabled = !!o.practice;
    const note = el("label", "", "wk-note"); note.append(el("span", "Note"));
    const area = el("textarea"); area.value = view.session.notes; area.rows = 2; area.disabled = !!o.practice;
    area.onchange = () => { touched(); const sid = view!.session.id, notes = area.value; view!.session.notes = notes; outbox.push({ run: () => body(`/training/sessions/${sid}`, "PATCH", { notes }), failed: fail }); };
    note.append(area);
    list.append(add, note);
    list.scrollTop = top;
    finishButton.disabled = !!o.practice;
  }
  function card(ex: SessionExercise, index: number, current: boolean) {
    const c = el("section", "", "wk-card"); c.dataset.exercise = ex.exercise.id; if (current) c.dataset.current = "1";
    c.setAttribute("aria-label", ex.exercise.name);
    const head = el("header", "", "wk-card-head"); head.append(el("h2", ex.exercise.name));
    const more = button("More", "wk-more", `More for ${ex.exercise.name}`); head.append(more);
    c.append(head);
    const p = ex.plan;
    if (p) {
      const rest = restAfter(ex); // none between the two of a superset: only the last says its rest
      c.append(el("p", rest === null ? `${p.what} · then the next of the pair` : `${p.what} · rest ${clockText(rest * 1000)}`, "wk-plan"));
      if (p.swapped_from) c.append(el("p", `Swapped for today from ${p.swapped_from}.`, "wk-small"));
      c.append(el("p", p.why, "wk-why"));
      if (p.note) c.append(el("p", p.note, "wk-small"));
    }
    if (ex.last) c.append(el("p", ex.last.words, "wk-last"));
    if (ex.exercise.per_side) c.append(el("p", "Weight is each hand's.", "wk-small"));
    const rows = el("ol", "", "wk-sets");
    let work = 0;
    ex.sets.forEach(s => {
      if (s.kind === "warmup") { rows.append(setRow(ex, s, "W")); return; }
      work++;
      rows.append(setRow(ex, s, String(work), p?.targets[work - 1]?.amrap ? `${work}+` : undefined));
    });
    c.append(rows);
    if (barbell(ex)) { const load = el("p", "", "wk-load"); load.setAttribute("aria-live", "polite"); c.append(load); paintLoad(ex, load); }
    const best = el("p", bests.get(ex.exercise.id) ?? "", "wk-best"); best.setAttribute("role", "status"); best.hidden = !bests.has(ex.exercise.id);
    c.append(best);
    const actions = el("div", "", "wk-card-actions");
    const same = button("Same as last", "wk-same"); same.disabled = !ex.last || !!o.practice;
    same.onclick = () => void sameAsLast(ex);
    const addSet = button("Add set", "wk-addset"); addSet.disabled = !!o.practice;
    addSet.onclick = () => newSet(ex);
    actions.append(same, addSet); c.append(actions);
    const menu = el("div", "", "wk-menu"); menu.hidden = true;
    const up = button("Move up"), down = button("Move down"), lastSet = button("Remove last set"), remove = button("Remove exercise");
    const swap = button("Swap for today", "wk-swap");
    up.disabled = index === 0; down.disabled = index === view!.exercises.length - 1; lastSet.disabled = !ex.sets.length;
    swap.disabled = ex.sets.some(s => s.done_at) || !ex.exercise.primary.length;
    up.onclick = () => move(index, -1); down.onclick = () => move(index, 1);
    lastSet.onclick = () => dropSet(ex);
    swap.onclick = () => void openSwap(ex);
    remove.onclick = () => {
      if (menu.querySelector(".wk-ask")) return;
      const ask = el("div", "", "wk-ask"), keep = button("Keep it"), yes = button("Remove it", "wk-danger");
      ask.append(el("span", `Remove ${ex.exercise.name} and its sets?`), keep, yes); menu.append(ask); keep.focus();
      keep.onclick = () => ask.remove();
      yes.onclick = () => dropExercise(ex);
    };
    menu.append(swap, up, down, lastSet, remove);
    more.onclick = () => { menu.hidden = !menu.hidden; more.setAttribute("aria-expanded", String(!menu.hidden)); };
    more.disabled = !!o.practice;
    c.append(menu);
    return c;
  }
  function setRow(ex: SessionExercise, s: SetRow, n: string, shown = n) {
    const row = el("li", "", "wk-set"); row.dataset.set = s.id; row.dataset.done = s.done_at ? "1" : "0"; row.dataset.kind = s.kind;
    const number = el("span", shown, "wk-n");
    if (shown !== n) number.title = "As many as you can";
    row.append(number);
    const label = `set ${n === "W" ? "warm-up" : n}`;
    if (ex.exercise.bodyweight && s.kg === null) row.append(el("span", "Bodyweight", "wk-bw"));
    else row.append(stepper(s.kg, settings.exercise_steps?.[ex.exercise.id] ?? settings.step_kg, `weight, ${label}`, "kg", v => { s.kg = v; patchSet(s.id, { kg: v }); repaintLoad(ex); }));
    row.append(stepper(s.reps, 1, `reps, ${label}`, "reps", v => { s.reps = Math.round(v); patchSet(s.id, { reps: Math.round(v) }); }));
    const tick = button("", "wk-tick", `${n === "W" ? "Warm-up" : `Set ${n}`} done`);
    tick.setAttribute("aria-pressed", String(!!s.done_at)); tick.disabled = !!o.practice;
    tick.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
    tick.onclick = () => {
      const done = !s.done_at;
      s.done_at = done ? new Date().toISOString() : null;
      row.dataset.done = done ? "1" : "0"; tick.setAttribute("aria-pressed", String(done));
      patchSet(s.id, { done }, true);
      repaintLoad(ex);
      if (done) { const rest = restAfter(ex); if (rest !== null) startRest(rest); }
    };
    row.append(tick);
    return row;
  }
  /* ---------- plates and rest ---------- */
  const barbell = (ex: SessionExercise) => ex.plan?.barbell ?? ex.exercise.equipment === "barbell";
  /** The plates for each side for the next work set's weight (the last one's when all are done). */
  function paintLoad(ex: SessionExercise, line: HTMLElement) {
    const work = ex.sets.filter(s => s.kind !== "warmup"), next = work.find(s => !s.done_at) ?? work.at(-1);
    const kg = next?.kg ?? null;
    line.hidden = kg === null;
    if (kg === null) return;
    const r = loadBar(kg, { bar_kg: settings.bar_kg, plates: settings.plates, counts: settings.plate_counts });
    line.textContent = r.exact ? `${loadWords(r)} (${num(kg)} kg)` : loadWords(r);
  }
  const repaintLoad = (ex: SessionExercise) => { const line = root.querySelector<HTMLElement>(`.wk-card[data-exercise="${ex.exercise.id}"] .wk-load`); if (line) paintLoad(ex, line); };
  /** The rest after a set: the slot's own (or his setting); none between the exercises of a superset, only after the last. */
  function restAfter(ex: SessionExercise): number | null {
    const all = view?.exercises ?? [], i = all.indexOf(ex), letter = ex.plan?.superset;
    if (letter && all[i + 1]?.plan?.superset === letter) return null;
    return ex.plan?.rest ?? settings.rest_seconds;
  }
  /** − value + : held, it repeats; the number can be typed. */
  function stepper(value: number | null, step: number, label: string, unit: string, set: (v: number) => void) {
    const box = el("div", "", "wk-step"); box.dataset.unit = unit;
    const minus = button("−", "wk-minus", `Less ${label}`), plus = button("+", "wk-plus", `More ${label}`);
    const input = el("input"); input.inputMode = unit === "kg" ? "decimal" : "numeric"; input.value = num(value); input.setAttribute("aria-label", `${label[0].toUpperCase()}${label.slice(1)}`);
    input.disabled = minus.disabled = plus.disabled = !!o.practice;
    let current = value ?? 0;
    const fit = () => input.classList.toggle("wk-long", input.value.length >= 4); // 67.5, 102.5: a smaller figure that fits
    fit();
    const apply = (dir: number) => { current = Math.max(0, Math.round((current + dir * step) * 100) / 100); input.value = num(current); fit(); set(current); };
    input.onfocus = () => input.select();
    input.onchange = () => {
      const v = Number(input.value.replace(",", "."));
      if (!Number.isFinite(v) || v < 0 || v > 1000) { input.value = num(current); fit(); return; }
      current = Math.round(v * 100) / 100; input.value = num(current); fit(); set(current);
    };
    for (const [b, dir] of [[minus, -1], [plus, 1]] as const) {
      let hold = 0, repeat = 0;
      const stop = () => { clearTimeout(hold); clearInterval(repeat); };
      b.addEventListener("pointerdown", e => { if (e.button !== 0) return; apply(dir); stop(); hold = window.setTimeout(() => { repeat = window.setInterval(() => apply(dir), 110); }, 450); });
      for (const end of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(end, stop);
      b.addEventListener("click", e => { if (e.detail === 0) apply(dir); }); // the keyboard
      b.addEventListener("contextmenu", e => e.preventDefault());
    }
    box.append(minus, input, plus);
    return box;
  }

  /* ---------- changing the workout ---------- */
  function defaults(ex: SessionExercise): { kg: number | null; reps: number } {
    const prev = ex.sets.at(-1);
    if (prev) return { kg: prev.kg, reps: prev.reps ?? 8 };
    return { kg: ex.exercise.bodyweight ? null : ex.exercise.equipment === "barbell" ? settings.bar_kg : null, reps: 8 };
  }
  function newSet(ex: SessionExercise) {
    if (!view) return;
    touched();
    const d = defaults(ex), id = `tmp-${++tmp}`, sid = view.session.id;
    const s: SetRow = { id, session: sid, exercise: ex.exercise.id, position: 9999, kind: "work", kg: d.kg, reps: d.reps, effort: null, seconds: null, metres: null, done_at: null, note: "" };
    ex.sets.push(s); draw();
    outbox.push({ run: () => body<{ set: SetRow }>(`/training/sessions/${sid}/sets`, "POST", { exercise: ex.exercise.id, kg: d.kg, reps: d.reps }), done: v => realIds.set(id, (v as { set: SetRow }).set.id), failed: fail });
  }
  function dropSet(ex: SessionExercise) {
    const s = ex.sets.pop(); if (!s) return;
    touched(); draw();
    outbox.push({ run: () => body(`/training/sets/${real(s.id)}`, "DELETE"), failed: fail });
  }
  function dropExercise(ex: SessionExercise) {
    if (!view) return;
    touched(); const sid = view.session.id;
    view.exercises = view.exercises.filter(e => e !== ex); draw();
    outbox.push({ run: () => body(`/training/sessions/${sid}/exercises/${ex.exercise.id}`, "DELETE"), failed: fail });
  }
  function move(index: number, by: number) {
    if (!view) return;
    const list2 = [...view.exercises], [one] = list2.splice(index, 1);
    list2.splice(index + by, 0, one);
    touched(); view.exercises = list2; draw();
    const sid = view.session.id, order = list2.map(e => e.exercise.id);
    outbox.push({ run: () => body(`/training/sessions/${sid}`, "PATCH", { order }), failed: fail });
    root.querySelector<HTMLElement>(`.wk-card[data-exercise="${one.exercise.id}"] .wk-more`)?.focus();
  }
  async function sameAsLast(ex: SessionExercise) {
    if (!view) return;
    try { touched(); view = await body<SessionView>(`/training/sessions/${view.session.id}/same`, "POST", { exercise: ex.exercise.id }); draw(); }
    catch (e) { fail(e); }
  }

  /* ---------- the rest ring ---------- */
  const rest = $<HTMLElement>(".wk-rest"), ring = $<SVGCircleElement>(".wk-ring"), restTime = $<HTMLElement>(".wk-rest-time"), restLabel = $<HTMLElement>(".wk-rest-label");
  ring.style.strokeDasharray = String(RING);
  function startRest(seconds = settings.rest_seconds) {
    restTotal = seconds * 1000; restEnd = Date.now() + restTotal; buzzed = false;
    rest.hidden = false; rest.dataset.state = "running"; restLabel.textContent = "Rest";
    clearInterval(restTimer); restTimer = window.setInterval(tickRest, 250); tickRest();
  }
  function tickRest() {
    const left = restEnd - Date.now();
    if (left <= 0) {
      restTime.textContent = "0:00"; ring.style.strokeDashoffset = String(RING); restLabel.textContent = "Rest over"; rest.dataset.state = "over";
      if (!buzzed) { buzzed = true; try { navigator.vibrate?.([200, 100, 200]); } catch { /* not on this phone */ } }
      if (left < -8000) { clearInterval(restTimer); rest.hidden = true; }
      return;
    }
    restTime.textContent = clockText(left + 999);
    ring.style.strokeDashoffset = String(RING * (1 - left / restTotal));
  }
  $<HTMLButtonElement>(".wk-rest-more").onclick = () => { restEnd += 30_000; restTotal += 30_000; if (rest.dataset.state === "over") { rest.dataset.state = "running"; restLabel.textContent = "Rest"; buzzed = false; clearInterval(restTimer); restTimer = window.setInterval(tickRest, 250); } tickRest(); };
  $<HTMLButtonElement>(".wk-rest-skip").onclick = () => { clearInterval(restTimer); rest.hidden = true; rest.dataset.state = "skipped"; };

  /* ---------- adding an exercise ---------- */
  async function openPicker() {
    if (!view || root.querySelector(".wk-sheet")) return;
    const sheet = el("div", "", "wk-sheet"); sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-label", "Add exercise");
    const head = el("header", "", "wk-sheet-head"), shut = button("Close", "wk-sheet-close");
    head.append(el("h2", "Add exercise"), shut);
    const search = el("input"); search.type = "search"; search.placeholder = "Search: bench, squat, row…"; search.setAttribute("aria-label", "Search exercises");
    const muscle = el("select"), gear = el("select");
    muscle.setAttribute("aria-label", "Muscle"); gear.setAttribute("aria-label", "Equipment");
    muscle.append(new Option("Any muscle", ""), ...(overview?.muscles ?? []).map(m => new Option(m[0].toUpperCase() + m.slice(1), m)));
    gear.append(new Option("Any equipment", ""), ...EQUIPMENT.map(e => new Option(e[0].toUpperCase() + e.slice(1), e)));
    const filters = el("div", "", "wk-filters"); filters.append(muscle, gear);
    const results = el("ul", "", "wk-results"), detail = el("div", "", "wk-detail"); detail.hidden = true;
    sheet.append(head, search, filters, results, detail);
    root.append(sheet); search.focus();
    const done = () => { sheet.remove(); root.querySelector<HTMLElement>(".wk-add")?.focus(); };
    shut.onclick = done;
    sheet.addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); if (!detail.hidden) back(); else done(); } });
    let ticket = 0, wait = 0;
    const load = async () => {
      const mine = ++ticket, q = new URLSearchParams({ limit: "40" });
      if (search.value.trim()) q.set("q", search.value.trim()); if (muscle.value) q.set("muscle", muscle.value); if (gear.value) q.set("equipment", gear.value);
      try {
        const { exercises } = await body<{ exercises: ExerciseLine[] }>(`/training/exercises?${q}`);
        if (mine !== ticket) return;
        results.replaceChildren(...exercises.map(x => {
          const li = el("li"), b = button("", "wk-result"); b.dataset.id = x.id;
          if (x.picture) { const img = el("img"); img.src = x.picture; img.alt = ""; img.loading = "lazy"; b.append(img); } else b.append(el("span", "", "wk-noimg"));
          const words = el("span", "", "wk-result-words"); words.append(el("b", x.name), el("small", [x.primary.join(", "), x.equipment ?? ""].filter(Boolean).join(" · ") + (x.uses ? ` · done ${x.uses} ${x.uses === 1 ? "time" : "times"}` : "")));
          b.append(words); b.onclick = () => void show(x.id); li.append(b); return li;
        }));
        if (!exercises.length) results.append(el("li", "Nothing matches. Try other words.", "wk-empty"));
      } catch (e) { if (mine === ticket) results.replaceChildren(el("li", e instanceof Offline ? "Can't reach the PC just now." : (e as Error).message, "wk-empty")); }
    };
    search.oninput = () => { clearTimeout(wait); wait = window.setTimeout(() => void load(), 200); };
    muscle.onchange = gear.onchange = () => void load();
    const back = () => { detail.hidden = true; results.hidden = search.hidden = filters.hidden = false; search.focus(); };
    async function show(id: string) {
      let h: History;
      try { h = await body<History>(`/training/exercises/${id}`); } catch (e) { fail(e); return; }
      results.hidden = search.hidden = filters.hidden = true; detail.hidden = false; detail.replaceChildren();
      const e = h.exercise;
      detail.append(el("h3", e.name));
      if (e.pictures.length) {
        const pics = el("div", "", "wk-pics");
        e.pictures.forEach((p, i) => { const img = el("img"); img.src = p; img.alt = `${e.name}, ${i === 0 ? "start" : i === e.pictures.length - 1 ? "end" : "middle"}`; pics.append(img); });
        detail.append(pics);
      }
      detail.append(el("p", [e.primary.join(", "), e.secondary.length ? `also ${e.secondary.join(", ")}` : "", e.equipment ?? ""].filter(Boolean).join(" · "), "wk-small"));
      if (h.last) detail.append(el("p", `Last: ${h.last.words}, ${new Date(`${h.last.day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })}`, "wk-last"));
      if (e.instructions.length) { const ol = el("ol", "", "wk-steps"); e.instructions.forEach(t => ol.append(el("li", t))); detail.append(ol); }
      const add = button("Add to workout", "wk-main"), again = button("Back to the list");
      const row = el("div", "", "wk-card-actions"); row.append(again, add); detail.append(row);
      if (overview?.credit) detail.append(el("p", `About the exercise library: ${overview.credit}`, "wk-credit"));
      again.onclick = back; add.focus();
      add.onclick = async () => {
        if (!view) return;
        add.disabled = true;
        try {
          touched();
          if (view.exercises.some(x => x.exercise.id === e.id)) { done(); return; }
          view = h.last ? await body<SessionView>(`/training/sessions/${view.session.id}/same`, "POST", { exercise: e.id })
            : (await body<{ view: SessionView }>(`/training/sessions/${view.session.id}/sets`, "POST", { exercise: e.id, kg: e.bodyweight ? null : e.equipment === "barbell" ? settings.bar_kg : null, reps: 8 })).view;
          done(); draw();
          root.querySelector(`.wk-card[data-exercise="${e.id}"]`)?.scrollIntoView({ block: "start" });
        } catch (err) { add.disabled = false; fail(err); }
      };
    }
    void load();
  }

  /* ---------- swap for today ---------- */
  /** Another exercise for the same main muscle, in this one's place: for today only, or (with a routine) the routine
   * too from next time. Only while none of its sets is ticked. */
  async function openSwap(ex: SessionExercise) {
    if (!view || root.querySelector(".wk-sheet")) return;
    const sheet = el("div", "", "wk-sheet"); sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-label", "Swap for today");
    const head = el("header", "", "wk-sheet-head"), shut = button("Close", "wk-sheet-close");
    head.append(el("h2", `Swap ${ex.exercise.name}`), shut);
    sheet.append(head, el("p", `Exercises that work the same main muscle (${ex.exercise.primary[0] ?? ""}).`, "wk-small"));
    const also = el("label", "", "wk-also"), box = el("input"); box.type = "checkbox";
    also.append(box, el("span", "Change the routine too, from next time"));
    if (ex.plan) sheet.append(also);
    const results = el("ul", "", "wk-results"); results.append(el("li", "Finding them…", "wk-empty"));
    sheet.append(results); root.append(sheet); shut.focus();
    const done = () => { sheet.remove(); root.querySelector<HTMLElement>(`.wk-card[data-exercise="${ex.exercise.id}"] .wk-more`)?.focus(); };
    shut.onclick = done;
    sheet.addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); done(); } });
    try {
      const { exercises } = await body<{ exercises: ExerciseLine[] }>(`/training/exercises/${ex.exercise.id}/alternatives`);
      results.replaceChildren(...exercises.map(x => {
        const li = el("li"), b = button("", "wk-result"); b.dataset.id = x.id;
        if (x.picture) { const img = el("img"); img.src = x.picture; img.alt = ""; img.loading = "lazy"; b.append(img); } else b.append(el("span", "", "wk-noimg"));
        const words = el("span", "", "wk-result-words"); words.append(el("b", x.name), el("small", [x.equipment ?? "", x.uses ? `done ${x.uses} ${x.uses === 1 ? "time" : "times"}` : ""].filter(Boolean).join(" · ")));
        b.append(words); li.append(b);
        b.onclick = async () => {
          if (!view) return;
          b.disabled = true;
          try { touched(); view = await body<SessionView>(`/training/sessions/${view.session.id}/swap`, "POST", { from: ex.exercise.id, to: x.id, routine: box.checked }); done(); draw(); }
          catch (err) { b.disabled = false; fail(err); }
        };
        return li;
      }));
      if (!exercises.length) results.append(el("li", "No other exercise in the library works that muscle.", "wk-empty"));
    } catch (e) { results.replaceChildren(el("li", e instanceof Offline ? "Can't reach the PC just now." : (e as Error).message, "wk-empty")); }
  }

  /* ---------- finishing ---------- */
  finishButton.onclick = () => {
    if (!view || root.querySelector(".wk-finish-ask")) return;
    const open = view.exercises.flatMap(e => e.sets).filter(s => !s.done_at).length;
    const ask = el("div", "", "wk-finish-ask"); ask.setAttribute("role", "alertdialog"); ask.setAttribute("aria-label", "Finish the workout");
    const keep = button("Not yet"), yes = button("Finish", "wk-main");
    ask.append(el("p", open ? `Finish? ${open} ${open === 1 ? "set isn't" : "sets aren't"} ticked and will be dropped.` : "Finish the workout?"), keep, yes);
    root.append(ask); yes.focus();
    keep.onclick = () => ask.remove();
    yes.onclick = () => {
      yes.disabled = keep.disabled = true;
      for (const [id, p] of patches) { clearTimeout(p.timer); patches.delete(id); outbox.push({ run: () => body(`/training/sets/${real(id)}`, "PATCH", p.fields), failed: fail }); }
      const sid = view!.session.id;
      outbox.push({ run: () => body<{ kept: boolean; words: string; next?: string[] }>(`/training/sessions/${sid}`, "PATCH", { state: "done" }), done: v => void summary(v as { kept: boolean; words: string; next?: string[] }), failed: e => { ask.remove(); fail(e); } });
    };
  };
  async function summary(r: { kept: boolean; words: string; next?: string[] }) {
    root.querySelector(".wk-finish-ask")?.remove();
    clearInterval(clockTimer); clearInterval(restTimer); rest.hidden = true;
    view = null; root.dataset.state = "finished";
    finishButton.hidden = true;
    const box = el("section", "", "wk-summary"); box.setAttribute("aria-label", "Workout summary");
    box.append(el("h2", r.kept ? "Workout done" : "Not kept"), el("p", r.words, "wk-summary-words"));
    // From a routine: what each exercise's rule set for next time, one line each.
    if (r.next?.length) {
      const next = el("section", "", "wk-next"); next.setAttribute("aria-label", "Next time");
      const ul = el("ul", "", "wk-summary-lines"); r.next.forEach(l => ul.append(el("li", l)));
      next.append(el("h3", "Next time"), ul); box.append(next);
    }
    try {
      const today = await body<TodaySummary>("/today");
      const lines = today.parts.training?.lines ?? [];
      if (lines.length) { const ul = el("ul", "", "wk-summary-lines"); lines.forEach(l => ul.append(el("li", l))); box.append(ul); }
      box.append(el("p", today.day_line ?? today.line, "wk-day"));
      // The day joined up after the workout (protein after training, a short night): the PC's own lines.
      for (const j of today.joined ?? []) box.append(el("p", j.words, "wk-day wk-joined"));
    } catch { /* the words above are the summary */ }
    const ok = button("Done", "wk-main"); ok.onclick = close; box.append(ok);
    list.replaceChildren(box); ok.focus();
  }

  /* ---------- starting ---------- */
  function startScreen() {
    list.replaceChildren();
    finishButton.disabled = true;
    const box = el("section", "", "wk-start");
    const plan = overview?.plan;
    if (plan?.routine && plan.state !== "none" && plan.state !== "empty") return routineStart(box, plan);
    const go = button("Start workout", "wk-main wk-big"); go.disabled = !!o.practice;
    box.append(el("h2", "No workout open"), el("p", "Start one now, then add exercises as you go.", "wk-small"), go);
    go.onclick = async () => { go.disabled = true; try { begin(await body<SessionView & { started: boolean }>("/training/sessions", "POST", {})); } catch (e) { go.disabled = false; fail(e); } };
    list.append(box); go.focus();
  }
  /** With a routine: "Today: Push (day 2 of 3)", its exercises and targets, Start; or another day, or a free workout. */
  function routineStart(box: HTMLElement, plan: NonNullable<Overview["plan"]>) {
    box.classList.add("wk-start--plan");
    box.append(el("h2", plan.words), el("p", plan.routine!.name, "wk-small"));
    const buttons: HTMLButtonElement[] = [];
    const start = async (data: Record<string, unknown>) => {
      buttons.forEach(b => (b.disabled = true));
      try { begin(await body<SessionView & { started: boolean }>("/training/today/start", "POST", data)); }
      catch (e) { buttons.forEach(b => (b.disabled = !!o.practice)); fail(e); }
    };
    let first: HTMLButtonElement | null = null;
    if (plan.state === "ready" && plan.day) {
      const ul = el("ul", "", "wk-today");
      for (const s of plan.slots) {
        const kg = s.sets.find(t => t.kg !== null)?.kg;
        const li = el("li"); li.append(el("b", s.exercise.name), el("span", `${s.what}${kg !== undefined ? ` at ${num(kg)} kg` : ""}`));
        ul.append(li);
      }
      const go = button(`Start ${plan.day.name}`, "wk-main wk-big"); go.onclick = () => void start({});
      box.append(ul, go); buttons.push(go); first = go;
    } else if (plan.next) box.append(el("p", `Next: ${plan.next}.`, "wk-small"));
    const other = button(plan.state === "ready" ? "Pick another day" : "Pick a day", "wk-other");
    const days = el("div", "", "wk-days"); days.hidden = true; days.setAttribute("role", "group"); days.setAttribute("aria-label", "Days of the routine");
    for (const d of plan.days) { const b = button(d.name, "wk-day-pick"); b.onclick = () => void start({ day: d.id }); days.append(b); buttons.push(b); }
    other.setAttribute("aria-expanded", "false");
    other.onclick = () => { days.hidden = !days.hidden; other.setAttribute("aria-expanded", String(!days.hidden)); };
    const free = button("Free workout", "wk-free"); free.onclick = () => void start({ free: true });
    buttons.push(other, free);
    box.append(other, days, free);
    buttons.forEach(b => (b.disabled = !!o.practice));
    list.append(box); (first ?? other).focus();
  }
  function begin(v: SessionView) {
    view = v; root.dataset.session = v.session.id; draw();
    const lost = takeUnsent(v.session.id); // read just now from the PC; say plainly if something didn't arrive
    if (lost) error.textContent = unsentWords(lost);
    clearInterval(clockTimer);
    const started = Date.parse(v.session.started_at);
    const paint = () => { clock.textContent = clockText(Date.now() - started); };
    paint(); clockTimer = window.setInterval(paint, 1000);
    const cur = list.querySelector<HTMLElement>(".wk-card[data-current]");
    cur?.scrollIntoView({ block: "start" });
    if (o.added?.length) {
      const sets = v.exercises.flatMap(e => e.sets).filter(s => o.added!.includes(s.id));
      if (sets.length) {
        const name = v.exercises.find(e => e.exercise.id === sets[0].exercise)?.exercise.name ?? "";
        const undo = button("Undo", "wk-undo-btn");
        undoBar.replaceChildren(el("span", `Added ${sets.length} ${sets.length === 1 ? "set" : "sets"} of ${name}.`), undo); undoBar.hidden = false;
        undo.onclick = () => {
          touched(); undoBar.hidden = true;
          for (const ex of view!.exercises) ex.sets = ex.sets.filter(s => !o.added!.includes(s.id));
          view!.exercises = view!.exercises.filter(e => e.sets.length); draw();
          for (const id of o.added!) outbox.push({ run: () => body(`/training/sets/${id}`, "DELETE"), failed: fail });
        };
      }
    }
  }
  void (async () => {
    try {
      overview = await body<Overview>("/training");
      settings = overview.settings;
      if (closed) return;
      if (o.session && overview.open?.session.id !== o.session) {
        const v = await body<SessionView>(`/training/sessions/${o.session}`).catch(() => null);
        if (v && v.session.state === "open") return begin(v);
      }
      if (overview.open) return begin(overview.open);
      // With a routine, Start shows today's day first; without one it starts straight away, as before.
      const routine = overview.plan?.routine && overview.plan.state !== "none" && overview.plan.state !== "empty";
      if (o.start && !o.practice && !routine) return begin(await body<SessionView>("/training/sessions", "POST", {}));
      startScreen();
    } catch (e) { fail(e); const again = button("Try again", "wk-main"); again.onclick = () => { close(); openWorkout(o); }; list.replaceChildren(again); }
  })();
  return close;
}
