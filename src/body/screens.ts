// The vision test's set-up for each phone, kept with his settings on this PC under the phone's own words (its kind and
// screen size, as the phone gives them): the screen's size from his bank card, and the front camera's focal length
// from one measured 40 cm hold, so later tests can check the distance from the width of his iris.
import { z } from "zod";
import { getSetting, setSetting } from "../store/proactive.js";

const KEY = "body.screens";
const MOST = 12;
export type ScreenSetup = {
  /** CSS pixels a millimetre on this screen, from the bank card. */
  px_per_mm?: number;
  /** The front camera's focal length as a share of the picture's width (its pixels a millimetre at 1 mm away). */
  focal?: number;
  at: string;
};
export const SCREEN_INPUT = z.object({
  device: z.string().trim().min(1).max(200),
  px_per_mm: z.number().finite().min(1).max(40).optional(),
  focal: z.number().finite().min(0.2).max(5).optional(),
}).strict();

function all(): Record<string, ScreenSetup> {
  try { const value = JSON.parse(getSetting(KEY) || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}
export function screenFor(device: string): ScreenSetup | null { return all()[device.trim().slice(0, 200)] ?? null; }
/** Keep a phone's set-up; what is not sent is left as it was. Only the 12 most recent phones are kept. */
export function saveScreen(input: unknown, now = new Date()): ScreenSetup {
  const parsed = SCREEN_INPUT.safeParse(input);
  if (!parsed.success) throw new Error("That set-up could not be read. Measure again.");
  const { device, ...change } = parsed.data;
  const kept = all();
  const next: ScreenSetup = { ...kept[device], ...change, at: now.toISOString() };
  const entries = Object.entries({ ...kept, [device]: next }).sort(([, a], [, b]) => b.at.localeCompare(a.at)).slice(0, MOST);
  setSetting(KEY, JSON.stringify(Object.fromEntries(entries)));
  return next;
}
