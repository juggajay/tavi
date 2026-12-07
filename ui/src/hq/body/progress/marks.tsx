// Progress's own small marks, beside the shared charts (../chart.tsx): a lift's small line, the 12-week grid of days
// trained, and bars of hard sets per muscle group. SVG and plain boxes in the app's colours, so they follow its light
// and dark looks; each says what it shows in words for a screen reader.
import { dayName } from "../helpers";

const tidy = (n: number) => String(Math.round(n * 10) / 10);

/** A small line of a lift's points at their true spacing in days, the last point marked. */
export function Spark({ points, label, width = 160, height = 40 }: { points: { day: string; value: number }[]; label: string; width?: number; height?: number }) {
  if (!points.length) return <span className="hp-spark hp-spark--none">No sets in this range</span>;
  const t = (d: string) => Date.parse(`${d}T12:00:00Z`), t0 = t(points[0].day), t1 = t(points.at(-1)!.day);
  const values = points.map(p => p.value);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const x = (d: string) => 4 + (t1 === t0 ? 0.5 : (t(d) - t0) / (t1 - t0)) * (width - 8);
  const y = (v: number) => 4 + (1 - (v - lo) / (hi - lo)) * (height - 8);
  const last = points.at(-1)!;
  return <svg className="hp-spark" viewBox={`0 0 ${width} ${height}`} width={width} height={height} role="img" aria-label={`${label}: ${points.length} ${points.length === 1 ? "session" : "sessions"}, from ${tidy(points[0].value)} to ${tidy(last.value)}`}>
    {points.length > 1 && <polyline points={points.map(p => `${x(p.day).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")} />}
    <circle cx={x(last.day)} cy={y(last.value)} r={2.8} />
  </svg>;
}

type Cell = { day: string; sets: number; trained: boolean; level: number; future: boolean };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** 12 weeks across, Monday to Sunday down: a day trained is shaded by its sets against his own busiest day here. */
export function DayGrid({ grid }: { grid: { week: string; days: Cell[] }[] }) {
  const trained = grid.flatMap(w => w.days).filter(d => d.trained).length;
  return <figure className="hp-grid-box">
    <div className="hp-grid" role="img" aria-label={`Days trained in the last ${grid.length} weeks: ${trained}.`} style={{ gridTemplateColumns: `auto repeat(${grid.length}, 16px)` }}>
      {WEEKDAYS.map((w, r) => [
        <span key={`l${w}`} className="hp-grid-day" aria-hidden="true">{r % 2 === 0 ? w : ""}</span>,
        ...grid.map(week => {
          const d = week.days[r];
          return <span key={d.day} className={`hp-cell hp-cell--${d.future ? "future" : d.level}`} title={d.future ? dayName(d.day) : `${dayName(d.day)}: ${d.trained ? `${d.sets} ${d.sets === 1 ? "set" : "sets"}` : "no training"}`} />;
        }),
      ])}
    </div>
    <figcaption className="hp-grid-foot"><span>{dayName(grid[0].week, { day: "numeric", month: "short" })}</span><span className="hp-grid-key" aria-hidden="true">Fewer <i className="hp-cell hp-cell--1" /><i className="hp-cell hp-cell--2" /><i className="hp-cell hp-cell--3" /> more sets</span><span>This week</span></figcaption>
  </figure>;
}

const GROUP_NAMES: Record<string, string> = { chest: "Chest", back: "Back", shoulders: "Shoulders", biceps: "Biceps", triceps: "Triceps", forearms: "Forearms", abs: "Abs", glutes: "Glutes", quads: "Quads", hamstrings: "Hamstrings", calves: "Calves", neck: "Neck", other: "Other" };
export const groupName = (g: string) => GROUP_NAMES[g] ?? g;
/** Hard sets this week as a bar for each group, with a mark at the average of the 4 weeks before. */
export function GroupBars({ rows }: { rows: { group: string; this_week: number; average: number }[] }) {
  const shown = rows.filter(r => r.this_week || r.average);
  if (!shown.length) return <p className="hs-empty">No sets in the last 5 weeks.</p>;
  const max = Math.max(...shown.flatMap(r => [r.this_week, r.average]), 1);
  return <table className="hp-bars">
    <caption className="hs-hidden">Hard sets for each muscle group this week, and the average of the 4 weeks before</caption>
    <thead><tr><th scope="col">Group</th><th scope="col">This week</th><th scope="col" className="hp-bars-num">Sets</th><th scope="col" className="hp-bars-num">4-week average</th></tr></thead>
    <tbody>{shown.map(r => <tr key={r.group}>
      <th scope="row">{groupName(r.group)}</th>
      <td className="hp-bars-track" aria-hidden="true">{r.this_week > 0 && <span className="hp-bar" style={{ width: `${(r.this_week / max) * 100}%` }} />}{r.average > 0 && <span className="hp-avg" style={{ left: `${(r.average / max) * 100}%` }} />}</td>
      <td className="hp-bars-num">{tidy(r.this_week)}</td><td className="hp-bars-num">{tidy(r.average)}</td>
    </tr>)}</tbody>
  </table>;
}
