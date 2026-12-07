// Fetches the Australian food data onto this PC and converts it (run at set-up, or again to refresh):
//   node scripts/eating/fetch-food-data.mjs [--data <data folder>] [--from <folder holding the .xlsx files>]
// It reads FSANZ's two download pages, finds the three workbooks by their file names (or link words, when a re-issued
// file is renamed), downloads them into <data>/food-data/downloads, and writes <data>/food-data/reference-<time>.db with
// current.json naming it (a running Tavi picks the new file up by itself; an older file it still has open is left and
// removed next time). --from converts files already on the PC instead of downloading. It never opens the main
// database. The files' licence is share-alike: they stay in the data folder and are never committed.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildReference, DataProblem, mapMeasures, mapProfiles, mergeFoods, readWorkbook, ROOT, type Log, type Sources } from "./reference-build.js";

export const PAGES = {
  afcd: "https://www.foodstandards.gov.au/science-data/food-nutrient-databases/afcd/australian-food-composition-database-download-excel-files",
  ausnut: "https://www.foodstandards.gov.au/science-data/food-nutrient-databases/ausnut/data-files",
} as const;
export const LICENCE = "https://www.foodstandards.gov.au/science-data/monitoringnutrients/afcd/datauserlicenceagreement";
type Wanted = { id: "afcd-profiles" | "ausnut-profiles" | "ausnut-measures"; page: keyof typeof PAGES; title: string; file: RegExp; words: RegExp };
export const WANTED: Wanted[] = [
  { id: "ausnut-profiles", page: "ausnut", title: "AUSNUT 2023 food nutrient profiles", file: /ausnut[\s_-]*2023.*food[\s_-]*nutrient[\s_-]*profiles/i, words: /^food nutrient profiles\b/i },
  { id: "ausnut-measures", page: "ausnut", title: "AUSNUT 2023 food measures", file: /ausnut[\s_-]*2023.*food[\s_-]*measures/i, words: /food measures\b/i },
  { id: "afcd-profiles", page: "afcd", title: "AFCD Release 3 nutrient profiles", file: /afcd.*release[\s_-]*3.*nutrient[\s_-]*profiles/i, words: /^nutrient profiles\b/i },
];
/** The site answers a browser-like request; nothing personal is sent. */
const HEADERS = { "User-Agent": "Mozilla/5.0 (Tavi food data set-up)", Accept: "text/html,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*" };
const MAX_BYTES = 60 * 1024 * 1024;

export type Link = { href: string; file: string; words: string };
const decode = (s: string) => s.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&ndash;|&#8211;/g, "–").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
/** Every link to an Excel file on a page, with its file name and its words. */
export function excelLinks(html: string, page: string): Link[] {
  const out: Link[] = [];
  for (const m of html.matchAll(/<a\b[^>]*\bhref\s*=\s*"([^"]+\.xlsx(?:\?[^"]*)?)"[^>]*>([\s\S]*?)<\/a>/gi)) {
    let href: string;
    try { href = new URL(decode(m[1]), page).href; } catch { continue; }
    const last = new URL(href).pathname.split("/").at(-1) ?? "";
    let file = last; try { file = decodeURIComponent(last); } catch { /* as written */ }
    out.push({ href, file, words: decode(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim() });
  }
  return out;
}
/** The link for one wanted file: by its file name, else by its link words; none is a clear stop. */
export function chooseLink(links: Link[], want: Wanted, log: Log): Link {
  const byFile = links.filter(l => want.file.test(l.file)), byWords = links.filter(l => want.words.test(l.words));
  const chosen = byFile[0] ?? byWords[0];
  if (!chosen) throw new DataProblem(`Couldn't find the link to the ${want.title} on ${PAGES[want.page]}. The Excel links there are: ${links.map(l => `"${l.words}" (${l.file})`).join("; ") || "none"}. FSANZ may have moved the file: download it by hand and run this again with --from <folder>.`);
  if (byFile.length > 1) log(`  (${byFile.length} links matched the ${want.title}; the first was used)`);
  log(`${want.title}: ${chosen.file}`);
  return chosen;
}

type Fetcher = typeof fetch;
async function getPage(url: string, fetcher: Fetcher) {
  const r = await fetcher(url, { headers: HEADERS, redirect: "follow" });
  if (!r.ok) throw new DataProblem(`${url} answered ${r.status}. Try again later, or download the files by hand and use --from.`);
  return r.text();
}
async function download(url: string, to: string, fetcher: Fetcher) {
  const r = await fetcher(url, { headers: HEADERS, redirect: "follow" });
  if (!r.ok) throw new DataProblem(`${url} answered ${r.status}.`);
  const bytes = Buffer.from(await r.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new DataProblem(`${url} is larger than expected (${Math.round(bytes.length / 1048576)} MB); stopped.`);
  if (bytes.subarray(0, 4).toString("latin1") !== "PK\u0003\u0004") throw new DataProblem(`${url} did not send an Excel workbook (the site may have sent a web page instead).`);
  writeFileSync(`${to}.part`, bytes); renameSync(`${to}.part`, to);
  return { bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/** The data folder: --data, else LH_DATA_DIR, else data-v3 beside the code if there is one, else data. */
export function dataFolder(arg?: string) {
  if (arg) return path.resolve(arg);
  if (process.env.LH_DATA_DIR) return path.resolve(process.env.LH_DATA_DIR);
  const v3 = path.join(ROOT, "data-v3");
  return existsSync(v3) ? v3 : path.join(ROOT, "data");
}
export const foodFolder = (data: string) => path.join(data, "food-data");

/** Fetch (or take from a folder), convert, and point current.json at the new file. */
export async function fetchFoodData(o: { data: string; from?: string; fetcher?: Fetcher; python?: string; log?: Log; now?: Date; minFoods?: number; minMeasures?: number }) {
  const log = o.log ?? (line => console.log(line)), fetcher = o.fetcher ?? fetch, now = o.now ?? new Date();
  const folder = foodFolder(o.data), downloads = path.join(folder, "downloads");
  mkdirSync(downloads, { recursive: true });
  const files: Record<Wanted["id"], { path: string; source: Sources[number] }> = {} as never;
  if (o.from) {
    const here = readdirSync(o.from).filter(n => /\.xlsx$/i.test(n));
    for (const want of WANTED) {
      const name = here.find(n => want.file.test(n)) ?? here.find(n => want.file.test(n.replace(/^afcd-r3-/i, "AFCD Release 3 - ").replace(/^ausnut-2023-/i, "AUSNUT 2023 - ")));
      if (!name) throw new DataProblem(`No file for the ${want.title} in ${o.from}. Its workbooks: ${here.join(", ") || "none"}.`);
      const p = path.join(o.from, name), bytes = readFileSync(p);
      files[want.id] = { path: p, source: { file: name, title: want.title, bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"), from: "a folder on this PC" } };
      log(`${want.title}: ${name}`);
    }
  } else {
    const pages: Partial<Record<keyof typeof PAGES, Link[]>> = {};
    for (const want of WANTED) {
      pages[want.page] ??= excelLinks(await getPage(PAGES[want.page], fetcher), PAGES[want.page]);
      const link = chooseLink(pages[want.page]!, want, log);
      const to = path.join(downloads, `${want.id}.xlsx`);
      const got = await download(link.href, to, fetcher);
      log(`  downloaded ${Math.round(got.bytes / 1024)} KB`);
      files[want.id] = { path: to, source: { file: link.file, title: want.title, bytes: got.bytes, sha256: got.sha256, from: link.href } };
    }
  }
  const ausnut = mapProfiles(await readWorkbook(files["ausnut-profiles"].path, o.python), files["ausnut-profiles"].source.file, "ausnut", log, o.minFoods);
  const measures = mapMeasures(await readWorkbook(files["ausnut-measures"].path, o.python), files["ausnut-measures"].source.file, log, o.minMeasures);
  const afcd = mapProfiles(await readWorkbook(files["afcd-profiles"].path, o.python), files["afcd-profiles"].source.file, "afcd", log, o.minFoods);
  const foods = mergeFoods(ausnut, afcd);
  log(`${foods.length} foods in all (${ausnut.length} from AUSNUT 2023, ${foods.length - ausnut.length} more from AFCD Release 3).`);
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const file = `reference-${stamp}.db`, out = path.join(folder, file);
  if (existsSync(out)) rmSync(out);
  const built = buildReference(out, foods, measures, WANTED.map(w => files[w.id].source), now);
  const current = { file, built_at: now.toISOString(), foods: built.foods, measures: built.measures, sources: WANTED.map(w => files[w.id].source) };
  writeFileSync(path.join(folder, "current.json.part"), JSON.stringify(current, null, 2)); renameSync(path.join(folder, "current.json.part"), path.join(folder, "current.json"));
  for (const old of readdirSync(folder).filter(n => /^reference-.*\.db$/.test(n) && n !== file)) {
    try { rmSync(path.join(folder, old)); } catch { log(`  (${old} is still open in a running Tavi; it is removed next time)`); }
  }
  log(`Done: ${built.foods} foods and ${built.measures} portion measures in ${out}.`);
  return current;
}

/* ---------- run as a script ---------- */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), arg = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
  const data = dataFolder(arg("--data"));
  console.log(`Australian food data for Tavi, into ${foodFolder(data)}`);
  console.log(`Based on Australian food composition data, FSANZ (AFCD Release 3 and AUSNUT 2023), under FSANZ's data user licence: ${LICENCE}`);
  try {
    if (!existsSync(data) || !statSync(data).isDirectory()) throw new DataProblem(`The data folder ${data} isn't there. Give it with --data <folder>.`);
    await fetchFoodData({ data, from: arg("--from") });
  } catch (error) {
    console.error(error instanceof DataProblem ? `Stopped: ${error.message}` : error);
    process.exitCode = 1;
  }
}
