// The Body part's Watch section: what the Watch's daily packet brought, worked out on the PC. Last night as a simple
// stage bar, the day's fixed words, his usuals, how regular his sleep times are, the last 28 days as four small lines,
// and when the last packet came. Two panels open only when asked: "Set up the daily packet" (the steps and the
// address; never the key) and "Bring in your Apple Health history" (pick the unzipped export.xml on this PC).
import { useEffect, useRef, useState } from "react";
import { fault, useBody } from "./helpers";
import { LineChart } from "./chart";
import { hm, stageParts, type WatchNight, type WatchScreen, type WatchSetup } from "../../shared/watch/types";
import "./watch.css";

export default function WatchSection() {
  const { data, error } = useBody<WatchScreen>("/watch", ["watch"]);
  const [open, setOpen] = useState<"setup" | "history" | null>(null);
  const toggle = (which: "setup" | "history") => setOpen(o => (o === which ? null : which));
  return <section className="hs-section hs-watch" aria-labelledby="hs-watch-title">
    <div className="hs-head">
      <h2 className="hs-h2" id="hs-watch-title">Watch</h2>
      <div className="hs-actions">
        <button className="space-btn" aria-expanded={open === "setup"} onClick={() => toggle("setup")}>Set up the daily packet</button>
        <button className="space-btn" aria-expanded={open === "history"} onClick={() => toggle("history")}>Bring in your Apple Health history</button>
      </div>
    </div>
    {open === "setup" && <SetupPanel close={() => setOpen(null)} />}
    {open === "history" && <HistoryPanel close={() => setOpen(null)} />}
    {error && <p className="hs-error" role="alert">{error}</p>}
    {!data ? !error && <p className="hs-loading" role="status">Reading the Watch's figures</p> : <>
      <p className="hs-quiet" data-packet>{data.packet.words}</p>
      {data.packet.stale && data.packet.at !== null && <p className="hs-words">{data.packet.stale_words}</p>}
      {data.words && <p className="hs-words">{data.words}</p>}
      {data.night && <Night night={data.night} words={data.latest?.day !== data.night.day || !data.latest?.part} />}
      {data.latest?.part && <p className="hs-words" data-watch-words>{data.latest.part.words}</p>}
      {data.latest && <Usuals data={data} />}
      {data.latest && <p className="hs-quiet" data-regularity>{data.regularity.words}</p>}
      {data.latest && <div className="hs-watch-charts">
        {([["Sleep", "h", "sleep_h", "Sleep, hours"], ["Resting pulse", "a minute", "resting_pulse", "Resting pulse"], ["Recovery measure (Watch)", "ms", "hrv_ms", "Recovery measure (Watch), ms"], ["Steps", "steps", "steps", "Steps"]] as const).map(([name, unit, key, title]) =>
          <div key={key} className="hs-watch-chart">
            <h4 className="hs-h4" aria-hidden="true">{title}</h4>
            <LineChart label={`${name} over the last 28 days`} unit={unit} from={data.from} to={data.to} height={150} series={[{ name, points: data.series.map(p => ({ day: p.day, value: p[key] })) }]} />
          </div>)}
      </div>}
    </>}
  </section>;
}

/** Last night as a bar of its stages, each named with its minutes; its sentence when the day's words don't say it. */
export function Night({ night, words }: { night: WatchNight; words: boolean }) {
  const parts = stageParts(night);
  const said = parts.map(p => `${p.label} ${hm(p.minutes)}`).join(", ");
  return <div className="hs-night" data-night>
    <h3 className="hs-h3">{night.day === new Date().toLocaleDateString("en-CA") ? "Last night" : `The night to ${new Date(`${night.day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" })}`}</h3>
    {words && <p className="hs-words">{night.words}</p>}
    {parts.length > 0 && <>
      <div className="hs-stages" role="img" aria-label={`Sleep stages: ${said}.`}>
        {parts.map(p => <span key={p.key} className={`hs-stage hs-stage--${p.key}`} style={{ flexGrow: p.share }} />)}
      </div>
      <p className="hs-stage-key">{parts.map(p => <span key={p.key} className={`hs-key-stage hs-key-stage--${p.key}`}>{p.label} {hm(p.minutes)}</span>)}</p>
    </>}
  </div>;
}

function Usuals({ data }: { data: WatchScreen }) {
  const u = data.usual;
  const most = Math.max(u.days.sleep, u.days.resting_pulse, u.days.recovery_measure, u.days.steps);
  const items = [
    u.sleep_min !== null && ["Usual sleep", hm(Math.round(u.sleep_min / 5) * 5), ""],
    u.resting_pulse !== null && ["Usual resting pulse", String(Math.round(u.resting_pulse)), "a minute"],
    u.recovery_measure_ms !== null && ["Usual recovery measure", String(u.recovery_measure_ms), "ms"],
    u.steps !== null && ["Usual steps", u.steps.toLocaleString("en-AU"), ""],
  ].filter(Boolean) as [string, string, string][];
  if (!items.length) return <p className="hs-quiet">Building your normal: {most} of {u.needed} days.</p>;
  return <dl className="hs-figures" aria-label="Your usual, over the last 28 days">{items.map(([label, value, unit]) => <div key={label}><dt>{label}</dt><dd>{value}{unit ? <small> {unit}</small> : null}</dd></div>)}</dl>;
}

function SetupPanel({ close }: { close: () => void }) {
  const { data, error } = useBody<WatchSetup>("/watch/setup", []);
  const [phone, setPhone] = useState<string | null | undefined>(undefined), [said, say] = useState<string | null>(null);
  useEffect(() => {
    let gone = false;
    fetch("/api/setup/status", { cache: "no-store" }).then(r => r.ok ? r.json() : {}).then((s: { phoneUrl?: string | null }) => { if (!gone) setPhone(s.phoneUrl ?? null); }).catch(() => { if (!gone) setPhone(null); });
    return () => { gone = true; };
  }, []);
  const address = phone && data ? `${phone.replace(/\/$/, "")}${data.path}` : null;
  const copy = async () => { try { await navigator.clipboard.writeText(address!); say("Copied."); } catch { say("Couldn't copy it. Select it and copy by hand."); } };
  return <div className="hs-panel-box" role="region" aria-label="Set up the daily packet">
    <div className="hs-head"><h3 className="hs-h3">Set up the daily packet</h3><button className="space-btn" data-escape onClick={close}>Close</button></div>
    {error && <p className="hs-error" role="alert">{error}</p>}
    {data && <>
      <p className="hs-words">Two ways to send your Watch's figures each morning. Pick one.</p>
      <div className="hs-routes">{data.routes.map(r => <section key={r.name} className="hs-route" aria-label={r.name}>
        <h4 className="hs-h4">{r.name}</h4>
        <ul className="hs-route-points">{r.points.map(p => <li key={p}>{p}</li>)}</ul>
      </section>)}</div>
      <p className="hs-quiet" data-workouts>{data.workouts}</p>
      <div className="hs-address">
        <span className="hs-quiet">Address</span>
        {address ? <><code data-address>{address}</code><button className="space-btn" onClick={() => void copy()}>Copy address</button></>
          : phone === undefined ? <span className="hs-quiet">Reading…</span>
          : <span className="hs-quiet">Your phone's address for Tavi, ending in <code>{data.path}</code>. Settings, Siri on your iPhone shows the first part.</span>}
        <span className="hs-said" role="status">{said}</span>
      </div>
      <p className="hs-quiet">The key goes in the header <code>{data.header}</code>. It is the one from Settings, Siri on your iPhone, and is never shown here.</p>
      {data.sections.map(s => <section key={s.title} className="hs-setup-part" aria-label={s.title}>
        <h4 className="hs-h4">{s.title}</h4>
        <ol className="hs-steps">{s.steps.map((st, i) => <li key={i}>{st.text}{st.confirm && <span className="hs-tag">to confirm on the phone</span>}
          {st.lines && <pre className="hs-lines-box">{st.lines.join("\n")}</pre>}</li>)}</ol>
      </section>)}
      <section className="hs-setup-part" aria-label="Or Health Auto Export">
        <h4 className="hs-h4">{data.alternative[0]}</h4>
        <ol className="hs-steps">{data.alternative.slice(1).map((l, i) => <li key={i}>{l}</li>)}</ol>
      </section>
    </>}
  </div>;
}

function HistoryPanel({ close }: { close: () => void }) {
  const pick = useRef<HTMLInputElement>(null);
  const [since, setSince] = useState(""), [busy, setBusy] = useState(false), [said, say] = useState<{ summary?: string; kept?: string | null; error?: string } | null>(null);
  const bring = async (e: React.FormEvent) => {
    e.preventDefault();
    const file = pick.current?.files?.[0];
    if (!file) { say({ error: "Choose the export.xml file first." }); return; }
    setBusy(true); say(null);
    try {
      const r = await fetch(`/api/hq/body/watch/apple-import${since ? `?since=${since}` : ""}`, { method: "POST", body: file, cache: "no-store", headers: { "Content-Type": "application/xml" } });
      const value = await r.json().catch(() => ({}));
      say(r.ok ? { summary: value.summary, kept: value.kept } : { error: value.error ?? "That file could not be brought in." });
    } catch (err) { say({ error: fault(err) }); }
    finally { setBusy(false); }
  };
  return <form className="hs-panel-box" onSubmit={bring} aria-label="Bring in your Apple Health history">
    <div className="hs-head"><h3 className="hs-h3">Bring in your Apple Health history</h3><button type="button" className="space-btn" data-escape onClick={close}>Close</button></div>
    <ol className="hs-steps">
      <li>On the iPhone: Health, your picture at the top, Export All Health Data. Send the zip to this PC and unzip it.</li>
      <li>Choose <code>export.xml</code> from the <code>apple_health_export</code> folder. It can be several GB; it is read as it comes, and stays on this PC.</li>
      <li>A day already here is replaced, figure by figure; a weight you typed is kept.</li>
    </ol>
    <div className="hs-inline">
      <label>The file <input ref={pick} type="file" accept=".xml,text/xml,application/xml" aria-label="The export.xml file" /></label>
      <label>From <input type="date" value={since} onChange={e => setSince(e.target.value)} aria-label="From this day (leave empty for all)" /></label>
      <button className="space-btn hs-primary" type="submit" disabled={busy}>{busy ? "Bringing it in…" : "Bring it in"}</button>
    </div>
    {busy && <p className="hs-quiet" role="status">Reading the file. A big export takes a minute or two.</p>}
    {said?.error && <p className="hs-error" role="alert">{said.error}</p>}
    {said?.summary && <p className="hs-words" role="status" data-history>{said.summary}{said.kept ? ` ${said.kept}` : ""}</p>}
  </form>;
}
