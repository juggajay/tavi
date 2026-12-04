import "../isolate.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { PassThrough, Readable, Writable } from "node:stream";
import { handleModelUpload, handlePictureUpload, handleV2 } from "../../src/gateway/api-v2.js";
import { askSave } from "../../src/gateway/modelLink.js";
import { createItem } from "../../src/store/items.js";
import { getDoc } from "../../src/files/library.js";
import { bus } from "../../src/events.js";
import { db } from "../../src/store/db.js";
import type { SurfaceCommand } from "../../src/shared/protocol.js";

const item = createItem(null, { kind: "model", title: "Fixture blue block", payload: { parts: [{ id: "block", name: "Block", material: "pine", stock: { type: "box", size: [100, 50, 50] }, at: [0, 0, 0] }] } });
const glb = (name: string) => {
  const json = Buffer.from(JSON.stringify({ asset: { version: "2.0" }, nodes: [{ name }], scenes: [{ nodes: [0] }], scene: 0 }).padEnd(128, " "));
  const body = Buffer.alloc(20 + json.length);
  body.write("glTF"); body.writeUInt32LE(2, 4); body.writeUInt32LE(body.length, 8);
  body.writeUInt32LE(json.length, 12); body.writeUInt32LE(0x4e4f534a, 16); json.copy(body, 20);
  return body;
};
const upload = async (body: Readable, request = "") => {
  let status = 0, data: { file: string; path: string } | undefined;
  await handleModelUpload(body as never, {} as never,
    new URL(`http://example.invalid/api/v2/upload?as=model&format=glb&item=${item.id}${request ? `&req=${request}` : ""}`),
    { send: (_res, code, result) => { status = code; data = result as typeof data; } });
  return { status, data };
};
const originals = [glb("Fixture A"), glb("Fixture B")];
const saved = await Promise.all(originals.map(body => upload(Readable.from([body]))));
assert.ok(saved.every(result => result.status === 200));
assert.equal(new Set(saved.map(result => result.data!.path)).size, 2);
saved.forEach((result, i) => assert.deepEqual(fs.readFileSync(getDoc(result.data!.file)!.path), originals[i]));

let request = "";
const capture = ({ cmd }: { cmd: SurfaceCommand }) => { if (cmd.cmd === "model_save") request = cmd.req; };
bus.on("surface", capture);
mock.timers.enable({ apis: ["setTimeout", "Date"], now: Date.now() });
try {
  const expiredSave = askSave(item.id, "fixture-phone", "glb", item.title, 1);
  mock.timers.tick(1);
  assert.equal(await expiredSave, null);
  let consumed = false;
  const expiredBody = Readable.from((async function* () { consumed = true; yield originals[0]; })());
  assert.equal((await upload(expiredBody, request)).status, 410);
  assert.equal(consumed, false, "expired requests are refused before reading or writing");

  // Let the deadline pass while the body is still arriving.
  const readingSave = askSave(item.id, "fixture-phone", "glb", item.title, 10);
  let finishBody!: () => void;
  const bodyGate = new Promise<void>(resolve => { finishBody = resolve; });
  const readingUpload = upload(Readable.from((async function* () { await bodyGate; yield originals[0]; })()), request);
  mock.timers.tick(10);
  assert.equal(await readingSave, null);
  finishBody();
  assert.equal((await readingUpload).status, 410);

  // Hold the disk write after an on-time upload has been accepted.
  const writeFile = fsp.writeFile;
  const removeFile = fsp.rm;
  const removed: string[] = [];
  let release!: () => void, entered!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const writing = new Promise<void>(resolve => { entered = resolve; });
  fsp.writeFile = (async (...args: Parameters<typeof writeFile>) => { entered(); await held; return writeFile(...args); }) as typeof writeFile;
  // Record cleanup without deleting scratch evidence.
  fsp.rm = (async target => { removed.push(String(target)); }) as typeof removeFile;
  syncBuiltinESMExports();
  try {
    const saving = askSave(item.id, "fixture-phone", "glb", item.title, 1000);
    const uploading = upload(Readable.from([originals[0]]), request);
    await writing;
    assert.equal((await upload(Readable.from([originals[0]]), request)).status, 410, "a second upload cannot claim an in-progress request");
    mock.timers.tick(1000);
    const botResult = await saving;
    release();
    const result = await uploading;
    assert.equal(botResult, null, "the save deadline still applies during writing");
    assert.equal(result.status, 410);
    assert.ok(removed.some(name => name.endsWith(".part")), "expired staging is cleaned");
    assert.ok(removed.some(name => name.endsWith(".glb")), "the reserved destination is released");
    assert.equal((db.prepare("SELECT COUNT(*) AS count FROM docs").get() as { count: number }).count, 2, "expired output is never indexed");
  } finally { release(); fsp.writeFile = writeFile; fsp.rm = removeFile; syncBuiltinESMExports(); }

  const saving = askSave(item.id, "fixture-phone", "glb", item.title, 1000);
  const successful = await upload(Readable.from([originals[0]]), request);
  assert.equal(successful.status, 200);
  assert.equal((await saving)?.file, successful.data!.file);
  assert.equal((await upload(Readable.from([originals[0]]), request)).status, 410, "a completed request cannot save twice");

  // Expiry after rename, while the library is reading file metadata, must remove the index as well.
  const lstat = fsp.lstat;
  let releaseIndex!: () => void, enteredIndex!: () => void;
  const indexGate = new Promise<void>(resolve => { releaseIndex = resolve; });
  const indexing = new Promise<void>(resolve => { enteredIndex = resolve; });
  const indexCleanup: string[] = [];
  const count = () => (db.prepare("SELECT COUNT(*) AS count FROM docs").get() as { count: number }).count;
  const beforeIndex = count();
  fsp.lstat = (async (...args: Parameters<typeof lstat>) => { enteredIndex(); await indexGate; return lstat(...args); }) as typeof lstat;
  fsp.rm = (async target => { indexCleanup.push(String(target)); }) as typeof removeFile;
  syncBuiltinESMExports();
  try {
    const timedSave = askSave(item.id, "fixture-phone", "glb", item.title, 1000);
    const timedUpload = upload(Readable.from([originals[0]]), request);
    await indexing;
    mock.timers.tick(1000);
    assert.equal(await timedSave, null);
    releaseIndex();
    assert.equal((await timedUpload).status, 410);
    assert.equal(count(), beforeIndex, "index rows made after expiry are removed");
    assert.ok(indexCleanup.some(name => name.endsWith(".glb")));
  } finally { releaseIndex(); fsp.lstat = lstat; fsp.rm = removeFile; syncBuiltinESMExports(); }

  fsp.writeFile = (async () => { throw new Error("Fixture model write failed"); }) as typeof writeFile;
  syncBuiltinESMExports();
  try {
    const failedSave = askSave(item.id, "fixture-phone", "glb", item.title, 1000);
    assert.equal((await upload(Readable.from([originals[0]]), request)).status, 400);
    assert.equal(await failedSave, null, "disk failure settles the save without waiting for its deadline");
  } finally { fsp.writeFile = writeFile; syncBuiltinESMExports(); }
} finally { mock.timers.reset(); bus.off("surface", capture); }

const originalStream = fs.createWriteStream;
try {
  for (const highWaterMark of [16, 4096]) {
    fs.createWriteStream = (() => new Writable({ highWaterMark, write(_chunk, _encoding, callback) {
      setImmediate(() => callback(Object.assign(new Error("Fixture disk full"), { code: "ENOSPC" })));
    } })) as unknown as typeof fs.createWriteStream;
    syncBuiltinESMExports();
    for (const kind of ["attachment", "photo", "sketch"] as const) {
      let status = 0;
      const req = Object.assign(Readable.from([Buffer.alloc(1024, 65)]), { method: "POST", headers: { "x-file-name": "fixture-note.txt" } });
      const h = { sameOrigin: () => true, readBody: async () => "", send: (_res: unknown, code: number) => { status = code; } };
      const url = new URL("http://example.invalid/api/v2/upload");
      if (kind === "attachment") await handleV2(req as never, {} as never, url, h);
      else await handlePictureUpload(req as never, {} as never, url, h, kind);
      assert.equal(status, 400, `${kind} write failure returns a response, with or without backpressure`);
    }
    const stalled = Object.assign(new PassThrough(), { method: "POST", headers: { "x-file-name": "fixture-stalled.txt" } });
    let stalledStatus = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const handling = handleV2(stalled as never, {} as never, new URL("http://example.invalid/api/v2/upload"), {
        sameOrigin: () => true, readBody: async () => "", send: (_res, code) => { stalledStatus = code; },
      });
      stalled.write(Buffer.alloc(1024, 65));
      await Promise.race([handling, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Fixture upload stalled after disk error")), 2000); })]);
      assert.equal(stalledStatus, 400, "disk failure responds even while the client has more data pending");
      assert.equal(stalled.destroyed, false, "the request connection remains available for the error reply");
    } finally { clearTimeout(timer); stalled.end(); stalled.destroy(); }
  }
  fs.createWriteStream = (() => new Writable({ write(_chunk, _encoding, callback) { callback(); } })) as unknown as typeof fs.createWriteStream;
  syncBuiltinESMExports();
  for (const kind of ["attachment", "photo"] as const) {
    const megabyte = Buffer.alloc(1024 * 1024, 65);
    const req = Object.assign(Readable.from((function* () { for (let n = 0; n < 51; n++) yield megabyte; })()), { method: "POST", headers: { "x-file-name": "fixture-large.txt" } });
    let status = 0, error = "";
    const h = { sameOrigin: () => true, readBody: async () => "", send: (_res: unknown, code: number, data: unknown) => { status = code; error = (data as { error: string }).error; } };
    const url = new URL("http://example.invalid/api/v2/upload");
    if (kind === "attachment") await handleV2(req as never, {} as never, url, h);
    else await handlePictureUpload(req as never, {} as never, url, h, kind);
    assert.equal(status, 400);
    assert.match(error, /over 50 MB/, "the original upload size limit still applies");
  }
} finally { fs.createWriteStream = originalStream; syncBuiltinESMExports(); }
console.log("Concurrent files retain their bytes; requested saves have one outcome; stream failures return errors");
