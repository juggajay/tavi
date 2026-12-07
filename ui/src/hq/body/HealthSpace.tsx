// The Health space on the desktop: like the project space it takes over the window, with the conversation with the
// current bot as a strip beside it (App.tsx lays it out with is-space). Back to Tavi leaves; Escape goes one step back
// at a time (out of a field, out of an open session or exercise, then out of the space). Five parts across the top.
import { Suspense, useEffect, useRef } from "react";
import { set } from "../store";
import { Icon } from "../components/Icon";
import { PARTS } from "./parts";
import "./health.css";

export function HealthSpace({ part }: { part: string }) {
  const current = PARTS.find(p => p.key === part) ?? PARTS[0];
  const back = useRef<HTMLButtonElement>(null);
  const leave = () => set({ health: null });
  useEffect(() => { back.current?.focus(); }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".modal-root, .safety-popover, .team-menu")) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest(".hs") && t.matches("textarea, input, select")) { t.blur(); return; }
      if (t?.closest(".chat")) return; // the strip's own box
      e.preventDefault();
      // An open session, exercise or form says how to step back out of it (data-escape on its way back).
      const steps = [...document.querySelectorAll<HTMLElement>(".hs [data-escape]")];
      if (steps.length) steps.at(-1)!.click(); else leave();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, []);
  const choose = (key: string) => set({ health: key });
  const tabKey = (e: React.KeyboardEvent, i: number) => {
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const p = PARTS[(next + PARTS.length) % PARTS.length];
    choose(p.key); document.getElementById(`hs-tab-${p.key}`)?.focus();
  };
  return <div className="hs" data-part={current.key} aria-label="Health">
    <header className="hs-top">
      <button ref={back} className="space-pill space-back" onClick={leave}><Icon name="chev_left" />Back to Tavi</button>
      <h1 className="hs-title">Health</h1>
      <nav className="hs-tabs" role="tablist" aria-label="Parts of Health">
        {PARTS.map((p, i) => <button key={p.key} id={`hs-tab-${p.key}`} role="tab" aria-selected={p.key === current.key} aria-controls="hs-panel" tabIndex={p.key === current.key ? 0 : -1} onClick={() => choose(p.key)} onKeyDown={e => tabKey(e, i)}>{p.label}</button>)}
      </nav>
    </header>
    <section className="hs-panel" id="hs-panel" role="tabpanel" aria-labelledby={`hs-tab-${current.key}`}>
      <Suspense fallback={<p className="hs-loading" role="status">Loading</p>}><current.Part key={current.key} /></Suspense>
    </section>
  </div>;
}
