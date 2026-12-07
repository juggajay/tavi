// Sessions: every workout, newest first by month, with the one open on the phone at the top (it changes here as he
// ticks sets there). Open one to see and change every set in a table you can work with the keyboard (Tab between
// fields, Enter or leaving a field saves it); add a past workout by hand; delete one (it asks once).
import { useState } from "react";
import { body, dayName, fault, kg, useBody } from "../helpers";
import { ExercisePicker } from "./Picker";
import { SessionWatch } from "../SessionWatch";
import type { Overview, SessionLine, SessionView, SetRow } from "../../../shared/training/types";

export default function Sessions() {
  const [open, setOpen] = useState<string | null>(null);
  if (open) return <SessionPage id={open} close={() => setOpen(null)} />;
  return <SessionList open={setOpen} />;
}

function SessionList({ open }: { open: (id: string) => void }) {
  const overview = useBody<Overview>("/training", ["training"]);
  const list = useBody<{ sessions: SessionLine[] }>("/training/sessions?limit=200", ["training"]);
  const [adding, setAdding] = useState(false);
  const months = new Map<string, SessionLine[]>();
  for (const s of list.data?.sessions ?? []) { const m = dayName(s.day, { month: "long", year: "numeric" }); months.set(m, [...(months.get(m) ?? []), s]); }
  const live = overview.data?.open;
  return <div className="hs-page">
    <div className="hs-head"><h2 className="hs-h2">Sessions</h2><button className="space-btn" onClick={() => setAdding(true)} aria-expanded={adding}>Add a past session</button></div>
    {adding && <PastForm close={() => setAdding(false)} opened={id => { setAdding(false); open(id); }} />}
    {(list.error || overview.error) && <p className="hs-error" role="alert">{list.error ?? overview.error}</p>}
    {live && <button className="hs-live" onClick={() => open(live.session.id)}><b>Open now{live.title !== "Workout" ? `: ${live.title}` : ""}</b><span>{live.words}</span></button>}
    {list.data && !list.data.sessions.length && <p className="hs-quiet">No workouts yet. Start one on the phone, tell your bot what you did, or add a past one here.</p>}
    {[...months].map(([month, sessions]) => <section key={month} className="hs-month" aria-label={month}>
      <h3 className="hs-h3">{month}</h3>
      <ul className="hs-rows">{sessions.map(s => <li key={s.id}><button className="hs-row" onClick={() => open(s.id)}>
        <span className="hs-row-day">{dayName(s.day)}</span><span className="hs-row-main"><b>{s.name}</b><small>{s.exercises.join(", ") || "No sets"}</small></span><span className="hs-row-words">{s.words}</span>
      </button></li>)}</ul>
    </section>)}
  </div>;
}

function PastForm({ close, opened }: { close: () => void; opened: (id: string) => void }) {
  const today = new Date().toLocaleDateString("en-CA"), hourAgo = `${String(Math.max(0, new Date().getHours() - 1)).padStart(2, "0")}:00`;
  const [day, setDay] = useState(today), [time, setTime] = useState(hourAgo), [minutes, setMinutes] = useState("60"), [name, setName] = useState(""), [said, say] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    try { const v = await body<SessionView>("/training/sessions", "POST", { day, time, minutes: Number(minutes) || undefined, ...(name.trim() ? { name: name.trim() } : {}) }); opened(v.session.id); }
    catch (err) { say(fault(err)); }
  };
  return <form className="hs-form" onSubmit={save} aria-label="Add a past session">
    <label>Day <input type="date" value={day} max={today} onChange={e => setDay(e.target.value)} required /></label>
    <label>Started <input type="time" value={time} onChange={e => setTime(e.target.value)} required /></label>
    <label>Minutes <input type="number" min={1} max={600} value={minutes} onChange={e => setMinutes(e.target.value)} /></label>
    <label>Name <input value={name} onChange={e => setName(e.target.value)} placeholder="Workout" /></label>
    <button className="space-btn hs-primary" type="submit">Add session</button><button className="space-btn" type="button" data-escape onClick={close}>Cancel</button>
    {said && <p className="hs-error" role="alert">{said}</p>}
  </form>;
}

const KINDS: [SetRow["kind"], string][] = [["warmup", "Warm-up"], ["work", "Work"], ["drop", "Drop"], ["failure", "To failure"]];
/** A field that saves when you leave it or press Enter, only if it changed. Remade when the PC's value changes. */
function Field({ value, label, commit, type = "number", step, wide }: { value: string; label: string; commit: (v: string) => void; type?: string; step?: string; wide?: boolean }) {
  return <input key={value} className={wide ? "hs-field hs-field--wide" : "hs-field"} type={type} step={step} defaultValue={value} aria-label={label}
    onBlur={e => { if (e.target.value !== value) commit(e.target.value); }}
    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />;
}

function SessionPage({ id, close }: { id: string; close: () => void }) {
  const { data: v, error, setData, reload } = useBody<SessionView>(`/training/sessions/${id}`, ["training"]);
  const [said, say] = useState<string | null>(null), [asking, ask] = useState(false), [picking, pick] = useState(false);
  const run = async <T,>(fn: () => Promise<T>, after?: (value: T) => void) => { try { const value = await fn(); say(null); after?.(value); } catch (e) { say(fault(e)); void reload(); } };
  // A finished workout from a routine: a change to its sets works its rule out again (the PC says what changed).
  const tell = (r: { replanned?: string[]; bests?: { words: string }[] }) => { const words = [...(r.replanned ?? []), ...(r.bests?.[0] ? [r.bests[0].words] : [])].join(" "); if (words) say(words); };
  const patchSet = (s: SetRow, data: Record<string, unknown>) => run(() => body<{ view: SessionView; bests: { words: string }[]; replanned?: string[] }>(`/training/sets/${s.id}`, "PATCH", data), r => { setData(r.view); tell(r); });
  const patch = (data: Record<string, unknown>) => run(() => body<{ kept: boolean; view?: SessionView; words: string }>(`/training/sessions/${id}`, "PATCH", data), r => { if (r.view) setData(r.view); else { close(); } });
  const num = (raw: string) => raw.trim() === "" ? null : Number(raw.replace(",", "."));
  if (!v) return <div className="hs-page"><button className="space-btn" data-escape onClick={close}>‹ Back to sessions</button><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Opening the workout"}</p></div>;
  const s = v.session, done = s.state === "done";
  const start = new Date(s.started_at), time = start.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  return <div className="hs-page hs-session" aria-label={`Workout on ${dayName(s.local_day)}`}>
    <div className="hs-head">
      <button className="space-btn" data-escape onClick={close}>‹ Back to sessions</button>
      <span className="hs-state">{done ? dayName(s.local_day, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : "Open now, on the phone"}</span>
    </div>
    <div className="hs-session-head">
      <label className="hs-label">Name <Field type="text" wide value={s.name} label="Workout name" commit={x => void patch({ name: x })} /></label>
      {done && <>
        <label className="hs-label">Day <Field type="date" value={s.local_day} label="Day" commit={x => x && void patch({ day: x })} /></label>
        <label className="hs-label">Started <Field type="time" value={time} label="Started at" commit={x => x && void patch({ time: x })} /></label>
        <label className="hs-label">Minutes <Field value={v.totals.minutes === null ? "" : String(v.totals.minutes)} label="Minutes" commit={x => void patch({ minutes: x.trim() ? Math.max(1, Math.round(Number(x))) : null })} /></label>
      </>}
    </div>
    <p className="hs-words">{v.words}{v.totals.volume_kg ? ` ${kg(v.totals.volume_kg)} kg lifted.` : ""}</p>
    {done && <SessionWatch id={id} />}
    <p className="hs-said" role="status">{said}</p>
    {v.exercises.map(ex => { const plan = ex.plan, work = ex.sets.filter(x => x.kind !== "warmup"); return <section key={ex.exercise.id} className="hs-ex" aria-label={ex.exercise.name}>
      <div className="hs-ex-head"><h3 className="hs-h3">{ex.exercise.name}</h3>{ex.last && <span className="hs-quiet">{ex.last.words}</span>}
        <button className="space-btn" onClick={() => void run(() => body<SessionView & { replanned?: string[] }>(`/training/sessions/${id}/exercises/${ex.exercise.id}`, "DELETE"), r => { setData(r); tell(r); })} aria-label={`Remove ${ex.exercise.name} from this workout`}>Remove</button></div>
      {plan && <p className="hs-plan" data-plan>{`Planned: ${plan.what}. ${plan.why}`}</p>}
      <table className="hs-table hs-sets">
        <thead><tr><th scope="col">Set</th>{plan && <th scope="col">Target</th>}<th scope="col">Kind</th><th scope="col">kg{ex.exercise.per_side ? " each" : ""}</th><th scope="col">Reps</th><th scope="col">Effort</th><th scope="col">Done</th><th scope="col"><span className="hs-hidden">Remove</span></th></tr></thead>
        <tbody>{ex.sets.map((set, i) => {
          const n = `set ${i + 1} of ${ex.exercise.name}`;
          const t = plan && set.kind !== "warmup" ? plan.targets[work.indexOf(set)] : undefined;
          return <tr key={set.id} data-set={set.id} className={set.done_at ? "is-done" : ""}>
            <td className="hs-num">{i + 1}</td>
            {plan && <td className="hs-num hs-target" aria-label={`Target, ${n}`}>{t ? `${t.kg === null ? "" : `${kg(t.kg)} × `}${t.reps}${t.amrap ? "+" : ""}` : set.kind === "warmup" ? "Warm-up" : ""}</td>}
            <td><select aria-label={`Kind, ${n}`} value={set.kind} onChange={e => void patchSet(set, { kind: e.target.value })}>{KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></td>
            <td><Field value={kg(set.kg)} step="any" label={`Weight, ${n}`} commit={x => void patchSet(set, { kg: num(x) })} /></td>
            <td><Field value={set.reps === null ? "" : String(set.reps)} label={`Reps, ${n}`} commit={x => void patchSet(set, { reps: num(x) === null ? null : Math.round(num(x)!) })} /></td>
            <td><Field value={set.effort === null ? "" : String(set.effort)} step="0.5" label={`Effort, ${n}`} commit={x => void patchSet(set, { effort: num(x) })} /></td>
            <td><input type="checkbox" key={String(!!set.done_at)} aria-label={`Done, ${n}`} defaultChecked={!!set.done_at} onChange={e => void patchSet(set, { done: e.target.checked })} /></td>
            <td><button className="space-btn" aria-label={`Remove ${n}`} onClick={() => void run(() => body<{ view: SessionView; replanned?: string[] }>(`/training/sets/${set.id}`, "DELETE"), r => { setData(r.view); tell(r); })}>×</button></td>
          </tr>;
        })}</tbody>
      </table>
      <button className="space-btn" onClick={() => { const last = ex.sets.at(-1); void run(() => body<{ view: SessionView; replanned?: string[] }>(`/training/sessions/${id}/sets`, "POST", { exercise: ex.exercise.id, kg: last?.kg ?? null, reps: last?.reps ?? null, done }), r => { setData(r.view); tell(r); }); }}>Add set</button>
    </section>; })}
    {picking ? <ExercisePicker close={() => pick(false)} chosen={e => { pick(false); void run(() => body<{ view: SessionView }>(`/training/sessions/${id}/sets`, "POST", { exercise: e.id, done, reps: null }), r => setData(r.view)); }} />
      : <button className="space-btn" onClick={() => pick(true)}>Add exercise</button>}
    <label className="hs-label hs-notes">Notes <textarea key={s.notes} defaultValue={s.notes} rows={3} aria-label="Notes" onBlur={e => { if (e.target.value !== s.notes) void patch({ notes: e.target.value }); }} /></label>
    <div className="hs-actions">
      {done ? <button className="space-btn" onClick={() => void patch({ state: "open" })}>Open again</button> : <button className="space-btn hs-primary" onClick={() => void patch({ state: "done" })}>Finish</button>}
      {asking ? <span className="hs-ask">Delete this workout and its sets for good? <button className="space-btn" onClick={() => ask(false)}>Keep it</button><button className="space-btn hs-danger" onClick={() => void run(() => body(`/training/sessions/${id}`, "DELETE"), close)}>Delete it</button></span>
        : <button className="space-btn hs-danger" onClick={() => ask(true)}>Delete workout</button>}
    </div>
  </div>;
}
