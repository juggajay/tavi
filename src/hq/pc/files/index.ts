// The look and change tools for his PC (levels 1 and 2), and the protected-places check every pc tool asks: installed
// here, through the shared contract, as soon as the pc tools are loaded. The hands ask the same check (pcProtect()).
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { testSafe } from "../../../brain/turn.js";
import { DATA_DIR } from "../../../store/db.js";
import { setPcProtect, type PcTools } from "../contract.js";
import { changeTools } from "./change.js";
import { lookTools } from "./look.js";
import { protectFor, type TaviPlaces } from "./protect.js";
import { takeOutTools } from "./takeOut.js";
import { taviTools } from "./tavi.js";

/** The folder Tavi runs from. */
export const TAVI_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

/** Where a folder really is (junctions, links, 8.3 short names); one not there yet, by the nearest folder above it that is. */
function realPlace(p: string): string {
  const full = path.resolve(p);
  try {
    if (existsSync(full)) return realpathSync.native(full);
  } catch { /* as given */ }
  const parent = path.dirname(full);
  return parent === full ? full : path.join(realPlace(parent), path.basename(full));
}

/**
 * Where git keeps this folder's history when the folder is a git worktree: its .git is then a file ("gitdir: <path>")
 * naming the worktree's own git folder, whose "commondir" names the main .git. Both, or nothing.
 */
export function gitPlaces(root: string): string[] {
  const out: string[] = [];
  try {
    const dotGit = path.join(root, ".git");
    if (!lstatSync(dotGit).isFile()) return out; // a .git folder is inside the program folder already
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dotGit, "utf8").slice(0, 4096));
    if (!m) return out;
    const gitdir = path.resolve(root, m[1]);
    out.push(gitdir);
    try {
      const common = readFileSync(path.join(gitdir, "commondir"), "utf8").slice(0, 4096).trim();
      if (common) out.push(path.resolve(gitdir, common));
    } catch { /* not a worktree's (a submodule's, say): its own folder only */ }
  } catch { /* no .git here */ }
  return out;
}

/**
 * Tavi's own folders: its data (with the safety switch's folder inside data-v3) and its program. Every data folder it
 * knows of: its own, the guard's (LH_V3_DATA, resolved from where Tavi runs as the guard does), the ones it is told to
 * protect (TAVI_PROTECTED_DATA_DIRS), the older install beside it and the snapshot of live data that carry-over and
 * dev know of. Each is kept as given (resolved) and where it really is. The program includes its git folders.
 */
export function taviPlaces(env: Record<string, string | undefined> = process.env, root = TAVI_ROOT): TaviPlaces {
  const given = [
    DATA_DIR, path.join(root, "data"), path.join(root, "data-v3"), path.join(root, "data-dev-snapshot"), path.resolve(root, "..", "harness", "data"),
    env.LH_V3_DATA, env.LH_DATA_DIR, env.TAVI_DATA_DIR, ...(env.TAVI_PROTECTED_DATA_DIRS ?? "").split(path.delimiter),
  ].filter((d): d is string => !!d && !!d.trim());
  const both = (ds: string[]) => [...new Set(ds.flatMap((d) => [path.resolve(d), realPlace(d)]))];
  return { data: both(given), program: both([root, ...gitPlaces(root)]) };
}

export function installPcProtect() {
  setPcProtect(protectFor(process.env, taviPlaces()));
}
installPcProtect();

const LOOK_ONLY = ["pc_find", "pc_list", "pc_read", "pc_view", "pc_send_to_computer"];

export const pcFileTools: PcTools = (ctx) => testSafe(ctx, [...lookTools(ctx), ...taviTools(ctx), ...takeOutTools(ctx), ...changeTools(ctx)], LOOK_ONLY);
