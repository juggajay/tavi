// Small charts for Health, drawn as SVG with the app's own colours (they follow its light and dark looks). No chart
// library. Days run left to right at their true spacing; the value axis is fitted to the figures with a little room.
// Every chart says what it shows in words for a screen reader.
import { useId, useLayoutEffect, useRef, useState } from "react";

export type Point = { day: string; value: number | null };
export type Series = { name: string; points: Point[]; line?: boolean; dots?: boolean; tone?: "main" | "quiet" };
const PAD = { l: 44, r: 12, t: 12, b: 26 };
const time = (day: string) => Date.parse(`${day}T12:00:00Z`);
const short = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short" });
const tidy = (n: number) => String(Math.round(n * 10) / 10);

/** The chart's own width on screen, so its words stay at their real size. */
function useWidth() {
  const box = useRef<HTMLElement>(null), [width, setWidth] = useState(640);
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    const measure = () => setWidth(Math.max(240, Math.round(el.getBoundingClientRect().width) || 640));
    measure(); const watch = new ResizeObserver(measure); watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return { box, W: width };
}

function scale(values: number[], lo?: number) {
  let min = Math.min(...values), max = Math.max(...values);
  if (lo !== undefined) min = Math.min(min, lo);
  if (max - min < 1) { min -= 1; max += 1; }
  const pad = (max - min) * 0.1;
  return { min: lo !== undefined && min === lo ? lo : min - pad, max: max + pad };
}

export function LineChart({ series, label, unit, height = 200, from, to }: { series: Series[]; label: string; unit: string; height?: number; from?: string; to?: string }) {
  const id = useId(), { box, W } = useWidth();
  const all = series.flatMap(s => s.points).filter(p => p.value !== null) as { day: string; value: number }[];
  if (!all.length) return <figure className="hs-chart" ref={box}><p className="hs-empty">{label}: nothing yet.</p></figure>;
  const days = all.map(p => time(p.day)), t0 = from ? time(from) : Math.min(...days), t1 = to ? time(to) : Math.max(...days);
  const { min, max } = scale(all.map(p => p.value));
  const x = (day: string) => PAD.l + (t1 === t0 ? 0.5 : (time(day) - t0) / (t1 - t0)) * (W - PAD.l - PAD.r);
  const y = (v: number) => PAD.t + (1 - (v - min) / (max - min)) * (height - PAD.t - PAD.b);
  const ticks = [0, 1, 2, 3].map(i => min + (max - min) * i / 3);
  const first = series[0]?.points.find(p => p.value !== null), last = [...(series[0]?.points ?? [])].reverse().find(p => p.value !== null);
  const words = `${label}${first && last ? `, from ${tidy(first.value!)} ${unit} on ${short(first.day)} to ${tidy(last.value!)} ${unit} on ${short(last.day)}` : ""}.`;
  return <figure className="hs-chart" ref={box}>
    <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-labelledby={id}>
      <title id={id}>{words}</title>
      {ticks.map(v => <g key={v}><line className="hs-grid" x1={PAD.l} x2={W - PAD.r} y1={y(v)} y2={y(v)} /><text className="hs-axis" x={PAD.l - 6} y={y(v) + 4} textAnchor="end">{tidy(v)}</text></g>)}
      <text className="hs-axis" x={PAD.l} y={height - 6}>{short(from ?? all.reduce((a, p) => p.day < a ? p.day : a, all[0].day))}</text>
      <text className="hs-axis" x={W - PAD.r} y={height - 6} textAnchor="end">{short(to ?? all.reduce((a, p) => p.day > a ? p.day : a, all[0].day))}</text>
      {series.map(s => {
        const pts = s.points.filter(p => p.value !== null) as { day: string; value: number }[];
        return <g key={s.name} className={`hs-series hs-series--${s.tone ?? "main"}`}>
          {s.line !== false && pts.length > 1 && <polyline points={pts.map(p => `${x(p.day).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ")} />}
          {(s.dots ?? pts.length < 2) && pts.map(p => <circle key={p.day} cx={x(p.day)} cy={y(p.value)} r={3.2} />)}
        </g>;
      })}
    </svg>
    {series.length > 1 && <figcaption className="hs-legend">{series.map(s => <span key={s.name} className={`hs-key hs-key--${s.tone ?? "main"}`}>{s.name}</span>)}</figcaption>}
  </figure>;
}

export function BarChart({ bars, label, unit, height = 160 }: { bars: Point[]; label: string; unit: string; height?: number }) {
  const id = useId(), { box, W } = useWidth();
  const values = bars.map(b => b.value ?? 0);
  if (!values.some(v => v > 0)) return <figure className="hs-chart" ref={box}><p className="hs-empty">{label}: nothing yet.</p></figure>;
  const max = Math.max(...values) * 1.1, step = (W - PAD.l - PAD.r) / bars.length;
  const y = (v: number) => PAD.t + (1 - v / max) * (height - PAD.t - PAD.b);
  return <figure className="hs-chart" ref={box}>
    <svg viewBox={`0 0 ${W} ${height}`} role="img" aria-labelledby={id}>
      <title id={id}>{`${label}: ${bars.map(b => `${short(b.day)} ${tidy(b.value ?? 0)} ${unit}`).join(", ")}.`}</title>
      <line className="hs-grid" x1={PAD.l} x2={W - PAD.r} y1={y(0)} y2={y(0)} />
      <text className="hs-axis" x={PAD.l - 6} y={y(max / 1.1) + 4} textAnchor="end">{tidy(max / 1.1)}</text>
      {bars.map((b, i) => <rect key={b.day} className="hs-bar" x={PAD.l + i * step + step * 0.15} width={step * 0.7} y={y(b.value ?? 0)} height={y(0) - y(b.value ?? 0)} rx={3} />)}
      {bars.length > 0 && <><text className="hs-axis" x={PAD.l} y={height - 6}>{short(bars[0].day)}</text><text className="hs-axis" x={W - PAD.r} y={height - 6} textAnchor="end">{short(bars.at(-1)!.day)}</text></>}
    </svg>
  </figure>;
}
