// Exercises: the whole library, searchable and filtered by muscle, equipment and kind; an exercise's page with its
// pictures and steps, his history on it (the estimated max over time, his best sets), the short names he says for it
// (which he can change) and hiding it; and adding his own exercise.
import { useState } from "react";
import { body, dayName, fault, kg, useBody } from "../helpers";
import { LineChart } from "../chart";
import type { ExerciseLine, History, Overview } from "../../../shared/training/types";

const EQUIPMENT = ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "ez bar", "medicine ball", "exercise ball", "foam roll", "other"];
const KINDS = ["strength", "cardio", "stretch", "other"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export default function Exercises() {
  const [open, setOpen] = useState<string | null>(null);
  const [filters, setFilters] = useState({ q: "", muscle: "", equipment: "", kind: "", hidden: false });
  if (open) return <ExercisePage id={open} close={() => setOpen(null)} />;
  return <ExerciseList filters={filters} setFilters={setFilters} open={setOpen} />;
}

type Filters = { q: string; muscle: string; equipment: string; kind: string; hidden: boolean };
function ExerciseList({ filters, setFilters, open }: { filters: Filters; setFilters: (f: Filters) => void; open: (id: string) => void }) {
  const overview = useBody<Overview>("/training", []);
  const query = new URLSearchParams({ limit: "300", ...(filters.q.trim() ? { q: filters.q.trim() } : {}), ...(filters.muscle ? { muscle: filters.muscle } : {}), ...(filters.equipment ? { equipment: filters.equipment } : {}), ...(filters.kind ? { kind: filters.kind } : {}), ...(filters.hidden ? { hidden: "1" } : {}) });
  const list = useBody<{ exercises: ExerciseLine[] }>(`/training/exercises?${query}`, ["training"]);
  const [adding, setAdding] = useState(false);
  const change = (f: Partial<Filters>) => setFilters({ ...filters, ...f });
  return <div className="hs-page">
    <div className="hs-head"><h2 className="hs-h2">Exercises</h2><button className="space-btn" aria-expanded={adding} onClick={() => setAdding(true)}>Add your own exercise</button></div>
    {adding && <OwnForm muscles={overview.data?.muscles ?? []} close={() => setAdding(false)} added={id => { setAdding(false); open(id); }} />}
    <div className="hs-filters" role="group" aria-label="Find exercises">
      <input type="search" value={filters.q} onChange={e => change({ q: e.target.value })} aria-label="Search exercises" placeholder="Search: bench, squat, row…" />
      <select value={filters.muscle} onChange={e => change({ muscle: e.target.value })} aria-label="Muscle"><option value="">Any muscle</option>{(overview.data?.muscles ?? []).map(m => <option key={m} value={m}>{cap(m)}</option>)}</select>
      <select value={filters.equipment} onChange={e => change({ equipment: e.target.value })} aria-label="Equipment"><option value="">Any equipment</option>{EQUIPMENT.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select>
      <select value={filters.kind} onChange={e => change({ kind: e.target.value })} aria-label="Kind"><option value="">Any kind</option>{KINDS.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select>
      <label className="hs-check"><input type="checkbox" checked={filters.hidden} onChange={e => change({ hidden: e.target.checked })} /> Show hidden</label>
    </div>
    {list.error && <p className="hs-error" role="alert">{list.error}</p>}
    {list.data && <p className="hs-quiet">{list.data.exercises.length >= 300 ? "The first 300. Search or filter to narrow them." : `${list.data.exercises.length} exercises.`}</p>}
    <ul className="hs-rows hs-library">{(list.data?.exercises ?? []).map(e => <li key={e.id}><button className="hs-row" onClick={() => open(e.id)}>
      {e.picture ? <img className="hs-thumb" src={e.picture} alt="" loading="lazy" /> : <span className="hs-thumb" />}
      <span className="hs-row-main"><b>{e.name}{e.source === "own" ? <small className="hs-tag">Yours</small> : null}{e.hidden ? <small className="hs-tag">Hidden</small> : null}</b><small>{[e.primary.join(", "), e.equipment].filter(Boolean).join(" · ")}</small></span>
      <span className="hs-row-words">{e.uses ? `${e.uses} ${e.uses === 1 ? "set" : "sets"}` : ""}</span>
    </button></li>)}</ul>
    {overview.data && <p className="hs-credit">About the exercise library: {overview.data.credit}</p>}
  </div>;
}

function OwnForm({ muscles, close, added }: { muscles: string[]; close: () => void; added: (id: string) => void }) {
  const [name, setName] = useState(""), [chosen, choose] = useState<string[]>([]), [equipment, setEquipment] = useState(""), [kind, setKind] = useState("strength"), [said, say] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chosen.length) { say("Choose at least one muscle it works."); return; }
    try { const x = await body<{ id: string }>("/training/exercises", "POST", { name: name.trim(), muscles: chosen.slice(0, 6), kind, ...(equipment ? { equipment } : {}) }); added(x.id); }
    catch (err) { say(fault(err)); }
  };
  return <form className="hs-form" onSubmit={save} aria-label="Add your own exercise">
    <label>Name <input value={name} onChange={e => setName(e.target.value)} required minLength={2} maxLength={80} /></label>
    <fieldset className="hs-muscles"><legend>Muscles it works</legend>{muscles.map(m => <label key={m} className="hs-check"><input type="checkbox" checked={chosen.includes(m)} onChange={e => choose(e.target.checked ? [...chosen, m] : chosen.filter(x => x !== m))} /> {cap(m)}</label>)}</fieldset>
    <label>Equipment <select value={equipment} onChange={e => setEquipment(e.target.value)}><option value="">None given</option>{EQUIPMENT.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select></label>
    <label>Kind <select value={kind} onChange={e => setKind(e.target.value)}>{KINDS.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select></label>
    <button className="space-btn hs-primary" type="submit">Add exercise</button><button className="space-btn" type="button" data-escape onClick={close}>Cancel</button>
    {said && <p className="hs-error" role="alert">{said}</p>}
  </form>;
}

function ExercisePage({ id, close }: { id: string; close: () => void }) {
  const { data: h, error, reload } = useBody<History>(`/training/exercises/${id}`, ["training"]);
  const [said, say] = useState<string | null>(null);
  const change = async (data: Record<string, unknown>, words: string) => {
    try { await body(`/training/exercises/${id}`, "PATCH", data); say(words); void reload(); } catch (e) { say(fault(e)); }
  };
  if (!h) return <div className="hs-page"><button className="space-btn" data-escape onClick={close}>‹ Back to exercises</button><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Opening the exercise"}</p></div>;
  const e = h.exercise;
  return <div className="hs-page hs-exercise" aria-label={e.name}>
    <div className="hs-head"><button className="space-btn" data-escape onClick={close}>‹ Back to exercises</button>
      <button className="space-btn" onClick={() => void change({ hidden: !e.hidden }, e.hidden ? "Shown again in the lists." : "Hidden from the lists and the search.")}>{e.hidden ? "Unhide" : "Hide"}</button></div>
    <h2 className="hs-h2">{e.name}</h2>
    <p className="hs-quiet">{[e.primary.join(", "), e.secondary.length ? `also ${e.secondary.join(", ")}` : "", e.equipment, e.level, e.source === "own" ? "your own" : ""].filter(Boolean).join(" · ")}{e.per_side ? " · weight is each hand's" : ""}</p>
    <p className="hs-said" role="status">{said}</p>
    <div className="hs-exercise-grid">
      <div>
        {e.pictures.length > 0 && <div className="hs-pics">{e.pictures.map((p, i) => <img key={p} src={p} alt={`${e.name}, ${i === 0 ? "start" : i === e.pictures.length - 1 ? "end" : "middle"}`} />)}</div>}
        {e.instructions.length > 0 && <ol className="hs-steps">{e.instructions.map((t, i) => <li key={i}>{t}</li>)}</ol>}
        <form className="hs-inline" onSubmit={ev => { ev.preventDefault(); const raw = new FormData(ev.currentTarget).get("aliases") as string; void change({ aliases: raw.split(",").map(x => x.trim()).filter(Boolean) }, "Saved the names you say for it."); }}>
          <label>Names you say for it <input name="aliases" key={e.aliases.join(",")} defaultValue={e.aliases.join(", ")} aria-label="Names you say for it, separated by commas" /></label>
          <button className="space-btn" type="submit">Save names</button>
        </form>
        {e.credit && <p className="hs-credit">About the exercise library: {e.credit}</p>}
      </div>
      <div>
        <h3 className="hs-h3">Your history</h3>
        {!h.sets_done && <p className="hs-quiet">Not done yet.</p>}
        {h.last && <p className="hs-words">Last time, {dayName(h.last.day)}: {h.last.words}</p>}
        {h.sessions.length > 0 && <LineChart label={`Estimated one-rep max for ${e.name}, the best set of each workout`} unit="kg" series={[{ name: "Estimated max", points: h.sessions.map(s => ({ day: s.day, value: s.e1rm })), dots: true }]} />}
        {(h.best_set || h.heaviest || h.most_reps_bodyweight) && <dl className="hs-figures">
          {h.best_set && <div><dt>Best set</dt><dd>{kg(h.best_set.kg)} x {h.best_set.reps} <small>est. max {kg(h.best_set.e1rm)} kg, {dayName(h.best_set.day)}</small></dd></div>}
          {h.heaviest && <div><dt>Heaviest</dt><dd>{kg(h.heaviest.kg)} kg <small>x {h.heaviest.reps}, {dayName(h.heaviest.day)}</small></dd></div>}
          {h.most_reps_bodyweight && <div><dt>Most reps</dt><dd>{h.most_reps_bodyweight.reps} <small>{dayName(h.most_reps_bodyweight.day)}</small></dd></div>}
        </dl>}
        {h.best_reps.length > 0 && <table className="hs-table"><caption className="hs-quiet">Most reps at each weight</caption><thead><tr><th scope="col">kg</th><th scope="col">Reps</th><th scope="col">Est. max</th><th scope="col">Day</th></tr></thead>
          <tbody>{h.best_reps.map(r => <tr key={r.kg}><td className="hs-num">{kg(r.kg)}</td><td className="hs-num">{r.reps}</td><td className="hs-num">{kg(r.e1rm)}</td><td>{dayName(r.day)}</td></tr>)}</tbody></table>}
        <p className="hs-quiet">The estimated max is worked out from each set (Epley, reps counted up to 12). It is a guide to your own trend, not a test.</p>
      </div>
    </div>
  </div>;
}
