// Fetches the streaming speech model that shows a spoken message's words while he speaks (src/hq/dictation-live.ts),
// and points Tavi at it. Run once on the PC:
//   node scripts/get-live-dictation.mjs                    download it from the sherpa-onnx releases on GitHub
//   node scripts/get-live-dictation.mjs --from <archive>   use the .tar.bz2 downloaded by hand
//   add --data <folder> to choose the data folder (otherwise LH_DATA_DIR, else data-v3, else data)
// The archive (310 MB) must match its pinned SHA-256; only the five files used (71 MB) are kept, in <data>/live-words,
// and the dictation.live_model setting names that folder. The model is Apache-2.0 (k2-fsa, trained on LibriSpeech): it
// stays in the data folder and is never committed. The engine is the optional package sherpa-onnx-node, put in with
// the others by npm. Nothing is sent but the download's own request.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NAME = "sherpa-onnx-streaming-zipformer-en-2023-06-26";
export const PINNED = {
  url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${NAME}.tar.bz2`,
  sha256: "639e25b578e9e997131402199419c13a941f8e4e198e2da1ce57dbf5cf401282",
  bytes: 310_414_022,
  folder: NAME,
  /** The files kept, with their sizes in the archive. */
  files: {
    "encoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx": 70_108_816,
    "decoder-epoch-99-avg-1-chunk-16-left-128.int8.onnx": 540_688,
    "joiner-epoch-99-avg-1-chunk-16-left-128.int8.onnx": 259_416,
    "tokens.txt": 5_048,
    "bpe.model": 244_865,
  },
};
export class Stop extends Error {}

/** The data folder: --data, else LH_DATA_DIR, else data-v3 beside the code if there is one, else data. */
export function dataFolder(arg) {
  if (arg) return path.resolve(arg);
  if (process.env.LH_DATA_DIR) return path.resolve(process.env.LH_DATA_DIR);
  const v3 = path.join(ROOT, "data-v3");
  return existsSync(v3) ? v3 : path.join(ROOT, "data");
}
/** Windows' own tar reads .tar.bz2 (another tar on the path may read "C:" as a remote machine). */
const tar = () => process.platform === "win32" ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";

/** Download (or take --from), check, unpack the five files into <data>/live-words, and write the setting. */
export async function getLiveDictation({ data, from, fetcher = fetch, pinned = PINNED, log = line => console.log(line) }) {
  const db = path.join(data, "harness.db");
  if (!existsSync(db)) throw new Stop(`There is no Tavi database in ${data}. Start Tavi once first, or choose its data folder with --data.`);
  const place = path.join(data, "live-words"), work = mkdtempSync(path.join(data, "live-words-"));
  try {
    let archive = from && path.resolve(from);
    if (archive) { if (!existsSync(archive)) throw new Stop(`${archive} isn't there.`); }
    else {
      archive = path.join(work, `${pinned.folder}.tar.bz2`);
      log(`Downloading the live words model (${Math.round(pinned.bytes / 1e6)} MB) from ${new URL(pinned.url).host}…`);
      const r = await fetcher(pinned.url, { redirect: "follow" });
      if (!r.ok || !r.body) throw new Stop(`${pinned.url} answered ${r.status}. Try again later, or download it by hand and use --from.`);
      let got = 0;
      const cap = new Transform({ transform(chunk, _encoding, done) { got += chunk.length; done(got > pinned.bytes ? new Stop(`The download is larger than the model should be; stopped.`) : null, chunk); } });
      await pipeline(Readable.fromWeb(r.body), cap, createWriteStream(archive));
    }
    // The pinned archive only: a changed or damaged one is never unpacked.
    if (statSync(archive).size !== pinned.bytes) throw new Stop(`${path.basename(archive)} is not the expected size (${pinned.bytes} bytes); nothing was changed.`);
    const hash = createHash("sha256");
    await pipeline(createReadStream(archive), hash);
    if (hash.digest("hex") !== pinned.sha256) throw new Stop(`${path.basename(archive)} does not match the pinned SHA-256; nothing was changed.`);
    log("The archive matches. Unpacking the five files used…");
    const out = path.join(work, "out"); mkdirSync(out);
    const names = Object.keys(pinned.files), unpacked = spawnSync(tar(), ["-xjf", archive, "-C", out, ...names.map(name => `${pinned.folder}/${name}`)], { encoding: "utf8", windowsHide: true });
    if (unpacked.error || unpacked.status !== 0) throw new Stop(`Unpacking failed: ${(unpacked.error?.message ?? unpacked.stderr ?? "").trim() || `tar ended with ${unpacked.status}`}`);
    for (const [name, size] of Object.entries(pinned.files)) {
      const file = path.join(out, pinned.folder, name);
      if (!existsSync(file) || statSync(file).size !== size) throw new Stop(`${name} did not come out of the archive as expected; nothing was changed.`);
    }
    mkdirSync(place, { recursive: true });
    for (const name of names) renameSync(path.join(out, pinned.folder, name), path.join(place, name));
    // Read on each use by the running Tavi: the next spoken message on a freshly opened page shows its words live.
    const store = new DatabaseSync(db);
    try {
      store.exec("PRAGMA busy_timeout = 10000");
      store.prepare("INSERT INTO settings (key, value) VALUES ('dictation.live_model', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(place);
    } finally { store.close(); }
    log(`Done: ${place} (${Math.round(names.reduce((sum, name) => sum + pinned.files[name], 0) / 1e6)} MB), and Tavi is set to use it.`);
    const require = createRequire(path.join(ROOT, "package.json")), engine = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
    try { require.resolve("sherpa-onnx-node"); require.resolve(`${engine}/package.json`); }
    catch { log(`The engine package isn't installed yet: run "npm install" in ${ROOT} (it adds sherpa-onnx-node and ${engine}). Until then, speaking a message works as before.`); }
    return place;
  } finally { rmSync(work, { recursive: true, force: true }); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2), option = name => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };
  try { await getLiveDictation({ data: dataFolder(option("--data")), from: option("--from") }); }
  catch (error) { console.error(error instanceof Stop ? error.message : error); process.exitCode = 1; }
}
