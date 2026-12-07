// Programmes: every lift in the active routine, day by day: its rule, where the rule stands (a 5/3/1 week and training
// max, a GZCLP stage, misses at this weight), the next target with the rule's sentence, his own next weight or training
// max (it becomes the new base), Start again, and the history of every change with its sentence, newest first.
import { useState } from "react";
import { body, dayName, fault, useBody } from "../helpers";
import { Field, fig, figure } from "./bits";
import type { Programmes as ProgrammesView } from "../../../shared/training/types";
import "./routines.css";

type Lift = ProgrammesView["slots"][number];
export default function Programmes() {
  const { data, error, reload } = useBody<ProgrammesView>("/training/programmes", ["training"]);
  const [said, say] = useState<string | null>(null);
  const put = async (s: Lift, change: Record<string, unknown>, words?: string) => {
    try { await body(`/training/slots/${s.id}/state`, "PUT", change); say(words ?? null); void reload(); } catch (e) { say(fault(e)); }
  };
  if (!data) return <div className="hs-page"><h2 className="hs-h2">Programmes</h2><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Loading"}</p></div>;
  if (!data.routine) return <div className="hs-page"><h2 className="hs-h2">Programmes</h2><p className="hs-quiet">{data.words} Set one active under Routines and each of its lifts shows here with its rule.</p></div>;
  const days = new Map<string, Lift[]>();
  for (const s of data.slots) days.set(s.day_name, [...(days.get(s.day_name) ?? []), s]);
  return <div className="hs-page rt-programmes">
    <div className="hs-head"><h2 className="hs-h2">Programmes</h2><span className="hs-quiet">{data.routine.name}</span></div>
    {(error || said) && <p className={error ? "hs-error" : "hs-said"} role={error ? "alert" : "status"}>{error ?? said}</p>}
    {!data.slots.length && <p className="hs-quiet">This routine has no exercises yet.</p>}
    {[...days].map(([day, lifts]) => <section key={day} className="rt-prog-day" aria-label={day}>
      <h3 className="hs-h3">{day}</h3>
      {lifts.map(s => {
        const kg = s.next.sets.find(t => t.kg !== null)?.kg ?? null, wave = s.next.sets.some(t => t.pct !== undefined);
        return <article key={s.id} className="rt-prog" aria-label={`${s.exercise.name}, ${day}`}>
          <header className="rt-prog-head"><b>{s.exercise.name}</b><span className="hs-tag">{s.rule_name}{s.tier ? `, tier ${s.tier}` : ""}</span></header>
          <p className="rt-next"><b>Next: {s.next.what}{kg !== null && !wave ? ` at ${fig(kg)} kg` : ""}.</b> {s.next.why}</p>
          {wave && <p className="hs-quiet rt-wave">{s.next.sets.map(t => `${t.kg === null ? "–" : fig(t.kg)} x ${t.reps}${t.amrap ? "+" : ""}`).join(", ")}</p>}
          {s.state_words && <p className="hs-quiet">{s.state_words}</p>}
          <div className="hs-inline">
            {s.rule === "531"
              ? <label>Training max <Field value={fig(s.state.tm)} placeholder="none yet" step="any" label={`Training max, ${s.exercise.name}, ${day}`} commit={x => void put(s, { tm: figure(x) }, "Training max changed.")} /> kg</label>
              : <label>Next weight <Field value={fig(s.state.kg)} placeholder="find it" step="any" label={`Next weight, ${s.exercise.name}, ${day}`} commit={x => void put(s, { kg: figure(x) }, "Next weight changed.")} /> kg</label>}
            <button className="space-btn" onClick={() => void put(s, { reset: true }, `${s.exercise.name} starts again from its start weight.`)}>Start again</button>
          </div>
          <div className="rt-history">
            <h4>History</h4>
            {s.log.length ? <ol aria-label={`History of ${s.exercise.name}`}>{s.log.map((l, i) => <li key={i}><span className="rt-history-day">{dayName(l.day)}</span>
              <span>{l.words}{l.from_workout ? "" : l.kind === "override" ? " (yours)" : ""}</span></li>)}</ol>
              : <p className="hs-quiet">No changes yet. After a workout from this routine, what its rule decided shows here.</p>}
          </div>
        </article>;
      })}
    </section>)}
    <details className="rt-rules"><summary>The progression rules in plain words</summary><dl>{data.rules.map(r => <div key={r.key}><dt>{r.name}</dt><dd>{r.words}</dd></div>)}</dl></details>
  </div>;
}
