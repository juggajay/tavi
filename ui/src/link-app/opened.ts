// After the link page asks iOS to open the Tavi app (ui/src/link-app/main.ts): when to say the app may not be here.
// Safari first asks "Open in 'Tavi'?" and the page loses its focus to that prompt, so nothing is said while the prompt
// is up, however long he takes; once the page has its focus back (the prompt was cancelled), a short wait; if nothing
// happens at all, a longer one. The app opening hides the page: then nothing is ever said. No imports, so a test can load it.

export const DIDNT_OPEN = "If the Tavi app didn't open, it may not be on this iPhone yet. Install it, then tap the button again.";

type Target = Pick<EventTarget, "addEventListener" | "removeEventListener">;

/** Calls say() once if the app didn't open (see above). Returns a stop for the page to call. */
export function watchAppOpen(win: Target, doc: Target & { visibilityState: DocumentVisibilityState }, say: () => void, o = { backMs: 1500, longMs: 6000 }) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (doc.visibilityState !== "visible") return;
      stop();
      say();
    }, ms);
  };
  const prompt = () => clearTimeout(timer); // a prompt (or the app) has the focus: nothing yet
  const back = () => wait(o.backMs); // the page has its focus back: the prompt was cancelled
  const hidden = () => { if (doc.visibilityState === "hidden") stop(); }; // the app opened
  const stop = () => {
    clearTimeout(timer);
    win.removeEventListener("blur", prompt);
    win.removeEventListener("focus", back);
    win.removeEventListener("pagehide", stop);
    doc.removeEventListener("visibilitychange", hidden);
  };
  win.addEventListener("blur", prompt);
  win.addEventListener("focus", back);
  win.addEventListener("pagehide", stop);
  doc.addEventListener("visibilitychange", hidden);
  wait(o.longMs);
  return stop;
}
