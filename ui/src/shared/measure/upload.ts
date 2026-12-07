// Bringing a recording in from his own apps: the file in 4 MB pieces (File.slice), each sent at its offset; a piece that
// doesn't arrive (the phone dropped off the network for a moment) is tried again from where the PC says it got to.
// Nothing is kept on the phone. The PC measures it once it is whole.
import { body, Offline } from "../training/api";

export type Sent = { sent: number; total: number };
const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
export async function bringIn(file: File, o: { setUp?: string | null; onProgress?: (p: Sent) => void; stopped?: () => boolean } = {}): Promise<{ scan: { id: string } }> {
  const start = await body<{ id: string; chunk: number; received: number }>("/scans/upload", "POST", { name: file.name, bytes: file.size, ...(o.setUp ? { set_up: o.setUp } : {}) });
  let at = 0, tries = 0;
  o.onProgress?.({ sent: 0, total: file.size });
  while (at < file.size) {
    if (o.stopped?.()) throw new Error("Stopped.");
    const piece = file.slice(at, Math.min(file.size, at + start.chunk));
    try {
      const r = await fetch(`/api/hq/body/scans/upload/${start.id}?offset=${at}`, { method: "PUT", body: piece, cache: "no-store", redirect: "error", headers: { "Content-Type": "application/octet-stream" } });
      const v = await r.json().catch(() => ({}));
      if (r.status >= 500 || r.status === 408 || r.status === 429) throw new Offline(v.error ?? "busy");
      if (!r.ok) throw new Error(v.error ?? "That piece could not be kept.");
      at = v.received; tries = 0;
      o.onProgress?.({ sent: at, total: file.size });
    } catch (e) {
      if (!(e instanceof Offline) && !(e instanceof TypeError)) throw e;
      if (++tries > 20) throw new Error("The connection to the PC kept dropping. Try again when it's steady.");
      await wait(Math.min(10_000, 1000 * tries));
      try { at = (await body<{ received: number }>(`/scans/upload/${start.id}`)).received; } catch { /* still away: try again */ }
    }
  }
  return body<{ scan: { id: string } }>(`/scans/upload/${start.id}/done`, "POST", {});
}
