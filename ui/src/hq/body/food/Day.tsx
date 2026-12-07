// Food, Day: one day by meal with each entry's full figures (amount and meal changed in place, delete asked once), the
// day's totals with how much is rough, and a search to type a day in at the desk. Figures are the PC's.
import { useEffect, useState } from "react";
import { addDay, body, dayName, fault, useBody } from "../helpers";
import { energy, cal, MEAL_NAMES, type Choose, type Entry, type FoodLine, type FoodScreen, type Meal } from "../../../shared/eating/types";

const MEALS: Meal[] = ["breakfast", "lunch", "dinner", "snack"];
const g = (n: number | null) => n === null ? "–" : String(Math.round(n * 10) / 10);
const shown = (e: Entry) => e.words || e.name.split(",").slice(0, 2).join(",");

export default function Day() {
  const today = useBody<FoodScreen>("/food", []);
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => { if (!day && today.data) setDay(today.data.day); }, [today.data, day]);
  const { data, error, setData } = useBody<FoodScreen>(day ? `/food?day=${day}` : null, ["food"]);
  const [said, say] = useState<string | null>(null);
  const latest = today.data?.day;
  if (!day || !latest) return <div className="hs-page"><p className="hs-loading" role="status">{today.error ?? "Reading your food"}</p></div>;
  const run = async (fn: () => Promise<{ screen: FoodScreen }>, words: string) => { try { const r = await fn(); setData(r.screen); say(words); } catch (e) { say(fault(e)); } };
  return <div className="hs-page">
    <div className="hs-daybar" role="group" aria-label="Which day">
      <button className="space-btn" aria-label="The day before" onClick={() => setDay(addDay(day, -1))}>‹ Day before</button>
      <input type="date" aria-label="Day" value={day} max={latest} onChange={e => e.target.value && setDay(e.target.value > latest ? latest : e.target.value)} />
      <button className="space-btn" aria-label="The day after" disabled={day >= latest} onClick={() => setDay(addDay(day, 1))}>Day after ›</button>
      {day !== latest && <button className="space-btn" onClick={() => setDay(latest)}>Today</button>}
    </div>
    <h2 className="hs-h2">{day === latest ? "Today" : dayName(day, { weekday: "long", day: "numeric", month: "long" })}</h2>
    {error && <p className="hs-error" role="alert">{error}</p>}
    {data && data.day === day && <>
      <p className="hs-words">{data.words}</p>
      {data.entries.length > 0 && <div className="hs-totals" aria-label="Day totals">
        <span>Energy {energy(data.totals.kj)}</span><span>Protein {g(data.totals.protein_g)} g</span><span>Fat {g(data.totals.fat_g)} g</span>
        <span>Carbohydrate {g(data.totals.carb_g)} g</span><span>Fibre {g(data.totals.fibre_g)} g</span><span>Sodium {Math.round(data.totals.sodium_mg)} mg</span>
        <span>Rough {Math.round(data.totals.rough_share * 100)}%</span>
      </div>}
      {!data.reference.ready && <p className="hs-quiet hs-missing" role="note">{data.reference.words}</p>}
      <Add day={day} meal={day === latest ? data.meal_now : "lunch"} done={(s, words) => { setData(s); say(words); }} />
      <span className="hs-said" role="status">{said}</span>
      {data.meals.map(m => <Meal key={m.meal} meal={m.meal} entries={m.entries}
        change={(e, patch, words) => void run(() => body<{ screen: FoodScreen }>(`/food/entries/${e.id}`, "PATCH", patch), words)}
        remove={e => void run(() => body<{ screen: FoodScreen }>(`/food/entries/${e.id}`, "DELETE"), "Deleted.")} />)}
    </>}
  </div>;
}

function Meal({ meal, entries, change, remove }: { meal: Meal; entries: Entry[]; change: (e: Entry, patch: Record<string, unknown>, words: string) => void; remove: (e: Entry) => void }) {
  const [asking, ask] = useState<string | null>(null);
  return <div className="hs-scroll"><table className="hs-table hs-food-day" aria-label={MEAL_NAMES[meal]}>
    <caption className="hs-h3">{MEAL_NAMES[meal]} · {cal(entries.reduce((n, e) => n + e.kj, 0)).toLocaleString("en-AU")} Cal</caption>
    <thead><tr><th scope="col">What</th><th scope="col">Amount</th><th scope="col">Meal</th><th scope="col">Cal</th><th scope="col">kJ</th><th scope="col">Protein</th><th scope="col">Fat</th><th scope="col">Carb</th><th scope="col">How sure</th><th scope="col"><span className="hs-hidden">Delete</span></th></tr></thead>
    <tbody>{entries.map(e => <tr key={e.id} data-entry={e.id}>
      <td className="hs-what">{shown(e)}<small>{e.portion}{e.estimated_by === "bot" ? " · estimated by your bot" : ""}</small></td>
      <td>{e.amount === null ? "–" : <Amount entry={e} save={v => change(e, { amount: v }, "Changed.")} />}</td>
      <td><select aria-label={`Meal for ${shown(e)}`} value={e.meal} onChange={ev => change(e, { meal: ev.target.value }, "Moved.")}>{MEALS.map(m => <option key={m} value={m}>{MEAL_NAMES[m] === "Snacks" ? "Snack" : MEAL_NAMES[m]}</option>)}</select></td>
      <td className="hs-num">{cal(e.kj).toLocaleString("en-AU")}</td><td className="hs-num">{Math.round(e.kj).toLocaleString("en-AU")}</td>
      <td className="hs-num">{g(e.protein_g)}</td><td className="hs-num">{g(e.fat_g)}</td><td className="hs-num">{g(e.carb_g)}</td>
      <td><span className="fd-conf" data-c={e.confidence}>{e.confidence}</span></td>
      <td>{asking === e.id
        ? <span className="hs-ask">Delete {shown(e)}? <button className="space-btn" data-escape onClick={() => ask(null)}>Keep it</button><button className="space-btn hs-danger" onClick={() => { ask(null); remove(e); }}>Delete it</button></span>
        : <button className="space-btn" aria-label={`Delete ${shown(e)}`} onClick={() => ask(e.id)}>Delete</button>}</td>
    </tr>)}</tbody>
  </table></div>;
}

function Amount({ entry, save }: { entry: Entry; save: (v: number) => void }) {
  const [v, setV] = useState(String(entry.amount));
  useEffect(() => setV(String(entry.amount)), [entry.amount]);
  const commit = () => { const n = Number(v.replace(",", ".")); if (n > 0 && n <= 10000 && n !== entry.amount) save(n); else setV(String(entry.amount)); };
  return <label>{" "}<input className="hs-amount" inputMode="decimal" aria-label={`Amount of ${shown(entry)} in ${entry.unit === "ml" ? "mL" : "g"}`} value={v} onChange={e => setV(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === "Enter") commit(); }} /> {entry.unit === "ml" ? "mL" : "g"}</label>;
}

/** Search the foods and add one to this day. */
function Add({ day, meal, done }: { day: string; meal: Meal; done: (s: FoodScreen, words: string) => void }) {
  const [q, setQ] = useState(""), [found, setFound] = useState<FoodLine[]>([]), [food, setFood] = useState<Choose | null>(null), [err, setErr] = useState<string | null>(null);
  const [portion, setPortion] = useState(0), [count, setCount] = useState("1"), [grams, setGrams] = useState(""), [m, setM] = useState<Meal>(meal);
  useEffect(() => setM(meal), [meal]);
  useEffect(() => {
    if (!q.trim()) { setFound([]); return; }
    let live = true; const t = setTimeout(async () => { try { const r = await body<{ foods: FoodLine[] }>(`/food/find?q=${encodeURIComponent(q.trim())}`); if (live) setFound(r.foods); } catch (e) { if (live) setErr(fault(e)); } }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const choose = async (ref: string) => { try { const c = await body<Choose>(`/food/portions?ref=${encodeURIComponent(ref)}`); setFood(c); setPortion(0); setCount("1"); setGrams(""); setErr(null); } catch (e) { setErr(fault(e)); } };
  const amount = () => {
    if (!food) return null;
    if (food.basis === "meal") return Number(count) || 1;
    if (grams.trim()) return Number(grams.replace(",", "."));
    const p = food.portions[portion]; return p ? p.amount * (Number(count.replace(",", ".")) || 1) : null;
  };
  const add = async () => {
    const a = amount();
    if (!food || !a || !(a > 0)) { setErr("Choose a portion, or type the grams."); return; }
    const p = food.portions[portion];
    try {
      const r = await body<{ saved: Entry[]; screen: FoodScreen }>("/food/entries", "POST", { ref: food.ref, amount: a, meal: m, day, ...(p && !grams.trim() && food.basis !== "meal" ? { portion: Number(count) === 1 ? p.label : `${count} × ${p.label}` } : {}) });
      setFood(null); setQ(""); done(r.screen, `Added ${r.saved.map(shown).join(", ")}.`);
    } catch (e) { setErr(fault(e)); }
  };
  return <section className="hs-section" aria-label="Add food">
    <label className="hs-inline">Add food <input type="search" value={q} onChange={e => { setQ(e.target.value); setFood(null); }} placeholder="weetbix, milk, chicken breast…" aria-label="Search foods to add" /></label>
    {err && <p className="hs-error" role="alert">{err}</p>}
    {!food && found.length > 0 && <ul className="hs-results" aria-label="Foods found">{found.slice(0, 10).map(f => <li key={f.ref}><button className="space-btn" onClick={() => void choose(f.ref)}><span>{f.brand ? `${f.name} (${f.brand})` : f.name}</span><span>{f.basis === "meal" ? "your meal" : `${cal(f.per100.kj ?? 0)} Cal /100 ${f.basis === "ml" ? "mL" : "g"}`}</span></button></li>)}</ul>}
    {food && <div className="hs-choose" role="group" aria-label={`Add ${food.short}`}>
      <b>{food.brand ? `${food.name} (${food.brand})` : food.name}</b>
      {food.basis !== "meal" && food.portions.length > 0 && <select aria-label="Portion" value={portion} onChange={e => { setPortion(Number(e.target.value)); setGrams(""); }}>{food.portions.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}</select>}
      <label>How many <input inputMode="decimal" value={count} onChange={e => setCount(e.target.value)} aria-label="How many" style={{ width: "4em" }} /></label>
      {food.basis !== "meal" && <label>or {food.unit} <input inputMode="decimal" value={grams} onChange={e => setGrams(e.target.value)} aria-label={`Amount in ${food.unit}`} style={{ width: "5em" }} /></label>}
      <select aria-label="Meal" value={m} onChange={e => setM(e.target.value as Meal)}>{MEALS.map(x => <option key={x} value={x}>{MEAL_NAMES[x] === "Snacks" ? "Snack" : MEAL_NAMES[x]}</option>)}</select>
      {food.basis !== "meal" && (() => { const a = amount(); return a ? <span className="hs-quiet">{energy(Math.round((food.per100.kj ?? 0) * a / 100))}</span> : null; })()}
      <button className="space-btn hs-primary" onClick={() => void add()}>Add</button>
      <button className="space-btn" data-escape onClick={() => setFood(null)}>Cancel</button>
    </div>}
  </section>;
}
