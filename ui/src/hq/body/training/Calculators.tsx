// Calculators: an estimated one-rep max from a set (Epley and Brzycki) with a percentage table; the plates for each side
// for any weight (or the nearest weights that load); and a warm-up ladder for any work weight. They use his bar and
// plates from Settings and the very code the PC uses (src/training/progress.ts and plates.ts).
import { useState } from "react";
import { useBody } from "../helpers";
import { fig, figure } from "./bits";
import type { Settings } from "../../../shared/training/types";
import { brzycki, epley, percentTable } from "../../../../../src/training/progress";
import { barJump, loadBar, roundToBar, roundToStep, warmups, type Kit } from "../../../../../src/training/plates";
import { loadWords } from "../../../../../src/training/words";
import "./routines.css";

export default function Calculators() {
  const { data: s, error } = useBody<Settings>("/training/settings", ["training"]);
  if (!s) return <div className="hs-page"><h2 className="hs-h2">Calculators</h2><p className={error ? "hs-error" : "hs-loading"} role={error ? "alert" : "status"}>{error ?? "Loading"}</p></div>;
  const kit: Kit = { bar_kg: s.bar_kg, plates: s.plates, counts: s.plate_counts };
  return <div className="hs-page rt-calcs">
    <h2 className="hs-h2">Calculators</h2>
    <p className="hs-quiet">With your bar ({fig(s.bar_kg)} kg) and plates ({s.plates.map(fig).join(", ")}), from Settings.</p>
    <OneRepMax kit={kit} />
    <Plates kit={kit} />
    <Warmups kit={kit} step={s.step_kg} />
  </div>;
}

function OneRepMax({ kit }: { kit: Kit }) {
  const [kg, setKg] = useState("100"), [reps, setReps] = useState("5"), [by, setBy] = useState<"epley" | "brzycki">("epley");
  const w = figure(kg), r = figure(reps), ok = w !== null && w > 0 && r !== null && r >= 1 && r <= 100 && Number.isInteger(r);
  const e = ok ? epley(w!, r!) : null, b = ok ? brzycki(w!, r!) : null, base = by === "epley" ? e : b;
  return <section className="rt-calc" aria-label="One-rep max">
    <h3 className="hs-h3">One-rep max</h3>
    <div className="hs-inline">
      <label>Weight <input type="number" min={0} step="any" value={kg} onChange={x => setKg(x.target.value)} aria-label="Weight lifted" /> kg</label>
      <label>Reps <input type="number" min={1} max={100} value={reps} onChange={x => setReps(x.target.value)} aria-label="Reps done" /></label>
    </div>
    {ok ? <>
      <dl className="hs-figures" aria-label="Estimated one-rep max">
        <div><dt>Epley</dt><dd>{fig(e)} kg</dd></div>
        <div><dt>Brzycki</dt><dd>{fig(b)} kg</dd></div>
      </dl>
      {r! > 12 && <p className="hs-quiet">Both count reps up to 12: past that the estimate means little.</p>}
      <fieldset className="rt-by"><legend>Percentages of</legend>
        <label className="hs-check"><input type="radio" name="rt-by" checked={by === "epley"} onChange={() => setBy("epley")} /> Epley</label>
        <label className="hs-check"><input type="radio" name="rt-by" checked={by === "brzycki"} onChange={() => setBy("brzycki")} /> Brzycki</label>
      </fieldset>
      <table className="hs-table rt-pct" aria-label="Percentage table"><thead><tr><th scope="col">%</th><th scope="col">kg</th><th scope="col">On the bar</th></tr></thead>
        <tbody>{percentTable(base!, x => roundToBar(x, kit)).map(row => <tr key={row.pct}><td className="hs-num">{row.pct}%</td><td className="hs-num">{fig(row.kg)}</td><td className="hs-num">{fig(row.load)}</td></tr>)}</tbody></table>
      <p className="hs-quiet">An estimate from one set, to compare with yourself over time; not a test of your maximum.</p>
    </> : <p className="hs-quiet">Enter a weight and the reps you did with it.</p>}
  </section>;
}

function Plates({ kit }: { kit: Kit }) {
  const [kg, setKg] = useState("100");
  const w = figure(kg), r = w !== null && w > 0 ? loadBar(w, kit) : null;
  const side = r?.loading?.side ?? null;
  return <section className="rt-calc" aria-label="Plate loading">
    <h3 className="hs-h3">Plates for a weight</h3>
    <label className="hs-inline">Weight <input type="number" min={0} step="any" value={kg} onChange={x => setKg(x.target.value)} aria-label="Weight to load" /> kg</label>
    {r && <p className="hs-words" role="status">{loadWords(r)}</p>}
    {side && side.length > 0 && <div className="rt-plates" aria-hidden="true">{side.map((p, i) => <span key={i} className="rt-plate" style={{ height: `${28 + Math.min(p, 25) * 2.4}px` }}>{fig(p)}</span>)}</div>}
  </section>;
}

function Warmups({ kit, step }: { kit: Kit; step: number }) {
  const [kg, setKg] = useState("100"), [bar, setBar] = useState(true);
  const w = figure(kg);
  const rows = w !== null && w > 0 ? warmups(w, bar ? { bar: kit.bar_kg, round: x => roundToBar(x, kit), jump: barJump(kit) } : { bar: null, round: x => roundToStep(x, step), jump: step }) : null;
  return <section className="rt-calc" aria-label="Warm-up ladder">
    <h3 className="hs-h3">Warm-up sets</h3>
    <div className="hs-inline">
      <label>Work weight <input type="number" min={0} step="any" value={kg} onChange={x => setKg(x.target.value)} aria-label="Work weight" /> kg</label>
      <label className="hs-check"><input type="checkbox" checked={bar} onChange={x => setBar(x.target.checked)} /> On a bar</label>
    </div>
    {rows && (rows.length ? <table className="hs-table" aria-label="Warm-up sets"><thead><tr><th scope="col">kg</th><th scope="col">Reps</th>{bar && <th scope="col">Plates</th>}</tr></thead>
      <tbody>{rows.map((x, i) => <tr key={i}><td className="hs-num">{fig(x.kg)}</td><td className="hs-num">{x.reps}</td>{bar && <td>{loadWords(loadBar(x.kg, kit))}</td>}</tr>)}
        <tr className="rt-work"><td className="hs-num">{fig(w)}</td><td>work sets</td>{bar && <td>{loadWords(loadBar(w!, kit))}</td>}</tr></tbody></table>
      : <p className="hs-quiet">{bar ? `Under 1.5 times the bar: no warm-up sets.` : "Light work: no warm-up sets."}</p>)}
    <p className="hs-quiet">The bar x 10, then about 50% x 5, 70% x 3 and 85% x 2, each as it loads; a step too close to the next is left out. Warm-ups never count as work.</p>
  </section>;
}
