// Body: his weight (add one, the trend line over the last 12 weeks, the weighings with delete), the Watch's figures
// (WatchSection.tsx: last night, his usuals, 28-day lines, the daily packet's set-up, the history import) and the body checks'
// history (the same page as the Checks item: the morning check, alertness test, eye check and vision test with their
// last results and small lines, then the skin spot photos with each spot's own history, shared/checks/skin-history.ts;
// the checks and photos are taken on the phone).
import { useEffect, useRef, useState } from "react";
import { checksView } from "../../shared/items/body-load";
import { body, dayName, fault, useBody } from "./helpers";
import { LineChart } from "./chart";
import type { WeightScreen } from "../../shared/training/types";
import WatchSection from "./WatchSection";
import MeasureSection from "./MeasureSection";
import ScanSection from "./ScanSection";
import "./measure.css";

export default function BodyPart() {
  return <div className="hs-page hs-body">
    <Weight />
    <MeasureSection />
    <ScanSection />
    <WatchSection />
    <section className="hs-section" aria-labelledby="hs-checks-title">
      <h2 className="hs-h2" id="hs-checks-title">Body checks</h2>
      <ChecksHistory />
    </section>
  </div>;
}

function Weight() {
  const { data, error, setData } = useBody<WeightScreen>("/weight?days=84", ["weight"]);
  const [value, setValue] = useState(""), [said, say] = useState<string | null>(null), [asking, ask] = useState<string | null>(null);
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    const kg = Number(value.replace(",", "."));
    if (!value.trim() || !Number.isFinite(kg)) { say("Type a weight in kilograms, like 82.4."); return; }
    try { const r = await body<{ saved: { kg: number }; screen: WeightScreen }>("/weight", "POST", { kg }); setData(r.screen); setValue(""); say(`Saved ${r.saved.kg} kg.`); }
    catch (err) { say(fault(err)); }
  };
  const remove = async (id: string) => {
    try { const r = await body<{ screen: WeightScreen }>(`/weight/${id}`, "DELETE"); setData(r.screen); ask(null); say("Deleted."); }
    catch (err) { say(fault(err)); }
  };
  return <section className="hs-section" aria-labelledby="hs-weight-title">
    <h2 className="hs-h2" id="hs-weight-title">Weight</h2>
    <form className="hs-inline" onSubmit={add}>
      <label>Weight <input inputMode="decimal" value={value} onChange={e => setValue(e.target.value)} placeholder={data?.last ? String(data.last.kg) : "kg"} aria-label="Weight in kilograms" /> kg</label>
      <button className="space-btn" type="submit">Add weight</button>
      <span className="hs-said" role="status">{said}</span>
    </form>
    {error && <p className="hs-error" role="alert">{error}</p>}
    {data && <>
      <p className="hs-words">{data.words}</p>
      <LineChart label="Weight and its trend over the last 12 weeks" unit="kg" from={data.from} to={data.to}
        series={[{ name: "Trend", points: data.series.map(p => ({ day: p.day, value: p.trend })) }, { name: "Weighings", points: data.series.map(p => ({ day: p.day, value: p.kg })), line: false, dots: true, tone: "quiet" }]} />
      {data.entries.length > 0 && <table className="hs-table hs-weights"><caption className="hs-quiet">Weighings, newest first</caption><thead><tr><th scope="col">Day</th><th scope="col">kg</th><th scope="col"><span className="hs-hidden">Delete</span></th></tr></thead>
        <tbody>{data.entries.slice(0, 20).map(e => <tr key={e.id}><td>{dayName(e.day)}</td><td className="hs-num">{e.kg}</td><td>{asking === e.id
          ? <span className="hs-ask">Delete this weighing? <button className="space-btn" onClick={() => ask(null)}>Keep it</button><button className="space-btn hs-danger" onClick={() => void remove(e.id)}>Delete it</button></span>
          : <button className="space-btn" aria-label={`Delete the weighing on ${dayName(e.day)}`} onClick={() => ask(e.id)}>Delete</button>}</td></tr>)}</tbody></table>}
    </>}
  </section>;
}

/** The checks' own page (shared with the Checks item on the desktop), mounted here. */
function ChecksHistory() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return checksView(host.current, {}); }, []);
  return <div ref={host} className="hs-checks" />;
}
