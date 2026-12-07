import type { BodyPayload } from "../../../../src/body/shape";

/** The Checks page for the desktop, loaded when it is first opened: the history, and that the checks are taken on the phone. */
export function checksView(host: HTMLElement, payload: BodyPayload) {
  let closed = false, destroy: (() => void) | undefined;
  void import("./body").then(m => { if (!closed) destroy = m.checksView(host, payload, { phone: false }); }).catch(() => { if (!closed) host.textContent = "Connect to open Checks."; });
  return () => { closed = true; destroy?.(); };
}
