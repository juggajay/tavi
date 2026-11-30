import type { WaysPayload } from "../../../../src/ways/shape";
export function waysView(host: HTMLElement, payload: WaysPayload) {
  let closed = false, destroy: (() => void) | undefined;
  void import("./ways").then(m => { if (!closed) destroy = m.waysView(host, payload); }).catch(() => { if (!closed) host.textContent = "Connect to open Ways of working."; });
  return () => { closed = true; destroy?.(); };
}
