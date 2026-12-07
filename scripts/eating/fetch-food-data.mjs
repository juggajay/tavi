// Fetches the Australian food data (AFCD Release 3 and AUSNUT 2023, from FSANZ) onto this PC and converts it for the
// food log. Run once at set-up, and again whenever FSANZ re-issues the files. The work is in src/eating/fetch.ts.
//   node scripts/eating/fetch-food-data.mjs                 download from foodstandards.gov.au
//   node scripts/eating/fetch-food-data.mjs --from <folder>  convert workbooks already downloaded by hand
//   add --data <folder> to choose the data folder (otherwise LH_DATA_DIR, else data-v3, else data)
// The files are share-alike: they stay in the data folder and are never committed.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const r = spawnSync(process.execPath, ["--import", "tsx", "--no-warnings", path.join(root, "src", "eating", "fetch.ts"), ...process.argv.slice(2)], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
