// Choosing an exercise from the library by typing part of its name (the ones he uses come first when nothing is typed).
import { useEffect, useRef, useState } from "react";
import { body, fault } from "../helpers";
import type { ExerciseLine } from "../../../shared/training/types";

export function ExercisePicker({ chosen, close }: { chosen: (e: ExerciseLine) => void; close: () => void }) {
  const [q, setQ] = useState(""), [list, setList] = useState<ExerciseLine[]>([]), [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => void body<{ exercises: ExerciseLine[] }>(`/training/exercises?limit=8${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`)
      .then(r => { if (live) { setList(r.exercises); setError(null); } }, e => { if (live) setError(fault(e)); }), 150);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  return <div className="hs-picker" role="group" aria-label="Add an exercise">
    <input ref={box} type="search" value={q} onChange={e => setQ(e.target.value)} aria-label="Find an exercise" placeholder="Find an exercise: bench, squat, row…" />
    <button className="space-btn" data-escape onClick={close}>Cancel</button>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <ul className="hs-picks">{list.map(e => <li key={e.id}><button className="hs-pick" onClick={() => chosen(e)}><b>{e.name}</b><small>{[e.primary.join(", "), e.equipment].filter(Boolean).join(" · ")}</small></button></li>)}</ul>
  </div>;
}
