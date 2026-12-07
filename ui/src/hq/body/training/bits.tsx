// Small pieces the gym's set-up pages share: a field that saves when you leave it or press Enter (only if it changed,
// remade when the PC's value changes), and an exercise finder with search, muscle and equipment filters and pictures.
import { useEffect, useRef, useState } from "react";
import { body, fault } from "../helpers";
import type { ExerciseLine } from "../../../shared/training/types";

export const EQUIPMENT = ["barbell", "dumbbell", "cable", "machine", "bodyweight", "kettlebell", "band", "ez bar", "medicine ball", "exercise ball", "other"];
export const MUSCLES = ["abdominals", "abductors", "adductors", "biceps", "calves", "chest", "forearms", "glutes", "hamstrings", "lats", "lower back", "middle back", "neck", "quadriceps", "shoulders", "traps", "triceps"];
export const cap = (s: string) => s ? s[0].toUpperCase() + s.slice(1) : s;
/** A typed figure: empty is none. */
export const figure = (raw: string) => raw.trim() === "" ? null : Number(raw.replace(",", "."));
export const fig = (n: number | null | undefined) => n === null || n === undefined ? "" : String(Math.round(n * 100) / 100);

export function Field({ value, label, commit, type = "number", step, placeholder, className = "", min, max }: {
  value: string; label: string; commit: (v: string) => void; type?: string; step?: string; placeholder?: string; className?: string; min?: number; max?: number;
}) {
  return <input key={value} className={`hs-field rt-field ${className}`} type={type} step={step} min={min} max={max} defaultValue={value} placeholder={placeholder} aria-label={label}
    onBlur={e => { if (e.target.value !== value) commit(e.target.value); }}
    onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); (e.target as HTMLInputElement).blur(); } }} />;
}

/** Find an exercise: words, a muscle and equipment; the ones he uses come first when nothing is typed. */
export function Finder({ chosen, close, title, muscle: start = "" }: { chosen: (e: ExerciseLine) => void; close: () => void; title: string; muscle?: string }) {
  const [q, setQ] = useState(""), [muscle, setMuscle] = useState(start), [gear, setGear] = useState("");
  const [list, setList] = useState<ExerciseLine[] | null>(null), [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { box.current?.focus(); }, []);
  useEffect(() => {
    let live = true;
    const p = new URLSearchParams({ limit: "40", ...(q.trim() ? { q: q.trim() } : {}), ...(muscle ? { muscle } : {}), ...(gear ? { equipment: gear } : {}) });
    const t = setTimeout(() => void body<{ exercises: ExerciseLine[] }>(`/training/exercises?${p}`).then(r => { if (live) { setList(r.exercises); setError(null); } }, e => { if (live) setError(fault(e)); }), 150);
    return () => { live = false; clearTimeout(t); };
  }, [q, muscle, gear]);
  return <div className="rt-finder" role="group" aria-label={title}>
    <div className="rt-finder-head"><b>{title}</b><button type="button" className="space-btn" data-escape onClick={close}>Cancel</button></div>
    <div className="hs-filters">
      <input ref={box} type="search" value={q} onChange={e => setQ(e.target.value)} aria-label="Find an exercise" placeholder="Find an exercise: bench, squat, row…" />
      <select value={muscle} onChange={e => setMuscle(e.target.value)} aria-label="Muscle"><option value="">Any muscle</option>{MUSCLES.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select>
      <select value={gear} onChange={e => setGear(e.target.value)} aria-label="Equipment"><option value="">Any equipment</option>{EQUIPMENT.map(m => <option key={m} value={m}>{cap(m)}</option>)}</select>
    </div>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <ul className="rt-finds">{(list ?? []).map(e => <li key={e.id}><button type="button" className="rt-find" onClick={() => chosen(e)}>
      {e.picture ? <img className="hs-thumb" src={e.picture} alt="" loading="lazy" /> : <span className="hs-thumb" />}
      <span className="hs-row-main"><b>{e.name}</b><small>{[e.primary.join(", "), e.equipment].filter(Boolean).join(" · ")}{e.uses ? ` · ${e.uses} ${e.uses === 1 ? "set" : "sets"} done` : ""}</small></span>
    </button></li>)}</ul>
    {list && !list.length && <p className="hs-quiet">Nothing matches. Try other words or another filter.</p>}
  </div>;
}
