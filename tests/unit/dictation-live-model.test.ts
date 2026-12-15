import { TEST_DIR } from "../isolate.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { getSettings } from "../../src/store/settings.js";
// @ts-expect-error The script is plain JavaScript.
import { getLiveDictation, PINNED, Stop } from "../../scripts/get-live-dictation.mjs";

// scripts/get-live-dictation.mjs with a small made-up archive in place of the real one: it is checked against its
// pinned hash and size before anything is unpacked, only the named files are kept, and the setting names their folder.
assert.equal(Object.keys(PINNED.files).length, 5); assert.match(PINNED.url, /^https:\/\/github\.com\/k2-fsa\/sherpa-onnx\/releases\/download\/asr-models\//);
const made = path.join(TEST_DIR, "made"), folder = "made-up-model", files: Record<string, number> = {};
mkdirSync(path.join(made, folder), { recursive: true });
for (const [name, text] of [["encoder-made-up.int8.onnx", "first part"], ["decoder-made-up.int8.onnx", "second"], ["joiner-made-up.int8.onnx", "third"], ["tokens.txt", "a 1\nb 2\n"], ["bpe.model", "made-up"]] as const) {
  writeFileSync(path.join(made, folder, name), text); files[name] = text.length;
}
writeFileSync(path.join(made, folder, "encoder-made-up.onnx"), "not kept");
const archive = path.join(made, "made-up.tar.bz2");
const tar = process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
assert.equal(spawnSync(tar, ["-cjf", archive, "-C", made, folder]).status, 0);
const bytes = readFileSync(archive), pinned = { url: "https://made-up.example.test/model.tar.bz2", sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length, folder, files };
const data = TEST_DIR, place = path.join(data, "live-words"), lines: string[] = [];
const log = (line: string) => lines.push(line);
const leftovers = () => readdirSync(data).filter(name => name.startsWith("live-words-"));

getSettings(); // (the database, as a Tavi that has started once has)
// A changed archive is never unpacked, nor one larger than the pinned size.
let asked: string[] = [];
const serve = (body: Buffer) => async (url: string) => { asked.push(url); return new Response(new Uint8Array(body)); };
await assert.rejects(getLiveDictation({ data, fetcher: serve(Buffer.concat([bytes.subarray(0, -1), Buffer.from([bytes.at(-1)! ^ 1])])), pinned, log }), (e: Error) => e instanceof Stop && /pinned SHA-256/.test(e.message));
await assert.rejects(getLiveDictation({ data, fetcher: serve(Buffer.concat([bytes, Buffer.alloc(10)])), pinned, log }), (e: Error) => e instanceof Stop && /larger/.test(e.message));
await assert.rejects(getLiveDictation({ data, fetcher: async () => new Response("gone", { status: 404 }), pinned, log }), (e: Error) => e instanceof Stop && /answered 404/.test(e.message));
await assert.rejects(getLiveDictation({ data, fetcher: serve(bytes), pinned: { ...pinned, files: { ...files, "missing.onnx": 3 } }, log }), (e: Error) => e instanceof Stop && /Unpacking failed|did not come out/.test(e.message));
await assert.rejects(getLiveDictation({ data: path.join(TEST_DIR, "elsewhere"), fetcher: serve(bytes), pinned, log }), (e: Error) => e instanceof Stop && /Start Tavi once first/.test(e.message));
assert.equal(existsSync(place), false); assert.equal(getSettings()["dictation.live_model"], ""); assert.deepEqual(leftovers(), []);
assert.deepEqual(asked, Array(3).fill(pinned.url), "No download without a Tavi database.");

// The real thing: the five files, nothing else, and the setting.
asked = [];
assert.equal(await getLiveDictation({ data, fetcher: serve(bytes), pinned, log }), place);
assert.deepEqual(readdirSync(place).sort(), Object.keys(files).sort());
assert.equal(readFileSync(path.join(place, "joiner-made-up.int8.onnx"), "utf8"), "third");
assert.equal(getSettings()["dictation.live_model"], place); assert.deepEqual(leftovers(), []);
// Again from a file he downloaded himself: no download, and his file is left where it was.
assert.equal(await getLiveDictation({ data, from: archive, fetcher: serve(Buffer.alloc(0)), pinned, log }), place);
assert.deepEqual(asked, [pinned.url]); assert.equal(existsSync(archive), true);
console.log("Live words model set-up: pinned archive only, five files kept, the setting written.");
