// A page a bot built and put in Tavi (put_in_tavi, 18 December 2026), open in the phone's pages and the PC's viewer.
//
// The page is untrusted code, so it runs in a sandboxed frame with scripts and nothing else: no origin of its own (so
// none of Tavi's: no routes, no sign-ins, no storage), no new windows, no reaching the page around it, and its own
// files' headers say the same if the address is opened by itself (src/hq/built/route.ts). It can only be inside its
// frame, which sits under Tavi's own bar and talk strip, so it never covers them.
//
// The one thing it may say to Tavi is its saved values: the stand-in for localStorage the gateway put first on the
// page posts them after a change. Only a message from this frame's own window is looked at, and only once things have
// gone quiet: the newest is kept as it came (nothing in it is read until then), then checked for its shape and size,
// and saved for this thing alone. Closing the page, or the app going away, saves what is waiting.
import type { Item } from "../../../../src/shared/protocol";

type Built = Extract<Item, { kind: "built" }>;
export type BuiltFrame = { frame: HTMLIFrameElement; update(item: Built): void; close(): void };

const QUIET_MS = 600;
/** Saves on their way, by thing: a page opened again (or its new copy) loads once the last one has landed. */
const saving = new Map<string, Promise<void>>();
const landed = (id: string) => saving.get(id) ?? Promise.resolve();
/** What a page may keep: the same limits the gateway holds to. */
const MAX_KEYS = 5000, MAX_BYTES = 3 * 1024 * 1024, KEEPALIVE_BYTES = 60 * 1024;

/** The address of a thing's page: its own folder, each part of the path as it is, and which copy (so a new one loads). */
export function builtAddress(p: Built["payload"]): string | null {
  if (!/^bld_[a-f0-9]{16}$/.test(p.built_id)) return null;
  return `/built/${p.built_id}/${p.entry.split("/").map(encodeURIComponent).join("/")}?v=${p.rev}`;
}

/** The values to save from a message, or null if it is not exactly what the stand-in sends for this thing. */
function valuesFrom(data: unknown, id: string): string | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const m = data as { tavi?: unknown; v?: unknown; id?: unknown; items?: unknown };
  if (m.tavi !== "built-store" || m.v !== 1 || m.id !== id) return null;
  const items = m.items;
  if (!items || typeof items !== "object" || Array.isArray(items)) return null;
  const entries = Object.entries(items as Record<string, unknown>);
  if (entries.length > MAX_KEYS || entries.some(([, v]) => typeof v !== "string")) return null;
  const json = JSON.stringify({ items: Object.fromEntries(entries) });
  return new Blob([json]).size <= MAX_BYTES ? json : null;
}

/**
 * The page in a frame filling host. save: false where nothing is kept (the desktop's made-up screens). missing: words
 * to show instead when it cannot be reached (the phone with no reception).
 */
export function builtFrame(host: HTMLElement, item: Built, o: { save?: boolean; missing?: string } = {}): BuiltFrame {
  let current = item;
  const frame = document.createElement("iframe");
  frame.className = "built-frame";
  // scripts and forms (a form's own submit, which goes nowhere: its headers send forms nowhere); nothing more
  frame.setAttribute("sandbox", "allow-scripts allow-forms");
  frame.setAttribute("allow", "camera 'none'; microphone 'none'; geolocation 'none'; fullscreen 'none'; display-capture 'none'");
  frame.referrerPolicy = "no-referrer";
  frame.title = item.title;
  const src = builtAddress(item.payload);
  if (o.missing || !src) {
    const p = document.createElement("p");
    p.className = "built-missing";
    p.textContent = o.missing ?? "This can't be opened.";
    host.append(p);
  } else {
    host.append(frame);
    void landed(item.payload.built_id).then(() => { if (frame.isConnected) frame.src = src; });
  }

  let waiting: unknown = undefined, timer: ReturnType<typeof setTimeout> | 0 = 0, closed = false;
  const save = (keepalive = false) => {
    if (timer) clearTimeout(timer);
    timer = 0;
    if (waiting === undefined) return;
    const body = valuesFrom(waiting, current.payload.built_id);
    waiting = undefined;
    if (!body || o.save === false) return;
    const id = current.payload.built_id;
    const sent = fetch(`/api/hq/built/${id}/state`, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: keepalive && body.length < KEEPALIVE_BYTES }).then(() => undefined, () => undefined);
    saving.set(id, sent);
    void sent.then(() => { if (saving.get(id) === sent) saving.delete(id); });
  };
  const heard = (e: MessageEvent) => {
    // only this frame's own page, and nothing in the message is read until it is saved
    if (closed || !frame.contentWindow || e.source !== frame.contentWindow) return;
    waiting = e.data;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => save(), QUIET_MS);
  };
  // the app going to the background (an iPhone may never fire pagehide before it is closed from there) or away
  const away = () => save(true);
  const hidden = () => { if (document.visibilityState === "hidden") save(true); };
  addEventListener("message", heard);
  addEventListener("pagehide", away);
  document.addEventListener("visibilitychange", hidden);

  return {
    frame,
    update(next: Built) {
      const was = current;
      current = next;
      frame.title = next.title;
      if (next.payload.rev === was.payload.rev && next.payload.built_id === was.payload.built_id) return;
      // a new copy: what this one was saving goes first, then the new copy loads with the values kept
      save();
      const again = builtAddress(next.payload);
      if (again) void landed(next.payload.built_id).then(() => { if (frame.isConnected && current === next) frame.src = again; });
    },
    close() {
      if (closed) return;
      save(true);
      closed = true;
      removeEventListener("message", heard);
      removeEventListener("pagehide", away);
      document.removeEventListener("visibilitychange", hidden);
    },
  };
}
