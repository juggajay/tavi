// The look and change tools for his PC (levels 1 and 2), and the protected-places check every pc tool asks: installed
// here, through the shared contract, as soon as the pc tools are loaded. The hands ask the same check (pcProtect()).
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

/** Tavi's own folders: its data (with the safety switch's folder inside data-v3) and its program. */
export function taviPlaces(env: Record<string, string | undefined> = process.env): TaviPlaces {
  const data = [DATA_DIR, path.join(TAVI_ROOT, "data"), path.join(TAVI_ROOT, "data-v3"), env.LH_V3_DATA, env.LH_DATA_DIR].filter((d): d is string => !!d);
  return { data, program: [TAVI_ROOT] };
}

export function installPcProtect() {
  setPcProtect(protectFor(process.env, taviPlaces()));
}
installPcProtect();

const LOOK_ONLY = ["pc_find", "pc_list", "pc_read", "pc_view", "pc_send_to_computer"];

export const pcFileTools: PcTools = (ctx) => testSafe(ctx, [...lookTools(ctx), ...taviTools(ctx), ...takeOutTools(ctx), ...changeTools(ctx)], LOOK_ONLY);
