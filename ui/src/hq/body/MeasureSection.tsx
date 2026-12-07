// Measurements in the Body part: a session of tape figures typed in at once (and a scale's or a report's body fat and
// lean mass, as given), every site's latest with the app's own sentence, one site's line over time (tape and scan drawn
// differently, never one line), and the days typed in, each removable. The figures and words come from the PC.
import { useState } from "react";
import { body, dayName, fault, useBody } from "./helpers";
import { LineChart } from "./chart";
import { MEASURES, SITES, COMPOSITION, fmt, type MeasureScreen } from "../../../../src/body/measure-words";

const today = () => new Date().toLocaleDateString("en-CA");

export default function MeasureSection() {
  const { data, error, setData } = useBody<MeasureScreen>("/measurements", ["measure", "scan"]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [day, setDay] = useState(today());
  const [from, setFrom] = useState("scale");
  const [said, say] = useState<string | null>(null);
  const [shown, show] = useState<string | null>(null);
  const [asking, ask] = useState<string | null>(null);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const items: { site: string; value: number }[] = [];
    for (const m of MEASURES) {
      const raw = (values[m.key] ?? "").trim().replace(",", ".");
      if (!raw) continue;
      const value = Number(raw);
      if (!Number.isFinite(value)) { say(`Type the ${m.short} as a number.`); return; }
      items.push({ site: m.key, value });
    }
    if (!items.length) { say("Type at least one measurement."); return; }
    try {
      // the day only when he changed it: otherwise the PC's own today (in his time zone, which this screen's may not be)
      const r = await body<{ words: string; screen: MeasureScreen }>("/measurements", "POST", { items, ...(day !== today() ? { day } : {}), ...(items.some(i => i.site === "body_fat" || i.site === "lean_mass") ? { from } : {}) });
      setData(r.screen); setValues({}); say(`Saved. ${r.words}`);
    } catch (err) { say(fault(err)); }
  };
  const remove = async (d: string) => {
    try { const r = await body<{ screen: MeasureScreen }>(`/measurements/day/${d}`, "DELETE"); setData(r.screen); ask(null); say("Deleted."); }
    catch (err) { say(fault(err)); }
  };
  const line = data?.lines.find(l => l.key === (shown ?? data.lines.find(x => x.key === "waist")?.key ?? data.lines[0]?.key));
  const field = (m: (typeof MEASURES)[number]) => <label key={m.key}>{m.name}
    <span className="hs-inline"><input className="hs-field" inputMode="decimal" value={values[m.key] ?? ""} aria-label={`${m.name} in ${m.unit === "%" ? "per cent" : m.unit}`}
      placeholder={latest(data, m.key)} onChange={e => setValues(v => ({ ...v, [m.key]: e.target.value }))} /> {m.unit}</span></label>;
  return <section className="hs-section hs-measure" aria-labelledby="hs-measure-title">
    <h2 className="hs-h2" id="hs-measure-title">Measurements</h2>
    <form className="hs-form hs-measure-form" onSubmit={save} aria-label="Add measurements">
      <label>Day <input className="hs-field" type="date" value={day} max={today()} onChange={e => setDay(e.target.value)} /></label>
      <div className="hs-measure-grid">{SITES.map(field)}</div>
      <div className="hs-measure-grid">{COMPOSITION.map(field)}
        <label>From <select value={from} onChange={e => setFrom(e.target.value)}><option value="scale">A scale</option><option value="dexa">A DEXA report</option><option value="other">Somewhere else</option></select></label>
      </div>
      <div className="hs-actions"><button className="space-btn hs-primary" type="submit">Save measurements</button><span className="hs-said" role="status">{said}</span></div>
    </form>
    {data && <p className="hs-quiet">{data.note}</p>}
    {error && <p className="hs-error" role="alert">{error}</p>}
    {data && data.lines.length > 0 && <>
      <table className="hs-table hs-measure-table"><caption className="hs-quiet">Each site's latest, against its own earlier figures</caption>
        <thead><tr><th scope="col">Site</th><th scope="col">Tape</th><th scope="col">Scan</th><th scope="col">Change</th></tr></thead>
        <tbody>{data.lines.map(l => <tr key={l.key} className={l.key === line?.key ? "is-shown" : ""}>
          <td><button className="hs-link" aria-pressed={l.key === line?.key} onClick={() => show(l.key)}>{l.name}</button></td>
          <td className="hs-num">{l.tape.length ? fmt(l.tape.at(-1)!.value, l.unit) : ""}</td>
          <td className="hs-num">{l.scan.length ? fmt(l.scan.at(-1)!.value, l.unit) : ""}</td>
          <td className="hs-measure-words">{l.words}</td></tr>)}</tbody></table>
      {line && <LineChart label={`${line.name} over time`} unit={line.unit}
        series={[{ name: "Tape", points: line.tape.map(e => ({ day: e.day, value: e.value })), dots: true },
          ...(line.scan.length ? [{ name: "Scan", points: line.scan.map(e => ({ day: e.day, value: e.value })), line: false, dots: true, tone: "quiet" as const }] : [])]} />}
      {data.lines.some(l => l.key === "body_fat" || l.key === "lean_mass") && <p className="hs-quiet">{data.composition_note}</p>}
    </>}
    {data && data.tape_days.length > 0 && <details className="hs-measure-days"><summary>Days you typed in ({data.tape_days.length})</summary>
      <ul className="hs-rows">{data.tape_days.map(d => <li key={d.day} className="hs-inline">{dayName(d.day, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}: {d.count} figure{d.count === 1 ? "" : "s"}
        {asking === d.day
          ? <span className="hs-ask">Delete that day's figures? <button className="space-btn" onClick={() => ask(null)}>Keep them</button><button className="space-btn hs-danger" onClick={() => void remove(d.day)}>Delete them</button></span>
          : <button className="space-btn" aria-label={`Delete the figures typed in on ${dayName(d.day)}`} onClick={() => ask(d.day)}>Delete</button>}</li>)}</ul></details>}
  </section>;
}
/** The site's last figure, as a hint in its empty box. */
function latest(data: MeasureScreen | null, key: string) {
  const l = data?.lines.find(x => x.key === key);
  const last = [l?.tape.at(-1), l?.scan.at(-1)].filter(Boolean).sort((a, b) => a!.day.localeCompare(b!.day)).at(-1);
  return last ? String(last.value) : "";
}
