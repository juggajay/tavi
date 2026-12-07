// Training: the gym's full side. A list of sections on the left (Sessions, Exercises, Settings; a later update adds
// Routines and Programmes to training/sections.ts) and the chosen one beside it.
import { Suspense, useState } from "react";
import { SECTIONS } from "./training/sections";

export default function TrainingPart() {
  const [key, choose] = useState(SECTIONS[0].key);
  const current = SECTIONS.find(s => s.key === key) ?? SECTIONS[0];
  return <div className="hs-training">
    <nav className="hs-sections" aria-label="Training">
      {SECTIONS.map(s => <button key={s.key} aria-current={s.key === current.key ? "page" : undefined} onClick={() => choose(s.key)}>{s.label}</button>)}
    </nav>
    <div className="hs-section-body"><Suspense fallback={<p className="hs-loading" role="status">Loading</p>}><current.Section key={current.key} /></Suspense></div>
  </div>;
}
