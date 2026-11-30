import type { WatchesPayload } from "../../../../src/watches/shape";
export function watchesView(host: HTMLElement, payload: WatchesPayload) {
  let closed = false, destroy: (() => void) | undefined;
  void import("./watches").then(m => { if (!closed) destroy = m.watchesView(host, payload); }).catch(() => { if (!closed) host.textContent = "Connect to open Watches."; });
  return () => { closed = true; destroy?.(); };
}
