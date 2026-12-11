// The project space (desktop only, loaded the first time it is opened): the open model fills the window and the owner
// works on it with a bot. A short column of tools floats at the top left (Select, Measure, Slice, Pieces, Views, and the
// viewer's own Pull apart and Sizes), "Back to Tavi", the model's title, its Steps and Plan sit at the top, and a card
// at the bottom left says what is picked. The conversation is the app's own, laid out as a strip on the right
// (ChatView). What is picked goes with the owner's next message as a pick (words.ts pickFor). It works on the viewer the
// pane already shows (model3d-viewer/viewer.ts, its "project space" methods), so nothing is built twice.
//
// Version 2: a change a bot has checked is drawn here before it is saved (new, changed and removed parts in their own
// colours, with Apply and Not this: his answer goes to the gateway, which sends it to the bot as his own words); every
// change that was made is a step he can look at and go back to (his own action, confirmed here); and Plan puts the
// model drawn flat from above beside it (Plan.tsx), picking and lighting the same parts.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import type { Item, ModelStep, ScreenPick, Vec3 } from "../../../../src/shared/protocol";
import type { CamState, Viewer3D } from "../../shared/model3d-viewer/viewer";
import { mm } from "../../../../src/shared/model3d/spot";
import { diffModels, previewModel } from "../../../../src/shared/model3d/diff";
import { reportError, set, socketId, useStore } from "../store";
import { oldRequest } from "../lib/api";
import { presence } from "../lib/presence";
import { Icon } from "../components/Icon";
import { cardFor, chipFor, groupsOf, partCount, pickFor, pieceFor, piecesOf, severalCard, whenWords, type Picked } from "./words";
import { chooseSnap, endsOf, labelSpot, measure, nearestOnSegment, type Candidate, type P2, type Rect, type Snap, type V3 } from "./snap";
import { JOINT_MAX, endsHere, meetOf, type Half, type Meet } from "../../../../src/shared/model3d/meet";
import { keep, keptFor } from "./lineage";
import { MakeTool } from "./MakeTool";
import { Plan, type PlanHandle } from "./Plan";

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
// The plan beside the model: whether it is open and how much of the pane it takes, kept in this browser.
type PlanSaved = { on: boolean; w: number };
const PLAN_KEY = "tavi-space-plan", PLAN_MIN = 260, MODEL_MIN = 420;
function loadPlan(): PlanSaved {
  try { const v = JSON.parse(localStorage.getItem(PLAN_KEY) ?? "{}"); return { on: v.on === true, w: typeof v.w === "number" && v.w >= 0.2 && v.w <= 0.7 ? v.w : 0.42 }; } catch { return { on: false, w: 0.42 }; }
}
function storePlan(p: PlanSaved) { try { localStorage.setItem(PLAN_KEY, JSON.stringify(p)); } catch { /* kept for this visit only */ } }
/** The project space's own requests, with the gateway's own plain words when it says no. */
async function ask<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/hq${path}`, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(typeof data.error === "string" ? data.error : "Couldn't do that just now. Try again.");
  return data as T;
}
const GONE: Record<string, string> = { changed: "The model changed, so that change is no longer waiting.", expired: "That change is no longer waiting. Ask for it again." };
let seq = 0;
/** A Shift-drag further than this (screen px) draws a box; shorter is a Shift-click. At most this many parts in a pick. */
const BOX_PX = 6, MOST_PARTS = 400;
type Band = { x0: number; y0: number; x1: number; y1: number; on: boolean; id: number };
/** A box's twelve edges, by its corners numbered x + 2y + 4z (0 low, 1 high). */
const BOX_EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]] as const;
/** Parts picked together: two or more of them (a box, or Shift-click), or a joint. */
const together = (p: Picked | null) => !!p && (p.kind === "joint" || (!!p.several && p.ids.length > 1));
/**
 * The box he drew, as four half-spaces in the model's mm (each through the eye and one side of the box): where the
 * parts meet is worked out from the contact inside it.
 */
function halvesOf(v: Viewer3D, r: { left: number; top: number; right: number; bottom: number }): Half[] {
  const rays = ([[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]] as const).map(([x, y]) => v.rayAt(x, y));
  const mid = v.rayAt((r.left + r.right) / 2, (r.top + r.bottom) / 2).dir, o = rays[0].origin;
  return rays.map((a, i) => {
    const d1 = a.dir, d2 = rays[(i + 1) % 4].dir;
    let n: V3 = [d1[1] * d2[2] - d1[2] * d2[1], d1[2] * d2[0] - d1[0] * d2[2], d1[0] * d2[1] - d1[1] * d2[0]];
    const l = Math.hypot(...n) || 1;
    n = [n[0] / l, n[1] / l, n[2] / l];
    if (n[0] * mid[0] + n[1] * mid[1] + n[2] * mid[2] < 0) n = [-n[0], -n[1], -n[2]];
    return { n, w: n[0] * o[0] + n[1] * o[1] + n[2] * o[2] };
  });
}

export function Space({ item, viewer, state, onPick }: Props) {
  // what the viewer on screen is drawing: the saved model, or (below) a preview over it or an earlier step of it
  const payload = viewer?.payload ?? item.payload;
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
  const root = useRef<HTMLDivElement>(null), back = useRef<HTMLButtonElement>(null), planRef = useRef<PlanHandle>(null);
  const index = useMemo(() => new Map(payload.parts.map((p, i) => [p.id, i])), [payload]);
  const pieces = useMemo(() => piecesOf(payload, item.title), [payload, item.title]);
  const hiddenSet = useMemo(() => new Set(hidden), [hidden]);
  const facts = (id: string) => { const b = viewer?.shapes.parts[index.get(id) ?? -1]; return b ? { size: b.size as Vec3, min: b.bbox.min as Vec3, max: b.bbox.max as Vec3 } : undefined; };

  /* ---------- version 2: a checked change, the steps, and the plan ---------- */
  const preview = useStore(s => s.preview), gone = useStore(s => s.previewGone), drawn = useStore(s => s.spaceShow);
  const busy = useStore(s => presence(s.live[s.selected ?? ""]).busy);
  const mine = preview?.item === item.id ? preview : null;
  // (only once the viewer on screen is the one built from it: until then the veil is up)
  const showing = viewer && drawn?.item === item.id && viewer.payload === drawn.payload ? drawn : null;
  const readonly = !!showing;
  const [steps, setSteps] = useState<{ steps: ModelStep[]; more: boolean } | null>(null);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [earlier, setEarlier] = useState<ModelStep | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [sending, setSending] = useState<"apply" | "no" | "back" | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [plan, setPlan] = useState<PlanSaved>(loadPlan);
  const [paneW, setPaneW] = useState(0);
  const diff = useMemo(() => (mine ? diffModels(item.payload, mine.payload) : null), [mine?.id, item.id]);
  const marks = useMemo(() => {
    if (!diff || !showing?.key.startsWith("preview:")) return null;
    const at = (ids: string[]) => ids.map(id => index.get(id)).filter((n): n is number => n !== undefined);
    return { added: at(diff.added), changed: at(diff.changed), removed: at(diff.removed) };
  }, [diff, showing, index]);

  // parts picked together: where they meet (worked out once for each pick, and again for a newer model)
  const meetCache = useRef<{ key: string; payload: unknown; meet: Meet } | null>(null);
  const meetFor = (p: Picked, v = viewer, pl = payload): Meet | null => {
    if (!v || !together(p) || p.ids.length > JOINT_MAX) return null;
    const key = `${p.ids.join("|")}#${JSON.stringify(p.focus ?? null)}`, c = meetCache.current;
    if (c && c.key === key && c.payload === pl) return c.meet;
    const meet = meetOf(pl, p.ids, v.payload === pl ? v.shapes : undefined, p.focus);
    meetCache.current = { key, payload: pl, meet };
    return meet;
  };
  const meet = useMemo(() => (picked && !readonly ? meetFor(picked) : null), [picked, viewer, payload, readonly]);

  // what the pointer handlers read (they are bound once per viewer)
  const live = useRef({ tool, picked, pending, measures, slice, hidden: hiddenSet, viewer, index, payload, apart: state.apart, readonly, meet, meetFor });
  live.current = { tool, picked, pending, measures, slice, hidden: hiddenSet, viewer, index, payload, apart: state.apart, readonly, meet, meetFor };
  const hover = useRef(-1), pointer = useRef<P2 | null>(null), snap = useRef<Snap | null>(null), selectStart = useRef(0);
  const lines = useRef(new Map<number, SVGGElement>()), labels = useRef(new Map<number, HTMLDivElement>());
  const liveLine = useRef<SVGGElement>(null), liveLabel = useRef<HTMLDivElement>(null), marker = useRef<SVGCircleElement>(null), cut = useRef<SVGPolygonElement>(null), pin = useRef<SVGGElement>(null);
  // the box being drawn (Shift-drag), and the mark where picked parts meet
  const band = useRef<Band | null>(null), bandEl = useRef<SVGRectElement>(null), letGoBand = useRef<() => void>(() => {});
  const jointG = useRef<SVGGElement>(null), jointMarks = useRef<{ el: SVGElement; pts: V3[]; part: number; box?: boolean }[]>([]);
  const timings = useRef({ hover: [] as number[], snap: [] as number[] });
  // how long finding the part (or the snap) under the pointer takes, on average over the last 40, for the checks
  const timed = (k: "hover" | "snap", ms: number) => { const t = timings.current[k]; t.push(ms); if (t.length > 40) t.shift(); root.current!.dataset[`${k}Ms`] = (t.reduce((a, b) => a + b, 0) / t.length).toFixed(2); };
  // nothing is picked while a preview or an earlier step is drawn: those parts are not the saved model's
  const choosePick = (p: Picked | null) => { if (!live.current.readonly) setPicked(p); };

  /* ---------- coming in and going back ---------- */
  useEffect(() => {
    back.current?.focus({ preventScroll: true });
    const watch = new MutationObserver(() => setTheme(t => t + 1));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const pane = root.current!, sized = new ResizeObserver(() => setPaneW(pane.clientWidth));
    sized.observe(pane);
    setPaneW(pane.clientWidth);
    return () => {
      watch.disconnect(); sized.disconnect();
      pane.parentElement?.style.removeProperty("--plan-w");
      onPick(null); set({ spaceChip: null });
      // an earlier step is only looked at from in here; a waiting preview stays waiting (leaving is not an answer)
      if (useStore.getState().spaceShow?.key.startsWith("step:")) set({ spaceShow: null });
      // back in the pane: the Open project space button again, for the keyboard
      requestAnimationFrame(() => document.querySelector<HTMLElement>(".item-viewer .m3-btn--go")?.focus({ preventScroll: true }));
    };
  }, []);
  const goBack = () => set({ space: false, spaceChip: null });

  /* ---------- a newer version of the model, or the same one drawn another way: keep what still exists ---------- */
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
      // (a joint whose parts are down to one is just that part)
      const still = (q: Picked | null | undefined): Picked | null => !q ? null : q.kind === "piece" ? (!q.piece || payload.arrangement?.pieces.some(x => x.name === q.piece) ? q : null) : q.ids.filter(has).length ? { ...q, ids: q.ids.filter(has), ...(q.kind === "joint" && q.ids.filter(has).length < 2 ? { kind: "part" as const } : {}) } : null;
      return (related ? still(p) : null) ?? (carry ? still(keptFor(item.id, replaced)?.picked as Picked | undefined) : null);
    });
    const saved = loadViews(item.id);
    if (!saved.length) for (let id = replaced[item.id], n = 0; id && n < 24; id = replaced[id], n++) { const before = loadViews(id); if (before.length) { storeViews(item.id, before); setViews(before); return; } }
    setViews(saved);
  }, [item.id, payload]);
  useEffect(() => { keep(item.id, { picked: picked ?? undefined }); }, [picked, item.id]);

  /* ---------- a change a bot has checked: drawn over the model before it is saved ---------- */
  useEffect(() => {
    const now = useStore.getState().spaceShow;
    if (mine) {
      const key = `preview:${mine.id}`;
      if (now?.item !== item.id || now.key !== key) set({ spaceShow: { item: item.id, key, payload: previewModel(item.payload, mine.payload).payload } });
      setEarlier(null); setConfirm(false); setStepsOpen(false); setPicked(null); setPending(null);
    } else if (now?.key.startsWith("preview:")) set({ spaceShow: null });
    setSending(null);
  }, [mine?.id, item.id]);
  // his answer, from his own hand: the gateway sends it on to the bot as his words. Apply saves nothing by itself.
  const answer = async (a: "apply" | "no") => {
    if (!mine || sending) return;
    setSending(a);
    try { await ask(`/space/preview/${mine.id}`, { answer: a, client_id: socketId() }); if (a === "no") set({ preview: null }); }
    catch (e) { reportError(e); setSending(null); void sync(); }
  };
  // Apply was tapped and the bot has finished without making it (it said why in the conversation): the buttons come back
  const wasBusy = useRef(false);
  useEffect(() => { if (wasBusy.current && !busy && sending === "apply") setSending(null); wasBusy.current = busy; }, [busy]);
  useEffect(() => {
    if (!gone || !GONE[gone]) return;
    setNote(GONE[gone]);
    const t = setTimeout(() => { setNote(null); set({ previewGone: null }); }, 7000);
    return () => clearTimeout(t);
  }, [gone]);
  // what the gateway has waiting for this screen, asked on the way in and whenever the link comes back: a preview he
  // left and came back to shows again, and one the gateway no longer holds (it restarted) stops showing
  const connected = useStore(s => s.connected);
  const sync = () => ask<{ preview: typeof preview }>(`/space/preview?item=${encodeURIComponent(item.id)}&client=${encodeURIComponent(socketId())}`).then(r => {
    const now = useStore.getState().preview;
    if (r.preview?.id && r.preview.item === item.id) { if (now?.id !== r.preview.id || now.state !== r.preview.state) set({ preview: r.preview }); }
    else if (now?.item === item.id) set({ preview: null });
  }).catch(() => {});
  useEffect(() => { if (connected) void sync(); }, [item.id, connected]);

  /* ---------- steps: every change that was made, and going back to one ---------- */
  useEffect(() => {
    let live = true;
    setEarlier(null); setConfirm(false); setStepsOpen(false); setSteps(null);
    void ask<{ steps: ModelStep[]; more: boolean }>(`/space/steps/${encodeURIComponent(item.id)}`).then(r => { if (live && Array.isArray(r.steps)) setSteps(r); }).catch(() => {});
    return () => { live = false; };
  }, [item.id]);
  const backToNow = () => { setEarlier(null); setConfirm(false); if (useStore.getState().spaceShow?.key.startsWith("step:")) set({ spaceShow: null }); };
  const lookAt = async (s: ModelStep) => {
    setStepsOpen(false);
    if (s.now) return backToNow();
    try {
      const it = (await oldRequest<{ item: Item }>(`/api/items/${encodeURIComponent(s.item)}`)).item;
      if (it.kind !== "model" || before.current !== item.id) return;
      set({ spaceShow: { item: item.id, key: `step:${s.item}`, payload: it.payload } });
      setEarlier(s); setConfirm(false); setPicked(null); setPending(null);
    } catch { reportError(new Error("Couldn't open that step. Try again.")); }
  };
  // going back changes the saved model: his own action, asked once here, and done by the gateway for his app alone
  const returnTo = async () => {
    if (!earlier || sending) return;
    setSending("back");
    try { await ask(`/space/steps/${encodeURIComponent(item.id)}/back`, { to: earlier.item, client_id: socketId() }); }
    catch (e) { reportError(e); }
    finally { setSending(null); }
  };
  useEffect(() => {
    if (!stepsOpen) return;
    const away = (e: PointerEvent) => { if (!(e.target as HTMLElement | null)?.closest(".space-steps")) setStepsOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [stepsOpen]);

  /* ---------- the plan beside the model: how wide ---------- */
  const planW = plan.on && paneW ? Math.round(Math.max(PLAN_MIN, Math.min(paneW * plan.w, paneW - MODEL_MIN))) : 0;
  const refit = useRef(false);
  useEffect(() => {
    root.current?.parentElement?.style.setProperty("--plan-w", `${planW}px`);
    // opened or closed: the model is fitted to the room it now has (dragging the split leaves the view alone)
    if (!refit.current || !viewer) return;
    refit.current = false;
    const t = setTimeout(() => viewer.zoomOut(), 80);
    return () => clearTimeout(t);
  }, [planW]);
  const togglePlan = () => { const next = { ...plan, on: !plan.on }; refit.current = true; setPlan(next); storePlan(next); };
  const dragSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const el = e.currentTarget, left = root.current!.getBoundingClientRect().left;
    el.setPointerCapture(e.pointerId);
    let last = plan;
    const move = (m: PointerEvent) => { last = { on: true, w: Math.max(0.2, Math.min(0.7, (m.clientX - left) / Math.max(1, paneW))) }; setPlan(last); };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); storePlan(last); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };
  const nudgeSplit = (e: React.KeyboardEvent) => {
    const by = e.key === "ArrowLeft" ? -0.02 : e.key === "ArrowRight" ? 0.02 : 0;
    if (!by) return;
    e.preventDefault();
    const next = { on: true, w: Math.max(0.2, Math.min(0.7, plan.w + by)) };
    setPlan(next); storePlan(next);
  };

  /* ---------- the look: picked parts lit, the rest dimmed, hidden parts, the part under the pointer ---------- */
  const colours = () => {
    const css = getComputedStyle(root.current ?? document.documentElement), v = (name: string, or: string) => css.getPropertyValue(name).trim() || or;
    return { pick: v("--space-pick", "#2E7FD6"), paper: v("--bg", "#F5EEE5"), dim: Number(css.getPropertyValue("--space-dim")) || 0.35, marks: [v("--space-add", "#209864"), v("--space-change", "#D9930D"), v("--space-remove", "#B02C43")] as [string, string, string] };
  };
  const lit = useMemo(() => {
    if (!picked) return [];
    const ids = picked.kind === "piece" ? (picked.piece ? payload.arrangement?.pieces.find(p => p.name === picked.piece)?.parts ?? [] : payload.parts.map(p => p.id)) : picked.ids;
    return ids.map(id => index.get(id)).filter((n): n is number => n !== undefined);
  }, [picked, payload, index]);
  const hiddenAt = useMemo(() => hidden.map(id => index.get(id)).filter((n): n is number => n !== undefined), [hidden, index]);
  const look = useRef({ lit: [] as number[], hidden: [] as number[], colours: colours(), marks });
  const paint = () => {
    const { marks: tints, ...c } = look.current.colours, m = look.current.marks;
    viewer?.setLook({ lit: look.current.lit, hidden: look.current.hidden, hover: hover.current >= 0 ? hover.current : undefined, ...c, ...(m ? { marks: { ...m, colours: tints } } : {}) });
    planRef.current?.hover(hover.current);
  };
  useEffect(() => {
    look.current = { lit, hidden: hiddenAt, colours: colours(), marks };
    paint();
  }, [viewer, lit, hiddenAt, theme, marks]);

  /* ---------- the pick that goes with the next message, and the chip that shows it ---------- */
  useEffect(() => {
    if (!viewer) return;
    if (!picked || readonly) { onPick(null); set({ spaceChip: null }); return; }
    onPick(pickFor(item.id, item.title, payload, picked, meet));
    set({ spaceChip: { text: chipFor(payload, picked, meet), clear: () => setPicked(null) } });
  }, [picked, viewer, item.id, readonly, meet]);

  /* ---------- the cut ---------- */
  const box = viewer ? (state.apart ? viewer.shapes.bboxApart : viewer.shapes.bbox) : null;
  const clip = useMemo(() => (slice ? { axis: slice.axis, at: slice.at, keep: (slice.flip ? -KEEP[slice.axis] : KEEP[slice.axis]) as -1 | 1 } : null), [slice]);
  useEffect(() => { viewer?.setClip(clip); draw(); }, [viewer, clip]);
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
    // the box being drawn
    const b = band.current, br = bandEl.current;
    if (br) {
      br.style.display = b?.on ? "" : "none";
      if (b?.on) {
        const cr = v.canvas.getBoundingClientRect();
        br.setAttribute("x", String(Math.min(b.x0, b.x1) - cr.left)); br.setAttribute("y", String(Math.min(b.y0, b.y1) - cr.top));
        br.setAttribute("width", String(Math.abs(b.x1 - b.x0))); br.setAttribute("height", String(Math.abs(b.y1 - b.y0)));
      }
    }
    // where picked parts meet: the faces in contact (seen through the parts) and the point they meet at
    const jg = jointG.current;
    if (jg) {
      const on = live.current.picked?.kind === "joint" && !!live.current.meet?.touches.length;
      jg.style.display = on ? "" : "none";
      if (on) for (const m of jointMarks.current) {
        const n = live.current.index.get(live.current.meet!.ids[m.part] ?? "") ?? -1;
        const s = m.pts.map(p => v.toScreen(p as V3, n));
        const ok = s.every(Boolean);
        m.el.style.display = ok ? "" : "none";
        if (!ok) continue;
        if (m.el.tagName === "circle") (m.el.setAttribute("cx", String(s[0]!.x)), m.el.setAttribute("cy", String(s[0]!.y)));
        else if (m.box) m.el.setAttribute("d", BOX_EDGES.map(([i, j]) => `M${s[i]!.x},${s[i]!.y}L${s[j]!.x},${s[j]!.y}`).join(""));
        else m.el.setAttribute("points", s.map(q => `${q!.x},${q!.y}`).join(" "));
      }
    }
    if (selectStart.current) (root.current!.dataset.selectMs = (performance.now() - selectStart.current).toFixed(1)), (selectStart.current = 0);
  }
  useEffect(() => (viewer ? viewer.onFrame(draw) : undefined), [viewer]);
  useEffect(() => { draw(); }, [measures, pending, tool, picked, meet]);
  // the mark for where picked parts meet, made once for each meeting: the faces lying on each other (those where a
  // member ends, which make the joint, brighter than two members lying along each other through it), a part running
  // into another as the box of the overlap, and the point they meet at
  const stage = viewer?.root.querySelector<HTMLElement>(".m3-stage") ?? null;
  useEffect(() => {
    const g = jointG.current;
    if (!g) return;
    g.replaceChildren();
    jointMarks.current = [];
    if (meet) {
      const add = (tag: string, cls: string, pts: V3[], part: number, box = false) => {
        const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
        el.setAttribute("class", cls);
        g.appendChild(el);
        jointMarks.current.push({ el, pts, part, box });
        return el;
      };
      // (where members end on each other is the joint; parts lying along each other through it are drawn only when
      // that is all there is, two plates picked on their own; a stud further along that also ends on the plate, or
      // parts meeting somewhere else in the box, are not marked)
      const here = meet.touches.filter(t => t.here), anyEnd = here.some(endsHere);
      for (const t of here) {
        if (anyEnd && !endsHere(t)) continue;
        if (t.how === "into") {
          const r = t.shown ?? t.region;
          add("path", "space-joint__box", [0, 1, 2, 3, 4, 5, 6, 7].map((k): V3 => [k & 1 ? r.max[0] : r.min[0], k & 2 ? r.max[1] : r.min[1], k & 4 ? r.max[2] : r.min[2]]), t.a, true);
        } else for (const p of t.patches) add("polygon", `space-joint__patch${endsHere(t) ? "" : " is-along"}`, p.pts as V3[], p.part);
      }
      if (meet.at) for (const [cls, r] of [["space-joint__halo", 11], ["space-joint__dot", 4.5]] as const) add("circle", cls, [meet.at as V3], -1).setAttribute("r", String(r));
    }
    draw();
  }, [meet, stage]);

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
      // (a preview or an earlier step: nothing to pick, so nothing glows)
      if (live.current.readonly) { c.style.cursor = "default"; if (hover.current >= 0) (hover.current = -1), paint(); return; }
      const t0 = performance.now(), hit = v.pickAt(e.clientX, e.clientY), n = hit?.index ?? -1;
      timed("hover", performance.now() - t0);
      // (Shift held: a box can be drawn from here)
      c.style.cursor = e.shiftKey ? "crosshair" : hit ? "pointer" : "default";
      if (n !== hover.current) (hover.current = n), paint();
    };
    const onMove = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      pointer.current = { x: e.clientX - r.left, y: e.clientY - r.top };
      // drawing a box: it follows the pointer once it has gone further than a click would
      const b = band.current;
      if (b && e.pointerId === b.id) {
        b.x1 = e.clientX; b.y1 = e.clientY;
        if (!b.on && Math.hypot(b.x1 - b.x0, b.y1 - b.y0) > BOX_PX) b.on = true;
        if (b.on) draw();
        return;
      }
      // turning or panning it: no glow, and no half-made line pointing where the pointer was
      if (e.buttons) { snap.current = null; if (hover.current >= 0) (hover.current = -1), paint(); return; }
      last = e;
      if (!raf) raf = requestAnimationFrame(move);
    };
    const onLeave = () => { pointer.current = null; snap.current = null; if (hover.current >= 0) (hover.current = -1), paint(); draw(); };
    // Shift with Select: the drag draws a box (and a Shift-click adds a part or takes it out), so the turning, which
    // would pan with Shift, is held off for it. This comes first (caught on the way down to the canvas). The plain
    // drag still turns the model, as in every tool; the right button still pans.
    const stage = c.parentElement!;
    const onShiftDown = (e: PointerEvent) => {
      const v = live.current.viewer;
      if (e.target !== c || e.button !== 0 || !e.shiftKey || live.current.tool !== "select" || live.current.readonly || !v) return;
      v.setOrbit(false);
      band.current = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY, on: false, id: e.pointerId };
      try { c.setPointerCapture(e.pointerId); } catch { /* the box still works inside the model */ }
    };
    const letGo = () => {
      const b = band.current;
      if (!b) return;
      band.current = null;
      live.current.viewer?.setOrbit(true);
      try { c.releasePointerCapture(b.id); } catch { /* already let go */ }
      draw();
    };
    letGoBand.current = letGo;
    const onDown = (e: PointerEvent) => { if (e.button === 0 && !band.current) down = { x: e.clientX, y: e.clientY }; };
    const onUp = (e: PointerEvent) => {
      const b = band.current;
      if (b && e.pointerId === b.id) {
        letGo();
        if (b.on) boxPick(b);
        else shiftClick(e.clientX, e.clientY);
        return;
      }
      if (e.button !== 0 || !down) return;
      const far = Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5;
      down = null;
      if (!far) click(e.clientX, e.clientY);
    };
    const onDouble = (e: MouseEvent) => {
      const v = live.current.viewer;
      if (live.current.tool !== "select" || !v || live.current.readonly || e.shiftKey) return;
      const hit = v.pickAt(e.clientX, e.clientY);
      if (!hit) return;
      const piece = pieceFor(live.current.payload, hit.id);
      selectStart.current = performance.now();
      if (piece) setPicked({ kind: "piece", ids: [], piece: piece.name });
      else if (!live.current.payload.arrangement) setPicked({ kind: "piece", ids: [] });
    };
    stage.addEventListener("pointerdown", onShiftDown, true);
    c.addEventListener("pointermove", onMove); c.addEventListener("pointerleave", onLeave); c.addEventListener("pointerdown", onDown); c.addEventListener("pointerup", onUp); c.addEventListener("pointercancel", letGo); c.addEventListener("dblclick", onDouble);
    return () => {
      stage.removeEventListener("pointerdown", onShiftDown, true);
      c.removeEventListener("pointermove", onMove); c.removeEventListener("pointerleave", onLeave); c.removeEventListener("pointerdown", onDown); c.removeEventListener("pointerup", onUp); c.removeEventListener("pointercancel", letGo); c.removeEventListener("dblclick", onDouble);
      letGo();
      cancelAnimationFrame(raf);
      c.style.cursor = "";
      viewer.dblFits = true; viewer.setLook({}); viewer.setClip(null);
    };
  }, [viewer]);
  /** Parts picked together: the joint where they meet when they do, else just the parts. */
  const together2 = (p: Picked): Picked => {
    const m = p.ids.length > 1 ? live.current.meetFor(p, live.current.viewer, live.current.payload) : null;
    return { ...p, kind: m?.touches.length ? "joint" : "part" };
  };
  /** A box drawn with Shift: every part seen inside it, in the model's own order. */
  function boxPick(b: Band) {
    const v = live.current.viewer;
    if (!v || live.current.readonly) return;
    selectStart.current = performance.now();
    const rect = { left: Math.min(b.x0, b.x1), right: Math.max(b.x0, b.x1), top: Math.min(b.y0, b.y1), bottom: Math.max(b.y0, b.y1) };
    const seen = v.partsIn(rect).slice(0, MOST_PARTS).map(f => f.index).sort((x, y) => x - y);
    const ids = seen.map(n => v.shapes.parts[n].id);
    if (!ids.length) return setPicked(null);
    // (pulled apart, the parts aren't where the box is as put together: the whole contact counts then)
    setPicked(together2({ kind: "part", ids, several: true, ...(live.current.apart ? {} : { focus: halvesOf(v, rect) }) }));
  }
  /** Shift-click: the part under the pointer goes into the pick, or comes out of it. On nothing, the pick stays. */
  function shiftClick(x: number, y: number) {
    const v = live.current.viewer;
    if (!v || live.current.readonly) return;
    const hit = v.pickAt(x, y);
    if (hit) addOrTake(hit.id, hit.point as V3);
  }
  /** Shift-click, in the model or on the plan: this part goes into the pick, or comes out of it. */
  function addOrTake(id: string, at: V3) {
    const now = live.current.picked;
    if (!live.current.viewer || live.current.readonly) return;
    selectStart.current = performance.now();
    const pl = live.current.payload;
    const had = !now ? [] : now.kind === "piece" ? (now.piece ? pl.arrangement?.pieces.find(p => p.name === now.piece)?.parts ?? [] : pl.parts.map(p => p.id)) : now.ids;
    const base = had.length < MOST_PARTS ? had : [];
    const ids = base.includes(id) ? base.filter(x => x !== id) : [...base, id];
    if (!ids.length) return setPicked(null);
    if (ids.length === 1) return setPicked({ kind: "part", ids, several: true, ...(ids[0] === id ? { at } : {}) });
    setPicked(together2({ kind: "part", ids, several: true, ...(now?.focus ? { focus: now.focus } : {}) }));
  }
  function click(x: number, y: number) {
    const v = live.current.viewer;
    if (!v) return;
    if (live.current.tool === "select") {
      if (live.current.readonly) return;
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
    (window as unknown as { __space?: unknown }).__space = { viewer, at: (p: V3, part = -1) => { const s = viewer?.toScreen(p, part), r = viewer?.canvas.getBoundingClientRect(); return s && r ? { x: r.left + s.x, y: r.top + s.y } : null; }, meet: () => live.current.meet };
  }, [viewer]);

  /* ---------- Escape: one step back at a time. It never answers a waiting change: that takes Apply or Not this. ---------- */
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(".modal-root, .safety-popover, .team-menu")) return;
      const t = e.target as HTMLElement | null;
      if (t?.matches("textarea, input:not([type=range])")) { t.blur(); return; }
      e.preventDefault();
      const now = live.current;
      if (band.current) letGoBand.current();
      else if (now.pending) setPending(null);
      else if (confirm) setConfirm(false);
      else if (stepsOpen) setStepsOpen(false);
      else if (now.picked) setPicked(null);
      else if (panel) setPanel(null);
      else if (now.tool !== "select") setTool("select");
      else if (earlier) backToNow();
      else goBack();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [panel, confirm, stepsOpen, earlier]);

  /* ---------- the parts of the screen ---------- */
  const choose = (t: "select" | "measure") => { setTool(t); setPanel(null); setPending(null); snap.current = null; if (viewer) viewer.canvas.style.cursor = t === "measure" ? "crosshair" : "default"; };
  const toggle = (p: Panel) => { setPanel(panel === p ? null : p); if (p === "slice" && !slice && box) setSlice({ axis: 1, at: Math.round((box.min[1] + box.max[1]) / 2), flip: false }); };
  // parts picked together: where they meet (The joint) or Just these parts, or that they don't touch
  const sev = picked && together(picked) && viewer && !readonly ? severalCard(payload, picked, meet) : null;
  const card = !picked || !viewer || readonly ? null : sev ? { title: sev.title, line: sev.line, whole: "" } : cardFor(payload, facts, picked, item.title);
  const firstPiece = picked?.ids[0] ? pieceFor(payload, picked.ids[0]) : null;
  const hideIds = (ids: string[], hide: boolean) => setHidden(h => hide ? [...new Set([...h, ...ids])] : h.filter(id => !ids.includes(id)));
  const style = { "--card-h": card ? (sev ? "210px" : "150px") : "0px", "--plan-w": `${planW}px` } as CSSProperties;
  const previewOn = !!mine && showing?.key === `preview:${mine.id}`, stepOn = !!earlier && showing?.key === `step:${earlier.item}`;
  const applying = sending === "apply" || mine?.state === "applying";
  const count = steps?.steps.length ?? 0;
  // ready: the viewer on screen is the one built from what should be showing (not the one about to be replaced)
  const settled = !!viewer && viewer.payload === (drawn?.item === item.id ? drawn.payload : item.payload);
  const veil = !viewer ? (drawn?.item === item.id && drawn.key.startsWith("preview:") ? "Drawing the change" : drawn?.item === item.id && drawn.key.startsWith("step:") ? "Loading that step" : "Loading the model") : null;
  return <div className={`space${planW ? " has-plan" : ""}`} ref={root} style={style} data-tool={tool} data-ready={settled ? "1" : "0"} data-showing={showing?.key ?? ""}>
    <header className="space-top">
      <button ref={back} className="space-pill space-back" onClick={goBack}><Icon name="chev_left" />Back to Tavi</button>
      <h1 className="space-pill space-title" title={item.title}>{item.title}</h1>
      <span className="space-steps">
        <button className={`space-pill space-steps__btn${stepOn ? " is-earlier" : ""}`} aria-expanded={stepsOpen} aria-haspopup="dialog" onClick={() => setStepsOpen(!stepsOpen)}><Icon name="steps" />{stepOn ? "An earlier step" : count ? `${count}${steps!.more ? "+" : ""} ${count === 1 ? "step" : "steps"}` : "Steps"}</button>
        {stepsOpen && <div className="space-pop" role="dialog" aria-label="Steps">
          <h2>Steps</h2>
          <p className="space-pop__help">{!steps ? "Couldn't read the steps just now." : mine ? "Answer the change first. Then you can look at a step." : count > 1 ? "Choose a step to look at the model as it was." : "Each change that is made becomes a step here."}</p>
          {steps && <ol className="space-steplist">{steps.steps.map((s, i) => { const on = stepOn ? earlier!.item === s.item : s.now; return <li key={s.item}><button className="space-step" aria-current={on ? "step" : undefined} disabled={!!mine} onClick={() => void lookAt(s)}><span className="space-step__n" aria-hidden="true">{steps.more ? "" : count - i}</span><span className="space-step__t"><b>{s.words}</b><small>{whenWords(s.at)} · {s.by}</small></span>{s.now && <em>Now</em>}</button></li>; })}</ol>}
          {steps?.more && <p className="space-pop__help">Older steps are kept, but not listed here.</p>}
        </div>}
      </span>
      <span className="space-top__gap" />
      <button className="space-pill space-planbtn" aria-pressed={plan.on} disabled={!viewer} onClick={togglePlan}><Icon name="plan" />Plan</button>
    </header>
    {planW > 0 && viewer && <Plan ref={planRef} viewer={viewer} payload={payload} title={item.title} lit={lit} hidden={hiddenAt} cut={clip} marks={marks} pickedPiece={picked?.kind === "piece" ? picked.piece ?? null : null} canPick={!readonly} theme={theme}
      onPart={(n, at) => { selectStart.current = performance.now(); choosePick({ kind: "part", ids: [payload.parts[n].id], at }); }} onPiece={name => { selectStart.current = performance.now(); choosePick({ kind: "piece", ids: [], piece: name }); }} onNothing={() => choosePick(null)} onAdd={(n, at) => addOrTake(payload.parts[n].id, at)} onHover={n => { if (n !== hover.current) (hover.current = n), paint(); }} />}
    {planW > 0 && <div className="space-split" role="separator" aria-orientation="vertical" aria-label="Plan width" aria-valuenow={Math.round(plan.w * 100)} aria-valuemin={20} aria-valuemax={70} tabIndex={0} onPointerDown={dragSplit} onKeyDown={nudgeSplit} />}
    <nav className="space-rail" aria-label="Tools">
      <button className="space-tool" aria-pressed={tool === "select"} disabled={!viewer} title="Click a part. Shift-drag a box round where parts meet; Shift-click adds a part or takes it out." onClick={() => choose("select")}><Icon name="select" size={19} />Select</button>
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
    {note && tool !== "measure" && <div className="space-hint space-hint--note" role="status"><span>{note}</span></div>}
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
              <button className="space-tree__name" aria-expanded={single ? undefined : expanded} onClick={() => single ? choosePick({ kind: "part", ids: pc.ids }) : setOpen(o => expanded ? o.filter(k => k !== pc.key) : [...o, pc.key])}>{!single && <Icon name="chev_right" size={14} />}<b>{pc.name}</b>{pc.sub && <small>{pc.sub}</small>}</button>
              <span className="space-tree__n" title={`${pc.ids.length} ${pc.ids.length === 1 ? "part" : "parts"}`}>{pc.ids.length}</span>
              {pieces.length > 1 && <button className="space-chip" onClick={() => setHidden(payload.parts.map(p => p.id).filter(id => !pc.ids.includes(id)))}>Only this</button>}
            </div>
            {expanded && !single && <ul className="space-tree__kids">
              {groupsOf(payload, pc.ids).map(g => { const on = picked?.kind === "part" && picked.ids.length === g.ids.length && g.ids.every(id => picked.ids.includes(id)); return <li key={g.name}><button className={on ? "is-on" : ""} aria-pressed={on} disabled={readonly} onClick={() => (selectStart.current = performance.now(), choosePick({ kind: "part", ids: g.ids }))}>{g.name} ({g.ids.length})</button></li>; })}
              <li><button className={wholeOn ? "is-on" : ""} aria-pressed={wholeOn} disabled={readonly} onClick={() => choosePick(pc.key === "model" ? { kind: "piece", ids: [] } : { kind: "piece", ids: [], piece: pc.name })}>The whole {pc.wall ? "wall" : pc.key === "model" ? "model" : "piece"} ({pc.ids.length})</button></li>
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
    {card && picked && <div className={`space-card${picked.kind === "joint" && sev?.meets ? " is-joint" : ""}`} role="status" aria-label="What is picked">
      <span className="space-card__sw" aria-hidden="true" />
      <div className="space-card__t"><b>{card.title}</b><p>{card.line}</p>
        {sev?.meets && <div className="space-card__acts" role="group" aria-label="Pick the joint or the parts">
          <button className="space-chip" aria-pressed={picked.kind === "joint"} onClick={() => setPicked({ ...picked, kind: "joint" })}>The joint</button>
          <button className="space-chip" aria-pressed={picked.kind !== "joint"} onClick={() => setPicked({ ...picked, kind: "part" })}>Just these parts</button>
        </div>}
        {!sev && (card.whole || (picked.kind === "part" && picked.at && picked.ids.length === 1) || picked.kind === "spot") && <div className="space-card__acts">
          {card.whole && picked.kind !== "piece" && <button className="space-chip" onClick={() => setPicked(firstPiece ? { kind: "piece", ids: [], piece: firstPiece.name } : { kind: "piece", ids: [] })}>{card.whole}</button>}
          {picked.kind === "part" && picked.at && picked.ids.length === 1 && <button className="space-chip" onClick={() => setPicked({ ...picked, kind: "spot" })}>Just this spot</button>}
          {picked.kind === "spot" && <button className="space-chip" onClick={() => setPicked({ ...picked, kind: "part" })}>The whole {(payload.parts[index.get(picked.ids[0]) ?? 0]?.name ?? "part").toLowerCase()}</button>}
        </div>}
      </div>
      <button className="space-icon-btn" aria-label="Let go of what is picked" onClick={() => setPicked(null)}><Icon name="close" /></button>
    </div>}
    {previewOn && mine && <section className="space-pbar" aria-label="A change to look at before it is saved">
      <div className="space-pbar__t">
        <p><b>{mine.title ? `${mine.title}: ` : ""}{mine.words}.</b></p>
        <p className="space-counts"><span className="space-count is-added"><i aria-hidden="true">+</i>{partCount(mine.counts.added, "new")}</span><span className="space-count is-changed"><i aria-hidden="true">~</i>{partCount(mine.counts.changed, "changed")}</span><span className="space-count is-removed"><i aria-hidden="true">−</i>{partCount(mine.counts.removed, "removed")}</span><span className="space-pbar__quiet">Nothing is saved until you apply it.</span></p>
      </div>
      <div className="space-pbar__acts"><button className="space-btn space-btn--quiet" disabled={!!sending || applying} onClick={() => void answer("no")}>Not this</button><button className="space-btn space-btn--go" disabled={!!sending || applying} onClick={() => void answer("apply")}>{applying ? <i className="space-spin" aria-hidden="true" /> : <Icon name="check" size={15} />}{applying ? "Applying…" : "Apply"}</button></div>
    </section>}
    {stepOn && earlier && <section className="space-pbar is-step" aria-label="An earlier step">
      {confirm ? <>
        <div className="space-pbar__t"><p><b>Go back to this step?</b></p><p className="space-pbar__quiet">It becomes the current version, as a new step. Nothing is lost.</p></div>
        <div className="space-pbar__acts"><button className="space-btn space-btn--quiet" disabled={sending === "back"} onClick={() => setConfirm(false)}>Cancel</button><button className="space-btn space-btn--go" disabled={sending === "back"} onClick={() => void returnTo()}>Yes, go back</button></div>
      </> : <>
        <div className="space-pbar__t"><p><span className="space-pbar__tag">An earlier step</span><b>{earlier.words}</b></p><p className="space-pbar__quiet">{whenWords(earlier.at)}, by {earlier.by}. This is how the model was then; nothing here can be changed.</p></div>
        <div className="space-pbar__acts"><button className="space-btn space-btn--quiet" onClick={() => setConfirm(true)}>Go back to this</button><button className="space-btn space-btn--go" onClick={backToNow}>Back to now</button></div>
      </>}
    </section>}
    {veil && <div className="space-veil" role="status"><span>{veil}</span></div>}
    <p className="space-foot">Model only. Check every size before you make it.</p>
    {stage && createPortal(<div className="space-over">
      <svg className="space-lines" aria-hidden="true">
        <polygon ref={cut} className="space-cut" style={{ display: "none" }} />
        {measures.map(m => <g key={m.id} ref={el => { if (el) lines.current.set(m.id, el); else lines.current.delete(m.id); }}><line className="space-line__halo" /><line className="space-line" /><circle className="space-line__end" r={3.5} /><circle className="space-line__end" r={3.5} /></g>)}
        <g ref={liveLine} style={{ display: "none" }}><line className="space-line__halo" /><line className="space-line is-live" /><circle className="space-line__end" r={3.5} /><circle className="space-line__end is-live" r={3} /></g>
        <circle ref={marker} className="space-snap" r={7} style={{ display: "none" }} />
        <g ref={pin} className="space-pin" style={{ display: "none" }}><circle r={9} /><circle r={3.5} /></g>
        <g ref={jointG} className="space-joint" style={{ display: "none" }} />
        <rect ref={bandEl} className="space-band" rx={3} style={{ display: "none" }} />
      </svg>
      {measures.map(m => { const r = measure(m.a.p, m.b.p); return <div key={m.id} className="space-mlabel" ref={el => { if (el) labels.current.set(m.id, el); else labels.current.delete(m.id); }}>
        <span className="space-mlabel__d">{mm(Math.round(r.d))} mm</span>{r.skew && <small title="Left to right, front to back, and up">x {mm(Math.round(r.dx))} · y {mm(Math.round(r.dy))} · z {mm(Math.round(r.dz))}</small>}
        <button aria-label={`Remove the ${mm(Math.round(r.d))} mm measurement`} onClick={() => setMeasures(ms => ms.filter(x => x !== m))}><Icon name="close" size={12} /></button>
      </div>; })}
      <div ref={liveLabel} className="space-mlabel is-live" style={{ display: "none" }}><span className="space-mlabel__d" /></div>
    </div>, stage)}
  </div>;
}
