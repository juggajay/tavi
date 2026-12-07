// Import and export: bring his history in from the Strong or Hevy apps (or an OpenWeight file), seeing everything
// before it is saved, and take it all out again in open formats. The PC reads the file, matches the names and does the
// arithmetic (src/training/transfer.ts); this page shows what it found and sends his choices.
import { useEffect, useState } from "react";
import { body, dayName, fault, useBody } from "../helpers";
import { ExercisePicker } from "./Picker";
import type { Overview } from "../../../shared/training/types";
import "./transfer.css";

type NameMatch = { name: string; sets: number; match: { id: string; name: string; equipment: string | null } | null; suggestions: { id: string; name: string; equipment: string | null; primary: string[] }[]; guess: { muscle: string | null; equipment: string | null } };
type Preview = { source: "strong" | "hevy" | "openweight"; source_name: string; file_name: string; needs_unit: boolean; sessions: number; sets: number; from: string | null; to: string | null; duplicates: number; skipped_rows: number; warnings: string[]; names: NameMatch[] };
type Done = { batch: string | null; sessions: number; sets: number; skipped: number; own_added: number; words: string };
type ImportRow = { id: string; at: string; source: string; source_name: string; file_name: string; unit: string; sessions: number; sets: number; skipped: number; undone_at: string | null; still: number };
type Choice = { kind: "exercise"; id: string; name: string } | { kind: "own"; muscle: string; equipment: string };
type Exported = { name: string; type: string; text: string; count: number; what: string };

const EQUIPMENT = ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "ez bar", "medicine ball", "exercise ball", "foam roll", "other"];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const MAX_BYTES = 25 * 1024 * 1024;
const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;

export default function Transfer() {
  return <div className="hs-page hx">
    <h2 className="hs-h2">Import and export</h2>
    <ImportBox />
    <Imports />
    <ExportBox />
  </div>;
}

/* ---------- import ---------- */
function ImportBox() {
  const overview = useBody<Overview>("/training", []);
  const muscles = overview.data?.muscles ?? [];
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [unit, setUnit] = useState<"" | "kg" | "lb">("");
  const [choices, setChoices] = useState<Record<string, Choice | undefined>>({});
  const [busy, setBusy] = useState<string | null>(null), [error, setError] = useState<string | null>(null), [done, setDone] = useState<Done | null>(null), [said, say] = useState<string | null>(null);
  const reset = () => { setFile(null); setPreview(null); setUnit(""); setChoices({}); setError(null); };
  const pick = async (f: File | undefined) => {
    if (!f) return;
    reset(); setDone(null); say(null);
    if (f.size > MAX_BYTES) { setError("That file is over 25 MB. Export a shorter date range from the app and bring that in."); return; }
    setBusy("Reading the file");
    try {
      const text = await f.text();
      const p = await body<Preview>("/training/import/preview", "POST", { text, file_name: f.name });
      setFile({ name: f.name, text }); setPreview(p);
      setChoices(Object.fromEntries(p.names.filter(n => n.match).map(n => [n.name, { kind: "exercise", id: n.match!.id, name: n.match!.name }])));
    } catch (e) { setError(fault(e)); } finally { setBusy(null); }
  };
  const open = preview ? preview.names.filter(n => { const c = choices[n.name]; return !c || (c.kind === "own" && !c.muscle); }) : [];
  const ready = !!preview && !open.length && (!preview.needs_unit || !!unit) && preview.sessions > 0;
  const bring = async () => {
    if (!preview || !file || !ready) return;
    const sent: Record<string, unknown> = {};
    for (const n of preview.names) {
      const c = choices[n.name]!;
      if (c.kind === "own") sent[n.name] = { own: { muscle: c.muscle, ...(c.equipment ? { equipment: c.equipment } : {}) } };
      else if (c.id !== n.match?.id) sent[n.name] = { exercise: c.id };
    }
    setBusy(`Bringing in ${count(preview.sets, "set")}`); setError(null);
    try {
      const r = await body<Done>("/training/import", "POST", { text: file.text, file_name: file.name, ...(preview.needs_unit ? { unit } : {}), choices: sent });
      setDone(r); reset();
    } catch (e) { setError(fault(e)); } finally { setBusy(null); }
  };
  const undo = async (batch: string) => {
    try { const r = await body<{ words: string }>(`/training/imports/${batch}`, "DELETE"); setDone(null); say(r.words); } catch (e) { say(fault(e)); }
  };
  return <section className="hs-section" aria-labelledby="hx-import">
    <h3 className="hs-h3" id="hx-import">Bring in your history</h3>
    <p className="hs-quiet">From the Strong or Hevy app's CSV export, or an OpenWeight file. You see everything before anything is saved, and you can take an import back out as one batch.</p>
    <details className="hx-how"><summary>How to export from Strong or Hevy</summary>
      <p><b>Strong:</b> Settings, Export Workout Data, CSV. Save the file somewhere this PC can open, such as by emailing it to yourself.</p>
      <p><b>Hevy:</b> Profile, Settings, Export &amp; Import Data, Export workouts.</p>
    </details>
    <div><label className="space-btn hx-file">Choose a file… <input className="hs-hidden" type="file" accept=".csv,.json,text/csv,application/json" aria-label="Choose a file to bring in" disabled={!!busy} onChange={e => { void pick(e.target.files?.[0]); e.target.value = ""; }} /></label></div>
    {busy && <p className="hs-loading hx-busy" role="status">{busy}…</p>}
    {error && <p className="hs-error" role="alert">{error}</p>}
    <p className="hs-said" role="status">{said}</p>
    {done && <div className="hx-done" role="status">
      <p className="hs-words">{done.words}{done.own_added ? ` ${count(done.own_added, "exercise")} added as your own.` : ""}</p>
      {done.batch && <button className="space-btn" onClick={() => void undo(done.batch!)}>Undo this import</button>}
    </div>}
    {preview && file && <div className="hx-preview" aria-label="What the file holds">
      <p className="hs-words">{`${preview.source_name} file, ${file.name}: ${count(preview.sessions, "session")} and ${count(preview.sets, "set")}`}{preview.from && preview.to ? `, ${dayName(preview.from, { day: "numeric", month: "short", year: "numeric" })} to ${dayName(preview.to, { day: "numeric", month: "short", year: "numeric" })}` : ""}.</p>
      {preview.duplicates > 0 && <p className="hs-quiet">{`${count(preview.duplicates, "session")} already here will be left out.`}</p>}
      {preview.skipped_rows > 0 && <details className="hx-how"><summary>{`${count(preview.skipped_rows, "row")} left out`}</summary><ul className="hs-lines">{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul></details>}
      {preview.skipped_rows === 0 && preview.warnings.length > 0 && <ul className="hs-lines">{preview.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
      {preview.needs_unit && <fieldset className="hx-unit"><legend>{preview.source_name}'s file doesn't say which unit its weights are in. Which did you use there?</legend>
        <label className="hs-check"><input type="radio" name="hx-unit" checked={unit === "kg"} onChange={() => setUnit("kg")} /> Kilograms</label>
        <label className="hs-check"><input type="radio" name="hx-unit" checked={unit === "lb"} onChange={() => setUnit("lb")} /> Pounds (made into kg, to the nearest 0.25)</label>
      </fieldset>}
      <table className="hs-table hx-names"><caption className="hs-quiet">Each exercise in the file, and what it comes in as</caption>
        <thead><tr><th scope="col">In the file</th><th scope="col">Sets</th><th scope="col">Comes in as</th></tr></thead>
        <tbody>{preview.names.map(n => <NameRow key={n.name} n={n} choice={choices[n.name]} muscles={muscles} set={c => setChoices(all => ({ ...all, [n.name]: c }))} />)}</tbody>
      </table>
      <div className="hs-actions">
        <button className="space-btn hs-primary" disabled={!ready || !!busy} onClick={() => void bring()}>{`Import ${count(preview.sessions, "session")}`}</button>
        <button className="space-btn" data-escape onClick={reset}>Cancel</button>
        {!ready && <span className="hs-quiet">{preview.needs_unit && !unit ? "Choose the unit first. " : ""}{open.length ? `Choose what ${open.length === 1 ? "1 name comes" : `${open.length} names come`} in as first.` : ""}</span>}
      </div>
    </div>}
  </section>;
}

function NameRow({ n, choice, muscles, set }: { n: NameMatch; choice: Choice | undefined; muscles: string[]; set: (c: Choice | undefined) => void }) {
  const [finding, setFinding] = useState(false);
  const value = !choice ? "" : choice.kind === "own" ? "own" : choice.id;
  const extra = choice?.kind === "exercise" && !n.suggestions.some(s => s.id === choice.id) ? choice : null;
  const change = (v: string) => {
    if (v === "find") { setFinding(true); return; }
    if (v === "own") { set({ kind: "own", muscle: n.guess.muscle ?? "", equipment: n.guess.equipment ?? "" }); return; }
    const s = n.suggestions.find(x => x.id === v);
    set(s ? { kind: "exercise", id: s.id, name: s.name } : v === "" ? undefined : choice);
  };
  return <>
    <tr className={!choice ? "hx-open" : undefined}>
      <th scope="row">{n.name}</th><td className="hs-num">{n.sets}</td>
      <td><div className="hx-choice">
        <select aria-label={`What ${n.name} comes in as`} value={value} onChange={e => change(e.target.value)}>
          {!choice && <option value="">Choose…</option>}
          {n.suggestions.map(s => <option key={s.id} value={s.id}>{s.name}{s.equipment ? ` (${s.equipment})` : ""}{n.match?.id === s.id ? " · matched" : ""}</option>)}
          {extra && <option value={extra.id}>{extra.name}</option>}
          <option value="find">Find another exercise…</option>
          <option value="own">Add as my own exercise</option>
        </select>
        {choice?.kind === "own" && <>
          <select aria-label={`Main muscle for ${n.name}`} value={choice.muscle} onChange={e => set({ ...choice, muscle: e.target.value })}>
            {!choice.muscle && <option value="">Main muscle…</option>}{muscles.map(m => <option key={m} value={m}>{cap(m)}</option>)}
          </select>
          <select aria-label={`Equipment for ${n.name}`} value={choice.equipment} onChange={e => set({ ...choice, equipment: e.target.value })}>
            <option value="">No equipment given</option>{EQUIPMENT.map(m => <option key={m} value={m}>{cap(m)}</option>)}
          </select>
        </>}
      </div></td>
    </tr>
    {finding && <tr><td colSpan={3}><ExercisePicker chosen={e => { set({ kind: "exercise", id: e.id, name: e.name }); setFinding(false); }} close={() => setFinding(false)} /></td></tr>}
  </>;
}

function Imports() {
  const { data, error, reload } = useBody<{ imports: ImportRow[] }>("/training/imports", ["training"]);
  const [asking, ask] = useState<string | null>(null), [said, say] = useState<string | null>(null);
  const undo = async (id: string) => {
    try { const r = await body<{ words: string }>(`/training/imports/${id}`, "DELETE"); ask(null); say(r.words); void reload(); } catch (e) { say(fault(e)); }
  };
  if (!data?.imports.length) return error ? <p className="hs-error" role="alert">{error}</p> : null;
  return <section className="hs-section" aria-labelledby="hx-imports">
    <h3 className="hs-h3" id="hx-imports">Imports so far</h3>
    <p className="hs-said" role="status">{said}</p>
    <table className="hs-table"><thead><tr><th scope="col">When</th><th scope="col">From</th><th scope="col">Sessions</th><th scope="col">Sets</th><th scope="col"><span className="hs-hidden">Undo</span></th></tr></thead>
      <tbody>{data.imports.map(i => <tr key={i.id}>
        <td>{new Date(i.at).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}</td>
        <td>{i.source_name}{i.file_name ? <small className="hx-file-name"> {i.file_name}</small> : null}</td>
        <td className="hs-num">{i.undone_at ? 0 : i.still}{i.skipped ? <small className="hs-quiet"> ({i.skipped} already in)</small> : null}</td><td className="hs-num">{i.sets}</td>
        <td>{i.undone_at ? <span className="hs-quiet">Taken back</span> : asking === i.id
          ? <span className="hs-ask">{`Take its ${count(i.still, "session")} back out?`} <button className="space-btn" onClick={() => ask(null)}>Keep them</button><button className="space-btn hs-danger" onClick={() => void undo(i.id)}>Take them out</button></span>
          : <button className="space-btn" onClick={() => ask(i.id)}>Undo this import</button>}</td>
      </tr>)}</tbody></table>
  </section>;
}

/* ---------- export ---------- */
const FORMATS: { key: string; label: string; words: string; days: boolean }[] = [
  { key: "openweight", label: "Workouts, OpenWeight", words: "Every workout and set as OpenWeight JSON, an open format other apps can read.", days: true },
  { key: "strong_csv", label: "Workouts, Strong layout", words: "A CSV laid out as Strong exports it, so apps that read Strong files can read it.", days: true },
  { key: "sets_csv", label: "Workouts, one row per set", words: "A plain CSV for a spreadsheet: every set with all its figures.", days: true },
  { key: "routines", label: "Routines, OpenWeight", words: "Your routines as OpenWeight programmes: days, exercises, sets, reps and next weights. The rules that move the weights are Tavi's own and aren't part of the format.", days: false },
  { key: "weight_csv", label: "Body weight", words: "Every weighing with its trend, as a CSV.", days: true },
];
function ExportBox() {
  const [format, setFormat] = useState("openweight"), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const [busy, setBusy] = useState(false), [said, say] = useState<string | null>(null);
  const chosen = FORMATS.find(f => f.key === format)!;
  useEffect(() => { say(null); }, [format]);
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true);
    try {
      const q = new URLSearchParams({ format, ...(chosen.days && from ? { from } : {}), ...(chosen.days && to ? { to } : {}) });
      const r = await body<Exported>(`/training/export?${q}`);
      if (!r.count) { say("There is nothing to export there yet."); return; }
      const link = document.createElement("a");
      link.href = URL.createObjectURL(new Blob([r.text], { type: r.type })); link.download = r.name;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      say(`Saved ${r.name}: ${count(r.count, r.what.replace(/s$/, ""), r.what)}.`);
    } catch (err) { say(fault(err)); } finally { setBusy(false); }
  };
  return <section className="hs-section" aria-labelledby="hx-export">
    <h3 className="hs-h3" id="hx-export">Take it out</h3>
    <p className="hs-quiet">Your record stays on this PC; these save a copy in an open format. Weights are in kilograms; a weight held in each hand stays each hand's.</p>
    <form className="hx-export" onSubmit={e => void save(e)} aria-label="Export">
      <fieldset className="hx-formats"><legend className="hs-hidden">What to export</legend>
        {FORMATS.map(f => <label key={f.key} className="hx-format"><input type="radio" name="hx-format" checked={format === f.key} onChange={() => setFormat(f.key)} /><span><b>{f.label}</b><small>{f.words}</small></span></label>)}
      </fieldset>
      {chosen.days && <div className="hs-inline">
        <label>From <input type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label="From day" /></label>
        <label>To <input type="date" value={to} onChange={e => setTo(e.target.value)} aria-label="To day" /></label>
        <span className="hs-quiet">Leave both empty for everything.</span>
      </div>}
      <div className="hs-actions"><button className="space-btn hs-primary" type="submit" disabled={busy}>Export</button><span className="hs-said" role="status">{said}</span></div>
    </form>
  </section>;
}
