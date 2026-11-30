import type { HomePayload } from "../../../../src/home/shape";

export function homeView(host: HTMLElement, payload: HomePayload, approve: (id: string, nonce: string) => void) {
  let closed = false, destroy: (() => void) | undefined;
  void import("./home").then(module => { if (!closed) destroy = module.homeView(host, payload, approve); }).catch(() => {
    if (!closed) host.textContent = "Connect to open this.";
  });
  return () => { closed = true; destroy?.(); };
}
