// Which hands a bot is given while access to his PC is open: Tavi's own (the pc_ screen tools), Cua Driver's (the pcx_
// tools), or both. He opens all of it, so it is both whenever Cua Driver is set up (pc.cua.path), and Tavi's own when it
// is not. A setting (pc.hands, "both" unless changed in code or the settings file), read each time the tools are listed
// and before every call.
import { getSettings } from "../../../store/settings.js";
import { cuaPathWhy } from "./child.js";

/**
 * tavi, cua: which hands are on now. path: cua-driver.exe's place ("" when not set up). mode: what is in effect. why:
 * plain words when the setting names a place that can't be used (not cua-driver.exe in Tavi's data folder): it then
 * counts as not set up.
 */
export type Choice = { tavi: boolean; cua: boolean; path: string; mode: "tavi" | "cua" | "both"; why: string };

/**
 * pc.hands "both" (the default and the only value anything on screen leads to), "tavi" or "cua"; Cua Driver's hands only
 * when pc.cua.path is set as well, to cua-driver.exe inside Tavi's data folder. Without the driver set up, Tavi's own
 * hands stay on whatever pc.hands says: access never ends up with no hands at all.
 */
export function handsChoice(): Choice {
  let hands = "both", where = "";
  try {
    const s = getSettings();
    hands = s["pc.hands"];
    where = s["pc.cua.path"].trim();
  } catch { /* settings that cannot be read: Tavi's own hands only */ }
  const why = where ? cuaPathWhy(where) ?? "" : "";
  if (why) where = "";
  const cua = hands !== "tavi" && where !== "", tavi = hands !== "cua" || !cua;
  return { tavi, cua, path: where, mode: cua ? (tavi ? "both" : "cua") : "tavi", why };
}
