// Progress: one quiet page of whether he is getting stronger, training each muscle and turning up. Lifts (his pinned
// ones or the ones he does most, each a small line of its estimated max with the trend word; a click opens the lift's
// own page), Muscles (hard sets per group this week against his 4-week average, and the balance), Turning up (the
// 12-week grid, sessions per week, runs of weeks), Volume and Body weight, over a range he switches. Every figure and
// sentence comes from the PC (src/training/stats.ts); nothing is worked out here.
import { useState } from "react";
import { BarChart, LineChart } from "../chart";
import { body, dayName, fault, kg, useBody } from "../helpers";
import type { ExerciseLine } from "../../../shared/training/types";
import { DayGrid, GroupBars, Spark } from "./marks";
import { RANGES, type LiftCard, type LiftPage, type ProgressScreen, type Range, type Trend } from "./types";
import "./progress.css";

const PARTS = ["training", "weight"];
const trendText = (t: Trend | null, unit: string) => !t ? "Not enough to compare yet" : t.word === "level" ? "Level over 8 weeks" : `${t.word === "up" ? "Up" : "Down"} ${kg(Math.abs(t.change))} ${unit} in 8 weeks`;

export default function Progress() {
  const [range, setRange] = useState<Range>("12w");
  const [lift, setLift] = useState<string | null>(null);
  if (lift) return <LiftView id={lift} range={range} setRange={setRange} close={() => setLift(null)} />;
  return <Overview range={range} setRange={setRange} open={setLift} />;
}

function RangeSwitch({ range, setRange }: { range: Range; setRange: (r: Range) => void }) {
  return <div className="hp-range" role="group" aria-label="Range">
    {RANGES.map(r => <button key={r.key} aria-pressed={r.key === range} onClick={() => setRange(r.key)}>{r.label}</button>)}
  </div>;
}

function Overview({ range, setRange, open }: { range: Range; setRange: (r: Range) => void; open: (id: string) => void }) {
  const { data: p, error } = useBody<ProgressScreen>(`/training/progress?range=${range}`, PARTS);
  return <div className="hs-page hp" aria-label="Progress">
    <div className="hs-head"><h2 className="hs-h2">Progress</h2><RangeSwitch range={range} setRange={setRange} /></div>
    {error && <p className="hs-error" role="alert">{error}</p>}
    {!p && !error && <p className="hs-loading" role="status">Working out your progress</p>}
    {p && <>
      <p className="hs-words">{p.week.words}</p>
      {p.empty && <p className="hs-quiet">Nothing logged yet. Log a workout on the phone, or bring your history in from Strong or Hevy under Training, Import and export.</p>}
      <Lifts p={p} open={open} />
      <section className="hs-section" aria-labelledby="hp-muscles">
        <h3 className="hs-h3" id="hp-muscles">Muscles</h3>
        <p className="hs-quiet">Hard sets this week, and the average of the 4 weeks before (the mark). A work set counts 1 for each main muscle group and a half for each other group it works.</p>
        <GroupBars rows={p.muscles} />
        <Balance b={p.balance} />
      </section>
      <section className="hs-section" aria-labelledby="hp-turning">
        <h3 className="hs-h3" id="hp-turning">Turning up</h3>
        <div className="hp-two">
          <DayGrid grid={p.turning_up.grid} />
          <dl className="hs-figures">
            <div><dt>Weeks in a row with 2 or more sessions</dt><dd>{p.turning_up.current_run}</dd></div>
            <div><dt>Longest run</dt><dd>{p.turning_up.longest_run} <small>weeks</small></dd></div>
          </dl>
        </div>
        <BarChart label="Sessions each week, the last 12 weeks" unit="sessions" height={120} bars={p.turning_up.weeks.map(w => ({ day: w.week, value: w.sessions }))} />
        <p className="hp-small">{p.turning_up.guideline}</p>
      </section>
      <section className="hs-section" aria-labelledby="hp-volume">
        <h3 className="hs-h3" id="hp-volume">Volume</h3>
        <BarChart label={`Kilograms lifted each week, ${RANGES.find(r => r.key === range)!.label.toLowerCase()}`} unit="kg" bars={p.volume.map(w => ({ day: w.week, value: w.kg }))} />
        <VolumeLine weeks={p.volume} />
      </section>
      <section className="hs-section" aria-labelledby="hp-weight">
        <h3 className="hs-h3" id="hp-weight">Body weight</h3>
        <p className="hs-words">{p.weight.words}</p>
        <LineChart label={`Body weight and its trend, ${RANGES.find(r => r.key === range)!.label.toLowerCase()}`} unit="kg" from={p.from} to={p.to}
          series={[{ name: "Trend", points: p.weight.series.map(x => ({ day: x.day, value: x.trend })) }, { name: "Weighings", points: p.weight.series.map(x => ({ day: x.day, value: x.kg })), line: false, dots: true, tone: "quiet" }]} />
      </section>
    </>}
  </div>;
}

function Lifts({ p, open }: { p: ProgressScreen; open: (id: string) => void }) {
  const done = useBody<{ exercises: ExerciseLine[] }>("/training/exercises?limit=1000", ["training"]);
  const others = (done.data?.exercises ?? []).filter(e => e.uses > 0 && !p.lifts.some(l => l.id === e.id));
  return <section className="hs-section" aria-labelledby="hp-lifts">
    <div className="hs-head">
      <h3 className="hs-h3" id="hp-lifts">Lifts <small className="hp-sub">{p.pinned ? "the ones you pinned, then the ones you do most" : "the ones you do most; open one to pin it"}</small></h3>
      {others.length > 0 && <select aria-label="Open another lift" value="" onChange={e => e.target.value && open(e.target.value)}>
        <option value="">Another lift…</option>{others.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>}
    </div>
    {!p.lifts.length && <p className="hs-empty">No lifts logged yet.</p>}
    <ul className="hp-lifts">{p.lifts.map(l => <li key={l.id}><LiftTile l={l} open={open} /></li>)}</ul>
  </section>;
}

function LiftTile({ l, open }: { l: LiftCard; open: (id: string) => void }) {
  const unit = l.unit === "reps" ? "reps" : "kg";
  const now = l.points.length ? l.points.at(-1)!.value : null;
  return <button className="hp-lift" onClick={() => open(l.id)} aria-label={`${l.name}. ${l.words}`}>
    <b>{l.name}</b>
    <span className="hp-lift-row">
      <Spark points={l.points} label={l.unit === "reps" ? "Most reps in a set" : "Estimated max"} />
      <span className="hp-lift-now">{now !== null ? <>{kg(now)} <small>{unit}</small></> : "–"}</span>
    </span>
    <small className={`hp-trend hp-trend--${l.trend?.word ?? "none"}`}>{trendText(l.trend, unit)}</small>
  </button>;
}

function Balance({ b }: { b: ProgressScreen["balance"] }) {
  if (!b.push && !b.pull && !b.upper && !b.lower) return null;
  return <div className="hp-balance">
    <h4 className="hp-h4">Balance, the last 4 weeks</h4>
    <dl className="hs-figures">
      <div><dt>Push : pull</dt><dd>{kg(b.push)} : {kg(b.pull)} <small>sets{b.push_to_pull !== null ? `, ${b.push_to_pull} to 1` : ""}</small></dd></div>
      <div><dt>Upper : lower body</dt><dd>{kg(b.upper)} : {kg(b.lower)} <small>sets{b.upper_to_lower !== null ? `, ${b.upper_to_lower} to 1` : ""}</small></dd></div>
    </dl>
    {b.lines.map(line => <p key={line} className="hs-words">{line}</p>)}
  </div>;
}

function VolumeLine({ weeks }: { weeks: ProgressScreen["volume"] }) {
  const timed = weeks.filter(w => w.minutes !== null && w.sessions), sessions = weeks.reduce((n, w) => n + w.sessions, 0);
  if (!sessions) return null;
  const total = weeks.reduce((n, w) => n + w.kg, 0), minutes = timed.length ? Math.round(timed.reduce((n, w) => n + w.minutes! * w.sessions, 0) / timed.reduce((n, w) => n + w.sessions, 0)) : null;
  return <p className="hs-quiet">{`${total.toLocaleString("en-AU")} kg over ${sessions} ${sessions === 1 ? "session" : "sessions"}${minutes !== null ? `; sessions ran about ${minutes} min` : ""}. Warm-ups are left out; a weight held in each hand counts both hands.`}</p>;
}

/* ---------- one lift's page ---------- */
function LiftView({ id, range, setRange, close }: { id: string; range: Range; setRange: (r: Range) => void; close: () => void }) {
  const { data: f, error, reload } = useBody<LiftPage>(`/training/progress/lifts/${id}?range=${range}`, PARTS);
  const [said, say] = useState<string | null>(null);
  const pin = async (on: boolean) => {
    try {
      const screen = await body<ProgressScreen>("/training/progress?range=4w");
      const now = screen.lifts.filter(l => l.pinned).map(l => l.id);
      const next = on ? [...now.filter(x => x !== id), id] : now.filter(x => x !== id);
      await body("/training/progress/pins", "PUT", { pins: next });
      say(on ? "Pinned: it comes first in the lifts row." : "Unpinned: the row shows it only if it is one you do most.");
      void reload();
    } catch (e) { say(fault(e)); }
  };
  if (!f) return <div className="hs-page"><button className="space-btn" data-escape onClick={close}>‹ Back to progress</button><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Opening the lift"}</p></div>;
  const reps = f.measure === "reps";
  return <div className="hs-page hp hp-one" aria-label={f.name}>
    <div className="hs-head"><button className="space-btn" data-escape onClick={close}>‹ Back to progress</button><RangeSwitch range={range} setRange={setRange} /></div>
    <div className="hs-head"><h2 className="hs-h2">{f.name}</h2><button className="space-btn" onClick={() => void pin(!f.pinned)}>{f.pinned ? "Unpin" : "Pin to the lifts row"}</button></div>
    <p className="hs-said" role="status">{said}</p>
    <p className="hs-words">{f.words}</p>
    {reps
      ? <LineChart label={`Most reps in a set of ${f.name}, each session`} unit="reps" from={f.from} to={f.to} series={[{ name: "Most reps", points: f.series.map(p => ({ day: p.day, value: p.reps })), dots: true }]} />
      : <LineChart label={`Estimated one-rep max and heaviest set of ${f.name}, each session`} unit="kg" from={f.from} to={f.to}
        series={[{ name: "Estimated max", points: f.series.map(p => ({ day: p.day, value: p.e1rm })), dots: true }, { name: "Heaviest set", points: f.series.map(p => ({ day: p.day, value: p.top_kg })), line: false, dots: true, tone: "quiet" }]} />}
    <div className="hp-two">
      <div>
        <h3 className="hs-h3">Bests</h3>
        <dl className="hs-figures hp-bests">
          {f.bests.e1rm && <div><dt>Best estimated max</dt><dd>{kg(f.bests.e1rm.value)} kg <small>{kg(f.bests.e1rm.kg)} x {f.bests.e1rm.reps}, {dayName(f.bests.e1rm.day)}</small></dd></div>}
          {f.bests.weight && <div><dt>{reps ? "Most added weight" : "Heaviest"}</dt><dd>{kg(f.bests.weight.value)} kg <small>x {f.bests.weight.reps}, {dayName(f.bests.weight.day)}</small></dd></div>}
          {f.bests.reps && <div><dt>Most reps</dt><dd>{f.bests.reps.value} <small>{dayName(f.bests.reps.day)}</small></dd></div>}
          {f.bests.volume && <div><dt>Best session</dt><dd>{f.bests.volume.value.toLocaleString("en-AU")} kg <small>lifted, {dayName(f.bests.volume.day)}</small></dd></div>}
        </dl>
        {f.bests.at_weight.length > 0 && <table className="hs-table"><caption className="hs-quiet">Most reps at each weight</caption>
          <thead><tr><th scope="col">kg</th><th scope="col">Reps</th><th scope="col">First on</th></tr></thead>
          <tbody>{f.bests.at_weight.slice(0, 15).map(r => <tr key={r.kg}><td className="hs-num">{kg(r.kg)}</td><td className="hs-num">{r.reps}</td><td>{dayName(r.day)}</td></tr>)}</tbody></table>}
        {f.per_side && <p className="hs-quiet">Weights are each hand's. Bests use one hand's weight; volume counts both.</p>}
      </div>
      <div>
        <h3 className="hs-h3">Recent sessions</h3>
        {!f.recent.length && <p className="hs-empty">Not done yet.</p>}
        <ul className="hp-recent">{f.recent.map(r => <li key={r.day + r.words}><span className="hs-row-day">{dayName(r.day)}</span> {r.words}</li>)}</ul>
        <p className="hs-quiet">{`${f.sessions} ${f.sessions === 1 ? "session" : "sessions"}, ${f.sets} work ${f.sets === 1 ? "set" : "sets"} in all.`}</p>
      </div>
    </div>
    <p className="hs-quiet">The estimated max is worked out from each set of 12 reps or fewer (Epley), the best set of each session. Warm-ups never count. It is a guide to your own trend, not a test.</p>
  </div>;
}
