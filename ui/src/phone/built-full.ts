// A page a bot built, full screen on the phone (19 December 2026). Loaded when such a page opens, never with the app
// (fetched while the phone is idle once one has been opened on it). Since 20 December such a page opens full screen by
// itself (main.ts isFull).
//
// The page takes every touch on it, so in full screen the one way to Tavi is Tavi's own: the bot's face (#bfFace, in
// the app's markup so the moving bot is drawn there too), above the frame in Tavi's page. A tap brings up the talk strip
// he knows, floating over the bottom of the page: the same strip, its message bar and call button, and on a call the
// same call bar, moved there by the stylesheet only (a frame moved in the page would load again). Two buttons come with
// it: leave full screen, and close. Another tap on the face puts them away. With the strip away the face still says what
// is going on: on a call (the bot listening or speaking, muted), and a reply he hasn't seen (a dot, and its first line
// beside the face for a few seconds). The safety switch comes and goes with the strip, and shows by itself whenever
// it is anything but on (phone.css's built-full rules).
import "./built-full.css";
import { floatingFace } from "../shared/items/built-face";

const MUTED = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 10.2 4.2M12 18v3M4 4l16 16"/></svg>`;
const SAID_MS = 4500;

/** Wires the face to the app. Returns what the app calls whenever full screen may have changed. */
export function builtFull(builtId: () => string | null) {
  const $ = (id: string) => document.getElementById(id)!;
  const app = $("app"), pull = $("pull"), strip = $("strip"), face = $("bfFace"), sub = $("stripSub"), kbd = $("kbdStrip");
  // The safe part of the screen, measured: env() can't be read from script. It follows the app's own insets.
  const safe = document.createElement("i");
  safe.className = "bf-safe";
  safe.setAttribute("aria-hidden", "true");
  app.append(safe);
  const dot = document.createElement("i"), muted = document.createElement("i"), said = document.createElement("span");
  dot.className = "bf-dot";
  muted.className = "bf-muted";
  muted.innerHTML = MUTED;
  said.className = "bf-said";
  said.setAttribute("aria-live", "polite");
  face.append(dot, muted, said);
  // leave full screen and close: the full-screen controls' own buttons, so they do exactly what those do
  const button = (cls: string, label: string, like: HTMLElement) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `bf-btn ${cls}`;
    b.setAttribute("aria-label", label);
    b.innerHTML = like.innerHTML;
    b.addEventListener("click", () => like.click());
    return b;
  };
  strip.append(button("bf-leave", "Leave full screen", $("fscExit")), button("bf-close", "Close", $("capClose")));

  // A touch on the face is taken as it ends (built-face.ts). The click a touch makes after that would land on whatever
  // has come up under the finger by then: the strip's call button or Close, with the face low at a side. So a touch on
  // the face makes no click (the keyboard's still does).
  face.addEventListener("touchend", (e) => e.cancelable && e.preventDefault(), { passive: false });
  const talking = () => app.classList.contains("fs-talk");
  const f = floatingFace({
    face,
    room: app,
    safe: () => safe.getBoundingClientRect(),
    // the strip's top where it comes to rest (its slide is a transform, which offsetTop leaves out)
    above: () => (talking() ? pull.getBoundingClientRect().top + strip.offsetTop : null),
    id: builtId,
    onTap: () => setTalk(!talking()),
    holding: (on) => app.classList.toggle("bf-drag", on),
    watch: [safe, strip],
  });
  function setTalk(on: boolean) {
    app.classList.toggle("fs-talk", on);
    face.setAttribute("aria-expanded", String(on));
    if (on) hideSaid();
    f.place();
  }

  /* what the face says with the strip away */
  let saidTimer: ReturnType<typeof setTimeout> | 0 = 0;
  function hideSaid() {
    if (saidTimer) clearTimeout(saidTimer);
    saidTimer = 0;
    said.classList.remove("on");
  }
  function say(text: string) {
    const first = text.trim().split(/\n+/)[0]?.trim();
    if (!first || !app.classList.contains("fs-built") || talking()) return;
    said.textContent = first;
    said.classList.add("on");
    if (saidTimer) clearTimeout(saidTimer);
    saidTimer = setTimeout(hideSaid, SAID_MS);
  }
  // With the team on: a reply he hasn't seen is the conversation's own mark (the strip's message bar shows it too), and
  // its words are the line the team has just put up. The team says so each time it paints that bar.
  let unread = kbd.dataset.unread === "true";
  document.addEventListener("call-bot", () => {
    const now = kbd.dataset.unread === "true";
    face.dataset.unread = String(now);
    if (now && !unread) say(sub.textContent ?? "");
    unread = now;
  });
  // With no team, the one assistant's answer is the line in the strip, written as an answer (not his words or a hint).
  new MutationObserver(() => {
    if (app.classList.contains("team-on") || /\b(you|hint)\b/.test(sub.className)) return;
    say(sub.textContent ?? "");
  }).observe(sub, { childList: true, characterData: true, subtree: true });
  // the call: the call bar says what state it is in each time it changes
  const name = () => ($("stripTalk").getAttribute("aria-label") ?? "").replace(/^Talk to /, "") || "Tavi";
  function voice() {
    const bar = document.querySelector<HTMLElement>(".callbar");
    const on = !!bar && !bar.hidden;
    face.dataset.voice = on ? (bar!.dataset.state ?? "") : "off";
    face.setAttribute("aria-label", `${name()}${on ? `, on a call${bar!.dataset.state === "muted" ? ", muted" : ""}` : ""}`);
  }
  // (the call bar says it is there before it writes its new state: read it once that is done)
  document.addEventListener("call-presence", () => queueMicrotask(voice));
  document.addEventListener("call-bot", () => queueMicrotask(voice));

  let on = false, page: string | null = null;
  return function sync() {
    const now = app.classList.contains("fs-built"), id = builtId();
    voice();
    if (now === on && id === page) return f.place();
    const fresh = now && (!on || id !== page);
    on = now;
    page = id;
    if (!now) {
      app.classList.remove("fs-talk", "bf-drag");
      face.setAttribute("aria-expanded", "false");
      hideSaid();
    }
    if (fresh) {
      face.dataset.unread = String(kbd.dataset.unread === "true");
      unread = kbd.dataset.unread === "true";
      f.reset();
    }
  };
}
