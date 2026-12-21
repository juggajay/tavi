import { Connections } from "./Connections";
import { waysView } from "../../shared/items/ways-load";
import { watchesView } from "../../shared/items/watches-load";
import { pageView, updatePageView } from "../../shared/items/page";
import { homeView } from "../../shared/items/home-load";
import { checksView } from "../../shared/items/body-load";
import { loginsView } from "../../shared/items/logins-load";
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { createPicks, pickWords, type PickChange } from "../../phone/picks";
import type { Item, ScreenPick, SheetPayload } from "../../../../src/shared/protocol";
import { SheetViewer, type Zoomable } from "../../shared/sheet-viewer/viewer";
import { SketchView } from "../../shared/items/sketch";
import { modelView, type ModelView } from "../../shared/items/model";
import type { Viewer3D } from "../../shared/model3d-viewer/viewer";
import { keep, keptFor, keptOf } from "../space/lineage";
import { pictureViewer, refViewer } from "../../shared/items/describe";
import { builtFrame, type BuiltFrame } from "../../shared/items/built";
import { floatingFace, type FloatingFace } from "../../shared/items/built-face";
import { BotAvatarFor } from "../avatar/BotAvatarFor";
import { micHost } from "../../shared/mic-meter";

/** A page's one send button (a shared workspace's invite): on the PC there is no share sheet, so it copies the ready
 *  message, and says so a moment. */
function CopyMessage({ text }: { text: string }) {
  const [done, setDone] = useState<"" | "Copied" | "Couldn't copy: select the code instead">("");
  const copy = () => void navigator.clipboard.writeText(text).then(() => "Copied" as const, () => "Couldn't copy: select the code instead" as const).then(said => { setDone(said); setTimeout(() => setDone(""), 2000); });
  return <p><button className="btn btn--secondary note-share" type="button" onClick={copy}>{done || "Copy the invite message"}</button></p>;
}
import { botColour, micState } from "../lib/mic";
import { fixtureMode, drawingUrl, fixtureItems } from "../dev/fixtures";
import { set, sendSocket, reportError, useStore, openHealth } from "../store";
import { oldRequest } from "../lib/api";
import { desktopMake } from "../lib/make";
import { safeLink } from "./Markdown";
import { ApprovalCard } from "./cards/Cards";
import { Icon } from "./Icon";
import { callWord } from "../../shared/callbar";
import "../../shared/sheet-viewer/viewer.css";
import "../picks.css";
import "../styles/built-full.css";
type Preview = Parameters<import("../../desktop/files").FilesNav["preview"]>[0];
// The project space's tools load the first time it is opened (desktop only; the phone never loads them). If they
// can't (usually a window still on screens from before an update), say what fixes it and ask the app to check.
const Space = lazy(() => import("../space/Space").then(m => ({ default: m.Space }), () => {
  dispatchEvent(new Event("tavi:part-missing"));
  return { default: () => <div className="space-veil is-error" role="alert"><span>I couldn't load the project space. Close the app fully and open it again.</span><button className="space-btn" onClick={() => set({ space: false, spaceChip: null })}>Back to Tavi</button></div> };
}));
const SAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>';
const EXPAND = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
export function ItemViewer({ item, preview }: { item: Item | null; preview?: Preview | null }) {
  const host = useRef<HTMLDivElement>(null), pane = useRef<HTMLElement>(null), viewer = useRef<Zoomable | null>(null);
  const saved = useStore(s => s.pinnedPlace);
  const place = saved?.item === item?.id ? saved : null;
  const [sheet, changeSheet] = useState(item?.kind === "shopdrawing" ? place?.sheet ?? item.payload.open_at ?? item.payload.sheet ?? 1 : 1);
  const [zoom, setZoom] = useState(100);
  const connected = useStore(s => s.connected);
  // the project space: the same pane filling the window, with its tools over the model
  const inSpace = useStore(s => s.space) && item?.kind === "model";
  const spaceOn = useRef(inSpace);
  spaceOn.current = inSpace;
  // in the space, the same model drawn another way: a checked change over it, or an earlier step of it (Space sets it)
  const drawn = useStore(s => s.spaceShow);
  const over = inSpace && drawn?.item === item?.id ? drawn : null;
  const lastModel = useRef<string | null>(null);
  const [model3d, setModel3d] = useState<Viewer3D | null>(null), shown = useRef<Viewer3D | null>(null);
  const [modelState, setModelState] = useState({ apart: false, sizes: false });
  const [modelError, setModelError] = useState<string | null>(null);
  const retired = useRef<{ view: Zoomable; el: HTMLElement } | null>(null);
  const report = useRef<() => void>(() => {});
  const picks = useRef<ReturnType<typeof createPicks> | null>(null);
  if (!picks.current) picks.current = createPicks(() => report.current());
  report.current = () => {
    const m = item?.kind === "model" ? shown.current : null;
    if (!fixtureMode && useStore.getState().connected) sendSocket({ type: "screen", item_id: item?.id ?? null,
      pick: picks.current?.value?.item_id === item?.id ? picks.current?.value : undefined,
      view: viewer.current?.getView(), stack_depth: 0, page_index: sheet - 1,
      page_count: item?.kind === "shopdrawing" ? item.payload.sheets.length : item ? 1 : 0, ...(m ? { model: { apart: m.apartOn, sizes: m.sizesOn } } : {}),
      // (the project space is open on it: a change a bot checks is drawn there before it is saved)
      ...(spaceOn.current && item?.kind === "model" ? { space: true } : {}) });
  };
  useEffect(() => { picks.current?.clear(); report.current(); }, [item?.id, sheet]);
  useEffect(() => { report.current(); }, [inSpace]);
  useEffect(() => { if (connected) report.current(); }, [connected]);
  const alive = useRef(true);
  useEffect(() => () => {
    alive.current = false; // (this runs before the viewer's own clean-up below, so that lets it go too)
    picks.current?.clear();
    if (retired.current) (retired.current.view.destroy(), retired.current.el.remove(), (retired.current = null));
    if (!fixtureMode && useStore.getState().connected) sendSocket({ type: "screen", item_id: null, stack_depth: 0, page_index: 0, page_count: 0 });
  }, []);
  useEffect(() => {
    const parent = host.current;
    // a model the space kept showing while its newer version was made: let it go now unless another model is coming
    const old = retired.current;
    if (old && item?.kind !== "model") (old.view.destroy(), old.el.remove(), (retired.current = null));
    if (!parent || !item) return;
    const el = document.createElement("div"); el.className = "viewer-canvas"; parent.appendChild(el);
    let view: Zoomable | null = null, dead = false, wait = 0;
    const offFns: (() => void)[] = [];
    const onView = () => {
      setZoom(view?.zoomPct ?? 100);
      report.current();
    };
    let payload: SheetPayload | null = null, base: string | undefined;
    if (item.kind === "sheet") payload = item.payload;
    if (item.kind === "reference") ({ sheet: payload, base } = refViewer(item));
    if (item.kind === "shopdrawing") {
      const p = item.payload, page = p.sheets[sheet - 1];
      payload = { sheet_id: `${p.drawing_id}-${p.rev}-${sheet}`, sheet_no: p.number, title: page?.title ?? item.title, revision: p.rev, status: p.status, project: p.project, aspect: page?.aspect ?? 420 / 297, marks: [], view: [0, 0, 1, 1] };
      base = `/api/shopdrawings/${encodeURIComponent(p.drawing_id)}/${encodeURIComponent(p.rev)}/${sheet}`;
    }
    if (payload) {
      const mounted = new SheetViewer(el, payload, { minSpan: 900, ...(base ? { base, bands: item.kind === "reference" } : {}), ...(fixtureMode ? { base: `${drawingUrl}#` } : {}), onView,
        onPick: (pick, release) => picks.current?.choose(pick ? { ...pick, item_id: item.id } : null, undefined, release) });
      mounted.setMarks(payload.marks); mounted.show({ view: payload.view }, false); view = mounted;
      // a plan to tap through (show_tap_plan; loaded then): a tapped tag's card over the plan, beside the canvas so the
      // plan never moves for it; it goes with the viewer
      if (item.kind === "sheet" && payload.taps?.length) void import("../../shared/sheet-viewer/taps").then((m) => dead || m.tapThrough(mounted));
    }
    // a picture (a photo, a screenshot of his PC): zooms and pans like a sheet, with nothing to pick on it
    if (item.kind === "image" && safePicture(item.payload.src)) {
      const { sheet: whole, picture } = pictureViewer(item);
      const mounted = new SheetViewer(el, whole, { minSpan: 900, picture, onView, missing: "I can't open that picture right now." });
      mounted.show({}, false); view = mounted;
    }
    if (item.kind === "sketch") view = new SketchView(el, item.payload, { onView });
    if (item.kind === "model") {
      // In the space, a newer version of the model (the bot changed it) keeps the camera, and the old one stays under
      // the "Loading the model" veil until the new one has drawn.
      // (the same model drawn again, as a preview or an earlier step, keeps the camera it had a moment ago)
      const again = lastModel.current === item.id;
      lastModel.current = item.id;
      const kept = (again ? keptOf(item.id)?.camera : undefined) ?? (spaceOn.current ? keptFor(item.id, useStore.getState().replaced)?.camera : undefined);
      const coming = retired.current;
      if (coming) el.classList.add("is-next");
      shown.current = null; setModel3d(null); setModelError(null);
      const finish = () => {
        if (coming && retired.current === coming) (coming.view.destroy(), coming.el.remove(), (retired.current = null));
        el.classList.remove("is-next");
      };
      // a STEP file of it kept on the PC (save_model as 'step'): a copy offered beside its other buttons, gone once
      // taken (waiting for the model to draw if it hasn't yet); fetched and saved as the shared viewer's offer does, so
      // a file the PC can't give leaves the button there to try again
      let stepName: string | null = null;
      const offerStep = () => {
        const bar = el.querySelector(".m3-bar");
        if (!bar || !stepName) return;
        bar.querySelector(".m3-step")?.remove();
        const name = stepName, a = document.createElement("a");
        a.className = "m3-btn m3-step"; a.href = `/api/v2/model/${encodeURIComponent(item.id)}/step`; a.download = name;
        a.title = `Save a copy of ${name}`; a.innerHTML = `${SAVE}<span>STEP copy</span>`;
        a.onclick = (e) => {
          e.preventDefault();
          if (a.dataset.busy) return;
          a.dataset.busy = "1";
          void fetch(a.href).then(async (r) => {
            if (!r.ok) throw new Error(String(r.status));
            const url = URL.createObjectURL(await r.blob()), save = document.createElement("a");
            save.href = url; save.download = name; save.click();
            setTimeout(() => URL.revokeObjectURL(url), 10_000);
            a.remove();
          }).catch(() => delete a.dataset.busy);
        };
        bar.append(a);
        stepName = null;
      };
      const open = document.createElement("button");
      open.type = "button"; open.className = "m3-btn m3-btn--go"; open.innerHTML = `${EXPAND}<span>Open project space</span>`;
      open.onclick = () => set({ space: true });
      const make = () => {
        // (a change or an earlier step drawn over it isn't the saved model: the PC's CAD engine has no file for it, so
        // it is drawn as plain blocks)
        view = modelView(el, item.id, over?.payload ?? item.payload, { source: item.source, title: item.title, ...(!kept && place?.camera ? { camera: place.camera } : {}), onView, actions: [open], make: { item, host: desktopMake }, ...(over ? { cad: false } : {}),
          onState: () => { const m = shown.current; if (m) (setModelState({ apart: m.apartOn, sizes: m.sizesOn }), report.current()); },
          onError: message => {
            if (dead) return;
            finish(); setModelError(message);
          },
          onReady: v => {
            if (dead) return;
            if (kept) v.setCameraState(kept, true);
            finish();
            shown.current = v; setModel3d(v); setModelState({ apart: v.apartOn, sizes: v.sizesOn }); report.current();
            offerStep();
          } });
        viewer.current = view;
      };
      // over the old one, let the veil show first: building a big model holds the screen for a moment
      if (coming) wait = requestAnimationFrame(() => (wait = requestAnimationFrame(() => ((wait = 0), dead || make()))));
      else make();
      const offer = (e: Event) => {
        const d = (e as CustomEvent<{ item_id: string; name: string }>).detail;
        if (!dead && d?.item_id === item.id && typeof d.name === "string") ((stepName = d.name), offerStep());
      };
      addEventListener("tavi:model-offer", offer);
      offFns.push(() => removeEventListener("tavi:model-offer", offer));
    }
    if (view && place?.view && item.kind !== "model") view.setView(place.view);
    viewer.current = view;
    onView();
    return () => {
      dead = true;
      cancelAnimationFrame(wait);
      for (const off of offFns) off();
      if (view && place) place.save(view.getView(), item.kind === "model" ? (view as ModelView).camera() ?? null : null, sheet);
      // where it was looked at from, for the next version of it or the same one drawn again
      if (item.kind === "model" && shown.current) keep(item.id, { camera: shown.current.cameraState() });
      if (item.kind === "model" && view && shown.current && spaceOn.current && alive.current) {
        // the space keeps this one up until the next is ready
        if (retired.current) (retired.current.view.destroy(), retired.current.el.remove());
        retired.current = { view, el };
      } else (view?.destroy(), el.remove());
      shown.current = null;
      viewer.current = null;
    };
  }, [item, sheet, over?.key]);
  const pickModel = (pick: ScreenPick | null) => {
    const now = picks.current!;
    if (!pick) now.clear();
    else if (JSON.stringify(pick) !== JSON.stringify(now.value)) now.choose(pick);
  };
  const zoomable = !!item && (["sheet", "reference", "shopdrawing", "sketch", "model"].includes(item.kind) || (item.kind === "image" && safePicture(item.payload.src)));
  const close = () => { set({ viewer: null }); document.dispatchEvent(new CustomEvent("lh-preview-closed")); };
  // A page a bot built, full screen (19 December 2026): Tavi's own layout, the viewer filling the window, and the whole
  // app in the browser's full screen (not the pane alone, which would cover the conversation and the call). The bot's
  // face floats over the page; a click on it brings the conversation's own message box and call bar up over the page's
  // bottom, and this header (leave full screen, close) over its top. They are the same ones, moved by the stylesheet
  // (built-full.css): mounting the message box again would end a call, which lives in it.
  const built = item?.kind === "built" ? item : null;
  const [full, setFull] = useState(false), [talk, setTalk] = useState(false);
  const fullNow = useRef(false), leftAt = useRef(0), asked = useRef(false);
  fullNow.current = full;
  const enterFull = () => {
    setFull(true); setTalk(false);
    // (refused, or not offered here: the layout still fills the window, and Esc or the face's header leads out)
    asked.current = true;
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  const leaveFull = () => {
    fullNow.current = false; setFull(false); setTalk(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  const leave = useRef(leaveFull);
  leave.current = leaveFull;
  // another item in the viewer (or none): out of full screen, so it is never left on without its face
  useEffect(() => { if (fullNow.current) leave.current(); }, [item?.id]);
  // (before the face is placed: it measures the viewer as full screen lays it out)
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("built-full", full);
    root.classList.toggle("built-talk", full && talk);
  }, [full, talk]);
  useEffect(() => {
    // the browser's own way out (Esc, its menu): Tavi's layout follows, so it is never left half in full screen
    const change = () => { if (!document.fullscreenElement && fullNow.current) { leftAt.current = Date.now(); leave.current(); } };
    document.addEventListener("fullscreenchange", change);
    return () => {
      document.removeEventListener("fullscreenchange", change);
      document.documentElement.classList.remove("built-full", "built-talk");
      if (asked.current && document.fullscreenElement === document.documentElement) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const fallback = document.querySelector<HTMLElement>(".more-trigger");
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      // Esc in full screen leaves it (and the Esc the browser used to leave its own full screen does only that)
      if (fullNow.current) { e.preventDefault(); leave.current(); return; }
      if (Date.now() - leftAt.current < 400) return;
      if (!spaceOn.current && !document.querySelector(".modal-root, .safety-popover, .team-menu")) { e.preventDefault(); if (picks.current?.value) picks.current.clear(); else close(); }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); (before?.isConnected ? before : fallback)?.focus(); };
  }, []);
  return <aside ref={pane} className="item-viewer" aria-label={inSpace ? `Project space: ${item?.title}` : "Item viewer"} aria-busy={inSpace && !model3d && !modelError ? true : undefined}><header><span><b title={item?.title ?? preview?.entry.name}>{item?.title ?? preview?.entry.name ?? "File"}</b><small title={item?.source ?? preview?.entry.kind}>{item?.source ?? preview?.entry.kind}</small></span><div className="button-row">{zoomable && <><button className="icon-btn" aria-label="Zoom out" onClick={() => viewer.current?.zoomBy(1 / 1.6)}><Icon name="zoom_out" /></button><button className="link-btn" aria-label="Whole sheet" onClick={() => viewer.current?.zoomOut()}>{zoom}%</button><button className="icon-btn" aria-label="Zoom in" onClick={() => viewer.current?.zoomBy(1.6)}><Icon name="zoom_in" /></button></>}{built ? <button className="icon-btn" aria-label={full ? "Leave full screen" : "Full screen"} onClick={() => (full ? leaveFull() : enterFull())}><Icon name={full ? "exit_full" : "full"} /></button> : <button className="icon-btn" aria-label="Full screen" onClick={() => void pane.current?.requestFullscreen().catch(() => reportError(new Error("Full screen isn't available here.")))}><Icon name="full" /></button>}<button className="icon-btn" aria-label="Close viewer" onClick={close}><Icon name="close" /></button></div></header>
    {zoomable ? <div ref={host} className="item-viewer-host sv-host" /> : item?.kind === "built" ? <BuiltContent key={item.payload.built_id} item={item} /> : <div className="item-content">{item ? <ItemContent item={item} onPick={picks.current.choose} /> : preview?.plain && <><h2>{preview.plain.badge}</h2><p>{preview.plain.what}</p><ul>{preview.plain.lines.map(line => <li key={line}>{line}</li>)}</ul></>}</div>}
    {item?.kind === "sheet" && !!item.payload.taps?.length && <TapPlanFiles item={item} />}
    {item?.kind === "shopdrawing" && <footer className="button-row"><button className="btn btn--secondary btn--sm" disabled={sheet <= 1} aria-label="Previous sheet" onClick={() => changeSheet(sheet - 1)}>Previous</button><span>Sheet {sheet} of {item.payload.sheets.length}</span><button className="btn btn--secondary btn--sm" disabled={sheet >= item.payload.sheets.length} aria-label="Next sheet" onClick={() => changeSheet(sheet + 1)}>Next</button>{[ [item.payload.pdf, "PDF"], [item.payload.dxf, "DXF"] ].map(([href, label]) => <a key={label} href={safeLink(href)} download>{label}</a>)}</footer>}
    {preview?.pages && preview.turn && <footer className="button-row"><button className="btn btn--secondary btn--sm" disabled={preview.pages.n <= 1} onClick={() => preview.turn?.({ n: preview.pages!.n - 2 })}>Previous {preview.pages.unit}</button><span>{preview.pages.n} of {preview.pages.total}</span><button className="btn btn--secondary btn--sm" disabled={preview.pages.n >= preview.pages.total} onClick={() => preview.turn?.({ n: preview.pages!.n })}>Next {preview.pages.unit}</button></footer>}
    {preview?.actions && <MountedElement element={preview.actions} />}
    {built && full && <BuiltFace id={built.payload.built_id} talk={talk} pane={pane} onTap={() => setTalk(t => !t)} />}
    {inSpace && item?.kind === "model" && (modelError ? <div className="space-veil is-error" role="alert"><span>{modelError}</span><button className="space-btn" onClick={() => set({ space: false, spaceChip: null })}>Back to Tavi</button></div> : <Suspense fallback={<div className="space-veil" role="status"><span>Loading the model</span></div>}><Space item={item} viewer={model3d} state={modelState} onPick={pickModel} /></Suspense>)}
  </aside>;
}
/** A page a bot built (put_in_tavi): its sandboxed frame fills the pane; a new copy put in loads in place. */
function BuiltContent({ item }: { item: Extract<Item, { kind: "built" }> }) {
  const host = useRef<HTMLDivElement>(null), shown = useRef<BuiltFrame | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const built = shown.current = builtFrame(el, item, { save: !fixtureMode });
    return () => { built.close(); el.replaceChildren(); shown.current = null; };
  }, [item.payload.built_id]);
  useEffect(() => { shown.current?.update(item); }, [item]);
  return <div ref={host} className="item-built" />;
}
/** The bot's face over a page a bot built, full screen: a click brings the message box and call bar up, or puts them
 *  away; a drag moves it (shared/items/built-face.ts). With them away it still says what is going on: a call (its state),
 *  and a reply he hasn't read (a dot, and its first line beside the face for a few seconds). */
function BuiltFace({ id, talk, pane, onTap }: { id: string; talk: boolean; pane: RefObject<HTMLElement | null>; onTap: () => void }) {
  const bot = useStore(s => s.bots.find(b => b.id === s.selected) ?? null), call = useStore(s => s.call);
  const rows = useStore(s => (s.selected ? s.transcripts[s.selected]?.rows : undefined));
  const face = useRef<HTMLButtonElement>(null), floating = useRef<FloatingFace | null>(null), tap = useRef(onTap), up = useRef(talk);
  tap.current = onTap;
  up.current = talk;
  useEffect(() => {
    const el = face.current, room = pane.current;
    if (!el || !room) return;
    const f = floating.current = floatingFace({
      face: el, room, safe: () => room.getBoundingClientRect(), id: () => id, onTap: () => tap.current(),
      // clear of the message box and call bar while they are up
      above: () => {
        if (!up.current) return null;
        const tops = [...document.querySelectorAll<HTMLElement>(".chat > .voice-call-bar, .chat > .composer-area")].map(x => x.getBoundingClientRect()).filter(r => r.height).map(r => r.top);
        return tops.length ? Math.min(...tops) : null;
      },
      holding: on => room.classList.toggle("is-face-dragging", on),
    });
    return () => { f.destroy(); floating.current = null; };
  }, [id]);
  useEffect(() => { floating.current?.place(); }, [talk, call]);
  // his voice: a soft glow around the face while she can hear him (shared/mic-meter.ts, built-full.css)
  useEffect(() => (call && face.current ? micHost(face.current) : undefined), [!!call]);
  // the newest answer when full screen began is read; any newer one is not, until full screen is left
  const newest = useMemo(() => [...(rows ?? [])].reverse().find(r => r.body.kind === "message" && r.body.from === "bot" && !r.body.streaming), [rows]);
  const key = newest ? `${newest.generation}:${newest.seq}` : "";
  const seen = useRef(key);
  const [unread, setUnread] = useState(false), [said, setSaid] = useState("");
  useEffect(() => {
    if (!key || key === seen.current || newest?.body.kind !== "message") return;
    seen.current = key;
    setUnread(true);
    setSaid(newest.body.text.trim().split(/\n+/)[0]?.trim() ?? "");
    const t = setTimeout(() => setSaid(""), 4500);
    return () => clearTimeout(t);
  }, [key]);
  const name = bot?.name ?? "Tavi";
  return <button ref={face} type="button" className="built-face" aria-label={`${name}${call ? `, on a call: ${callWord(call.state)}` : ""}${unread ? ", new reply" : ""}`} aria-expanded={talk} data-call={call ? call.state.toLowerCase() : "off"} data-mic={micState(call?.state)} data-unread={unread} style={bot ? { "--mic-colour": botColour(bot) } as CSSProperties : undefined}>
    {bot ? <BotAvatarFor bot={bot} size={34} /> : <Icon name="users" size={20} />}<i className="built-face__dot" aria-hidden="true" /><span className={"built-face__said" + (said ? " is-on" : "")} aria-live="polite">{said}</span>
  </button>;
}
/** A plan to tap through, saved to send (its PDF, and the same as one web page): made the first time either is asked for. */
function TapPlanFiles({ item }: { item: Extract<Item, { kind: "sheet" }> }) {
  const [busy, setBusy] = useState(false);
  const save = async (which: "pdf" | "page") => {
    if (busy || fixtureMode) return;
    setBusy(true);
    try {
      let files = item.payload.files;
      if (!files?.pdf || !files.page) files = (await oldRequest<{ files?: typeof files }>(`/api/items/${encodeURIComponent(item.id)}/tap-plan-files`, { method: "POST" })).files;
      const file = files?.[which];
      if (!file) throw new Error("The plan's files couldn't be made just now.");
      const a = document.createElement("a");
      a.href = file.href; a.download = file.name; document.body.append(a); a.click(); a.remove();
    } catch (e) { reportError(e instanceof Error ? e : new Error(String(e))); }
    finally { setBusy(false); }
  };
  return <footer className="button-row"><span>{busy ? "Getting the files ready…" : "Save to send"}</span><button className="btn btn--secondary btn--sm" disabled={busy} aria-label="Save the PDF" onClick={() => void save("pdf")}>PDF</button><button className="btn btn--secondary btn--sm" disabled={busy} aria-label="Save the web page" onClick={() => void save("page")}>Web page</button></footer>;
}
function MountedElement({ element }: { element: HTMLElement }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { host.current?.appendChild(element); return () => element.remove(); }, [element]);
  return <div className="file-actions legacy-desktop" ref={host} />;
}
/** A picture from the PC itself (or a fixture's own), never one from elsewhere. */
const safePicture = (src: string) => src.startsWith("/api/") || (fixtureMode && src.startsWith("data:image/"));
function SafeImage({ src, alt }: { src: string; alt: string }) {
  return safePicture(src) ? <img className="item-image" src={src} alt={alt} /> : <p>{alt || "Picture unavailable"}</p>;
}
function PageContent({ item }: { item: Extract<Item, { kind: "page" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return pageView(host.current, item, id => { void oldRequest<{ item: Item }>(`/api/items/${encodeURIComponent(item.id)}/rows/${encodeURIComponent(id)}/open`, { method: "POST" }).then(result => set({ viewer: result.item })).catch(reportError); }); }, [item.id]);
  useEffect(() => { if (host.current) updatePageView(host.current, item); }, [item]);
  return <div ref={host} />;
}
function ItemContent({ item, onPick }: { item: Item; onPick: PickChange }) {
  switch (item.kind) {
    case "code_ask": return <CodeAskContent item={item} />;
    case "engine_approval": return <EngineApprovalContent item={item} />;
    case "layout": return <LayoutContent item={item} />;
    case "connections": return <Connections payload={item.payload} />;
    case "file_setup": return <FileSetupContent item={item} />;
    case "answer": return <AnswerContent item={item} />;
    case "watches": return <WatchesContent item={item} />;
    case "home": return <HomeContent item={item} />;
    case "body": return <ChecksContent item={item} />;
    case "ways": return <WaysContent item={item} />;
    case "logins": return <LoginsContent item={item} />;
    case "page": return <PageContent item={item} />;
    case "newsletter": return <NewsletterContent item={item} />;
    case "list": return <><p>{item.payload.sub}</p><ul className="item-list">{item.payload.rows.map(row => <li key={row.id}>{row.target ? <button onClick={() => { if (fixtureMode) { const found = fixtureItems.find(candidate => row.target?.type === "item" && candidate.id === row.target.item_id); if (found) set({ viewer: found }); } else void oldRequest<{ item: Item }>(`/api/items/${encodeURIComponent(item.id)}/rows/${encodeURIComponent(row.id)}/open`, { method: "POST" }).then(result => set({ viewer: result.item })).catch(reportError); }}>{row.cells.join(" · ")} <Icon name="chev_right" /></button> : row.url ? <a href={safeLink(row.url)} target="_blank" rel="noopener noreferrer">{row.cells.join(" · ")}</a> : row.cells.join(" · ")}</li>)}</ul></>;
    case "table": return <TableContent key={item.id} item={item} onPick={onPick} />;
    case "note": return <><dl>{item.payload.rows.map((row, i) => <div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl><p className="preserve-lines">{item.payload.text}</p>{item.payload.share && <CopyMessage text={item.payload.share.text} />}</>;
    case "legacy": return <>{item.payload.images.map((image, i) => <SafeImage key={i} src={image.src} alt={image.caption ?? item.title} />)}<dl>{item.payload.rows.map((row, i) => <div key={i}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></>;
    case "image": return <SafeImage src={item.payload.src} alt={item.payload.alt} />;
    case "doc": return <><p className="quiet">{item.payload.part_label}</p><div className="preserve-lines">{item.payload.text}</div>{/^doc_[a-f0-9]{16}$/.test(item.payload.file_id) && <p><a className="btn btn--secondary" href={`/api/files/${item.payload.file_id}/download`} download>Open or save a copy</a></p>}{item.payload.more && <p className="quiet">There's more in this file. Ask for the next part.</p>}</>;
    case "draft": return <ApprovalCard card={{ kind: "card", card: "approval", ref: item.payload.approval_id, title: item.title, state: item.payload.status === "pending" ? "waiting" : item.payload.status === "sent" || item.payload.status === "done" ? "approved" : "declined" }} />;
    default: return <p>This item needs a newer version of the app.</p>;
  }
}
function TableContent({ item, onPick }: { item: Extract<Item, { kind: "table" }>; onPick: PickChange }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) pickWords(host.current, item, onPick); }, []);
  return <div ref={host}><div className="md-table"><table><thead><tr>{item.payload.columns.map((column, i) => <th key={i}>{column}</th>)}</tr></thead><tbody>{item.payload.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => <td className={item.payload.highlight?.some(mark => mark.row === i && mark.col === j) ? "highlight" : ""} key={j}>{cell}</td>)}</tr>)}</tbody></table></div><p>{item.payload.note}</p></div>;
}
function LayoutContent({ item }: { item: Extract<Item, { kind: "layout" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let closed = false, remove: (() => void) | undefined;
    void import("../../shared/items/layout").then(m => { if (!closed && host.current) remove = m.layoutView(host.current, item); });
    return () => { closed = true; remove?.(); };
  }, [item]);
  return <div ref={host} />;
}
function NewsletterContent({ item }: { item: Extract<Item, { kind: "newsletter" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let closed = false, remove: (() => void) | undefined;
    void import("../../shared/items/newsletter").then(m => { if (!closed && host.current) remove = m.newsletterView(host.current, item, { preview: true }); });
    return () => { closed = true; remove?.(); };
  }, [item]);
  return <div ref={host} />;
}
function FileSetupContent({ item }: { item: Extract<Item, { kind: "file_setup" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { let closed = false, remove: (() => void) | undefined; void import("../../../../src/files/setup-view").then(m => { if (!closed && host.current) remove = m.fileSetupView(host.current, item.payload, item.id); }); return () => { closed = true; remove?.(); }; }, [item.id]);
  return <div ref={host} />;
}
function AnswerContent({ item }: { item: Extract<Item, { kind: "answer" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let remove: (() => void) | undefined, dead = false;
    void import("../../shared/items/answer").then(m => { if (!dead && host.current) remove = m.answerView(host.current, item.payload); });
    return () => { dead = true; remove?.(); };
  }, [item]);
  return <div ref={host} />;
}
function LoginsContent({ item }: { item: Extract<Item, { kind: "logins" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return loginsView(host.current, item.payload); }, [item.id]);
  return <div ref={host} />;
}
function HomeContent({ item }: { item: Extract<Item, { kind: "home" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return homeView(host.current, item.payload, (id, nonce) => sendSocket({ type: "decide", id, nonce, decision: "approve" }), item.id); }, [item.id]);
  return <div ref={host} />;
}
function ChecksContent({ item }: { item: Extract<Item, { kind: "body" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!host.current) return;
    if (item.payload.view !== "today") return checksView(host.current, item.payload);
    // The day's card from read_day with show: Open Health opens the space at Today.
    let closed = false, remove: (() => void) | undefined;
    void import("../../shared/items/today").then(m => { if (!closed && host.current) remove = m.todayCard(host.current, item.payload, { open: item.payload.practice ? undefined : () => openHealth("today") }); });
    return () => { closed = true; remove?.(); };
  }, [item.id]);
  return <div ref={host} />;
}

function WaysContent({ item }: { item: Extract<Item, { kind: "ways" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return waysView(host.current, item.payload); }, [item.id]);
  return <div ref={host} />;
}
function WatchesContent({ item }: { item: Extract<Item, { kind: "watches" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => { if (host.current) return watchesView(host.current, item.payload); }, [item.id]);
  return <div ref={host} />;
}

function CodeAskContent({ item }: { item: Extract<Item, { kind: "code_ask" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let closed = false, remove: (() => void) | undefined;
    void import("../../shared/items/code-ask").then(m => { if (!closed && host.current) remove = m.codeAskView(host.current, item.payload, item.id); });
    return () => { closed = true; remove?.(); };
  }, [item.id]);
  return <div ref={host} />;
}
function EngineApprovalContent({ item }: { item: Extract<Item, { kind: "engine_approval" }> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let closed = false, remove: (() => void) | undefined;
    void import("../../shared/items/engine-approval").then(m => { if (!closed && host.current) remove = m.engineApprovalView(host.current, item.payload, item.id); });
    return () => { closed = true; remove?.(); };
  }, [item.id]);
  return <div ref={host} />;
}
