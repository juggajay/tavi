// Where a request to one of the iPhone app's doors came from. The gateway listens on this PC's loopback only; the phone's
// requests reach it through Tailscale Serve, which hands them in on loopback with the phone's tailnet address in
// X-Forwarded-For. The doors Tavi's own iPhone app uses (the body scan's upload door, the linked app's voice door) take
// requests only that way, and never through Funnel (Tailscale's way in from the open internet).
import type { IncomingMessage } from "node:http";

const LOOPBACK = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/** Only from this PC's loopback, and a forwarded request only from a tailnet address (never Funnel). */
export function reachable(req: IncomingMessage) {
  const remote = req.socket.remoteAddress ?? "";
  if (!LOOPBACK.includes(remote)) return false;
  if (req.headers["tailscale-funnel-request"]) return false;
  const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
  if (!fwd) return !req.headers["x-forwarded-host"];
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/.test(fwd)) return true;
  return /^fd7a:115c:a1e0:/i.test(fwd);
}

/** The address a request came from, for counting bad tries: the forwarded one only when loopback handed it in. */
export function addressOf(req: IncomingMessage) {
  const remote = req.socket.remoteAddress ?? "";
  const fwd = String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim();
  return (LOOPBACK.includes(remote) && fwd ? fwd : remote).slice(0, 64) || "unknown";
}
