// GET /api/v2/model/<item>/cad through the real gateway: the CAD engine's file for a model he was shown, with its cache
// key as the ETag (304 when the screen already has it, without the engine), the hash of its parts for the viewer to
// check, the plain sentence when the engine refuses or isn't installed, nothing for a model without the CAD fields, and
// the same doors as the model itself: phone or PC, an address the gateway is served at, never Tavi's own browser, read
// only. Made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { startGateway } from "../gateway.js";
import { AGENT_HEADER } from "../../src/browser/sites.js";
import { NO_CAD } from "../../src/cad/route.js";
import { CAD_NOT_INSTALLED, cadEngineState, cadForTests, cadKey, cadModel, stopCadEngine } from "../../src/cad/service.js";
import { decodeCad, partsText } from "../../src/shared/model3d/cadWire.js";
import { createItem } from "../../src/store/items.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { DOOR } from "./cad-fixtures.js";

const gw = await startGateway({ seed: false }); // (nothing seeded: the route needs only the models made here)
type Got = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer };
function get(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Got> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: gw.port, path, method, headers: { Host: `127.0.0.1:${gw.port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}
const json = (g: Got) => JSON.parse(g.body.toString("utf8")) as { error: string; why?: string };
const model = (title: string, payload: ModelPayload) => createItem(null, { kind: "model", title, payload });
const at = (id: string) => `/api/v2/model/${id}/cad`;

const door = model("Door frame", DOOR);
const plain = model("Two boards", { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] });
const off = structuredClone(DOOR);
off.parts[2].at = [70, 0, 630];
const refused = model("Door frame, top rail astray", off);

// A model without the CAD fields: a plain sentence, and the engine never starts for it.
const none = await get(at(plain.id));
assert.equal(none.status, 404);
assert.deepEqual(json(none), { error: NO_CAD, why: "plain" });
assert.equal(cadEngineState().started, false, "a plain model never starts the engine");

// The door: the engine's file, as the service makes it, with its key and its parts' hash.
const first = await get(at(door.id));
assert.equal(first.status, 200, first.body.toString().slice(0, 200));
assert.equal(first.headers["content-type"], "application/octet-stream");
assert.equal(first.headers.etag, `"${cadKey(DOOR)}"`);
assert.equal(first.headers["x-model-parts"], createHash("sha256").update(partsText(DOOR.parts)).digest("hex"), "the hash the viewer works out from the parts it draws");
assert.equal(first.headers["cache-control"], "private, no-cache");
assert.equal(Number(first.headers["content-length"]), first.body.byteLength);
const direct = await cadModel(DOOR);
assert.ok(direct.ok);
if (direct.ok) assert.ok(Buffer.from(direct.bytes).equals(first.body), "the very bytes the engine made");
const { info, arrays } = decodeCad(new Uint8Array(first.body));
assert.deepEqual(info.parts.map((p) => p.id), ["stile_l", "stile_r", "rail_t", "rail_b"]);
assert.ok(arrays.every((a) => a && a.index.length > 0));

// The screen already has it: 304, no body, and no work for the engine.
const jobs = cadEngineState().jobs;
const same = await get(at(door.id), { "If-None-Match": first.headers.etag as string });
assert.equal(same.status, 304);
assert.equal(same.body.byteLength, 0);
assert.equal(same.headers.etag, first.headers.etag);
assert.equal((await get(at(door.id), { "If-None-Match": `W/${first.headers.etag}, "something-else"` })).status, 304, "a weak or listed match is a match");
const changed = await get(at(door.id), { "If-None-Match": '"an-older-key"' });
assert.equal(changed.status, 200, "an older key gets the file");
assert.equal(cadEngineState().jobs, jobs, "answered from the cache: the engine wasn't asked again");
const head = await get(at(door.id), {}, "HEAD");
assert.equal(head.status, 200);
assert.equal(head.body.byteLength, 0);

// A joint that can't be made: the engine's plain sentence, as the bot was told it.
const no = await get(at(refused.id));
assert.equal(no.status, 422);
assert.deepEqual(json(no), { error: "Top rail doesn't touch Stile end-on; place it so its end butts against Stile's face.", why: "refused" });

// No such model: not found, nothing said about anything else.
assert.equal((await get(at("itm_nothing_here"))).status, 404);
assert.equal((await get("/api/v2/model/../cad")).status, 404);

// The doors. The phone (through Tailscale, so not "this PC") may read it, as it reads the model itself; the PC-only
// part of /api/v2 it may not.
const phone = { "X-Forwarded-For": "100.64.0.7", "Tailscale-User-Login": "someone@example.com" };
const fromPhone = await get(at(door.id), phone);
assert.equal(fromPhone.status, 200, "the phone gets the file");
assert.equal((await get("/api/v2/conversation", phone)).status, 404, "while the PC-only routes stay the PC's");
// an address the gateway isn't served at (a page whose own name was made to point here): nothing
const rebound = await get(at(door.id), { Host: `made-up.example:${gw.port}` });
assert.equal(rebound.status, 403);
assert.match(json(rebound).error, /This address is not one Tavi is served at/);
// Tavi's own browser never uses the gateway
assert.equal((await get(at(door.id), { [AGENT_HEADER]: "1" })).status, 403);
// read only: a POST builds nothing (without an Origin it is a program on this PC; with one there is no such route)
assert.equal((await get(at(door.id), {}, "POST")).status, 403);
assert.equal((await get(at(door.id), { Origin: `http://127.0.0.1:${gw.port}` }, "POST")).status, 404);

// The engine missing: its plain sentence, 503, and the viewer keeps the plain parts.
await stopCadEngine();
cadForTests.clearCache();
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
const missing = await get(at(door.id));
assert.equal(missing.status, 503);
assert.deepEqual(json(missing), { error: CAD_NOT_INSTALLED, why: "not-installed" });
cadForTests.setPackages();
await stopCadEngine();

console.log("CAD route: the engine's file with its key as ETag and its parts' hash, 304 without the engine, plain sentences for a refusal, a missing engine and a plain model, phone or PC like the model itself, never another address or Tavi's own browser, read only.");
await gw.stop();
