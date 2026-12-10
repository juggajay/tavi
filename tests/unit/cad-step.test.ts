// A model as a STEP file from the CAD engine (src/cad/service.ts cadStep): read back through the engine, the same number
// of solids as parts (dowels too) with each volume within 0.01 mm³ of the engine's own; the console kept quiet; a
// plain sentence when it can't be made. Then the route beside /cad (GET /api/v2/model/<item>/step, the same doors), and
// save_model's 'step', which keeps it in the models folder without the app. Through the real worker; made-up models.
import "../isolate.js"; // first
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { startGateway } from "../gateway.js";
import { modelTools } from "../../src/brain/modelTools.js";
import { newTurn, newTurnCtx } from "../../src/brain/turn.js";
import { loadReplicad } from "../../src/cad/oc.js";
import { stepName } from "../../src/cad/route.js";
import { CAD_NOT_INSTALLED, cadForTests, cadKey, cadModel, cadStep, stopCadEngine } from "../../src/cad/service.js";
import { getDoc } from "../../src/files/library.js";
import { createItem } from "../../src/store/items.js";
import type { ModelPayload } from "../../src/shared/protocol.js";
import { CASES, DOOR, TABLE } from "./cad-fixtures.js";

// the engine in this process too, to read the files back as a CAD program would
const { R } = await loadReplicad();
async function readBack(bytes: Uint8Array) {
  const shape = await R.importSTEP(new Blob([new Uint8Array(bytes)]));
  const solids = (shape as unknown as { solids: { delete(): void }[] }).solids;
  const volumes = solids.map((s) => R.measureVolume(s as never)).sort((a, b) => a - b);
  for (const s of solids) s.delete();
  shape.delete();
  return volumes;
}

// The console stays quiet while the engine writes and reads its STEP files.
const said: string[] = [];
const keep = { log: console.log, info: console.info, warn: console.warn, error: console.error };
console.log = console.info = console.warn = console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
const table = await cadStep(TABLE);
const dowelled = await cadStep(CASES.dowels);
Object.assign(console, keep);
assert.deepEqual(said, [], "nothing printed");

for (const [name, m, r] of [["table", TABLE, table], ["dowelled rail", CASES.dowels, dowelled]] as const) {
  assert.ok(r.ok, `${name}: ${r.ok ? "" : r.error}`);
  const text = Buffer.from(r.bytes).toString("latin1");
  assert.match(text, /^ISO-10303-21;/);
  assert.match(text, /SI_UNIT\(\.MILLI\.,\.METRE\.\)/, "millimetres");
  const info = await cadModel(m);
  assert.ok(info.ok);
  const want = info.info.parts.map((p) => p.volume).sort((a, b) => a - b);
  const got = await readBack(r.bytes);
  assert.equal(got.length, want.length, `${name}: a solid for every part`);
  // (the engine's file gives volumes to 0.001 mm³; the check the worker made is on the exact ones)
  got.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 0.01, `${name}: solid ${i} is ${v} mm³, the engine's ${want[i]}`));
  assert.equal(r.check.solids, want.length);
  assert.ok(r.check.worst_mm3 < 0.01);
  // each part by its name
  for (const p of info.info.parts.filter((x) => !x.made)) assert.ok(text.includes(`'${p.name}'`), `${name}: ${p.name} named`);
}
assert.equal(table.ok && table.check.solids, 9);
const dowels = await cadModel(CASES.dowels);
assert.ok(dowels.ok && dowelled.ok && dowelled.check.solids === dowels.info.parts.length && dowels.info.parts.some((p) => p.made));
// kept: the same model again is not worked out again
const again = await cadStep(TABLE);
assert.ok(again.ok && again.cached);

// A model without the CAD fields has a STEP file too (its plain boards as solids), made only when asked for.
const plain: ModelPayload = { parts: [{ id: "a", name: "Leg", material: "pine", stock: { type: "box", size: [90, 90, 600] } }, { id: "b", name: "Rail", material: "pine", stock: { type: "box", size: [400, 45, 90] }, at: [90, 20, 300] }] };
const plainStep = await cadStep(plain);
assert.ok(plainStep.ok);
assert.deepEqual(await readBack(plainStep.bytes), [400 * 45 * 90, 90 * 90 * 600]);

// Can't be made: the plain sentence (a joint that can't be made; the engine not to be had).
const meet: ModelPayload = {
  parts: [
    { id: "post", name: "Post", material: "oak", stock: { type: "box", size: [45, 45, 700] } },
    { id: "a", name: "Left rail", material: "oak", stock: { type: "box", size: [300, 22, 70] }, at: [-300, 11.5, 300], joints: [{ kind: "tenon", mate: "post", length: 40 }] },
    { id: "b", name: "Right rail", material: "oak", stock: { type: "box", size: [300, 22, 70] }, at: [45, 11.5, 300], joints: [{ kind: "tenon", mate: "post", length: 40 }] },
  ],
};
const refused = await cadStep(meet);
assert.deepEqual(refused, { ok: false, why: "refused", error: "Right rail's 40 tenon would meet Left rail's tenon inside Post; make it 3 or shorter, or leave length out and it is shortened to clear." });
cadForTests.setPackages({ oc: "replicad-opencascadejs-not-installed" });
cadForTests.clearCache();
assert.deepEqual(await cadStep(DOOR), { ok: false, why: "not-installed", error: CAD_NOT_INSTALLED });
cadForTests.setPackages();
cadForTests.clearCache();

// The route beside /cad: the file with its name, its key as the ETag (304 without the engine), the plain sentence.
const gw = await startGateway({ seed: false });
type Got = { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer };
const get = (path: string, headers: Record<string, string> = {}): Promise<Got> =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: gw.port, path, headers: { Host: `127.0.0.1:${gw.port}`, ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
const tableItem = createItem(null, { kind: "model", title: "Oak table × 1100", payload: TABLE });
const got = await get(`/api/v2/model/${tableItem.id}/step`);
assert.equal(got.status, 200, got.body.toString().slice(0, 200));
assert.equal(got.headers["content-type"], "model/step");
assert.equal(got.headers["content-disposition"], 'attachment; filename="Oak table x 1100.step"');
assert.equal(got.headers.etag, `"step-${cadKey(TABLE)}"`);
assert.match(got.body.toString("latin1"), /^ISO-10303-21;/);
assert.equal((await get(`/api/v2/model/${tableItem.id}/step`, { "If-None-Match": got.headers.etag as string })).status, 304);
const meetItem = createItem(null, { kind: "model", title: "Post and rails", payload: meet });
const no = await get(`/api/v2/model/${meetItem.id}/step`);
assert.equal(no.status, 422);
assert.equal(JSON.parse(no.body.toString()).error, refused.ok ? "" : refused.error);
assert.equal((await get(`/api/v2/model/itm_nothing_here/step`)).status, 404);
assert.equal(stepName('Shelf: "A" / B'), "Shelf A B.step");

// save_model 'step': kept in the models folder, no app needed.
const tools = modelTools({ ...newTurnCtx(), turn: newTurn() });
const save = tools.find((t) => t.name === "save_model")!;
const out = JSON.parse(((await save.handler({ item: tableItem.id, as: "step" }, {})) as { content: { text: string }[] }).content[0].text);
assert.equal(out.saved, "Oak table x 1100.step", JSON.stringify(out));
const doc = getDoc(out.file);
assert.ok(doc && existsSync(doc.path));
assert.match(readFileSync(doc!.path, "latin1"), /^ISO-10303-21;/);
const bad = JSON.parse(((await save.handler({ item: meetItem.id, as: "step" }, {})) as { content: { text: string }[] }).content[0].text);
assert.equal(bad.error, refused.ok ? "" : refused.error);

await stopCadEngine();
console.log("cad-step: ok");
await gw.stop();
