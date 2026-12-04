// The project space (desktop only, loaded the first time it is opened): the open model fills the window and the owner
// works on it with a bot. A short column of tools floats at the top left (Select, Measure, Slice, Pieces, Views, and the
// viewer's own Pull apart and Sizes), "Back to Tavi" and the model's title sit at the top, and a card at the bottom
// left says what is picked. The conversation is the app's own, laid out as a strip on the right (ChatView). What is
// picked goes with the owner's next message as a pick (words.ts pickFor). It works on the viewer the pane already
// shows (model3d-viewer/viewer.ts, its "project space" methods), so nothing is built twice.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Item, ScreenPick, Vec3 } from "../../../../src/shared/protocol";
import type { CamState, Viewer3D } from "../../shared/model3d-viewer/viewer";
import { mm } from "../../../../src/shared/model3d/spot";
import { set, useStore } from "../store";
import { Icon } from "../components/Icon";
import { cardFor, chipFor, groupsOf, pickFor, pieceFor, piecesOf, type Picked } from "./words";
import { chooseSnap, endsOf, labelSpot, measure, nearestOnSegment, type Candidate, type P2, type Rect, type Snap, type V3 } from "./snap";
import { keep, keptFor } from "./lineage";
import { MakeTool } from "./MakeTool";

type Model = Extract<Item, { kind: "model" }>;
type End = { part: string; p: V3 };
type Measure = { id: number; a: End; b: End };
type Slice = { axis: 0 | 1 | 2; at: number; flip: boolean };
type SavedView = { name: string; cam: CamState };
type Panel = "slice" | "pieces" | "views";
type Props = { item: Model; viewer: Viewer3D | null; state: { apart: boolean; sizes: boolean }; onPick: (pick: ScreenPick | null) => void };

const AXES = [{ name: "Along", axis: 1, from: "from the front" }, { name: "Across", axis: 0, from: "from the left" }, { name: "Height", axis: 2, from: "up from the bottom" }] as const;
// Which side a cut hides first: the side nearest the usual corner view, so it opens toward him.
const KEEP: Record<0 | 1 | 2, -1 | 1> = { 0: -1, 1: 1, 2: -1 };
const VIEWS = [["top", "Top", "view_top"], ["front", "Front", "view_front"], ["side", "Side", "view_side"], ["hero", "Corner", "views"]] as const;
const viewsKey = (id: string) => `tavi-space-views:${id}`;
function loadViews(id: string): SavedView[] {
  try { const v = JSON.parse(localStorage.getItem(viewsKey(id)) ?? "[]"); return Array.isArray(v) ? v.filter(x => x && typeof x.name === "string" && Array.isArray(x.cam?.pos) && Array.isArray(x.cam?.target)) : []; } catch { return []; }
}
function storeViews(id: string, views: SavedView[]) {
  try { if (views.length) localStorage.setItem(viewsKey(id), JSON.stringify(views)); else localStorage.removeItem(viewsKey(id)); } catch { /* kept for this visit only */ }
}
let seq = 0;

export function Space({ item, viewer, state, onPick }: Props) {
  const payload = item.payload;
  const replaced = useStore(s => s.replaced);
  const [tool, setTool] = useState<"select" | "measure">("select");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [slice, setSlice] = useState<Slice | null>(null);
  const [measures, setMeasures] = useState<Measure[]>([]);
  const [pending, setPending] = useState<End | null>(null);
  const [views, setViews] = useState<SavedView[]>(() => loadViews(item.id));
  const [open, setOpen] = useState<string[]>([]);
  const [theme, setTheme] = useState(0);
  const root = useRef<HTMLDivElement>(null), back = useRef<HTMLButtonElement>(null);
  const index = useMemo(() => new Map(payload.parts.map((p, i) => [p.id, i])), [payload]);
  const pieces = useMemo(() => piecesOf(payload, item.title), [payload, item.title]);
  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const facts = (id: string) => { const b = viewer?.shapes.parts[index.get(id) ?? -1]; return b ? { size: b.size as Vec3, min: b.bbox.min as Vec3, max: b.bbox.max as Vec3 } : undefined; };
  // what the pointer handlers read (they are bound once per viewer)
  const live = useRef({ tool, picked, pending, measures, slice, hidden: hiddenSet, viewer, index, payload, apart: state.apart });
  live.current = { tool, picked, pending, measures, slice, hidden: hiddenSet, viewer, index, payload, apart: state.apart };
  const hover = useRef(-1), pointer = useRef<P2 | null>(null), snap = useRef<Snap | null>(null), selectStart = useRef(0);
  const lines = useRef(new Map<number, SVGGElement>()), labels = useRef(new Map<number, HTMLDivElement>());
  const liveLine = useRef<SVGGElement>(null), liveLabel = useRef<HTMLDivElement>(null), marker = useRef<SVGCircleElement>(null), cut = useRef<SVGPolygonElement>(null), pin = useRef<SVGGElement>(null);
  const timings = useRef({ hover: [] as number[], snap: [] as number[] });
  // how long finding the part (or the snap) under the pointer takes, on average over the last 40, for the checks
  const timed = (k: "hover" | "snap", ms: number) => { const t = timings.current[k]; t.push(ms); if (t.length > 40) t.shift(); root.current!.dataset[`${k}Ms`] = (t.reduce((a, b) => a + b, 0) / t.length).toFixed(2); };

  /* ---------- coming in and going back ---------- */
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
    const watch = new MutationObserver(() => setTheme(t => t + 1));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      watch.disconnect();
      onPick(null); set({ spaceChip: null });
      // back in the pane: the Open project space button again, for the keyboard
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".item-viewer .m3-btn--go")?.focus({ preventScroll: true }));
    };
  }, []);
  const goBack = () => set({ space: false, spaceChip: null });

  /* ---------- a newer version of the model: keep what still exists ---------- */
  const before = useRef<string | null>(null);
  useEffect(() => {
    // only while it stays open: coming in afresh starts with nothing picked
    const carry = before.current !== null;
    let related = before.current === item.id;
    for (let id = replaced[item.id], n = 0; id && n < 24; id = replaced[id], n++) if (id === before.current) { related = true; break; }
    before.current = item.id;
    const has = (id: string) => index.has(id);
    setHidden(h => h.filter(has));
    setMeasures(ms => ms.filter(m => has(m.a.part) && has(m.b.part)));
    setPending(p => (p && has(p.part) ? p : null));
    setOpen(o => o.filter(k => pieces.some(p => p.key === k)));
    setPicked(p => {
      const still = (q: Picked | null | undefined) => !q ? null : q.kind === "piece" ? (!q.piece || payload.arrangement?.pieces.some(x => x.name === q.piece) ? q : null) : q.ids.filter(has).length ? { ...q, ids: q.ids.filter(has) } : null;
      return (related ? still(p) : null) ?? (carry ? still(keptFor(item.id, replaced)?.picked as Picked | undefined) : null);
    });
    const mine = loadViews(item.id);
    if (!mine.length) for (let id = replaced[item.id], n = 0; id && n < 24; id = replaced[id], n++) { const before = loadViews(id); if (before.length) { storeViews(item.id, before); setViews(before); return; } }
    setViews(mine);
  }, [item.id]);
  useEffect(() => { keep(item.id, { picked: picked ?? undefined }); }, [picked, item.id]);

  /* ---------- the look: picked parts lit, the rest dimmed, hidden parts, the part under the pointer ---------- */
  const colours = () => {
    const css = getComputedStyle(root.current ?? document.documentElement);
    return { pick: css.getPropertyValue("--space-pick").trim() || "#2E7FD6", paper: css.getPropertyValue("--bg").trim() || "#F5EEE5", dim: Number(css.getPropertyValue("--space-dim")) || 0.35 };
  };
  const lit = useMemo(() => {
    if (!picked) return [];
    const ids = picked.kind === "piece" ? (picked.piece ? payload.arrangement?.pieces.find(p => p.name === picked.piece)?.parts ?? [] : payload.parts.map(p => p.id)) : picked.ids;
    return ids.map(id => index.get(id)).filter((n): n is number => n !== undefined);
  }, [picked, payload, index]);
  const look = useRef({ lit: [] as number[], hidden: [] as number[], colours: colours() });
  const paint = () => viewer?.setLook({ lit: look.current.lit, hidden: look.current.hidden, hover: hover.current >= 0 ? hover.current : undefined, ...look.current.colours });
  useEffect(() => {
    look.current = { lit, hidden: hidden.map(id => index.get(id)).filter((n): n is number => n !== undefined), colours: colours() };
    paint();
  }, [viewer, lit, hidden, theme]);

  /* ---------- the pick that goes with the next message, and the chip that shows it ---------- */
  useEffect(() => {
    if (!viewer) return;
    if (!picked) { onPick(null); set({ spaceChip: null }); return; }
    onPick(pickFor(item.id, item.title, payload, picked));
    set({ spaceChip: { text: chipFor(payload, picked), clear: () => setPicked(null) } });
  }, [picked, viewer, item.id]);

  /* ---------- the cut ---------- */
  const box = viewer ? (state.apart ? viewer.shapes.bboxApart : viewer.shapes.bbox) : null;
  useEffect(() => { viewer?.setClip(slice ? { axis: slice.axis, at: slice.at, keep: (slice.flip ? -KEEP[slice.axis] : KEEP[slice.axis]) as -1 | 1 } : null); draw(); }, [viewer, slice]);
  const hiddenSide = (p: V3) => { const s = live.current.slice; if (!s) return false; const keepSide = s.flip ? -KEEP[s.axis] : KEEP[s.axis]; return keepSide * (p[s.axis] - s.at) < -0.01; };

  /* ---------- drawing beside the model: measurements, the one being made, the snap ring and the cut's outline ---------- */
  const endOn = (v: Viewer3D, e: End) => { const n = live.current.index.get(e.part) ?? -1; return v.toScreen(e.p, n); };
  function draw() {
    const v = live.current.viewer;
    if (!v) return;
    const W = v.canvas.clientWidth, H = v.canvas.clientHeight, aim = live.current.tool === "measure" ? pointer.current : null;
    const taken: Rect[] = [];
    const place = (g: SVGGElement | null | undefined, label: HTMLDivElement | null | undefined, a: P2 | null, b: P2 | null) => {
      if (!g || !label) return;
      const on = !!a && !!b;
      g.style.display = on ? "" : "none"; label.style.display = on ? "" : "none";
      if (!a || !b) return;
      for (const l of g.querySelectorAll("line")) (l.setAttribute("x1", String(a.x)), l.setAttribute("y1", String(a.y)), l.setAttribute("x2", String(b.x)), l.setAttribute("y2", String(b.y)));
      const [ca, cb] = g.querySelectorAll("circle");
      ca?.setAttribute("cx", String(a.x)); ca?.setAttribute("cy", String(a.y)); cb?.setAttribute("cx", String(b.x)); cb?.setAttribute("cy", String(b.y));
      const w = label.offsetWidth, h = label.offsetHeight, at = labelSpot(a, b, w, h, aim, W, H, taken);
      taken.push({ x: at.x, y: at.y, w, h });
      label.style.transform = `translate(${Math.round(at.x)}px,${Math.round(at.y)}px)`;
      // never in the way of the point being aimed at
      label.classList.toggle("is-near", !!aim && aim.x > at.x - 14 && aim.x < at.x + w + 14 && aim.y > at.y - 14 && aim.y < at.y + h + 14);
    };
    for (const m of live.current.measures) place(lines.current.get(m.id), labels.current.get(m.id), endOn(v, m.a), endOn(v, m.b));
    const p = live.current.pending, s = snap.current;
    if (liveLabel.current && p && s) {
      const r = measure(p.p, s.p);
      liveLabel.current.querySelector("span")!.textContent = `${mm(Math.round(r.d))} mm`;
    }
    place(liveLine.current, liveLabel.current, p ? endOn(v, p) : null, p && s ? s.screen : null);
    // a picked spot: a pin where he clicked
    const pk = live.current.picked, pinned = pk?.kind === "spot" && pk.at ? v.toScreen(pk.at, live.current.index.get(pk.ids[0]) ?? -1) : null;
    if (pin.current) (pin.current.style.display = pinned ? "" : "none"), pinned && pin.current.setAttribute("transform", `translate(${pinned.x} ${pinned.y})`);
    const ring = marker.current;
    if (ring) {
      const on = live.current.tool === "measure" && !!s;
      ring.style.display = on ? "" : "none";
      if (on) (ring.setAttribute("cx", String(s!.screen.x)), ring.setAttribute("cy", String(s!.screen.y)), ring.setAttribute("class", `space-snap is-${s!.kind}`));
    }
    const outline = cut.current, sl = live.current.slice, bb = live.current.apart ? v.shapes.bboxApart : v.shapes.bbox;
    if (outline) {
      const pts: (P2 | null)[] = [];
      if (sl && bb) {
        const [i, j] = [0, 1, 2].filter(k => k !== sl.axis);
        for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]]) { const q = [0, 0, 0] as V3; q[sl.axis] = sl.at; q[i] = a ? bb.max[i] : bb.min[i]; q[j] = b ? bb.max[j] : bb.min[j]; pts.push(v.toScreen(q)); }
      }
      outline.style.display = pts.length && pts.every(Boolean) ? "" : "none";
      if (pts.length && pts.every(Boolean)) outline.setAttribute("points", pts.map(q => `${q!.x},${q!.y}`).join(" "));
    }
    if (selectStart.current) (root.current!.dataset.selectMs = (performance.now() - selectStart.current).toFixed(1)), (selectStart.current = 0);
  }
  useEffect(() => (viewer ? viewer.onFrame(draw) : undefined), [viewer]);
  useEffect(() => { draw(); }, [measures, pending, tool, picked]);

  /* ---------- the pointer on the model ---------- */
  const snapAt = (v: Viewer3D, x: number, y: number): Snap | null => {
    const r = v.canvas.getBoundingClientRect(), at = { x: x - r.left, y: y - r.top }, ray = v.rayAt(x, y), shapes = v.shapes;
    // over a part, or just beside one (a corner on the outline): the part, to find what is near
    let hit = v.pickAt(x, y);
    const over = !!hit;
    for (const [dx, dy] of [[6, 0], [-6, 0], [0, 6], [0, -6], [6, 6], [-6, -6], [6, -6], [-6, 6]]) if (!hit) hit = v.pickAt(x + dx, y + dy);
    if (!hit) return null;
    // corners only from the parts beside the one under the pointer (their boxes within 60 mm of the point hit)
    const near: number[] = [hit.index];
    shapes.parts.forEach((p, n) => {
      if (n === hit.index || live.current.hidden.has(p.id) || !p.mesh) return;
      const b = p.bbox, q = hit.point;
      if ([0, 1, 2].every(k => q[k] >= b.min[k] - 60 && q[k] <= b.max[k] + 60)) near.push(n);
    });
    const out: Candidate[] = [];
    for (const n of near.slice(0, 12)) {
      const c = v.cornersOf(n), o = v.offsetOf(n), b = shapes.parts[n].bbox;
      const push = (kind: Candidate["kind"], p: V3) => { if (hiddenSide([p[0] + o[0], p[1] + o[1], p[2] + o[2]])) return; const s = v.toScreen(p, n); if (s) out.push({ kind, p, part: n, screen: s }); };
      for (let i = 0; i < c.length; i += 3) push("corner", [c[i], c[i + 1], c[i + 2]]);
      // a straight member square to the axes: the middle of each end too
      if (c.length === 24) for (const e of endsOf(b.min as V3, b.max as V3)) push("end", e);
      const edges = shapes.parts[n].edges;
      if (edges) for (let i = 0; i + 5 < edges.length; i += 6) {
        const a: V3 = [edges[i] + o[0], edges[i + 1] + o[1], edges[i + 2] + o[2]], bb: V3 = [edges[i + 3] + o[0], edges[i + 4] + o[1], edges[i + 5] + o[2]];
        const q = nearestOnSegment(ray.origin as V3, ray.dir as V3, a, bb).p;
        push("edge", [q[0] - o[0], q[1] - o[1], q[2] - o[2]]);
      }
    }
    // a corner behind a part (the far side of a stud) is out of sight: the line of sight to it meets something first
    const seen = (c: Candidate) => {
      const o = v.offsetOf(c.part), w: V3 = [c.p[0] + o[0], c.p[1] + o[1], c.p[2] + o[2]];
      const front = v.pickAt(r.left + c.screen.x, r.top + c.screen.y);
      return !front || front.distance >= Math.hypot(w[0] - ray.origin[0], w[1] - ray.origin[1], w[2] - ray.origin[2]) - 1.5;
    };
    return chooseSnap(at, out, over ? { kind: "face", p: hit.point as V3, part: hit.index, screen: at } : null, seen);
  };
  useEffect(() => {
    if (!viewer) return;
    const c = viewer.canvas;
    viewer.dblFits = false;
    let down: { x: number; y: number } | null = null, raf = 0, last: PointerEvent | null = null;
    const move = () => {
      raf = 0;
      const e = last, v = live.current.viewer;
      if (!e || !v) return;
      if (live.current.tool === "measure") {
        const t0 = performance.now();
        snap.current = snapAt(v, e.clientX, e.clientY);
        timed("snap", performance.now() - t0);
        c.style.cursor = "crosshair";
        draw();
        return;
      }
      const t0 = performance.now(), hit = v.pickAt(e.clientX, e.clientY), n = hit?.index ?? -1;
      timed("hover", performance.now() - t0);
      c.style.cursor = hit ? "pointer" : "default";
      if (n !== hover.current) (hover.current = n), paint();
    };
    const onMove = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      // turning or panning it: no glow, and no half-made line pointing where the pointer was
      if (e.buttons) { snap.current = null; if (hover.current >= 0) (hover.current = -1), paint(); return; }
      last = e;
      if (!raf) raf = requestAnimationFrame(move);
    };
    const onLeave = () => { pointer.current = null; snap.current = null; if (hover.current >= 0) (hover.current = -1), paint(); draw(); };
    const onDown = (e: PointerEvent) => { if (e.button === 0) down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      if (e.button !== 0 || !down) return;
      const far = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
      down = null;
      if (!far) click(e.clientX, e.clientY);
    };
    const onDouble = (e: MouseEvent) => {
      const v = live.current.viewer;
      if (live.current.tool !== "select" || !v) return;
      const hit = v.pickAt(e.clientX, e.clientY);
      if (!hit) return;
      const piece = pieceFor(live.current.payload, hit.id);
      selectStart.current = performance.now();
      if (piece) setPicked({ kind: "piece", ids: [], piece: piece.name });
      else if (!live.current.payload.arrangement) setPicked({ kind: "piece", ids: [] });
    };
    c.addEventListener("pointermove", onMove); c.addEventListener("pointerleave", onLeave); c.addEventListener("pointerdown", onDown); c.addEventListener("pointerup", onUp); c.addEventListener("dblclick", onDouble);
    return () => {
      c.removeEventListener("pointermove", onMove); c.removeEventListener("pointerleave", onLeave); c.removeEventListener("pointerdown", onDown); c.removeEventListener("pointerup", onUp); c.removeEventListener("dblclick", onDouble);
      cancelAnimationFrame(raf);
      c.style.cursor = "";
      viewer.dblFits = true; viewer.setLook({}); viewer.setClip(null);
    };
  }, [viewer]);
  function click(x: number, y: number) {
    const v = live.current.viewer;
    if (!v) return;
    if (live.current.tool === "select") {
      selectStart.current = performance.now();
      const hit = v.pickAt(x, y);
      setPicked(hit ? { kind: "part", ids: [hit.id], at: hit.point as V3 } : null);
      return;
    }
    const s = snapAt(v, x, y);
    if (!s) return;
    const end = { part: v.shapes.parts[s.part].id, p: s.p };
    const first = live.current.pending;
    if (!first) setPending(end);
    // the same point again is not a measurement: wait for the second one
    else if (measure(first.p, end.p).d >= 0.5) (setMeasures(ms => [...ms, { id: ++seq, a: first, b: end }]), setPending(null));
  }

  // for the checks (as the desktop's __lh): where a point of the model is on the screen, and the viewer itself
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("test")) return;
    (window as unknown as { __space?: unknown }).__space = { viewer, at: (p: V3, part = -1) => { const s = viewer?.toScreen(p, part), r = viewer?.canvas.getBoundingClientRect(); return s && r ? { x: r.left + s.x, y: r.top + s.y } : null; } };
  }, [viewer]);

  /* ---------- Escape: one step back at a time ---------- */
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".modal-root, .safety-popover, .team-menu")) return;
      const t = e.target as HTMLElement | null;
      if (t?.matches("textarea, input:not([type=range])")) { t.blur(); return; }
      e.preventDefault();
      const now = live.current;
      if (now.pending) setPending(null);
      else if (now.picked) setPicked(null);
      else if (panel) setPanel(null);
      else if (now.tool !== "select") setTool("select");
      else goBack();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [panel]);

  /* ---------- the parts of the screen ---------- */
  const choose = (t: "select" | "measure") => { setTool(t); setPanel(null); setPending(null); snap.current = null; if (viewer) viewer.canvas.style.cursor = t === "measure" ? "crosshair" : "default"; };
  const toggle = (p: Panel) => { setPanel(panel === p ? null : p); if (p === "slice" && !slice && box) setSlice({ axis: 1, at: Math.round((box.min[1] + box.max[1]) / 2), flip: false }); };
  const card = picked && viewer ? cardFor(payload, facts, picked, item.title) : null;
  const firstPiece = picked?.ids[0] ? pieceFor(payload, picked.ids[0]) : null;
  const hideIds = (ids: string[], hide: boolean) => setHidden(h => hide ? [...new Set([...h, ...ids])] : h.filter(id => !ids.includes(id)));
  const stage = viewer?.root.querySelector<HTMLElement>(".m3-stage") ?? null;
  const style = { "--card-h": card ? "150px" : "0px" } as CSSProperties;
  return <div className="space" ref={root} style={style} data-tool={tool} data-ready={viewer ? "1" : "0"}>
    <header className="space-top">
      <button ref={back} className="space-pill space-back" onClick={goBack}><Icon name="chev_left" />Back to Tavi</button>
      <h1 className="space-pill space-title" title={item.title}>{item.title}</h1>
    </header>
    <nav className="space-rail" aria-label="Tools">
      <button className="space-tool" aria-pressed={tool === "select"} disabled={!viewer} onClick={() => choose("select")}><Icon name="select" size={19} />Select</button>
      <button className="space-tool" aria-pressed={tool === "measure"} disabled={!viewer} onClick={() => choose("measure")}><Icon name="measure" size={19} />Measure</button>
      <span className="space-rail__rule" aria-hidden="true" />
      <button className="space-tool" aria-pressed={panel === "slice"} aria-expanded={panel === "slice"} disabled={!viewer} onClick={() => toggle("slice")}><Icon name="slice" size={19} />Slice{slice && <i className="space-tool__on" aria-label="A cut is on" />}</button>
      <button className="space-tool" aria-pressed={panel === "pieces"} aria-expanded={panel === "pieces"} disabled={!viewer} onClick={() => toggle("pieces")}><Icon name="pieces" size={19} />Pieces{hidden.length > 0 && <i className="space-tool__on" aria-label="Some parts are hidden" />}</button>
      <button className="space-tool" aria-pressed={panel === "views"} aria-expanded={panel === "views"} disabled={!viewer} onClick={() => toggle("views")}><Icon name="views" size={19} />Views</button>
      <span className="space-rail__rule" aria-hidden="true" />
      <button className="space-tool space-tool--small" aria-pressed={state.apart} disabled={!viewer} onClick={() => viewer?.setApart(!state.apart)}><Icon name="apart" size={17} />Pull apart</button>
      <button className="space-tool space-tool--small" aria-pressed={state.sizes} disabled={!viewer} onClick={() => viewer?.setSizes(!state.sizes)}><Icon name="sizes" size={17} />Sizes</button>
      <MakeTool item={item} />
    </nav>
    {tool === "measure" && viewer && <div className="space-hint" role="status"><span>{pending ? "Now click the second point." : "Click two points. It snaps to corners and ends."}</span>{(measures.length > 0 || pending) && <button className="space-link" onClick={() => (setMeasures([]), setPending(null))}>Clear all</button>}<button className="space-link" onClick={() => choose("select")}>Done</button></div>}
    {panel && viewer && <section className="space-panel" aria-labelledby="space-panel-title">
      <header className="space-panel__head"><h2 id="space-panel-title">{panel === "slice" ? "Slice" : panel === "pieces" ? "Pieces" : "Views"}</h2><button className="space-icon-btn" aria-label="Close" onClick={() => setPanel(null)}><Icon name="close" /></button></header>
      {panel === "slice" && box && <div className="space-panel__body">
        <p className="space-panel__help">Drag the slider to move the cut and look inside.</p>
        <div className="space-seg" role="radiogroup" aria-label="Which way the cut runs">{AXES.map(a => <button key={a.name} role="radio" aria-checked={slice?.axis === a.axis} onClick={() => setSlice({ axis: a.axis, at: Math.round((box.min[a.axis] + box.max[a.axis]) / 2), flip: false })}>{a.name}</button>)}</div>
        {slice && (() => {
          const a = AXES.find(x => x.axis === slice.axis)!, floor = slice.axis === 2 && payload.arrangement?.base ? 0 : box.min[slice.axis];
          return <label className="space-slider"><span>Cut at <b>{mm(Math.round(slice.at - floor))}</b> mm {slice.axis === 2 && payload.arrangement?.base ? "above the base" : a.from}</span>
            <input type="range" aria-label="Where the cut is" min={Math.floor(box.min[slice.axis])} max={Math.ceil(box.max[slice.axis])} step={5} value={slice.at} onChange={e => setSlice({ ...slice, at: Number(e.target.value) })} /></label>;
        })()}
        <div className="space-panel__row"><button className="space-btn" aria-pressed={!!slice?.flip} disabled={!slice} onClick={() => slice && setSlice({ ...slice, flip: !slice.flip })}>Show the other side</button><button className="space-btn space-btn--quiet" disabled={!slice} onClick={() => (setSlice(null), setPanel(null))}>Turn off</button></div>
      </div>}
      {panel === "pieces" && <div className="space-panel__body">
        <ul className="space-tree">{pieces.map(pc => {
          const shown = !pc.ids.every(id => hiddenSet.has(id)), expanded = open.includes(pc.key), single = pc.ids.length === 1;
          const wholeOn = picked?.kind === "piece" && (picked.piece ?? null) === (pc.key.startsWith("piece:") ? pc.name : null);
          return <li key={pc.key}>
            <div className="space-tree__row">
              <button className="space-tree__eye" aria-pressed={shown} aria-label={`${shown ? "Hide" : "Show"} ${pc.name}`} onClick={() => hideIds(pc.ids, shown)}><Icon name={shown ? "eye" : "eye_off"} /></button>
              <button className="space-tree__name" aria-expanded={single ? undefined : expanded} onClick={() => single ? setPicked({ kind: "part", ids: pc.ids }) : setOpen(o => expanded ? o.filter(k => k !== pc.key) : [...o, pc.key])}>{!single && <Icon name="chev_right" size={14} />}<b>{pc.name}</b>{pc.sub && <small>{pc.sub}</small>}</button>
              <span className="space-tree__n" title={`${pc.ids.length} ${pc.ids.length === 1 ? "part" : "parts"}`}>{pc.ids.length}</span>
              {pieces.length > 1 && <button className="space-chip" onClick={() => setHidden(payload.parts.map(p => p.id).filter(id => !pc.ids.includes(id)))}>Only this</button>}
            </div>
            {expanded && !single && <ul className="space-tree__kids">
              {groupsOf(payload, pc.ids).map(g => { const on = picked?.kind === "part" && picked.ids.length === g.ids.length && g.ids.every(id => picked.ids.includes(id)); return <li key={g.name}><button className={on ? "is-on" : ""} aria-pressed={on} onClick={() => (selectStart.current = performance.now(), setPicked({ kind: "part", ids: g.ids }))}>{g.name} ({g.ids.length})</button></li>; })}
              <li><button className={wholeOn ? "is-on" : ""} aria-pressed={wholeOn} onClick={() => setPicked(pc.key === "model" ? { kind: "piece", ids: [] } : { kind: "piece", ids: [], piece: pc.name })}>The whole {pc.wall ? "wall" : pc.key === "model" ? "model" : "piece"} ({pc.ids.length})</button></li>
            </ul>}
          </li>;
        })}</ul>
        {hidden.length > 0 && <button className="space-btn space-btn--sticky" onClick={() => setHidden([])}>Show all</button>}
      </div>}
      {panel === "views" && <div className="space-panel__body">
        <div className="space-views">{VIEWS.map(([side, label, icon]) => <button key={side} className="space-view" onClick={() => viewer.look(side)}><Icon name={icon} size={17} />{label}</button>)}</div>
        <h3 className="space-panel__sub">Saved views</h3>
        {views.length ? <ul className="space-saved">{views.map(v => <li key={v.name}><button className="space-saved__go" onClick={() => viewer.glideTo(v.cam)}>{v.name}</button><button className="space-saved__x" aria-label={`Remove ${v.name}`} onClick={() => { const next = views.filter(x => x !== v); setViews(next); storeViews(item.id, next); }}><Icon name="close" size={12} /></button></li>)}</ul> : <p className="space-panel__help">None yet. Save the way you're looking at it now to come back to it.</p>}
        <button className="space-btn" onClick={() => { let n = views.length + 1; while (views.some(v => v.name === `View ${n}`)) n++; const next = [...views, { name: `View ${n}`, cam: viewer.cameraState() }]; setViews(next); storeViews(item.id, next); }}><Icon name="plus" />Save this view</button>
      </div>}
    </section>}
    {card && picked && <div className="space-card" role="status" aria-label="What is picked">
      <span className="space-card__sw" aria-hidden="true" />
      <div className="space-card__t"><b>{card.title}</b><p>{card.line}</p>
        {(card.whole || (picked.kind === "part" && picked.at && picked.ids.length === 1) || picked.kind === "spot") && <div className="space-card__acts">
          {card.whole && picked.kind !== "piece" && <button className="space-chip" onClick={() => setPicked(firstPiece ? { kind: "piece", ids: [], piece: firstPiece.name } : { kind: "piece", ids: [] })}>{card.whole}</button>}
          {picked.kind === "part" && picked.at && picked.ids.length === 1 && <button className="space-chip" onClick={() => setPicked({ ...picked, kind: "spot" })}>Just this spot</button>}
          {picked.kind === "spot" && <button className="space-chip" onClick={() => setPicked({ ...picked, kind: "part" })}>The whole {(payload.parts[index.get(picked.ids[0]) ?? 0]?.name ?? "part").toLowerCase()}</button>}
        </div>}
      </div>
      <button className="space-icon-btn" aria-label="Let go of what is picked" onClick={() => setPicked(null)}><Icon name="close" /></button>
    </div>}
    {!viewer && <div className="space-veil" role="status"><span>Loading the model</span></div>}
    <p className="space-foot">Model only. Check every size before you make it.</p>
    {stage && createPortal(<div className="space-over">
      <svg className="space-lines" aria-hidden="true">
        <polygon ref={cut} className="space-cut" style={{ display: "none" }} />
        {measures.map(m => <g key={m.id} ref={el => { if (el) lines.current.set(m.id, el); else lines.current.delete(m.id); }}><line className="space-line__halo" /><line className="space-line" /><circle className="space-line__end" r={3.5} /><circle className="space-line__end" r={3.5} /></g>)}
        <g ref={liveLine} style={{ display: "none" }}><line className="space-line__halo" /><line className="space-line is-live" /><circle className="space-line__end" r={3.5} /><circle className="space-line__end is-live" r={3} /></g>
        <circle ref={marker} className="space-snap" r={7} style={{ display: "none" }} />
        <g ref={pin} className="space-pin" style={{ display: "none" }}><circle r={9} /><circle r={3.5} /></g>
      </svg>
      {measures.map(m => { const r = measure(m.a.p, m.b.p); return <div key={m.id} className="space-mlabel" ref={el => { if (el) labels.current.set(m.id, el); else labels.current.delete(m.id); }}>
        <span className="space-mlabel__d">{mm(Math.round(r.d))} mm</span>{r.skew && <small title="Left to right, front to back, and up">x {mm(Math.round(r.dx))} · y {mm(Math.round(r.dy))} · z {mm(Math.round(r.dz))}</small>}
        <button aria-label={`Remove the ${mm(Math.round(r.d))} mm measurement`} onClick={() => setMeasures(ms => ms.filter(x => x !== m))}><Icon name="close" size={12} /></button>
      </div>; })}
      <div ref={liveLabel} className="space-mlabel is-live" style={{ display: "none" }}><span className="space-mlabel__d" /></div>
    </div>, stage)}
  </div>;
}
