// Routines: his routines (the active one first), made from a template or empty, copied, put away or brought back, set
// active; and the routine editor: the schedule (set weekdays, or in turn), the days as tabs, each day's exercises as rows
// to drag by their grip (or move with the keyboard), every setting a slot has, an exercise finder with filters and
// pictures (Swap offers the same main muscle first), each slot's next target and why; beside it what the routine adds
// up to each week: sets for each main muscle (under about 4 marked light, as general information) and each session's
// length. Every figure comes from the PC.
import { useState } from "react";
import { body, fault, useBody } from "../helpers";
import { cap, Field, fig, figure, Finder } from "./bits";
import type { RoutineList, RoutineView, SlotView } from "../../../shared/training/types";
import { RULE_NAMES } from "../../../../../src/training/words";
import "./routines.css";

const WEEK = [1, 2, 3, 4, 5, 6, 0], DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const RULES = ["double", "linear", "531", "gzclp", "none"] as const;
const whole = (raw: string) => { const n = figure(raw); return n === null ? null : Math.round(n); };

export default function Routines() {
  const [open, setOpen] = useState<string | null>(null);
  if (open) return <RoutineEditor key={open} id={open} close={() => setOpen(null)} open={setOpen} />;
  return <RoutineList open={setOpen} />;
}

function RoutineList({ open }: { open: (id: string) => void }) {
  const { data, error, reload } = useBody<RoutineList>("/training/routines", ["training"]);
  const [making, setMaking] = useState<"" | "template" | "empty">(""), [template, setTemplate] = useState(""), [name, setName] = useState("");
  const [said, say] = useState<string | null>(null), [showAway, setShowAway] = useState(false);
  const run = async (fn: () => Promise<unknown>, words?: string) => { try { await fn(); say(words ?? null); void reload(); } catch (e) { say(fault(e)); } };
  const key = template || data?.templates[0]?.key || "", chosen = data?.templates.find(t => t.key === key);
  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const v = await body<RoutineView>("/training/routines", "POST", making === "template" ? { template: key, ...(name.trim() ? { name: name.trim() } : {}) } : { name: name.trim() || "My routine", days: [{ name: "Day 1" }] });
      open(v.routine.id);
    } catch (err) { say(fault(err)); }
  };
  const shown = (data?.routines ?? []).filter(r => showAway || !r.archived), away = (data?.routines ?? []).filter(r => r.archived).length;
  return <div className="hs-page">
    <div className="hs-head"><h2 className="hs-h2">Routines</h2>
      <span className="hs-actions">
        <button className="space-btn" aria-expanded={making === "template"} onClick={() => setMaking("template")}>New from a template</button>
        <button className="space-btn" aria-expanded={making === "empty"} onClick={() => setMaking("empty")}>New empty routine</button>
      </span></div>
    {making && <form className="hs-form rt-make" onSubmit={make} aria-label={making === "template" ? "New from a template" : "New empty routine"}>
      {making === "template" && <label>Template <select value={key} onChange={e => setTemplate(e.target.value)}>{data?.templates.map(t => <option key={t.key} value={t.key}>{t.name}</option>)}</select></label>}
      <label>Name <input value={name} onChange={e => setName(e.target.value)} placeholder={making === "template" ? chosen?.name ?? "" : "My routine"} maxLength={80} /></label>
      <button className="space-btn hs-primary" type="submit">Make routine</button>
      <button className="space-btn" type="button" data-escape onClick={() => setMaking("")}>Cancel</button>
      {making === "template" && chosen && <p className="hs-quiet rt-template-words">{chosen.words}</p>}
    </form>}
    {(error || said) && <p className={error ? "hs-error" : "hs-said"} role={error ? "alert" : "status"}>{error ?? said}</p>}
    {data && !data.routines.length && <p className="hs-quiet">No routines yet. Start from a template or an empty one, and change anything you like. The first one you make is the one you're on.</p>}
    <ul className="rt-list">{shown.map(r => <li key={r.id} className={r.archived ? "rt-routine is-away" : "rt-routine"}>
      <button className="hs-row rt-open" onClick={() => open(r.id)}>
        <span className="hs-row-main"><b>{r.name}{r.active && <small className="hs-tag rt-active">Active</small>}{r.archived && <small className="hs-tag">Put away</small>}</b><small>{r.words}</small></span>
        <span className="hs-row-words">{r.days.length} {r.days.length === 1 ? "day" : "days"}, {r.slots} {r.slots === 1 ? "exercise" : "exercises"}</span>
      </button>
      <span className="rt-row-actions">
        {!r.active && !r.archived && <button className="space-btn" aria-label={`Set ${r.name} active`} onClick={() => void run(() => body(`/training/routines/${r.id}`, "PATCH", { active: true }), `${r.name} is the one you're on now.`)}>Set active</button>}
        <button className="space-btn" aria-label={`Copy ${r.name}`} onClick={() => void run(async () => open((await body<RoutineView>(`/training/routines/${r.id}/copy`, "POST")).routine.id))}>Copy</button>
        <button className="space-btn" aria-label={`${r.archived ? "Bring back" : "Put away"} ${r.name}`} onClick={() => void run(() => body(`/training/routines/${r.id}`, "PATCH", { archived: !r.archived }), r.archived ? `${r.name} is back.` : `${r.name} is put away.`)}>{r.archived ? "Bring back" : "Put away"}</button>
      </span>
    </li>)}</ul>
    {away > 0 && <label className="hs-check"><input type="checkbox" checked={showAway} onChange={e => setShowAway(e.target.checked)} /> Show put-away routines ({away})</label>}
    {data && <details className="rt-rules"><summary>The progression rules in plain words</summary><dl>{data.rules.map(r => <div key={r.key}><dt>{r.name}</dt><dd>{r.words}</dd></div>)}</dl></details>}
  </div>;
}

function RoutineEditor({ id, close, open }: { id: string; close: () => void; open: (id: string) => void }) {
  const { data: v, error, setData, reload } = useBody<RoutineView>(`/training/routines/${id}`, ["training"]);
  const [dayId, setDay] = useState<string | null>(null), [said, say] = useState<string | null>(null);
  const [adding, setAdding] = useState(false), [swapping, setSwapping] = useState<SlotView | null>(null), [asking, ask] = useState(false), [drag, setDrag] = useState<string | null>(null);
  const run = async (fn: () => Promise<RoutineView>, words?: string) => { try { setData(await fn()); say(words ?? null); } catch (e) { say(fault(e)); void reload(); } };
  const patch = (data: Record<string, unknown>, words?: string) => run(() => body(`/training/routines/${id}`, "PATCH", data), words);
  const patchDay = (day: string, data: Record<string, unknown>, words?: string) => run(() => body(`/training/days/${day}`, "PATCH", data), words);
  const patchSlot = (s: SlotView, data: Record<string, unknown>, words?: string) => run(() => body(`/training/slots/${s.id}`, "PATCH", data), words);
  if (!v) return <div className="hs-page"><button className="space-btn" data-escape onClick={close}>‹ Back to routines</button><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Opening the routine"}</p></div>;
  const r = v.routine, day = v.days.find(d => d.id === dayId) ?? v.days[0] ?? null;
  const top = Math.max(1, ...v.summary.muscles.map(m => m.sets));
  /** The day's exercises with one moved to where another is. */
  const moved = (from: string, to: string) => { const list = day!.slots.map(s => s.id), i = list.indexOf(from), j = list.indexOf(to); if (i < 0 || j < 0 || i === j) return null; list.splice(j, 0, ...list.splice(i, 1)); return list; };
  const reorder = (from: string, to: string) => { const order = moved(from, to); if (order) void patchDay(day!.id, { order }, "Moved."); };
  return <div className="hs-page rt-editor" aria-label={`Routine: ${r.name}`}>
    <div className="hs-head">
      <button className="space-btn" data-escape onClick={close}>‹ Back to routines</button>
      <span className="hs-actions">
        {r.active ? <span className="hs-tag rt-active">Active</span> : <button className="space-btn hs-primary" onClick={() => void patch({ active: true }, `${r.name} is the one you're on now.`)}>Set active</button>}
        <button className="space-btn" onClick={() => void body<RoutineView>(`/training/routines/${id}/copy`, "POST").then(x => open(x.routine.id), e => say(fault(e)))}>Copy</button>
        <button className="space-btn" onClick={() => void patch({ archived: !r.archived }, r.archived ? "Brought back." : "Put away. It stays here; Bring back undoes it.")}>{r.archived ? "Bring back" : "Put away"}</button>
      </span>
    </div>
    <p className="hs-said" role="status">{said}</p>
    <div className="rt-layout">
      <div className="rt-main">
        <div className="hs-session-head">
          <label className="hs-label">Name <Field type="text" className="hs-field--wide" value={r.name} label="Routine name" commit={x => { if (x.trim()) void patch({ name: x.trim() }); }} /></label>
          <label className="hs-label rt-notes">Notes <textarea key={r.notes} defaultValue={r.notes} rows={2} aria-label="Routine notes" onBlur={e => { if (e.target.value !== r.notes) void patch({ notes: e.target.value }); }} /></label>
        </div>
        <fieldset className="rt-schedule"><legend>Schedule</legend>
          <label className="hs-check"><input type="radio" name={`schedule-${id}`} key={`w-${r.schedule}`} defaultChecked={r.schedule === "weekdays"} onChange={() => void patch({ schedule: "weekdays" })} /> Set weekdays</label>
          <label className="hs-check"><input type="radio" name={`schedule-${id}`} key={`r-${r.schedule}`} defaultChecked={r.schedule === "rotation"} onChange={() => void patch({ schedule: "rotation" })} /> In turn: the next day each time you train</label>
          {r.schedule === "rotation" && <span className="rt-inline">
            <label className="rt-mini">Sessions a week <Field value={fig(r.per_week)} placeholder={String(v.days.length)} min={1} max={14} label="Sessions a week" commit={x => void patch({ per_week: whole(x) })} /></label>
            {v.days.length > 0 && <label className="rt-mini">Next up <select aria-label="Next up" value={r.next_day ?? ""} onChange={e => void patch({ next_day: e.target.value })}>{v.days.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
          </span>}
          <span className="hs-quiet">{r.words}</span>
        </fieldset>
        <div className="rt-days" role="tablist" aria-label="Days">
          {v.days.map(d => <button key={d.id} role="tab" aria-selected={d.id === day?.id} onClick={() => { setDay(d.id); ask(false); setAdding(false); }}>{d.name}</button>)}
          <button className="space-btn rt-add-day" onClick={() => void run(async () => { const x = await body<RoutineView>(`/training/routines/${id}/days`, "POST", { name: `Day ${v.days.length + 1}` }); setDay(x.days.at(-1)!.id); return x; }, "Day added.")}>Add day</button>
        </div>
        {!day && <p className="hs-quiet">No days yet. Add a day, then its exercises.</p>}
        {day && <section className="rt-day" role="tabpanel" aria-label={day.name}>
          <div className="rt-day-head">
            <label className="hs-label">Day name <Field type="text" value={day.name} label="Day name" commit={x => { if (x.trim()) void patchDay(day.id, { name: x.trim() }); }} /></label>
            {r.schedule === "weekdays" && <fieldset className="rt-weekdays"><legend>On</legend>
              {WEEK.map(w => <label key={w} className="hs-check"><input type="checkbox" key={`${day.id}-${day.weekdays.join()}`} defaultChecked={day.weekdays.includes(w)} onChange={e => void patchDay(day.id, { weekdays: e.target.checked ? [...day.weekdays, w] : day.weekdays.filter(x => x !== w) })} /> {DAY[w]}</label>)}
            </fieldset>}
            {asking ? <span className="hs-ask">Remove {day.name} and its exercises? <button className="space-btn" onClick={() => ask(false)}>Keep it</button>
              <button className="space-btn hs-danger" onClick={() => { ask(false); setDay(null); void run(() => body(`/training/days/${day.id}`, "DELETE"), "Day removed."); }}>Remove it</button></span>
              : <button className="space-btn hs-danger" onClick={() => ask(true)}>Remove day</button>}
          </div>
          <ol className="rt-slots" aria-label={`Exercises on ${day.name}`}>{day.slots.map((s, i) => <SlotRow key={s.id} s={s} first={i === 0} last={i === day.slots.length - 1}
            patch={(data, words) => void patchSlot(s, data, words)} swap={() => { setAdding(false); setSwapping(s); }}
            remove={() => void run(() => body(`/training/slots/${s.id}`, "DELETE"), `${s.exercise.name} removed.`)}
            move={by => { const to = day.slots[i + by]; if (to) reorder(s.id, to.id); }}
            dragStart={() => setDrag(s.id)} drop={() => { if (drag) reorder(drag, s.id); setDrag(null); }} />)}</ol>
          {!day.slots.length && <p className="hs-quiet">No exercises on this day yet.</p>}
          {swapping && <Finder title={`Swap ${swapping.exercise.name}`} muscle={swapping.exercise.primary[0]} close={() => setSwapping(null)}
            chosen={e => { const s = swapping; setSwapping(null); void patchSlot(s, { exercise: e.id }, `${e.name} in place of ${s.exercise.name}.`); }} />}
          {adding ? <Finder title={`Add an exercise to ${day.name}`} close={() => setAdding(false)}
            chosen={e => { setAdding(false); void run(() => body(`/training/days/${day.id}/slots`, "POST", { exercise: e.id, warmups: e.equipment === "barbell" }), `${e.name} added.`); }} />
            : !swapping && <button className="space-btn" onClick={() => setAdding(true)}>Add exercise</button>}
        </section>}
      </div>
      <aside className="rt-summary" aria-label="Each week">
        <h3 className="hs-h3">Each week</h3>
        <p className="hs-quiet">{fig(v.summary.sessions_a_week)} {v.summary.sessions_a_week === 1 ? "session" : "sessions"} a week</p>
        {v.summary.muscles.length ? <ul className="rt-bars" aria-label="Sets a week for each main muscle">{v.summary.muscles.map(m => <li key={m.muscle} className={m.light ? "is-light" : ""}>
          <span className="rt-bar-name">{cap(m.muscle)}</span><span className="rt-bar" aria-hidden="true"><span style={{ width: `${(m.sets / top) * 100}%` }} /></span>
          <span className="rt-bar-n">{fig(m.sets)}{m.light ? " · light" : ""}</span></li>)}</ul>
          : <p className="hs-quiet">Add exercises to see the sets each muscle gets.</p>}
        <p className="hs-quiet">{v.summary.words}</p>
        <h3 className="hs-h3">Each session</h3>
        <ul className="rt-lengths">{v.summary.days.map(d => <li key={d.id}>{d.name}: about {d.minutes} min</li>)}</ul>
        <p className="hs-quiet">An estimate: 40 seconds a set, the warm-ups, and your rests.</p>
      </aside>
    </div>
  </div>;
}

function SlotRow({ s, first, last, patch, swap, remove, move, dragStart, drop }: {
  s: SlotView; first: boolean; last: boolean; patch: (data: Record<string, unknown>, words?: string) => void; swap: () => void; remove: () => void;
  move: (by: number) => void; dragStart: () => void; drop: () => void;
}) {
  const n = s.exercise.name, fixed = s.rule === "531" || s.rule === "gzclp", kg = s.next.sets.find(t => t.kg !== null)?.kg ?? null;
  const [over, setOver] = useState(false);
  return <li className={over ? "rt-slot is-over" : "rt-slot"} data-slot={s.id} aria-label={n}
    onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; setOver(true); }} onDragLeave={() => setOver(false)}
    onDrop={e => { e.preventDefault(); setOver(false); drop(); }}>
    <div className="rt-slot-top">
      <span className="rt-grip" draggable title="Drag to reorder" aria-hidden="true"
        onDragStart={e => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", s.id); const row = e.currentTarget.closest("li"); if (row) e.dataTransfer.setDragImage(row, 24, 24); dragStart(); }}>⠿</span>
      {s.exercise.picture ? <img className="hs-thumb" src={s.exercise.picture} alt="" loading="lazy" /> : <span className="hs-thumb" />}
      <span className="rt-slot-name"><b>{n}</b>
        <small>{[s.exercise.primary.join(", "), s.exercise.equipment].filter(Boolean).join(" · ")}{s.exercise.per_side ? " · each hand" : ""}</small>
        <button className="rt-link" onClick={swap} aria-label={`Swap ${n}`}>Swap</button></span>
      {fixed ? <span className="rt-fixed">{s.next.what}</span> : <>
        <label className="rt-mini">Sets <Field value={String(s.sets)} min={1} max={20} label={`Sets, ${n}`} commit={x => { const k = whole(x); if (k) patch({ sets: k }); }} /></label>
        <label className="rt-mini">Reps <Field value={String(s.reps)} min={1} max={100} label={`Reps, ${n}`} commit={x => { const k = whole(x); if (k) patch({ reps: k }); }} /></label>
        <label className="rt-mini">to <Field value={fig(s.reps_max)} placeholder="–" min={1} max={100} label={`Top of the rep range, ${n}`} commit={x => patch({ reps_max: whole(x) })} /></label>
      </>}
      <label className="rt-mini">Rule <select aria-label={`Rule, ${n}`} value={s.rule} onChange={e => patch({ rule: e.target.value })}>{RULES.map(k => <option key={k} value={k}>{RULE_NAMES[k]}</option>)}</select></label>
      {s.rule === "gzclp" && <label className="rt-mini">Tier <select aria-label={`Tier, ${n}`} value={s.tier ?? 1} onChange={e => patch({ tier: Number(e.target.value) })}>{[1, 2, 3].map(t => <option key={t} value={t}>{t}</option>)}</select></label>}
      {s.rule === "531"
        ? <label className="rt-mini">One-rep max <Field value={fig(s.one_rm)} placeholder="from record" step="any" label={`One-rep max, ${n}`} commit={x => patch({ one_rm: figure(x) })} /> kg</label>
        : <label className="rt-mini">Start <Field value={fig(s.start_kg)} placeholder="find it" step="any" label={`Start weight, ${n}`} commit={x => patch({ start_kg: figure(x) })} /> kg</label>}
      <span className="rt-slot-actions">
        <button className="space-btn" disabled={first} aria-label={`Move ${n} up`} onClick={() => move(-1)}>↑</button>
        <button className="space-btn" disabled={last} aria-label={`Move ${n} down`} onClick={() => move(1)}>↓</button>
        <button className="space-btn hs-danger" aria-label={`Remove ${n}`} onClick={remove}>×</button>
      </span>
    </div>
    <div className="rt-slot-more">
      <label className="rt-mini">Step <Field value={fig(s.step_kg)} placeholder={fig(s.step)} step="any" label={`Step, ${n}`} commit={x => patch({ step_kg: figure(x) || null })} /> kg</label>
      <label className="rt-mini">Rest <Field value={fig(s.rest_seconds)} placeholder={String(s.rest)} min={10} max={900} label={`Rest, ${n}`} commit={x => patch({ rest_seconds: whole(x) })} /> s</label>
      <label className="hs-check"><input type="checkbox" key={`w-${s.warmups}`} defaultChecked={s.warmups} aria-label={`Warm-ups, ${n}`} onChange={e => patch({ warmups: e.target.checked })} /> Warm-ups</label>
      {!fixed && <label className="hs-check"><input type="checkbox" key={`a-${s.amrap}`} defaultChecked={s.amrap} aria-label={`Last set as many as you can, ${n}`} onChange={e => patch({ amrap: e.target.checked })} /> Last set as many as you can</label>}
      <label className="rt-mini">Superset <Field type="text" className="rt-letter" value={s.superset} placeholder="–" label={`Superset letter, ${n}`} commit={x => patch({ superset: x.trim().slice(0, 1).toUpperCase() })} /></label>
      <label className="rt-mini rt-note">Note <Field type="text" value={s.note} label={`Note, ${n}`} commit={x => patch({ note: x.slice(0, 300) })} /></label>
    </div>
    <p className="rt-next"><b>Next: {s.next.what}{kg !== null ? ` at ${fig(kg)} kg` : ""}.</b> {s.next.why}{s.state_words ? ` ${s.state_words}` : ""}</p>
  </li>;
}
