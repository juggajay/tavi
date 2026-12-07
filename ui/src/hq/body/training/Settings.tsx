// Settings: the rest between sets, the bar (20 or 15 kg, or his own), the weight step the phone's steppers use, his
// plates with how many of each he has (loading never asks for more; empty is plenty), and his own step for particular
// exercises (1 kg dumbbells, a 5 kg machine stack), which their weights round to and their rules add after a success.
import { useEffect, useRef, useState } from "react";
import { body, fault, useBody } from "../helpers";
import { fig, Finder } from "./bits";
import type { ExerciseLine, Settings as TrainingSettings } from "../../../shared/training/types";
import "./routines.css";

type Plate = { kg: string; count: string };
type Step = { id: string; name: string; kg: string };
const n = (raw: string) => Number(raw.replace(",", "."));

export default function Settings() {
  const { data, error, setData } = useBody<TrainingSettings>("/training/settings", []);
  const [form, setForm] = useState({ rest: "", bar: "20", own: "", step: "" });
  const [plates, setPlates] = useState<Plate[]>([]), [steps, setSteps] = useState<Step[]>([]), [picking, pick] = useState(false), [said, say] = useState<string | null>(null);
  const filled = useRef(false);
  useEffect(() => {
    if (!data || filled.current) return;
    filled.current = true;
    const bar = data.bar_kg === 20 || data.bar_kg === 15 ? String(data.bar_kg) : "own";
    setForm({ rest: String(data.rest_seconds), bar, own: bar === "own" ? fig(data.bar_kg) : "", step: String(data.step_kg) });
    setPlates(data.plates.map(p => ({ kg: fig(p), count: data.plate_counts?.[String(p)] === undefined ? "" : String(data.plate_counts[String(p)]) })));
    const ids = Object.keys(data.exercise_steps ?? {});
    setSteps(ids.map(id => ({ id, name: id, kg: fig(data.exercise_steps[id]) })));
    if (ids.length) void body<{ exercises: ExerciseLine[] }>("/training/exercises?limit=1000&hidden=1").then(r => {
      const names = new Map(r.exercises.map(e => [e.id, e.name]));
      setSteps(list => list.map(s => ({ ...s, name: names.get(s.id) ?? s.id })));
    }, () => undefined);
  }, [data]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const list = plates.filter(p => p.kg.trim() !== "").map(p => ({ kg: n(p.kg), count: p.count.trim() === "" ? null : n(p.count) }));
    if (!list.length || list.some(p => !(p.kg > 0) || (p.count !== null && !(p.count >= 0 && Number.isInteger(p.count))))) { say("Check the plates: each size a weight, each count a whole number or empty."); return; }
    if (steps.some(s => s.kg.trim() !== "" && !(n(s.kg) > 0))) { say("Check the steps: each a weight in kilograms."); return; }
    try {
      const next = await body<TrainingSettings>("/training/settings", "PUT", {
        rest_seconds: Math.round(n(form.rest)), bar_kg: form.bar === "own" ? n(form.own) : Number(form.bar), plates: list.map(p => p.kg), step_kg: n(form.step),
        plate_counts: Object.fromEntries(list.filter(p => p.count !== null).map(p => [String(p.kg), p.count])),
        exercise_steps: Object.fromEntries(steps.filter(s => s.kg.trim() !== "").map(s => [s.id, n(s.kg)])),
      });
      setData(next); say("Saved.");
    } catch (err) { say(fault(err)); }
  };
  const plate = (i: number, change: Partial<Plate>) => setPlates(plates.map((p, j) => j === i ? { ...p, ...change } : p));
  return <div className="hs-page">
    <h2 className="hs-h2">Settings</h2>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <form className="hs-form hs-settings rt-settings" onSubmit={save} aria-label="Training settings" aria-busy={!data}>
      <label>Rest between sets <span><input type="number" min={10} max={900} value={form.rest} onChange={e => setForm({ ...form, rest: e.target.value })} /> seconds</span></label>
      <fieldset className="rt-set"><legend>The bar</legend>
        {["20", "15"].map(b => <label key={b} className="hs-check"><input type="radio" name="rt-bar" checked={form.bar === b} onChange={() => setForm({ ...form, bar: b })} /> {b} kg</label>)}
        <label className="hs-check"><input type="radio" name="rt-bar" checked={form.bar === "own"} onChange={() => setForm({ ...form, bar: "own" })} /> Your own</label>
        {form.bar === "own" && <span className="rt-inline"><input type="number" min={0} max={50} step="any" value={form.own} onChange={e => setForm({ ...form, own: e.target.value })} aria-label="Your bar's weight" /> kg</span>}
      </fieldset>
      <label>Weight step <span><input type="number" min={0.25} max={20} step="any" value={form.step} onChange={e => setForm({ ...form, step: e.target.value })} /> kg</span></label>
      <p className="hs-quiet">One tap of the phone's + or −, and what weights round to for anything not on a bar.</p>
      <fieldset className="rt-set"><legend>Plates you have</legend>
        <table className="hs-table rt-plate-table"><thead><tr><th scope="col">Size</th><th scope="col">How many</th><th scope="col"><span className="hs-hidden">Remove</span></th></tr></thead>
          <tbody>{plates.map((p, i) => <tr key={i}>
            <td><input type="number" min={0} max={50} step="any" value={p.kg} aria-label={`Plate size ${i + 1}`} onChange={e => plate(i, { kg: e.target.value })} /> kg</td>
            <td><input type="number" min={0} max={60} value={p.count} placeholder="plenty" aria-label={`How many ${p.kg || "new"} kg plates`} onChange={e => plate(i, { count: e.target.value })} /></td>
            <td><button type="button" className="space-btn" aria-label={`Remove the ${p.kg || "new"} kg plates`} onClick={() => setPlates(plates.filter((_, j) => j !== i))}>×</button></td>
          </tr>)}</tbody></table>
        <button type="button" className="space-btn" onClick={() => setPlates([...plates, { kg: "", count: "" }])}>Add a plate size</button>
        <p className="hs-quiet">How many of each you have, both sides together; leave it empty for plenty. Loading never asks for more than you have.</p>
      </fieldset>
      <fieldset className="rt-set"><legend>Your step for particular exercises</legend>
        {steps.length > 0 ? <table className="hs-table rt-plate-table"><tbody>{steps.map((s, i) => <tr key={s.id}>
          <td>{s.name}</td>
          <td><input type="number" min={0.25} max={50} step="any" value={s.kg} aria-label={`Step for ${s.name}`} onChange={e => setSteps(steps.map((x, j) => j === i ? { ...x, kg: e.target.value } : x))} /> kg</td>
          <td><button type="button" className="space-btn" aria-label={`Remove the step for ${s.name}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}>×</button></td>
        </tr>)}</tbody></table> : <p className="hs-quiet">None yet: barbell lifts round to your plates, everything else to the weight step.</p>}
        {picking ? <Finder title="Choose an exercise" close={() => pick(false)} chosen={e => { pick(false); if (!steps.some(s => s.id === e.id)) setSteps([...steps, { id: e.id, name: e.name, kg: e.equipment === "dumbbell" ? "1" : e.equipment === "machine" ? "5" : "2.5" }]); }} />
          : <button type="button" className="space-btn" onClick={() => pick(true)}>Add an exercise</button>}
        <p className="hs-quiet">For dumbbells that go up 1 kg, or a machine stack in 5 kg: its weights round to this step, and a rule adds it after a success.</p>
      </fieldset>
      <div className="hs-actions"><button className="space-btn hs-primary" type="submit">Save settings</button><span className="hs-said" role="status">{said}</span></div>
    </form>
  </div>;
}
