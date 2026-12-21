import "../brand/browser";
import "./team.css";
import type { Bot, Row, Live, SafetyLevel } from "../../../../src/hq/contract";
import type { Item, Approval, ClientMessage, Settings } from "../../../../src/shared/protocol";
import type { Gateway } from "../gateway";
import type { Animator } from "../pebble/pebble";
import type { Voice } from "../voice";
import { esc } from "../items/describe";
import { dress, face, isPebble, pairOf } from "./character";
import { link3d } from "../pebble3d/link";
import { thoughtBubble, tinyBubble } from "./bubble";
import { workKind } from "../../../../src/shared/faces/work-kind";
import { createLayers } from "./layers";
import { createMade } from "./made";
import type { phoneLooks } from "./looks";
import { elapsed, stepCount, stepJob, stepSummary } from "./progress";
import { phoneWelcome } from "./onboarding";
import { setOut } from "./words";
import { TYPED_MAX, TYPED_TOO_LONG, type TypedResult } from "../../../../src/shared/typed";
import { createPhoneAccess } from "./access";
import { createNeedsLayer } from "./needs";
import type { Shots } from "../../phone/photos";

type TeamBot = Omit<Bot, "box">;
type Safety = { level: SafetyLevel; until?: string | null; pinSet?: boolean };
type State = { on: boolean; bots: TeamBot[]; live: Live[]; safety: Safety; guard: "up" | "down"; update?: { available: boolean; checked_at: string | null }; access?: unknown; needs?: unknown };
type Hooks = { gateway: Gateway; animator: Animator; voice: Voice;
  /** Open a thing in the phone's viewer, or a set of them to swipe through (at: which page to start on). */
  open: (item: Item | Item[], at?: number) => void; approvals: Map<string, Approval>; line: (text: string) => void; say: (text: string) => void; fixtures: boolean;
  /** Send what was typed in the conversation, the same way the older typing field does (photos waiting go with it). */
  typed: (text: string, requestId: string) => Promise<TypedResult>;
  /** The phone's photo picker, and the photos waiting in the message box (loaded just after the app starts). */
  photos: { pick: () => void; get: () => Shots | undefined };
  /** The phone's settings as last heard from the PC, and saving a change to them; "phone-settings-changed" says they moved. */
  settings: { get: () => Settings; save: (patch: Settings) => Promise<boolean> } };
type Work = { id: string; bot: string; title: string; since: string; doing?: string | null; steps?: number; observed?: boolean };
type Fixture = typeof import("./fixtures");
const shield = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M12 3 20 6v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8 12 3 3 5-6"/></svg>`;
const menuIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 7.5h14M5 12h14M5 16.5h14"/></svg>`;
const chatIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 5.5h14a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 1 19 17h-6.2L8.5 20.5V17H5a1.5 1.5 0 0 1-1.5-1.5V7A1.5 1.5 0 0 1 5 5.5z"/></svg>`;
const cameraIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5A1.5 1.5 0 0 1 5 7h2.6l1.5-2h5.8l1.5 2H19a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/><circle cx="12" cy="12.8" r="3.4"/></svg>`;
const plusIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>`;
const madeIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="7.5" width="13" height="13" rx="2.5"/><path d="M7.5 4h10A3 3 0 0 1 20.5 7v10"/></svg>`;
const chevron = `<svg class="team-pick-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg>`;
const downIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;
const pageIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20z"/><path d="M14 3.5v4h4M9 12h6M9 15.5h6"/></svg>`;
const okIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 20 6v6c0 5-8 9-8 9s-8-4-8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg>`;
const sendIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>`;


/** "Today 4:41 pm", "Yesterday 9:02 am", "Mon 1 Dec, 4:41 pm": shown in a conversation where there was a gap. */
export function dayAndTime(at: number, now = Date.now()): string {
  const d = new Date(at), time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86_400_000);
  return days === 0 ? `Today ${time}` : days === 1 ? `Yesterday ${time}` : `${d.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" })}, ${time}`;
}

const rank = { open: 0, paused: 1, walled: 2, killed: 3 };
const micIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M6 11v1a6 6 0 0 0 12 0v-1M12 18v3M9 21h6"/></svg>`;
const stopIcon = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`;
const levelText = { open: "On", paused: "Paused · All bots are paused", walled: "Walled off · Computers and tools are off", killed: "Killed · The bots' space is stopped" };

export function createTeamPhone(h: Hooks) {
  const app = document.getElementById("app")!;
  const wear = dress(h.animator);
  const bubble = thoughtBubble(h.animator);
  const root = document.createElement("div"); root.className = "team";
  root.innerHTML = `<header class="team-top"><nav aria-label="Your team"></nav><button class="team-made" type="button">${madeIcon}<span>Made</span></button><button class="team-more" aria-label="More">${menuIcon}</button><button class="team-shield" aria-label="Safety switch">${shield}</button></header><div class="team-menu-shade" hidden></div><div class="team-menu" id="team-menu" role="menu" aria-label="Your team" hidden></div><button class="team-band" hidden></button><div class="team-home" hidden><button class="team-chat team-conversation" aria-label="Conversation">${chatIcon}<span></span><i hidden></i></button></div><div class="team-who" hidden><b></b><button type="button" hidden></button></div><div class="team-work" hidden></div><div class="team-shade" hidden></div><section class="team-panel" role="dialog" aria-modal="true" hidden tabindex="-1"><header><h2></h2><button class="team-close" aria-label="Close team panel">×</button></header><div class="team-body"></div></section>`;
  app.append(root);
  const homeMic = document.createElement("button"); homeMic.className = "team-home-dictate"; homeMic.type = "button"; homeMic.hidden = true; homeMic.setAttribute("aria-label", "Speak a message"); homeMic.innerHTML = micIcon;
  root.querySelector(".team-home")!.append(homeMic);
  if (!h.fixtures) void fetch("/api/hq/onboarding").then(r => r.ok ? r.json() : null).then(value => {
    if (value?.welcome && !value.welcome.opened) {
      const screen = phoneWelcome(); app.append(screen);
      const teamNav = root.querySelector<HTMLElement>("nav")!; teamNav.inert = true;
      const retry = () => { if (!document.hidden) void fetch("/api/hq/onboarding").then(r => r.ok ? r.json() : null).then(next => { if (next?.welcome?.opened) { screen.remove(); teamNav.inert = false; document.removeEventListener("visibilitychange", retry); } }).catch(() => {}); };
      document.addEventListener("visibilitychange", retry);
    }
  }).catch(() => {});
  const find = <T extends HTMLElement = HTMLElement>(s: string) => (root.querySelector<T>(s) ?? app.querySelector<T>(s))!;
  document.getElementById("sub")!.after(find(".team-who"), find(".team-work"));
  // What was last read in each bot's conversation, so the home screen can say when there is something new to read.
  const READ = "tavi-read";
  const read: Record<string, string> = (() => { try { return JSON.parse(localStorage.getItem(READ) ?? "{}") as Record<string, string>; } catch { return {}; } })();
  const newest = (id: string) => { const row = [...(rows.get(id) ?? [])].reverse().find(r => r.body.kind === "message" && r.body.from === "bot" && !r.body.streaming); return row ? `${row.generation}:${row.seq}` : ""; };
  const markRead = (id: string) => { const at = newest(id); if (read[id] === at) return; read[id] = at; try { localStorage.setItem(READ, JSON.stringify(read)); } catch { /* private window: it still works until the app closes */ } };
  const unread = (id: string) => { const at = newest(id); return !!at && read[id] !== undefined && read[id] !== at; };
  const panel = find(".team-panel"), body = find(".team-body"), shade = find(".team-shade");
  let bots: TeamBot[] = [], lives: Live[] = [], selected = "", safety: Safety = { level: "walled" }, guard = "up", newer = false;
  /** The "needs you" layer steps aside while the PIN sheet is open for an ask (set once the layer is made, below). */
  let needsRedraw = () => {};
  let fixture: Fixture | undefined, screenClose: (() => void) | undefined, pictureTimer: ReturnType<typeof setInterval> | undefined;
  let mode = "", focusBack: HTMLElement | null = null, rowsRequest = 0, safetyRequest = 0, joined = false;
  let visibleRows = 50, historyLoaded = false, following = true, roomMembers: string[] = [];
  // The 3D Pebble, when the chosen bot's look is a pebble and the screen can draw it. It is fetched late, takes over
  // from the flat one in the same place, and has its own thought bubble; everything else here is the same either way.
  // It is not drawn while anything is over the stage: the conversation, any sheet of the team's, settings, the welcome.
  const sheets = [...document.querySelectorAll(".quick")];
  const pebble3d = link3d({ animator: h.animator, app, busy: () => h.voice.on, clear: () => find(".team-top").getBoundingClientRect().bottom, covered: () => !panel.hidden || sheets.some(s => s.classList.contains("open")) || !!app.querySelector(":scope > .team-first-conversation"), changed: () => { if (bots.length) updateLive(false); } });
  const sheetWatch = new MutationObserver(() => pebble3d.sync());
  for (const sheet of sheets) sheetWatch.observe(sheet, { attributes: true, attributeFilter: ["class"] });
  let lastBusy = 0;
  const rows = new Map<string, Row[]>(), generations = new Map<string, number>(), work = new Map<string, Work>();
  const engines = new Map<string, { status?: string; why?: string }>();
  const engineNotices = new Map<string, string>();
  const firstSeen = new Map<string, string>();
  const chips = new Map<string, Row[]>();
  const path = (id: string) => `/api/hq/bots/${encodeURIComponent(id)}`;
  const bot = () => bots.find(b => b.id === selected);
  const send = (message: Record<string, unknown>) => h.gateway.send(message as ClientMessage);
  /** Approvals answered from here. Their buttons stay off while the answer is worked on (a job card's trials take
   *  minutes): the conversation is drawn again often, and a second tap could start the work a second time. */
  const answered = new Set<string>();
  const error = (text: string) => { let p = body.querySelector<HTMLElement>(".team-error"); if (!p) { p = document.createElement("p"); p.className = "team-error"; p.role = "alert"; body.prepend(p); } p.textContent = text; };
  async function request(url: string, data?: unknown, method = "POST") {
    let response: Response;
    try { response = await fetch(url, { ...(data === undefined ? {} : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) }), signal: AbortSignal.timeout(10_000) }); }
    catch { throw new Error("Couldn't reach the PC. Check it is on and try again."); }
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error || value.warning || "That didn't go through. Please try again."), { status: response.status, guard: value.guard });
    return value;
  }
  let dictationReady = false, dictationLive = false, dictateAbort: AbortController | undefined, dictateRun: ReturnType<typeof import("../dictate").dictate> | undefined;
  function endDictation() {
    dictateAbort?.abort(); dictateAbort = undefined; dictateRun = undefined;
    const button = panel.querySelector<HTMLButtonElement>(".team-dictate");
    if (button) { button.disabled = false; button.dataset.state = "idle"; button.innerHTML = micIcon; button.setAttribute("aria-label", "Speak a message"); }
    const input = panel.querySelector<HTMLTextAreaElement>(".team-compose textarea"); if (input) input.placeholder = `Message ${bot()?.name ?? "the bot"}`;
  }
  function paintDictation() {
    const available = dictationReady && !h.voice.on;
    homeMic.hidden = !available; root.classList.toggle("team-has-dictation", available);
    const button = panel.querySelector<HTMLButtonElement>(".team-dictate"); if (button) button.hidden = !available;
  }
  void fetch("/api/hq/dictation").then(r => r.ok ? r.json() : null).then(value => { dictationReady = value?.ready === true; dictationLive = value?.live === true; paintDictation(); }).catch(() => {});
  function cleanup() { endDictation(); screenClose?.(); screenClose = undefined; clearInterval(pictureTimer); pictureTimer = undefined; }
  /** The message box goes; photos waiting in it go back to the older typing field and wait there, hidden, as before. */
  function dropCompose() { const shots = document.getElementById("shots"), typer = document.getElementById("typer"); if (shots && typer && shots.parentElement !== typer) typer.prepend(shots); panel.querySelector(".team-compose")?.remove(); }
  function close() { cleanup(); if (mode === "room") { void audio.then(a => a.hush()); h.voice.muteVoice(false); } mode = ""; dropCompose(); panel.querySelector(".team-figures")?.remove(); panel.querySelector(".team-fresh")?.remove(); panel.querySelector(".team-head-face")?.remove(); find(".team-close").textContent = "×"; body.onscroll = null; panel.hidden = shade.hidden = true; panel.classList.remove("team-full"); app.classList.remove("team-sheet"); focusBack?.focus({ preventScroll: true }); pebble3d.sync(); needsRedraw(); }
  function show(title: string, nextMode: string) {
    cleanup(); dropCompose(); panel.querySelector(".team-figures")?.remove(); panel.querySelector(".team-fresh")?.remove(); panel.querySelector(".team-head-face")?.remove(); find(".team-close").textContent = "×"; body.onscroll = null;
    const fromMenu = !menu.hidden; closeMenu(false);
    if (panel.hidden) focusBack = fromMenu ? nav().querySelector<HTMLElement>(".team-pick") : document.activeElement as HTMLElement;
    if (mode === "room" && nextMode !== "room") { void audio.then(a => a.hush()); h.voice.muteVoice(false); }
    app.classList.add("team-sheet");
    mode = nextMode; panel.hidden = shade.hidden = false; panel.classList.toggle("team-full", mode === "screen"); needsRedraw();
    panel.setAttribute("aria-modal", String(!h.voice.on));
    panel.dataset.layer = nextMode;
    find("h2").textContent = title; body.replaceChildren(); panel.focus({ preventScroll: true });
    pebble3d.sync();
  }
  find(".team-close").onclick = close; shade.onclick = close;
  /* A finger on a sheet, or its words still gliding after the finger lifts: nothing moves the words or the sheet under
     him. On his iPhone a drag up the conversation with the keyboard up stuttered and sprang back: while he drags, iOS
     reports small changes of the visible area, and each one re-laid the sheet, set the caret again (which has iOS
     scroll to show it) and pinned the words to the newest while he was still within 48 px of them; a reply arriving
     redrew them at the bottom too. Now what changes meanwhile (the visible area, new rows, the page's own scroll) is
     applied once, when the words come to rest. A drag toward older words stops following the newest at once. */
  let touching = false, touchY = 0, dragged = false, gliding: ReturnType<typeof setTimeout> | 0 = 0, fitLater = false, renderLater = false;
  let stale: ReturnType<typeof setTimeout> | undefined;
  const still = () => !touching && !gliding;
  function settle() {
    gliding = 0;
    if (touching) return;
    if (fitLater) { fitLater = false; fit(); }
    if (renderLater) { renderLater = false; if (mode === "conversation") renderRows(); }
  }
  const glide = () => { clearTimeout(gliding); gliding = setTimeout(settle, 180); };
  // (a touch whose end never comes, or a finger resting still for seconds, does not hold everything back for good)
  const hold = () => { clearTimeout(stale); stale = setTimeout(() => { touching = false; settle(); }, 5000); };
  panel.addEventListener("touchstart", e => { touching = true; dragged = false; touchY = e.touches?.[0]?.clientY ?? 0; clearTimeout(gliding); gliding = 0; hold(); }, { passive: true });
  panel.addEventListener("touchmove", e => {
    const y = e.touches?.[0]?.clientY ?? touchY;
    if (Math.abs(y - touchY) > 6) dragged = true;
    if (y - touchY > 6 && mode === "conversation") following = false;
    hold();
  }, { passive: true });
  const lifted = (e: TouchEvent) => { touching = (e.touches?.length ?? 0) > 0; if (touching) return; clearTimeout(stale); if (dragged) glide(); else settle(); };
  panel.addEventListener("touchend", lifted, { passive: true }); panel.addEventListener("touchcancel", lifted, { passive: true });
  // The words keep their place when the room they have changes (the keyboard coming up or going, the box growing): the
  // distance to the newest words stays the same, so at the newest words he stays there, and reading further back the
  // line nearest the box stays where it was. Never while his finger is on them.
  // (measured before the box changes: the browser has already clamped the scroll by the time it says the box changed)
  let bodyHeight = 0, fromEnd = 0;
  const measure = () => { fromEnd = Math.max(0, body.scrollHeight - body.scrollTop - body.clientHeight); };
  new ResizeObserver(() => {
    const height = body.clientHeight;
    if (mode === "conversation" && bodyHeight && height !== bodyHeight && still()) body.scrollTop = body.scrollHeight - height - fromEnd;
    bodyHeight = height; measure();
  }).observe(body);
  body.addEventListener("toggle", measure, true); // a reply's steps opened or closed
  /* The keyboard. The sheets sit in the part of the screen the keyboard leaves: the conversation is sized to the visible
     part itself (its height, and its top when iOS has moved it down), so the typing box is simply its last row, flush
     on the keyboard; other sheets are lifted by what the keyboard covers. While the keyboard is up the home indicator's
     inset is not added under the box. iOS also scrolls the page itself to show a focused box (opened from the home
     screen the page is a little taller than the screen), and a scrolled page draws the caret away from its box: the
     page is pulled back to the top whenever that happens, once no finger is on the words. Everything is measured in the layout viewport's own figures
     (the app's height, the visible part's height and top), never window.innerHeight, whose meaning differs by phone.
     Android Chrome, where the page itself shrinks for the keyboard, needs nothing: the visible part is the whole app. */
  const inset = document.createElement("i"); inset.className = "team-inset"; inset.setAttribute("aria-hidden", "true"); root.append(inset);
  let fitFrame = 0, fitted = "";
  const fit = () => { fitFrame ||= requestAnimationFrame(fitNow); };
  function fitNow() {
    fitFrame = 0;
    if (!still()) { fitLater = true; return; } // (applied when the words come to rest)
    if (scrollY || document.scrollingElement?.scrollTop) scrollTo(0, 0);
    const view = visualViewport, height = app.clientHeight;
    const real = !!view && Math.abs(view.scale - 1) < 0.01; // a pinch-zoomed view is not the keyboard
    const top = real ? Math.round(Math.min(height, Math.max(0, view.offsetTop))) : 0;
    const bottom = real ? Math.round(Math.min(height, Math.max(top, view.offsetTop + view.height))) : height;
    const lift = Math.round(height - bottom), moved = top >= 1 || lift >= 1, keyboard = lift > 60;
    // Written only when a whole pixel changes, so the sheet is not re-laid for nothing.
    const key = `${moved ? `${top}:${bottom - top}` : ""}:${lift}`;
    if (key !== fitted) {
      fitted = key;
      if (moved) { app.style.setProperty("--team-vv-top", `${top}px`); app.style.setProperty("--team-vv-h", `${bottom - top}px`); }
      else { app.style.removeProperty("--team-vv-top"); app.style.removeProperty("--team-vv-h"); }
      app.style.setProperty("--team-lift", `${moved ? lift : 0}px`);
    }
    const opened = keyboard && !app.classList.contains("team-keyboard");
    app.classList.toggle("team-keyboard", keyboard);
    if (opened) recaret();
    figures(top, bottom, lift);
  }
  /** iOS can leave the caret where the box was before it moved; setting the selection again has it drawn afresh. Only
   *  as the keyboard comes up: setting it has iOS scroll to show the caret, which fought a drag when it ran on every
   *  change of the visible area. */
  function recaret() {
    const field = document.activeElement;
    if (!(field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) || !panel.contains(field)) return;
    requestAnimationFrame(() => { try { const { selectionStart: from, selectionEnd: to, selectionDirection: way } = field; if (from !== null && to !== null) field.setSelectionRange(from, to, way ?? undefined); } catch { /* a field without a caret */ } });
  }
  /** A line of figures on the conversation for checking the fit on a real phone. Switched on from the PC with the
   *  setting ui.debug.keyboard; never shown otherwise. */
  function figures(top: number, bottom: number, lift: number) {
    let line = panel.querySelector<HTMLElement>(".team-figures");
    if (mode !== "conversation" || h.settings.get()["ui.debug.keyboard"] !== true) { line?.remove(); return; }
    if (!line) { line = document.createElement("p"); line.className = "team-figures"; line.setAttribute("aria-hidden", "true"); panel.append(line); }
    const view = visualViewport, box = panel.querySelector(".team-compose")?.getBoundingClientRect().bottom ?? 0, n = (v: number) => Math.round(v);
    // inner height · app height · visible height@top · page scroll · lift · home indicator inset · box bottom/visible bottom
    line.textContent = `ih ${n(innerHeight)} app ${n(app.clientHeight)} vv ${n(view?.height ?? 0)}@${n(view?.offsetTop ?? 0)} sy ${n(scrollY)} lift ${lift} sab ${inset.offsetHeight} box ${n(box)}/${n(bottom)}${top ? ` top ${n(top)}` : ""}`;
  }
  visualViewport?.addEventListener("resize", fit); visualViewport?.addEventListener("scroll", fit);
  addEventListener("scroll", fit, { passive: true }); addEventListener("orientationchange", fit);
  document.addEventListener("focusin", fit); document.addEventListener("focusout", fit);
  document.addEventListener("phone-settings-changed", fit);
  new ResizeObserver(fit).observe(app);
  const trap = (e: KeyboardEvent) => {
    if (panel.hidden) return;
    if (e.key === "Escape") return close();
    if (e.key !== "Tab") return;
    const targets = [...panel.querySelectorAll<HTMLElement>("button:not(:disabled),input,textarea,summary,[tabindex='0']")].filter(el => el.getClientRects().length);
    if (h.voice.on) targets.push(...document.querySelectorAll<HTMLElement>(".callbar button:not(:disabled):not([hidden])"));
    const first = targets[0], last = targets.at(-1);
    if (e.shiftKey && (document.activeElement === first || document.activeElement === panel)) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  };
  panel.addEventListener("keydown", trap);
  document.querySelector(".callbar")?.addEventListener("keydown", event => trap(event as KeyboardEvent));
  document.addEventListener("call-presence", () => { panel.setAttribute("aria-modal", String(!h.voice.on)); if (h.voice.on) endDictation(); paintDictation(); });
  function paintSafety() {
    const band = find<HTMLButtonElement>(".team-band");
    band.hidden = safety.level === "open" && guard === "up";
    band.dataset.level = safety.level;
    band.textContent = guard === "down" ? "Safety guard is down · Tap for help" : levelText[safety.level] + (safety.until ? ` · Until ${new Date(safety.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : "");
    app.classList.toggle("team-stopped", !band.hidden);
    find(".team-shield").setAttribute("aria-label", `Safety switch: ${guard === "down" ? "Guard down" : levelText[safety.level].split(" · ")[0]}`);
    if (guard === "down" || safety.level !== "open") {
      screenClose?.(); screenClose = undefined; h.voice.end();
      const status = body.querySelector<HTMLElement>(".team-screen-status");
      if (status) status.textContent = "The computer is stopped by the safety switch.";
    }
    updateLive(false);
  }
  function acceptSafety(value: Safety | { safety?: Safety; guard?: string; level?: SafetyLevel }) {
    if ("guard" in value && value.guard) guard = value.guard;
    const next = "safety" in value ? value.safety : "level" in value && value.level ? value as Safety : undefined;
    if (next) safety = next;
    paintSafety();
  }
  async function setSafety(level: SafetyLevel, extra: { minutes?: number; pin?: string } = {}) {
    const order = ++safetyRequest;
    try {
      if (fixture && level === "open" && extra.pin !== "2468") throw new Error("That PIN wasn't accepted. Try again.");
      const result = fixture ? { safety: { level, until: extra.minutes ? new Date(Date.now() + extra.minutes * 60_000).toISOString() : null, pinSet: true } } : await request("/api/hq/safety", { level, ...extra });
      if (order !== safetyRequest) return;
      acceptSafety(result);
      if (result.guard === "down" || result.ok === false) { guard = "down"; paintSafety(); safetyPanel(); return; }
      safetyPanel(level !== "open");
    } catch (e) { if (order === safetyRequest) { if ((e as { guard?: string }).guard === "down") { guard = "down"; paintSafety(); safetyPanel(); } else error((e as Error).message); } }
  }
  function safetyPanel(timer = false) {
    show("Safety switch", "safety");
    body.innerHTML = `${guard === "down" ? `<p class="team-warning">The safety guard isn't answering. Tavi can stop work on this side, but the bots' space may still be running. On the PC, run <code>npm run guard -- kill</code> to stop it.</p>` : `<p class="team-muted">${esc(levelText[safety.level])}</p>`}<div class="team-safety-choices">${([['paused','Pause','Freeze every bot where it is.'],['walled','Wall off','Turn off computers and tools.'],['killed','Kill','Stop the whole bots’ space.']] as const).map(([level,title,words]) => `<button data-level="${level}"><b>${title}</b><span>${words}</span></button>`).join("")}</div>${safety.level !== "open" ? `<button class="team-primary" data-on>Switch back on</button>` : ""}${timer ? `<p>How long?</p><div class="team-timers"><button data-minutes="15">15 min</button><button data-minutes="30">30 min</button><button data-minutes="60">1 hour</button></div><p class="team-muted">Without a timer, it stays off until you switch it back on.</p>` : ""}`
      // Access to his PC (access.ts): opened only with his PIN, only while everything is on.
      + `<div class="team-access-entry">${safety.level === "open" && guard === "up" ? `<button type="button" data-access><b>Open access to your PC</b><span>Let one bot use your whole PC for a set time.</span></button>` : ""}<button type="button" data-access-record>What bots did on your PC</button></div>`;
    body.querySelector<HTMLButtonElement>("[data-access]")?.addEventListener("click", () => void access.sheet());
    body.querySelector<HTMLButtonElement>("[data-access-record]")!.onclick = () => void access.record("recent");
    body.querySelectorAll<HTMLButtonElement>("[data-level]").forEach(b => b.onclick = () => {
      const level = b.dataset.level as SafetyLevel;
      if (rank[level] < rank[safety.level]) return pinPanel(level);
      void setSafety(level);
    });
    body.querySelectorAll<HTMLButtonElement>("[data-minutes]").forEach(b => b.onclick = () => void setSafety(safety.level, { minutes: Number(b.dataset.minutes) }));
    body.querySelector<HTMLButtonElement>("[data-on]")?.addEventListener("click", () => pinPanel("open"));
  }
  function pinPanel(level: SafetyLevel) {
    show("Enter your PIN", "pin");
    body.innerHTML = `<p>Your PIN is needed to turn things back on.</p><form class="team-pin"><label for="team-pin">PIN</label><input id="team-pin" type="password" inputmode="numeric" autocomplete="off" maxlength="64" required><button class="team-primary">Continue</button></form>`;
    body.querySelector("form")!.onsubmit = e => { e.preventDefault(); const input = body.querySelector("input")!; const pin = input.value; input.value = ""; void setSafety(level, { pin }); };
    body.querySelector("input")!.focus();
  }
  find(".team-shield").onclick = () => safetyPanel(); find(".team-band").onclick = () => safetyPanel();
  const access = createPhoneAccess(root, app, { show, close, body, error, request, name: id => bots.find(b => b.id === id)?.name ?? "A bot", mode: () => mode, talking: () => selected,
    changed: () => { if (mode === "conversation") renderRows(); } });
  // "Needs you" (needs.ts): what waits for his tap from any bot, over everything, answered by the cards' own routes.
  const needs = createNeedsLayer(app, { face: id => { const b = bots.find(x => x.id === id); return b ? face(b.look) : ""; }, send, request,
    openCard: (ref, kind) => void openCard(ref, kind), openAsk: () => access.openAsk(), decline: () => access.decline(), access: value => access.accept(value),
    decided: id => { answered.add(id); if (mode === "conversation") renderRows(); }, sheetOpen: () => mode === "access", error: text => { if (!mode) show("A message", "feedback"); error(text); } });
  needsRedraw = () => needs.redraw();
  /* Who he is talking to: one face at the top with its name; a tap drops a small menu of the team (a long press on a
     row, or the menu key, opens that bot's card). With one bot there is no menu: a tap opens its card. */
  const menu = find(".team-menu"), menuShade = find(".team-menu-shade");
  /** A long press opens the bot's card; a tap does what it says. The menu row under the finger is gone by the time it
   *  lifts, so the click that follows the press is swallowed: it would otherwise land on the dimmed screen and close
   *  the card just opened. */
  function pressable(button: HTMLElement, tap: () => void, long: () => void) {
    let timer: ReturnType<typeof setTimeout> | undefined, held = false;
    const cancel = () => clearTimeout(timer);
    const hold = () => { held = true; swallowClick(); long(); };
    button.onpointerdown = () => { held = false; timer = setTimeout(hold, 500); };
    button.onpointerup = cancel; button.onpointercancel = cancel; button.onpointerleave = cancel;
    button.onclick = () => { if (!held) tap(); held = false; };
    button.oncontextmenu = e => { e.preventDefault(); cancel(); if (!held) hold(); };
  }
  function swallowClick() {
    const stop = (e: Event) => { e.stopPropagation(); e.preventDefault(); removeEventListener("click", stop, true); };
    const done = () => { removeEventListener("pointerup", done, true); removeEventListener("pointercancel", done, true); setTimeout(() => removeEventListener("click", stop, true), 400); };
    addEventListener("click", stop, true); addEventListener("pointerup", done, true); addEventListener("pointercancel", done, true);
  }
  function paintTeam() {
    const nav = find("nav"), current = bot(), many = bots.length > 1;
    nav.hidden = !current;
    if (!current) { nav.replaceChildren(); closeMenu(false); find(".team-home").hidden = true; return; }
    nav.innerHTML = `<button class="team-pick" type="button" ${many ? 'aria-haspopup="menu" aria-controls="team-menu"' : ""} aria-expanded="${!menu.hidden}" aria-label="${esc(current.name)}"><span class="team-pick-face" aria-hidden="true">${face(current.look)}</span><span class="team-pick-name">${esc(current.name)}</span>${many ? chevron : ""}<i class="team-pick-mark" aria-hidden="true" hidden></i></button>`;
    const pick = nav.querySelector<HTMLButtonElement>("button")!;
    if (!many) pick.removeAttribute("aria-expanded");
    pressable(pick, () => many ? (menu.hidden ? openMenu() : closeMenu()) : botCard(current.id), () => botCard(current.id));
    pick.onkeydown = e => { if (many && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); openMenu(e.key === "ArrowUp" ? "last" : "checked"); } };
    menu.innerHTML = `<div class="team-menu-bots" role="group" aria-label="Who to talk to">${bots.map(b => `<button class="team-face" type="button" role="menuitemradio" tabindex="-1" data-bot="${esc(b.id)}" aria-checked="${b.id === selected}" aria-label="Talk to ${esc(b.name)}"><span class="team-row-face" aria-hidden="true">${face(b.look)}</span><span class="team-row-words"><b>${esc(b.name)}</b><small data-role="${esc(b.role)}">${esc(b.role)}</small></span>${tinyBubble}<i class="team-row-dot" aria-hidden="true"></i></button>`).join("")}</div>`
      + `<div class="team-theme" role="group" aria-label="Light or dark">${themes.map(([value, words]) => `<button type="button" role="menuitemradio" tabindex="-1" data-theme-choice="${value}" aria-checked="false">${words}</button>`).join("")}</div>`;
    // (the card's sheet closes the menu itself, and gives focus back to the face when it closes)
    menu.querySelectorAll<HTMLButtonElement>("[data-bot]").forEach(row => pressable(row, () => { choose(row.dataset.bot!); closeMenu(); }, () => botCard(row.dataset.bot!)));
    menu.querySelectorAll<HTMLButtonElement>("[data-theme-choice]").forEach(choice => choice.onclick = () => void setTheme(choice.dataset.themeChoice!));
    paintTheme();
    find(".team-home").hidden = false;
    markTeam();
  }
  function menuItems() { return [...menu.querySelectorAll<HTMLElement>("[role^=menuitem]")].filter(el => !(el as HTMLButtonElement).disabled); }
  function openMenu(at: "checked" | "last" = "checked") {
    if (bots.length < 2) return;
    menu.hidden = menuShade.hidden = false;
    nav().querySelector(".team-pick")?.setAttribute("aria-expanded", "true");
    markTeam();
    // A role line shows only when it fits on one line beside the name (what a bot is doing always shows).
    menu.querySelectorAll<HTMLElement>("small[data-role]").forEach(el => { if (el.dataset.state) return; el.hidden = false; if (el.scrollWidth > el.clientWidth + 1) el.hidden = true; });
    const items = menuItems();
    (at === "last" ? items.at(-1) : menu.querySelector<HTMLElement>('[data-bot][aria-checked="true"]') ?? items[0])?.focus({ preventScroll: true });
  }
  /* Light or dark, at the foot of the menu: the same setting as the desktop's (ui.theme), shown at once and kept on the
     PC, so it is the same next time the app opens. If the PC can't keep it, it goes back to what it was. */
  const themes = [["system", "Auto"], ["light", "Light"], ["dark", "Dark"]] as const;
  const theme = () => { const value = String(h.settings.get()["ui.theme"] ?? "system"); return themes.some(([v]) => v === value) ? value : "system"; };
  function paintTheme(value = theme()) {
    menu.querySelectorAll<HTMLElement>("[data-theme-choice]").forEach(el => el.setAttribute("aria-checked", String(el.dataset.themeChoice === value)));
  }
  const showTheme = (value: string) => { if (value === "light" || value === "dark") document.documentElement.dataset.theme = value; else delete document.documentElement.dataset.theme; };
  async function setTheme(value: string) {
    const was = theme(); if (value === was) return;
    paintTheme(value); showTheme(value);
    if (!await h.settings.save({ "ui.theme": value })) { paintTheme(was); showTheme(was); }
  }
  document.addEventListener("phone-settings-changed", () => paintTheme());
  function closeMenu(focus = true) {
    if (menu.hidden) return;
    menu.hidden = menuShade.hidden = true;
    const pick = nav().querySelector<HTMLElement>(".team-pick"); pick?.setAttribute("aria-expanded", "false");
    if (focus) pick?.focus({ preventScroll: true });
  }
  const nav = () => find("nav");
  // Closed by the click, not the touch: the shade is still there to take it, so what lies under it is not tapped too.
  menuShade.onclick = () => closeMenu();
  menu.onkeydown = e => {
    const items = menuItems(), at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    else if (e.key === "Tab") closeMenu(false);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus(); }
    else if (e.key === "Home" || e.key === "End") { e.preventDefault(); (e.key === "Home" ? items[0] : items.at(-1))?.focus(); }
    else if ((e.key === "F10" && e.shiftKey) || e.key === "ContextMenu") { const id = (document.activeElement as HTMLElement)?.dataset.bot; if (id) { e.preventDefault(); botCard(id); } }
  };
  /** What the row of faces used to tell at a glance: a bot at work, one that needs his OK, one with words he hasn't read.
   *  On each bot's row in the menu, and a small mark on the face at the top when another bot has something for him. */
  function markTeam() {
    const stopped = safety.level !== "open" || guard === "down";
    let waiting = "";
    for (const b of bots) {
      const live = lives.find(l => l.bot === b.id), needs = attention(b.id), fresh = unread(b.id);
      const busy = !stopped && !needs && (live?.state === "thinking" || live?.state === "working" || !!live?.work?.some(w => w.state !== "queued"));
      if (b.id !== selected && (needs || fresh)) waiting ||= b.name;
      const row = menu.querySelector<HTMLElement>(`[data-bot="${CSS.escape(b.id)}"]`); if (!row) continue;
      row.dataset.busy = String(busy); row.dataset.needs = String(needs); row.dataset.unread = String(fresh && !needs);
      const line = row.querySelector<HTMLElement>("small")!, word = needs ? "Needs your OK" : busy ? "Working" : fresh ? "New reply" : "";
      if (word) { line.hidden = false; if (line.textContent !== word) line.textContent = word; } else if (line.textContent !== line.dataset.role) line.textContent = line.dataset.role!;
      line.dataset.state = word ? word.toLowerCase().replaceAll(" ", "-") : "";
      const said = [...new Set([word, fresh && !needs ? "New reply" : ""])].filter(Boolean).join(". ");
      if (said) row.setAttribute("aria-description", said); else row.removeAttribute("aria-description");
    }
    const pick = nav().querySelector<HTMLElement>(".team-pick"), current = bot();
    if (!pick || !current) return;
    pick.querySelector<HTMLElement>(".team-pick-mark")!.hidden = !waiting;
    pick.setAttribute("aria-label", bots.length > 1 ? `${current.name}. Choose who to talk to` : `${current.name}. About this bot`);
    if (waiting) pick.setAttribute("aria-description", `${waiting} has something for you`); else pick.removeAttribute("aria-description");
  }
  function choose(id: string) {
    const next = bots.find(b => b.id === id); if (!next) { selected = ""; paintTeam(); return; }
    const switched = selected && selected !== id;
    selected = id; wear(next.look); pebble3d.look({ pebble: isPebble(next.look), base: pairOf(next.look)[0], tint: pairOf(next.look)[1] }); paintTeam();
    document.getElementById("charBtn")!.setAttribute("aria-label", `Talk to ${next.name}`);
    document.getElementById("stripTalk")!.setAttribute("aria-label", `Talk to ${next.name}`);
    (document.getElementById("typeIn") as HTMLInputElement).placeholder = `Message ${next.name}`;
    find(".team-who b").textContent = next.name;
    if (switched) {
      if (h.voice.on) { h.voice.end(); void h.voice.start(); }
    }
    caption();
    updateLive(); void loadRows(id);
    if (mode === "conversation") {
      if (switched) conversation();
      else {
        find("h2").textContent = next.name;
        find(".team-head-face").innerHTML = face(next.look);
        panel.querySelector<HTMLTextAreaElement>(".team-compose textarea")!.placeholder = `Message ${next.name}`;
        renderRows();
      }
    }
  }
  /** What he has just sent and the PC has not yet written back: shown at once, with its photos, so he sees it went. */
  const sending: { bot: string; text: string; at: number; requestId: string; pictures: string[] }[] = [];
  const LATE_MS = 8000;
  /** His newest message the PC has, for each bot: the bot has it from then until its reply comes, the turn fails or is
   *  stopped, or the bot is plainly idle. It never outlasts those (updateWorkTime lets go of it). */
  // (seq: his message's place in the conversation, once its row is here; only a reply after it ends the wait)
  const awaiting = new Map<string, { at: number; requestId: string; seq: number }>();
  function accepted(bot: string, requestId: string, seq = Infinity) {
    const was = awaiting.get(bot);
    if (was?.requestId === requestId) was.seq = Math.min(was.seq, seq); else awaiting.set(bot, { at: Date.now(), requestId, seq });
  }
  function merge(row: Row) {
    // his own words have arrived: the one waiting with the same words is the same message, and the PC has it
    if (row.body.kind === "message" && row.body.from === "owner") {
      const text = row.body.text.trim(), at = sending.findIndex(s => s.bot === row.bot && s.text === text);
      if (at >= 0) accepted(row.bot, sending.splice(at, 1)[0].requestId, row.seq);
      // photos still in the box that went with his words (on a call): his message shows them now
      if (row.body.photos?.length) h.photos.get()?.travelled(row.body.photos);
    }
    if (row.body.kind === "message" && row.body.from === "bot" && row.seq > (awaiting.get(row.bot)?.seq ?? Infinity)) awaiting.delete(row.bot);
    const generation = generations.get(row.bot) ?? 0;
    if (row.generation < generation) return;
    if (row.generation > generation) { rows.set(row.bot, []); generations.set(row.bot, row.generation); }
    const list = rows.get(row.bot) ?? [], old = list.findIndex(r => r.seq === row.seq);
    if (old >= 0 && list[old].rev >= row.rev) return;
    if (old >= 0) list[old] = row; else list.push(row);
    rows.set(row.bot, list.sort((a,b) => a.seq - b.seq));
  }
  async function loadRows(id: string) {
    const order = ++rowsRequest;
    try {
      const result = fixture ? { generation: 1, rows: fixture.rows.filter(r => r.bot === id) } : await request(`${path(id)}/rows`);
      if (order !== rowsRequest || id !== selected) return;
      if (result.generation < (generations.get(id) ?? 0)) return;
      if (result.generation > (generations.get(id) ?? 0)) { rows.set(id, []); generations.set(id, result.generation); }
      result.rows.forEach(merge); if (read[id] === undefined) markRead(id); caption(); updateLive();
      if (mode === "conversation") renderRows();
    } catch { if (mode === "conversation" && id === selected) error("Couldn't load the conversation. Close it and try again."); }
  }
  /** The other bots' conversations, quietly: enough to know which has words he hasn't read (the mark at the top). */
  function peek() {
    if (fixture) return;
    for (const b of bots) if (b.id !== selected) void request(`${path(b.id)}/rows`).then(result => {
      if (result.generation < (generations.get(b.id) ?? 0)) return;
      if (result.generation > (generations.get(b.id) ?? 0)) { rows.set(b.id, []); generations.set(b.id, result.generation); }
      result.rows.forEach(merge); if (read[b.id] === undefined) markRead(b.id); markTeam();
    }).catch(() => { /* the mark waits for the next look */ });
  }
  function conversation(typing = false) {
    show(bot()?.name ?? "Conversation", "conversation");
    visibleRows = 50; historyLoaded = false; following = true;
    const head = find(".team-panel > header");
    const who = document.createElement("span"); who.className = "team-head-face"; who.setAttribute("aria-hidden", "true"); who.innerHTML = bot() ? face(bot()!.look) : "";
    head.prepend(who);
    const again = document.createElement("button"); again.className = "team-fresh"; again.type = "button"; again.innerHTML = plusIcon; again.setAttribute("aria-label", "New conversation"); again.onclick = () => void fresh(selected);
    head.insertBefore(again, find(".team-close"));
    find(".team-close").innerHTML = downIcon;
    const footer = document.createElement("form"); footer.className = "team-compose";
    footer.innerHTML = `<button type="button" class="team-photo" aria-label="Send a photo">${cameraIcon}</button><textarea aria-label="Reply" rows="1" placeholder="Message ${esc(bot()?.name ?? "the bot")}" enterkeyhint="send" autocapitalize="sentences" autocomplete="off"></textarea><button class="team-send" aria-label="Send reply">${sendIcon}</button>`;
    panel.append(footer);
    // Photos waiting go inside the box, on a row of their own above the typing line, never over the words.
    const shots = document.getElementById("shots"); if (shots) footer.prepend(shots);
    const input = footer.querySelector("textarea")!;
    // The field grows with its words, to about five lines, then scrolls. Enter sends, as it did when it was one line.
    const grow = () => { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 132)}px`; };
    input.addEventListener("input", grow);
    input.onkeydown = e => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); footer.requestSubmit(); } };
    const microphone = document.createElement("button"); microphone.type = "button"; microphone.className = "team-dictate"; microphone.setAttribute("aria-label", "Speak a message"); microphone.innerHTML = micIcon;
    input.after(microphone); paintDictation();
    const placeholder = input.placeholder;
    microphone.onclick = () => {
      if (h.voice.on || !dictationReady) return;
      if (microphone.dataset.state === "recording") { dictateRun?.stop(); return; }
      endDictation(); const controller = new AbortController(); dictateAbort = controller;
      microphone.disabled = true;
      // Ask inside the tap, while the recorder code loads on its own.
      let stream: Promise<MediaStream>, acquired: MediaStream | undefined;
      try { stream = navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch { stream = Promise.reject(new Error()); }
      controller.signal.addEventListener("abort", () => acquired?.getTracks().forEach(track => track.stop()), { once: true });
      void stream.then(value => { acquired = value; if (controller.signal.aborted) value.getTracks().forEach(track => track.stop()); }, () => {});
      void Promise.all([import("../dictate"), stream]).then(([module, value]) => {
        if (controller.signal.aborted) { value.getTracks().forEach(track => track.stop()); return; }
        // Live words go in as he speaks (words-box.ts says where); the written-up words then take their place.
        const box = module.wordsBox();
        dictateRun = module.dictate(value, {
          state: (state, words) => { if (controller.signal.aborted) return; microphone.dataset.state = state; microphone.disabled = state === "working"; microphone.innerHTML = state === "recording" ? stopIcon : micIcon; microphone.setAttribute("aria-label", state === "recording" ? "Stop recording" : "Speak a message"); input.placeholder = words ?? placeholder; },
          ...(dictationLive ? { draft: (text: string) => {
            const focused = document.activeElement === input, next = box.draft(input.value, text, focused ? input.selectionEnd : null);
            if (!next) return;
            input.value = next.value; grow();
            if (focused && next.caret !== null) input.setSelectionRange(next.caret, next.caret);
          } } : {}),
          words: text => { const next = box.final(input.value, text); input.value = next.value; grow(); input.focus(); input.setSelectionRange(next.caret, next.caret); },
          error,
        }, controller.signal);
      }).catch(() => {
        void stream.then(value => value.getTracks().forEach(track => track.stop()), () => {});
        if (!controller.signal.aborted) { microphone.disabled = false; error("The microphone is switched off for this page."); }
      });
    };
    footer.querySelector<HTMLButtonElement>(".team-photo")!.onclick = () => h.photos.pick();
    let submitting = false;
    footer.onsubmit = async e => {
      e.preventDefault();
      if (submitting) return;
      // (photos can go on their own, with no words; one still on its way to the PC goes once it is there)
      const text = input.value.trim(), photos = h.photos.get(); if (!text && !photos?.ready) return;
      if (text.length > TYPED_MAX) return error(TYPED_TOO_LONG);
      following = true;
      if (fixture) api.previewTyped({ type: "typed", bot: selected, text, request_id: crypto.randomUUID() } as ClientMessage);
      else {
        const pending = { bot: selected, text, at: Date.now(), requestId: crypto.randomUUID(), pictures: photos?.waiting() ?? [] };
        sending.push(pending); submitting = true; renderRows(true);
        let result: TypedResult;
        try { result = await h.typed(text, pending.requestId); }
        catch { result = { sent: false, error: "Couldn't send that message. Your draft is still here." }; }
        finally { submitting = false; }
        if (!result.sent) { const at = sending.indexOf(pending); if (at >= 0) sending.splice(at, 1); }
        if (result.error) { if (selected === pending.bot && mode === "conversation") { renderRows(); error(result.error); } return; }
        if (mode === "conversation" && selected === pending.bot) renderRows();
        setTimeout(() => { if (mode === "conversation") renderRows(); }, LATE_MS + 50);
      }
      if (input.value.trim() === text) { input.value = ""; grow(); }
    };
    body.onscroll = () => {
      // (with his finger down, only a drag toward older words changes this: touchmove above)
      measure();
      if (!touching) following = fromEnd < 48;
      if (gliding) glide(); // still gliding after the finger lifted: rest comes later
      if (body.scrollTop < 12) void older();
    };
    // Touching and scrolling the words leaves the keyboard up, so he can look back while he types. It goes with the
    // keyboard's own Done, or when he leaves the conversation.
    renderRows(true); bodyHeight = body.clientHeight;
    markRead(selected); paintHome();
    // Opened to type (not on a call): the keyboard comes up with it. On a call it opens for reading.
    if (typing) input.focus({ preventScroll: true });
    fit();
  }
  async function older() {
    if (mode !== "conversation") return;
    const id = selected;
    if (!historyLoaded && !fixture) {
      historyLoaded = true;
      try { const result = await request(`${path(id)}/rows?generation=${generations.get(id) ?? bot()?.generation ?? 1}&after=0`); if (selected !== id || mode !== "conversation") return; result.rows.forEach(merge); }
      catch { error("Couldn't load older words. Scroll up to try again."); historyLoaded = false; return; }
    }
    if (visibleRows >= (rows.get(id)?.length ?? 0)) return;
    visibleRows += 50; renderRows();
  }
  async function fresh(id: string) {
    show("New conversation", "fresh");
    body.innerHTML = `<p>Start a fresh conversation with ${esc(bots.find(b => b.id === id)?.name ?? "this bot")}? Your earlier words are kept.</p><button class="team-primary">Start fresh</button>`;
    body.querySelector("button")!.onclick = async () => {
      try { const result = fixture ? { generation: (generations.get(id) ?? 1) + 1 } : await request(`${path(id)}/fresh`, {}); rows.set(id, []); generations.set(id, result.generation); choose(id); conversation(); }
      catch (e) { error((e as Error).message); }
    };
  }
  function renderRows(bottom = false) {
    // Never redrawn under his finger, or while the words glide: a reply that arrives then is drawn when they rest.
    if (!bottom && !still()) { renderLater = true; return; }
    const openEntries = new Set([...body.querySelectorAll<HTMLDetailsElement>("details[open]")].map(d => d.dataset.entry));
    const scroll = body.scrollTop;
    const top = body.getBoundingClientRect().top;
    const anchors = bottom || following ? [] : [...body.querySelectorAll<HTMLElement>("[data-row]")]
      .filter(el => el.getBoundingClientRect().bottom > top)
      .map(el => ({ key: el.dataset.row!, offset: el.getBoundingClientRect().top - top }));
    const allRows = rows.get(selected) ?? [];
    if (!bottom && !following) {
      const first = body.querySelector<HTMLElement>("[data-row]")?.dataset.row;
      const at = allRows.findIndex(r => `${r.generation}:${r.seq}` === first);
      if (at >= 0) visibleRows = Math.max(visibleRows, allRows.length - at);
    }
    const list = allRows.slice(-visibleRows);
    const grouped = new Map<string, Row[]>();
    for (const row of list) { const job = stepJob(row); if (job) grouped.set(job, [...(grouped.get(job) ?? []), row]); }
    const shown = new Set<string>(); chips.clear();
    let html = "", lastAt = 0;
    // His newest message, and whether the bot has answered it yet: Delivered goes under it until then.
    const newestOwn = findLastIndex(list, r => r.body.kind === "message" && r.body.from === "owner");
    const delivered = newestOwn >= 0 && !sending.some(s => s.bot === selected) && !repliedTo(list, newestOwn) && list[newestOwn].body.kind === "message" && (list[newestOwn].body as { via?: string }).via !== "voice";
    // A bot's ask to open his PC (access.ts): its latest line here carries Open and No while it waits.
    const ask = access.pending();
    const askRow = ask?.bot === selected ? [...list].reverse().find(r => r.body.kind === "notice" && r.body.text === ask.text) : undefined;
    for (let i = 0; i < list.length; i++) {
      const row = list[i], b = row.body;
      const start = html.length;
      if (b.kind === "step") {
        const job = stepJob(row), key = job ? `job-${job}` : `steps-${row.seq}`;
        if (shown.has(key)) continue;
        shown.add(key);
        const steps = job ? grouped.get(job)! : [row];
        if (!job) while (list[i + 1]?.body.kind === "step" && !stepJob(list[i + 1])) steps.push(list[++i]);
        chips.set(key, steps);
        html += `<details data-entry="${esc(key)}" data-steps="${row.seq}" ${job ? `data-job="${esc(job)}"` : ""} ${openEntries.has(key) ? "open" : ""}><summary>${esc(stepSummary(steps, jobs().find(j => j.id === job)))}</summary><ol>${steps.map(r => r.body.kind === "step" ? `<li>${esc(r.body.label)} <span class="team-muted">${r.body.state === "running" ? "Working" : r.body.state === "failed" ? "Couldn't finish" : "Done"}</span></li>` : "").join("")}</ol></details>`;
      } else if (b.kind === "message") {
        const text = b.text.trim();
        // A colleague's message on the company line (src/company) is a message to him: shown open, under their name.
        const colleague = b.from === "other-bot" && / \(colleague\)$/.test(b.who ?? "");
        if (b.from === "system" || b.from === "other-bot" && !colleague) {
          const key = `team-${row.seq}`;
          html += `<details class="team-entry" data-entry="${key}" ${openEntries.has(key) ? "open" : ""}><summary><span>${esc(b.who || (b.from === "system" ? "Tavi" : "Team"))} · ${esc(text.split("\n")[0])}</span></summary><p>${esc(text)}</p></details>`;
        } else {
          const at = Date.parse(row.ts);
          if (Number.isFinite(at) && at - lastAt > 30 * 60_000) html += `<p class="team-day">${esc(dayAndTime(at))}</p>`;
          if (Number.isFinite(at)) lastAt = at;
          const name = b.from === "owner" ? "You" : b.who || bot()?.name || "Bot", own = b.from === "owner" || name === bot()?.name;
          const photos = b.from === "owner" ? (b.photos ?? []).filter(id => /^doc_[a-f0-9]{16}$/.test(id)) : [];
          html += `<article class="team-message ${b.from === "owner" ? `team-you${text ? "" : " team-only-photos"}` : "team-bot"}"><small${own ? ' class="team-hidden"' : ""}>${esc(name)}</small>${b.from === "owner" ? `${pictures(photos.map(id => [h.photos.get()?.local(id) ?? `/api/hq/photos/${id}/small.jpg`, id]))}${text ? `<p>${esc(text)}</p>` : ""}` : `<div class="team-words">${setOut(text)}</div>`}</article>`;
          if (i === newestOwn && delivered) html += `<p class="team-status" role="status">Delivered</p>`;
        }
      }
      else if (b.kind === "notice") html += `<aside class="team-notice"><p>${esc(b.text)}</p>${b.action === "sign_in" ? (/on the PC/.test(b.text) ? "" : "<small>Sign in on the PC.</small>") : b.action === "open_switch" ? '<button data-switch>Open safety switch</button>' : ""}${row === askRow ? '<div class="team-work-actions team-ok"><button data-access-ask="open">Open</button><button data-access-ask="no">No</button></div>' : ""}</aside>`;
      else html += `<button class="team-card team-card-row" data-ref="${esc(b.ref)}" data-card="${b.card}" ${b.card === "approval" && b.state && b.state !== "waiting" ? "disabled" : ""}><span class="team-card-ic">${b.card === "approval" ? okIcon : pageIcon}</span><span class="team-card-words"><small>${b.card === "approval" ? "Needs your OK" : "Page"}</small><b>${esc(b.title)}</b>${b.state && b.state !== "waiting" ? `<span>${esc(b.state)}</span>` : ""}</span><span class="team-card-go" aria-hidden="true">›</span></button>${b.card === "approval" && b.state === "waiting" ? (answered.has(b.ref) ? `<div class="team-work-actions team-ok"><button disabled>Approve</button><button disabled>Don't</button></div><p class="team-muted" role="status">Sent. The result shows here when it's done.</p>` :`<div class="team-work-actions team-ok"><button data-decide="approve" data-approval="${esc(b.ref)}">Approve</button>${h.approvals.get(b.ref)?.task ? `<button data-decide="approve" data-scope="task" data-approval="${esc(b.ref)}">Allow for this task</button>` : ""}<button data-decide="reject" data-approval="${esc(b.ref)}">Don't</button></div>${h.approvals.get(b.ref)?.task ? `<p class="team-muted">Allow for this task also covers the other ${esc(h.approvals.get(b.ref)!.task!)} in this task, with no more taps.</p>` : ""}`) : ""}`;
      html = html.slice(0, start) + html.slice(start).replace(/^(<\w+)/, `$1 data-row="${row.generation}:${row.seq}"`);
    }
    const engineNotice = engineNotices.get(selected);
    if (engineNotice && !list.some(r => r.body.kind === "notice" && r.body.text === engineNotice)) html += `<aside class="team-notice"><p>${esc(engineNotice)}</p>${/on the PC/.test(engineNotice) ? "" : "<small>Sign in on the PC.</small>"}</aside>`;
    // His words on their way, faded, with their photos; under the newest only, Sending (or, after a while, that it has
    // not gone yet).
    const mine = sending.filter(s => s.bot === selected);
    for (const s of mine) html += `<article class="team-message team-you team-sending${s.text ? "" : " team-only-photos"}"><small class="team-hidden">You</small>${pictures(s.pictures.map(url => [url]))}${s.text ? `<p>${esc(s.text)}</p>` : ""}</article>`;
    const last = mine.at(-1);
    if (last) html += Date.now() - last.at > LATE_MS ? '<p class="team-late" role="status">Not delivered yet. Check the PC is on; it will go when the phone reaches it.</p>' : '<p class="team-status" role="status">Sending</p>';
    // The bot has it and is on it: said here too, because the bot itself is out of sight behind the conversation.
    const sign = signText();
    if (sign) html += `<p class="team-typing" role="status"><span class="team-typing-face" aria-hidden="true">${bot() ? face(bot()!.look) : ""}</span><span class="team-typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span data-typing>${esc(sign)}</span></p>`;
    body.innerHTML = html || `<p class="team-muted">Your conversation with ${esc(bot()?.name ?? "this bot")} will appear here.</p>`;
    body.scrollTop = bottom || following ? body.scrollHeight : scroll;
    for (const anchor of anchors) {
      const el = body.querySelector<HTMLElement>(`[data-row="${anchor.key}"]`);
      if (!el) continue;
      body.scrollTop += el.getBoundingClientRect().top - body.getBoundingClientRect().top - anchor.offset;
      break;
    }
    measure(); markPlace();
    body.querySelectorAll<HTMLButtonElement>("[data-ref]").forEach(b => b.onclick = () => void openCard(b.dataset.ref!, b.dataset.card!));
    body.querySelectorAll<HTMLButtonElement>("[data-photo]").forEach(b => b.onclick = () => openPhoto(b));
    body.querySelectorAll<HTMLButtonElement>("[data-switch]").forEach(b => b.onclick = () => safetyPanel());
    body.querySelectorAll<HTMLButtonElement>("[data-access-ask]").forEach(b => b.onclick = () => { if (b.dataset.accessAsk === "open") access.openAsk(); else { b.disabled = true; void access.decline(); } });
    body.querySelectorAll<HTMLButtonElement>("[data-decide]").forEach(b => b.onclick = () => {
      const approval = h.approvals.get(b.dataset.approval!);
      if (!approval) return error("That approval is no longer waiting. Open its page to check.");
      if (fixture) { h.approvals.delete(approval.id); for (const list of rows.values()) for (const row of list) if (row.body.kind === "card" && row.body.ref === approval.id) row.body.state = b.dataset.decide === "approve" ? "approved" : "declined"; renderRows(); updateLive(); }
      else if (!answered.has(approval.id)) {
        for (const other of body.querySelectorAll<HTMLButtonElement>(`[data-approval="${CSS.escape(approval.id)}"]`)) other.disabled = true;
        send({ type: "decide", id: approval.id, nonce: approval.nonce, decision: b.dataset.decide, ...(b.dataset.scope === "task" && approval.task ? { scope: "task" } : {}) });
        answered.add(approval.id); needs.sent(approval.id);
      }
    });
  }
  /** A tapped alert's place (web/sw.js, proactive/place.ts): the lead's conversation with that line in view, marked a
   *  moment (a folded line opened). A line that is not there (a fresh conversation since, or cleared) just opens the
   *  conversation. Asked before the team's state is here, it waits for it. */
  let placeWanted: [number, number] | undefined, marked: { row: string; until: number } | undefined;
  /** The line a tapped alert opened on: kept open and marked for a moment, through the redraws that follow. */
  function markPlace() {
    if (!marked || Date.now() > marked.until) { marked = undefined; return; }
    const el = body.querySelector<HTMLElement>(`[data-row="${marked.row}"]`);
    if (el instanceof HTMLDetailsElement) el.open = true;
    el?.classList.add("team-at");
  }
  async function openAt(generation: number, seq: number) {
    const lead = bots.find(b => b.lead) ?? bots[0];
    if (!lead) { placeWanted = [generation, seq]; return; }
    placeWanted = undefined;
    if (selected !== lead.id) choose(lead.id);
    if (mode !== "conversation") conversation();
    if (generation !== lead.generation) return;
    try {
      const result = fixture ? { rows: fixture.rows.filter(r => r.bot === lead.id) } : await request(`${path(lead.id)}/rows?generation=${generation}&after=0`);
      if (selected !== lead.id || mode !== "conversation") return;
      (result.rows as Row[]).filter(r => r.generation === generation).forEach(merge); historyLoaded = true;
    } catch { return; }
    const list = rows.get(lead.id) ?? [];
    const at = list.findIndex(r => r.generation === generation && r.seq === seq);
    if (at < 0) return;
    visibleRows = Math.max(visibleRows, list.length - at + 3); following = false;
    renderRows(true);
    const key = `${generation}:${seq}`, el = body.querySelector<HTMLElement>(`[data-row="${key}"]`);
    if (!el) return;
    marked = { row: key, until: Date.now() + 2500 }; markPlace();
    el.scrollIntoView({ block: "center" });
    setTimeout(() => { if (marked?.row === key) marked = undefined; body.querySelector(`[data-row="${key}"]`)?.classList.remove("team-at"); }, 2600);
  }
  function findLastIndex(list: Row[], test: (r: Row) => boolean) { for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) return i; return -1; }
  /** The bot has started its reply to the message at this place in the conversation. */
  const repliedTo = (list: Row[], at: number) => list.slice(at + 1).some(r => r.body.kind === "message" && r.body.from === "bot");
  /** His photos with his message, small: [picture, file id]; one with an id opens large when tapped. */
  function pictures(list: string[][]) {
    return list.length ? `<div class="team-photos">${list.map(([url, id]) => id ? `<button type="button" class="team-pic" data-photo="${esc(id)}" aria-label="Your photo. Tap to see it large."><img src="${esc(url)}" alt=""></button>` : `<span class="team-pic"><img src="${esc(url)}" alt=""></span>`).join("")}</div>` : "";
  }
  function openPhoto(b: HTMLButtonElement) {
    const id = b.dataset.photo!, img = b.querySelector("img"), now = new Date().toISOString();
    close();
    h.open({ id: `photo-${id}`, kind: "image", title: "Your photo", source: "You sent this", payload: { src: `/api/hq/photos/${id}/large.jpg`, w: img?.naturalWidth || 4, h: img?.naturalHeight || 3, alt: "Your photo" }, origin: "answer", job_id: null, seq: 0, created_at: now, shown_at: now, pinned: false });
  }
  /** The working sign's words, while his newest message waits for its reply: what the bot is doing, and for how long. */
  function signText() {
    if (safety.level !== "open" || guard !== "up" || sending.some(s => s.bot === selected)) return "";
    const list = rows.get(selected) ?? [], at = findLastIndex(list, r => r.body.kind === "message" && r.body.from === "owner");
    if (at < 0 || repliedTo(list, at)) return "";
    const live = lives.find(l => l.bot === selected), name = bot()?.name ?? "The bot", wait = awaiting.get(selected);
    if (live?.state === "waiting_for_owner") return "Waiting for your OK";
    if (live?.state === "thinking" || live?.state === "working") {
      // (busy with something it started before his message came, which waits its turn: both times are the PC's)
      if (live.queued > 0 && Date.parse(live.since ?? "") < Date.parse(list[at].ts)) return "Waiting to start";
      const time = elapsed(live.since);
      return live.doing ? `${live.doing} · ${time}` : `${name} is ${live.state === "thinking" ? "thinking" : "working"} · ${time}`;
    }
    return live?.state === "queued" || wait ? `${name} has it` : "";
  }
  async function openCard(ref: string, kind: string) {
    try {
      let item: Item;
      if (fixture) item = kind === "approval" ? fixture.draft : fixture.plan;
      else {
        const approval = h.approvals.get(ref) as (Approval & { item_id?: string }) | undefined;
        if (kind === "approval" && !approval) throw new Error("That approval is no longer waiting. Ask the bot to show it again.");
        const id = kind === "approval" ? approval?.item_id : ref;
        if (!id) throw new Error("The approval's page hasn't arrived yet. Please try again.");
        item = (await request(`/api/items/${encodeURIComponent(id)}`)).item;
      }
      close(); h.open(item);
    } catch (e) { error((e as Error).message); }
  }
  // Opening a new reply is reading, so the keyboard stays down; with nothing new, tapping the bar is to write.
  const openChat = () => conversation(!h.voice.on && !unread(selected));
  find(".team-chat").onclick = openChat;
  homeMic.onclick = () => { if (!dictationReady || h.voice.on) return; conversation(); panel.querySelector<HTMLButtonElement>(".team-dictate")!.click(); };
  function jobs(): Work[] {
    const all = new Map(work);
    for (const live of lives) {
      for (const job of live.work ?? []) { if (!firstSeen.has(job.id)) firstSeen.set(job.id, new Date().toISOString()); all.set(job.id, { ...job, bot: live.bot, since: job.since || firstSeen.get(job.id)!, observed: !job.since }); }
      const key = `live-${live.bot}`;
      if (["queued", "thinking", "working"].includes(live.state)) { if (!firstSeen.has(key)) firstSeen.set(key, new Date().toISOString()); all.set(key, { id: key, bot: live.bot, title: live.state === "thinking" ? "Thinking" : live.state === "queued" ? "Waiting to start" : "Your request", doing: live.doing, since: live.since || firstSeen.get(key)!, steps: live.steps }); }
      else firstSeen.delete(key);
    }
    return [...all.values()];
  }
  function caption() {
    const message = [...(rows.get(selected) ?? [])].reverse().find(r => r.body.kind === "message" && r.body.from === "bot" && !r.body.streaming);
    h.line(message?.body.kind === "message" ? message.body.text.trim() : "");
    paintHome();
  }
  const TALKED = "tavi-talked";
  let talked = (() => { try { return localStorage.getItem(TALKED) === "1"; } catch { return false; } })();
  function paintHome() {
    const b = bot(); if (!b) return;
    const fresh = unread(selected), label = fresh ? `New reply from ${b.name}` : `Message ${b.name}`;
    const bar = find<HTMLButtonElement>(".team-chat");
    bar.querySelector("span")!.textContent = label;
    bar.querySelector<HTMLElement>("i")!.hidden = !fresh;
    bar.dataset.unread = String(fresh);
    bar.setAttribute("aria-label", fresh ? "Conversation, new reply" : "Conversation");
    const strip = document.getElementById("kbdStrip");
    if (strip) { if (!strip.dataset.label) strip.innerHTML = chatIcon; strip.dataset.label = label; strip.dataset.unread = String(fresh); strip.setAttribute("aria-label", bar.getAttribute("aria-label")!); }
    document.dispatchEvent(new Event("call-bot"));
  }
  /** A bot waiting on him: it asked, or one of its approvals is still open. */
  function attention(id: string) { return lives.find(l => l.bot === id)?.state === "waiting_for_owner" || (rows.get(id) ?? []).some(r => r.body.kind === "card" && r.body.card === "approval" && r.body.state === "waiting" && h.approvals.has(r.body.ref)); }
  function workText(job: Work) { return `${job.doing || job.title} · ${job.observed ? "Seen for " : ""}${elapsed(job.since)}${job.steps ? " · " + stepCount(job.steps) : ""}`; }
  /** fromVoice: the call's own state changed. The bubble follows it, but the call is not told anything back: telling it
   *  "the bot is not working" at that moment put a call that had just handed a request over straight back to Listening. */
  function updateLive(_words = true, fromVoice = false) {
    const live = lives.find(l => l.bot === selected);
    const all = jobs(), own = all.filter(w => w.bot === selected), stopped = safety.level !== "open" || guard === "down";
    if (!fromVoice) { h.voice.working(own.length > 0, live?.doing ?? ""); document.dispatchEvent(new Event("call-bot")); }
    const longer = own.filter(w => !w.id.startsWith("live-")), shown = longer.length ? longer : own;
    const state = stopped || live?.reason === "engine_down" ? "stopped" : attention(selected) ? "needs-you" : h.animator.state === "speaking" ? "speaking" : own.length ? (live?.state === "thinking" && !live.work?.length ? "thinking" : "working") : h.voice.on ? h.animator.state : "idle";
    app.dataset.teamState = state;
    const active = state === "thinking" || state === "working";
    const running = [...(rows.get(selected) ?? [])].reverse().find(r => { const b = r.body; return b.kind === "step" && b.state === "running" && (b.job ? own.some(w => w.id === b.job) : !!live?.since && Date.parse(r.ts) >= Date.parse(live.since)); });
    const step = running?.body;
    const kind = active ? state === "thinking" ? "dots" : workKind(step?.kind === "step" ? step.tool : "", step?.kind === "step" ? step.label : live?.doing ?? shown[0]?.doing) : null;
    if (active) lastBusy = Date.now();
    pebble3d.state(state, kind);
    bubble(pebble3d.showing ? null : kind); // the 3D Pebble has its own bubble, in its own world
    h.animator.working = active;
    if (!h.voice.on && h.animator.state !== "speaking") h.animator.set(state === "thinking" ? "thinking" : "idle");
    document.getElementById("charBtn")!.setAttribute("aria-description", state.replaceAll("-", " "));
    markTeam();
    if (h.voice.on && !talked) { talked = true; try { localStorage.setItem(TALKED, "1"); } catch { /* it shows again next time, no harm */ } }
    const who = find(".team-who"), act = who.querySelector("button")!;
    const word = state === "needs-you" ? "Needs your OK" : state === "idle" && !h.voice.on && !talked ? "Tap to talk" : "";
    who.hidden = false; act.hidden = !word || own.length > 0;
    if (act.textContent !== word) act.textContent = word;
    act.dataset.kind = state === "needs-you" ? "needs" : "hint";
    const host = find(".team-work"); host.hidden = !own.length || stopped;
    if (shown.length) { let button = host.querySelector<HTMLButtonElement>("[data-list]"); if (!button) { button = document.createElement("button"); button.dataset.list = ""; host.append(button); button.onclick = workPanel; } button.textContent = workText(shown[0]) + (shown.length > 1 ? ` · +${shown.length - 1} more` : ""); }
    else host.replaceChildren();
  }
  function workButtons(job: Work) { return `<button data-work="progress" data-job="${esc(job.id)}">How's it going</button><button data-work="quick" data-job="${esc(job.id)}">Quick version</button><button data-work="stop" data-job="${esc(job.id)}">Stop</button>`; }
  function bindWork(host: HTMLElement) {
    host.querySelectorAll<HTMLButtonElement>("[data-work]").forEach(b => b.onclick = async () => {
      const job = jobs().find(j => j.id === b.dataset.job); if (!job) return;
      b.disabled = true;
      try {
        const action = b.dataset.work;
        if (fixture) { error(action === "stop" ? "Stopped that work." : action === "quick" ? "The gallery is open. Lunch details are still being checked." : "The plan is almost ready. Checking the opening hours now."); }
        else if (action === "stop" && !job.id.startsWith("live-")) send({ type: "cancel", job_id: job.id });
        else if (action === "stop") await request(`${path(job.bot)}/stop`, {});
        else send({ type: "typed", bot: job.bot, request_id: crypto.randomUUID(), text: `${action === "quick" ? "Give me the quick version of" : "How's it going with"} this work: ${job.title}` });
        if (action === "stop" && fixture) { work.delete(job.id); lives = lives.map(l => l.bot === job.bot ? job.id.startsWith("live-") ? { ...l, state: "idle" as const, doing: null } : { ...l, work: l.work?.filter(w => w.id !== job.id) } : l); updateLive(); }
      } catch (e) { error((e as Error).message); } finally { b.disabled = false; }
    });
  }
  function workPanel() {
    show("Work in progress", "work");
    renderWork();
  }
  function renderWork() {
    const scroll = body.scrollTop;
    body.innerHTML = jobs().filter(j => j.bot === selected).map(j => {
      const allSteps = (rows.get(j.bot) ?? []).filter(r => r.body.kind === "step");
      const namedSteps = allSteps.filter(r => stepJob(r) === j.id);
      const steps = namedSteps.length ? namedSteps : allSteps.filter(r => !stepJob(r) && Date.parse(r.ts) >= Date.parse(j.since));
      const shared = !j.id.startsWith("live-") && steps.some(r => !stepJob(r));
      return `<article class="team-job"><small data-time="${esc(j.id)}">${esc(workText(j))}</small><h3>${esc(j.title)}</h3><div class="team-work-actions">${workButtons(j)}</div>${shared ? '<p class="team-muted">Steps from this bot since the work started. Older steps do not say which piece of work they belong to.</p>' : ""}<ol>${steps.map(r => r.body.kind === "step" ? `<li>${esc(r.body.label)}<span class="team-muted">${r.body.state === "running" ? "Working" : r.body.state === "ok" ? "Done" : "Couldn't finish"}</span></li>` : "").join("")}</ol>${!steps.length ? '<p class="team-muted">This work has not shared its individual steps yet.</p>' : ""}</article>`;
    }).join("") || "<p>Nothing is running.</p>";
    bindWork(body); body.scrollTop = scroll;
  }
  function botCard(id: string) { void layers.botCard(id); }
  async function screen(b: TeamBot) {
    show(`${b.name}'s computer · Watch only`, "screen");
    if (safety.level !== "open" || guard === "down") { error("The computer is stopped by the safety switch."); return; }
    body.innerHTML = `<p class="team-muted">Pinch to zoom. Turn sideways for a wider view. Taking control stays on the PC.</p><div class="team-screen-host"></div><p class="team-screen-status" role="status">Connecting to the computer…</p>`;
    const host = body.querySelector<HTMLElement>(".team-screen-host")!, status = body.querySelector<HTMLElement>(".team-screen-status")!;
    let disposed = false; screenClose = () => { disposed = true; host.replaceChildren(); };
    try {
      const { watch } = await import("./screen"); if (disposed) return;
      const stop = await watch(host, b.id, fixture?.still, text => status.textContent = text);
      if (disposed) stop(); else screenClose = () => { disposed = true; stop(); };
    } catch { if (!disposed) status.textContent = "Couldn't open the screen. Close it and try again."; }
  }
  function roomPanel() {
    show("Ask the team", "room");
    body.innerHTML = `<p>Choose two to four bots. Each answers in its own words.</p><form class="team-room-form"><div class="team-members">${bots.map((b,i) => `<label>${face(b.look)}<span>${esc(b.name)}</span><input type="checkbox" name="bot" value="${esc(b.id)}" ${i < 2 ? "checked" : ""}></label>`).join("")}</div><label for="team-question">Your question</label><textarea id="team-question" required maxlength="12000" placeholder="What shall we do on Sunday?"></textarea><button class="team-primary">Ask once</button></form><button type="button" data-end class="team-card">End</button><p class="team-muted">End closes the room. Replies already started finish in each bot's conversation.</p><div class="team-room-answers" aria-live="polite"></div>`;
    body.querySelector<HTMLButtonElement>("[data-end]")!.onclick = () => { roomMembers = []; close(); };
    body.querySelector("form")!.onsubmit = async e => {
      e.preventDefault(); const members = [...body.querySelectorAll<HTMLInputElement>("input:checked")].map(i => i.value);
      if (members.length < 2 || members.length > 4) return error("Choose two to four bots.");
      roomMembers = members;
      const text = body.querySelector("textarea")!.value.trim(); if (!text) return;
      const button = body.querySelector<HTMLButtonElement>("form button")!; button.disabled = true;
      try {
        if (fixture) { for (const id of members) roomAnswer(id, `${bots.find(b => b.id === id)?.name === "Scout" ? "The gallery opens at ten. I'd start there." : "Leave the afternoon free for a walk and a quiet coffee."}`); }
        else { await request("/api/hq/rooms/ask", { bots: members, text }); }
      } catch (e) { error((e as Error).message); } finally { button.disabled = false; }
    };
  }
  function roomAnswer(id: string, text: string) {
    const answers = body.querySelector(".team-room-answers"); if (!answers) return;
    let article = answers.querySelector<HTMLElement>(`[data-answer="${CSS.escape(id)}"]`);
    if (!article) { article = document.createElement("article"); article.className = "team-message"; article.dataset.answer = id; answers.append(article); }
    article.innerHTML = `<small>${esc(bots.find(b => b.id === id)?.name ?? id)}</small><p>${esc(text)}</p>`;
    answers.scrollIntoView({ block: "end", behavior: "smooth" });
  }
  let lookSheet: ReturnType<typeof phoneLooks> | undefined, lookBot = "";
  async function looks(id: string) {
    const chosen = bots.find(b => b.id === id); if (!chosen) return;
    show(chosen.name + " · Look", "look"); lookBot = id;
    body.textContent = "Opening the choices…";
    try {
      const { phoneLooks } = await import("./looks");
      if (mode !== "look" || lookBot !== id) return;
      const current = bots.find(b => b.id === id); if (!current) return close();
      lookSheet = phoneLooks(body, current.name, current.look, async look => {
        if (!fixture) await request(path(id), { look }, "PATCH");
        bots = bots.map(b => b.id === id ? { ...b, look } : b);
        choose(selected);
      }, close);
    } catch { if (mode === "look" && lookBot === id) error("Couldn't open the choices. Close this sheet and try again."); }
  }
  const layers = createLayers({ looks, bots: () => bots, rows, engines, selected: () => selected, fixture: () => fixture, body, show, close, request, error, choose, conversation, fresh, screen, roomPanel, safetyPanel, openCard, open: h.open, newer: () => newer,
    settings: () => {
      close(); document.dispatchEvent(new Event("phone-settings"));
      const quick = document.getElementById("quick")!;
      if (!quick.querySelector(".team-settings-header")) { const header = document.createElement("header"); header.className = "team-settings-header"; header.innerHTML = '<h2>Settings</h2><button aria-label="Close settings">×</button>'; header.querySelector("button")!.onclick = () => document.getElementById("quickScrim")!.click(); quick.prepend(header); }
    },
    tell: text => { const lead = bots.find(b => b.lead) ?? bots[0]; if (!lead) return; choose(lead.id); conversation(); const input = panel.querySelector<HTMLTextAreaElement>(".team-compose textarea")!; input.value = text; input.dispatchEvent(new Event("input")); input.focus(); },
  });
  function morePanel() { layers.more(); }
  find(".team-more").onclick = morePanel;
  const made = createMade({ body, show, close, error, request, bots: () => bots, fixture: () => fixture, open: (items, at) => h.open(items, at), showing: layer => !panel.hidden && (!layer || panel.dataset.layer === layer) });
  find(".team-made").onclick = () => void made.open();
  find(".team-who button").onclick = e => { if ((e.currentTarget as HTMLElement).dataset.kind === "needs") conversation(); else document.getElementById("charBtn")!.click(); };
  let swipeX = 0, swipeY = 0;
  const stage = document.getElementById("stage")!;
  stage.addEventListener("pointerdown", e => { swipeX = e.clientX; swipeY = e.clientY; });
  stage.addEventListener("pointerup", e => { if (swipeX - e.clientX > 65 && Math.abs(swipeY - e.clientY) < 60 && panel.hidden) setTimeout(morePanel, 80); });
  const audio = import("../table-audio").then(({ createTableAudio }) => createTableAudio({ send, context: () => h.voice.audioContext, soundOn: () => h.voice.on, onSpeaking: who => h.animator.set(who ? "speaking" : "listening") }));
  // The voice code asks for the microphone inside the original tap. Add only the chosen bot to its session request.
  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, options) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url, location.href).pathname === "/api/session" && selected && typeof options?.body === "string") {
      options = { ...options, body: JSON.stringify({ ...JSON.parse(options.body), bot: selected }) };
    }
    return nativeFetch(input, options);
  };
  function hello() { if (!fixture && bots.length) { send({ type: "hello", v: 2, client: "phone", id: h.gateway.id, hq: true }); needs.again(); } }
  // A phone goes to sleep and its line drops. What it showed when it slept may no longer be true (a job finished, another
  // started), and updates sent meanwhile are gone. So on every rejoin, and whenever the app comes back into view, ask for
  // the whole state again rather than trusting what is on screen.
  let syncing = false;
  // Counts of what has arrived over the live link, so a state that was asked for earlier never replaces something newer.
  const seen = { bots: 0, safety: 0, access: 0, needs: 0, live: new Map<string, number>() };
  h.gateway.on("typed_delivery", m => {
    const at = sending.findIndex(s => s.requestId === m.request_id);
    if (at < 0) return;
    const [pending] = sending.splice(at, 1);
    if (m.status === "accepted") accepted(pending.bot, pending.requestId);
    if (mode === "conversation" && selected === pending.bot) {
      renderRows();
      if (m.status === "rejected") {
        const input = panel.querySelector<HTMLTextAreaElement>(".team-compose textarea");
        if (input && !input.value) { input.value = pending.text; input.dispatchEvent(new Event("input")); }
        error(m.message || "Couldn't send that message. Try again.");
      }
    } else if (m.status === "rejected") h.line(m.message || "Couldn't send that message. Try again.");
  });
  async function resync() {
    if (fixture || syncing || !bots.length) return;
    syncing = true;
    try {
      const before = { bots: seen.bots, safety: seen.safety, access: seen.access, needs: seen.needs, live: new Map(seen.live) };
      const reply = await fetch("/api/hq/state", { signal: AbortSignal.timeout(4000) });
      const s = reply.ok ? await reply.json() as State : null;
      if (!s?.on) return;
      if (before.bots === seen.bots) bots = s.bots;
      const unchanged = (id: string) => (before.live.get(id) ?? 0) === (seen.live.get(id) ?? 0);
      lives = lives.filter(l => !unchanged(l.bot)).concat(s.live.filter(l => unchanged(l.bot)));
      for (const [id, job] of work) if (unchanged(job.bot)) work.delete(id);
      if (before.safety === seen.safety) { guard = s.guard; acceptSafety({ safety: s.safety, guard: s.guard }); }
      if (before.access === seen.access && s.access !== undefined) access.accept(s.access);
      if (before.needs === seen.needs && s.needs !== undefined) needs.accept(s.needs);
      newer = s.update?.available === true;
      if (!bots.some(b => b.id === selected)) choose(bots.find(b => b.lead)?.id ?? bots[0]?.id ?? "");
      updateLive(); if (mode === "work") renderWork();
    } catch { /* The next rejoin tries again. */ } finally { syncing = false; }
  }
  h.gateway.on("hello", () => { if (bots.length) { void resync(); void loadRows(selected); peek(); } });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { void resync(); void loadRows(selected); peek(); } });
  // Telling voices apart (src/voices/voices.ts): only once he has asked on this call, a copy of the call's microphone goes
  // to the PC (../voices, loaded then and not before).
  let voicesOff: (() => void) | undefined, voicesTurn = 0;
  h.gateway.on("voices", m => {
    const turn = ++voicesTurn, mic = h.voice.mic, context = h.voice.audioContext;
    voicesOff?.(); voicesOff = undefined;
    if (m.on && m.key && mic && context && h.voice.on) void import("../voices").then(v => { if (turn === voicesTurn) voicesOff = v.sendVoices(mic, context, m.key!); }).catch(() => {});
  });
  // Rejoin after a dropped line without changing the shared connection used by the older apps.
  let wasOpen = h.gateway.status === "open";
  setInterval(() => { const open = h.gateway.status === "open"; if (open && !wasOpen) hello(); wasOpen = open; if (!document.hidden) updateWorkTime(); }, 1000);
  function updateWorkTime() {
    updateLive(false);
    if (mode === "work") body.querySelectorAll<HTMLElement>("[data-time]").forEach(el => { const job = jobs().find(j => j.id === el.dataset.time); if (job) el.textContent = workText(job); });
    // The bot had his message but is plainly not on it (idle for a few seconds, or long quiet): the sign lets go.
    for (const [id, wait] of awaiting) { const state = lives.find(l => l.bot === id)?.state ?? "idle"; if (Date.now() - wait.at > (state === "idle" ? 4000 : 600_000)) awaiting.delete(id); }
    if (mode === "conversation") { const line = body.querySelector<HTMLElement>("[data-typing]"), text = signText(); if (line && text) line.textContent = text; else if (!!line !== !!text) renderRows(); }
    if (mode === "conversation") body.querySelectorAll<HTMLDetailsElement>("details[data-steps]").forEach(el => { const steps = chips.get(el.dataset.entry!); if (steps) el.querySelector("summary")!.textContent = stepSummary(steps, jobs().find(j => j.id === el.dataset.job)); });
  }
  h.gateway.on("*", raw => {
    const m = raw as unknown as { type: string; row?: Row; live?: Live; bots?: TeamBot[]; safety?: Safety; guard?: string; bot?: string; engine?: { status?: string; why?: string; expired?: string[]; resetsAt?: string; limits?: { resetsAt?: string } }; generation?: number; seq?: number; phase?: string; title?: string; doing?: string; job_id?: string; speaker?: string; text?: string; audio?: string; id?: string };
    if (m.type === "hq_row" && m.row) {
      // An answer for the chosen bot, seen whole for the first time: the 3D Pebble's hop. On a call only after real
      // work, or every "you're welcome" would get one.
      const b = m.row.body, answer = m.row.bot === selected && b.kind === "message" && b.from === "bot" && !b.streaming && !(rows.get(selected) ?? []).some(r => r.generation === m.row!.generation && r.seq === m.row!.seq && r.body.kind === "message" && !r.body.streaming);
      if (answer && (!h.voice.on || Date.now() - lastBusy < 15_000)) pebble3d.done();
      merge(m.row); if (mode === "conversation" && m.row.bot === selected) renderRows(); if (m.row.bot === selected && m.row.body.kind === "message" && m.row.body.from === "bot") { if (!m.row.body.streaming && (mode === "conversation" || h.voice.on)) markRead(selected); caption(); if (m.row.body.via === "typed" && !m.row.body.streaming && !h.voice.on) h.say(m.row.body.text); } updateLive(); if (mode === "work") renderWork(); if (mode === "room" && roomMembers.includes(m.row.bot) && m.row.body.kind === "message" && m.row.body.from === "bot") roomAnswer(m.row.bot, m.row.body.text); }
    else if (m.type === "hq_row_dropped" && m.bot) { rows.set(m.bot, (rows.get(m.bot) ?? []).filter(r => r.generation !== m.generation || r.seq !== m.seq)); if (mode === "conversation") renderRows(); }
    // His message's turn ended (answered, failed or stopped): the working sign goes with it.
    else if (m.type === "brain" && m.phase !== "thinking") { const id = (raw as { request_id?: string }).request_id; for (const [bot, wait] of awaiting) if (id && wait.requestId === id) { awaiting.delete(bot); if (mode === "conversation" && bot === selected) renderRows(); } }
    else if (m.type === "hq_live" && m.live) { seen.live.set(m.live.bot, (seen.live.get(m.live.bot) ?? 0) + 1); if (m.live.state === "idle") awaiting.delete(m.live.bot); lives = lives.filter(l => l.bot !== m.live!.bot).concat(m.live); for (const [id, job] of work) if (job.bot === m.live.bot && m.live.work) work.delete(id); updateLive(); if (mode === "work") renderWork(); if (mode === "conversation" && m.live.bot === selected) renderRows(); }
    else if (m.type === "hq_show_looks" && m.bot) looks(m.bot);
    else if (m.type === "hq_bots" && m.bots) {
      seen.bots++; bots = m.bots; choose(bot()?.id ?? bots.find(b => b.lead)?.id ?? bots[0]?.id ?? "");
      if (mode === "look") { const next = bots.find(b => b.id === lookBot); if (next) lookSheet?.update(next.look); else close(); }
      if (mode === "card") { const id = body.querySelector<HTMLButtonElement>('[data-go="talk"]'); const chosen = bots.find(b => id?.textContent === 'Talk to ' + b.name); if (chosen) body.querySelector('.team-card-face')!.innerHTML = face(chosen.look); }
      if (mode === "team-list") layers.team();
    }
    else if (m.type === "hq_safety" && m.safety) { seen.safety++; acceptSafety({ safety: m.safety, guard: m.guard }); if (mode === "safety") safetyPanel(); }
    else if (m.type === "hq_access") { seen.access++; access.accept((raw as { access?: unknown }).access); }
    else if (m.type === "hq_needs") { seen.needs++; needs.accept((raw as { needs?: unknown }).needs); }
    else if (m.type === "hq_needs_pulse") needs.pulse();
    else if (m.type === "hq_engine" && m.bot && m.engine) {
      engines.set(m.bot, m.engine);
      if (!["not_signed_in", "limit", "limited"].includes(m.engine.status ?? "")) { engineNotices.delete(m.bot); if (mode === "conversation" && m.bot === selected) renderRows(); return; }
      const until = m.engine.resetsAt || m.engine.limits?.resetsAt;
      const text = m.engine.status === "not_signed_in" ? (m.engine.expired?.length && m.engine.why ? m.engine.why : "This subscription isn't signed in. Sign in on the PC.") : `This subscription has reached its limit.${until ? ` Try again after ${new Date(until).toLocaleString()}.` : " The subscription hasn't given a reset time yet."}`;
      engineNotices.set(m.bot, text); engines.set(m.bot, { ...m.engine, why: text });
      if (mode === "conversation" && m.bot === selected) renderRows();
    } else if (m.type === "background" && m.job_id) {
      if (m.phase === "end") { work.delete(m.job_id); firstSeen.delete(m.job_id); } else if (m.bot) work.set(m.job_id, { id: m.job_id, bot: m.bot, title: m.title || "Your request", doing: m.doing, since: work.get(m.job_id)?.since || new Date().toISOString(), observed: true }); updateLive(); if (mode === "work") renderWork();
    // Another bot's words on a call are a recording in that bot's voice. Play it whatever is on screen, not only in a room:
    // if the phone does not play and confirm it, the server waits out a long timer before the next thing is said.
    } else if (m.type === "table_say" && h.voice.on && m.audio && m.text) { h.voice.muteVoice(true); void audio.then(a => { if (!h.voice.outputStopped) a.say({ id: m.id!, speaker: m.speaker === "pebble" ? "pebble" : "guest", text: m.text!, audio: m.audio! }); else send({ type: "table_cut", id: m.id! }); }); }
    else if (m.type === "table_hush") void audio.then(a => a.hush());
  });
  document.addEventListener("phone-feedback", event => { const text = (event as CustomEvent<string>).detail; if (/^(Morning\.|Afternoon\.|Evening\.|Tap me and say hello\.|Go ahead\.|Muted\. Tap to talk\.)/.test(text)) return; if (mode) error(text); else { show("A message", "feedback"); error(text); } });
  document.addEventListener("visibilitychange", () => { if (document.hidden && mode === "screen") close(); });
  const api = {
    get selected() { return selected; }, get selectedName() { return bot()?.name; }, get busy() { return !panel.hidden; },
    /** Make… beside a model asks its maker if it is on the team, else the chosen bot; or says the safety switch stops it. */
    makeTarget(maker: string | null) { if (safety.level === "paused" || safety.level === "killed") return { refusal: "The safety switch has stopped the bots. Switch it back on, then ask again." }; const b = bots.find(x => x.id === maker) ?? bot(); return b ? { bot: b.id, name: b.name } : {}; },
    /** ...and shows that bot's conversation once it is asked (not on a call: changing bots would start the call again). */
    follow(id?: string) { if (id && id !== selected && !h.voice.on && bots.some(b => b.id === id)) choose(id); },
    previewTyped(message: ClientMessage) {
      if (!fixture || message.type !== "typed") return false;
      const seq = Math.max(0, ...(rows.get(selected) ?? []).map(r => r.seq)) + 1;
      merge(fixture.row(selected, seq, { kind: "message", from: "owner", text: message.text }));
      const text = "I'll compare the options and bring you a short answer.";
      merge(fixture.row(selected, seq + 1, { kind: "message", from: "bot", text }));
      h.line(text); if (mode === "conversation") renderRows(); return true;
    },
    voice(kind: "heard" | "level" | "end", value: string | number) { void audio.then(a => { if (kind === "heard") a.ownerHeard(String(value)); else if (kind === "level") a.liveLevel(Number(value)); else { a.hush(); h.voice.muteVoice(false); } }); },
    more: morePanel,
    /** Open the conversation from outside the team's own controls (the call bar, the strip under a page). */
    chat: openChat,
    openAt,
    safety: acceptSafety,
    previewApproval(button: HTMLButtonElement) { if (!fixture) return false; button.disabled = true; button.textContent = "Preview: approved";  h.approvals.delete(fixture.approval.id); for (const list of rows.values()) for (const row of list) if (row.body.kind === "card" && row.body.ref === fixture.approval.id) row.body.state = "approved"; return true; },
    state(s: State) { if (!s.on) return; bots = s.bots; lives = s.live; guard = s.guard; newer = s.update?.available === true; acceptSafety(s.safety); if (s.access !== undefined) access.accept(s.access); if (s.needs !== undefined) needs.accept(s.needs); app.classList.add("team-on"); choose(selected || bots.find(b => b.lead)?.id || bots[0]?.id || ""); if (!joined) { joined = true; hello(); peek(); } if (placeWanted) void openAt(...placeWanted); },
    async preview() {
      fixture = await import("./fixtures"); h.approvals.set(fixture.approval.id, fixture.approval);
      fixture.rows.forEach(merge);
      const params = new URLSearchParams(location.search), level = params.get("safety");
      this.state({ on: true, bots: fixture.bots, live: fixture.live, safety: { level: level && level in rank ? level as SafetyLevel : "open", pinSet: true }, guard: params.has("guard-down") ? "down" : "up" });
    },
  };
  const stateChanged = h.animator.onState;
  h.animator.onState = state => { stateChanged?.(state); if (bots.length) updateLive(false, true); };
  return api;
}
export type TeamPhone = ReturnType<typeof createTeamPhone>;
