// Bring in your Apple Health history, once, on this PC:
//
//   node scripts/body/import-apple-export.mjs <path to export.xml> [--since 2024-01-01] [--dry-run]
//
// On the iPhone: Health, your picture at the top, Export All Health Data; send the zip to the PC and unzip it. The
// file is apple_health_export/export.xml (often several GB). It is read as a stream, a tag at a time, so memory stays
// flat however big it is. Sleep, resting pulse, the recovery measure, steps (one source a day, the Watch first),
// activity, weight and workouts go into Tavi's daily record by the same path as the daily packet: a day already there
// is replaced, kind by kind, and a weight you typed for a day is kept. --dry-run reads it and says what it found,
// changing nothing. It writes to the data folder Tavi uses (the same run settings as the app).
import { createReadStream, existsSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { register } from "tsx/esm/api";

register();
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const dry = args.includes("--dry-run");
const at = args.indexOf("--since"), since = at >= 0 ? args[at + 1] : undefined;
const file = args.find((a, i) => !a.startsWith("--") && !(at >= 0 && i === at + 1));
const use = "Use: node scripts/body/import-apple-export.mjs <path to export.xml> [--since 2024-01-01] [--dry-run]";
if (!file) { console.log(use); process.exit(1); }
if (since !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(since)) { console.log("Write --since as 2024-01-01."); process.exit(1); }
if (!existsSync(file) || !statSync(file).isFile()) { console.log(`There is no file at ${file}. Unzip the export and give the path to export.xml.`); process.exit(1); }

try {
  const { readAppleExport, summaryWords } = await import("../../src/body/apple-export.ts");
  console.log(`Reading ${path.basename(file)} (${(statSync(file).size / 1048576).toFixed(0)} MB)...`);
  const { days, summary } = await readAppleExport(createReadStream(file, { highWaterMark: 1 << 20 }), { since });
  console.log(summaryWords(summary));
  if (dry) { console.log("Dry run: nothing was changed."); process.exit(0); }
  if (!days.length) process.exit(0);
  // The data folder Tavi uses, from the same run settings as the app (never a folder outside this project).
  const configuration = createRequire(import.meta.url)("../setup/config.cjs");
  const config = configuration.loadRun(process.env, root);
  process.env.LH_DATA_DIR = config.folder;
  process.env.LH_V3_DATA = config.folder;
  const { keepHistory, packetWords } = await import("../../src/body/packet.ts");
  const took = keepHistory(days);
  console.log(packetWords(took).replace(/^Took/, "Kept"));
  console.log(`In ${path.relative(root, config.folder) || config.folder}. Open Health, Body on the PC to see it.`);
  process.exit(0);
} catch (error) {
  console.log(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
