import type { LoginsPayload } from "../../../../src/logins/cardShape";

export function loginsView(host: HTMLElement, payload: LoginsPayload) {
  let closed = false, destroy: (() => void) | undefined;
  void import("./logins").then(module => { if (!closed) destroy = module.loginsView(host, payload); }).catch(() => {
    if (!closed) host.textContent = "Connect to open Saved logins.";
  });
  return () => { closed = true; destroy?.(); };
}
