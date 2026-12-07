// Body scan in the Body part: bring in a recording (Record3D, by file pick, sent in pieces), the scans with their state
// while measured, a scan's figures (girths with how much was seen, or why withheld; widths, depths, height), the newest
// against the one before with the app's own sentences and the noise line, the front and side outlines to scale beside
// the previous scan's (a comparison of measurements on one metric grid, not a photo), the small model with its measured
// rings, the set-up test, the capture details and reading options, and the steps. Figures and words come from the PC.
import { useEffect, useMemo, useRef, useState } from "react";
import { body, dayName, fault, useBody } from "./helpers";
import { useStore } from "../store";
import type { Measured } from "../../../../src/body/scan/engine";
import { bringIn } from "../../shared/measure/upload";

type Scan = { id: string; taken_at: string; local_day: string; source: "tavi-app" | "record3d"; device: string; frames: number; quality: string; state: "measuring" | "measured" | "refused" | "failed"; why: string; figures: (Measured | { ok: false; why: string }) | null; files: { raw: boolean; model: boolean; thumbs: number; capture?: string[] }; note: string; options: Record<string, unknown>; progress?: number };
type Line = { key: string; name: string; cm: number; words: string };
type Screen = { scans: Scan[]; latest: { scan: Scan; lines: Line[] } | null; noise: { scans: number; smallest: Record<string, number> } | null; no_repeat: string | null; setup: { group: string | null; measured: number; days: number; needed: number; words: string }; steps: { tripod: string[]; record3d: string[] }; limits: string; no_fat: string };
const NAMES: Record<string, string> = { chest: "Chest", waist: "Waist", hips: "Hips", neck: "Neck", thigh_l: "Left thigh", thigh_r: "Right thigh", calf_l: "Left calf", calf_r: "Right calf", shoulders: "Shoulders" };
const measured = (s: Scan | undefined | null): Measured | null => s?.figures && s.figures.ok ? s.figures as Measured : null;

export default function ScanSection() {
  const { data, error, setData, reload } = useBody<Screen>("/scans", ["scan"]);
  const [open, setOpen] = useState<string | null>(null);
  const [said, say] = useState<string | null>(null);
  const [sending, setSending] = useState<{ sent: number; total: number } | null>(null);
  const file = useRef<HTMLInputElement>(null), section = useRef<HTMLElement>(null);
  // a bot's open_health for the scans lands here
  const items = useStore(s => s.items);
  useEffect(() => {
    const newest = Object.values(items).filter(i => i.kind === "body" && (i.payload as { view?: string }).view === "scans").sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (newest && Date.now() - Date.parse(newest.created_at) < 60_000) section.current?.scrollIntoView({ block: "start" });
  }, [items]);
  // while one is measuring, read again every few seconds for its progress
  const busy = data?.scans.some(s => s.state === "measuring");
  useEffect(() => { if (!busy) return; const t = setInterval(() => void reload(), 2500); return () => clearInterval(t); }, [busy, reload]);
  const send = async (f: File | undefined) => {
    if (!f) return;
    say(null); setSending({ sent: 0, total: f.size });
    try { const r = await bringIn(f, { setUp: data?.setup.group ?? null, onProgress: setSending }); say("Brought in. Measuring it now."); setOpen(r.scan.id); void reload(); }
    catch (err) { say(fault(err)); }
    finally { setSending(null); if (file.current) file.current.value = ""; }
  };
  const shown = data?.scans.find(s => s.id === open) ?? data?.scans[0] ?? null;
  return <section className="hs-section" aria-labelledby="hs-scans-title" ref={section} id="hs-scans">
    <h2 className="hs-h2" id="hs-scans-title">Body scan</h2>
    {error && <p className="hs-error" role="alert">{error}</p>}
    <div className="hs-actions">
      <button className="space-btn hs-primary" onClick={() => file.current?.click()} disabled={!!sending}>Bring in a recording</button>
      <input ref={file} type="file" accept=".r3d" hidden aria-label="A Record3D recording" onChange={e => void send(e.target.files?.[0])} />
      <span className="hs-said" role="status">{said}</span>
    </div>
    {sending && <div><div className="hs-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * sending.sent / sending.total)}><span style={{ width: `${100 * sending.sent / sending.total}%` }} /></div><p className="hs-quiet">Sending {(sending.sent / 1048576).toFixed(0)} of {(sending.total / 1048576).toFixed(0)} MB</p></div>}
    {data && <>
      {data.latest && <Latest lines={data.latest.lines} noRepeat={data.no_repeat} day={data.latest.scan.local_day} />}
      <Setup s={data.setup} onStart={async () => { try { await body("/scans/setup", "POST", {}); say("Set-up test started: the next three scans count towards it."); void reload(); } catch (err) { say(fault(err)); } }} />
      {data.scans.length > 0 && <ul className="hs-scan-list">{data.scans.map(s => <li key={s.id}><button className="hs-row" aria-current={shown?.id === s.id ? "true" : undefined} onClick={() => setOpen(s.id)}>
        <span className="hs-row-day">{dayName(s.local_day)}</span>
        <span className="hs-row-main"><b>{s.source === "record3d" ? "Record3D recording" : "Tavi app scan"}</b><small>{headline(s)}</small></span>
        <span className="hs-row-words">{s.state === "measured" ? s.quality : s.state}</span></button></li>)}</ul>}
      {shown && <ScanPage key={shown.id} scan={shown} before={data.scans.filter(s => s.state === "measured" && s.taken_at < shown.taken_at)[0] ?? null}
        onChanged={(next?: Screen) => { if (next) setData(next); else void reload(); }} say={say} />}
      <p className="hs-quiet">{data.limits} {data.no_fat}</p>
      <details className="hs-measure-days"><summary>How to scan: the tripod, and Record3D</summary>
        <ol className="hs-steps">{data.steps.tripod.map(t => <li key={t}>{t}</li>)}</ol>
        <ol className="hs-steps">{data.steps.record3d.map(t => <li key={t}>{t}</li>)}</ol>
      </details>
    </>}
  </section>;
}
function headline(s: Scan) {
  if (s.state === "measuring") return `Measuring${s.progress !== undefined ? ` ${Math.round(s.progress * 100)}%` : ""}…`;
  if (s.state !== "measured") return s.why || "Couldn't be measured.";
  const m = measured(s); if (!m) return "";
  return ["waist", "chest", "hips"].map(k => m.girths[k]?.cm ? `${NAMES[k].toLowerCase()} ${m.girths[k].cm} cm` : null).filter(Boolean).join(", ") || `height ${m.height.cm} cm`;
}
function Latest({ lines, noRepeat, day }: { lines: Line[]; noRepeat: string | null; day: string }) {
  return <div className="hs-card"><h3>Newest scan, {dayName(day)}</h3><ul className="hs-lines">{lines.map(l => <li key={l.key}>{l.words}</li>)}</ul>{noRepeat && <p className="hs-quiet">{noRepeat}</p>}</div>;
}
function Setup({ s, onStart }: { s: Screen["setup"]; onStart: () => void }) {
  return <details className="hs-measure-days"><summary>The set-up test{s.group ? `: ${s.measured} of ${s.needed} scans` : ""}</summary>
    <p className="hs-quiet">{s.words}</p>
    <button className="space-btn" onClick={onStart}>{s.group ? "Start it again" : "Start the set-up test"}</button></details>;
}

function ScanPage({ scan, before, onChanged, say }: { scan: Scan; before: Scan | null; onChanged: (next?: Screen) => void; say: (s: string | null) => void }) {
  const m = measured(scan), b = measured(before);
  const [asking, ask] = useState(false);
  const act = async (fn: () => Promise<unknown>, done: string) => { try { await fn(); say(done); onChanged(); } catch (err) { say(fault(err)); } };
  return <div className="hs-scan-page">
    <h3 className="hs-h3">{scan.source === "record3d" ? "Record3D recording" : "Tavi app scan"}, {dayName(scan.local_day, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</h3>
    {scan.state === "measuring" && <p className="hs-words">Measuring{scan.progress !== undefined ? ` (${Math.round(scan.progress * 100)}%)` : ""}…</p>}
    {scan.state !== "measured" && scan.state !== "measuring" && <p className="hs-words">{scan.why}</p>}
    {m && <div className="hs-scan-view">
      <ScanModel id={scan.id} has={scan.files.model} />
      <div>
        <table className="hs-table"><caption className="hs-quiet">Girths, as a tape would go round ({m.quality} scan, {m.frames.usable} frames)</caption>
          <thead><tr><th scope="col">Where</th><th scope="col">cm</th><th scope="col">Before</th><th scope="col">Seen</th></tr></thead>
          <tbody>{Object.entries(m.girths).map(([k, g]) => <tr key={k}><td>{NAMES[k] ?? k}</td>
            <td className="hs-num">{g.cm ?? <span className="hs-scan-withheld">withheld</span>}</td>
            <td className="hs-num">{b?.girths[k]?.cm ?? ""}</td>
            <td className="hs-scan-quality">{g.cm === null ? g.withheld : `${Math.round(g.seen * 100)}%, within ${g.agree} cm`}</td></tr>)}
            <tr><td>Height</td><td className="hs-num">{m.height.cm}</td><td className="hs-num">{b?.height.cm ?? ""}</td><td className="hs-scan-quality">spread {m.height.spread} cm</td></tr></tbody></table>
        <table className="hs-table"><caption className="hs-quiet">Widths (facing) and depths (side-on), cm</caption>
          <thead><tr><th scope="col">Where</th><th scope="col">Width</th><th scope="col">Depth</th></tr></thead>
          <tbody>{["shoulders", "chest", "waist", "hips", "neck"].map(k => <tr key={k}><td>{NAMES[k]}</td><td className="hs-num">{m.widths[k]?.cm ?? ""}</td><td className="hs-num">{m.depths[k]?.cm ?? ""}</td></tr>)}</tbody></table>
        <Outlines now={m} before={b} beforeDay={before?.local_day ?? null} />
      </div>
    </div>}
    <details className="hs-measure-days"><summary>Capture details</summary>
      <ul className="hs-lines">{[...(scan.files.capture ?? []), `${scan.frames} frames from ${scan.device || "the phone"}.`].map(n => <li key={n}>{n}</li>)}</ul>
      {scan.files.raw && <ReadOptions scan={scan} onDone={() => act(async () => undefined, "Reading it again with those options.")} />}
    </details>
    <div className="hs-actions">
      {scan.files.raw && <button className="space-btn" onClick={() => void act(() => body(`/scans/${scan.id}/measure`, "POST", {}), "Measuring it again.")}>Measure again</button>}
      {scan.files.raw && <button className="space-btn" onClick={() => void act(() => body(`/scans/${scan.id}/raw`, "DELETE"), "The raw recording was removed; the figures stay.")}>Remove the raw recording</button>}
      {asking ? <span className="hs-ask">Delete this scan and its figures? <button className="space-btn" onClick={() => ask(false)}>Keep it</button><button className="space-btn hs-danger" onClick={() => void act(() => body(`/scans/${scan.id}`, "DELETE"), "Deleted.")}>Delete it</button></span>
        : <button className="space-btn hs-danger" onClick={() => ask(true)}>Delete this scan</button>}
    </div>
  </div>;
}
function ReadOptions({ scan, onDone }: { scan: Scan; onDone: () => void }) {
  const [o, setO] = useState({ rotate: Number(scan.options.rotate ?? 0), mirror: !!scan.options.mirror, gravity_sign: Number(scan.options.gravity_sign ?? 1), principal: String(scan.options.principal ?? "given") });
  return <form className="hs-form" onSubmit={async e => { e.preventDefault(); await body(`/scans/${scan.id}/options`, "POST", { ...(scan.source === "record3d" && o.rotate === 0 && scan.options.rotate === undefined ? {} : { rotate: o.rotate }), mirror: o.mirror, gravity_sign: o.gravity_sign, principal: o.principal }); onDone(); }}>
    <label>Turn <select value={o.rotate} onChange={e => setO({ ...o, rotate: Number(e.target.value) })}>{[0, 90, 180, 270].map(d => <option key={d} value={d}>{d} degrees</option>)}</select></label>
    <label>Mirror <select value={o.mirror ? "yes" : "no"} onChange={e => setO({ ...o, mirror: e.target.value === "yes" })}><option value="no">No</option><option value="yes">Yes</option></select></label>
    <label>Gravity <select value={o.gravity_sign} onChange={e => setO({ ...o, gravity_sign: Number(e.target.value) })}><option value={1}>As given</option><option value={-1}>Turned round</option></select></label>
    <label>Principal point <select value={o.principal} onChange={e => setO({ ...o, principal: e.target.value })}>{["given", "mirror-x", "mirror-y", "mirrored"].map(p => <option key={p} value={p}>{p}</option>)}</select></label>
    <button className="space-btn" type="submit">Read it again</button>
  </form>;
}

/** The facing and side-on outlines, to scale on one metric grid, this scan solid and the one before dashed. */
function Outlines({ now, before, beforeDay }: { now: Measured; before: Measured | null; beforeDay: string | null }) {
  const H = Math.ceil(Math.max(now.height.cm, before?.height.cm ?? 0) / 10) * 10 + 10, half = 45, scale = 2.2;
  const path = (o: { h: number; l: number; r: number }[]) => o.length ? `M ${o.map(p => `${(half + p.l) * scale} ${(H - p.h) * scale}`).join(" L ")} L ${[...o].reverse().map(p => `${(half + p.r) * scale} ${(H - p.h) * scale}`).join(" L ")} Z` : "";
  const panel = (title: string, which: "front" | "side") => <figure className="hs-chart"><svg viewBox={`0 0 ${2 * half * scale} ${H * scale}`} role="img" aria-label={`${title} outline to scale${before ? `, with ${beforeDay}'s dashed` : ""}`}>
    {Array.from({ length: H / 10 + 1 }, (_, k) => <line key={`h${k}`} className="hs-grid" x1={0} x2={2 * half * scale} y1={k * 10 * scale} y2={k * 10 * scale} />)}
    {Array.from({ length: (2 * half) / 10 + 1 }, (_, k) => <line key={`v${k}`} className="hs-grid" y1={0} y2={H * scale} x1={k * 10 * scale} x2={k * 10 * scale} />)}
    {before && <path className="is-before" d={path(before.outlines[which])} />}
    <path className="is-now" d={path(now.outlines[which])} />
  </svg><figcaption className="hs-legend">{title} · grid 10 cm{before ? " · dashed: the scan before" : ""}</figcaption></figure>;
  return <div className="hs-scan-outlines hs-exercise-grid">{panel("Facing", "front")}{panel("Side-on", "side")}</div>;
}

type Ring = { h: number; part: string; pts: [number, number][] };
/** The small model: the measured sections as rings (three.js, as the project viewer uses), the measured ones marked. */
function ScanModel({ id, has }: { id: string; has: boolean }) {
  const host = useRef<HTMLDivElement>(null), [model, setModel] = useState<{ rings: Ring[]; girths: Record<string, number>; height: number } | null>(null);
  useEffect(() => { if (!has) return; let gone = false; void body<{ rings: Ring[]; girths: Record<string, number>; height: number }>(`/scans/${id}/model`).then(m => { if (!gone) setModel(m); }).catch(() => undefined); return () => { gone = true; }; }, [id, has]);
  const labels = useMemo(() => model ? Object.entries(model.girths).map(([k, h]) => ({ k, h })) : [], [model]);
  useEffect(() => {
    const el = host.current; if (!el || !model) return;
    let stop = () => undefined as void;
    void Promise.all([import("three"), import("three/addons/controls/OrbitControls.js")]).then(([THREE, { OrbitControls }]) => {
      if (!host.current) return;
      const w = el.clientWidth || 400, hgt = 420, renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setPixelRatio(Math.min(2, devicePixelRatio)); renderer.setSize(w, hgt); el.querySelector("canvas")?.remove(); el.prepend(renderer.domElement);
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(35, w / hgt, 1, 2000);
      camera.position.set(0, model.height * 0.55, 330);
      const css = getComputedStyle(el), ink = css.getPropertyValue("--ink-3").trim() || "#888", accent = css.getPropertyValue("--accent").trim() || "#c60";
      const marked = new Set(labels.map(l => `${Math.round(l.h / 2) * 2}`));
      for (const r of model.rings) {
        // each ring as line segments joining its points round (the declarations the app keeps for three.js have these)
        const seg = new Float32Array(r.pts.length * 6);
        r.pts.forEach(([x, z], k) => { const [x2, z2] = r.pts[(k + 1) % r.pts.length]; seg.set([x, r.h, z, x2, r.h, z2], k * 6); });
        const g = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(seg, 3));
        const isMarked = r.part === "trunk" && marked.has(`${r.h}`);
        scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: isMarked ? accent : ink, transparent: !isMarked, opacity: isMarked ? 1 : 0.55 })));
      }
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.set(0, model.height * 0.5, 0); controls.enableDamping = true; controls.update();
      let raf = 0;
      const draw = () => { raf = requestAnimationFrame(draw); controls.update(); renderer.render(scene, camera);
        for (const l of labels) { const tag = el.querySelector<HTMLElement>(`[data-ring="${l.k}"]`); if (!tag) continue; const p = new THREE.Vector3(0, l.h, 0).project(camera); tag.style.left = `${(p.x * 0.5 + 0.5) * w + 70}px`; tag.style.top = `${(-p.y * 0.5 + 0.5) * hgt - 8}px`; } };
      draw();
      stop = () => { cancelAnimationFrame(raf); controls.dispose(); renderer.dispose(); };
    }).catch(() => { if (host.current) host.current.textContent = "This screen can't show 3D."; });
    return () => stop();
  }, [model, labels]);
  if (!has) return <div className="hs-scan-3d"><p className="hs-quiet" style={{ padding: 16 }}>No model for this scan.</p></div>;
  return <div className="hs-scan-3d" ref={host} aria-label="The scan's measured sections as rings; drag to turn">
    {labels.map(l => <span key={l.k} data-ring={l.k} className="hs-scan-ring-label">{NAMES[l.k] ?? l.k}</span>)}
  </div>;
}
