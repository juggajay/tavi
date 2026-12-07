// Food, Week: seven days of energy and protein as bars (the shared chart), and each day's figures with how much was rough.
import { useEffect, useState } from "react";
import { addDay, body, dayName, useBody } from "../helpers";
import { BarChart } from "../chart";

type Day = { day: string; kj: number; cal: number; protein_g: number; rough_share: number; entries: number };
export default function Week() {
  const [to, setTo] = useState<string | null>(null), [latest, setLatest] = useState<string | null>(null);
  useEffect(() => { void body<{ day: string }>("/food").then(r => { setTo(r.day); setLatest(r.day); }).catch(() => undefined); }, []);
  const { data, error } = useBody<{ days: Day[] }>(to ? `/food/week?to=${to}` : null, ["food"]);
  if (!to || !latest) return <div className="hs-page"><p className="hs-loading" role="status">Reading your week</p></div>;
  const days = data?.days ?? [];
  return <div className="hs-page">
    <div className="hs-daybar" role="group" aria-label="Which week">
      <button className="space-btn" onClick={() => setTo(addDay(to, -7))}>‹ Week before</button>
      <span className="hs-quiet">{dayName(addDay(to, -6))} to {dayName(to)}</span>
      <button className="space-btn" disabled={to >= latest} onClick={() => setTo(addDay(to, 7) > latest ? latest : addDay(to, 7))}>Week after ›</button>
    </div>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <section className="hs-section" aria-labelledby="hs-week-energy"><h2 className="hs-h2" id="hs-week-energy">Energy</h2>
      <BarChart label="Energy each day" unit="Cal" bars={days.map(d => ({ day: d.day, value: d.entries ? d.cal : null }))} /></section>
    <section className="hs-section" aria-labelledby="hs-week-protein"><h2 className="hs-h2" id="hs-week-protein">Protein</h2>
      <BarChart label="Protein each day" unit="g" bars={days.map(d => ({ day: d.day, value: d.entries ? Math.round(d.protein_g) : null }))} /></section>
    <table className="hs-table" aria-label="The week's days"><thead><tr><th scope="col">Day</th><th scope="col">Cal</th><th scope="col">kJ</th><th scope="col">Protein g</th><th scope="col">Rough</th></tr></thead>
      <tbody>{days.slice().reverse().map(d => <tr key={d.day}><td>{dayName(d.day)}</td>{d.entries
        ? <><td className="hs-num">{d.cal.toLocaleString("en-AU")}</td><td className="hs-num">{d.kj.toLocaleString("en-AU")}</td><td className="hs-num">{Math.round(d.protein_g)}</td><td className="hs-num">{Math.round(d.rough_share * 100)}%</td></>
        : <td colSpan={4} className="hs-quiet">Nothing logged</td>}</tr>)}</tbody></table>
  </div>;
}
