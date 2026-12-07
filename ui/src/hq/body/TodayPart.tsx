// Today: the day as one piece. The joined-up lines first (fixed sentences from the PC that connect the parts), then
// cards in a fixed order: last night (the Watch), training (today's plan from his routine until it is done, else the
// session), food so far (with his own targets when he set any), weight and its trend, checks taken and coming due. Each
// card's title opens its part. The day picker steps back through the days as they were. A new install says how to start,
// with no made-up figures.
import { useEffect, useState } from "react";
import { set } from "../store";
import { Icon } from "../components/Icon";
import { addDay, body, dayName, fault, kg, useBody } from "./helpers";
import type { DayPart, DaySummary, JoinedLine, Overview, TodaySummary } from "../../shared/training/types";

type Card = { key: string; title: string; opens: string; label: string };
const CARDS: Card[] = [
  { key: "watch", title: "Last night", opens: "body", label: "Body" },
  { key: "training", title: "Training", opens: "training", label: "Training" },
  { key: "food", title: "Food", opens: "food", label: "Food" },
  { key: "weight", title: "Weight", opens: "body", label: "Body" },
  { key: "checks", title: "Checks", opens: "body", label: "Body" },
];
const PLANNED = ["ready", "done", "rest", "skipped", "open"];
/** The figures a joined line used, beside it, when its words don't already say them ("Sleep 5.3 h"). */
const figuresBeside = (l: JoinedLine) => l.figures.some(f => !l.words.includes(f.value.toLocaleString("en-AU")) && !l.words.includes(String(Math.abs(f.value))))
  ? l.figures.map(f => `${f.label} ${f.value}${f.unit ? ` ${f.unit}` : ""}`).join(" · ") : "";

/** Today's plan from his routine as a card, while the day has no session of its own. */
function planned(o: Overview | null): DayPart | null {
  const p = o?.plan;
  if (!p?.routine || !PLANNED.includes(p.state)) return null;
  return { title: "Training", figures: [], words: p.words, lines: p.state === "ready" ? p.slots.map(s => `${s.exercise.name}: ${s.what}${s.sets[0]?.kg ? ` at ${kg(s.sets[0].kg)} kg` : ""}`) : [] };
}

export default function TodayPart() {
  const today = useBody<TodaySummary>("/today", []);
  const [day, setDay] = useState<string | null>(null);
  useEffect(() => { if (!day && today.data) setDay(today.data.day); }, [today.data, day]);
  const shown = useBody<DaySummary>(day ? `/day?day=${day}` : null, []);
  const latest = today.data?.day, isToday = !!day && day === latest;
  const plan = useBody<Overview>(isToday ? "/training" : null, ["training"]);
  if (!day || !latest) return <div className="hs-page"><p className="hs-loading" role="status">{today.error ?? "Reading your day"}</p></div>;
  const s = shown.data?.day === day ? shown.data : null;
  const parts: Record<string, DayPart> = { ...(s?.parts ?? {}) };
  if (s && isToday && !parts.training) { const p = planned(plan.data); if (p) parts.training = p; }
  const due = s?.due ?? [], joined = s?.joined ?? [];
  if (s && due.length && !parts.checks) parts.checks = { title: "Checks", figures: [], words: "" };
  const cards = CARDS.filter(c => parts[c.key]).map(c => ({ ...c, part: parts[c.key] }));
  const start = isToday && today.data?.fresh && s && !cards.length && !joined.length;
  return <div className="hs-page hs-today">
    <div className="hs-daybar" role="group" aria-label="Which day">
      <button className="space-btn" aria-label="The day before" onClick={() => setDay(addDay(day, -1))}>‹ Day before</button>
      <input type="date" aria-label="Day" value={day} max={latest} onChange={e => e.target.value && setDay(e.target.value > latest ? latest : e.target.value)} />
      <button className="space-btn" aria-label="The day after" disabled={day >= latest} onClick={() => setDay(addDay(day, 1))}>Day after ›</button>
      {!isToday && <button className="space-btn" onClick={() => setDay(latest)}>Today</button>}
    </div>
    <h2 className="hs-h2">{isToday ? "Today" : dayName(day, { weekday: "long", day: "numeric", month: "long" })}</h2>
    {shown.error && <p className="hs-error" role="alert">{shown.error}</p>}
    {joined.length > 0 && <ul className="hs-joined" aria-label="How the day joins up">
      {joined.map(l => <li key={l.key} data-key={l.key}><span>{l.words}</span>{figuresBeside(l) && <small>{figuresBeside(l)}</small>}</li>)}
    </ul>}
    {start && <div className="hs-start" role="note">
      <p className="hs-words">Nothing here yet. Three ways to start:</p>
      <ol><li>Take a morning check on your phone: Health, Checks.</li><li>Start a workout from your phone's Health page, or tell your bot your sets.</li><li>Tell your bot what you ate, or add it under Food.</li></ol>
    </div>}
    {s && !start && !cards.length && <p className="hs-quiet">{isToday ? "Nothing logged yet today." : "Nothing logged that day."}</p>}
    <div className="hs-cards">
      {cards.map(({ key, title, opens, label, part }) => <article key={key} className="hs-card" data-part={key} aria-label={title}>
        <h3><button className="hs-card-open" onClick={() => set({ health: opens })} aria-label={`${title}: open ${label}`}>{title}<Icon name="chev_right" /></button></h3>
        {part.words && <p className="hs-words">{part.words}</p>}
        {part.figures.length > 0 && <dl className="hs-figures">{part.figures.map(f => <div key={f.label}><dt>{f.label}</dt><dd>{f.value.toLocaleString("en-AU")}{f.unit ? <small> {f.unit}</small> : null}</dd></div>)}</dl>}
        {part.lines && part.lines.length > 0 && <ul className="hs-lines">{part.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        {key === "checks" && due.length > 0 && <ul className="hs-lines hs-due" aria-label="Coming due">{due.map(d => <li key={d}>{d}</li>)}</ul>}
      </article>)}
    </div>
    {!start && <MorningLine />}
    {!start && <ExportData />}
  </div>;
}

/** The morning Health line: off unless he switches it on; one short update at his time, made on the PC with no model. */
function MorningLine() {
  const { data, error, setData } = useBody<{ on: boolean; time: string }>("/morning", []);
  const [said, say] = useState<string | null>(null);
  const save = async (patch: Record<string, unknown>) => { try { const v = await body<{ on: boolean; time: string }>("/morning", "PUT", patch); setData(v); say(v.on ? `On, at ${v.time}.` : "Off."); } catch (e) { say(fault(e)); } };
  if (!data) return error ? <p className="hs-error" role="alert">{error}</p> : null;
  return <section className="hs-section hs-export" aria-label="Morning Health line">
    <h3 className="hs-h3">Morning Health line</h3>
    <p className="hs-quiet">One short update on your phone each morning: last night's sleep and the day's joined-up lines. Never in quiet hours; if your Watch sends its figures later, it waits for them.</p>
    <div className="hs-inline">
      <label className="hs-check"><input type="checkbox" checked={data.on} onChange={e => void save({ on: e.target.checked })} /> Send it</label>
      <label>at <input type="time" aria-label="Morning line time" value={data.time} onChange={e => e.target.value && void save({ time: e.target.value })} /></label>
      <span className="hs-said" role="status">{said}</span>
    </div>
  </section>;
}

type Made = { file_id: string; name: string; counts: { facts: number; checks: number; photos: number; food: number; workouts: number }; bytes: number };
/** "Export my Health data": one zip, made on this PC, of everything in open formats (src/body/export.ts). */
function ExportData() {
  const [made, setMade] = useState<Made | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const go = async () => {
    setBusy(true); setError(null);
    try { setMade(await body<Made>("/export", "POST", {})); } catch (e) { setError(fault(e)); } finally { setBusy(false); }
  };
  return <section className="hs-section hs-export" aria-label="Your data">
    <h3 className="hs-h3">Your data</h3>
    <p className="hs-quiet">Everything in Health as one zip of plain files (spreadsheets, OpenWeight, the skin photos) with a note saying what each is. Made and kept on this PC.</p>
    <div className="hs-actions">
      <button className="space-btn" disabled={busy} onClick={() => void go()}>{busy ? "Making it…" : "Export my Health data"}</button>
      {made && <a className="space-btn" href={`/api/files/${made.file_id}/download`} download={made.name}>Save {made.name} ({Math.max(0.1, Math.round(made.bytes / 104857.6) / 10)} MB)</a>}
    </div>
    {made && <p className="hs-said" role="status">{`Made: ${made.counts.facts} daily figures, ${made.counts.checks} checks (${made.counts.photos} skin photos), ${made.counts.workouts} workouts, ${made.counts.food} food entries.`}</p>}
    {error && <p className="hs-error" role="alert">{error}</p>}
  </section>;
}
