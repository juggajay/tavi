// A copy of a file for him: on the phone, the phone's own share sheet (Save to Files, Mail, Messages, AirDrop), so he
// is back in Tavi the moment it closes; on the PC, a plain download as before (18 December 2026).
//
// Before this, the phone's "Open or save a copy" and its other save links were downloads. In the installed iPhone app a
// download opens a system file screen with no way back to Tavi. The share sheet must open from his tap, so the file is
// fetched on the first tap; if the phone wants a fresh tap for the sheet by then, the button says so and the second tap
// opens it at once. A kind the phone will not share is said plainly rather than sent to that screen.

/**
 * Only the phone app turns these into the share sheet: it marks its page `data-copies="share"` as it starts
 * (phone/main.ts), so this helper can wait to load until a copy is wanted. Everything else keeps its own download.
 */
export const usingShareSheet = () => document.documentElement.dataset.copies === "share";
const installed = () => matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;

/** The file at url, named name, of its own type (or type), or null when it can't be had. */
export async function fetchCopy(url: string, name: string, type?: string): Promise<File | null> {
  const r = await fetch(url).catch(() => null);
  if (!r || !r.ok) return null;
  const blob = await r.blob().catch(() => null);
  if (!blob) return null;
  return new File([blob], name, { type: type ?? (r.headers.get("content-type") ?? "").split(";")[0].trim() });
}

/** The words for a kind the phone will not share, in the installed app (where a download has no way back). */
export const CANT_SHARE = "This phone can't share that kind of file from Tavi. It's kept in Made, so you can save it from the PC.";

/**
 * Give him the file: the share sheet where there is one (shared or cancelled), else a plain download (saved). "again":
 * the phone wanted a fresh tap for the sheet. A string: words to say instead.
 */
export async function giveCopy(file: File): Promise<"shared" | "cancelled" | "saved" | "again" | string> {
  const sheet = usingShareSheet();
  if (sheet && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: file.name });
      return "shared";
    } catch (err) {
      const name = (err as Error).name;
      if (name === "AbortError") return "cancelled"; // he closed the sheet
      if (name === "NotAllowedError") return "again";
    }
  }
  if (sheet && installed()) return CANT_SHARE;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  return "saved";
}

/**
 * A button that sends words he chose to send (a shared workspace's invite: 21 December 2026): the phone's share sheet
 * with the message ready, where there is one; elsewhere (the PC) or where the phone will not share, a copy of the
 * message, said in the button for a moment.
 */
export function sendOnTap(el: HTMLElement, text: string, o: { title?: string; say?: (words: string) => void } = {}) {
  const words = el.querySelector("span") ?? el;
  const label = words.textContent ?? "";
  const show = (said: string) => { words.textContent = said; setTimeout(() => { words.textContent = label; }, 1800); };
  el.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    void (async () => {
      // (asked inside the tap: the sheet opens only from his touch)
      if (navigator.share && (!navigator.canShare || navigator.canShare({ text }))) {
        try { await navigator.share({ text, ...(o.title ? { title: o.title } : {}) }); return; }
        catch (err) {
          const name = (err as Error).name;
          if (name === "AbortError") return; // he closed the sheet
          if (name === "NotAllowedError") { words.textContent = "Tap again to send"; return; }
        }
      }
      try { await navigator.clipboard.writeText(text); show("Copied"); }
      catch { o.say?.("I couldn't copy that here. Tap the code to copy it on its own."); }
    })();
  });
}

/**
 * A button or link that gives a copy of url. On the phone its tap fetches the file and opens the share sheet; on the
 * PC it is left alone (a link's own download). say: where words for him go.
 */
export function copyOnTap(el: HTMLElement, url: string, name: string, o: { type?: string; say?: (words: string) => void } = {}) {
  let ready: File | null = null, busy = false;
  const words = el.querySelector("span") ?? el;
  const label = words.textContent ?? "";
  el.addEventListener("click", (e) => {
    if (!usingShareSheet()) return;
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    busy = true;
    el.setAttribute("aria-busy", "true");
    void (async () => {
      try {
        ready ??= await fetchCopy(url, name, o.type);
        if (!ready) return o.say?.("I couldn't get that file just now.");
        const done = await giveCopy(ready);
        if (done === "again") { words.textContent = "Tap again to share"; return; }
        words.textContent = label;
        if (done !== "shared" && done !== "cancelled" && done !== "saved") o.say?.(done);
      } finally {
        busy = false;
        el.removeAttribute("aria-busy");
      }
    })();
  });
}
