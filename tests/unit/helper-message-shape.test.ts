import "../isolate.js";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { WebSocketServer } from "ws";
import { helperUpgrade, stopHub } from "../../src/remote/hub.js";

class Socket extends EventEmitter {
  sent: string[] = [];
  send(raw: string) { this.sent.push(raw); }
  close() { this.emit("close"); }
  terminate() { this.emit("close"); }
}
const original = WebSocketServer.prototype.handleUpgrade;
try {
  for (const value of [null, [], "fixture", 4, true]) {
    const socket = new Socket();
    WebSocketServer.prototype.handleUpgrade = function (req, _socket, _head, cb) { cb(socket as never, req); };
    try {
      helperUpgrade({ url: "/helper", headers: {} } as never, {} as never, Buffer.alloc(0));
      assert.doesNotThrow(() => socket.emit("message", Buffer.from(JSON.stringify(value))));
      assert.deepEqual(socket.sent.map(raw => JSON.parse(raw)), [{ type: "refused" }]);
    } finally { socket.emit("close"); }
  }
} finally { WebSocketServer.prototype.handleUpgrade = original; stopHub(); }
console.log("Malformed helper message shapes are refused without escaping the listener");
