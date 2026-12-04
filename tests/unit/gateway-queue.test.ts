import "../isolate.js";
import assert from "node:assert/strict";
const { createGateway } = await import(process.env.GATEWAY_QUEUE_SOURCE ?? "../../ui/src/shared/gateway.js");

class Socket {
  static OPEN = 1;
  static last: Socket;
  readyState = 0;
  onopen?: () => void;
  onclose?: () => void;
  onmessage?: unknown;
  onerror?: unknown;
  sent: any[] = [];
  constructor(_url: string) { Socket.last = this; }
  send(raw: string) { this.sent.push(JSON.parse(raw)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
}
Object.assign(globalThis, { WebSocket: Socket, localStorage: { getItem: () => null, setItem() {} }, location: { protocol: "http:", host: "made-up.test" } });
const gw = createGateway("phone");
try {
  const accepted = Array.from({ length: 5 }, (_, i) => gw.send({ type: "typed", text: `Made-up note ${i + 1}`, request_id: `note-${i + 1}` }));
  const refused = gw.send({ type: "typed", text: "Keep this sixth draft", request_id: "note-6" });
  Socket.last.open();
  assert.deepEqual(Socket.last.sent.filter(m => m.type === "typed").map(m => m.request_id), ["note-1", "note-2", "note-3", "note-4", "note-5"]);
  assert.deepEqual(accepted, [true, true, true, true, true]);
  assert.equal(refused, false);
  assert.equal(gw.send({ type: "typed", text: "Keep this sixth draft", request_id: "note-6" }), true);
  assert.equal(Socket.last.sent.at(-1).request_id, "note-6");
} finally { gw.close(); }
console.log("PASS full offline queue refuses the new message and preserves earlier messages");
