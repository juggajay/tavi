import type { ConnectionsPayload } from "../../../../src/connections/shape";
export function connectionsView(host: HTMLElement, payload: ConnectionsPayload = {}) {
  let closed = false, remove: (() => void) | undefined;
  void import("./connections").then(m => { if (!closed) remove = m.connectionsView(host, payload); }).catch(() => { if (!closed) host.textContent = "Connections could not be opened."; });
  return () => { closed = true; remove?.(); };
}
