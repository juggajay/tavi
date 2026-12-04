import { mkdir, mkdtemp, realpath, lstat, rm, writeFile, copyFile } from "node:fs/promises";
import path from "node:path";
import { constants, existsSync } from "node:fs";
import { DATA_DIR, db } from "../store/db.js";
import { getDoc, getFolder, MODELS_DIR, registerMadeFile } from "../files/library.js";
import { fileAccess } from "../hq/ownership.js";
import { filePython } from "../files/python.js";
import { createItem, publishItem } from "../store/items.js";
import type { TurnInfo } from "../brain/turn.js";
import { SPREADSHEET, WORD } from "./shape.js";

export const OFFICE_DIR = path.join(MODELS_DIR, "office");
export const cleanOfficeName = (s: string) => s.replace(/[^A-Za-z0-9 .-]/g, " ").replace(/\s+/g, " ").replace(/^[ .-]+|[ .-]+$/g, "").slice(0, 80) || "Your file";
async function templatePath(turn: TurnInfo, id: string) {
  const d = getDoc(id); if (!d || d.type !== "docx" || path.extname(d.path).toLowerCase() !== ".docx") throw new Error("Choose a Word template from an allowed folder.");
  const refusal = fileAccess(turn, d, true); if (refusal) throw new Error(refusal);
  const f = getFolder(d.folder_id); if (!f?.enabled) throw new Error("The template's folder is switched off.");
  const root = await realpath(f.path), real = await realpath(d.path), rel = path.relative(root, real);
  if (real.toLowerCase() !== path.resolve(d.path).toLowerCase() || !rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new Error("The template must stay inside its allowed folder.");
  let part = root;
  for (const name of rel.split(path.sep)) { part = path.join(part, name); if ((await lstat(part)).isSymbolicLink()) throw new Error("Linked templates cannot be read."); }
  return real;
}
let helperTail: Promise<void> = Promise.resolve();
function queued<T>(work: () => Promise<T>) {
  const result = helperTail.then(work);
  helperTail = result.then(() => undefined, () => undefined);
  return result;
}
const run = (spec: Record<string, unknown>) => queued(() => runOnce(spec));
async function runOnce(spec: Record<string, unknown>) {
  const parent = path.join(DATA_DIR, "office-work"); await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(path.join(parent, "make-"));
  try {
    // Only this request owns the helper's output. A failed request never cleans up a download.
    const out = typeof spec.out === "string" ? spec.out : undefined;
    const staged = out ? path.join(dir, path.basename(out)) : undefined;
    const file = path.join(dir, "spec.json"); await writeFile(file, JSON.stringify(staged ? { ...spec, root: dir, out: staged } : spec));
    let r: { error?: string; places?: string[] };
    try { r = await filePython<typeof r>("office.py", file); }
    catch { throw new Error("The Office helper could not finish. Check the project's Python tools and the input file."); }
    if (r.error) throw new Error(r.error);
    if (out && staged) await copyFile(staged, out, constants.COPYFILE_EXCL);
    return r;
  } finally { await rm(dir, { recursive: true, force: true }); }
}
export async function templatePlaces(turn: TurnInfo, id: string) {
  return run({ op: "places", template: await templatePath(turn, id) });
}
export async function makeOfficeFile(turn: TurnInfo, kind: "spreadsheet" | "word", input: unknown) {
  const spec = kind === "spreadsheet" ? SPREADSHEET.parse(input) : WORD.parse(input);
  const template = "template" in spec && spec.template ? await templatePath(turn, spec.template) : undefined;
  if (!turn.persist) return { test: true, message: "Nothing was saved on this test turn." };
  await mkdir(OFFICE_DIR, { recursive: true });
  if ((await realpath(OFFICE_DIR)).toLowerCase() !== path.resolve(OFFICE_DIR).toLowerCase()) throw new Error("The made-files folder cannot be a link.");
  const ext = kind === "spreadsheet" ? "xlsx" : "docx";
  const base = cleanOfficeName(spec.name.replace(/\.(xlsx|docx)$/i, ""));
  const { name, out } = await queued(async () => {
    let name = `${base}.${ext}`;
    for (let n = 2; existsSync(path.join(OFFICE_DIR, name)); n++) name = `${base} ${n}.${ext}`;
    const out = path.join(OFFICE_DIR, name);
    await runOnce({ ...spec, op: kind, ...(template ? { template } : {}), root: OFFICE_DIR, out });
    return { name, out };
  });
  const doc = await registerMadeFile(out, { kind: "office", format: ext, made_by_bot: turn.bot ?? null });
  const item = createItem(turn, { kind: "doc", title: name, source: "A file made by Tavi", payload: { file_id: doc.id, name, part_label: ext === "xlsx" ? "Workbook" : "Word file", text: `Your ${ext === "xlsx" ? "workbook" : "Word file"} is ready. Open or save a copy below.`, more: false } });
  db.prepare("UPDATE docs SET meta_json=json_set(meta_json, '$.item', ?) WHERE id=?").run(item.id, doc.id);
  publishItem(item, turn);
  return { file: doc.id, name, item: item.id, download: `/api/v2/everything/${doc.id}/file` };
}
