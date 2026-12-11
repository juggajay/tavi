// The plan beside the model (the project space): the model drawn flat from above in a pane on the left, from the
// viewer's own built parts (plan-geometry.ts does the sums). Two canvases: the parts (drawn again only when the model, the
// cut, what is hidden or the preview changes) and, over them, what is picked and what is under the pointer (drawn on
// every pick and hover, a few parts at most). Each piece of an arrangement has its name as a real button. A click picks
// what a click in the model picks, through the same hands: a piece first, then the part under the pointer. Shift-click
// adds the part under the pointer to the pick or takes it out, as Shift-click in the model does.
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import type { ModelPayload, Vec3 } from "../../../../src/shared/protocol";
import type { Viewer3D } from "../../shared/model3d-viewer/viewer";
import { mm } from "../../../../src/shared/model3d/spot";
import { cutAway, drawOrder, fitPlan, footprint, outline, partAt, tagSpots, toModel, toPane, type Foot, type P2, type PlanCut, type PlanView } from "./plan-geometry";

export type PlanHandle = { hover(n: number): void };
export type PlanMarks = { added: number[]; changed: number[]; removed: number[] };
type Props = {
  viewer: Viewer3D; payload: ModelPayload; title: string; lit: number[]; hidden: number[]; cut: PlanCut | null; marks: PlanMarks | null;
  pickedPiece: string | null; canPick: boolean; theme: number;
  onPart(n: number, at: Vec3): void; onPiece(name: string): void; onNothing(): void; onHover(n: number): void;
  /** Shift-click: the part under the pointer goes into the pick or comes out of it, as Shift-click in the model. */
  onAdd(n: number, at: Vec3): void;
};
const PAD = 52;

const LEVEL_KEY = "tavi-space-plan-level", LEVEL = 1200;

export const Plan = forwardRef<PlanHandle, Props>(function Plan({ viewer, payload, title, lit, hidden, cut: slice, marks, pickedPiece, canPick, theme, onPart, onPiece, onNothing, onHover, onAdd }, ref) {
  const body = useRef<HTMLDivElement>(null), base = useRef<HTMLCanvasElement>(null), top = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  // the plan's own level: cut 1200 up, as a drawing's plan is, without cutting the model beside it (kept in this browser)
  const [level, setLevel] = useState(() => { try { return localStorage.getItem(LEVEL_KEY) === "1"; } catch { return false; } });
  const hover = useRef(-1), hits = useRef<number[]>([]);
  // each part's footprint, once per model
  const feet = useMemo(() => {
    const t0 = performance.now(), out = viewer.shapes.parts.map((p, n) => (p.mesh ? footprint(viewer.cornersOf(n)) : null));
    return { list: out, order: drawOrder(out), ms: performance.now() - t0 };
  }, [viewer]);
  const index = useMemo(() => new Map(payload.parts.map((p, i) => [p.id, i])), [payload]);
  const arr = payload.arrangement, baseAt = arr?.base ? index.get(arr.base.part) ?? -1 : -1;
  const pieces = useMemo(() => (arr?.pieces ?? []).map((pc) => ({ name: pc.name, parts: pc.parts.map((id) => index.get(id)).filter((n): n is number => n !== undefined) })).map((pc) => ({ ...pc, foot: outline(pc.parts.map((n) => feet.list[n])) })).filter((pc): pc is { name: string; parts: number[]; foot: Foot } => !!pc.foot), [arr, index, feet]);
  const pieceOf = useMemo(() => { const m = new Map<number, string>(); for (const pc of pieces) for (const n of pc.parts) m.set(n, pc.name); return m; }, [pieces]);
  const whole = useMemo(() => outline(feet.list), [feet]);
  // (measured up from the base's top when there is one, else from the model's underside; the Slice tool's own cut wins)
  const floor = arr?.base ? 0 : whole?.bottom ?? 0;
  const cut: PlanCut | null = useMemo(() => slice ?? (level ? { axis: 2, at: floor + LEVEL, keep: -1 } : null), [slice, level, floor]);
  const toggleLevel = () => { const on = !level; setLevel(on); try { localStorage.setItem(LEVEL_KEY, on ? "1" : "0"); } catch { /* for this visit */ } };
  const view: PlanView | null = useMemo(() => (whole && size.w > 2 * PAD + 20 && size.h > 2 * PAD + 20 ? fitPlan(whole.min, whole.max, size.w, size.h, PAD) : null), [whole, size]);
  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const drawn = (n: number) => !hiddenSet.has(n) && !cutAway(feet.list[n]!, cut);
  // what the drawing and the pointer read (they are called from outside a render too: the model's own hover)
  const live = useRef({ view, drawn, feet, lit, canPick, pieceOf, pickedPiece, marks, size });
  live.current = { view, drawn, feet, lit, canPick, pieceOf, pickedPiece, marks, size };

  useEffect(() => {
    const el = body.current!;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const colours = () => {
    const css = getComputedStyle(body.current!), v = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
    return { paper: v("--raised", "#FFFAF4"), fill: v("--plan-fill", "#EFE3D2"), line: v("--plan-line", "#6B5E4E"), slab: v("--plan-slab", "#E6DFD6"), ink: v("--ink-3", "#62564F"), pick: v("--space-pick", "#2E7FD6"), pickLine: v("--space-pick-line", "#2876C8"), add: v("--space-add", "#209864"), change: v("--space-change", "#D9930D"), remove: v("--space-remove", "#B02C43"), cut: v("--space-cut", "#B74717"), mono: v("--f-mono", "monospace") };
  };
  const ready = (canvas: HTMLCanvasElement) => {
    const s = live.current.size, dpr = Math.min(2, devicePixelRatio || 1), w = Math.round(s.w * dpr), h = Math.round(s.h * dpr);
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, s.w, s.h);
    return ctx;
  };
  const trace = (ctx: CanvasRenderingContext2D, v: PlanView, f: Foot) => {
    ctx.beginPath();
    f.poly.forEach((p, i) => { const [x, y] = toPane(v, p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.closePath();
  };

  // the parts: lowest first, so that what is higher covers it, as seen from above
  useEffect(() => {
    if (!base.current || !view || !whole) return;
    const t0 = performance.now(), ctx = ready(base.current), c = colours();
    const added = new Set(marks?.added), changed = new Set(marks?.changed), removed = new Set(marks?.removed);
    ctx.lineJoin = "round";
    ctx.lineWidth = 1;
    for (const n of feet.order) {
      const f = feet.list[n]!;
      if (!drawn(n) || removed.has(n)) continue;
      trace(ctx, view, f);
      ctx.fillStyle = added.has(n) ? c.add : changed.has(n) ? c.change : n === baseAt ? c.slab : c.fill;
      ctx.globalAlpha = marks && !added.has(n) && !changed.has(n) ? 0.55 : 1;
      ctx.fill();
      ctx.strokeStyle = c.line;
      ctx.globalAlpha = n === baseAt ? 0.4 : marks && !added.has(n) && !changed.has(n) ? 0.4 : 0.9;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    // a changed part also carries a slash, and a removed one is a dashed outline with a cross: not by colour alone
    for (const n of feet.order) {
      const f = feet.list[n]!;
      if (!drawn(n) || (!changed.has(n) && !removed.has(n))) continue;
      const a = toPane(view, f.min), b = toPane(view, f.max);
      ctx.save();
      trace(ctx, view, f);
      if (removed.has(n)) { ctx.setLineDash([4, 3]); ctx.strokeStyle = c.remove; ctx.lineWidth = 1.4; ctx.stroke(); ctx.setLineDash([]); }
      ctx.clip();
      ctx.strokeStyle = removed.has(n) ? c.remove : c.paper;
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      if (removed.has(n)) { ctx.moveTo(a[0], b[1]); ctx.lineTo(b[0], a[1]); }
      ctx.stroke();
      ctx.restore();
    }
    // the overall sizes, below and to the left
    const lo = toPane(view, whole.min), hi = toPane(view, whole.max);
    ctx.strokeStyle = c.ink; ctx.fillStyle = c.ink; ctx.lineWidth = 1; ctx.globalAlpha = 0.85;
    ctx.font = `500 11px ${c.mono}`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const y = lo[1] + 26, x = lo[0] - 26;
    ctx.beginPath();
    ctx.moveTo(lo[0], y); ctx.lineTo(hi[0], y); ctx.moveTo(lo[0], y - 5); ctx.lineTo(lo[0], y + 5); ctx.moveTo(hi[0], y - 5); ctx.lineTo(hi[0], y + 5);
    ctx.moveTo(x, lo[1]); ctx.lineTo(x, hi[1]); ctx.moveTo(x - 5, lo[1]); ctx.lineTo(x + 5, lo[1]); ctx.moveTo(x - 5, hi[1]); ctx.lineTo(x + 5, hi[1]);
    ctx.stroke();
    ctx.fillText(mm(Math.round(whole.max[0] - whole.min[0])), (lo[0] + hi[0]) / 2, y + 12);
    ctx.save(); ctx.translate(x - 12, (lo[1] + hi[1]) / 2); ctx.rotate(-Math.PI / 2); ctx.fillText(mm(Math.round(whole.max[1] - whole.min[1])), 0, 0); ctx.restore();
    // a cut along or across: where it is
    if (cut && cut.axis !== 2) {
      const p = cut.axis === 0 ? [toPane(view, [cut.at, whole.min[1]]), toPane(view, [cut.at, whole.max[1]])] : [toPane(view, [whole.min[0], cut.at]), toPane(view, [whole.max[0], cut.at])];
      ctx.strokeStyle = c.cut; ctx.globalAlpha = 1; ctx.lineWidth = 1.5; ctx.setLineDash([7, 4]);
      ctx.beginPath(); ctx.moveTo(p[0][0], p[0][1]); ctx.lineTo(p[1][0], p[1][1]); ctx.stroke(); ctx.setLineDash([]);
    }
    ctx.globalAlpha = 1;
    body.current!.dataset.drawMs = (performance.now() - t0).toFixed(2);
    body.current!.dataset.feetMs = feet.ms.toFixed(2);
    body.current!.dataset.parts = String(feet.order.filter(drawn).length);
    body.current!.dataset.marks = marks ? `${marks.added.length},${marks.changed.length},${marks.removed.length}` : "";
  }, [view, feet, hiddenSet, cut, marks, theme, baseAt]);

  // what is picked, and what is under the pointer
  const drawTop = () => {
    const now = live.current;
    if (!top.current || !now.view) return;
    const ctx = ready(top.current), c = colours();
    ctx.lineJoin = "round";
    const one = (n: number, fill: number, width: number) => {
      const f = now.feet.list[n];
      if (!f || !now.drawn(n)) return;
      trace(ctx, now.view!, f);
      ctx.globalAlpha = fill; ctx.fillStyle = c.pick; ctx.fill();
      ctx.globalAlpha = 1; ctx.strokeStyle = c.pickLine; ctx.lineWidth = width; ctx.stroke();
    };
    // (lowest first here too, so a picked stud under a picked plate doesn't show through it)
    for (const n of [...now.lit].sort((a, b) => (now.feet.list[a]?.top ?? 0) - (now.feet.list[b]?.top ?? 0))) one(n, 0.8, 1);
    if (hover.current >= 0 && !now.lit.includes(hover.current)) one(hover.current, 0.22, 1.6);
    body.current!.dataset.lit = String(now.lit.length);
    body.current!.dataset.hover = String(hover.current);
  };
  useEffect(drawTop, [view, feet, lit, hiddenSet, cut, theme]);
  useImperativeHandle(ref, () => ({ hover(n: number) { if (n !== hover.current) (hover.current = n), drawTop(); } }), []);

  // the pointer on the plan
  const under = (e: { clientX: number; clientY: number }) => {
    const now = live.current, r = top.current!.getBoundingClientRect();
    if (!now.view) return { n: -1, at: [0, 0] as P2 };
    const t0 = performance.now(), at = toModel(now.view, [e.clientX - r.left, e.clientY - r.top]), n = partAt(now.feet.list, at[0], at[1], now.drawn, 3 / now.view.k);
    hits.current.push(performance.now() - t0);
    if (hits.current.length > 40) hits.current.shift();
    body.current!.dataset.hitMs = (hits.current.reduce((a, b) => a + b, 0) / hits.current.length).toFixed(3);
    return { n, at };
  };
  const move = (e: React.PointerEvent) => {
    if (!live.current.canPick) return;
    const { n } = under(e);
    top.current!.style.cursor = n >= 0 ? "pointer" : "default";
    if (n !== hover.current) (hover.current = n), drawTop(), onHover(n);
  };
  const leave = () => { if (hover.current >= 0) (hover.current = -1), drawTop(), onHover(-1); };
  const click = (e: React.MouseEvent) => {
    const now = live.current;
    if (!now.canPick) return;
    const t0 = performance.now(), { n, at } = under(e);
    body.current!.dataset.pickStart = String(t0);
    const spot: Vec3 = [Math.round(at[0] * 10) / 10, Math.round(at[1] * 10) / 10, n >= 0 ? now.feet.list[n]!.top : 0];
    // Shift-click: the part under the pointer (not its wall) goes into the pick or out of it; on nothing, the pick stays
    if (e.shiftKey) { if (n >= 0) onAdd(n, spot); return; }
    if (n < 0) return onNothing();
    const piece = now.pieceOf.get(n);
    // a piece first (from above a wall is one strip); a click on the piece already picked goes to the part under it
    if (piece && now.pickedPiece !== piece) onPiece(piece);
    else onPart(n, spot);
  };

  // for the checks: where a point of the model is on the plan (client px)
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("test")) return;
    (window as unknown as { __plan?: unknown }).__plan = { at: (p: P2) => { const v = live.current.view, r = top.current?.getBoundingClientRect(); if (!v || !r) return null; const q = toPane(v, p); return { x: r.left + q[0], y: r.top + q[1] }; } };
    return () => { delete (window as unknown as { __plan?: unknown }).__plan; };
  }, []);

  const tags = useMemo(() => (view && whole ? tagSpots(pieces.filter((pc) => pc.parts.some(drawn)), [(whole.min[0] + whole.max[0]) / 2, (whole.min[1] + whole.max[1]) / 2], view) : []), [view, whole, pieces, hiddenSet, cut]);
  const words = cut?.axis === 2 ? `Cut at ${mm(Math.round(cut.at - floor))} mm up, looking ${cut.keep < 0 ? "down" : "up"}` : "From above";
  return <section className="space-plan" aria-label="Plan">
    <div className="space-plan__body" ref={body} data-ready={view ? "1" : "0"}>
      <canvas ref={base} className="space-plan__parts" role="img" aria-label={`${title}, drawn flat from above`} />
      <canvas ref={top} className="space-plan__top" onPointerMove={move} onPointerLeave={leave} onClick={click} />
      {tags.map((t) => <button key={t.name} className="space-plan__tag" style={{ left: t.x, top: t.y }} aria-pressed={pickedPiece === t.name} disabled={!canPick} title={t.name} onClick={() => onPiece(t.name)}>{t.name}</button>)}
    </div>
    <footer className="space-plan__foot"><b>Plan</b><span className="space-plan__words" title={words}>{words}</span><button className="space-plan__level" aria-pressed={level && !slice} disabled={!!slice} title={slice ? "The plan follows the slice while it is on" : "Cut the plan 1200 up, to see what is at that level"} onClick={toggleLevel}>Cut at {LEVEL}</button></footer>
  </section>;
});
